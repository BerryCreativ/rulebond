import * as anchor from "@anchor-lang/core";
import { Program } from "@anchor-lang/core";
import { Keypair, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import { expect } from "chai";
import { Rulebond } from "../sdk/idl/rulebond";
import { RulebondClient, OUTCOME_VOID, marketPda } from "../sdk/client";
import { rulesHash, toHex } from "../sdk/canonical";
import { decodeMarket, decodeAmendment, checkHistory } from "../sdk/decode";

const envProvider = anchor.AnchorProvider.env();
const provider = new anchor.AnchorProvider(
  new anchor.web3.Connection(envProvider.connection.rpcEndpoint, "confirmed"),
  envProvider.wallet,
  { commitment: "confirmed", preflightCommitment: "confirmed" }
);
anchor.setProvider(provider);
const program = new Program<Rulebond>((anchor.workspace.rulebond as Program<Rulebond>).idl, provider);
const client = new RulebondClient(program);
const conn = provider.connection;
const BOND = 0.1 * LAMPORTS_PER_SOL;

const rulesV1 = {
  schema: "rulebond/rules@1",
  question: "Will the SOL/USDT 1m candle closing at 2026-12-31T17:00:00Z on Binance close above 75.00?",
  outcomes: ["YES", "NO"],
  close_time: "2026-12-31T16:55:00Z",
  resolve_by: "2027-01-01T17:00:00Z",
};
const rulesV2 = { ...rulesV1, condition: { operator: ">", threshold: "75.00", precision: "0.01" } };
const rulesV3 = { ...rulesV2, edge_cases: { tie: "A close of exactly 75.00 resolves NO." } };

async function chainNow(): Promise<number> {
  const slot = await conn.getSlot("confirmed");
  return (await conn.getBlockTime(slot))!;
}
async function waitUntil(ts: number) {
  for (;;) {
    if ((await chainNow()) > ts) return;
    await new Promise((r) => setTimeout(r, 400));
  }
}
async function fund(...kps: Keypair[]) {
  await Promise.all(
    kps.map(async (k) => {
      const sig = await conn.requestAirdrop(k.publicKey, 2 * LAMPORTS_PER_SOL);
      await conn.confirmTransaction({ signature: sig, ...(await conn.getLatestBlockhash()) }, "confirmed");
    })
  );
}
async function expectErr(p: Promise<unknown>, code: string) {
  try {
    await p;
  } catch (e: any) {
    const s = `${e?.error?.errorCode?.code ?? ""} ${e?.message ?? e} ${(e?.logs ?? []).join(" ")}`;
    expect(s).to.contain(code);
    return;
  }
  throw new Error(`expected ${code} but the call succeeded`);
}
const bal = (k: PublicKey) => conn.getBalance(k, "confirmed");

describe("rulebond", () => {
  const creator = Keypair.generate();
  const resolver = Keypair.generate();
  const arbiter = Keypair.generate();
  const challenger = Keypair.generate();
  const outsider = Keypair.generate();
  let t0 = 0;
  const WINDOW = 10;
  const mk: Record<string, PublicKey> = {};

  async function create(id: number, close: number, resolveBy: number) {
    const { market } = await client.createMarket(creator, {
      marketId: id,
      rules: rulesV1,
      rulesUri: "https://example.org/rules/v1.json",
      outcomeCount: 2,
      closeTs: close,
      resolveByTs: resolveBy,
      challengeWindow: WINDOW,
      bondLamports: BOND,
      resolver: resolver.publicKey,
      arbiter: arbiter.publicKey,
    });
    return market;
  }

  before(async () => {
    await fund(creator, resolver, arbiter, challenger, outsider);
    t0 = await chainNow();
    const close = t0 + 8;
    mk.amend = await create(1, close, close + 600);
    mk.happy = await create(2, close, close + 600);
    mk.challengerWins = await create(3, close, close + 600);
    mk.proposerWins = await create(4, close, close + 600);
    mk.void = await create(5, close, close + 600);
    mk.liveness = await create(6, close, close + 2);
    mk.late = await create(7, close, close + 600);
  });

  it("rejects bad market parameters", async () => {
    const base = {
      rules: rulesV1,
      rulesUri: "u",
      outcomeCount: 2,
      closeTs: t0 + 100,
      resolveByTs: t0 + 200,
      challengeWindow: 60,
      bondLamports: BOND,
      resolver: resolver.publicKey,
      arbiter: arbiter.publicKey,
    };
    await expectErr(
      client.createMarket(creator, { ...base, marketId: 90, arbiter: resolver.publicKey }),
      "ArbiterIsResolver"
    );
    await expectErr(client.createMarket(creator, { ...base, marketId: 91, closeTs: t0 - 10 }), "CloseInPast");
    await expectErr(client.createMarket(creator, { ...base, marketId: 92, resolveByTs: t0 + 50 }), "BadResolveBy");
    await expectErr(client.createMarket(creator, { ...base, marketId: 93, outcomeCount: 1 }), "BadOutcomeCount");
    await expectErr(client.createMarket(creator, { ...base, marketId: 94, bondLamports: 0 }), "ZeroBond");
    await expectErr(client.createMarket(creator, { ...base, marketId: 95, challengeWindow: 0 }), "BadChallengeWindow");
    await expectErr(client.createMarket(creator, { ...base, marketId: 96, rulesUri: "x".repeat(201) }), "UriTooLong");
  });

  it("stores the rule commitment, and the browser decoder reads it the same way", async () => {
    const m = await client.fetch(mk.amend);
    expect(Buffer.from(m.rulesHash).toString("hex")).to.equal(toHex(await rulesHash(rulesV1)));
    expect(m.version).to.equal(1);
    expect(m.state).to.deep.equal({ open: {} });
    expect(mk.amend.equals(marketPda(program.programId, creator.publicKey, 1))).to.equal(true);
    const raw = (await conn.getAccountInfo(mk.amend, "confirmed"))!;
    const d = await decodeMarket(new Uint8Array(raw.data));
    expect(d.rulesHash).to.equal(toHex(await rulesHash(rulesV1)));
    expect(d.resolver).to.equal(resolver.publicKey.toBase58());
    expect(d.arbiter).to.equal(arbiter.publicKey.toBase58());
    expect(d.closeTs).to.equal(m.closeTs.toNumber());
    expect(d.bondLamports).to.equal(BigInt(BOND));
    expect(d.state).to.equal("Open");
    expect(d.rulesUri).to.equal("https://example.org/rules/v1.json");
  });

  it("keeps every rule change as an append-only amendment chain", async () => {
    await expectErr(client.amendRules(outsider, mk.amend, rulesV2, "u2", "x"), "NotCreator");
    await expectErr(client.amendRules(creator, mk.amend, rulesV1, "u2", "x"), "SameHash");
    const a2 = await client.amendRules(
      creator,
      mk.amend,
      rulesV2,
      "https://example.org/rules/v2.json",
      "add precision"
    );
    const a3 = await client.amendRules(creator, mk.amend, rulesV3, "https://example.org/rules/v3.json", "add tie rule");
    const m = await client.fetch(mk.amend);
    expect(m.version).to.equal(3);
    expect(Buffer.from(m.rulesHash).toString("hex")).to.equal(toHex(await rulesHash(rulesV3)));
    const am = await Promise.all(
      [a2.amendment, a3.amendment].map(async (k) =>
        decodeAmendment(new Uint8Array((await conn.getAccountInfo(k, "confirmed"))!.data))
      )
    );
    expect(am[0].prevRulesHash).to.equal(toHex(await rulesHash(rulesV1)));
    expect(am[1].prevRulesHash).to.equal(toHex(await rulesHash(rulesV2)));
    const md = await decodeMarket(new Uint8Array((await conn.getAccountInfo(mk.amend, "confirmed"))!.data));
    const h = checkHistory(md, am, toHex(await rulesHash(rulesV1)));
    expect(h.ok, h.problems.join("; ")).to.equal(true);
    // a gap or reordering is detected
    expect(checkHistory(md, [am[1]]).ok).to.equal(false);
  });

  it("blocks proposals before close", async () => {
    await expectErr(client.propose(resolver, mk.happy, 0, "early", "e"), "NotClosed");
  });

  it("after close: rules are frozen, only the resolver may propose, and the bond moves", async () => {
    await waitUntil(t0 + 8);
    await expectErr(client.amendRules(creator, mk.amend, { ...rulesV3, x: 1 }, "u4", "late"), "AmendAfterClose");
    await expectErr(client.propose(outsider, mk.happy, 0, "ev", "e"), "NotResolver");
    await expectErr(client.propose(resolver, mk.happy, 2, "ev", "e"), "BadOutcome");
    const before = await bal(resolver.publicKey);
    for (const k of [mk.happy, mk.challengerWins, mk.proposerWins, mk.void, mk.late])
      await client.propose(resolver, k, 0, "binance kline close 70.91", "https://example.org/evidence.json");
    expect(before - (await bal(resolver.publicKey))).to.equal(5 * BOND);
    const m = await client.fetch(mk.happy);
    expect(m.state).to.deep.equal({ proposed: {} });
    expect(m.proposedOutcome).to.equal(0);
    await expectErr(client.propose(resolver, mk.happy, 1, "again", "e"), "WrongState");
  });

  it("challenges need a different outcome, a different party and the same bond", async () => {
    await expectErr(client.challenge(resolver, mk.challengerWins, 1, "ev", "e"), "SelfChallenge");
    await expectErr(client.challenge(challenger, mk.challengerWins, 0, "ev", "e"), "SameOutcome");
    const before = await bal(challenger.publicKey);
    await client.challenge(challenger, mk.challengerWins, 1, "candle shows 75.10", "https://example.org/c.json");
    await client.challenge(challenger, mk.proposerWins, 1, "wrong", "https://example.org/c.json");
    await client.challenge(challenger, mk.void, OUTCOME_VOID, "source never published", "https://example.org/c.json");
    expect(before - (await bal(challenger.publicKey))).to.equal(3 * BOND);
    await expectErr(client.finalize(mk.challengerWins), "WrongState");
  });

  it("finalize waits for the window, then returns the bond", async () => {
    await expectErr(client.finalize(mk.happy), "WindowOpen");
    const late = await client.fetch(mk.late); // proposed last, so its window closes last
    await waitUntil(late.proposedTs.toNumber() + WINDOW);
    await expectErr(client.challenge(challenger, mk.late, 1, "too late", "e"), "WindowClosed");
    const before = await bal(resolver.publicKey);
    await client.finalize(mk.happy);
    expect((await bal(resolver.publicKey)) - before).to.equal(BOND);
    const f = await client.fetch(mk.happy);
    expect(f.state).to.deep.equal({ final: {} });
    expect(f.finalOutcome).to.equal(0);
    await expectErr(client.finalize(mk.happy), "WrongState");
  });

  it("only the arbiter settles disputes; the side that was right takes both bonds", async () => {
    await expectErr(client.arbitrate(outsider, mk.challengerWins, 1), "NotArbiter");
    let r = await bal(resolver.publicKey),
      c = await bal(challenger.publicKey);
    await client.arbitrate(arbiter, mk.challengerWins, 1);
    expect((await bal(challenger.publicKey)) - c).to.equal(2 * BOND);
    expect((await bal(resolver.publicKey)) - r).to.equal(0);
    expect((await client.fetch(mk.challengerWins)).finalOutcome).to.equal(1);

    r = await bal(resolver.publicKey);
    c = await bal(challenger.publicKey);
    await client.arbitrate(arbiter, mk.proposerWins, 0);
    expect((await bal(resolver.publicKey)) - r).to.equal(2 * BOND);
    expect((await bal(challenger.publicKey)) - c).to.equal(0);
  });

  it("a void ruling refunds both bonds", async () => {
    const r = await bal(resolver.publicKey),
      c = await bal(challenger.publicKey);
    await client.arbitrate(arbiter, mk.void, OUTCOME_VOID);
    expect((await bal(resolver.publicKey)) - r).to.equal(BOND);
    expect((await bal(challenger.publicKey)) - c).to.equal(BOND);
    expect((await client.fetch(mk.void)).finalOutcome).to.equal(OUTCOME_VOID);
  });

  it("liveness: if the resolver is silent past resolve-by, anyone can propose", async () => {
    const m = await client.fetch(mk.liveness);
    await waitUntil(m.resolveByTs.toNumber());
    await client.propose(outsider, mk.liveness, 1, "resolver went silent", "https://example.org/o.json");
    const p = await client.fetch(mk.liveness);
    expect(p.proposer.toBase58()).to.equal(outsider.publicKey.toBase58());
    await waitUntil(p.proposedTs.toNumber() + WINDOW);
    const before = await bal(outsider.publicKey);
    await client.finalize(mk.liveness);
    expect((await bal(outsider.publicKey)) - before).to.equal(BOND);
  });

  it("market accounts stay rent-exempt after every payout", async () => {
    for (const k of Object.values(mk)) {
      const info = (await conn.getAccountInfo(k, "confirmed"))!;
      const min = await conn.getMinimumBalanceForRentExemption(info.data.length);
      expect(info.lamports).to.be.at.least(min);
    }
  });
});

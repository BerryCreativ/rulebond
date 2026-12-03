// Regression tests for the Forge review fixes (RB-1 .. RB-3). Validator-backed.
import * as anchor from "@anchor-lang/core";
import { Program } from "@anchor-lang/core";
import { Keypair, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import { expect } from "chai";
import { Rulebond } from "../sdk/idl/rulebond";
import { RulebondClient, OUTCOME_VOID } from "../sdk/client";

const envProvider = anchor.AnchorProvider.env();
const provider = new anchor.AnchorProvider(
  new anchor.web3.Connection(envProvider.connection.rpcEndpoint, "confirmed"),
  envProvider.wallet,
  { commitment: "confirmed", preflightCommitment: "confirmed" }
);
const program = new Program<Rulebond>((anchor.workspace.rulebond as Program<Rulebond>).idl, provider);
const client = new RulebondClient(program);
const conn = provider.connection;
const BOND = 0.1 * LAMPORTS_PER_SOL;
const WINDOW = 6;
const rules = { schema: "rulebond/rules@1", question: "Will the review fixes hold up under test?", outcomes: ["A", "B", "C"] };

async function chainNow(): Promise<number> {
  return (await conn.getBlockTime(await conn.getSlot("confirmed")))!;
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

describe("review fixes (program)", function () {
  const creator = Keypair.generate();
  const resolver = Keypair.generate();
  const arbiter = Keypair.generate();
  const challenger = Keypair.generate();
  const outsider = Keypair.generate();
  let t0 = 0;
  const mk: Record<string, PublicKey> = {};

  async function create(id: number, close: number, resolveBy: number, outcomeCount = 2) {
    const { market } = await client.createMarket(creator, {
      marketId: 1000 + id, rules, rulesUri: "https://example.org/r.json", outcomeCount,
      closeTs: close, resolveByTs: resolveBy, challengeWindow: WINDOW, bondLamports: BOND,
      resolver: resolver.publicKey, arbiter: arbiter.publicKey,
    });
    return market;
  }

  before(async () => {
    await fund(creator, resolver, arbiter, challenger, outsider);
    t0 = await chainNow();
    const close = t0 + 8;
    mk.arbPropose = await create(1, close, close + 2);
    mk.arbChallenge = await create(2, close, close + 600);
    mk.third = await create(3, close, close + 600, 3);
    mk.expire = await create(4, close, close + 600, 3);
    mk.expire2 = await create(5, close, close + 600, 3);
    await waitUntil(close);
  });

  // RB-1
  it("RB-1: resolver and arbiter cannot be the zero address", async () => {
    const base = {
      rules, rulesUri: "u", outcomeCount: 2, closeTs: t0 + 100, resolveByTs: t0 + 200,
      challengeWindow: 60, bondLamports: BOND, resolver: resolver.publicKey, arbiter: arbiter.publicKey,
    };
    await expectErr(client.createMarket(creator, { ...base, marketId: 2001, arbiter: PublicKey.default }), "ZeroAddress");
    await expectErr(client.createMarket(creator, { ...base, marketId: 2002, resolver: PublicKey.default }), "ZeroAddress");
  });

  it("RB-1: the arbiter cannot propose after resolve-by, but anyone else still can", async () => {
    const m = await client.fetch(mk.arbPropose);
    await waitUntil(m.resolveByTs.toNumber());
    await expectErr(client.propose(arbiter, mk.arbPropose, 0, "arbiter proposes", "e"), "ArbiterConflict");
    await client.propose(outsider, mk.arbPropose, 0, "outsider proposes", "e");
    expect((await client.fetch(mk.arbPropose)).state).to.deep.equal({ proposed: {} });
  });

  it("RB-1: the arbiter cannot challenge a proposal it will later rule on", async () => {
    await client.propose(resolver, mk.arbChallenge, 0, "resolver", "e");
    await expectErr(client.challenge(arbiter, mk.arbChallenge, 1, "arbiter challenges", "e"), "ArbiterConflict");
    expect((await client.fetch(mk.arbChallenge)).state).to.deep.equal({ proposed: {} });
  });

  // RB-2
  it("RB-2: a ruling for an outcome neither side claimed refunds both bonds", async () => {
    await client.propose(resolver, mk.third, 0, "resolver says A", "e");
    await client.challenge(challenger, mk.third, 1, "challenger says B", "e");
    const r = await bal(resolver.publicKey), c = await bal(challenger.publicKey);
    await client.arbitrate(arbiter, mk.third, 2); // arbiter rules C: both were wrong
    expect((await bal(resolver.publicKey)) - r).to.equal(BOND);
    expect((await bal(challenger.publicKey)) - c).to.equal(BOND);
    const m = await client.fetch(mk.third);
    expect(m.state).to.deep.equal({ final: {} });
    expect(m.finalOutcome).to.equal(2);
  });

  // RB-3
  it("RB-3: a silent arbiter cannot lock the bonds forever", async () => {
    await client.propose(resolver, mk.expire2, 0, "resolver", "e");
    // only a Disputed market can expire (no challenger exists yet, so Anchor rejects the accounts first)
    await expectErr(client.expireDispute(mk.expire2), "AnchorError");
    expect((await client.fetch(mk.expire2)).state).to.deep.equal({ proposed: {} });

    await client.propose(resolver, mk.expire, 0, "resolver", "e");
    await client.challenge(challenger, mk.expire, 1, "challenger", "e");
    await expectErr(client.expireDispute(mk.expire), "DisputeOpen"); // the arbiter still has time
    const d = await client.fetch(mk.expire);
    await waitUntil(d.challengedTs.toNumber() + 2 * WINDOW);

    const r = await bal(resolver.publicKey), c = await bal(challenger.publicKey);
    await client.expireDispute(mk.expire); // anyone can call it
    expect((await bal(resolver.publicKey)) - r).to.equal(BOND);
    expect((await bal(challenger.publicKey)) - c).to.equal(BOND);
    const m = await client.fetch(mk.expire);
    expect(m.state).to.deep.equal({ final: {} });
    expect(m.finalOutcome).to.equal(OUTCOME_VOID);
    await expectErr(client.expireDispute(mk.expire), "WrongState");
    await expectErr(client.arbitrate(arbiter, mk.expire, 0), "WrongState");
    const info = (await conn.getAccountInfo(mk.expire, "confirmed"))!;
    expect(info.lamports).to.be.at.least(await conn.getMinimumBalanceForRentExemption(info.data.length));
  });
});

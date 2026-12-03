// End-to-end Rulebond demo on a live cluster (default: localnet).
// One market on a real Binance SOL/USDT candle: lint -> commit -> amend ->
// close -> recompute from the source -> bonded proposal -> wrong challenge ->
// arbiter recomputes -> bonds paid -> verify. Writes demo-out/ for the viewer.
import * as anchor from "@anchor-lang/core";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import * as fs from "fs";
import * as path from "path";
import { RulebondClient } from "../sdk/client";
import { lintRules } from "../sdk/lint";
import { evaluate } from "../sdk/evaluate";
import { rulesHash, toHex } from "../sdk/canonical";
import { decodeMarket, fetchAmendments, checkHistory, checkParams } from "../sdk/decode";

const RPC = process.env.RULEBOND_RPC ?? "http://127.0.0.1:8899";
const OUT = path.join(__dirname, "..", "demo-out");
const WINDOW = Number(process.env.DEMO_WINDOW ?? 20);
// On localnet the actors get airdrops. On devnet, set RULEBOND_PAYER to a funded
// devnet keypair file: the actors are funded from it and swept back at the end.
const PAYER_PATH = process.env.RULEBOND_PAYER;
const BOND = Math.round(Number(process.env.DEMO_BOND ?? (PAYER_PATH ? 0.01 : 1)) * LAMPORTS_PER_SOL);
const FUND = Math.round(Number(process.env.DEMO_FUND ?? 0.03) * LAMPORTS_PER_SOL);
const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code: string) => (s: string) => tty ? `\x1b[${code}m${s}\x1b[0m` : s;
const [g, y, cy, b, d, r] = ["32", "33", "36", "1", "2", "31"].map(c);
const step = (n: number, s: string) => console.log(`\n${b(cy(`[${n}]`))} ${b(s)}`);
const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));
const iso = (t: number) => new Date(t * 1000).toISOString().replace(".000", "");
const short = (k: PublicKey | string) => {
  const s = k.toString();
  return `${s.slice(0, 4)}..${s.slice(-4)}`;
};

async function main() {
  const conn = new Connection(RPC, "confirmed");
  const creator = Keypair.generate(),
    resolver = Keypair.generate(),
    arbiter = Keypair.generate(),
    challenger = Keypair.generate();
  const provider = new anchor.AnchorProvider(conn, new anchor.Wallet(creator), {
    commitment: "confirmed",
    preflightCommitment: "confirmed",
  });
  const idl = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "sdk", "idl", "rulebond.json"), "utf8"));
  const client = new RulebondClient(new anchor.Program(idl, provider) as any);
  const chainNow = async () => (await conn.getBlockTime(await conn.getSlot("confirmed")))!;
  const waitUntil = async (ts: number) => {
    while ((await chainNow()) <= ts) await sleep(500);
  };
  const sol = async (k: Keypair) => ((await conn.getBalance(k.publicKey, "confirmed")) / LAMPORTS_PER_SOL).toFixed(4);
  fs.mkdirSync(OUT, { recursive: true });

  console.log(
    b("Rulebond demo") +
      d(`  cluster ${RPC.includes("127.0.0.1") ? "localnet" : RPC}  program ${client.programId.toBase58()}`)
  );
  const actors = [creator, resolver, arbiter, challenger];
  const payer = PAYER_PATH
    ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(PAYER_PATH, "utf8"))))
    : null;
  if (payer) {
    const tx = new Transaction();
    for (const k of actors)
      tx.add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: k.publicKey, lamports: FUND }));
    await sendAndConfirmTransaction(conn, tx, [payer], { commitment: "confirmed" });
  } else {
    for (const k of actors) {
      const sig = await conn.requestAirdrop(k.publicKey, 5 * LAMPORTS_PER_SOL);
      await conn.confirmTransaction({ signature: sig, ...(await conn.getLatestBlockhash()) }, "confirmed");
    }
  }
  console.log(
    d(
      `fresh test keys: creator ${short(creator.publicKey)} resolver ${short(resolver.publicKey)} arbiter ${short(
        arbiter.publicKey
      )} challenger ${short(challenger.publicKey)}`
    )
  );

  // Market on the next full minute's SOL/USDT candle, strike at the latest price.
  const latest = JSON.parse(
    await (await fetch("https://data-api.binance.vision/api/v3/klines?symbol=SOLUSDT&interval=1m&limit=1")).text()
  );
  const strike = Number(latest[0][4]).toFixed(2);
  const now = await chainNow();
  const M = Math.ceil(Date.now() / 1000 / 60) * 60 + 60; // candle closes at M
  const closeIso = iso(M - 30),
    obsIso = iso(M);
  const rulesV1: any = {
    schema: "rulebond/rules@1",
    question: `Will the Binance SOL/USDT 1-minute candle that closes at ${obsIso} have a close price above ${strike} USDT?`,
    outcomes: ["YES", "NO"],
    close_time: closeIso,
    resolve_by: iso(M + 600),
    primary_source: {
      name: "Binance spot klines API",
      url: `https://data-api.binance.vision/api/v3/klines?symbol=SOLUSDT&interval=1m&endTime=${M * 1000 - 1}&limit=1`,
      path: "0.4",
      expect: { path: "0.6", equals: String(M * 1000 - 1) },
      not_before: iso(M + 2),
      field: `close price (index 4) of the candle with close time ${M * 1000 - 1} ms`,
    },
    fallback_source: {
      name: "Coinbase Exchange SOL-USD 1m candles",
      url: "https://api.exchange.coinbase.com/products/SOL-USD/candles?granularity=60",
      field: `close of the candle starting ${iso(M - 60)}`,
    },
    condition: {
      metric: "SOLUSDT 1m close",
      operator: ">",
      threshold: strike,
      precision: "compared at source precision, no rounding",
      observation: `the single 1m candle closing at ${obsIso}`,
    },
    edge_cases: {
      source_unavailable:
        "If Binance has no candle by resolve_by, use the fallback; if neither publishes, the arbiter rules VOID.",
      event_cancelled: "Not applicable to a price market.",
    },
    resolver: resolver.publicKey.toBase58(),
    arbiter: arbiter.publicKey.toBase58(),
    creator: creator.publicKey.toBase58(),
    challenge_window_hours: WINDOW / 3600, // same config as the chain, so verify agrees
    bond_sol: BOND / LAMPORTS_PER_SOL,
  };
  const rulesV2 = {
    ...rulesV1,
    edge_cases: { ...rulesV1.edge_cases, tie: `A close of exactly ${strike} resolves NO.` },
  };
  fs.writeFileSync(`${OUT}/rules-v1.json`, JSON.stringify(rulesV1, null, 2));
  fs.writeFileSync(`${OUT}/rules-v2.json`, JSON.stringify(rulesV2, null, 2));

  step(1, "Creator lints the rules before launch");
  console.log(`  ${rulesV1.question}`);
  let lint = lintRules(rulesV1);
  console.log(`  grade ${y(lint.grade)} (${lint.score}/100)`);
  for (const f of lint.findings) console.log(`  ${y(f.severity)} ${f.code} ${f.message}  ${d("fix: " + f.fix)}`);

  step(2, "Creator commits the rules on Solana");
  const { market, sig: s1 } = await client.createMarket(creator, {
    marketId: BigInt(Date.now()),
    rules: rulesV1,
    rulesUri: "demo-out/rules-v1.json",
    outcomeCount: 2,
    closeTs: M - 30,
    resolveByTs: M + 600,
    challengeWindow: WINDOW,
    bondLamports: BOND,
    resolver: resolver.publicKey,
    arbiter: arbiter.publicKey,
  });
  console.log(`  market ${g(market.toBase58())}`);
  console.log(`  rules v1 hash ${toHex(await rulesHash(rulesV1))}`);
  console.log(
    `  closes ${closeIso}, bond ${BOND / LAMPORTS_PER_SOL} SOL, challenge window ${WINDOW}s ${d(
      "(short on purpose for the demo; the rules file states the same window, and the linter flags it)"
    )}`
  );
  console.log(d(`  tx ${s1}`));

  step(3, "Creator fixes the tie rule. The change is a public, dated amendment");
  const am = await client.amendRules(creator, market, rulesV2, "demo-out/rules-v2.json", "add tie rule");
  lint = lintRules(rulesV2);
  console.log(`  amendment v2 ${am.amendment.toBase58()}`);
  console.log(`  rules v2 hash ${toHex(await rulesHash(rulesV2))}`);
  console.log(`  grade now ${g(lint.grade)} (${lint.score}/100)`);

  step(4, "Trading closes. The rules are now frozen");
  await waitUntil(M - 30);
  try {
    await client.amendRules(
      creator,
      market,
      { ...rulesV2, condition: { ...rulesV2.condition, threshold: "1.00" } },
      "x",
      "sneaky edit"
    );
    console.log(r("  unexpected: amendment accepted"));
  } catch (e: any) {
    console.log(
      `  creator tries to change the strike after close -> ${g("rejected")}: ${e?.error?.errorMessage ?? e.message}`
    );
  }

  step(5, `Resolver recomputes the answer from the rules once the ${obsIso} candle is final`);
  while (Date.now() / 1000 < M + 3) await sleep(500);
  const ev = await evaluate(rulesV2);
  fs.writeFileSync(`${OUT}/evidence.json`, ev.raw);
  console.log(`  source ${d(ev.sourceUrl)}`);
  console.log(
    `  close ${b(ev.value)}  test ${ev.value} ${ev.operator} ${ev.threshold} -> ${ev.holds}  outcome ${g(ev.outcome)}`
  );
  console.log(`  evidence hash ${ev.evidenceHash} ${d("(SHA-256 of the exact response)")}`);
  await client.propose(resolver, market, ev.outcomeIndex, ev.raw, "demo-out/evidence.json");
  console.log(
    `  resolver proposes ${ev.outcome} and posts a ${BOND / LAMPORTS_PER_SOL} SOL bond. Resolver balance ${await sol(
      resolver
    )} SOL`
  );

  step(6, "Someone challenges with the wrong answer, posting the same bond");
  const wrong = 1 - ev.outcomeIndex;
  await client.challenge(challenger, market, wrong, `I say ${rulesV2.outcomes[wrong]}`, "https://example.org/my-claim");
  console.log(
    `  challenger claims ${r(rulesV2.outcomes[wrong])}. Market is now ${y("Disputed")}. Challenger balance ${await sol(
      challenger
    )} SOL`
  );

  step(7, "Arbiter re-runs the same rules against the same source");
  const check = await evaluate(rulesV2);
  const mAcc = await client.fetch(market);
  const same = check.evidenceHash === Buffer.from(mAcc.evidenceHash).toString("hex");
  console.log(`  re-fetched evidence hash ${same ? g("matches") : r("differs from")} the resolver's on-chain hash`);
  console.log(`  recomputed outcome ${g(check.outcome)}`);
  await client.arbitrate(arbiter, market, check.outcomeIndex);
  const fin = await client.fetch(market);
  console.log(
    `  arbiter rules ${g(rulesV2.outcomes[fin.finalOutcome])}. Resolver gets both bonds: ${await sol(
      resolver
    )} SOL, challenger ${await sol(challenger)} SOL`
  );

  step(8, "Anyone can verify the whole record");
  const programId = client.programId.toBase58();
  const raw = (await conn.getAccountInfo(market, "confirmed"))!;
  const mv = await decodeMarket(new Uint8Array(raw.data));
  const ams = await fetchAmendments(RPC, programId, market.toBase58());
  const hist = checkHistory(mv, ams, toHex(await rulesHash(rulesV1)));
  const fileOk = toHex(await rulesHash(rulesV2)) === mv.rulesHash;
  console.log(`  ${fileOk ? g("PASS") : r("FAIL")} rules-v2.json matches the on-chain hash`);
  console.log(`  ${hist.ok ? g("PASS") : r("FAIL")} amendment chain v1 -> v2 unbroken, all before close`);
  const terms = checkParams(mv, rulesV2);
  console.log(
    `  ${
      terms.fail.length + terms.warn.length === 0 ? g("PASS") : r("FAIL")
    } rules file agrees with the on-chain close, resolve-by, parties, window and bond${[...terms.fail, ...terms.warn]
      .map((x) => "\n    " + x)
      .join("")}`
  );
  console.log(
    `  ${mv.state === "Final" ? g("PASS") : r("FAIL")} market is Final with outcome ${
      rulesV2.outcomes[mv.finalOutcome]
    }; any program can read it`
  );

  const amRaw = (
    await conn.getProgramAccounts(client.programId, {
      commitment: "confirmed",
      filters: [{ memcmp: { offset: 8, bytes: market.toBase58() } }],
    })
  ).map((x) => ({ address: x.pubkey.toBase58(), data: Buffer.from(x.account.data).toString("base64") }));
  const snapshot = {
    note: "Recorded from a localnet run of scripts/demo.ts. Account bytes are exactly as returned by the RPC.",
    recorded_at: new Date().toISOString(),
    cluster: RPC.includes("127.0.0.1") ? "localnet" : RPC,
    program_id: programId,
    market: { address: market.toBase58(), data: Buffer.from(raw.data).toString("base64") },
    amendments: amRaw,
    rules: { v1: rulesV1, v2: rulesV2 },
    evidence: { uri: "demo-out/evidence.json", raw: ev.raw },
  };
  fs.writeFileSync(`${OUT}/snapshot.json`, JSON.stringify(snapshot, null, 2));
  console.log(d(`\n  wrote demo-out/ (rules, evidence, snapshot.json for the viewer)`));
  if (payer) {
    for (const k of actors) {
      const left = await conn.getBalance(k.publicKey, "confirmed");
      if (left > 5000)
        await sendAndConfirmTransaction(
          conn,
          new Transaction().add(
            SystemProgram.transfer({ fromPubkey: k.publicKey, toPubkey: payer.publicKey, lamports: left - 5000 })
          ),
          [k],
          { commitment: "confirmed" }
        );
    }
    console.log(d("  swept test keys back to the payer"));
  }
  console.log(
    `\n  next: npx tsx cli/rulebond.ts verify ${market.toBase58()} --rules demo-out/rules-v2.json ${
      RPC.includes("127.0.0.1") ? "--cluster localnet" : "--rpc " + RPC
    }`
  );
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});

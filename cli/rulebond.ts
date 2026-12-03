#!/usr/bin/env -S npx tsx
// Rulebond CLI: lint, hash, create, amend, propose, challenge, finalize,
// arbitrate, expire, show, verify. Read commands need no keys.
import * as fs from "fs";
import * as path from "path";
import { lintRules, lintText, LintResult } from "../sdk/lint";
import { rulesHash, toHex, canonicalJson } from "../sdk/canonical";
import { evaluate } from "../sdk/evaluate";
import {
  fetchMarket,
  fetchAmendments,
  checkHistory,
  checkParams,
  MarketView,
  OUTCOME_VOID,
  NONE_OUTCOME,
} from "../sdk/decode";

const IDL_PATH = path.join(__dirname, "..", "sdk", "idl", "rulebond.json");
const DEFAULT_PROGRAM: string = JSON.parse(fs.readFileSync(IDL_PATH, "utf8")).address;
const RPCS: Record<string, string> = {
  localnet: "http://127.0.0.1:8899",
  devnet: "https://api.devnet.solana.com",
};

function parse(argv: string[]) {
  const pos: string[] = [];
  const opt: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const n = argv[i + 1];
      if (n === undefined || n.startsWith("--")) opt[k] = "true";
      else {
        opt[k] = n;
        i++;
      }
    } else pos.push(a);
  }
  return { pos, opt };
}
const { pos, opt } = parse(process.argv.slice(2));
const WRITE_COMMANDS = new Set(["create", "amend", "propose", "challenge", "finalize", "arbitrate", "expire"]);
function die(msg: string): never {
  console.error(`error: ${msg}`);
  process.exit(1);
}
// An unknown --cluster used to fall through to devnet (e.g. "mainnet-beta" silently hit devnet).
if (opt.cluster !== undefined && !RPCS[opt.cluster])
  die(`Unknown cluster "${opt.cluster}". Use localnet or devnet, or pass --rpc <url>.`);
const explicitRpc = RPCS[opt.cluster ?? ""] ?? opt.rpc ?? process.env.RULEBOND_RPC;
// Reads default to devnet; anything that sends a transaction must name its endpoint.
if (!explicitRpc && WRITE_COMMANDS.has(pos[0]))
  die("Write commands need an explicit endpoint: --cluster localnet|devnet, --rpc <url>, or RULEBOND_RPC.");
const rpcUrl = explicitRpc ?? RPCS.devnet;

const need = (name: string): string => {
  const v = opt[name];
  if (v === undefined || v === "true") throw new Error(`--${name} is required`);
  return v;
};
const whole = (name: string, min = 0): number => {
  const v = need(name);
  const n = Number(v);
  if (!/^\d+$/.test(v) || !Number.isSafeInteger(n) || n < min)
    throw new Error(`--${name} must be a whole number >= ${min} (got "${v}")`);
  return n;
};
const timeArg = (name: string): number => {
  const v = need(name);
  const ms = Date.parse(v);
  if (!/(Z|[+-]\d{2}:\d{2})$/.test(v) || Number.isNaN(ms))
    throw new Error(`--${name} must be ISO-8601 with a zone, e.g. 2026-12-31T16:55:00Z (got "${v}")`);
  return Math.floor(ms / 1000);
};
const outcomeArg = (): number => (opt.outcome === "void" ? OUTCOME_VOID : whole("outcome"));
const programId = opt.program ?? process.env.RULEBOND_PROGRAM ?? DEFAULT_PROGRAM;

const C =
  process.stdout.isTTY && !process.env.NO_COLOR
    ? { g: "\x1b[32m", r: "\x1b[31m", y: "\x1b[33m", c: "\x1b[36m", d: "\x1b[2m", b: "\x1b[1m", x: "\x1b[0m" }
    : { g: "", r: "", y: "", c: "", d: "", b: "", x: "" };

async function readRules(src: string): Promise<{ raw: string; json?: unknown }> {
  const raw = /^https?:\/\//.test(src) ? await (await fetch(src)).text() : fs.readFileSync(src, "utf8");
  try {
    return { raw, json: JSON.parse(raw) };
  } catch {
    return { raw };
  }
}

function printLint(r: LintResult) {
  const col = r.grade === "A" || r.grade === "B" ? C.g : r.grade === "C" ? C.y : C.r;
  console.log(`${C.b}Settlement risk grade: ${col}${r.grade}${C.x}${C.b}  (score ${r.score}/100)${C.x}`);
  if (!r.findings.length) console.log(`${C.g}No findings.${C.x}`);
  for (const f of r.findings) {
    const s = f.severity === "error" ? C.r : f.severity === "warn" ? C.y : C.d;
    console.log(`  ${s}${f.severity.padEnd(5)}${C.x} ${f.code}  ${f.message}`);
    console.log(`  ${C.d}       fix: ${f.fix}${C.x}`);
  }
}

const iso = (t: number) => (t ? new Date(t * 1000).toISOString().replace(".000", "") : "-");
const outcomeName = (m: MarketView, i: number, names?: string[]) =>
  i === NONE_OUTCOME ? "-" : i === OUTCOME_VOID ? "VOID" : names?.[i] ? `${i} (${names[i]})` : String(i);

function printMarket(addr: string, m: MarketView, names?: string[]) {
  const sol = (l: bigint) => `${Number(l) / 1e9} SOL`;
  console.log(`${C.b}Market ${addr}${C.x}`);
  console.log(`  state          ${C.c}${m.state}${C.x}   rules v${m.version}`);
  console.log(`  rules hash     ${m.rulesHash}`);
  console.log(`  rules uri      ${m.rulesUri}`);
  console.log(`  creator        ${m.creator}`);
  console.log(`  resolver       ${m.resolver}`);
  console.log(`  arbiter        ${m.arbiter}`);
  console.log(`  bond           ${sol(m.bondLamports)}   challenge window ${m.challengeWindow}s`);
  console.log(`  timeline`);
  console.log(`    created      ${iso(m.createdTs)}`);
  if (m.version > 1) console.log(`    last amended ${iso(m.lastAmendedTs)}`);
  console.log(`    closes       ${iso(m.closeTs)}`);
  console.log(`    resolve by   ${iso(m.resolveByTs)}`);
  if (m.proposedTs) {
    console.log(
      `    proposed     ${iso(m.proposedTs)}  outcome ${outcomeName(m, m.proposedOutcome, names)} by ${m.proposer}`
    );
    console.log(`                 evidence ${m.evidenceHash.slice(0, 16)}... ${m.evidenceUri}`);
    console.log(`    window ends  ${iso(m.proposedTs + m.challengeWindow)}`);
  }
  if (m.challengedTs) {
    console.log(
      `    challenged   ${iso(m.challengedTs)}  claims ${outcomeName(m, m.challengeOutcome, names)} by ${m.challenger}`
    );
    console.log(`                 evidence ${m.challengeEvidenceHash.slice(0, 16)}... ${m.challengeEvidenceUri}`);
  }
  if (m.finalizedTs)
    console.log(`    ${C.g}final        ${iso(m.finalizedTs)}  outcome ${outcomeName(m, m.finalOutcome, names)}${C.x}`);
}

async function loadMarket(addr: string) {
  const r = await fetchMarket(rpcUrl, addr);
  if (!r) throw new Error(`No account at ${addr} on ${rpcUrl}`);
  if (r.owner !== programId) throw new Error(`Account is owned by ${r.owner}, not the Rulebond program ${programId}`);
  return r.market;
}

async function anchorClient() {
  const anchor = await import("@anchor-lang/core");
  const { Connection, Keypair } = await import("@solana/web3.js");
  const { RulebondClient } = await import("../sdk/client");
  const kpPath = opt.keypair ?? process.env.RULEBOND_KEYPAIR;
  if (!kpPath) throw new Error("Write commands need --keypair <path> (a Solana keypair file you control)");
  const load = (p: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(p, "utf8"))));
  const payer = load(kpPath);
  const provider = new anchor.AnchorProvider(new Connection(rpcUrl, "confirmed"), new anchor.Wallet(payer), {
    commitment: "confirmed",
    preflightCommitment: "confirmed",
  });
  const idl = JSON.parse(fs.readFileSync(IDL_PATH, "utf8"));
  idl.address = programId;
  const program = new anchor.Program(idl, provider) as any;
  return { client: new RulebondClient(program), payer, load, anchor };
}

const HELP = `rulebond <command> [options]

Read (no keys):
  lint <rules.json|rules.txt> [--json]       grade a rules file before launch
  hash <rules.json>                          canonical SHA-256 of a rules file
  show <market> [--rules file]               decode a market account
  verify <market> --rules <file|url>         re-hash rules, compare with chain, check amendment chain
  recompute <rules.json> [--save file]       fetch the source, hash it, apply the condition
Write (--keypair <path>):
  create --id <n> --rules <file> --uri <url> --close <iso> --resolve-by <iso>
         --window <secs> --bond <sol> --resolver <pubkey> --arbiter <pubkey> [--outcomes n] [--force] [--allow-mismatch]
  amend <market> --rules <file> --uri <url> --reason <text>
  propose <market> --outcome <i> --evidence <text> --evidence-uri <url>
  challenge <market> --outcome <i|void> --evidence <text> --evidence-uri <url>
  finalize <market>
  arbitrate <market> --outcome <i|void>
  expire <market>                            arbiter silent for 2 windows: end the dispute as VOID, refund both bonds
Options: --cluster localnet|devnet | --rpc <url>, --program <id>`;

async function main() {
  const cmd = pos[0];
  switch (cmd) {
    case "lint": {
      const { raw, json } = await readRules(pos[1]);
      const r = json ? lintRules(json as any) : lintText(raw);
      if (opt.json) console.log(JSON.stringify(r, null, 2));
      else {
        console.log(`${C.d}${json ? "structured rules" : "plain-text rules"}: ${pos[1]}${C.x}`);
        printLint(r);
      }
      process.exitCode = r.findings.some((f) => f.severity === "error") ? 2 : 0;
      return;
    }
    case "hash": {
      const { json } = await readRules(pos[1]);
      if (!json) throw new Error("hash needs a JSON rules file");
      console.log(toHex(await rulesHash(json)));
      if (opt.canonical) console.log(canonicalJson(json));
      return;
    }
    case "recompute": {
      const { json } = await readRules(pos[1]);
      if (!json) throw new Error("recompute needs a JSON rules file");
      const e = await evaluate(json as any);
      console.log(`${C.b}Recomputed from the rules${C.x}`);
      console.log(`  source        ${e.sourceUrl}`);
      console.log(`  evidence hash ${e.evidenceHash}  (SHA-256 of the exact response bytes)`);
      console.log(`  value         ${e.value}`);
      console.log(`  test          ${e.value} ${e.operator} ${e.threshold} -> ${e.holds}`);
      console.log(`  outcome       ${C.g}${e.outcomeIndex} (${e.outcome})${C.x}`);
      if (opt.save) {
        fs.writeFileSync(opt.save, e.raw);
        console.log(`  saved         ${opt.save}`);
      }
      return;
    }
    case "show": {
      const m = await loadMarket(pos[1]);
      const names = opt.rules ? ((await readRules(opt.rules)).json as any)?.outcomes : undefined;
      printMarket(pos[1], m, names);
      return;
    }
    case "verify": {
      if (!opt.rules) throw new Error("verify needs --rules <file|url>");
      const m = await loadMarket(pos[1]);
      const { json } = await readRules(opt.rules);
      if (!json) throw new Error("rules must be JSON");
      const local = toHex(await rulesHash(json));
      const amendments = await fetchAmendments(rpcUrl, programId, pos[1]);
      const hist = checkHistory(m, amendments);
      printMarket(pos[1], m, (json as any).outcomes);
      console.log(`${C.b}Rules history${C.x}`);
      console.log(`  v1  ${hist.originalHash}  ${iso(m.createdTs)}`);
      for (const a of amendments) console.log(`  v${a.version}  ${a.newRulesHash}  ${iso(a.ts)}  ${a.newRulesUri}`);
      console.log(`${C.b}Checks${C.x}`);
      const ok = (b: boolean, s: string) => {
        console.log(`  ${b ? C.g + "PASS" : C.r + "FAIL"}${C.x} ${s}`);
        return b;
      };
      const a = ok(
        local === m.rulesHash,
        `rules file hash ${local.slice(0, 16)}... ${local === m.rulesHash ? "matches" : "does NOT match"} on-chain v${
          m.version
        }`
      );
      const b = ok(
        hist.ok,
        hist.ok
          ? `amendment chain unbroken (${amendments.length} amendment${
              amendments.length === 1 ? "" : "s"
            }, all before close)`
          : hist.problems.join("; ")
      );
      const prior = [hist.originalHash, ...amendments.map((x) => x.newRulesHash)].indexOf(local);
      if (local !== m.rulesHash && prior >= 0)
        console.log(`  ${C.y}note${C.x} this file is rules v${prior + 1}, not the current version`);
      const terms = checkParams(m, json);
      let p = true;
      if (!terms.fail.length && !terms.warn.length)
        ok(true, "rules file agrees with the on-chain close, resolve-by, parties, window and bond");
      for (const x of terms.fail) p = ok(false, x) && p;
      for (const x of terms.warn) console.log(`  ${C.y}WARN${C.x} ${x}`);
      console.log();
      printLint(lintRules(json as any));
      process.exitCode = a && b && p ? 0 : 3;
      return;
    }
    case "create": {
      const { client, payer, anchor } = await anchorClient();
      const { PublicKey } = await import("@solana/web3.js");
      const { json } = await readRules(need("rules"));
      if (!json || typeof json !== "object") throw new Error("create needs a JSON rules file (an object)");
      const lint = lintRules(json as any);
      printLint(lint);
      if (lint.findings.some((f) => f.severity === "error") && !opt.force)
        throw new Error("Rules have errors. Fix them or pass --force.");
      const bondSol = Number(need("bond"));
      if (!Number.isFinite(bondSol) || bondSol <= 0)
        throw new Error(`--bond must be a positive number of SOL (got "${opt.bond}")`);
      if (!/^\d+$/.test(need("id"))) throw new Error(`--id must be a whole number (got "${opt.id}")`);
      const params = {
        marketId: BigInt(opt.id),
        rules: json,
        rulesUri: need("uri"),
        outcomeCount: opt.outcomes !== undefined ? whole("outcomes", 2) : Number((json as any).outcomes?.length ?? 2),
        closeTs: timeArg("close"),
        resolveByTs: timeArg("resolve-by"),
        challengeWindow: whole("window", 1),
        bondLamports: BigInt(Math.round(bondSol * 1e9)),
        resolver: new PublicKey(need("resolver")),
        arbiter: new PublicKey(need("arbiter")),
      };
      // The rules hash only covers the file. Refuse to commit a file that contradicts the terms being sent on-chain.
      const terms = checkParams(
        { ...params, creator: payer.publicKey.toBase58(), resolver: opt.resolver, arbiter: opt.arbiter },
        json
      );
      for (const x of [...terms.fail, ...terms.warn]) console.log(`${C.y}mismatch${C.x} ${x}`);
      if ((terms.fail.length || terms.warn.length) && !opt["allow-mismatch"])
        throw new Error(
          "The rules file disagrees with the on-chain terms above. Fix the file or the flags, or pass --allow-mismatch."
        );
      const { market, sig } = await client.createMarket(payer, params);
      console.log(`market ${market.toBase58()}\ntx     ${sig}`);
      void anchor;
      return;
    }
    case "amend": {
      const { client, payer } = await anchorClient();
      const { PublicKey } = await import("@solana/web3.js");
      const { json } = await readRules(need("rules"));
      if (!json || typeof json !== "object") throw new Error("amend needs a JSON rules file (an object)");
      if (!pos[1]) throw new Error("amend needs a market address");
      const r = await client.amendRules(payer, new PublicKey(pos[1]), json, need("uri"), opt.reason ?? "");
      console.log(`amendment ${r.amendment.toBase58()}\ntx        ${r.sig}`);
      return;
    }
    case "propose":
    case "challenge":
    case "arbitrate":
    case "expire":
    case "finalize": {
      const { client, payer } = await anchorClient();
      const { PublicKey } = await import("@solana/web3.js");
      if (!pos[1]) throw new Error(`${cmd} needs a market address`);
      const mk = new PublicKey(pos[1]);
      const out = cmd === "finalize" || cmd === "expire" ? 0 : outcomeArg();
      const sig =
        cmd === "propose"
          ? await client.propose(payer, mk, out, opt.evidence ?? "", opt["evidence-uri"] ?? "")
          : cmd === "challenge"
          ? await client.challenge(payer, mk, out, opt.evidence ?? "", opt["evidence-uri"] ?? "")
          : cmd === "arbitrate"
          ? await client.arbitrate(payer, mk, out)
          : cmd === "expire"
          ? await client.expireDispute(mk)
          : await client.finalize(mk);
      console.log(`tx ${sig}`);
      return;
    }
    default:
      console.log(HELP);
  }
}

main().catch((e) => {
  console.error(`${C.r}error:${C.x} ${e.message ?? e}`);
  process.exitCode = 1;
});

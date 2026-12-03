// Rulebond viewer: read-only, no wallet. Loads a market from any RPC (or the
// recorded demo), shows its timeline, re-hashes the rules, checks the
// amendment chain, grades the rules and recomputes the answer from the source.
import {
  decodeMarket,
  decodeAmendment,
  fetchMarket,
  fetchAmendments,
  checkHistory,
  checkParams,
  MarketView,
  AmendmentView,
  OUTCOME_VOID,
  NONE_OUTCOME,
} from "../sdk/decode";
import { rulesHash, toHex } from "../sdk/canonical";
import { lintRules, lintText, LintResult } from "../sdk/lint";
import { evaluate } from "../sdk/evaluate";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: unknown) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const iso = (t: number) =>
  t ? new Date(t * 1000).toISOString().replace(".000", "").replace("T", " ").replace("Z", " UTC") : "";
const short = (s: string) => `${s.slice(0, 4)}…${s.slice(-4)}`;
const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const RPCS: Record<string, string> = { devnet: "https://api.devnet.solana.com", localnet: "http://127.0.0.1:8899" };
const DEFAULT_PROGRAM = "DG4jho3Ts5tCumahADQrYuj4NDqNHqACx5Yu2b8ZTBFq";

interface Loaded {
  address: string;
  m: MarketView;
  amendments: AmendmentView[];
  source: string;
  rules?: any;
  evidenceRaw?: string;
}
let current: Loaded | null = null;

function outcomeLabel(i: number, rules?: any) {
  if (i === NONE_OUTCOME) return "—";
  if (i === OUTCOME_VOID) return "VOID";
  return rules?.outcomes?.[i] ? `${rules.outcomes[i]}` : `#${i}`;
}

function gradeHtml(r: LintResult) {
  const cls = r.grade <= "B" ? "ok" : r.grade === "C" ? "warn" : "bad";
  const rows = r.findings
    .map(
      (f) =>
        `<li class="${f.severity}"><b>${esc(f.code)}</b> ${esc(f.message)}<div class="fix">Fix: ${esc(
          f.fix
        )}</div></li>`
    )
    .join("");
  return `<div class="grade ${cls}">${r.grade}<small>${r.score}/100</small></div>${
    rows ? `<ul class="findings">${rows}</ul>` : `<p class="okline">No findings. Every settlement case is covered.</p>`
  }`;
}

function render(l: Loaded) {
  renderMarket(l);
  $("checks").hidden = false;
  $("verifyOut").innerHTML = "";
  $("recomputeOut").innerHTML = "";
  if (l.rules) {
    ($("rulesInput") as HTMLTextAreaElement).value = JSON.stringify(l.rules, null, 2);
    void verifyRules();
  }
}

function renderMarket(l: Loaded) {
  const { m, amendments, rules } = l;
  const now = Date.now() / 1000;
  const steps: [string, number, string][] = [
    ["Rules committed", m.createdTs, `v1 hash ${short(amendments[0]?.prevRulesHash ?? m.rulesHash)}`],
    ...amendments.map(
      (a) =>
        [`Amended to v${a.version}`, a.ts, `${short(a.prevRulesHash)} → ${short(a.newRulesHash)}`] as [
          string,
          number,
          string
        ]
    ),
    [
      "Trading closed · rules frozen",
      m.closeTs <= now || m.state !== "Open" ? m.closeTs : 0,
      `closes ${iso(m.closeTs)}`,
    ],
    [
      "Outcome proposed",
      m.proposedTs,
      m.proposedTs
        ? `${outcomeLabel(m.proposedOutcome, rules)} by ${short(m.proposer)} · bond ${Number(m.bondLamports) / 1e9} SOL`
        : `resolver ${short(m.resolver)} by ${iso(m.resolveByTs)}`,
    ],
    ...(m.challengedTs
      ? [
          [
            "Challenged",
            m.challengedTs,
            `${outcomeLabel(m.challengeOutcome, rules)} by ${short(m.challenger)} · same bond`,
          ] as [string, number, string],
        ]
      : []),
    [
      "Final",
      m.finalizedTs,
      m.finalizedTs
        ? `${outcomeLabel(m.finalOutcome, rules)}${m.challengedTs ? " · ruled by arbiter" : " · unchallenged"}`
        : `window ${m.challengeWindow}s after proposal`,
    ],
  ];
  $("market").innerHTML = `
    <div class="head">
      <div><div class="label">Market</div><div class="addr">${esc(l.address)}</div></div>
      <span class="state s-${m.state.toLowerCase()}">${m.state}${
    m.state === "Final" ? `: ${esc(outcomeLabel(m.finalOutcome, rules))}` : ""
  }</span>
    </div>
    ${rules?.question ? `<h2>${esc(rules.question)}</h2>` : ""}
    <p class="src">${esc(l.source)}</p>
    <ol class="timeline">${steps
      .map(
        ([t, ts, s]) =>
          `<li class="${ts ? "done" : ""}"><b>${esc(t)}</b><span>${ts ? iso(ts) : "pending"}</span><em>${esc(
            s
          )}</em></li>`
      )
      .join("")}</ol>
    <div class="grid">
      <div><div class="label">Resolver</div><code>${esc(m.resolver)}</code></div>
      <div><div class="label">Arbiter</div><code>${esc(m.arbiter)}</code></div>
      <div><div class="label">Bond</div>${Number(m.bondLamports) / 1e9} SOL</div>
      <div><div class="label">Challenge window</div>${m.challengeWindow}s</div>
      <div class="wide"><div class="label">Current rules hash (v${m.version})</div><code>${esc(
    m.rulesHash
  )}</code></div>
      ${
        m.proposedTs
          ? `<div class="wide"><div class="label">Resolver evidence hash</div><code>${esc(m.evidenceHash)}</code></div>`
          : ""
      }
    </div>`;
}

async function verifyRules() {
  if (!current) return;
  const txt = ($("rulesInput") as HTMLTextAreaElement).value.trim();
  let json: any;
  try {
    json = JSON.parse(txt);
  } catch {
    json = null;
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) {
    $("verifyOut").innerHTML = `<p class="bad">Paste the rules JSON file (an object).</p>`;
    return;
  }
  const h = toHex(await rulesHash(json));
  const { m, amendments } = current;
  const hist = checkHistory(m, amendments);
  const terms = checkParams(m, json);
  const versions = [hist.originalHash, ...amendments.map((a) => a.newRulesHash)];
  const idx = versions.indexOf(h);
  const pass = (ok: boolean, s: string) =>
    `<li class="${ok ? "pass" : "fail"}">${ok ? "PASS" : "FAIL"} <span>${esc(s)}</span></li>`;
  if (idx >= 0 && current.rules !== json) {
    current.rules = json;
    renderMarket(current);
  } else current.rules = json;
  $("verifyOut").innerHTML = `<ul class="checks">
    ${pass(
      h === m.rulesHash,
      h === m.rulesHash
        ? `This file is the current rules (v${m.version}).`
        : idx >= 0
        ? `This file is rules v${idx + 1}, not the current v${m.version}.`
        : "This file matches no version on-chain."
    )}
    ${pass(
      hist.ok,
      hist.ok
        ? `Amendment chain is unbroken: ${amendments.length} amendment(s), all before close.`
        : hist.problems.join("; ")
    )}
    ${
      terms.fail.length || terms.warn.length
        ? ""
        : pass(true, "The rules file agrees with the on-chain close, resolve-by, parties, window and bond.")
    }
    ${terms.fail.map((x) => pass(false, x)).join("")}
    ${terms.warn.map((x) => `<li class="warn">WARN <span>${esc(x)}</span></li>`).join("")}
    </ul>
    <table class="hist"><tr><th>Version</th><th>Hash</th><th>When</th></tr>
    <tr class="${idx === 0 ? "me" : ""}"><td>v1</td><td><code>${hist.originalHash}</code></td><td>${iso(
    m.createdTs
  )}</td></tr>
    ${amendments
      .map(
        (a, i) =>
          `<tr class="${idx === i + 1 ? "me" : ""}"><td>v${a.version}</td><td><code>${
            a.newRulesHash
          }</code></td><td>${iso(a.ts)}</td></tr>`
      )
      .join("")}</table>
    <h3>Settlement risk grade</h3>${gradeHtml(lintRules(json))}`;
}

async function recompute() {
  if (!current?.rules) {
    $("recomputeOut").innerHTML = `<p class="bad">Load or paste the rules first.</p>`;
    return;
  }
  $("recomputeOut").innerHTML = `<p>Fetching ${esc(current.rules.primary_source?.url ?? "")} …</p>`;
  try {
    const recorded = current.evidenceRaw;
    const e = await evaluate(
      current.rules,
      recorded && ($("useRecorded") as HTMLInputElement).checked ? async () => recorded : undefined
    );
    const match = e.evidenceHash === current.m.evidenceHash;
    $("recomputeOut").innerHTML = `<ul class="checks">
      <li class="pass">VALUE <span>${esc(e.value)} ${esc(e.operator)} ${esc(e.threshold)} → ${e.holds} → <b>${esc(
      e.outcome
    )}</b></span></li>
      ${
        current.m.proposedTs
          ? `<li class="${match ? "pass" : "fail"}">${match ? "PASS" : "FAIL"} <span>Source response hash ${short(
              e.evidenceHash
            )} ${match ? "matches" : "does not match"} the resolver's on-chain evidence.</span></li>`
          : ""
      }
      ${
        current.m.state === "Final"
          ? `<li class="${e.outcomeIndex === current.m.finalOutcome ? "pass" : "fail"}">${
              e.outcomeIndex === current.m.finalOutcome ? "PASS" : "FAIL"
            } <span>Recomputed outcome ${
              e.outcomeIndex === current.m.finalOutcome ? "equals" : "differs from"
            } the final on-chain outcome.</span></li>`
          : ""
      }
    </ul>`;
  } catch (err: any) {
    $("recomputeOut").innerHTML = `<p class="bad">${esc(err.message ?? err)}</p>`;
  }
}

async function loadLive() {
  const address = ($("addr") as HTMLInputElement).value.trim();
  const sel = ($("cluster") as HTMLSelectElement).value;
  const rpcUrl = sel === "custom" ? ($("rpc") as HTMLInputElement).value.trim() : RPCS[sel];
  const programId = ($("program") as HTMLInputElement).value.trim() || DEFAULT_PROGRAM;
  $("market").innerHTML = `<p>Loading…</p>`;
  try {
    if (!rpcUrl)
      throw new Error(
        sel === "custom" ? "Enter an RPC URL." : `Unknown cluster "${sel}". Pick devnet, localnet or a custom RPC.`
      );
    const r = await fetchMarket(rpcUrl, address);
    if (!r) throw new Error("No account at that address on this cluster.");
    if (r.owner !== programId) throw new Error(`That account belongs to ${r.owner}, not the Rulebond program.`);
    const amendments = await fetchAmendments(rpcUrl, programId, address);
    let rules: any;
    if (/^https:\/\//.test(r.market.rulesUri)) {
      try {
        rules = await (await fetch(r.market.rulesUri)).json();
      } catch {
        /* user can paste */
      }
    }
    current = { address, m: r.market, amendments, source: `Live from ${rpcUrl}`, rules };
    ($("useRecordedRow") as HTMLElement).hidden = true;
    render(current);
  } catch (e: any) {
    $("market").innerHTML = `<p class="bad">${esc(e.message ?? e)}</p>`;
  }
}

async function loadDemo() {
  const s = await (await fetch("demo/snapshot.json")).json();
  const m = await decodeMarket(b64(s.market.data));
  const amendments = (await Promise.all(s.amendments.map((a: any) => decodeAmendment(b64(a.data))))).sort(
    (a, b) => a.version - b.version
  );
  current = {
    address: s.market.address,
    m,
    amendments,
    source: `Recorded: ${s.cluster} run of scripts/demo.ts at ${s.recorded_at
      .replace("T", " ")
      .slice(0, 19)} UTC. Account bytes exactly as returned by the RPC.`,
    rules: s.rules.v2,
    evidenceRaw: s.evidence.raw,
  };
  ($("useRecordedRow") as HTMLElement).hidden = false;
  render(current);
}

function lintBox() {
  const txt = ($("lintInput") as HTMLTextAreaElement).value.trim();
  if (!txt) return;
  let r: LintResult;
  try {
    r = lintRules(JSON.parse(txt));
  } catch {
    r = lintText(txt);
  }
  $("lintOut").innerHTML = gradeHtml(r);
}

$("cluster").addEventListener("change", () => {
  $("rpcRow").hidden = ($("cluster") as HTMLSelectElement).value !== "custom";
});
$("loadBtn").addEventListener("click", loadLive);
$("demoBtn").addEventListener("click", loadDemo);
$("verifyBtn").addEventListener("click", verifyRules);
$("recomputeBtn").addEventListener("click", recompute);
$("lintBtn").addEventListener("click", lintBox);
$("lintSample").addEventListener("click", () => {
  ($("lintInput") as HTMLTextAreaElement).value =
    "This market resolves YES if the price of SOL is above $75 at noon on December 31.\nThe resolution source will be a credible major exchange. The team may clarify these\nrules at its discretion if something unexpected happens.";
  lintBox();
});
const q = new URLSearchParams(location.search);
if (q.get("market")) {
  ($("addr") as HTMLInputElement).value = q.get("market")!;
  if (q.get("cluster")) ($("cluster") as HTMLSelectElement).value = q.get("cluster")!;
  void loadLive();
} else if (q.get("demo") !== null) void loadDemo();

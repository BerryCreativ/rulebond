"use strict";
(() => {
  // sdk/canonical.ts
  function canonicalJson(value) {
    if (value === null || typeof value !== "object") {
      if (typeof value === "number" && !Number.isFinite(value)) {
        throw new Error("Non-finite numbers are not allowed in rules");
      }
      if (value === void 0) throw new Error("undefined is not allowed in rules");
      return JSON.stringify(value);
    }
    if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
    const obj = value;
    const keys = Object.keys(obj).filter((k) => obj[k] !== void 0).sort();
    return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(obj[k])).join(",") + "}";
  }
  async function sha256(bytes) {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) throw new Error("WebCrypto is required (Node 19+ or any modern browser)");
    return new Uint8Array(await subtle.digest("SHA-256", bytes));
  }
  async function rulesHash(rules) {
    return sha256(new TextEncoder().encode(canonicalJson(rules)));
  }
  function toHex(b) {
    return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  }

  // sdk/decode.ts
  var B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  function bs58encode(bytes) {
    let zeros = 0;
    while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
    const digits = [];
    for (const byte of bytes) {
      let carry = byte;
      for (let j = 0; j < digits.length; j++) {
        carry += digits[j] << 8;
        digits[j] = carry % 58;
        carry = carry / 58 | 0;
      }
      while (carry) {
        digits.push(carry % 58);
        carry = carry / 58 | 0;
      }
    }
    return "1".repeat(zeros) + digits.reverse().map((d) => B58[d]).join("");
  }
  function bs58decode(s) {
    const bytes = [];
    for (const ch of s) {
      let carry = B58.indexOf(ch);
      if (carry < 0) throw new Error("Invalid base58");
      for (let j = 0; j < bytes.length; j++) {
        carry += bytes[j] * 58;
        bytes[j] = carry & 255;
        carry >>= 8;
      }
      while (carry) {
        bytes.push(carry & 255);
        carry >>= 8;
      }
    }
    for (const ch of s) {
      if (ch !== "1") break;
      bytes.push(0);
    }
    return new Uint8Array(bytes.reverse());
  }
  var STATES = ["Open", "Proposed", "Disputed", "Final"];
  var OUTCOME_VOID = 255;
  var NONE_OUTCOME = 254;
  var Reader = class {
    constructor(b) {
      this.b = b;
      this.o = 0;
      this.dv = () => new DataView(this.b.buffer, this.b.byteOffset, this.b.byteLength);
    }
    bytes(n) {
      if (this.o + n > this.b.length) throw new Error("Account data too short");
      const r = this.b.slice(this.o, this.o + n);
      this.o += n;
      return r;
    }
    u8() {
      return this.bytes(1)[0];
    }
    u16() {
      const v = this.dv().getUint16(this.o, true);
      this.o += 2;
      return v;
    }
    u32() {
      const v = this.dv().getUint32(this.o, true);
      this.o += 4;
      return v;
    }
    u64() {
      const v = this.dv().getBigUint64(this.o, true);
      this.o += 8;
      return v;
    }
    i64() {
      const v = this.dv().getBigInt64(this.o, true);
      this.o += 8;
      return Number(v);
    }
    pk() {
      return bs58encode(this.bytes(32));
    }
    hex32() {
      return toHex(this.bytes(32));
    }
    str() {
      const n = this.u32();
      return new TextDecoder().decode(this.bytes(n));
    }
  };
  async function discriminator(name) {
    return (await sha256(new TextEncoder().encode(`account:${name}`))).slice(0, 8);
  }
  async function checkDisc(data, name) {
    const d = await discriminator(name);
    for (let i = 0; i < 8; i++) if (data[i] !== d[i]) throw new Error(`Not a Rulebond ${name} account`);
  }
  async function decodeMarket(data) {
    await checkDisc(data, "Market");
    const r = new Reader(data);
    r.bytes(8);
    return {
      creator: r.pk(),
      marketId: r.u64(),
      resolver: r.pk(),
      arbiter: r.pk(),
      rulesHash: r.hex32(),
      rulesUri: r.str(),
      outcomeCount: r.u8(),
      closeTs: r.i64(),
      resolveByTs: r.i64(),
      challengeWindow: r.i64(),
      bondLamports: r.u64(),
      version: r.u16(),
      state: STATES[r.u8()],
      createdTs: r.i64(),
      lastAmendedTs: r.i64(),
      proposer: r.pk(),
      proposedOutcome: r.u8(),
      evidenceHash: r.hex32(),
      evidenceUri: r.str(),
      proposedTs: r.i64(),
      challenger: r.pk(),
      challengeOutcome: r.u8(),
      challengeEvidenceHash: r.hex32(),
      challengeEvidenceUri: r.str(),
      challengedTs: r.i64(),
      finalOutcome: r.u8(),
      finalizedTs: r.i64(),
      bump: r.u8()
    };
  }
  async function decodeAmendment(data) {
    await checkDisc(data, "Amendment");
    const r = new Reader(data);
    r.bytes(8);
    return {
      market: r.pk(),
      version: r.u16(),
      prevRulesHash: r.hex32(),
      newRulesHash: r.hex32(),
      newRulesUri: r.str(),
      reasonHash: r.hex32(),
      ts: r.i64(),
      bump: r.u8()
    };
  }
  async function rpc(url, method, params) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
    });
    const j = await res.json();
    if (j.error) throw new Error(`${method}: ${j.error.message}`);
    return j.result;
  }
  var b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  async function fetchMarket(url, address) {
    const r = await rpc(url, "getAccountInfo", [address, { encoding: "base64", commitment: "confirmed" }]);
    if (!r?.value) return null;
    return { market: await decodeMarket(b64(r.value.data[0])), owner: r.value.owner };
  }
  async function fetchAmendments(url, programId, market) {
    const disc = await discriminator("Amendment");
    const res = await rpc(url, "getProgramAccounts", [
      programId,
      {
        encoding: "base64",
        commitment: "confirmed",
        filters: [{ memcmp: { offset: 0, bytes: bs58encode(disc) } }, { memcmp: { offset: 8, bytes: market } }]
      }
    ]);
    const list = await Promise.all(res.map((a) => decodeAmendment(b64(a.account.data[0]))));
    return list.sort((a, b) => a.version - b.version);
  }
  function checkHistory(m, amendments, v1Hash) {
    const problems = [];
    let expected = 2;
    for (const a of amendments) {
      if (a.version !== expected) problems.push(`missing amendment v${expected}`);
      expected = a.version + 1;
    }
    for (let i = 1; i < amendments.length; i++)
      if (amendments[i].prevRulesHash !== amendments[i - 1].newRulesHash)
        problems.push(`v${amendments[i].version} does not follow v${amendments[i - 1].version}`);
    const last = amendments[amendments.length - 1];
    if (last && last.newRulesHash !== m.rulesHash)
      problems.push("latest amendment does not match the market's current hash");
    if (amendments.length + 1 !== m.version)
      problems.push(`market is v${m.version} but ${amendments.length + 1} versions were found`);
    if (v1Hash && amendments[0] && amendments[0].prevRulesHash !== v1Hash)
      problems.push("v1 hash does not match the first amendment");
    const amendedAfterClose = amendments.filter((a) => a.ts >= m.closeTs);
    if (amendedAfterClose.length) problems.push("an amendment is dated after close");
    return { ok: problems.length === 0, problems, originalHash: amendments[0]?.prevRulesHash ?? m.rulesHash };
  }
  var isKey = (s) => {
    if (typeof s !== "string" || s.length < 32 || s.length > 44) return false;
    try {
      const b = bs58decode(s);
      return b.length === 32 && bs58encode(b) === s;
    } catch {
      return false;
    }
  };
  var isoSecs = (s) => typeof s === "string" ? Math.floor(Date.parse(s) / 1e3) : NaN;
  function checkParams(t, rules) {
    const fail = [], warn = [];
    if (!rules || typeof rules !== "object") return { fail, warn };
    const when = (label, v, chain) => {
      const ts = isoSecs(v);
      if (Number.isNaN(ts)) return;
      if (ts !== chain)
        fail.push(
          `${label} in the rules is ${v} but on-chain it is ${new Date(chain * 1e3).toISOString().replace(".000", "")}`
        );
    };
    when("close_time", rules.close_time, t.closeTs);
    when("resolve_by", rules.resolve_by, t.resolveByTs);
    for (const [label, v, chain] of [
      ["resolver", rules.resolver, t.resolver],
      ["arbiter", rules.arbiter, t.arbiter],
      ["creator", rules.creator, t.creator]
    ]) {
      if (chain !== void 0 && isKey(v) && v !== chain)
        fail.push(`${label} in the rules is ${v} but on-chain it is ${chain}`);
    }
    if (Array.isArray(rules.outcomes) && rules.outcomes.length !== t.outcomeCount)
      fail.push(`the rules list ${rules.outcomes.length} outcomes but the market has ${t.outcomeCount}`);
    if (typeof rules.challenge_window_hours === "number" && Math.round(rules.challenge_window_hours * 3600) !== t.challengeWindow)
      warn.push(
        `challenge window in the rules is ${rules.challenge_window_hours}h but on-chain it is ${t.challengeWindow}s`
      );
    if (typeof rules.bond_sol === "number" && BigInt(Math.round(rules.bond_sol * 1e9)) !== t.bondLamports)
      warn.push(`bond in the rules is ${rules.bond_sol} SOL but on-chain it is ${Number(t.bondLamports) / 1e9} SOL`);
    return { fail, warn };
  }

  // sdk/lint.ts
  var PENALTY = { error: 25, warn: 8, info: 2 };
  var OPERATORS = [">", ">=", "<", "<=", "==", "!="];
  var SUBJECTIVE_WORDS = [
    "significant",
    "significantly",
    "major",
    "substantial",
    "substantially",
    "officially",
    "widely",
    "credible",
    "approximately",
    "around",
    "roughly",
    "likely",
    "generally",
    "reasonable",
    "consensus",
    "meaningful",
    "at the discretion",
    "sole discretion"
  ];
  var ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
  function f(code, severity, message, fix) {
    return { code, severity, message, fix };
  }
  function grade(score, hasError) {
    let g = score >= 90 ? "A" : score >= 80 ? "B" : score >= 65 ? "C" : score >= 50 ? "D" : "F";
    if (hasError && (g === "A" || g === "B")) g = "C";
    return g;
  }
  function findSubjective(text) {
    const lower = ` ${text.toLowerCase()} `;
    return SUBJECTIVE_WORDS.filter((w) => new RegExp(`[^a-z]${w.replace(/ /g, "\\s+")}[^a-z]`).test(lower));
  }
  function finish(findings) {
    const score = Math.max(0, 100 - findings.reduce((s, x) => s + PENALTY[x.severity], 0));
    return {
      grade: grade(
        score,
        findings.some((x) => x.severity === "error")
      ),
      score,
      findings
    };
  }
  function lintRules(input) {
    const out = [];
    const spec = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    if (typeof spec.question !== "string" || spec.question.trim().length < 10)
      out.push(f("R001", "error", "No clear question.", "State the question in one full sentence."));
    const outcomes = (Array.isArray(spec.outcomes) ? spec.outcomes : []).filter(
      (o) => typeof o === "string"
    );
    if (Array.isArray(spec.outcomes) && outcomes.length !== spec.outcomes.length)
      out.push(f("R002", "error", "Outcomes must be a list of text names.", 'Use names like ["YES","NO"].'));
    else if (outcomes.length < 2)
      out.push(f("R002", "error", "Fewer than two outcomes.", 'List every outcome, e.g. ["YES","NO"].'));
    if (new Set(outcomes.map((o) => o.trim().toUpperCase())).size !== outcomes.length)
      out.push(f("R003", "error", "Duplicate outcome names.", "Give each outcome a unique name."));
    for (const [k, v] of [
      ["close_time", spec.close_time],
      ["resolve_by", spec.resolve_by]
    ]) {
      if (!v)
        out.push(f("R010", "error", `${k} is missing.`, `Add ${k} as ISO-8601 with a zone, e.g. 2026-12-31T17:00:00Z.`));
      else if (!ISO_WITH_ZONE.test(v))
        out.push(
          f("R011", "error", `${k} "${v}" has no explicit time zone.`, "Use ISO-8601 with Z or an offset like -05:00.")
        );
    }
    if (spec.close_time && spec.resolve_by && ISO_WITH_ZONE.test(spec.close_time) && ISO_WITH_ZONE.test(spec.resolve_by)) {
      if (Date.parse(spec.resolve_by) <= Date.parse(spec.close_time))
        out.push(
          f(
            "R012",
            "error",
            "resolve_by is not after close_time.",
            "Give the resolver time after close to post an answer."
          )
        );
    }
    const ps = spec.primary_source;
    if (!ps || !ps.url)
      out.push(f("R020", "error", "No primary source URL.", "Name the exact page or API the answer comes from."));
    else {
      if (!/^https:\/\//.test(ps.url))
        out.push(f("R021", "warn", "Primary source is not an https URL.", "Use the https address."));
      if (!ps.field && !ps.path)
        out.push(
          f(
            "R022",
            "warn",
            "Primary source does not say which field or number is read.",
            "Name the field, e.g. 'close' of the 1m candle."
          )
        );
      if (ps.path && !ps.expect)
        out.push(
          f(
            "R025",
            "info",
            "Machine-readable source has no record check.",
            "Add primary_source.expect (e.g. the candle close time) so the answer cannot be computed from the wrong record."
          )
        );
      if (ps.path && !ps.not_before)
        out.push(
          f(
            "R026",
            "info",
            "Machine-readable source has no not_before time.",
            "Add primary_source.not_before so nobody reads the value before it is final."
          )
        );
      if (ps.not_before && !ISO_WITH_ZONE.test(ps.not_before))
        out.push(
          f(
            "R027",
            "error",
            `not_before "${ps.not_before}" has no explicit time zone.`,
            "Use ISO-8601 with Z or an offset."
          )
        );
    }
    if (!spec.fallback_source || !spec.fallback_source.url)
      out.push(f("R023", "warn", "No fallback source.", "Name a second source used only if the first is down."));
    if (!spec.edge_cases?.source_unavailable)
      out.push(
        f(
          "R024",
          "warn",
          "No rule for when the source is unavailable.",
          "Say what happens if no source publishes by resolve_by."
        )
      );
    const c = spec.condition;
    if (c) {
      if (!c.operator || !OPERATORS.includes(c.operator))
        out.push(
          f(
            "R030",
            "error",
            `Comparison operator "${c.operator ?? ""}" is missing or unclear.`,
            "Use one of > >= < <= == !=."
          )
        );
      if (c.threshold === void 0 || c.threshold === "")
        out.push(f("R031", "error", "No threshold value.", "Give the exact number that decides the market."));
      if (c.precision === void 0 || c.precision === "")
        out.push(
          f(
            "R032",
            "warn",
            "No precision or rounding rule.",
            "Say how many decimals count and whether values are rounded or truncated."
          )
        );
      if (!c.observation)
        out.push(
          f(
            "R033",
            "warn",
            "No observation time or window.",
            "Say exactly which print counts, e.g. the 1m candle closing at 17:00:00Z."
          )
        );
      if ((c.operator === ">" || c.operator === "<") && !spec.edge_cases?.tie)
        out.push(
          f(
            "R034",
            "warn",
            "Strict comparison but no tie rule.",
            "Say which outcome wins if the value equals the threshold."
          )
        );
    } else {
      out.push(
        f("R035", "info", "No machine-readable condition.", "Add a condition block so anyone can recompute the answer.")
      );
    }
    if (!spec.edge_cases?.event_cancelled && !spec.edge_cases?.postponed)
      out.push(
        f(
          "R036",
          "warn",
          "No rule for cancellation or postponement.",
          "Say what happens if the event is cancelled or delayed."
        )
      );
    const words = findSubjective(
      `${typeof spec.question === "string" ? spec.question : ""} ${typeof spec.text === "string" ? spec.text : ""}`
    );
    for (const w2 of words)
      out.push(f("R040", "warn", `Subjective wording: "${w2}".`, "Replace it with a measurable test."));
    if (!spec.resolver) out.push(f("R050", "error", "No resolver named.", "Name who posts the answer."));
    if (!spec.arbiter) out.push(f("R051", "error", "No arbiter named.", "Name who decides a challenge."));
    if (spec.resolver && spec.arbiter && spec.resolver === spec.arbiter)
      out.push(f("R052", "error", "Resolver and arbiter are the same party.", "Use an independent arbiter."));
    if (spec.creator && spec.resolver && spec.creator === spec.resolver)
      out.push(f("R053", "info", "Creator is also the resolver.", "Fine for small markets; disclose it to traders."));
    const w = spec.challenge_window_hours;
    if (w === void 0)
      out.push(f("R054", "warn", "No challenge window stated.", "State the challenge window in hours."));
    else if (w < 1) out.push(f("R055", "error", "Challenge window under 1 hour.", "Give challengers at least 24 hours."));
    else if (w < 24)
      out.push(
        f("R056", "warn", `Challenge window is ${w}h (under 24h).`, "24h or more lets people in every time zone respond.")
      );
    if (spec.bond_sol === void 0 || spec.bond_sol <= 0)
      out.push(f("R057", "warn", "No bond size stated.", "State the bond so challengers know the cost."));
    return finish(out);
  }
  function lintText(text) {
    const out = [];
    const t = text.toLowerCase();
    if (!/https?:\/\/\S+/.test(text))
      out.push(
        f("T001", "error", "No link to the resolution source.", "Link the exact page or API that decides the answer.")
      );
    if (!/\b(utc|gmt|et|est|edt|pt|pst|pdt|ct|cst|cdt|eastern|pacific|central)\b/.test(t) && !/[+-]\d{2}:\d{2}|\dz\b/.test(t))
      out.push(f("T002", "error", "No time zone for the deadline.", "Add a zone, e.g. 12:00 PM ET (17:00 UTC)."));
    const hasCompare = /(greater than|less than|above|below|higher than|lower than|at least|at most|exceed|or more|or less|>|<)/.test(t);
    if (hasCompare && !/(equal|exactly|tie|or more|or less|at least|at most|>=|<=)/.test(t))
      out.push(
        f(
          "T003",
          "warn",
          "Comparison with no rule for an exact tie.",
          "Say which side wins if the value equals the threshold."
        )
      );
    if (hasCompare && !/(decimal|round|precision|cent|significant digits|as displayed)/.test(t))
      out.push(
        f("T004", "warn", "No precision or rounding rule.", "Say how many decimals count and whether values are rounded.")
      );
    if (!/(unavailable|not available|does not publish|fails to|no data|cannot be determined|if .* is not)/.test(t))
      out.push(
        f(
          "T005",
          "warn",
          "No fallback if the source is down.",
          "Say what happens if the source does not publish in time."
        )
      );
    if (!/(cancel|postpone|delay|void|invalid|50-50|refund)/.test(t))
      out.push(
        f(
          "T006",
          "warn",
          "No rule for cancellation, postponement or an invalid market.",
          "Say what happens in each case."
        )
      );
    if (/(clarif|may update|reserve the right|at (its|our) discretion|may change)/.test(t))
      out.push(
        f(
          "T007",
          "warn",
          "Rules say they may be changed or clarified later.",
          "Lock the rules; record any change as a dated amendment."
        )
      );
    for (const w of findSubjective(text))
      out.push(f("T008", "warn", `Subjective wording: "${w}".`, "Replace it with a measurable test."));
    return finish(out);
  }

  // sdk/evaluate.ts
  function parseKeepingNumbers(raw) {
    return JSON.parse(raw, function(_k, v, ctx) {
      return typeof v === "number" && typeof ctx?.source === "string" ? ctx.source : v;
    });
  }
  var DECIMAL = /^-?\d+(\.\d+)?$/;
  function sameValue(a, b) {
    return DECIMAL.test(a) && DECIMAL.test(b) ? compareDecimal(a, b) === 0 : a === b;
  }
  function getPath(obj, path) {
    return path.split(".").filter(Boolean).reduce((o, k) => o == null ? void 0 : o[k], obj);
  }
  function toScaled(s, scale) {
    const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(s.trim());
    if (!m) throw new Error(`Not a decimal number: ${s}`);
    const frac = (m[3] ?? "").padEnd(scale, "0");
    const v = BigInt(m[2] + frac);
    return m[1] ? -v : v;
  }
  function compareDecimal(a, b) {
    const scale = Math.max((a.split(".")[1] ?? "").length, (b.split(".")[1] ?? "").length);
    const x = toScaled(a, scale), y = toScaled(b, scale);
    return x < y ? -1 : x > y ? 1 : 0;
  }
  function applyOperator(value, op, threshold) {
    const c = compareDecimal(value, threshold);
    switch (op) {
      case ">":
        return c > 0;
      case ">=":
        return c >= 0;
      case "<":
        return c < 0;
      case "<=":
        return c <= 0;
      case "==":
        return c === 0;
      case "!=":
        return c !== 0;
      default:
        throw new Error(`Unknown operator ${op}`);
    }
  }
  async function evaluate(spec, fetchText = async (u) => (await fetch(u)).text(), nowMs = Date.now()) {
    const src = spec.primary_source;
    const c = spec.condition;
    if (!src?.url || !src.path) throw new Error("rules need primary_source.url and primary_source.path to recompute");
    if (!c?.operator || c.threshold === void 0)
      throw new Error("rules need condition.operator and condition.threshold");
    if (!spec.outcomes || spec.outcomes.length !== 2) throw new Error("recompute supports binary markets");
    if (src.not_before) {
      const t = Date.parse(src.not_before);
      if (Number.isNaN(t)) throw new Error(`primary_source.not_before is not a valid time: ${src.not_before}`);
      if (nowMs < t) throw new Error(`too early: the source value is not final until ${src.not_before}`);
    }
    const raw = await fetchText(src.url);
    const evidenceHash = toHex(await sha256(new TextEncoder().encode(raw)));
    const doc = parseKeepingNumbers(raw);
    if (src.expect) {
      const got = getPath(doc, src.expect.path);
      if (!sameValue(String(got), String(src.expect.equals)))
        throw new Error(
          `source returned a different record: ${src.expect.path} is ${String(got)}, rules expect ${src.expect.equals}`
        );
    }
    const v = getPath(doc, src.path);
    if (v === void 0 || v === null) throw new Error(`path ${src.path} not found in source response`);
    const value = String(v);
    const threshold = String(c.threshold);
    const holds = applyOperator(value, c.operator, threshold);
    const outcomeIndex = holds ? 0 : 1;
    return {
      sourceUrl: src.url,
      evidenceHash,
      raw,
      value,
      operator: c.operator,
      threshold,
      holds,
      outcomeIndex,
      outcome: spec.outcomes[outcomeIndex]
    };
  }

  // docs/app.ts
  var $ = (id) => document.getElementById(id);
  var esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  var iso = (t) => t ? new Date(t * 1e3).toISOString().replace(".000", "").replace("T", " ").replace("Z", " UTC") : "";
  var short = (s) => `${s.slice(0, 4)}\u2026${s.slice(-4)}`;
  var b642 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  var RPCS = { devnet: "https://api.devnet.solana.com", localnet: "http://127.0.0.1:8899" };
  var DEFAULT_PROGRAM = "DG4jho3Ts5tCumahADQrYuj4NDqNHqACx5Yu2b8ZTBFq";
  var current = null;
  function outcomeLabel(i, rules) {
    if (i === NONE_OUTCOME) return "\u2014";
    if (i === OUTCOME_VOID) return "VOID";
    return rules?.outcomes?.[i] ? `${rules.outcomes[i]}` : `#${i}`;
  }
  function gradeHtml(r) {
    const cls = r.grade <= "B" ? "ok" : r.grade === "C" ? "warn" : "bad";
    const rows = r.findings.map(
      (f2) => `<li class="${f2.severity}"><b>${esc(f2.code)}</b> ${esc(f2.message)}<div class="fix">Fix: ${esc(
        f2.fix
      )}</div></li>`
    ).join("");
    return `<div class="grade ${cls}">${r.grade}<small>${r.score}/100</small></div>${rows ? `<ul class="findings">${rows}</ul>` : `<p class="okline">No findings. Every settlement case is covered.</p>`}`;
  }
  function render(l) {
    renderMarket(l);
    $("checks").hidden = false;
    $("verifyOut").innerHTML = "";
    $("recomputeOut").innerHTML = "";
    if (l.rules) {
      $("rulesInput").value = JSON.stringify(l.rules, null, 2);
      void verifyRules();
    }
  }
  function renderMarket(l) {
    const { m, amendments, rules } = l;
    const now = Date.now() / 1e3;
    const steps = [
      ["Rules committed", m.createdTs, `v1 hash ${short(amendments[0]?.prevRulesHash ?? m.rulesHash)}`],
      ...amendments.map(
        (a) => [`Amended to v${a.version}`, a.ts, `${short(a.prevRulesHash)} \u2192 ${short(a.newRulesHash)}`]
      ),
      [
        "Trading closed \xB7 rules frozen",
        m.closeTs <= now || m.state !== "Open" ? m.closeTs : 0,
        `closes ${iso(m.closeTs)}`
      ],
      [
        "Outcome proposed",
        m.proposedTs,
        m.proposedTs ? `${outcomeLabel(m.proposedOutcome, rules)} by ${short(m.proposer)} \xB7 bond ${Number(m.bondLamports) / 1e9} SOL` : `resolver ${short(m.resolver)} by ${iso(m.resolveByTs)}`
      ],
      ...m.challengedTs ? [
        [
          "Challenged",
          m.challengedTs,
          `${outcomeLabel(m.challengeOutcome, rules)} by ${short(m.challenger)} \xB7 same bond`
        ]
      ] : [],
      [
        "Final",
        m.finalizedTs,
        m.finalizedTs ? `${outcomeLabel(m.finalOutcome, rules)}${m.challengedTs ? " \xB7 ruled by arbiter" : " \xB7 unchallenged"}` : `window ${m.challengeWindow}s after proposal`
      ]
    ];
    $("market").innerHTML = `
    <div class="head">
      <div><div class="label">Market</div><div class="addr">${esc(l.address)}</div></div>
      <span class="state s-${m.state.toLowerCase()}">${m.state}${m.state === "Final" ? `: ${esc(outcomeLabel(m.finalOutcome, rules))}` : ""}</span>
    </div>
    ${rules?.question ? `<h2>${esc(rules.question)}</h2>` : ""}
    <p class="src">${esc(l.source)}</p>
    <ol class="timeline">${steps.map(
      ([t, ts, s]) => `<li class="${ts ? "done" : ""}"><b>${esc(t)}</b><span>${ts ? iso(ts) : "pending"}</span><em>${esc(
        s
      )}</em></li>`
    ).join("")}</ol>
    <div class="grid">
      <div><div class="label">Resolver</div><code>${esc(m.resolver)}</code></div>
      <div><div class="label">Arbiter</div><code>${esc(m.arbiter)}</code></div>
      <div><div class="label">Bond</div>${Number(m.bondLamports) / 1e9} SOL</div>
      <div><div class="label">Challenge window</div>${m.challengeWindow}s</div>
      <div class="wide"><div class="label">Current rules hash (v${m.version})</div><code>${esc(
      m.rulesHash
    )}</code></div>
      ${m.proposedTs ? `<div class="wide"><div class="label">Resolver evidence hash</div><code>${esc(m.evidenceHash)}</code></div>` : ""}
    </div>`;
  }
  async function verifyRules() {
    if (!current) return;
    const txt = $("rulesInput").value.trim();
    let json;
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
    const pass = (ok, s) => `<li class="${ok ? "pass" : "fail"}">${ok ? "PASS" : "FAIL"} <span>${esc(s)}</span></li>`;
    if (idx >= 0 && current.rules !== json) {
      current.rules = json;
      renderMarket(current);
    } else current.rules = json;
    $("verifyOut").innerHTML = `<ul class="checks">
    ${pass(
      h === m.rulesHash,
      h === m.rulesHash ? `This file is the current rules (v${m.version}).` : idx >= 0 ? `This file is rules v${idx + 1}, not the current v${m.version}.` : "This file matches no version on-chain."
    )}
    ${pass(
      hist.ok,
      hist.ok ? `Amendment chain is unbroken: ${amendments.length} amendment(s), all before close.` : hist.problems.join("; ")
    )}
    ${terms.fail.length || terms.warn.length ? "" : pass(true, "The rules file agrees with the on-chain close, resolve-by, parties, window and bond.")}
    ${terms.fail.map((x) => pass(false, x)).join("")}
    ${terms.warn.map((x) => `<li class="warn">WARN <span>${esc(x)}</span></li>`).join("")}
    </ul>
    <table class="hist"><tr><th>Version</th><th>Hash</th><th>When</th></tr>
    <tr class="${idx === 0 ? "me" : ""}"><td>v1</td><td><code>${hist.originalHash}</code></td><td>${iso(
      m.createdTs
    )}</td></tr>
    ${amendments.map(
      (a, i) => `<tr class="${idx === i + 1 ? "me" : ""}"><td>v${a.version}</td><td><code>${a.newRulesHash}</code></td><td>${iso(a.ts)}</td></tr>`
    ).join("")}</table>
    <h3>Settlement risk grade</h3>${gradeHtml(lintRules(json))}`;
  }
  async function recompute() {
    if (!current?.rules) {
      $("recomputeOut").innerHTML = `<p class="bad">Load or paste the rules first.</p>`;
      return;
    }
    $("recomputeOut").innerHTML = `<p>Fetching ${esc(current.rules.primary_source?.url ?? "")} \u2026</p>`;
    try {
      const recorded = current.evidenceRaw;
      const e = await evaluate(
        current.rules,
        recorded && $("useRecorded").checked ? async () => recorded : void 0
      );
      const match = e.evidenceHash === current.m.evidenceHash;
      $("recomputeOut").innerHTML = `<ul class="checks">
      <li class="pass">VALUE <span>${esc(e.value)} ${esc(e.operator)} ${esc(e.threshold)} \u2192 ${e.holds} \u2192 <b>${esc(
        e.outcome
      )}</b></span></li>
      ${current.m.proposedTs ? `<li class="${match ? "pass" : "fail"}">${match ? "PASS" : "FAIL"} <span>Source response hash ${short(
        e.evidenceHash
      )} ${match ? "matches" : "does not match"} the resolver's on-chain evidence.</span></li>` : ""}
      ${current.m.state === "Final" ? `<li class="${e.outcomeIndex === current.m.finalOutcome ? "pass" : "fail"}">${e.outcomeIndex === current.m.finalOutcome ? "PASS" : "FAIL"} <span>Recomputed outcome ${e.outcomeIndex === current.m.finalOutcome ? "equals" : "differs from"} the final on-chain outcome.</span></li>` : ""}
    </ul>`;
    } catch (err) {
      $("recomputeOut").innerHTML = `<p class="bad">${esc(err.message ?? err)}</p>`;
    }
  }
  async function loadLive() {
    const address = $("addr").value.trim();
    const sel = $("cluster").value;
    const rpcUrl = sel === "custom" ? $("rpc").value.trim() : RPCS[sel];
    const programId = $("program").value.trim() || DEFAULT_PROGRAM;
    $("market").innerHTML = `<p>Loading\u2026</p>`;
    try {
      if (!rpcUrl)
        throw new Error(
          sel === "custom" ? "Enter an RPC URL." : `Unknown cluster "${sel}". Pick devnet, localnet or a custom RPC.`
        );
      const r = await fetchMarket(rpcUrl, address);
      if (!r) throw new Error("No account at that address on this cluster.");
      if (r.owner !== programId) throw new Error(`That account belongs to ${r.owner}, not the Rulebond program.`);
      const amendments = await fetchAmendments(rpcUrl, programId, address);
      let rules;
      if (/^https:\/\//.test(r.market.rulesUri)) {
        try {
          rules = await (await fetch(r.market.rulesUri)).json();
        } catch {
        }
      }
      current = { address, m: r.market, amendments, source: `Live from ${rpcUrl}`, rules };
      $("useRecordedRow").hidden = true;
      render(current);
    } catch (e) {
      $("market").innerHTML = `<p class="bad">${esc(e.message ?? e)}</p>`;
    }
  }
  async function loadDemo() {
    const s = await (await fetch("demo/snapshot.json")).json();
    const m = await decodeMarket(b642(s.market.data));
    const amendments = (await Promise.all(s.amendments.map((a) => decodeAmendment(b642(a.data))))).sort(
      (a, b) => a.version - b.version
    );
    current = {
      address: s.market.address,
      m,
      amendments,
      source: `Recorded: ${s.cluster} run of scripts/demo.ts at ${s.recorded_at.replace("T", " ").slice(0, 19)} UTC. Account bytes exactly as returned by the RPC.`,
      rules: s.rules.v2,
      evidenceRaw: s.evidence.raw
    };
    $("useRecordedRow").hidden = false;
    render(current);
  }
  function lintBox() {
    const txt = $("lintInput").value.trim();
    if (!txt) return;
    let r;
    try {
      r = lintRules(JSON.parse(txt));
    } catch {
      r = lintText(txt);
    }
    $("lintOut").innerHTML = gradeHtml(r);
  }
  $("cluster").addEventListener("change", () => {
    $("rpcRow").hidden = $("cluster").value !== "custom";
  });
  $("loadBtn").addEventListener("click", loadLive);
  $("demoBtn").addEventListener("click", loadDemo);
  $("verifyBtn").addEventListener("click", verifyRules);
  $("recomputeBtn").addEventListener("click", recompute);
  $("lintBtn").addEventListener("click", lintBox);
  $("lintSample").addEventListener("click", () => {
    $("lintInput").value = "This market resolves YES if the price of SOL is above $75 at noon on December 31.\nThe resolution source will be a credible major exchange. The team may clarify these\nrules at its discretion if something unexpected happens.";
    lintBox();
  });
  var q = new URLSearchParams(location.search);
  if (q.get("market")) {
    $("addr").value = q.get("market");
    if (q.get("cluster")) $("cluster").value = q.get("cluster");
    void loadLive();
  } else if (q.get("demo") !== null) void loadDemo();
})();

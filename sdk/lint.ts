// Settlement-risk linter for prediction-market rules.
// Grades a rules file A-F and explains every finding, so a creator can fix
// ambiguity before traders put money in.

export type Severity = "error" | "warn" | "info";
export interface Finding {
  code: string;
  severity: Severity;
  message: string;
  fix: string;
}
export interface LintResult {
  grade: "A" | "B" | "C" | "D" | "F";
  score: number;
  findings: Finding[];
}

export interface Source {
  name?: string;
  url?: string;
  field?: string;
}
export interface RulesSpec {
  schema?: string;
  question?: string;
  outcomes?: string[];
  close_time?: string;
  resolve_by?: string;
  primary_source?: Source & { path?: string; expect?: { path: string; equals: string }; not_before?: string };
  fallback_source?: Source;
  condition?: {
    metric?: string;
    operator?: string;
    threshold?: string | number;
    precision?: string | number;
    observation?: string;
  };
  edge_cases?: {
    tie?: string;
    source_unavailable?: string;
    event_cancelled?: string;
    postponed?: string;
  };
  resolver?: string;
  arbiter?: string;
  creator?: string;
  challenge_window_hours?: number;
  bond_sol?: number;
  text?: string;
}

const PENALTY: Record<Severity, number> = { error: 25, warn: 8, info: 2 };
const OPERATORS = [">", ">=", "<", "<=", "==", "!="];
export const SUBJECTIVE_WORDS = [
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
  "sole discretion",
];

const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

function f(code: string, severity: Severity, message: string, fix: string): Finding {
  return { code, severity, message, fix };
}

function grade(score: number, hasError: boolean): LintResult["grade"] {
  let g: LintResult["grade"] = score >= 90 ? "A" : score >= 80 ? "B" : score >= 65 ? "C" : score >= 50 ? "D" : "F";
  if (hasError && (g === "A" || g === "B")) g = "C";
  return g;
}

export function findSubjective(text: string): string[] {
  const lower = ` ${text.toLowerCase()} `;
  return SUBJECTIVE_WORDS.filter((w) => new RegExp(`[^a-z]${w.replace(/ /g, "\\s+")}[^a-z]`).test(lower));
}

function finish(findings: Finding[]): LintResult {
  const score = Math.max(0, 100 - findings.reduce((s, x) => s + PENALTY[x.severity], 0));
  return {
    grade: grade(
      score,
      findings.some((x) => x.severity === "error")
    ),
    score,
    findings,
  };
}

/** Lint a structured Rulebond rules file. */
export function lintRules(input: RulesSpec): LintResult {
  const out: Finding[] = [];
  // Rules files are untrusted input: a number where text belongs must be a finding, not a crash.
  const spec: RulesSpec = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  if (typeof spec.question !== "string" || spec.question.trim().length < 10)
    out.push(f("R001", "error", "No clear question.", "State the question in one full sentence."));
  const outcomes = (Array.isArray(spec.outcomes) ? spec.outcomes : []).filter(
    (o): o is string => typeof o === "string"
  );
  if (Array.isArray(spec.outcomes) && outcomes.length !== spec.outcomes.length)
    out.push(f("R002", "error", "Outcomes must be a list of text names.", 'Use names like ["YES","NO"].'));
  else if (outcomes.length < 2)
    out.push(f("R002", "error", "Fewer than two outcomes.", 'List every outcome, e.g. ["YES","NO"].'));
  if (new Set(outcomes.map((o) => o.trim().toUpperCase())).size !== outcomes.length)
    out.push(f("R003", "error", "Duplicate outcome names.", "Give each outcome a unique name."));

  // Times
  for (const [k, v] of [
    ["close_time", spec.close_time],
    ["resolve_by", spec.resolve_by],
  ] as const) {
    if (!v)
      out.push(f("R010", "error", `${k} is missing.`, `Add ${k} as ISO-8601 with a zone, e.g. 2026-12-31T17:00:00Z.`));
    else if (!ISO_WITH_ZONE.test(v))
      out.push(
        f("R011", "error", `${k} "${v}" has no explicit time zone.`, "Use ISO-8601 with Z or an offset like -05:00.")
      );
  }
  if (
    spec.close_time &&
    spec.resolve_by &&
    ISO_WITH_ZONE.test(spec.close_time) &&
    ISO_WITH_ZONE.test(spec.resolve_by)
  ) {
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

  // Sources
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

  // Condition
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
    if (c.threshold === undefined || c.threshold === "")
      out.push(f("R031", "error", "No threshold value.", "Give the exact number that decides the market."));
    if (c.precision === undefined || c.precision === "")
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

  // Language
  const words = findSubjective(
    `${typeof spec.question === "string" ? spec.question : ""} ${typeof spec.text === "string" ? spec.text : ""}`
  );
  for (const w of words)
    out.push(f("R040", "warn", `Subjective wording: "${w}".`, "Replace it with a measurable test."));

  // Governance
  if (!spec.resolver) out.push(f("R050", "error", "No resolver named.", "Name who posts the answer."));
  if (!spec.arbiter) out.push(f("R051", "error", "No arbiter named.", "Name who decides a challenge."));
  if (spec.resolver && spec.arbiter && spec.resolver === spec.arbiter)
    out.push(f("R052", "error", "Resolver and arbiter are the same party.", "Use an independent arbiter."));
  if (spec.creator && spec.resolver && spec.creator === spec.resolver)
    out.push(f("R053", "info", "Creator is also the resolver.", "Fine for small markets; disclose it to traders."));
  const w = spec.challenge_window_hours;
  if (w === undefined)
    out.push(f("R054", "warn", "No challenge window stated.", "State the challenge window in hours."));
  else if (w < 1) out.push(f("R055", "error", "Challenge window under 1 hour.", "Give challengers at least 24 hours."));
  else if (w < 24)
    out.push(
      f("R056", "warn", `Challenge window is ${w}h (under 24h).`, "24h or more lets people in every time zone respond.")
    );
  if (spec.bond_sol === undefined || spec.bond_sol <= 0)
    out.push(f("R057", "warn", "No bond size stated.", "State the bond so challengers know the cost."));

  return finish(out);
}

/** Heuristic lint for plain-text rules copied from any market venue. */
export function lintText(text: string): LintResult {
  const out: Finding[] = [];
  const t = text.toLowerCase();
  if (!/https?:\/\/\S+/.test(text))
    out.push(
      f("T001", "error", "No link to the resolution source.", "Link the exact page or API that decides the answer.")
    );
  if (
    !/\b(utc|gmt|et|est|edt|pt|pst|pdt|ct|cst|cdt|eastern|pacific|central)\b/.test(t) &&
    !/[+-]\d{2}:\d{2}|\dz\b/.test(t)
  )
    out.push(f("T002", "error", "No time zone for the deadline.", "Add a zone, e.g. 12:00 PM ET (17:00 UTC)."));
  const hasCompare =
    /(greater than|less than|above|below|higher than|lower than|at least|at most|exceed|or more|or less|>|<)/.test(t);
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

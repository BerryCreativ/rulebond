// Recompute a market's answer from its own rules: fetch the primary source,
// hash the exact bytes (that hash is the evidence posted on-chain), read the
// named field, and apply the comparison with exact decimal math.
import { sha256, toHex } from "./canonical";
import type { RulesSpec } from "./lint";

export interface Evaluation {
  sourceUrl: string;
  evidenceHash: string;
  raw: string;
  value: string;
  operator: string;
  threshold: string;
  holds: boolean;
  outcomeIndex: number;
  outcome: string;
}

/**
 * JSON.parse turns every number into a double, so 75.0000000000000001 becomes 75 and a strict ">"
 * would resolve the wrong way. Where the engine exposes the source text of a number
 * (reviver context.source: Node 22+, current Chrome, Firefox and Safari), keep that text.
 */
export function parseKeepingNumbers(raw: string): unknown {
  return JSON.parse(raw, function (_k: string, v: unknown, ctx?: { source?: string }) {
    return typeof v === "number" && typeof ctx?.source === "string" ? ctx.source : v;
  } as any);
}
const DECIMAL = /^-?\d+(\.\d+)?$/;
function sameValue(a: string, b: string): boolean {
  return DECIMAL.test(a) && DECIMAL.test(b) ? compareDecimal(a, b) === 0 : a === b;
}

/** Read a value by a dotted path such as "0.4" or "data.price". */
export function getPath(obj: unknown, path: string): unknown {
  return path
    .split(".")
    .filter(Boolean)
    .reduce<any>((o, k) => (o == null ? undefined : o[k]), obj);
}

function toScaled(s: string, scale: number): bigint {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(s.trim());
  if (!m) throw new Error(`Not a decimal number: ${s}`);
  const frac = (m[3] ?? "").padEnd(scale, "0");
  const v = BigInt(m[2] + frac);
  return m[1] ? -v : v;
}
/** Exact decimal compare: -1, 0, 1. No floating point. */
export function compareDecimal(a: string, b: string): number {
  const scale = Math.max((a.split(".")[1] ?? "").length, (b.split(".")[1] ?? "").length);
  const x = toScaled(a, scale),
    y = toScaled(b, scale);
  return x < y ? -1 : x > y ? 1 : 0;
}
export function applyOperator(value: string, op: string, threshold: string): boolean {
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

export interface EvalSpec extends RulesSpec {
  primary_source?: RulesSpec["primary_source"] & {
    path?: string;
    expect?: { path: string; equals: string };
    not_before?: string;
  };
}

/** Binary markets: condition true -> outcomes[0], false -> outcomes[1]. */
export async function evaluate(
  spec: EvalSpec,
  fetchText: (u: string) => Promise<string> = async (u) => (await fetch(u)).text(),
  nowMs: number = Date.now()
): Promise<Evaluation> {
  const src = spec.primary_source;
  const c = spec.condition;
  if (!src?.url || !src.path) throw new Error("rules need primary_source.url and primary_source.path to recompute");
  if (!c?.operator || c.threshold === undefined)
    throw new Error("rules need condition.operator and condition.threshold");
  if (!spec.outcomes || spec.outcomes.length !== 2) throw new Error("recompute supports binary markets");
  // Guard: never read the source before the observed value is final.
  if (src.not_before) {
    const t = Date.parse(src.not_before);
    if (Number.isNaN(t)) throw new Error(`primary_source.not_before is not a valid time: ${src.not_before}`);
    if (nowMs < t) throw new Error(`too early: the source value is not final until ${src.not_before}`);
  }
  const raw = await fetchText(src.url);
  const evidenceHash = toHex(await sha256(new TextEncoder().encode(raw)));
  const doc = parseKeepingNumbers(raw);
  // Guard: the response must be the exact record the rules name (e.g. the
  // candle's close time), so nobody can resolve early or on the wrong record.
  if (src.expect) {
    const got = getPath(doc, src.expect.path);
    if (!sameValue(String(got), String(src.expect.equals)))
      throw new Error(
        `source returned a different record: ${src.expect.path} is ${String(got)}, rules expect ${src.expect.equals}`
      );
  }
  const v = getPath(doc, src.path);
  if (v === undefined || v === null) throw new Error(`path ${src.path} not found in source response`);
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
    outcome: spec.outcomes[outcomeIndex],
  };
}

// Dependency-free decoders for Rulebond accounts, shared by the CLI and the
// browser viewer. Layout follows the Anchor/Borsh order in programs/rulebond.
import { sha256, toHex } from "./canonical";

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function bs58encode(bytes: Uint8Array): string {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  const digits: number[] = [];
  for (const byte of bytes) {
    let carry = byte;
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  return (
    "1".repeat(zeros) +
    digits
      .reverse()
      .map((d) => B58[d])
      .join("")
  );
}
export function bs58decode(s: string): Uint8Array {
  const bytes: number[] = [];
  for (const ch of s) {
    let carry = B58.indexOf(ch);
    if (carry < 0) throw new Error("Invalid base58");
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  for (const ch of s) {
    if (ch !== "1") break;
    bytes.push(0);
  }
  return new Uint8Array(bytes.reverse());
}

export const STATES = ["Open", "Proposed", "Disputed", "Final"] as const;
export type StateName = (typeof STATES)[number];
export const OUTCOME_VOID = 255;
export const NONE_OUTCOME = 254;

class Reader {
  o = 0;
  constructor(private b: Uint8Array) {}
  private dv = () => new DataView(this.b.buffer, this.b.byteOffset, this.b.byteLength);
  bytes(n: number) {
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
}

export interface MarketView {
  creator: string;
  marketId: bigint;
  resolver: string;
  arbiter: string;
  rulesHash: string;
  rulesUri: string;
  outcomeCount: number;
  closeTs: number;
  resolveByTs: number;
  challengeWindow: number;
  bondLamports: bigint;
  version: number;
  state: StateName;
  createdTs: number;
  lastAmendedTs: number;
  proposer: string;
  proposedOutcome: number;
  evidenceHash: string;
  evidenceUri: string;
  proposedTs: number;
  challenger: string;
  challengeOutcome: number;
  challengeEvidenceHash: string;
  challengeEvidenceUri: string;
  challengedTs: number;
  finalOutcome: number;
  finalizedTs: number;
  bump: number;
}
export interface AmendmentView {
  market: string;
  version: number;
  prevRulesHash: string;
  newRulesHash: string;
  newRulesUri: string;
  reasonHash: string;
  ts: number;
  bump: number;
}

export async function discriminator(name: string): Promise<Uint8Array> {
  return (await sha256(new TextEncoder().encode(`account:${name}`))).slice(0, 8);
}
async function checkDisc(data: Uint8Array, name: string) {
  const d = await discriminator(name);
  for (let i = 0; i < 8; i++) if (data[i] !== d[i]) throw new Error(`Not a Rulebond ${name} account`);
}

export async function decodeMarket(data: Uint8Array): Promise<MarketView> {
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
    bump: r.u8(),
  };
}

export async function decodeAmendment(data: Uint8Array): Promise<AmendmentView> {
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
    bump: r.u8(),
  };
}

/** Minimal JSON-RPC reader (works in browsers with no wallet and no SDK). */
export async function rpc(url: string, method: string, params: unknown[]): Promise<any> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const j = await res.json();
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
}
const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function fetchMarket(url: string, address: string): Promise<{ market: MarketView; owner: string } | null> {
  const r = await rpc(url, "getAccountInfo", [address, { encoding: "base64", commitment: "confirmed" }]);
  if (!r?.value) return null;
  return { market: await decodeMarket(b64(r.value.data[0])), owner: r.value.owner };
}

export async function fetchAmendments(url: string, programId: string, market: string): Promise<AmendmentView[]> {
  const disc = await discriminator("Amendment");
  const res = await rpc(url, "getProgramAccounts", [
    programId,
    {
      encoding: "base64",
      commitment: "confirmed",
      filters: [{ memcmp: { offset: 0, bytes: bs58encode(disc) } }, { memcmp: { offset: 8, bytes: market } }],
    },
  ]);
  const list = await Promise.all(res.map((a: any) => decodeAmendment(b64(a.account.data[0]))));
  return list.sort((a, b) => a.version - b.version);
}

/** Rebuild the full rules history and check it is an unbroken chain. */
export function checkHistory(m: MarketView, amendments: AmendmentView[], v1Hash?: string) {
  const problems: string[] = [];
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

/** The on-chain terms that traders rely on. A MarketView has all of them. */
export interface OnChainTerms {
  creator?: string;
  resolver: string;
  arbiter: string;
  outcomeCount: number;
  closeTs: number;
  resolveByTs: number;
  challengeWindow: number;
  bondLamports: bigint;
}
const isKey = (s: unknown): s is string => {
  if (typeof s !== "string" || s.length < 32 || s.length > 44) return false;
  try {
    const b = bs58decode(s);
    return b.length === 32 && bs58encode(b) === s;
  } catch {
    return false;
  }
};
const isoSecs = (s: unknown) => (typeof s === "string" ? Math.floor(Date.parse(s) / 1000) : NaN);

/**
 * Compare the terms written in the rules file with the terms that are actually
 * on-chain. The rules hash only covers the file, so without this check a rules
 * file can promise a 24h window or a 0.5 SOL bond while the program enforces
 * something else. `fail` = the file contradicts the chain on who or when;
 * `warn` = the window or bond differs from what the file states.
 */
export function checkParams(t: OnChainTerms, rules: any): { fail: string[]; warn: string[] } {
  const fail: string[] = [],
    warn: string[] = [];
  if (!rules || typeof rules !== "object") return { fail, warn };
  const when = (label: string, v: unknown, chain: number) => {
    const ts = isoSecs(v);
    if (Number.isNaN(ts)) return;
    if (ts !== chain)
      fail.push(
        `${label} in the rules is ${v} but on-chain it is ${new Date(chain * 1000).toISOString().replace(".000", "")}`
      );
  };
  when("close_time", rules.close_time, t.closeTs);
  when("resolve_by", rules.resolve_by, t.resolveByTs);
  for (const [label, v, chain] of [
    ["resolver", rules.resolver, t.resolver],
    ["arbiter", rules.arbiter, t.arbiter],
    ["creator", rules.creator, t.creator],
  ] as const) {
    if (chain !== undefined && isKey(v) && v !== chain)
      fail.push(`${label} in the rules is ${v} but on-chain it is ${chain}`);
  }
  if (Array.isArray(rules.outcomes) && rules.outcomes.length !== t.outcomeCount)
    fail.push(`the rules list ${rules.outcomes.length} outcomes but the market has ${t.outcomeCount}`);
  if (
    typeof rules.challenge_window_hours === "number" &&
    Math.round(rules.challenge_window_hours * 3600) !== t.challengeWindow
  )
    warn.push(
      `challenge window in the rules is ${rules.challenge_window_hours}h but on-chain it is ${t.challengeWindow}s`
    );
  if (typeof rules.bond_sol === "number" && BigInt(Math.round(rules.bond_sol * 1e9)) !== t.bondLamports)
    warn.push(`bond in the rules is ${rules.bond_sol} SOL but on-chain it is ${Number(t.bondLamports) / 1e9} SOL`);
  return { fail, warn };
}

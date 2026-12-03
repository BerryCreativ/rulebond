// Canonical JSON + SHA-256 so the same rules always give the same hash,
// in Node and in the browser. Keys are sorted, no whitespace, UTF-8.
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    if (typeof value === "number" && !Number.isFinite(value)) {
      throw new Error("Non-finite numbers are not allowed in rules");
    }
    if (value === undefined) throw new Error("undefined is not allowed in rules");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(obj[k])).join(",") + "}";
}

export async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  const subtle = (globalThis as any).crypto?.subtle;
  if (!subtle) throw new Error("WebCrypto is required (Node 19+ or any modern browser)");
  return new Uint8Array(await subtle.digest("SHA-256", bytes));
}

export async function rulesHash(rules: unknown): Promise<Uint8Array> {
  return sha256(new TextEncoder().encode(canonicalJson(rules)));
}

export function toHex(b: Uint8Array): string {
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

export function fromHex(h: string): Uint8Array {
  const s = h.replace(/^0x/, "");
  if (!/^[0-9a-fA-F]{64}$/.test(s)) throw new Error("Expected 32-byte hex");
  return new Uint8Array(s.match(/../g)!.map((x) => parseInt(x, 16)));
}

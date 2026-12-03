import { expect } from "chai";
import * as fs from "fs";
import * as path from "path";
import { decodeMarket, checkParams } from "../sdk/decode";

const snap = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "docs", "demo", "snapshot.json"), "utf8"));
const b64 = (s: string) => Uint8Array.from(Buffer.from(s, "base64"));

describe("rules file vs on-chain terms (RB-4)", () => {
  it("the recorded demo's rules file agrees with the chain on close, resolve-by, parties, window and bond (no warning)", async () => {
    const m = await decodeMarket(b64(snap.market.data));
    const r = checkParams(m, snap.rules.v2);
    expect(r.fail).to.deep.equal([]);
    expect(r.warn).to.deep.equal([]);
  });

  it("flags a file that moves the close time, swaps the arbiter, or lists a different outcome count", async () => {
    const m = await decodeMarket(b64(snap.market.data));
    const bad = {
      ...snap.rules.v2,
      close_time: "2030-01-01T00:00:00Z",
      arbiter: m.resolver,
      resolver: m.creator,
      outcomes: ["A", "B", "C"],
    };
    const r = checkParams(m, bad);
    expect(r.fail.join("\n"))
      .to.contain("close_time")
      .and.to.contain("arbiter")
      .and.to.contain("resolver")
      .and.to.contain("3 outcomes");
  });

  it("flags a bond that differs from what the file promises, and ignores placeholder text", async () => {
    const m = await decodeMarket(b64(snap.market.data));
    const r = checkParams(m, {
      ...snap.rules.v2,
      bond_sol: 5,
      resolver: "the creator's published key",
      arbiter: "an independent multisig",
    });
    expect(r.fail).to.deep.equal([]);
    expect(r.warn.join("\n")).to.contain("bond");
  });
});

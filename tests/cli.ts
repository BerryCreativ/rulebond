import { expect } from "chai";
import { spawnSync } from "child_process";
import * as path from "path";

const root = path.join(__dirname, "..");
const run = (...args: string[]) =>
  spawnSync("npx", ["tsx", "cli/rulebond.ts", ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" },
  });

describe("cli (read commands)", function () {
  this.timeout(60000);
  it("lint exits 0 for a clean file and 2 when there are errors", () => {
    const ok = run("lint", "examples/sol-above-75.rules.json");
    expect(ok.status).to.equal(0);
    expect(ok.stdout).to.contain("Settlement risk grade: A");
    const bad = run("lint", "examples/vague.rules.json");
    expect(bad.status).to.equal(2);
    expect(bad.stdout).to.contain("R052");
  });
  it("lint --json is machine-readable", () => {
    const r = JSON.parse(run("lint", "examples/vague-rules.txt", "--json").stdout);
    expect(r.grade).to.equal("F");
    expect(r.findings.length).to.be.greaterThan(3);
  });
  it("hash prints the canonical SHA-256", () => {
    const r = run("hash", "examples/sol-above-75.rules.json");
    expect(r.status).to.equal(0);
    expect(r.stdout.trim()).to.match(/^[0-9a-f]{64}$/);
  });
});

describe("cli (cluster and argument handling)", function () {
  this.timeout(60000);
  const key = path.join(require("os").tmpdir(), `rb-cli-kp-${process.pid}.json`);
  const fs = require("fs");
  before(() =>
    fs.writeFileSync(key, JSON.stringify(Array.from(require("@solana/web3.js").Keypair.generate().secretKey)))
  );
  after(() => fs.rmSync(key, { force: true }));
  const market = "11111111111111111111111111111112";

  it("an unknown --cluster is an error, not a silent fall-back to devnet", () => {
    const r = run("show", market, "--cluster", "mainnet-beta");
    expect(r.status).to.equal(1);
    expect(r.stderr).to.contain('Unknown cluster "mainnet-beta"');
  });

  it("write commands refuse to guess an endpoint", () => {
    const r = run("propose", market, "--outcome", "0", "--keypair", key);
    expect(r.status).to.equal(1);
    expect(r.stderr).to.contain("explicit endpoint");
  });

  it("create rejects a deadline with no time zone and a non-numeric window before touching the network", () => {
    const common = [
      "create",
      "--id",
      "1",
      "--rules",
      "examples/sol-above-75.rules.json",
      "--uri",
      "https://example.org/r.json",
      "--bond",
      "0.1",
      "--resolver",
      market,
      "--arbiter",
      "11111111111111111111111111111113",
      "--keypair",
      key,
      "--rpc",
      "http://127.0.0.1:1",
    ];
    const noZone = run(
      ...common,
      "--close",
      "2026-12-31T16:55:00",
      "--resolve-by",
      "2027-01-01T17:00:00Z",
      "--window",
      "60"
    );
    expect(noZone.status).to.equal(1);
    expect(noZone.stderr).to.contain("--close must be ISO-8601 with a zone");
    const badWindow = run(
      ...common,
      "--close",
      "2026-12-31T16:55:00Z",
      "--resolve-by",
      "2027-01-01T17:00:00Z",
      "--window",
      "soon"
    );
    expect(badWindow.status).to.equal(1);
    expect(badWindow.stderr).to.contain("--window must be a whole number");
  });

  it("propose needs a numeric --outcome (or void)", () => {
    const r = run("propose", market, "--keypair", key, "--rpc", "http://127.0.0.1:1");
    expect(r.status).to.equal(1);
    expect(r.stderr).to.contain("--outcome is required");
  });
});

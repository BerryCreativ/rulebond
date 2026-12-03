import { expect } from "chai";
import { spawnSync } from "child_process";
import * as path from "path";

const root = path.join(__dirname, "..");
const run = (...args: string[]) =>
  spawnSync("npx", ["tsx", "cli/rulebond.ts", ...args], { cwd: root, encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });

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

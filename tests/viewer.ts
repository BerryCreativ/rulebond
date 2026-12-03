// Smoke test for the static viewer bundle (docs/app.js) with a minimal fake DOM: the recorded demo must load,
// verify, and show the rules-vs-chain check. No browser, no network.
import { expect } from "chai";
import * as fs from "fs";
import * as path from "path";

type El = {
  id: string;
  innerHTML: string;
  value: string;
  hidden: boolean;
  checked: boolean;
  listeners: Record<string, () => unknown>;
  addEventListener(e: string, f: () => unknown): void;
};
function setup(search: string, patch?: (file: string, body: string) => string) {
  const els: Record<string, El> = {};
  const g = globalThis as any;
  g.document = {
    getElementById(id: string) {
      return (els[id] ??= {
        id,
        innerHTML: "",
        value: "",
        hidden: false,
        checked: false,
        listeners: {},
        addEventListener(e: string, f: () => unknown) {
          this.listeners[e] = f;
        },
      });
    },
  };
  g.location = { search };
  const docs = path.join(__dirname, "..", "docs");
  g.fetch = async (u: string) => {
    const body = patch
      ? patch(u, fs.readFileSync(path.join(docs, u)).toString())
      : fs.readFileSync(path.join(docs, u)).toString();
    return { json: async () => JSON.parse(body), text: async () => body };
  };
  const file = path.join(docs, "app.js");
  delete require.cache[file];
  require(file);
  return els;
}
const settle = () => new Promise((r) => setTimeout(r, 300));

describe("viewer (docs/app.js, fake DOM)", () => {
  it("?demo loads the recorded market, escapes it, and runs the on-chain checks", async () => {
    const els = setup("?demo");
    await settle();
    expect(els.market.innerHTML).to.contain("Final");
    expect(els.verifyOut.innerHTML).to.contain("This file is the current rules");
    expect(els.verifyOut.innerHTML).to.contain("Amendment chain is unbroken");
    expect(els.verifyOut.innerHTML).to.not.contain("<script");
  });

  it("the demo's rules file agrees with the chain: terms check passes with no warning", async () => {
    const els = setup("?demo");
    await settle();
    expect(els.verifyOut.innerHTML).to.contain("agrees with the on-chain close, resolve-by, parties, window and bond");
    expect(els.verifyOut.innerHTML).to.not.contain("challenge window in the rules is");
  });

  it("an unknown ?cluster= shows a clear message instead of a broken request (RB-7)", async () => {
    const els = setup("?market=11111111111111111111111111111112&cluster=mainnet");
    await settle();
    expect(els.market.innerHTML).to.contain("Unknown cluster");
  });

  it("attacker-controlled rules text is escaped everywhere it is rendered (XSS check)", async () => {
    const evil = `<img src=x onerror="window.pwned=1">`;
    const els = setup("?demo", (u, body) => {
      if (!u.endsWith("snapshot.json")) return body;
      const j = JSON.parse(body);
      j.rules.v2.question = evil;
      j.rules.v2.outcomes = [evil, "<script>1</script>"];
      j.rules.v2.edge_cases = { tie: evil };
      return JSON.stringify(j);
    });
    await settle();
    for (const id of ["market", "verifyOut", "recomputeOut", "lintOut"]) {
      expect(els[id]?.innerHTML ?? "", id).to.not.match(/<img|<script/i);
    }
    expect(els.market.innerHTML).to.contain("&lt;img");
  });
});

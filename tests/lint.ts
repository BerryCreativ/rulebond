import { expect } from "chai";
import * as fs from "fs";
import { lintRules, lintText, findSubjective } from "../sdk/lint";
import { canonicalJson, rulesHash, toHex, fromHex } from "../sdk/canonical";
import { bs58encode, bs58decode, checkHistory, MarketView, AmendmentView } from "../sdk/decode";

const load = (p: string) => JSON.parse(fs.readFileSync(`${__dirname}/../examples/${p}`, "utf8"));

describe("canonical rules hash", () => {
  it("ignores key order and whitespace", async () => {
    const a = { b: 1, a: { d: [1, 2], c: "x" } };
    const b = JSON.parse('{ "a": { "c": "x", "d": [1,2] }, "b": 1 }');
    expect(canonicalJson(a)).to.equal('{"a":{"c":"x","d":[1,2]},"b":1}');
    expect(toHex(await rulesHash(a))).to.equal(toHex(await rulesHash(b)));
  });
  it("changes when any value changes", async () => {
    const a = load("sol-above-75.rules.json");
    const b = { ...a, condition: { ...a.condition, threshold: "75.01" } };
    expect(toHex(await rulesHash(a))).to.not.equal(toHex(await rulesHash(b)));
  });
  it("matches a known SHA-256 vector", async () => {
    // sha256('{}')
    expect(toHex(await rulesHash({}))).to.equal("44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a");
  });
  it("rejects values JSON cannot round-trip", () => {
    expect(() => canonicalJson({ a: NaN })).to.throw();
  });
  it("hex round-trips", () => {
    const h = "ab".repeat(32);
    expect(toHex(fromHex(h))).to.equal(h);
    expect(() => fromHex("abc")).to.throw();
  });
});

describe("base58", () => {
  it("round-trips including leading zeros", () => {
    const b = new Uint8Array([0, 0, 1, 2, 255, 128]);
    expect(Array.from(bs58decode(bs58encode(b)))).to.deep.equal(Array.from(b));
    expect(bs58encode(new Uint8Array(32))).to.equal("11111111111111111111111111111111");
  });
});

describe("rules linter", () => {
  it("grades a precise market A with no errors", () => {
    const r = lintRules(load("sol-above-75.rules.json"));
    expect(r.findings.filter((f) => f.severity === "error")).to.deep.equal([]);
    expect(r.grade).to.equal("A");
  });
  it("grades a vague market F and names each problem", () => {
    const r = lintRules(load("vague.rules.json"));
    const codes = r.findings.map((f) => f.code);
    expect(r.grade).to.equal("F");
    for (const c of ["R011", "R020", "R023", "R040", "R052", "R056"]) expect(codes).to.include(c);
    expect(r.findings.find((f) => f.code === "R040")!.message).to.contain("major");
  });
  it("flags a strict comparison with no tie rule", () => {
    const a = load("sol-above-75.rules.json");
    delete a.edge_cases.tie;
    expect(lintRules(a).findings.map((f) => f.code)).to.include("R034");
  });
  it("flags resolve_by before close", () => {
    const a = load("sol-above-75.rules.json");
    a.resolve_by = "2026-12-30T00:00:00Z";
    expect(lintRules(a).findings.map((f) => f.code)).to.include("R012");
  });
  it("caps any market with an error at C", () => {
    const a = load("sol-above-75.rules.json");
    a.arbiter = a.resolver;
    const r = lintRules(a);
    expect(["C", "D", "F"]).to.include(r.grade);
  });
  it("lints plain-text rules from any venue", () => {
    const r = lintText(fs.readFileSync(`${__dirname}/../examples/vague-rules.txt`, "utf8"));
    const codes = r.findings.map((f) => f.code);
    for (const c of ["T001", "T002", "T003", "T005", "T007", "T008"]) expect(codes).to.include(c);
  });
  it("does not flag subjective words inside other words", () => {
    expect(findSubjective("majority of the aroundabout")).to.deep.equal([]);
    expect(findSubjective("a Major move")).to.deep.equal(["major"]);
  });
});

describe("amendment history check", () => {
  const h = (n: number) => String(n).repeat(64).slice(0, 64);
  const m = { rulesHash: h(3), version: 3, closeTs: 1000 } as MarketView;
  const am = (v: number, p: string, n: string, ts = 10) =>
    ({ version: v, prevRulesHash: p, newRulesHash: n, ts } as AmendmentView);
  it("accepts an unbroken chain", () => {
    expect(checkHistory(m, [am(2, h(1), h(2)), am(3, h(2), h(3))], h(1)).ok).to.equal(true);
  });
  it("detects a broken link, a missing version and a post-close amendment", () => {
    expect(checkHistory(m, [am(2, h(1), h(2)), am(3, h(9), h(3))]).problems.join()).to.contain("does not follow");
    expect(checkHistory(m, [am(3, h(2), h(3))]).problems.join()).to.contain("missing amendment v2");
    expect(checkHistory(m, [am(2, h(1), h(2)), am(3, h(2), h(3), 2000)]).problems.join()).to.contain("after close");
  });
});

import { evaluate, compareDecimal, applyOperator, getPath } from "../sdk/evaluate";
import { sha256 } from "../sdk/canonical";

describe("recompute from rules", () => {
  it("compares decimals exactly (no float drift)", () => {
    expect(compareDecimal("75.00000000", "75")).to.equal(0);
    expect(compareDecimal("75.00000001", "75.00")).to.equal(1);
    expect(compareDecimal("0.3", "0.30000000000000004")).to.equal(-1);
    expect(applyOperator("75.00", ">", "75.00")).to.equal(false);
    expect(applyOperator("75.00", ">=", "75")).to.equal(true);
    expect(() => compareDecimal("1e3", "1")).to.throw();
  });
  it("reads a dotted path", () => {
    expect(getPath([[0, 1, 2, 3, "70.91"]], "0.4")).to.equal("70.91");
    expect(getPath({ a: { b: 2 } }, "a.b")).to.equal(2);
  });
  it("recomputes the outcome and the evidence hash from a recorded response", async () => {
    const spec = load("sol-above-75.rules.json");
    const raw =
      '[[1798736340000,"70.88","70.95","70.85","70.91","1200.5",1798736399999,"85123.4",310,"600.1","42561.2","0"]]';
    const e = await evaluate(spec, async () => raw, Date.parse("2027-01-01T00:00:00Z"));
    expect(e.value).to.equal("70.91");
    expect(e.holds).to.equal(false);
    expect(e.outcome).to.equal("NO");
    expect(e.evidenceHash).to.equal(toHex(await sha256(new TextEncoder().encode(raw))));
  });
  it("an exact tie resolves to the second outcome for a strict >", async () => {
    const spec = load("sol-above-75.rules.json");
    const e = await evaluate(
      spec,
      async () => '[[0,"1","1","1","75.00000000","1",1798736399999]]',
      Date.parse("2027-01-01T00:00:00Z")
    );
    expect(e.outcome).to.equal("NO");
  });
  it("refuses to resolve from the wrong record (e.g. an earlier, unfinished candle)", async () => {
    const spec = load("sol-above-75.rules.json");
    let msg = "";
    try {
      await evaluate(
        spec,
        async () => '[[0,"1","1","1","80.00","1",1798736339999]]',
        Date.parse("2027-01-01T00:00:00Z")
      );
    } catch (e: any) {
      msg = e.message;
    }
    expect(msg).to.contain("different record");
  });
  it("refuses to read the source before not_before, without fetching it", async () => {
    const spec = load("sol-above-75.rules.json");
    let fetched = false,
      msg = "";
    try {
      await evaluate(
        spec,
        async () => {
          fetched = true;
          return "[]";
        },
        Date.parse("2026-12-31T16:59:30Z")
      );
    } catch (e: any) {
      msg = e.message;
    }
    expect(msg).to.contain("too early");
    expect(fetched).to.equal(false);
  });
  it("lint notes a machine-readable source with no record check", () => {
    const a = load("sol-above-75.rules.json");
    delete a.primary_source.expect;
    expect(lintRules(a).findings.map((f) => f.code)).to.include("R025");
  });
});

describe("linter treats the rules file as untrusted input (RB-7)", () => {
  it("does not throw on wrong types, and reports them", () => {
    const r = lintRules({ question: 5, outcomes: ["YES", 2], close_time: 7, text: 9 } as any);
    expect(r.findings.map((x) => x.code)).to.include.members(["R001", "R002"]);
    expect(() => lintRules(null as any)).to.not.throw();
    expect(() => lintRules([] as any)).to.not.throw();
    expect(lintRules("x" as any).grade).to.equal("F");
  });
});

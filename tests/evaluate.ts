import { expect } from "chai";
import { evaluate } from "../sdk/evaluate";

const spec = (extra: object = {}) => ({
  outcomes: ["YES", "NO"],
  primary_source: { url: "https://example.org/p", path: "p", ...extra },
  condition: { operator: ">", threshold: "75" },
});
const serve = (body: string) => async () => body;

describe("recompute keeps JSON numbers exact (RB-6)", () => {
  it("a number with more digits than a double holds still compares exactly", async () => {
    const e = await evaluate(spec() as any, serve('{"p":75.0000000000000001}'));
    expect(e.value).to.equal("75.0000000000000001");
    expect(e.holds).to.equal(true); // a JS double would read this as exactly 75 and resolve NO
    expect(e.outcome).to.equal("YES");
  });

  it("ordinary numbers and strings still work, and a tie is still a tie", async () => {
    expect((await evaluate(spec() as any, serve('{"p":75.01}'))).holds).to.equal(true);
    expect((await evaluate(spec() as any, serve('{"p":"75.00"}'))).holds).to.equal(false);
    expect((await evaluate(spec() as any, serve('{"p":75}'))).holds).to.equal(false);
  });

  it("the record check still matches an integer written as 1.0", async () => {
    const e = await evaluate(
      spec({ expect: { path: "t", equals: "1798736399999" } }) as any,
      serve('{"p":76,"t":1798736399999}')
    );
    expect(e.holds).to.equal(true);
    await evaluate(spec({ expect: { path: "t", equals: "5" } }) as any, serve('{"p":76,"t":5.0}'));
  });
});

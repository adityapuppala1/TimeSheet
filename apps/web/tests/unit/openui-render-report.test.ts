import { describe, expect, it } from "vitest";
import { programStatus, renderReport } from "../../src/components/ai/openui/parse";

const parser = (impl: (t: string) => { root: unknown; meta: { errors: unknown[] } }) => ({ parse: impl });
const ok = parser(() => ({ root: {}, meta: { errors: [] } }));

describe("programStatus", () => {
  it("separates parse errors from a missing root", () => {
    expect(programStatus(parser(() => ({ root: {}, meta: { errors: [1] } })), "x")).toBe("parse_error");
    expect(programStatus(parser(() => ({ root: null, meta: { errors: [] } })), "x")).toBe("no_root");
    expect(programStatus(parser(() => { throw new Error("boom"); }), "x")).toBe("parse_error");
    expect(programStatus(ok, "")).toBe("no_root");
    expect(programStatus(ok, "root = Stack([])")).toBe("ok");
  });
});

describe("renderReport", () => {
  const fence = (body: string) => "intro\n```openui\n" + body + "\n```\n";
  it("is null for an answer with no program", () => expect(renderReport("just markdown", ok)).toBeNull());
  it("reports rendered", () => expect(renderReport(fence("root = A()"), ok)).toEqual({ outcome: "rendered" }));
  it("reports the first fallback reason", () => {
    expect(renderReport(fence("root = A()"), parser(() => ({ root: null, meta: { errors: [] } })))).toEqual({ outcome: "fallback", reason: "no_root" });
    expect(renderReport(fence("bad"), parser(() => ({ root: {}, meta: { errors: [1] } })))).toEqual({ outcome: "fallback", reason: "parse_error" });
  });
});

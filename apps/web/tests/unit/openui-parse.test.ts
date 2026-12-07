/**
 * The OpenUI fallback rule: a program draws only when it parses with no errors; everything else
 * must come back as the original markdown, untouched, so no half-valid chart shows invented numbers.
 */
import { describe, expect, it } from "vitest";
import { openUiLibrary } from "../../src/components/ai/openui/catalogue";
import { makeParser, mayContainOpenUi, splitOpenUi, toSegments } from "../../src/components/ai/openui/parse";

const parser = makeParser(openUiLibrary);
const good = 'root = Stack([k])\nk = KpiRow([Kpi("Hours", "31.5")])';
const fence = (body: string) => "Here you go.\n\n```openui\n" + body + "\n```\n\nDone.";

describe("openui answer splitting", () => {
  it("leaves plain markdown alone", () => {
    expect(mayContainOpenUi("# Title\n\n| a |\n|---|")).toBe(false);
    expect(toSegments("hello", parser)).toEqual([{ kind: "markdown", text: "hello" }]);
  });

  it("splits prose around a valid program and keeps the program", () => {
    const segs = toSegments(fence(good), parser);
    expect(segs.map((s) => s.kind)).toEqual(["markdown", "openui", "markdown"]);
  });

  it("falls back to markdown for an unknown component", () => {
    const segs = toSegments(fence('root = Stack([x])\nx = Gauge("a")'), parser);
    expect(segs.every((s) => s.kind === "markdown")).toBe(true);
  });

  it("falls back when a required prop is missing or mistyped", () => {
    expect(toSegments(fence('root = Stack([c])\nc = BarChart("t", ["a"])'), parser).some((s) => s.kind === "openui")).toBe(false);
    expect(toSegments(fence('root = Stack([c])\nc = BarChart("t", ["a"], ["x"])'), parser).some((s) => s.kind === "openui")).toBe(false);
  });

  it("falls back for a program with no root and for garbage", () => {
    expect(toSegments(fence('k = Kpi("a", "b")'), parser).some((s) => s.kind === "openui")).toBe(false);
    expect(toSegments(fence("<<< not a program >>>"), parser).some((s) => s.kind === "openui")).toBe(false);
  });

  it("keeps the failed fence verbatim so the markdown renderer shows it", () => {
    const segs = toSegments(fence("garbage ("), parser);
    expect(segs.map((s) => (s.kind === "markdown" ? s.text : "")).join("")).toContain("```openui");
  });

  it("treats an unterminated fence as markdown", () => {
    expect(splitOpenUi("text\n```openui\nroot = Stack([")).toHaveLength(1);
    expect(toSegments("text\n```openui\nroot = Stack([", parser).every((s) => s.kind === "markdown")).toBe(true);
  });
});

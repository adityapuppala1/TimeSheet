import { describe, expect, it } from "vitest";
import { OPENUI_CLICK_CAP, applyOpenUiEvent, openUiAtAnswer, openUiEventSchema, summariseOpenUi } from "../../src/services/ai-openui-metrics.service.js";

describe("openUiAtAnswer", () => {
  it("records nothing while the flag is off", () => expect(openUiAtAnswer(false, "```openui\nroot = X()\n```")).toBeNull());
  it("notes whether a program is present", () => {
    expect(openUiAtAnswer(true, "plain")).toEqual({ program: false });
    expect(openUiAtAnswer(true, "a\n```openui\nroot = X()\n```")).toEqual({ program: true });
  });
});

describe("applyOpenUiEvent", () => {
  it("first render report wins", () => {
    const a = applyOpenUiEvent({ program: true }, { kind: "render", outcome: "rendered" });
    expect(a).toEqual({ program: true, outcome: "rendered" });
    expect(applyOpenUiEvent(a, { kind: "render", outcome: "fallback", reason: "no_root" })).toBe(a);
  });
  it("keeps the fallback reason", () => {
    expect(applyOpenUiEvent({ program: true }, { kind: "render", outcome: "fallback", reason: "no_root" })).toMatchObject({ outcome: "fallback", reason: "no_root" });
  });
  it("counts clicks by allowlisted name and buckets unknown names", () => {
    let m = applyOpenUiEvent({ program: true }, { kind: "click", action: "approve" });
    m = applyOpenUiEvent(m, { kind: "click", action: "approve" });
    m = applyOpenUiEvent(m, { kind: "click", action: "drop_database" });
    expect(m?.clicks).toEqual({ approve: 2, other: 1 });
  });
  it("stops counting a key at the per-exchange cap and returns the same object (no write)", () => {
    let m = applyOpenUiEvent({ program: true }, { kind: "click", action: "approve" });
    for (let i = 0; i < OPENUI_CLICK_CAP + 20; i++) m = applyOpenUiEvent(m, { kind: "click", action: "approve" });
    expect(m?.clicks?.approve).toBe(OPENUI_CLICK_CAP);
    expect(applyOpenUiEvent(m, { kind: "click", action: "approve" })).toBe(m);
    expect(applyOpenUiEvent(m, { kind: "click", action: "reject" })?.clicks?.reject).toBe(1);
  });
  it("ignores events for answers recorded with the flag off", () => {
    expect(applyOpenUiEvent(null, { kind: "click", action: "approve" })).toBeNull();
  });
});

describe("openUiEventSchema", () => {
  it("rejects extra keys such as a target id", () => {
    expect(openUiEventSchema.safeParse({ kind: "click", action: "approve", target: "timesheet:1" }).success).toBe(false);
    expect(openUiEventSchema.safeParse({ kind: "render", outcome: "fallback", reason: "weird" }).success).toBe(false);
  });
});

describe("summariseOpenUi", () => {
  it("aggregates rates, reasons, clicks, tokens and latency", () => {
    const s = summariseOpenUi([
      { openUi: { program: true, outcome: "rendered", clicks: { approve: 1 } }, outputTokens: 100, durationMs: 1000 },
      { openUi: { program: true, outcome: "fallback", reason: "parse_error" }, outputTokens: 300, durationMs: 3000 },
      { openUi: { program: false }, outputTokens: 200, durationMs: 2000 },
      { openUi: null, outputTokens: 999, durationMs: 999 }
    ]);
    expect(s).toMatchObject({ answers: 3, withProgram: 2, rendered: 1, fallback: 1, fallbackRate: 0.5, avgOutputTokens: 200, avgLatencyMs: 2000 });
    expect(s.fallbackReasons).toEqual({ parse_error: 1 });
    expect(s.clicks).toEqual({ approve: 1 });
  });
  it("has no rate before any decision", () => expect(summariseOpenUi([]).fallbackRate).toBeNull());
});

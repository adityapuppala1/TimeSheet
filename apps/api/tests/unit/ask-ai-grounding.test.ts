/**
 * Ask AI grounding (round B): an answer that consulted no tool for THIS question has no source for a
 * figure. Live, one drew an OpenUI chart of zeros — and another copied numbers out of the history.
 * The loop now pushes a tool-less plain-text reply back once (data-bearing questions only), strips
 * a numeric program from a tool-less answer, records why, and the prompt says history is context.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/config/prisma.js", () => ({ prisma: {} }));

const ai = await import("../../src/services/ai.service.js");
const { openUiAtAnswer } = await import("../../src/services/ai-openui-metrics.service.js");
const { buildAskSystemPrompt } = await import("../../src/services/ai-ask-prompt.js");

/* ------------------------------------------------------------------ grounding */

describe("grounding: a numeric chart with no tool behind it never renders", () => {
  const chart = "Here is the trend.\n\n```openui\nroot = Stack([c])\nc = BarChart({ labels: [\"Jan\"], values: [0] })\n```";

  it("strips the fence and keeps the prose when no tool was called", () => {
    const r = ai.stripUngroundedOpenUi(chart, 0);
    expect(r.stripped).toBe(true);
    expect(r.answer).not.toContain("```openui");
    expect(r.answer).toContain("Here is the trend.");
  });

  it("leaves it alone once any tool ran, and leaves a number-free program alone", () => {
    expect(ai.stripUngroundedOpenUi(chart, 1)).toEqual({ answer: chart, stripped: false });
    const callout = "```openui\nroot = Stack([Callout({ text: \"Ask me\" })])\n```";
    expect(ai.stripUngroundedOpenUi(callout, 0).stripped).toBe(false);
  });

  it("records the strip as an ungrounded fallback the browser cannot overwrite", () => {
    expect(openUiAtAnswer(true, "x", { ungroundedStripped: true })).toEqual({ program: true, outcome: "fallback", reason: "ungrounded" });
    expect(openUiAtAnswer(false, "x", { ungroundedStripped: true })).toBeNull();
  });

  it("pushes back only on data-bearing questions", () => {
    for (const q of ["Can u show the trend of tickets in monthly chart wise", "What is waiting for me to approve?", "How was my attendance this week?", "Hours by project this month as a chart", "Who is overloaded next week?", "Which projects are over budget?", "When is the next holiday?", "Any unread notifications?"]) {
      expect(ai.looksDataBearing(q), q).toBe(true);
    }
    for (const q of ["hi", "thanks!", "How do I raise a change request?", "What is the capital of France?"]) {
      expect(ai.looksDataBearing(q), q).toBe(false);
    }
  });

  it("tells the model history is context, never a data source", () => {
    const system = buildAskSystemPrompt({ allowedTools: [], allowedActions: [], openUiBlock: "" });
    expect(system).toContain("EARLIER ANSWERS ARE CONTEXT, NEVER A DATA SOURCE");
  });
});

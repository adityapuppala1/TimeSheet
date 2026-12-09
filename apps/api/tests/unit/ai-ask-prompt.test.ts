/**
 * The Ask AI prompt split: a stable system part (cached by the provider) and a volatile user turn.
 * Caching is a prefix match, so the property that matters is that nothing per-question or per-step
 * can reach the system part.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/config/prisma.js", () => ({ prisma: {} }));
vi.mock("../../src/services/ai.service.js", () => ({ redactSecrets: (text: string) => text }));

const { buildAskSystemPrompt, buildAskUserTurn } = await import("../../src/services/ai-ask-prompt.js");
const { AI_CHAT_TOOLS } = await import("../../src/services/ai-chat-tools.js");
const { AI_CHAT_ACTIONS } = await import("../../src/services/ai-chat-actions.js");
const { visibleTools } = await import("../../src/services/ai-chat-guardrails.js");
const { buildOpenUiCataloguePrompt } = await import("../../src/services/ai-openui.service.js");

const engineer = { id: "u1", role: "EMPLOYEE", permissions: ["tickets:view"] };
const systemFor = (actor: typeof engineer, openUiBlock = "") =>
  buildAskSystemPrompt({ allowedTools: visibleTools(AI_CHAT_TOOLS, actor), allowedActions: visibleTools(AI_CHAT_ACTIONS, actor), openUiBlock });

describe("the Ask AI system prompt", () => {
  it("is byte-identical for two steps and two askers with the same permissions", () => {
    // Two consecutive steps of one question rebuild nothing (askWorkspaceChat builds it once), and
    // a different person with the same role gets the same cached prefix.
    expect(systemFor(engineer)).toBe(systemFor({ ...engineer, id: "u2" }));
    expect(systemFor(engineer, buildOpenUiCataloguePrompt())).toBe(systemFor(engineer, buildOpenUiCataloguePrompt()));
  });

  it("never carries the date, the asker or the question", () => {
    const system = systemFor(engineer);
    expect(system).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(system).not.toContain("QUESTION:");
    expect(system).not.toContain("RECENT CONVERSATION");
  });

  it("lists tools in registry order, so the prefix is deterministic", () => {
    const system = systemFor(engineer);
    const names = visibleTools(AI_CHAT_TOOLS, engineer).map((t) => t.name);
    const positions = names.map((n) => system.indexOf(`- ${n}:`));
    expect(positions.every((p) => p >= 0)).toBe(true);
    // Within a group the order is the registry's; groups appear in first-seen order.
    const byGroup = new Map<string, number[]>();
    visibleTools(AI_CHAT_TOOLS, engineer).forEach((t, i) => byGroup.set(t.group, [...(byGroup.get(t.group) ?? []), positions[i]]));
    for (const list of byGroup.values()) expect([...list].sort((a, b) => a - b)).toEqual(list);
  });

  it("keeps the markdown table and ```chart guidance only when OpenUI is off", () => {
    const off = systemFor(engineer);
    expect(off).toContain("show a table AND one chart");
    expect(off).toContain("Use tables for");
    expect(off).toContain("copy this shape exactly");
    expect(off).toContain("```mermaid");

    const on = systemFor(engineer, buildOpenUiCataloguePrompt());
    expect(on).not.toContain("show a table AND one chart");
    expect(on).not.toContain("Use tables for");
    expect(on).not.toContain("copy this shape exactly"); // the ```chart example block
    expect(on).toContain("```mermaid");
    expect(on).toContain(buildOpenUiCataloguePrompt());
  });

  it("shrinks the routing list to the confusable pairs; the rest lives in tool descriptions", () => {
    const system = systemFor(engineer);
    expect(system).toContain("PICKING BETWEEN SIMILAR TOOLS");
    expect(system).not.toContain("READING INTENT");
    expect(AI_CHAT_TOOLS.find((t) => t.name === "my_timesheets")!.description).toMatch(/where did my time go/);
    expect(AI_CHAT_TOOLS.find((t) => t.name === "find_people")!.description).toMatch(/who reports to whom/);
  });
});

describe("the Ask AI user turn", () => {
  it("carries the date, the asker, history, style and question", () => {
    const turn = buildAskUserTurn({
      today: "2026-12-09",
      asker: { name: "Asha", role: "EMPLOYEE" },
      historyLines: "Q: hi\nA: hello",
      answerStyleGuidance: "Short.",
      question: "How many tickets?",
      extra: "\nWhat the tools have returned so far: x"
    });
    expect(turn).toContain("Today's date is 2026-12-09. The person asking is Asha (EMPLOYEE).");
    expect(turn).toContain("RECENT CONVERSATION");
    expect(turn).toContain("QUESTION: How many tickets?");
    expect(turn.endsWith("What the tools have returned so far: x")).toBe(true);
  });
});

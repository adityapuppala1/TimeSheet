import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { AnswerSources, FollowUpChips } from "../../src/components/ai/answer-extras";
import { FOLLOW_UPS, TOOL_SOURCES, clarifyChoices, followUpsFor, sourcesFor } from "../../src/lib/ask-ai-sources";

describe("sourcesFor", () => {
  it("maps tools to distinct screens in call order", () => {
    const s = sourcesFor([{ tool: "my_attendance" }, { tool: "ticket_trend" }, { tool: "search_tickets" }]);
    expect(s.map((x) => x.label)).toEqual(["Attendance", "Tickets"]);
  });
  it("is empty for no tools or unmapped tools", () => {
    expect(sourcesFor([])).toEqual([]);
    expect(sourcesFor([{ tool: "ci_runs" }])).toEqual([]);
  });
  it("links search_documents sources to the ticket or help article itself", () => {
    const s = sourcesFor([
      {
        tool: "search_documents",
        references: [
          { kind: "ticket", id: "t 1", key: "APO-1", title: "SSO loop" },
          { kind: "help", id: "ask-ai", key: "Help", title: "Ask AI" },
          { kind: "ticket", id: "t 1", key: "APO-1", title: "SSO loop" }
        ]
      },
      { tool: "search_tickets" }
    ]);
    expect(s).toEqual([
      { label: "APO-1", to: "/app/tickets?open=t%201" },
      { label: "Ask AI", to: "/app/help#ask-ai" },
      { label: "Tickets", to: "/app/tickets" }
    ]);
  });
  it("only links /app routes", () => {
    for (const s of Object.values(TOOL_SOURCES)) expect(s.to.startsWith("/app/")).toBe(true);
  });
});

describe("followUpsFor", () => {
  const all = new Set(Object.values(FOLLOW_UPS).flat().map((f) => f.needs).filter(Boolean) as string[]);
  it("caps at three and dedupes", () => {
    const out = followUpsFor([{ tool: "ticket_trend" }, { tool: "ticket_trend" }, { tool: "search_tickets" }], all);
    expect(out.length).toBe(3);
    expect(new Set(out).size).toBe(3);
  });
  it("drops follow-ups needing a tool the user cannot use", () => {
    const calls = [{ tool: "my_team" }];
    expect(followUpsFor(calls, new Set())).toEqual([]);
    expect(followUpsFor(calls, new Set(["workload"]))).toEqual(["Who is overloaded next week?"]);
  });
  it("returns nothing without tools", () => {
    expect(followUpsFor([], all)).toEqual([]);
  });
});

describe("answer extras", () => {
  const html = (node: React.ReactElement) => renderToStaticMarkup(createElement(MemoryRouter, null, node));
  it("renders linked sources and nothing when no tool ran", () => {
    const out = html(createElement(AnswerSources, { calls: [{ tool: "my_attendance", detail: "" }, { tool: "ticket_trend", detail: "" }] }));
    expect(out).toContain("Based on:");
    expect(out).toContain('href="/app/attendance"');
    expect(out).toContain('href="/app/tickets"');
    expect(html(createElement(AnswerSources, { calls: [] }))).toBe("");
  });
  it("renders chips as buttons for the used tool, none without tools", () => {
    const out = html(createElement(FollowUpChips, { calls: [{ tool: "ticket_trend", detail: "" }], allowed: new Set<string>(), onPick: () => undefined }));
    expect(out).toContain("<button");
    expect(out).toContain("Show only unresolved");
    expect(html(createElement(FollowUpChips, { calls: [], allowed: new Set<string>(), onPick: () => undefined }))).toBe("");
  });
});

describe("clarify choices", () => {
  const clarify = { tool: "clarify", detail: JSON.stringify(["Ravi Kumar (Engineer)", "Ravi Shah (Sales)"]) };
  it("replace the static follow-ups when the answer asked which one", () => {
    expect(followUpsFor([{ tool: "find_entity", detail: "{}" }, clarify], new Set(["workload"]))).toEqual(["Ravi Kumar (Engineer)", "Ravi Shah (Sales)"]);
  });
  it("are empty for a malformed or absent detail", () => {
    expect(clarifyChoices([{ tool: "clarify", detail: "not json" }])).toEqual([]);
    expect(clarifyChoices([{ tool: "search_tickets", detail: "{}" }])).toEqual([]);
  });
  it("render as a 'Choose one' group, and clarifyOnly hides static follow-ups", () => {
    const html = renderToStaticMarkup(createElement(FollowUpChips, { calls: [{ tool: "find_entity", detail: "{}" }, clarify], allowed: new Set<string>(), onPick: () => undefined }));
    expect(html).toContain('aria-label="Choose one"');
    expect(html).toContain("Ravi Shah (Sales)");
    const none = renderToStaticMarkup(createElement(FollowUpChips, { calls: [{ tool: "ticket_trend", detail: "{}" }], allowed: new Set<string>(), onPick: () => undefined, clarifyOnly: true }));
    expect(none).toBe("");
  });
});

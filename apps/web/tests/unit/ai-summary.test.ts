import { describe, expect, it } from "vitest";
import { generatedText, howMadeText, regenerateHint, safeSummaryHref, showsWeeklySummary, sourceText, SUMMARY_ROUTES, teamViewFromSearch } from "../../src/lib/ai-summary";

describe("weekly summary links", () => {
  it("keeps only the allowed in-app screens", () => {
    for (const href of SUMMARY_ROUTES) expect(safeSummaryHref(href)).toBe(href);
    for (const bad of ["https://evil.test", "//evil.test/app/approvals", "javascript:alert(1)", "/app/admin", "/app/approvals?x=1", "", null, undefined, 7]) {
      expect(safeSummaryHref(bad)).toBeNull();
    }
  });
});

describe("the Team view a link opens", () => {
  it("reads ?view= and falls back to the board", () => {
    expect(teamViewFromSearch("?view=insights", false)).toBe("insights");
    expect(teamViewFromSearch("?view=approvals&dept=x", false)).toBe("approvals");
    expect(teamViewFromSearch("?view=calendar", true)).toBe("calendar");
    // The calendar needs leave.
    expect(teamViewFromSearch("?view=calendar", false)).toBe("board");
    expect(teamViewFromSearch("?view=admin", true)).toBe("board");
    expect(teamViewFromSearch("", true)).toBe("board");
  });
});

describe("the card's words", () => {
  it("names the source", () => {
    expect(sourceText("AI")).toBe("Written by AI");
    expect(sourceText("TEMPLATE")).toBe("Made from your team's figures");
  });

  it("says when regenerating is possible again", () => {
    const now = new Date("2026-12-07T10:00:00Z");
    expect(regenerateHint(true, null, now)).toBeNull();
    expect(regenerateHint(false, null, now)).toMatch(/being written/);
    expect(regenerateHint(false, "2026-12-07T10:30:00Z", now)).toBe("You can regenerate it again within the hour.");
    expect(regenerateHint(false, "2026-12-08T09:10:00Z", now)).toBe("You can regenerate it again in about 24 hours.");
    expect(regenerateHint(false, "2026-12-07T09:00:00Z", now)).toBeNull();
    expect(regenerateHint(false, "not a date", now)).toBeNull();
  });

  it("formats the generated time, or nothing", () => {
    expect(generatedText(null)).toBe("");
    expect(generatedText("nope")).toBe("");
    expect(generatedText("2026-12-07T08:05:00Z")).toMatch(/^Generated 7 Dec/);
  });
});

describe("weekly summary card", () => {
  it("is hidden while off and for someone with no direct reports (no 'Write it now' that can only fail)", () => {
    expect(showsWeeklySummary({ enabled: false })).toBe(false);
    expect(showsWeeklySummary({ enabled: true, hasReports: false })).toBe(false);
    expect(showsWeeklySummary({ enabled: true, hasReports: true })).toBe(true);
    // An older server without the flag keeps today's behaviour.
    expect(showsWeeklySummary({ enabled: true })).toBe(true);
    expect(showsWeeklySummary(undefined)).toBe(false);
  });

  it("'How this was made' only mentions the AI when the AI wrote it", () => {
    expect(howMadeText("AI")).toMatch(/AI wrote this/);
    expect(howMadeText("AI")).toMatch(/P1, P2/);
    expect(howMadeText("TEMPLATE")).not.toMatch(/sent as|AI wrote/);
    expect(howMadeText("TEMPLATE")).toMatch(/Nothing was sent to an AI/);
  });
});

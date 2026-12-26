/**
 * Pins the two pure pieces of the email analytics read model.
 *
 * `resolveLogTemplate` is the whole reason that service exists: `EmailLog.template` holds a
 * notification CATEGORY for worker-driven sends and a templateKey for transactional ones, so the
 * mapping back to a template card is hand-maintained. A silent regression here does not throw —
 * it just moves counts onto the wrong card or drops them into "unmapped", which is exactly the
 * kind of quiet wrongness a dashboard cannot self-report.
 *
 * `normalizeErrorMessage` is the grouping key for failure debugging. Under-normalising splits one
 * misconfiguration into hundreds of one-off rows; over-normalising merges genuinely different
 * SMTP rejections, so both directions are pinned.
 */
import { describe, expect, it } from "vitest";
import {
  buildHourlyBreakdown,
  normalizeErrorMessage,
  reconcilePerTemplate,
  resolveLogTemplate
} from "../../src/services/email-analytics.service.js";

describe("resolveLogTemplate", () => {
  it("maps a category that is spelled like its template key straight through", () => {
    expect(resolveLogTemplate("timesheet.approved")).toEqual({ cards: ["timesheet.approved"], isTest: false });
  });

  it("maps a transactional templateKey that has no category at all", () => {
    expect(resolveLogTemplate("welcome")).toEqual({ cards: ["welcome"], isTest: false });
  });

  it("routes the enrollment REMINDER category onto the enrollment REQUIRED card", () => {
    expect(resolveLogTemplate("face.enrollment_reminder")).toEqual({ cards: ["face.enrollment_required"], isTest: false });
  });

  it("attributes the one escalation category to both templates it can produce", () => {
    expect(resolveLogTemplate("reminder.escalation").cards).toEqual([
      "reminder.escalation.employee",
      "reminder.escalation.manager"
    ]);
  });

  it("flags editor test sends and still resolves them to their card", () => {
    expect(resolveLogTemplate("welcome.test")).toEqual({ cards: ["welcome"], isTest: true });
  });

  it("resolves the two categories that were being sent with no editable template", () => {
    // This test used to assert the OPPOSITE, and it was right to: `digest.bug_pattern` and
    // `ticket.stale_nudge` were dispatched in code and missing from `TEMPLATE_VARIABLES`, so the
    // editor never listed them, no administrator could change a word, and their delivery analytics
    // fell into the unmapped bucket. They are registered now, so each attaches to its own card like
    // every other template — which is what the analytics were always supposed to show.
    expect(resolveLogTemplate("digest.bug_pattern").cards).toEqual(["digest.bug_pattern"]);
    expect(resolveLogTemplate("ticket.stale_nudge").cards).toEqual(["ticket.stale_nudge"]);
  });

  it("still returns no card for something that is genuinely not a template", () => {
    // The unmapped bucket has to keep existing: an ad-hoc send is real and must be reported rather
    // than silently dropped or forced onto a card it does not belong to.
    expect(resolveLogTemplate("ad-hoc").cards).toEqual([]);
  });
});

describe("normalizeErrorMessage", () => {
  it("groups the same rejection for different recipients", () => {
    const a = normalizeErrorMessage("550 5.1.1 <aanya@example.com>: Recipient address rejected: User unknown");
    const b = normalizeErrorMessage("550 5.1.1 <dev@example.com>: Recipient address rejected: User unknown");
    expect(a).toBe(b);
    // The SMTP status codes are the signal and must survive normalisation.
    expect(a).toContain("550 5.1.1");
  });

  it("strips volatile queue ids, hosts and timestamps", () => {
    const a = normalizeErrorMessage("451 4.3.0 queued as 4Gq3Yz1234z from 10.0.11.4 at 2026-08-07T10:22:31Z");
    const b = normalizeErrorMessage("451 4.3.0 queued as 7Hb9Xw5678q from 10.0.11.9 at 2026-08-06T02:04:09Z");
    expect(a).toBe(b);
  });

  it("keeps genuinely different rejections apart", () => {
    expect(normalizeErrorMessage("535 5.7.8 Authentication credentials invalid")).not.toBe(
      normalizeErrorMessage("550 5.7.1 Message rejected as spam")
    );
  });

  it("collapses Gmail's compound session token INCLUDING its ordinal suffix", () => {
    // The real-world shape that motivated this: identical 421 throttles were splitting into one
    // group per `.N` because the two token halves normalise to <id> but the joiner and ordinal
    // survived — `<id>-<id>.2` vs `<id>-<id>.6` are different strings.
    const a = normalizeErrorMessage(
      "Data command failed: 421-4.3.0 Temporary System Problem. Try again later. For more information, go to 421 4.3.0 https://support.google.com/a/answer/3221692 a1b2c3d4e5-f6a7b8c9d0.2 - gsmtp"
    );
    const b = normalizeErrorMessage(
      "Data command failed: 421-4.3.0 Temporary System Problem. Try again later. For more information, go to 421 4.3.0 https://support.google.com/a/answer/3221692 e5d4c3b2a1-x9y8z7w6v5.6 - gsmtp"
    );
    expect(a).toBe(b);
    // The SMTP status code is the signal and must survive the compound-id collapse untouched.
    expect(a).toContain("421-4.3.0");
    expect(a).toContain("421 4.3.0");
  });

  it("collapses whitespace and caps runaway multi-line SMTP transcripts", () => {
    expect(normalizeErrorMessage("  550   line one\n  line two  ")).toBe("550 line one line two");
    expect(normalizeErrorMessage("x".repeat(1000)).length).toBe(300);
  });
});

describe("reconcilePerTemplate", () => {
  const g = (template: string, status: string, n: number) => ({ template, status, n });

  it("counts a range's sends, and still trends a template whose only traffic is today", () => {
    // The range ends before today, so `welcome` has no window rows at all — its trend must not
    // vanish with them (the old all-time loop only visited templates present in the main counts).
    const { perTemplate, totals } = reconcilePerTemplate(
      [g("timesheet.approved", "SENT", 4), g("timesheet.approved", "FAILED", 1)],
      [g("welcome", "SENT", 2)],
      [g("welcome", "SENT", 1)]
    );
    const approved = perTemplate.find((r) => r.key === "timesheet.approved")!;
    expect(approved).toMatchObject({ total: 5, sent: 4, failed: 1, today: 0 });
    expect(perTemplate.find((r) => r.key === "welcome")).toMatchObject({ total: 0, today: 2, yesterday: 1 });
    expect(totals).toMatchObject({ total: 5, sent: 4, failed: 1 });
  });

  it("attributes a shared category to both cards and flags them, without double-counting the totals", () => {
    const { perTemplate, totals } = reconcilePerTemplate([g("reminder.escalation", "SENT", 3)], [], []);
    expect(perTemplate.find((r) => r.key === "reminder.escalation.employee")).toMatchObject({ total: 3, shared: true });
    expect(perTemplate.find((r) => r.key === "reminder.escalation.manager")).toMatchObject({ total: 3, shared: true });
    expect(totals.total).toBe(3);
  });

  it("keeps test sends and unmapped values visible", () => {
    const { perTemplate, unmapped, totals } = reconcilePerTemplate([g("welcome.test", "SENT", 2), g("ad-hoc", "FAILED", 1)], [], []);
    expect(perTemplate.find((r) => r.key === "welcome")).toMatchObject({ total: 2, test: 2 });
    expect(unmapped).toEqual([expect.objectContaining({ template: "ad-hoc", total: 1, failed: 1 })]);
    expect(totals).toMatchObject({ total: 3, test: 2, unmapped: 1 });
  });
});

describe("buildHourlyBreakdown", () => {
  it("zero-fills 24 hours and folds rows per hour and per template", () => {
    const day = buildHourlyBreakdown("2026-12-11", [
      { hour: 9, template: "welcome", status: "SENT", n: 3 },
      { hour: 9, template: "welcome", status: "FAILED", n: 1 },
      { hour: 14, template: "timesheet.submitted", status: "SENT", n: 2 }
    ]);
    expect(day.hours).toHaveLength(24);
    expect(day.hours[9]).toEqual({ hour: 9, sent: 3, failed: 1, queued: 0, total: 4 });
    expect(day.hours[0].total).toBe(0);
    expect(day.totals).toEqual({ sent: 5, failed: 1, queued: 0, total: 6 });
    // Busiest first.
    expect(day.templates.map((t) => t.key)).toEqual(["welcome", "timesheet.submitted"]);
    const welcome = day.templates[0];
    expect(welcome.hours[9]).toBe(4);
    expect(welcome.failedHours[9]).toBe(1);
    expect(welcome.hours.reduce((a, b) => a + b, 0)).toBe(welcome.total);
  });

  it("labels shared and unmapped rows the same way the per-template table does", () => {
    const day = buildHourlyBreakdown("2026-12-11", [
      { hour: 8, template: "reminder.escalation", status: "SENT", n: 2 },
      { hour: 8, template: "ad-hoc", status: "SENT", n: 1 },
      { hour: 8, template: "reset.test", status: "SENT", n: 1 }
    ]);
    expect(day.templates.find((t) => t.key === "reminder.escalation.manager")).toMatchObject({ shared: true, sharedWith: ["reminder.escalation.employee"] });
    expect(day.templates.find((t) => t.key === "ad-hoc")).toMatchObject({ mapped: false, total: 1 });
    expect(day.templates.find((t) => t.key === "reset")).toMatchObject({ mapped: true, test: 1 });
    // The day total counts each log row once, even though the shared row appears on two cards.
    expect(day.totals.total).toBe(4);
  });
});

describe("HRMS mail that is logged under another category", () => {
  it("counts a probation reminder, a blocked exit and a roster notice on their own cards", () => {
    expect(resolveLogTemplate("hr.probation_reminder").cards).toEqual(["hr.probation"]);
    expect(resolveLogTemplate("hr.exit_action").cards).toEqual(["hr.exit"]);
    expect(resolveLogTemplate("attendance.roster").cards).toEqual(["roster.notice"]);
    expect(resolveLogTemplate("attendance.roster_action").cards).toEqual(["roster.notice"]);
  });

  it("shares the leave categories with the attendance requests, but never a test send", () => {
    expect(resolveLogTemplate("leave.requested").cards).toContain("attendance.requested");
    expect(resolveLogTemplate("leave.decided").cards).toContain("hr.wfh_cancelled");
    expect(resolveLogTemplate("leave.decided.test").cards).toEqual(["leave.decided"]);
  });
});

/**
 * Pins the Email templates screen's grouping, search and filters (lib/email-template-categories.ts).
 *
 * The guard that matters most is the first one: categories are derived from key prefixes, so a
 * feature that ships a template under a NEW prefix would quietly land in "Other". Reading the real
 * key list from the API source makes that a failing test instead of a mystery group on screen.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  categoryOf,
  countByCategory,
  filterTemplates,
  groupByCategory,
  matchesTemplateSearch,
  type FilterableTemplate,
  type TemplateFilter
} from "../../src/lib/email-template-categories";

function shippedTemplateKeys(): string[] {
  const source = readFileSync(resolve(__dirname, "../../../api/src/services/template-store.service.ts"), "utf8");
  const start = source.indexOf("TEMPLATE_VARIABLES");
  const body = source.slice(start, source.indexOf("export const TEMPLATE_KEYS"));
  return [...body.matchAll(/^\s+"?([a-z_][\w.]*)"?\s*:\s*\[/gm)].map((m) => m[1]);
}

const row = (key: string, extra: Partial<FilterableTemplate> = {}): FilterableTemplate => ({
  key,
  description: "",
  variables: [],
  hasOverride: false,
  enabled: true,
  ...extra
});

const noVolume = () => undefined;
const base: TemplateFilter = { search: "", category: "all", status: "all", sort: "category" };

describe("categoryOf", () => {
  it("puts every shipped template in a named area, never Other", () => {
    const keys = shippedTemplateKeys();
    expect(keys.length).toBeGreaterThan(40);
    expect(keys.filter((key) => categoryOf(key) === "other")).toEqual([]);
  });

  it("routes keys whose prefix is not their area", () => {
    expect(categoryOf("sla.breach")).toBe("timesheets");
    expect(categoryOf("reminder.daily")).toBe("timesheets");
    expect(categoryOf("reminder.punch_in")).toBe("attendance");
    expect(categoryOf("goal.digest")).toBe("digests");
    expect(categoryOf("hr.probation")).toBe("exits");
    expect(categoryOf("hr.wfh_cancelled")).toBe("attendance");
    // The storage warning is a plan limit, read by the same super admins as the billing mail.
    expect(categoryOf("storage.warning")).toBe("billing");
  });

  it("does not let a bare-word rule match a longer key", () => {
    // "reset" is an exact key, not a prefix — "resetting.x" is not an account email.
    expect(categoryOf("reset")).toBe("account");
    expect(categoryOf("resetting.x")).toBe("other");
  });
});

describe("the HR areas", () => {
  it("splits HR mail into its own areas, with People & HR for the rest", () => {
    expect(categoryOf("leave.decided")).toBe("leave");
    expect(categoryOf("hr.candidate_offer")).toBe("hiring");
    expect(categoryOf("hr.interview")).toBe("hiring");
    expect(categoryOf("hr.joiner_link")).toBe("joining");
    expect(categoryOf("hr.exit_handover")).toBe("exits");
    expect(categoryOf("hr.expense_paid")).toBe("pay");
    expect(categoryOf("hr.document_expiring")).toBe("people");
  });
});

describe("matchesTemplateSearch", () => {
  const trial = row("billing.trial_ending", { description: "Sent 7, 3 and 1 days before a trial ends.", variables: ["workspace"] });

  it("matches spaced words against the dotted key", () => {
    expect(matchesTemplateSearch(trial, "trial ending")).toBe(true);
  });

  it("matches description, variables and area name", () => {
    expect(matchesTemplateSearch(trial, "days before")).toBe(true);
    expect(matchesTemplateSearch(trial, "WORKSPACE")).toBe(true);
    expect(matchesTemplateSearch(trial, "billing")).toBe(true);
  });

  it("requires every word, so more words narrow the result", () => {
    expect(matchesTemplateSearch(trial, "trial payroll")).toBe(false);
  });
});

describe("filterTemplates", () => {
  const rows = [
    row("ticket.assigned"),
    row("welcome", { hasOverride: true }),
    row("billing.payment_failed", { enabled: false }),
    row("timesheet.submitted")
  ];
  const volume = new Map([
    ["welcome", { total: 10, failed: 0, today: 1 }],
    ["timesheet.submitted", { total: 4, failed: 2, today: 0 }]
  ]);
  const volumeOf = (key: string) => volume.get(key);

  it("orders by area when grouping", () => {
    expect(filterTemplates(rows, base, noVolume).map((r) => r.key)).toEqual([
      "welcome",
      "billing.payment_failed",
      "timesheet.submitted",
      "ticket.assigned"
    ]);
  });

  it("filters by area and status", () => {
    expect(filterTemplates(rows, { ...base, category: "billing" }, noVolume).map((r) => r.key)).toEqual(["billing.payment_failed"]);
    expect(filterTemplates(rows, { ...base, status: "customized" }, noVolume).map((r) => r.key)).toEqual(["welcome"]);
    expect(filterTemplates(rows, { ...base, status: "disabled" }, noVolume).map((r) => r.key)).toEqual(["billing.payment_failed"]);
    expect(filterTemplates(rows, { ...base, status: "failing" }, volumeOf).map((r) => r.key)).toEqual(["timesheet.submitted"]);
    expect(filterTemplates(rows, { ...base, status: "never" }, volumeOf).map((r) => r.key)).toEqual(["billing.payment_failed", "ticket.assigned"]);
  });

  it("sorts by sends and failures", () => {
    expect(filterTemplates(rows, { ...base, sort: "sends" }, volumeOf).map((r) => r.key).slice(0, 2)).toEqual(["welcome", "timesheet.submitted"]);
    expect(filterTemplates(rows, { ...base, sort: "failures" }, volumeOf)[0].key).toBe("timesheet.submitted");
  });

  it("counts chips without the area filter, so other chips never read zero", () => {
    const counts = countByCategory(rows, { search: "", status: "all" }, noVolume);
    expect(counts.get("billing")).toBe(1);
    expect(counts.get("tickets")).toBe(1);
  });

  it("groups in display order", () => {
    expect(groupByCategory(filterTemplates(rows, base, noVolume)).map((g) => g.category.id)).toEqual([
      "account",
      "billing",
      "timesheets",
      "tickets"
    ]);
  });

  it("puts a Buddy Chat alert with the other notices about running the workspace", () => {
    expect(categoryOf("buddy.alert")).toBe("operations");
  });
});

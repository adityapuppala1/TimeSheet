import type { TicketStatus } from "@timesheet/shared";
import { describe, expect, it } from "vitest";
import { dueWord } from "../../src/components/phone/ticket/words";
import { activeFilters, matching, quickChip, quickFilters } from "../../src/components/phone/work/list";
import { heroLine } from "../../src/components/phone/work/mywork";

const rest = { projectId: "all", moduleId: "all", status: "all", priority: "all", type: "all", reporterId: "all", onlyMine: false, groupBy: "none", sprintId: "all" };
const row = (key: string, title: string, slaBreachAt: string | null, more: { status?: TicketStatus; dueAt?: string } = {}) => ({ key, title, slaBreachAt, status: "OPEN" as TicketStatus, dueAt: null as string | null, ...more, project: { name: "Web shop" }, assignee: { name: "Asha Rao" } });

describe("the phone's list of tickets", () => {
  const rows = [row("SHOP-1", "Checkout fails", "2026-01-01"), row("SHOP-2", "Release note", null)];

  it("searches key, title, project and person", () => {
    expect(matching(rows, "shop-2", false)).toHaveLength(1);
    expect(matching(rows, "asha", false)).toHaveLength(2);
    expect(matching(rows, "", true).map((r) => r.key)).toEqual(["SHOP-1"]);
  });

  it("counts a passed date as overdue before the sweep has marked it, and never a finished ticket", () => {
    const past = "2000-01-01T00:00:00Z";
    const list = [
      row("A-1", "late, not marked yet", null, { dueAt: past }),
      row("A-2", "resolved after a breach", past, { status: "RESOLVED", dueAt: past }),
      row("A-3", "closed", past, { status: "CLOSED" }),
      row("A-4", "due later", null, { dueAt: "2999-01-01T00:00:00Z" })
    ];
    expect(matching(list, "", true).map((r) => r.key)).toEqual(["A-1"]);
    expect(list.map((r) => dueWord(r)?.text)).toEqual(["Overdue", undefined, undefined, undefined]);
    expect(dueWord({ status: "RESOLVED", dueAt: new Date().toISOString(), slaBreachAt: null })).toBeNull();
  });

  it("says which quick chip the filters stand for, and back", () => {
    for (const quick of ["all", "mine", "open", "progress"] as const) expect(quickChip(quickFilters(quick), false)).toBe(quick);
    expect(quickChip({ onlyMine: false, status: "CLOSED" }, false)).toBe("other");
    expect(quickChip(rest, true)).toBe("overdue");
  });

  it("counts the filters that are on", () => {
    expect(activeFilters(rest)).toBe(0);
    expect(activeFilters({ ...rest, priority: "HIGH", onlyMine: true, groupBy: "status" })).toBe(3);
  });
});

describe("the line under My work", () => {
  const data = (overdue: number, today: number, total: number) => ({ overdue: Array(overdue), today: Array(today), counts: { total, blocked: 0 } }) as unknown as Parameters<typeof heroLine>[0];

  it("leaves out what is not late", () => {
    expect(heroLine(data(0, 2, 5))).toBe("2 due today, 5 open");
    expect(heroLine(data(1, 0, 5))).toBe("1 overdue, 0 due today, 5 open");
    expect(heroLine(data(0, 0, 0))).toBe("Nothing open");
  });
});

/**
 * HRMS phase 4a, Task 2: the pure checklist rules (services/hr-checklists/checklist-rules.ts) and the
 * kind registry (checklist-kinds.ts). Plan 4a D1, D2, D4, D7-D10, D13. Invented ids only.
 */
import { describe, expect, it } from "vitest";
import {
  hrChecklistAnchorTooOld,
  hrChecklistDocumentState,
  hrChecklistDueDate,
  hrChecklistDueState,
  hrChecklistOffsetFor,
  hrChecklistProgress,
  hrChecklistReminderDue,
  hrChecklistRunComplete,
  isHrChecklistActiveHuman,
  isHrChecklistTaskOnOwnSubject,
  redatedHrChecklistTasks,
  resolveHrChecklistAssignee
} from "../../src/services/hr-checklists/checklist-rules.js";
import {
  hrChecklistKindSpec,
  hrChecklistOpenKey,
  liveHrChecklistKindSpecs,
  requireHrChecklistKind
} from "../../src/services/hr-checklists/checklist-kinds.js";
import { AppError } from "../../src/middleware/error.js";

describe("hrChecklistDueDate / hrChecklistOffsetFor", () => {
  it("hrChecklistDueDate crosses months, years and 29 February; offset 0 is the anchor; hrChecklistOffsetFor inverts it", () => {
    expect(hrChecklistDueDate("2026-12-15", 0)).toBe("2026-12-15");
    expect(hrChecklistDueDate("2026-01-31", 1)).toBe("2026-02-01");
    expect(hrChecklistDueDate("2026-12-29", 5)).toBe("2027-01-03");
    expect(hrChecklistDueDate("2027-01-02", -3)).toBe("2026-12-30");
    expect(hrChecklistDueDate("2028-02-28", 1)).toBe("2028-02-29");
    expect(hrChecklistDueDate("2027-02-28", 1)).toBe("2027-03-01");
    expect(hrChecklistDueDate("2028-03-01", -1)).toBe("2028-02-29");
    expect(hrChecklistDueDate("2026-06-01", 365)).toBe("2027-06-01");
    expect(hrChecklistDueDate("2026-06-01", -90)).toBe("2026-03-03");

    for (const [anchor, offset] of [
      ["2026-12-15", 0],
      ["2026-12-29", 5],
      ["2028-03-01", -1],
      ["2026-06-01", 365],
      ["2026-06-01", -90],
      ["2028-02-29", 730]
    ] as const) {
      expect(hrChecklistOffsetFor(anchor, hrChecklistDueDate(anchor, offset))).toBe(offset);
    }

    // An impossible day or a fractional offset is a fixed RangeError that never quotes the input.
    for (const bad of [() => hrChecklistDueDate("2026-02-30", 0), () => hrChecklistDueDate("not-a-date", 0), () => hrChecklistDueDate("2026-12-15", 1.5)]) {
      expect(bad).toThrow(RangeError);
      try {
        bad();
      } catch (error) {
        expect((error as Error).message).not.toMatch(/2026|not-a-date|1\.5/);
      }
    }
    expect(() => hrChecklistOffsetFor("2026-12-15", "2026-13-01")).toThrow(RangeError);
  });
});

describe("hrChecklistAnchorTooOld", () => {
  it("D6: 30 days ago still starts, 31 days ago is too old, a future anchor and a null window never are", () => {
    const today = "2026-12-15";
    expect(hrChecklistAnchorTooOld("2026-11-15", today, 30)).toBe(false);
    expect(hrChecklistAnchorTooOld("2026-11-14", today, 30)).toBe(true);
    expect(hrChecklistAnchorTooOld(today, today, 30)).toBe(false);
    expect(hrChecklistAnchorTooOld("2027-03-01", today, 30)).toBe(false);
    expect(hrChecklistAnchorTooOld("2020-01-01", today, null)).toBe(false);
    // Across a year boundary.
    expect(hrChecklistAnchorTooOld("2026-12-02", "2027-01-01", 30)).toBe(false);
    expect(hrChecklistAnchorTooOld("2026-12-01", "2027-01-01", 30)).toBe(true);
    expect(() => hrChecklistAnchorTooOld("2026-02-30", today, 30)).toThrow(RangeError);
  });
});

describe("hrChecklistDueState", () => {
  it("hrChecklistDueState: done wins; yesterday overdue 1; today; tomorrow upcoming", () => {
    const today = "2026-12-15";
    expect(hrChecklistDueState("DONE", "2026-12-01", today)).toEqual({ dueState: "done", overdueDays: 0 });
    expect(hrChecklistDueState("SKIPPED", "2026-12-01", today)).toEqual({ dueState: "done", overdueDays: 0 });
    expect(hrChecklistDueState("TODO", "2026-12-14", today)).toEqual({ dueState: "overdue", overdueDays: 1 });
    expect(hrChecklistDueState("BLOCKED", "2026-11-15", today)).toEqual({ dueState: "overdue", overdueDays: 30 });
    expect(hrChecklistDueState("TODO", today, today)).toEqual({ dueState: "today", overdueDays: 0 });
    expect(hrChecklistDueState("TODO", "2026-12-16", today)).toEqual({ dueState: "upcoming", overdueDays: 0 });
    // Across a year boundary.
    expect(hrChecklistDueState("TODO", "2026-12-31", "2027-01-02")).toEqual({ dueState: "overdue", overdueDays: 2 });
  });
});

describe("resolveHrChecklistAssignee", () => {
  it("EMPLOYEE is the subject; MANAGER is an active manager; an inactive or self manager is null; a named owner who is the subject or inactive is null (D4)", () => {
    const activeIds = new Set(["asha", "mira", "ivan"]);
    const active = (id: string) => activeIds.has(id.toLowerCase());
    const subject = { id: "asha", managerId: "mira" };

    expect(resolveHrChecklistAssignee({ ownerRole: "EMPLOYEE", ownerUserId: null }, subject, active)).toBe("asha");
    expect(resolveHrChecklistAssignee({ ownerRole: "MANAGER", ownerUserId: null }, subject, active)).toBe("mira");
    // No manager, an inactive manager, the subject as their own manager (any casing): the HR queue.
    expect(resolveHrChecklistAssignee({ ownerRole: "MANAGER", ownerUserId: null }, { id: "asha", managerId: null }, active)).toBeNull();
    expect(resolveHrChecklistAssignee({ ownerRole: "MANAGER", ownerUserId: null }, { id: "asha", managerId: "gone" }, active)).toBeNull();
    expect(resolveHrChecklistAssignee({ ownerRole: "MANAGER", ownerUserId: null }, { id: "asha", managerId: "ASHA" }, active)).toBeNull();

    // A named owner: active and not the subject, else the queue.
    expect(resolveHrChecklistAssignee({ ownerRole: "IT", ownerUserId: "ivan" }, subject, active)).toBe("ivan");
    expect(resolveHrChecklistAssignee({ ownerRole: "IT", ownerUserId: "gone" }, subject, active)).toBeNull();
    expect(resolveHrChecklistAssignee({ ownerRole: "HR", ownerUserId: "Asha" }, subject, active)).toBeNull();
    expect(resolveHrChecklistAssignee({ ownerRole: "FINANCE", ownerUserId: null }, subject, active)).toBeNull();
    expect(resolveHrChecklistAssignee({ ownerRole: "ADMIN", ownerUserId: null }, subject, active)).toBeNull();
  });

  it("isHrChecklistActiveHuman: ACTIVE, not deleted, not an agent", () => {
    expect(isHrChecklistActiveHuman({ status: "ACTIVE", deletedAt: null, isAgent: false })).toBe(true);
    expect(isHrChecklistActiveHuman({ status: "INACTIVE", deletedAt: null, isAgent: false })).toBe(false);
    expect(isHrChecklistActiveHuman({ status: "PENDING_VERIFICATION", deletedAt: null, isAgent: false })).toBe(false);
    expect(isHrChecklistActiveHuman({ status: "ACTIVE", deletedAt: new Date(), isAgent: false })).toBe(false);
    expect(isHrChecklistActiveHuman({ status: "ACTIVE", deletedAt: null, isAgent: true })).toBe(false);
  });
});

describe("isHrChecklistTaskOnOwnSubject (D4 at read time)", () => {
  it("a non-EMPLOYEE task pointing at its own subject (any casing) is the HR queue's; the person's own task, another assignee or none is not", () => {
    expect(isHrChecklistTaskOnOwnSubject({ ownerRole: "IT", assigneeId: "asha" }, "asha")).toBe(true);
    expect(isHrChecklistTaskOnOwnSubject({ ownerRole: "MANAGER", assigneeId: "ASHA" }, "asha")).toBe(true);
    expect(isHrChecklistTaskOnOwnSubject({ ownerRole: "EMPLOYEE", assigneeId: "asha" }, "asha")).toBe(false);
    expect(isHrChecklistTaskOnOwnSubject({ ownerRole: "IT", assigneeId: "ivan" }, "asha")).toBe(false);
    expect(isHrChecklistTaskOnOwnSubject({ ownerRole: "HR", assigneeId: null }, "asha")).toBe(false);
    expect(isHrChecklistTaskOnOwnSubject({ ownerRole: "IT", assigneeId: "asha" }, null)).toBe(false);
  });
});

describe("hrChecklistDocumentState", () => {
  it("hrChecklistDocumentState: VERIFIED or NOT_REQUIRED -> verified; PENDING -> uploaded; none -> missing", () => {
    expect(hrChecklistDocumentState([])).toBe("missing");
    expect(hrChecklistDocumentState([{ status: "PENDING" }])).toBe("uploaded");
    expect(hrChecklistDocumentState([{ status: "VERIFIED" }])).toBe("verified");
    expect(hrChecklistDocumentState([{ status: "NOT_REQUIRED" }])).toBe("verified");
    expect(hrChecklistDocumentState([{ status: "PENDING" }, { status: "VERIFIED" }])).toBe("verified");
    // A REJECTED row the caller let through still counts for nothing.
    expect(hrChecklistDocumentState([{ status: "REJECTED" }])).toBe("missing");
  });
});

describe("hrChecklistReminderDue", () => {
  it("hrChecklistReminderDue: never on the due day; the day after; not again for 6 days; again on day 7 (Review Focus 5)", () => {
    const due = "2026-12-10";
    expect(hrChecklistReminderDue(due, null, "2026-12-09")).toBe(false);
    expect(hrChecklistReminderDue(due, null, "2026-12-10")).toBe(false);
    expect(hrChecklistReminderDue(due, null, "2026-12-11")).toBe(true);
    // Reminded on the 11th: quiet for the next six days, due again seven days later.
    for (const day of ["2026-12-11", "2026-12-12", "2026-12-15", "2026-12-17"]) expect(hrChecklistReminderDue(due, "2026-12-11", day)).toBe(false);
    expect(hrChecklistReminderDue(due, "2026-12-11", "2026-12-18")).toBe(true);
    expect(hrChecklistReminderDue(due, "2026-12-11", "2027-01-30")).toBe(true);
  });
});

describe("redatedHrChecklistTasks", () => {
  it("redatedHrChecklistTasks moves TODO and BLOCKED only and skips tasks already on the right date (Review Focus 1)", () => {
    // Asha's join date moves from the 5th to the 19th.
    const tasks = [
      { id: "t1", status: "DONE" as const, offsetDays: -3, dueDate: "2027-01-02" },
      { id: "t2", status: "SKIPPED" as const, offsetDays: 0, dueDate: "2027-01-05" },
      { id: "t3", status: "TODO" as const, offsetDays: 3, dueDate: "2027-01-08" },
      { id: "t4", status: "BLOCKED" as const, offsetDays: 5, dueDate: "2027-01-10" },
      // HR moved this one by hand: its offset was rewritten to 9, so it keeps its shift.
      { id: "t5", status: "TODO" as const, offsetDays: 9, dueDate: "2027-01-14" },
      // Already on the new date.
      { id: "t6", status: "TODO" as const, offsetDays: 1, dueDate: "2027-01-20" }
    ];
    expect(redatedHrChecklistTasks(tasks, "2027-01-19")).toEqual([
      { id: "t3", dueDate: "2027-01-22" },
      { id: "t4", dueDate: "2027-01-24" },
      { id: "t5", dueDate: "2027-01-28" }
    ]);
    // The same anchor again moves nothing.
    const moved = tasks.map((t) => ({ ...t, dueDate: t.status === "TODO" || t.status === "BLOCKED" ? hrChecklistDueDate("2027-01-19", t.offsetDays) : t.dueDate }));
    expect(redatedHrChecklistTasks(moved, "2027-01-19")).toEqual([]);
  });
});

describe("hrChecklistRunComplete / hrChecklistProgress", () => {
  it("hrChecklistRunComplete: empty false; all DONE/SKIPPED true; one BLOCKED false", () => {
    expect(hrChecklistRunComplete([])).toBe(false);
    expect(hrChecklistRunComplete(["DONE", "SKIPPED", "DONE"])).toBe(true);
    expect(hrChecklistRunComplete(["DONE", "BLOCKED"])).toBe(false);
    expect(hrChecklistRunComplete(["TODO"])).toBe(false);
  });

  it("hrChecklistProgress counts closed, total and open overdue tasks from the given today (D13)", () => {
    const today = "2026-12-15";
    expect(
      hrChecklistProgress(
        [
          { status: "DONE", dueDate: "2026-12-01" },
          { status: "SKIPPED", dueDate: "2026-12-01" },
          { status: "TODO", dueDate: "2026-12-14" },
          { status: "BLOCKED", dueDate: "2026-12-10" },
          { status: "TODO", dueDate: today },
          { status: "TODO", dueDate: "2026-12-20" }
        ],
        today
      )
    ).toEqual({ done: 2, total: 6, overdue: 2 });
    expect(hrChecklistProgress([], today)).toEqual({ done: 0, total: 0, overdue: 0 });
  });
});

describe("the kind registry (D1, D2)", () => {
  it("ONBOARDING (and, since phases 6 and 7, OFFBOARDING and PAYROLL) are live: ONBOARDING's spec gates on onboarding, anchors on the join date, starts from HR, never reminds for an inactive joiner", () => {
    const spec = hrChecklistKindSpec("ONBOARDING");
    expect(spec).toMatchObject({ kind: "ONBOARDING", module: "onboarding", startableByHr: true, remindWhenSubjectInactive: false, startWindowPastDays: 30 });
    // Phase 6 (plan 6 D9) registers OFFBOARDING and phase 7 (plan 7 D12) PAYROLL; their own specs are pinned in
    // hr-exit-checklist.test.ts and hr-payroll-checklist.test.ts.
    expect(liveHrChecklistKindSpecs().map((s) => s.kind)).toEqual(["ONBOARDING", "OFFBOARDING", "PAYROLL"]);
    for (const kind of ["RETIRED", "onboarding", "", "__proto__", "toString", 7, null, undefined]) expect(hrChecklistKindSpec(kind)).toBeNull();
    expect(requireHrChecklistKind("ONBOARDING")).toBe(spec);
    for (const kind of ["RETIRED", "FOO"]) {
      let caught: unknown;
      try {
        requireHrChecklistKind(kind);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(AppError);
      expect(caught).toMatchObject({ statusCode: 422, code: "HR_CHECKLIST_KIND_UNAVAILABLE", message: "This kind of checklist isn't available yet." });
    }
  });

  it("ONBOARDING's currentAnchor is the subject's join date as YYYY-MM-DD, or null without one", async () => {
    const spec = requireHrChecklistKind("ONBOARDING");
    const users: Record<string, { joinDate: Date | null }> = { asha: { joinDate: new Date("2027-01-05T00:00:00Z") }, ravi: { joinDate: null } };
    const db = { user: { findUnique: async ({ where }: { where: { id: string } }) => users[where.id] ?? null } } as never;
    expect(await spec.currentAnchor(db, { subjectUserId: "asha" })).toBe("2027-01-05");
    expect(await spec.currentAnchor(db, { subjectUserId: "ravi" })).toBeNull();
    expect(await spec.currentAnchor(db, { subjectUserId: "nobody" })).toBeNull();
    expect(await spec.currentAnchor(db, { subjectUserId: null })).toBeNull();
  });

  it("ONBOARDING's currentAnchors gives the same answers for many runs in one read (the reconcile, D8)", async () => {
    const spec = requireHrChecklistKind("ONBOARDING");
    const users = [
      { id: "Asha", joinDate: new Date("2027-01-05T00:00:00Z") },
      { id: "ravi", joinDate: null }
    ];
    const reads: unknown[] = [];
    const db = {
      user: {
        findMany: async (args: { where: { id: { in: string[] } } }) => {
          reads.push(args.where.id.in);
          return users.filter((u) => args.where.id.in.some((id) => id.toLowerCase() === u.id.toLowerCase()));
        }
      }
    } as never;
    const out = await spec.currentAnchors(db, [
      { id: "r1", subjectUserId: "asha" },
      { id: "r2", subjectUserId: "ravi" },
      { id: "r3", subjectUserId: "nobody" },
      { id: "r4", subjectUserId: null },
      { id: "r5", subjectUserId: "asha" }
    ]);
    expect([...out]).toEqual([
      ["r1", "2027-01-05"],
      ["r2", null],
      ["r3", null],
      ["r4", null],
      ["r5", "2027-01-05"]
    ]);
    expect(reads).toEqual([["asha", "ravi", "nobody"]]);
    // No run, no read.
    expect([...(await spec.currentAnchors(db, []))]).toEqual([]);
    expect(reads).toHaveLength(1);
  });

  it("re-exports the open key", () => {
    expect(hrChecklistOpenKey("ONBOARDING", "asha")).toBe("ONBOARDING:user:asha");
  });
});

/**
 * Programme phase 5 D14: a part finished before its checklist started (or before the conversion) is ticked too. What each action counts
 * as done, what is not, and that a task reopened by hand stays open. The database is a small fake.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { hrChecklistActions, type HrChecklistAction } from "@timesheet/shared";

type Row = Record<string, any>;
const db = vi.hoisted(() => ({ tables: {} as Record<string, Row[]> }));
const audit = vi.hoisted(() => vi.fn());
const hr = vi.hoisted(() => ({ onboarding: true, policies: [] as { status: string }[] }));
vi.mock("../../src/services/hrms-settings.service.js", () => ({ isHrmsModuleOn: async () => hr.onboarding }));
vi.mock("../../src/services/hr-policy-library/acknowledgement.service.js", () => ({ listMyHrPolicies: async () => ({ privacyNotice: null, policies: hr.policies }) }));

vi.mock("../../src/config/prisma.js", () => {
  const matches = (row: Row, where: Row = {}): boolean =>
    Object.entries(where).every(([key, want]) => {
      if (want === null || typeof want !== "object" || want instanceof Date) return (row[key] ?? null) === want;
      if ("in" in want) return want.in.includes(row[key]);
      return "not" in want && (row[key] ?? null) !== want.not;
    });
  const model = (name: string) => {
    const rows = (where?: Row) => (db.tables[name] ?? []).filter((r) => matches(r, where));
    return {
      findMany: async ({ where }: Row = {}) => rows(where),
      findFirst: async ({ where }: Row = {}) => rows(where)[0] ?? null,
      findUnique: async ({ where }: Row) => rows(where)[0] ?? null,
      count: async ({ where }: Row = {}) => rows(where).length,
      groupBy: async () => [],
      update: async ({ where, data }: Row) => Object.assign(rows(where)[0], data),
      updateMany: async ({ where, data }: Row) => ({ count: rows(where).map((r) => Object.assign(r, data)).length })
    };
  };
  const client: Row = new Proxy({} as Row, {
    get: (_t, name: string) => {
      if (name === "$queryRaw") return async () => [];
      if (name === "$transaction") return async (work: (tx: unknown) => unknown) => work(client);
      return model(name);
    }
  });
  return { prisma: client };
});
vi.mock("../../src/services/audit.service.js", () => ({ auditTx: audit }));

const { catchUpHrChecklist, tickHrPoliciesRead } = await import("../../src/services/hr-checklists/checklist-catch-up.js");

const EXIT: HrChecklistAction[] = ["ASSETS_BACK", "HANDOVER", "CLEARANCE", "EXIT_LETTERS"];
const tasks = (actions: readonly HrChecklistAction[]) => actions.map((action) => ({ id: action, runId: "r1", status: "TODO", action, requiresDocumentTypeId: null }));
const done = () => db.tables.hrChecklistTask.filter((t) => t.status === "DONE").map((t) => t.id);
function world(subject: Row, extra: Record<string, Row[]> = {}) {
  db.tables = { hrChecklistRun: [{ id: "r1", status: "OPEN", ...subject }], hrChecklistTask: [...tasks(hrChecklistActions), { id: "plain", runId: "r1", status: "TODO", action: null, requiresDocumentTypeId: null }], auditLog: [], ...extra };
}
/** Everything a user can have finished. */
const finished = (): Record<string, Row[]> => ({
  hrChangeRequest: [{ kind: "JOINING_DETAILS", subjectUserId: "u1", status: "APPROVED" }],
  hrJoiningPlan: [{ userId: "u1", buddyId: "u2", firstWeek: [{ id: "w" }], goals: [{ id: "g" }] }],
  hrLetter: [{ userId: "u1", kind: "APPOINTMENT", status: "ISSUED" }, { userId: "u1", kind: "RELIEVING", status: "ISSUED" }],
  hrBackgroundCheck: [{ userId: "u1", status: "CLEAR" }],
  hrAssetIssue: [{ userId: "u1", openKey: null }],
  hrExit: [{ id: "x1", userId: "u1", status: "ACCEPTED", erasedAt: null }],
  hrExitHandover: [{ exitId: "x1", doneAt: new Date() }],
  hrExitClearance: [{ exitId: "x1", state: "CLEARED" }, { exitId: "x1", state: "WITH_NOTE" }]
});

beforeEach(() => audit.mockReset());

describe("what was finished before the checklist started", () => {
  it("is ticked, each with the system's audit row, and a second look changes nothing", async () => {
    world({ subjectUserId: "u1" }, finished());
    // POLICIES is told by the caller here; ASSETS needs a pack, which this workspace has none of.
    const count = await catchUpHrChecklist({ userId: "u1" }, ["POLICIES"]);
    expect(done().sort()).toEqual(hrChecklistActions.filter((a) => a !== "ASSETS").sort());
    expect(count).toBe(done().length);
    expect(audit.mock.calls.filter((c) => c[2] === "hr.checklist_task_done")).toHaveLength(count);
    expect(await catchUpHrChecklist({ userId: "u1" })).toBe(0);
  });

  it("ticks nothing for what is not so", async () => {
    world({ subjectUserId: "u1" }, {
      hrJoiningPlan: [{ userId: "u1", buddyId: null, firstWeek: [], goals: [] }],
      hrLetter: [{ userId: "u1", kind: "APPOINTMENT", status: "DRAFT" }],
      hrBackgroundCheck: [{ userId: "u1", status: "IN_PROGRESS" }],
      hrAssetIssue: [{ userId: "u1", openKey: "held" }],
      hrExit: [{ id: "x1", userId: "u1", status: "ACCEPTED", erasedAt: null }],
      hrExitClearance: [{ exitId: "x1", state: "CLEARED" }, { exitId: "x1", state: "OPEN" }]
    });
    expect(await catchUpHrChecklist({ userId: "u1" })).toBe(0);
    expect(done()).toEqual([]);
  });

  it("does not take nothing to do for done", async () => {
    world({ subjectUserId: "u1" }, { hrExit: [{ id: "x1", userId: "u1", status: "ACCEPTED", erasedAt: null }] });
    expect(await catchUpHrChecklist({ userId: "u1" })).toBe(0);
    expect(EXIT.filter((a) => done().includes(a))).toEqual([]);
  });

  it("leaves a task that was reopened by hand", async () => {
    world({ subjectUserId: "u1" }, { ...finished(), auditLog: [{ action: "hr.checklist_task_reopened", entity: "HrChecklistTask", entityId: "BUDDY" }] });
    await catchUpHrChecklist({ userId: "u1" });
    expect(done()).toContain("GOALS");
    expect(done()).not.toContain("BUDDY");
  });

  it("reads a joiner's own rows, not a user's", async () => {
    world({ preJoinerId: "p1" }, {
      hrLetter: [{ preJoinerId: "p1", kind: "APPOINTMENT", status: "ISSUED" }],
      hrJoiningPlan: [{ preJoinerId: "p1", buddyId: "u2", firstWeek: [], goals: [] }]
    });
    await catchUpHrChecklist({ preJoinerId: "p1" });
    expect(done().sort()).toEqual(["APPOINTMENT_LETTER", "BUDDY"]);
  });
});

describe("accepting the last policy after joining", () => {
  const accept = async (statuses: string[], rows: Record<string, Row[]> = {}) => {
    hr.policies = statuses.map((status) => ({ status }));
    world({ subjectUserId: "u1" }, rows);
    await tickHrPoliciesRead("u1");
    return done();
  };
  beforeEach(() => {
    hr.onboarding = true;
  });

  it("ticks the Policies task and no other", async () => {
    expect(await accept(["ACKNOWLEDGED", "ACKNOWLEDGED"], finished())).toEqual(["POLICIES"]);
  });

  it("waits while one is pending, respects a reopen by hand, and does nothing with onboarding off", async () => {
    expect(await accept(["ACKNOWLEDGED", "PENDING"])).toEqual([]);
    expect(await accept(["ACKNOWLEDGED"], { auditLog: [{ action: "hr.checklist_task_reopened", entity: "HrChecklistTask", entityId: "POLICIES" }] })).toEqual([]);
    hr.onboarding = false;
    expect(await accept(["ACKNOWLEDGED"])).toEqual([]);
  });
});

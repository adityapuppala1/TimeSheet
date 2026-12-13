/**
 * Task 5 (HRMS 1a, C10): `hr.*` mail never goes to the super-admin audit BCC, and probation notices
 * move off `leave.decided` to `hr.probation`, keeping the same email toggle (`emailLeaveDecided`).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  dispatched: [] as Array<Record<string, any>>,
  recipientWheres: [] as Array<Record<string, any>>
}));

vi.mock("../../src/services/notify.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/notify.service.js")>();
  return {
    ...actual,
    dispatchNotification: vi.fn(async (n: Record<string, any>) => {
      state.dispatched.push(n);
    })
  };
});
vi.mock("../../src/config/prisma.js", () => ({
  prisma: {
    user: {
      findFirst: vi.fn(async () => ({
        id: "u1",
        name: "Asha",
        email: "asha@acme.test",
        employeeCode: null,
        designation: null,
        department: null,
        employmentType: null,
        joinDate: new Date("2026-06-01T00:00:00Z"),
        probationEndDate: null,
        probationConfirmedAt: null,
        managerId: null,
        timezone: null
      })),
      // Two callers: the reminder's "who is on probation" read (filters probationConfirmedAt) and the
      // no-manager fallback audience read (filters by role). The second records its where clause.
      findMany: vi.fn(async (args: { where: Record<string, any> }) => {
        if ("probationConfirmedAt" in args.where) {
          return [
            {
              id: "u1",
              name: "Asha",
              email: "asha@acme.test",
              employeeCode: null,
              designation: null,
              department: null,
              employmentType: null,
              joinDate: new Date("2026-06-01T00:00:00Z"),
              probationEndDate: null,
              probationConfirmedAt: null,
              probationReminderFor: null,
              managerId: null,
              timezone: null
            }
          ];
        }
        state.recipientWheres.push(args.where);
        return [{ id: "hr-1", name: "Hema" }];
      }),
      updateMany: vi.fn(async () => ({ count: 1 })),
      update: vi.fn(async () => ({}))
    }
  }
}));
vi.mock("../../src/services/plan-limits.service.js", () => ({ isPlanningCapabilityAllowed: vi.fn(async () => true) }));
vi.mock("../../src/services/attendance-settings.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/attendance-settings.service.js")>();
  return { ...actual, getAttendanceSettings: vi.fn(async () => ({ probationEnabled: true, probationMonths: 3, probationReminderDays: 14 })) };
});
vi.mock("../../src/services/audit.service.js", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("../../src/config/tenant-context.js", () => ({ requireTenantContext: () => ({ orgId: "org-1" }) }));

const notify = await import("../../src/services/notify.service.js");
const { assertProbationRole, confirmProbation, extendProbation, runProbationReminders } = await import("../../src/services/probation.service.js");

const ADMIN = { id: "admin-1", role: "ADMIN" };

beforeEach(() => {
  state.dispatched.length = 0;
  state.recipientWheres.length = 0;
});

/** Every role name a Prisma where clause filters on, whether on the primary role or a held UserRole. */
function roleNamesIn(where: unknown): string[] {
  const found: string[] = [];
  const walk = (node: unknown, underRole: boolean) => {
    if (Array.isArray(node)) return node.forEach((n) => walk(n, underRole));
    if (!node || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (key === "role") walk(value, true);
      else if (underRole && key === "name" && value && typeof value === "object" && Array.isArray((value as any).in)) found.push(...(value as any).in);
      else if (underRole && key === "name" && typeof value === "string") found.push(value);
      else walk(value, underRole);
    }
  };
  walk(where, false);
  return found;
}

describe("hr.* categories and the audit BCC", () => {
  it("hr.probation is exempt from the audit BCC and keeps the leave-decided toggle", () => {
    expect(notify.skipsAuditBcc("hr.probation")).toBe(true);
    expect(notify.emailPreferenceKey("hr.probation")).toBe("emailLeaveDecided");
    expect(notify.skipsAuditBcc("leave.decided")).toBe(false);
  });
  it("any future hr.* category inherits the exemption without a list edit", () => {
    expect(notify.skipsAuditBcc("hr.anything_new" as never)).toBe(true);
  });
});

describe("probation notices", () => {
  it("confirmProbation sends its notices under hr.probation", async () => {
    await confirmProbation(ADMIN, "u1", null, new Date("2026-09-10T00:00:00Z"));
    expect(state.dispatched.length).toBeGreaterThan(0);
    for (const n of state.dispatched) expect(n.category).toBe("hr.probation");
  });
  it("extendProbation sends under hr.probation, and the reason stays out of the email payload", async () => {
    await extendProbation(ADMIN, "u1", "2026-12-31", "Needs more ramp-up time", new Date("2026-09-10T00:00:00Z"));
    expect(state.dispatched.length).toBeGreaterThan(0);
    for (const n of state.dispatched) {
      expect(n.category).toBe("hr.probation");
      expect(n.email.vars.message).not.toContain("Needs more ramp-up time");
      expect(n.body).toContain("Needs more ramp-up time");
    }
  });
});

describe("probation-due reminder", () => {
  const now = new Date("2026-08-25T09:00:00Z"); // joined 2026-06-01, 3 months → ends 2026-08-31: DUE

  it("is sent under hr.probation_reminder, which skips the audit BCC and keeps the leave-requested toggle", async () => {
    const sent = await runProbationReminders(now);
    expect(sent).toBe(1);
    expect(state.dispatched.length).toBeGreaterThan(0);
    for (const n of state.dispatched) expect(n.category).toBe("hr.probation_reminder");
    expect(notify.skipsAuditBcc("hr.probation_reminder")).toBe(true);
    expect(notify.emailPreferenceKey("hr.probation_reminder")).toBe("emailLeaveRequested");
  });

  it("with no manager, goes to active hr:manage holders (SUPER_ADMIN, HR, HR_ADMIN), never plain ADMIN", async () => {
    await runProbationReminders(now);
    expect(state.recipientWheres).toHaveLength(1);
    const where = state.recipientWheres[0];
    expect(where).toMatchObject({ status: "ACTIVE", deletedAt: null, isAgent: false });
    const roles = new Set(roleNamesIn(where));
    expect(roles).toEqual(new Set(["SUPER_ADMIN", "HR", "HR_ADMIN"]));
    expect(roles.has("ADMIN")).toBe(false);
    // A held (secondary) role counts as well as the primary one.
    expect(JSON.stringify(where)).toContain("userRoles");
    expect(state.dispatched.map((n) => n.userId)).toEqual(["hr-1"]);
  });
});

describe("who may manage probation", () => {
  it("the roles reminded about probation (HR, HR_ADMIN, SUPER_ADMIN) can act on it, as ADMIN still can", () => {
    for (const role of ["SUPER_ADMIN", "ADMIN", "HR", "HR_ADMIN"]) expect(() => assertProbationRole(role)).not.toThrow();
  });

  it("everyone else is refused", () => {
    for (const role of ["MANAGER", "TEAM_LEAD", "EMPLOYEE", "", "hr"]) expect(() => assertProbationRole(role)).toThrow(/manage probation/);
  });
});

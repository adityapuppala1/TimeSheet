/**
 * Task 5 (HRMS 1a, C10): `hr.*` mail never goes to the super-admin audit BCC, and probation notices
 * move off `leave.decided` to `hr.probation`, keeping the same email toggle (`emailLeaveDecided`).
 *
 * Plan 5 D11 (Task 3): every probation OUTCOME email says only that an update is waiting ("There's an update
 * about your probation. Open TimeSphere to read it."); the in-app notice keeps the outcome and its date, and the
 * legacy extension's reason (People (HR) off) stays in the app. Plan 5 D5: the no-manager "probation ends soon"
 * reminder goes to the HR digest recipients (hr:manage AND hr:view, by permission), never to plain ADMIN.
 * Invented data only (Asha Test, Meera Test).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  dispatched: [] as Array<Record<string, any>>,
  recipientWheres: [] as Array<Record<string, any>>,
  recipients: [{ id: "hr-1", name: "Hema" }] as Array<{ id: string; name: string }>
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
vi.mock("../../src/config/prisma.js", () => {
  const asha = {
    id: "u1",
    name: "Asha Test",
    email: "asha@acme.test",
    employeeCode: null,
    designation: null,
    department: null,
    employmentType: null,
    joinDate: new Date("2026-06-01T00:00:00Z"),
    probationEndDate: null,
    probationConfirmedAt: null,
    managerId: "m1",
    timezone: null
  };
  const prisma: Record<string, any> = {
    user: {
      // The person (by id u1), or her manager (by id m1, ACTIVE): the notices read the manager again.
      findFirst: vi.fn(async (args: { where: Record<string, any> }) => (args.where.id === "m1" ? { id: "m1", name: "Meera Test" } : { ...asha })),
      // Two callers: the reminder's "who is on probation" read (filters probationConfirmedAt) and the
      // no-manager fallback audience read (loadHrDigestRecipients). The second records its where clause.
      findMany: vi.fn(async (args: { where: Record<string, any> }) => {
        if ("probationConfirmedAt" in args.where) return [{ ...asha, managerId: null, probationReminderFor: null }];
        state.recipientWheres.push(args.where);
        return state.recipients.map((r) => ({ ...r }));
      }),
      updateMany: vi.fn(async () => ({ count: 1 })),
      update: vi.fn(async () => ({}))
    },
    hrChangeRequest: { findMany: vi.fn(async () => []) },
    // Plan 6 D7, D8: confirm and the legacy extend look for an open exit (none here).
    hrExit: { findFirst: vi.fn(async () => null) },
    $queryRaw: vi.fn(async () => []),
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma))
  };
  return { prisma };
});
vi.mock("../../src/services/plan-limits.service.js", () => ({ isPlanningCapabilityAllowed: vi.fn(async () => true) }));
vi.mock("../../src/services/attendance-settings.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/attendance-settings.service.js")>();
  return { ...actual, getAttendanceSettings: vi.fn(async () => ({ probationEnabled: true, probationMonths: 3, probationReminderDays: 14 })) };
});
// People (HR) off: the legacy direct extension is allowed (plan 5 D9).
vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/hrms-settings.service.js")>();
  return { ...actual, isHrmsModuleOn: vi.fn(async () => false) };
});
vi.mock("../../src/services/audit.service.js", () => ({ audit: vi.fn(async () => undefined), auditTx: vi.fn(async () => undefined) }));
vi.mock("../../src/config/tenant-context.js", () => ({ requireTenantContext: () => ({ orgId: "org-1" }) }));

const notify = await import("../../src/services/notify.service.js");
const { confirmProbation, extendProbation, runProbationReminders } = await import("../../src/services/probation.service.js");

const ADMIN = { id: "admin-1", role: "ADMIN", permissions: [] as string[] };
const REASON = "Needs more ramp-up time";

beforeEach(() => {
  state.dispatched.length = 0;
  state.recipientWheres.length = 0;
  state.recipients = [{ id: "hr-1", name: "Hema" }];
});

/** The outcome notices run after the commit, in the background: wait for both (the person and the manager). */
async function settled(count = 2): Promise<void> {
  await vi.waitFor(() => expect(state.dispatched).toHaveLength(count));
}
const toPerson = () => state.dispatched.find((n) => n.userId === "u1")!;
const toManager = () => state.dispatched.find((n) => n.userId === "m1")!;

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

describe("probation outcome notices (plan 5 D11)", () => {
  it("confirm: the in-app body names the date, the email to the person says only 'There's an update about your probation'", async () => {
    await confirmProbation(ADMIN, "u1", null, new Date("2026-09-10T00:00:00Z"));
    await settled();
    const n = toPerson();
    expect(n.title).toBe("Your employment has been confirmed");
    expect(n.body).toContain("2026-09-10");
    expect(n.link).toBe("/app/profile");
    expect(n.email.templateKey).toBe("hr.probation");
    expect(n.email.vars).toEqual({ name: "Asha Test", subject: "An update about your probation", message: "There's an update about your probation. Open TimeSphere to read it." });
    expect(n.email.fallback.subject).toBe("An update about your probation");
    expect(n.email.fallback.html).toContain("There&#39;s an update about your probation");
    expect(JSON.stringify(n.email)).not.toMatch(/confirm|2026-09-10/i);
  });

  it("confirm: the manager's email is 'An update about Asha Test's probation' with no outcome", async () => {
    await confirmProbation(ADMIN, "u1", null, new Date("2026-09-10T00:00:00Z"));
    await settled();
    const n = toManager();
    expect(n.title).toBe("Asha Test's employment has been confirmed");
    expect(n.body).toContain("2026-09-10");
    expect(n.link).toBe("/app/attendance/org?view=probation");
    expect(n.email.vars).toEqual({
      name: "Meera Test",
      subject: "An update about Asha Test's probation",
      message: "There's an update about Asha Test's probation. Open TimeSphere to read it."
    });
    expect(JSON.stringify(n.email)).not.toMatch(/confirm|2026-09-10/i);
  });

  it("legacy extend (People (HR) off): the in-app body carries the reason, no email carries the date or the reason", async () => {
    await extendProbation(ADMIN, "u1", "2026-12-31", REASON, new Date("2026-09-10T00:00:00Z"));
    await settled();
    expect(toPerson().title).toBe("Your probation has been extended");
    expect(toManager().title).toBe("Asha Test's probation has been extended");
    expect(toManager().body).toContain("from 2026-08-31 to 2026-12-31");
    for (const n of state.dispatched) {
      expect(n.body).toContain("2026-12-31");
      expect(n.body).toContain(`Reason: ${REASON}`);
      const email = JSON.stringify(n.email);
      expect(email).not.toContain(REASON);
      expect(email).not.toContain("2026-12-31");
      expect(email).not.toMatch(/extend/i);
      expect(n.email.vars.message).toMatch(/^There's an update about (your|Asha Test's) probation\. Open TimeSphere to read it\.$/);
    }
  });

  it("every probation notice is hr.probation or hr.probation_reminder, so the audit BCC never copies it", async () => {
    await confirmProbation(ADMIN, "u1", null, new Date("2026-09-10T00:00:00Z"));
    await extendProbation(ADMIN, "u1", "2026-12-31", REASON, new Date("2026-09-10T00:00:00Z"));
    await settled(4);
    await runProbationReminders(new Date("2026-08-25T09:00:00Z"));
    expect(state.dispatched.length).toBe(5);
    for (const n of state.dispatched) {
      expect(["hr.probation", "hr.probation_reminder"]).toContain(n.category);
      expect(notify.skipsAuditBcc(n.category)).toBe(true);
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

  it("the no-manager reminder goes to loadHrDigestRecipients (permission-based), not to ADMIN", async () => {
    await runProbationReminders(now);
    expect(state.recipientWheres).toHaveLength(1);
    const where = JSON.stringify(state.recipientWheres[0]);
    // Active humans holding ONE role granting hr:manage AND hr:view, primary or held: keys, never role names.
    expect(where).toContain('"status":"ACTIVE"');
    expect(where).toContain('"isAgent":false');
    expect(where).toContain('"key":"hr:manage"');
    expect(where).toContain('"key":"hr:view"');
    expect(where).toContain("userRoles");
    expect(roleNamesIn(state.recipientWheres[0])).toEqual([]);
    expect(state.dispatched.map((n) => n.userId)).toEqual(["hr-1"]);
  });

  it("an HR holder with no manager is never reminded about their own probation (final review N3)", async () => {
    // Asha (u1) holds hr:manage and hr:view herself; a re-cased id is still her.
    state.recipients = [{ id: "U1", name: "Asha Test" }, { id: "hr-1", name: "Hema" }];
    expect(await runProbationReminders(now)).toBe(1);
    expect(state.dispatched.map((n) => n.userId)).toEqual(["hr-1"]);
  });
});

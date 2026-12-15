/**
 * HRMS phase 1a, Task 4 (spec section 6, S4): `hr.*` audit rows are visible only to a caller who holds
 * `hr:view`. ADMIN holds `audit:view` but no HR data, so the audit trail must not become a side door
 * into probation outcomes, transfers or (later) sensitive-field changes.
 *
 * What is pinned:
 * - the filter is applied IN THE DATABASE QUERY (Prisma `where`), so paging and `take` never count a
 *   hidden row and nothing is trimmed after the fact;
 * - asking precisely (`?action=hr.probation_extended`, or Ask AI's `audit_log` with `action: "hr."`)
 *   does not bypass it (Review Focus 5);
 * - the check is on the permission key alone: a role name (ADMIN, even SUPER_ADMIN) without `hr:view`
 *   in its resolved permissions sees nothing `hr.*` (fail closed);
 * - the ticket activity feed, the one other route that hands raw audit rows to a client, carries the
 *   same clause;
 * - every `auditLog` read in the API source is in a reviewed inventory, so a new read path cannot
 *   appear without someone deciding whether it needs the filter.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { permissions } from "@timesheet/shared";

const HIDE_HR = { NOT: { action: { startsWith: "hr." } } };
/** hr:view without hr:approve: every hr.* row except the D10 flag (HRMS phase 2). */
const HIDE_FLAGGED = { NOT: { action: { in: ["hr.change_flagged"] } } };
/** The maker-checker engine's rows about a DOCUMENT_PURGE request (hr.change_* on the request; metadata { kind, field: the document id }). */
const PURGE_CHANGE_ROWS = { entity: "HrChangeRequest", metadata: { path: "$.kind", equals: "DOCUMENT_PURGE" } };
/** hr:view without hr:documents:sensitive: no hr.document_* row, no HrDocument row and no purge request row (HRMS phase 3a, S3). */
const HIDE_DOCS = { NOT: { OR: [{ action: { startsWith: "hr.document_" } }, { entity: "HrDocument" }, PURGE_CHANGE_ROWS] } };
const SENS = "hr:documents:sensitive";
/** The checklist tables (plan 4a D16): every hr.checklist_* row is written against one of them. */
const CHECKLIST_ENTITIES = ["HrChecklistTemplate", "HrChecklistTemplateTask", "HrChecklistRun", "HrChecklistTask"];
/** D8 (plan 3a), D18 (plan 3b), D16 (plan 4a) and D15 (plan 4b): what Ask AI's audit_log tool ANDs in for EVERY caller: no
 *  document, policy, privacy notice, checklist or pre-joiner action, no row about a document, a document type, the policy library,
 *  a checklist or a pre-joiner, no purge request row. */
const AI_HIDE_DOCS = {
  NOT: {
    OR: [
      { action: { startsWith: "hr.document_" } },
      { action: { startsWith: "hr.policy_" } },
      { action: { startsWith: "hr.privacy_notice_" } },
      { action: { startsWith: "hr.checklist_" } },
      { action: { startsWith: "hr.pre_joiner_" } },
      {
        entity: {
          in: ["HrDocument", "HrDocumentType", "HrCompanyPolicy", "HrCompanyPolicyVersion", "HrPolicyAcknowledgement", ...CHECKLIST_ENTITIES, "HrPreJoiner"]
        }
      },
      PURGE_CHANGE_ROWS
    ]
  }
};

let currentRole = "ADMIN";
let currentPerms: string[] = [permissions.AUDIT_VIEW];

vi.mock("../../src/middleware/auth.js", async () => {
  const actual = await vi.importActual<typeof import("../../src/middleware/auth.js")>("../../src/middleware/auth.js");
  return {
    ...actual,
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      req.user = { id: "u-1", name: "Asha", email: "asha@x.io", role: currentRole, permissions: [...currentPerms] } as never;
      next();
    }
  };
});

const findMany = vi.fn(async (_args: { where: Record<string, unknown> }) => [] as unknown[]);
const ticketFindFirst = vi.fn(async () => ({ id: "t-1", projectId: "p-1", deletedAt: null }));
vi.mock("../../src/config/prisma.js", () => ({
  prisma: {
    auditLog: { findMany: (args: { where: Record<string, unknown> }) => findMany(args) },
    ticket: { findFirst: () => ticketFindFirst() },
    user: { findMany: async () => [] },
    userProjectAssignment: { findMany: async () => [{ projectId: "p-1" }] }
  }
}));

const { auditRouter } = await import("../../src/controllers/audit.controller.js");
const { ticketRouter } = await import("../../src/controllers/ticket.controller.js");
const { AI_CHAT_ADMIN_TOOLS } = await import("../../src/services/ai-chat-admin-tools.js");
const { errorHandler } = await import("../../src/middleware/error.js");
const visibility = await import("../../src/utils/hr-audit-visibility.js");
const { canSeeHrAudit, hrAuditWhere, HR_AUDIT_PREFIX } = visibility;

function app() {
  const a = express();
  a.use("/api/audit", auditRouter);
  a.use("/api/tickets", ticketRouter);
  a.use(errorHandler);
  return a;
}

const lastWhere = () => {
  const call = findMany.mock.calls.at(-1);
  if (!call) throw new Error("auditLog.findMany was not called");
  return call[0].where;
};
/** Every clause the query ANDs together, nested ANDs flattened, so a test does not depend on how the where is nested. */
const andClauses = (where: Record<string, unknown>): unknown[] => {
  let direct: unknown[] = [];
  if (Array.isArray(where.AND)) direct = where.AND as unknown[];
  else if (where.AND) direct = [where.AND];
  return direct.flatMap((c) => {
    const clause = c as Record<string, unknown>;
    return clause && typeof clause === "object" && "AND" in clause ? andClauses(clause) : [clause];
  });
};
const mentionsHr = (where: Record<string, unknown>) => JSON.stringify(where).includes('"startsWith":"hr."');

beforeEach(() => {
  findMany.mockClear();
  currentRole = "ADMIN";
  currentPerms = [permissions.AUDIT_VIEW];
});

describe("hrAuditWhere", () => {
  it("is {} exactly when hr:view, hr:approve and hr:documents:sensitive are held, and the hiding clause without hr:view", () => {
    expect(HR_AUDIT_PREFIX).toBe("hr.");
    expect(hrAuditWhere([permissions.AUDIT_VIEW, permissions.HR_VIEW, permissions.HR_APPROVE, SENS])).toEqual({});
    expect(hrAuditWhere([permissions.AUDIT_VIEW, permissions.HR_VIEW, SENS])).toEqual(HIDE_FLAGGED);
    expect(hrAuditWhere([permissions.AUDIT_VIEW, permissions.HR_VIEW])).toEqual({ AND: [HIDE_FLAGGED, HIDE_DOCS] });
    expect(canSeeHrAudit([permissions.HR_VIEW])).toBe(true);
    for (const keys of [[], [permissions.AUDIT_VIEW], ["hr:manage", "hr:payroll"], ["hr:viewer"], ["HR:VIEW"], [" hr:view"]]) {
      expect(canSeeHrAudit(keys), JSON.stringify(keys)).toBe(false);
      expect(hrAuditWhere(keys), JSON.stringify(keys)).toEqual(HIDE_HR);
    }
  });

  it("hr.change_flagged needs hr:approve as well as hr:view; hr:approve alone opens nothing", () => {
    expect(hrAuditWhere([permissions.HR_VIEW, SENS])).toEqual(HIDE_FLAGGED);
    expect(hrAuditWhere([permissions.HR_APPROVE])).toEqual(HIDE_HR);
    expect(hrAuditWhere([permissions.HR_VIEW, "HR:APPROVE", SENS])).toEqual(HIDE_FLAGGED);
    expect(hrAuditWhere([permissions.HR_VIEW, permissions.HR_APPROVE, SENS])).toEqual({});
  });

  it("hr.document_* rows and HrDocument rows need hr:documents:sensitive as well as hr:view (S3); the key alone opens nothing", () => {
    expect(hrAuditWhere([permissions.HR_VIEW, permissions.HR_APPROVE])).toEqual(HIDE_DOCS);
    expect(hrAuditWhere([permissions.HR_VIEW, permissions.HR_APPROVE, "HR:DOCUMENTS:SENSITIVE"])).toEqual(HIDE_DOCS);
    expect(hrAuditWhere([SENS])).toEqual(HIDE_HR);
    expect(hrAuditWhere([SENS, permissions.HR_APPROVE])).toEqual(HIDE_HR);
    expect(hrAuditWhere([permissions.HR_VIEW, permissions.HR_APPROVE, SENS])).toEqual({});
  });

  it("the engine's rows about a DOCUMENT_PURGE request (hr.change_* with metadata.kind DOCUMENT_PURGE) are hidden with the document rows: the field is a document id", () => {
    const { HR_DOCUMENT_PURGE_KIND } = visibility;
    expect(HR_DOCUMENT_PURGE_KIND).toBe("DOCUMENT_PURGE");
    for (const keys of [[permissions.HR_VIEW], [permissions.HR_VIEW, permissions.HR_APPROVE]]) {
      expect(JSON.stringify(hrAuditWhere(keys))).toContain(JSON.stringify(PURGE_CHANGE_ROWS));
    }
    expect(JSON.stringify(hrAuditWhere([permissions.HR_VIEW, permissions.HR_APPROVE, SENS]))).not.toContain("DOCUMENT_PURGE");
    // Scoped to the request entity: a NULL metadata.kind on some other row can never make the NOT drop it.
    expect(PURGE_CHANGE_ROWS.entity).toBe("HrChangeRequest");
    expect(JSON.stringify(visibility.askAiAuditExclusion())).toContain(JSON.stringify(PURGE_CHANGE_ROWS));
  });

  it("every page surface hides hr.document_* rows from an hr:view holder without hr:documents:sensitive, and shows them with it (Ask AI never shows them: see its own describe)", async () => {
    const surfaces: Array<[string, (perms: string[]) => Promise<unknown>]> = [
      ["audit log", (perms) => ((currentPerms = [permissions.AUDIT_VIEW, ...perms]), request(app()).get("/api/audit?action=hr.document_viewed"))],
      ["audit log by entity", (perms) => ((currentPerms = [permissions.AUDIT_VIEW, ...perms]), request(app()).get("/api/audit?entity=HrDocument"))],
      ["ticket activity", (perms) => ((currentPerms = [permissions.TICKETS_VIEW, ...perms]), request(app()).get("/api/tickets/t-1/activity"))]
    ];
    for (const [name, call] of surfaces) {
      await call([permissions.HR_VIEW, permissions.HR_APPROVE]);
      expect(andClauses(lastWhere()), name).toContainEqual(HIDE_DOCS);
      await call([permissions.HR_VIEW]);
      expect(andClauses(lastWhere()), name).toContainEqual(HIDE_DOCS);
      await call([permissions.HR_VIEW, permissions.HR_APPROVE, SENS]);
      expect(andClauses(lastWhere()), name).not.toContainEqual(HIDE_DOCS);
    }
  });

  it("every surface hides hr.change_flagged from an hr:view holder without hr:approve, and shows it with both", async () => {
    const tool = AI_CHAT_ADMIN_TOOLS.find((t) => t.name === "audit_log")!;
    const surfaces: Array<[string, (perms: string[]) => Promise<unknown>]> = [
      ["audit log", (perms) => ((currentPerms = [permissions.AUDIT_VIEW, ...perms]), request(app()).get("/api/audit?action=hr.change_flagged"))],
      ["ticket activity", (perms) => ((currentPerms = [permissions.TICKETS_VIEW, ...perms]), request(app()).get("/api/tickets/t-1/activity"))],
      ["Ask AI", (perms) => tool.run({ action: "hr.change_flagged" }, { req: { user: { id: "u-1", role: "HR", permissions: [permissions.AUDIT_VIEW, ...perms] } } })]
    ];
    for (const [name, call] of surfaces) {
      await call([permissions.HR_VIEW]);
      expect(andClauses(lastWhere()), name).toContainEqual(HIDE_FLAGGED);
      await call([permissions.HR_VIEW, permissions.HR_APPROVE]);
      expect(andClauses(lastWhere()), name).not.toContainEqual(HIDE_FLAGGED);
    }
  });

  it("fails closed on a missing permission list", () => {
    expect(canSeeHrAudit(undefined as unknown as string[])).toBe(false);
    expect(hrAuditWhere(null as unknown as string[])).toEqual(HIDE_HR);
  });
});

describe("GET /api/audit", () => {
  it("an ADMIN (audit:view, no hr:view) gets a where that excludes hr.* actions", async () => {
    const res = await request(app()).get("/api/audit");
    expect(res.status).toBe(200);
    expect(andClauses(lastWhere())).toContainEqual(HIDE_HR);
  });

  it("asking for ?action=hr.probation_extended exactly does not bypass the filter (Review Focus 5)", async () => {
    const res = await request(app()).get("/api/audit?action=hr.probation_extended&take=500");
    expect(res.status).toBe(200);
    const where = lastWhere();
    expect(where.action).toBe("hr.probation_extended");
    expect(andClauses(where)).toContainEqual(HIDE_HR);
  });

  it("filtering by entity or actor keeps the clause too", async () => {
    await request(app()).get("/api/audit?entity=User&actorId=11111111-1111-4111-8111-111111111111");
    expect(andClauses(lastWhere())).toContainEqual(HIDE_HR);
  });

  it("a SUPER_ADMIN whose resolved permissions lack hr:view is still filtered (the key decides, not the role name)", async () => {
    currentRole = "SUPER_ADMIN";
    await request(app()).get("/api/audit");
    expect(andClauses(lastWhere())).toContainEqual(HIDE_HR);
  });

  // Holding both keys is what matters, not the role name. In the seed no HR role has audit:view (HR
  // and HR_ADMIN get hr:* only; SUPER_ADMIN gets every key), so an HR_ADMIN here stands for a
  // workspace that granted that role audit:view as well.
  it("a caller holding both audit:view and hr:view gets no hr filter, whatever the role name", async () => {
    for (const role of ["HR_ADMIN", "SUPER_ADMIN"]) {
      currentRole = role;
      currentPerms = [permissions.AUDIT_VIEW, permissions.HR_VIEW];
      const res = await request(app()).get("/api/audit?action=hr.probation_extended");
      expect(res.status).toBe(200);
      expect(mentionsHr(lastWhere()), role).toBe(false);
    }
  });

  it("hr:view alone does not open the audit log (audit:view still gates it)", async () => {
    currentRole = "HR";
    currentPerms = [permissions.HR_VIEW];
    const res = await request(app()).get("/api/audit");
    expect(res.status).toBe(403);
    expect(findMany).not.toHaveBeenCalled();
  });
});

describe("Ask AI audit_log tool", () => {
  const tool = AI_CHAT_ADMIN_TOOLS.find((t) => t.name === "audit_log")!;

  it("applies the same filter for a caller without hr:view, even when asked for action 'hr.'", async () => {
    await tool.run({ action: "hr." }, { req: { user: { id: "u-1", role: "ADMIN", permissions: [permissions.AUDIT_VIEW] } } });
    const where = lastWhere();
    expect(andClauses(where)).toContainEqual(HIDE_HR);
    expect(where.action).toEqual({ contains: "hr." });
  });

  it("filters a SUPER_ADMIN context whose permissions lack hr:view", async () => {
    await tool.run({}, { req: { user: { id: "u-1", role: "SUPER_ADMIN", permissions: [] } } });
    expect(andClauses(lastWhere())).toContainEqual(HIDE_HR);
  });

  it("does not filter other hr.* rows for a caller with hr:view", async () => {
    await tool.run({ action: "hr." }, { req: { user: { id: "u-1", role: "HR_ADMIN", permissions: [permissions.AUDIT_VIEW, permissions.HR_VIEW] } } });
    expect(mentionsHr(lastWhere())).toBe(false);
  });

  it("ALWAYS excludes hr.document_*, hr.policy_* and hr.privacy_notice_* actions and HrDocument / HrDocumentType / policy library rows, whatever the caller holds and whatever it asks for (D8, 3b D18)", async () => {
    const holders: string[][] = [
      [permissions.AUDIT_VIEW],
      [permissions.AUDIT_VIEW, permissions.HR_VIEW],
      [permissions.AUDIT_VIEW, permissions.HR_VIEW, permissions.HR_APPROVE, SENS],
      // Every key there is, as a SUPER_ADMIN holds.
      [...new Set([...Object.values(permissions), SENS])] as string[]
    ];
    const asks: Array<Record<string, unknown>> = [
      {},
      { action: "hr.document_" },
      { action: "hr.document_viewed" },
      { entity: "HrDocument" },
      { entity: "HrDocumentType" },
      { action: "hr.", entity: "Hr" },
      // Plan 3b D18: acceptances (whose rows carry the person's IP) and the policy library's other rows.
      { action: "hr.policy_acknowledged" },
      { action: "hr.privacy_notice_published" },
      { entity: "HrCompanyPolicy" }
    ];
    for (const perms of holders) {
      for (const args of asks) {
        findMany.mockClear();
        await tool.run(args, { req: { user: { id: "u-1", role: "SUPER_ADMIN", permissions: perms } } });
        const label = `${perms.length} keys, ${JSON.stringify(args)}`;
        // Through AND, so the model's own action/entity filter narrows inside it and cannot replace it.
        expect(andClauses(lastWhere()), label).toContainEqual(AI_HIDE_DOCS);
      }
    }
    // The pages keep their permission rule: a full holder still sees the rows there.
    currentPerms = [permissions.AUDIT_VIEW, permissions.HR_VIEW, permissions.HR_APPROVE, SENS];
    await request(app()).get("/api/audit?entity=HrDocument");
    expect(JSON.stringify(lastWhere())).not.toContain("hr.document_");
  });
});

describe("askAiAuditExclusion and the checklists (plan 4a D16)", () => {
  /** Would a row with this action and entity be DROPPED by the exclusion? Evaluates the NOT-OR's action-prefix and entity-in
   *  clauses (the purge clause needs a metadata path, which these rows never match). */
  const dropped = (row: { action: string; entity: string }) => {
    const clauses = (visibility.askAiAuditExclusion() as { NOT: { OR: Array<Record<string, unknown>> } }).NOT.OR;
    return clauses.some((c) => {
      const action = c.action as { startsWith?: string } | undefined;
      const entity = c.entity as { in?: string[] } | undefined;
      if (action?.startsWith !== undefined && Object.keys(c).length === 1) return row.action.startsWith(action.startsWith);
      if (entity?.in !== undefined && Object.keys(c).length === 1) return entity.in.includes(row.entity);
      return false;
    });
  };

  it("askAiAuditExclusion drops hr.checklist_* actions and the checklist entities", () => {
    expect(visibility.askAiAuditExclusion()).toEqual(AI_HIDE_DOCS);
    // Every checklist audit action the services write, read from their source, hr.checklist_reopened (Task 4's run reopen) included.
    const dir = fileURLToPath(new URL("../../src/services/hr-checklists/", import.meta.url));
    const actions = new Set<string>();
    for (const name of readdirSync(dir)) {
      for (const m of readFileSync(join(dir, name), "utf8").matchAll(/"(hr\.checklist_[a-z_]+)"/g)) actions.add(m[1]);
    }
    for (const expected of ["hr.checklist_started", "hr.checklist_cancelled", "hr.checklist_completed", "hr.checklist_reopened", "hr.checklist_redated", "hr.checklist_task_done", "hr.checklist_task_reopened", "hr.checklist_task_reassigned", "hr.checklist_template_created"]) {
      expect(actions.has(expected), expected).toBe(true);
    }
    for (const action of actions) {
      // Whatever entity a row names, its action alone drops it.
      expect(dropped({ action, entity: "User" }), action).toBe(true);
    }
    // And a row written against a checklist table is dropped whatever its action says.
    for (const entity of CHECKLIST_ENTITIES) expect(dropped({ action: "hr.something_else", entity }), entity).toBe(true);
    // Not every hr.* row: the exclusion is narrow (Ask AI's hr:view callers still read probation and transfer rows).
    expect(dropped({ action: "hr.probation_extended", entity: "User" })).toBe(false);
    expect(dropped({ action: "hr.checklists", entity: "User" })).toBe(false);
  });

  it("Ask AI's audit_log tool ANDs it in for a full key holder asking for checklist rows", async () => {
    const tool = AI_CHAT_ADMIN_TOOLS.find((t) => t.name === "audit_log")!;
    const everything = [...new Set([...Object.values(permissions), SENS])] as string[];
    for (const args of [{ action: "hr.checklist_reopened" }, { action: "hr.checklist_" }, { entity: "HrChecklistRun" }, { entity: "HrChecklistTask" }]) {
      findMany.mockClear();
      await tool.run(args, { req: { user: { id: "u-1", role: "SUPER_ADMIN", permissions: everything } } });
      expect(andClauses(lastWhere()), JSON.stringify(args)).toContainEqual(AI_HIDE_DOCS);
    }
  });
});

describe("askAiAuditExclusion and the pre-joiners (plan 4b D15)", () => {
  const dropped = (row: { action: string; entity: string }) => {
    const clauses = (visibility.askAiAuditExclusion() as { NOT: { OR: Array<Record<string, unknown>> } }).NOT.OR;
    return clauses.some((c) => {
      const action = c.action as { startsWith?: string } | undefined;
      const entity = c.entity as { in?: string[] } | undefined;
      if (action?.startsWith !== undefined && Object.keys(c).length === 1) return row.action.startsWith(action.startsWith);
      if (entity?.in !== undefined && Object.keys(c).length === 1) return entity.in.includes(row.entity);
      return false;
    });
  };

  it("askAiAuditExclusion drops hr.pre_joiner_* actions, hr.checklist_moved and the HrPreJoiner entity", () => {
    expect(visibility.askAiAuditExclusion()).toEqual(AI_HIDE_DOCS);
    // Every pre-joiner audit action the services write, read from their source.
    const dir = fileURLToPath(new URL("../../src/services/hr-pre-joiners/", import.meta.url));
    const actions = new Set<string>();
    for (const name of readdirSync(dir)) {
      for (const m of readFileSync(join(dir, name), "utf8").matchAll(/"(hr\.pre_joiner_[a-z_]+)"/g)) actions.add(m[1]);
    }
    for (const expected of ["hr.pre_joiner_created", "hr.pre_joiner_updated", "hr.pre_joiner_accepted", "hr.pre_joiner_withdrawn", "hr.pre_joiner_converted"]) {
      expect(actions.has(expected), expected).toBe(true);
    }
    for (const action of actions) expect(dropped({ action, entity: "User" }), action).toBe(true);
    // The run move at conversion (Task 4) is a checklist row, already covered by hr.checklist_.
    const subject = readFileSync(fileURLToPath(new URL("../../src/services/hr-checklists/pre-joiner-subject.ts", import.meta.url)), "utf8");
    expect(subject).toContain('"hr.checklist_moved"');
    expect(dropped({ action: "hr.checklist_moved", entity: "HrChecklistRun" })).toBe(true);
    expect(dropped({ action: "hr.checklist_moved", entity: "User" })).toBe(true);
    // A row written against the pre-joiner table is dropped whatever its action says.
    expect(dropped({ action: "hr.something_else", entity: "HrPreJoiner" })).toBe(true);
    // Still narrow: user.created (conversion's account row, shown on the Audit log page to ADMIN) and probation rows stay.
    expect(dropped({ action: "user.created", entity: "User" })).toBe(false);
    expect(dropped({ action: "hr.probation_extended", entity: "User" })).toBe(false);
    expect(dropped({ action: "hr.pre_joiners", entity: "User" })).toBe(false);
  });

  it("Ask AI's audit_log tool ANDs it in for a full key holder asking for pre-joiner rows", async () => {
    const tool = AI_CHAT_ADMIN_TOOLS.find((t) => t.name === "audit_log")!;
    const everything = [...new Set([...Object.values(permissions), SENS])] as string[];
    for (const args of [{ action: "hr.pre_joiner_converted" }, { action: "hr.pre_joiner_" }, { entity: "HrPreJoiner" }, { action: "hr.checklist_moved" }]) {
      findMany.mockClear();
      await tool.run(args, { req: { user: { id: "u-1", role: "SUPER_ADMIN", permissions: everything } } });
      expect(andClauses(lastWhere()), JSON.stringify(args)).toContainEqual(AI_HIDE_DOCS);
    }
  });
});

describe("GET /api/tickets/:id/activity (entity history)", () => {
  it("hides hr.* rows from a ticket viewer without hr:view", async () => {
    currentRole = "EMPLOYEE";
    currentPerms = [permissions.TICKETS_VIEW];
    const res = await request(app()).get("/api/tickets/t-1/activity");
    expect(res.status).toBe(200);
    const where = lastWhere();
    expect(where).toMatchObject({ entity: "Ticket", entityId: "t-1" });
    expect(andClauses(where)).toContainEqual(HIDE_HR);
  });

  it("does not filter for a viewer with hr:view", async () => {
    currentRole = "HR";
    currentPerms = [permissions.TICKETS_VIEW, permissions.HR_VIEW];
    await request(app()).get("/api/tickets/t-1/activity");
    expect(mentionsHr(lastWhere())).toBe(false);
  });
});

/**
 * The reviewed inventory of every `auditLog` READ in the API source (HRMS Task 4).
 *
 * FILTERED: hands rows (or their action names) back to a person, so it carries `hrAuditWhere`.
 * SAFE: pinned to a fixed non-`hr.*` action or to `entity: "Ticket"` (hr.* rows are written against
 * User and Workspace), and returns only counts, timestamps or ticket ids, never a row's action.
 *
 * A new read path fails this test until it is added to one list or the other, which is the point.
 */
const FILTERED = ["controllers/audit.controller.ts", "controllers/ticket.controller.ts", "services/ai-chat-admin-tools.ts"];
const SAFE = [
  "controllers/settings.controller.ts", // action: "auth.sso_login", own rows, metadata only
  "services/approval-signals.service.ts", // entity: "Ticket", actorId/createdAt only
  "services/attendance-analytics.service.ts", // action in LOGIN_ACTIONS
  "services/attendance-team.service.ts", // LOGIN_ACTIONS, and TIMESHEET_ACTIONS on entity Timesheet
  "services/email-intake.service.ts", // action: email_intake.automated_dropped
  "services/practice-analytics.service.ts", // ticket.status_changed
  "services/security-report.service.ts", // ticket.status_changed on one ticket
  "services/sprint-burndown.service.ts", // ticket.sprint_changed / ticket.status_changed
  "services/ticket-analytics.service.ts", // ticket.status_changed
  "services/ticket-metrics.service.ts", // ticket.status_changed / ticket.updated
  "services/week-draft.service.ts" // entity: "Ticket", entityId/createdAt only
];

describe("every auditLog read is accounted for", () => {
  const SRC = fileURLToPath(new URL("../../src/", import.meta.url));
  // Three shapes of read: the model delegate (`prisma.auditLog.findMany`), the User relation
  // (`include: { auditLogs }`, `_count: { auditLogs }`), and raw SQL naming the table (inside a
  // `$queryRaw` call, or a SQL string built elsewhere that says FROM/JOIN AuditLog).
  const READ = new RegExp(
    [
      String.raw`\bauditLog\s*\.\s*(findMany|findFirst|findFirstOrThrow|findUnique|findUniqueOrThrow|count|groupBy|aggregate)\b`,
      String.raw`\bauditLogs\b`,
      String.raw`\$(queryRaw|queryRawUnsafe|executeRaw|executeRawUnsafe)\b[\s\S]{0,400}?\bAuditLog\b`,
      String.raw`\b(FROM|JOIN)\s+\x60?AuditLog\b`
    ].join("|")
  );
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const full = join(dir, name);
      if (name === "generated") return [];
      return statSync(full).isDirectory() ? walk(full) : full.endsWith(".ts") ? [full] : [];
    });

  it("recognises every shape of read, and not the control plane's own platformAuditLog", () => {
    for (const read of [
      "prisma.auditLog.findMany({ where })",
      "prisma.user.findMany({ include: { auditLogs: true } })",
      "select: { _count: { select: { auditLogs: true } } }",
      "await tx.$queryRaw`SELECT action FROM \x60AuditLog\x60 WHERE entity = ${e}`",
      "const sql = \"SELECT COUNT(*) FROM AuditLog\"; await prisma.$queryRawUnsafe(sql);",
      "LEFT JOIN `AuditLog` a ON a.entityId = t.id"
    ]) {
      expect(READ.test(read), read).toBe(true);
    }
    expect(READ.test("controlPrisma.platformAuditLog.findMany({ take: 12 })")).toBe(false);
    expect(READ.test("// reopen rate is computed from AuditLog rather than Ticket.resolvedAt")).toBe(false);
  });

  it("matches the reviewed inventory exactly", () => {
    const readers = walk(SRC)
      .filter((file) => READ.test(readFileSync(file, "utf8")))
      .map((file) => relative(SRC, file).split(sep).join("/"))
      .sort();
    expect(readers).toEqual([...FILTERED, ...SAFE].sort());
  });

  it("each filtered reader applies hrAuditWhere", () => {
    for (const file of FILTERED) expect(readFileSync(join(SRC, file), "utf8"), file).toContain("hrAuditWhere(");
  });
});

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
import { Prisma } from "@prisma/client";
import express from "express";
import request from "supertest";
import { permissions } from "@timesheet/shared";
import type { HrOwnAuditRefs } from "../../src/utils/hr-audit-visibility.js";

const HIDE_HR = { NOT: { action: { startsWith: "hr." } } };
/** hr:view without hr:approve: every hr.* row except the D10 flag (HRMS phase 2). */
const HIDE_FLAGGED = { NOT: { action: { in: ["hr.change_flagged"] } } };
/** The maker-checker engine's rows about a request that names a document (hr.change_* on the request; metadata { kind, field: the document id }). */
const PURGE_CHANGE_ROWS = {
  entity: "HrChangeRequest",
  OR: [{ metadata: { path: "$.kind", equals: "DOCUMENT_PURGE" } }, { metadata: { path: "$.kind", equals: "DOCUMENT_CHANGE" } }]
};
/** hr:view without hr:documents:sensitive: no hr.document_* row, no HrDocument row and no purge request row (HRMS phase 3a, S3). */
const HIDE_DOCS = { NOT: { OR: [{ action: { startsWith: "hr.document_" } }, { entity: "HrDocument" }, PURGE_CHANGE_ROWS] } };
const SENS = "hr:documents:sensitive";
/** The checklist tables (plan 4a D16): every hr.checklist_* row is written against one of them. */
const CHECKLIST_ENTITIES = ["HrChecklistTemplate", "HrChecklistTemplateTask", "HrChecklistRun", "HrChecklistTask"];
/** Plan 5 D14 and plan 6 D5/D15: every kind a person never reads about themselves (the probation, exit and retention kinds);
 *  Ask AI drops the engine's rows about each. */
const HIDDEN_KINDS = ["PROBATION_EXTEND", "PROBATION_TERMINATE", "EXIT_INITIATE", "NOTICE_WAIVE", "LWD_CHANGE", "FNF_SIGNOFF", "RETENTION_ERASE", "PAY_RECORD"];
const HIDDEN_KIND_CHANGE_ROWS = HIDDEN_KINDS.map((kind) => ({ entity: "HrChangeRequest", metadata: { path: "$.kind", equals: kind } }));
/** Plan 7 D16: the engine's rows about a PAYROLL_REOPEN request (a workspace-scope request; metadata { kind, field: the month }). */
const PAYROLL_REOPEN_CHANGE_ROWS = { entity: "HrChangeRequest", metadata: { path: "$.kind", equals: "PAYROLL_REOPEN" } };
/** Plan 8 D2: the data access log's actions (utils/hr-audit-visibility.ts HR_ACCESS_LOG_ACTIONS). */
const ACCESS_LOG_ACTIONS = [
  "hr.profile_revealed",
  "hr.change_revealed",
  "hr.document_viewed",
  "hr.data_exported",
  "hr.transfer_exported",
  "hr.payroll_exported",
  "hr.payroll_sensitive_exported",
  "hr.payroll_fnf_exported",
  "hr.access_log_viewed",
  "hr.access_log_exported",
  // Gap fixes A2 and A5.
  "hr.profile_viewed",
  "hr.pre_joiner_viewed",
  "hr.exit_viewed",
  // Programme phase 6.
  "hr.performance_review_viewed",
  "hr.performance_exported",
  // Programme phase 7.
  "hr.case_file_opened",
  "hr.expense_receipt_opened",
  "hr.expense_batch_downloaded",
  // Programme phase 5.
  "hr.joining_details_viewed",
  "hr.background_check_viewed",
  "hr.letter_viewed",
  "hr.letter_downloaded",
  "hr.assets_exported",
  // Programme phase 9.
  "hr.report_downloaded",
  "hr.report_opened",
  // Programme phase 8.
  "hr.pay_viewed",
  "hr.pay_review_viewed",
  "hr.pay_review_exported",
  "hr.payroll_pay_exported",
  "hr.benefits_viewed",
  "hr.benefits_card_opened",
  "hr.benefits_insurer_previewed",
  "hr.benefits_insurer_downloaded",
  "hr.payroll_benefits_exported",
  "hr.salary_result_viewed",
  "hr.salary_year_data_viewed",
  "hr.salary_compared",
  "hr.salary_list_viewed",
  "hr.salary_declaration_viewed",
  "hr.salary_proof_opened",
  "hr.salary_payslip_downloaded",
  "hr.salary_file_made",
  "hr.salary_file_numbers",
  "hr.access_log_pruned"
];
/** Plan 7 D16: the payroll audit entities (the lock row, the snapshot, the legacy export's report). */
const PAYROLL_ENTITIES = ["PayrollMonthLock", "PayrollMonthSnapshot", "PayrollReport"];
/** D8 (plan 3a), D18 (plan 3b), D16 (plan 4a), D15 (plan 4b) and D14 (plan 5): what Ask AI's audit_log tool ANDs in for EVERY
 *  caller: no document, policy, privacy notice, checklist, pre-joiner or probation action, no row about a document, a document
 *  type, the policy library, a checklist, a pre-joiner or a probation review, no purge or probation request row. */
const AI_HIDE_DOCS = {
  NOT: {
    OR: [
      { action: { startsWith: "hr.document_" } },
      { action: { startsWith: "hr.policy_" } },
      { action: { startsWith: "hr.privacy_notice_" } },
      { action: { startsWith: "hr.checklist_" } },
      { action: { startsWith: "hr.pre_joiner_" } },
      { action: { startsWith: "hr.probation_" } },
      { action: { startsWith: "hr.exit_" } },
      { action: { startsWith: "hr.retention_" } },
      { action: { startsWith: "hr.data_exported" } },
      { action: { startsWith: "hr.payroll_" } },
      { action: { startsWith: "attendance.payroll_" } },
      {
        entity: {
          in: [
            "HrDocument",
            "HrDocumentType",
            "HrCompanyPolicy",
            "HrCompanyPolicyVersion",
            "HrPolicyAcknowledgement",
            ...CHECKLIST_ENTITIES,
            "HrPreJoiner",
            "HrProbationReview",
            "HrExit",
            "HrRetentionCase",
            ...PAYROLL_ENTITIES
          ]
        }
      },
      PURGE_CHANGE_ROWS,
      ...HIDDEN_KIND_CHANGE_ROWS,
      PAYROLL_REOPEN_CHANGE_ROWS,
      // Plan 8 D8: the data access log's actions by name, then EVERY hr.* action and every HR table (fails closed).
      { action: { in: ACCESS_LOG_ACTIONS } },
      { action: { startsWith: "hr." } },
      { entity: { startsWith: "Hr" } },
      { entity: "EmployeeProfile" }
    ]
  }
};

/** Evaluates askAiAuditExclusion on one audit row, the way the database would (prefix, entity list, the metadata.kind path). */
function droppedByAskAi(row: { action: string; entity: string; kind?: string }): boolean {
  const clauses = (visibility.askAiAuditExclusion() as { NOT: { OR: Array<Record<string, unknown>> } }).NOT.OR;
  return clauses.some((c) => {
    const action = c.action as { startsWith?: string; in?: string[]; notIn?: string[] } | undefined;
    const entity = c.entity as string | { in?: string[]; startsWith?: string } | undefined;
    const metadata = c.metadata as { path?: string; equals?: string } | undefined;
    if (action?.startsWith !== undefined && Object.keys(c).length === 1) return row.action.startsWith(action.startsWith) && !(action.notIn ?? []).includes(row.action);
    if (action?.in !== undefined && Object.keys(c).length === 1) return action.in.includes(row.action);
    if (typeof entity === "object" && entity.in !== undefined && Object.keys(c).length === 1) return entity.in.includes(row.entity);
    if (typeof entity === "object" && entity.startsWith !== undefined && Object.keys(c).length === 1) return row.entity.startsWith(entity.startsWith);
    if (typeof entity === "string" && Object.keys(c).length === 1) return row.entity === entity;
    if (typeof entity === "string" && metadata?.path === "$.kind") return row.entity === entity && row.kind === metadata.equals;
    return false;
  });
}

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
/** Plan 6 D5: the Audit log page loads the caller's own exit and retention case ids before it reads audit rows. */
const exitFindMany = vi.fn(async (_args: unknown) => [] as Array<{ id: string }>);
const retentionFindMany = vi.fn(async (_args: unknown) => [] as Array<{ id: string }>);
/** Gap fix A4: the Audit log page loads the caller's own (converted) candidate ids too. */
const preJoinerFindMany = vi.fn(async (_args: unknown) => [] as Array<{ id: string }>);
/** Programme phase 5 D16: and their documents they are never shown, and the background checks on them. */
const documentFindMany = vi.fn(async (_args: unknown) => [] as Array<{ id: string }>);
const checkFindMany = vi.fn(async (_args: unknown) => [] as Array<{ id: string }>);
vi.mock("../../src/config/prisma.js", () => ({
  prisma: {
    auditLog: { findMany: (args: { where: Record<string, unknown> }) => findMany(args) },
    ticket: { findFirst: () => ticketFindFirst() },
    hrExit: { findMany: (args: unknown) => exitFindMany(args) },
    hrRetentionCase: { findMany: (args: unknown) => retentionFindMany(args) },
    hrPreJoiner: { findMany: (args: unknown) => preJoinerFindMany(args) },
    hrDocumentType: { findMany: async () => [{ id: "type-hidden" }] },
    hrDocument: { findMany: (args: unknown) => documentFindMany(args) },
    hrBackgroundCheck: { findMany: (args: unknown) => checkFindMany(args) },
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
  it("is {} exactly when hr:view, hr:approve, hr:config, hr:pay and hr:documents:sensitive are held, and the hiding clause without hr:view", () => {
    expect(HR_AUDIT_PREFIX).toBe("hr.");
    expect(hrAuditWhere([permissions.AUDIT_VIEW, permissions.HR_VIEW, permissions.HR_APPROVE, SENS, permissions.HR_CONFIG, permissions.HR_PAY, permissions.HR_BENEFITS])).toEqual({});
    expect(hrAuditWhere([permissions.AUDIT_VIEW, permissions.HR_VIEW, SENS, permissions.HR_CONFIG, permissions.HR_PAY, permissions.HR_BENEFITS])).toEqual(HIDE_FLAGGED);
    expect(hrAuditWhere([permissions.AUDIT_VIEW, permissions.HR_VIEW, permissions.HR_CONFIG, permissions.HR_PAY, permissions.HR_BENEFITS])).toEqual({ AND: [HIDE_FLAGGED, HIDE_DOCS] });
    expect(canSeeHrAudit([permissions.HR_VIEW])).toBe(true);
    for (const keys of [[], [permissions.AUDIT_VIEW], ["hr:manage", "hr:payroll"], ["hr:viewer"], ["HR:VIEW"], [" hr:view"]]) {
      expect(canSeeHrAudit(keys), JSON.stringify(keys)).toBe(false);
      expect(hrAuditWhere(keys), JSON.stringify(keys)).toEqual(HIDE_HR);
    }
  });

  it("hr.change_flagged needs hr:approve as well as hr:view; hr:approve alone opens nothing", () => {
    expect(hrAuditWhere([permissions.HR_VIEW, SENS, permissions.HR_CONFIG, permissions.HR_PAY, permissions.HR_BENEFITS])).toEqual(HIDE_FLAGGED);
    expect(hrAuditWhere([permissions.HR_APPROVE])).toEqual(HIDE_HR);
    expect(hrAuditWhere([permissions.HR_VIEW, "HR:APPROVE", SENS, permissions.HR_CONFIG, permissions.HR_PAY, permissions.HR_BENEFITS])).toEqual(HIDE_FLAGGED);
    expect(hrAuditWhere([permissions.HR_VIEW, permissions.HR_APPROVE, SENS, permissions.HR_CONFIG, permissions.HR_PAY, permissions.HR_BENEFITS])).toEqual({});
  });

  it("hr.document_* rows and HrDocument rows need hr:documents:sensitive as well as hr:view (S3); the key alone opens nothing", () => {
    expect(hrAuditWhere([permissions.HR_VIEW, permissions.HR_APPROVE, permissions.HR_CONFIG, permissions.HR_PAY, permissions.HR_BENEFITS])).toEqual(HIDE_DOCS);
    expect(hrAuditWhere([permissions.HR_VIEW, permissions.HR_APPROVE, "HR:DOCUMENTS:SENSITIVE", permissions.HR_CONFIG, permissions.HR_PAY, permissions.HR_BENEFITS])).toEqual(HIDE_DOCS);
    expect(hrAuditWhere([SENS])).toEqual(HIDE_HR);
    expect(hrAuditWhere([SENS, permissions.HR_APPROVE])).toEqual(HIDE_HR);
    expect(hrAuditWhere([permissions.HR_VIEW, permissions.HR_APPROVE, SENS, permissions.HR_CONFIG, permissions.HR_PAY, permissions.HR_BENEFITS])).toEqual({});
  });

  it("the engine's rows about a DOCUMENT_PURGE or DOCUMENT_CHANGE request (hr.change_* with that metadata.kind) are hidden with the document rows: the field is a document id", () => {
    const { HR_DOCUMENT_PURGE_KIND, HR_DOCUMENT_CHANGE_KIND } = visibility;
    expect([HR_DOCUMENT_PURGE_KIND, HR_DOCUMENT_CHANGE_KIND]).toEqual(["DOCUMENT_PURGE", "DOCUMENT_CHANGE"]);
    for (const keys of [[permissions.HR_VIEW], [permissions.HR_VIEW, permissions.HR_APPROVE]]) {
      expect(JSON.stringify(hrAuditWhere(keys))).toContain(JSON.stringify(PURGE_CHANGE_ROWS));
    }
    expect(JSON.stringify(hrAuditWhere([permissions.HR_VIEW, permissions.HR_APPROVE, SENS]))).not.toMatch(/DOCUMENT_(PURGE|CHANGE)/);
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

  it("programme phase 8 D17: that pay changed is known to hr:pay only, by action, by table and by the kind of request", () => {
    const HR = [permissions.HR_VIEW, permissions.HR_APPROVE, SENS, permissions.HR_CONFIG];
    const [pay, requests] = (hrAuditWhere(HR, null) as { AND: unknown[] }).AND;
    expect(pay).toEqual({ NOT: { OR: [{ AND: [{ action: { startsWith: "hr.pay_" } }, { NOT: { action: { startsWith: "hr.payroll" } } }] }, { entity: { in: ["HrPayPerson", "HrPayRecord", "HrPayRound"] } }, { action: { startsWith: "hr.salary_" } }, { entity: { startsWith: "HrSalary" } }] } });
    // In SQL a missing $.kind is NULL, and so is NOT of it: without the middle branch a row that does not say its kind would vanish.
    expect(requests).toEqual({
      OR: [
        { entity: { not: "HrChangeRequest" } },
        { metadata: { path: "$.kind", equals: Prisma.DbNull } },
        { NOT: { OR: ["PAY_RECORD", "PAY_ROUND"].map((kind) => ({ metadata: { path: "$.kind", equals: kind } })) } }
      ]
    });
    expect(hrAuditWhere([...HR, permissions.HR_PAY, permissions.HR_BENEFITS], null)).toEqual({});
    // Payroll's own rows are another key's business. SQL reads the "_" as any character, so the rule names them (hr-access-report.integration.test.ts proves it on real rows).
    // With the key, the rows about their own pay stay hidden: a change is theirs to see on its first day, under My pay.
    const own = JSON.stringify(visibility.hrOwnSubjectRows("u-1"));
    for (const part of ['"HrPayRecord"', '"hr.pay_line_"', '"PAY_RECORD"']) expect(own).toContain(part);
  });

  it("a row about a request that does not say its kind is shown, so every one the engine writes says it", () => {
    const source = readFileSync(fileURLToPath(new URL("../../src/services/hr-change/hr-change.service.ts", import.meta.url)), "utf8");
    // Each call with the lines before it, where one of them builds its metadata.
    const writes = [...source.matchAll(/auditTx\([^;]*?HR_CHANGE_ENTITY,[^;]*;/g)].map((m) => source.slice(m.index - 600, m.index) + m[0]);
    expect(writes.length).toBeGreaterThan(5);
    for (const write of writes) expect(write).toMatch(/\bkind: |\bkind,/);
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

  it("plan 8 D8: drops every hr.* row even for a caller with hr:view (the page's S4 rule lets them through; the chat's exclusion does not)", async () => {
    await tool.run({ action: "hr." }, { req: { user: { id: "u-1", role: "HR_ADMIN", permissions: [permissions.AUDIT_VIEW, permissions.HR_VIEW] } } });
    expect(andClauses(lastWhere())).toContainEqual(AI_HIDE_DOCS);
    expect(droppedByAskAi({ action: "hr.settings_updated", entity: "Workspace" })).toBe(true);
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
    // The pages keep their permission rule: a full holder still sees the rows there (no S3 document clause; the gap fix A4
    // own-row clause names hr.document_viewed in its access log list, which hides only rows about the caller).
    currentPerms = [permissions.AUDIT_VIEW, permissions.HR_VIEW, permissions.HR_APPROVE, SENS];
    await request(app()).get("/api/audit?entity=HrDocument");
    expect(JSON.stringify(lastWhere())).not.toContain('"startsWith":"hr.document_"');
    expect(andClauses(lastWhere())).not.toContainEqual(HIDE_DOCS);
  });
});

/** Would a row with this action and entity be DROPPED by the Ask AI exclusion? Evaluates the NOT-OR's action-prefix and
 *  entity-in clauses (the purge clause needs a metadata path, which these rows never match). */
function askAiDropped(row: { action: string; entity: string }): boolean {
  const clauses = (visibility.askAiAuditExclusion() as { NOT: { OR: Array<Record<string, unknown>> } }).NOT.OR;
  return clauses.some((c) => {
    const action = c.action as { startsWith?: string } | undefined;
    const entity = c.entity as { in?: string[] } | undefined;
    if (action?.startsWith !== undefined && Object.keys(c).length === 1) return row.action.startsWith(action.startsWith);
    if (entity?.in !== undefined && Object.keys(c).length === 1) return entity.in.includes(row.entity);
    return false;
  });
}

/** Every .ts file under `dir`, skipping generated clients. */
function walkTsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (name === "generated") return [];
    if (statSync(full).isDirectory()) return walkTsFiles(full);
    return full.endsWith(".ts") ? [full] : [];
  });
}

describe("askAiAuditExclusion and the checklists (plan 4a D16)", () => {
  /** Would a row with this action and entity be DROPPED by the exclusion? Evaluates the NOT-OR's action-prefix and entity-in
   *  clauses (the purge clause needs a metadata path, which these rows never match). */
  const dropped = askAiDropped;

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
    // Plan 8 D8 (fail closed): every hr.* row is out now, transfer rows and any action no module has claimed included.
    expect(dropped({ action: "hr.transfer_exported", entity: "Workspace" })).toBe(true);
    expect(dropped({ action: "hr.checklists", entity: "User" })).toBe(true);
    expect(dropped({ action: "user.updated", entity: "User" })).toBe(false);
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
  const dropped = askAiDropped;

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
    // Still narrow: user.created (conversion's account row, shown on the Audit log page to ADMIN) stays. (Probation rows are out
    // since plan 5 D14: see their own describe.)
    expect(dropped({ action: "user.created", entity: "User" })).toBe(false);
    // Plan 8 D8: the blanket hr.* rule drops any hr.* action, a non-prefixed one included.
    expect(dropped({ action: "hr.pre_joiners", entity: "User" })).toBe(true);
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

describe("askAiAuditExclusion and probation (plan 5 D14)", () => {
  /** Evaluates the exclusion on one audit row, the way the database would (prefix, entity list, the metadata.kind path). */
  const dropped = droppedByAskAi;

  it("askAiAuditExclusion drops hr.probation_* actions, the HrProbationReview entity and PROBATION_EXTEND/TERMINATE change rows", () => {
    expect(visibility.askAiAuditExclusion()).toEqual(AI_HIDE_DOCS);
    expect(visibility.HR_PROBATION_AUDIT_PREFIX).toBe("hr.probation_");
    expect(visibility.HR_PROBATION_AUDIT_ENTITY).toBe("HrProbationReview");
    // Every probation audit action the services write, read from their source: a prefix rule, so a new one is out too.
    const actions = new Set<string>();
    const files = [
      fileURLToPath(new URL("../../src/services/probation.service.ts", import.meta.url)),
      ...readdirSync(fileURLToPath(new URL("../../src/services/hr-probation/", import.meta.url))).map((name) =>
        fileURLToPath(new URL(`../../src/services/hr-probation/${name}`, import.meta.url))
      )
    ];
    for (const file of files) {
      for (const m of readFileSync(file, "utf8").matchAll(/"(hr\.probation_[a-z_]+)"/g)) actions.add(m[1]);
    }
    // The confirm note and the legacy extend reason live in these rows' metadata (D4): out for every caller.
    for (const expected of ["hr.probation_confirmed", "hr.probation_extended", "hr.probation_review_submitted"]) {
      expect(actions.has(expected), expected).toBe(true);
    }
    for (const action of actions) expect(dropped({ action, entity: "User" }), action).toBe(true);
    expect(dropped({ action: "hr.probation_review_submitted", entity: "HrProbationReview" })).toBe(true);
    // A row written against the review table is dropped whatever its action says.
    expect(dropped({ action: "hr.something_else", entity: "HrProbationReview" })).toBe(true);
    // The engine's hr.change_* rows about an extension request (its masks, its reason length) and, from phase 6, a termination.
    for (const action of ["hr.change_requested", "hr.change_approved", "hr.change_rejected", "hr.change_cancelled", "hr.change_expired"]) {
      expect(dropped({ action, entity: "HrChangeRequest", kind: "PROBATION_EXTEND" }), action).toBe(true);
      expect(dropped({ action, entity: "HrChangeRequest", kind: "PROBATION_TERMINATE" }), action).toBe(true);
    }
    // Plan 8 D8: since the blanket hr.* rule, every hr.* row is out (another kind's request rows included); non-hr rows stay.
    expect(dropped({ action: "hr.change_requested", entity: "HrChangeRequest", kind: "PROFILE_SENSITIVE" })).toBe(true);
    expect(dropped({ action: "hr.change_requested", entity: "User", kind: "PROBATION_EXTEND" })).toBe(true);
    expect(dropped({ action: "hr.probation", entity: "User" })).toBe(true);
    expect(dropped({ action: "user.updated", entity: "User" })).toBe(false);
  });

  it("Ask AI's audit_log tool ANDs it in for a full key holder asking for probation rows", async () => {
    const tool = AI_CHAT_ADMIN_TOOLS.find((t) => t.name === "audit_log")!;
    const everything = [...new Set([...Object.values(permissions), SENS])] as string[];
    for (const args of [{ action: "hr.probation_extended" }, { action: "hr.probation_" }, { entity: "HrProbationReview" }, { entity: "HrChangeRequest" }]) {
      findMany.mockClear();
      await tool.run(args, { req: { user: { id: "u-1", role: "SUPER_ADMIN", permissions: everything } } });
      expect(andClauses(lastWhere()), JSON.stringify(args)).toContainEqual(AI_HIDE_DOCS);
    }
  });

  it("the Audit log page still shows probation rows to an hr:view holder (S4): the blanket exclusion is Ask AI's alone (the caller's own rows: plan 5 D4, below)", () => {
    expect(hrAuditWhere([permissions.HR_VIEW, permissions.HR_APPROVE, permissions.HR_CONFIG, permissions.HR_PAY, permissions.HR_BENEFITS, SENS])).toEqual({});
    expect(JSON.stringify(hrAuditWhere([permissions.HR_VIEW]))).not.toContain("hr.probation_");
    expect(hrAuditWhere([])).toEqual(HIDE_HR);
  });
});

describe("hrAuditWhere and the caller's own probation rows (plan 5 D4, final review fix 2)", () => {
  type Tri = boolean | null;
  type AuditRow = { action: string; entity: string; entityId: string | null; metadata: Record<string, unknown> | null };
  const and = (xs: Tri[]): Tri => (xs.includes(false) ? false : xs.includes(null) ? null : true);
  const or = (xs: Tri[]): Tri => (xs.includes(true) ? true : xs.includes(null) ? null : false);
  /** One scalar condition the way MySQL compares it: a NULL column (or a JSON path the row lacks) is NULL, not false. */
  const scalar = (value: unknown, cond: unknown): Tri => {
    if (value === null || value === undefined) return null;
    if (typeof cond === "string") return value === cond;
    const c = cond as { startsWith?: string; not?: string; in?: string[]; equals?: string };
    const checks: Tri[] = [];
    if (c.startsWith !== undefined) checks.push(String(value).startsWith(c.startsWith));
    if (c.not !== undefined) checks.push(value !== c.not);
    if (c.in !== undefined) checks.push(c.in.includes(String(value)));
    if (c.equals !== undefined) checks.push(value === c.equals);
    return and(checks);
  };
  /** Evaluates a Prisma AuditLog where on one row with SQL's three-valued logic; the row is returned only when it is TRUE. */
  const evaluate = (row: AuditRow, where: Record<string, unknown>): Tri =>
    and(
      Object.entries(where).map(([key, cond]): Tri => {
        if (key === "AND") return and((Array.isArray(cond) ? cond : [cond]).map((w) => evaluate(row, w as Record<string, unknown>)));
        if (key === "OR") return or((cond as Array<Record<string, unknown>>).map((w) => evaluate(row, w)));
        if (key === "NOT") {
          const inner = and((Array.isArray(cond) ? cond : [cond]).map((w) => evaluate(row, w as Record<string, unknown>)));
          return inner === null ? null : !inner;
        }
        if (key === "metadata") {
          const { path, equals } = cond as { path: string; equals: unknown };
          const value = row.metadata?.[path.replace(/^\$\./, "")];
          // Prisma.DbNull on a path: JSON_EXTRACT(...) IS NULL, TRUE exactly for a row without the path (never NULL itself).
          if (typeof equals === "object" && equals !== null) return value === undefined || value === null;
          return scalar(value, { equals });
        }
        return scalar((row as Record<string, unknown>)[key], cond);
      })
    );
  const FULL = [permissions.AUDIT_VIEW, permissions.HR_VIEW, permissions.HR_APPROVE, permissions.HR_CONFIG, permissions.HR_PAY, permissions.HR_BENEFITS, SENS];
  const shown = (row: AuditRow, callerId: string, keys: string[] = FULL) => evaluate(row, hrAuditWhere(keys, callerId) as Record<string, unknown>) === true;
  const user = (action: string, entityId: string | null, metadata: Record<string, unknown> | null = null): AuditRow => ({ action, entity: "User", entityId, metadata });
  const change = (action: string, kind: string, subjectUserId?: string): AuditRow => ({
    action,
    entity: "HrChangeRequest",
    entityId: "req-1",
    metadata: { kind, field: "probationEndDate", ...(subjectUserId ? { subjectUserId } : {}) }
  });
  const review = (subjectUserId: string): AuditRow => ({ action: "hr.probation_review_submitted", entity: "HrProbationReview", entityId: "rev-1", metadata: { reviewId: "rev-1", subjectUserId, checkpointDays: 90 } });

  it("hides from the subject every hr.probation_* row about them and every hr.change_* row about their probation request; shows them to another hr:view holder", () => {
    const aboutHira = [
      user("hr.probation_confirmed", "hira", { note: "Doing well" }),
      user("hr.probation_extended", "hira", { from: "2026-12-31", to: "2027-03-31", requestId: "req-1" }),
      user("hr.probation_end_frozen", "hira", { field: "probationEndDate", cause: "joinDate" }),
      review("hira"),
      ...["hr.change_requested", "hr.change_approved", "hr.change_rejected", "hr.change_cancelled", "hr.change_expired", "hr.change_revealed"].flatMap((action) => [
        change(action, "PROBATION_EXTEND", "hira"),
        change(action, "PROBATION_TERMINATE", "hira")
      ])
    ];
    for (const row of aboutHira) {
      expect(shown(row, "hira"), JSON.stringify(row)).toBe(false);
      expect(shown(row, "hope"), JSON.stringify(row)).toBe(true);
      // Without hr:approve or hr:documents:sensitive the rule is the same.
      expect(shown(row, "hira", [permissions.HR_VIEW]), JSON.stringify(row)).toBe(false);
    }
  });

  it("keeps every other row the subject saw: other people's probation rows, her other HR rows, and non-HR rows about her", () => {
    const kept = [
      user("hr.probation_confirmed", "asha", { note: "Doing well" }),
      user("hr.probation_extended", "asha", null),
      review("asha"),
      change("hr.change_requested", "PROBATION_EXTEND", "asha"),
      change("hr.change_requested", "PROFILE_SENSITIVE", "hira"),
      change("hr.change_approved", "PROFILE_SENSITIVE", "hira"),
      user("hr.transfer_completed", "hira"),
      user("user.updated", "hira", { kind: "PROBATION_EXTEND", subjectUserId: "hira" }),
      user("user.updated", "hira", null),
      { action: "hr.change_requested", entity: "User", entityId: "hira", metadata: { kind: "PROBATION_EXTEND", subjectUserId: "hira" } }
    ];
    for (const row of kept) expect(shown(row, "hira"), JSON.stringify(row)).toBe(true);
  });

  it("fails closed, never open: a probation row of the JSON-keyed shapes without a subjectUserId is hidden from every hr:view holder", () => {
    // hr.change_flagged carries no subject (its keys are pinned); PROBATION_EXTEND never flags (no flag or matchIndex hook).
    for (const row of [change("hr.change_flagged", "PROBATION_EXTEND"), { ...review("x"), metadata: { reviewId: "rev-1" } }]) {
      expect(shown(row, "hira"), JSON.stringify(row)).toBe(false);
      expect(shown(row, "hope"), JSON.stringify(row)).toBe(false);
    }
    // A User-entity probation row is keyed by entityId, so its metadata shape never matters.
    expect(shown(user("hr.probation_confirmed", "asha", null), "hira")).toBe(true);
  });

  it("is absent without a caller id, and without hr:view every hr.* row is hidden anyway", () => {
    expect(hrAuditWhere(FULL)).toEqual({});
    expect(JSON.stringify(hrAuditWhere(FULL, ""))).toBe("{}");
    expect(hrAuditWhere([permissions.AUDIT_VIEW], "hira")).toEqual(HIDE_HR);
  });

  it("the Audit log page, the ticket feed and Ask AI pass the signed-in user's id", async () => {
    const tool = AI_CHAT_ADMIN_TOOLS.find((t) => t.name === "audit_log")!;
    const surfaces: Array<[string, () => Promise<unknown>]> = [
      ["audit log", () => ((currentPerms = FULL), request(app()).get("/api/audit?action=hr.probation_"))],
      ["ticket activity", () => ((currentPerms = [permissions.TICKETS_VIEW, ...FULL]), request(app()).get("/api/tickets/t-1/activity"))],
      ["Ask AI", () => tool.run({ action: "hr.probation_" }, { req: { user: { id: "u-1", role: "HR", permissions: FULL } } })]
    ];
    for (const [name, call] of surfaces) {
      findMany.mockClear();
      await call();
      // The Audit log page also passes the caller's own exit and retention case ids (plan 6 D5; none here).
      const own = name === "audit log" ? { exitIds: [], retentionCaseIds: [], hiddenDocumentIds: [], backgroundCheckIds: [] } : undefined;
      expect(andClauses(lastWhere()), name).toContainEqual(hrAuditWhere(FULL, "u-1", own));
    }
    // A user-1 row about themselves is out; the same row about someone else stays.
    expect(shown(user("hr.probation_confirmed", "u-1"), "u-1")).toBe(false);
  });

  // Plan 6 D5: the exit and retention kinds, and the exit and retention rows on the caller's own exits and cases.
  const shownWith = (row: AuditRow, callerId: string, own?: HrOwnAuditRefs) =>
    evaluate(row, hrAuditWhere(FULL, callerId, own) as Record<string, unknown>) === true;
  const entityRow = (action: string, entity: string, entityId: string | null): AuditRow => ({ action, entity, entityId, metadata: { status: "ACCEPTED" } });
  const KIRAN = { exitIds: ["exit-k"], retentionCaseIds: ["case-k"], hiddenDocumentIds: [], backgroundCheckIds: [] };
  const MEERA = { exitIds: ["exit-m"], retentionCaseIds: ["case-m"], hiddenDocumentIds: [], backgroundCheckIds: [] };

  it("hrAuditWhere hides from an hr:view caller the hidden-kind change rows about them (exit, retention, termination), and shows them to another hr:view holder", () => {
    for (const kind of HIDDEN_KINDS) {
      for (const action of ["hr.change_requested", "hr.change_approved", "hr.change_rejected", "hr.change_cancelled", "hr.change_expired", "hr.change_revealed"]) {
        const row = change(action, kind, "kiran");
        expect(shownWith(row, "kiran", KIRAN), `${kind} ${action}`).toBe(false);
        expect(shownWith(row, "meera", MEERA), `${kind} ${action}`).toBe(true);
      }
      // Fails closed, never open: such a row without a subjectUserId is hidden from every hr:view holder.
      expect(shownWith(change("hr.change_flagged", kind), "meera", MEERA), kind).toBe(false);
    }
    // Another kind about the caller stays.
    expect(shownWith(change("hr.change_requested", "PROFILE_SENSITIVE", "kiran"), "kiran", KIRAN)).toBe(true);
  });

  it("hrAuditWhere hides from an hr:view caller the hr.exit_* and hr.retention_* rows on their own exit and retention case, failing closed without the ids", () => {
    const exitActions = ["hr.exit_submitted", "hr.exit_accepted", "hr.exit_interview_recorded", "hr.exit_completed", "hr.exit_deactivation_blocked"];
    const retentionActions = ["hr.retention_case_opened", "hr.retention_held", "hr.retention_previewed", "hr.retention_erased"];
    for (const action of exitActions) {
      expect(shownWith(entityRow(action, "HrExit", "exit-k"), "kiran", KIRAN), action).toBe(false);
      expect(shownWith(entityRow(action, "HrExit", "exit-k"), "meera", MEERA), action).toBe(true);
      // Without the caller's ids (a surface that did not load them) every exit row is hidden: fails closed.
      expect(shownWith(entityRow(action, "HrExit", "exit-k"), "meera"), action).toBe(false);
      // An exit row on another entity, or with no entity id, is hidden from everyone.
      expect(shownWith(entityRow(action, "User", "kiran"), "meera", MEERA), action).toBe(false);
      expect(shownWith(entityRow(action, "HrExit", null), "meera", MEERA), action).toBe(false);
    }
    for (const action of retentionActions) {
      expect(shownWith(entityRow(action, "HrRetentionCase", "case-k"), "kiran", KIRAN), action).toBe(false);
      expect(shownWith(entityRow(action, "HrRetentionCase", "case-k"), "meera", MEERA), action).toBe(true);
      expect(shownWith(entityRow(action, "HrRetentionCase", "case-k"), "meera"), action).toBe(false);
    }
    // Someone else's exit id in the caller's list never hides a third person's exit, and other HR rows stay.
    expect(shownWith(entityRow("hr.transfer_completed", "User", "kiran"), "kiran", KIRAN)).toBe(true);
    expect(shownWith(entityRow("hr.data_exported", "User", "kiran"), "kiran", KIRAN)).toBe(true);
  });

  it("the Audit log page loads the caller's own exit and case ids and hides those rows in the query (plan 6 D5)", async () => {
    currentPerms = FULL;
    exitFindMany.mockResolvedValueOnce([{ id: "exit-u1" }]);
    retentionFindMany.mockResolvedValueOnce([{ id: "case-u1" }]);
    exitFindMany.mockClear();
    retentionFindMany.mockClear();
    const res = await request(app()).get("/api/audit?action=hr.exit_");
    expect(res.status).toBe(200);
    expect(exitFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: "u-1" } }));
    expect(retentionFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: { subjectUserId: "u-1" } }));
    const where = { AND: andClauses(lastWhere()) } as Record<string, unknown>;
    const rowShown = (row: AuditRow) => evaluate(row, where) === true;
    expect(rowShown(entityRow("hr.exit_accepted", "HrExit", "exit-u1"))).toBe(false);
    expect(rowShown(entityRow("hr.retention_erased", "HrRetentionCase", "case-u1"))).toBe(false);
    expect(rowShown(change("hr.change_approved", "EXIT_INITIATE", "u-1"))).toBe(false);
    expect(rowShown(change("hr.change_approved", "RETENTION_ERASE", "u-1"))).toBe(false);
    expect(rowShown(entityRow("hr.exit_accepted", "HrExit", "exit-other"))).toBe(true);
    expect(rowShown(change("hr.change_approved", "EXIT_INITIATE", "someone-else"))).toBe(true);
    // Without hr:view nothing is loaded: every hr.* row is hidden anyway.
    exitFindMany.mockClear();
    retentionFindMany.mockClear();
    currentPerms = [permissions.AUDIT_VIEW];
    await request(app()).get("/api/audit");
    expect(exitFindMany).not.toHaveBeenCalled();
    expect(retentionFindMany).not.toHaveBeenCalled();
  });

  it("programme phase 5 D16: nobody learns from the audit that they have a background check, or a document they are never shown", async () => {
    currentPerms = [...FULL, permissions.HR_DOCUMENTS_SENSITIVE];
    preJoinerFindMany.mockClear();
    documentFindMany.mockClear();
    preJoinerFindMany.mockResolvedValue([{ id: "pj-u1" }]);
    documentFindMany.mockResolvedValueOnce([{ id: "doc-report" }]);
    checkFindMany.mockResolvedValueOnce([{ id: "check-u1" }]);
    expect((await request(app()).get("/api/audit")).status).toBe(200);
    preJoinerFindMany.mockResolvedValue([]);
    // Read for the signed-in user and the joiner they were, and only types that are hidden from the person.
    const theirs = { OR: [{ userId: "u-1" }, { preJoinerId: { in: ["pj-u1"] } }] };
    expect(documentFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: { AND: [theirs, { typeId: { in: ["type-hidden"] } }] } }));
    expect(checkFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: theirs }));
    const where = { AND: andClauses(lastWhere()) } as Record<string, unknown>;
    const purge = (field: string): AuditRow => ({ action: "hr.change_approved", entity: "HrChangeRequest", entityId: "r-1", metadata: { kind: "DOCUMENT_PURGE", subjectUserId: "u-1", field } });
    const about = (mine: boolean): AuditRow[] => [
      entityRow("hr.document_viewed", "HrDocument", mine ? "doc-report" : "doc-other"),
      entityRow("hr.document_uploaded", "HrDocument", mine ? "doc-report" : "doc-other"),
      // Written before they joined: it names no user.
      { ...entityRow("hr.background_check_updated", "HrBackgroundCheck", mine ? "check-u1" : "check-other"), metadata: { preJoinerId: "pj", subjectUserId: mine ? null : "u-2" } },
      purge(mine ? "doc-report" : "doc-other")
    ];
    for (const row of about(true)) expect(evaluate(row, where), `own ${row.action}`).not.toBe(true);
    for (const row of about(false)) expect(evaluate(row, where), `other ${row.action}`).toBe(true);
    // A surface that did not load the ids shows none of them, to anybody.
    for (const row of about(false)) expect(evaluate(row, hrAuditWhere(currentPerms, "u-1") as Record<string, unknown>), `not loaded ${row.action}`).not.toBe(true);
    // Download my data uses the same rule.
    const { hrSelfHistoryWhere } = await import("../../src/services/hr-export/subject-audit.js");
    const own = { exitIds: [], retentionCaseIds: [], hiddenDocumentIds: ["doc-report"], backgroundCheckIds: ["check-u1"] };
    const self = JSON.stringify(hrSelfHistoryWhere({ userId: "u-1", preJoinerIds: ["pj-u1"], ownRowIds: {}, own }));
    expect(self).toContain(JSON.stringify({ NOT: visibility.hrOwnSubjectRows("u-1", own) }));
    for (const row of about(true)) expect(evaluate(row, visibility.hrOwnSubjectRows("u-1", own) as Record<string, unknown>), row.action).toBe(true);
  });

  // Gap fix A4 on the Audit log page: the data access log's rows about the caller (their user id, or one of their converted
  // candidate records) are hidden from the caller here too, in the query. Only HR_ACCESS_LOG_ACTIONS: every other row is
  // untouched, and hrAuditWhere itself is NOT narrowed (Download my data reads the person's own reveals and exports).
  const accessRow = (action: string, metadata: Record<string, unknown> | null): AuditRow => ({ action, entity: "User", entityId: "x", metadata });

  it("gap fix A4: the Audit log page hides the access log rows whose subject is the caller, NULL-safe, and nothing else", async () => {
    currentPerms = FULL;
    preJoinerFindMany.mockClear();
    // Read twice: for this rule, and for the own records rule.
    preJoinerFindMany.mockResolvedValue([{ id: "pj-u1" }]);
    const res = await request(app()).get("/api/audit");
    preJoinerFindMany.mockResolvedValue([]);
    expect(res.status).toBe(200);
    expect(preJoinerFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: "u-1" } }));
    const where = { AND: andClauses(lastWhere()) } as Record<string, unknown>;
    const rowShown = (row: AuditRow) => evaluate(row, where) === true;
    for (const action of ["hr.profile_revealed", "hr.profile_viewed", "hr.data_exported", "hr.change_revealed"]) {
      expect(rowShown(accessRow(action, { subjectUserId: "u-1", field: "pan" })), action).toBe(false);
      expect(rowShown(accessRow(action, { subjectUserId: "u-2", field: "pan" })), action).toBe(true);
    }
    // A converted candidate record of the caller's: the details open and a candidate export.
    expect(rowShown(accessRow("hr.pre_joiner_viewed", { preJoinerId: "pj-u1" }))).toBe(false);
    expect(rowShown(accessRow("hr.data_exported", { preJoinerId: "pj-u1", edition: "candidate", format: "pdf" }))).toBe(false);
    expect(rowShown(accessRow("hr.pre_joiner_viewed", { preJoinerId: "pj-other" }))).toBe(true);
    // NULL-safe: a row without the path (a workspace file, the log's own rows, no metadata at all) is kept.
    expect(rowShown(accessRow("hr.transfer_exported", { dataset: "holidays" }))).toBe(true);
    expect(rowShown(accessRow("hr.access_log_viewed", null))).toBe(true);
    // Not an access log action: untouched, even about the caller.
    expect(rowShown(accessRow("hr.transfer_completed", { subjectUserId: "u-1" }))).toBe(true);
    expect(rowShown(accessRow("hr.change_requested", { subjectUserId: "u-1", kind: "PROFILE_SENSITIVE" }))).toBe(true);
    // Without hr:view nothing is loaded (every hr.* row is hidden anyway).
    preJoinerFindMany.mockClear();
    currentPerms = [permissions.AUDIT_VIEW];
    await request(app()).get("/api/audit");
    expect(preJoinerFindMany).not.toHaveBeenCalled();
  });

  it("gap fix A4 stays out of hrAuditWhere and the own-row rule: Download my data still reads the caller's own reveals, opens and exports", () => {
    for (const action of ["hr.profile_revealed", "hr.profile_viewed", "hr.data_exported"]) {
      const row = accessRow(action, { subjectUserId: "u-1" });
      expect(shownWith(row, "u-1", { exitIds: [], retentionCaseIds: [], hiddenDocumentIds: [], backgroundCheckIds: [] }), action).toBe(true);
      expect(evaluate(row, visibility.hrOwnSubjectRows("u-1", { exitIds: [], retentionCaseIds: [], hiddenDocumentIds: [], backgroundCheckIds: [] }) as Record<string, unknown>), action).not.toBe(true);
    }
  });

  it("programme phase 6: hides what HR did on the caller's own review and improvement plan, and nobody else's", () => {
    const none = { exitIds: [], retentionCaseIds: [], hiddenDocumentIds: [], backgroundCheckIds: [] };
    const about = (action: string, entity: string, subject: string): AuditRow => ({ action, entity, entityId: "row-1", metadata: { subjectUserId: subject } });
    for (const [action, entity] of [["hr.performance_rating_changed", "HrPerfEntry"], ["hr.improvement_plan_drafted", "HrImprovementPlan"]] as const) {
      expect(shownWith(about(action, entity, "u-1"), "u-1", none), action).toBe(false);
      expect(shownWith(about(action, entity, "u-2"), "u-1", none), action).toBe(true);
    }
    expect(shownWith({ action: "hr.performance_cycle_opened", entity: "HrPerfCycle", entityId: "c-1", metadata: { people: 4 } }, "u-1", none)).toBe(true);
  });

  it("programme phase 6 D17: improvement plan rows need hr:config, by table and by action; a review's rows do not", () => {
    const rows: AuditRow[] = [
      { action: "hr.performance_plan_drafted", entity: "HrImprovementPlan", entityId: "p-1", metadata: { subjectUserId: "u-2" } },
      { action: "hr.something_later", entity: "HrImprovementPlan", entityId: "p-1", metadata: { subjectUserId: "u-2" } },
      { action: "hr.performance_plan_noted", entity: "User", entityId: "u-2", metadata: null }
    ];
    const without = FULL.filter((k) => k !== permissions.HR_CONFIG);
    for (const row of rows) expect([shown(row, "u-1"), shown(row, "u-1", without)], JSON.stringify(row)).toEqual([true, false]);
    expect(shown({ action: "hr.performance_reopened", entity: "HrPerfEntry", entityId: "e-1", metadata: { subjectUserId: "u-2" } }, "u-1", without)).toBe(true);
  });

  // Final review fix: HR recording a former employee's exit day is HR's administrative action about them, hidden from the
  // person on the Audit log page as it is in their Download my data (one rule, in hrOwnSubjectRows).
  it("hides hr.former_employee_exit_date_set about the caller on the Audit log page, shows it to another hr:view holder, fails closed without a subject", async () => {
    const none = { exitIds: [], retentionCaseIds: [], hiddenDocumentIds: [], backgroundCheckIds: [] };
    const exitDay = (subject: string | null): AuditRow => ({
      action: "hr.former_employee_exit_date_set",
      entity: "User",
      entityId: subject,
      metadata: subject ? { subjectUserId: subject, to: "2019-06-30" } : { to: "2019-06-30" }
    });
    expect(shownWith(exitDay("u-1"), "u-1", none)).toBe(false);
    expect(shownWith(exitDay("u-2"), "u-1", none)).toBe(true);
    expect(shownWith(exitDay(null), "u-1", none)).toBe(false);
    // Another hr.* row about the caller on the User entity is untouched.
    expect(shownWith(user("hr.transfer_completed", "u-1", { subjectUserId: "u-1" }), "u-1", none)).toBe(true);
    currentPerms = FULL;
    const res = await request(app()).get("/api/audit");
    expect(res.status).toBe(200);
    expect(evaluate(exitDay("u-1"), { AND: andClauses(lastWhere()) } as Record<string, unknown>)).not.toBe(true);
  });

  it("final review fix: the Audit log page never returns the raw user agent (the data access log shows the parsed Device label)", async () => {
    currentPerms = FULL;
    await request(app()).get("/api/audit");
    const args = findMany.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(args.omit).toEqual({ userAgent: true });
    expect(JSON.stringify(args.include ?? {})).not.toContain("userAgent");
  });
});

describe("askAiAuditExclusion and offboarding (plan 6 D15)", () => {
  const dropped = droppedByAskAi;

  it("askAiAuditExclusion drops hr.exit_*, hr.retention_*, hr.data_exported, the HrExit and HrRetentionCase entities and every hidden-kind change row", () => {
    expect(visibility.HR_EXIT_AUDIT_PREFIX).toBe("hr.exit_");
    expect(visibility.HR_RETENTION_AUDIT_PREFIX).toBe("hr.retention_");
    expect(visibility.HR_EXPORT_AUDIT_ACTION).toBe("hr.data_exported");
    expect([...visibility.HR_SUBJECT_HIDDEN_KINDS]).toEqual(HIDDEN_KINDS);
    // Every exit, retention and export audit action the services write, read from their source: a prefix rule.
    const actions = new Set<string>();
    const dirs = ["hr-offboarding", "hr-retention", "hr-export"];
    for (const dir of dirs) {
      const base = fileURLToPath(new URL(`../../src/services/${dir}/`, import.meta.url));
      for (const name of readdirSync(base)) {
        for (const m of readFileSync(join(base, name), "utf8").matchAll(/"(hr\.(?:exit|retention)_[a-z_]+|hr\.data_exported)"/g)) actions.add(m[1]);
      }
    }
    for (const expected of ["hr.exit_submitted", "hr.exit_completed", "hr.retention_erased", "hr.data_exported"]) expect(actions.has(expected), expected).toBe(true);
    for (const action of actions) expect(dropped({ action, entity: "User" }), action).toBe(true);
    // A row on the exit or retention table is dropped whatever its action says.
    expect(dropped({ action: "hr.something_else", entity: "HrExit" })).toBe(true);
    expect(dropped({ action: "hr.something_else", entity: "HrRetentionCase" })).toBe(true);
    for (const kind of HIDDEN_KINDS) {
      for (const action of ["hr.change_requested", "hr.change_approved", "hr.change_rejected", "hr.change_cancelled", "hr.change_expired"]) {
        expect(dropped({ action, entity: "HrChangeRequest", kind }), `${kind} ${action}`).toBe(true);
      }
    }
    // Non-hr rows stay; every hr.* row is out since plan 8 D8 (another kind's request rows included).
    expect(dropped({ action: "hr.change_requested", entity: "HrChangeRequest", kind: "PROFILE_SENSITIVE" })).toBe(true); // plan 8 D8: every hr.* row
    expect(dropped({ action: "user.deactivated", entity: "User" })).toBe(false);
  });

  it("Ask AI's audit_log tool ANDs it in for a full key holder asking for exit, retention or export rows", async () => {
    const tool = AI_CHAT_ADMIN_TOOLS.find((t) => t.name === "audit_log")!;
    const everything = [...new Set([...Object.values(permissions), SENS])] as string[];
    for (const args of [{ action: "hr.exit_accepted" }, { action: "hr.retention_" }, { action: "hr.data_exported" }, { entity: "HrExit" }, { entity: "HrRetentionCase" }]) {
      findMany.mockClear();
      await tool.run(args, { req: { user: { id: "u-1", role: "SUPER_ADMIN", permissions: everything } } });
      expect(andClauses(lastWhere()), JSON.stringify(args)).toContainEqual(AI_HIDE_DOCS);
    }
  });
});

describe("askAiAuditExclusion and payroll (plan 7 D16)", () => {
  const dropped = droppedByAskAi;

  /** Every payroll audit action the services and routes write, read from their source (a prefix rule, so none is missed). */
  function payrollActions(): Set<string> {
    const actions = new Set<string>();
    const base = fileURLToPath(new URL("../../src/", import.meta.url));
    const files = [
      ...readdirSync(join(base, "services/hr-payroll")).map((n) => join(base, "services/hr-payroll", n)),
      join(base, "services/payroll-lock.service.ts"),
      join(base, "services/hrms-settings.service.ts"),
      join(base, "controllers/leave.controller.ts")
    ];
    for (const file of files) {
      for (const m of readFileSync(file, "utf8").matchAll(/"((?:hr|attendance)\.payroll_[a-z_]+)"/g)) actions.add(m[1]);
    }
    return actions;
  }

  it("askAiAuditExclusion drops hr.payroll_*, attendance.payroll_*, the payroll entities and the PAYROLL_REOPEN change rows", () => {
    expect(visibility.HR_PAYROLL_AUDIT_PREFIX).toBe("hr.payroll_");
    expect(visibility.ATTENDANCE_PAYROLL_AUDIT_PREFIX).toBe("attendance.payroll_");
    expect([...visibility.HR_PAYROLL_AUDIT_ENTITIES]).toEqual(PAYROLL_ENTITIES);
    const actions = payrollActions();
    for (const expected of [
      "hr.payroll_lock_requested",
      "hr.payroll_lock_sent_back",
      "hr.payroll_lock_cancelled",
      "hr.payroll_month_locked",
      "hr.payroll_exported",
      "hr.payroll_sensitive_exported",
      "hr.payroll_fnf_exported",
      "hr.payroll_changes_viewed",
      "attendance.payroll_exported",
      "attendance.payroll_month_locked"
    ]) {
      expect(actions.has(expected), expected).toBe(true);
    }
    for (const action of actions) expect(dropped({ action, entity: "User" }), action).toBe(true);
    for (const entity of PAYROLL_ENTITIES) expect(dropped({ action: "anything.else", entity }), entity).toBe(true);
    for (const action of ["hr.change_requested", "hr.change_approved", "hr.change_rejected", "hr.change_cancelled", "hr.change_expired"]) {
      expect(dropped({ action, entity: "HrChangeRequest", kind: "PAYROLL_REOPEN" }), action).toBe(true);
    }
    // Non-hr attendance rows stay; every hr.* row is out since plan 8 D8.
    expect(dropped({ action: "attendance.punched_in", entity: "AttendanceRecord" })).toBe(false);
    expect(dropped({ action: "attendance.settings_updated", entity: "GlobalAttendanceSettings" })).toBe(false);
    expect(dropped({ action: "hr.change_requested", entity: "HrChangeRequest", kind: "PROFILE_SENSITIVE" })).toBe(true); // plan 8 D8: every hr.* row
  });

  it("Ask AI's audit_log tool ANDs it in for a full key holder asking for payroll rows", async () => {
    const tool = AI_CHAT_ADMIN_TOOLS.find((t) => t.name === "audit_log")!;
    const everything = [...new Set([...Object.values(permissions), SENS])] as string[];
    for (const args of [{ action: "hr.payroll_" }, { action: "attendance.payroll_month_locked" }, { entity: "PayrollMonthSnapshot" }, { entity: "PayrollMonthLock" }]) {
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
const FILTERED = [
  "controllers/audit.controller.ts",
  "controllers/ticket.controller.ts",
  "services/ai-chat-admin-tools.ts",
  "services/hr-export/subject-audit.ts", // plan 6 D12: the export's history; the subject-only where AND hrOwnSubjectRows / hrAuditWhere
  // Plan 8 D5: the data access log; its fixed action allowlist AND hrAuditWhere(keys, caller id, own refs), behind hr:config + hr:view.
  "services/hr-access-report/access-report.service.ts"
];
const SAFE = [
  "controllers/settings.controller.ts", // action: "auth.sso_login", own rows, metadata only
  "services/approval-signals.service.ts", // entity: "Ticket", actorId/createdAt only
  "services/attendance-analytics.service.ts", // action in LOGIN_ACTIONS
  "services/attendance-team.service.ts", // LOGIN_ACTIONS, and TIMESHEET_ACTIONS on entity Timesheet
  "services/email-intake.service.ts", // action: email_intake.automated_dropped
  // Gap fix A5 (Lane A): the keep-period worker counts and selects ids of expired access log rows only to delete them; returns counts.
  "services/hr-access-report/access-log-retention.ts",
  // Catching a checklist up: the ids of tasks reopened by hand, a fixed action on entity HrChecklistTask; never returned.
  "services/hr-checklists/checklist-actions.ts",
  // Programme phase 8 D22: who ever saved a pay review (actor ids only), so that none of them approves it.
  "services/hr-pay/round-data.ts",
  "services/hr-retention/audit-scrub.ts", // plan 6 erasure: reads rows only to rewrite their metadata/IP, never returns one to a person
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
  const walk = walkTsFiles;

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

describe("plan 8 D8: Ask AI drops every hr.* audit row, failing closed (Task 4 privacy review)", () => {
  const SRC = fileURLToPath(new URL("../../src/", import.meta.url));
  const walk = walkTsFiles;

  it("the allowlist of hr.* actions Ask AI may read is empty (spec 3.12: no HR data in v1); widening it is a product decision", () => {
    expect([...visibility.ASK_AI_ALLOWED_HR_AUDIT_ACTIONS]).toEqual([]);
  });

  it("every hr.* key written anywhere in the API source is dropped, including the ones the per-module prefixes missed", () => {
    const keys = new Set<string>();
    for (const file of walk(SRC)) {
      for (const m of readFileSync(file, "utf8").matchAll(/["'`](hr\.[a-z][a-z0-9_]*)["'`]/g)) keys.add(m[1]);
    }
    // The ones the Task 4 review found reaching the chat before phase 8, plus the access log's own.
    for (const expected of ["hr.profile_updated", "hr.profile_revealed", "hr.change_requested", "hr.change_revealed", "hr.settings_updated", "hr.transfer_exported", "hr.document_viewed"]) {
      expect(keys.has(expected), expected).toBe(true);
    }
    const allowed = new Set(visibility.ASK_AI_ALLOWED_HR_AUDIT_ACTIONS);
    const leaks = [...keys].filter((action) => !allowed.has(action) && !droppedByAskAi({ action, entity: "User" }));
    expect(leaks).toEqual([]);
    // A PROFILE_SENSITIVE request's engine rows (masks of a bank change) are out too, and an hr.* action nobody wrote yet.
    expect(droppedByAskAi({ action: "hr.change_approved", entity: "HrChangeRequest", kind: "PROFILE_SENSITIVE" })).toBe(true);
    expect(droppedByAskAi({ action: "hr.some_future_action", entity: "Workspace" })).toBe(true);
  });

  it("every row written against an HR table is dropped whatever its action says; non-HR rows stay", () => {
    const entities = new Set<string>();
    for (const file of walk(SRC)) {
      for (const m of readFileSync(file, "utf8").matchAll(/_ENTITY\s*=\s*"([A-Za-z]+)"/g)) if (/^(Hr|Employee)/.test(m[1])) entities.add(m[1]);
    }
    for (const expected of ["EmployeeProfile", "HrChangeRequest", "HrExit", "HrDocument"]) expect(entities.has(expected), expected).toBe(true);
    for (const entity of entities) expect(droppedByAskAi({ action: "user.updated", entity }), entity).toBe(true);
    for (const row of [
      { action: "user.updated", entity: "User" },
      { action: "ticket.status_changed", entity: "Ticket" },
      { action: "attendance.punched_in", entity: "AttendanceRecord" },
      { action: "holiday.created", entity: "Holiday" }
    ]) {
      expect(droppedByAskAi(row), JSON.stringify(row)).toBe(false);
    }
  });

  it("drops every data access log action by name (D8), so the rule holds even if the blanket prefix were narrowed", () => {
    expect([...visibility.HR_ACCESS_LOG_ACTIONS]).toEqual(ACCESS_LOG_ACTIONS);
    const clauses = (visibility.askAiAuditExclusion() as { NOT: { OR: Array<Record<string, unknown>> } }).NOT.OR;
    expect(clauses).toContainEqual({ action: { in: ACCESS_LOG_ACTIONS } });
    for (const action of ACCESS_LOG_ACTIONS) expect(droppedByAskAi({ action, entity: "Workspace" }), action).toBe(true);
  });

  it("Ask AI's audit_log tool ANDs it in for a super admin asking for reveal, profile or access log rows", async () => {
    const tool = AI_CHAT_ADMIN_TOOLS.find((t) => t.name === "audit_log")!;
    const everything = [...new Set([...Object.values(permissions), SENS])] as string[];
    for (const args of [{ action: "hr.profile_revealed" }, { action: "hr.access_log_" }, { action: "hr." }, { entity: "EmployeeProfile" }]) {
      findMany.mockClear();
      await tool.run(args, { req: { user: { id: "u-1", role: "SUPER_ADMIN", permissions: everything } } });
      expect(andClauses(lastWhere()), JSON.stringify(args)).toContainEqual(AI_HIDE_DOCS);
    }
  });
});

describe("plan 8 R3: hrAuditWhere takes the caller explicitly", () => {
  const FULL = [permissions.AUDIT_VIEW, permissions.HR_VIEW, permissions.HR_APPROVE, permissions.HR_CONFIG, permissions.HR_PAY, permissions.HR_BENEFITS, SENS];

  it("an explicit null keeps no own-row clause; a caller id adds NOT hrOwnSubjectRows(caller, own)", () => {
    expect(hrAuditWhere(FULL, null)).toEqual({});
    expect(hrAuditWhere([permissions.HR_VIEW, permissions.HR_CONFIG, permissions.HR_PAY, permissions.HR_BENEFITS, SENS], null)).toEqual(HIDE_FLAGGED);
    const own = { exitIds: ["e-1"], retentionCaseIds: [], hiddenDocumentIds: [], backgroundCheckIds: [] };
    expect(hrAuditWhere(FULL, "u-9", own)).toEqual({ NOT: visibility.hrOwnSubjectRows("u-9", own) });
    expect(andClauses(hrAuditWhere([permissions.HR_VIEW], "u-9") as Record<string, unknown>)).toContainEqual({ NOT: visibility.hrOwnSubjectRows("u-9", undefined) });
  });

  it("every reader in the API source passes a second argument (tsc enforces it; this pins it for a reader written in JS)", () => {
    const SRC = fileURLToPath(new URL("../../src/", import.meta.url));
    for (const file of [...FILTERED]) {
      // Code only: comment lines (which mention the function in prose) are left out.
      const text = readFileSync(join(SRC, file), "utf8")
        .split("\n")
        .filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line))
        .join("\n");
      for (const m of text.matchAll(/hrAuditWhere\(([^()]*(?:\([^()]*\))?[^()]*)\)/g)) {
        expect(m[1].split(",").length, `${file}: hrAuditWhere(${m[1]})`).toBeGreaterThanOrEqual(2);
      }
    }
  });
});

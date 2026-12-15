/**
 * The data access log (plan 8 Task 2; D4, D5, D8, D9) against REAL MySQL/MariaDB: the throwaway `<db>_test` tenant database that
 * tests/setup/global-setup.integration.ts drops, creates, migrates and seeds for every run. Invented people only.
 *
 * What only a real database can prove:
 *   - the subject filter's JSON path (metadata.subjectUserId) and a converted candidate's document opens, as real SQL;
 *   - D5 as real SQL: an HR_ADMIN does not see a reveal about a pending EXIT_INITIATE on themselves, and does see the same row
 *     about someone else (hrAuditWhere's JSON-path own-row rule, ANDed in);
 *   - D8 as real SQL: Ask AI's exclusion drops every row these tests wrote, a PROFILE_SENSITIVE reveal included;
 *   - D9: the migration built `AuditLog_action_createdAt_idx` on (action, createdAt), and EXPLAIN offers it for the log's query.
 *
 * Each test works in its own past month, so no other file's rows fall in its range; every row is written by this file's own
 * users and removed afterwards.
 */
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mysqlAdapter } from "../../src/utils/prisma-adapter.js";
import { runInTenant } from "../helpers/tenant-context.js";

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const { listHrAccessLog } = await import("../../src/services/hr-access-report/access-report.service.js");
const { askAiAuditExclusion, HR_ACCESS_LOG_ACTIONS } = await import("../../src/utils/hr-audit-visibility.js");

const ORG = randomUUID();
const RUN = Date.now().toString(36);
const HR_ADMIN_PERMS = ["hr:view", "hr:manage", "hr:approve", "hr:sensitive:view", "hr:documents:sensitive", "hr:config", "hr:payroll"];
const INDEX = "AuditLog_action_createdAt_idx";

let tenant: PrismaClient;
const ids = { me: "", asha: "", ravi: "", hr: "" };
let preJoinerId = "";

const run = <T>(fn: () => Promise<T>) => runInTenant(tenant, fn, ORG, "hr-access-report-integration");
const me = () => ({ id: ids.me, role: "HR_ADMIN", permissions: HR_ADMIN_PERMS, ip: "127.0.0.1" });
/** Mid-month noon UTC: the same calendar day in every server zone the suite runs in. */
const at = (day: string) => new Date(`${day}T12:00:00.000Z`);

async function addUser(key: keyof typeof ids, roleName: string) {
  const role = await tenant.role.findUniqueOrThrow({ where: { name: roleName as never }, select: { id: true } });
  const user = await tenant.user.create({
    data: { name: `Access ${key} Test`, email: `hr-access-${key}-${RUN}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE", roleId: role.id },
    select: { id: true }
  });
  ids[key] = user.id;
}

async function row(action: string, day: string, metadata: Record<string, unknown>, entity = "EmployeeProfile", actorId = ids.hr) {
  await tenant.auditLog.create({ data: { actorId, action, entity, entityId: randomUUID(), metadata, ipAddress: "203.0.113.9", createdAt: at(day) } });
}

beforeAll(async () => {
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  expect(new URL(process.env.DATABASE_URL ?? "").pathname).toMatch(/_test$/);
  await addUser("me", "HR_ADMIN");
  await addUser("hr", "HR");
  await addUser("asha", "EMPLOYEE");
  await addUser("ravi", "EMPLOYEE");
  const pj = await tenant.hrPreJoiner.create({
    data: { name: "Asha Candidate", plannedJoinDate: new Date("2023-01-02"), createdById: ids.hr, status: "JOINED", userId: ids.asha },
    select: { id: true }
  });
  preJoinerId = pj.id;
});

afterAll(async () => {
  if (!tenant) return;
  const people = Object.values(ids).filter(Boolean);
  await tenant.auditLog.deleteMany({ where: { actorId: { in: people } } });
  if (preJoinerId) await tenant.hrPreJoiner.deleteMany({ where: { id: preJoinerId } });
  await tenant.user.deleteMany({ where: { id: { in: people } } });
  await tenant.$disconnect();
});

describe("the subject filter as real SQL (D4)", () => {
  it("matches metadata.subjectUserId and the person's converted candidate's document opens, and leaves workspace rows out", async () => {
    await row("hr.profile_revealed", "2023-03-10", { subjectUserId: ids.asha, field: "pan" });
    await row("hr.profile_revealed", "2023-03-11", { subjectUserId: ids.ravi, field: "uan" });
    await row("hr.document_viewed", "2023-03-12", { preJoinerId, documentId: randomUUID() }, "HrDocument");
    await row("hr.payroll_fnf_exported", "2023-03-13", { month: "2023-02", rows: 4 }, "PayrollReport");
    const page = await run(() => listHrAccessLog(me(), { from: "2023-03-01", to: "2023-03-31", subjectUserId: ids.asha, actorId: ids.hr }));
    expect(page.rows.map((r) => [r.label, r.subject.kind === "person" ? r.subject.name : r.subject.kind])).toEqual([
      ["Opened an HR document", "Access asha Test"],
      ["Revealed a profile field", "Access asha Test"]
    ]);
    const all = await run(() => listHrAccessLog(me(), { from: "2023-03-01", to: "2023-03-31", actorId: ids.hr }));
    expect(all.rows).toHaveLength(4);
    expect(all.rows[0].subject).toEqual({ kind: "workspace", rows: 4 });
  });
});

describe("visibility inside the log as real SQL (D5)", () => {
  it("an HR_ADMIN does not see a reveal about a pending EXIT_INITIATE on themselves, and sees the same row about someone else", async () => {
    const about = (subjectUserId: string) => ({ requestId: randomUUID(), kind: "EXIT_INITIATE", field: "lastWorkingDate", subjectUserId });
    await row("hr.change_revealed", "2023-04-10", about(ids.me), "HrChangeRequest");
    await row("hr.change_revealed", "2023-04-11", about(ids.asha), "HrChangeRequest");
    const page = await run(() => listHrAccessLog(me(), { from: "2023-04-01", to: "2023-04-30", actorId: ids.hr }));
    expect(page.rows.map((r) => (r.subject.kind === "person" ? r.subject.name : r.subject.kind))).toEqual(["Access asha Test"]);
    // Another HR_ADMIN would see both.
    const other = await run(() => listHrAccessLog({ ...me(), id: ids.ravi }, { from: "2023-04-01", to: "2023-04-30", actorId: ids.hr }));
    expect(other.rows).toHaveLength(2);
  });
});

describe("Ask AI's exclusion as real SQL (D8)", () => {
  it("drops every row these tests wrote, a PROFILE_SENSITIVE reveal and the log's own rows included", async () => {
    await row("hr.change_revealed", "2023-05-10", { requestId: randomUUID(), kind: "PROFILE_SENSITIVE", field: "bank", subjectUserId: ids.asha }, "HrChangeRequest");
    await row("hr.profile_updated", "2023-05-11", { subjectUserId: ids.asha, fields: ["phone"] }, "EmployeeProfile");
    await run(() => listHrAccessLog(me(), { from: "2023-05-01", to: "2023-05-31" }));
    const ours = { actorId: { in: [ids.hr, ids.me] } };
    expect(await tenant.auditLog.count({ where: ours })).toBeGreaterThanOrEqual(3);
    expect(await tenant.auditLog.count({ where: { AND: [ours, askAiAuditExclusion()] } })).toBe(0);
  });
});

describe("the index (D9)", () => {
  it("the migration built AuditLog_action_createdAt_idx on (action, createdAt)", async () => {
    const cols = await tenant.$queryRaw<Array<{ c: string; s: number | bigint }>>`
      SELECT COLUMN_NAME AS c, SEQ_IN_INDEX AS s FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'AuditLog' AND INDEX_NAME = ${INDEX} ORDER BY SEQ_IN_INDEX`;
    expect(cols.map((r) => r.c)).toEqual(["action", "createdAt"]);
  });

  it("EXPLAIN uses it for a 30-day read of the log's actions", async () => {
    const list = HR_ACCESS_LOG_ACTIONS.map((a) => `'${a}'`).join(", ");
    const plan = await tenant.$queryRawUnsafe<Array<{ key: string | null; possible_keys: string | null }>>(
      `EXPLAIN SELECT id FROM AuditLog WHERE action IN (${list}) AND createdAt >= '2026-11-16 00:00:00' AND createdAt < '2026-12-16 00:00:00' ORDER BY createdAt DESC, id DESC LIMIT 201`
    );
    expect(plan[0].possible_keys ?? "").toContain(INDEX);
    expect(plan[0].key).toBe(INDEX);
  });
});

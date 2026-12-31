/**
 * Programme phase 7 against REAL MySQL/MariaDB: the throwaway `<db>_test` tenant database of tests/setup/global-setup.integration.ts.
 * Invented people only. What only a real database can prove: the migration re-runs cleanly; a claim is approved, batched and paid once
 * whatever happens at the same time; two people never overwrite each other on a case; and nobody outside the committee, HR Admin and
 * super admin included, can tell that a private report exists.
 *
 * Each race holds the row the requests queue on, so they really overlap (hr-positions.integration.test.ts).
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Prisma, PrismaClient } from "@prisma/client";
import { HR_DEFAULT_EXPENSE_SETTINGS } from "@timesheet/shared";
import mariadb from "mariadb";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mysqlAdapter, mysqlConnectionConfig } from "../../src/utils/prisma-adapter.js";
import { pdfFile } from "../helpers/hr-resume-files.js";
import { runInTenant } from "../helpers/tenant-context.js";

const module = vi.hoisted(() => ({ on: true }));
vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => {
  const { AppError } = await import("../../src/middleware/error.js");
  const all = () => ({ core: true, documents: true, onboarding: true, offboarding: true, payroll: false, positions: true, hiring: true, helpdesk: module.on, expenses: module.on });
  const status = () => ({ entitled: all(), enabled: all(), documentStorageMb: 10_000 });
  return {
    ...(await importOriginal<object>()),
    isHrmsModuleOn: async () => module.on,
    assertHrmsModuleEnabled: async () => {
      if (!module.on) throw new AppError(403, "Off", { code: "HRMS_MODULE_OFF" });
      return status();
    },
    getHrmsStatus: async () => status(),
    getHrmsStatusCached: async () => status()
  };
});
/** The workspace's storage is counted in the control plane, which these tests do not have. */
vi.mock("../../src/services/storage-quota.service.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  holdWorkspaceStorage: async () => ({ settle: async () => undefined, release: async () => undefined }),
  recordWorkspaceStorage: async () => undefined
}));
vi.mock("../../src/services/virus-scan.service.js", () => ({ assertUploadIsClean: async () => undefined }));
/** The dev box sends REAL email: nothing here may reach a mailer. */
const notices = vi.hoisted(() => [] as Array<{ userId: string; category: string; title: string; body: string; link: string; email?: unknown; metadata?: unknown }>);
vi.mock("../../src/services/notify.service.js", () => ({
  dispatchNotification: async (notice: (typeof notices)[number]) => {
    notices.push(notice);
  },
  dispatchTransactional: async () => ({ ok: true, status: "SENT" }),
  dispatchInAppToMany: async () => undefined
}));
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: async () => ({ ok: true, status: "SENT" }) }));
vi.mock("../../src/services/hr-organisation/ai-features.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  hrSupportAiOn: async () => ({ policyAnswers: false, caseCategory: false, caseReply: false, receiptFill: false })
}));

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const reports = await import("../../src/services/hr-private-cases/reports.service.js");
const committee = await import("../../src/services/hr-private-cases/committee.js");
const upkeep = await import("../../src/services/hr-private-cases/maintenance.js");
const cases = await import("../../src/services/hr-helpdesk/cases.service.js");
const caseViews = await import("../../src/services/hr-helpdesk/case-views.js");
const { getHrCaseNumbers } = await import("../../src/services/hr-helpdesk/case-numbers.js");
const { runHrCaseTick } = await import("../../src/services/hr-helpdesk/case-worker.js");
const claims = await import("../../src/services/hr-expenses/claims.service.js");
const claimViews = await import("../../src/services/hr-expenses/claim-views.js");
const batches = await import("../../src/services/hr-expenses/batches.service.js");
const { getHrExpenseNumbers } = await import("../../src/services/hr-expenses/numbers.js");
const { decideHrApproval } = await import("../../src/services/hr-approval-requests/approval-requests.service.js");
const { buildHrSubjectExport } = await import("../../src/services/hr-export/export.service.js");
const { eraseHrSubjectTx, planHrErase } = await import("../../src/services/hr-retention/anonymiser.js");
const { setHrDocumentsDirForTests } = await import("../../src/services/hr-documents/document-store.js");

const MIGRATION = fileURLToPath(new URL("../../prisma/migrations/20261231100000_hrms_support/migration.sql", import.meta.url));
const ORG = randomUUID();
const RUN = Date.now().toString(36);
const DAY = 86_400_000;
const PEOPLE = ["raiser", "hr", "boss", "one", "two", "three", "subject", "outsider", "manager", "payer"] as const;
type Who = (typeof PEOPLE)[number];
const who = Object.fromEntries(PEOPLE.map((p) => [p, ""])) as Record<Who, string>;
/** `hr` is the HR Admin, `boss` the super admin: every HR key each. */
const HR_KEYS = ["hr:view", "hr:manage", "hr:approve", "hr:sensitive:view", "hr:documents:sensitive", "hr:config", "hr:payroll", "hr:hiring"];
const as = (person: Who) => ({ id: who[person], role: "EMPLOYEE", permissions: person === "hr" || person === "boss" ? HR_KEYS : [], ip: "127.0.0.1" });

let tenant: PrismaClient;
let dir = "";
const run = <T>(fn: () => Promise<T>) => runInTenant(tenant, fn, ORG, "hr-support-integration");
const settled = <T>(p: Promise<T>) =>
  p.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error })
  );
/** The code of a refusal, or null when it was not refused. */
const refusal = async (fn: () => Promise<unknown>) => {
  const outcome = await settled(run(fn));
  return outcome.ok ? null : ((outcome.error as { code?: string }).code ?? String((outcome.error as { statusCode?: number }).statusCode ?? outcome.error));
};

/** Runs `racing` while `lock` holds what they queue on, then lets them go. */
async function race(table: string, id: string, racing: (() => Promise<unknown>)[]) {
  let release!: () => void;
  let markHeld!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const held = new Promise<void>((resolve) => (markHeld = resolve));
  const done = tenant.$transaction(
    async (tx) => {
      await tx.$queryRawUnsafe(`SELECT * FROM \`${table}\` WHERE id = ? FOR UPDATE`, id);
      markHeld();
      await released;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 20_000 }
  );
  await held;
  const outcomes = racing.map((fn) => settled(run(fn)));
  await new Promise((resolve) => setTimeout(resolve, 500));
  release();
  await done;
  return Promise.all(outcomes);
}
type Outcome = { ok: true; value: unknown } | { ok: false; error: unknown };
const won = (outcomes: Outcome[]) => outcomes.filter((o) => o.ok).length;
/** Every loser got one of these codes: never a 500. */
function lostWith(outcomes: Outcome[], ...codes: string[]) {
  for (const o of outcomes) if (!o.ok) expect(o.error).toMatchObject({ code: expect.stringMatching(new RegExp(`^(${[...codes, "HR_REQUEST_BUSY"].join("|")})$`)) });
}
/** Notices go out behind the answer. */
const quiet = () => new Promise((resolve) => setTimeout(resolve, 150));

const PDF = (text: string) => ({ buffer: pdfFile([[text]]), originalName: "note.pdf" });
const TABLES = [
  "hrCaseEvent", "hrCaseFile", "hrCaseSeen", "hrCase", "hrHelpdeskSettings",
  "hrPrivateCaseAccess", "hrPrivateCaseFile", "hrPrivateCaseReader", "hrPrivateCaseEvent", "hrPrivateCase", "hrCommitteeChange", "hrCommitteeMember", "hrPrivateSettings",
  "hrExpenseReceipt", "hrExpenseLine", "hrExpenseBatchClaim", "hrExpenseBatch", "hrExpenseClaim", "hrExpenseSettings", "hrApprovalStep", "hrApprovalRequest", "hrApprovalChain"
] as const;
async function clear() {
  for (const table of TABLES) await (tenant[table] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany({});
}

beforeAll(async () => {
  expect(new URL(process.env.DATABASE_URL ?? "").pathname).toMatch(/_test$/);
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), "hr-support-it-"));
  setHrDocumentsDirForTests(dir);
  await clear();
  for (const person of PEOPLE) {
    const name = { hr: "HR_ADMIN", boss: "SUPER_ADMIN" }[person as string] ?? "EMPLOYEE";
    const role = await tenant.role.findUniqueOrThrow({ where: { name }, select: { id: true } });
    const data = { name: `Support ${person} ${RUN}`, email: `hr-support-${person}-${RUN}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE" as const, roleId: role.id };
    who[person] = (await tenant.user.create({ data, select: { id: true } })).id;
  }
  const steps = [{ approver: "PERSON", personId: who.manager, condition: "ALWAYS", escalateAfterDays: 2 }];
  await tenant.hrApprovalChain.create({ data: { kind: "EXPENSE", steps, fallbackId: who.hr, updatedById: who.hr } });
  await tenant.hrExpenseSettings.create({ data: { id: "default", ...HR_DEFAULT_EXPENSE_SETTINGS, receiptAbove: "500", version: 1, payerIds: [who.payer, who.hr], updatedById: who.hr } });
  for (const person of ["one", "two"] as const) await run(() => committee.addCommitteeMember(as("hr"), { personId: who[person], externalName: "", role: "MEMBER", kinds: ["POSH", "GRIEVANCE"] }));
});
afterAll(async () => {
  setHrDocumentsDirForTests(null);
  if (dir) await fsp.rm(dir, { recursive: true, force: true });
  if (!tenant) return;
  await clear();
  await tenant.hrRetentionCase.deleteMany({ where: { subjectUserId: { in: Object.values(who) } } });
  await tenant.auditLog.deleteMany({ where: { actorId: { in: Object.values(who) } } });
  await tenant.user.deleteMany({ where: { id: { in: Object.values(who) } } });
  await tenant.$disconnect();
});
beforeEach(async () => {
  module.on = true;
  await quiet();
  notices.length = 0;
});

describe("the migration", () => {
  it("runs again, whole, over its own output, and changes nothing", async () => {
    const conn = await mariadb.createConnection({ ...mysqlConnectionConfig(process.env.DATABASE_URL ?? ""), multipleStatements: true });
    try {
      const names = [...fs.readFileSync(MIGRATION, "utf8").matchAll(/CREATE TABLE IF NOT EXISTS `(\w+)`/g)].map((m) => m[1].toLowerCase());
      const shape = async () => {
        const columns = await conn.query(
          "SELECT LOWER(TABLE_NAME) AS t, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND LOWER(TABLE_NAME) IN (?) ORDER BY 1, ORDINAL_POSITION",
          [[...names, "user"]]
        );
        return JSON.stringify([columns, await tenant.hrCodeCounter.findMany({ orderBy: { scope: "asc" } }), await tenant.rolePermission.count(), await tenant.permission.count()]);
      };
      const before = await shape();
      for (const part of ["signInResetByOtherAt", "raisedByIdx", "liveKey", "EXPENSE_BATCH"]) expect(before).toContain(part);
      await conn.query(fs.readFileSync(MIGRATION, "utf8"));
      expect(await shape()).toBe(before);
    } finally {
      await conn.end();
    }
  });
});

/* ---------- Expenses ---------- */

const today = () => new Date(Date.now() - DAY).toISOString().slice(0, 10);
const LINE = () => ({ id: randomUUID(), date: today(), categoryId: "taxi", amount: "120.50", currency: "INR", units: null, note: "", reason: "", billable: false });
const DRAFT = (over: object = {}) => ({ version: 0, title: "Invented trip", projectId: null, lines: [LINE()], rates: [], ...over });
const draft = (person: Who = "raiser", over: object = {}) => run(() => claims.createHrExpense(as(person), DRAFT(over)));
const stepOf = async (claimId: string) => {
  const request = await tenant.hrApprovalRequest.findFirstOrThrow({ where: { kind: "EXPENSE", subjectId: claimId, status: "PENDING" }, select: { id: true } });
  return { requestId: request.id, stepId: (await tenant.hrApprovalStep.findFirstOrThrow({ where: { requestId: request.id, status: "PENDING" }, select: { id: true } })).id };
};
async function sent(person: Who = "raiser", over: object = {}) {
  const { id, version } = await draft(person, over);
  await run(() => claims.submitHrExpense(as(person), id, { version }));
  return id;
}
const decide = (step: { requestId: string; stepId: string }, decision: "APPROVE" | "REJECT") => () => decideHrApproval(as("manager"), step.requestId, { stepId: step.stepId, decision, ...(decision === "REJECT" ? { note: "No" } : {}) });
async function approved(person: Who = "raiser") {
  const id = await sent(person);
  await run(decide(await stepOf(id), "APPROVE"));
  return id;
}
const claimRow = (id: string) => tenant.hrExpenseClaim.findUniqueOrThrow({ where: { id } });

describe("expense claims under a race (D28)", () => {
  it("approve twice, approve against reject, and withdraw against approve: one decision counts", async () => {
    const [a, b, c] = [await sent(), await sent(), await sent()];
    const twice = await race("HrExpenseClaim", a, [decide(await stepOf(a), "APPROVE"), decide(await stepOf(a), "APPROVE")]);
    expect([won(twice), (await claimRow(a)).status]).toEqual([1, "APPROVED"]);
    lostWith(twice, "HR_APPROVAL_CHANGED");
    const both = await race("HrExpenseClaim", b, [decide(await stepOf(b), "APPROVE"), decide(await stepOf(b), "REJECT")]);
    expect(won(both)).toBe(1);
    expect((await claimRow(b)).status).toBe(both[0].ok ? "APPROVED" : "REJECTED");
    const { version } = await claimRow(c);
    const back = await race("HrExpenseClaim", c, [decide(await stepOf(c), "APPROVE"), () => claims.withdrawHrExpense(as("raiser"), c, { version })]);
    expect(won(back)).toBe(1);
    lostWith(back, "HR_APPROVAL_CHANGED", "HR_EXPENSE_CHANGED", "HR_EXPENSE_STATE");
    expect((await claimRow(c)).status).toBe(back[0].ok ? "APPROVED" : "DRAFT");
  });

  it("a claim that is sent back says why in the app, and never in the email", async () => {
    const note = `Which client was the taxi for? ${RUN}`;
    const id = await sent();
    const step = await stepOf(id);
    await quiet();
    notices.length = 0;
    await run(() => decideHrApproval(as("manager"), step.requestId, { stepId: step.stepId, decision: "REJECT", note }));
    await quiet();
    const back = await approved();
    await quiet();
    notices.splice(1);
    await run(async () => claims.returnHrExpense(as("hr"), back, { version: (await claimRow(back)).version, note }));
    await quiet();
    expect(notices.map((n) => [n.userId, n.category, n.link])).toEqual([
      [who.raiser, "hr.approval_decided", `/app/expenses/${id}`],
      [who.raiser, "hr.expense_returned", `/app/expenses/${back}`]
    ]);
    for (const n of notices) {
      expect(n.title).toMatch(/ was sent back$/);
      expect(n.body).toContain(note);
      expect(JSON.stringify(n.email)).not.toContain(note);
    }
  });

  it("nobody edits a claim that is being decided, and an edit against sending never sends what was not seen", async () => {
    const { id, version } = await draft();
    const outcomes = await race("HrExpenseClaim", id, [() => claims.submitHrExpense(as("raiser"), id, { version }), () => claims.saveHrExpense(as("raiser"), id, DRAFT({ version, lines: [{ ...LINE(), amount: "9.00" }] }))]);
    expect(won(outcomes)).toBe(1);
    lostWith(outcomes, "HR_EXPENSE_CHANGED", "HR_EXPENSE_STATE");
    const row = await claimRow(id);
    expect([row.status, row.total?.toFixed(2)]).toEqual(outcomes[0].ok ? ["PENDING", "120.50"] : ["DRAFT", "9.00"]);
    const pending = await sent();
    const now = (await claimRow(pending)).version;
    expect(await refusal(() => claims.saveHrExpense(as("raiser"), pending, DRAFT({ version: now })))).toBe("HR_EXPENSE_STATE");
    expect(await refusal(() => claims.addHrReceipt(as("raiser"), pending, (DRAFT().lines[0]).id, PDF("x")))).not.toBeNull();
    expect((await claimRow(pending)).total?.toFixed(2)).toBe("120.50");
  });

  it("the same claim sent twice opens one request", async () => {
    const { id, version } = await draft();
    const outcomes = await race("HrExpenseClaim", id, [1, 2].map(() => () => claims.submitHrExpense(as("raiser"), id, { version })));
    expect(won(outcomes)).toBe(1);
    lostWith(outcomes, "HR_EXPENSE_CHANGED", "HR_EXPENSE_STATE");
    expect(await tenant.hrApprovalRequest.count({ where: { subjectId: id } })).toBe(1);
  });

  it("a claim is in one batch, and a batch is paid once", async () => {
    const [a, b] = [await approved(), await approved()];
    const make = (ids: string[], person: Who) => () => batches.createHrExpenseBatch(as(person), { claimIds: ids });
    const made = await race("HrExpenseClaim", a, [make([a, b], "payer"), make([b, a], "hr")]);
    expect(won(made)).toBe(1);
    lostWith(made, "HR_EXPENSE_BATCHED");
    const batch = made.find((o) => o.ok)!.value as { id: string; total: string; claims: number };
    expect([batch.total, batch.claims]).toEqual(["241.00", 2]);
    const pay = (reference: string) => () => batches.payHrExpenseBatch(as("payer"), batch.id, { paidOn: today(), reference });
    await quiet();
    notices.length = 0;
    const paid = await race("HrExpenseClaim", a, [pay("ONE"), pay("TWO")]);
    expect(won(paid)).toBe(1);
    lostWith(paid, "HR_EXPENSE_STATE");
    await quiet();
    // One notice for each claim, not two.
    expect(notices.filter((n) => n.category === "hr.expense_paid")).toHaveLength(2);
    expect(await tenant.auditLog.count({ where: { entityId: batch.id, action: "hr.expense_batch_paid" } })).toBe(1);
    expect(await refusal(() => batches.cancelHrExpenseBatch(as("payer"), batch.id))).toBe("HR_EXPENSE_STATE");
    expect(await refusal(make([a], "payer"))).toBe("HR_EXPENSE_STATE");
  });

  it("paying against cancelling: one of them, and a cancelled batch frees its claims", async () => {
    const id = await approved();
    const batch = await run(() => batches.createHrExpenseBatch(as("payer"), { claimIds: [id] }));
    const outcomes = await race("HrExpenseClaim", id, [() => batches.payHrExpenseBatch(as("payer"), batch.id, { paidOn: today(), reference: "" }), () => batches.cancelHrExpenseBatch(as("hr"), batch.id)]);
    expect(won(outcomes)).toBe(1);
    lostWith(outcomes, "HR_EXPENSE_STATE");
    const links = await tenant.hrExpenseBatchClaim.count({ where: { claimId: id, liveKey: { not: null } } });
    expect([(await claimRow(id)).status, links]).toEqual(outcomes[0].ok ? ["PAID", 1] : ["APPROVED", 0]);
  });

  it("sending back against batching: never a batch with a claim that was sent back", async () => {
    const id = await approved();
    const { version } = await claimRow(id);
    const outcomes = await race("HrExpenseClaim", id, [() => batches.createHrExpenseBatch(as("payer"), { claimIds: [id] }), () => claims.returnHrExpense(as("hr"), id, { version, note: "Wrong day" })]);
    expect(won(outcomes)).toBe(1);
    lostWith(outcomes, "HR_EXPENSE_BATCHED", "HR_EXPENSE_CHANGED", "HR_EXPENSE_NOT_FOUND", "HR_EXPENSE_STATE");
    const links = await tenant.hrExpenseBatchClaim.count({ where: { claimId: id, liveKey: { not: null } } });
    expect([(await claimRow(id)).status, links]).toEqual(outcomes[0].ok ? ["APPROVED", 1] : ["REJECTED", 0]);
  });
});

describe("who sees and pays a claim (D26, D27)", () => {
  it("its person, hr:view, whoever is asked, and payers once it is approved; an unknown id answers the same", async () => {
    const id = await sent();
    const open = (person: Who, claim = id) => refusal(() => claimViews.getHrExpense(as(person), claim));
    expect([await open("raiser"), await open("hr"), await open("manager")]).toEqual([null, null, null]);
    expect([await open("outsider"), await open("payer"), await open("hr", "nope")]).toEqual(["HR_EXPENSE_NOT_FOUND", "HR_EXPENSE_NOT_FOUND", "HR_EXPENSE_NOT_FOUND"]);
    await run(decide(await stepOf(id), "APPROVE"));
    expect([await open("payer"), await open("outsider")]).toEqual([null, "HR_EXPENSE_NOT_FOUND"]);
    // Seeing is not changing.
    expect(await refusal(() => claims.withdrawHrExpense(as("hr"), id, { version: 1 }))).toBe("403");
    for (const scope of ["all", "pay"]) expect(await refusal(() => claimViews.listHrExpenses(as("outsider"), { scope }))).toBe("403");
    expect(await refusal(() => getHrExpenseNumbers(as("outsider"), {}))).toBe("403");
  });

  it("who was asked once does not see it again as a draft, or when somebody else is asked the next time", async () => {
    const claim = await draft("raiser", { lines: [LINE()] });
    const { items, version } = await run(() => claims.addHrReceipt(as("raiser"), claim.id, claim.items[0].id, PDF("Invented cab")));
    const [receipt] = items[0].receipts;
    await run(() => claims.submitHrExpense(as("raiser"), claim.id, { version }));
    const asManager = async () => [await refusal(() => claimViews.getHrExpense(as("manager"), claim.id)), await refusal(() => claims.openHrReceipt(as("manager"), claim.id, receipt.id))];
    expect(await asManager()).toEqual([null, null]);
    const NONE = ["HR_EXPENSE_NOT_FOUND", "HR_EXPENSE_NOT_FOUND"];
    await run(async () => claims.withdrawHrExpense(as("raiser"), claim.id, { version: (await claimRow(claim.id)).version }));
    expect(await asManager()).toEqual(NONE);
    const chain = await tenant.hrApprovalChain.findFirstOrThrow({ where: { kind: "EXPENSE" } });
    await tenant.hrApprovalChain.update({ where: { kind: "EXPENSE" }, data: { steps: [{ approver: "PERSON", personId: who.outsider, condition: "ALWAYS", escalateAfterDays: 2 }] } });
    try {
      await run(async () => claims.submitHrExpense(as("raiser"), claim.id, { version: (await claimRow(claim.id)).version }));
    } finally {
      await tenant.hrApprovalChain.update({ where: { kind: "EXPENSE" }, data: { steps: chain.steps as never } });
    }
    expect(await asManager()).toEqual(NONE);
    expect(await refusal(() => claimViews.getHrExpense(as("outsider"), claim.id))).toBeNull();
  });

  it("the claimant learns nothing of the project's budget: not from the path, not from the request", async () => {
    const project = await tenant.project.create({ data: { code: `BUD${RUN}`.slice(0, 20), name: `Budget ${RUN}`, budgetAmount: "9000.00", budgetCurrency: "INR", assignments: { create: { userId: who.raiser } } }, select: { id: true } });
    const chain = await tenant.hrApprovalChain.findFirstOrThrow({ where: { kind: "EXPENSE" } });
    const steps = [{ approver: "PERSON", personId: who.manager, condition: "NOT_IN_BUDGET", escalateAfterDays: 2 }, { approver: "PERSON", personId: who.outsider, condition: "ALWAYS", escalateAfterDays: 2 }];
    await tenant.hrApprovalChain.update({ where: { kind: "EXPENSE" }, data: { steps } });
    try {
      const { id, version } = await draft("raiser", { projectId: project.id, lines: [{ ...LINE(), billable: true }] });
      const outcomes = async () => (await run(() => claims.previewHrExpensePath(as("raiser"), id))).steps.map((s) => s.outcome);
      const within = await outcomes();
      await tenant.project.update({ where: { id: project.id }, data: { budgetAmount: "1.00" } });
      expect(await outcomes()).toEqual(within);
      await run(() => claims.submitHrExpense(as("raiser"), id, { version }));
      // The approver is told, and the request really is over budget.
      expect((await tenant.hrApprovalRequest.findFirstOrThrow({ where: { subjectId: id } })).inBudget).toBe(false);
      expect((await run(() => claimViews.getHrExpense(as("manager"), id))).approval?.inBudget).toBe(false);
      const mine = await run(() => claimViews.getHrExpense(as("raiser"), id));
      expect(mine.approval?.inBudget).toBeNull();
      expect(JSON.stringify(mine)).not.toContain("PROJECT_OVER_BUDGET");
    } finally {
      await tenant.hrApprovalChain.update({ where: { kind: "EXPENSE" }, data: { steps: chain.steps as never } });
      await tenant.project.delete({ where: { id: project.id } });
    }
  });

  it("nobody pays, batches or sends back their own claim", async () => {
    const own = await approved("payer");
    const { version } = await claimRow(own);
    expect(await refusal(() => batches.createHrExpenseBatch(as("payer"), { claimIds: [own] }))).toBe("HR_EXPENSE_OWN_CLAIM");
    expect(await refusal(() => claims.returnHrExpense(as("payer"), own, { version, note: "x" }))).toBe("HR_EXPENSE_OWN_CLAIM");
    const batch = await run(() => batches.createHrExpenseBatch(as("hr"), { claimIds: [own] }));
    expect(await refusal(() => batches.payHrExpenseBatch(as("payer"), batch.id, { paidOn: today(), reference: "" }))).toBe("HR_EXPENSE_OWN_CLAIM");
    module.on = false;
    // The money has left the bank: marking it paid works while the module is off.
    expect(await refusal(() => batches.payHrExpenseBatch(as("hr"), batch.id, { paidOn: today(), reference: "" }))).toBeNull();
  });

  it("a receipt is kept encrypted, opened by those who see the claim with a row on record, and named to nobody else", async () => {
    const claim = await draft("raiser", { lines: [{ ...LINE(), amount: "900.00" }] });
    expect(await refusal(() => claims.submitHrExpense(as("raiser"), claim.id, { version: claim.version }))).toBe("HR_EXPENSE_CHECKS");
    const withReceipt = await run(() => claims.addHrReceipt(as("raiser"), claim.id, claim.items[0].id, PDF("Invented cab")));
    const [receipt] = withReceipt.items[0].receipts;
    const stored = await tenant.hrExpenseReceipt.findUniqueOrThrow({ where: { id: receipt.id } });
    expect((await fsp.readdir(dir, { recursive: true })).length).toBeGreaterThan(0);
    expect(JSON.stringify(stored)).not.toContain("note.pdf");
    expect((await run(() => claims.openHrReceipt(as("hr"), claim.id, receipt.id))).bytes.subarray(0, 5).toString()).toBe("%PDF-");
    expect(await tenant.auditLog.count({ where: { action: "hr.expense_receipt_opened", entityId: claim.id, actorId: who.hr } })).toBe(1);
    expect(await refusal(() => claims.openHrReceipt(as("outsider"), claim.id, receipt.id))).toBe("HR_EXPENSE_NOT_FOUND");
    expect(await refusal(() => claims.submitHrExpense(as("raiser"), claim.id, { version: withReceipt.version }))).toBeNull();
  });
});

/* ---------- HR cases ---------- */

const ASK = (over: object = {}) => ({ categoryId: "general", subject: "Invented question", details: "Invented details", priority: "NORMAL", forPersonId: null, ...over });
const ask = (person: Who = "raiser") => run(() => cases.raiseHrCase(as(person), ASK(), []));
const REPLY = (over: object = {}) => ({ text: "Invented answer", internal: false, waitForEmployee: false, ...over });

describe("HR cases (D6, D11)", () => {
  it("two of the desk at once: one takes it, the other is told; a reply is never lost", async () => {
    const { id } = await ask();
    const { version } = await run(() => caseViews.getHrCase(as("hr"), id));
    const outcomes = await race("HrCase", id, [() => cases.updateHrCase(as("hr"), id, { version, assigneeId: who.hr }), () => cases.updateHrCase(as("boss"), id, { version, assigneeId: who.boss })]);
    expect(won(outcomes)).toBe(1);
    lostWith(outcomes, "HR_CASE_CHANGED");
    expect((await tenant.hrCase.findUniqueOrThrow({ where: { id } })).assigneeId).toBe(outcomes[0].ok ? who.hr : who.boss);
    const replies = await race("HrCase", id, [1, 2, 3].map(() => () => cases.replyHrCase(as("raiser"), id, REPLY(), [])));
    for (const o of replies) if (!o.ok) throw o.error;
    expect(await tenant.hrCaseEvent.count({ where: { caseId: id, kind: "MESSAGE" } })).toBe(3);
  });

  it("the employee answers while the desk resolves: the case never ends resolved over an answer nobody saw", async () => {
    const { id } = await ask();
    const { version } = await run(() => caseViews.getHrCase(as("hr"), id));
    const outcomes = await race("HrCase", id, [() => cases.replyHrCase(as("raiser"), id, REPLY(), []), () => cases.resolveHrCase(as("hr"), id, { version, text: "Done" })]);
    expect(outcomes[0].ok).toBe(true);
    lostWith(outcomes, "HR_CASE_CHANGED");
    const row = await tenant.hrCase.findUniqueOrThrow({ where: { id } });
    const last = await tenant.hrCaseEvent.findFirstOrThrow({ where: { caseId: id, kind: { in: ["MESSAGE", "RESOLVED"] } }, orderBy: { seq: "desc" } });
    expect(row.status === "RESOLVED").toBe(last.kind === "RESOLVED");
  });

  it("its person and its desk see it, hr:view alone and everyone else get the 404 of an unknown case; notes and their files stay with the desk", async () => {
    const { id } = await ask();
    const noted = await run(() => cases.replyHrCase(as("hr"), id, REPLY({ internal: true, text: "Desk only" }), [PDF("Desk only")]));
    const [file] = noted.timeline.flatMap((e) => e.files);
    const mine = await run(() => caseViews.getHrCase(as("raiser"), id));
    expect(JSON.stringify(mine)).not.toMatch(/Desk only|note\.pdf/);
    expect(mine.unread).toBe(false);
    expect(await refusal(() => cases.openHrCaseFile(as("raiser"), id, file.id))).toBe("HR_CASE_NOT_FOUND");
    expect(await refusal(() => cases.openHrCaseFile(as("hr"), id, file.id))).toBeNull();
    expect(await refusal(() => caseViews.getHrCase(as("outsider"), id))).toBe("HR_CASE_NOT_FOUND");
    expect(await refusal(() => caseViews.getHrCase({ ...as("outsider"), permissions: ["hr:view"] }, id))).toBe("HR_CASE_NOT_FOUND");
    expect(await refusal(() => cases.replyHrCase(as("raiser"), id, REPLY({ internal: true }), []))).toBe("403");
    // HR's own case is not theirs to work on.
    const own = await ask("hr");
    expect((await run(() => caseViews.listHrCases(as("hr"), { state: "ALL" }))).items.map((c) => c.id)).not.toContain(own.id);
    expect(await refusal(() => cases.resolveHrCase(as("hr"), own.id, { version: own.version, text: "x" }))).toBe("403");
  });

  it("the worker's steps happen once on two replicas, and resolving and closing go on while the module is off", async () => {
    const { id } = await ask();
    await run(() => cases.replyHrCase(as("hr"), id, REPLY({ waitForEmployee: true }), []));
    module.on = false;
    const tick = (days: number) => Promise.all([1, 2].map(() => run(() => runHrCaseTick(new Date(Date.now() + days * DAY)))));
    await tick(15);
    expect((await tenant.hrCase.findUniqueOrThrow({ where: { id } })).status).toBe("RESOLVED");
    expect(await tenant.hrCaseEvent.count({ where: { caseId: id, kind: "RESOLVED" } })).toBe(1);
    await tick(30);
    expect((await tenant.hrCase.findUniqueOrThrow({ where: { id } })).status).toBe("CLOSED");
    expect(await tenant.hrCaseEvent.count({ where: { caseId: id, kind: "CLOSED" } })).toBe(1);
  });
});

/* ---------- Private reports ---------- */

const SECRET = `zebra${RUN}`;
const REPORT = (over: object = {}) => ({ kind: "POSH", aboutIds: [], aboutText: "", happenedOn: "", details: `It happened: ${SECRET}`, understood: true, ...over });
const report = (over: object = {}, person: Who = "raiser") => run(() => reports.raisePrivateReport(as(person), REPORT(over), [PDF(SECRET)]));
const see = (person: Who, id: string) => refusal(() => reports.getPrivateReport(as(person), id));
const view = (person: Who, id: string) => run(() => reports.getPrivateReport(as(person), id));
const HIDDEN = "HR_PRIVATE_NOT_FOUND";

/** Everything HR, a super admin and a colleague can read that could give a report away. Taken before and after, it has to be the same. */
async function whatOthersSee() {
  const seen: Record<string, unknown> = {};
  for (const person of ["hr", "boss", "outsider", "subject", "manager"] as const) {
    const actor = as(person);
    const isHr = person === "hr" || person === "boss";
    seen[`${person} home`] = await run(() => reports.getPrivateHome(actor));
    seen[`${person} access`] = await run(() => cases.getHrHelpAccess(actor));
    seen[`${person} my cases`] = await run(() => caseViews.listMyHrCases(actor, {}));
    if (!isHr) continue;
    seen[`${person} settings`] = await run(() => committee.getCommitteeSettings(actor));
    seen[`${person} cases`] = await run(() => caseViews.listHrCases(actor, { state: "ALL" }));
    seen[`${person} search`] = await run(() => caseViews.listHrCases(actor, { state: "ALL", q: SECRET }));
    seen[`${person} numbers`] = await run(() => getHrCaseNumbers(actor, {}));
    seen[`${person} export`] = await run(() => buildHrSubjectExport(who.raiser, "hr", actor, new Date("2027-01-01T00:00:00Z")));
  }
  seen.audit = await tenant.auditLog.count();
  seen.counters = await tenant.hrCodeCounter.findMany({ orderBy: { scope: "asc" } });
  seen.raiser = await tenant.user.findUniqueOrThrow({ where: { id: who.raiser } });
  return JSON.parse(JSON.stringify(seen)) as Record<string, unknown>;
}

describe("private reports: nothing leaves the committee (D13 to D16)", () => {
  it("raised, answered, worked on and closed: HR Admin, the super admin and colleagues see exactly what they saw before", async () => {
    const before = await whatOthersSee();
    const sentIn = await report({ aboutIds: [who.subject] });
    const steps: Array<() => Promise<unknown>> = [
      async () => reports.replyPrivateReport(as("raiser"), sentIn.id, { text: SECRET, internal: false }, []),
      async () => reports.replyPrivateReport(as("one"), sentIn.id, { text: SECRET, internal: true }, [PDF(SECRET)]),
      async () => reports.startPrivateReport(as("one"), sentIn.id, { version: (await reports.getPrivateReport(as("one"), sentIn.id)).version }),
      async () => reports.closePrivateReport(as("two"), sentIn.id, { version: (await reports.getPrivateReport(as("two"), sentIn.id)).version, outcome: "UPHELD", message: SECRET })
    ];
    for (const step of steps) await run(step);
    await quiet();
    expect(await whatOthersSee()).toEqual(before);
    for (const person of ["hr", "boss", "outsider", "subject", "manager"] as const) {
      const [real, unknown] = [await settled(run(() => reports.getPrivateReport(as(person), sentIn.id))), await settled(run(() => reports.getPrivateReport(as(person), randomUUID())))];
      expect(real).toEqual(unknown);
      expect(real).toMatchObject({ ok: false, error: { statusCode: 404, code: HIDDEN } });
      for (const act of [
        () => reports.replyPrivateReport(as(person), sentIn.id, { text: "x", internal: false }, []),
        () => reports.closePrivateReport(as(person), sentIn.id, { version: 1, outcome: "UPHELD", message: "x" }),
        () => reports.letIntoPrivateReport(as(person), sentIn.id, { version: 1, memberId: "m" }),
        () => reports.openPrivateFile(as(person), sentIn.id, sentIn.files[0].id)
      ])
        expect(await refusal(act), person).toBe(HIDDEN);
    }
    // The comparison does notice an ordinary case.
    await ask();
    expect(await whatOthersSee()).not.toEqual(before);
  });

  it("every notice is the same generic one that an ordinary case sends, and none goes to the person it is about", async () => {
    await report({ aboutIds: [who.subject] });
    const { id } = await ask();
    await run(() => cases.replyHrCase(as("hr"), id, REPLY(), []));
    await quiet();
    const help = notices.filter((n) => n.category === "hr.help_update");
    expect(new Set(help.map((n) => n.userId))).toEqual(new Set([who.one, who.two, who.raiser]));
    // Apart from the name of whoever gets it, nothing differs.
    expect(new Set(help.map((n) => JSON.stringify([n.category, n.title, n.body, n.link, n.metadata ?? null]))).size).toBe(1);
    expect(JSON.stringify(notices)).not.toContain(SECRET);
  });

  it("the stored rows name nobody, show no text, and do not even say which kind it is", async () => {
    await report({ aboutIds: [who.subject], aboutText: SECRET });
    const conn = await mariadb.createConnection(mysqlConnectionConfig(process.env.DATABASE_URL ?? ""));
    try {
      for (const table of ["HrPrivateCase", "HrPrivateCaseEvent", "HrPrivateCaseReader", "HrPrivateCaseFile", "HrPrivateCaseAccess"]) {
        const text = JSON.stringify(await conn.query(`SELECT * FROM \`${table}\``));
        for (const secret of [SECRET, "POSH", "note.pdf", ...Object.values(who)]) expect(text.includes(secret), `${table}: ${secret}`).toBe(false);
      }
    } finally {
      await conn.end();
    }
  });

  it("the person's own file and HR's say the same fixed sentence, with a report and without", async () => {
    const note = async (person: Who, edition: "self" | "hr", viewer: Who) => {
      const file = await run(() => buildHrSubjectExport(who[person], edition, as(viewer)));
      expect(JSON.stringify(file)).not.toContain(SECRET);
      return JSON.stringify(file.sections.filter((s) => s.key === "privateReports"));
    };
    const [raiser, nobody, hrOfRaiser] = [await note("raiser", "self", "raiser"), await note("outsider", "self", "outsider"), await note("raiser", "hr", "hr")];
    expect([raiser, hrOfRaiser]).toEqual([nobody, nobody]);
    expect(nobody).toContain("never included");
  });

  it("the raiser never learns of notes, dates, openings or whom it is about; a member who is named never gets it", async () => {
    const { id } = await report({ aboutIds: [who.subject] });
    await run(() => reports.replyPrivateReport(as("one"), id, { text: "Committee only", internal: true }, [PDF("x")]));
    const mine = await view("raiser", id);
    expect(mine).toMatchObject({ about: null, dates: null, accessLog: null, outcome: null, mayLetIn: [] });
    expect(JSON.stringify(mine)).not.toContain("Committee only");
    const desk = await view("two", id);
    expect(desk.accessLog?.map((o) => o.by?.id)).toEqual([who.two, who.raiser, who.one]);
    // About a member: the other one alone gets it. About both: nothing is stored.
    const aboutOne = await report({ aboutIds: [who.one] });
    expect([await see("one", aboutOne.id), await see("two", aboutOne.id)]).toEqual([HIDDEN, null]);
    expect((await run(() => reports.getPrivateHome(as("one")))).desk?.map((r) => r.id)).not.toContain(aboutOne.id);
    const count = await tenant.hrPrivateCase.count();
    expect(await refusal(() => reports.raisePrivateReport(as("raiser"), REPORT({ aboutIds: [who.one, who.two] }), []))).toBe("HR_PRIVATE_NO_READER");
    expect(await tenant.hrPrivateCase.count()).toBe(count);
  });

  it("naming a reader later takes it from them at once, also while they write", async () => {
    const { id } = await report();
    const { version } = await view("one", id);
    const outcomes = await race("HrPrivateCase", id, [() => reports.setPrivateAbout(as("one"), id, { version, aboutIds: [who.two], aboutText: "" }), () => reports.replyPrivateReport(as("two"), id, { text: "Late", internal: true }, [])]);
    expect(outcomes[0].ok).toBe(true);
    lostWith(outcomes, HIDDEN);
    expect(await see("two", id)).toBe(HIDDEN);
    expect((await run(() => reports.getPrivateHome(as("two")))).desk?.map((r) => r.id)).not.toContain(id);
  });

  it("a name the sender gave cannot be taken off, and only readers see which those are", async () => {
    const { id } = await report({ aboutIds: [who.subject] });
    const { version, about } = await view("one", id);
    expect(about?.people.map((p) => [p.id, p.givenBySender])).toEqual([[who.subject, true]]);
    expect(await refusal(() => reports.setPrivateAbout(as("one"), id, { version, aboutIds: [], aboutText: "" }))).toBe("HR_PRIVATE_STATE");
    const more = await run(() => reports.setPrivateAbout(as("one"), id, { version, aboutIds: [who.subject, who.outsider], aboutText: "" }));
    expect(more.about?.people.map((p) => [p.id, p.givenBySender])).toEqual([[who.subject, true], [who.outsider, false]]);
    expect(JSON.stringify(await view("raiser", id))).not.toMatch(/givenBySender|namedEver|namedBySender/);
  });

  it("a member who was ever named is never let in, also after their name was taken off", async () => {
    const { id } = await report();
    const memberTwo = (await tenant.hrCommitteeMember.findFirstOrThrow({ where: { liveKey: who.two } })).id;
    const named = await run(async () => reports.setPrivateAbout(as("one"), id, { version: (await reports.getPrivateReport(as("one"), id)).version, aboutIds: [who.two], aboutText: "" }));
    const cleared = await run(() => reports.setPrivateAbout(as("one"), id, { version: named.version, aboutIds: [], aboutText: "" }));
    expect([cleared.about?.people, cleared.mayLetIn, cleared.can.letIn]).toEqual([[], [], false]);
    expect(await refusal(() => reports.letIntoPrivateReport(as("one"), id, { version: cleared.version, memberId: memberTwo }))).toBe("HR_PRIVATE_PERSON_INVALID");
    // Nor when its sender hands it on, nor by a reader row that should not be there.
    await tenant.hrPrivateCaseReader.updateMany({ where: { caseId: id }, data: { endedAt: new Date() } });
    await run(async () => reports.resendPrivateReport(as("raiser"), id, { version: (await reports.getPrivateReport(as("raiser"), id)).version }));
    expect([await see("one", id), await see("two", id)]).toEqual([null, HIDDEN]);
    await tenant.hrPrivateCaseReader.updateMany({ where: { caseId: id }, data: { endedAt: null } });
    expect(await see("two", id)).toBe(HIDDEN);
    expect((await run(() => reports.getPrivateHome(as("two")))).desk?.map((r) => r.id)).not.toContain(id);
  });

  it("two members at once: the second is told that it changed", async () => {
    const { id } = await report();
    const { version } = await view("one", id);
    const outcomes = await race("HrPrivateCase", id, (["one", "two"] as const).map((p) => () => reports.startPrivateReport(as(p), id, { version })));
    expect(won(outcomes)).toBe(1);
    lostWith(outcomes, "HR_PRIVATE_CHANGED");
  });
});

describe("the committee (D17, D18)", () => {
  const memberId = async (person: Who) => (await tenant.hrCommitteeMember.findFirstOrThrow({ where: { liveKey: who[person] } })).id;

  it("HR Admin cannot appoint themselves, or leave fewer than two", async () => {
    expect(await refusal(() => committee.addCommitteeMember(as("hr"), { personId: who.hr, externalName: "", role: "MEMBER", kinds: ["POSH"] }))).toBe("HR_COMMITTEE_SELF");
    expect(await refusal(async () => committee.removeCommitteeMember(as("hr"), await memberId("one")))).toBe("HR_COMMITTEE_TOO_SMALL");
    const outsider = as("outsider");
    expect(await refusal(() => committee.getCommitteeSettings(outsider))).toBe("403");
  });

  it("a new member reads later reports only, one earlier report when let in, and nothing once removed", async () => {
    const earlier = await report();
    await run(() => committee.addCommitteeMember(as("hr"), { personId: who.three, externalName: "", role: "MEMBER", kinds: ["POSH", "GRIEVANCE"] }));
    const later = await report();
    expect([await see("three", earlier.id), await see("three", later.id)]).toEqual([HIDDEN, null]);
    const { version, mayLetIn } = await view("one", earlier.id);
    expect(mayLetIn.map((m) => m.person?.id)).toEqual([who.three]);
    const letIn = await race("HrPrivateCase", earlier.id, [1, 2].map(() => async () => reports.letIntoPrivateReport(as("one"), earlier.id, { version, memberId: mayLetIn[0].id })));
    expect(won(letIn)).toBe(1);
    lostWith(letIn, "HR_PRIVATE_CHANGED");
    expect(await see("three", earlier.id)).toBeNull();
    // The person who raised it is told, and sees who reads it.
    expect((await view("raiser", earlier.id)).readers.map((r) => r.id)).toContain(who.three);
    const outcomes = await race("HrPrivateSettings", "default", [async () => committee.removeCommitteeMember(as("hr"), await memberId("three")), () => reports.raisePrivateReport(as("raiser"), REPORT(), [])]);
    for (const o of outcomes) if (!o.ok) throw o.error;
    expect([await see("three", earlier.id), await see("three", later.id), await see("three", (outcomes[1] as { value: { id: string } }).value.id)]).toEqual([HIDDEN, HIDDEN, HIDDEN]);
    expect((await run(() => reports.getPrivateHome(as("three")))).desk).toBeNull();
  });

  it("two removals at once never leave one member", async () => {
    await run(() => committee.addCommitteeMember(as("hr"), { personId: who.three, externalName: "", role: "MEMBER", kinds: ["POSH", "GRIEVANCE"] }));
    const [two, three] = [await memberId("two"), await memberId("three")];
    const outcomes = await race("HrPrivateSettings", "default", [() => committee.removeCommitteeMember(as("hr"), two), () => committee.removeCommitteeMember(as("boss"), three)]);
    expect(won(outcomes)).toBe(1);
    lostWith(outcomes, "HR_COMMITTEE_TOO_SMALL");
    expect(await tenant.hrCommitteeMember.count({ where: { removedAt: null } })).toBe(2);
    if (outcomes[0].ok) {
      await run(() => committee.addCommitteeMember(as("hr"), { personId: who.two, externalName: "", role: "MEMBER", kinds: ["POSH", "GRIEVANCE"] }));
      await run(() => committee.removeCommitteeMember(as("hr"), three));
    }
  });

  it("a sign-in that somebody else reset opens no report until another member unlocks it, and says the same with and without one", async () => {
    const { id } = await report();
    await tenant.user.updateMany({ where: { id: { in: [who.raiser, who.two, who.outsider] } }, data: { signInResetByOtherAt: new Date() } });
    try {
      for (const person of ["raiser", "two", "outsider"] as const) {
        expect(await see(person, id)).toBe("HR_PRIVATE_LOCKED");
        expect(await see(person, randomUUID())).toBe("HR_PRIVATE_LOCKED");
        expect(await run(() => reports.getPrivateHome(as(person)))).toMatchObject({ locked: true, mine: null, desk: null });
      }
      expect(await refusal(() => reports.unlockPrivatePages(as("hr"), { personId: who.raiser }))).toBe("403");
      expect(await refusal(() => reports.unlockPrivatePages(as("two"), { personId: who.two }))).toBe("403");
      for (const personId of [who.raiser, who.two, who.outsider]) await run(() => reports.unlockPrivatePages(as("one"), { personId }));
      expect([await see("raiser", id), await see("two", id), await see("outsider", id)]).toEqual([null, null, HIDDEN]);
    } finally {
      await tenant.user.updateMany({ where: { id: { in: Object.values(who) } }, data: { signInResetByOtherAt: null } });
    }
  });

  it("a report nobody can read any more: its sender is told once and can hand it on", async () => {
    const { id } = await report();
    await tenant.user.updateMany({ where: { id: { in: [who.one, who.two] } }, data: { status: "INACTIVE" } });
    try {
      await Promise.all([1, 2].map(() => run(() => reports.tellWhoRaisedUnread(id))));
      await quiet();
      expect(notices.filter((n) => n.userId === who.raiser)).toHaveLength(1);
    } finally {
      await tenant.user.updateMany({ where: { id: { in: [who.one, who.two] } }, data: { status: "ACTIVE" } });
    }
    await tenant.hrPrivateCaseReader.updateMany({ where: { caseId: id }, data: { endedAt: new Date() } });
    const { version, can } = await view("raiser", id);
    expect(can.resend).toBe(true);
    await run(() => reports.resendPrivateReport(as("raiser"), id, { version }));
    expect([await see("one", id), await see("two", id)]).toEqual([null, null]);
  });
});

/* ---------- Keeping and erasing ---------- */

describe("keeping and erasing (D21, D32)", () => {
  it("a closed report goes after its last day, whole, with the module off; a reopened one stays", async () => {
    const close = async (id: string) => run(async () => reports.closePrivateReport(as("one"), id, { version: (await reports.getPrivateReport(as("one"), id)).version, outcome: "UPHELD", message: "Closed" }));
    const [gone, back] = [await report(), await report()];
    await close(gone.id);
    await close(back.id);
    await run(async () => reports.reopenPrivateReport(as("raiser"), back.id, { version: (await reports.getPrivateReport(as("raiser"), back.id)).version, text: "Again" }));
    module.on = false;
    const inYears = (years: number) => new Date(Date.now() + years * 366 * DAY);
    await run(() => upkeep.erasePrivateReports(inYears(7)));
    expect(await see("raiser", gone.id)).toBeNull();
    expect((await run(() => upkeep.erasePrivateReports(inYears(9)))).failed).toBe(0);
    const left = await tenant.hrPrivateCase.findUniqueOrThrow({ where: { id: gone.id }, omit: { raisedByEnc: false, raisedByIdx: false, bodyEnc: false } as never });
    expect(left).toMatchObject({ raisedByEnc: null, raisedByIdx: null, bodyEnc: null });
    for (const table of ["hrPrivateCaseEvent", "hrPrivateCaseReader", "hrPrivateCaseAccess"] as const) expect(await (tenant[table] as unknown as { count: (a: object) => Promise<number> }).count({ where: { caseId: gone.id } }), table).toBe(0);
    expect(await tenant.hrPrivateCaseFile.count({ where: { caseId: gone.id, dataKeyEnc: { not: null } } })).toBe(0);
    await run(() => upkeep.sweepShreddedPrivateFiles());
    expect(await tenant.hrPrivateCaseFile.count({ where: { caseId: gone.id, storageKey: { not: null } } })).toBe(0);
    expect([await see("raiser", gone.id), await see("one", gone.id), await see("raiser", back.id)]).toEqual([HIDDEN, HIDDEN, null]);
  });

  it("an open report that nobody can open any more is kept as long as a closed one, and the clock stops when somebody can", async () => {
    const { id } = await report({}, "subject");
    const inYears = (years: number) => new Date(Date.now() + years * 366 * DAY);
    const until = async () => (await tenant.hrPrivateCase.findUniqueOrThrow({ where: { id } })).keepUntil;
    const tend = async () => {
      expect((await run(() => upkeep.tendPrivateReports())).failed).toBe(0);
      return until();
    };
    const left = (person: Who, gone: boolean) => tenant.user.update({ where: { id: who[person] }, data: { status: gone ? "INACTIVE" : "ACTIVE" } });
    try {
      await left("subject", true);
      // The sender has left, but a member still reads it, and could let a newer one in.
      expect(await tend()).toBeNull();
      await tenant.hrPrivateCaseReader.updateMany({ where: { caseId: id }, data: { endedAt: new Date() } });
      expect(await tend()).not.toBeNull();
      // The sender is back: they can hand it to the present committee. The view never shows the worker's mark.
      await left("subject", false);
      expect((await view("subject", id)).keepUntil).toBeNull();
      expect(await tend()).toBeNull();
      await left("subject", true);
      const last = (await tend())!;
      expect(last.getTime()).toBeGreaterThan(Date.now() + 7 * 365 * DAY);
      // Back on the very day: not erased, and the mark goes.
      await left("subject", false);
      await run(() => upkeep.erasePrivateReports(inYears(9)));
      expect(await until()).toBeNull();
      expect(await see("subject", id)).toBeNull();
      await left("subject", true);
      await tend();
      await run(() => upkeep.erasePrivateReports(inYears(7)));
      expect((await tenant.hrPrivateCase.findUniqueOrThrow({ where: { id } })).erasedAt).toBeNull();
      await run(() => upkeep.erasePrivateReports(inYears(9)));
      expect(await tenant.hrPrivateCase.findUniqueOrThrow({ where: { id }, omit: { bodyEnc: false } as never })).toMatchObject({ bodyEnc: null, erasedAt: expect.any(Date) });
    } finally {
      await left("subject", false);
    }
  });

  it("erasing a leaver waits until their claims are paid, then empties their cases and claims, keeps the money, and says nothing of private reports", async () => {
    const own = await ask("outsider");
    const claim = await sent("outsider", { title: "Secret trip" });
    await run(decide(await stepOf(claim), "APPROVE"));
    const kept = await report({}, "outsider");
    await tenant.user.update({ where: { id: who.outsider }, data: { status: "INACTIVE", lastWorkingDate: new Date("2000-01-31") } });
    const { version } = await run(() => caseViews.getHrCase(as("hr"), own.id));
    await run(() => cases.resolveHrCase(as("hr"), own.id, { version, text: "Done" }));
    const subject = { kind: "USER", userId: who.outsider } as const;
    const day = new Date().toISOString().slice(0, 10);
    const { id: caseId, ...caseRow } = await tenant.hrRetentionCase.create({ data: { openKey: `USER:${who.outsider}`, subjectKind: "USER", subjectUserId: who.outsider, exitDay: new Date("2000-01-31"), nextDueOn: new Date("2000-01-31") }, select: { id: true, status: true, holdUntil: true } });
    const plan = async () => (await run(() => planHrErase(tenant as never, subject, day, { caseRow })))!;
    // Approved and not paid, then in a batch that is not paid: the money is still owed, and the receipts say what for.
    expect((await plan()).blockers).toEqual(["OPEN_CLAIM"]);
    const batch = await run(() => batches.createHrExpenseBatch(as("payer"), { claimIds: [claim] }));
    const owed = await plan();
    expect(owed.blockers).toEqual(["OPEN_CLAIM"]);
    await expect(run(() => tenant.$transaction((tx) => eraseHrSubjectTx(tx, subject, owed.previewHash, who.hr, day, { caseId })))).rejects.toMatchObject({ code: "HR_RETENTION_BLOCKED" });
    await run(() => batches.payHrExpenseBatch(as("payer"), batch.id, { paidOn: today(), reference: "" }));
    const planning = await plan();
    expect(planning.blockers).toEqual([]);
    expect(JSON.stringify(planning.plan)).not.toMatch(/private/i);
    const { counts } = await run(() => tenant.$transaction((tx) => eraseHrSubjectTx(tx, subject, planning.previewHash, who.hr, day, { caseId }), { timeout: 20_000 }));
    expect([counts.helpdesk, counts.expenses]).toEqual([1, 1]);
    const row = await claimRow(claim);
    expect([row.title, row.total?.toFixed(2), row.erasedAt !== null]).toEqual(["Erased", "120.50", true]);
    expect(await refusal(() => caseViews.getHrCase(as("hr"), own.id))).toBe("HR_CASE_NOT_FOUND");
    // The committee's report is not touched: it has its own clock.
    expect(await see("one", kept.id)).toBeNull();
  });
});

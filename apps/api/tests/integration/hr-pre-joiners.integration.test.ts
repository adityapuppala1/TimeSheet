/**
 * The pre-joiner records (plan 4b Tasks 3, 5 and 6) against REAL MySQL/MariaDB: the throwaway `<db>_test` tenant database that
 * tests/setup/global-setup.integration.ts drops, creates, migrates and seeds for every run, never a dev tenant's data. Invented
 * people only.
 *
 * What only a real database can prove (Task 3):
 *   - the 4b migration is rerunnable: run again, it leaves one HrPreJoiner table, one HrChecklistRun.preJoinerId column and the
 *     indexes once each;
 *   - D3/D13: an accept and a withdraw sent at once, both past their early read while the pre-joiner row is held, serialise on
 *     the row's FOR UPDATE: exactly one wins, and the other finds the status moved (409 HR_PRE_JOINER_CHANGED) or closed (409
 *     HR_PRE_JOINER_CLOSED). It fails if the FOR UPDATE or the status-under-the-lock check is dropped.
 *
 * What only a real database can prove (Task 5, pre-joiner documents):
 *   - D12/D13: an upload racing a conversion either lands on the pre-joiner and is moved with the rest, or waits on the
 *     pre-joiner row, sees JOINED and is refused (409 HR_PRE_JOINER_CLOSED) with its file removed: no row is ever left on a
 *     joined pre-joiner. Until Task 6's convertHrPreJoiner lands, the conversion is a STAND-IN with the same locks and writes
 *     for this purpose (the pre-joiner FOR UPDATE, moveHrPreJoinerDocumentsTx, JOINED); Task 6 adds the real one;
 *   - a decision on a document a conversion moved while the decision waited is 409 HR_REQUEST_BUSY, and writes nothing.
 *
 * What only a real database can prove (Task 6, conversion, D9, D13, Review Focus 1):
 *   - a double click, or two HR people at once: one account and one JOINED row; the loser, queued on the pre-joiner row, finds
 *     it moved (409 HR_PRE_JOINER_CHANGED, never CLOSED) or is HR_REQUEST_BUSY;
 *   - a convert racing a withdraw: exactly one wins;
 *   - two pre-joiners converted at once with the same work email: the User.email unique key lets one account in, the other is
 *     409 HR_PRE_JOINER_EMAIL_TAKEN (or busy), rolled back whole, its documents still on its pre-joiner;
 *   - a conversion racing a task completion on her run (the run FOR UPDATE on both sides) ends consistent, never a deadlock;
 *   - the upload race above, against the real convertHrPreJoiner.
 *   Conversion's seat check and sync, the invite mail, its link, the workspace index and the assigned notice are mocked (control
 *   plane, real mail, rows written after this file disconnects).
 *
 * The module gate and status are mocked to "onboarding on" (the plan entitlement lives in the control plane), and so are the
 * plan's seats (seatHeadroom reads the control plane). The mailer is mocked: the dev box sends REAL email. Documents go to a
 * temp directory (setHrDocumentsDirForTests); the virus scanner is mocked to pass and the decision notices are recorded.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Prisma, PrismaClient } from "@prisma/client";
import mariadb from "mariadb";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mysqlAdapter, mysqlConnectionConfig } from "../../src/utils/prisma-adapter.js";
import { runInTenant } from "../helpers/tenant-context.js";

const ON = { core: true, documents: true, onboarding: true, offboarding: false, payroll: false };

// Storage phase B: the workspace storage meter lives in the control plane, where this tenant has no
// organization row (storage-quota.integration.test.ts covers the meter); every hold is granted here.
vi.mock("../../src/services/storage-quota.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/storage-quota.service.js")>()),
  holdWorkspaceStorage: vi.fn(async () => ({ settle: async () => undefined, release: async () => undefined })),
  recordWorkspaceStorage: vi.fn(async () => undefined)
}));
vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/hrms-settings.service.js")>();
  const status = () => ({ entitled: ON, enabled: ON, documentStorageMb: 10_000 });
  return { ...real, assertHrmsModuleEnabled: vi.fn(async () => status()), getHrmsStatus: vi.fn(async () => status()) };
});
vi.mock("../../src/services/seats.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/seats.service.js")>()),
  seatHeadroom: vi.fn(async () => ({ limit: 100, used: 10 })),
  // Task 6: conversion's seat check and the seat sync after it read and write the control plane's billing.
  assertSeatAvailable: vi.fn(async () => undefined),
  syncSeatsAfterChange: vi.fn(async () => undefined)
}));
/** Task 6: the invite mail is recorded, never sent; its link is a stand-in; the workspace index is not written. */
const invites = vi.hoisted(() => [] as Array<{ to: string; templateKey: string; sensitive?: boolean }>);
vi.mock("../../src/services/notify.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/notify.service.js")>()),
  dispatchTransactional: vi.fn(async (args: { to: string; templateKey: string; sensitive?: boolean }) => {
    invites.push({ to: args.to, templateKey: args.templateKey, sensitive: args.sensitive });
    return { ok: true, status: "SENT", emailLogId: "integration-log" };
  })
}));
vi.mock("../../src/services/set-password-link.service.js", () => ({
  issueSetPasswordLink: vi.fn(async () => "https://integration.test/reset-password?token=t&welcome=1")
}));
vi.mock("../../src/services/workspace-directory.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/workspace-directory.service.js")>()),
  rememberWorkspaceMembership: vi.fn(async () => undefined)
}));
/** The assigned notice is mocked out: it would write Notification rows after this file disconnected (hr-pre-joiner-convert.test.ts
 *  covers it). */
vi.mock("../../src/services/hr-checklists/checklist-notices.js", () => ({ noticeHrChecklistAssigned: vi.fn(async () => undefined) }));
/** The dev box sends REAL email: nothing here may reach a mailer. */
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn(async () => ({ ok: true, status: "SENT" })) }));
vi.mock("../../src/services/virus-scan.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/virus-scan.service.js")>()),
  assertUploadIsClean: vi.fn(async () => ({ scanned: false, clean: true }))
}));
/** Decision notices are recorded, never sent (a pre-joiner must never get one). */
const sentNotices = vi.hoisted(() => [] as string[]);
vi.mock("../../src/services/hr-documents/document-notices.js", () => ({
  noticeHrDocumentDecided: vi.fn(async (subjectUserId: string) => {
    sentNotices.push(subjectUserId);
  })
}));

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const preJoiners = await import("../../src/services/hr-pre-joiners/pre-joiner.service.js");
const { lockHrPreJoiner } = await import("../../src/services/hr-pre-joiners/pre-joiner-lock.js");
const documents = await import("../../src/services/hr-documents/document.service.js");
const { setHrDocumentsDirForTests } = await import("../../src/services/hr-documents/document-store.js");
const conversion = await import("../../src/services/hr-pre-joiners/pre-joiner-convert.js");
const runs = await import("../../src/services/hr-checklists/run.service.js");
const taskActions = await import("../../src/services/hr-checklists/task.service.js");

const MIGRATION = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../prisma/migrations/20261215120000_hrms_pre_joiners/migration.sql");
const ORG = randomUUID();
const RUN = Date.now().toString(36);

let tenant: PrismaClient;
const ids = { hr: "", hrAdmin: "" };
/** The accounts the conversion stand-ins made (HrPreJoiner.userId is unique: one account per pre-joiner). */
const accounts: string[] = [];
const created: string[] = [];
let storeDir = "";
let typeId = "";
const MARKER = "TS-PLAINTEXT-MARKER";
const pdf = (tag: string) => Buffer.from(`%PDF-1.4\n% ${MARKER} ${tag}\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n`, "latin1");
const run = <T>(fn: () => Promise<T>) => runInTenant(tenant, fn, ORG, "hr-pre-joiners-integration");
const hr = () => ({ id: ids.hr, role: "HR", permissions: ["hr:view", "hr:manage", "hr:documents:sensitive"], ip: "127.0.0.1" });
const hrAdmin = () => ({
  id: ids.hrAdmin,
  role: "HR_ADMIN",
  permissions: ["hr:view", "hr:manage", "hr:approve", "hr:sensitive:view", "hr:documents:sensitive", "hr:config", "hr:payroll"],
  ip: "127.0.0.1"
});

/** Today plus `days`, as a day key: always inside the planned-date window. */
const dayFromNow = (days: number) => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + days)).toISOString().slice(0, 10);
};

async function addUser(key: keyof typeof ids, roleName: string) {
  const role = await tenant.role.findUniqueOrThrow({ where: { name: roleName as never }, select: { id: true } });
  const user = await tenant.user.create({
    data: { name: `Pre-joiners ${key} Test`, email: `hr-pre-joiners-${key}-${RUN}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE", roleId: role.id },
    select: { id: true }
  });
  ids[key] = user.id;
}

/**
 * A transaction that holds its locks until released: `work` runs, then the transaction waits on the returned `release()` before
 * it commits. `held` resolves once `work` is done (its locks are taken).
 */
function holdTransaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>) {
  let release!: () => void;
  let markHeld!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const held = new Promise<void>((resolve) => (markHeld = resolve));
  const done = tenant.$transaction(
    async (tx) => {
      const out = await work(tx);
      markHeld();
      await released;
      return out;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 20_000 }
  );
  return { held, release, done };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const settled = <T>(p: Promise<T>) =>
  p.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error })
  );

beforeAll(async () => {
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  // A guard against ever pointing this file at real data: the integration config derives a "_test" database.
  expect(new URL(process.env.DATABASE_URL ?? "").pathname).toMatch(/_test$/);
  await addUser("hr", "HR");
  await addUser("hrAdmin", "HR_ADMIN");
  storeDir = await fsp.mkdtemp(path.join(os.tmpdir(), "hr-pre-joiners-integration-"));
  setHrDocumentsDirForTests(storeDir);
  typeId = (
    await tenant.hrDocumentType.create({
      data: { name: `Test joiner degree ${RUN}`, category: "EDUCATION", sensitive: false, employeeCanUpload: true, sortOrder: 900 },
      select: { id: true }
    })
  ).id;
});

afterAll(async () => {
  setHrDocumentsDirForTests(null);
  if (storeDir) await fsp.rm(storeDir, { recursive: true, force: true });
  if (tenant) {
    const people = [...Object.values(ids).filter(Boolean), ...accounts];
    const docs = await tenant.hrDocument.findMany({ where: { typeId }, select: { id: true } });
    await tenant.auditLog.deleteMany({ where: { entity: "HrDocument", entityId: { in: docs.map((d) => d.id) } } });
    await tenant.hrDocument.deleteMany({ where: { typeId } });
    if (typeId) await tenant.hrDocumentType.deleteMany({ where: { id: typeId } });
    await tenant.auditLog.deleteMany({ where: { entity: "HrPreJoiner", entityId: { in: created } } });
    await tenant.auditLog.deleteMany({ where: { actorId: { in: people } } });
    await tenant.hrPreJoiner.deleteMany({ where: { id: { in: created } } });
    await tenant.user.deleteMany({ where: { id: { in: people } } });
    await tenant.$disconnect();
  }
});

describe("the 4b migration on real MySQL (Task 3)", () => {
  it("the migration runs twice and leaves one HrPreJoiner table, one preJoinerId column and the two indexes", async () => {
    // global-setup ran it once (prisma migrate deploy); run the same file again, whole, as a rerun would.
    const sql = fs.readFileSync(MIGRATION, "utf8");
    const conn = await mariadb.createConnection({ ...mysqlConnectionConfig(process.env.DATABASE_URL ?? ""), multipleStatements: true });
    try {
      await conn.query(sql);
      const count = async (query: string, params: unknown[]) => Number(((await conn.query(query, params)) as Array<{ n: bigint | number }>)[0].n);
      expect(await count("SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?", ["HrPreJoiner"])).toBe(1);
      expect(
        await count("SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?", ["HrChecklistRun", "preJoinerId"])
      ).toBe(1);
      const indexes = (await conn.query(
        "SELECT DISTINCT TABLE_NAME AS t, INDEX_NAME AS i FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND INDEX_NAME IN (?, ?, ?, ?, ?)",
        ["HrChecklistRun_preJoinerId_idx", "HrDocument_preJoinerId_idx", "HrPreJoiner_userId_key", "HrPreJoiner_status_plannedJoinDate_idx", "HrPreJoiner_personalEmail_idx"]
      )) as Array<{ t: string; i: string }>;
      // Table names in lower case: Windows MySQL/MariaDB stores them so (lower_case_table_names).
      expect(indexes.map((r) => `${r.t.toLowerCase()}.${r.i}`).sort()).toEqual([
        "hrchecklistrun.HrChecklistRun_preJoinerId_idx",
        "hrdocument.HrDocument_preJoinerId_idx",
        "hrprejoiner.HrPreJoiner_personalEmail_idx",
        "hrprejoiner.HrPreJoiner_status_plannedJoinDate_idx",
        "hrprejoiner.HrPreJoiner_userId_key"
      ]);
    } finally {
      await conn.end();
    }
  });
});

describe("status changes on real MySQL (Task 3)", () => {
  it("accept and withdraw at once on real MySQL: exactly one wins, and the other gets 409 HR_PRE_JOINER_CHANGED or HR_PRE_JOINER_CLOSED", async () => {
    const view = await run(() => preJoiners.createHrPreJoiner(hr(), { name: "Race Joiner Test", plannedJoinDate: dayFromNow(10) }));
    created.push(view.id);
    // Deterministic: the pre-joiner row held FOR UPDATE while both requests pass their early read (both see OFFERED) and queue on it.
    const holder = holdTransaction((tx) => run(() => lockHrPreJoiner(tx, view.id, "update")));
    await holder.held;
    const accepting = settled(run(() => preJoiners.acceptHrPreJoiner(hrAdmin(), view.id)));
    const withdrawing = settled(run(() => preJoiners.withdrawHrPreJoiner(hr(), view.id, { reason: "DECLINED_OFFER" })));
    await pause(400);
    holder.release();
    await holder.done;
    const outcomes = [await accepting, await withdrawing];
    expect(outcomes.filter((o) => o.ok)).toHaveLength(1);
    for (const o of outcomes) {
      if (!o.ok) expect(o.error).toMatchObject({ statusCode: 409, code: expect.stringMatching(/^(HR_PRE_JOINER_CHANGED|HR_PRE_JOINER_CLOSED)$/) });
    }
    const row = await tenant.hrPreJoiner.findUniqueOrThrow({ where: { id: view.id }, select: { status: true, acceptedAt: true, withdrawnAt: true } });
    const accepted = outcomes[0].ok;
    expect(row.status).toBe(accepted ? "ACCEPTED" : "WITHDRAWN");
    expect(row.acceptedAt !== null).toBe(accepted);
    expect(row.withdrawnAt !== null).toBe(!accepted);
    // One status audit row, the winner's.
    const audits = await tenant.auditLog.findMany({ where: { entity: "HrPreJoiner", entityId: view.id }, select: { action: true } });
    expect(audits.map((a) => a.action).sort()).toEqual(["hr.pre_joiner_created", accepted ? "hr.pre_joiner_accepted" : "hr.pre_joiner_withdrawn"].sort());

    // And truly at once, without a holder: never both, never a 500.
    const second = await run(() => preJoiners.createHrPreJoiner(hr(), { name: "Race Joiner Two Test", plannedJoinDate: dayFromNow(12) }));
    created.push(second.id);
    const both = await Promise.all([
      settled(run(() => preJoiners.acceptHrPreJoiner(hrAdmin(), second.id))),
      settled(run(() => preJoiners.withdrawHrPreJoiner(hr(), second.id, { reason: "OTHER" })))
    ]);
    for (const o of both) if (!o.ok) expect(o.error).toMatchObject({ statusCode: 409 });
    const final = await tenant.hrPreJoiner.findUniqueOrThrow({ where: { id: second.id }, select: { status: true } });
    expect(["ACCEPTED", "WITHDRAWN"]).toContain(final.status);
  });
});

describe("pre-joiner documents on real MySQL (Task 5)", () => {
  /** An ACCEPTED pre-joiner, created through the service. */
  async function acceptedJoiner(name: string) {
    const view = await run(() => preJoiners.createHrPreJoiner(hr(), { name, plannedJoinDate: dayFromNow(14) }));
    created.push(view.id);
    await run(() => preJoiners.acceptHrPreJoiner(hr(), view.id));
    return view.id;
  }

  /** The conversion STAND-IN (Task 6 replaces it with convertHrPreJoiner): the pre-joiner FOR UPDATE first (D13), the documents
   *  moved without re-encryption, then JOINED. Held until released, so a racing request queues on the pre-joiner row. */
  async function convertStandIn(preJoinerId: string) {
    const role = await tenant.role.findUniqueOrThrow({ where: { name: "EMPLOYEE" as never }, select: { id: true } });
    const account = await tenant.user.create({
      data: { name: "Joined Test", email: `hr-pre-joiners-joined-${accounts.length}-${RUN}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE", roleId: role.id },
      select: { id: true }
    });
    accounts.push(account.id);
    const held = holdTransaction(async (tx) => {
      await run(() => lockHrPreJoiner(tx, preJoinerId, "update"));
      const moved = await run(() => documents.moveHrPreJoinerDocumentsTx(tx, preJoinerId, account.id));
      await tx.hrPreJoiner.update({ where: { id: preJoinerId }, data: { status: "JOINED", userId: account.id, joinedAt: new Date() } });
      return moved;
    });
    return { ...held, userId: account.id };
  }

  const upload = (preJoinerId: string, tag: string) =>
    settled(run(() => documents.uploadHrPreJoinerDocument(hr(), preJoinerId, { buffer: pdf(tag), originalName: "degree.pdf", fields: { typeId } })));
  const filesOnDisk = async () => (fs.existsSync(path.join(storeDir, ORG)) ? (await fsp.readdir(path.join(storeDir, ORG))).sort() : []);

  it("an upload racing a conversion on real MySQL either lands and is moved, or is refused with HR_PRE_JOINER_CLOSED; no row is left on a joined pre-joiner (Review Focus 1)", async () => {
    // 1. The conversion holds the pre-joiner: the upload passes its early read (ACCEPTED), queues on the row, then sees JOINED.
    const first = await acceptedJoiner("Upload Race One Test");
    const before = await filesOnDisk();
    const conversion = await convertStandIn(first);
    await conversion.held;
    const late = upload(first, "late");
    await pause(400);
    conversion.release();
    expect(await conversion.done).toBe(0);
    const refused = await late;
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error).toMatchObject({ statusCode: 409, code: "HR_PRE_JOINER_CLOSED" });
    expect(await tenant.hrDocument.count({ where: { preJoinerId: first } })).toBe(0);
    // D15: the file the refused upload wrote is gone too.
    expect(await filesOnDisk()).toEqual(before);

    // 2. The upload commits first: the conversion moves it with the rest, and the moved file still decrypts (same AAD).
    const second = await acceptedJoiner("Upload Race Two Test");
    const landed = await upload(second, "early");
    expect(landed.ok).toBe(true);
    const conversion2 = await convertStandIn(second);
    await conversion2.held;
    conversion2.release();
    expect(await conversion2.done).toBe(1);
    expect(await tenant.hrDocument.count({ where: { preJoinerId: second } })).toBe(0);
    const docId = landed.ok ? landed.value.id : "";
    expect(await tenant.hrDocument.findUniqueOrThrow({ where: { id: docId }, select: { userId: true, preJoinerId: true } })).toEqual({
      userId: conversion2.userId,
      preJoinerId: null
    });
    const file = await run(() => documents.downloadHrDocument(hrAdmin(), docId));
    expect(file.bytes.toString("latin1")).toContain(`${MARKER} early`);

    // 3. Truly at once, a few rounds: whichever wins, never a 500 and never a row left on a JOINED pre-joiner.
    for (let round = 0; round < 3; round++) {
      const pj = await acceptedJoiner(`Upload Race Round ${round} Test`);
      const racing = await convertStandIn(pj);
      const up = upload(pj, `round-${round}`);
      await racing.held;
      racing.release();
      await racing.done;
      const outcome = await up;
      if (!outcome.ok) expect(outcome.error).toMatchObject({ statusCode: 409, code: expect.stringMatching(/^(HR_PRE_JOINER_CLOSED|HR_REQUEST_BUSY)$/) });
      expect(await tenant.hrDocument.count({ where: { preJoinerId: pj } })).toBe(0);
    }
  });

  it("a decision on a document a conversion moved while the decision waited is 409 HR_REQUEST_BUSY and writes nothing", async () => {
    const pj = await acceptedJoiner("Decide Race Test");
    const landed = await upload(pj, "decide");
    expect(landed.ok).toBe(true);
    const docId = landed.ok ? landed.value.id : "";
    const conversion = await convertStandIn(pj);
    await conversion.held;
    // The checker (not the uploader) passes the early read (a pre-joiner document, ACCEPTED) and queues on the pre-joiner row.
    const deciding = settled(run(() => documents.verifyHrDocument(hrAdmin(), docId)));
    await pause(400);
    conversion.release();
    expect(await conversion.done).toBe(1);
    const outcome = await deciding;
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error).toMatchObject({ statusCode: 409, code: "HR_REQUEST_BUSY" });
    const row = await tenant.hrDocument.findUniqueOrThrow({ where: { id: docId }, select: { status: true, userId: true } });
    expect(row).toEqual({ status: "PENDING", userId: conversion.userId });
    expect(sentNotices).toEqual([]);
    // Trying again takes the right locks: it is the new account's document now, and the checker verifies it.
    const again = await run(() => documents.verifyHrDocument(hrAdmin(), docId));
    expect(again).toMatchObject({ status: "VERIFIED", userId: conversion.userId, preJoinerId: null });
  });

});

describe("conversion on real MySQL (Task 6)", () => {
  /** The accounts conversion made, and the templates this block made, for the cleanup. */
  const templates: string[] = [];

  afterAll(async () => {
    const pre = await tenant.hrPreJoiner.findMany({ where: { id: { in: created } }, select: { userId: true } });
    const users = [...new Set([...accounts, ...pre.map((p) => p.userId).filter((id): id is string => id !== null)])];
    accounts.splice(0, accounts.length, ...users);
    const runRows = await tenant.hrChecklistRun.findMany({ where: { OR: [{ subjectUserId: { in: users } }, { preJoinerId: { in: created } }] }, select: { id: true } });
    const runIds = runRows.map((r) => r.id);
    const taskRows = await tenant.hrChecklistTask.findMany({ where: { runId: { in: runIds } }, select: { id: true } });
    await tenant.auditLog.deleteMany({ where: { entityId: { in: [...runIds, ...taskRows.map((t) => t.id), ...users] } } });
    await tenant.hrChecklistTask.deleteMany({ where: { runId: { in: runIds } } });
    await tenant.hrChecklistRun.deleteMany({ where: { id: { in: runIds } } });
    await tenant.hrChecklistTemplateTask.deleteMany({ where: { templateId: { in: templates } } });
    await tenant.hrChecklistTemplate.deleteMany({ where: { id: { in: templates } } });
    await tenant.employeeProfile.deleteMany({ where: { userId: { in: users } } });
    await tenant.notification.deleteMany({ where: { userId: { in: users } } });
  });

  let seq = 0;
  /** An ACCEPTED pre-joiner, created through the service, with a personal email (moved to the profile at conversion). */
  async function acceptedJoiner(name: string) {
    seq += 1;
    const view = await run(() =>
      preJoiners.createHrPreJoiner(hr(), { name, plannedJoinDate: dayFromNow(14), personalEmail: `conv-personal-${seq}-${RUN}@example.com` })
    );
    created.push(view.id);
    await run(() => preJoiners.acceptHrPreJoiner(hr(), view.id));
    return view.id;
  }
  const workEmail = (tag: string) => `conv-${tag}-${RUN}@integration.test`;
  const body = (tag: string) => ({ workEmail: workEmail(tag), employeeCode: `IT-${RUN}-${tag}`, joinDate: dayFromNow(2) });
  const convert = (preJoinerId: string, tag: string, who = hr()) => settled(run(() => conversion.convertHrPreJoiner(who, preJoinerId, body(tag))));
  const upload = (preJoinerId: string, tag: string) =>
    settled(run(() => documents.uploadHrPreJoinerDocument(hr(), preJoinerId, { buffer: pdf(tag), originalName: "degree.pdf", fields: { typeId } })));
  const accountsWith = (email: string) => tenant.user.findMany({ where: { email }, select: { id: true } });
  const keep = (userId: string | undefined) => {
    if (userId) accounts.push(userId);
  };

  it("two conversions of Asha at once give one account and one JOINED row; the loser gets 409 HR_PRE_JOINER_CHANGED or HR_REQUEST_BUSY (Review Focus 1)", async () => {
    const asha = await acceptedJoiner("Convert Twice Test");
    const doc = await upload(asha, "twice");
    expect(doc.ok).toBe(true);
    // Deterministic: the pre-joiner row held while both pass their early read (both see ACCEPTED, the email free) and queue on it.
    const holder = holdTransaction((tx) => run(() => lockHrPreJoiner(tx, asha, "update")));
    await holder.held;
    const first = convert(asha, "twice");
    const second = convert(asha, "twice", hrAdmin());
    await pause(400);
    holder.release();
    await holder.done;
    const outcomes = [await first, await second];
    for (const o of outcomes) if (o.ok) keep(o.value.userId);
    const won = outcomes.filter((o) => o.ok);
    expect(won).toHaveLength(1);
    for (const o of outcomes) {
      // Never CLOSED: the loser read ACCEPTED, and the status moved under it.
      if (!o.ok) expect(o.error).toMatchObject({ statusCode: 409, code: expect.stringMatching(/^(HR_PRE_JOINER_CHANGED|HR_REQUEST_BUSY)$/) });
    }
    const userId = won[0].ok ? won[0].value.userId : "";
    expect(await accountsWith(workEmail("twice"))).toEqual([{ id: userId }]);
    const row = await tenant.hrPreJoiner.findUniqueOrThrow({ where: { id: asha }, select: { status: true, userId: true, personalEmail: true, phone: true } });
    expect(row).toEqual({ status: "JOINED", userId, personalEmail: null, phone: null });
    // Documents moved once, to the one account; one joining checklist.
    expect(await tenant.hrDocument.findMany({ where: { OR: [{ preJoinerId: asha }, { userId }] }, select: { userId: true, preJoinerId: true } })).toEqual([{ userId, preJoinerId: null }]);
    expect(await tenant.hrChecklistRun.count({ where: { preJoinerId: asha } })).toBe(0);
    expect(await tenant.hrChecklistRun.count({ where: { subjectUserId: userId, kind: "ONBOARDING" } })).toBeLessThanOrEqual(1);
    expect(await tenant.auditLog.count({ where: { action: "hr.pre_joiner_converted", entityId: asha } })).toBe(1);
    expect(await tenant.employeeProfile.findUnique({ where: { userId }, select: { personalEmail: true } })).toEqual({ personalEmail: expect.stringContaining("conv-personal-") });

    // And truly at once, without a holder: one account, never a 500.
    const ravi = await acceptedJoiner("Convert Twice Two Test");
    const both = await Promise.all([convert(ravi, "twice-2"), convert(ravi, "twice-2", hrAdmin())]);
    for (const o of both) if (o.ok) keep(o.value.userId);
    expect(both.filter((o) => o.ok)).toHaveLength(1);
    for (const o of both) if (!o.ok) expect(o.error).toMatchObject({ statusCode: 409, code: expect.stringMatching(/^(HR_PRE_JOINER_CHANGED|HR_REQUEST_BUSY)$/) });
    expect(await accountsWith(workEmail("twice-2"))).toHaveLength(1);
  });

  it("a convert racing a withdraw: exactly one wins, and the other answers 409", async () => {
    const asha = await acceptedJoiner("Convert Withdraw Test");
    const holder = holdTransaction((tx) => run(() => lockHrPreJoiner(tx, asha, "update")));
    await holder.held;
    const converting = convert(asha, "withdraw");
    const withdrawing = settled(run(() => preJoiners.withdrawHrPreJoiner(hrAdmin(), asha, { reason: "DECLINED_OFFER" })));
    await pause(400);
    holder.release();
    await holder.done;
    const [c, w] = [await converting, await withdrawing];
    if (c.ok) keep(c.value.userId);
    expect([c, w].filter((o) => o.ok)).toHaveLength(1);
    for (const o of [c, w]) {
      if (!o.ok) expect(o.error).toMatchObject({ statusCode: 409, code: expect.stringMatching(/^(HR_PRE_JOINER_CHANGED|HR_PRE_JOINER_CLOSED|HR_REQUEST_BUSY)$/) });
    }
    const row = await tenant.hrPreJoiner.findUniqueOrThrow({ where: { id: asha }, select: { status: true, userId: true } });
    expect(row.status).toBe(c.ok ? "JOINED" : "WITHDRAWN");
    expect(await accountsWith(workEmail("withdraw"))).toHaveLength(c.ok ? 1 : 0);
    if (!c.ok) expect(row.userId).toBeNull();

    // Truly at once, a few rounds: never both, never a 500.
    for (let round = 0; round < 3; round++) {
      const pj = await acceptedJoiner(`Convert Withdraw Round ${round} Test`);
      const results = await Promise.all([
        convert(pj, `withdraw-${round}`),
        settled(run(() => preJoiners.withdrawHrPreJoiner(hrAdmin(), pj, { reason: "OTHER" })))
      ]);
      if (results[0].ok) keep(results[0].value.userId);
      expect(results.filter((o) => o.ok)).toHaveLength(1);
      for (const o of results) if (!o.ok) expect(o.error).toMatchObject({ statusCode: 409 });
    }
  });

  it("two pre-joiners converted at once with the same work email: one account; the other gets 409 HR_PRE_JOINER_EMAIL_TAKEN or HR_REQUEST_BUSY and keeps its documents", async () => {
    for (let round = 0; round < 3; round++) {
      const one = await acceptedJoiner(`Same Email One ${round} Test`);
      const two = await acceptedJoiner(`Same Email Two ${round} Test`);
      expect((await upload(one, `same-one-${round}`)).ok).toBe(true);
      expect((await upload(two, `same-two-${round}`)).ok).toBe(true);
      const shared = body(`same-${round}`);
      const results = await Promise.all(
        [one, two].map((pj, i) => settled(run(() => conversion.convertHrPreJoiner(i === 0 ? hr() : hrAdmin(), pj, { ...shared, employeeCode: `${shared.employeeCode}-${i}` }))))
      );
      for (const o of results) if (o.ok) keep(o.value.userId);
      expect(results.filter((o) => o.ok)).toHaveLength(1);
      expect(await accountsWith(shared.workEmail)).toHaveLength(1);
      const loserIndex = results.findIndex((o) => !o.ok);
      const loser = results[loserIndex];
      if (!loser.ok) {
        expect(loser.error).toMatchObject({ statusCode: 409, code: expect.stringMatching(/^(HR_PRE_JOINER_EMAIL_TAKEN|HR_REQUEST_BUSY)$/) });
        expect(String((loser.error as Error).message)).not.toContain(shared.workEmail);
      }
      // The loser was rolled back whole: still ACCEPTED, its document still its own, no run moved.
      const loserId = [one, two][loserIndex];
      expect(await tenant.hrPreJoiner.findUniqueOrThrow({ where: { id: loserId }, select: { status: true, userId: true } })).toEqual({ status: "ACCEPTED", userId: null });
      expect(await tenant.hrDocument.count({ where: { preJoinerId: loserId, userId: null } })).toBe(1);
      expect(await tenant.hrChecklistRun.count({ where: { preJoinerId: loserId, status: { not: "CANCELLED" } } })).toBe(0);
    }
  });

  it("a conversion racing a task completion on her run ends consistent with no deadlock", async () => {
    const template = await tenant.hrChecklistTemplate.create({ data: { kind: "ONBOARDING", name: `Test convert race ${RUN}`, createdById: ids.hr }, select: { id: true } });
    templates.push(template.id);
    await tenant.hrChecklistTemplateTask.createMany({
      data: [
        { id: randomUUID(), templateId: template.id, title: "Test HR step", ownerRole: "HR", offsetDays: -1, required: true, sortOrder: 1 },
        { id: randomUUID(), templateId: template.id, title: "Test second HR step", ownerRole: "HR", offsetDays: 1, required: true, sortOrder: 2 },
        { id: randomUUID(), templateId: template.id, title: "Test joiner step", ownerRole: "EMPLOYEE", offsetDays: 2, required: true, sortOrder: 3 }
      ]
    });
    const dayKey = (d: Date) => d.toISOString().slice(0, 10);

    // Deterministic: HR's Done mid-flight (the run FOR UPDATE, the task DONE, not committed) while the conversion arrives. The
    // conversion holds the pre-joiner, inserts the account, moves the documents, then waits for the run row; then re-dates only the
    // open tasks and gives her the EMPLOYEE one.
    const asha = await acceptedJoiner("Convert Task Race Test");
    const started = await run(() => runs.startHrChecklistRun(hr(), { templateId: template.id, preJoinerId: asha }));
    const taskRows = await tenant.hrChecklistTask.findMany({ where: { runId: started.id }, orderBy: { sortOrder: "asc" }, select: { id: true, dueDate: true } });
    const holder = holdTransaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM \`HrChecklistRun\` WHERE id = ${started.id} FOR UPDATE`;
      await tx.hrChecklistTask.update({ where: { id: taskRows[0].id }, data: { status: "DONE", doneById: ids.hrAdmin, doneAt: new Date() }, select: { id: true } });
    });
    await holder.held;
    const converting = convert(asha, "task-race");
    await pause(400);
    holder.release();
    await holder.done;
    const outcome = await converting;
    if (outcome.ok) keep(outcome.value.userId);
    expect(outcome.ok).toBe(true);
    const userId = outcome.ok ? outcome.value.userId : "";
    expect(outcome.ok && outcome.value.checklistRunId).toBe(started.id);
    const after = await tenant.hrChecklistTask.findMany({ where: { runId: started.id }, orderBy: { sortOrder: "asc" }, select: { status: true, dueDate: true, assigneeId: true } });
    // The task done meanwhile keeps its date; the open ones follow the actual join date; the EMPLOYEE one is hers.
    expect(after[0]).toMatchObject({ status: "DONE" });
    expect(dayKey(after[0].dueDate)).toBe(dayKey(taskRows[0].dueDate));
    const join = new Date(`${dayFromNow(2)}T00:00:00Z`);
    expect(dayKey(after[1].dueDate)).toBe(dayKey(new Date(join.getTime() + 86_400_000)));
    expect(after[2]).toMatchObject({ status: "TODO", assigneeId: userId });
    expect(await tenant.hrChecklistRun.findUniqueOrThrow({ where: { id: started.id }, select: { subjectUserId: true, preJoinerId: true } })).toEqual({
      subjectUserId: userId,
      preJoinerId: null
    });

    // Truly at once, a few rounds: each side succeeds or is 409 HR_REQUEST_BUSY, never a deadlock or a 500.
    for (let round = 0; round < 3; round++) {
      const pj = await acceptedJoiner(`Convert Task Round ${round} Test`);
      const run2 = await run(() => runs.startHrChecklistRun(hr(), { templateId: template.id, preJoinerId: pj }));
      const first = await tenant.hrChecklistTask.findFirstOrThrow({ where: { runId: run2.id }, orderBy: { sortOrder: "asc" }, select: { id: true } });
      const results = await Promise.all([convert(pj, `task-${round}`), settled(run(() => taskActions.completeHrChecklistTask(hrAdmin(), first.id, {})))]);
      if (results[0].ok) keep(results[0].value.userId);
      for (const r of results) if (!r.ok) expect(r.error).toMatchObject({ statusCode: 409, code: "HR_REQUEST_BUSY" });
      const pre = await tenant.hrPreJoiner.findUniqueOrThrow({ where: { id: pj }, select: { status: true, userId: true } });
      const stored = await tenant.hrChecklistRun.findUniqueOrThrow({ where: { id: run2.id }, select: { subjectUserId: true, preJoinerId: true } });
      // Consistent either way: joined with the run moved, or still accepted with the run hers.
      if (pre.status === "JOINED") expect(stored).toEqual({ subjectUserId: pre.userId, preJoinerId: null });
      else expect(stored).toEqual({ subjectUserId: null, preJoinerId: pj });
    }
  });

  it("an upload racing the real conversion either lands and is moved, or is refused with HR_PRE_JOINER_CLOSED; no row is left on a joined pre-joiner (Review Focus 1, Task 5's case)", async () => {
    // Deterministic: the pre-joiner held; the conversion queues on it first, then the upload. The conversion goes first, so the
    // upload finds JOINED and is refused, its file removed. (Were the upload to win, the conversion would move it.)
    const asha = await acceptedJoiner("Convert Upload Race Test");
    const holder = holdTransaction((tx) => run(() => lockHrPreJoiner(tx, asha, "update")));
    await holder.held;
    const converting = convert(asha, "upload-race");
    await pause(300);
    const uploading = upload(asha, "upload-race");
    await pause(300);
    holder.release();
    await holder.done;
    const [c, u] = [await converting, await uploading];
    if (c.ok) keep(c.value.userId);
    expect(c.ok).toBe(true);
    const userId = c.ok ? c.value.userId : "";
    if (u.ok) {
      expect(await tenant.hrDocument.findUniqueOrThrow({ where: { id: u.value.id }, select: { userId: true, preJoinerId: true } })).toEqual({ userId, preJoinerId: null });
    } else {
      expect(u.error).toMatchObject({ statusCode: 409, code: expect.stringMatching(/^(HR_PRE_JOINER_CLOSED|HR_REQUEST_BUSY)$/) });
    }
    expect(await tenant.hrDocument.count({ where: { preJoinerId: asha } })).toBe(0);

    // Truly at once, a few rounds: whichever wins, never a 500 and never a row left on a JOINED pre-joiner.
    for (let round = 0; round < 3; round++) {
      const pj = await acceptedJoiner(`Convert Upload Round ${round} Test`);
      const [cr, ur] = await Promise.all([convert(pj, `upload-${round}`), upload(pj, `upload-round-${round}`)]);
      if (cr.ok) keep(cr.value.userId);
      expect(cr.ok).toBe(true);
      if (!ur.ok) expect(ur.error).toMatchObject({ statusCode: 409, code: expect.stringMatching(/^(HR_PRE_JOINER_CLOSED|HR_REQUEST_BUSY)$/) });
      expect(await tenant.hrDocument.count({ where: { preJoinerId: pj } })).toBe(0);
      if (ur.ok && cr.ok) expect((await tenant.hrDocument.findUniqueOrThrow({ where: { id: ur.value.id }, select: { userId: true } })).userId).toBe(cr.value.userId);
    }
    // The invite went to the work address only, marked sensitive.
    expect(invites.length).toBeGreaterThan(0);
    for (const m of invites) expect(m).toMatchObject({ templateKey: "user.invite", sensitive: true, to: expect.stringMatching(/^conv-.*@integration\.test$/) });
  });
});

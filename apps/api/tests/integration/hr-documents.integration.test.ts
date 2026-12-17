/**
 * The HR document service against REAL MySQL/MariaDB (plan 3a Task 5): the throwaway `<db>_test`
 * tenant database that tests/setup/global-setup.integration.ts drops, creates, migrates and seeds for
 * every run, never a dev tenant's data. Files go to a temp directory (setHrDocumentsDirForTests).
 * Invented people, types and files only: a minimal `%PDF-1.4` body carrying TS-PLAINTEXT-MARKER.
 *
 * What only a real database (and a real disk) can prove:
 *   - ciphertext at rest: the file starts with HR_FILE_MAGIC and does not contain the marker;
 *   - the tenant client built the way production builds it (omit: TENANT_CLIENT_OMIT) never returns
 *     dataKeyEnc, sha256 or storageKey unless a select names them;
 *   - the AAD binds the file and its wrapped key to the document id: the same file and key under
 *     another id do not decrypt;
 *   - D5 + the upload's lock order: a protection-lowering type edit cannot slip past an upload. The
 *     interleaving is STAGED, not left to Promise ordering: the upload is held inside its transaction
 *     (type share-locked, row inserted, not committed), the edit is started and observed waiting on
 *     the row lock, then the upload commits and the edit must refuse (409 HR_DOCUMENT_TYPE_IN_USE).
 *     And the other order: an edit that raises protection holds its X lock, the upload waits for it,
 *     reads the type as edited and is refused (carry-over A), its file removed.
 *   - D14 under concurrency: two identical uploads for the same person and type. Type share locks do
 *     not block each other and (userId, typeId, sha256) is not a unique index, so the upload X-locks
 *     the subject's User row after the type and re-runs the duplicate check under it. Staged the same
 *     way: the first upload is held after its locks and insert, the second is observed waiting on the
 *     User row, the first commits, and the second must be 409 HR_DOCUMENT_DUPLICATE, its file removed.
 *   - D9 under concurrency (Task 6): two decisions, or a decision and a delete, on the same document.
 *     Staged the same way: the first is held inside its transaction (type share-locked, the subject's
 *     and its actor's User rows X-locked, the conditional update made, not committed), the second is
 *     observed waiting on the User rows, the first commits, and the second must lose cleanly: 409
 *     HR_DOCUMENT_DECIDED for a decision, 403 for the owner's delete of a document just verified.
 *   - D10 end to end (Task 7): a DOCUMENT_PURGE request through the real maker-checker engine, its
 *     approval shredding the row (dataKeyEnc and sha256 NULL), the sweep unlinking the file, and the
 *     audit clause that hides the engine's purge-request rows (a JSON path on metadata.kind) running as
 *     real SQL: it drops exactly those rows and keeps every other one.
 *   - 3b D9 (Task 3): the expiry sweep claims a reminder stage with a conditional UPDATE on
 *     expiryRemindedDays, so two sweeps started at once (two replicas) remind a document once.
 *
 * The decided notice and the engine's notices are mocked (their own unit tests cover them): real ones
 * would send real email.
 *
 * The module gate and status are mocked to "documents on" (the plan entitlement lives in the control
 * plane and has its own tests); the virus scanner is mocked to pass (no clamd here).
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mysqlAdapter } from "../../src/utils/prisma-adapter.js";
import { runInTenant } from "../helpers/tenant-context.js";

const ON = { core: true, documents: true, onboarding: false, offboarding: false, payroll: false };

/** The plan's HR document storage (3b D12): roomy by default; the quota-edge test lowers it. */
const STORAGE_MB = 10_000;
const storage = vi.hoisted(() => ({ mb: 10_000 }));

// Storage phase B: the workspace storage meter lives in the control plane, where this tenant has no
// organization row (storage-quota.integration.test.ts covers the meter); every hold is granted here.
vi.mock("../../src/services/storage-quota.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/storage-quota.service.js")>()),
  holdWorkspaceStorage: vi.fn(async () => ({ settle: async () => undefined, release: async () => undefined })),
  recordWorkspaceStorage: vi.fn(async () => undefined)
}));
vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/hrms-settings.service.js")>();
  const status = () => ({ entitled: ON, enabled: ON, documentStorageMb: storage.mb });
  return { ...real, assertHrmsModuleEnabled: vi.fn(async () => status()), getHrmsStatus: vi.fn(async () => status()) };
});

vi.mock("../../src/services/virus-scan.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/virus-scan.service.js")>();
  return { ...real, assertUploadIsClean: vi.fn(async () => ({ scanned: false, clean: true })) };
});

/** Test seam for the staged races: when armed, the next audit insert of the armed action (made INSIDE its
 *  transaction, after its locks and writes) waits until released. Every other audit goes straight through. */
const auditHold = vi.hoisted(() => ({ armed: null as null | { action: string; reached: () => void; release: Promise<void> } }));

vi.mock("../../src/services/audit.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/audit.service.js")>();
  return {
    ...real,
    auditTx: async (...args: Parameters<typeof real.auditTx>) => {
      const hold = auditHold.armed;
      if (hold && args[2] === hold.action) {
        auditHold.armed = null;
        hold.reached();
        await hold.release;
      }
      return real.auditTx(...args);
    }
  };
});

const sentNotices = vi.hoisted(() => [] as Array<[string, string, string]>);
vi.mock("../../src/services/hr-documents/document-notices.js", () => ({
  noticeHrDocumentDecided: vi.fn(async (subjectUserId: string, documentId: string, outcome: string) => {
    sentNotices.push([subjectUserId, documentId, outcome]);
  })
}));

/** 3b Task 3: the expiry sweep's notices are recorded, never sent (the dev box sends REAL email). */
const expiryNotices = vi.hoisted(() => [] as Array<{ userId: string; category: string }>);
vi.mock("../../src/services/notify.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/notify.service.js")>();
  return {
    ...real,
    dispatchNotification: vi.fn(async (n: { userId: string; category: string }) => {
      expiryNotices.push({ userId: n.userId, category: n.category });
    })
  };
});
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn(async () => ({ ok: true, status: "SENT" })) }));

/** The maker-checker engine's notices (Task 7's purge goes through the engine). */
vi.mock("../../src/services/hr-change/notices.js", () => ({
  noticeChangeRequested: vi.fn(async () => undefined),
  noticeChangeDecided: vi.fn(async () => undefined),
  noticeSubject: vi.fn(async () => undefined)
}));

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const svc = await import("../../src/services/hr-documents/document.service.js");
const quota = await import("../../src/services/hr-documents/document-quota.js");
const types = await import("../../src/services/hr-documents/document-type.service.js");
const { setHrDocumentsDirForTests } = await import("../../src/services/hr-documents/document-store.js");
const { HR_FILE_MAGIC } = await import("../../src/utils/hr-crypto.js");
// Registers DOCUMENT_PURGE at load, as handlers/index.ts does in the app.
const purge = await import("../../src/services/hr-documents/document-purge.handler.js");
const engine = await import("../../src/services/hr-change/hr-change.service.js");
const { askAiAuditExclusion, hrAuditWhere } = await import("../../src/utils/hr-audit-visibility.js");
const expiry = await import("../../src/services/hr-documents/document-expiry.js");
const { todayKeyFor } = await import("../../src/services/attendance-day-status.js");
const { serverTimezone } = await import("../../src/config/env.js");

const ORG = randomUUID();
const RUN = Date.now().toString(36);
const MARKER = "TS-PLAINTEXT-MARKER";
const ORIGINAL_NAME = "PAN_ABCDE1234F.pdf";

let tenant: PrismaClient;
let storeDir: string;
/** entityIds of the audit rows the purge test writes itself (the "other rows" the purge clause must keep). */
const syntheticAuditIds: string[] = [];
const ids = { owner: "", hr: "", hrNoSens: "", admin: "" };
const typeIds = { pan: "", lowerRace: "", raiseRace: "", dupRace: "", decideRace: "", expiry: "", quotaEdge: "" };
const run = <T>(fn: () => Promise<T>) => runInTenant(tenant, fn, ORG, "hr-documents-integration");
const employee = (id: string) => ({ id, role: "EMPLOYEE", permissions: [] as string[], ip: "127.0.0.1" });
const hrNoSens = (id: string) => ({ id, role: "HR", permissions: ["hr:view", "hr:manage"], ip: "127.0.0.1" });
const hrFull = (id: string) => ({ id, role: "HR", permissions: ["hr:view", "hr:manage", "hr:payroll", "hr:documents:sensitive"], ip: "127.0.0.1" });
const hrAdmin = (id: string) => ({
  id,
  role: "HR_ADMIN",
  permissions: ["hr:view", "hr:manage", "hr:approve", "hr:sensitive:view", "hr:documents:sensitive", "hr:config", "hr:payroll"],
  ip: "127.0.0.1"
});

const pdf = (tag: string) => Buffer.from(`%PDF-1.4\n% ${MARKER} ${tag}\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n`, "latin1");

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

/** Holds the next transaction that audits `action` INSIDE itself, after its locks and writes, until `release`. */
function holdAudit(action: string) {
  const reached = deferred();
  const release = deferred();
  auditHold.armed = { action, reached: reached.resolve, release: release.promise };
  return { reached: reached.promise, release: release.resolve };
}

/**
 * Waits until some transaction ON THIS TEST DATABASE is blocked on a row lock while running a statement
 * LIKE `statement` (as hr-profile.integration.test.ts does). The statement is matched, not just the
 * state, because InnoDB serves INNODB_TRX from a cache refreshed at most every ~0.1 s: a bare
 * "any LOCK WAIT" poll can be answered by the PREVIOUS test's wait, release the hold too early and
 * let the race resolve in the wrong order by luck.
 */
async function untilLockWait(statement: string): Promise<void> {
  // A wait of the PREVIOUS test on the same statement may still sit in the ~0.1 s cache: let it age out.
  await new Promise((r) => setTimeout(r, 300));
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const rows = await tenant.$queryRaw<Array<{ n: bigint | number }>>`
      SELECT COUNT(*) AS n FROM information_schema.INNODB_TRX t
      JOIN information_schema.PROCESSLIST p ON p.ID = t.trx_mysql_thread_id
      WHERE t.trx_state = 'LOCK WAIT' AND p.DB = DATABASE() AND t.trx_query LIKE ${statement}`;
    if (Number(rows[0]?.n ?? 0) > 0) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("No transaction ever waited on a row lock.");
}

async function addUser(key: keyof typeof ids, roleName: string) {
  const role = await tenant.role.findUniqueOrThrow({ where: { name: roleName as never }, select: { id: true } });
  const user = await tenant.user.create({
    data: { name: `Documents ${key} Test`, email: `hr-documents-${key}-${RUN}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE", roleId: role.id },
    select: { id: true }
  });
  ids[key] = user.id;
}

async function addType(key: keyof typeof typeIds, over: { sensitive: boolean; category: "IDENTITY" | "OTHER" }) {
  const row = await tenant.hrDocumentType.create({
    data: { name: `Test ${key} type ${RUN}`, category: over.category, sensitive: over.sensitive, employeeCanUpload: true, sortOrder: 900 },
    select: { id: true }
  });
  typeIds[key] = row.id;
}

const typeInput = (key: keyof typeof typeIds, sensitive: boolean) => ({
  name: `Test ${key} type ${RUN}`,
  category: "IDENTITY",
  description: null,
  uploadNotice: null,
  employeeCanUpload: true,
  requiresVerification: true,
  hasExpiry: false,
  maskedCopyOnly: false,
  sensitive,
  retentionYearsAfterExit: 8
});

beforeAll(async () => {
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  // A guard against ever pointing this file at real data: the integration config derives a "_test" database.
  expect(new URL(process.env.DATABASE_URL ?? "").pathname).toMatch(/_test$/);
  storeDir = await fsp.mkdtemp(path.join(os.tmpdir(), "hr-documents-integration-"));
  setHrDocumentsDirForTests(storeDir);
  await addUser("owner", "EMPLOYEE");
  await addUser("hr", "HR");
  await addUser("hrNoSens", "HR");
  await addUser("admin", "HR_ADMIN");
  await addType("pan", { sensitive: true, category: "IDENTITY" });
  await addType("lowerRace", { sensitive: true, category: "IDENTITY" });
  await addType("raiseRace", { sensitive: false, category: "OTHER" });
  await addType("dupRace", { sensitive: false, category: "OTHER" });
  await addType("decideRace", { sensitive: false, category: "OTHER" });
  await addType("expiry", { sensitive: false, category: "OTHER" });
  await addType("quotaEdge", { sensitive: false, category: "OTHER" });
});

afterEach(() => {
  auditHold.armed = null;
  storage.mb = STORAGE_MB;
});

afterAll(async () => {
  setHrDocumentsDirForTests(null);
  if (storeDir) await fsp.rm(storeDir, { recursive: true, force: true });
  if (tenant) {
    const people = Object.values(ids).filter(Boolean);
    const requests = await tenant.hrChangeRequest.findMany({ where: { subjectUserId: { in: people } }, select: { id: true } });
    await tenant.auditLog.deleteMany({ where: { entityId: { in: [...requests.map((r) => r.id), ...syntheticAuditIds] } } });
    await tenant.hrChangeRequest.deleteMany({ where: { subjectUserId: { in: people } } });
    const docs = await tenant.hrDocument.findMany({ where: { userId: { in: people } }, select: { id: true } });
    await tenant.auditLog.deleteMany({ where: { entity: "HrDocument", entityId: { in: docs.map((d) => d.id) } } });
    await tenant.hrDocument.deleteMany({ where: { userId: { in: people } } });
    const created = Object.values(typeIds).filter(Boolean);
    await tenant.auditLog.deleteMany({ where: { entity: "HrDocumentType", entityId: { in: created } } });
    await tenant.hrDocumentType.deleteMany({ where: { id: { in: created } } });
    await tenant.user.deleteMany({ where: { id: { in: people } } });
    await tenant.$disconnect();
  }
});

describe("HR documents: real database and disk", () => {
  it("an upload at the quota edge on real MySQL is refused with HR_STORAGE_FULL and leaves no file behind", async () => {
    const MB = 1024 * 1024;
    const bytes = pdf("quota-edge");
    const upload = () => run(() => svc.uploadHrDocument(employee(ids.owner), ids.owner, "self", { buffer: bytes, originalName: "q.pdf", fields: { typeId: typeIds.pan } }));
    // SUM over the real table (other files' rows included), as the engine computes it.
    const used = await quota.hrDocumentUsageBytes(tenant);
    const quotaMb = Math.ceil(used / MB) + 1;
    // An owner-less filler (as a policy file is) brings usage to ONE byte short of room for this upload.
    const fillerId = randomUUID();
    const filler = quotaMb * MB - used - bytes.length + 1;
    await tenant.hrDocument.create({
      data: { id: fillerId, userId: null, typeId: typeIds.pan, fileName: "filler-2026-12-14.pdf", mime: "application/pdf", sizeBytes: filler, status: "NOT_REQUIRED", uploadedById: ids.admin }
    });
    storage.mb = quotaMb;
    const dir = path.join(storeDir, ORG);
    const filesNow = async () => (fs.existsSync(dir) ? (await fsp.readdir(dir)).sort((a, b) => a.localeCompare(b)) : []);
    try {
      const before = await filesNow();
      const rowsBefore = await tenant.hrDocument.count({ where: { userId: ids.owner } });
      await expect(upload()).rejects.toMatchObject({ statusCode: 409, code: "HR_STORAGE_FULL" });
      expect(await filesNow()).toEqual(before);
      expect(await tenant.hrDocument.count({ where: { userId: ids.owner } })).toBe(rowsBefore);
      // One byte less and it fits exactly: usage then equals the quota.
      await tenant.hrDocument.update({ where: { id: fillerId }, data: { sizeBytes: filler - 1 } });
      const view = await upload();
      expect(view.sizeBytes).toBe(bytes.length);
      expect(await quota.hrDocumentUsageBytes(tenant)).toBe(quotaMb * MB);
      expect(await filesNow()).toEqual([...before, `${view.id}.bin`].sort((a, b) => a.localeCompare(b)));
      // The storage view reads the same numbers.
      expect(await run(() => quota.getHrDocumentStorage(hrAdmin(ids.admin)))).toEqual({ usedBytes: quotaMb * MB, quotaBytes: quotaMb * MB });
    } finally {
      await tenant.hrDocument.delete({ where: { id: fillerId } });
    }
  });

  describe("gap fix D1: the quota is reserved atomically before the file is written", () => {
    const MB = 1024 * 1024;
    const dir = () => path.join(storeDir, ORG);
    const filesNow = async () => (fs.existsSync(dir()) ? (await fsp.readdir(dir())).sort((a, b) => a.localeCompare(b)) : []);
    const selfUpload = (who: string, tag: string) =>
      run(() => svc.uploadHrDocument(employee(who), who, "self", { buffer: pdf(tag), originalName: `${tag}.pdf`, fields: { typeId: typeIds.quotaEdge } }));

    /** An owner-less filler (as a policy file is) leaving `room` bytes under a quota of whole MB; returns its id. */
    async function fillTo(room: number): Promise<string> {
      const used = await quota.hrDocumentUsageBytes(tenant);
      const quotaMb = Math.ceil((used + room) / MB) + 1;
      const id = randomUUID();
      await tenant.hrDocument.create({
        data: { id, userId: null, typeId: typeIds.pan, fileName: "filler-2026-12-16.pdf", mime: "application/pdf", sizeBytes: quotaMb * MB - used - room, status: "NOT_REQUIRED", uploadedById: ids.admin }
      });
      storage.mb = quotaMb;
      return id;
    }

    it("two people at the quota edge: the second is refused while the first is still in flight, and the quota is never crossed", async () => {
      const size = pdf("edge-owner").length;
      // Room for exactly one of the two uploads (both are the same size).
      const fillerId = await fillTo(size + Math.floor(size / 2));
      const before = await filesNow();
      try {
        // The first upload is held INSIDE its storing transaction (reserved, file written, row inserted, not committed).
        const hold = holdAudit("hr.document_uploaded");
        const first = selfUpload(ids.owner, "edge-owner");
        await hold.reached;
        // Before the fix the second (another person: another User-row lock) passed both checks, as the first had not committed.
        await expect(selfUpload(ids.hrNoSens, "edge-hrnos")).rejects.toMatchObject({ statusCode: 409, code: "HR_STORAGE_FULL" });
        hold.release();
        const stored = await first;
        expect(await quota.hrDocumentUsageBytes(tenant)).toBeLessThanOrEqual(storage.mb * MB);
        expect(await filesNow()).toEqual([...before, `${stored.id}.bin`].sort((a, b) => a.localeCompare(b)));
        expect(await tenant.hrStorageReservation.count()).toBe(0);
      } finally {
        await tenant.hrDocument.delete({ where: { id: fillerId } });
      }
    });

    it("an unstaged race of six uploads by two people for room that fits one stores exactly one", async () => {
      const size = pdf("race-0").length;
      const fillerId = await fillTo(size + 1);
      const before = await filesNow();
      try {
        const results = await Promise.allSettled([0, 1, 2, 3, 4, 5].map((i) => selfUpload(i % 2 === 0 ? ids.owner : ids.hrNoSens, `race-${i}`)));
        const ok = results.filter((r) => r.status === "fulfilled");
        expect(ok).toHaveLength(1);
        for (const r of results) if (r.status === "rejected") expect((r.reason as { code?: string }).code).toMatch(/^(HR_STORAGE_FULL|HR_REQUEST_BUSY)$/);
        expect(await quota.hrDocumentUsageBytes(tenant)).toBeLessThanOrEqual(storage.mb * MB);
        expect(await filesNow()).toHaveLength(before.length + 1);
        expect(await tenant.hrStorageReservation.count()).toBe(0);
      } finally {
        await tenant.hrDocument.delete({ where: { id: fillerId } });
      }
    });

    it("a crash's leftovers: a live reservation counts, a dead one does not, and the sweep removes a dead one with its orphan file", async () => {
      const size = pdf("crash").length;
      const fillerId = await fillTo(size);
      const live = randomUUID();
      const dead = randomUUID();
      try {
        // A live reservation (an upload in flight elsewhere) holds the last bytes: this upload is refused.
        await tenant.hrStorageReservation.create({ data: { id: live, bytes: 1, selfUploaderId: null } });
        await expect(selfUpload(ids.owner, "crash")).rejects.toMatchObject({ code: "HR_STORAGE_FULL" });
        await tenant.hrStorageReservation.delete({ where: { id: live } });
        // A crash two hours ago left a huge reservation and its file: dead, so it no longer counts.
        await tenant.hrStorageReservation.create({ data: { id: dead, bytes: 50 * MB, selfUploaderId: ids.owner, createdAt: new Date(Date.now() - 2 * 3_600_000) } });
        await fsp.mkdir(dir(), { recursive: true });
        await fsp.writeFile(path.join(dir(), `${dead}.bin`), "orphan");
        const stored = await selfUpload(ids.owner, "crash");
        // An upload still in flight during the sweep: its reservation and its half-written file must survive.
        await tenant.hrStorageReservation.create({ data: { id: live, bytes: 1, selfUploaderId: null } });
        await fsp.writeFile(path.join(dir(), `${live}.bin`), "in flight");
        expect(await run(() => quota.sweepDeadHrStorageReservations())).toBe(1);
        expect(fs.existsSync(path.join(dir(), `${dead}.bin`))).toBe(false);
        expect(fs.existsSync(path.join(dir(), `${stored.id}.bin`))).toBe(true);
        expect(fs.existsSync(path.join(dir(), `${live}.bin`))).toBe(true);
        expect(await tenant.hrStorageReservation.findMany({ select: { id: true } })).toEqual([{ id: live }]);
        expect(await run(() => quota.sweepDeadHrStorageReservations())).toBe(0);
        expect(await tenant.hrStorageReservation.count()).toBe(1);
      } finally {
        await tenant.hrStorageReservation.deleteMany({ where: { id: { in: [live, dead] } } });
        await fsp.rm(path.join(dir(), `${live}.bin`), { force: true });
        await tenant.hrDocument.delete({ where: { id: fillerId } });
      }
    });
  });

  it("ciphertext at rest: the file on disk starts with HR_FILE_MAGIC and does not contain TS-PLAINTEXT-MARKER; the row holds no plaintext name", async () => {
    const view = await run(() => svc.uploadHrDocument(employee(ids.owner), ids.owner, "self", { buffer: pdf("at-rest"), originalName: ORIGINAL_NAME, fields: { typeId: typeIds.pan } }));
    const file = await fsp.readFile(path.join(storeDir, ORG, `${view.id}.bin`));
    expect(file.subarray(0, HR_FILE_MAGIC.length).equals(HR_FILE_MAGIC)).toBe(true);
    expect(file.includes(Buffer.from(MARKER, "latin1"))).toBe(false);
    const row = await tenant.hrDocument.findUniqueOrThrow({
      where: { id: view.id },
      select: { fileName: true, storageKey: true, dataKeyEnc: true, sha256: true, userId: true, uploadedById: true, status: true }
    });
    expect(row).toMatchObject({ userId: ids.owner, uploadedById: ids.owner, status: "PENDING", storageKey: `${ORG}/${view.id}.bin` });
    expect(row.fileName).toMatch(new RegExp(`^test-pan-type-${RUN}-\\d{4}-\\d{2}-\\d{2}\\.pdf$`));
    const text = JSON.stringify(row);
    for (const leak of ["PAN_ABCDE1234F", "ABCDE1234F", MARKER]) expect(text).not.toContain(leak);
    const audit = await tenant.auditLog.findFirstOrThrow({ where: { action: "hr.document_uploaded", entityId: view.id }, select: { metadata: true } });
    expect(audit.metadata).toEqual({ subjectUserId: ids.owner, documentId: view.id });
  });

  it("the default tenant client never returns dataKeyEnc, sha256 or storageKey", async () => {
    const view = await run(() => svc.uploadHrDocument(employee(ids.owner), ids.owner, "self", { buffer: pdf("omit"), originalName: "a.pdf", fields: { typeId: typeIds.pan } }));
    const row = await tenant.hrDocument.findUniqueOrThrow({ where: { id: view.id } });
    const keys = Object.keys(row);
    expect(keys).toContain("fileName");
    for (const omitted of ["dataKeyEnc", "sha256", "storageKey"]) expect(keys).not.toContain(omitted);
    const many = await tenant.hrDocument.findMany({ where: { userId: ids.owner } });
    for (const r of many) for (const omitted of ["dataKeyEnc", "sha256", "storageKey"]) expect(Object.keys(r)).not.toContain(omitted);
  });

  it("download returns the exact uploaded PDF bytes and writes one hr.document_viewed row", async () => {
    const bytes = pdf("download");
    const view = await run(() => svc.uploadHrDocument(employee(ids.owner), ids.owner, "self", { buffer: bytes, originalName: "b.pdf", fields: { typeId: typeIds.pan } }));
    const file = await run(() => svc.downloadHrDocument(hrAdmin(ids.admin), view.id));
    expect(file.bytes.equals(bytes)).toBe(true);
    expect(file.mime).toBe("application/pdf");
    expect(file.fileName).toBe(view.fileName);
    const viewed = await tenant.auditLog.findMany({ where: { action: "hr.document_viewed", entityId: view.id }, select: { actorId: true, metadata: true } });
    expect(viewed).toEqual([{ actorId: ids.admin, metadata: { subjectUserId: ids.owner, documentId: view.id } }]);
    // Locked for HR without the documents key: 403, and no second audit row.
    await expect(run(() => svc.downloadHrDocument(hrNoSens(ids.hrNoSens), view.id))).rejects.toMatchObject({ statusCode: 403, code: "HR_DOCUMENT_RESTRICTED" });
    expect(await tenant.auditLog.count({ where: { action: "hr.document_viewed", entityId: view.id } })).toBe(1);
  });

  it("a row copied to another id (same file) fails to decrypt (HR_DECRYPT_FAILED)", async () => {
    const view = await run(() => svc.uploadHrDocument(employee(ids.owner), ids.owner, "self", { buffer: pdf("copy"), originalName: "c.pdf", fields: { typeId: typeIds.pan } }));
    const original = await tenant.hrDocument.findUniqueOrThrow({ where: { id: view.id }, select: { dataKeyEnc: true, sha256: true } });
    const copyId = randomUUID();
    await fsp.copyFile(path.join(storeDir, ORG, `${view.id}.bin`), path.join(storeDir, ORG, `${copyId}.bin`));
    await tenant.hrDocument.create({
      data: {
        id: copyId,
        userId: ids.owner,
        typeId: typeIds.pan,
        fileName: view.fileName,
        mime: "application/pdf",
        sizeBytes: view.sizeBytes,
        sha256: original.sha256,
        storageKey: `${ORG}/${copyId}.bin`,
        dataKeyEnc: original.dataKeyEnc,
        status: "PENDING",
        uploadedById: ids.owner
      }
    });
    await expect(run(() => svc.downloadHrDocument(employee(ids.owner), copyId))).rejects.toMatchObject({ statusCode: 500, code: "HR_DECRYPT_FAILED" });
    expect(await tenant.auditLog.count({ where: { action: "hr.document_viewed", entityId: copyId } })).toBe(0);
    expect(fs.existsSync(path.join(storeDir, ORG, `${copyId}.bin`))).toBe(true);
  });

  it("a concurrent type lowering and upload never leave a restricted-type document under an unrestricted type: the upload holds the share lock, the edit waits, then refuses", async () => {
    // The upload is held INSIDE its transaction: type share-locked, row inserted, not committed.
    const hold = holdAudit("hr.document_uploaded");
    const uploading = run(() =>
      svc.uploadHrDocument(employee(ids.owner), ids.owner, "self", { buffer: pdf("lower-race"), originalName: "d.pdf", fields: { typeId: typeIds.lowerRace } })
    );
    await hold.reached;
    // The lowering edit starts and must block on the type row (its FOR UPDATE against the upload's share lock).
    const editing = run(() => types.updateHrDocumentType(hrAdmin(ids.admin), typeIds.lowerRace, typeInput("lowerRace", false))).then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error })
    );
    await untilLockWait("%`HrDocumentType`%FOR UPDATE%");
    hold.release();
    const view = await uploading;
    const edit = await editing;
    expect(edit.ok).toBe(false);
    expect(edit.ok ? null : edit.error).toMatchObject({ statusCode: 409, code: "HR_DOCUMENT_TYPE_IN_USE" });
    const type = await tenant.hrDocumentType.findUniqueOrThrow({ where: { id: typeIds.lowerRace }, select: { sensitive: true } });
    expect(type.sensitive).toBe(true);
    expect(await tenant.hrDocument.count({ where: { id: view.id, typeId: typeIds.lowerRace } })).toBe(1);
  });

  it("the other order: an edit raising protection holds its lock, the waiting upload reads the type as edited and is refused, its file removed", async () => {
    const hold = holdAudit("hr.document_type_updated");
    const editing = run(() => types.updateHrDocumentType(hrAdmin(ids.admin), typeIds.raiseRace, { ...typeInput("raiseRace", true), category: "IDENTITY" }));
    await hold.reached;
    // Its early check passes (the type is not restricted yet); under the lock it is.
    const uploading = run(() =>
      svc.uploadHrDocument(hrNoSens(ids.hrNoSens), ids.owner, "hr", { buffer: pdf("raise-race"), originalName: "e.pdf", fields: { typeId: typeIds.raiseRace } })
    ).then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error })
    );
    await untilLockWait("%`HrDocumentType`%LOCK IN SHARE MODE%");
    hold.release();
    await editing;
    const upload = await uploading;
    expect(upload.ok).toBe(false);
    expect(upload.ok ? null : upload.error).toMatchObject({ statusCode: 403, code: "HR_DOCUMENT_RESTRICTED" });
    expect(await tenant.hrDocument.count({ where: { typeId: typeIds.raiseRace } })).toBe(0);
    // Every file on disk belongs to a row (the refused upload's file was removed, D15).
    const onDisk = (await fsp.readdir(path.join(storeDir, ORG))).filter((f) => f.endsWith(".bin")).map((f) => f.slice(0, -4));
    const rows = await tenant.hrDocument.findMany({ where: { id: { in: onDisk } }, select: { id: true } });
    expect(rows.map((r) => r.id).sort()).toEqual([...onDisk].sort());
  });

  it("two identical uploads at once store one document: the second waits on the subject's User row, then sees the first and is 409 HR_DOCUMENT_DUPLICATE (D14)", async () => {
    const bytes = pdf("dup-race");
    const hold = holdAudit("hr.document_uploaded");
    // The first is held INSIDE its transaction: type share-locked, subject X-locked, row inserted, not committed.
    const first = run(() => svc.uploadHrDocument(employee(ids.owner), ids.owner, "self", { buffer: bytes, originalName: "f.pdf", fields: { typeId: typeIds.dupRace } }));
    await hold.reached;
    // The second passes the early check (the first is not committed), writes its file, shares the type lock and must block on the User row.
    const second = run(() => svc.uploadHrDocument(employee(ids.owner), ids.owner, "self", { buffer: bytes, originalName: "f.pdf", fields: { typeId: typeIds.dupRace } })).then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error })
    );
    await untilLockWait("%`User`%FOR UPDATE%");
    hold.release();
    const view = await first;
    const outcome = await second;
    expect(outcome.ok).toBe(false);
    expect(outcome.ok ? null : outcome.error).toMatchObject({ statusCode: 409, code: "HR_DOCUMENT_DUPLICATE" });
    const rows = await tenant.hrDocument.findMany({ where: { userId: ids.owner, typeId: typeIds.dupRace }, select: { id: true } });
    expect(rows.map((r) => r.id)).toEqual([view.id]);
    // Exactly one file: the stored one. The refused upload's file was removed (D15).
    const onDisk = (await fsp.readdir(path.join(storeDir, ORG))).filter((f) => f.endsWith(".bin")).map((f) => f.slice(0, -4));
    expect(onDisk).toContain(view.id);
    const known = await tenant.hrDocument.findMany({ where: { id: { in: onDisk } }, select: { id: true } });
    // Every file on disk belongs to a row, and only one row of this type exists: the second file is gone.
    expect(known.map((r) => r.id).sort()).toEqual([...onDisk].sort());
    expect(await tenant.auditLog.count({ where: { action: "hr.document_uploaded", entity: "HrDocument", entityId: { in: rows.map((r) => r.id) } } })).toBe(1);
  });

  describe("verify, reject and delete racing on one document (Task 6, D9)", () => {
    const settle = <T>(p: Promise<T>) =>
      p.then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error })
      );
    /** The decider's (and HR's delete) User lock: the subject's and the actor's rows in one ascending statement. */
    const PAIR_LOCK = "%`User`%IN (%ORDER BY id FOR UPDATE%";
    let n = 0;
    const freshDocument = () =>
      run(() => svc.uploadHrDocument(employee(ids.owner), ids.owner, "self", { buffer: pdf(`decide-${++n}`), originalName: "g.pdf", fields: { typeId: typeIds.decideRace } }));
    const audits = (id: string) => tenant.auditLog.findMany({ where: { entity: "HrDocument", entityId: id, action: { not: "hr.document_uploaded" } }, select: { action: true, actorId: true, metadata: true } });

    it("two HR users verifying the same document at once: exactly one succeeds, the other gets 409 HR_DOCUMENT_DECIDED", async () => {
      const doc = await freshDocument();
      sentNotices.length = 0;
      const hold = holdAudit("hr.document_verified");
      const first = run(() => svc.verifyHrDocument(hrNoSens(ids.hr), doc.id));
      await hold.reached;
      const second = settle(run(() => svc.verifyHrDocument(hrAdmin(ids.admin), doc.id)));
      await untilLockWait(PAIR_LOCK);
      hold.release();
      const view = await first;
      const outcome = await second;
      expect(view).toMatchObject({ id: doc.id, status: "VERIFIED", decidedBy: { id: ids.hr } });
      expect(outcome.ok).toBe(false);
      expect(outcome.ok ? null : outcome.error).toMatchObject({ statusCode: 409, code: "HR_DOCUMENT_DECIDED" });
      const row = await tenant.hrDocument.findUniqueOrThrow({ where: { id: doc.id }, select: { status: true, decidedById: true, deletedAt: true } });
      expect(row).toEqual({ status: "VERIFIED", decidedById: ids.hr, deletedAt: null });
      expect(await audits(doc.id)).toEqual([{ action: "hr.document_verified", actorId: ids.hr, metadata: { subjectUserId: ids.owner, documentId: doc.id } }]);
      expect(sentNotices).toEqual([[ids.owner, doc.id, "VERIFIED"]]);
    });

    it("a reject holding its locks beats a verify: the verify is 409, the reason stays on the row and out of the audit row", async () => {
      const doc = await freshDocument();
      sentNotices.length = 0;
      const reason = "Test copy is unreadable; upload a clearer scan.";
      const hold = holdAudit("hr.document_rejected");
      const rejecting = run(() => svc.rejectHrDocument(hrNoSens(ids.hr), doc.id, { reason }));
      await hold.reached;
      const verifying = settle(run(() => svc.verifyHrDocument(hrAdmin(ids.admin), doc.id)));
      await untilLockWait(PAIR_LOCK);
      hold.release();
      expect(await rejecting).toMatchObject({ status: "REJECTED", rejectReason: reason });
      const outcome = await verifying;
      expect(outcome.ok ? null : outcome.error).toMatchObject({ statusCode: 409, code: "HR_DOCUMENT_DECIDED" });
      const row = await tenant.hrDocument.findUniqueOrThrow({ where: { id: doc.id }, select: { status: true, rejectReason: true, decidedById: true } });
      expect(row).toEqual({ status: "REJECTED", rejectReason: reason, decidedById: ids.hr });
      const rows = await audits(doc.id);
      expect(rows.map((a) => a.action)).toEqual(["hr.document_rejected"]);
      expect(JSON.stringify(rows)).not.toContain("unreadable");
      // One notice, the winner's: the loser told nobody anything.
      expect(sentNotices).toEqual([[ids.owner, doc.id, "REJECTED"]]);
    });

    it("HR's delete holding its locks beats a verify: the verify is 409, the document is deleted and still PENDING, its file kept", async () => {
      const doc = await freshDocument();
      sentNotices.length = 0;
      const hold = holdAudit("hr.document_deleted");
      const deleting = run(() => svc.deleteHrDocument(hrNoSens(ids.hrNoSens), doc.id));
      await hold.reached;
      const verifying = settle(run(() => svc.verifyHrDocument(hrAdmin(ids.admin), doc.id)));
      await untilLockWait(PAIR_LOCK);
      hold.release();
      await deleting;
      const outcome = await verifying;
      expect(outcome.ok ? null : outcome.error).toMatchObject({ statusCode: 409, code: "HR_DOCUMENT_DECIDED" });
      const row = await tenant.hrDocument.findUniqueOrThrow({ where: { id: doc.id }, select: { status: true, deletedById: true, decidedById: true, storageKey: true } });
      expect(row).toEqual({ status: "PENDING", deletedById: ids.hrNoSens, decidedById: null, storageKey: `${ORG}/${doc.id}.bin` });
      expect(fs.existsSync(path.join(storeDir, ORG, `${doc.id}.bin`))).toBe(true);
      expect((await audits(doc.id)).map((a) => a.action)).toEqual(["hr.document_deleted"]);
      await expect(run(() => svc.downloadHrDocument(employee(ids.owner), doc.id))).rejects.toMatchObject({ statusCode: 404, code: "HR_DOCUMENT_NOT_FOUND" });
      // A delete sends no notice, and the verify that lost sent none either.
      expect(sentNotices).toEqual([]);
    });

    it("a verify holding its locks beats the owner's delete: the delete waits on the subject's row, then sees VERIFIED and is 403", async () => {
      const doc = await freshDocument();
      sentNotices.length = 0;
      const hold = holdAudit("hr.document_verified");
      const verifying = run(() => svc.verifyHrDocument(hrAdmin(ids.admin), doc.id));
      await hold.reached;
      const deleting = settle(run(() => svc.deleteHrDocument(employee(ids.owner), doc.id)));
      await untilLockWait("%`User`%WHERE id = %FOR UPDATE%");
      hold.release();
      expect((await verifying).status).toBe("VERIFIED");
      const outcome = await deleting;
      expect(outcome.ok ? null : outcome.error).toMatchObject({ statusCode: 403, code: "HR_DOCUMENT_FORBIDDEN" });
      const row = await tenant.hrDocument.findUniqueOrThrow({ where: { id: doc.id }, select: { status: true, deletedAt: true } });
      expect(row).toEqual({ status: "VERIFIED", deletedAt: null });
      expect((await audits(doc.id)).map((a) => a.action)).toEqual(["hr.document_verified"]);
      expect(sentNotices).toEqual([[ids.owner, doc.id, "VERIFIED"]]);
    });
  });

  it("purge end to end on real MySQL: request, approve, the row is shredded, the sweep removes the file", async () => {
    const view = await run(() => svc.uploadHrDocument(employee(ids.owner), ids.owner, "self", { buffer: pdf("purge"), originalName: "h.pdf", fields: { typeId: typeIds.pan } }));
    const file = path.join(storeDir, ORG, `${view.id}.bin`);
    const request = await run(() => purge.requestHrDocumentPurge(hrFull(ids.hr), view.id, { reason: "Unmasked copy uploaded by mistake" }));
    expect(request).toMatchObject({ kind: "DOCUMENT_PURGE", status: "PENDING", field: view.id, fieldLabel: "Document file", beforeMasked: "Document file", afterMasked: "Deleted for good" });
    expect((await run(() => svc.listHrDocuments(hrFull(ids.hr), ids.owner, "hr", {}))).find((d) => d.id === view.id)?.purgePending).toBe(true);
    const { payloadHash } = await tenant.hrChangeRequest.findUniqueOrThrow({ where: { id: request.id }, select: { payloadHash: true } });

    const decided = await run(() => engine.approveHrChangeRequest(hrAdmin(ids.admin), request.id, { payloadHash }));
    expect(decided).toMatchObject({ status: "APPROVED", checker: { id: ids.admin } });
    const row = await tenant.hrDocument.findUniqueOrThrow({
      where: { id: view.id },
      select: { dataKeyEnc: true, sha256: true, purgedAt: true, purgedById: true, deletedAt: true, deletedById: true, storageKey: true }
    });
    expect(row).toMatchObject({ dataKeyEnc: null, sha256: null, purgedById: ids.admin, deletedById: ids.admin, storageKey: `${ORG}/${view.id}.bin` });
    expect(row.purgedAt).toBeInstanceOf(Date);
    expect(row.deletedAt).toBeInstanceOf(Date);
    // Shredded from the commit on; the file itself waits for the sweep.
    expect(fs.existsSync(file)).toBe(true);
    await expect(run(() => svc.downloadHrDocument(employee(ids.owner), view.id))).rejects.toMatchObject({ statusCode: 404, code: "HR_DOCUMENT_NOT_FOUND" });
    const purged = await tenant.auditLog.findMany({ where: { action: "hr.document_purged", entityId: view.id }, select: { actorId: true, metadata: true } });
    expect(purged).toEqual([{ actorId: ids.admin, metadata: { subjectUserId: ids.owner, documentId: view.id, requestId: request.id } }]);

    // The audit clause as real SQL: the engine's rows about this request are hidden without the documents key,
    // shown with it, and never to Ask AI. Kept: an hr.change_* row of another kind, and a row of another entity
    // with no metadata at all (the clause is scoped to the request entity, so its NULL never drops it). A request
    // row with no kind (the engine writes none) is hidden too: fail closed, never shown by accident.
    const synthetic = { other: randomUUID(), bareUser: randomUUID(), bareRequest: randomUUID() };
    syntheticAuditIds.push(...Object.values(synthetic));
    await tenant.auditLog.create({ data: { action: "hr.change_requested", entity: "HrChangeRequest", entityId: synthetic.other, metadata: { kind: "PROFILE_SENSITIVE", field: "pan" } } });
    await tenant.auditLog.create({ data: { action: "hr.probation_extended", entity: "User", entityId: synthetic.bareUser } });
    await tenant.auditLog.create({ data: { action: "hr.change_expired", entity: "HrChangeRequest", entityId: synthetic.bareRequest } });
    const label = new Map<string, string>([[request.id, "purge"], ...Object.entries(synthetic).map(([k, v]) => [v, k] as [string, string])]);
    const actionsFor = async (where: object) =>
      (await tenant.auditLog.findMany({ where: { AND: [{ entityId: { in: [...label.keys()] } }, where] }, select: { action: true, entityId: true } }))
        .map((a) => `${label.get(a.entityId ?? "")}:${a.action}`)
        .sort();
    const full = ["hr:view", "hr:approve", "hr:documents:sensitive"];
    expect(await actionsFor(hrAuditWhere(full))).toEqual(
      ["bareRequest:hr.change_expired", "bareUser:hr.probation_extended", "other:hr.change_requested", "purge:hr.change_approved", "purge:hr.change_requested"].sort()
    );
    expect(await actionsFor(hrAuditWhere(["hr:view", "hr:approve"]))).toEqual(["bareUser:hr.probation_extended", "other:hr.change_requested"]);
    // Plan 5 D14: Ask AI also drops every hr.probation_* row (hr-probation.integration.test.ts pins the probation clauses as SQL).
    // Plan 8 D8: and, failing closed, every hr.* row: the PROFILE_SENSITIVE request row is out too.
    expect(await actionsFor({ AND: [hrAuditWhere(full, null), askAiAuditExclusion()] })).toEqual([]);

    // The daily sweep: the file goes, storageKey is cleared, and a second run finds nothing.
    expect(await run(() => purge.sweepPurgedHrDocumentFiles())).toBe(1);
    expect(fs.existsSync(file)).toBe(false);
    expect((await tenant.hrDocument.findUniqueOrThrow({ where: { id: view.id }, select: { storageKey: true } })).storageKey).toBeNull();
    expect(await run(() => purge.sweepPurgedHrDocumentFiles())).toBe(0);
  });

  it("the sweep claims with a conditional update on real MySQL: two runs at once notify once", async () => {
    // Ten days left in the server zone's "today": the 30-day stage is due.
    const today = todayKeyFor(new Date(), null, serverTimezone);
    const expiresOn = new Date(Date.parse(`${today}T00:00:00.000Z`) + 10 * 86_400_000);
    const id = randomUUID();
    await tenant.hrDocument.create({
      data: { id, userId: ids.owner, typeId: typeIds.expiry, fileName: "expiry-2026-12-14.pdf", mime: "application/pdf", sizeBytes: 10, status: "VERIFIED", expiresOn, uploadedById: ids.owner }
    });
    // The only document in this test database's reminder window, so each run's count is about this one row.
    const horizon = new Date(Date.parse(`${today}T00:00:00.000Z`) + 30 * 86_400_000);
    expect(await tenant.hrDocument.count({ where: { expiresOn: { gte: new Date(`${today}T00:00:00.000Z`), lte: horizon } } })).toBe(1);
    expiryNotices.length = 0;
    const [a, b] = await Promise.all([run(() => expiry.runHrDocumentExpiryReminders()), run(() => expiry.runHrDocumentExpiryReminders())]);
    expect((await tenant.hrDocument.findUniqueOrThrow({ where: { id }, select: { expiryRemindedDays: true } })).expiryRemindedDays).toBe(30);
    // This document was claimed by exactly one of the two runs, and its owner was told once.
    expect([a.claimed, b.claimed].sort((x, y) => x - y)).toEqual([0, 1]);
    expect(expiryNotices.filter((n) => n.userId === ids.owner && n.category === "hr.document_expiring")).toHaveLength(1);
    // A third run the same day claims it again for nobody.
    expiryNotices.length = 0;
    await run(() => expiry.runHrDocumentExpiryReminders());
    expect(expiryNotices.filter((n) => n.userId === ids.owner)).toEqual([]);

    // The Expiring view's grouped query as real SQL: listed, then gone once a renewed copy is on file.
    const listed = async () => (await run(() => expiry.listExpiringHrDocuments(hrFull(ids.hr), {}))).items.map((i) => i.id);
    expect(await listed()).toContain(id);
    await tenant.hrDocument.create({
      data: {
        id: randomUUID(), userId: ids.owner, typeId: typeIds.expiry, fileName: "expiry-renewed-2026-12-14.pdf", mime: "application/pdf", sizeBytes: 10,
        status: "PENDING", expiresOn: new Date(Date.parse(`${today}T00:00:00.000Z`) + 3650 * 86_400_000), uploadedById: ids.owner
      }
    });
    expect(await listed()).not.toContain(id);
  });
});

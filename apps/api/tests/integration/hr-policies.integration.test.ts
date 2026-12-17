/**
 * The policy library, HR side (plan 3b Task 4), against REAL MySQL/MariaDB: the throwaway `<db>_test`
 * tenant database that tests/setup/global-setup.integration.ts drops, creates, migrates and seeds for
 * every run, never a dev tenant's data. Files go to a temp directory (setHrDocumentsDirForTests).
 * Invented people, titles and files only: a minimal `%PDF-1.4` body carrying TS-PLAINTEXT-MARKER.
 *
 * What only a real database (and a real disk) can prove:
 *   - D15: two publishes of one policy at once serialise on the policy row's FOR UPDATE, so the version
 *     numbers are 1 and 2 (or the loser is 409 HR_REQUEST_BUSY), never a duplicate;
 *   - D1: a policy file is an owner-less HrDocument under the migration's seeded COMPANY_POLICY type, so
 *     hr:rekey re-wraps its data key like any other document's, and the version still downloads
 *     byte-identical under the new key alone (this replaces a live rotation smoke in Task 10);
 *   - D7: the tenant client built the way production builds it (omit: TENANT_CLIENT_OMIT) never returns
 *     HrPolicyAcknowledgement.ipAddress unless a select names it.
 *
 * The module gate and status are mocked to "documents on" (the plan entitlement lives in the control
 * plane); the virus scanner is mocked to pass (no clamd here). The HR key ring the store reads is a
 * throwaway generated for this run (getHrKeyRing is mocked to it), so the rotation can drop v1.
 */
import { randomBytes, randomUUID } from "node:crypto";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Prisma, PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { parseHrKeyRing, type HrKeyRing } from "../../src/config/hr-key-ring.js";
import { mysqlAdapter } from "../../src/utils/prisma-adapter.js";
import { runInTenant } from "../helpers/tenant-context.js";

const ON = { core: true, documents: true, onboarding: false, offboarding: false, payroll: false };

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

vi.mock("../../src/services/virus-scan.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/virus-scan.service.js")>();
  return { ...real, assertUploadIsClean: vi.fn(async () => ({ scanned: false, clean: true })) };
});

/** The dev box sends REAL email: nothing here may reach a mailer. */
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn(async () => ({ ok: true, status: "SENT" })) }));

/** The publish notice (Task 5) would write a Notification row for every active person in the shared _test database, after the
 *  request and possibly after this file disconnected. hr-policy-notices.test.ts covers it. */
vi.mock("../../src/services/hr-policy-library/policy-notices.js", () => ({ noticeHrPolicyPublished: vi.fn(async () => undefined) }));

/** The ring the document store sees (writeHrDocumentFile and readHrDocumentFile call getHrKeyRing). */
const configuredRing = vi.hoisted(() => ({ current: null as null | HrKeyRing }));
vi.mock("../../src/utils/hr-crypto.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/utils/hr-crypto.js")>();
  return {
    ...real,
    getHrKeyRing: () => {
      if (!configuredRing.current) throw new Error("test: no configured HR key ring");
      return configuredRing.current;
    }
  };
});

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const svc = await import("../../src/services/hr-policy-library/policy.service.js");
const acks = await import("../../src/services/hr-policy-library/acknowledgement.service.js");
const notice = await import("../../src/services/hr-policy-library/privacy-notice.service.js");
const { setHrDocumentsDirForTests } = await import("../../src/services/hr-documents/document-store.js");
const { HR_CIPHER_COLUMNS, rekeyHrData } = await import("../../src/services/hr-rekey.service.js");

const ORG = randomUUID();
const RUN = Date.now().toString(36);
const MARKER = "TS-PLAINTEXT-MARKER";
const K1 = randomBytes(32).toString("hex");
const K2 = randomBytes(32).toString("hex");
const RING_1 = parseHrKeyRing(`v1:${K1}`)!;
const RING_12 = parseHrKeyRing(`v1:${K1},v2:${K2}`)!;
const RING_2_ONLY = parseHrKeyRing(`v2:${K2}`)!;

let tenant: PrismaClient;
let storeDir: string;
const ids = { admin: "", employee: "" };
const policyIds: string[] = [];
const run = <T>(fn: () => Promise<T>) => runInTenant(tenant, fn, ORG, "hr-policies-integration");
const hrAdmin = () => ({
  id: ids.admin,
  role: "HR_ADMIN",
  permissions: ["hr:view", "hr:manage", "hr:approve", "hr:sensitive:view", "hr:documents:sensitive", "hr:config", "hr:payroll"],
  ip: "127.0.0.1"
});
const employee = () => ({ id: ids.employee, role: "EMPLOYEE", permissions: [] as string[], ip: "127.0.0.1" });
const pdf = (tag: string) => Buffer.from(`%PDF-1.4\n% ${MARKER} ${tag}\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n`, "latin1");
const upload = (tag: string) => ({ buffer: pdf(tag), originalName: "policy.pdf", fields: {} });

async function addUser(key: keyof typeof ids, roleName: string) {
  const role = await tenant.role.findUniqueOrThrow({ where: { name: roleName as never }, select: { id: true } });
  const user = await tenant.user.create({
    data: { name: `Policies ${key} Test`, email: `hr-policies-${key}-${RUN}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE", roleId: role.id },
    select: { id: true }
  });
  ids[key] = user.id;
}

async function newPolicy(title: string): Promise<string> {
  const created = await run(() => svc.createHrPolicy(hrAdmin(), { title: `${title} ${RUN}`, description: null, scope: { employmentTypes: [], siteIds: [] } }));
  policyIds.push(created.id);
  return created.id;
}

const policyDocumentIds = async () =>
  (await tenant.hrCompanyPolicyVersion.findMany({ where: { policyId: { in: policyIds } }, select: { documentId: true } })).map((v) => v.documentId).filter((id): id is string => id !== null);

beforeAll(async () => {
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  // A guard against ever pointing this file at real data: the integration config derives a "_test" database.
  expect(new URL(process.env.DATABASE_URL ?? "").pathname).toMatch(/_test$/);
  configuredRing.current = RING_1;
  storeDir = await fsp.mkdtemp(path.join(os.tmpdir(), "hr-policies-integration-"));
  setHrDocumentsDirForTests(storeDir);
  await addUser("admin", "HR_ADMIN");
  await addUser("employee", "EMPLOYEE");
});

afterAll(async () => {
  setHrDocumentsDirForTests(null);
  configuredRing.current = null;
  if (storeDir) await fsp.rm(storeDir, { recursive: true, force: true });
  if (tenant) {
    const documentIds = await policyDocumentIds();
    await tenant.hrPolicyAcknowledgement.deleteMany({ where: { policyId: { in: policyIds } } });
    await tenant.hrPolicyVersionOpen.deleteMany({ where: { policyId: { in: policyIds } } });
    await tenant.hrCompanyPolicyVersion.deleteMany({ where: { policyId: { in: policyIds } } });
    await tenant.hrCompanyPolicy.deleteMany({ where: { id: { in: policyIds } } });
    await tenant.hrDocument.deleteMany({ where: { id: { in: documentIds } } });
    await tenant.auditLog.deleteMany({ where: { entity: "HrCompanyPolicy", entityId: { in: policyIds } } });
    await tenant.user.deleteMany({ where: { id: { in: Object.values(ids).filter(Boolean) } } });
    await tenant.$disconnect();
  }
});

describe("publishing on real MySQL", () => {
  it("two publishes of the same policy at once produce versions 1 and 2, or one 409 HR_REQUEST_BUSY, never a duplicate number", async () => {
    const policyId = await newPolicy("Test concurrent policy");
    const results = await Promise.allSettled([
      run(() => svc.publishHrPolicyVersion(hrAdmin(), policyId, upload("a"))),
      run(() => svc.publishHrPolicyVersion(hrAdmin(), policyId, upload("b")))
    ]);
    for (const r of results) {
      if (r.status === "rejected") expect(r.reason).toMatchObject({ statusCode: 409, code: "HR_REQUEST_BUSY" });
    }
    const fulfilled = results.filter((r) => r.status === "fulfilled").length;
    expect(fulfilled).toBeGreaterThanOrEqual(1);
    const versions = await tenant.hrCompanyPolicyVersion.findMany({ where: { policyId }, orderBy: { number: "asc" }, select: { id: true, number: true, documentId: true } });
    expect(versions.map((v) => v.number)).toEqual(fulfilled === 2 ? [1, 2] : [1]);
    const policy = await tenant.hrCompanyPolicy.findUniqueOrThrow({ where: { id: policyId }, select: { currentVersionId: true } });
    expect(policy.currentVersionId).toBe(versions.at(-1)!.id);
    // Every version's file is an owner-less row of the seeded COMPANY_POLICY type; a lost publish left no file.
    const type = await tenant.hrDocumentType.findFirstOrThrow({ where: { code: "COMPANY_POLICY" }, select: { id: true, category: true } });
    expect(type.category).toBe("POLICY_ACK");
    const rows = await tenant.hrDocument.findMany({ where: { id: { in: versions.map((v) => v.documentId!) } }, select: { userId: true, preJoinerId: true, typeId: true, status: true } });
    expect(rows).toHaveLength(versions.length);
    for (const row of rows) expect(row).toEqual({ userId: null, preJoinerId: null, typeId: type.id, status: "NOT_REQUIRED" });
    expect(await fsp.readdir(path.join(storeDir, ORG))).toHaveLength(versions.length);
  });

  it("hr:rekey re-wraps a policy file's data key (userId null) and the version still downloads byte-identical", async () => {
    const policyId = await newPolicy("Test rotated policy");
    const detail = await run(() => svc.publishHrPolicyVersion(hrAdmin(), policyId, upload("rotated")));
    const versionId = detail.currentVersion!.id;
    const version = await tenant.hrCompanyPolicyVersion.findUniqueOrThrow({ where: { id: versionId }, select: { documentId: true } });
    const documentId = version.documentId!;
    const before = await tenant.hrDocument.findUniqueOrThrow({ where: { id: documentId }, select: { dataKeyEnc: true, storageKey: true } });
    const fileBefore = await fsp.readFile(path.join(storeDir, before.storageKey!));

    // The re-key scans the whole table: rows another file left behind are under another org's AAD and would refuse the
    // workspace by design (as hr-rekey.integration.test.ts starts from an empty table). Keep only this file's rows.
    await tenant.hrDocument.deleteMany({ where: { id: { notIn: await policyDocumentIds() } } });
    const report = await run(() => rekeyHrData({ apply: true, verify: true, batchSize: 1, ring: RING_12, columns: HR_CIPHER_COLUMNS.filter((c) => c.table === "HrDocument") }));
    expect(report.refused).toBeNull();
    const column = report.columns.find((c) => c.table === "HrDocument" && c.column === "dataKeyEnc")!;
    expect(column).toMatchObject({ tableMissing: false, failed: 0, verifyFailed: 0 });
    expect(column.rewritten).toBeGreaterThanOrEqual(1);

    const after = await tenant.hrDocument.findUniqueOrThrow({ where: { id: documentId }, select: { dataKeyEnc: true, userId: true } });
    expect(after.userId).toBeNull();
    expect(after.dataKeyEnc).not.toBe(before.dataKeyEnc);
    // The file was never touched, and with v1 gone the employee's download opens it with the re-wrapped key.
    expect((await fsp.readFile(path.join(storeDir, before.storageKey!))).equals(fileBefore)).toBe(true);
    configuredRing.current = RING_2_ONLY;
    try {
      const download = await run(() => svc.downloadHrPolicyVersion(employee(), policyId, versionId));
      expect(download.bytes.equals(pdf("rotated"))).toBe(true);
    } finally {
      configuredRing.current = RING_12;
    }
  });
});

/**
 * A transaction that holds its locks until released: `work` runs, then the transaction waits on the
 * returned `release()` before it commits. `held` resolves once `work` is done (its locks are taken).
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

describe("accepting on real MySQL (Task 5)", () => {
  it("an accept that waits on a publish holding the policy row answers 409 stale and records nothing", async () => {
    const policyId = await newPolicy("Test raced policy");
    const v1 = (await run(() => svc.publishHrPolicyVersion(hrAdmin(), policyId, upload("race-v1")))).currentVersion!.id;

    // A publish mid-flight: the policy row FOR UPDATE, v2 inserted and made current, not yet committed.
    const holder = holdTransaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM \`HrCompanyPolicy\` WHERE id = ${policyId} FOR UPDATE`;
      const v2 = await tx.hrCompanyPolicyVersion.create({ data: { policyId, number: 2, publishedById: ids.admin }, select: { id: true } });
      await tx.hrCompanyPolicy.update({ where: { id: policyId }, data: { currentVersionId: v2.id }, select: { id: true } });
      return v2.id;
    });
    await holder.held;
    // The accept read v1 as current before its transaction; under its share lock it must wait for the publish, then see v2.
    const accept = run(() => acks.acknowledgeHrPolicy(employee(), policyId, { versionId: v1 })).then(
      () => null,
      (error: unknown) => error
    );
    await pause(200);
    holder.release();
    const v2 = await holder.done;
    expect(await accept).toMatchObject({ statusCode: 409, code: "HR_POLICY_VERSION_STALE" });
    expect(await tenant.hrPolicyAcknowledgement.count({ where: { policyId } })).toBe(0);
    expect(await tenant.auditLog.count({ where: { action: "hr.policy_acknowledged", entityId: policyId } })).toBe(0);

    const mine = (await run(() => acks.listMyHrPolicies(employee()))).policies.find((p) => p.policyId === policyId)!;
    expect(mine).toMatchObject({ status: "PENDING", acknowledgedVersion: null, version: { id: v2, number: 2 } });
  });

  it("an accept racing an uncommitted acceptance of the same version (a double click) answers ACKNOWLEDGED, with one row and no second audit row", async () => {
    const policyId = await newPolicy("Test double click policy");
    const v1 = (await run(() => svc.publishHrPolicyVersion(hrAdmin(), policyId, upload("click-v1")))).currentVersion!.id;
    // Gap fix D3: the person has opened the file (a new acceptance needs it).
    await run(() => svc.downloadHrPolicyVersion(employee(), policyId, v1));

    // The first click's insert, not yet committed (and it writes no audit row of its own).
    const holder = holdTransaction(async (tx) => {
      await tx.hrPolicyAcknowledgement.create({ data: { policyId, versionId: v1, userId: ids.employee, ipAddress: "127.0.0.1" }, select: { id: true } });
    });
    await holder.held;
    // The second click reads no row (READ COMMITTED), so its insert waits on the first one's unique key, then loses with P2002.
    const second = run(() => acks.acknowledgeHrPolicy(employee(), policyId, { versionId: v1 })).then(
      (item) => item,
      (error: unknown) => error
    );
    await pause(200);
    holder.release();
    await holder.done;
    expect(await second).toMatchObject({ policyId, status: "ACKNOWLEDGED", acknowledgedVersion: 1, version: { id: v1 } });
    expect(await tenant.hrPolicyAcknowledgement.count({ where: { versionId: v1, userId: ids.employee } })).toBe(1);
    expect(await tenant.auditLog.count({ where: { action: "hr.policy_acknowledged", entityId: policyId } })).toBe(0);
    expect(JSON.stringify(await second)).not.toContain("127.0.0.1");
  });

  it("gap fix D3: accepting needs the file served first; two downloads at once record one open; then the accept is stored", async () => {
    const policyId = await newPolicy("Test opened policy");
    const v1 = (await run(() => svc.publishHrPolicyVersion(hrAdmin(), policyId, upload("open-v1")))).currentVersion!.id;
    await expect(run(() => acks.acknowledgeHrPolicy(employee(), policyId, { versionId: v1 }))).rejects.toMatchObject({ statusCode: 409, code: "POLICY_NOT_OPENED" });
    expect(await tenant.hrPolicyAcknowledgement.count({ where: { policyId } })).toBe(0);
    // Two tabs open it at the same moment: the unique key keeps one row, and the loser's download is still served (its P2002 is a
    // success inside its transaction, and its hr.policy_viewed row commits).
    const [a, b] = await Promise.all([
      run(() => svc.downloadHrPolicyVersion(employee(), policyId, v1)),
      run(() => svc.downloadHrPolicyVersion(employee(), policyId, v1))
    ]);
    expect(a.bytes.equals(pdf("open-v1")) && b.bytes.equals(pdf("open-v1"))).toBe(true);
    expect(await tenant.hrPolicyVersionOpen.count({ where: { versionId: v1, userId: ids.employee } })).toBe(1);
    expect(await tenant.auditLog.count({ where: { action: "hr.policy_viewed", entityId: policyId, actorId: ids.employee } })).toBe(2);
    const mine = (await run(() => acks.listMyHrPolicies(employee()))).policies.find((p) => p.policyId === policyId)!;
    expect(mine).toMatchObject({ status: "PENDING", opened: true });
    expect(await run(() => acks.acknowledgeHrPolicy(employee(), policyId, { versionId: v1 }))).toMatchObject({ status: "ACKNOWLEDGED", opened: true });
  });

  it("two first publishes of the privacy notice at once leave one notice row with versions 1 and 2", async () => {
    // A first publish needs no notice row yet: the run's _test database has none unless a file left one (files run one at a time).
    const stale = await tenant.hrCompanyPolicy.findMany({ where: { kind: "PRIVACY_NOTICE" }, select: { id: true } });
    for (const row of stale) {
      await tenant.hrPolicyAcknowledgement.deleteMany({ where: { policyId: row.id } });
      await tenant.hrCompanyPolicyVersion.deleteMany({ where: { policyId: row.id } });
      await tenant.hrCompanyPolicy.delete({ where: { id: row.id } });
    }
    const text = (n: number) => `Test notice ${n}. We keep the HR details we need to employ and pay you, and nothing more.`;
    const results = await Promise.all([
      run(() => notice.publishHrPrivacyNotice(hrAdmin(), { body: text(1), changeNote: null })),
      run(() => notice.publishHrPrivacyNotice(hrAdmin(), { body: text(2), changeNote: null }))
    ]);
    const rows = await tenant.hrCompanyPolicy.findMany({ where: { kind: "PRIVACY_NOTICE" }, select: { id: true, singletonKey: true, currentVersionId: true } });
    expect(rows).toHaveLength(1);
    policyIds.push(rows[0].id);
    expect(rows[0].singletonKey).toBe("PRIVACY_NOTICE");
    expect(results.map((r) => r.id)).toEqual([rows[0].id, rows[0].id]);
    const versions = await tenant.hrCompanyPolicyVersion.findMany({ where: { policyId: rows[0].id }, orderBy: { number: "asc" }, select: { id: true, number: true, body: true } });
    expect(versions.map((v) => v.number)).toEqual([1, 2]);
    expect(versions.map((v) => v.body).sort()).toEqual([text(1), text(2)]);
    expect(rows[0].currentVersionId).toBe(versions[1].id);
  });
});

describe("the tenant client", () => {
  it("the default tenant client never returns hrPolicyAcknowledgement.ipAddress", async () => {
    const policyId = await newPolicy("Test acknowledged policy");
    const detail = await run(() => svc.publishHrPolicyVersion(hrAdmin(), policyId, upload("ack")));
    const created = await tenant.hrPolicyAcknowledgement.create({ data: { policyId, versionId: detail.currentVersion!.id, userId: ids.employee, ipAddress: "192.0.2.10" } });
    expect(created).not.toHaveProperty("ipAddress");
    const read = await tenant.hrPolicyAcknowledgement.findFirstOrThrow({ where: { policyId } });
    expect(read).not.toHaveProperty("ipAddress");
    expect(read).toMatchObject({ policyId, userId: ids.employee });
    // It is stored: only a select that names it reads it.
    const named = await tenant.hrPolicyAcknowledgement.findFirstOrThrow({ where: { policyId }, select: { ipAddress: true } });
    expect(named.ipAddress).toBe("192.0.2.10");
    // And the HR views built on it carry no IP anywhere.
    const people = await run(() => svc.listHrPolicyPeople(hrAdmin(), policyId, { status: "acknowledged" }));
    expect(people.items.map((r) => r.person.id)).toEqual([ids.employee]);
    expect(JSON.stringify([people, await run(() => svc.getHrPolicy(hrAdmin(), policyId))])).not.toContain("192.0.2.10");
  });
});

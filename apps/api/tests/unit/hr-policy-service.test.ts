/**
 * HRMS phase 3b (plan 3b Task 4; D1, D4-D8, D12, D15): services/hr-policy-library/policy.service.ts, the
 * HR side of the policy library, against the in-memory tenant of tests/helpers/hr-change-world.ts, through
 * the REAL tenant context (runInTenant) and the REAL encrypted 3a store (a temp directory, the throwaway
 * HR_DATA_KEYS ring of vitest.config.ts). The HRMS gate and status are mocked with mutable switches, the
 * virus scanner is mocked to pass, and the store's write is wrapped so a test can act right after the file
 * is written (the in-transaction quota refusal).
 *
 * Invented people, sites, titles and files only: a minimal `%PDF-1.4` body carrying TS-PLAINTEXT-MARKER.
 * Acceptances are written straight into the world (Task 5 builds the accept path).
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, type HrChangeWorld, type RawStatement } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ coreOn: true, docsOn: true, quotaMb: 100 }));
const scan = vi.hoisted(() => ({ labels: [] as string[] }));
/** Runs once right after the store wrote a file (then disarms). */
const store = vi.hoisted(() => ({ afterWrite: null as null | (() => void) }));

// Storage phase B: the workspace storage meter lives in the control plane (storage-quota.test.ts covers it);
// these tests are about the write path, so every hold is granted.
vi.mock("../../src/services/storage-quota.service.js", () => ({
  holdWorkspaceStorage: vi.fn(async () => ({ settle: async () => undefined, release: async () => undefined })),
  recordWorkspaceStorage: vi.fn(async () => undefined),
  isStorageLimitReached: () => false
}));
vi.mock("../../src/services/hrms-settings.service.js", async () => {
  const { AppError: Err } = await import("../../src/middleware/error.js");
  const status = () => ({
    entitled: { core: true, documents: true, onboarding: false, offboarding: false, payroll: false },
    enabled: { core: gate.coreOn, documents: gate.coreOn && gate.docsOn, onboarding: false, offboarding: false, payroll: false },
    documentStorageMb: gate.quotaMb
  });
  return {
    assertHrmsModuleEnabled: vi.fn(async (module: string) => {
      if (!gate.coreOn) throw new Err(403, "People (HR) is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
      if (module === "documents" && !gate.docsOn) throw new Err(403, "HR documents is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
      return status();
    }),
    getHrmsStatus: vi.fn(async () => status()),
    isHrmsModuleOn: vi.fn(async (module: "core" | "documents") => status().enabled[module]),
    getHrmsSettings: vi.fn(async () => ({ checkerFallbackToSuperAdmin: false }))
  };
});

vi.mock("../../src/services/virus-scan.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/virus-scan.service.js")>();
  return {
    ...actual,
    assertUploadIsClean: vi.fn(async (_buffer: Buffer, label: string) => {
      scan.labels.push(label);
      return { scanned: true, clean: true };
    })
  };
});

vi.mock("../../src/services/hr-documents/document-store.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/hr-documents/document-store.js")>();
  return {
    ...actual,
    writeHrDocumentFile: vi.fn(async (...args: Parameters<typeof actual.writeHrDocumentFile>) => {
      const sealed = await actual.writeHrDocumentFile(...args);
      const hook = store.afterWrite;
      store.afterWrite = null;
      hook?.();
      return sealed;
    })
  };
});

/** The 3a decided notice (verify/reject) is never sent from these tests. */
vi.mock("../../src/services/hr-documents/document-notices.js", () => ({ noticeHrDocumentDecided: vi.fn(async () => undefined) }));

const svc = await import("../../src/services/hr-policy-library/policy.service.js");
const docs = await import("../../src/services/hr-documents/document.service.js");
const { setHrDocumentsDirForTests } = await import("../../src/services/hr-documents/document-store.js");
const { todayKeyFor } = await import("../../src/services/attendance-day-status.js");
const { serverTimezone } = await import("../../src/config/env.js");

const ORG = "3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b0d";
const MARKER = "TS-PLAINTEXT-MARKER";
const T_POLICY = "b1000000-0000-4000-8000-000000000001";
const SITE_A = "5a000000-0000-4000-8000-00000000000a";
const SITE_B = "5a000000-0000-4000-8000-00000000000b";
const TITLE = "Test leave policy";

let world: HrChangeWorld;
let client: Record<string, any>;
let raw: RawStatement[];
let calls: string[];
let storeDir: string;
let logged: string[];

const actor = (id: string, permissions: string[]) => ({ id, role: "X", permissions, ip: "10.0.0.9" });
const EMPLOYEE = () => actor("asha", permissionsOf("EMPLOYEE"));
const OTHER_SITE = () => actor("eve", permissionsOf("EMPLOYEE"));
const HR = () => actor("hal", permissionsOf("HR"));
const HR_ADMIN = () => actor("hana", permissionsOf("HR_ADMIN"));
const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);
const today = () => todayKeyFor(new Date(), null, serverTimezone);

const pdf = (tag = "one") => Buffer.from(`%PDF-1.4\n% ${MARKER} ${tag}\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n`, "latin1");
const upload = (tag = "one", fields: Record<string, unknown> = {}) => ({ buffer: pdf(tag), originalName: "Leave_policy_FINAL.pdf", fields });
const input = (over: Record<string, unknown> = {}) => ({ title: TITLE, description: "How leave works here.", scope: { employmentTypes: [], siteIds: [] }, ...over });

async function refusedWith(p: Promise<unknown>): Promise<AppError> {
  const error = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(AppError);
  return error as AppError;
}

async function storedFiles(): Promise<string[]> {
  const dir = path.join(storeDir, ORG);
  if (!fs.existsSync(dir)) return [];
  return fsp.readdir(dir);
}

/** Creates a policy and publishes `versions` versions of it as the HR admin. */
async function policyWith(versions: number, over: Record<string, unknown> = {}) {
  const created = await run(() => svc.createHrPolicy(HR_ADMIN(), input(over)));
  for (let i = 1; i <= versions; i += 1) await run(() => svc.publishHrPolicyVersion(HR_ADMIN(), created.id, upload(`v${i}`)));
  return created.id;
}

const policyRow = (id: string) => world.hrCompanyPolicy.find((p) => p.id === id)!;
const versionsOf = (id: string) => world.hrCompanyPolicyVersion.filter((v) => v.policyId === id).sort((a, b) => a.number - b.number);

function accept(policyId: string, versionId: string, userId: string) {
  world.hrPolicyAcknowledgement.push({ id: randomUUID(), policyId, versionId, userId, acknowledgedAt: new Date("2026-12-12T09:00:00Z"), ipAddress: "10.0.0.1" });
}

beforeAll(async () => {
  storeDir = await fsp.mkdtemp(path.join(os.tmpdir(), "hr-policy-service-"));
  setHrDocumentsDirForTests(storeDir);
});

afterAll(async () => {
  setHrDocumentsDirForTests(null);
  await fsp.rm(storeDir, { recursive: true, force: true });
});

beforeEach(async () => {
  gate.coreOn = true;
  gate.docsOn = true;
  gate.quotaMb = 100;
  scan.labels = [];
  store.afterWrite = null;
  await fsp.rm(path.join(storeDir, ORG), { recursive: true, force: true });
  world = emptyHrWorld();
  seedHrRoles(world);
  ({ client, raw, calls } = hrWorldClient(world));
  addHrUser(world, { id: "asha", role: "EMPLOYEE", name: "Asha Test", employmentType: "FULL_TIME", siteId: SITE_A });
  addHrUser(world, { id: "eve", role: "EMPLOYEE", name: "Eve Test", employmentType: "FULL_TIME", siteId: SITE_B });
  addHrUser(world, { id: "hal", role: "HR", name: "Hal Test", siteId: SITE_A });
  addHrUser(world, { id: "hana", role: "HR_ADMIN", name: "Hana Test" });
  world.attendanceSite.push({ id: SITE_A, name: "Test Site A" }, { id: SITE_B, name: "Test Site B" });
  world.hrDocumentType.push({
    id: T_POLICY,
    code: "COMPANY_POLICY",
    name: "Company policy",
    category: "POLICY_ACK",
    description: null,
    uploadNotice: null,
    employeeCanUpload: false,
    requiresVerification: false,
    hasExpiry: false,
    maskedCopyOnly: false,
    sensitive: false,
    retentionYearsAfterExit: 8,
    sortOrder: 200,
    archivedAt: null,
    updatedById: null,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    updatedAt: new Date("2026-12-01T00:00:00Z")
  });
  logged = [];
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("create and publish", () => {
  it("HR_ADMIN creates a policy (no version: nobody counted as pending), publishes v1 from a PDF, then v2; numbers 1 and 2; currentVersionId follows", async () => {
    const created = await run(() => svc.createHrPolicy(HR_ADMIN(), input()));
    expect(created).toMatchObject({
      kind: "POLICY",
      title: TITLE,
      description: "How leave works here.",
      scope: { employmentTypes: [], siteIds: [] },
      archived: false,
      currentVersion: null,
      can: { edit: true, publish: true, archive: true }
    });
    expect(created.counts).toEqual({ inScope: 4, acknowledged: 0, pending: 0 });

    const v1 = await run(() => svc.publishHrPolicyVersion(HR_ADMIN(), created.id, upload("v1", { changeNote: "First version." })));
    expect(v1.versions.map((v) => v.number)).toEqual([1]);
    expect(v1.currentVersion).toMatchObject({ number: 1, changeNote: "First version.", body: null, publishedBy: { id: "hana", name: "Hana Test", avatarUrl: null } });
    expect(v1.counts).toEqual({ inScope: 4, acknowledged: 0, pending: 4 });
    expect(policyRow(created.id).currentVersionId).toBe(versionsOf(created.id)[0].id);

    const v2 = await run(() => svc.publishHrPolicyVersion(HR_ADMIN(), created.id, upload("v2")));
    expect(v2.versions.map((v) => v.number)).toEqual([2, 1]);
    expect(v2.currentVersion?.number).toBe(2);
    expect(v2.currentVersion?.changeNote).toBeNull();
    expect(policyRow(created.id).currentVersionId).toBe(versionsOf(created.id)[1].id);
    // The fixed scanner label (D2), never the uploader's file name.
    expect(scan.labels).toEqual(["HR policy", "HR policy"]);
    expect(JSON.stringify([world.auditLog, logged])).not.toContain("Leave_policy_FINAL");
    expect(world.auditLog.map((a) => a.action)).toEqual(["hr.policy_created", "hr.policy_version_published", "hr.policy_version_published"]);
    expect(world.auditLog[2]).toMatchObject({ actorId: "hana", entity: "HrCompanyPolicy", entityId: created.id, ipAddress: "10.0.0.9" });
    expect(world.auditLog[2].metadata).toEqual({ policyId: created.id, versionId: versionsOf(created.id)[1].id, number: 2 });
  });

  it("the policy file is an HrDocument row with userId null, NOT_REQUIRED, typeId COMPANY_POLICY, fileName from the title, ciphertext on disk", async () => {
    const id = await policyWith(1);
    const version = versionsOf(id)[0];
    const row = world.hrDocument.find((d) => d.id === version.documentId)!;
    expect(row).toMatchObject({
      userId: null,
      preJoinerId: null,
      typeId: T_POLICY,
      status: "NOT_REQUIRED",
      fileName: `test-leave-policy-${today()}.pdf`,
      mime: "application/pdf",
      sizeBytes: pdf("v1").length,
      uploadedById: "hana",
      storageKey: `${ORG}/${row.id}.bin`
    });
    expect(row.dataKeyEnc).toEqual(expect.any(String));
    expect(row.sha256).toMatch(/^[0-9a-f]{64}$/);
    const onDisk = await fsp.readFile(path.join(storeDir, ORG, `${row.id}.bin`));
    expect(onDisk.includes(Buffer.from(MARKER))).toBe(false);
    // The view carries the file's metadata, never its storage columns.
    const detail = await run(() => svc.getHrPolicy(HR(), id));
    expect(detail.currentVersion?.file).toEqual({ fileName: `test-leave-policy-${today()}.pdf`, mime: "application/pdf", sizeBytes: pdf("v1").length });
    expect(JSON.stringify(detail)).not.toMatch(/storageKey|dataKeyEnc|sha256/);
  });

  it("3a paths never serve a policy file: person lists, the queue, /documents/:id/download, verify, reject, delete and purge all answer 404 (D1)", async () => {
    const id = await policyWith(1);
    const documentId = versionsOf(id)[0].documentId as string;
    // The publisher is the uploader, but no person's list shows it, and the queue never does.
    expect(await run(() => docs.listHrDocuments(HR(), "hana", "hr", {}))).toEqual([]);
    expect(await run(() => docs.listHrDocuments(HR_ADMIN(), "hana", "self", {}))).toEqual([]);
    expect((await run(() => docs.listHrDocumentQueue(HR(), {}))).items).toEqual([]);
    for (const attempt of [
      () => docs.downloadHrDocument(HR_ADMIN(), documentId),
      () => docs.downloadHrDocument(HR(), documentId),
      () => docs.verifyHrDocument(HR(), documentId),
      () => docs.rejectHrDocument(HR(), documentId, { reason: "Not a readable copy of the file." }),
      () => docs.deleteHrDocument(HR_ADMIN(), documentId),
      () => docs.hrDocumentPurgeTarget(HR_ADMIN(), documentId)
    ]) {
      const error = await refusedWith(run(attempt));
      expect(error).toMatchObject({ statusCode: 404, code: "HR_DOCUMENT_NOT_FOUND" });
    }
    expect(world.hrDocument.find((d) => d.id === documentId)).toMatchObject({ deletedAt: null, purgedAt: null, status: "NOT_REQUIRED" });
  });
});

describe("gates", () => {
  it("HR (no hr:config) gets 403 on every write; an EMPLOYEE gets 403 on the admin list", async () => {
    const id = await policyWith(1);
    for (const attempt of [
      () => svc.createHrPolicy(HR(), input({ title: "Another test policy" })),
      () => svc.updateHrPolicy(HR(), id, input({ title: "Renamed test policy" })),
      () => svc.setHrPolicyArchived(HR(), id, { archived: true }),
      () => svc.publishHrPolicyVersion(HR(), id, upload("v2")),
      () => svc.hrPolicyScopeOptions(HR())
    ]) {
      const error = await refusedWith(run(attempt));
      expect(error).toMatchObject({ statusCode: 403, code: "HR_POLICY_FORBIDDEN", message: "You can't change HR policies." });
    }
    for (const attempt of [() => svc.listHrPolicies(EMPLOYEE(), {}), () => svc.getHrPolicy(EMPLOYEE(), id), () => svc.listHrPolicyPeople(EMPLOYEE(), id, { status: "pending" })]) {
      expect(await refusedWith(run(attempt))).toMatchObject({ statusCode: 403, code: "HR_POLICY_FORBIDDEN" });
    }
    // HR reads; its view offers no write.
    const [view] = await run(() => svc.listHrPolicies(HR(), {}));
    expect(view.can).toEqual({ edit: false, publish: false, archive: false });
    expect(versionsOf(id)).toHaveLength(1);
    expect(world.hrCompanyPolicy).toHaveLength(1);
  });

  it("hr:config alone reads the library and a policy's page (aggregate counts), but not who has accepted (names stay hr:view)", async () => {
    const id = await policyWith(1);
    const configOnly = () => actor("hana", ["hr:config"]);
    expect((await run(() => svc.listHrPolicies(configOnly(), {}))).map((p) => p.id)).toEqual([id]);
    expect(await run(() => svc.getHrPolicy(configOnly(), id))).toMatchObject({ id, counts: { inScope: 4, pending: 4 }, can: { edit: true, publish: true, archive: true } });
    expect(await refusedWith(run(() => svc.listHrPolicyPeople(configOnly(), id, { status: "pending" })))).toMatchObject({ statusCode: 403, code: "HR_POLICY_FORBIDDEN" });
  });

  it("documents switched off: writes are 403 HRMS_MODULE_OFF, the HR list and people list still answer (D8)", async () => {
    const id = await policyWith(1);
    gate.docsOn = false;
    for (const attempt of [
      () => svc.createHrPolicy(HR_ADMIN(), input({ title: "Another test policy" })),
      () => svc.updateHrPolicy(HR_ADMIN(), id, input({ title: "Renamed test policy" })),
      () => svc.setHrPolicyArchived(HR_ADMIN(), id, { archived: true }),
      () => svc.publishHrPolicyVersion(HR_ADMIN(), id, upload("v2"))
    ]) {
      expect(await refusedWith(run(attempt))).toMatchObject({ statusCode: 403, code: "HRMS_MODULE_OFF" });
    }
    const [view] = await run(() => svc.listHrPolicies(HR_ADMIN(), {}));
    expect(view).toMatchObject({ id, counts: { pending: 4 }, can: { edit: false, publish: false, archive: false } });
    expect((await run(() => svc.listHrPolicyPeople(HR(), id, { status: "pending" }))).items).toHaveLength(4);
    // The download has no module gate either.
    const v1 = versionsOf(id)[0];
    expect((await run(() => svc.downloadHrPolicyVersion(EMPLOYEE(), id, v1.id))).bytes.equals(pdf("v1"))).toBe(true);
    expect(await storedFiles()).toHaveLength(1);
  });
});

describe("audience counts", () => {
  it("counts: in-scope active people only; a deactivated pending person leaves the count; a new joiner in scope is pending at once (Review Focus 5)", async () => {
    addHrUser(world, { id: "gina", role: "EMPLOYEE", name: "Gina Test", siteId: SITE_A });
    addHrUser(world, { id: "bot", role: "EMPLOYEE", name: "Agent Test", siteId: SITE_A, isAgent: true });
    addHrUser(world, { id: "left", role: "EMPLOYEE", name: "Left Test", siteId: SITE_A, status: "INACTIVE" });
    const id = await policyWith(1, { scope: { employmentTypes: [], siteIds: [SITE_A] } });
    const v1 = versionsOf(id)[0];
    accept(id, v1.id, "asha");
    // A leaver's acceptance stays in the table and never counts.
    accept(id, v1.id, "left");
    const count = async () => (await run(() => svc.getHrPolicy(HR(), id))).counts;
    // asha, hal and gina are at site A; eve is not, hana has no site, the agent and the leaver never count.
    expect(await count()).toEqual({ inScope: 3, acknowledged: 1, pending: 2 });

    world.user.find((u) => u.id === "gina")!.status = "INACTIVE";
    expect(await count()).toEqual({ inScope: 2, acknowledged: 1, pending: 1 });

    addHrUser(world, { id: "nina", role: "EMPLOYEE", name: "Nina Test", siteId: SITE_A });
    expect(await count()).toEqual({ inScope: 3, acknowledged: 1, pending: 2 });
    // A move into the policy's site is counted on the next read too.
    world.user.find((u) => u.id === "eve")!.siteId = SITE_A;
    expect(await count()).toEqual({ inScope: 4, acknowledged: 1, pending: 3 });

    // A new version asks everyone again: the v1 acceptance no longer counts.
    await run(() => svc.publishHrPolicyVersion(HR_ADMIN(), id, upload("v2")));
    expect(await count()).toEqual({ inScope: 4, acknowledged: 0, pending: 4 });
  });

  it("an archived policy counts nobody as pending, keeps its versions and acknowledgements readable, and refuses a new version", async () => {
    const id = await policyWith(2);
    const [v1, v2] = versionsOf(id);
    accept(id, v1.id, "eve");
    accept(id, v2.id, "asha");
    const archived = await run(() => svc.setHrPolicyArchived(HR_ADMIN(), id, { archived: true }));
    expect(archived).toMatchObject({ archived: true, counts: { inScope: 4, acknowledged: 1, pending: 0 }, can: { edit: true, publish: false, archive: true } });
    expect(world.auditLog.at(-1)).toMatchObject({ action: "hr.policy_archived", metadata: { policyId: id } });

    // Out of the default list, in the archived one.
    expect(await run(() => svc.listHrPolicies(HR(), {}))).toEqual([]);
    expect((await run(() => svc.listHrPolicies(HR(), { includeArchived: "true" }))).map((p) => p.id)).toEqual([id]);
    const detail = await run(() => svc.getHrPolicy(HR(), id));
    expect(detail.versions.map((v) => v.number)).toEqual([2, 1]);
    expect((await run(() => svc.listHrPolicyPeople(HR(), id, { status: "pending" }))).items).toEqual([]);
    const accepted = await run(() => svc.listHrPolicyPeople(HR(), id, { status: "acknowledged" }));
    expect(accepted.items).toEqual([{ person: { id: "asha", name: "Asha Test", avatarUrl: null }, status: "ACKNOWLEDGED", acknowledgedAt: "2026-12-12T09:00:00.000Z", acknowledgedVersion: 2 }]);

    const files = await storedFiles();
    const refused = await refusedWith(run(() => svc.publishHrPolicyVersion(HR_ADMIN(), id, upload("v3"))));
    expect(refused).toMatchObject({ statusCode: 409, code: "HR_POLICY_ARCHIVED" });
    expect(await storedFiles()).toEqual(files);
    expect(versionsOf(id)).toHaveLength(2);

    // Archiving twice changes and audits nothing; restoring asks again.
    const audits = world.auditLog.length;
    await run(() => svc.setHrPolicyArchived(HR_ADMIN(), id, { archived: true }));
    expect(world.auditLog).toHaveLength(audits);
    const restored = await run(() => svc.setHrPolicyArchived(HR_ADMIN(), id, { archived: false }));
    expect(restored.counts).toEqual({ inScope: 4, acknowledged: 1, pending: 3 });
    expect(world.auditLog.at(-1)).toMatchObject({ action: "hr.policy_restored", metadata: { policyId: id } });
  });
});

describe("restoring a policy a site delete left with no site", () => {
  it("is refused (409 HR_POLICY_SCOPE_REQUIRED) while the stored site list is an empty array; a deliberate \"everyone\" edit writes NULL and clears the block", async () => {
    const id = await policyWith(1, { scope: { employmentTypes: [], siteIds: [SITE_A] } });
    // What policy-scope-sites.service.ts leaves behind when the policy's last site is deleted: [] (NOT null) and archived.
    Object.assign(policyRow(id), { scopeSiteIds: [], archivedAt: new Date("2026-12-01T00:00:00Z") });
    const audits = world.auditLog.length;
    const refused = await refusedWith(run(() => svc.setHrPolicyArchived(HR_ADMIN(), id, { archived: false })));
    expect(refused).toMatchObject({ statusCode: 409, code: "HR_POLICY_SCOPE_REQUIRED", message: "Choose who this policy applies to before you restore it." });
    expect(policyRow(id).archivedAt).toEqual(new Date("2026-12-01T00:00:00Z"));
    expect(world.auditLog).toHaveLength(audits);

    // Choosing "everyone" on purpose is a change (stored [] -> NULL), even though both read as no sites.
    await run(() => svc.updateHrPolicy(HR_ADMIN(), id, input({ scope: { employmentTypes: [], siteIds: [] } })));
    expect(policyRow(id).scopeSiteIds).toBeNull();
    expect(world.auditLog.at(-1)).toMatchObject({ action: "hr.policy_updated", metadata: { policyId: id, fields: ["scope"] } });
    const restored = await run(() => svc.setHrPolicyArchived(HR_ADMIN(), id, { archived: false }));
    expect(restored.archived).toBe(false);
    expect(world.auditLog.at(-1)).toMatchObject({ action: "hr.policy_restored", metadata: { policyId: id } });
  });

  it("choosing a site instead also clears the block", async () => {
    const id = await policyWith(1, { scope: { employmentTypes: [], siteIds: [SITE_A] } });
    Object.assign(policyRow(id), { scopeSiteIds: [], archivedAt: new Date("2026-12-01T00:00:00Z") });
    await run(() => svc.updateHrPolicy(HR_ADMIN(), id, input({ scope: { employmentTypes: [], siteIds: [SITE_B] } })));
    expect((await run(() => svc.setHrPolicyArchived(HR_ADMIN(), id, { archived: false }))).archived).toBe(false);
  });
});

describe("downloadHrPolicyVersion", () => {
  it("hr:config alone (who manages the library) downloads any version, old and archived included", async () => {
    const id = await policyWith(2);
    const [v1] = versionsOf(id);
    const CONFIG_ONLY = () => actor("hana", ["hr:config"]);
    expect((await run(() => svc.downloadHrPolicyVersion(CONFIG_ONLY(), id, v1.id))).bytes.equals(pdf("v1"))).toBe(true);
    await run(() => svc.setHrPolicyArchived(HR_ADMIN(), id, { archived: true }));
    expect((await run(() => svc.downloadHrPolicyVersion(CONFIG_ONLY(), id, v1.id))).bytes.equals(pdf("v1"))).toBe(true);
    expect(world.auditLog.at(-1)).toMatchObject({ action: "hr.policy_viewed", actorId: "hana", metadata: { policyId: id, versionId: v1.id } });
  });

  it("an employee downloads only the current version of a policy that applies to them; an old version, another site's policy and an archived one are 404; HR downloads any version; each download audits hr.policy_viewed first", async () => {
    const id = await policyWith(2, { scope: { employmentTypes: [], siteIds: [SITE_A] } });
    const [v1, v2] = versionsOf(id);

    const mine = await run(() => svc.downloadHrPolicyVersion(EMPLOYEE(), id, v2.id));
    expect(mine.bytes.equals(pdf("v2"))).toBe(true);
    expect(mine).toMatchObject({ mime: "application/pdf", fileName: `test-leave-policy-${today()}.pdf` });
    expect(world.auditLog.at(-1)).toMatchObject({ action: "hr.policy_viewed", actorId: "asha", entity: "HrCompanyPolicy", entityId: id, metadata: { policyId: id, versionId: v2.id } });

    const notFound = { statusCode: 404, code: "HR_POLICY_NOT_FOUND", message: "Policy not found." };
    const audits = world.auditLog.length;
    expect(await refusedWith(run(() => svc.downloadHrPolicyVersion(EMPLOYEE(), id, v1.id)))).toMatchObject(notFound);
    expect(await refusedWith(run(() => svc.downloadHrPolicyVersion(OTHER_SITE(), id, v2.id)))).toMatchObject(notFound);
    expect(await refusedWith(run(() => svc.downloadHrPolicyVersion(EMPLOYEE(), id, randomUUID())))).toMatchObject(notFound);
    expect(await refusedWith(run(() => svc.downloadHrPolicyVersion(EMPLOYEE(), randomUUID(), v2.id)))).toMatchObject(notFound);
    // A deactivated person is no longer asked, so no longer served.
    world.user.find((u) => u.id === "asha")!.status = "INACTIVE";
    expect(await refusedWith(run(() => svc.downloadHrPolicyVersion(EMPLOYEE(), id, v2.id)))).toMatchObject(notFound);
    world.user.find((u) => u.id === "asha")!.status = "ACTIVE";
    expect(world.auditLog).toHaveLength(audits);

    // HR reads any version, archived included.
    await run(() => svc.setHrPolicyArchived(HR_ADMIN(), id, { archived: true }));
    expect(await refusedWith(run(() => svc.downloadHrPolicyVersion(EMPLOYEE(), id, v2.id)))).toMatchObject(notFound);
    const old = await run(() => svc.downloadHrPolicyVersion(HR(), id, v1.id));
    expect(old.bytes.equals(pdf("v1"))).toBe(true);
    expect(world.auditLog.at(-1)).toMatchObject({ action: "hr.policy_viewed", actorId: "hal", metadata: { policyId: id, versionId: v1.id } });

    // 3a D13: a view that cannot be recorded does not happen.
    const create = client.auditLog.create;
    client.auditLog.create = async () => {
      throw new Error("audit down");
    };
    await expect(run(() => svc.downloadHrPolicyVersion(HR(), id, v1.id))).rejects.toThrow("audit down");
    client.auditLog.create = create;
  });

  it("a version whose document row has an owner or a pre-joiner, is deleted or purged, or is not of the COMPANY_POLICY type, is the same 404 (fail closed, D1)", async () => {
    const id = await policyWith(1);
    const v1 = versionsOf(id)[0];
    const row = world.hrDocument.find((d) => d.id === v1.documentId)!;
    const notFound = { statusCode: 404, code: "HR_POLICY_NOT_FOUND" };
    const refuse = async (change: Record<string, unknown>) => {
      const before = { ...row };
      Object.assign(row, change);
      expect(await refusedWith(run(() => svc.downloadHrPolicyVersion(HR(), id, v1.id)))).toMatchObject(notFound);
      Object.assign(row, before);
    };
    await refuse({ userId: "asha" });
    await refuse({ preJoinerId: randomUUID() });
    await refuse({ deletedAt: new Date() });
    await refuse({ purgedAt: new Date() });
    await refuse({ typeId: randomUUID() });
    expect(world.auditLog.filter((a) => a.action === "hr.policy_viewed")).toHaveLength(0);
    // Untouched, it downloads.
    expect((await run(() => svc.downloadHrPolicyVersion(HR(), id, v1.id))).bytes.equals(pdf("v1"))).toBe(true);
  });
});

describe("quota", () => {
  it("the publish quota check refuses over the workspace quota and removes the written file (Review Focus 4)", async () => {
    const id = await policyWith(0);
    // Early: a quota of 0 and a full workspace refuse before anything is written.
    gate.quotaMb = 0;
    expect(await refusedWith(run(() => svc.publishHrPolicyVersion(HR_ADMIN(), id, upload())))).toMatchObject({ statusCode: 409, code: "HR_STORAGE_NONE" });
    gate.quotaMb = 1;
    world.hrDocument.push({ id: randomUUID(), userId: "asha", typeId: T_POLICY, fileName: "x.pdf", mime: "application/pdf", sizeBytes: 1024 * 1024, status: "VERIFIED", uploadedById: "asha", purgedAt: null, deletedAt: new Date() });
    expect(await refusedWith(run(() => svc.publishHrPolicyVersion(HR_ADMIN(), id, upload())))).toMatchObject({ statusCode: 409, code: "HR_STORAGE_FULL" });
    expect(await storedFiles()).toEqual([]);

    // Under the lock: usage grew after the early check (another upload committed), so the file this publish wrote goes.
    world.hrDocument.pop();
    store.afterWrite = () => {
      world.hrDocument.push({ id: randomUUID(), userId: "eve", typeId: T_POLICY, fileName: "y.pdf", mime: "application/pdf", sizeBytes: 1024 * 1024 - 10, status: "VERIFIED", uploadedById: "eve", purgedAt: null, deletedAt: null });
    };
    const before = world.hrDocument.length;
    expect(await refusedWith(run(() => svc.publishHrPolicyVersion(HR_ADMIN(), id, upload())))).toMatchObject({ statusCode: 409, code: "HR_STORAGE_FULL" });
    expect(await storedFiles()).toEqual([]);
    expect(world.hrDocument).toHaveLength(before + 1); // the other upload's row only
    expect(versionsOf(id)).toHaveLength(0);
    expect(policyRow(id).currentVersionId).toBeNull();
    expect(world.auditLog.filter((a) => a.action === "hr.policy_version_published")).toHaveLength(0);
    // Gap fix D1: neither refusal leaves bytes reserved.
    expect(world.hrStorageReservation).toEqual([]);
  });

  it("a policy archived after the early check is refused under its lock: 409 HR_POLICY_ARCHIVED, no stored file, no version", async () => {
    const id = await policyWith(0);
    store.afterWrite = () => {
      policyRow(id).archivedAt = new Date();
    };
    expect(await refusedWith(run(() => svc.publishHrPolicyVersion(HR_ADMIN(), id, upload())))).toMatchObject({ statusCode: 409, code: "HR_POLICY_ARCHIVED" });
    expect(await storedFiles()).toEqual([]);
    // Gap fix D1: the refused transaction's reservation is released.
    expect(world.hrStorageReservation).toEqual([]);
    expect(versionsOf(id)).toHaveLength(0);
    expect(world.hrDocument).toHaveLength(0);
    expect(policyRow(id).currentVersionId).toBeNull();
  });

  it("the self-upload cap never applies to a publish: an HR admin holding 200 MB of their own uploads still publishes (D13)", async () => {
    const id = await policyWith(0);
    gate.quotaMb = 10_000;
    world.hrDocument.push({ id: randomUUID(), userId: "hana", typeId: T_POLICY, fileName: "own.pdf", mime: "application/pdf", sizeBytes: 200 * 1024 * 1024, status: "VERIFIED", uploadedById: "hana", purgedAt: null, deletedAt: null });
    const detail = await run(() => svc.publishHrPolicyVersion(HR_ADMIN(), id, upload()));
    expect(detail.currentVersion?.number).toBe(1);
  });

  it("a lost version-number race (P2002) is 409 HR_REQUEST_BUSY and removes the file; a failed re-read after the commit still answers the version", async () => {
    const id = await policyWith(1);
    const findFirst = client.hrCompanyPolicyVersion.findFirst;
    // As if the max read missed a committed v1: the insert of number 1 loses on (policyId, number).
    client.hrCompanyPolicyVersion.findFirst = async () => null;
    expect(await refusedWith(run(() => svc.publishHrPolicyVersion(HR_ADMIN(), id, upload("v2"))))).toMatchObject({ statusCode: 409, code: "HR_REQUEST_BUSY" });
    client.hrCompanyPolicyVersion.findFirst = findFirst;
    expect(await storedFiles()).toHaveLength(1);
    expect(versionsOf(id)).toHaveLength(1);

    // After the commit nothing turns the publish into a 500 or a 404: a minimal view from what was written.
    const findMany = client.hrCompanyPolicyVersion.findMany;
    client.hrCompanyPolicyVersion.findMany = async () => {
      throw new Error("read failed");
    };
    const detail = await run(() => svc.publishHrPolicyVersion(HR_ADMIN(), id, upload("v2", { changeNote: "Second version." })));
    client.hrCompanyPolicyVersion.findMany = findMany;
    expect(versionsOf(id)).toHaveLength(2);
    expect(detail).toMatchObject({
      id,
      title: TITLE,
      currentVersion: { id: versionsOf(id)[1].id, number: 2, changeNote: "Second version.", publishedBy: null, file: { fileName: `test-leave-policy-${today()}.pdf`, mime: "application/pdf" } },
      can: { edit: false, publish: false, archive: false }
    });
    expect(detail.versions).toHaveLength(1);
    expect(logged.some((l) => l.includes(`[hr-policies] publish on ${id} is stored`))).toBe(true);
  });

  it("a missing COMPANY_POLICY type is 500 HR_POLICY_TYPE_MISSING and writes nothing; the type is found by its code, not its name", async () => {
    const id = await policyWith(0);
    world.hrDocumentType[0].name = "Company policy (policy library)";
    await run(() => svc.publishHrPolicyVersion(HR_ADMIN(), id, upload()));
    world.hrDocumentType[0].code = null;
    const refused = await refusedWith(run(() => svc.publishHrPolicyVersion(HR_ADMIN(), id, upload("v2"))));
    expect(refused).toMatchObject({ statusCode: 500, code: "HR_POLICY_TYPE_MISSING" });
    expect(await storedFiles()).toHaveLength(1);
  });
});

describe("validation and audit", () => {
  it("a scope naming an unknown site is 422; audit rows carry ids (and field names) only, never the title", async () => {
    const stranger = randomUUID();
    const refused = await refusedWith(run(() => svc.createHrPolicy(HR_ADMIN(), input({ scope: { employmentTypes: [], siteIds: [SITE_A, stranger] } }))));
    expect(refused).toMatchObject({ statusCode: 422, code: "UNKNOWN_SITE", message: "Choose work sites from the list." });
    expect(JSON.stringify(refused)).not.toContain(stranger);
    expect(refused.details).toBeUndefined();
    expect(world.hrCompanyPolicy).toHaveLength(0);

    const created = await run(() => svc.createHrPolicy(HR_ADMIN(), input({ scope: { employmentTypes: ["FULL_TIME"], siteIds: [SITE_A.toUpperCase()] } })));
    expect(created.scope).toEqual({ employmentTypes: ["FULL_TIME"], siteIds: [SITE_A] });
    expect(await refusedWith(run(() => svc.updateHrPolicy(HR_ADMIN(), created.id, input({ scope: { employmentTypes: [], siteIds: [stranger] } }))))).toMatchObject({
      statusCode: 422,
      code: "UNKNOWN_SITE"
    });

    const updated = await run(() => svc.updateHrPolicy(HR_ADMIN(), created.id, input({ title: "Test travel policy", scope: { employmentTypes: [], siteIds: [] } })));
    expect(updated).toMatchObject({ title: "Test travel policy", description: "How leave works here.", scope: { employmentTypes: [], siteIds: [] } });
    expect(policyRow(created.id)).toMatchObject({ scopeEmploymentTypes: null, scopeSiteIds: null, updatedById: "hana" });
    // An edit that changes nothing writes nothing.
    await run(() => svc.updateHrPolicy(HR_ADMIN(), created.id, input({ title: "Test travel policy", scope: { employmentTypes: [], siteIds: [] } })));
    expect(world.auditLog.map((a) => [a.action, a.metadata])).toEqual([
      ["hr.policy_created", { policyId: created.id }],
      ["hr.policy_updated", { policyId: created.id, fields: ["title", "scope"] }]
    ]);
    await run(() => svc.publishHrPolicyVersion(HR_ADMIN(), created.id, upload("v1", { changeNote: "Changed the travel rules." })));
    const everything = JSON.stringify([world.auditLog, logged]);
    for (const text of [TITLE, "Test travel policy", "How leave works here.", "Changed the travel rules.", "test-travel-policy"]) expect(everything).not.toContain(text);
  });

  it("a taken title is 409 HR_POLICY_EXISTS (case-insensitively, on create and on rename); the privacy notice row is refused with HR_POLICY_KIND", async () => {
    const id = await policyWith(0);
    expect(await refusedWith(run(() => svc.createHrPolicy(HR_ADMIN(), input({ title: TITLE.toUpperCase() }))))).toMatchObject({ statusCode: 409, code: "HR_POLICY_EXISTS" });
    const other = await run(() => svc.createHrPolicy(HR_ADMIN(), input({ title: "Test travel policy" })));
    expect(await refusedWith(run(() => svc.updateHrPolicy(HR_ADMIN(), other.id, input())))).toMatchObject({ statusCode: 409, code: "HR_POLICY_EXISTS" });

    world.hrCompanyPolicy.push({
      id: "notice",
      kind: "PRIVACY_NOTICE",
      singletonKey: "PRIVACY_NOTICE",
      title: "HR privacy notice",
      description: null,
      scopeEmploymentTypes: null,
      scopeSiteIds: null,
      currentVersionId: null,
      archivedAt: null,
      createdById: "hana",
      updatedById: null,
      createdAt: new Date(),
      updatedAt: new Date()
    });
    const kind = { statusCode: 422, code: "HR_POLICY_KIND", message: "Edit the privacy notice from its own card." };
    expect(await refusedWith(run(() => svc.updateHrPolicy(HR_ADMIN(), "notice", input({ title: "Renamed notice" }))))).toMatchObject(kind);
    expect(await refusedWith(run(() => svc.setHrPolicyArchived(HR_ADMIN(), "notice", { archived: true })))).toMatchObject(kind);
    expect(await refusedWith(run(() => svc.publishHrPolicyVersion(HR_ADMIN(), "notice", upload())))).toMatchObject(kind);
    // The notice is not in the policy list, but its detail page reads through getHrPolicy.
    expect((await run(() => svc.listHrPolicies(HR(), {}))).map((p) => p.id).sort()).toEqual([id, other.id].sort());
    expect(await run(() => svc.getHrPolicy(HR(), "notice"))).toMatchObject({ kind: "PRIVACY_NOTICE", can: { edit: false, publish: false, archive: false }, versions: [] });
    expect(await refusedWith(run(() => svc.getHrPolicy(HR(), randomUUID())))).toMatchObject({ statusCode: 404, code: "HR_POLICY_NOT_FOUND" });
  });

  it("hrPolicyScopeOptions lists every site by id and name for hr:config", async () => {
    expect(await run(() => svc.hrPolicyScopeOptions(HR_ADMIN()))).toEqual({
      sites: [
        { id: SITE_A, name: "Test Site A" },
        { id: SITE_B, name: "Test Site B" }
      ]
    });
  });
});

describe("listHrPolicyPeople", () => {
  it("listHrPolicyPeople pages by name with a stable cursor and refuses a cursor naming someone outside the list", async () => {
    addHrUser(world, { id: "zed", role: "EMPLOYEE", name: "Aaron Test", siteId: SITE_A });
    addHrUser(world, { id: "bob", role: "EMPLOYEE", name: "Bina Test", siteId: SITE_A });
    const id = await policyWith(1, { scope: { employmentTypes: [], siteIds: [SITE_A] } });
    accept(id, versionsOf(id)[0].id, "bob");

    const first = await run(() => svc.listHrPolicyPeople(HR(), id, { status: "pending", take: "2" }));
    expect(first.items.map((r) => r.person.name)).toEqual(["Aaron Test", "Asha Test"]);
    expect(first.items[0]).toEqual({ person: { id: "zed", name: "Aaron Test", avatarUrl: null }, status: "PENDING", acknowledgedAt: null, acknowledgedVersion: null });
    expect(first.nextCursor).toBe("asha");
    const second = await run(() => svc.listHrPolicyPeople(HR(), id, { status: "pending", take: "2", cursor: first.nextCursor }));
    expect(second).toEqual({ items: [{ person: { id: "hal", name: "Hal Test", avatarUrl: null }, status: "PENDING", acknowledgedAt: null, acknowledgedVersion: null }], nextCursor: null });

    const accepted = await run(() => svc.listHrPolicyPeople(HR(), id, { status: "acknowledged" }));
    expect(accepted.items.map((r) => r.person.id)).toEqual(["bob"]);

    // eve is at another site: not in the list, so not a cursor.
    expect(await refusedWith(run(() => svc.listHrPolicyPeople(HR(), id, { status: "pending", cursor: "eve" })))).toMatchObject({ statusCode: 422, code: "HR_CURSOR_INVALID" });
    // bob accepted: not in the pending list either.
    expect(await refusedWith(run(() => svc.listHrPolicyPeople(HR(), id, { status: "pending", cursor: "bob" })))).toMatchObject({ statusCode: 422, code: "HR_CURSOR_INVALID" });
    await expect(run(() => svc.listHrPolicyPeople(HR(), id, {}))).rejects.toThrow();
    await expect(run(() => svc.listHrPolicyPeople(HR(), id, { status: "pending", take: "51" }))).rejects.toThrow();
    expect(await refusedWith(run(() => svc.listHrPolicyPeople(HR(), randomUUID(), { status: "pending" })))).toMatchObject({ statusCode: 404, code: "HR_POLICY_NOT_FOUND" });
    // A policy with no version yet asks nobody.
    const fresh = await run(() => svc.createHrPolicy(HR_ADMIN(), input({ title: "Test fresh policy" })));
    expect((await run(() => svc.listHrPolicyPeople(HR(), fresh.id, { status: "pending" }))).items).toEqual([]);
  });
});

describe("lock order", () => {
  it("a publish locks the policy row FOR UPDATE before any User row", async () => {
    const id = await policyWith(0);
    raw.length = 0;
    calls.length = 0;
    await run(() => svc.publishHrPolicyVersion(HR_ADMIN(), id, upload()));
    // Gap fix D1: the storage reservation is its own earlier transaction (the meter row only), before the file is written.
    expect(calls.filter((c) => c === "$transaction")).toHaveLength(2);
    expect(raw.findIndex((s) => s.sql.includes("`HrStorageMeter`"))).toBe(0);
    // The lock is the FIRST call inside the storing transaction: before the document insert and anything else.
    const inTx = calls.slice(calls.lastIndexOf("$transaction") + 1);
    expect(inTx[0]).toBe("$queryRaw");
    expect(inTx.indexOf("$queryRaw")).toBeLessThan(inTx.indexOf("hrDocument.create"));
    // The reservation is deleted in the same commit as the rows.
    expect(inTx).toContain("hrStorageReservation.deleteMany");
    const storing = raw.filter((s) => !s.sql.includes("`HrStorageMeter`"));
    raw.splice(0, raw.length, ...storing);
    const policyLock = raw.findIndex((s) => /FROM `HrCompanyPolicy` WHERE id = \? FOR UPDATE/.test(s.sql));
    expect(policyLock).toBe(0);
    expect(raw[policyLock].values).toEqual([id]);
    // No User row is locked before it (the audit's foreign key share-locks the actor's row after), and no type row at all (D15).
    expect(raw.slice(0, policyLock).some((s) => s.sql.includes("`User`"))).toBe(false);
    expect(raw.some((s) => s.sql.includes("HrDocumentType"))).toBe(false);

    // Edit and archive take the same lock first.
    raw.length = 0;
    await run(() => svc.updateHrPolicy(HR_ADMIN(), id, input({ title: "Test renamed policy" })));
    await run(() => svc.setHrPolicyArchived(HR_ADMIN(), id, { archived: true }));
    expect(raw.map((s) => s.sql)).toEqual(["SELECT id FROM `HrCompanyPolicy` WHERE id = ? FOR UPDATE", "SELECT id FROM `HrCompanyPolicy` WHERE id = ? FOR UPDATE"]);
  });
});

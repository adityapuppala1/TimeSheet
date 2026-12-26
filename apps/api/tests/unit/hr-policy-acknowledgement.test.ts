/**
 * HRMS phase 3b (plan 3b Task 5; D5-D8, D15, Review Focus 2 and 5):
 * services/hr-policy-library/acknowledgement.service.ts, the person side of the policy library ("mine",
 * "I accept", and HR's per-person list), against the in-memory tenant of tests/helpers/hr-change-world.ts
 * through the REAL tenant context and the REAL encrypted 3a store (a temp directory). Policies are made and
 * published through the real Task 4 service, the privacy notice through the real Task 5 one. The HRMS gate
 * and status are mocked with mutable switches, the virus scanner is mocked to pass, and the publish notices
 * are mocked out (hr-policy-notices.test.ts covers them).
 *
 * Invented people, sites, titles and files only.
 */
import { randomUUID } from "node:crypto";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, type HrChangeWorld, type RawStatement } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ coreOn: true, docsOn: true, quotaMb: 100 }));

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
  return { ...actual, assertUploadIsClean: vi.fn(async () => ({ scanned: true, clean: true })) };
});

const checklist = vi.hoisted(() => ({ tick: vi.fn(async () => undefined) }));
vi.mock("../../src/services/hr-checklists/checklist-catch-up.js", () => ({ tickHrPoliciesRead: checklist.tick }));

/** The publish notices run after the commit; this file does not look at them. */
vi.mock("../../src/services/hr-policy-library/policy-notices.js", () => ({ noticeHrPolicyPublished: vi.fn(async () => undefined) }));

const svc = await import("../../src/services/hr-policy-library/policy.service.js");
const acks = await import("../../src/services/hr-policy-library/acknowledgement.service.js");
const notice = await import("../../src/services/hr-policy-library/privacy-notice.service.js");
const { setHrDocumentsDirForTests } = await import("../../src/services/hr-documents/document-store.js");

const ORG = "3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b0e";
const T_POLICY = "b1000000-0000-4000-8000-000000000001";
const SITE_A = "5a000000-0000-4000-8000-00000000000a";
const SITE_B = "5a000000-0000-4000-8000-00000000000b";
const IP = "10.0.0.9";
const NOTICE_TEXT = "Test notice. We keep the HR details we need to employ and pay you, and nothing more.";

let world: HrChangeWorld;
let client: Record<string, any>;
let raw: RawStatement[];
let calls: string[];
let storeDir: string;
let logged: string[];

const actor = (id: string, permissions: string[]) => ({ id, role: "X", permissions, ip: IP });
const EMPLOYEE = () => actor("asha", permissionsOf("EMPLOYEE"));
const OTHER_SITE = () => actor("eve", permissionsOf("EMPLOYEE"));
const HR = () => actor("hal", permissionsOf("HR"));
const HR_ADMIN = () => actor("hana", permissionsOf("HR_ADMIN"));
const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);

const pdf = (tag: string) => Buffer.from(`%PDF-1.4\n% TS-PLAINTEXT-MARKER ${tag}\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n`, "latin1");
const upload = (tag: string) => ({ buffer: pdf(tag), originalName: "policy.pdf", fields: {} });

async function refusedWith(p: Promise<unknown>): Promise<AppError> {
  const error = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(AppError);
  return error as AppError;
}

/** A policy published `versions` times; scoped to `siteIds` (empty = everyone). */
async function policyWith(versions: number, title = "Test leave policy", siteIds: string[] = []) {
  const created = await run(() => svc.createHrPolicy(HR_ADMIN(), { title, description: "How leave works here.", scope: { employmentTypes: [], siteIds } }));
  for (let i = 1; i <= versions; i += 1) await run(() => svc.publishHrPolicyVersion(HR_ADMIN(), created.id, upload(`v${i}`)));
  return created.id;
}

/** Gap fix D3: the person opens (downloads) the version's file, which is what records "opened". */
const openFile = (who: ReturnType<typeof actor>, policyId: string, versionId: string) => run(() => svc.downloadHrPolicyVersion(who, policyId, versionId));
const openRows = () => world.hrPolicyVersionOpen;
/** The tests written before gap fix D3 accept a version the person has opened: its row, written straight into the world. */
const markOpened = (userId: string, policyId: string, versionId: string) =>
  world.hrPolicyVersionOpen.push({ id: randomUUID(), policyId, versionId, userId, openedAt: new Date() });
const versionsOf = (id: string) => world.hrCompanyPolicyVersion.filter((v) => v.policyId === id).sort((a, b) => a.number - b.number);
const ackRows = () => world.hrPolicyAcknowledgement;
const auditsOf = (action: string) => world.auditLog.filter((a) => a.action === action);
const notFound = { statusCode: 404, code: "HR_POLICY_NOT_FOUND", message: "Policy not found." };

beforeAll(async () => {
  storeDir = await fsp.mkdtemp(path.join(os.tmpdir(), "hr-policy-ack-"));
  setHrDocumentsDirForTests(storeDir);
});

afterAll(async () => {
  setHrDocumentsDirForTests(null);
  await fsp.rm(storeDir, { recursive: true, force: true });
});

beforeEach(() => {
  gate.coreOn = true;
  gate.docsOn = true;
  gate.quotaMb = 100;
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
    employeeCanUpload: false,
    requiresVerification: false,
    hasExpiry: false,
    maskedCopyOnly: false,
    sensitive: false,
    retentionYearsAfterExit: 8,
    sortOrder: 200,
    archivedAt: null,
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

describe("the checklist step", () => {
  it("is looked at once after a new acceptance commits, and not for a refusal or a repeat", async () => {
    const id = await policyWith(1);
    const [v1] = versionsOf(id);
    checklist.tick.mockClear();
    await refusedWith(run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), id, { versionId: v1.id })));
    expect(checklist.tick).not.toHaveBeenCalled();
    markOpened("asha", id, v1.id);
    await run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), id, { versionId: v1.id }));
    await run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), id, { versionId: v1.id }));
    expect(checklist.tick.mock.calls).toEqual([["asha"]]);
  });
});

describe("accepting needs the file opened (gap fix D3)", () => {
  const notOpened = { statusCode: 409, code: "POLICY_NOT_OPENED", message: "Open the policy and read it before you accept it." };

  it("accept before the file was served is 409 POLICY_NOT_OPENED and writes nothing; the download records the open; then accept works", async () => {
    const id = await policyWith(1);
    const [v1] = versionsOf(id);
    expect((await run(() => acks.listMyHrPolicies(EMPLOYEE()))).policies[0]).toMatchObject({ status: "PENDING", opened: false });
    const audits = world.auditLog.length;
    expect(await refusedWith(run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), id, { versionId: v1.id })))).toMatchObject(notOpened);
    expect(ackRows()).toEqual([]);
    expect(world.auditLog).toHaveLength(audits);

    // Someone else opening it, or HR opening it, does not count for Asha.
    await openFile(OTHER_SITE(), id, v1.id);
    await openFile(HR(), id, v1.id);
    expect(openRows().map((o) => o.userId).sort()).toEqual(["eve", "hal"]);
    expect(await refusedWith(run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), id, { versionId: v1.id })))).toMatchObject(notOpened);

    // Asha's own download is served AND recorded, in the same commit as its hr.policy_viewed row.
    const served = await openFile(EMPLOYEE(), id, v1.id);
    expect(served.bytes.equals(pdf("v1"))).toBe(true);
    expect(openRows().filter((o) => o.userId === "asha")).toEqual([expect.objectContaining({ policyId: id, versionId: v1.id, userId: "asha" })]);
    expect(auditsOf("hr.policy_viewed").filter((a) => a.actorId === "asha")).toHaveLength(1);
    // A second download keeps one row (the first open's time).
    const firstOpenedAt = openRows().find((o) => o.userId === "asha")!.openedAt;
    await openFile(EMPLOYEE(), id, v1.id);
    expect(openRows().filter((o) => o.userId === "asha").map((o) => o.openedAt)).toEqual([firstOpenedAt]);
    expect((await run(() => acks.listMyHrPolicies(EMPLOYEE()))).policies[0]).toMatchObject({ status: "PENDING", opened: true });

    const item = await run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), id, { versionId: v1.id }));
    expect(item).toMatchObject({ status: "ACKNOWLEDGED", opened: true });
  });

  it("opening version 1 does not count for version 2", async () => {
    const id = await policyWith(1);
    const [v1] = versionsOf(id);
    await openFile(EMPLOYEE(), id, v1.id);
    await run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), id, { versionId: v1.id }));
    await run(() => svc.publishHrPolicyVersion(HR_ADMIN(), id, upload("v2")));
    const [, v2] = versionsOf(id);
    expect((await run(() => acks.listMyHrPolicies(EMPLOYEE()))).policies[0]).toMatchObject({ status: "PENDING", opened: false, version: { id: v2.id } });
    expect(await refusedWith(run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), id, { versionId: v2.id })))).toMatchObject(notOpened);
    // The stale check comes first: an old version's answer is "load the new one", never "open it".
    expect(await refusedWith(run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), id, { versionId: v1.id })))).toMatchObject({ code: "HR_POLICY_VERSION_STALE" });
    await openFile(EMPLOYEE(), id, v2.id);
    expect(await run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), id, { versionId: v2.id }))).toMatchObject({ status: "ACKNOWLEDGED", acknowledgedVersion: 2 });
  });

  it("an acceptance recorded before this rule stays valid, and repeating it is still a success", async () => {
    const id = await policyWith(1);
    const [v1] = versionsOf(id);
    // An acceptance from before gap fix D3: no opened row exists for it.
    world.hrPolicyAcknowledgement.push({ id: randomUUID(), policyId: id, versionId: v1.id, userId: "asha", acknowledgedAt: new Date("2026-12-15T09:00:00Z"), ipAddress: null });
    const mine = (await run(() => acks.listMyHrPolicies(EMPLOYEE()))).policies[0];
    expect(mine).toMatchObject({ status: "ACKNOWLEDGED", acknowledgedVersion: 1, opened: false });
    const audits = world.auditLog.length;
    expect(await run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), id, { versionId: v1.id }))).toMatchObject({ status: "ACKNOWLEDGED", acknowledgedVersion: 1 });
    expect(ackRows()).toHaveLength(1);
    expect(world.auditLog).toHaveLength(audits);
  });

  it("the privacy notice has no file: it is opened by definition and accepted without a download", async () => {
    await run(() => notice.publishHrPrivacyNotice(HR_ADMIN(), { body: NOTICE_TEXT, changeNote: null }));
    const item = (await run(() => acks.listMyHrPolicies(EMPLOYEE()))).privacyNotice!;
    expect(item).toMatchObject({ status: "PENDING", opened: true });
    expect(await run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), item.policyId, { versionId: item.version.id }))).toMatchObject({ status: "ACKNOWLEDGED" });
    expect(openRows()).toEqual([]);
  });

  it("a download whose open cannot be recorded serves nothing, and records neither the open nor the view", async () => {
    const id = await policyWith(1);
    const [v1] = versionsOf(id);
    const create = client.hrPolicyVersionOpen.create;
    client.hrPolicyVersionOpen.create = async () => {
      throw Object.assign(new Error("db gone"), { code: "P1017" });
    };
    const views = auditsOf("hr.policy_viewed").length;
    await expect(openFile(EMPLOYEE(), id, v1.id)).rejects.toMatchObject({ code: "P1017" });
    client.hrPolicyVersionOpen.create = create;
    expect(openRows()).toEqual([]);
    expect(auditsOf("hr.policy_viewed")).toHaveLength(views);
    expect(await refusedWith(run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), id, { versionId: v1.id })))).toMatchObject(notOpened);
    // A lost insert race (another tab opened it at the same moment) is a success: the row exists.
    client.hrPolicyVersionOpen.findFirst = async () => null;
    await openFile(EMPLOYEE(), id, v1.id);
    await openFile(EMPLOYEE(), id, v1.id);
    expect(openRows()).toHaveLength(1);
  });
});

describe("accepting a policy", () => {
  it("an employee in scope sees the policy PENDING, accepts the current version, and sees ACKNOWLEDGED with the time; the ack row stores the IP; the audit carries ids only", async () => {
    const id = await policyWith(1, "Test leave policy", [SITE_A]);
    const [v1] = versionsOf(id);

    const before = await run(() => acks.listMyHrPolicies(EMPLOYEE()));
    expect(before.privacyNotice).toBeNull();
    expect(before.pendingCount).toBe(1);
    expect(before.policies).toHaveLength(1);
    expect(before.policies[0]).toMatchObject({
      policyId: id,
      kind: "POLICY",
      title: "Test leave policy",
      description: "How leave works here.",
      version: { id: v1.id, number: 1, body: null, file: { mime: "application/pdf" } },
      status: "PENDING",
      acknowledgedAt: null,
      acknowledgedVersion: null,
      requested: true
    });

    markOpened("asha", id, v1.id);
    const item = await run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), id, { versionId: v1.id }));
    expect(item).toMatchObject({ policyId: id, status: "ACKNOWLEDGED", acknowledgedVersion: 1, requested: true, version: { id: v1.id } });
    expect(item.acknowledgedAt).toBe(ackRows()[0].acknowledgedAt.toISOString());

    expect(ackRows()).toHaveLength(1);
    expect(ackRows()[0]).toMatchObject({ policyId: id, versionId: v1.id, userId: "asha", ipAddress: IP });

    const [audit] = auditsOf("hr.policy_acknowledged");
    expect(audit).toMatchObject({ actorId: "asha", entity: "HrCompanyPolicy", entityId: id, ipAddress: IP });
    // Ids only in the metadata: the IP rides in the audit's own provenance column, never in metadata.
    expect(audit.metadata).toEqual({ policyId: id, versionId: v1.id });

    const after = await run(() => acks.listMyHrPolicies(EMPLOYEE()));
    expect(after.pendingCount).toBe(0);
    expect(after.policies[0]).toMatchObject({ status: "ACKNOWLEDGED", acknowledgedVersion: 1 });
    // HR's counts follow.
    expect((await run(() => svc.getHrPolicy(HR(), id))).counts).toEqual({ inScope: 2, acknowledged: 1, pending: 1 });
  });

  it("accepting a version that is no longer current is 409 HR_POLICY_VERSION_STALE and writes nothing; after reading v2 they accept v2 and acknowledgedVersion becomes 2 (Review Focus 2)", async () => {
    const id = await policyWith(1);
    const [v1] = versionsOf(id);
    markOpened("asha", id, v1.id);
    await run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), id, { versionId: v1.id }));
    await run(() => svc.publishHrPolicyVersion(HR_ADMIN(), id, upload("v2")));
    const [, v2] = versionsOf(id);

    // The earlier acceptance stays recorded; they are pending for v2.
    const mine = await run(() => acks.listMyHrPolicies(EMPLOYEE()));
    expect(mine.policies[0]).toMatchObject({ status: "PENDING", acknowledgedVersion: 1, acknowledgedAt: null, version: { id: v2.id, number: 2 } });
    expect(mine.pendingCount).toBe(1);

    const rows = ackRows().length;
    const audits = world.auditLog.length;
    const stale = await refusedWith(run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), id, { versionId: v1.id })));
    expect(stale).toMatchObject({ statusCode: 409, code: "HR_POLICY_VERSION_STALE", message: "This policy was updated. Read the new version, then accept it." });
    // A version id that names no version of this policy is stale too (it is not the current one).
    expect(await refusedWith(run(() => acks.acknowledgeHrPolicy(OTHER_SITE(), id, { versionId: randomUUID() })))).toMatchObject({ statusCode: 409, code: "HR_POLICY_VERSION_STALE" });
    expect(ackRows()).toHaveLength(rows);
    expect(world.auditLog).toHaveLength(audits);

    markOpened("asha", id, v2.id);
    const item = await run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), id, { versionId: v2.id }));
    expect(item).toMatchObject({ status: "ACKNOWLEDGED", acknowledgedVersion: 2, version: { id: v2.id } });
    expect(ackRows().map((a) => a.versionId)).toEqual([v1.id, v2.id]);
  });

  it("a second accept of the same version returns the first record and writes no second ack or audit row (Review Focus 2)", async () => {
    const id = await policyWith(1);
    const [v1] = versionsOf(id);
    markOpened("asha", id, v1.id);
    const first = await run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), id, { versionId: v1.id }));
    const again = await run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), id, { versionId: v1.id.toUpperCase() }));
    expect(again).toEqual(first);
    // A double click: both at once.
    const [a, b] = await Promise.all([
      run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), id, { versionId: v1.id })),
      run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), id, { versionId: v1.id }))
    ]);
    expect(a).toEqual(first);
    expect(b).toEqual(first);
    expect(ackRows()).toHaveLength(1);
    expect(auditsOf("hr.policy_acknowledged")).toHaveLength(1);

    // The lost insert race (the in-transaction read missed a committed row): P2002 is a success, with no second audit row.
    const findFirst = client.hrPolicyAcknowledgement.findFirst;
    client.hrPolicyAcknowledgement.findFirst = async () => null;
    const raced = await run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), id, { versionId: v1.id }));
    client.hrPolicyAcknowledgement.findFirst = findFirst;
    expect(raced).toEqual(first);
    expect(ackRows()).toHaveLength(1);
    expect(auditsOf("hr.policy_acknowledged")).toHaveLength(1);
  });

  it("a policy for another site, an archived policy and an unknown id are the same 404 HR_POLICY_NOT_FOUND", async () => {
    const siteB = await policyWith(1, "Test site B policy", [SITE_B]);
    const archived = await policyWith(1, "Test archived policy");
    const unpublished = await policyWith(0, "Test draft policy");
    await run(() => svc.setHrPolicyArchived(HR_ADMIN(), archived, { archived: true }));

    expect(await refusedWith(run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), siteB, { versionId: versionsOf(siteB)[0].id })))).toMatchObject(notFound);
    expect(await refusedWith(run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), archived, { versionId: versionsOf(archived)[0].id })))).toMatchObject(notFound);
    expect(await refusedWith(run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), unpublished, { versionId: randomUUID() })))).toMatchObject(notFound);
    expect(await refusedWith(run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), randomUUID(), { versionId: randomUUID() })))).toMatchObject(notFound);
    expect(await refusedWith(run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), "x".repeat(300), { versionId: randomUUID() })))).toMatchObject(notFound);
    expect(ackRows()).toHaveLength(0);

    // None of them is listed for the employee; the site-B policy is listed for eve.
    expect((await run(() => acks.listMyHrPolicies(EMPLOYEE()))).policies).toEqual([]);
    expect((await run(() => acks.listMyHrPolicies(OTHER_SITE()))).policies.map((p) => p.policyId)).toEqual([siteB]);
    // A body that is not the strict accept shape is refused before anything is read.
    await expect(run(() => acks.acknowledgeHrPolicy(OTHER_SITE(), siteB, { versionId: versionsOf(siteB)[0].id, userId: "asha" }))).rejects.toThrow();
    expect(ackRows()).toHaveLength(0);
  });

  it("documents off: policies are not listed for the employee, accepting one is 403 HRMS_MODULE_OFF, the privacy notice is still requested with core on (D8)", async () => {
    const id = await policyWith(1);
    await run(() => notice.publishHrPrivacyNotice(HR_ADMIN(), { body: NOTICE_TEXT, changeNote: null }));
    gate.docsOn = false;

    const mine = await run(() => acks.listMyHrPolicies(EMPLOYEE()));
    expect(mine.policies).toEqual([]);
    expect(mine.privacyNotice).toMatchObject({ kind: "PRIVACY_NOTICE", title: "HR privacy notice", status: "PENDING", requested: true, version: { number: 1, body: NOTICE_TEXT, file: null } });
    expect(mine.pendingCount).toBe(1);
    expect(await refusedWith(run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), id, { versionId: versionsOf(id)[0].id })))).toMatchObject({ statusCode: 403, code: "HRMS_MODULE_OFF" });
    expect(ackRows()).toHaveLength(0);

    // The notice is accepted with documents off.
    const noticeItem = await run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), mine.privacyNotice!.policyId, { versionId: mine.privacyNotice!.version.id }));
    expect(noticeItem).toMatchObject({ kind: "PRIVACY_NOTICE", status: "ACKNOWLEDGED", acknowledgedVersion: 1 });

    // Core off: the notice is shown but asked of nobody, and accepting it is refused.
    gate.coreOn = false;
    const off = await run(() => acks.listMyHrPolicies(HR()));
    expect(off.policies).toEqual([]);
    expect(off.privacyNotice).toMatchObject({ status: "PENDING", requested: false });
    expect(off.pendingCount).toBe(0);
    expect(await refusedWith(run(() => acks.acknowledgeHrPolicy(HR(), off.privacyNotice!.policyId, { versionId: off.privacyNotice!.version.id })))).toMatchObject({
      statusCode: 403,
      code: "HRMS_MODULE_OFF"
    });
  });

  it("pendingCount counts requested PENDING items only, and a new joiner is asked at once (Review Focus 5)", async () => {
    const leave = await policyWith(1, "Test leave policy", [SITE_A]);
    await policyWith(1, "Test travel policy");
    await run(() => notice.publishHrPrivacyNotice(HR_ADMIN(), { body: NOTICE_TEXT, changeNote: null }));

    expect((await run(() => acks.listMyHrPolicies(EMPLOYEE()))).pendingCount).toBe(3);
    markOpened("asha", leave, versionsOf(leave)[0].id);
    await run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), leave, { versionId: versionsOf(leave)[0].id }));
    const mine = await run(() => acks.listMyHrPolicies(EMPLOYEE()));
    expect(mine.pendingCount).toBe(2);
    // Sorted by title.
    expect(mine.policies.map((p) => p.title)).toEqual(["Test leave policy", "Test travel policy"]);
    // eve (site B) is asked the travel policy and the notice only.
    expect((await run(() => acks.listMyHrPolicies(OTHER_SITE()))).pendingCount).toBe(2);

    addHrUser(world, { id: "nina", role: "EMPLOYEE", name: "Nina Test", siteId: SITE_A });
    expect((await run(() => acks.listMyHrPolicies(actor("nina", [])))).pendingCount).toBe(3);
    // Documents off: only the notice is asked.
    gate.docsOn = false;
    expect((await run(() => acks.listMyHrPolicies(actor("nina", [])))).pendingCount).toBe(1);
  });

  it("an AI agent identity and a deactivated user can neither list nor accept", async () => {
    const id = await policyWith(1);
    const [v1] = versionsOf(id);
    addHrUser(world, { id: "bot", role: "EMPLOYEE", name: "Agent Test", isAgent: true });
    addHrUser(world, { id: "left", role: "EMPLOYEE", name: "Left Test", status: "INACTIVE" });
    addHrUser(world, { id: "gone", role: "EMPLOYEE", name: "Gone Test", deletedAt: new Date() });
    for (const who of ["bot", "left", "gone", "nobody"]) {
      expect(await refusedWith(run(() => acks.listMyHrPolicies(actor(who, []))))).toMatchObject({ statusCode: 404, code: "HR_PERSON_NOT_FOUND" });
      expect(await refusedWith(run(() => acks.acknowledgeHrPolicy(actor(who, []), id, { versionId: v1.id })))).toMatchObject(notFound);
    }
    expect(ackRows()).toHaveLength(0);
    expect(auditsOf("hr.policy_acknowledged")).toHaveLength(0);
  });
});

describe("HR's view of one person", () => {
  it("listPersonHrPolicies needs hr:view, never returns the notice body, and is 404 for someone the caller may not see", async () => {
    const id = await policyWith(1, "Test leave policy", [SITE_A]);
    await run(() => notice.publishHrPrivacyNotice(HR_ADMIN(), { body: NOTICE_TEXT, changeNote: null }));
    markOpened("asha", id, versionsOf(id)[0].id);
    await run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), id, { versionId: versionsOf(id)[0].id }));

    const items = await run(() => acks.listPersonHrPolicies(HR(), "ASHA"));
    expect(items.map((i) => [i.kind, i.status])).toEqual([
      ["PRIVACY_NOTICE", "PENDING"],
      ["POLICY", "ACKNOWLEDGED"]
    ]);
    expect(items[0].version.body).toBeNull();
    expect(JSON.stringify(items)).not.toContain("We keep the HR details");
    // eve is at site B: only the notice applies.
    expect((await run(() => acks.listPersonHrPolicies(HR(), "eve"))).map((i) => i.kind)).toEqual(["PRIVACY_NOTICE"]);

    // No hr:view: refused, the person themselves included.
    for (const who of [EMPLOYEE(), actor("hana", ["hr:config"])]) {
      expect(await refusedWith(run(() => acks.listPersonHrPolicies(who, "asha")))).toMatchObject({ statusCode: 403, code: "HR_POLICY_FORBIDDEN" });
    }
    addHrUser(world, { id: "bot", role: "EMPLOYEE", name: "Agent Test", isAgent: true });
    addHrUser(world, { id: "gone", role: "EMPLOYEE", name: "Gone Test", deletedAt: new Date() });
    for (const who of ["bot", "gone", randomUUID()]) {
      expect(await refusedWith(run(() => acks.listPersonHrPolicies(HR(), who)))).toMatchObject({ statusCode: 404, code: "HR_PERSON_NOT_FOUND" });
    }
    // A deactivated person's items still show (with nothing requested of them).
    world.user.find((u) => u.id === "asha")!.status = "INACTIVE";
    const leaver = await run(() => acks.listPersonHrPolicies(HR(), "asha"));
    expect(leaver.map((i) => [i.kind, i.status, i.requested])).toEqual([
      ["PRIVACY_NOTICE", "PENDING", false],
      ["POLICY", "ACKNOWLEDGED", false]
    ]);
  });
});

describe("HR's view with documents off (D8)", () => {
  it("documents off: HR still sees the person's acknowledged and pending policy items, none of them requested; the notice stays requested with core on", async () => {
    const accepted = await policyWith(1, "Test leave policy", [SITE_A]);
    const pending = await policyWith(1, "Test travel policy");
    await run(() => notice.publishHrPrivacyNotice(HR_ADMIN(), { body: NOTICE_TEXT, changeNote: null }));
    markOpened("asha", accepted, versionsOf(accepted)[0].id);
    await run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), accepted, { versionId: versionsOf(accepted)[0].id }));
    gate.docsOn = false;

    const items = await run(() => acks.listPersonHrPolicies(HR(), "asha"));
    expect(items.map((i) => [i.kind, i.policyId, i.status, i.requested])).toEqual([
      ["PRIVACY_NOTICE", items[0].policyId, "PENDING", true],
      ["POLICY", accepted, "ACKNOWLEDGED", false],
      ["POLICY", pending, "PENDING", false]
    ]);
    expect(items[1].acknowledgedVersion).toBe(1);
    // The person's own list still follows the switch: no policies asked.
    expect((await run(() => acks.listMyHrPolicies(EMPLOYEE()))).policies).toEqual([]);
  });
});

describe("locks and privacy", () => {
  it("accept takes the policy row LOCK IN SHARE MODE before any User row", async () => {
    const id = await policyWith(1);
    const [v1] = versionsOf(id);
    raw.length = 0;
    calls.length = 0;
    markOpened("asha", id, v1.id);
    await run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), id, { versionId: v1.id }));
    const inTx = calls.slice(calls.indexOf("$transaction") + 1);
    expect(inTx[0]).toBe("$queryRaw");
    expect(inTx.indexOf("$queryRaw")).toBeLessThan(inTx.indexOf("hrPolicyAcknowledgement.create"));
    expect(inTx.indexOf("hrPolicyAcknowledgement.create")).toBeLessThan(inTx.indexOf("auditLog.create"));
    expect(raw.map((s) => s.sql)).toEqual(["SELECT id FROM `HrCompanyPolicy` WHERE id = ? LOCK IN SHARE MODE"]);
    expect(raw[0].values).toEqual([id]);
  });

  it("no response anywhere carries ipAddress", async () => {
    const id = await policyWith(1);
    const [v1] = versionsOf(id);
    await run(() => notice.publishHrPrivacyNotice(HR_ADMIN(), { body: NOTICE_TEXT, changeNote: null }));
    markOpened("asha", id, v1.id);
    const accepted = await run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), id, { versionId: v1.id }));
    const responses = [
      accepted,
      await run(() => acks.acknowledgeHrPolicy(EMPLOYEE(), id, { versionId: v1.id })),
      await run(() => acks.listMyHrPolicies(EMPLOYEE())),
      await run(() => acks.listPersonHrPolicies(HR(), "asha")),
      await run(() => svc.getHrPolicy(HR(), id)),
      await run(() => svc.listHrPolicies(HR(), {})),
      await run(() => svc.listHrPolicyPeople(HR(), id, { status: "acknowledged" })),
      await run(() => notice.getHrPrivacyNoticeAdmin(HR()))
    ];
    const text = JSON.stringify(responses);
    expect(text).not.toContain(IP);
    expect(text).not.toContain("ipAddress");
    expect(logged.join("\n")).not.toContain(IP);
  });
});

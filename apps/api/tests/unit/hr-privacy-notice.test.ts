/**
 * HRMS phase 3b (plan 3b Task 5; D3, D4, D5, D8, D15, D16): services/hr-policy-library/privacy-notice.service.ts,
 * the versioned HR privacy notice, against the in-memory tenant of tests/helpers/hr-change-world.ts through
 * the REAL tenant context. The HRMS gate is mocked with mutable switches, and the publish notice is a spy:
 * this file pins that both publish paths (the notice here, a policy version in policy.service.ts) hand the
 * policy id to it after the commit, and only then. hr-policy-notices.test.ts covers what it sends.
 *
 * Invented people and wording only.
 */
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { HR_PRIVACY_NOTICE_STARTER } from "@timesheet/shared";
import { AppError } from "../../src/middleware/error.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, type HrChangeWorld, type RawStatement } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ coreOn: true, docsOn: true }));
const sent = vi.hoisted(() => ({ policyIds: [] as string[] }));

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
    documentStorageMb: 100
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

vi.mock("../../src/services/hr-policy-library/policy-notices.js", () => ({
  noticeHrPolicyPublished: vi.fn(async (policyId: string) => {
    sent.policyIds.push(policyId);
  })
}));

const svc = await import("../../src/services/hr-policy-library/policy.service.js");
const acks = await import("../../src/services/hr-policy-library/acknowledgement.service.js");
const notice = await import("../../src/services/hr-policy-library/privacy-notice.service.js");
const { setHrDocumentsDirForTests } = await import("../../src/services/hr-documents/document-store.js");

const ORG = "3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b0f";
const T_POLICY = "b1000000-0000-4000-8000-000000000001";
const TEXT_1 = "Test notice one. We keep the HR details we need to employ and pay you, and nothing more.";
const TEXT_2 = "Test notice two. We keep the HR details we need to employ and pay you, for eight years.";

let world: HrChangeWorld;
let client: Record<string, any>;
let raw: RawStatement[];
let storeDir: string;
let logged: string[];

const actor = (id: string, permissions: string[]) => ({ id, role: "X", permissions, ip: "10.0.0.9" });
const EMPLOYEE = () => actor("asha", permissionsOf("EMPLOYEE"));
const HR = () => actor("hal", permissionsOf("HR"));
const HR_ADMIN = () => actor("hana", permissionsOf("HR_ADMIN"));
const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);
const publish = (body: string, changeNote: string | null = null, who = HR_ADMIN()) => run(() => notice.publishHrPrivacyNotice(who, { body, changeNote }));
const noticeRows = () => world.hrCompanyPolicy.filter((p) => p.kind === "PRIVACY_NOTICE");
const flush = () => new Promise((resolve) => setImmediate(resolve));

async function refusedWith(p: Promise<unknown>): Promise<AppError> {
  const error = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(AppError);
  return error as AppError;
}

beforeAll(async () => {
  storeDir = await fsp.mkdtemp(path.join(os.tmpdir(), "hr-privacy-notice-"));
  setHrDocumentsDirForTests(storeDir);
});

afterAll(async () => {
  setHrDocumentsDirForTests(null);
  await fsp.rm(storeDir, { recursive: true, force: true });
});

beforeEach(() => {
  gate.coreOn = true;
  gate.docsOn = true;
  sent.policyIds = [];
  world = emptyHrWorld();
  seedHrRoles(world);
  ({ client, raw } = hrWorldClient(world));
  addHrUser(world, { id: "asha", role: "EMPLOYEE", name: "Asha Test" });
  addHrUser(world, { id: "hal", role: "HR", name: "Hal Test" });
  addHrUser(world, { id: "hana", role: "HR_ADMIN", name: "Hana Test" });
  world.hrDocumentType.push({ id: T_POLICY, code: "COMPANY_POLICY", name: "Company policy", category: "POLICY_ACK", employeeCanUpload: false, requiresVerification: false, sortOrder: 200 });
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

describe("publishHrPrivacyNotice", () => {
  it("the first publish creates the singleton and v1; a second publish makes v2 and everyone, the publisher included, is asked again", async () => {
    const v1 = await publish(TEXT_1, "First notice.");
    expect(noticeRows()).toHaveLength(1);
    expect(noticeRows()[0]).toMatchObject({ kind: "PRIVACY_NOTICE", singletonKey: "PRIVACY_NOTICE", title: "HR privacy notice", createdById: "hana" });
    expect(v1).toMatchObject({
      id: noticeRows()[0].id,
      kind: "PRIVACY_NOTICE",
      title: "HR privacy notice",
      archived: false,
      currentVersion: { number: 1, body: TEXT_1, file: null, changeNote: "First notice.", publishedBy: { id: "hana", name: "Hana Test" } },
      counts: { inScope: 3, acknowledged: 0, pending: 3 }
    });
    expect(v1.versions.map((v) => v.number)).toEqual([1]);
    expect(world.auditLog.map((a) => [a.action, a.metadata])).toEqual([["hr.privacy_notice_published", { policyId: v1.id, versionId: v1.currentVersion!.id, number: 1 }]]);
    expect(world.auditLog[0]).toMatchObject({ actorId: "hana", entity: "HrCompanyPolicy", entityId: v1.id });
    await flush();
    expect(sent.policyIds).toEqual([v1.id]);

    // Everyone accepts v1 ...
    for (const who of [EMPLOYEE(), HR(), HR_ADMIN()]) await run(() => acks.acknowledgeHrPolicy(who, v1.id, { versionId: v1.currentVersion!.id }));
    expect((await run(() => acks.listMyHrPolicies(HR_ADMIN()))).pendingCount).toBe(0);

    // ... and v2 asks everyone again, its publisher too.
    const v2 = await publish(TEXT_2);
    expect(noticeRows()).toHaveLength(1);
    expect(v2.id).toBe(v1.id);
    expect(v2.versions.map((v) => v.number)).toEqual([2, 1]);
    expect(v2.currentVersion).toMatchObject({ number: 2, body: TEXT_2, changeNote: null });
    expect(v2.counts).toEqual({ inScope: 3, acknowledged: 0, pending: 3 });
    for (const who of [EMPLOYEE(), HR(), HR_ADMIN()]) {
      const mine = await run(() => acks.listMyHrPolicies(who));
      expect(mine.privacyNotice).toMatchObject({ status: "PENDING", acknowledgedVersion: 1, requested: true, version: { number: 2, body: TEXT_2 } });
      expect(mine.pendingCount).toBe(1);
    }
    await flush();
    expect(sent.policyIds).toEqual([v1.id, v1.id]);
  });

  it("two first publishes at once leave one singleton row", async () => {
    const [a, b] = await Promise.all([publish(TEXT_1), publish(TEXT_2)]);
    expect(noticeRows()).toHaveLength(1);
    expect(a.id).toBe(b.id);
    expect(world.hrCompanyPolicyVersion.map((v) => v.number).sort()).toEqual([1, 2]);

    // The P2002 path itself: the read missed a row that exists, so the create loses on singletonKey and re-reads.
    const findUnique = client.hrCompanyPolicy.findUnique;
    let missed = false;
    client.hrCompanyPolicy.findUnique = async (args: { where: Record<string, unknown> }) => {
      if (!missed && "singletonKey" in args.where) {
        missed = true;
        return null;
      }
      return findUnique(args);
    };
    const c = await publish(TEXT_1);
    client.hrCompanyPolicy.findUnique = findUnique;
    expect(missed).toBe(true);
    expect(c.id).toBe(a.id);
    expect(c.currentVersion?.number).toBe(3);
    expect(noticeRows()).toHaveLength(1);
  });

  it("needs hr:config and core on; HR gets 403; with core off it is 403 HRMS_MODULE_OFF", async () => {
    expect(await refusedWith(publish(TEXT_1, null, HR()))).toMatchObject({ statusCode: 403, code: "HR_POLICY_FORBIDDEN", message: "You can't change HR policies." });
    expect(await refusedWith(publish(TEXT_1, null, EMPLOYEE()))).toMatchObject({ statusCode: 403, code: "HR_POLICY_FORBIDDEN" });
    gate.coreOn = false;
    expect(await refusedWith(publish(TEXT_1))).toMatchObject({ statusCode: 403, code: "HRMS_MODULE_OFF" });
    expect(world.hrCompanyPolicy).toHaveLength(0);
    // The notice belongs to core: documents off does not stop it (D8).
    gate.coreOn = true;
    gate.docsOn = false;
    expect((await publish(TEXT_1)).currentVersion?.number).toBe(1);
    await flush();
    expect(sent.policyIds).toHaveLength(1);
  });

  it("a body of 49 characters is refused; the body never appears in an audit row or a log line", async () => {
    await expect(publish("x".repeat(49))).rejects.toThrow();
    await expect(publish(`   ${"x".repeat(49)}   `)).rejects.toThrow();
    await expect(publish("x".repeat(20_001))).rejects.toThrow();
    await expect(run(() => notice.publishHrPrivacyNotice(HR_ADMIN(), { body: TEXT_1 }))).rejects.toThrow();
    await expect(run(() => notice.publishHrPrivacyNotice(HR_ADMIN(), { body: TEXT_1, changeNote: null, title: "Other" }))).rejects.toThrow();
    expect(world.hrCompanyPolicy).toHaveLength(0);
    expect(world.auditLog).toHaveLength(0);

    await publish("x".repeat(50), "Fixed the grievance contact.");
    await publish(TEXT_1);
    const everything = JSON.stringify([world.auditLog, logged]);
    for (const text of ["x".repeat(50), TEXT_1, "Fixed the grievance contact."]) expect(everything).not.toContain(text);
  });

  it("updateHrPolicy and setHrPolicyArchived refuse the notice row with HR_POLICY_KIND", async () => {
    const published = await publish(TEXT_1);
    const kind = { statusCode: 422, code: "HR_POLICY_KIND", message: "Edit the privacy notice from its own card." };
    expect(await refusedWith(run(() => svc.updateHrPolicy(HR_ADMIN(), published.id, { title: "Renamed notice", description: null, scope: { employmentTypes: [], siteIds: [] } })))).toMatchObject(kind);
    expect(await refusedWith(run(() => svc.setHrPolicyArchived(HR_ADMIN(), published.id, { archived: true })))).toMatchObject(kind);
    expect(noticeRows()[0]).toMatchObject({ title: "HR privacy notice", archivedAt: null });
    // A POLICY titled like the notice is a different row (the unique key is kind + title).
    const policy = await run(() => svc.createHrPolicy(HR_ADMIN(), { title: "HR privacy notice", description: null, scope: { employmentTypes: [], siteIds: [] } }));
    expect(policy.kind).toBe("POLICY");
    expect((await publish(TEXT_2)).id).toBe(published.id);
  });
});

describe("getHrPrivacyNoticeAdmin", () => {
  it("getHrPrivacyNoticeAdmin returns the starter when nothing was published, and never publishes it", async () => {
    const empty = await run(() => notice.getHrPrivacyNoticeAdmin(HR()));
    expect(empty).toEqual({ notice: null, starter: HR_PRIVACY_NOTICE_STARTER });
    expect(world.hrCompanyPolicy).toHaveLength(0);
    expect(world.hrCompanyPolicyVersion).toHaveLength(0);
    expect(world.auditLog).toHaveLength(0);
    // Nobody is asked the starter.
    expect((await run(() => acks.listMyHrPolicies(EMPLOYEE()))).privacyNotice).toBeNull();

    // hr:view or hr:config reads it; nobody else.
    expect(await run(() => notice.getHrPrivacyNoticeAdmin(actor("hana", ["hr:config"])))).toEqual({ notice: null, starter: HR_PRIVACY_NOTICE_STARTER });
    expect(await refusedWith(run(() => notice.getHrPrivacyNoticeAdmin(EMPLOYEE())))).toMatchObject({ statusCode: 403, code: "HR_POLICY_FORBIDDEN" });

    // Core off still reads (D8).
    await publish(TEXT_1);
    gate.coreOn = false;
    const read = await run(() => notice.getHrPrivacyNoticeAdmin(HR()));
    expect(read.starter).toBe(HR_PRIVACY_NOTICE_STARTER);
    expect(read.notice).toMatchObject({ kind: "PRIVACY_NOTICE", currentVersion: { number: 1, body: TEXT_1 }, counts: { inScope: 3, pending: 3 } });
  });
});

describe("the publish notices", () => {
  it("both publish paths hand the policy id to the notice after the commit, and a refused publish sends nothing", async () => {
    const created = await run(() => svc.createHrPolicy(HR_ADMIN(), { title: "Test leave policy", description: null, scope: { employmentTypes: [], siteIds: [] } }));
    const pdf = Buffer.from("%PDF-1.4\n% TS-PLAINTEXT-MARKER\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n", "latin1");
    await run(() => svc.publishHrPolicyVersion(HR_ADMIN(), created.id, { buffer: pdf, originalName: "policy.pdf", fields: {} }));
    await flush();
    expect(sent.policyIds).toEqual([created.id]);

    // Refused under the lock: no commit, no notice.
    await run(() => svc.setHrPolicyArchived(HR_ADMIN(), created.id, { archived: true }));
    await expect(run(() => svc.publishHrPolicyVersion(HR_ADMIN(), created.id, { buffer: pdf, originalName: "policy.pdf", fields: {} }))).rejects.toThrow();
    const auditBefore = world.auditLog.length;
    raw.length = 0;
    client.auditLog.create = async () => {
      throw new Error("audit down");
    };
    await expect(publish(TEXT_1)).rejects.toThrow("audit down");
    await flush();
    expect(sent.policyIds).toEqual([created.id]);
    expect(world.auditLog).toHaveLength(auditBefore);
    expect(world.hrCompanyPolicyVersion.filter((v) => v.body !== null)).toHaveLength(0);
    // The notice's transaction locked its row FOR UPDATE first.
    expect(raw[0].sql).toBe("SELECT id FROM `HrCompanyPolicy` WHERE id = ? FOR UPDATE");
  });
});

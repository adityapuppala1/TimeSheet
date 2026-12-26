/**
 * HRMS phase 4b, Task 5: pre-joiner documents (plan 4b D12, D13; Review Focus 1 and 4). services/hr-documents/document.service.ts
 * against the in-memory tenant of tests/helpers/hr-change-world.ts, through the REAL tenant context (runInTenant) and the REAL
 * encrypted store (a temp directory, the throwaway HR_DATA_KEYS ring of vitest.config.ts). The HRMS gate is mocked with mutable
 * switches; the virus scanner passes; the decision notices, the expiry sweep's notices and the mailer are recorders (the dev box
 * sends real mail; nothing here may send any).
 *
 * A pre-joiner has no account, so their documents are reachable only via "hr" by people with the right keys: never through
 * /profile/me, never by a manager, an ADMIN or an employee. Invented, masked data only: "Asha Test", PAN_ABCDE1234F.pdf.
 */
import { randomUUID } from "node:crypto";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, type HrChangeWorld, type RawStatement } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ coreOn: true, docsOn: true, onboardingOn: true, quotaMb: 100 }));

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
    entitled: { core: true, documents: true, onboarding: true, offboarding: false, payroll: false },
    enabled: {
      core: gate.coreOn,
      documents: gate.coreOn && gate.docsOn,
      onboarding: gate.coreOn && gate.onboardingOn,
      offboarding: false,
      payroll: false
    },
    documentStorageMb: gate.quotaMb
  });
  return {
    assertHrmsModuleEnabled: vi.fn(async (module: string) => {
      if (!gate.coreOn) throw new Err(403, "People (HR) is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
      if (module === "documents" && !gate.docsOn) throw new Err(403, "HR documents is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
      if (module === "onboarding" && !gate.onboardingOn) throw new Err(403, "Onboarding is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
      return status();
    }),
    getHrmsStatus: vi.fn(async () => status()),
    isHrmsModuleOn: vi.fn(async (module: "core" | "documents" | "onboarding") => status().enabled[module]),
    getHrmsSettings: vi.fn(async () => ({ checkerFallbackToSuperAdmin: false }))
  };
});

vi.mock("../../src/services/virus-scan.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/virus-scan.service.js")>()),
  assertUploadIsClean: vi.fn(async () => ({ scanned: true, clean: true }))
}));

/** Every decided notice the service queued: (subjectUserId, documentId, outcome). A pre-joiner must never get one. */
const notices = vi.hoisted(() => ({ sent: [] as Array<[string, string, string]> }));
vi.mock("../../src/services/hr-documents/document-notices.js", () => ({
  noticeHrDocumentDecided: vi.fn(async (subjectUserId: string, documentId: string, outcome: string) => {
    notices.sent.push([subjectUserId, documentId, outcome]);
  })
}));

/** The expiry sweep's notices (3b). */
const dispatched = vi.hoisted(() => ({ notices: [] as Array<Record<string, unknown>> }));
vi.mock("../../src/services/notify.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/notify.service.js")>()),
  dispatchNotification: vi.fn(async (n: Record<string, unknown>) => {
    dispatched.notices.push(n);
  })
}));

vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn(async () => ({ ok: true, status: "SENT" })) }));

const svc = await import("../../src/services/hr-documents/document.service.js");
const purge = await import("../../src/services/hr-documents/document-purge.handler.js");
const expiry = await import("../../src/services/hr-documents/document-expiry.js");
const { setHrDocumentsDirForTests } = await import("../../src/services/hr-documents/document-store.js");
const { todayKeyFor } = await import("../../src/services/attendance-day-status.js");
const { serverTimezone } = await import("../../src/config/env.js");

const ORG = "3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b0e";
const MARKER = "TS-PLAINTEXT-MARKER";
const ORIGINAL_NAME = "PAN_ABCDE1234F.pdf";
const NAME = "Asha Test";
const T_PAN = "c1000000-0000-4000-8000-000000000001";
const T_DEGREE = "c1000000-0000-4000-8000-000000000002";
const T_MEDICAL = "c1000000-0000-4000-8000-000000000003";
const T_PASSPORT = "c1000000-0000-4000-8000-000000000004";

let world: HrChangeWorld;
let client: Record<string, any>;
let raw: RawStatement[];
let storeDir: string;
let logged: string[];

type Actor = { id: string; role: string; permissions: string[]; ip: string };
const actor = (id: string, permissions: string[]): Actor => ({ id, role: "X", permissions, ip: "10.0.0.9" });
/** HR with every documents key: the usual uploader. */
const HAL = () => actor("hal", permissionsOf("HR"));
/** A second HR person: the checker. */
const HANA = () => actor("hana", permissionsOf("HR_ADMIN"));
/** HR without hr:documents:sensitive. */
const HUGO = () => actor("hugo", ["hr:view", "hr:manage"]);
const HOPE = () => actor("hope", ["hr:view"]);
const ADMIN = () => actor("adam", permissionsOf("ADMIN"));
const MANAGER = () => actor("mona", permissionsOf("MANAGER"));
const EMPLOYEE = () => actor("eve", permissionsOf("EMPLOYEE"));
/** The account Asha gets at conversion. */
const ASHA_USER = () => actor("asha-user", permissionsOf("EMPLOYEE"));

const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);
const today = () => todayKeyFor(new Date(), null, serverTimezone);
const plus = (n: number) => new Date(Date.parse(`${today()}T00:00:00.000Z`) + n * 86_400_000).toISOString().slice(0, 10);

const pdf = (tag = "one") => Buffer.from(`%PDF-1.4\n% ${MARKER} ${tag}\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n`, "latin1");
const upload = (fields: Record<string, unknown>, buffer = pdf(), originalName = ORIGINAL_NAME) => ({ buffer, originalName, fields });

const uploadFor = (preJoinerId: string, fields: Record<string, unknown> = { typeId: T_PAN }, who: Actor = HAL(), buffer = pdf()) =>
  run(() => svc.uploadHrPreJoinerDocument(who, preJoinerId, upload(fields, buffer)));
const listFor = (preJoinerId: string, who: Actor = HAL(), query: unknown = {}) => run(() => svc.listHrPreJoinerDocuments(who, preJoinerId, query));

async function refusedWith(p: Promise<unknown>): Promise<AppError> {
  const error = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(AppError);
  return error as AppError;
}

function addType(id: string, name: string, over: Record<string, unknown> = {}) {
  world.hrDocumentType.push({
    id,
    code: null,
    name,
    category: "OTHER",
    description: null,
    uploadNotice: null,
    employeeCanUpload: true,
    requiresVerification: true,
    hasExpiry: false,
    maskedCopyOnly: false,
    allowSeveral: false,
    sensitive: false,
    retentionYearsAfterExit: 8,
    sortOrder: 0,
    archivedAt: null,
    updatedById: null,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    updatedAt: new Date("2026-12-01T00:00:00Z"),
    ...over
  });
}

function addPreJoiner(over: Record<string, unknown> = {}): string {
  const id = randomUUID();
  world.hrPreJoiner.push({
    id,
    name: NAME,
    personalEmail: "asha.personal@example.com",
    phone: "+91 90000 00000",
    plannedJoinDate: new Date(`${plus(20)}T00:00:00.000Z`),
    designation: null,
    department: null,
    managerId: "mona",
    siteId: null,
    employmentType: null,
    status: "ACCEPTED",
    userId: null,
    acceptedAt: new Date("2026-12-02T00:00:00Z"),
    joinedAt: null,
    withdrawnAt: null,
    withdrawReason: null,
    createdById: "hal",
    updatedById: null,
    convertedById: null,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    updatedAt: new Date("2026-12-01T00:00:00Z"),
    ...over
  });
  return id;
}

/** A metadata-only row (no file): for the list, queue, sweep and refusal tests that never open bytes. */
function addDoc(over: Record<string, unknown> = {}) {
  const id = randomUUID();
  world.hrDocument.push({
    id,
    userId: null,
    preJoinerId: null,
    typeId: T_DEGREE,
    fileName: `doc-${world.hrDocument.length + 1}.pdf`,
    mime: "application/pdf",
    sizeBytes: 10,
    sha256: "0".repeat(64),
    storageKey: "not-a-real-key",
    dataKeyEnc: "not-a-real-wrapped-key",
    status: "PENDING",
    rejectReason: null,
    expiresOn: null,
    expiryRemindedDays: null,
    uploadedById: "hal",
    decidedById: null,
    decidedAt: null,
    deletedAt: null,
    deletedById: null,
    purgedAt: null,
    purgedById: null,
    createdAt: new Date(Date.UTC(2026, 11, 1, 0, world.hrDocument.length)),
    updatedAt: new Date("2026-12-10T00:00:00Z"),
    ...over
  });
  return id;
}

const docRow = (id: string) => world.hrDocument.find((d) => d.id === id) as Record<string, any>;
const joinerRow = (id: string) => world.hrPreJoiner.find((p) => p.id === id) as Record<string, any>;
const docAudits = () => world.auditLog.filter((a) => String(a.action).startsWith("hr.document_"));

/** A fresh world client whose raw statements (the row locks) the test reads. */
function watchLocks() {
  const w = hrWorldClient(world);
  client = w.client;
  raw = w.raw;
  return w.raw;
}

/** The next transaction sees `mutate` applied after the caller's early read: a change committed by someone else meanwhile. */
function changeBeforeNextTransaction(mutate: () => void) {
  const original = client.$transaction;
  client.$transaction = (fn: (tx: unknown) => Promise<unknown>) => {
    client.$transaction = original;
    mutate();
    return original(fn);
  };
}

beforeAll(async () => {
  storeDir = await fsp.mkdtemp(path.join(os.tmpdir(), "hr-pre-joiner-docs-"));
  setHrDocumentsDirForTests(storeDir);
});

afterAll(async () => {
  setHrDocumentsDirForTests(null);
  await fsp.rm(storeDir, { recursive: true, force: true });
});

beforeEach(async () => {
  gate.coreOn = true;
  gate.docsOn = true;
  gate.onboardingOn = true;
  gate.quotaMb = 100;
  notices.sent = [];
  dispatched.notices = [];
  await fsp.rm(path.join(storeDir, ORG), { recursive: true, force: true });
  world = emptyHrWorld();
  seedHrRoles(world);
  watchLocks();
  addHrUser(world, { id: "hal", role: "HR", name: "Hal Test" });
  addHrUser(world, { id: "hana", role: "HR_ADMIN", name: "Hana Test" });
  addHrUser(world, { id: "hugo", role: "HR", name: "Hugo Test" });
  addHrUser(world, { id: "hope", role: "HR", name: "Hope Test" });
  addHrUser(world, { id: "adam", role: "ADMIN", name: "Adam Test" });
  addHrUser(world, { id: "mona", role: "MANAGER", name: "Mona Test" });
  addHrUser(world, { id: "eve", role: "EMPLOYEE", name: "Eve Test" });
  addHrUser(world, { id: "asha-user", role: "EMPLOYEE", name: NAME });
  addType(T_PAN, "PAN card", { category: "IDENTITY", sensitive: true });
  addType(T_DEGREE, "Degree certificate", { category: "EDUCATION" });
  addType(T_MEDICAL, "Test fitness certificate", { category: "MEDICAL", sensitive: true });
  addType(T_PASSPORT, "Test passport", { category: "IDENTITY", hasExpiry: true });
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

describe("pre-joiner documents (plan 4b D12)", () => {
  it("HR uploads Asha's PAN card to her pre-joiner record; the audit carries preJoinerId and documentId only", async () => {
    const pj = addPreJoiner();
    const view = await uploadFor(pj);
    expect(view).toMatchObject({
      userId: null,
      preJoinerId: pj,
      type: { id: T_PAN, name: "PAN card", restricted: true },
      status: "PENDING",
      fileName: `pan-card-${today()}.pdf`,
      uploadedBy: { id: "hal", name: "Hal Test", avatarUrl: null },
      deleted: false,
      locked: false
    });
    // The uploader may not check their own upload (S5); a pre-joiner document is never purge-requested.
    expect(view.can).toEqual({ download: true, verify: false, reject: false, delete: true, requestPurge: false, newVersion: true, history: true, restoreVersion: true, undelete: false, requestReplace: false, requestRemoval: false });

    const row = docRow(view.id);
    expect(row).toMatchObject({ userId: null, preJoinerId: pj, uploadedById: "hal", typeId: T_PAN });
    expect(docAudits()).toHaveLength(1);
    expect(docAudits()[0]).toMatchObject({ action: "hr.document_uploaded", actorId: "hal", entity: "HrDocument", entityId: view.id });
    expect(docAudits()[0].metadata).toEqual({ preJoinerId: pj, documentId: view.id });
    // Nothing names the person, the file, a personal email or a phone.
    const everything = JSON.stringify({ audits: world.auditLog, logged, view });
    for (const secret of [NAME, ORIGINAL_NAME, MARKER, "asha.personal", "90000"]) expect(everything).not.toContain(secret);

    // HR's list of her documents shows it; HR's 3a list of a person by the pre-joiner's id is the person 404.
    expect((await listFor(pj)).map((d) => d.id)).toEqual([view.id]);
    const asPerson = await refusedWith(run(() => svc.listHrDocuments(HAL(), pj, "hr", {})));
    expect(asPerson.code).toBe("HR_PERSON_NOT_FOUND");
  });

  it("a second HR person verifies it; the uploader gets 403 HR_DOCUMENT_SELF_CHECK (S5); no decision notice is sent", async () => {
    const pj = addPreJoiner();
    const { id } = await uploadFor(pj);
    const self = await refusedWith(run(() => svc.verifyHrDocument(HAL(), id)));
    expect(self.statusCode).toBe(403);
    expect(self.code).toBe("HR_DOCUMENT_SELF_CHECK");
    const selfReject = await refusedWith(run(() => svc.rejectHrDocument(HAL(), id, { reason: "Upload a clearer copy." })));
    expect(selfReject.code).toBe("HR_DOCUMENT_SELF_CHECK");

    const verified = await run(() => svc.verifyHrDocument(HANA(), id));
    expect(verified).toMatchObject({ id, status: "VERIFIED", userId: null, preJoinerId: pj, decidedBy: { id: "hana", name: "Hana Test" } });
    const audit = docAudits().find((a) => a.action === "hr.document_verified")!;
    expect(audit.metadata).toEqual({ preJoinerId: pj, documentId: id });
    // The pre-joiner has no login: no notice, to anyone.
    await new Promise((r) => setTimeout(r, 0));
    expect(notices.sent).toEqual([]);

    // A reject on another document: the reason on the row only; again no notice.
    const other = addDoc({ preJoinerId: pj, uploadedById: "hal" });
    const rejected = await run(() => svc.rejectHrDocument(HANA(), other, { reason: "Upload a clearer copy." }));
    expect(rejected.status).toBe("REJECTED");
    expect(docAudits().find((a) => a.action === "hr.document_rejected")!.metadata).toEqual({ preJoinerId: pj, documentId: other });
    await new Promise((r) => setTimeout(r, 0));
    expect(notices.sent).toEqual([]);
  });

  it("an upload or a verify on a WITHDRAWN or JOINED pre-joiner is 409 HR_PRE_JOINER_CLOSED; delete and download still work", async () => {
    for (const status of ["WITHDRAWN", "JOINED"] as const) {
      const pj = addPreJoiner();
      const { id } = await uploadFor(pj, { typeId: T_DEGREE }, HAL(), pdf(status));
      joinerRow(pj).status = status;
      const filesBefore = await fsp.readdir(path.join(storeDir, ORG));

      const up = await refusedWith(uploadFor(pj, { typeId: T_PAN }, HAL(), pdf(`${status}-2`)));
      expect([up.statusCode, up.code]).toEqual([409, "HR_PRE_JOINER_CLOSED"]);
      // Refused before any file is written.
      expect(await fsp.readdir(path.join(storeDir, ORG))).toEqual(filesBefore);
      for (const decide of [() => svc.verifyHrDocument(HANA(), id), () => svc.rejectHrDocument(HANA(), id, { reason: "Upload a clearer copy." })]) {
        const refused = await refusedWith(run(decide));
        expect([refused.statusCode, refused.code]).toEqual([409, "HR_PRE_JOINER_CLOSED"]);
      }
      expect(docRow(id).status).toBe("PENDING");

      const file = await run(() => svc.downloadHrDocument(HANA(), id));
      expect(file.bytes.toString("latin1")).toContain(`${MARKER} ${status}`);
      expect(docAudits().filter((a) => a.action === "hr.document_viewed").at(-1)!.metadata).toEqual({ preJoinerId: pj, documentId: id });
      await run(() => svc.deleteHrDocument(HANA(), id));
      expect(docRow(id).deletedAt).toBeInstanceOf(Date);
      expect(docAudits().filter((a) => a.action === "hr.document_deleted").at(-1)!.metadata).toEqual({ preJoinerId: pj, documentId: id });
    }
  });

  it("plan 6 D20: an erased candidate is read-only: upload, verify and reject are 409 HR_PERSON_ERASED, before any file is written; an erase under the lock too", async () => {
    const pj = addPreJoiner();
    const { id } = await uploadFor(pj, { typeId: T_DEGREE }, HAL(), pdf("before-erase"));
    joinerRow(pj).erasedAt = new Date();
    const filesBefore = await fsp.readdir(path.join(storeDir, ORG));
    const up = await refusedWith(uploadFor(pj, { typeId: T_PAN }, HAL(), pdf("after-erase")));
    expect([up.statusCode, up.code]).toEqual([409, "HR_PERSON_ERASED"]);
    expect(await fsp.readdir(path.join(storeDir, ORG))).toEqual(filesBefore);
    for (const decide of [() => svc.verifyHrDocument(HANA(), id), () => svc.rejectHrDocument(HANA(), id, { reason: "Upload a clearer copy." })]) {
      const refused = await refusedWith(run(decide));
      expect([refused.statusCode, refused.code]).toEqual([409, "HR_PERSON_ERASED"]);
    }
    expect(docRow(id).status).toBe("PENDING");
    // The erase committed after the early read: refused under the pre-joiner lock, and the file goes.
    const other = addPreJoiner();
    changeBeforeNextTransaction(() => (joinerRow(other).erasedAt = new Date()));
    const late = await refusedWith(uploadFor(other, { typeId: T_PAN }, HAL(), pdf("late-erase")));
    expect([late.statusCode, late.code]).toEqual([409, "HR_PERSON_ERASED"]);
    expect(await fsp.readdir(path.join(storeDir, ORG))).toEqual(filesBefore);
  });

  it("the status is checked again under the pre-joiner's lock: a withdraw that commits after the early read refuses the upload and the verify, and the file goes", async () => {
    const pj = addPreJoiner();
    const { id } = await uploadFor(pj, { typeId: T_DEGREE });
    changeBeforeNextTransaction(() => (joinerRow(pj).status = "WITHDRAWN"));
    const up = await refusedWith(uploadFor(pj, { typeId: T_PAN }, HAL(), pdf("late")));
    expect(up.code).toBe("HR_PRE_JOINER_CLOSED");
    expect(world.hrDocument).toHaveLength(1);
    expect(await fsp.readdir(path.join(storeDir, ORG))).toHaveLength(1);

    joinerRow(pj).status = "OFFERED";
    changeBeforeNextTransaction(() => (joinerRow(pj).status = "JOINED"));
    const verify = await refusedWith(run(() => svc.verifyHrDocument(HANA(), id)));
    expect(verify.code).toBe("HR_PRE_JOINER_CLOSED");
    expect(docRow(id).status).toBe("PENDING");
  });

  it("an upload needs documents and onboarding switched on", async () => {
    const pj = addPreJoiner();
    gate.onboardingOn = false;
    const offboard = await refusedWith(uploadFor(pj));
    expect([offboard.statusCode, offboard.code]).toEqual([403, "HRMS_MODULE_OFF"]);
    gate.onboardingOn = true;
    gate.docsOn = false;
    const docsOff = await refusedWith(uploadFor(pj));
    expect([docsOff.statusCode, docsOff.code]).toEqual([403, "HRMS_MODULE_OFF"]);
    expect(world.hrDocument).toHaveLength(0);
    // Reads need no module (4a D12): the list still answers.
    expect(await listFor(pj)).toEqual([]);
  });

  it("only hr:manage AND hr:view upload; without hr:view the list is the pre-joiner 404, the same as an unknown id", async () => {
    const pj = addPreJoiner();
    for (const who of [HOPE(), ADMIN(), MANAGER(), EMPLOYEE()]) {
      const refused = await refusedWith(uploadFor(pj, { typeId: T_DEGREE }, who));
      expect([refused.statusCode, refused.code]).toEqual([403, "HR_PRE_JOINER_FORBIDDEN"]);
    }
    for (const who of [ADMIN(), MANAGER(), EMPLOYEE(), actor("solo", ["hr:documents:sensitive"])]) {
      const refused = await refusedWith(listFor(pj, who));
      expect([refused.statusCode, refused.code]).toEqual([404, "HR_PRE_JOINER_NOT_FOUND"]);
    }
    for (const unknown of [randomUUID(), "", "x".repeat(192)]) {
      expect((await refusedWith(listFor(unknown))).code).toBe("HR_PRE_JOINER_NOT_FOUND");
      expect((await refusedWith(uploadFor(unknown))).code).toBe("HR_PRE_JOINER_NOT_FOUND");
    }
    expect(world.hrDocument).toHaveLength(0);
  });

  it("the duplicate check is per pre-joiner: the same file for two pre-joiners is fine, twice for one is 409 HR_DOCUMENT_TYPE_ON_FILE (or HR_DOCUMENT_DUPLICATE for a type that allows several)", async () => {
    const one = addPreJoiner();
    const two = addPreJoiner({ name: "Ravi Test" });
    await uploadFor(one, { typeId: T_DEGREE }, HAL(), pdf("same"));
    await uploadFor(two, { typeId: T_DEGREE }, HAL(), pdf("same"));
    const again = await refusedWith(uploadFor(one, { typeId: T_DEGREE }, HAL(), pdf("same")));
    expect([again.statusCode, again.code]).toEqual([409, "HR_DOCUMENT_TYPE_ON_FILE"]);
    const degree = world.hrDocumentType.find((t) => t.id === T_DEGREE)!;
    degree.allowSeveral = true;
    expect((await refusedWith(uploadFor(one, { typeId: T_DEGREE, label: "Test masters" }, HAL(), pdf("same")))).code).toBe("HR_DOCUMENT_DUPLICATE");
    degree.allowSeveral = false;
    expect(world.hrDocument).toHaveLength(2);
    // The same file on a user's record does not clash with a pre-joiner's either.
    const userCopy = await run(() => svc.uploadHrDocument(HAL(), "eve", "hr", upload({ typeId: T_DEGREE }, pdf("same"))));
    expect(userCopy.userId).toBe("eve");
  });

  it("a purge request on a pre-joiner document is 409 HR_DOCUMENT_NOT_JOINED", async () => {
    const pj = addPreJoiner();
    const id = addDoc({ preJoinerId: pj });
    const deleted = addDoc({ preJoinerId: pj, deletedAt: new Date(), deletedById: "hal" });
    for (const doc of [id, deleted]) {
      const target = await refusedWith(run(() => svc.hrDocumentPurgeTarget(HANA(), doc)));
      expect([target.statusCode, target.code]).toEqual([409, "HR_DOCUMENT_NOT_JOINED"]);
      expect(target.message).toBe("This person hasn't joined. Delete the document instead; the retention rule removes it later.");
      const request = await refusedWith(run(() => purge.requestHrDocumentPurge(HANA(), doc, { reason: "A copy filed by mistake." })));
      expect(request.code).toBe("HR_DOCUMENT_NOT_JOINED");
    }
    expect(world.hrChangeRequest).toHaveLength(0);
    // The hidden and locked answers still come first: a MEDICAL one without the key is the unknown-id 404.
    const medical = addDoc({ preJoinerId: pj, typeId: T_MEDICAL });
    expect((await refusedWith(run(() => svc.hrDocumentPurgeTarget(HUGO(), medical)))).code).toBe("HR_DOCUMENT_NOT_FOUND");
    const pan = addDoc({ preJoinerId: pj, typeId: T_PAN });
    expect((await refusedWith(run(() => svc.hrDocumentPurgeTarget(HUGO(), pan)))).code).toBe("HR_DOCUMENT_RESTRICTED");
    expect((await refusedWith(run(() => svc.hrDocumentPurgeTarget(HOPE(), id)))).code).toBe("HR_DOCUMENT_FORBIDDEN");
  });

  it("/profile/me never lists or serves a pre-joiner document, whoever asks (Review Focus 4)", async () => {
    const pj = addPreJoiner();
    const { id } = await uploadFor(pj, { typeId: T_DEGREE });
    const medical = addDoc({ preJoinerId: pj, typeId: T_MEDICAL });
    for (const who of [HAL(), HANA(), HUGO(), ADMIN(), MANAGER(), EMPLOYEE(), ASHA_USER()]) {
      // Their own /profile/me list: their own documents only.
      expect(await run(() => svc.listHrDocuments(who, who.id, "self", {}))).toEqual([]);
    }
    // Download decides its route family from the owner: a pre-joiner's document is always "hr", so without hr:view it is the 404.
    for (const who of [ADMIN(), MANAGER(), EMPLOYEE(), ASHA_USER(), HOPE()]) {
      const refused = await refusedWith(run(() => svc.downloadHrDocument({ ...who, permissions: who.permissions.filter((k) => k !== "hr:view") }, id)));
      expect([refused.statusCode, refused.code]).toEqual([404, "HR_DOCUMENT_NOT_FOUND"]);
    }
    // MEDICAL: hidden from HR without hr:documents:sensitive (absent from the list, download is the 404), open with it.
    expect((await listFor(pj, HUGO())).map((d) => d.id)).toEqual([id]);
    expect((await refusedWith(run(() => svc.downloadHrDocument(HUGO(), medical)))).code).toBe("HR_DOCUMENT_NOT_FOUND");
    expect((await refusedWith(run(() => svc.verifyHrDocument(HUGO(), medical)))).code).toBe("HR_DOCUMENT_NOT_FOUND");
    expect((await refusedWith(run(() => svc.deleteHrDocument(HUGO(), medical)))).code).toBe("HR_DOCUMENT_NOT_FOUND");
    expect((await listFor(pj, HANA())).map((d) => d.id).sort()).toEqual([id, medical].sort());
    // Nobody can delete or decide one through a self shortcut: an employee is the 404.
    expect((await refusedWith(run(() => svc.deleteHrDocument(EMPLOYEE(), id)))).code).toBe("HR_DOCUMENT_NOT_FOUND");
    expect((await refusedWith(run(() => svc.verifyHrDocument(MANAGER(), id)))).code).toBe("HR_DOCUMENT_NOT_FOUND");
  });

  it("the list: newest first, deleted ones only for hr:manage with includeDeleted, never purged, never a row a conversion moved", async () => {
    const pj = addPreJoiner();
    const live = addDoc({ preJoinerId: pj });
    const deleted = addDoc({ preJoinerId: pj, deletedAt: new Date(), deletedById: "hal" });
    addDoc({ preJoinerId: pj, purgedAt: new Date(), deletedAt: new Date() });
    // Someone else's documents, and a malformed row naming a user too (the user owns it: hrDocumentOwnerOf).
    addDoc({ preJoinerId: addPreJoiner() });
    addDoc({ userId: "eve", preJoinerId: pj });
    expect((await listFor(pj)).map((d) => d.id)).toEqual([live]);
    expect((await listFor(pj, HAL(), { includeDeleted: "true" })).map((d) => d.id)).toEqual([deleted, live]);
    expect((await listFor(pj, HOPE(), { includeDeleted: "true" })).map((d) => d.id)).toEqual([live]);
    // The strict query schema (fixed messages) refuses anything else, before any read.
    await expect(listFor(pj, HAL(), { includeDeleted: "yes" })).rejects.toThrow("Choose whether to include deleted documents.");
  });

  it("the 3a queue and the 3b expiry sweep ignore pre-joiner documents", async () => {
    const pj = addPreJoiner();
    addDoc({ preJoinerId: pj, status: "PENDING" });
    const passport = addDoc({ preJoinerId: pj, typeId: T_PASSPORT, status: "VERIFIED", expiresOn: new Date(`${plus(7)}T00:00:00.000Z`) });
    const userDoc = addDoc({ userId: "eve", uploadedById: "eve", status: "PENDING" });
    const queue = await run(() => svc.listHrDocumentQueue(HAL(), {}));
    expect(queue.items.map((i) => i.id)).toEqual([userDoc]);

    const sweep = await run(() => expiry.runHrDocumentExpiryReminders());
    expect(sweep.claimed).toBe(0);
    expect(docRow(passport).expiryRemindedDays).toBeNull();
    expect(dispatched.notices).toEqual([]);
    const expiring = await run(() => expiry.listExpiringHrDocuments(HAL(), {}));
    expect(JSON.stringify(expiring)).not.toContain(passport);
  });

  it("the quota counts pre-joiner bytes like any other", async () => {
    const pj = addPreJoiner();
    addDoc({ preJoinerId: pj, sizeBytes: 100 * 1024 * 1024 });
    const full = await refusedWith(uploadFor(pj, { typeId: T_PAN }));
    expect(full.code).toBe("HR_STORAGE_FULL");
    const userFull = await refusedWith(run(() => svc.uploadHrDocument(HAL(), "eve", "hr", upload({ typeId: T_DEGREE }))));
    expect(userFull.code).toBe("HR_STORAGE_FULL");
  });

  it("an action locks the type S, then the pre-joiner FOR UPDATE, then the actor; a document moved meanwhile is 409 HR_REQUEST_BUSY", async () => {
    const pj = addPreJoiner();
    const locks = watchLocks();
    const { id } = await uploadFor(pj, { typeId: T_DEGREE });
    // Gap fix D1: the storage reservation's meter lock is its own earlier transaction; the storing transaction's order is unchanged.
    const storing = locks.filter((s) => !s.sql.includes("`HrStorageMeter`"));
    expect(locks.length).toBeGreaterThan(storing.length);
    expect(storing.map((s) => s.sql)).toEqual([
      "SELECT id FROM `HrDocumentType` WHERE id = ? LOCK IN SHARE MODE",
      "SELECT id FROM `HrPreJoiner` WHERE id = ? FOR UPDATE",
      "SELECT id FROM `User` WHERE id = ? FOR UPDATE"
    ]);
    expect(storing.map((s) => s.values)).toEqual([[T_DEGREE], [pj], ["hal"]]);

    for (const action of [() => svc.verifyHrDocument(HANA(), id), () => svc.deleteHrDocument(HANA(), id)]) {
      raw.length = 0;
      changeBeforeNextTransaction(() => {
        // A conversion committed between the early read and the locks: the row is the new account's now.
        docRow(id).userId = "asha-user";
        docRow(id).preJoinerId = null;
      });
      const busy = await refusedWith(run(action));
      expect([busy.statusCode, busy.code]).toEqual([409, "HR_REQUEST_BUSY"]);
      expect(raw.map((s) => s.sql)).toEqual([
        "SELECT id FROM `HrDocumentType` WHERE id = ? LOCK IN SHARE MODE",
        "SELECT id FROM `HrPreJoiner` WHERE id = ? FOR UPDATE",
        "SELECT id FROM `User` WHERE id = ? FOR UPDATE"
      ]);
      expect(raw[2].values).toEqual(["hana"]);
      expect(docRow(id)).toMatchObject({ status: "PENDING", deletedAt: null });
      docRow(id).userId = null;
      docRow(id).preJoinerId = pj;
    }
    // Nothing locked the pre-joiner after a User row, and no User row but the actor's was locked.
    raw.length = 0;
    await run(() => svc.verifyHrDocument(HANA(), id));
    expect(raw.map((s) => s.values)).toEqual([[T_DEGREE], [pj], ["hana"]]);
  });

  it("moveHrPreJoinerDocumentsTx re-owns every row, deleted ones included, and the moved file still downloads (same AAD)", async () => {
    const pj = addPreJoiner();
    const { id } = await uploadFor(pj, { typeId: T_DEGREE }, HAL(), pdf("moved"));
    const deleted = addDoc({ preJoinerId: pj, deletedAt: new Date(), deletedById: "hal" });
    const purged = addDoc({ preJoinerId: pj, purgedAt: new Date(), deletedAt: new Date(), dataKeyEnc: null, sha256: null });
    const someoneElse = addDoc({ preJoinerId: addPreJoiner() });
    const malformed = addDoc({ userId: "eve", preJoinerId: pj });
    const policyFile = addDoc({});
    const bytesBefore = await fsp.readdir(path.join(storeDir, ORG));

    const moved = await run(() => client.$transaction((tx: never) => svc.moveHrPreJoinerDocumentsTx(tx, pj, "asha-user")));
    expect(moved).toBe(3);
    for (const doc of [id, deleted, purged]) expect(docRow(doc)).toMatchObject({ userId: "asha-user", preJoinerId: null });
    expect(docRow(someoneElse).userId).toBeNull();
    // A row that names a user is that user's (hrDocumentOwnerOf): never re-owned to another account.
    expect(docRow(malformed)).toMatchObject({ userId: "eve", preJoinerId: pj });
    expect(docRow(policyFile)).toMatchObject({ userId: null, preJoinerId: null });
    // The bytes were not touched: same files, and the moved one decrypts (the AAD is the document id, not the owner).
    expect(await fsp.readdir(path.join(storeDir, ORG))).toEqual(bytesBefore);
    const asHr = await run(() => svc.downloadHrDocument(HANA(), id));
    expect(asHr.bytes.toString("latin1")).toContain(`${MARKER} moved`);
    const asOwner = await run(() => svc.downloadHrDocument(ASHA_USER(), id));
    expect(asOwner.bytes.toString("latin1")).toContain(`${MARKER} moved`);
    expect(docAudits().filter((a) => a.action === "hr.document_viewed").at(-1)!.metadata).toEqual({ subjectUserId: "asha-user", documentId: id });
    // It is now an ordinary user document: on her /profile/me list, in the pre-joiner's list no more, and purge-requestable.
    expect((await run(() => svc.listHrDocuments(ASHA_USER(), "asha-user", "self", {}))).map((d) => d.id)).toEqual([id]);
    expect(await listFor(pj)).toEqual([]);
    expect(await run(() => svc.hrDocumentPurgeTarget(HANA(), id))).toEqual({ documentId: id, subjectUserId: "asha-user" });
  });

  it("delete works when the pre-joiner row is gone (D12: any status, same lock statement); verify and reject are the pre-joiner 404", async () => {
    const pj = addPreJoiner();
    const id = addDoc({ preJoinerId: pj });
    const other = addDoc({ preJoinerId: pj });
    world.hrPreJoiner.splice(0, world.hrPreJoiner.length);
    for (const decide of [() => svc.verifyHrDocument(HANA(), id), () => svc.rejectHrDocument(HANA(), id, { reason: "Upload a clearer copy." })]) {
      const refused = await refusedWith(run(decide));
      expect([refused.statusCode, refused.code]).toEqual([404, "HR_PRE_JOINER_NOT_FOUND"]);
    }
    const locks = watchLocks();
    await run(() => svc.deleteHrDocument(HANA(), id));
    expect(docRow(id).deletedAt).toBeInstanceOf(Date);
    expect(locks.map((s) => s.sql)).toEqual([
      "SELECT id FROM `HrDocumentType` WHERE id = ? LOCK IN SHARE MODE",
      "SELECT id FROM `HrPreJoiner` WHERE id = ? FOR UPDATE",
      "SELECT id FROM `User` WHERE id = ? FOR UPDATE"
    ]);
    expect(docAudits().at(-1)!.metadata).toEqual({ preJoinerId: pj, documentId: id });
    expect(docRow(other).deletedAt).toBeNull();
  });

  it("the owner check under the lock compares ids by the collation: another spelling of the same pre-joiner is not a move", async () => {
    const pj = addPreJoiner();
    const id = addDoc({ preJoinerId: pj });
    changeBeforeNextTransaction(() => (docRow(id).preJoinerId = pj.toUpperCase()));
    await run(() => svc.deleteHrDocument(HANA(), id));
    expect(docRow(id).deletedAt).toBeInstanceOf(Date);
  });

  it("hrDocumentOwnerOf: userId wins, then preJoinerId, else null (a policy file)", () => {
    expect(svc.hrDocumentOwnerOf({ userId: "u", preJoinerId: null })).toEqual({ kind: "user", id: "u" });
    expect(svc.hrDocumentOwnerOf({ userId: "u", preJoinerId: "p" })).toEqual({ kind: "user", id: "u" });
    expect(svc.hrDocumentOwnerOf({ userId: null, preJoinerId: "p" })).toEqual({ kind: "preJoiner", id: "p" });
    expect(svc.hrDocumentOwnerOf({ userId: null, preJoinerId: null })).toBeNull();
    expect(svc.hrDocumentOwnerOf({ userId: "", preJoinerId: "" })).toBeNull();
  });

  it("a user document keeps its 3a audit shape and decision notice (every 3a user-document test still passes unchanged)", async () => {
    const view = await run(() => svc.uploadHrDocument(EMPLOYEE(), "eve", "self", upload({ typeId: T_DEGREE })));
    expect(view).toMatchObject({ userId: "eve", preJoinerId: null });
    expect(docAudits()[0].metadata).toEqual({ subjectUserId: "eve", documentId: view.id });
    await run(() => svc.verifyHrDocument(HAL(), view.id));
    await new Promise((r) => setTimeout(r, 0));
    expect(notices.sent).toEqual([["eve", view.id, "VERIFIED"]]);
  });
});

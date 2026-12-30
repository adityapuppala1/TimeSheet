/**
 * HRMS phase 6 (plan 6 Task 5; D10, D11, D14; Review Focus 4): the anonymiser and both erase paths, driven through the
 * REAL maker-checker engine (RETENTION_ERASE), the REAL candidate erase and the REAL encrypted document store (a temp
 * directory), against the in-memory tenant of tests/helpers/hr-change-world.ts.
 *
 * The world has no JSON-path filter, which the audit scrub's `metadata.subjectUserId` branch needs: auditLog's reads are
 * wrapped here with a local evaluator (the world itself is Task 1's and is not changed). The HRMS gate is mocked; the
 * engine's notices and every notification are captured, never sent (the dev box sends real mail).
 *
 * Invented people only: Asha Test (the former employee), Kiran Test (a candidate), HR admins Hana and Hugh, HR Hal.
 * Every free-text value carries "MARKER-ASHA" / "MARKER-KIRAN" so a test can prove it is gone from every row, view,
 * error and log line.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { addHrUser, emptyHrWorld, hrWorldClient, matchWhere, permissionsOf, seedHrRoles, setFallback, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { makeTestHandler } from "../helpers/hr-test-handler.js";
import { seedPerformance } from "../helpers/hr-performance-seed.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ coreOn: true }));

vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/hrms-settings.service.js")>();
  const { AppError: Err } = await import("../../src/middleware/error.js");
  const status = () => ({
    entitled: { core: true, documents: true, onboarding: true, offboarding: true, payroll: false },
    enabled: { core: gate.coreOn, documents: gate.coreOn, onboarding: gate.coreOn, offboarding: gate.coreOn, payroll: false },
    documentStorageMb: 0
  });
  return {
    ...actual,
    assertHrmsModuleEnabled: vi.fn(async () => {
      if (!gate.coreOn) throw new Err(403, "People (HR) is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
      return status();
    }),
    getHrmsStatus: vi.fn(async () => status()),
    isHrmsModuleOn: vi.fn(async (m: "core") => status().enabled[m]),
    getHrmsSettings: vi.fn(async () => ({ checkerFallbackToSuperAdmin: false, hrRecordRetentionYears: 8 }))
  };
});

vi.mock("../../src/services/hr-change/notices.js", () => ({
  noticeChangeRequested: vi.fn(async () => undefined),
  noticeChangeDecided: vi.fn(async () => undefined),
  noticeSubject: vi.fn(async () => undefined)
}));
vi.mock("../../src/services/notify.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/notify.service.js")>()),
  dispatchNotification: vi.fn(async () => undefined)
}));

await import("../../src/services/hr-change/handlers/index.js");
const registry = await import("../../src/services/hr-change/registry.js");
const engine = await import("../../src/services/hr-change/hr-change.service.js");
const eraseHandler = await import("../../src/services/hr-retention/retention-erase.handler.js");
const preview = await import("../../src/services/hr-retention/retention-preview.js");
const anonymiser = await import("../../src/services/hr-retention/anonymiser.js");
const candidate = await import("../../src/services/hr-retention/pre-joiner-erase.js");
const rules = await import("../../src/services/hr-retention/retention-rules.js");
const { prisma } = await import("../../src/config/prisma.js");
const { setHrDocumentsDirForTests, writeHrDocumentFile } = await import("../../src/services/hr-documents/document-store.js");

const ORG = "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const ASHA = "a5000000-0000-4000-8000-000000000001";
const PJ_ASHA = "a5000000-0000-4000-8000-0000000000aa";
const KIRAN_PJ = "c1000000-0000-4000-8000-000000000001";
const T_PAN = "b1000000-0000-4000-8000-000000000001";
const T_DEGREE = "b1000000-0000-4000-8000-000000000002";
const T_MEDICAL = "b1000000-0000-4000-8000-000000000003";
const CASE_ASHA = "e1000000-0000-4000-8000-000000000001";
const CASE_KIRAN = "e1000000-0000-4000-8000-000000000002";
const MARK = "MARKER-ASHA";
const MARK_K = "MARKER-KIRAN";

let world: HrChangeWorld;
let client: Record<string, any>;
let storeDir: string;
let logged: string[];

const actor = (id: string, permissions: string[]) => ({ id, role: "X", permissions, ip: "10.0.0.9" });
const HANA = () => actor("hana", permissionsOf("HR_ADMIN"));
const HUGH = () => actor("hugh", permissionsOf("HR_ADMIN"));
const HAL = () => actor("hal", permissionsOf("HR"));
const CONFIG_NO_APPROVE = () => actor("hope", ["hr:view", "hr:manage", "hr:config"]);
const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);
const day = (d: string) => new Date(`${d}T00:00:00Z`);

async function refusedWith(p: Promise<unknown>): Promise<AppError> {
  const error = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(AppError);
  return error as AppError;
}

/* ----------------------- the JSON-path audit reads ----------------------- */

/** AuditLogWhereInput with `metadata: { path: "$.x", equals }`; every other leaf goes to the world's own matcher. */
function auditMatch(row: Record<string, any>, where: Record<string, any> | undefined): boolean {
  if (!where) return true;
  for (const [key, cond] of Object.entries(where)) {
    if (cond === undefined) continue;
    if (key === "AND" || key === "NOT") {
      const all = [cond].flat() as Record<string, any>[];
      const hit = key === "AND" ? all.every((w) => auditMatch(row, w)) : !all.some((w) => auditMatch(row, w));
      if (!hit) return false;
      continue;
    }
    if (key === "OR") {
      if (!(cond as Record<string, any>[]).some((w) => auditMatch(row, w))) return false;
      continue;
    }
    if (key === "metadata" && cond && typeof cond === "object" && "path" in cond) {
      const value = row.metadata?.[String(cond.path).replace(/^\$\./, "")];
      if (value === undefined || value !== cond.equals) return false;
      continue;
    }
    if (!matchWhere(world, "auditLog", row, { [key]: cond })) return false;
  }
  return true;
}

function withJsonPathAudit(): void {
  const pick = (row: Record<string, any>, select?: Record<string, boolean>) =>
    select ? Object.fromEntries(Object.keys(select).filter((k) => select[k]).map((k) => [k, structuredClone(row[k])])) : structuredClone(row);
  client.auditLog.findMany = async (args: { where?: any; select?: any; orderBy?: any; take?: number } = {}) => {
    const rows = world.auditLog.filter((r) => auditMatch(r, args.where)).sort((a, b) => String(a.id).localeCompare(String(b.id)));
    return rows.slice(0, args.take ?? 1e9).map((r) => pick(r, args.select));
  };
  client.auditLog.count = async (args: { where?: any } = {}) => world.auditLog.filter((r) => auditMatch(r, args.where)).length;
}

/* ------------------------------ fixtures ------------------------------ */

function addType(id: string, name: string, years: number, over: Record<string, unknown> = {}) {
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
    sensitive: false,
    retentionYearsAfterExit: years,
    sortOrder: 0,
    archivedAt: null,
    updatedById: null,
    createdAt: new Date("2016-01-01T00:00:00Z"),
    updatedAt: new Date("2016-01-01T00:00:00Z"),
    ...over
  });
}

async function addStoredDoc(over: Record<string, unknown>): Promise<string> {
  const id = randomUUID();
  const sealed = await run(() => writeHrDocumentFile(id, Buffer.from(`%PDF-1.4\n% ${MARK} ${id}\n%%EOF\n`, "latin1")));
  world.hrDocument.push({
    id,
    userId: ASHA,
    preJoinerId: null,
    typeId: T_PAN,
    fileName: `${MARK}-pan.pdf`,
    mime: "application/pdf",
    sizeBytes: sealed.sizeBytes,
    sha256: sealed.sha256,
    storageKey: sealed.storageKey,
    dataKeyEnc: sealed.dataKeyEnc,
    status: "REJECTED",
    rejectReason: `${MARK} number visible`,
    expiresOn: null,
    expiryRemindedDays: null,
    uploadedById: ASHA,
    decidedById: "hal",
    decidedAt: new Date("2015-06-01T00:00:00Z"),
    deletedAt: null,
    deletedById: null,
    purgedAt: null,
    purgedById: null,
    createdAt: new Date(Date.UTC(2015, 5, 1, 0, world.hrDocument.length)),
    updatedAt: new Date("2015-06-01T00:00:00Z"),
    ...over
  });
  return id;
}

const fileOf = (id: string) => path.join(storeDir, ORG, `${id}.bin`);

/** A decided PROFILE_SENSITIVE request about Asha, made and approved through the engine while she was active. */
async function decidedRequestAboutAsha(): Promise<string> {
  const view = await run(() =>
    engine.createHrChangeRequest(HAL(), { kind: "PROFILE_SENSITIVE", subjectUserId: ASHA, payload: { field: "designation", value: `${MARK} Lead` }, reason: `${MARK} promotion` })
  );
  const row = world.hrChangeRequest.find((r) => r.id === view.id)!;
  await run(() => engine.approveHrChangeRequest(HUGH(), view.id, { payloadHash: row.payloadHash, note: `${MARK} ok` }));
  return view.id;
}

interface Fixture {
  docs: { pan: string; degree: string; medical: string };
  requestId: string;
}

/** Asha Test, a former employee whose exit day is `exitDay`, with one of everything an erase touches. */
async function seedAsha(exitDay: string): Promise<Fixture> {
  const requestId = await decidedRequestAboutAsha();
  const asha = world.user.find((u) => u.id === ASHA)!;
  Object.assign(asha, { status: "INACTIVE", lastWorkingDate: day(exitDay) });
  world.employeeProfile.push({
    userId: ASHA,
    personalEmail: `${MARK}@example.test`,
    legalName: `${MARK} Legal`,
    panEnc: `${MARK}-cipher`,
    panLast4: "234F",
    bankAccountIdx: `${MARK}-idx`,
    previousWorkEmail: `${MARK}.old@example.test`,
    workEmailChangedAt: new Date("2015-01-01T00:00:00Z"),
    createdAt: new Date("2015-01-01T00:00:00Z"),
    updatedAt: new Date("2015-01-01T00:00:00Z")
  });
  world.hrExit.push({
    id: randomUUID(),
    userId: ASHA,
    type: "RESIGNATION",
    status: "COMPLETED",
    openKey: null,
    submittedOn: day(exitDay),
    submittedById: ASHA,
    proposedLastDay: day(exitDay),
    lastWorkingDate: day(exitDay),
    reasonEnc: `${MARK}-reason-cipher`,
    interviewEnc: `${MARK}-interview-cipher`,
    rehireEligible: true,
    erasedAt: null,
    createdAt: day(exitDay),
    updatedAt: day(exitDay)
  });
  const runId = randomUUID();
  world.hrChecklistRun.push({ id: runId, templateId: "t1", templateVersion: 1, templateName: "Standard exit", kind: "OFFBOARDING", subjectUserId: ASHA, preJoinerId: null, anchorDate: day(exitDay), status: "CANCELLED", openKey: null, startedById: "hal", cancelledById: "hal", cancelReason: `${MARK} cancel`, completedAt: null, cancelledAt: day(exitDay), createdAt: day(exitDay), updatedAt: day(exitDay) });
  world.hrChecklistTask.push({ id: randomUUID(), runId, title: "Return laptop", description: null, ownerRole: "EMPLOYEE", assigneeId: ASHA, assigneeSource: "AUTO", offsetDays: 0, dueDate: day(exitDay), required: true, requiresDocumentTypeId: null, sortOrder: 0, status: "DONE", note: `${MARK} note`, doneById: ASHA, doneAt: day(exitDay), lastRemindedOn: null, createdAt: day(exitDay), updatedAt: day(exitDay) });
  for (const checkpointDays of [30, 90]) {
    world.hrProbationReview.push({ id: randomUUID(), userId: ASHA, checkpointDays, dueOn: day("2014-03-01"), final: checkpointDays === 90, status: "SUBMITTED", reviewerId: "hal", rating: 4, recommendation: "CONFIRM", strengths: `${MARK} strengths`, improvements: `${MARK} improvements`, remindedAt: null, submittedAt: day("2014-03-01"), createdAt: day("2014-03-01"), updatedAt: day("2014-03-01") });
  }
  world.hrPreJoiner.push({ id: PJ_ASHA, name: "Asha Test", personalEmail: null, phone: null, plannedJoinDate: day("2014-01-01"), designation: `${MARK} Engineer`, department: `${MARK} Team`, managerId: null, siteId: null, employmentType: "FULL_TIME", status: "JOINED", userId: ASHA, acceptedAt: null, joinedAt: day("2014-01-01"), withdrawnAt: null, withdrawReason: null, employeeCodeReason: `${MARK} kept the old number`, createdById: "hal", updatedById: null, convertedById: "hal", createdAt: day("2013-12-01"), updatedAt: day("2014-01-01"), erasedAt: null });
  // Programme phase 2 D13: what positions and requisitions say about her, and one requisition that has nothing to do with her.
  const requisition = (id: string, over: Record<string, unknown>) => world.hrRequisition.push({ id, code: id, title: "Engineer", replacesId: null, requestedById: "hal", description: "Role text", status: "APPROVED", ...over });
  world.hrPosition.push({ id: "pos-asha", code: "POS-0001", title: "Engineer", replacementForId: ASHA, holderId: null, reason: `${MARK} she left`, status: "OPEN" });
  requisition("req-hers", { requestedById: ASHA, justification: `${MARK} her words` });
  requisition("req-other", { justification: "Two more releases a month" });
  world.hrApprovalRequest.push({ id: "ar-hers", kind: "REQUISITION", subjectId: "req-hers" }, { id: "ar-other", kind: "REQUISITION", subjectId: "req-other" });
  // Phase 3 D13: a referral and a note of hers, a message she sent to a candidate (the company's), and somebody else's note.
  world.hrApplication.push({ id: "app-1", jobId: "job-1", candidateId: "cand-1", referredById: ASHA, referralRelationship: `${MARK} my cousin`, referralNote: null, erasedAt: null });
  const entry = (id: string, byId: string, kind: string, text: string) => world.hrApplicationEvent.push({ id, applicationId: "app-1", byId, kind, text });
  entry("en-1", ASHA, "NOTE", `${MARK} good call`);
  entry("en-2", ASHA, "REJECTED", `${MARK} too far away`);
  entry("en-3", ASHA, "EMAILED", "Hello\nWe will write soon");
  entry("en-4", "hal", "NOTE", "Fine");
  const step = (id: string, requestId: string, personId: string, note: string) => world.hrApprovalStep.push({ id, requestId, sortOrder: id === "st-3" ? 2 : 1, personId, status: "APPROVED", note });
  step("st-1", "ar-hers", "hal", `${MARK} about her request`);
  step("st-2", "ar-other", ASHA, `${MARK} her note`);
  step("st-3", "ar-other", "hal", "Fine");
  // Programme phase 6 D22: two reviews and two plans about her, and feedback she wrote about hal.
  seedPerformance(world, { subject: ASHA, reviewer: "hugh", colleague: "hal", hr: "hana", hidden: MARK });
  world.hrPolicyAcknowledgement.push({ id: randomUUID(), policyId: "p1", versionId: "v1", userId: ASHA, acknowledgedAt: day("2014-02-01"), ipAddress: "10.1.2.3" });
  const audit = (action: string, entity: string, entityId: string, metadata: Record<string, unknown>, over: Record<string, unknown> = {}) =>
    world.auditLog.push({ id: randomUUID(), actorId: "hal", action, entity, entityId, metadata, ipAddress: "10.0.0.1", actorType: "USER", actorLabel: null, createdAt: day("2014-06-01"), ...over });
  audit("hr.probation_confirmed", "User", ASHA, { note: `${MARK} confirm note` });
  audit("hr.probation_extended", "User", ASHA, { from: "2014-04-01", to: "2014-06-01", reason: `${MARK} extend reason` });
  audit("hr.pre_joiner_created", "HrPreJoiner", PJ_ASHA, { preJoinerId: PJ_ASHA });
  audit("hr.policy_acknowledged", "HrCompanyPolicy", "p1", { policyId: "p1", versionId: "v1" }, { actorId: ASHA, ipAddress: "10.1.2.3" });
  // Someone else's row is never touched.
  audit("hr.probation_confirmed", "User", "hal", { note: "Hal's own note" });
  // Asha was once an approver: what she wrote about Hal is about Hal (review BLOCKER). Only her IP on it goes.
  audit("hr.probation_confirmed", "User", "hal", { note: "Hal Test confirmed by Asha" }, { actorId: ASHA, ipAddress: "10.1.2.9" });
  audit("hr.change_approved", "HrChangeRequest", "r-hal", { kind: "PROFILE_SENSITIVE", field: "pan", subjectUserId: "hal", beforeMasked: "XXXX1111", afterMasked: "XXXX2222" }, { actorId: ASHA, ipAddress: "10.1.2.9" });
  const docs = {
    pan: await addStoredDoc({ typeId: T_PAN }),
    degree: await addStoredDoc({ typeId: T_DEGREE, fileName: `${MARK}-degree.pdf`, status: "VERIFIED", rejectReason: null }),
    medical: await addStoredDoc({ typeId: T_MEDICAL, fileName: `${MARK}-fitness.pdf`, status: "VERIFIED", rejectReason: null })
  };
  world.hrRetentionCase.push({ id: CASE_ASHA, subjectKind: "USER", subjectUserId: ASHA, preJoinerId: null, openKey: `retention:user:${ASHA}`, status: "OPEN", exitDay: day(exitDay), nextDueOn: day(exitDay), holdReason: null, holdUntil: null, heldById: null, heldAt: null, lastErasedAt: null, closedAt: null, createdAt: new Date(), updatedAt: new Date() });
  return { docs, requestId };
}

const previewOf = (caseId = CASE_ASHA) => run(() => preview.previewHrRetentionCase(HANA(), caseId));
const askErase = async (previewHash: string) => run(() => eraseHandler.requestHrRetentionErase(HANA(), CASE_ASHA, { previewHash, reason: "Retention period ended" }));
const approve = (who: ReturnType<typeof actor>, id: string) =>
  run(() => engine.approveHrChangeRequest(who, id, { payloadHash: world.hrChangeRequest.find((r) => r.id === id)!.payloadHash }));
const caseRow = (id = CASE_ASHA) => world.hrRetentionCase.find((c) => c.id === id)!;

beforeAll(async () => {
  storeDir = await fsp.mkdtemp(path.join(os.tmpdir(), "hr-anonymiser-"));
  setHrDocumentsDirForTests(storeDir);
});

afterAll(async () => {
  setHrDocumentsDirForTests(null);
  await fsp.rm(storeDir, { recursive: true, force: true });
});

beforeEach(async () => {
  gate.coreOn = true;
  await fsp.rm(path.join(storeDir, ORG), { recursive: true, force: true });
  world = emptyHrWorld();
  seedHrRoles(world);
  setFallback(world, false);
  ({ client } = hrWorldClient(world));
  withJsonPathAudit();
  addHrUser(world, { id: ASHA, role: "EMPLOYEE", name: "Asha Test", email: "asha.test@example.test", employeeCode: "EMP-0042", designation: "Engineer", department: "Platform", dateOfBirth: day("1990-05-05"), gender: "FEMALE", lastWorkingDate: null });
  addHrUser(world, { id: "hal", role: "HR", name: "Hal Test" });
  addHrUser(world, { id: "hana", role: "HR_ADMIN", name: "Hana Test" });
  addHrUser(world, { id: "hugh", role: "HR_ADMIN", name: "Hugh Test" });
  addHrUser(world, { id: "hope", role: "HR", name: "Hope Test" });
  addType(T_PAN, "PAN card copy", 3);
  addType(T_DEGREE, "Degree certificate", 8);
  addType(T_MEDICAL, "Test fitness certificate", 3, { category: "MEDICAL", sensitive: true });
  registry.resetHrChangeHandlersForTests();
  registry.registerHrChangeHandler(makeTestHandler());
  registry.registerHrChangeHandler(eraseHandler.RETENTION_ERASE_HANDLER);
  logged = [];
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  registry.resetHrChangeHandlersForTests();
});

describe("the anonymiser covers the subject inventory", () => {
  it("every inventory column marked for erasure is handled (a gap makes every erase throw)", () => {
    expect(anonymiser.hrAnonymiserCoverageGaps()).toEqual([]);
  });
});

describe("RETENTION_ERASE: a former employee (D10, D11)", () => {
  it("previewed, requested by an HR_ADMIN, approved by another: every due category erased exactly per D11 (profile row gone, documents crypto-shredded, exit text, notes, review text and rating, request payloads, pre-joiner name, ack IPs, audit free text)", async () => {
    const fx = await seedAsha("2016-01-10");
    const p = await previewOf();
    expect(p.blockers).toEqual([]);
    expect(p.keptUntil).toEqual([]);
    // Type names, never file names; the medical type is never named.
    expect(p.dueNow).toEqual(
      expect.arrayContaining([
        { category: "profile", label: "HR profile and personal details", count: 2 },
        { category: "documents", label: "PAN card copy", count: 1 },
        { category: "documents", label: "Degree certificate", count: 1 },
        { category: "documents", label: "Restricted documents", count: 1 },
        { category: "exits", label: "Exit reason, interview, and notes of the clearance and handover", count: 1 },
        { category: "checklists", label: "Checklist notes", count: 2 },
        { category: "probation_reviews", label: "Probation reviews", count: 2 },
        { category: "change_requests", label: "HR request details", count: 1 },
        { category: "pre_joiner", label: "Candidate record", count: 1 },
        { category: "acknowledgements", label: "Where policies were accepted from", count: 1 },
        { category: "hiring", label: "Reasons and notes on positions, requisitions and candidates", count: 7 },
        { category: "performance", label: "Goals, reviews and improvement plans", count: 4 },
        { category: "audit", label: "Free text in the HR history", count: expect.any(Number) }
      ])
    );
    expect(JSON.stringify(p)).not.toContain(MARK);
    expect(world.auditLog.filter((a) => a.action === "hr.retention_previewed").map((a) => a.metadata)).toEqual([{ caseId: CASE_ASHA }]);

    const req = await askErase(p.previewHash);
    expect(req).toMatchObject({ kind: "RETENTION_ERASE", status: "PENDING", fieldLabel: "HR record", maker: { id: "hana" } });
    // HR without hr:config cannot ask; the maker cannot approve their own request.
    expect((await refusedWith(run(() => eraseHandler.requestHrRetentionErase(HAL(), CASE_ASHA, { previewHash: p.previewHash, reason: "Retention period ended" })))).code).toBe("HR_RETENTION_FORBIDDEN");
    expect((await refusedWith(approve(HANA(), req.id))).statusCode).toBe(403);
    const decided = await approve(HUGH(), req.id);
    expect(decided).toMatchObject({ status: "APPROVED", checker: { id: "hugh" } });

    expect(world.employeeProfile).toEqual([]);
    for (const id of Object.values(fx.docs)) {
      const d = world.hrDocument.find((r) => r.id === id)!;
      expect(d).toMatchObject({ dataKeyEnc: null, sha256: null, rejectReason: null, fileName: "Erased", purgedById: "hugh" });
      expect(d.purgedAt).toBeInstanceOf(Date);
    }
    expect(world.hrExit[0]).toMatchObject({ reasonEnc: null, interviewEnc: null, rehireEligible: null, type: "RESIGNATION", status: "COMPLETED" });
    expect(world.hrExit[0].erasedAt).toBeInstanceOf(Date);
    expect(world.hrChecklistRun[0].cancelReason).toBeNull();
    expect(world.hrChecklistTask[0].note).toBeNull();
    for (const r of world.hrProbationReview) expect(r).toMatchObject({ rating: null, recommendation: null, strengths: null, improvements: null, checkpointDays: expect.any(Number) });
    const old = world.hrChangeRequest.find((r) => r.id === fx.requestId)!;
    expect(old).toMatchObject({ reason: "Erased", decisionNote: null, payloadEnc: "", beforeEnc: null, beforeMasked: null, afterMasked: null, matchIdx: null });
    expect(old.erasedAt).toBeInstanceOf(Date);
    // The erase request itself is not one of its own items.
    expect(world.hrChangeRequest.find((r) => r.id === req.id)!.erasedAt).toBeNull();
    expect(world.hrPreJoiner[0]).toMatchObject({ name: "Former candidate", designation: null, department: null });
    expect(world.hrPolicyAcknowledgement[0]).toMatchObject({ ipAddress: null, versionId: "v1" });
    expect(world.hrPosition[0]).toMatchObject({ reason: "Erased", code: "POS-0001", status: "OPEN" });
    expect(world.hrRequisition.map((r) => r.justification)).toEqual(["Erased", "Two more releases a month"]);
    expect(world.hrRequisition[0]).toMatchObject({ description: "Role text", requestedById: ASHA });
    expect(world.hrApprovalStep.map((s) => s.note)).toEqual([null, null, "Fine"]);
    expect(world.hrApplication[0]).toMatchObject({ referredById: ASHA, referralRelationship: null, referralNote: null });
    expect(world.hrApplicationEvent.map((e) => e.text)).toEqual([null, null, "Hello\nWe will write soon", "Fine"]);
    const hers = world.hrPerfEntry.filter((e) => e.userId === ASHA);
    for (const e of hers) expect(e).toMatchObject({ finalRating: null, acknowledgementComment: null, hrNotes: null, erasedAt: expect.any(Date), state: expect.any(String) });
    const ofHers = (rows: Array<Record<string, any>>) => rows.filter((r) => hers.some((e) => e.id === r.entryId));
    for (const r of ofHers(world.hrPerfReview)) expect([r.content, r.score, r.workFacts], r.id).toEqual([null, null, null]);
    for (const r of ofHers(world.hrPerfSheet)) expect([r.goals, r.sentGoals]).toEqual([null, null]);
    expect(ofHers(world.hrPerfPeerRequest).map((r) => r.strengths)).toEqual([null]);
    expect(world.hrPerfRatingChange[0]).toMatchObject({ fromRating: null, toRating: null, reason: null });
    expect(world.hrImprovementPlan[0]).toMatchObject({ reason: null, targets: null, support: null, outcome: null, outcomeNote: null, status: "CLOSED" });
    expect(world.hrImprovementPlanNote[0].note).toBeNull();
    // What she wrote about somebody else is about them, and stays.
    expect(world.hrPerfPeerRequest.filter((r) => r.authorId === ASHA).map((r) => r.strengths)).toEqual(["Named words about a colleague", "Anonymous words about a colleague"]);
    expect(world.hrPerfReview.filter((r) => !hers.some((e) => e.id === r.entryId)).every((r) => r.content !== null)).toBe(true);
    const confirm = world.auditLog.find((a) => a.action === "hr.probation_confirmed" && a.entityId === ASHA)!;
    expect(confirm).toMatchObject({ entity: "User", metadata: {} });
    expect(world.auditLog.find((a) => a.action === "hr.probation_extended")!.metadata).toEqual({ from: "2014-04-01", to: "2014-06-01" });
    expect(world.auditLog.find((a) => a.action === "hr.policy_acknowledged")!.ipAddress).toBeNull();
    const aboutHal = world.auditLog.filter((a) => a.entityId === "hal" || a.entityId === "r-hal");
    expect(aboutHal.map((a) => [a.actorId, a.ipAddress, a.metadata])).toEqual([
      ["hal", "10.0.0.1", { note: "Hal's own note" }],
      [ASHA, null, { note: "Hal Test confirmed by Asha" }],
      [ASHA, null, { kind: "PROFILE_SENSITIVE", field: "pan", subjectUserId: "hal", beforeMasked: "XXXX1111", afterMasked: "XXXX2222" }]
    ]);
    // Review SF3: the erase request keeps its trail; the typed reason (and any note) become fixed text.
    expect(world.hrChangeRequest.find((r) => r.id === req.id)).toMatchObject({ kind: "RETENTION_ERASE", status: "APPROVED", reason: "Erased under the retention policy", makerId: "hana", checkerId: "hugh" });
    expect(caseRow()).toMatchObject({ status: "CLOSED", openKey: null });
    // The files go after the commit (afterApproved).
    await vi.waitFor(() => {
      for (const id of Object.values(fx.docs)) expect(fs.existsSync(fileOf(id))).toBe(false);
    });
    await vi.waitFor(() => expect(world.hrDocument.every((d) => d.storageKey === null)).toBe(true));
  });

  it("the 8-year document survives the 3-year erase; the case stays OPEN with its day; the second erase closes the case", async () => {
    world.hrmsSettings[0].hrRecordRetentionYears = 3;
    const fx = await seedAsha("2022-06-30");
    const first = await previewOf();
    expect(first.keptUntil).toEqual([{ category: "documents", label: "Degree certificate", until: "2030-06-30", count: 1 }]);
    await approve(HUGH(), (await askErase(first.previewHash)).id);
    expect(world.hrDocument.find((d) => d.id === fx.docs.degree)).toMatchObject({ purgedAt: null, fileName: `${MARK}-degree.pdf` });
    expect(world.hrDocument.find((d) => d.id === fx.docs.pan)!.purgedAt).toBeInstanceOf(Date);
    expect(caseRow()).toMatchObject({ status: "OPEN", nextDueOn: day("2030-06-30") });
    await vi.waitFor(() => expect(fs.existsSync(fileOf(fx.docs.pan))).toBe(false));
    expect(fs.existsSync(fileOf(fx.docs.degree))).toBe(true);

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2030-07-01T06:00:00Z"));
    const second = await previewOf();
    expect(second.dueNow).toEqual([{ category: "documents", label: "Degree certificate", count: 1 }]);
    await approve(HUGH(), (await askErase(second.previewHash)).id);
    expect(world.hrDocument.find((d) => d.id === fx.docs.degree)).toMatchObject({ dataKeyEnc: null, fileName: "Erased" });
    expect(caseRow()).toMatchObject({ status: "CLOSED", openKey: null });
  });

  it("User.dateOfBirth and gender are nulled; the name, the email, the employee code and the timesheets are untouched", async () => {
    await seedAsha("2016-01-10");
    await approve(HUGH(), (await askErase((await previewOf()).previewHash)).id);
    const asha = world.user.find((u) => u.id === ASHA)!;
    expect(asha).toMatchObject({ dateOfBirth: null, gender: null, name: "Asha Test", email: "asha.test@example.test", employeeCode: "EMP-0042", status: "INACTIVE" });
    expect(asha.lastWorkingDate).toEqual(day("2016-01-10"));
  });

  it("a document added after the preview makes the approval 409 HR_RETENTION_CHANGED and writes nothing", async () => {
    await seedAsha("2016-01-10");
    const req = await askErase((await previewOf()).previewHash);
    await addStoredDoc({ typeId: T_PAN });
    const before = structuredClone(world);
    const e = await refusedWith(approve(HUGH(), req.id));
    expect([e.statusCode, e.code, e.message]).toEqual([409, "HR_RETENTION_CHANGED", "The records changed since the preview. Preview again."]);
    expect(world.hrChangeRequest.find((r) => r.id === req.id)!.status).toBe("PENDING");
    expect(world.employeeProfile).toEqual(before.employeeProfile);
    expect(world.hrDocument).toEqual(before.hrDocument);
    expect(world.auditLog).toEqual(before.auditLog);
  });

  it("a reactivation committed before the approval makes it 409 HR_RETENTION_BLOCKED (ACTIVE) and writes nothing", async () => {
    await seedAsha("2016-01-10");
    const req = await askErase((await previewOf()).previewHash);
    world.user.find((u) => u.id === ASHA)!.status = "ACTIVE";
    const e = await refusedWith(approve(HUGH(), req.id));
    expect([e.statusCode, e.code, e.message]).toEqual([409, "HR_RETENTION_BLOCKED", "This person is active again, so their record is kept."]);
    expect(world.employeeProfile).toHaveLength(1);
    expect(world.hrExit[0].reasonEnc).toBe(`${MARK}-reason-cipher`);
  });

  it("never erases under a hold, an open exit, an open checklist or a pending HR request: each is a blocker in the preview and a 409 at the request", async () => {
    await seedAsha("2016-01-10");
    const hash = (await previewOf()).previewHash;
    const cases: Array<[string, () => void, () => void]> = [
      ["HELD", () => Object.assign(caseRow(), { status: "HELD", holdReason: "LEGAL_CLAIM", holdUntil: null }), () => Object.assign(caseRow(), { status: "OPEN", holdReason: null })],
      ["OPEN_EXIT", () => world.hrExit.push({ id: "x-open", userId: ASHA, type: "RESIGNATION", status: "SUBMITTED", erasedAt: null }), () => world.hrExit.pop()],
      ["OPEN_RUN", () => (world.hrChecklistRun[0].status = "OPEN"), () => (world.hrChecklistRun[0].status = "CANCELLED")],
      [
        "PENDING_REQUEST",
        // Past its expiresAt but still PENDING (the engine has not flipped it yet): it still blocks (review SF1).
        () => world.hrChangeRequest.push({ id: "pending-1", kind: "PROFILE_SENSITIVE", subjectUserId: ASHA, status: "PENDING", expiresAt: new Date(Date.now() - 86_400_000), erasedAt: null }),
        () => world.hrChangeRequest.pop()
      ],
      ["OPEN_CLAIM", () => world.hrExpenseClaim.push({ id: "claim-open", personId: ASHA, status: "PENDING", erasedAt: new Date() }), () => world.hrExpenseClaim.pop()],
      ["OPEN_CLAIM", () => world.hrExpenseClaim.push({ id: "claim-open", personId: ASHA, status: "APPROVED", erasedAt: new Date() }), () => world.hrExpenseClaim.pop()]
    ];
    for (const [blocker, on, off] of cases) {
      on();
      expect((await previewOf()).blockers, blocker).toEqual([blocker]);
      const e = await refusedWith(askErase(hash));
      expect([e.statusCode, e.code], blocker).toEqual([409, "HR_RETENTION_BLOCKED"]);
      off();
    }
    // A hold placed after the request is re-checked at the approval.
    const req = await askErase(hash);
    Object.assign(caseRow(), { status: "HELD", holdReason: "INVESTIGATION", holdUntil: null });
    expect((await refusedWith(approve(HUGH(), req.id))).code).toBe("HR_RETENTION_BLOCKED");
    expect(world.employeeProfile).toHaveLength(1);
  });

  it("the approval has two minutes, and says that nothing was erased when they were not enough", () => {
    expect(eraseHandler.RETENTION_ERASE_HANDLER.longApply).toMatchObject({ timeoutMs: 120_000, tooLong: { code: "HR_ERASE_TOO_LONG", message: expect.stringContaining("nothing was erased") } });
  });

  it("a deleted former employee can be erased (allowDeletedSubject); the subject never appears as maker or checker", async () => {
    await seedAsha("2016-01-10");
    world.user.find((u) => u.id === ASHA)!.deletedAt = new Date("2016-02-01T00:00:00Z");
    const req = await askErase((await previewOf()).previewHash);
    const decided = await approve(HUGH(), req.id);
    expect(decided.status).toBe("APPROVED");
    expect([decided.maker?.id, decided.checker?.id]).toEqual(["hana", "hugh"]);
    expect(world.employeeProfile).toEqual([]);
    // An HR admin never reaches a case about themselves: the same 404 as an unknown id.
    world.hrRetentionCase.push({ ...caseRow(), id: "e1000000-0000-4000-8000-0000000000ff", subjectUserId: "hana", openKey: "retention:user:hana", status: "OPEN" });
    const own = await refusedWith(run(() => preview.previewHrRetentionCase(HANA(), "e1000000-0000-4000-8000-0000000000ff")));
    expect([own.statusCode, own.code]).toEqual([404, "HR_RETENTION_CASE_NOT_FOUND"]);
  });

  it("hr.retention_erased carries the case id, the subject kind and counts only; a second apply finds nothing and counts 0", async () => {
    world.hrmsSettings[0].hrRecordRetentionYears = 3;
    await seedAsha("2022-06-30");
    await approve(HUGH(), (await askErase((await previewOf()).previewHash)).id);
    const rows = world.auditLog.filter((a) => a.action === "hr.retention_erased");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorId: "hugh", entity: "HrRetentionCase", entityId: CASE_ASHA });
    expect(Object.keys(rows[0].metadata).sort()).toEqual(["caseId", "counts", "subjectKind"]);
    expect(rows[0].metadata).toMatchObject({ caseId: CASE_ASHA, subjectKind: "USER", counts: { profile: 2, documents: 2, exits: 1, probation_reviews: 2 } });
    for (const v of Object.values(rows[0].metadata.counts as Record<string, unknown>)) expect(typeof v).toBe("number");

    const again = await run(() =>
      prisma.$transaction((tx) =>
        anonymiser.eraseHrSubjectTx(tx, { kind: "USER", userId: ASHA }, rules.hrRetentionPreviewHash([]), "hugh", "2026-12-15", { caseId: CASE_ASHA })
      )
    );
    expect(Object.values(again.counts).every((n) => n === 0)).toBe(true);
    expect(again.nextDueOn).toBe("2030-06-30");
  });

  it("review SF3: the typed reason and the notes of every decided erase request about her become fixed text at the approval", async () => {
    await seedAsha("2016-01-10");
    const hash = (await previewOf()).previewHash;
    const ask = (reason: string) => run(() => eraseHandler.requestHrRetentionErase(HANA(), CASE_ASHA, { previewHash: hash, reason }));
    const first = await ask(`${MARK} asked by her lawyer`);
    await run(() => engine.rejectHrChangeRequest(HUGH(), first.id, { note: `${MARK} not yet` }));
    const second = await ask(`${MARK} retention ended`);
    await run(() => engine.approveHrChangeRequest(HUGH(), second.id, { payloadHash: world.hrChangeRequest.find((r) => r.id === second.id)!.payloadHash, note: `${MARK} ok` }));
    const erases = world.hrChangeRequest.filter((r) => r.kind === "RETENTION_ERASE");
    expect(erases.map((r) => [r.status, r.reason, r.decisionNote])).toEqual([
      ["REJECTED", "Erased under the retention policy", "Erased"],
      ["APPROVED", "Erased under the retention policy", "Erased"]
    ]);
    expect(JSON.stringify(world.hrChangeRequest)).not.toContain(MARK);
  });

  it("an erased change request answers 409 HR_REQUEST_ERASED on view and reveal", async () => {
    const fx = await seedAsha("2016-01-10");
    await approve(HUGH(), (await askErase((await previewOf()).previewHash)).id);
    for (const call of [() => engine.getHrChangeRequestView(HANA(), fx.requestId), () => engine.revealHrChangeRequest(HANA(), fx.requestId)]) {
      const e = await refusedWith(run(call));
      expect([e.statusCode, e.code]).toEqual([409, "HR_REQUEST_ERASED"]);
    }
  });

  it("no log line, error or audit row contains any erased text", async () => {
    await seedAsha("2016-01-10");
    const req = await askErase((await previewOf()).previewHash);
    await addStoredDoc({ typeId: T_PAN });
    const e = await refusedWith(approve(HUGH(), req.id));
    expect(JSON.stringify({ message: e.message, code: e.code })).not.toContain(MARK);
    world.hrDocument.pop();
    const fresh = await askErase((await previewOf()).previewHash).catch(() => null);
    await approve(HUGH(), fresh?.id ?? req.id).catch(() => undefined);
    await vi.waitFor(() => expect(world.hrDocument.every((d) => d.storageKey === null)).toBe(true));
    expect(logged.join("\n")).not.toContain(MARK);
    const ashaRows = world.auditLog.filter((a) => a.entityId !== "hal" && a.entityId !== "r-hal");
    expect(JSON.stringify(ashaRows)).not.toContain(MARK);
    expect(JSON.stringify(world.hrChangeRequest)).not.toContain(MARK);
    expect(JSON.stringify(world.hrProbationReview)).not.toContain(MARK);
    expect(JSON.stringify(world.hrDocument)).not.toContain(MARK);
  });
});

describe("the candidate erase (D10: one person, no checker)", () => {
  async function seedKiran(): Promise<string> {
    world.hrPreJoiner.push({ id: KIRAN_PJ, name: `${MARK_K} Kiran Test`, personalEmail: `${MARK_K}@example.test`, phone: "+91 90000 00000", plannedJoinDate: day("2026-02-01"), designation: `${MARK_K} Analyst`, department: "Finance", managerId: null, siteId: null, employmentType: "FULL_TIME", status: "WITHDRAWN", userId: null, acceptedAt: null, joinedAt: null, withdrawnAt: new Date("2026-01-10T06:00:00Z"), withdrawReason: "DECLINED_OFFER", createdById: "hal", updatedById: null, convertedById: null, createdAt: day("2025-12-01"), updatedAt: day("2026-01-10"), erasedAt: null });
    const runId = randomUUID();
    world.hrChecklistRun.push({ id: runId, templateId: "t1", templateVersion: 1, templateName: "Joining", kind: "ONBOARDING", subjectUserId: null, preJoinerId: KIRAN_PJ, anchorDate: day("2026-02-01"), status: "CANCELLED", openKey: null, startedById: "hal", cancelledById: "hal", cancelReason: `${MARK_K} withdrew`, completedAt: null, cancelledAt: day("2026-01-10"), createdAt: day("2025-12-01"), updatedAt: day("2026-01-10") });
    world.hrChecklistTask.push({ id: randomUUID(), runId, title: "Collect PAN", description: null, ownerRole: "HR", assigneeId: "hal", assigneeSource: "AUTO", offsetDays: 0, dueDate: day("2026-02-01"), required: true, requiresDocumentTypeId: null, sortOrder: 0, status: "SKIPPED", note: `${MARK_K} note`, doneById: null, doneAt: null, lastRemindedOn: null, createdAt: day("2025-12-01"), updatedAt: day("2026-01-10") });
    const doc = await addStoredDoc({ userId: null, preJoinerId: KIRAN_PJ, typeId: T_DEGREE, fileName: `${MARK_K}-pan.pdf`, uploadedById: "hal" });
    world.auditLog.push({ id: randomUUID(), actorId: "hal", action: "hr.pre_joiner_withdrawn", entity: "HrPreJoiner", entityId: KIRAN_PJ, metadata: { preJoinerId: KIRAN_PJ, reason: "DECLINED_OFFER" }, ipAddress: null, createdAt: day("2026-01-10") });
    world.hrRetentionCase.push({ id: CASE_KIRAN, subjectKind: "PRE_JOINER", subjectUserId: null, preJoinerId: KIRAN_PJ, openKey: `retention:prejoiner:${KIRAN_PJ}`, status: "OPEN", exitDay: day("2026-01-10"), nextDueOn: day("2026-07-09"), holdReason: null, holdUntil: null, heldById: null, heldAt: null, lastErasedAt: null, closedAt: null, createdAt: new Date(), updatedAt: new Date() });
    return doc;
  }

  it("a candidate past retention: erase-now needs hr:config and hr:approve and 'ERASE'; the name becomes 'Former candidate', contact and documents gone", async () => {
    const doc = await seedKiran();
    const p = await run(() => preview.previewHrRetentionCase(HANA(), CASE_KIRAN));
    expect(p.dueNow).toEqual(
      expect.arrayContaining([
        { category: "pre_joiner", label: "Candidate record", count: 1 },
        { category: "documents", label: "Degree certificate", count: 1 },
        { category: "checklists", label: "Checklist notes", count: 2 }
      ])
    );
    const body = { previewHash: p.previewHash, confirm: "ERASE" };
    for (const who of [HAL(), CONFIG_NO_APPROVE()]) {
      const e = await refusedWith(run(() => candidate.eraseHrPreJoinerNow(who, CASE_KIRAN, body)));
      expect([e.statusCode, e.code]).toEqual([403, "HR_RETENTION_FORBIDDEN"]);
    }
    const typo = await refusedWith(run(() => candidate.eraseHrPreJoinerNow(HANA(), CASE_KIRAN, { ...body, confirm: "erase" })));
    expect([typo.statusCode, typo.code, typo.message]).toEqual([422, "HR_RETENTION_INVALID", "Type ERASE to confirm."]);
    // A former employee's case is never erased this way.
    await seedAsha("2016-01-10");
    const wrong = await refusedWith(run(() => candidate.eraseHrPreJoinerNow(HANA(), CASE_ASHA, body)));
    expect([wrong.statusCode, wrong.code]).toEqual([409, "HR_RETENTION_WRONG_SUBJECT"]);
    expect(world.hrPreJoiner.find((r) => r.id === KIRAN_PJ)!.erasedAt).toBeNull();

    const view = await run(() => candidate.eraseHrPreJoinerNow(HANA(), CASE_KIRAN, body));
    expect(view).toMatchObject({ id: CASE_KIRAN, subjectKind: "PRE_JOINER", label: "Former candidate" });
    expect(world.hrPreJoiner.find((r) => r.id === KIRAN_PJ)).toMatchObject({ name: "Former candidate", personalEmail: null, phone: null, designation: null, department: null, status: "WITHDRAWN" });
    expect(world.hrDocument.find((d) => d.id === doc)).toMatchObject({ dataKeyEnc: null, sha256: null, fileName: "Erased", purgedById: "hana", storageKey: null });
    expect(fs.existsSync(fileOf(doc))).toBe(false);
    expect(world.hrChecklistRun.find((r) => r.preJoinerId === KIRAN_PJ)!.cancelReason).toBeNull();
    expect(caseRow(CASE_KIRAN)).toMatchObject({ status: "CLOSED", openKey: null });
    const erased = world.auditLog.find((a) => a.action === "hr.retention_erased")!;
    expect(erased.metadata).toMatchObject({ caseId: CASE_KIRAN, subjectKind: "PRE_JOINER" });
    expect(JSON.stringify(world.hrPreJoiner.filter((r) => r.id === KIRAN_PJ))).not.toContain(MARK_K);
    expect(JSON.stringify(world.auditLog)).not.toContain(MARK_K);
    // A second erase-now: the case is closed, nothing changes.
    expect((await refusedWith(run(() => candidate.eraseHrPreJoinerNow(HANA(), CASE_KIRAN, body)))).code).toBe("HR_RETENTION_CHANGED");
  });

  it("before the 180 days nothing is due, an open joining checklist blocks, and core off is 403", async () => {
    await seedKiran();
    world.hrPreJoiner[0].withdrawnAt = new Date();
    const early = await run(() => preview.previewHrRetentionCase(HANA(), CASE_KIRAN));
    expect(early.dueNow).toEqual([]);
    const e = await refusedWith(run(() => candidate.eraseHrPreJoinerNow(HANA(), CASE_KIRAN, { previewHash: early.previewHash, confirm: "ERASE" })));
    expect(e.code).toBe("HR_RETENTION_CHANGED");
    world.hrPreJoiner[0].withdrawnAt = new Date("2026-01-10T06:00:00Z");
    world.hrChecklistRun[0].status = "OPEN";
    const blocked = await run(() => preview.previewHrRetentionCase(HANA(), CASE_KIRAN));
    expect(blocked.blockers).toEqual(["OPEN_RUN"]);
    expect((await refusedWith(run(() => candidate.eraseHrPreJoinerNow(HANA(), CASE_KIRAN, { previewHash: blocked.previewHash, confirm: "ERASE" })))).code).toBe("HR_RETENTION_BLOCKED");
    gate.coreOn = false;
    expect((await refusedWith(run(() => candidate.eraseHrPreJoinerNow(HANA(), CASE_KIRAN, { previewHash: blocked.previewHash, confirm: "ERASE" })))).code).toBe("HRMS_MODULE_OFF");
    expect(world.hrPreJoiner[0].erasedAt).toBeNull();
  });
});

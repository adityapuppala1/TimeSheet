/**
 * HRMS phase 6, Task 6: Download my data (services/hr-export/; plan 6 D12, D5, D1; Review Focus 3 and 5), against the in-memory
 * tenant of tests/helpers/hr-change-world.ts, through the REAL tenant context (the exit's sealed reason and interview are real
 * ciphertext under the test HR key).
 *
 * The world has no JSON-path filter, which the history's subject rules need: auditLog's reads are wrapped here with a local
 * evaluator (as hr-anonymiser.test.ts does; the world itself is Task 1's). Nothing here reads the People (HR) switches: the module
 * gate is mocked OFF to prove the export ignores it (D1).
 *
 * Invented people only: Asha Test (the subject), Ravi Test (her manager), HR Hal (hr:view, hr:manage, restricted documents), HR
 * Hope (hr:view and hr:manage only), Hana (HR admin). Every HR-only text carries "MARKER-HR-ONLY" so a test can prove the self
 * edition never holds one.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addHrUser, emptyHrWorld, hrWorldClient, matchWhere, permissionsOf, seedHrRoles, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { buildMonth, payrollRow } from "../helpers/hr-payroll-lock-fixtures.js";
import { runInTenant } from "../helpers/tenant-context.js";

vi.mock("../../src/services/hrms-settings.service.js", async () => {
  const off = { core: false, documents: false, onboarding: false, offboarding: false, payroll: false };
  return {
    assertHrmsModuleEnabled: vi.fn(async () => {
      throw new Error("the export must not read the HRMS switches (D1)");
    }),
    getHrmsStatus: vi.fn(async () => ({ entitled: off, enabled: off, documentStorageMb: 0 })),
    isHrmsModuleOn: vi.fn(async () => false),
    getHrmsSettings: vi.fn(async () => ({ checkerFallbackToSuperAdmin: false }))
  };
});
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn(async () => ({ ok: true, status: "SENT" })) }));

// Registers every change handler, as the app does: the HR edition's request visibility reads their viewPermission.
await import("../../src/services/hr-change/handlers/index.js");
const svc = await import("../../src/services/hr-export/export.service.js");
const { renderHrExportPdf } = await import("../../src/services/hr-export/export-pdf.js");
const { sealExitReason, sealExitInterview } = await import("../../src/services/hr-offboarding/exit-views.js");
const { maskSensitive } = await import("../../src/services/hr-profile/profile-fields.js");
const { HR_SUBJECT_INVENTORY } = await import("../../src/services/hr-retention/subject-inventory.js");

const ORG = "9b2c3d4e-5f60-4a7b-8c9d-0e1f2a3b4c5d";
const NOW = new Date("2026-12-15T06:00:00Z");
const ASHA = "a6000000-0000-4000-8000-000000000001";
const PJ = "a6000000-0000-4000-8000-0000000000aa";
const EXIT = "a6000000-0000-4000-8000-0000000000e1";
const CASE = "a6000000-0000-4000-8000-0000000000c1";
const T_PAN = "b6000000-0000-4000-8000-000000000001";
const T_MED = "b6000000-0000-4000-8000-000000000002";
const HR_ONLY = "MARKER-HR-ONLY";
const REASON = "MARKER-OWN-REASON";

let world: HrChangeWorld;
let client: Record<string, any>;

const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);
const actor = (id: string, permissions: string[]) => ({ id, role: "X", permissions, ip: "10.0.0.9" });
const ASHA_ACTOR = () => actor(ASHA, []);
const HAL = () => actor("hal", permissionsOf("HR"));
const HOPE = () => actor("hope", ["hr:view", "hr:manage"]);
const day = (d: string) => new Date(`${d}T00:00:00.000Z`);

/* ----------------------- the JSON-path audit reads ----------------------- */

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
  client.auditLog.findMany = async (args: { where?: any; take?: number } = {}) =>
    world.auditLog
      .filter((r) => auditMatch(r, args.where))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, args.take ?? 1e9)
      .map((r) => ({ action: r.action, actorId: r.actorId ?? null, createdAt: r.createdAt }));
}

/* ------------------------------ fixtures ------------------------------ */

let auditSeq = 0;
function auditRow(action: string, entity: string, entityId: string | null, metadata: Record<string, unknown> | null, actorId: string | null) {
  auditSeq += 1;
  world.auditLog.push({ id: `audit-${String(auditSeq).padStart(3, "0")}`, action, entity, entityId, metadata, actorId, ipAddress: null, createdAt: new Date(Date.UTC(2026, 10, 1, 0, auditSeq)) });
}

async function seed(): Promise<void> {
  world = emptyHrWorld();
  seedHrRoles(world);
  const w = hrWorldClient(world);
  client = w.client;
  withJsonPathAudit();
  addHrUser(world, { id: "ravi", role: "MANAGER", name: "Ravi Test" });
  addHrUser(world, { id: "hal", role: "HR", name: "Hal Test" });
  addHrUser(world, { id: "hope", role: "HR", name: "Hope Test" });
  addHrUser(world, { id: "hana", role: "HR_ADMIN", name: "Hana Test" });
  addHrUser(world, {
    id: ASHA,
    role: "EMPLOYEE",
    name: "Asha Test",
    email: "asha@example.test",
    employeeCode: "E-100",
    managerId: "ravi",
    joinDate: day("2026-10-01"),
    probationEndDate: day("2027-03-31"),
    probationConfirmedAt: null,
    lastWorkingDate: day("2027-02-13"),
    dateOfBirth: day("1994-07-21"),
    gender: "FEMALE"
  });
  world.employeeProfile.push({
    userId: ASHA,
    personalEmail: "asha.personal@example.test",
    currentAddress: { line1: "1 Test Street", city: "Pune" },
    permanentAddress: null,
    emergencyContacts: [{ name: "Meera Test", relation: "Sister", phone: "+91 90000 00000" }],
    bloodGroup: "O_POS",
    maritalStatus: null,
    nationality: "Indian",
    noticePeriodDays: 60,
    legalName: "Asha Kumari Test",
    panEnc: "cipher-pan",
    panLast4: "1234",
    aadhaarLast4: "3456",
    uanEnc: "cipher-uan",
    uanLast4: "5678",
    bankAccountEnc: "cipher-bank",
    bankAccountLast4: "9012",
    bankAccountIdx: "idx",
    bankIfsc: "HDFC0001234",
    bankName: "Test Bank",
    accountHolderName: "Asha Test",
    previousWorkEmail: null,
    workEmailChangedAt: null,
    updatedById: "hal",
    createdAt: day("2026-10-01"),
    updatedAt: day("2026-11-01")
  });
  world.hrDocumentType.push(
    { id: T_PAN, name: "PAN card", category: "IDENTITY", sensitive: false },
    { id: T_MED, name: "Medical certificate", category: "MEDICAL", sensitive: false }
  );
  const doc = (id: string, typeId: string, fileName: string, extra: Record<string, unknown> = {}) =>
    world.hrDocument.push({
      id,
      userId: ASHA,
      preJoinerId: null,
      typeId,
      fileName,
      status: "VERIFIED",
      rejectReason: null,
      expiresOn: null,
      uploadedById: ASHA,
      decidedById: "hal",
      decidedAt: day("2026-10-05"),
      deletedAt: null,
      purgedAt: null,
      createdAt: day("2026-10-02"),
      dataKeyEnc: "cipher-key",
      ...extra
    });
  doc("doc-pan", T_PAN, "pan.pdf");
  doc("doc-med", T_MED, "medical.pdf");
  doc("doc-old", T_PAN, "old-pan.pdf", { deletedAt: day("2026-10-20") });
  doc("doc-purged", T_PAN, "Erased", { purgedAt: day("2026-10-21") });
  world.hrCompanyPolicy.push({ id: "pol-1", title: "Code of conduct", kind: "POLICY" });
  world.hrCompanyPolicyVersion.push({ id: "ver-1", policyId: "pol-1", number: 2 });
  world.hrPolicyAcknowledgement.push({ id: "ack-1", policyId: "pol-1", versionId: "ver-1", userId: ASHA, acknowledgedAt: day("2026-10-03"), ipAddress: "10.1.1.1" });
  world.hrChecklistRun.push({
    id: "run-1",
    templateName: "Standard joining",
    kind: "ONBOARDING",
    subjectUserId: ASHA,
    preJoinerId: PJ,
    anchorDate: day("2026-10-01"),
    status: "COMPLETED",
    startedById: "hal",
    cancelledById: null,
    cancelReason: null,
    completedAt: day("2026-10-10"),
    cancelledAt: null,
    createdAt: day("2026-09-20")
  });
  world.hrChecklistTask.push({
    id: "task-1",
    runId: "run-1",
    title: "Hand over the laptop",
    description: null,
    ownerRole: "IT",
    assigneeId: "ravi",
    dueDate: day("2026-10-01"),
    required: true,
    sortOrder: 1,
    status: "DONE",
    note: `${HR_ONLY} task note`,
    doneById: "ravi",
    doneAt: day("2026-10-01")
  });
  const request = (id: string, kind: string, extra: Record<string, unknown> = {}) =>
    world.hrChangeRequest.push({
      id,
      kind,
      subjectUserId: ASHA,
      field: "pan",
      fieldLabel: "PAN",
      beforeMasked: "XXXX1234",
      afterMasked: "XXXX9999",
      reason: `${HR_ONLY} request reason ${kind}`,
      makerId: "hal",
      checkerId: "hana",
      status: "APPROVED",
      decisionNote: `${HR_ONLY} decision note`,
      createdAt: day("2026-11-02"),
      decidedAt: day("2026-11-03"),
      erasedAt: null,
      ...extra
    });
  request("req-pan", "PROFILE_SENSITIVE");
  request("req-exit", "EXIT_INITIATE", { field: "exit", fieldLabel: "Exit", status: "PENDING", decidedAt: null, checkerId: null });
  request("req-extend", "PROBATION_EXTEND", { field: "probationEndDate", fieldLabel: "Probation end" });
  await run(async () => {
    world.hrExit.push({
      id: EXIT,
      userId: ASHA,
      type: "RESIGNATION",
      status: "ACCEPTED",
      openKey: `exit:${ASHA}`,
      submittedOn: day("2026-12-01"),
      submittedById: ASHA,
      recordedById: null,
      noticeDays: 60,
      policyLastDay: day("2027-01-30"),
      proposedLastDay: day("2027-02-13"),
      lastWorkingDate: day("2027-02-13"),
      managerAcceptedAt: day("2026-12-02"),
      managerAcceptedById: "ravi",
      acceptedAt: day("2026-12-03"),
      acceptedById: "hal",
      requestId: null,
      makerId: null,
      withdrawnAt: null,
      withdrawnById: null,
      completedAt: null,
      deactivationBlockedAt: null,
      reasonEnc: sealExitReason(EXIT, REASON),
      interviewEnc: sealExitInterview(EXIT, { mainReason: "CAREER_GROWTH", wentWell: `${HR_ONLY} went well`, improve: null, managerSupport: 4, wouldReturn: "MAYBE" }),
      interviewAt: day("2026-12-05"),
      interviewById: "hal",
      rehireEligible: true,
      fnfStatus: "PENDING",
      fnfHandedOffAt: null,
      fnfHandedOffById: null,
      fnfSignedOffAt: null,
      fnfSignedOffById: null,
      erasedAt: null,
      createdAt: day("2026-12-01")
    });
  });
  world.hrProbationReview.push({
    id: "rev-1",
    userId: ASHA,
    checkpointDays: 60,
    dueOn: day("2026-11-30"),
    final: false,
    status: "SUBMITTED",
    reviewerId: "ravi",
    rating: 4,
    recommendation: "CONFIRM",
    strengths: `${HR_ONLY} strengths`,
    improvements: `${HR_ONLY} improvements`,
    submittedAt: day("2026-11-29")
  });
  world.hrPreJoiner.push({
    id: PJ,
    name: "Asha Test",
    personalEmail: "asha.personal@example.test",
    phone: "+91 90000 00001",
    plannedJoinDate: day("2026-10-01"),
    designation: "Engineer",
    department: "Platform",
    managerId: "ravi",
    employmentType: "FULL_TIME",
    status: "JOINED",
    userId: ASHA,
    acceptedAt: day("2026-09-10"),
    joinedAt: day("2026-10-01"),
    withdrawnAt: null,
    withdrawReason: null,
    createdAt: day("2026-09-01")
  });
  world.hrRetentionCase.push({ id: CASE, subjectKind: "USER", subjectUserId: ASHA, status: "CLOSED" });
  // Plan 7 D14: one locked payroll month with Asha's row, for the "Payroll days" section (hr-payroll-self.test.ts pins its figures).
  world.payrollMonthSnapshot.push({
    id: "snap-1",
    month: "2026-11",
    version: 1,
    report: JSON.stringify(buildMonth("2026-11", [payrollRow(ASHA, "Asha Test", "E-100")])),
    summaryCsv: "",
    registerCsv: "",
    contentHash: "0".repeat(64),
    rowCount: 1,
    lockedById: "hal",
    lockedAt: day("2026-12-03"),
    preparedById: null,
    forced: false,
    pendingItems: 0,
    createdAt: day("2026-12-03")
  });
  world.payrollMonthLock.push({ id: "lock-1", month: "2026-11", status: "LOCKED", version: 1, snapshotId: "snap-1", lockedById: "hal", lockedAt: day("2026-12-03"), lockRequestedById: null });
  // The HR history: rows about Asha (before and after joining), rows D5 hides from her, and someone else's row.
  auditRow("hr.pre_joiner_created", "HrPreJoiner", PJ, { preJoinerId: PJ }, "hal");
  auditRow("hr.profile_updated", "User", ASHA, { fields: ["personalEmail"] }, ASHA);
  auditRow("hr.change_approved", "HrChangeRequest", "req-pan", { kind: "PROFILE_SENSITIVE", field: "pan", subjectUserId: ASHA }, "hana");
  auditRow("hr.document_uploaded", "HrDocument", "doc-pan", { subjectUserId: ASHA, documentId: "doc-pan", typeId: T_PAN }, ASHA);
  auditRow("hr.change_flagged", "HrChangeRequest", "req-pan", { kind: "PROFILE_SENSITIVE", flag: "SHARED_BANK_ACCOUNT" }, null);
  auditRow("hr.change_requested", "HrChangeRequest", "req-exit", { kind: "EXIT_INITIATE", field: "exit", subjectUserId: ASHA }, "hal");
  auditRow("hr.change_requested", "HrChangeRequest", "req-extend", { kind: "PROBATION_EXTEND", subjectUserId: ASHA }, "hal");
  auditRow("hr.exit_submitted", "HrExit", EXIT, { exitId: EXIT, subjectUserId: ASHA, type: "RESIGNATION" }, ASHA);
  auditRow("hr.exit_interview_recorded", "HrExit", EXIT, { exitId: EXIT, subjectUserId: ASHA }, "hal");
  auditRow("hr.exit_completed", "HrExit", EXIT, { exitId: EXIT }, null);
  auditRow("hr.probation_review_submitted", "HrProbationReview", "rev-1", { reviewId: "rev-1", subjectUserId: ASHA, checkpointDays: 60 }, "ravi");
  auditRow("hr.probation_confirmed", "User", ASHA, { note: `${HR_ONLY} confirm note` }, "hal");
  auditRow("hr.retention_case_opened", "HrRetentionCase", CASE, { caseId: CASE, subjectKind: "USER" }, null);
  auditRow("hr.profile_updated", "User", "ravi", { fields: ["nationality"] }, "hal");
}

beforeEach(async () => {
  auditSeq = 0;
  await seed();
});

const self = () => run(() => svc.buildHrSubjectExport(ASHA, "self", ASHA_ACTOR(), NOW));
const hrEdition = (viewer = HAL()) => run(() => svc.buildHrSubjectExport(ASHA, "hr", viewer, NOW));
const sectionOf = (data: { sections: Array<{ key: string }> }, key: string) => data.sections.find((s) => s.key === key) as { key: string; rows: Record<string, unknown>[]; note: string | null };

describe("Download my data: the inventory decides every key (D12)", () => {
  it("the self edition holds every exportSelf inventory column present for Asha, and nothing else", async () => {
    const data = await self();
    expect(data.sections.map((s) => s.key)).toEqual(svc.HR_EXPORT_SECTIONS.filter((d) => !d.hrOnly).map((d) => d.key));
    for (const def of svc.HR_EXPORT_SECTIONS.filter((d) => !d.hrOnly && d.key !== "about")) {
      const s = sectionOf(data, def.key);
      expect(s.rows.length, def.key).toBeGreaterThan(0);
      for (const row of s.rows) expect(Object.keys(row), def.key).toEqual(svc.hrExportRowKeys(def, "self"));
    }
    // Driven by the inventory itself, not by the section list: every model with an exportSelf column has a section, and no
    // HR-only column of a model appears in that model's self rows.
    const selfModels = new Set(HR_SUBJECT_INVENTORY.filter((c) => c.exportSelf).map((c) => c.model));
    expect([...selfModels].filter((m) => !svc.HR_EXPORT_SECTIONS.some((d) => d.model === m && !d.hrOnly))).toEqual([]);
    for (const def of svc.HR_EXPORT_SECTIONS.filter((d) => d.model && !d.hrOnly)) {
      const hrOnlyKeys = HR_SUBJECT_INVENTORY.filter((c) => c.model === def.model && !c.exportSelf).map((c) => svc.hrExportKeyOf(c.column));
      const derived = new Set(def.derived?.self ?? []);
      for (const row of sectionOf(data, def.key).rows) for (const k of hrOnlyKeys.filter((x) => !derived.has(x))) expect(row, `${def.key}.${k}`).not.toHaveProperty(k);
    }
  });

  it("the HR edition's rows carry exactly the exportHr columns, and every model with one has a section", async () => {
    const data = await hrEdition();
    expect(data.sections.map((s) => s.key)).toEqual(svc.HR_EXPORT_SECTIONS.map((d) => d.key));
    for (const def of svc.HR_EXPORT_SECTIONS.filter((d) => d.key !== "about")) {
      for (const row of sectionOf(data, def.key).rows) expect(Object.keys(row), def.key).toEqual(svc.hrExportRowKeys(def, "hr"));
    }
    const hrModels = new Set(HR_SUBJECT_INVENTORY.filter((c) => c.exportHr).map((c) => c.model));
    expect([...hrModels].filter((m) => !svc.HR_EXPORT_SECTIONS.some((d) => d.model === m))).toEqual([]);
  });
});

describe("Download my data: what the self edition never holds (D5, D12; Review Focus 3)", () => {
  it("it never holds her probation reviews, her exit interview, checklist notes, request reasons or hidden-kind requests", async () => {
    const data = await self();
    const text = JSON.stringify(data);
    expect(text).not.toContain(HR_ONLY);
    expect(data.sections.some((s) => s.key === "probationReviews")).toBe(false);
    // Only the PROFILE_SENSITIVE request: never EXIT_INITIATE or PROBATION_EXTEND (hidden kinds), never a reason or a maker.
    expect(sectionOf(data, "requests").rows).toEqual([expect.objectContaining({ fieldLabel: "PAN", beforeMasked: "XXXX1234", afterMasked: "XXXX9999" })]);
    expect(sectionOf(data, "requests").rows[0]).not.toHaveProperty("maker");
    expect(sectionOf(data, "exits").rows[0]).toMatchObject({ type: "Resignation", reason: REASON });
    expect(sectionOf(data, "exits").rows[0]).not.toHaveProperty("rehireEligible");
    expect(sectionOf(data, "exits").rows[0]).not.toHaveProperty("interviewWentWell");
    expect(sectionOf(data, "checklistTasks").rows[0]).not.toHaveProperty("note");
    // Her own documents: the live ones (the restricted one included: it is hers); never a deleted or purged one.
    expect(sectionOf(data, "documents").rows.map((r) => r.fileName).sort()).toEqual(["medical.pdf", "pan.pdf"]);
  });

  it("her HR history includes the hr.pre_joiner_* rows from before she joined (joined through HrPreJoiner.userId), actors shown as 'You' or 'HR team'", async () => {
    const history = sectionOf(await self(), "history").rows;
    expect(history).toEqual([
      { action: "Document uploaded", createdAt: expect.any(String), actor: "You" },
      { action: "Change approved", createdAt: expect.any(String), actor: "HR team" },
      { action: "Profile updated", createdAt: expect.any(String), actor: "You" },
      { action: "Pre joiner created", createdAt: expect.any(String), actor: "HR team" }
    ]);
  });
});

describe("Download my data: masking and the HR edition", () => {
  it("PAN, UAN and the bank account are masked to the last 4 in both editions; Aadhaar, the legal name and the birthday as the app masks them", async () => {
    for (const data of [await self(), await hrEdition()]) {
      const profile = sectionOf(data, "profile").rows[0];
      expect(profile).toMatchObject({
        panLast4: "XXXX1234",
        uanLast4: "XXXX5678",
        bankAccountLast4: "XXXX9012",
        aadhaarLast4: maskSensitive("aadhaarLast4", "3456"),
        legalName: maskSensitive("legalName", "Asha Kumari Test"),
        bankIfsc: "XXXX",
        bankName: "XXXX",
        accountHolderName: "XXXX",
        currentAddress: "1 Test Street, Pune",
        emergencyContacts: "Meera Test, Sister, +91 90000 00000"
      });
      expect(sectionOf(data, "account").rows[0]).toMatchObject({ dateOfBirth: "XXXX-07-21", name: "Asha Test", manager: "Ravi Test" });
      const text = JSON.stringify(data);
      for (const clear of ["HDFC0001234", "Test Bank", "Asha Kumari Test", "1994-07-21", "cipher-"]) expect(text).not.toContain(clear);
    }
  });

  it("the HR edition adds the reviews (with reviewer), the interview, notes and reasons; restricted documents only with hr:documents:sensitive, else the count line", async () => {
    const data = await hrEdition();
    expect(sectionOf(data, "about").note).toBe("Prepared by HR on 15 Dec 2026 on the person's request. Read it before handing it over.");
    expect(sectionOf(data, "probationReviews").rows[0]).toMatchObject({ reviewer: "Ravi Test", rating: expect.any(String), recommendation: "Confirm their employment", strengths: `${HR_ONLY} strengths` });
    expect(sectionOf(data, "exits").rows[0]).toMatchObject({ reason: REASON, interviewWentWell: `${HR_ONLY} went well`, interviewManagerSupport: 4, interviewWouldReturn: "Maybe", rehireEligible: true });
    expect(sectionOf(data, "checklistTasks").rows[0]).toMatchObject({ note: `${HR_ONLY} task note`, assignee: "Ravi Test" });
    expect(sectionOf(data, "requests").rows.map((r) => r.reason)).toHaveLength(3);
    expect(sectionOf(data, "requests").rows[0]).toMatchObject({ maker: "Hal Test", checker: "Hana Test", decisionNote: `${HR_ONLY} decision note` });
    // Deleted (not purged) documents are listed for HR; the purged one never.
    expect(sectionOf(data, "documents").rows.map((r) => r.fileName).sort()).toEqual(["medical.pdf", "old-pan.pdf", "pan.pdf"]);
    expect(sectionOf(data, "documents").note).toBeNull();
    // HR's history names people, keeps the exit and probation rows, drops the approver-only flag for a viewer without hr:approve.
    const actions = sectionOf(data, "history").rows.map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(["Exit submitted", "Exit completed", "Probation confirmed", "Retention case opened", "Pre joiner created"]));
    expect(actions).not.toContain("Change flagged");
    expect(sectionOf(data, "history").rows.find((r) => r.action === "Pre joiner created")).toMatchObject({ actor: "Hal Test" });

    const hope = await hrEdition(HOPE());
    expect(sectionOf(hope, "documents").rows.map((r) => r.fileName).sort()).toEqual(["old-pan.pdf", "pan.pdf"]);
    expect(sectionOf(hope, "documents").note).toBe("1 restricted documents are not listed: that needs restricted-documents access.");
    expect(JSON.stringify(hope)).not.toContain("Document uploaded"); // hr.document_* rows need hr:documents:sensitive (S3)
  });

  it("every export writes hr.data_exported { subjectUserId, edition, format } and nothing else", async () => {
    const before = world.auditLog.length;
    const mine = await run(() => svc.exportMyHrData(ASHA_ACTOR(), "json", NOW));
    expect(mine.fileName).toBe("my-hr-data-2026-12-15.json");
    expect(mine.contentType).toMatch(/^application\/json/);
    expect(JSON.parse(mine.body.toString("utf8")).edition).toBe("self");
    const theirs = await run(() => svc.exportPersonHrData(HAL(), ASHA, "pdf", NOW));
    expect(theirs.fileName).toBe("hr-record-2026-12-15.pdf");
    expect(theirs.body.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    const rows = world.auditLog.slice(before);
    expect(rows.map((r) => [r.action, r.entity, r.entityId, r.actorId, r.metadata])).toEqual([
      ["hr.data_exported", "User", ASHA, ASHA, { subjectUserId: ASHA, edition: "self", format: "json" }],
      ["hr.data_exported", "User", ASHA, "hal", { subjectUserId: ASHA, edition: "hr", format: "pdf" }]
    ]);
  });

  it("refuses a bad format (422 HR_EXPORT_INVALID), your own id on the HR route (403 HR_EXPORT_USE_SELF), a caller without hr:manage, an unknown person and an agent", async () => {
    const refused = async (p: Promise<unknown>) => p.then(() => null, (e: { statusCode?: number; code?: string }) => [e.statusCode, e.code ?? null]);
    expect(await refused(run(() => svc.exportMyHrData(ASHA_ACTOR(), "csv", NOW)))).toEqual([422, "HR_EXPORT_INVALID"]);
    expect(await refused(run(() => svc.exportPersonHrData(HAL(), "HAL", "json", NOW)))).toEqual([403, "HR_EXPORT_USE_SELF"]);
    expect(await refused(run(() => svc.exportPersonHrData(actor("viv", ["hr:view"]), ASHA, "json", NOW)))).toEqual([403, null]);
    expect(await refused(run(() => svc.exportPersonHrData(HAL(), "nobody", "json", NOW)))).toEqual([404, "HR_PERSON_NOT_FOUND"]);
    addHrUser(world, { id: "bot", role: "EMPLOYEE", isAgent: true });
    expect(await refused(run(() => svc.exportPersonHrData(HAL(), "bot", "json", NOW)))).toEqual([404, "HR_PERSON_NOT_FOUND"]);
    expect(world.auditLog.some((r) => r.action === "hr.data_exported")).toBe(false);
  });

  it("the self rule is judged on the LOADED row's id (Task 6 review): an id the collation pads or folds to your own is still 403, and nothing is exported", async () => {
    const refused = async (p: Promise<unknown>) => p.then(() => null, (e: { statusCode?: number; code?: string }) => [e.statusCode, e.code ?? null]);
    // The world compares ids as utf8mb4_unicode_ci does: case-insensitively, trailing spaces ignored. "hal " finds Hal's row.
    for (const id of ["hal ", "HAL  ", "Hal"]) {
      expect(await refused(run(() => svc.exportPersonHrData(HAL(), id, "json", NOW))), JSON.stringify(id)).toEqual([403, "HR_EXPORT_USE_SELF"]);
    }
    // The builder checks it again for the HR edition, whoever calls it.
    expect(await refused(run(() => svc.buildHrSubjectExport("hal ", "hr", HAL(), NOW)))).toEqual([403, "HR_EXPORT_USE_SELF"]);
    expect(world.auditLog.some((r) => r.action === "hr.data_exported")).toBe(false);
  });

  it("the HR edition lists only the requests the viewer may read (hrChangeVisibilityWhere): a DOCUMENT_PURGE needs hr:documents:sensitive (Task 6 review SF1)", async () => {
    world.hrChangeRequest.push({ ...world.hrChangeRequest.find((r) => r.id === "req-pan")!, id: "req-purge", kind: "DOCUMENT_PURGE", field: "doc-1", fieldLabel: "Document" });
    const kinds = (data: Awaited<ReturnType<typeof hrEdition>>) => sectionOf(data, "requests").rows.map((r) => r.kind).sort();
    // Hope holds hr:view and hr:manage, not hr:documents:sensitive.
    expect(kinds(await hrEdition(HOPE()))).not.toContain("Document purge");
    expect(JSON.stringify(sectionOf(await hrEdition(HOPE()), "requests"))).not.toContain("req-purge");
    expect(sectionOf(await hrEdition(HAL()), "requests").rows).toHaveLength(sectionOf(await hrEdition(HOPE()), "requests").rows.length + 1);
  });

  it("the self edition lists only PROFILE_SENSITIVE requests (an allow-list, Task 6 review SF2), and its history only the rows about those requests", async () => {
    world.hrChangeRequest.push({ ...world.hrChangeRequest.find((r) => r.id === "req-pan")!, id: "req-payroll", kind: "PAYROLL_REOPEN", field: "payroll", fieldLabel: "Payroll" });
    const before = (await self()).sections.find((s) => s.key === "history")!;
    auditRow("hr.change_approved", "HrChangeRequest", "req-payroll", { kind: "PAYROLL_REOPEN", field: "payroll", subjectUserId: ASHA }, "hana");
    const data = await self();
    expect(svc.HR_EXPORT_SELF_REQUEST_KINDS).toEqual(["PROFILE_SENSITIVE"]);
    expect(sectionOf(data, "requests").rows).toHaveLength(1);
    expect(JSON.stringify(sectionOf(data, "requests"))).not.toContain("Payroll");
    // The row about the payroll request is not in her history; the one about her PAN request still is.
    const history = sectionOf(data, "history").rows;
    expect(history).toHaveLength((before as { rows: unknown[] }).rows.length);
    expect(history.filter((r) => r.action === "Change approved")).toHaveLength(1);
  });

  it("works with People (HR) switched off (D1): the switches are never read", async () => {
    const settings = await import("../../src/services/hrms-settings.service.js");
    const mine = await run(() => svc.exportMyHrData(ASHA_ACTOR(), "json", NOW));
    expect(JSON.parse(mine.body.toString("utf8")).sections.length).toBeGreaterThan(5);
    expect(settings.assertHrmsModuleEnabled).not.toHaveBeenCalled();
    expect(settings.isHrmsModuleOn).not.toHaveBeenCalled();
  });
});

/** The text a pdfkit page shows, from an uncompressed file: every `[<hex> kern <hex> ...] TJ` run, decoded in order. */
function pdfText(pdf: Buffer): string {
  const source = pdf.toString("latin1");
  // Each "TJ" operator ends a run: its operand is the last "[ ... ]" before it (string scans, no backtracking regex).
  const runs = source
    .split("TJ")
    .slice(0, -1)
    .map((chunk) => chunk.slice(chunk.lastIndexOf("[") + 1, chunk.lastIndexOf("]")))
    .map((operand) => [...operand.matchAll(/<([0-9a-fA-F]*)>/g)].map((h) => Buffer.from(h[1], "hex").toString("latin1")).join(""));
  return runs.join("\n");
}

describe("Download my data as a PDF", () => {
  it("the PDF has the same section titles in the same order as the JSON", async () => {
    for (const data of [await self(), await hrEdition()]) {
      const text = pdfText(await renderHrExportPdf(data, { compress: false }));
      let from = 0;
      for (const s of data.sections) {
        const at = text.indexOf(s.title, from);
        expect(at, s.title).toBeGreaterThanOrEqual(from);
        from = at + s.title.length;
      }
      if (data.edition === "self") expect(text).not.toContain(HR_ONLY);
      else expect(text).toContain(`${HR_ONLY} strengths`);
      expect(text).toContain("XXXX1234");
      expect(text).not.toContain("HDFC0001234");
    }
  });
});

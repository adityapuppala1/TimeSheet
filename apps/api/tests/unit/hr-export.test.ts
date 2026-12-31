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
import { seedPerformance } from "../helpers/hr-performance-seed.js";
import { runInTenant } from "../helpers/tenant-context.js";

vi.mock("../../src/services/hrms-settings.service.js", async () => {
  const off = { core: false, documents: false, onboarding: false, offboarding: false, payroll: false };
  return {
    HRMS_SETTINGS_ID: "global",
    assertHrmsModuleEnabled: vi.fn(async () => {
      throw new Error("the export must not read the HRMS switches (D1)");
    }),
    getHrmsStatus: vi.fn(async () => ({ entitled: off, enabled: off, documentStorageMb: 0 })),
    isHrmsModuleOn: vi.fn(async () => false),
    getHrmsSettings: vi.fn(async () => ({ checkerFallbackToSuperAdmin: false }))
  };
});
/** A review's page asks which plan the workspace has: that is in the control database. */
vi.mock("../../src/services/plan-limits.service.js", async (importOriginal) => ({ ...(await importOriginal<object>()), getPlanningEntitlements: async () => ({ hrmsPerformanceAdvancedEnabled: false }) }));
/** What it reads: tests/integration/push, on a real database. */
vi.mock("../../src/services/push/subject-record.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/push/subject-record.js")>();
  const rows = [{ device: "Chrome on Android", addedAt: "2027-01-01T00:00:00.000Z", lastNotifiedAt: null }];
  return { ...actual, pushForExport: async (edition: "self" | "hr", userId: string) => (edition === "hr" ? actual.pushForExport(edition, userId) : { rows, note: "Names in chat notifications: hidden." }) };
});
/** The same: tests/integration/device-keys. */
vi.mock("../../src/services/device-keys/subject-record.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/device-keys/subject-record.js")>();
  const rows = [{ device: "Pixel 8", addedAt: "2027-01-01T00:00:00.000Z", lastUsedAt: null, removedAt: null }];
  return { ...actual, deviceKeysForExport: async (edition: "self" | "hr", userId: string) => (edition === "hr" ? actual.deviceKeysForExport(edition, userId) : { rows, note: null }) };
});
/** Opening a chat needs its keys: tests/integration/buddy-upkeep does that on a real database. Here only its place in the file is looked at. */
vi.mock("../../src/services/buddy/subject-record.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/buddy/subject-record.js")>();
  const own = { chat: "Group 1", kind: "Message", sentAt: "2026-11-02T09:00:00.000Z", editedAt: "2026-11-02T09:01:00.000Z", text: "The slides are ready" };
  return { ...actual, buddyForExport: async (edition: "self" | "hr", userId: string) => (edition === "hr" ? actual.buddyForExport(edition, userId) : { rows: [own], note: null }) };
});
// The names of tax claims come from the installation's rules; without any, a claim is named by its code.
vi.mock("../../src/services/salary-tax/platform.js", async (importOriginal) => ({ ...(await importOriginal<object>()), loadLegalRules: async () => [] }));
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn(async () => ({ ok: true, status: "SENT" })) }));

// Registers every change handler, as the app does: the HR edition's request visibility reads their viewPermission.
await import("../../src/services/hr-change/handlers/index.js");
const svc = await import("../../src/services/hr-export/export.service.js");
const { renderHrExportPdf } = await import("../../src/services/hr-export/export-pdf.js");
const { sealExitReason, sealExitInterview } = await import("../../src/services/hr-offboarding/exit-views.js");
const { maskSensitive } = await import("../../src/services/hr-profile/profile-fields.js");
const { HR_SUBJECT_INVENTORY } = await import("../../src/services/hr-retention/subject-inventory.js");
const { sealHrText } = await import("../../src/services/hr-support/seal.js");
const { sealDetails } = await import("../../src/services/hr-benefits/core.js");
const { pack } = await import("../../src/services/hr-salary/core.js");
const { Prisma } = await import("@prisma/client");
const { sealHrJoinerData, sealHrQuestion, sealHrCheckNote } = await import("../../src/services/hr-joining/secrets.js");
const { PAY_EXPORT_NOTE } = await import("../../src/services/hr-pay/subject-record.js");
const { HR_EXPORT_BACKGROUND_HR_NOTE, HR_EXPORT_BACKGROUND_NOTE } = await import("../../src/services/hr-joining/subject-record.js");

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
const JOINER_PAN = "ABCDE1234F";

let world: HrChangeWorld;
let client: Record<string, any>;

const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);
const actor = (id: string, permissions: string[]) => ({ id, role: "X", permissions, ip: "10.0.0.9" });
const ASHA_ACTOR = () => actor(ASHA, []);
const HAL = () => actor("hal", permissionsOf("HR"));
const HOPE = () => actor("hope", ["hr:view", "hr:manage"]);
const day = (d: string) => new Date(`${d}T00:00:00.000Z`);

/** Programme phase 7: a request she sent with an answer and an internal note, one of a category Hope does not work on, and a claim. */
async function seedSupport(): Promise<void> {
  // The workspace's own settings, for the currency: none saved.
  Object.assign(client, { globalTicketSettings: { findUnique: async () => null } });
  const at = day("2026-11-25");
  await run(async () => {
    const request = (id: string, categoryId: string) => ({ id, code: id.toUpperCase(), personId: ASHA, raisedById: ASHA, categoryId, subject: "Leave letter", detailsEnc: sealHrText("HrCase", id, "details", "I need a letter"), priority: "NORMAL", status: "ASSIGNED", assigneeId: null, targetMinutes: 1440, createdAt: at, updatedAt: at, ratingCommentEnc: null, rating: null, resolvedAt: null, closedAt: null, erasedAt: null });
    world.hrCase.push(request("case-1", "general"));
    const event = (id: string, seq: number, kind: string, text: string) => ({ id, caseId: "case-1", seq, kind, at, byId: "hal", textEnc: sealHrText("HrCaseEvent", id, "text", text), fromText: null, toText: null });
    world.hrCaseEvent.push(event("ce-1", 1, "MESSAGE", "Here it is"), event("ce-2", 2, "NOTE", `${HR_ONLY} note on a case`));
    const file = (id: string, eventId: string | null, name: string) => ({ id, caseId: "case-1", eventId, nameEnc: sealHrText("HrCaseFile", id, "name", name), mime: "application/pdf", sizeBytes: 9, sha256: "x", storageKey: "k", dataKeyEnc: "k", uploadedById: "hal", shreddedAt: null, createdAt: at });
    world.hrCaseFile.push(file("cf-1", "ce-1", "letter.pdf"), file("cf-2", "ce-2", `${HR_ONLY}.pdf`));
    world.hrExpenseClaim.push({ id: "claim-1", code: "EXP-0001", personId: ASHA, title: "Client visit", projectId: null, currency: "INR", rates: [], status: "PAID", version: 3, total: new Prisma.Decimal("4850"), billableTotal: null, submittedAt: at, approvedAt: at, paidAt: at, returnedAt: null, returnedById: null, returnNote: null, erasedAt: null, createdAt: at, updatedAt: at });
    world.hrExpenseLine.push({ id: "line-1", claimId: "claim-1", lineId: "l-1", seq: 1, date: at, categoryId: "hotel", amount: new Prisma.Decimal("4850"), currency: "INR", rate: null, converted: new Prisma.Decimal("4850"), units: new Prisma.Decimal("1"), note: "One night", reason: "", billable: false });
  });
}

/** Programme phase 5: what she gave before joining, her plan, a check, two letters and a laptop. */
const PAY_OF = (amount: number) => ({ currency: "INR", lines: [{ label: "Basic", amount, basic: true }] });
/** Programme phase 8 D28: today's pay, one that starts later, one that was replaced, and a cleared area. */
async function seedPay(): Promise<void> {
  const at = day("2026-10-01");
  const sealed = await run(async () => (id: string, amount: number, note: string) => ({ payEnc: sealHrText("HrPayRecord", id, "pay", JSON.stringify(PAY_OF(amount))), noteEnc: sealHrText("HrPayRecord", id, "note", note) }));
  await run(async () => {
    const record = (id: string, from: string, amount: number, live: boolean) =>
      world.hrPayRecord.push({ id, userId: ASHA, effectiveFrom: day(from), liveKey: live ? `${ASHA}:${from}` : null, ...sealed(id, amount, `${HR_ONLY} pay note`), reason: "ANNUAL_REVIEW", source: "TYPED", offerId: null, roundId: null, requestId: `r-${id}`, preparedById: "hal", approvedById: "hana", approvedAt: at, endedAs: live ? null : "REPLACED", endedAt: null, endRequestId: null, toldOn: null, erasedAt: null, createdAt: at, updatedAt: at });
    record("pay-1", "2026-10-01", 1_200_000, true);
    record("pay-2", "2099-09-01", 1_555_555, true);
    record("pay-3", "2026-10-01", 1_444_444, false);
    const plan = { exitId: EXIT, version: 1, newOwnerId: "ravi", doneAt: null, doneById: null, createdAt: at, updatedAt: at };
    world.hrExitHandover.push({ ...plan, id: "hand-1", kind: "TICKET", itemId: "t-1", note: "Her own words", plannedById: ASHA }, { ...plan, id: "hand-2", kind: "PROJECT", itemId: "p-1", note: `${HR_ONLY} plan`, plannedById: "hal" });
    world.hrExitClearance.push({ id: "clear-1", exitId: EXIT, area: "IT", state: "WITH_NOTE", version: 2, noteEnc: sealHrText("HrExitClearance", "clear-1", "note", `${HR_ONLY} laptop`), clearedById: "hal", clearedAt: at, remindedOn: null, createdAt: at, updatedAt: at });
  });
}

/** Benefits: a cover with her child, a nominee, a birth, and what the insurer was told. */
async function seedBenefits(): Promise<void> {
  const at = day("2026-10-01");
  await run(async () => {
    const child = { name: "Mina Test", relation: "CHILD", bornOn: "2026-09-20" } as const;
    world.hrBenefitPlan.push({ id: "bp-1", kind: "LIFE", name: "Life basic" });
    world.hrBenefitFamilyMember.push({ id: "bm-1", userId: ASHA, detailsEnc: sealDetails("HrBenefitFamilyMember", "bm-1", child), agreedEnc: null, pendingEnc: null, removedAt: null, version: 1, createdAt: at });
    world.hrBenefitEvent.push({ id: "be-1", userId: ASHA, openKey: null, detailsEnc: sealDetails("HrBenefitEvent", "be-1", { kind: "BIRTH", happenedOn: "2026-09-20" }), createdAt: at });
    const money = { currency: "INR", employeeAmount: new Prisma.Decimal("250.5"), employerAmount: new Prisma.Decimal("1000"), allowanceAmount: new Prisma.Decimal("0") };
    world.hrBenefitEnrolment.push({ id: "bc-1", userId: ASHA, slot: "LIFE", choice: "ENROL", planId: "bp-1", level: "SELF_CHILDREN", costId: "co", ...money, occasionKind: "LIFE_EVENT", occasionId: "be-1", status: "APPROVED", openKey: null, startsOn: at, endsOn: null, endReason: null, leftOn: null, leftFinal: false, deskToldAt: null, rejectReason: null, decidedById: "hana", decidedAt: at, memberNumberEnc: sealHrText("HrBenefitEnrolment", "bc-1", "memberNumber", "M-77"), version: 2, createdAt: at });
    world.hrBenefitCovered.push({ enrolmentId: "bc-1", memberId: "bm-1", userId: ASHA });
    world.hrBenefitNominee.push({ id: "bn-1", enrolmentId: "bc-1", userId: ASHA, position: 0, detailsEnc: sealDetails("HrBenefitNominee", "bn-1", { name: "Dev Test", relation: "SIBLING", bornOn: "1990-01-01", share: "100", guardian: "" }) });
    world.hrBenefitInsurerFile.push({ id: "bi-1", planId: "bp-1", month: "2026-10", sha256: "x", closedById: "hana", closedAt: at });
    world.hrBenefitInsurerLine.push({ id: "bl-1", fileId: "bi-1", planId: "bp-1", userId: ASHA, enrolmentId: "bc-1", memberKey: "bm-1", position: 0, change: "ADDED", detailsEnc: sealDetails("HrBenefitInsurerLine", "bl-1", ["Added", "Asha Test", "Mina Test", "Child", "2026-09-20", "Me and my children", "", "2026-10-01", ""]) });
  });
}

/** Salary and tax: an approved month, a trial, a loan, a correction and what the set-up says. */
async function seedSalary(): Promise<void> {
  const at = day("2026-11-02");
  await run(async () => {
    const seal = (entity: string, id: string, field: string, value: unknown) => sealHrText(entity, id, field, typeof value === "string" ? value : pack(value));
    const figures = { gross: 10_000_050n, expensesTotal: 0n, returnedTotal: 200_000n, returned: [{ code: "RETURN:1", label: "Contribution returned by the authority, August 2026", amount: 200_000n }], deductionsTotal: 180_000n, netPay: 10_020_050n, earnings: [{ code: "PAY:basic", label: "Basic", amount: 10_000_050n }], expenses: [], deductions: [{ code: "PF_EMPLOYEE", label: "Provident fund", amount: 180_000n }], employerCosts: [] };
    const month = (n: string, state: string, net: bigint) => {
      world.hrSalaryRun.push({ id: `sr-${n}`, month: `2026-${n}`, state, calcId: `sc-${n}`, paidOn: state === "PAID" ? "2026-11-05" : null });
      const id = `ss-${n}`;
      world.hrSalaryResult.push({ id, runId: `sr-${n}`, calcId: `sc-${n}`, userId: ASHA, state: "OK", erasedAt: null, inputEnc: seal("HrSalaryResult", id, "input", { input: {}, uses: {} }), resultEnc: seal("HrSalaryResult", id, "result", { ...figures, netPay: net }), sumsEnc: seal("HrSalaryResult", id, "sums", { net }) });
    };
    month("10", "PAID", 10_020_050n);
    month("11", "READY", 7_777_700n);
    world.hrSalaryItem.push({ id: "si-1", kind: "LOAN", userId: ASHA, month: "2026-10", state: "ACTIVE", version: 1, writerIds: [], erasedAt: null, createdAt: at, detailsEnc: seal("HrSalaryItem", "si-1", "details", JSON.stringify({ label: "Laptop", amount: "30000", agreement: "Letter 4", instalment: "5000", yearlyInterestPercent: null, ground: null })) });
    const diff = (id: string, state: string, net: bigint) => world.hrSalaryCorrection.push({ id, userId: ASHA, forMonth: "2026-10", state, createdAt: at, detailsEnc: seal("HrSalaryCorrection", id, "details", { diff: { earnings: net, deductions: [{ code: "PF_EMPLOYEE", label: "Provident fund", amount: -100n }], employerCosts: [], net: net + 100n }, again: {} }) });
    diff("sd-1", "PAID", -25_000n);
    diff("sd-2", "PROPOSED", 6_666_600n);
    const facts = { state: "IN-KA", taxGroup: "ANY", providentFund: { memberFrom: "2020-04-01" }, stateInsurance: { covered: "NO" }, opening: null };
    world.hrSalaryEntry.push({ id: "se-1", kind: "PERSON", subject: ASHA, userId: ASHA, fromMonth: "2026-04", state: "APPROVED", createdAt: at, detailsEnc: seal("HrSalaryEntry", "se-1", "details", JSON.stringify(facts)) });
    const line = (declarationId: string, state: string) => ({ declarationId, state, decidedById: null, decidedAt: null, withdrawnAt: null as Date | null, reasonEnc: null, createdAt: at });
    const json = (entity: string, id: string, field: string, value: object) => seal(entity, id, field, JSON.stringify(value));
    for (const [id, userId] of [["sx-1", ASHA], ["sx-2", "someone"]]) world.hrSalaryDeclaration.push({ id, userId, taxYear: "2026-04", version: 3, submittedAt: at, openUntil: null, openedById: null, erasedAt: null });
    world.hrSalaryTaxChoice.push({ id: "sh-1", declarationId: "sx-1", liveKey: "sx-1", regime: "OLD", chosenAt: at });
    const claim = (code: string, declared: string, note: string) => ({ code, declared, accepted: null, note, landlord: null });
    world.hrSalaryClaim.push({ ...line("sx-1", "PARTLY"), id: "sm-1", detailsEnc: json("HrSalaryClaim", "sm-1", "details", { ...claim("SAVINGS", "120000.00", "Two policies"), accepted: "90000.00" }), reasonEnc: json("HrSalaryClaim", "sm-1", "reason", { reason: "One receipt is missing", confirmedBy: null }) });
    world.hrSalaryClaim.push({ ...line("sx-1", "WAITING"), withdrawnAt: at, id: "sm-2", detailsEnc: json("HrSalaryClaim", "sm-2", "details", claim("SAVINGS", "5000.00", "")) });
    world.hrSalaryClaim.push({ ...line("sx-2", "WAITING"), id: "sm-3", detailsEnc: json("HrSalaryClaim", "sm-3", "details", claim("SAVINGS", "55555.00", "")) });
    world.hrSalaryPreviousIncome.push({ ...line("sx-1", "WAITING"), id: "sq-1", replacesId: null, releasedAt: null, releasedById: null, changeReasonEnc: null, detailsEnc: json("HrSalaryPreviousIncome", "sq-1", "details", { employer: "Example Mills", from: "2026-04-01", to: "2026-05-31", taxable: "80000.00", professionalTax: "400.00", taxDeducted: "2000.00" }) });
    const proof = (id: string, shreddedAt: Date | null) => world.hrSalaryProof.push({ id, declarationId: "sx-1", itemId: "sm-1", nameEnc: shreddedAt ? null : seal("HrSalaryProof", id, "name", "receipts.pdf"), mime: "application/pdf", sizeBytes: 10, sha256: null, storageKey: "k", dataKeyEnc: null, shreddedAt, createdAt: at });
    proof("sf-1", null);
    proof("sf-2", at);
  });
}

async function seedJoining(): Promise<void> {
  const at = day("2026-10-02");
  await run(async () => {
    world.hrJoinerDetails.push({ preJoinerId: PJ, userId: ASHA, dataEnc: sealHrJoinerData(PJ, { pan: JOINER_PAN }), given: ["pan"], state: "WAITING", requestId: "r", tryAt: null, createdAt: at, updatedAt: at });
    world.hrJoinerQuestion.push({ id: "q-1", preJoinerId: PJ, textEnc: sealHrQuestion("q-1", "text", "Is there parking?"), askedAt: at, answerEnc: sealHrQuestion("q-1", "answer", "Yes, free"), answeredAt: at, answeredById: "hal" });
    world.hrJoiningPlan.push({ id: "plan-1", preJoinerId: PJ, userId: ASHA, buddyId: "ravi", firstWeek: [{ id: "w1", day: 1, title: "Meet the team", withPersonId: "ravi" }], goals: [{ id: "g1", dueDay: 30, title: "First release", doneAt: null, doneById: null }], version: 1, createdById: "hal", updatedById: null, createdAt: at, updatedAt: at });
    world.hrBackgroundCheck.push({ id: "bg-1", preJoinerId: PJ, userId: ASHA, status: "ISSUES", provider: "Checkers", agreedAt: at, noteEnc: sealHrCheckNote("bg-1", `${HR_ONLY} check note`), reportDocumentId: null, version: 1, updatedById: "hal", createdAt: at, updatedAt: at });
    const letter = (id: string, status: string) => ({ id, code: `LTR-${id}`, version: 1, draftKey: status === "DRAFT" ? id : null, kind: "APPOINTMENT", status, seen: 1, preJoinerId: null, userId: ASHA, personName: "Asha Test", letterDate: at, usesPay: true, letterEnc: "sealed", payEnc: "sealed", issuedAt: status === "DRAFT" ? null : at, issuedById: "hal", erasedAt: null, createdById: "hal", createdAt: at, updatedAt: at });
    world.hrLetter.push(letter("1", "ISSUED"), letter("2", "DRAFT"));
    world.hrAnnouncement.push({ id: "an-1", title: "Office closed", publishAt: at });
    world.hrAnnouncementReceipt.push({ announcementId: "an-1", userId: ASHA, toldAt: at, readAt: at, confirmedAt: null });
    world.hrSurvey.push({ id: "su-1", title: "Pulse", anonymous: true, questions: [], opensAt: at });
    world.hrSurveyInvite.push({ surveyId: "su-1", userId: ASHA, told: true, answered: true });
    world.hrTrainingCourse.push({ id: "co-1", title: "First aid" });
    world.hrTrainingRecord.push({ id: "tr-1", courseId: "co-1", userId: ASHA, openKey: `co-1:${ASHA}`, createdAt: at });
    world.hrLearningCertificate.push({ id: "lc-1", number: "CERT-TEST", recordId: "tr-1", userId: ASHA, courseId: "co-1", courseTitle: "First aid", issuedOn: at, expiresOn: null });
    world.hrAssetType.push({ id: "at-1", name: "Laptop", prefix: "LAP", needsSerial: true, archivedAt: null });
    world.hrAsset.push({ id: "as-1", code: "LAP-0001", typeId: "at-1", model: "Think", serial: "SN1", cost: 91234, currency: "INR", condition: "GOOD", status: "ISSUED", statusAt: at, note: `${HR_ONLY} asset note`, createdAt: at, updatedAt: at });
    world.hrAssetIssue.push({ id: "is-1", assetId: "as-1", userId: ASHA, openKey: "as-1", issuedOn: at, issuedById: "hal", conditionOut: "GOOD", note: "With charger", dueBackOn: null, confirmState: "CONFIRMED", confirmedAt: at, confirmNote: "", returnedOn: null, conditionIn: null, createdAt: at });
    world.attendanceRosterDay.push({ id: "rd-1", userId: ASHA, date: at, managerId: "hal", kind: "SHIFT", shiftId: "sh-1", shiftName: "Early", startMinute: 360, endMinute: 905 });
    world.attendanceRosterSwap.push(
      { id: "rs-1", managerId: "hal", askerId: ASHA, colleagueId: "ravi", date: at, otherDate: null, status: "APPROVED", note: "I have a class", decisionNote: null, createdAt: at },
      { id: "rs-2", managerId: "hal", askerId: "ravi", colleagueId: ASHA, date: at, otherDate: null, status: "DECLINED", note: "Words of the colleague", decisionNote: null, createdAt: at }
    );
  });
}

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
  // Programme phase 2 D13: her position, the requisition she raised, and the step she decided; and what others wrote naming her.
  world.hrPosition.push(
    { id: "pos-1", code: "POS-0001", title: "Engineer", departmentId: "dep-1", designationId: "des-1", employmentType: "FULL_TIME", budgeted: true, status: "OPEN", reason: `${HR_ONLY} position reason`, holderId: ASHA, replacementForId: null, createdById: "hal", createdAt: day("2026-10-01") },
    { id: "pos-2", code: "POS-0002", title: "Engineer", departmentId: "dep-1", designationId: "des-1", employmentType: "FULL_TIME", budgeted: true, status: "DRAFT", reason: `${HR_ONLY} she is leaving`, holderId: null, replacementForId: ASHA, createdById: "hal", createdAt: day("2026-12-05") }
  );
  const requisition = (id: string, requestedById: string, replacesId: string | null, justification: string) =>
    world.hrRequisition.push({ id, code: `REQ-${id}`, positionId: null, openKey: null, title: "Tester", departmentId: "dep-1", siteId: null, openings: 1, employmentType: "FULL_TIME", reason: replacesId ? "REPLACEMENT" : "NEW", replacesId, hireBy: day("2027-03-01"), experienceMin: 1, experienceMax: null, skills: ["Testing"], justification, hiringManagerId: "ravi", description: "", status: "DRAFT", inBudget: null, requestedById, createdAt: day("2026-11-10") });
  requisition("0001", ASHA, null, "Two releases a month");
  requisition("0002", "ravi", ASHA, `${HR_ONLY} replacing her`);
  world.hrApprovalStep.push({ id: "step-1", requestId: "areq-1", sortOrder: 1, approver: "PERSON", outcome: "ASK", personId: ASHA, movedFromId: null, escalateAfterDays: 2, status: "APPROVED", askedAt: day("2026-11-12"), dueAt: null, decidedAt: day("2026-11-13"), note: "Fine by me" });
  // Programme phase 3 D13: the job she recruits for, somebody she referred, and a note she wrote about a candidate.
  world.hrJob.push({ id: "job-1", code: "JOB-0001", title: "Tester", status: "OPEN", openedAt: day("2026-11-20"), closedAt: null, recruiterId: ASHA, hiringManagerId: "ravi", createdAt: day("2026-11-20") });
  world.hrApplication.push({ id: "app-1", jobId: "job-2", candidateId: "cand-1", referredById: ASHA, appliedAt: day("2026-11-21"), referralRelationship: "Former colleague", referralNote: "Tests well", currentCompany: "Candidate Ltd", erasedAt: null });
  world.hrApplicationEvent.push({ id: "ev-1", applicationId: "app-9", kind: "NOTE", at: day("2026-11-22"), byId: ASHA, text: `${HR_ONLY} about a candidate` });
  // Programme phase 6 D22.
  seedPerformance(world, { subject: ASHA, reviewer: "ravi", colleague: "hope", hr: "hana", hidden: HR_ONLY });
  // The work facts of a review still being written are counted from tickets and timesheets, which this world has none of.
  Object.assign(client, { ticket: { findMany: async () => [] }, timesheet: { aggregate: async () => ({ _sum: { totalHours: null } }) } });
  // Programme phase 4: an interview she gave, her feedback on it, and an offer she prepared. What they say about the candidate stays out.
  const times = { startsAt: day("2026-11-20"), endsAt: day("2026-11-20"), feedbackDueAt: day("2026-11-21"), createdAt: day("2026-11-19") };
  world.hrInterview.push({ id: "int-1", applicationId: "app-9", jobId: "job-2", roundId: "skills", openKey: "k", roundName: "Skills", guidance: HR_ONLY, skills: ["SQL"], status: "SCHEDULED", timeZone: "UTC", mode: "PHONE", createdById: "hal", note: HR_ONLY, cancelNote: null, ...times });
  world.hrInterviewer.push({ id: "seat-1", interviewId: "int-1", userId: ASHA, reminders: 0, remindedAt: null, askedAt: null, createdAt: times.createdAt });
  world.hrScorecard.push({ id: "card-1", interviewId: "int-1", interviewerId: ASHA, version: 1, skills: [], strengths: HR_ONLY, concerns: HR_ONLY, recommendation: "YES", notes: null, submittedAt: times.endsAt, reopenedAt: null, reopenedById: null, reopenedReason: null, createdAt: times.endsAt });
  world.hrOffer.push({ id: "offer-1", code: "OFF-0001", applicationId: "app-9", candidateId: "cand-9", jobId: "job-2", departmentId: "dep-1", openKey: null, status: "DECLINED", version: 1, seen: 1, expiresOn: day("2026-11-30"), preparedById: ASHA, declineNote: HR_ONLY, withdrawNote: HR_ONLY, preJoinerId: null, erasedAt: null, createdAt: times.endsAt });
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
  await seedSupport();
  await seedPay();
  await seedBenefits();
  await seedSalary();
  await seedJoining();
});

const self = () => run(() => svc.buildHrSubjectExport(ASHA, "self", ASHA_ACTOR(), NOW));
const hrEdition = (viewer = HAL()) => run(() => svc.buildHrSubjectExport(ASHA, "hr", viewer, NOW));
const sectionOf = (data: { sections: Array<{ key: string }> }, key: string) => data.sections.find((s) => s.key === key) as { key: string; rows: Record<string, unknown>[]; note: string | null };

describe("joining records, letters and equipment (programme phase 5 D33)", () => {
  it("her own copy masks the sealed details, leaves drafts, colleagues, pay and cost out, and says the same about background checks to everybody", async () => {
    const data = await self();
    expect(sectionOf(data, "joiningDetails").rows).toEqual([{ field: expect.any(String), value: expect.stringMatching(/^X+/) }]);
    expect(sectionOf(data, "joiningQuestions").rows).toMatchObject([{ question: "Is there parking?", answer: "Yes, free" }]);
    expect(sectionOf(data, "joiningPlan").rows.map((r) => [r.kind, r.title, r.withPerson])).toEqual([["First week", "Meet the team", null], ["Goal", "First release", null]]);
    expect(sectionOf(data, "letters").rows.map((r) => r.code)).toEqual(["LTR-1"]);
    expect(sectionOf(data, "assets").rows).toMatchObject([{ code: "LAP-0001", type: "Laptop", confirmed: "Yes" }]);
    expect(sectionOf(data, "rosterDays").rows).toMatchObject([{ roster: "Early", starts: "06:00", ends: "15:05" }]);
    expect(sectionOf(data, "rosterSwaps").rows).toMatchObject([{ askedBy: "themselves", with: "a colleague", note: "I have a class" }, { askedBy: "a colleague", note: null }]);
    expect(JSON.stringify(data)).not.toContain("Words of the colleague");
    expect(sectionOf(data, "backgroundCheck")).toMatchObject({ rows: [], note: HR_EXPORT_BACKGROUND_NOTE });
    const text = JSON.stringify(data);
    for (const hidden of [JOINER_PAN, "91234", "Checkers", "sealed"]) expect(text).not.toContain(hidden);
    world.hrBackgroundCheck.length = 0;
    expect(JSON.stringify((await self()).sections)).toBe(JSON.stringify(data.sections));
  });

  it("HR's copy shows the check only with access to restricted documents, and never her PAN or the cost", async () => {
    const data = await hrEdition();
    expect(sectionOf(data, "backgroundCheck").rows).toMatchObject([{ provider: "Checkers", note: `${HR_ONLY} check note` }]);
    expect(sectionOf(data, "letters").rows).toHaveLength(2);
    expect(sectionOf(data, "joiningPlan").rows[0]).toMatchObject({ kind: "Buddy", withPerson: "Ravi Test" });
    const less = await hrEdition(HOPE());
    expect(sectionOf(less, "backgroundCheck")).toMatchObject({ rows: [], note: HR_EXPORT_BACKGROUND_HR_NOTE });
    for (const text of [JSON.stringify(data), JSON.stringify(less)]) for (const hidden of [JOINER_PAN, "91234"]) expect(text).not.toContain(hidden);
  });
});

describe("pay and clearance (programme phase 8 D28)", () => {
  it("she gets the pay that has started and the state of each area; what is agreed for later, and what HR wrote, is not in it", async () => {
    const data = await self();
    expect(sectionOf(data, "pay")).toMatchObject({ rows: [{ effectiveFrom: "2026-10-01", state: "Now", total: 1_200_000, currency: "INR", parts: "Basic 1200000", reason: "Yearly review" }], note: PAY_EXPORT_NOTE });
    expect(sectionOf(data, "exitClearance").rows).toEqual([{ lastWorkingDate: "2027-02-13", area: "IT", state: "Cleared with a note" }]);
    // What she wrote in her handover; not a colleague's note, what it was about, or who took it.
    expect(sectionOf(data, "exitHandoverNotes").rows).toEqual([{ lastWorkingDate: "2027-02-13", kind: "Tickets", note: "Her own words" }]);
    for (const hidden of ["1555555", "1444444", HR_ONLY]) expect(JSON.stringify(data)).not.toContain(hidden);
    world.hrPaySettings.push({ id: "default", version: 1, components: [{ id: "basic", label: "Basic" }], currency: "INR", staffIds: [], managersSeePay: false, employeesSeePay: false, includeInPayrollExport: false });
    expect(sectionOf(await self(), "pay").rows).toEqual([]);
  });

  it("HR's copy holds pay only when the person who makes it may open pay records", async () => {
    const full = await hrEdition(actor("hana", [...permissionsOf("HR_ADMIN"), "hr:pay"]));
    expect(sectionOf(full, "pay").rows).toHaveLength(3);
    expect(sectionOf(full, "pay").rows[0]).toMatchObject({ note: `${HR_ONLY} pay note` });
    expect(sectionOf(full, "exitClearance").rows[0]).toMatchObject({ note: `${HR_ONLY} laptop` });
    const less = await hrEdition(actor("hana", permissionsOf("HR_ADMIN").filter((p) => p !== "hr:pay")));
    expect(sectionOf(less, "pay").rows).toEqual([]);
    expect(sectionOf(less, "pay").note).toContain("needs access to pay records");
    for (const hidden of ["1200000", "1555555", "1444444"]) expect(JSON.stringify(less)).not.toContain(hidden);
  });
});

describe("benefits in the export", () => {
  it("the person has their plan, family, nominees, card number and what the insurer was told", async () => {
    const data = await self();
    expect(sectionOf(data, "benefits").rows).toEqual([expect.objectContaining({ plan: "Life basic", covered: "Mina Test", nominees: "Dev Test (Brother or sister, born 1990-01-01) 100%", youPayPerMonth: "250.50", companyPaysPerMonth: "1000.00", memberNumber: "M-77" })]);
    expect(sectionOf(data, "benefitFamily").rows).toEqual([expect.objectContaining({ what: "Family member", name: "Mina Test", relation: "Child", date: "2026-09-20" }), expect.objectContaining({ what: "Life event: Birth of a child", date: "2026-09-20" })]);
    expect(sectionOf(data, "benefitInsurer").rows).toEqual([expect.objectContaining({ month: "2026-10", change: "Added", person: "Mina Test" })]);
  });

  it("leaves the headings out while the module is off and there is nothing, and only then", async () => {
    const settings = await import("../../src/services/hrms-settings.service.js");
    const keys = async () => (await self()).sections.map((x: { key: string }) => x.key).filter((k: string) => k.startsWith("benefit"));
    const all = ["benefits", "benefitFamily", "benefitInsurer"];
    expect(await keys()).toEqual(all);
    for (const model of ["hrBenefitEnrolment", "hrBenefitFamilyMember", "hrBenefitEvent", "hrBenefitInsurerLine"] as const) world[model].length = 0;
    expect(await keys()).toEqual([]);
    vi.mocked(settings.isHrmsModuleOn).mockResolvedValue(true);
    expect(await keys()).toEqual(all);
    vi.mocked(settings.isHrmsModuleOn).mockResolvedValue(false);
  });

  it("HR's copy holds none of it without access to benefits, and says so", async () => {
    const full = await hrEdition(actor("hana", [...permissionsOf("HR_ADMIN"), "hr:benefits"]));
    expect(sectionOf(full, "benefitFamily").rows).toHaveLength(2);
    const less = await hrEdition(actor("hana", permissionsOf("HR_ADMIN").filter((p) => p !== "hr:benefits")));
    for (const key of ["benefits", "benefitFamily", "benefitInsurer"]) expect(sectionOf(less, key)).toMatchObject({ rows: [], note: expect.stringContaining("needs access to benefits") });
    for (const hidden of ["Mina Test", "Dev Test", "M-77"]) expect(JSON.stringify(less)).not.toContain(hidden);
  });
});

describe("salary in the export", () => {
  const KEYS = ["salary", "salaryItems", "salaryCorrections", "salaryFacts"];
  const TAX_KEYS = ["salaryTax", "salaryClaims", "salaryPrevious", "salaryProofs"];
  it("she gets approved months, her loan, decided corrections and what the set-up says; nothing that is not approved", async () => {
    const data = await self();
    expect(sectionOf(data, "salary").rows).toEqual([{ month: "October 2026", gross: "100000.50", expenses: "0.00", returned: "2000.00", deductions: "1800.00", netPay: "100200.50", paidOn: "2026-11-05", lines: "Basic 100000.50; Contribution returned by the authority, August 2026 2000.00; Provident fund, own share 1800.00", employerCosts: "" }]);
    expect(sectionOf(data, "salaryItems").rows).toMatchObject([{ kind: "Loan", name: "Laptop", amount: "30000", open: "30000.00", instalment: "5000" }]);
    expect(sectionOf(data, "salaryCorrections").rows).toEqual([{ month: "October 2026", difference: "-250.00", status: "Paid" }]);
    expect(sectionOf(data, "salaryFacts").rows).toMatchObject([{ state: "IN-KA", providentFund: "Member from 2020-04-01", stateInsurance: "Not covered" }]);
    expect(sectionOf(data, "salaryTax").rows).toEqual([{ year: "2026-27", regime: "Old regime", chosenOn: "2026-11-02" }]);
    expect(sectionOf(data, "salaryClaims").rows).toEqual([
      { year: "2026-27", name: "Savings", amount: "120000.00", accepted: "90000.00", status: "Accepted in part", reason: "One receipt is missing", note: "Two policies", landlord: null },
      { year: "2026-27", name: "Savings", amount: "5000.00", accepted: null, status: "Withdrawn", reason: "", note: "", landlord: null }
    ]);
    expect(sectionOf(data, "salaryPrevious").rows).toMatchObject([{ employer: "Example Mills", taxable: "80000.00", taxDeducted: "2000.00" }]);
    expect(sectionOf(data, "salaryProofs").rows).toEqual([{ year: "2026-27", name: "Savings", file: "receipts.pdf", addedOn: "2026-11-02" }]);
    for (const hidden of ["77777", "66666", "55555"]) expect(JSON.stringify(data)).not.toContain(hidden);
  });

  it("HR's copy holds it only when the person who makes it may open salary results; the right to pay records is not enough", async () => {
    const less = await hrEdition(actor("hana", [...permissionsOf("HR_ADMIN"), "hr:pay", "hr:salary:setup"]));
    for (const key of KEYS) expect(sectionOf(less, key)).toMatchObject({ rows: [], note: expect.stringContaining("needs access to salary results") });
    expect(JSON.stringify(less)).not.toContain("98200");
    expect(sectionOf(await hrEdition(actor("hana", [...permissionsOf("HR_ADMIN"), "hr:salary:view"])), "salary").rows).toHaveLength(1);
  });

  it("HR's copy holds the tax declaration only for somebody who may check proofs, and then no result", async () => {
    const view = await hrEdition(actor("hana", [...permissionsOf("HR_ADMIN"), "hr:salary:view"]));
    for (const key of TAX_KEYS) expect(sectionOf(view, key)).toMatchObject({ rows: [], note: expect.stringContaining("needs the right to check tax proofs") });
    const proofs = await hrEdition(actor("hana", [...permissionsOf("HR_ADMIN"), "hr:salary:proofs"]));
    expect(sectionOf(proofs, "salaryClaims").rows).toHaveLength(2);
    for (const key of KEYS) expect(sectionOf(proofs, key).rows).toEqual([]);
  });

  it("leaves the headings out while the module is off and there is nothing", async () => {
    for (const t of ["hrSalaryRun", "hrSalaryResult", "hrSalaryItem", "hrSalaryCorrection", "hrSalaryEntry", "hrSalaryDeclaration"] as const) world[t].length = 0;
    expect((await self()).sections.filter((s) => [...KEYS, ...TAX_KEYS].includes(s.key))).toEqual([]);
  });
});

describe("Download my data: the inventory decides every key (D12)", () => {
  it("the self edition holds every exportSelf inventory column present for Asha, and nothing else", async () => {
    const data = await self();
    expect(data.sections.map((s) => s.key)).toEqual(svc.HR_EXPORT_SECTIONS.filter((d) => !d.hrOnly).map((d) => d.key));
    for (const def of svc.HR_EXPORT_SECTIONS.filter((d) => !d.hrOnly && d.key !== "about")) {
      const s = sectionOf(data, def.key);
      // Private reports are in no file, and every file says so (programme phase 7 D16).
      if (def.key === "privateReports") expect(s).toMatchObject({ rows: [], note: svc.HR_EXPORT_PRIVATE_REPORTS_NOTE });
      else if (def.key === "backgroundCheck") expect(s).toMatchObject({ rows: [], note: HR_EXPORT_BACKGROUND_NOTE });
      else expect(s.rows.length, def.key).toBeGreaterThan(0);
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

  it("somebody's devices, when they were last notified and what they chose are in their own file only", async () => {
    expect(sectionOf(await self(), "pushDevices")).toMatchObject({ rows: [{ device: "Chrome on Android" }], note: "Names in chat notifications: hidden." });
    expect(sectionOf(await hrEdition(), "pushDevices")).toMatchObject({ rows: [], note: "Devices and notification choices are never included in this file. The person can download them themselves." });
    expect(svc.HR_EXPORT_SECTIONS.find((d) => d.key === "pushDevices")!.derived).not.toHaveProperty("hr");
    expect(sectionOf(await self(), "deviceKeys")).toMatchObject({ rows: [{ device: "Pixel 8" }], note: null });
    expect(sectionOf(await hrEdition(), "deviceKeys")).toMatchObject({ rows: [], note: expect.stringContaining("never included") });
    expect(svc.HR_EXPORT_SECTIONS.find((d) => d.key === "deviceKeys")!.derived).not.toHaveProperty("hr");
  });
});

describe("programme phase 7 D32: help requests and expenses", () => {
  it("the person has their request with the answers, never an internal note or its file, and their claim in exact amounts", async () => {
    const data = await self();
    expect(sectionOf(data, "hrCases").rows).toEqual([expect.objectContaining({ code: "CASE-1", details: "I need a letter", messages: "2026-11-25, HR: Here it is", files: "letter.pdf" })]);
    expect(sectionOf(data, "expenseClaims").rows).toEqual([expect.objectContaining({ code: "EXP-0001", total: "4850.00", paidOn: expect.anything() })]);
    expect(sectionOf(data, "expenseLines").rows).toEqual([expect.objectContaining({ category: "Hotel", amount: "4850.00", note: "One night" })]);
  });

  it("HR's file holds only the requests its reader works on, says so, and never a note", async () => {
    const [desk, other] = [await hrEdition(), await hrEdition(actor("hal", ["hr:view"]))];
    expect(sectionOf(desk, "hrCases").rows).toHaveLength(1);
    expect(sectionOf(other, "hrCases").rows).toEqual([]);
    expect([sectionOf(desk, "hrCases").note, JSON.stringify(sectionOf(desk, "hrCases")).includes(HR_ONLY)]).toEqual([sectionOf(other, "hrCases").note, false]);
    expect(sectionOf(desk, "privateReports")).toEqual(sectionOf(await self(), "privateReports"));
  });
});

describe("programme phase 6 D22: a file holds what its reader could open on screen, never more", () => {
  const HANA = () => actor("hana", permissionsOf("HR_ADMIN"));
  const PERF = ["perfReviews", "perfGoals", "perfGoalChanges", "perfCheckIns", "perfFeedback", "perfFeedbackWritten", "improvementPlans"];
  const perfText = (data: { sections: Array<{ key: string }> }) => JSON.stringify(PERF.map((key) => sectionOf(data, key)));

  it("the person has the published review, their plan and all the feedback they wrote; nothing of the unpublished one, no promotion, no reason of HR", async () => {
    const data = await self();
    expect(perfText(data)).not.toContain(HR_ONLY);
    expect(sectionOf(data, "perfReviews").rows).toEqual([
      expect.objectContaining({ cycle: "H2 2026", finalRating: "Far above", comment: "Read, thanks", review: expect.stringContaining("It works well") }),
      expect.objectContaining({ cycle: "Anonymous half", finalRating: null, review: null, reviewOn: null })
    ]);
    expect(sectionOf(data, "perfFeedback").rows).toEqual([expect.objectContaining({ from: "Hope Test", strengths: "Explains well" })]);
    expect(sectionOf(data, "perfFeedbackWritten").rows.map((r) => r.strengths).sort()).toEqual(["Anonymous words about a colleague", "Named words about a colleague"]);
    // The draft of a plan is not known to the person.
    expect(sectionOf(data, "improvementPlans").rows).toEqual([expect.objectContaining({ reason: "Late deliveries", outcome: "Targets met" })]);
  });

  it("an HR admin's file adds what HR may read, and never says that the person wrote anonymous feedback", async () => {
    const data = await hrEdition(HANA());
    expect(sectionOf(data, "perfReviews").rows[0]).toMatchObject({ promotion: expect.stringContaining("promotion"), ratingChanges: expect.stringContaining("calibration"), hrNotes: expect.stringContaining("HR reason") });
    expect(sectionOf(data, "improvementPlans").rows).toHaveLength(2);
    expect(perfText(data)).not.toContain("Anonymous words");
  });

  it("without hr:config the file has no plan, no promotion and nothing unpublished, and its history does not mention a plan", async () => {
    auditRow("hr.performance_plan_drafted", "HrImprovementPlan", "plan-2", { subjectUserId: ASHA }, "hana");
    const history = (d: { sections: Array<{ key: string }> }) => JSON.stringify(sectionOf(d, "history"));
    expect(history(await hrEdition(HANA()))).toMatch(/plan drafted/i);
    const data = await hrEdition();
    expect(history(data)).not.toMatch(/plan drafted/i);
    expect(perfText(data)).not.toContain(HR_ONLY);
    expect(perfText(data)).not.toMatch(/Late deliveries|Anonymous words/);
    expect(sectionOf(data, "improvementPlans")).toMatchObject({ rows: [], note: expect.stringContaining("HR settings") });
  });
});

it("neither edition holds anything of a candidate but what the person wrote herself", async () => {
  for (const data of [await self(), await hrEdition()]) expect(JSON.stringify(data)).not.toMatch(/Candidate Ltd|cand-1/);
  expect(sectionOf(await hrEdition(), "hiringEntries").rows[0]).toMatchObject({ text: `${HR_ONLY} about a candidate` });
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
    expect(svc.HR_EXPORT_SELF_REQUEST_KINDS).toEqual(["PROFILE_SENSITIVE", "JOINING_DETAILS", "DOCUMENT_CHANGE"]);
    expect(sectionOf(data, "requests").rows).toHaveLength(1);
    expect(JSON.stringify(sectionOf(data, "requests"))).not.toContain("Payroll");
    // The row about the payroll request is not in her history; the one about her PAN request still is.
    const history = sectionOf(data, "history").rows;
    expect(history).toHaveLength((before as { rows: unknown[] }).rows.length);
    expect(history.filter((r) => r.action === "Change approved")).toHaveLength(1);
  });

  it("works with People (HR) switched off (D1): no switch decides what is in the file", async () => {
    const settings = await import("../../src/services/hrms-settings.service.js");
    const HANA = () => actor("hana", permissionsOf("HR_ADMIN"));
    const mine = await run(() => svc.exportMyHrData(ASHA_ACTOR(), "json", NOW));
    const theirs = await run(() => svc.exportPersonHrData(HANA(), ASHA, "json", NOW));
    expect(JSON.parse(mine.body.toString("utf8")).sections.length).toBeGreaterThan(5);
    expect(settings.assertHrmsModuleEnabled).not.toHaveBeenCalled();
    // A review is read through its page, which asks for its buttons only: on or off, the file is the same.
    // Benefits ask too, but only for somebody who has none: then a company without them has no empty heading.
    expect(new Set(vi.mocked(settings.isHrmsModuleOn).mock.calls.flat())).toEqual(new Set(["performance", "benefits"]));
    vi.mocked(settings.isHrmsModuleOn).mockResolvedValue(true);
    const on = await run(() => svc.exportMyHrData(ASHA_ACTOR(), "json", NOW));
    const onTheirs = await run(() => svc.exportPersonHrData(HANA(), ASHA, "json", NOW));
    vi.mocked(settings.isHrmsModuleOn).mockResolvedValue(false);
    const sections = (file: { body: Buffer }) => JSON.parse(file.body.toString("utf8")).sections.filter((x: { key: string }) => x.key !== "history");
    expect(sections(on)).toEqual(sections(mine));
    expect(sections(onTheirs)).toEqual(sections(theirs));
    expect(JSON.stringify(sections(theirs))).toContain("calibration");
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

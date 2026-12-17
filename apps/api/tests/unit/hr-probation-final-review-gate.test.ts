/**
 * HRMS gap fix C5 (2026-12-16): after an APPROVED extension, confirming before the new end needs the extended final review
 * submitted, or an override with a reason by a holder of hr:approve (audited on hr.probation_confirmed). 409
 * PROBATION_FINAL_REVIEW_REQUIRED otherwise; the person view says so (finalReviewRequired, canOverrideFinalReview).
 *
 * Against the in-memory tenant of tests/helpers/hr-change-world.ts through the real tenant context. The plan, the switches and
 * the settings are mocked (probation on, 3 months; People (HR) core switchable; checkpoints 30/60/90); the notices are spied.
 * Asha joined on 1 Oct 2026: her default end is 31 Dec 2026; an approved extension moved it to 31 Jan 2027, so her final
 * review is the 122-day one. Invented data only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ coreOn: true }));

vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/hrms-settings.service.js")>();
  return {
    ...real,
    isHrmsModuleOn: vi.fn(async (module: string) => module === "core" && gate.coreOn),
    getHrmsSettings: vi.fn(async () => ({ probationReviewCheckpoints: [30, 60, 90] }))
  };
});
vi.mock("../../src/services/plan-limits.service.js", () => ({ isPlanningCapabilityAllowed: vi.fn(async () => true) }));
vi.mock("../../src/services/attendance-settings.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/attendance-settings.service.js")>();
  return { ...real, getAttendanceSettings: vi.fn(async () => ({ probationEnabled: true, probationMonths: 3, probationReminderDays: 14 })) };
});
vi.mock("../../src/services/hr-probation/probation-notices.js", () => ({
  noticeProbationConfirmed: vi.fn(async () => undefined),
  noticeProbationExtended: vi.fn(async () => undefined)
}));

const svc = await import("../../src/services/probation.service.js");
const { getHrProbationPerson } = await import("../../src/services/hr-probation/review.service.js");
const { HR_AUDIT_FREE_TEXT_KEYS } = await import("../../src/services/hr-retention/audit-scrub.js");

const DAY = (k: string) => new Date(`${k}T00:00:00Z`);
/** 20 Dec 2026 (the server's day in Kolkata too): before the extended end. */
const NOW = new Date("2026-12-20T06:00:00Z");
const FINAL_DAYS = 122;

let world: HrChangeWorld;
let client: Record<string, any>;

const actor = (id: string, role: string) => ({ id, role, permissions: permissionsOf(role) });
const HR = () => actor("hal", "HR");
const HR_ADMIN = () => actor("hana", "HR_ADMIN");
const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, "org-1");
const asha = () => world.user.find((u) => u.id === "asha")!;
const confirmedRows = () => world.auditLog.filter((a) => a.action === "hr.probation_confirmed");

async function refusedWith(p: Promise<unknown>): Promise<AppError> {
  const error = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(AppError);
  return error as AppError;
}

const PERSON = { joinDate: null, probationEndDate: null, probationConfirmedAt: null, probationReminderFor: null, managerId: null, timezone: null, employeeCode: null, employmentType: null };

function approvedExtension(over: Record<string, unknown> = {}) {
  world.hrChangeRequest.push({
    id: `req-${world.hrChangeRequest.length}`,
    kind: "PROBATION_EXTEND",
    status: "APPROVED",
    subjectUserId: "asha",
    makerId: "hal",
    checkerId: "hana",
    field: "probationEndDate",
    pendingKey: null,
    createdAt: DAY("2026-12-01"),
    decidedAt: DAY("2026-12-02"),
    expiresAt: DAY("2026-12-29"),
    ...over
  });
}

function review(checkpointDays: number, over: Record<string, unknown> = {}) {
  world.hrProbationReview.push({
    id: `rev-${checkpointDays}`,
    userId: "asha",
    checkpointDays,
    dueOn: DAY("2027-01-31"),
    final: true,
    status: "SUBMITTED",
    reviewerId: "mo",
    rating: 4,
    recommendation: "CONFIRM",
    strengths: null,
    improvements: null,
    remindedAt: null,
    submittedAt: DAY("2026-12-18"),
    createdAt: DAY("2026-12-18"),
    updatedAt: DAY("2026-12-18"),
    ...over
  });
}

beforeEach(() => {
  gate.coreOn = true;
  world = emptyHrWorld();
  seedHrRoles(world);
  addHrUser(world, { id: "asha", role: "EMPLOYEE", ...PERSON, name: "Asha Test", joinDate: DAY("2026-10-01"), probationEndDate: DAY("2027-01-31"), managerId: "mo" });
  addHrUser(world, { id: "mo", role: "MANAGER", ...PERSON, name: "Meera Test" });
  addHrUser(world, { id: "hal", role: "HR", ...PERSON, name: "Ravi Test" });
  addHrUser(world, { id: "hana", role: "HR_ADMIN", ...PERSON });
  ({ client } = hrWorldClient(world));
});

describe("confirm after an approved extension (C5)", () => {
  it("before the new end, the extended final review not submitted: 409 PROBATION_FINAL_REVIEW_REQUIRED, nothing written", async () => {
    approvedExtension();
    // The OLD final (91 days, for the 31 Dec end) does not count.
    review(91);
    const refused = await refusedWith(run(() => svc.confirmProbation(HR(), "asha", null, NOW)));
    expect(refused).toMatchObject({ statusCode: 409, code: "PROBATION_FINAL_REVIEW_REQUIRED" });
    expect(refused.message).not.toMatch(/Asha|2027|PROBATION_/);
    expect(asha().probationConfirmedAt).toBeNull();
    expect(confirmedRows()).toEqual([]);
  });

  it("the extended final review submitted: confirmed as before (no override recorded)", async () => {
    approvedExtension();
    review(FINAL_DAYS);
    await run(() => svc.confirmProbation(HR(), "asha", "Good", NOW));
    expect(asha().probationConfirmedAt).toEqual(NOW);
    expect(confirmedRows().map((a) => a.metadata)).toEqual([{ note: "Good", overrideReason: null }]);
  });

  it("a PENDING (claimed, not submitted) final review row does not count", async () => {
    approvedExtension();
    review(FINAL_DAYS, { status: "PENDING", rating: null, recommendation: null, submittedAt: null });
    expect((await refusedWith(run(() => svc.confirmProbation(HR(), "asha", null, NOW)))).code).toBe("PROBATION_FINAL_REVIEW_REQUIRED");
  });

  it("an override with a reason by an hr:approve holder confirms, and the reason is on the audit row (erased on retention)", async () => {
    approvedExtension();
    await run(() => svc.confirmProbation(HR_ADMIN(), "asha", null, NOW, { overrideReason: "  Reviewer on long leave  " }));
    expect(asha().probationConfirmedAt).toEqual(NOW);
    expect(confirmedRows().map((a) => ({ actorId: a.actorId, metadata: a.metadata }))).toEqual([
      { actorId: "hana", metadata: { note: null, overrideReason: "Reviewer on long leave" } }
    ]);
    expect(HR_AUDIT_FREE_TEXT_KEYS["hr.probation_confirmed"]).toContain("overrideReason");
  });

  it("an override without hr:approve: 403 PROBATION_OVERRIDE_FORBIDDEN before anything is read or written", async () => {
    approvedExtension();
    const refused = await refusedWith(run(() => svc.confirmProbation(HR(), "asha", null, NOW, { overrideReason: "Reviewer away" })));
    expect(refused).toMatchObject({ statusCode: 403, code: "PROBATION_OVERRIDE_FORBIDDEN" });
    expect(asha().probationConfirmedAt).toBeNull();
  });

  it("an override when none is needed is not recorded (the reason is dropped, the confirm is ordinary)", async () => {
    approvedExtension();
    review(FINAL_DAYS);
    await run(() => svc.confirmProbation(HR_ADMIN(), "asha", null, NOW, { overrideReason: "Just in case" }));
    expect(confirmedRows().map((a) => a.metadata)).toEqual([{ note: null, overrideReason: null }]);
  });

  it("on or after the new end, without an approved request (a legacy end), or with People (HR) off: no final-review rule", async () => {
    approvedExtension();
    await run(() => svc.confirmProbation(HR(), "asha", null, new Date("2027-01-31T06:00:00Z")));
    expect(asha().probationConfirmedAt).not.toBeNull();

    asha().probationConfirmedAt = null;
    world.auditLog.length = 0;
    world.hrChangeRequest.length = 0;
    await run(() => svc.confirmProbation(HR(), "asha", null, NOW));
    expect(asha().probationConfirmedAt).toEqual(NOW);

    asha().probationConfirmedAt = null;
    approvedExtension();
    gate.coreOn = false;
    await run(() => svc.confirmProbation(HR(), "asha", null, NOW));
    expect(asha().probationConfirmedAt).toEqual(NOW);
  });

  it("the person view says when the final review is needed, and who may override", async () => {
    approvedExtension();
    const hrView = await run(() => getHrProbationPerson(HR(), "asha", NOW));
    expect(hrView).toMatchObject({ extended: true, endDate: "2027-01-31", finalReviewRequired: true, canOverrideFinalReview: false });
    const adminView = await run(() => getHrProbationPerson(HR_ADMIN(), "asha", NOW));
    expect(adminView).toMatchObject({ finalReviewRequired: true, canOverrideFinalReview: true });

    review(FINAL_DAYS);
    expect(await run(() => getHrProbationPerson(HR_ADMIN(), "asha", NOW))).toMatchObject({ finalReviewRequired: false, canOverrideFinalReview: false });
  });
});

describe("the confirm body (C5)", () => {
  it("accepts an optional overrideReason of 3 to 500 characters, nothing else new", () => {
    expect(svc.confirmBody.parse({ note: "ok", overrideReason: "  Reviewer away " })).toEqual({ note: "ok", overrideReason: "Reviewer away" });
    expect(() => svc.confirmBody.parse({ overrideReason: "ab" })).toThrow();
    expect(() => svc.confirmBody.parse({ overrideReason: "x".repeat(501) })).toThrow();
    expect(() => svc.confirmBody.parse({ override: true })).toThrow();
  });
});

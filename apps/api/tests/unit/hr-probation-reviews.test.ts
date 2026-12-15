/**
 * HRMS phase 5, Task 4: probation reviews (services/hr-probation/review.service.ts, review-summary.ts; plan 5 D2-D4,
 * D11, D13, D15; Review Focus 1-4), against the in-memory tenant of tests/helpers/hr-change-world.ts, through the
 * REAL tenant context.
 *
 * The People (HR) status and settings, the plan and the attendance settings (the probation switch) are mocked with
 * mutable switches; dispatchNotification is a recorder and the mailer is mocked too: the dev box sends REAL email. "Today"
 * is the SERVER zone's day; every date here is relative to it. Invented people only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ coreOn: true, probationOn: true, checkpoints: [30, 60, 90] as number[] }));

vi.mock("../../src/services/hrms-settings.service.js", async () => {
  const { AppError } = await import("../../src/middleware/error.js");
  const status = () => ({
    entitled: { core: true, documents: true, onboarding: true, offboarding: true, payroll: true },
    enabled: { core: gate.coreOn, documents: false, onboarding: false, offboarding: false, payroll: false },
    documentStorageMb: 0
  });
  return {
    assertHrmsModuleEnabled: vi.fn(async () => {
      if (!gate.coreOn) throw new AppError(403, "People (HR) is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
      return status();
    }),
    getHrmsStatus: vi.fn(async () => status()),
    isHrmsModuleOn: vi.fn(async (module: "core") => status().enabled[module]),
    getHrmsSettings: vi.fn(async () => ({ probationReviewCheckpoints: [...gate.checkpoints] }))
  };
});

// Probation's own gate runs for real (probation.service.ts#isProbationOn / assertProbationOn), over a mocked plan and
// attendance settings: the switch is GlobalAttendanceSettings.probationEnabled.
vi.mock("../../src/services/plan-limits.service.js", () => ({ isPlanningCapabilityAllowed: vi.fn(async () => true) }));
vi.mock("../../src/services/attendance-settings.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/attendance-settings.service.js")>();
  return { ...real, getAttendanceSettings: vi.fn(async () => ({ probationEnabled: gate.probationOn, probationMonths: 3, probationReminderDays: 14 })) };
});

vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn(async () => ({ ok: true, status: "SENT" })) }));

const sent = vi.hoisted(() => ({ notices: [] as Array<Record<string, any>> }));
vi.mock("../../src/services/notify.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/notify.service.js")>();
  return { ...real, dispatchNotification: vi.fn(async (n: Record<string, any>) => {
      sent.notices.push(n);
    }) };
});

const reviews = await import("../../src/services/hr-probation/review.service.js");
const summary = await import("../../src/services/hr-probation/review-summary.js");
const reminders = await import("../../src/services/hr-probation/review-reminders.js");
const { todayKeyFor } = await import("../../src/services/attendance-day-status.js");
const { serverTimezone } = await import("../../src/config/env.js");

const ORG = "5b7e1d2f-3c4a-4d5e-9f0a-1b2c3d4e5f60";
const NOW = new Date("2027-04-26T12:00:00Z");
const DAY_MS = 86_400_000;
const STRENGTH = "MARKER-STRENGTH-7731";
const IMPROVE = "MARKER-IMPROVE-4412";

let world: HrChangeWorld;
let client: Record<string, any>;
let logged: string[];

const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);
const TODAY = todayKeyFor(NOW, null, serverTimezone);
/** The server zone's today + n days, as YYYY-MM-DD. */
const plus = (n: number) => new Date(Date.parse(`${TODAY}T00:00:00.000Z`) + n * DAY_MS).toISOString().slice(0, 10);
const day = (key: string) => new Date(`${key}T00:00:00.000Z`);
const later = (days: number) => new Date(NOW.getTime() + days * DAY_MS);
const actor = (id: string, role: string) => ({ id, role, permissions: permissionsOf(role), ip: "10.0.0.7" });
const RAVI = () => actor("ravi", "MANAGER");
const HAL = () => actor("hal", "HR");
const user = (id: string) => world.user.find((u) => u.id === id)!;
const reviewRows = (userId: string) => world.hrProbationReview.filter((r) => r.userId === userId);

/** A person on probation: joined `joinedDaysAgo` days ago, with an explicit end `endsInDays` from today. */
function onProbation(id: string, name: string, joinedDaysAgo: number, endsInDays: number, managerId: string | null) {
  return addHrUser(world, {
    id,
    role: "EMPLOYEE",
    name,
    managerId,
    joinDate: day(plus(-joinedDaysAgo)),
    probationEndDate: day(plus(endsInDays)),
    probationConfirmedAt: null
  });
}

const body = (checkpointDays: number, over: Record<string, unknown> = {}) => ({
  checkpointDays,
  rating: 2,
  recommendation: "EXTEND",
  strengths: STRENGTH,
  improvements: IMPROVE,
  ...over
});
const submit = (who: ReturnType<typeof actor>, userId: string, b: unknown, now: Date = NOW) => run(() => reviews.submitHrProbationReview(who, userId, b, now));
const view = (who: ReturnType<typeof actor>, userId: string, now: Date = NOW) => run(() => reviews.getHrProbationPerson(who, userId, now));
const myList = (who: ReturnType<typeof actor>, now: Date = NOW) => run(() => reviews.listMyProbationReviews(who, now));
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function pendingExtension(subjectUserId: string) {
  world.hrChangeRequest.push({
    id: `req-${subjectUserId}`,
    kind: "PROBATION_EXTEND",
    status: "PENDING",
    subjectUserId,
    makerId: "hal",
    expiresAt: later(10),
    createdAt: NOW
  });
}

beforeEach(() => {
  gate.coreOn = true;
  gate.probationOn = true;
  gate.checkpoints = [30, 60, 90];
  sent.notices = [];
  world = emptyHrWorld();
  seedHrRoles(world);
  // Asha: day 85 of 89. The 30-day review is missed, the 60-day overdue, the final (day 89) open.
  onProbation("asha", "Asha Test", 85, 4, "ravi");
  // Meera: no manager. Her 30-day review is 30 days overdue (not missed); her final (day 65) is open.
  onProbation("meera", "Meera Test", 60, 5, null);
  // Pia: Ravi's other report, ten days in: every review upcoming.
  onProbation("pia", "Pia Test", 10, 80, "ravi");
  // Nina: her manager is deactivated, so HR writes her reviews.
  onProbation("nina", "Nina Test", 60, 5, "gone");
  addHrUser(world, { id: "ravi", role: "MANAGER", name: "Ravi Test" });
  addHrUser(world, { id: "olga", role: "MANAGER", name: "Olga Test" });
  addHrUser(world, { id: "gone", role: "MANAGER", name: "Gone Test", status: "INACTIVE" });
  addHrUser(world, { id: "hal", role: "HR", name: "Hal Test" });
  addHrUser(world, { id: "hana", role: "HR_ADMIN", name: "Hana Test" });
  addHrUser(world, { id: "adam", role: "ADMIN", name: "Adam Test" });
  ({ client } = hrWorldClient(world));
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

describe("listMyProbationReviews (D2, D17; Review Focus 3)", () => {
  it("Ravi Test sees Asha Test's open final review and overdue 60-day review on his list, and not her missed 30-day one (Review Focus 3)", async () => {
    const { items } = await myList(RAVI());
    expect(items).toEqual([
      { subject: { id: "asha", name: "Asha Test", avatarUrl: null }, checkpointDays: 60, dueOn: plus(-25), final: false, state: "overdue", daysToDue: -25, endDate: plus(4) },
      { subject: { id: "asha", name: "Asha Test", avatarUrl: null }, checkpointDays: 89, dueOn: plus(4), final: true, state: "open", daysToDue: 4, endDate: plus(4) }
    ]);
    // Nobody else has reports here; HR is not a manager.
    expect((await myList(HAL())).items).toEqual([]);
    expect((await myList(actor("asha", "EMPLOYEE"))).items).toEqual([]);
  });

  it("one batched review read for every report (no N+1)", async () => {
    const world2 = hrWorldClient(world);
    client = world2.client;
    await myList(RAVI());
    expect(world2.calls.filter((c) => c.startsWith("hrProbationReview.")).length).toBe(1);
  });
});

describe("submitHrProbationReview (D3, D13, D14)", () => {
  it("Ravi submits her final review with EXTEND and improvements: SUBMITTED, reviewerId Ravi, one audit row with ids and checkpointDays only", async () => {
    const result = await submit(RAVI(), "asha", body(89));
    const [row] = reviewRows("asha");
    expect(row).toMatchObject({ checkpointDays: 89, final: true, status: "SUBMITTED", reviewerId: "ravi", rating: 2, recommendation: "EXTEND", strengths: STRENGTH, improvements: IMPROVE });
    expect(row.dueOn).toEqual(day(plus(4)));
    expect(row.submittedAt).toEqual(NOW);
    const audits = world.auditLog.filter((a) => a.action === "hr.probation_review_submitted");
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorId: "ravi", entity: "HrProbationReview", entityId: row.id, ipAddress: "10.0.0.7" });
    expect(audits[0].metadata).toEqual({ reviewId: row.id, subjectUserId: "asha", checkpointDays: 89 });
    // The view he gets back shows it, in full, to him (the current manager).
    const final = result.checkpoints.find((c) => c.checkpointDays === 89)!;
    expect(final.state).toBe("submitted");
    expect(final.review).toMatchObject({ rating: 2, recommendation: "EXTEND", strengths: STRENGTH, improvements: IMPROVE, reviewer: { id: "ravi", name: "Ravi Test", avatarUrl: null } });
    // Off his list now; the 60-day review stays.
    expect((await myList(RAVI())).items.map((i) => i.checkpointDays)).toEqual([60]);
  });

  it("a second submit is 409 HR_PROBATION_REVIEW_EXISTS; a submit racing the worker's PENDING row flips it: one review either way", async () => {
    await submit(RAVI(), "asha", body(89));
    await expect(submit(RAVI(), "asha", body(89, { recommendation: "CONFIRM", rating: 5 }))).rejects.toMatchObject({ statusCode: 409, code: "HR_PROBATION_REVIEW_EXISTS" });
    expect(reviewRows("asha")).toHaveLength(1);
    expect(reviewRows("asha")[0].rating).toBe(2);

    // The worker claimed the 60-day review: the submit flips its PENDING row.
    await run(() => reminders.runHrProbationReviewReminders(NOW));
    expect(reviewRows("asha").find((r) => r.checkpointDays === 60)).toMatchObject({ status: "PENDING" });
    await submit(RAVI(), "asha", body(60, { recommendation: "CONFIRM", rating: 4, improvements: null }));
    expect(reviewRows("asha").filter((r) => r.checkpointDays === 60)).toEqual([
      expect.objectContaining({ status: "SUBMITTED", recommendation: "CONFIRM", rating: 4, reviewerId: "ravi" })
    ]);

    // The race: the worker's claim lands after the submit's conditional update missed and before its insert (P2002). Retried once,
    // the submit flips the claim: still one review, and no 500.
    // (The worker run above claimed Meera's 30-day review too: no manager, so HR was told.)
    const claim = reviewRows("meera").find((r) => r.checkpointDays === 30)!;
    expect(claim.status).toBe("PENDING");
    const realUpdateMany = client.hrProbationReview.updateMany;
    const realFindFirst = client.hrProbationReview.findFirst;
    let missed = false;
    client.hrProbationReview.updateMany = async (args: any) => {
      if (!missed) {
        missed = true;
        return { count: 0 };
      }
      return realUpdateMany(args);
    };
    let hidden = 0;
    client.hrProbationReview.findFirst = async (args: any) => (hidden++ < 2 && args.where?.userId === "meera" ? null : realFindFirst(args));
    await submit(HAL(), "meera", body(30));
    expect(missed).toBe(true);
    expect(reviewRows("meera").filter((r) => r.checkpointDays === 30)).toEqual([expect.objectContaining({ id: claim.id, status: "SUBMITTED", reviewerId: "hal" })]);
  });

  it("the worker's claim committing between the update and the existence check is retried, never a false 'already submitted'; the retry is bounded", async () => {
    await run(() => reminders.runHrProbationReviewReminders(NOW));
    const claim = reviewRows("asha").find((r) => r.checkpointDays === 60)!;
    expect(claim.status).toBe("PENDING");
    // The window: the submit's conditional update runs before the claim commits (it matches nothing), the existence check after
    // it (it sees the PENDING row). Nobody submitted, so the transaction is retried once and the retry flips the claim.
    const realUpdateMany = client.hrProbationReview.updateMany;
    let updates = 0;
    client.hrProbationReview.updateMany = async (args: any) => (updates++ === 0 ? { count: 0 } : realUpdateMany(args));
    await submit(RAVI(), "asha", body(60, { recommendation: "CONFIRM", rating: 4, improvements: null }));
    expect(updates).toBe(2);
    expect(reviewRows("asha").filter((r) => r.checkpointDays === 60)).toEqual([
      expect.objectContaining({ id: claim.id, status: "SUBMITTED", recommendation: "CONFIRM", reviewerId: "ravi" })
    ]);
    expect(world.auditLog.filter((a) => a.action === "hr.probation_review_submitted")).toHaveLength(1);

    // Bounded: a claim that keeps appearing in the window gives up after the one retry with 409 HR_REQUEST_BUSY ("try again"),
    // still not "already submitted", and writes nothing.
    const final = reviewRows("asha").find((r) => r.checkpointDays === 89)!;
    expect(final.status).toBe("PENDING");
    updates = 0;
    client.hrProbationReview.updateMany = async () => (updates++, { count: 0 });
    await expect(submit(RAVI(), "asha", body(89))).rejects.toMatchObject({ statusCode: 409, code: "HR_REQUEST_BUSY" });
    expect(updates).toBe(2);
    expect(reviewRows("asha").find((r) => r.checkpointDays === 89)).toMatchObject({ id: final.id, status: "PENDING" });
    expect(world.auditLog.filter((a) => a.action === "hr.probation_review_submitted")).toHaveLength(1);
  });

  it("EXTEND or TERMINATE without improvements is 422 with the fixed message", async () => {
    for (const recommendation of ["EXTEND", "TERMINATE"]) {
      const error = await submit(RAVI(), "asha", body(89, { recommendation, improvements: "   " })).catch((e: unknown) => e);
      expect(error).toMatchObject({ name: "ZodError" });
      expect((error as { issues: Array<{ message: string; path: unknown[] }> }).issues).toEqual([expect.objectContaining({ message: "Say what needs to improve.", path: ["improvements"] })]);
    }
    expect(reviewRows("asha")).toEqual([]);
  });

  it("Asha herself, a former manager after a manager change, a peer and an ADMIN without hr:* get 404 HR_PERSON_NOT_FOUND on read and submit (Review Focus 2)", async () => {
    // Olga managed Asha; while she did, she could read.
    user("asha").managerId = "olga";
    await expect(view(actor("olga", "MANAGER"), "asha")).resolves.toMatchObject({ subject: { id: "asha" } });
    user("asha").managerId = "ravi";
    const refused = [actor("asha", "EMPLOYEE"), actor("olga", "MANAGER"), actor("pia", "EMPLOYEE"), actor("adam", "ADMIN")];
    for (const who of refused) {
      await expect(view(who, "asha")).rejects.toMatchObject({ statusCode: 404, code: "HR_PERSON_NOT_FOUND", message: "Person not found" });
      await expect(submit(who, "asha", body(89))).rejects.toMatchObject({ statusCode: 404, code: "HR_PERSON_NOT_FOUND" });
    }
    // The same answer as an unknown id, an agent, or a malformed id.
    addHrUser(world, { id: "bot", role: "EMPLOYEE", name: "Bot Test", isAgent: true, managerId: "ravi" });
    for (const id of ["nobody", "bot", "", "x".repeat(300)]) {
      await expect(view(RAVI(), id)).rejects.toMatchObject({ statusCode: 404, code: "HR_PERSON_NOT_FOUND" });
    }
    expect(reviewRows("asha")).toEqual([]);
  });

  it("HR gets 403 HR_PROBATION_REVIEW_FORBIDDEN for Asha (she has a manager) and may write Meera Test's (no active manager)", async () => {
    await expect(view(HAL(), "asha")).resolves.toMatchObject({ can: { submit: false } });
    await expect(submit(HAL(), "asha", body(89))).rejects.toMatchObject({ statusCode: 403, code: "HR_PROBATION_REVIEW_FORBIDDEN", message: "Their manager writes this review." });
    // Meera has no manager: HR writes it, and nobody else (Ravi is not her manager).
    expect((await view(HAL(), "meera")).can.submit).toBe(true);
    await submit(HAL(), "meera", body(65, { recommendation: "CONFIRM", improvements: null }));
    expect(reviewRows("meera")).toEqual([expect.objectContaining({ checkpointDays: 65, final: true, reviewerId: "hal", status: "SUBMITTED" })]);
    await expect(submit(RAVI(), "meera", body(30))).rejects.toMatchObject({ statusCode: 404, code: "HR_PERSON_NOT_FOUND" });
    // Nina's manager is deactivated: no active manager, so HR writes hers too.
    await submit(actor("hana", "HR_ADMIN"), "nina", body(65));
    expect(reviewRows("nina")[0]).toMatchObject({ reviewerId: "hana" });
    // An HR person reviewing their own probation is refused by name.
    user("hal").managerId = null;
    user("hal").joinDate = day(plus(-60));
    user("hal").probationEndDate = day(plus(5));
    await expect(submit(HAL(), "hal", body(65))).rejects.toMatchObject({ statusCode: 403, code: "HR_PROBATION_SELF_REVIEW", message: "You can't review your own probation." });
    // ...and does not read their own reviews (D4: never the subject, in v1).
    await expect(view(HAL(), "hal")).rejects.toMatchObject({ statusCode: 404, code: "HR_PERSON_NOT_FOUND" });
  });

  it("a person recorded as their own manager has no manager: HR writes the review, as the reminder worker reads it (review NIT1)", async () => {
    user("meera").managerId = "meera"; // she is an active human, so before the fix she counted as her own manager
    const v = await view(HAL(), "meera");
    expect(v.manager).toBeNull();
    expect(v.can.submit).toBe(true);
    await submit(HAL(), "meera", body(65, { recommendation: "CONFIRM", improvements: null }));
    expect(reviewRows("meera")).toEqual([expect.objectContaining({ checkpointDays: 65, reviewerId: "hal", status: "SUBMITTED" })]);
    // She is still never her own reviewer, nor a reader of her reviews.
    await expect(submit(actor("meera", "EMPLOYEE"), "meera", body(30))).rejects.toMatchObject({ statusCode: 404, code: "HR_PERSON_NOT_FOUND" });
  });

  it("an upcoming checkpoint, one not in the schedule, or a confirmed person is refused with its code", async () => {
    await expect(submit(RAVI(), "pia", body(30))).rejects.toMatchObject({ statusCode: 422, code: "HR_PROBATION_CHECKPOINT_INVALID", message: "Choose a review from the list." });
    await expect(submit(RAVI(), "asha", body(45))).rejects.toMatchObject({ statusCode: 422, code: "HR_PROBATION_CHECKPOINT_INVALID" });
    // The old default checkpoint (90) is not hers: her final is day 89.
    await expect(submit(RAVI(), "asha", body(90))).rejects.toMatchObject({ statusCode: 422, code: "HR_PROBATION_CHECKPOINT_INVALID" });
    // A missed interim review is still writable late (D3).
    await submit(RAVI(), "asha", body(30, { recommendation: "CONFIRM", improvements: null }));
    expect(reviewRows("asha")[0]).toMatchObject({ checkpointDays: 30, status: "SUBMITTED" });
    user("asha").probationConfirmedAt = NOW;
    await expect(submit(RAVI(), "asha", body(60))).rejects.toMatchObject({ statusCode: 409, code: "PROBATION_ALREADY_CONFIRMED" });
    expect(reviewRows("asha")).toHaveLength(1);
  });

  it("People (HR) core off: submit is 403 HRMS_MODULE_OFF, the manager list is empty, a stored review still reads", async () => {
    await submit(RAVI(), "asha", body(89));
    gate.coreOn = false;
    await expect(submit(RAVI(), "asha", body(60))).rejects.toMatchObject({ statusCode: 403, code: "HRMS_MODULE_OFF" });
    expect((await myList(RAVI())).items).toEqual([]);
    const v = await view(HAL(), "asha");
    expect(v.checkpoints.find((c) => c.checkpointDays === 89)!.review).toMatchObject({ recommendation: "EXTEND" });
    expect(v.can).toEqual({ submit: false, requestExtension: false, confirm: true });
    // Probation off: the same, and confirm goes too.
    gate.coreOn = true;
    gate.probationOn = false;
    await expect(submit(RAVI(), "asha", body(60))).rejects.toMatchObject({ statusCode: 403, code: "PROBATION_OFF" });
    expect((await myList(RAVI())).items).toEqual([]);
    expect((await view(HAL(), "asha")).can).toEqual({ submit: false, requestExtension: false, confirm: false });
  });
});

describe("the person view (D2-D4, D17)", () => {
  it("the person view lists the old final with its EXTEND after an extension moved the final review", async () => {
    await submit(RAVI(), "asha", body(89));
    user("asha").probationEndDate = day(plus(60)); // the extension: the end is now day 145
    const v = await view(HAL(), "asha");
    expect(v.endDate).toBe(plus(60));
    expect(v.checkpoints.map((c) => [c.checkpointDays, c.final, c.state, c.review?.recommendation ?? null])).toEqual([
      [30, false, "missed", null],
      [60, false, "overdue", null],
      [89, true, "submitted", "EXTEND"],
      [145, true, "upcoming", null]
    ]);
    expect(v.checkpoints.map((c) => c.daysToDue)).toEqual([-55, -25, 4, 60]);
  });

  it("can.requestExtension and can.confirm are false while an extension waits; can.submit follows D3", async () => {
    expect((await view(HAL(), "asha")).can).toEqual({ submit: false, requestExtension: true, confirm: true });
    expect((await view(RAVI(), "asha")).can).toEqual({ submit: true, requestExtension: false, confirm: false });
    // ADMIN without hr:* manages probation (confirm) but cannot read reviews: 404 above. SUPER_ADMIN reads and confirms.
    addHrUser(world, { id: "sam", role: "SUPER_ADMIN", name: "Sam Test" });
    expect((await view(actor("sam", "SUPER_ADMIN"), "asha")).can).toEqual({ submit: false, requestExtension: true, confirm: true });
    // The engine stores the canonical id; the view matches it whatever its case.
    pendingExtension("ASHA");
    const waiting = await view(HAL(), "asha");
    expect(waiting.pendingExtension).toBe(true);
    expect(waiting.can).toEqual({ submit: false, requestExtension: false, confirm: false });
    // Every writable checkpoint submitted: nothing left to write.
    for (const n of [30, 60, 89]) await submit(RAVI(), "asha", body(n));
    expect((await view(RAVI(), "asha")).can.submit).toBe(false);
  });

  it("checkpoints [30, 60, 90, 180]: the old final on day 90, submitted with EXTEND, answers for the day-90 interim after the extension; nothing gets stuck", async () => {
    gate.checkpoints = [30, 60, 90, 180];
    // Joined 95 days ago, end on day 90 (5 days ago): the day-90 interim merges into the final, which is day 90.
    onProbation("omar", "Omar Test", 95, -5, "ravi");
    await submit(RAVI(), "omar", body(90));
    // The extension: the end moves to day 200; day 90 is now an interim with the same key as the old final row.
    user("omar").probationEndDate = day(plus(105));
    const v = await view(HAL(), "omar");
    expect(v.checkpoints.map((c) => [c.checkpointDays, c.final, c.state])).toEqual([
      [30, false, "missed"],
      [60, false, "missed"],
      [90, false, "submitted"],
      [200, true, "upcoming"]
    ]);
    expect(v.checkpoints[2].review).toMatchObject({ final: true, recommendation: "EXTEND" });
    // Not on the card, not reminded, and a second submit is the same 409 the view implies.
    expect((await myList(RAVI())).items.filter((i) => i.subject.id === "omar")).toEqual([]);
    await run(() => reminders.runHrProbationReviewReminders(NOW));
    expect(reviewRows("omar")).toHaveLength(1);
    await expect(submit(RAVI(), "omar", body(90))).rejects.toMatchObject({ code: "HR_PROBATION_REVIEW_EXISTS" });
  });

  it("an end shortened onto a submitted interim review: that review answers for the final one, which shows submitted, not overdue", async () => {
    // Joined 35 days ago, end in 55 days: the 30-day review (5 days overdue), the 60-day one, and the final on day 90.
    onProbation("omar", "Omar Test", 35, 55, "ravi");
    await submit(RAVI(), "omar", body(30, { recommendation: "CONFIRM", improvements: null }));
    // The end is brought forward to day 30: the final review's key is the 30-day review's.
    user("omar").probationEndDate = day(plus(-5));
    const v = await view(HAL(), "omar");
    expect(v.checkpoints.map((c) => [c.checkpointDays, c.final, c.state])).toEqual([[30, true, "submitted"]]);
    expect(v.checkpoints[0].review).toMatchObject({ final: false, recommendation: "CONFIRM" });
    expect(v.can.submit).toBe(false);
    // Off the card, never reminded, and a submit is the same 409 the view implies: nothing is stuck overdue.
    expect((await myList(RAVI())).items.filter((i) => i.subject.id === "omar")).toEqual([]);
    await run(() => reminders.runHrProbationReviewReminders(NOW));
    expect(reviewRows("omar").map((r) => [r.checkpointDays, r.status])).toEqual([[30, "SUBMITTED"]]);
    await expect(submit(RAVI(), "omar", body(30))).rejects.toMatchObject({ code: "HR_PROBATION_REVIEW_EXISTS" });
  });

  it("a PENDING claim of an old final is ignored after an extension; the new final is claimed and submitted normally", async () => {
    await run(() => reminders.runHrProbationReviewReminders(NOW));
    expect(reviewRows("asha").map((r) => r.checkpointDays).sort()).toEqual([60, 89]);
    user("asha").probationEndDate = day(plus(3)); // shortened by a day: the final is now day 88
    const v = await view(HAL(), "asha");
    expect(v.checkpoints.map((c) => c.checkpointDays)).toEqual([30, 60, 88]);
    await run(() => reminders.runHrProbationReviewReminders(NOW));
    expect(reviewRows("asha").map((r) => r.checkpointDays).sort()).toEqual([60, 88, 89]);
    await submit(RAVI(), "asha", body(88));
    expect(reviewRows("asha").find((r) => r.checkpointDays === 88)).toMatchObject({ status: "SUBMITTED", final: true });
    expect(reviewRows("asha").find((r) => r.checkpointDays === 89)).toMatchObject({ status: "PENDING" });
    expect((await view(HAL(), "asha")).checkpoints.map((c) => c.checkpointDays)).toEqual([30, 60, 88]);
  });

  it("a flipped PENDING row takes its dueOn and final from the current schedule (the join date moved since the claim)", async () => {
    await run(() => reminders.runHrProbationReviewReminders(NOW));
    user("asha").joinDate = day(plus(-84)); // the 60-day review is now due a day later
    await submit(RAVI(), "asha", body(60));
    expect(reviewRows("asha").find((r) => r.checkpointDays === 60)).toMatchObject({ status: "SUBMITTED", dueOn: day(plus(-24)), final: false });
  });
});

describe("notices and HR free text (D4, D11, D14; Review Focus 4)", () => {
  it("the HR 'submitted' notice names the reviewer, the person and the checkpoint, never the rating, recommendation or text, and skips the reviewer and the subject", async () => {
    await submit(RAVI(), "asha", body(89));
    await flush();
    expect(sent.notices.map((n) => n.userId).sort()).toEqual(["hal", "hana"]);
    for (const n of sent.notices) {
      expect(n).toMatchObject({
        category: "hr.probation_reminder",
        title: "Ravi Test submitted Asha Test's final review",
        body: "Open Probation to decide what happens next.",
        link: "/app/attendance/org?view=probation",
        email: { templateKey: "hr.probation" }
      });
    }
    // HR writes Meera's: the reviewer (Hal) is not told.
    sent.notices = [];
    await submit(HAL(), "meera", body(30, { recommendation: "TERMINATE" }));
    await flush();
    expect(sent.notices.map((n) => n.userId)).toEqual(["hana"]);
    expect(sent.notices[0].title).toBe("Hal Test submitted Meera Test's 30-day review");
    const text = JSON.stringify(sent.notices);
    for (const forbidden of ["TERMINATE", "EXTEND", "rating", "End their employment", STRENGTH, IMPROVE]) expect(text).not.toContain(forbidden);
  });

  it("hrProbationListExtras counts submitted, open and overdue per person, gives the latest recommendation, and omits reviews without hr:view", async () => {
    await submit(RAVI(), "asha", body(60, { recommendation: "CONFIRM", rating: 4, improvements: null }), NOW);
    await submit(RAVI(), "asha", body(89, { rating: 2 }), later(0.01));
    pendingExtension("ASHA");
    const people = [
      { userId: "asha", joinDate: plus(-85), endDate: plus(4), confirmed: false, settled: false },
      { userId: "meera", joinDate: plus(-60), endDate: plus(5), confirmed: false, settled: false },
      { userId: "pia", joinDate: null, endDate: null, confirmed: false, settled: false }
    ];
    const world2 = hrWorldClient(world);
    client = world2.client;
    const findMany = vi.spyOn(client.hrProbationReview, "findMany");
    const hr = await run(() => summary.hrProbationListExtras(HAL(), people, TODAY));
    expect(hr.get("asha")).toEqual({ pendingExtension: true, reviews: { submitted: 2, open: 0, overdue: 0, latest: { recommendation: "EXTEND", rating: 2, final: true } } });
    expect(hr.get("meera")).toEqual({ pendingExtension: false, reviews: { submitted: 0, open: 1, overdue: 1, latest: null } });
    expect(hr.get("pia")).toEqual({ pendingExtension: false, reviews: { submitted: 0, open: 0, overdue: 0, latest: null } });
    expect(findMany).toHaveBeenCalledTimes(1);
    const select = (findMany.mock.calls[0][0] as { select: Record<string, unknown> }).select;
    expect(select).not.toHaveProperty("strengths");
    expect(select).not.toHaveProperty("improvements");
    // Without hr:view (an ADMIN, or a manager): no reviews, no review read; the pending flag still comes.
    findMany.mockClear();
    const admin = await run(() => summary.hrProbationListExtras(actor("adam", "ADMIN"), people, TODAY));
    expect(admin.get("asha")).toEqual({ pendingExtension: true, reviews: null });
    expect(findMany).not.toHaveBeenCalled();
    expect(await run(() => summary.hrProbationListExtras(HAL(), [], TODAY))).toEqual(new Map());
  });

  it("an hr:view caller on probation gets no reviews and no pending flag on their own row (D4, final review B1), and full extras on others", async () => {
    // Hal (HR, hr:view) is on probation himself, reporting to Ravi, with a submitted review and a pending extension.
    Object.assign(user("hal"), { joinDate: day(plus(-85)), probationEndDate: day(plus(4)), probationConfirmedAt: null, managerId: "ravi" });
    await submit(RAVI(), "hal", body(60, { recommendation: "TERMINATE", rating: 1 }));
    await submit(RAVI(), "asha", body(60, { recommendation: "CONFIRM", rating: 4 }));
    pendingExtension("hal");
    pendingExtension("asha");
    const people = [
      // A re-cased id is still the caller.
      { userId: "HAL", joinDate: plus(-85), endDate: plus(4), confirmed: false, settled: false },
      { userId: "asha", joinDate: plus(-85), endDate: plus(4), confirmed: false, settled: false }
    ];
    ({ client } = hrWorldClient(world));
    const extras = await run(() => summary.hrProbationListExtras(HAL(), people, TODAY));
    expect(extras.get("HAL")).toEqual({ pendingExtension: false, reviews: null });
    expect(extras.get("asha")).toEqual({ pendingExtension: true, reviews: { submitted: 1, open: 1, overdue: 0, latest: { recommendation: "CONFIRM", rating: 4, final: false } } });
    // Someone else with hr:view sees Hal's row in full.
    const hana = await run(() => summary.hrProbationListExtras(actor("hana", "HR_ADMIN"), people, TODAY));
    expect(hana.get("HAL")).toMatchObject({ pendingExtension: true, reviews: { submitted: 1, latest: { recommendation: "TERMINATE", rating: 1 } } });
  });

  it("no error message, audit row, notice or log line contains the strengths or improvements text", async () => {
    await submit(RAVI(), "asha", body(89));
    const errors: unknown[] = [];
    errors.push(await submit(RAVI(), "asha", body(89)).catch((e: unknown) => e));
    errors.push(await submit(HAL(), "asha", body(89)).catch((e: unknown) => e));
    errors.push(await submit(RAVI(), "pia", body(30)).catch((e: unknown) => e));
    errors.push(await submit(actor("pia", "EMPLOYEE"), "asha", body(60)).catch((e: unknown) => e));
    errors.push(await submit(RAVI(), "asha", body(60, { strengths: `${STRENGTH}${"x".repeat(2001)}` })).catch((e: unknown) => e));
    await submit(HAL(), "meera", body(65));
    await run(() => reminders.runHrProbationReviewReminders(NOW));
    await flush();
    expect(errors.every((e) => e instanceof Error)).toBe(true);
    const everything = JSON.stringify({
      errors: errors.map((e) => ({ message: (e as Error).message, issues: (e as { issues?: Array<{ message: string }> }).issues?.map((i) => i.message) })),
      audit: world.auditLog,
      notices: sent.notices,
      notifications: world.notification,
      logged
    });
    expect(everything).not.toContain(STRENGTH);
    expect(everything).not.toContain(IMPROVE);
  });
});

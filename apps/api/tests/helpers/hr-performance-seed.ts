/**
 * One person's performance records for the tests of the export and the erase: a published review, a submitted one that is not
 * published, both kinds of feedback, and a finished improvement plan. Invented texts; `hidden` marks what the person may never read.
 */
import { HR_PERF_DEFAULT_SETTINGS } from "@timesheet/shared";
import type { HrChangeWorld } from "./hr-change-world.js";

const at = (d: string) => new Date(`${d}T00:00:00.000Z`);
const step = (startsOn: string, dueOn: string) => ({ startsOn, dueOn });

export interface PerformanceSeed {
  subject: string;
  reviewer: string;
  colleague: string;
  hr: string;
  hidden: string;
}

export function seedPerformance(world: HrChangeWorld, { subject, reviewer, colleague, hr, hidden }: PerformanceSeed): void {
  const phases = { GOALS: step("2026-07-01", "2026-07-15"), SELF: step("2026-10-01", "2026-10-10"), PEER: step("2026-09-01", "2026-09-20"), REVIEW: step("2026-10-01", "2026-10-20"), CALIBRATION: null };
  const [five] = HR_PERF_DEFAULT_SETTINGS.scales;
  const cycle = (id: string, name: string, anonymous: boolean) =>
    world.hrPerfCycle.push({
      id,
      name,
      status: "OPEN",
      version: 1,
      periodStart: "2026-07-01",
      periodEnd: "2026-12-31",
      publishOn: "2026-10-25",
      config: { goalsWeight: 70, competenciesWeight: 0, phases, peer: { anonymous, minimum: 3, sharedWithPerson: true } },
      scale: five,
      competencies: [],
      calibrationLog: null,
      createdById: hr,
      openedAt: at("2026-07-01"),
      closedAt: null,
      createdAt: at("2026-07-01")
    });
  cycle("cyc-1", "H2 2026", false);
  cycle("cyc-2", "Anonymous half", true);
  const goals = [{ id: "g1", title: "Ship the export", description: "", category: "Delivery", weight: 100, measure: "Live in October", dueOn: "2026-10-01", link: null }];
  const score = { goals: 4, competencies: null, overall: 4, rating: 4, complete: true };

  const entry = (id: string, cycleId: string, userId: string, state: string, extra: object = {}) => {
    world.hrPerfEntry.push({ id, cycleId, userId, reviewerId: reviewer, reviewerNamed: false, state, version: 1, departmentId: null, departmentName: null, gradeId: null, goalsLeftOut: false, finalRating: null, lockedAt: null, publishedAt: null, acknowledgedAt: null, acknowledgementComment: null, hrNotes: null, managerToldId: null, erasedAt: null, ...extra });
    world.hrPerfSheet.push({ entryId: id, status: "APPROVED", version: 2, goals, sentGoals: goals, savedAt: at("2026-07-02"), submittedAt: at("2026-07-03"), decidedAt: at("2026-07-04"), decidedById: reviewer, note: null });
    const review = (kind: string, content: object) =>
      world.hrPerfReview.push({ id: `${id}-${kind}`, entryId: id, kind, status: "SUBMITTED", version: 2, content, score: kind === "SELF" ? null : score, workFacts: kind === "SELF" ? null : { ticketsClosed: 41, onTimeRate: 93, approvedHours: 1012 }, byId: kind === "SELF" ? userId : reviewer, savedAt: at("2026-10-05"), submittedAt: at("2026-10-06"), returnedNote: null });
    review("SELF", { goals: [{ goalId: "g1", rating: 4, comment: "I shipped it" }], competencies: [], highlights: "The export", support: "" });
    review("MANAGER", { goals: [{ goalId: "g1", rating: 4, comment: state === "ACTIVE" ? `${hidden} not published` : "It works well" }], competencies: [], strengths: "Clear", improvements: "Earlier", development: "", promotion: { suggested: true, note: `${hidden} promotion` } });
  };
  entry("ent-1", "cyc-1", subject, "ACKNOWLEDGED", { finalRating: 5, publishedAt: at("2026-10-26"), acknowledgedAt: at("2026-10-27"), acknowledgementComment: "Read, thanks", hrNotes: [{ what: "REOPENED_REVIEW", reason: `${hidden} HR reason`, at: "2026-10-07T00:00:00.000Z", byId: hr }] });
  entry("ent-2", "cyc-2", subject, "ACTIVE", { finalRating: 2 });
  entry("ent-3", "cyc-1", colleague, "ACTIVE");
  entry("ent-4", "cyc-2", colleague, "ACTIVE");
  world.hrPerfRatingChange.push({ id: "chg-1", entryId: "ent-1", byId: hr, fromRating: 4, toRating: 5, reason: `${hidden} calibration`, createdAt: at("2026-10-20") });
  world.hrPerfGoalChange.push({ id: "gc-1", entryId: "ent-1", status: "APPROVED", reason: "A later date", beforeGoals: goals, afterGoals: goals, requestedAt: at("2026-08-01"), decidedAt: at("2026-08-02"), decidedById: reviewer, note: null });
  world.hrPerfCheckIn.push({ id: "ci-1", entryId: "ent-1", goalId: "g1", byId: subject, progress: 60, status: "ON_TRACK", comment: "Half way", createdAt: at("2026-08-15") });

  const peer = (id: string, entryId: string, cycleId: string, authorId: string, strengths: string) => world.hrPerfPeerRequest.push({ id, entryId, cycleId, authorId, status: "SUBMITTED", version: 1, strengths, improvements: "Nothing" });
  peer("peer-1", "ent-1", "cyc-1", colleague, "Explains well");
  peer("peer-2", "ent-3", "cyc-1", subject, "Named words about a colleague");
  peer("peer-3", "ent-4", "cyc-2", subject, "Anonymous words about a colleague");

  world.hrImprovementPlan.push({
    id: "plan-1",
    userId: subject,
    managerId: reviewer,
    status: "CLOSED",
    version: 3,
    startsOn: "2026-05-01",
    endsOn: "2026-06-30",
    reviewDates: ["2026-05-15"],
    reason: "Late deliveries",
    targets: [{ id: "t1", text: "Two releases", dueOn: "2026-06-15" }],
    support: "Weekly talks",
    createdById: hr,
    startedById: hr,
    startedAt: at("2026-05-01"),
    readAt: at("2026-05-02"),
    extensions: null,
    outcome: "MET",
    outcomeNote: "Done",
    closedById: hr,
    closedAt: at("2026-06-30"),
    erasedAt: null,
    createdAt: at("2026-04-28")
  });
  world.hrImprovementPlan.push({ ...world.hrImprovementPlan[0], id: "plan-2", status: "DRAFT", reason: `${hidden} draft plan`, outcome: null, closedAt: null, startsOn: "2027-01-01", endsOn: "2027-03-01" });
  world.hrImprovementPlanNote.push({ id: "pn-1", planId: "plan-1", reviewDate: "2026-05-15", byId: reviewer, progress: "ON_TRACK", note: "Good start", createdAt: at("2026-05-15") });
}

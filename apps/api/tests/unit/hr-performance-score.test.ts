/** Programme phase 6 D11, D12, D18: the one calculation of a score, what must be filled in, and the spread that hides small groups. */
import { describe, expect, it } from "vitest";
import { hrPerfCompetenciesFor, hrPerfGoalProblems, hrPerfReviewProblems, hrPerfScore, hrPerfSpread, type HrPerfGoal, type HrPerfReviewContent, type HrPerfScoreInput } from "@timesheet/shared";

const score = (input: Partial<HrPerfScoreInput>) => hrPerfScore({ goalsWeight: 70, competenciesWeight: 30, goals: [], competencies: [], ...input });
const goals = (...pairs: Array<[weight: number, rating: number | null]>) => pairs.map(([weight, rating]) => ({ weight, rating }));
const skills = (...all: Array<number | null>) => all.map((rating) => ({ rating }));

describe("the score", () => {
  it("is the mockup's: 3.95 for goals, 3.67 for competencies, 3.87 together, a 4", () => {
    expect(score({ goals: goals([30, 4], [25, 4], [20, 3], [15, 5], [10, 4]), competencies: skills(4, 3, 4) })).toEqual({ goals: 3.95, competencies: 3.67, overall: 3.87, rating: 4, complete: true });
  });

  it("a half goes up, from the score as shown", () => {
    expect(score({ goals: goals([50, 3], [50, 4]) })).toMatchObject({ overall: 3.5, rating: 4 });
    // 3.495 shows as 3.50, and nobody sees 3.50 beside a 3.
    expect(score({ goals: goals([505, 3], [495, 4]) })).toMatchObject({ overall: 3.5, rating: 4 });
    expect(score({ goals: goals([51, 3], [49, 4]) })).toMatchObject({ overall: 3.49, rating: 3 });
  });

  it("a part with nothing to rate gives its weight to the other", () => {
    expect(score({ competencies: skills(2, 3) })).toMatchObject({ goals: null, overall: 2.5, rating: 3 });
    expect(score({ goals: goals([100, 5]) })).toMatchObject({ competencies: null, overall: 5, rating: 5 });
    expect(score({})).toEqual({ goals: null, competencies: null, overall: null, rating: null, complete: false });
  });

  it("is not complete until everything that counts is rated", () => {
    expect(score({ goals: goals([60, 4], [40, null]), competencies: skills(3) }).complete).toBe(false);
    expect(score({ goals: goals([100, 4]), competencies: skills(3, null) }).complete).toBe(false);
    expect(score({ goalsWeight: 100, competenciesWeight: 0, goals: goals([100, 4]), competencies: skills(null) }).complete).toBe(true);
  });

  it("work facts and peer feedback are no input of it", () => {
    const input = { goals: goals([100, 3]), competencies: skills(3) };
    expect(score({ ...input, workFacts: { ticketsClosed: 900, onTimeRate: 100, approvedHours: 2000 }, peers: [5, 5] } as never)).toEqual(score(input));
  });
});

const GOAL: HrPerfGoal = { id: "g1", title: "Ship", description: "", category: "Delivery", weight: 100, measure: "Live by 31 March", dueOn: "2027-03-31", link: null };
const PERIOD = { start: "2027-01-01", end: "2027-06-30" };

describe("what is missing", () => {
  it("a goal sheet needs names, measures, dates in the period and 100%", () => {
    expect(hrPerfGoalProblems([GOAL], PERIOD)).toEqual([]);
    expect(hrPerfGoalProblems([], PERIOD).map((p) => p.path)).toEqual(["goals"]);
    expect(hrPerfGoalProblems([{ ...GOAL, title: " ", measure: "", weight: 0, dueOn: "2027-07-01" }], PERIOD).map((p) => p.path)).toEqual(["goals.g1.title", "goals.g1.measure", "goals.g1.weight", "goals.g1.dueOn", "goals"]);
    expect(hrPerfGoalProblems([{ ...GOAL, weight: 90 }], PERIOD)[0].message).toContain("90%");
  });

  it("a review needs every rating with its reason, strengths and what to improve", () => {
    const content: HrPerfReviewContent = { goals: [], competencies: [], strengths: "", improvements: "", development: "", promotion: { suggested: false, note: "" } };
    const items = { goals: [{ id: "g1", title: "Ship" }], competencies: [{ id: "c1", name: "Teamwork" }] };
    expect(hrPerfReviewProblems(content, items).map((p) => p.path)).toEqual(["goals.g1.rating", "goals.g1.comment", "competencies.c1", "strengths", "improvements"]);
    expect(hrPerfReviewProblems({ ...content, goals: [{ goalId: "g1", rating: 3, comment: "Done" }], competencies: [{ competencyId: "c1", rating: 4 }], strengths: "a", improvements: "b" }, items)).toEqual([]);
  });

  it("a person gets the competencies for everyone and those of their grade", () => {
    const of = (id: string, gradeIds: string[]) => ({ id, name: id, description: "", gradeIds }) as never;
    const all = [of("all", []), of("lead", ["g-5"])];
    expect(hrPerfCompetenciesFor(all, "g-5").map((c) => c.id)).toEqual(["all", "lead"]);
    expect(hrPerfCompetenciesFor(all, null).map((c) => c.id)).toEqual(["all"]);
  });
});

describe("the spread", () => {
  const levels = ["1", "2", "3"];
  it("shows groups of five or more, and pools the small ones when they are enough together", () => {
    const spread = hrPerfSpread(levels, [{ name: "Big", counts: [1, 3, 2] }, { name: "A", counts: [0, 3, 0] }, { name: "B", counts: [1, 1, 0] }]);
    expect(spread).toEqual({ levels, groups: [{ name: "Big", counts: [1, 3, 2] }], others: [1, 4, 0], hidden: 0, total: [2, 7, 2] });
  });
  it("hides the total when the difference would name a hidden group", () => {
    expect(hrPerfSpread(levels, [{ name: "Big", counts: [1, 3, 2] }, { name: "A", counts: [0, 1, 0] }])).toMatchObject({ others: null, hidden: 1, total: null });
    expect(hrPerfSpread(levels, [{ name: "A", counts: [2, 2, 0] }])).toMatchObject({ groups: [], others: null, hidden: 4, total: null });
  });
});

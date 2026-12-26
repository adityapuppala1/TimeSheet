/** Programme phase 6 D7 to D19: which step is open, what blocks it, who may act, what counts as ready or late, anonymity and reminder days. */
import { describe, expect, it } from "vitest";
import { assertPerfMay, type PerfNeed } from "../../src/services/hr-performance/entry-access.js";
import { perfRowCan } from "../../src/services/hr-performance/lists.js";
import { peersShown, peerSummary, type StoredPeer } from "../../src/services/hr-performance/peers.service.js";
import * as rules from "../../src/services/hr-performance/rules.js";
import type { PerfFacts } from "../../src/services/hr-performance/rules.js";
import type { PerfRelation } from "../../src/services/hr-performance/visibility.js";
import type { AppError } from "../../src/middleware/error.js";

const step = (startsOn: string, dueOn: string) => ({ startsOn, dueOn });
const PHASES = { GOALS: step("2027-01-01", "2027-01-15"), PEER: step("2027-06-01", "2027-06-20"), SELF: step("2027-06-01", "2027-06-20"), REVIEW: step("2027-06-10", "2027-07-10"), CALIBRATION: step("2027-07-11", "2027-07-20") };
/** In June, goals approved, nothing written yet. */
const FACTS: PerfFacts = { today: "2027-06-12", cycleStatus: "OPEN", phases: PHASES, state: "ACTIVE", personActive: true, erased: false, goalsLeftOut: false, locked: false, sheet: "APPROVED", selfDone: false, reviewDone: false, changeWaiting: false };
const f = (change: Partial<PerfFacts> = {}): PerfFacts => ({ ...FACTS, ...change });
const code = (block: AppError | null) => block?.code ?? null;
const PEER_RULES = { anonymous: true, minimum: 3, sharedWithPerson: true };

describe("steps", () => {
  it("open on their start day, and a due date locks nobody out", () => {
    const sheet = { sheet: "DRAFT" } as const;
    expect(code(rules.goalsBlock(f({ ...sheet, today: "2026-12-31" })))).toBe("HR_PERF_NOT_STARTED");
    expect(code(rules.goalsBlock(f({ ...sheet, today: "2027-01-01" })))).toBeNull();
    expect(code(rules.goalsBlock(f({ ...sheet, today: "2027-12-31" })))).toBeNull();
    expect(code(rules.selfBlock(f({ today: "2027-05-31" })))).toBe("HR_PERF_NOT_STARTED");
    expect(code(rules.selfBlock(f({ today: "2027-08-01" })))).toBeNull();
  });

  const WRITES = { goalsBlock: rules.goalsBlock, withdrawGoalsBlock: rules.withdrawGoalsBlock, changeBlock: rules.changeBlock, checkInBlock: rules.checkInBlock, selfBlock: rules.selfBlock, reviewBlock: rules.reviewBlock };
  it.each(Object.entries(WRITES))("%s: nothing is written in a closed cycle, or for somebody finished or left out", (_name, block) => {
    for (const change of [{ cycleStatus: "CLOSED" }, { cycleStatus: "DRAFT" }, { state: "PUBLISHED" }, { state: "ACKNOWLEDGED" }, { state: "LEFT_OUT" }, { state: "NOT_FINISHED" }, { erased: true }] as Array<Partial<PerfFacts>>) {
      expect(code(block(f(change))), JSON.stringify(change)).toBe("HR_PERF_STATE");
    }
  });

  it("goals: once sent they are fixed, and a change needs approved goals, no other change and no review yet", () => {
    expect(code(rules.goalsBlock(f({ sheet: "SUBMITTED" })))).toBe("HR_PERF_STATE");
    expect(code(rules.goalsBlock(f({ sheet: "RETURNED" })))).toBeNull();
    expect(code(rules.goalsBlock(f({ sheet: "DRAFT", goalsLeftOut: true })))).toBe("HR_PERF_STATE");
    expect(code(rules.changeBlock(f()))).toBeNull();
    expect(code(rules.changeBlock(f({ sheet: "SUBMITTED" })))).toBe("HR_PERF_GOALS_NOT_APPROVED");
    expect(code(rules.changeBlock(f({ changeWaiting: true })))).toBe("HR_PERF_CHANGE_WAITING");
    for (const done of ["selfDone", "reviewDone"]) expect(code(rules.changeBlock(f({ [done]: true })))).toBe("HR_PERF_STATE");
  });

  it("check-ins run until the manager review is submitted", () => {
    expect(code(rules.checkInBlock(f({ selfDone: true })))).toBeNull();
    expect(code(rules.checkInBlock(f({ reviewDone: true })))).toBe("HR_PERF_STATE");
  });

  it("the manager review needs approved goals, and the self review or its due date", () => {
    expect(code(rules.reviewBlock(f({ sheet: "SUBMITTED" })))).toBe("HR_PERF_GOALS_NOT_APPROVED");
    expect(code(rules.reviewBlock(f({ sheet: "DRAFT", goalsLeftOut: true, selfDone: true })))).toBeNull();
    expect(code(rules.reviewBlock(f()))).toBe("HR_PERF_SELF_WAITING");
    expect(code(rules.reviewBlock(f({ today: "2027-06-20" })))).toBe("HR_PERF_SELF_WAITING");
    expect(code(rules.reviewBlock(f({ today: "2027-06-21" })))).toBeNull();
    expect(code(rules.reviewBlock(f({ phases: { ...PHASES, SELF: null } })))).toBeNull();
  });

  it("ratings are not submitted while a change of the goals waits", () => {
    expect(code(rules.goalsSettledBlock(f({ changeWaiting: true })))).toBe("HR_PERF_CHANGE_WAITING");
    expect(code(rules.goalsSettledBlock(f({ goalsLeftOut: true, changeWaiting: true })))).toBeNull();
  });

  it("reopening goes backwards, one part at a time, and never under a locked rating", () => {
    expect(rules.reopenParts(f({ selfDone: true, reviewDone: true }))).toEqual(["REVIEW"]);
    expect(rules.reopenParts(f({ selfDone: true, reviewDone: true, locked: true }))).toEqual([]);
    expect(rules.reopenParts(f({ selfDone: true }))).toEqual(["SELF"]);
    expect(rules.reopenParts(f())).toEqual(["GOALS"]);
    expect(rules.reopenParts(f({ state: "PUBLISHED" }))).toEqual([]);
  });
});

describe("ready, missing and late", () => {
  const done = f({ selfDone: true, reviewDone: true });
  it("ready is submitted, locked when the cycle calibrates, and still employed", () => {
    expect([rules.isReady(done), rules.isMissing(done)]).toEqual([false, true]);
    expect(rules.isReady({ ...done, locked: true })).toBe(true);
    expect(rules.isReady({ ...done, phases: { ...PHASES, CALIBRATION: null } })).toBe(true);
    // Nobody but the person could calibrate them.
    expect(rules.isReady(done, true)).toBe(true);
    const left = { ...done, locked: true, personActive: false };
    expect([rules.isReady(left), rules.isMissing(left)]).toEqual([false, false]);
  });

  it("late steps, never for a leaver or somebody left out", () => {
    const late = f({ today: "2027-08-01", sheet: "DRAFT" });
    expect(rules.overdueSteps(late)).toEqual(["GOALS", "SELF", "REVIEW"]);
    expect(rules.overdueSteps({ ...late, goalsLeftOut: true, selfDone: true })).toEqual(["REVIEW"]);
    for (const change of [{ personActive: false }, { state: "LEFT_OUT" }, { cycleStatus: "CLOSED" }] as Array<Partial<PerfFacts>>) expect(rules.overdueSteps({ ...late, ...change })).toEqual([]);
  });

  it("a row of the list: hand-over for hr:config, nothing on one's own", () => {
    const on = (keys: string[], change: Partial<PerfFacts> = {}, own = false) => perfRowCan({ id: "hr", permissions: keys } as never, { entry: { userId: own ? "hr" : "ana" }, facts: f(change) } as never).handOver;
    const all = ["hr:view", "hr:manage", "hr:config"];
    expect([on(all), on(["hr:view", "hr:manage"]), on(all, {}, true), on(all, { state: "PUBLISHED" }), on(all, { erased: true })]).toEqual([true, false, false, false, false]);
  });

  it("what the person has to do next", () => {
    expect(rules.nextStep(f({ sheet: "RETURNED" }))?.step).toBe("GOALS");
    expect(rules.nextStep(f())?.step).toBe("SELF");
    expect(rules.nextStep(f({ selfDone: true }))).toBeNull();
  });
});

describe("who may act", () => {
  const no: PerfRelation = { self: false, reviewer: false, config: false, view: false };
  const outcome = (relation: Partial<PerfRelation>, need: PerfNeed) => {
    try {
      assertPerfMay({ ...no, ...relation }, need);
      return "ok";
    } catch (error) {
      const { statusCode, code: why } = error as AppError;
      return `${statusCode} ${why ?? ""}`.trim();
    }
  };
  const row = (relation: Partial<PerfRelation>) => (["PERSON", "REVIEWER", "PERSON_OR_REVIEWER", "REVIEWER_OR_HR", "HR"] as const).map((need) => outcome(relation, need));

  it("somebody unrelated gets the 404 of an unknown id for every action", () => {
    expect(new Set(row({}))).toEqual(new Set(["404 HR_PERF_ENTRY_NOT_FOUND"]));
  });
  it("the person, the reviewer, hr:config and hr:view each have their own actions", () => {
    expect(row({ self: true })).toEqual(["ok", "403", "ok", "403", "403"]);
    expect(row({ reviewer: true })).toEqual(["403", "ok", "ok", "ok", "403"]);
    expect(row({ config: true, view: true })).toEqual(["403", "403", "403", "ok", "ok"]);
    expect(new Set(row({ view: true }))).toEqual(new Set(["403"]));
  });
  it("on their own entry HR is the person, and is told that somebody else has to do the rest", () => {
    expect(row({ self: true, config: true, view: true })).toEqual(["ok", "403", "ok", "403 HR_PERF_OWN", "403 HR_PERF_OWN"]);
    // Named as their own reviewer in the data by mistake: still not theirs.
    expect(outcome({ self: true, reviewer: true }, "REVIEWER")).toBe("403");
  });
});

describe("peer feedback", () => {
  const peer = (id: string, status = "SUBMITTED"): StoredPeer => ({ id, authorId: `author-${id}`, status, strengths: `s-${id}`, improvements: `i-${id}` });
  const personOf = (id: string) => ({ id, name: `Name of ${id}`, designation: null, department: null, avatarUrl: null, active: true }) as never;
  const rows = [peer("a"), peer("b"), peer("c"), peer("d", "OPEN"), peer("e", "DECLINED")];

  it("anonymous: closed on the due date, for asking and for answering", () => {
    expect(code(rules.peersBlock(f({ today: "2027-06-20" }), PEER_RULES))).toBeNull();
    expect(code(rules.peersBlock(f({ today: "2027-06-21" }), PEER_RULES))).toBe("HR_PERF_STATE");
    expect(code(rules.peerAnswerBlock(f({ today: "2027-06-21" }), { ...PEER_RULES, anonymous: false }))).toBeNull();
    expect(code(rules.peerAnswerBlock(f({ reviewDone: true }), PEER_RULES))).toBe("HR_PERF_STATE");
    expect(code(rules.peersBlock(f(), null))).toBe("HR_PERF_STATE");
  });

  it("anonymous: nothing before the due date, and nothing when too few answered", () => {
    expect(peersShown(PEER_RULES, 9, false)).toBe("HIDDEN_UNTIL_DUE");
    expect(peersShown(PEER_RULES, 2, true)).toBe("TOO_FEW");
    expect(peersShown(PEER_RULES, 3, true)).toBe("YES");
    for (const summary of [peerSummary(PEER_RULES, rows, false, personOf, true), peerSummary(PEER_RULES, rows.slice(1), true, personOf, true)]) {
      expect([summary.received, summary.answers]).toEqual([null, []]);
      expect(summary.asked!.every((a) => a.answered === null && a.declined === null)).toBe(true);
      expect(JSON.stringify(summary)).not.toMatch(/"[si]-[a-e]"/);
    }
  });

  it("anonymous: the answers carry no author, no id and no date, and their order is not the order of asking", () => {
    const summary = peerSummary(PEER_RULES, rows, true, personOf, true);
    expect(summary.received).toBe(3);
    for (const answer of summary.answers) expect([Object.keys(answer).sort(), answer.by]).toEqual([["by", "improvements", "strengths"], null]);
    expect(peerSummary(PEER_RULES, [...rows].reverse(), true, personOf, true).answers).toEqual(summary.answers);
  });

  it("the person never learns who was asked", () => {
    expect(peerSummary(PEER_RULES, rows, true, personOf, false).asked).toBeNull();
  });

  it("with names: shown as it arrives, with its author", () => {
    const summary = peerSummary({ ...PEER_RULES, anonymous: false }, rows.slice(0, 1), false, personOf, true);
    expect([summary.shown, summary.answers[0].by, summary.asked![0].answered]).toEqual(["YES", personOf("author-a"), true]);
    const declined = peerSummary({ ...PEER_RULES, anonymous: false }, [{ ...rows[0], status: "DECLINED" }], false, personOf, true);
    expect(declined.asked![0]).toMatchObject({ answered: false, declined: true });
  });
});

describe("reminders", () => {
  it("three at most: some days before, on the day, then weekly", () => {
    expect(rules.reminderDays("2027-01-15", 3)).toEqual(["2027-01-12", "2027-01-15", "2027-01-22"]);
    expect(rules.reminderDays("2027-01-15", 0)).toEqual(["2027-01-15", "2027-01-22", "2027-01-29"]);
  });
  it("a missed day is made up for two days, then left", () => {
    expect(["2027-01-11", "2027-01-12", "2027-01-14", "2027-01-15", "2027-01-18", "2027-01-24", "2027-03-01"].map((day) => rules.reminderDue("2027-01-15", 3, day))).toEqual([null, "2027-01-12", "2027-01-12", "2027-01-15", null, "2027-01-22", null]);
  });
});

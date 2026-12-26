/**
 * Programme phase 6, "Who sees what": one test per cell of the plan's table (docs/superpowers/plans/2026-12-25-hrms-performance.md),
 * over the whole life of an entry. The stages say when a part becomes visible, and that taking a result back hides it again.
 */
import { describe, expect, it } from "vitest";
import { perfVisible, type PerfRelation, type PerfStage, type PerfVisible } from "../../src/services/hr-performance/visibility.js";

const WHO = {
  person: { self: true, reviewer: false, config: false, view: false },
  reviewer: { self: false, reviewer: true, config: false, view: false },
  config: { self: false, reviewer: false, config: true, view: true },
  viewOnly: { self: false, reviewer: false, config: false, view: true }
} satisfies Record<string, PerfRelation>;
type Who = keyof typeof WHO;

const START: PerfStage = { sheet: "DRAFT", sent: false, selfDone: false, reviewDone: false, calibrated: true, locked: false, published: false, hrReadsPublished: true, peerFeedback: true, sharedWithPerson: true };
/** In order. TAKEN_BACK is what follows PUBLISHED when HR takes the result back. */
const STAGES = {
  DRAFTING: START,
  SENT: { ...START, sheet: "SUBMITTED", sent: true },
  SELF_DONE: { ...START, sheet: "APPROVED", sent: true, selfDone: true },
  REVIEWED: { ...START, sheet: "APPROVED", sent: true, selfDone: true, reviewDone: true },
  LOCKED: { ...START, sheet: "APPROVED", sent: true, selfDone: true, reviewDone: true, locked: true },
  PUBLISHED: { ...START, sheet: "APPROVED", sent: true, selfDone: true, reviewDone: true, locked: true, published: true },
  TAKEN_BACK: { ...START, sheet: "APPROVED", sent: true, selfDone: true, reviewDone: true }
} satisfies Record<string, PerfStage>;
type Stage = keyof typeof STAGES;
const ALL = Object.keys(STAGES) as Stage[];
const NEVER: Stage[] = [];

const shownIn = (who: PerfRelation, part: keyof PerfVisible, change: Partial<PerfStage> = {}) => ALL.filter((s) => Boolean(perfVisible(who, { ...STAGES[s], ...change })?.[part]));

/** part -> who -> the stages in which it is shown. */
const TABLE: Array<[part: keyof PerfVisible, cells: Record<Who, Stage[]>]> = [
  ["sheet", { person: ALL, reviewer: ALL.slice(1), config: ALL.slice(1), viewOnly: ALL.slice(1) }],
  ["checkIns", { person: ALL, reviewer: ALL, config: ALL, viewOnly: ALL }],
  ["goalChanges", { person: ALL, reviewer: ALL, config: ALL, viewOnly: ALL }],
  ["self", { person: ALL, reviewer: ALL.slice(2), config: ALL.slice(2), viewOnly: ["PUBLISHED"] }],
  ["review", { person: ["PUBLISHED"], reviewer: ALL, config: ALL.slice(3), viewOnly: ["PUBLISHED"] }],
  ["promotion", { person: NEVER, reviewer: ALL, config: ALL.slice(3), viewOnly: NEVER }],
  ["finalRating", { person: ["PUBLISHED"], reviewer: ["LOCKED", "PUBLISHED"], config: ALL.slice(3), viewOnly: ["PUBLISHED"] }],
  ["adjusted", { person: ["PUBLISHED"], reviewer: ["LOCKED", "PUBLISHED"], config: ALL.slice(3), viewOnly: ["PUBLISHED"] }],
  ["ratingChanges", { person: NEVER, reviewer: ["LOCKED", "PUBLISHED"], config: ALL, viewOnly: NEVER }],
  ["peerFeedback", { person: ["PUBLISHED"], reviewer: ALL, config: ALL, viewOnly: NEVER }],
  ["peersAsked", { person: NEVER, reviewer: ALL, config: ALL, viewOnly: NEVER }],
  ["workFacts", { person: ALL, reviewer: ALL, config: ALL, viewOnly: NEVER }],
  ["acknowledgement", { person: ["PUBLISHED"], reviewer: ALL, config: ALL, viewOnly: ["PUBLISHED"] }],
  ["hrReasons", { person: NEVER, reviewer: ALL, config: ALL, viewOnly: NEVER }]
];
const CELLS = TABLE.flatMap(([part, cells]) => (Object.keys(cells) as Who[]).map((who) => [part, who, cells[who]] as const));

describe("who sees what", () => {
  it("the table covers every part", () => {
    expect(TABLE.map(([part]) => part).sort()).toEqual(Object.keys(perfVisible(WHO.person, START)!).sort());
  });

  it.each(CELLS)("%s for %s", (part, who, stages) => {
    expect(shownIn(WHO[who], part)).toEqual(stages);
  });

  it("the person reads their own copy of the goals, everybody else what was last sent", () => {
    const draft = STAGES.SENT;
    expect(perfVisible(WHO.person, draft)!.sheet).toBe("OWN");
    for (const who of ["reviewer", "config", "viewOnly"] as const) expect(perfVisible(WHO[who], draft)!.sheet, who).toBe("SENT");
  });

  it("hr:view alone learns that a result was read, never the comment", () => {
    expect(perfVisible(WHO.viewOnly, STAGES.PUBLISHED)!.acknowledgement).toBe("READ");
    for (const who of ["person", "reviewer", "config"] as const) expect(perfVisible(WHO[who], STAGES.PUBLISHED)!.acknowledgement, who).toBe("FULL");
  });

  it("the workspace can keep published reviews from hr:view", () => {
    for (const part of ["self", "review", "finalRating", "adjusted"] as const) expect(shownIn(WHO.viewOnly, part, { hrReadsPublished: false }), part).toEqual([]);
  });

  it("without calibration the reviewer has the final rating once submitted", () => {
    expect(shownIn(WHO.reviewer, "finalRating", { calibrated: false })).toEqual(ALL.slice(3));
  });

  it("feedback reaches the person only when the cycle shares it, and nobody when there was none", () => {
    expect(shownIn(WHO.person, "peerFeedback", { sharedWithPerson: false })).toEqual([]);
    for (const who of Object.keys(WHO) as Who[]) expect(shownIn(WHO[who], "peerFeedback", { peerFeedback: false }), who).toEqual([]);
  });
});

describe("who somebody is", () => {
  it("a colleague may not know that the entry exists", () => {
    expect(perfVisible({ self: false, reviewer: false, config: false, view: false }, STAGES.PUBLISHED)).toBeNull();
  });

  it.each(ALL)("on their own entry an HR admin has the person's column only (%s)", (stage) => {
    expect(perfVisible({ self: true, reviewer: true, config: true, view: true }, STAGES[stage])).toEqual(perfVisible(WHO.person, STAGES[stage]));
  });

  it("a reviewer who is hr:config sees what either sees", () => {
    const both = perfVisible({ ...WHO.config, reviewer: true }, STAGES.SELF_DONE)!;
    expect([both.review, both.promotion, both.ratingChanges, both.finalRating]).toEqual([true, true, true, false]);
  });
});

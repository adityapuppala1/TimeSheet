/**
 * "Who sees what" (programme phase 6 plan): one pure function that every view, list and export of an entry goes through.
 * tests/unit/hr-performance-visibility.test.ts has one test per cell of the plan's table.
 *
 * The person's column holds for anybody on their own entry, whatever keys they hold (D4). Somebody who is both the reviewer and
 * hr:config sees what either sees.
 */
import type { HrPerfSheetStatus } from "@timesheet/shared";

export interface PerfRelation {
  self: boolean;
  reviewer: boolean;
  config: boolean;
  view: boolean;
}

export interface PerfStage {
  sheet: HrPerfSheetStatus;
  /** A sheet was sent at least once and not taken back. */
  sent: boolean;
  selfDone: boolean;
  reviewDone: boolean;
  calibrated: boolean;
  locked: boolean;
  published: boolean;
  hrReadsPublished: boolean;
  peerFeedback: boolean;
  sharedWithPerson: boolean;
}

export interface PerfVisible {
  /** OWN: the person's own copy, drafts included. SENT: what was last sent. */
  sheet: "OWN" | "SENT" | null;
  checkIns: boolean;
  goalChanges: boolean;
  self: boolean;
  review: boolean;
  promotion: boolean;
  finalRating: boolean;
  /** That the final rating is not the score's. */
  adjusted: boolean;
  /** The changes themselves, with reasons. */
  ratingChanges: boolean;
  /** Texts still depend on anonymity (peers.ts). */
  peerFeedback: boolean;
  peersAsked: boolean;
  workFacts: boolean;
  /** FULL: with the comment. READ: only that and when it was read. */
  acknowledgement: "FULL" | "READ" | null;
  hrReasons: boolean;
}

export const NOTHING: PerfVisible = {
  sheet: null,
  checkIns: false,
  goalChanges: false,
  self: false,
  review: false,
  promotion: false,
  finalRating: false,
  adjusted: false,
  ratingChanges: false,
  peerFeedback: false,
  peersAsked: false,
  workFacts: false,
  acknowledgement: null,
  hrReasons: false
};

function forPerson(s: PerfStage): PerfVisible {
  return {
    ...NOTHING,
    sheet: "OWN",
    checkIns: true,
    goalChanges: true,
    self: true,
    review: s.published,
    finalRating: s.published,
    adjusted: s.published,
    peerFeedback: s.published && s.peerFeedback && s.sharedWithPerson,
    workFacts: true,
    acknowledgement: s.published ? "FULL" : null
  };
}

function forReviewer(s: PerfStage): PerfVisible {
  const final = s.published || (s.reviewDone && (s.locked || !s.calibrated));
  return {
    sheet: s.sent ? "SENT" : null,
    checkIns: true,
    goalChanges: true,
    self: s.selfDone,
    review: true,
    promotion: true,
    finalRating: final,
    adjusted: final,
    ratingChanges: s.published || s.locked,
    peerFeedback: s.peerFeedback,
    peersAsked: s.peerFeedback,
    workFacts: true,
    acknowledgement: "FULL",
    hrReasons: true
  };
}

function forConfig(s: PerfStage): PerfVisible {
  return { ...forReviewer(s), review: s.reviewDone, promotion: s.reviewDone, finalRating: s.reviewDone, adjusted: s.reviewDone, ratingChanges: true };
}

function forViewOnly(s: PerfStage): PerfVisible {
  const open = s.published && s.hrReadsPublished;
  return {
    ...NOTHING,
    sheet: s.sent ? "SENT" : null,
    checkIns: true,
    goalChanges: true,
    self: open && s.selfDone,
    review: open,
    finalRating: open,
    adjusted: open,
    acknowledgement: s.published ? "READ" : null
  };
}

const either = (a: PerfVisible, b: PerfVisible): PerfVisible => ({
  sheet: a.sheet ?? b.sheet,
  checkIns: a.checkIns || b.checkIns,
  goalChanges: a.goalChanges || b.goalChanges,
  self: a.self || b.self,
  review: a.review || b.review,
  promotion: a.promotion || b.promotion,
  finalRating: a.finalRating || b.finalRating,
  adjusted: a.adjusted || b.adjusted,
  ratingChanges: a.ratingChanges || b.ratingChanges,
  peerFeedback: a.peerFeedback || b.peerFeedback,
  peersAsked: a.peersAsked || b.peersAsked,
  workFacts: a.workFacts || b.workFacts,
  acknowledgement: a.acknowledgement === "FULL" ? "FULL" : (b.acknowledgement ?? a.acknowledgement),
  hrReasons: a.hrReasons || b.hrReasons
});

/** null: this person may not know that the entry exists. */
export function perfVisible(who: PerfRelation, stage: PerfStage): PerfVisible | null {
  if (who.self) return forPerson(stage);
  const parts = [who.reviewer && forReviewer(stage), who.config && forConfig(stage), !who.config && who.view && forViewOnly(stage)].filter((p): p is PerfVisible => p !== false);
  return parts.length === 0 ? null : parts.reduce(either);
}

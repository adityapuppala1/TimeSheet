/**
 * What the phone's approval lists say about a timesheet beside its hours, and which entries a person may take in one go.
 * "Nothing flagged" is only said of an entry whose checks answered: an unanswered check is not a clean one.
 */
export interface CheckedEntry {
  /** Null (or absent) when the server could not work them out. */
  reviewSignals?: ReadonlyArray<{ label: string }> | null;
  identityVerified?: boolean;
  identityVerificationApplies?: boolean;
}

export interface ReviewMarks {
  flags: string[];
  /** The checks did not answer. */
  unknown: boolean;
}

export const NOT_CHECKED = "Checks not available";
/** The bulk route's own limit. */
export const BULK_LIMIT = 100;

export function reviewMarks(entry: CheckedEntry): ReviewMarks {
  const flags = (entry.reviewSignals ?? []).map((s) => s.label);
  if (entry.identityVerificationApplies && !entry.identityVerified) flags.push("Unverified");
  return { flags, unknown: !Array.isArray(entry.reviewSignals) };
}

export const nothingFlagged = (marks: ReviewMarks): boolean => !marks.unknown && marks.flags.length === 0;

/** Everything there is to say on a row, in words. */
export const markLabels = (marks: ReviewMarks): string[] => (marks.unknown ? [...marks.flags, NOT_CHECKED] : marks.flags);

export interface Choosable {
  id: string;
  marks: ReviewMarks;
}

/** What the two "Select" buttons take. `entries` are the undecided ones on the screen. */
export function choices(entries: readonly Choosable[]): { all: string[]; unflagged: string[] } {
  const ids = (list: readonly Choosable[]) => list.slice(0, BULK_LIMIT).map((e) => e.id);
  return { all: ids(entries), unflagged: ids(entries.filter((e) => nothingFlagged(e.marks))) };
}

/** Only what is on the screen is decided: an entry that left the list leaves the choice with it. */
export const stillShown = (picked: ReadonlySet<string>, shown: readonly string[]): Set<string> => new Set(shown.filter((id) => picked.has(id)));

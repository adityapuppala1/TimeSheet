/**
 * HRMS phase 6: the retention rules, pure (spec section 7 (1), (2); plan 6 D10, D11).
 *
 * No Prisma, no clock, no I/O: every function takes the facts it needs (day keys "YYYY-MM-DD", "today" from the
 * caller's hrChecklistToday(), the server zone's day, D17) and answers. The planner (anonymiser.ts), the preview, the
 * sweep and both erase paths decide through these, so "what is due" has one definition.
 *
 * THE PLAN. An item is one row (or one personal-data group of a row) that still holds something to erase, named
 * "<category>:<row id>". Each item has an until-day:
 *   - a former employee's documents: the exit day + their type's retentionYearsAfterExit (hrRetentionUntil, 3b);
 *   - everything else of a former employee: the exit day + HrmsSettings.hrRecordRetentionYears;
 *   - a candidate: every item on the candidate's one retention day (hrPreJoinerRetentionDay).
 * An item is DUE when its until-day <= today; otherwise it is KEPT until that day. nextDueOn is the earliest until-day
 * among the items that remain (due or kept), or null when nothing remains.
 *
 * THE HASH. hrRetentionPreviewHash is sha256 over the sorted ids of the due items. The preview hands it out and every
 * erase sends it back: an erase whose plan, re-read under the locks, hashes differently is refused (409
 * HR_RETENTION_CHANGED), so nothing is erased that HR did not see listed. Audit rows are scrubbed with the record
 * category but are not items: the engine writes rows about the subject while an erase is requested and approved, and
 * a hash over them would never hold still.
 *
 * Labels are fixed category words and document TYPE names, never a file name; a restricted type (sensitive or
 * MEDICAL, 3a) is never named at all ("Restricted documents").
 */
import { createHash } from "node:crypto";
import { HR_PRE_JOINER_RETENTION_DAYS, hrRetentionUntil } from "@timesheet/shared";

/** The categories an erase works through (D11), in display order. */
export const HR_RETENTION_CATEGORIES = [
  "profile",
  "documents",
  "exits",
  "checklists",
  "probation_reviews",
  "change_requests",
  "pre_joiner",
  "acknowledgements",
  "hiring",
  "performance",
  "helpdesk",
  "expenses",
  "joining",
  "assets",
  "roster",
  "pay",
  "announcements",
  "surveys",
  "training",
  "benefits",
  "learning",
  "salary",
  "buddy_chat",
  "chat_reports"
] as const;
export type HrRetentionCategory = (typeof HR_RETENTION_CATEGORIES)[number];
/** Every category but documents: governed by the record period (or the candidate day). */
export type HrRecordCategory = Exclude<HrRetentionCategory, "documents">;

export const HR_RETENTION_CATEGORY_LABELS: Readonly<Record<HrRetentionCategory, string>> = Object.freeze({
  profile: "HR profile and personal details",
  documents: "Documents",
  exits: "Exit reason, interview, and notes of the clearance and handover",
  checklists: "Checklist notes",
  probation_reviews: "Probation reviews",
  change_requests: "HR request details",
  pre_joiner: "Candidate record",
  acknowledgements: "Where policies were accepted from",
  hiring: "Reasons and notes on positions, requisitions and candidates",
  performance: "Goals, reviews and improvement plans",
  helpdesk: "HR help requests",
  expenses: "Texts and receipts of expense claims",
  joining: "Joining details, questions and plan, background check and letters",
  assets: "Notes on their equipment",
  roster: "Notes on roster swaps",
  pay: "Pay records and proposals",
  announcements: "When they read announcements",
  surveys: "Their answers to surveys that are not anonymous",
  training: "Training and certificates",
  benefits: "Benefits, family members and nominees",
  learning: "Progress in courses, quiz answers and course certificates",
  salary: "Salary",
  buddy_chat: "Chat messages, files, reactions, drafts and buddies. What a colleague forwarded stays with that colleague. Requests for investigations that they made or decided stay without their name",
  // Counted by itself, so that HR sees that nobody will decide them any more.
  chat_reports: "Open reports about their chat messages"
});

/** What a restricted document type is called in a plan (never its name). */
export const HR_RESTRICTED_DOCUMENTS_LABEL = "Restricted documents";

export interface HrErasePlanItem {
  /** "<category>:<row id>": what the preview hash covers. */
  id: string;
  category: HrRetentionCategory;
  /** The row id the erase works on (for a profile item, "user:<id>" or the profile's user id). */
  rowId: string;
  label: string;
  until: string;
}

export interface HrKeptItem {
  category: HrRetentionCategory;
  label: string;
  until: string;
  count: number;
}

export interface HrRetentionPlan {
  due: HrErasePlanItem[];
  kept: HrKeptItem[];
  nextDueOn: string | null;
}

export interface HrRetentionDocumentFact {
  id: string;
  typeYears: number;
  typeName: string;
  restricted: boolean;
}

export interface HrRetentionPlanInput {
  /** The day the clock starts (D10). */
  exitDay: string;
  recordYears: number;
  documents: readonly HrRetentionDocumentFact[];
  /** Per record category, the ids of the rows that still hold something to erase. */
  records: Partial<Record<HrRecordCategory, readonly string[]>>;
  /** Items with a time of their own. They are never due before the rest of the record. `until` null: with the rest. */
  timed?: ReadonlyArray<{ category: HrRecordCategory; rowId: string; until: string | null; label: string }>;
}

const DAY_MS = 86_400_000;

/** A day key plus whole days (UTC calendar arithmetic, no zone). */
export function hrAddDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

const documentLabel = (d: HrRetentionDocumentFact) => (d.restricted ? HR_RESTRICTED_DOCUMENTS_LABEL : d.typeName);

function recordItems(records: HrRetentionPlanInput["records"], until: string): HrErasePlanItem[] {
  const items: HrErasePlanItem[] = [];
  for (const category of HR_RETENTION_CATEGORIES) {
    if (category === "documents") continue;
    for (const rowId of records[category] ?? []) {
      items.push({ id: `${category}:${rowId}`, category, rowId, label: HR_RETENTION_CATEGORY_LABELS[category], until });
    }
  }
  return items;
}

/** Splits items into due and kept on `today`, groups the kept ones, and finds nextDueOn. */
function split(items: readonly HrErasePlanItem[], today: string): HrRetentionPlan {
  const due: HrErasePlanItem[] = [];
  const kept = new Map<string, HrKeptItem>();
  let nextDueOn: string | null = null;
  for (const item of items) {
    if (nextDueOn === null || item.until < nextDueOn) nextDueOn = item.until;
    if (item.until <= today) {
      due.push(item);
      continue;
    }
    const key = `${item.category}\u0000${item.label}\u0000${item.until}`;
    const group = kept.get(key);
    if (group) group.count += 1;
    else kept.set(key, { category: item.category, label: item.label, until: item.until, count: 1 });
  }
  const order = (c: HrRetentionCategory) => HR_RETENTION_CATEGORIES.indexOf(c);
  const keptList = [...kept.values()].sort((a, b) => a.until.localeCompare(b.until) || order(a.category) - order(b.category) || a.label.localeCompare(b.label));
  due.sort((a, b) => order(a.category) - order(b.category) || a.id.localeCompare(b.id));
  return { due, kept: keptList, nextDueOn };
}

/** D10, a former employee: documents by their type's period, everything else by the record period, from the exit day. */
export function hrRetentionPlan(input: HrRetentionPlanInput, today: string): HrRetentionPlan {
  const recordUntil = hrRetentionUntil(input.exitDay, input.recordYears);
  const items = recordItems(input.records, recordUntil);
  for (const t of input.timed ?? []) {
    items.push({ id: `${t.category}:${t.rowId}`, category: t.category, rowId: t.rowId, label: t.label, until: t.until !== null && t.until > recordUntil ? t.until : recordUntil });
  }
  for (const d of input.documents) {
    items.push({ id: `documents:${d.id}`, category: "documents", rowId: d.id, label: documentLabel(d), until: hrRetentionUntil(input.exitDay, d.typeYears) });
  }
  return split(items, today);
}

/** D10, a candidate: every item (documents included, whatever their type) on the candidate's one retention day. */
export function hrPreJoinerRetentionPlan(
  input: { retentionDay: string; documents: readonly HrRetentionDocumentFact[]; records: HrRetentionPlanInput["records"] },
  today: string
): HrRetentionPlan {
  const items = recordItems(input.records, input.retentionDay);
  for (const d of input.documents) {
    items.push({ id: `documents:${d.id}`, category: "documents", rowId: d.id, label: documentLabel(d), until: input.retentionDay });
  }
  return split(items, today);
}

/**
 * D10, the candidate rule: a WITHDRAWN candidate 180 days after the withdrawal day (4b's retainUntil); an OFFERED or
 * ACCEPTED one 180 days after the planned join date (they never joined). A JOINED one is never erased alone: it goes
 * with its user (null).
 */
export function hrPreJoinerRetentionDay(p: { status: string; withdrawnOn: string | null; plannedJoinDate: string }): string | null {
  if (p.status === "WITHDRAWN") return p.withdrawnOn === null ? null : hrAddDays(p.withdrawnOn, HR_PRE_JOINER_RETENTION_DAYS);
  if (p.status === "OFFERED" || p.status === "ACCEPTED") return hrAddDays(p.plannedJoinDate, HR_PRE_JOINER_RETENTION_DAYS);
  return null;
}

/** sha256 over the sorted due-item ids, one per line. Order-independent; the empty plan has a hash too. */
export function hrRetentionPreviewHash(dueItemIds: readonly string[]): string {
  return createHash("sha256").update([...dueItemIds].sort().join("\n"), "utf8").digest("hex");
}

/** The preview's due list: counts per category and label (never an id or a file name). */
export function hrRetentionDueSummary(due: readonly HrErasePlanItem[]): { category: HrRetentionCategory; label: string; count: number }[] {
  const groups = new Map<string, { category: HrRetentionCategory; label: string; count: number }>();
  for (const item of due) {
    const key = `${item.category}\u0000${item.label}`;
    const group = groups.get(key);
    if (group) group.count += 1;
    else groups.set(key, { category: item.category, label: item.label, count: 1 });
  }
  return [...groups.values()];
}

/** The case's state on `today` (D17: the web never reads the browser clock). */
export function hrRetentionCaseState(c: { status: string; nextDueOn: string }, today: string): "due" | "coming_up" | "held" {
  if (c.status === "HELD") return "held";
  return c.nextDueOn <= today ? "due" : "coming_up";
}

/** A hold is in force while HELD and its until-day (if any) has not passed. */
export function hrRetentionHoldInForce(c: { status: string; holdUntil: string | null }, today: string): boolean {
  return c.status === "HELD" && (c.holdUntil === null || c.holdUntil >= today);
}

/** "2026-W51": the ISO week of a day key (the weekly digest's claim period). */
export function hrIsoWeekKey(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  const weekday = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - weekday);
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((d.getTime() - yearStart) / DAY_MS + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

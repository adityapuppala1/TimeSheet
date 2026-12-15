/**
 * HRMS phase 4a: the one-OPEN-run key (plan 4a D6; the S7 nullable unique key pattern), and phase 4b's
 * second subject (plan 4b D10).
 *
 * `HrChecklistRun.openKey` is VARCHAR(191) and unique while a run is OPEN (null otherwise), so two
 * starts for the same (kind, subject) collide on it. The user form is "<kind>:user:<subjectId>" and the
 * pre-joiner form (4b) "<kind>:prejoiner:<preJoinerId>": the two never collide. An id may be up to 191
 * characters itself, so a key that would not fit is stored as "sha256:<hex>" of the plain form instead
 * (the hrPendingKey rule, services/hr-change). The hash is deterministic, so the same (kind, subject)
 * always gives the same key, and it never collides with a plain key (no kind is "sha256").
 *
 * THE SUBJECT (4b D10): a run belongs to a user (subjectUserId) OR to a pre-joiner (preJoinerId), never
 * both. hrChecklistSubjectOf is the one reading of that rule for the write paths (start, sync, move,
 * reopen): a row with neither or both fails loudly with a fixed Error. It lives here, in this leaf, so
 * every engine module can import it without an import cycle; pre-joiner-subject.ts re-exports it.
 * checklist-kinds.ts re-exports the user key for the engine.
 *
 * THE THIRD SUBJECT (plan 7 D12): a PAYROLL run belongs to a payroll month (HrChecklistRun.payrollMonth, "YYYY-MM"),
 * with subjectUserId and preJoinerId both null. Its open key is "<kind>:month:<YYYY-MM>": the middle segment differs
 * from "user" and "prejoiner", so it never collides with a person's key, and it is short enough never to be hashed.
 * hrChecklistSubjectOf now accepts exactly ONE of the three columns.
 */
import { createHash } from "node:crypto";
import type { HrChecklistKind as SharedHrChecklistKind } from "@timesheet/shared";

/** HrChecklistRun.openKey is VARCHAR(191). */
export const HR_CHECKLIST_OPEN_KEY_MAX = 191;

/** A plain key, or "sha256:<hex>" of it when it is longer than 191 characters. */
function fitted(plain: string): string {
  if (plain.length <= HR_CHECKLIST_OPEN_KEY_MAX) return plain;
  return `sha256:${createHash("sha256").update(plain, "utf8").digest("hex")}`;
}

/** "<kind>:user:<subjectId>" (D6), or "sha256:<hex>" of it when that is longer than 191 characters. */
export function hrChecklistOpenKey(kind: SharedHrChecklistKind, subjectUserId: string): string {
  return fitted(`${kind}:user:${subjectUserId}`);
}

/** "<kind>:prejoiner:<preJoinerId>", or "sha256:<hex>" of it past 191 characters (4b D10). */
export function hrChecklistPreJoinerOpenKey(kind: SharedHrChecklistKind, preJoinerId: string): string {
  return fitted(`${kind}:prejoiner:${preJoinerId}`);
}

/** "<kind>:month:<YYYY-MM>" (plan 7 D12), or "sha256:<hex>" of it past 191 characters (a real month never is). */
export function hrChecklistMonthOpenKey(kind: SharedHrChecklistKind, month: string): string {
  return fitted(`${kind}:month:${month}`);
}

/** A run's subject (4b D10, plan 7 D12): a user, a pre-joiner or a payroll month ("YYYY-MM"). */
export type HrChecklistSubject = { kind: "user"; id: string } | { kind: "preJoiner"; id: string } | { kind: "month"; id: string };

const present = (v: string | null | undefined): v is string => v !== null && v !== undefined && v !== "";

/** Exactly one of subjectUserId, preJoinerId and (plan 7) payrollMonth, else throws a fixed Error("HR_CHECKLIST_SUBJECT_INVALID")
 *  (4b D10): a half-converted or mixed row fails loudly instead of being read as either subject. */
export function hrChecklistSubjectOf(run: { subjectUserId: string | null; preJoinerId: string | null; payrollMonth?: string | null }): HrChecklistSubject {
  const set = [present(run.subjectUserId), present(run.preJoinerId), present(run.payrollMonth)].filter(Boolean).length;
  if (set !== 1) throw new Error("HR_CHECKLIST_SUBJECT_INVALID");
  if (present(run.subjectUserId)) return { kind: "user", id: run.subjectUserId };
  if (present(run.preJoinerId)) return { kind: "preJoiner", id: run.preJoinerId };
  return { kind: "month", id: run.payrollMonth as string };
}

/** The open key of a subject: the user, pre-joiner or month form. */
export function hrChecklistSubjectOpenKey(kind: SharedHrChecklistKind, subject: HrChecklistSubject): string {
  if (subject.kind === "user") return hrChecklistOpenKey(kind, subject.id);
  if (subject.kind === "preJoiner") return hrChecklistPreJoinerOpenKey(kind, subject.id);
  return hrChecklistMonthOpenKey(kind, subject.id);
}

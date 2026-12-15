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

/** A run's subject (4b D10): a user or a pre-joiner. */
export type HrChecklistSubject = { kind: "user"; id: string } | { kind: "preJoiner"; id: string };

/** Exactly one of subjectUserId and preJoinerId, else throws a fixed Error("HR_CHECKLIST_SUBJECT_INVALID") (4b D10): a
 *  half-converted row fails loudly instead of being read as either subject. */
export function hrChecklistSubjectOf(run: { subjectUserId: string | null; preJoinerId: string | null }): HrChecklistSubject {
  const user = run.subjectUserId !== null && run.subjectUserId !== "";
  const preJoiner = run.preJoinerId !== null && run.preJoinerId !== "";
  if (user === preJoiner) throw new Error("HR_CHECKLIST_SUBJECT_INVALID");
  return user ? { kind: "user", id: run.subjectUserId as string } : { kind: "preJoiner", id: run.preJoinerId as string };
}

/** The open key of a subject: the user form or the pre-joiner form. */
export function hrChecklistSubjectOpenKey(kind: SharedHrChecklistKind, subject: HrChecklistSubject): string {
  return subject.kind === "user" ? hrChecklistOpenKey(kind, subject.id) : hrChecklistPreJoinerOpenKey(kind, subject.id);
}

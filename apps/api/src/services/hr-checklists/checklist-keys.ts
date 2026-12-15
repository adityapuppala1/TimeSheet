/**
 * HRMS phase 4a: the one-OPEN-run key (plan 4a D6; the S7 nullable unique key pattern).
 *
 * `HrChecklistRun.openKey` is VARCHAR(191) and unique while a run is OPEN (null otherwise), so two
 * starts for the same (kind, subject) collide on it. The plain form is "<kind>:user:<subjectId>"; a
 * User id may be up to 191 characters itself, so a key that would not fit is stored as
 * "sha256:<hex>" of the plain form instead (the hrPendingKey rule, services/hr-change). The hash is
 * deterministic, so the same (kind, subject) always gives the same key, and it never collides with a
 * plain key (no kind is "sha256").
 *
 * Phase 4b adds the pre-joiner form here; checklist-kinds.ts re-exports this for the engine.
 */
import { createHash } from "node:crypto";
import type { HrChecklistKind as SharedHrChecklistKind } from "@timesheet/shared";

/** HrChecklistRun.openKey is VARCHAR(191). */
export const HR_CHECKLIST_OPEN_KEY_MAX = 191;

/** "<kind>:user:<subjectId>" (D6), or "sha256:<hex>" of it when that is longer than 191 characters. */
export function hrChecklistOpenKey(kind: SharedHrChecklistKind, subjectUserId: string): string {
  const plain = `${kind}:user:${subjectUserId}`;
  if (plain.length <= HR_CHECKLIST_OPEN_KEY_MAX) return plain;
  return `sha256:${createHash("sha256").update(plain, "utf8").digest("hex")}`;
}

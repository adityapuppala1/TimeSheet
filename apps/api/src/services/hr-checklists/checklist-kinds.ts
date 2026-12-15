/**
 * HRMS phase 4a: the checklist KIND REGISTRY, the engine's one extension point (plan 4a D1, D2).
 *
 * D1: the schema carries all three kinds (ONBOARDING, OFFBOARDING, PAYROLL) so later phases add no enum
 * DDL, but only the kinds in the shared HR_CHECKLIST_LIVE_KINDS AND registered here are served. Every
 * template write, every start and every list filter goes through requireHrChecklistKind (422
 * HR_CHECKLIST_KIND_UNAVAILABLE for anything else); reads treat a row of a kind that is not live as not
 * there at all.
 *
 * D2: each live kind says, here and nowhere else:
 *   - module: the HRMS module that gates its writes and its asks (assertHrmsModuleEnabled(spec.module));
 *   - currentAnchor: where its anchor date comes from, as the records say now (null keeps the stored one);
 *     currentAnchors is the same rule for many runs in one read (the digest's reconcile, D8);
 *   - startableByHr: whether POST /checklists may start it, or only another flow (an accepted exit, 6);
 *   - remindWhenSubjectInactive: whether its tasks still count once the subject is no longer an active human;
 *   - startWindowPastDays: how long after the anchor HR may still start it (null: no limit).
 * No module outside services/hr-checklists/ switches on a kind string.
 *
 * HOW LATER PHASES EXTEND IT:
 *   - 4b (pre-joiners): keeps ONBOARDING; adds the pre-joiner open-key form in checklist-keys.ts and calls
 *     startHrChecklistRunTx from the conversion.
 *   - 6 (exits): adds OFFBOARDING to HR_CHECKLIST_LIVE_KINDS and registers { module: "offboarding",
 *     currentAnchor: the accepted last working day (never User.lastWorkingDate, spec C11), startableByHr:
 *     false (accepting an exit starts it), remindWhenSubjectInactive: true (spec 3.8: deactivation happens
 *     "even if tasks are still open") }, seeds "Standard exit" by its own migration, and calls
 *     syncHrChecklistSubject after its LWD change commits.
 *   - 7 (payroll): adds PAYROLL the same way, with module "payroll" and its period-end anchor.
 */
import type { Prisma } from "@prisma/client";
import { HR_CHECKLIST_LIVE_KINDS, HR_CHECKLIST_START_PAST_DAYS, type HrChecklistKind as SharedHrChecklistKind, type HrmsModule } from "@timesheet/shared";
import { AppError } from "../../middleware/error.js";

export { hrChecklistOpenKey } from "./checklist-keys.js";

export interface HrChecklistKindSpec {
  kind: SharedHrChecklistKind;
  module: HrmsModule;
  /** The anchor as the records say now (YYYY-MM-DD), or null to keep the stored one. ONBOARDING: the subject's User.joinDate. */
  currentAnchor(db: Prisma.TransactionClient, run: { subjectUserId: string | null }): Promise<string | null>;
  /** The same rule for many runs in one read (the digest's reconcile, D8): run id -> anchor, or null to keep the stored one. */
  currentAnchors(db: Prisma.TransactionClient, runs: readonly { id: string; subjectUserId: string | null }[]): Promise<Map<string, string | null>>;
  startableByHr: boolean;
  remindWhenSubjectInactive: boolean;
  startWindowPastDays: number | null;
}

/** A @db.Date column as its day key (Prisma returns it at UTC midnight). */
const dayKeyOf = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);

const ONBOARDING: HrChecklistKindSpec = Object.freeze({
  kind: "ONBOARDING",
  module: "onboarding",
  async currentAnchor(db: Prisma.TransactionClient, run: { subjectUserId: string | null }) {
    if (run.subjectUserId === null) return null;
    const user = await db.user.findUnique({ where: { id: run.subjectUserId }, select: { joinDate: true } });
    return dayKeyOf(user?.joinDate);
  },
  async currentAnchors(db: Prisma.TransactionClient, runs: readonly { id: string; subjectUserId: string | null }[]) {
    const ids = [...new Set(runs.flatMap((r) => (r.subjectUserId === null ? [] : [r.subjectUserId])))];
    const users = ids.length === 0 ? [] : await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, joinDate: true } });
    const byId = new Map(users.map((u) => [u.id.toLowerCase(), dayKeyOf(u.joinDate)]));
    return new Map(runs.map((r) => [r.id, r.subjectUserId === null ? null : (byId.get(r.subjectUserId.toLowerCase()) ?? null)]));
  },
  startableByHr: true,
  // A deactivated joiner's tasks are nobody's work.
  remindWhenSubjectInactive: false,
  // D6: up to 30 days after the join date; a future join date is fine.
  startWindowPastDays: HR_CHECKLIST_START_PAST_DAYS
} satisfies HrChecklistKindSpec);

/** The registered kinds. A kind is served only when it is ALSO in HR_CHECKLIST_LIVE_KINDS (D1). */
const REGISTRY: ReadonlyMap<SharedHrChecklistKind, HrChecklistKindSpec> = new Map([["ONBOARDING", ONBOARDING]]);

const LIVE: readonly HrChecklistKindSpec[] = Object.freeze(
  HR_CHECKLIST_LIVE_KINDS.map((kind) => REGISTRY.get(kind)).filter((spec): spec is HrChecklistKindSpec => spec !== undefined)
);

/** Only the live kinds (D1). Unknown or not live -> null. */
export function hrChecklistKindSpec(kind: unknown): HrChecklistKindSpec | null {
  if (typeof kind !== "string") return null;
  return LIVE.find((spec) => spec.kind === kind) ?? null;
}

/** Throws 422 HR_CHECKLIST_KIND_UNAVAILABLE "This kind of checklist isn't available yet." */
export function requireHrChecklistKind(kind: unknown): HrChecklistKindSpec {
  const spec = hrChecklistKindSpec(kind);
  if (!spec) throw new AppError(422, "This kind of checklist isn't available yet.", { code: "HR_CHECKLIST_KIND_UNAVAILABLE" });
  return spec;
}

export function liveHrChecklistKindSpecs(): readonly HrChecklistKindSpec[] {
  return LIVE;
}

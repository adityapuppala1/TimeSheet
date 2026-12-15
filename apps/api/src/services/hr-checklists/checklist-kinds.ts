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
 *   - currentAnchor: where its anchor date comes from, as the records say now (null keeps the stored one),
 *     for either subject (4b D10: a run is a user's or a pre-joiner's); currentAnchors is the same rule for
 *     many runs in one read (the digest's reconcile, D8);
 *   - startableByHr: whether POST /checklists may start it, or only another flow (an accepted exit, 6);
 *   - remindWhenSubjectInactive: whether its tasks still count once the subject is no longer an active human;
 *   - startWindowPastDays: how long after the anchor HR may still start it (null: no limit).
 * No module outside services/hr-checklists/ switches on a kind string.
 *
 * HOW LATER PHASES EXTEND IT:
 *   - 4b (pre-joiners, as built): keeps ONBOARDING. A run's subject is a user OR a pre-joiner (checklist-keys.ts
 *     hrChecklistSubjectOf, and the pre-joiner open-key form there); ONBOARDING's anchor for a pre-joiner run is
 *     the pre-joiner's plannedJoinDate. Conversion calls startHrChecklistRunTx and moveHrChecklistRunToUserTx.
 *   - 6 (exits, as built; plan 6 D9): OFFBOARDING is in HR_CHECKLIST_LIVE_KINDS and registered here as
 *     { module: "offboarding", currentAnchor: the lastWorkingDate of the person's newest ACCEPTED or COMPLETED
 *     exit (by acceptedAt; never User.lastWorkingDate, spec C11; a pre-joiner run has none), startableByHr: TRUE
 *     (accepting an exit starts "Standard exit" itself, hr-offboarding/exit-checklist.ts; HR may start a different
 *     exit template by hand, which needs an accepted exit: no anchor is 422 HR_CHECKLIST_NO_ANCHOR),
 *     remindWhenSubjectInactive: true (spec 3.8: deactivation happens "even if tasks are still open"),
 *     startWindowPastDays: null }. "Standard exit" is seeded by 20261215160000_hrms_offboarding. An LWD_CHANGE
 *     calls syncHrChecklistSubjectSafely after its commit, which re-dates the run from this anchor.
 *   - 7 (payroll): adds PAYROLL the same way, with module "payroll" and its period-end anchor.
 */
import type { Prisma } from "@prisma/client";
import { HR_CHECKLIST_LIVE_KINDS, HR_CHECKLIST_START_PAST_DAYS, type HrChecklistKind as SharedHrChecklistKind, type HrmsModule } from "@timesheet/shared";
import { AppError } from "../../middleware/error.js";

export { hrChecklistOpenKey } from "./checklist-keys.js";

/** A run's subject columns (4b D10): a user's run has subjectUserId, a pre-joiner's preJoinerId (absent reads as null). */
export interface HrChecklistRunSubjectIds {
  subjectUserId: string | null;
  preJoinerId?: string | null;
}

export interface HrChecklistKindSpec {
  kind: SharedHrChecklistKind;
  module: HrmsModule;
  /** The anchor as the records say now (YYYY-MM-DD), or null to keep the stored one. ONBOARDING: the subject's User.joinDate, or
   *  for a pre-joiner run (4b) the pre-joiner's plannedJoinDate. */
  currentAnchor(db: Prisma.TransactionClient, run: HrChecklistRunSubjectIds): Promise<string | null>;
  /** The same rule for many runs in one read (the digest's reconcile, D8): run id -> anchor, or null to keep the stored one. */
  currentAnchors(db: Prisma.TransactionClient, runs: readonly ({ id: string } & HrChecklistRunSubjectIds)[]): Promise<Map<string, string | null>>;
  startableByHr: boolean;
  remindWhenSubjectInactive: boolean;
  startWindowPastDays: number | null;
}

/** A @db.Date column as its day key (Prisma returns it at UTC midnight). */
const dayKeyOf = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);

/** A run's pre-joiner id, or null for a user's run (4b D10); its user id, or null for a pre-joiner's run; and a de-duplicated id list. */
const preJoinerOf = (r: HrChecklistRunSubjectIds) => (r.preJoinerId === undefined || r.preJoinerId === null ? null : r.preJoinerId);
const userOf = (r: HrChecklistRunSubjectIds) => (preJoinerOf(r) === null ? r.subjectUserId : null);
const distinct = (ids: readonly (string | null)[]) => [...new Set(ids.filter((id): id is string => id !== null))];

const ONBOARDING: HrChecklistKindSpec = Object.freeze({
  kind: "ONBOARDING",
  module: "onboarding",
  async currentAnchor(db: Prisma.TransactionClient, run: HrChecklistRunSubjectIds) {
    const preJoinerId = preJoinerOf(run);
    if (preJoinerId !== null) {
      const preJoiner = await db.hrPreJoiner.findUnique({ where: { id: preJoinerId }, select: { plannedJoinDate: true } });
      return dayKeyOf(preJoiner?.plannedJoinDate);
    }
    if (run.subjectUserId === null) return null;
    const user = await db.user.findUnique({ where: { id: run.subjectUserId }, select: { joinDate: true } });
    return dayKeyOf(user?.joinDate);
  },
  async currentAnchors(db: Prisma.TransactionClient, runs: readonly ({ id: string } & HrChecklistRunSubjectIds)[]) {
    const ids = distinct(runs.map(userOf));
    const preJoinerIds = distinct(runs.map(preJoinerOf));
    const users = ids.length === 0 ? [] : await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, joinDate: true } });
    const preJoiners =
      preJoinerIds.length === 0 ? [] : await db.hrPreJoiner.findMany({ where: { id: { in: preJoinerIds } }, select: { id: true, plannedJoinDate: true } });
    const byId = new Map(users.map((u) => [u.id.toLowerCase(), dayKeyOf(u.joinDate)]));
    const byPreJoiner = new Map(preJoiners.map((p) => [p.id.toLowerCase(), dayKeyOf(p.plannedJoinDate)]));
    const anchorOf = (r: HrChecklistRunSubjectIds) => {
      const preJoinerId = preJoinerOf(r);
      if (preJoinerId !== null) return byPreJoiner.get(preJoinerId.toLowerCase()) ?? null;
      return r.subjectUserId === null ? null : (byId.get(r.subjectUserId.toLowerCase()) ?? null);
    };
    return new Map(runs.map((r) => [r.id, anchorOf(r)]));
  },
  startableByHr: true,
  // A deactivated joiner's tasks are nobody's work.
  remindWhenSubjectInactive: false,
  // D6: up to 30 days after the join date; a future join date is fine.
  startWindowPastDays: HR_CHECKLIST_START_PAST_DAYS
} satisfies HrChecklistKindSpec);

/** Plan 6 D9: an exit anchors on its accepted last working day. */
const EXIT_ANCHOR_STATUSES = ["ACCEPTED", "COMPLETED"] as const;

/** userId (lower-cased) -> the lastWorkingDate of their newest ACCEPTED or COMPLETED exit (by acceptedAt). One read. */
async function exitLastDays(db: Prisma.TransactionClient, userIds: readonly string[]): Promise<Map<string, string | null>> {
  if (userIds.length === 0) return new Map();
  const exits = await db.hrExit.findMany({
    where: { userId: { in: [...userIds] }, status: { in: [...EXIT_ANCHOR_STATUSES] } },
    select: { userId: true, lastWorkingDate: true, acceptedAt: true },
    orderBy: [{ acceptedAt: "desc" }, { id: "desc" }]
  });
  const out = new Map<string, string | null>();
  for (const e of exits) if (!out.has(e.userId.toLowerCase())) out.set(e.userId.toLowerCase(), dayKeyOf(e.lastWorkingDate));
  return out;
}

const OFFBOARDING: HrChecklistKindSpec = Object.freeze({
  kind: "OFFBOARDING",
  module: "offboarding",
  async currentAnchor(db: Prisma.TransactionClient, run: HrChecklistRunSubjectIds) {
    const userId = userOf(run);
    if (userId === null) return null;
    return (await exitLastDays(db, [userId])).get(userId.toLowerCase()) ?? null;
  },
  async currentAnchors(db: Prisma.TransactionClient, runs: readonly ({ id: string } & HrChecklistRunSubjectIds)[]) {
    const byUser = await exitLastDays(db, distinct(runs.map(userOf)));
    return new Map(runs.map((r) => {
      const userId = userOf(r);
      return [r.id, userId === null ? null : (byUser.get(userId.toLowerCase()) ?? null)] as const;
    }));
  },
  startableByHr: true,
  // Spec 3.8: the leaver is deactivated on schedule "even if tasks are still open"; those tasks still count.
  remindWhenSubjectInactive: true,
  startWindowPastDays: null
} satisfies HrChecklistKindSpec);

/** The registered kinds. A kind is served only when it is ALSO in HR_CHECKLIST_LIVE_KINDS (D1). */
const REGISTRY: ReadonlyMap<SharedHrChecklistKind, HrChecklistKindSpec> = new Map([
  ["ONBOARDING", ONBOARDING],
  ["OFFBOARDING", OFFBOARDING]
]);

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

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
 *   - 7 (payroll, as built; plan 7 D12): PAYROLL is registered here as { module: "payroll", subjectKind: "month",
 *     currentAnchor: the last day of the run's payrollMonth (fixed, so a month run never re-dates; the reconcile skips
 *     runs with no person subject), startableByHr: true (HR starts one with POST /checklists { templateId, payrollMonth },
 *     gated on hr:payroll, not hr:manage), remindWhenSubjectInactive: true (a month is never "inactive"),
 *     startWindowPastDays: 62 (and never a future month: 422 HR_CHECKLIST_START_WINDOW), ownerRule: only HR, FINANCE and
 *     ADMIN owners (422 HR_CHECKLIST_OWNER_INVALID) }. A month run's third subject is HrChecklistRun.payrollMonth
 *     (checklist-keys.ts, the open key "PAYROLL:month:<YYYY-MM>"). Who reads and acts on it is hr:payroll plus the task
 *     assignees, never hr:view or hr:manage alone (run-views.ts hrChecklistRunReadable / hrChecklistRunPower). The daily
 *     auto-start is hr-payroll/payroll-checklist.ts ("Monthly payroll inputs", STANDARD_PAYROLL, seeded by
 *     20261215180000_hrms_payroll).
 */
import type { Prisma } from "@prisma/client";
import {
  HR_CHECKLIST_LIVE_KINDS,
  HR_CHECKLIST_MONTH_OWNER_ROLES,
  HR_CHECKLIST_START_PAST_DAYS,
  isHrPayrollMonth,
  type HrChecklistKind as SharedHrChecklistKind,
  type HrChecklistOwnerRole as SharedHrChecklistOwnerRole,
  type HrmsModule
} from "@timesheet/shared";
import { AppError } from "../../middleware/error.js";

export { hrChecklistOpenKey } from "./checklist-keys.js";

/** A run's subject columns (4b D10, plan 7 D12): a user's run has subjectUserId, a pre-joiner's preJoinerId, a payroll month's
 *  payrollMonth (absent reads as null). */
export interface HrChecklistRunSubjectIds {
  subjectUserId: string | null;
  preJoinerId?: string | null;
  payrollMonth?: string | null;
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
  /** Plan 7 D12: what a run of this kind is about. "person" (absent): a user or a pre-joiner. "month": a payroll month. */
  subjectKind?: "person" | "month";
  /** Plan 7 D12: the only owner roles its templates accept (absent: any), with the fixed refusal text. */
  ownerRule?: { roles: readonly SharedHrChecklistOwnerRole[]; message: string };
}

/** A kind whose runs are about a payroll month, not a person (plan 7 D12). */
export const isHrChecklistMonthKind = (spec: Pick<HrChecklistKindSpec, "subjectKind">): boolean => spec.subjectKind === "month";

/** Plan 7 D12: a month run's anchor, the month's last day ("2026-11" -> "2026-11-30"; "2028-02" -> "2028-02-29"). Pure.
 *  A value that is not a "YYYY-MM" month is null. */
export function hrChecklistMonthAnchor(month: string | null | undefined): string | null {
  if (!isHrPayrollMonth(month)) return null;
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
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

/** Plan 7 D12: how far back HR may still start a month's checklist, counted from the month's last day. */
export const HR_PAYROLL_CHECKLIST_START_PAST_DAYS = 62;

const PAYROLL: HrChecklistKindSpec = Object.freeze({
  kind: "PAYROLL",
  module: "payroll",
  // D12: the month's last day, fixed: a month run never re-dates.
  currentAnchor(_db: Prisma.TransactionClient, run: HrChecklistRunSubjectIds) {
    return Promise.resolve(hrChecklistMonthAnchor(run.payrollMonth));
  },
  currentAnchors(_db: Prisma.TransactionClient, runs: readonly ({ id: string } & HrChecklistRunSubjectIds)[]) {
    return Promise.resolve(new Map(runs.map((r) => [r.id, hrChecklistMonthAnchor(r.payrollMonth)] as const)));
  },
  startableByHr: true,
  // A month is never "inactive": its tasks always count.
  remindWhenSubjectInactive: true,
  startWindowPastDays: HR_PAYROLL_CHECKLIST_START_PAST_DAYS,
  subjectKind: "month",
  ownerRule: Object.freeze({
    roles: HR_CHECKLIST_MONTH_OWNER_ROLES,
    message: "Payroll checklists have no employee or manager. Pick HR, Finance or Admin."
  })
} satisfies HrChecklistKindSpec);

/** The registered kinds. A kind is served only when it is ALSO in HR_CHECKLIST_LIVE_KINDS (D1). */
const REGISTRY: ReadonlyMap<SharedHrChecklistKind, HrChecklistKindSpec> = new Map([
  ["ONBOARDING", ONBOARDING],
  ["OFFBOARDING", OFFBOARDING],
  ["PAYROLL", PAYROLL]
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

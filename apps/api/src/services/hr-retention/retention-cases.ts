/**
 * HRMS phase 6: the retention queue (spec section 7 (2); plan 6 D10, D13, D14, D17): the daily sweep that opens and
 * moves cases, the queue HR reads, the legal hold and its release.
 *
 * THE SWEEP (runHrRetentionSweep, from workers/hr-retention.worker.ts at 02:15, once per day across replicas). It does
 * nothing while core is off (D1). Per org it:
 *   1. releases holds whose until-day has passed (hr.retention_released { caseId, cause: "expired" }, system actor);
 *   2. refreshes the open and held cases, least recently touched first: nextDueOn and exitDay follow the plan; an open
 *      case whose person is active again (or whose candidate joined) or has nothing left to erase is closed;
 *   3. opens a case (hr.retention_case_opened { caseId, subjectKind }) 30 days before a person's first item falls due:
 *      former employees (INACTIVE or deleted humans, never an agent) with an exit day, and WITHDRAWN, OFFERED or
 *      ACCEPTED candidates past the 4b rule's window. One open case per subject (openKey; a P2002 means it exists). A
 *      person whose case was already closed for the same exit day is not re-planned;
 *   4. once per ISO week (claimJobPeriod per org), when any OPEN case is due, tells the hr:config holders how many
 *      (hr.retention_due; a count only, never a name or a date; D10).
 * BOUNDED: at most 1000 subjects planned per org per run (refreshes first). RESIDUAL: a workspace with more than 1000
 * former employees whose plans need no action is re-planned in id order, so the ones past the first 1000 wait.
 * It NEVER erases: erasure is a checked RETENTION_ERASE request or the candidate erase.
 *
 * THE QUEUE (hr:config, core on): Due (nextDueOn <= today), Coming up (within 30 days) and On hold; never a case about
 * the caller (D5; in practice an active person has none). Each row: the person's or candidate's name, the employee code,
 * the days, the hold code, and whether an erase request is waiting. noExitDateCount: former employees with no exit day,
 * who are never reviewed (D10 residual).
 *
 * THE HOLD (hr:config): a reason CODE and an optional until-day (today or later; a past day is 422), never free text.
 * Audited with codes and days only. Release is explicit (or the sweep, once the until-day has passed). LOCKS (D14): the
 * actor's User row, then the case FOR UPDATE (the RETENTION_ERASE apply takes User rows before the case too).
 */
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import {
  HR_RETENTION_LOOKAHEAD_DAYS,
  HR_PRE_JOINER_RETENTION_DAYS,
  hrRetentionHoldSchema,
  hrStrictObject,
  permissions,
  type HrRetentionCaseView,
  type HrRetentionQueue
} from "@timesheet/shared";
import { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { auditTx, type AuditProvenance } from "../audit.service.js";
import { HR_TX_OPTIONS, isHrLockContention } from "../hr-change/hr-change.service.js";
import type { HrActor } from "../hr-change/registry.js";
import { hrChecklistToday } from "../hr-checklists/run-views.js";
import { loadHrConfigRecipients } from "../hr-recipients.js";
import { assertHrmsModuleEnabled, getHrmsSettings, isHrmsModuleOn } from "../hrms-settings.service.js";
import { claimJobPeriod } from "../job-claim.service.js";
import { templates } from "../mail-templates.js";
import { dispatchNotification, type NotificationCategory } from "../notify.service.js";
import { AppError } from "../../middleware/error.js";
import { HR_RETENTION_CASE_ENTITY, hrRetentionCaseNotFound, hrRetentionChanged, hrRetentionForbidden, hrRetentionInvalid, planHrErase, type HrEraseSubject } from "./anonymiser.js";
import { hrAddDays, hrIsoWeekKey, hrRetentionCaseState } from "./retention-rules.js";

const ID_MAX = 191;
const SWEEP_BUDGET = 1000;
const QUEUE_TAKE = 500;
const LOG = "[hr-retention]";
const SWEEP_ACTOR: AuditProvenance = { actorType: "SYSTEM", actorLabel: "hr-retention-worker" };
const DIGEST_CATEGORY = "hr.retention_due" satisfies NotificationCategory;
const DIGEST_LINK = "/app/people/retention";

const dayKey = (d: Date) => d.toISOString().slice(0, 10);
const atDay = (day: string) => new Date(`${day}T00:00:00Z`);
const validId = (id: unknown): id is string => typeof id === "string" && id !== "" && id.length <= ID_MAX;
const holds = (actor: HrActor, key: string) => actor.permissions.includes(key);
const same = (a: string | null | undefined, b: string | null | undefined) => typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();

/** "retention:user:<id>" / "retention:prejoiner:<id>", or a sha256 past 191 characters (the checklist key rule). */
export function hrRetentionOpenKey(subject: HrEraseSubject): string {
  const plain = subject.kind === "USER" ? `retention:user:${subject.userId}` : `retention:prejoiner:${subject.preJoinerId}`;
  if (plain.length <= ID_MAX) return plain;
  return `sha256:${createHash("sha256").update(plain, "utf8").digest("hex")}`;
}

/* ------------------------------------------------------------------ *
 * The case row and its view
 * ------------------------------------------------------------------ */

export const HR_RETENTION_CASE_SELECT = {
  id: true,
  subjectKind: true,
  subjectUserId: true,
  preJoinerId: true,
  status: true,
  exitDay: true,
  nextDueOn: true,
  holdReason: true,
  holdUntil: true,
  closedAt: true,
  lastErasedAt: true,
  updatedAt: true
} as const satisfies Prisma.HrRetentionCaseSelect;
export type HrRetentionCaseRow = Prisma.HrRetentionCaseGetPayload<{ select: typeof HR_RETENTION_CASE_SELECT }>;

export function hrSubjectOfCase(row: Pick<HrRetentionCaseRow, "subjectKind" | "subjectUserId" | "preJoinerId">): HrEraseSubject | null {
  if (row.subjectKind === "USER" && row.subjectUserId) return { kind: "USER", userId: row.subjectUserId };
  if (row.subjectKind === "PRE_JOINER" && row.preJoinerId) return { kind: "PRE_JOINER", preJoinerId: row.preJoinerId };
  return null;
}

/** hr:config, or 403 HR_RETENTION_FORBIDDEN. */
export function assertHrRetentionConfig(actor: HrActor): void {
  if (!holds(actor, permissions.HR_CONFIG)) throw hrRetentionForbidden();
}

/** The case, if it exists and is not about the caller (D5: the same 404 as an unknown id). Closed cases are found too. */
export async function visibleHrRetentionCase(actor: HrActor, caseId: string, db: Prisma.TransactionClient = prisma): Promise<HrRetentionCaseRow> {
  if (!validId(caseId)) throw hrRetentionCaseNotFound();
  const row = await db.hrRetentionCase.findUnique({ where: { id: caseId }, select: HR_RETENTION_CASE_SELECT });
  if (!row || same(row.subjectUserId, actor.id)) throw hrRetentionCaseNotFound();
  return row;
}

/** Many cases as the queue shows them: the subject's name and code, and whether an erase request waits (one read each). */
export async function hrRetentionCaseViews(db: Prisma.TransactionClient, rows: readonly HrRetentionCaseRow[], today: string): Promise<HrRetentionCaseView[]> {
  const userIds = rows.flatMap((r) => (r.subjectUserId ? [r.subjectUserId] : []));
  const pjIds = rows.flatMap((r) => (r.preJoinerId ? [r.preJoinerId] : []));
  const [users, preJoiners, pending] = await Promise.all([
    userIds.length === 0 ? [] : db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, employeeCode: true } }),
    pjIds.length === 0 ? [] : db.hrPreJoiner.findMany({ where: { id: { in: pjIds } }, select: { id: true, name: true } }),
    rows.length === 0
      ? []
      : db.hrChangeRequest.findMany({ where: { kind: "RETENTION_ERASE", status: "PENDING", field: { in: rows.map((r) => r.id) } }, select: { field: true } })
  ]);
  const userOf = new Map(users.map((u) => [u.id.toLowerCase(), u]));
  const pjOf = new Map(preJoiners.map((p) => [p.id.toLowerCase(), p]));
  const waiting = new Set(pending.map((p) => p.field.toLowerCase()));
  return rows.map((r) => {
    const user = r.subjectUserId ? userOf.get(r.subjectUserId.toLowerCase()) : undefined;
    const pj = r.preJoinerId ? pjOf.get(r.preJoinerId.toLowerCase()) : undefined;
    const nextDueOn = dayKey(r.nextDueOn);
    return {
      id: r.id,
      subjectKind: r.subjectKind,
      label: user?.name ?? pj?.name ?? "",
      employeeCode: user?.employeeCode ?? null,
      exitDay: dayKey(r.exitDay),
      nextDueOn,
      state: hrRetentionCaseState({ status: r.status, nextDueOn }, today),
      hold: r.status === "HELD" && r.holdReason ? { reason: r.holdReason, until: r.holdUntil ? dayKey(r.holdUntil) : null } : null,
      pendingErase: waiting.has(r.id.toLowerCase())
    };
  });
}

/* ------------------------------------------------------------------ *
 * The queue
 * ------------------------------------------------------------------ */

const QUEUE_MESSAGE = "Choose Due, Coming up or On hold.";
const queueQuery = hrStrictObject({ view: z.enum(["due", "coming_up", "held"], QUEUE_MESSAGE).optional() });

/** Former employees nobody can review: no exit, no last working day (D10 residual). */
async function countNoExitDate(): Promise<number> {
  return prisma.user.count({
    where: {
      isAgent: false,
      OR: [{ status: "INACTIVE" }, { deletedAt: { not: null } }],
      lastWorkingDate: null,
      NOT: { id: { in: await completedExitUserIds() } }
    }
  });
}

async function completedExitUserIds(): Promise<string[]> {
  const rows = await prisma.hrExit.findMany({ where: { status: "COMPLETED", lastWorkingDate: { not: null } }, select: { userId: true } });
  return [...new Set(rows.map((r) => r.userId))];
}

export async function listHrRetentionQueue(actor: HrActor, query: unknown, now: Date = new Date()): Promise<HrRetentionQueue> {
  assertHrRetentionConfig(actor);
  const { view = "due" } = parseRetention(queueQuery, query);
  await assertHrmsModuleEnabled("core");
  const today = hrChecklistToday(now);
  const lookahead = atDay(hrAddDays(today, HR_RETENTION_LOOKAHEAD_DAYS));
  const byView: Record<typeof view, Prisma.HrRetentionCaseWhereInput> = {
    due: { status: "OPEN", nextDueOn: { lte: atDay(today) } },
    coming_up: { status: "OPEN", nextDueOn: { gt: atDay(today), lte: lookahead } },
    held: { status: "HELD" }
  };
  const rows = await prisma.hrRetentionCase.findMany({
    // D5: never a case about the caller (a NULL subject, a candidate's case, is kept: NOT on NULL alone would drop it).
    where: { AND: [byView[view], { OR: [{ subjectUserId: null }, { NOT: { subjectUserId: actor.id } }] }] },
    select: HR_RETENTION_CASE_SELECT,
    orderBy: [{ nextDueOn: "asc" }, { id: "asc" }],
    take: QUEUE_TAKE
  });
  const [items, noExitDateCount] = await Promise.all([hrRetentionCaseViews(prisma, rows, today), countNoExitDate()]);
  return { items, noExitDateCount };
}

/* ------------------------------------------------------------------ *
 * Hold and release
 * ------------------------------------------------------------------ */

/** A strict parse whose refusal is the fixed 422 HR_RETENTION_INVALID (the first issue's fixed message). */
export function parseRetention<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw hrRetentionInvalid(parsed.error.issues[0]?.message ?? "Check the details and try again.");
  return parsed.data;
}

const HOLD_UNTIL_PAST = "Choose a day from today on.";

/** One retention write: the actor's User row, then the case FOR UPDATE (D14); contention is 409 HR_REQUEST_BUSY. */
async function caseTransaction<T>(actor: HrActor, caseId: string, fn: (tx: Prisma.TransactionClient, row: HrRetentionCaseRow) => Promise<T>): Promise<T> {
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${actor.id} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM \`HrRetentionCase\` WHERE id = ${caseId} FOR UPDATE`;
      const row = await visibleHrRetentionCase(actor, caseId, tx);
      return fn(tx, row);
    }, HR_TX_OPTIONS);
  } catch (error) {
    if (isHrLockContention(error)) throw new AppError(409, "Someone else is changing this record. Try again.", { code: "HR_REQUEST_BUSY" });
    throw error;
  }
}

export async function holdHrRetentionCase(actor: HrActor, caseId: string, body: unknown, now: Date = new Date()): Promise<HrRetentionCaseView> {
  assertHrRetentionConfig(actor);
  const input = parseRetention(hrRetentionHoldSchema, body);
  await assertHrmsModuleEnabled("core");
  const today = hrChecklistToday(now);
  if (input.until !== null && input.until < today) throw hrRetentionInvalid(HOLD_UNTIL_PAST);
  await visibleHrRetentionCase(actor, caseId);
  return caseTransaction(actor, caseId, async (tx, row) => {
    if (row.status === "CLOSED") throw hrRetentionChanged();
    await tx.hrRetentionCase.update({
      where: { id: row.id },
      data: { status: "HELD", holdReason: input.reason, holdUntil: input.until ? atDay(input.until) : null, heldById: actor.id, heldAt: now },
      select: { id: true }
    });
    // Codes and days only (D10).
    await auditTx(tx, actor.id, "hr.retention_held", HR_RETENTION_CASE_ENTITY, row.id, { caseId: row.id, reason: input.reason, until: input.until }, ipOf(actor));
    const updated = await tx.hrRetentionCase.findUniqueOrThrow({ where: { id: row.id }, select: HR_RETENTION_CASE_SELECT });
    return (await hrRetentionCaseViews(tx, [updated], today))[0];
  });
}

export async function releaseHrRetentionCase(actor: HrActor, caseId: string, now: Date = new Date()): Promise<HrRetentionCaseView> {
  assertHrRetentionConfig(actor);
  await assertHrmsModuleEnabled("core");
  const today = hrChecklistToday(now);
  await visibleHrRetentionCase(actor, caseId);
  return caseTransaction(actor, caseId, async (tx, row) => {
    if (row.status !== "HELD") throw hrRetentionChanged();
    await tx.hrRetentionCase.update({ where: { id: row.id }, data: { status: "OPEN", holdReason: null, holdUntil: null, heldById: null, heldAt: null }, select: { id: true } });
    await auditTx(tx, actor.id, "hr.retention_released", HR_RETENTION_CASE_ENTITY, row.id, { caseId: row.id }, ipOf(actor));
    const updated = await tx.hrRetentionCase.findUniqueOrThrow({ where: { id: row.id }, select: HR_RETENTION_CASE_SELECT });
    return (await hrRetentionCaseViews(tx, [updated], today))[0];
  });
}

const ipOf = (actor: HrActor): AuditProvenance | undefined => (actor.ip ? { ipAddress: actor.ip } : undefined);

/* ------------------------------------------------------------------ *
 * The sweep
 * ------------------------------------------------------------------ */

interface SweepCounts {
  opened: number;
  updated: number;
  closed: number;
}

/** Releases holds whose until-day has passed (conditional per case, so a release by HR meanwhile wins). */
async function releaseExpiredHolds(today: string, counts: SweepCounts): Promise<void> {
  const expired = await prisma.hrRetentionCase.findMany({ where: { status: "HELD", holdUntil: { lt: atDay(today) } }, select: { id: true }, take: SWEEP_BUDGET });
  for (const { id } of expired) {
    try {
      await prisma.$transaction(async (tx) => {
        const { count } = await tx.hrRetentionCase.updateMany({
          where: { id, status: "HELD", holdUntil: { lt: atDay(today) } },
          data: { status: "OPEN", holdReason: null, holdUntil: null, heldById: null, heldAt: null }
        });
        if (count === 1) {
          await auditTx(tx, undefined, "hr.retention_released", HR_RETENTION_CASE_ENTITY, id, { caseId: id, cause: "expired" }, SWEEP_ACTOR);
          counts.updated += 1;
        }
      }, HR_TX_OPTIONS);
    } catch (error) {
      console.error(`${LOG} releasing an expired hold failed for case ${id}: ${errorCodeOf(error)}`);
    }
  }
}

/** One existing case brought up to date (or closed). Every write is a compare-and-set on the status AND lastErasedAt it
 *  planned from (Task 5 review NIT): an erase or a hold that commits between this plan and the write wins, and the
 *  stale plan writes nothing (the next run plans again). */
async function refreshCase(row: HrRetentionCaseRow, today: string, counts: SweepCounts): Promise<void> {
  const unchanged = { id: row.id, status: row.status, lastErasedAt: row.lastErasedAt };
  const subject = hrSubjectOfCase(row);
  const planning = subject ? await planHrErase(prisma, subject, today, { caseRow: row }) : null;
  const gone = planning === null || planning.plan.nextDueOn === null || (row.status === "OPEN" && planning.blockers.includes("ACTIVE"));
  if (gone && row.status === "OPEN") {
    const { count } = await prisma.hrRetentionCase.updateMany({ where: { ...unchanged, status: "OPEN" }, data: { status: "CLOSED", openKey: null, closedAt: new Date() } });
    counts.closed += count;
    return;
  }
  if (!planning || planning.plan.nextDueOn === null) return;
  const nextDueOn = planning.plan.nextDueOn;
  const exitDay = planning.exitDay ?? dayKey(row.exitDay);
  if (nextDueOn === dayKey(row.nextDueOn) && exitDay === dayKey(row.exitDay)) {
    // Touched anyway, so the least recently refreshed cases go first next time.
    await prisma.hrRetentionCase.updateMany({ where: unchanged, data: { nextDueOn: atDay(nextDueOn) } });
    return;
  }
  const { count } = await prisma.hrRetentionCase.updateMany({ where: unchanged, data: { nextDueOn: atDay(nextDueOn), exitDay: atDay(exitDay) } });
  counts.updated += count;
}

/** Opens a case for this subject when its first item falls due within the lookahead; a P2002 means one exists. */
async function openCase(subject: HrEraseSubject, today: string, counts: SweepCounts): Promise<void> {
  const planning = await planHrErase(prisma, subject, today, { caseRow: null });
  if (!planning || planning.blockers.includes("ACTIVE") || planning.plan.nextDueOn === null || planning.exitDay === null) return;
  if (planning.plan.nextDueOn > hrAddDays(today, HR_RETENTION_LOOKAHEAD_DAYS)) return;
  const nextDueOn = planning.plan.nextDueOn;
  const exitDay = planning.exitDay;
  try {
    await prisma.$transaction(async (tx) => {
      const created = await tx.hrRetentionCase.create({
        data: {
          subjectKind: subject.kind,
          subjectUserId: subject.kind === "USER" ? subject.userId : null,
          preJoinerId: subject.kind === "PRE_JOINER" ? subject.preJoinerId : null,
          openKey: hrRetentionOpenKey(subject),
          status: "OPEN",
          exitDay: atDay(exitDay),
          nextDueOn: atDay(nextDueOn)
        },
        select: { id: true }
      });
      await auditTx(tx, undefined, "hr.retention_case_opened", HR_RETENTION_CASE_ENTITY, created.id, { caseId: created.id, subjectKind: subject.kind }, SWEEP_ACTOR);
    }, HR_TX_OPTIONS);
    counts.opened += 1;
  } catch (error) {
    if ((error as { code?: unknown })?.code === "P2002") return;
    throw error;
  }
}

/** The earliest exit day that could have an item due within the lookahead: the shortest period wins. */
async function exitCutoff(today: string, recordYears: number): Promise<string> {
  const types = await prisma.hrDocumentType.findMany({ select: { retentionYearsAfterExit: true } });
  const minYears = Math.min(recordYears, ...types.map((t) => t.retentionYearsAfterExit));
  const horizon = new Date(`${hrAddDays(today, HR_RETENTION_LOOKAHEAD_DAYS)}T00:00:00Z`);
  horizon.setUTCFullYear(horizon.getUTCFullYear() - Math.max(0, minYears));
  return dayKey(horizon);
}

/** Former employees past the cutoff with no open case, nor a closed one for the same exit day. */
async function userCandidates(cutoff: string, take: number): Promise<HrEraseSubject[]> {
  if (take <= 0) return [];
  const completed = await prisma.hrExit.findMany({ where: { status: "COMPLETED", lastWorkingDate: { not: null } }, select: { userId: true, lastWorkingDate: true } });
  const exitDayOf = new Map<string, string>();
  for (const e of completed) {
    const day = dayKey(e.lastWorkingDate as Date);
    const key = e.userId.toLowerCase();
    if (!exitDayOf.has(key) || (exitDayOf.get(key) as string) < day) exitDayOf.set(key, day);
  }
  const people = await prisma.user.findMany({
    where: { isAgent: false, OR: [{ status: "INACTIVE" }, { deletedAt: { not: null } }] },
    select: { id: true, lastWorkingDate: true },
    orderBy: { id: "asc" }
  });
  // The same rule as the anonymiser (review SF2): the LATER of the completed exit's day and User.lastWorkingDate.
  const exitDayFor = (p: { id: string; lastWorkingDate: Date | null }): string | null => {
    const days = [exitDayOf.get(p.id.toLowerCase()), p.lastWorkingDate ? dayKey(p.lastWorkingDate) : undefined].filter((d): d is string => d !== undefined);
    days.sort((a, b) => a.localeCompare(b));
    return days.at(-1) ?? null;
  };
  const exitDayById = new Map(people.map((p) => [p.id.toLowerCase(), exitDayFor(p)]));
  const cases = await prisma.hrRetentionCase.findMany({ where: { subjectKind: "USER" }, select: { subjectUserId: true, status: true, exitDay: true } });
  const skip = new Set<string>();
  for (const c of cases) {
    if (!c.subjectUserId) continue;
    const key = c.subjectUserId.toLowerCase();
    // An open or held case exists; or a closed one for the same exit day (nothing new since that erase).
    if (c.status !== "CLOSED" || exitDayById.get(key) === dayKey(c.exitDay)) skip.add(key);
  }
  const out: HrEraseSubject[] = [];
  for (const p of people) {
    if (out.length >= take) break;
    const exitDay = exitDayById.get(p.id.toLowerCase()) ?? null;
    if (exitDay === null || exitDay > cutoff || skip.has(p.id.toLowerCase())) continue;
    out.push({ kind: "USER", userId: p.id });
  }
  return out;
}

/** Candidates whose 180 days end within the lookahead, not erased, with no case yet. */
async function preJoinerCandidates(today: string, take: number): Promise<HrEraseSubject[]> {
  if (take <= 0) return [];
  const cutoff = atDay(hrAddDays(today, HR_RETENTION_LOOKAHEAD_DAYS - HR_PRE_JOINER_RETENTION_DAYS + 1));
  const rows = await prisma.hrPreJoiner.findMany({
    where: {
      erasedAt: null,
      userId: null,
      OR: [
        { status: "WITHDRAWN", withdrawnAt: { lt: cutoff } },
        { status: { in: ["OFFERED", "ACCEPTED"] }, plannedJoinDate: { lt: cutoff } }
      ]
    },
    select: { id: true },
    orderBy: { id: "asc" }
  });
  const cases = await prisma.hrRetentionCase.findMany({ where: { subjectKind: "PRE_JOINER" }, select: { preJoinerId: true } });
  const has = new Set(cases.flatMap((c) => (c.preJoinerId ? [c.preJoinerId.toLowerCase()] : [])));
  return rows
    .filter((r) => !has.has(r.id.toLowerCase()))
    .slice(0, take)
    .map((r) => ({ kind: "PRE_JOINER", preJoinerId: r.id }));
}

/** D10: the weekly digest, once per ISO week per org, counts only. Returns whether it went. */
async function sendDigest(today: string): Promise<boolean> {
  const due = await prisma.hrRetentionCase.count({ where: { status: "OPEN", nextDueOn: { lte: atDay(today) } } });
  if (due === 0) return false;
  const job = `hr-retention-digest:${requireTenantContext().orgId}`;
  if (!(await claimJobPeriod(job.slice(0, 64), hrIsoWeekKey(today)))) return false;
  const recipients = await loadHrConfigRecipients();
  const title = "Some HR records are due for review";
  const counted = due === 1 ? "1 HR record is past its" : `${due} HR records are past their`;
  const body = `${counted} retention date. Open People > Retention to review them.`;
  for (const r of recipients) {
    try {
      await dispatchNotification({
        userId: r.id,
        category: DIGEST_CATEGORY,
        title,
        body,
        link: DIGEST_LINK,
        metadata: {},
        email: {
          templateKey: DIGEST_CATEGORY,
          vars: { name: r.name, subject: title, message: body },
          fallback: { subject: title, html: templates.hrNotice({ name: r.name, subject: title, message: body, path: DIGEST_LINK }) }
        }
      });
    } catch (error) {
      console.error(`${LOG} a digest notice failed: ${errorCodeOf(error)}`);
    }
  }
  return true;
}

/** One org's sweep (see the header). Does nothing while core is off. */
export async function runHrRetentionSweep(now: Date = new Date()): Promise<{ opened: number; updated: number; closed: number; digestSent: boolean }> {
  const counts: SweepCounts = { opened: 0, updated: 0, closed: 0 };
  // A control-plane read, before any transaction (D1).
  if (!(await isHrmsModuleOn("core"))) return { ...counts, digestSent: false };
  const today = hrChecklistToday(now);
  const { hrRecordRetentionYears } = await getHrmsSettings();
  await releaseExpiredHolds(today, counts);

  let budget = SWEEP_BUDGET;
  const existing = await prisma.hrRetentionCase.findMany({
    where: { status: { in: ["OPEN", "HELD"] } },
    select: HR_RETENTION_CASE_SELECT,
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
    take: budget
  });
  for (const row of existing) {
    try {
      await refreshCase(row, today, counts);
    } catch (error) {
      console.error(`${LOG} refreshing case ${row.id} failed: ${errorCodeOf(error)}`);
    }
  }
  budget -= existing.length;

  const cutoff = await exitCutoff(today, hrRecordRetentionYears);
  const users = await userCandidates(cutoff, budget);
  const candidates = await preJoinerCandidates(today, budget - users.length);
  for (const subject of [...users, ...candidates]) {
    try {
      await openCase(subject, today, counts);
    } catch (error) {
      console.error(`${LOG} opening a case failed: ${errorCodeOf(error)}`);
    }
  }
  const digestSent = await sendDigest(today).catch((error: unknown) => {
    console.error(`${LOG} the weekly digest failed: ${errorCodeOf(error)}`);
    return false;
  });
  return { ...counts, digestSent };
}

/**
 * HRMS phase 6: what each audience reads of an exit (spec 3.8, 3.11; plan 6 D5, D6, D17).
 *
 *   - HrExitSummary (People > Exits rows): NEVER a reason, an interview answer or a request reason.
 *   - HrExitView (hr:view detail): adds the decrypted resignation reason and interview, rehireEligible, the manager, the
 *     timeline, the exit checklist's run id and the actor's `can`. The only reader of reasonEnc / interviewEnc for HR.
 *   - HrMyExitView (the subject): type, status, days and their own resignation reason. Never the interview, a request
 *     reason, rehireEligible or the F&F detail.
 *   - HrTeamExitItem (the current manager): name, type, status and days. Never a reason.
 *
 * The ciphertext columns are TENANT_CLIENT_OMIT: they come back only when a select names them, and they are named in
 * this file only (SEALED_SELECT). AAD: { orgId (tenant context), "HrExit", exit id, "reason" | "interview" }.
 *
 * "TODAY" is the server zone's day (D17): views carry `daysToLastDay`, so the web never reads the browser clock.
 */
import type { HrChangeKind, Prisma } from "@prisma/client";
import {
  hrExitInterviewSchema,
  permissions,
  type HrExitFnfStatus,
  type HrExitInterviewAnswers,
  type HrExitStatus,
  type HrExitSummary,
  type HrExitType,
  type HrExitView,
  type HrMyExitView,
  type HrPersonRef,
  type HrTeamExitItem
} from "@timesheet/shared";
import { serverTimezone } from "../../config/env.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { decryptHrField, encryptHrField, type HrAad } from "../../utils/hr-crypto.js";
import { todayKeyFor } from "../attendance-day-status.js";
import { sameUserId } from "../hr-change/eligibility.js";
import type { HrActor } from "../hr-change/registry.js";
import { HR_CHECKLIST_ACTIVE_HUMAN_WHERE } from "../hr-checklists/checklist-rules.js";
import { HR_EXIT_ENTITY } from "./exit-access.js";
import { hrExitDaysToLastDay } from "./exit-rules.js";

/** D17: "today" for every exit rule is the server zone's day. */
export const hrExitToday = (now: Date = new Date()): string => todayKeyFor(now, null, serverTimezone);

/** A @db.Date column as YYYY-MM-DD (Prisma returns it at UTC midnight). */
export const exitDayKey = (d: Date): string => d.toISOString().slice(0, 10);
const dayOrNull = (d: Date | null): string | null => (d ? exitDayKey(d) : null);
const lower = (id: string) => id.toLowerCase();

/** The exit-scoped request kinds whose pending request an exit shows ("Notice waiver waiting for approval"). */
const EXIT_SCOPED_KINDS: readonly HrChangeKind[] = ["NOTICE_WAIVE", "LWD_CHANGE", "FNF_SIGNOFF"];
/** The kinds that create an exit (D7): a pending one about the person shows on their open exit, for HR only. */
const EXIT_CREATING_KINDS: readonly HrChangeKind[] = ["EXIT_INITIATE", "PROBATION_TERMINATE"];

/** Every plain column a view needs. Never the ciphertext. */
export const EXIT_SELECT = {
  id: true,
  userId: true,
  type: true,
  status: true,
  submittedOn: true,
  submittedById: true,
  recordedById: true,
  noticeDays: true,
  policyLastDay: true,
  proposedLastDay: true,
  lastWorkingDate: true,
  managerAcceptedAt: true,
  managerAcceptedById: true,
  acceptedAt: true,
  acceptedById: true,
  requestId: true,
  makerId: true,
  withdrawnAt: true,
  withdrawnById: true,
  completedAt: true,
  deactivationBlockedAt: true,
  interviewAt: true,
  interviewById: true,
  rehireEligible: true,
  fnfStatus: true,
  fnfHandedOffAt: true,
  fnfHandedOffById: true,
  fnfSignedOffAt: true,
  fnfSignedOffById: true,
  erasedAt: true,
  createdAt: true
} as const satisfies Prisma.HrExitSelect;
export type ExitRow = Prisma.HrExitGetPayload<{ select: typeof EXIT_SELECT }>;

/** D5/D6: the sealed columns, named here and nowhere else. */
const SEALED_SELECT = { reasonEnc: true, interviewEnc: true } as const satisfies Prisma.HrExitSelect;

/* ------------------------------------------------------------------ *
 * The sealed fields
 * ------------------------------------------------------------------ */

export function hrExitAad(exitId: string, field: "reason" | "interview"): HrAad {
  return { orgId: requireTenantContext().orgId, entity: HR_EXIT_ENTITY, id: exitId, field };
}

/** The resignation reason sealed for the row `exitId` (the id is generated BEFORE the insert: the AAD binds it). */
export function sealExitReason(exitId: string, reason: string | null): string | null {
  return reason === null ? null : encryptHrField(reason, hrExitAad(exitId, "reason"));
}

export function sealExitInterview(exitId: string, answers: HrExitInterviewAnswers): string {
  return encryptHrField(JSON.stringify(answers), hrExitAad(exitId, "interview"));
}

function openInterview(exitId: string, sealed: string | null | undefined): HrExitInterviewAnswers | null {
  if (!sealed) return null;
  // Re-parsed with the strict schema: a stored value that no longer fits reads as no interview, never as raw JSON.
  const parsed = hrExitInterviewSchema.safeParse(JSON.parse(decryptHrField(sealed, hrExitAad(exitId, "interview"))));
  return parsed.success ? parsed.data : null;
}

async function readSealed(db: Prisma.TransactionClient, exitId: string): Promise<{ reason: string | null; interview: HrExitInterviewAnswers | null }> {
  const row = await db.hrExit.findUnique({ where: { id: exitId }, select: SEALED_SELECT });
  const reason = row?.reasonEnc ? decryptHrField(row.reasonEnc, hrExitAad(exitId, "reason")) : null;
  return { reason, interview: openInterview(exitId, row?.interviewEnc) };
}

/** The interviews of these exits, decrypted, in one read: for counts of the answers (hr-exit-work/numbers.ts). */
export async function readExitInterviews(db: Prisma.TransactionClient, exitIds: readonly string[]): Promise<Map<string, HrExitInterviewAnswers>> {
  if (exitIds.length === 0) return new Map();
  const rows = await db.hrExit.findMany({ where: { id: { in: [...exitIds] } }, select: { id: true, interviewEnc: true } });
  return new Map(
    rows.flatMap((row) => {
      const interview = openInterview(row.id, row.interviewEnc);
      return interview === null ? [] : [[row.id, interview] as const];
    })
  );
}

/** Both sealed fields, decrypted: Download my data's builder (plan 6 Task 6, D12) writes the reason into both editions and
 *  the interview into the HR edition only. The ciphertext columns stay named in this file alone. */
export async function readExitSealed(db: Prisma.TransactionClient, exitId: string): Promise<{ reason: string | null; interview: HrExitInterviewAnswers | null }> {
  return readSealed(db, exitId);
}

/** The resignation reason only (the subject's own view). */
export async function readExitReason(db: Prisma.TransactionClient, exitId: string): Promise<string | null> {
  return (await readSealed(db, exitId)).reason;
}

/* ------------------------------------------------------------------ *
 * Lookups (batched)
 * ------------------------------------------------------------------ */

const REF_SELECT = { id: true, name: true, avatarUrl: true } as const;

export async function exitPersonRefs(db: Prisma.TransactionClient, ids: readonly (string | null)[]): Promise<Map<string, HrPersonRef>> {
  const wanted = [...new Set(ids.filter((id): id is string => typeof id === "string" && id !== "").map(lower))];
  if (wanted.length === 0) return new Map();
  const users = await db.user.findMany({ where: { id: { in: wanted } }, select: REF_SELECT });
  return new Map(users.map((u) => [lower(u.id), { id: u.id, name: u.name, avatarUrl: u.avatarUrl ?? null }]));
}

/** The pending requests an exit can show (HR's views only, never the subject's): the exit-scoped kinds, and the exit-creating
 *  kinds (EXIT_INITIATE, PROBATION_TERMINATE), which a resignation submitted meanwhile makes fail at approval (D5). */
const SHOWN_REQUEST_KINDS: readonly HrChangeKind[] = [...EXIT_SCOPED_KINDS, ...EXIT_CREATING_KINDS];

/** Whether a pending request of `kind` is about this exit. The request's exit id lives only in its sealed payload, so the match
 *  is by what each kind can be about: a notice waiver a SUBMITTED exit, a last-day change an ACCEPTED one, an F&F sign-off a
 *  handed-off one, an exit-creating request the person's open exit. Never an exit created after the request. */
function requestFitsExit(kind: HrChangeKind, row: ExitRow, requestedAt: Date): boolean {
  if (row.createdAt.getTime() > requestedAt.getTime()) return false;
  switch (kind) {
    case "NOTICE_WAIVE":
      return row.status === "SUBMITTED";
    case "LWD_CHANGE":
      return row.status === "ACCEPTED";
    case "FNF_SIGNOFF":
      return row.fnfStatus === "HANDED_OFF" && (row.status === "ACCEPTED" || row.status === "COMPLETED");
    default:
      return row.status === "SUBMITTED" || row.status === "ACCEPTED";
  }
}

/** Exit id -> the kind of the oldest pending, unexpired request about it (requestFitsExit). One query. */
async function pendingKinds(db: Prisma.TransactionClient, rows: readonly ExitRow[], now: Date): Promise<Map<string, HrChangeKind>> {
  const wanted = [...new Set(rows.map((r) => lower(r.userId)))];
  if (wanted.length === 0) return new Map();
  const requests = await db.hrChangeRequest.findMany({
    where: { kind: { in: [...SHOWN_REQUEST_KINDS] }, status: "PENDING", expiresAt: { gt: now }, subjectUserId: { in: wanted } },
    select: { subjectUserId: true, kind: true, createdAt: true },
    orderBy: { createdAt: "asc" }
  });
  const out = new Map<string, HrChangeKind>();
  for (const row of rows) {
    const hit = requests.find((r) => lower(r.subjectUserId) === lower(row.userId) && requestFitsExit(r.kind, row, r.createdAt));
    if (hit) out.set(row.id, hit.kind);
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * Summaries
 * ------------------------------------------------------------------ */

function summaryOf(row: ExitRow, subject: HrPersonRef, pending: HrChangeKind | null, today: string): HrExitSummary {
  const lastWorkingDate = dayOrNull(row.lastWorkingDate);
  return {
    id: row.id,
    subject,
    type: row.type as HrExitType,
    status: row.status as HrExitStatus,
    submittedOn: exitDayKey(row.submittedOn),
    proposedLastDay: exitDayKey(row.proposedLastDay),
    policyLastDay: dayOrNull(row.policyLastDay),
    lastWorkingDate,
    noticeDays: row.noticeDays,
    managerAccepted: row.managerAcceptedAt !== null,
    fnfStatus: row.fnfStatus as HrExitFnfStatus,
    daysToLastDay: hrExitDaysToLastDay(lastWorkingDate, today),
    pendingRequestKind: pending,
    deactivationBlocked: row.deactivationBlockedAt !== null
  };
}

const unknownPerson = (id: string): HrPersonRef => ({ id, name: "Former user", avatarUrl: null });

/** The list rows: one read of the subjects and one of the pending requests. */
export async function hrExitSummaries(db: Prisma.TransactionClient, rows: readonly ExitRow[], now: Date): Promise<HrExitSummary[]> {
  const today = hrExitToday(now);
  const refs = await exitPersonRefs(db, rows.map((r) => r.userId));
  const pending = await pendingKinds(db, rows, now);
  return rows.map((r) => summaryOf(r, refs.get(lower(r.userId)) ?? unknownPerson(r.userId), pending.get(r.id) ?? null, today));
}

/* ------------------------------------------------------------------ *
 * The HR detail
 * ------------------------------------------------------------------ */

const holds = (actor: Pick<HrActor, "permissions">, key: string) => actor.permissions.includes(key);

/** The subject's current manager as a ref, when that manager is an active human other than the subject. */
async function currentManagerRef(db: Prisma.TransactionClient, userId: string): Promise<HrPersonRef | null> {
  const subject = await db.user.findUnique({ where: { id: userId }, select: { managerId: true } });
  const managerId = subject?.managerId ?? null;
  if (managerId === null || sameUserId(managerId, userId)) return null;
  const m = await db.user.findFirst({ where: { id: managerId, ...HR_CHECKLIST_ACTIVE_HUMAN_WHERE }, select: REF_SELECT });
  return m ? { id: m.id, name: m.name, avatarUrl: m.avatarUrl ?? null } : null;
}

/** D9: the exit's checklist: the newest OFFBOARDING run of the subject created at or after the acceptance. */
async function exitRunId(db: Prisma.TransactionClient, row: ExitRow): Promise<string | null> {
  if (row.acceptedAt === null) return null;
  const run = await db.hrChecklistRun.findFirst({
    where: { kind: "OFFBOARDING", subjectUserId: row.userId, createdAt: { gte: row.acceptedAt } },
    orderBy: { createdAt: "desc" },
    select: { id: true }
  });
  return run?.id ?? null;
}

type TimelineEntry = HrExitView["timeline"][number];

function timelineOf(row: ExitRow, refs: ReadonlyMap<string, HrPersonRef>): TimelineEntry[] {
  const by = (id: string | null) => (id === null ? null : (refs.get(lower(id)) ?? null));
  const entries: Array<{ at: Date | null; label: string; by: HrPersonRef | null }> = [];
  if (row.type === "RESIGNATION") {
    entries.push(
      row.recordedById === null
        ? { at: row.createdAt, label: "Resignation submitted", by: by(row.userId) }
        : { at: row.createdAt, label: "Resignation recorded by HR", by: by(row.recordedById) }
    );
  } else {
    entries.push({ at: row.createdAt, label: "Exit started by HR", by: by(row.makerId) });
  }
  entries.push(
    { at: row.managerAcceptedAt, label: "Accepted by the manager", by: by(row.managerAcceptedById) },
    { at: row.acceptedAt, label: row.requestId === null ? "Accepted by HR" : "Approved", by: by(row.acceptedById) },
    { at: row.withdrawnAt, label: row.acceptedAt === null ? "Withdrawn" : "Rescinded", by: by(row.withdrawnById) },
    { at: row.interviewAt, label: "Exit interview recorded", by: by(row.interviewById) },
    { at: row.fnfHandedOffAt, label: "F&F inputs handed off", by: by(row.fnfHandedOffById) },
    { at: row.fnfSignedOffAt, label: "F&F signed off", by: by(row.fnfSignedOffById) },
    { at: row.deactivationBlockedAt, label: "Deactivation blocked", by: null },
    { at: row.completedAt, label: "Access ended", by: null }
  );
  return entries
    .filter((e): e is { at: Date; label: string; by: HrPersonRef | null } => e.at !== null)
    .sort((a, b) => a.at.getTime() - b.at.getTime())
    .map((e) => ({ at: e.at.toISOString(), day: hrExitToday(e.at), label: e.label, by: e.by }));
}

/** The actor's powers on this exit (D4, D7). The routes and services check again; this only drives the buttons. */
function powersOf(actor: HrActor, summary: HrExitSummary, row: ExitRow, today: string): HrExitView["can"] {
  const manage = holds(actor, permissions.HR_MANAGE);
  const free = summary.pendingRequestKind === null;
  const lastDay = summary.lastWorkingDate;
  const beforeLastDay = lastDay !== null && lastDay >= today;
  // D4: a resignation is undone by hr:manage; an HR-initiated exit only by an hr:approve holder who was not its maker.
  const notMaker = row.makerId === null || !sameUserId(actor.id, row.makerId);
  const rescindPower = row.type === "RESIGNATION" ? manage : holds(actor, permissions.HR_APPROVE) && notMaker;
  return {
    accept: manage && summary.status === "SUBMITTED",
    withdraw: manage && summary.status === "SUBMITTED",
    rescind: summary.status === "ACCEPTED" && beforeLastDay && rescindPower,
    interview: manage && summary.status !== "WITHDRAWN",
    requestNoticeWaiver: manage && free && summary.status === "SUBMITTED" && summary.policyLastDay !== null,
    requestLastDayChange: manage && free && summary.status === "ACCEPTED",
    handOffFnf: manage && (summary.status === "ACCEPTED" || summary.status === "COMPLETED") && summary.fnfStatus === "PENDING",
    requestFnfSignoff: manage && free && summary.fnfStatus === "HANDED_OFF"
  };
}

/** The hr:view detail of one exit row, read through `db`. The caller has already judged the audience (D5). The reason, the
 *  interview and rehireEligible are hr:view's alone (D5, D6, D13): a write response to an hr:manage holder without hr:view gets
 *  them blank, and nothing is decrypted for it. */
export async function hrExitViewOf(db: Prisma.TransactionClient, actor: HrActor, row: ExitRow, now: Date): Promise<HrExitView> {
  const today = hrExitToday(now);
  const [summary] = await hrExitSummaries(db, [row], now);
  const refs = await exitPersonRefs(db, [
    row.userId,
    row.recordedById,
    row.makerId,
    row.managerAcceptedById,
    row.acceptedById,
    row.withdrawnById,
    row.interviewById,
    row.fnfHandedOffById,
    row.fnfSignedOffById
  ]);
  const readsConfidential = holds(actor, permissions.HR_VIEW);
  const sealed = readsConfidential ? await readSealed(db, row.id) : { reason: null, interview: null };
  return {
    ...summary,
    reason: sealed.reason,
    interview: sealed.interview,
    interviewAt: row.interviewAt ? hrExitToday(row.interviewAt) : null,
    rehireEligible: readsConfidential ? row.rehireEligible : null,
    manager: await currentManagerRef(db, row.userId),
    timeline: timelineOf(row, refs),
    checklistRunId: await exitRunId(db, row),
    can: powersOf(actor, summary, row, today)
  };
}

/* ------------------------------------------------------------------ *
 * The subject and the manager
 * ------------------------------------------------------------------ */

/** D5: the subject's own exit. `reason` is their own resignation reason (null for an HR-initiated exit). */
export async function hrMyExitViewOf(db: Prisma.TransactionClient, row: ExitRow, moduleOn: boolean): Promise<HrMyExitView> {
  const resignation = row.type === "RESIGNATION";
  return {
    id: row.id,
    type: row.type as HrExitType,
    status: row.status as HrExitStatus,
    submittedOn: exitDayKey(row.submittedOn),
    proposedLastDay: exitDayKey(row.proposedLastDay),
    policyLastDay: dayOrNull(row.policyLastDay),
    lastWorkingDate: dayOrNull(row.lastWorkingDate),
    noticeDays: row.noticeDays,
    reason: resignation ? await readExitReason(db, row.id) : null,
    can: { withdraw: moduleOn && resignation && row.status === "SUBMITTED" }
  };
}

/** D5: a manager's row. Never a reason. */
export function hrTeamExitItemOf(row: ExitRow, subject: HrPersonRef): HrTeamExitItem {
  return {
    id: row.id,
    subject,
    type: row.type as HrExitType,
    status: row.status as HrExitStatus,
    proposedLastDay: exitDayKey(row.proposedLastDay),
    lastWorkingDate: dayOrNull(row.lastWorkingDate),
    managerAccepted: row.managerAcceptedAt !== null
  };
}

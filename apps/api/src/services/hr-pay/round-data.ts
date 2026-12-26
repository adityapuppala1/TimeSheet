/** Reading a pay review with everything its rules need (programme phase 8 D20): the review, its lines opened, and the facts about their people. */
import type { Prisma } from "@prisma/client";
import { hrPayTotal, type HrPay, type HrPayDecision, type HrPayRoundKind, type HrPayRoundStatus, type HrPayRowProblem } from "@timesheet/shared";
import { sameUserId } from "../hr-change/eligibility.js";
import { openHrText } from "../hr-support/seal.js";
import { waitingPayFor } from "./people.js";
import { dayKey, loadPayRecords, openNote, openPay, payInForce, type PayRecord } from "./records.js";
import { isPayChange, payLineProblem, payRoundHash } from "./round-rules.js";
import { ACTIVE_EMPLOYEE_WHERE } from "../people-visibility.service.js";

type Tx = Prisma.TransactionClient;
const LEAVING = ["SUBMITTED", "ACCEPTED"] as const;

const ROUND = {
  id: true,
  name: true,
  kind: true,
  status: true,
  version: true,
  effectiveFrom: true,
  currency: true,
  cycleId: true,
  departmentIds: true,
  budgetEnc: true,
  overBudgetNoteEnc: true,
  managersPropose: true,
  proposeBy: true,
  askedAt: true,
  createdById: true,
  approvedById: true,
  approvedAt: true
} as const satisfies Prisma.HrPayRoundSelect;
type RoundRow = Prisma.HrPayRoundGetPayload<{ select: typeof ROUND }>;
interface Waiting {
  id: string;
  makerId: string;
  createdAt: Date;
}

export interface PayRound extends Omit<RoundRow, "kind" | "status" | "effectiveFrom" | "proposeBy" | "budgetEnc" | "overBudgetNoteEnc" | "departmentIds"> {
  kind: HrPayRoundKind;
  /** As stored. A DRAFT whose request waits for a decision reads as WAITING. */
  stored: Exclude<HrPayRoundStatus, "WAITING">;
  status: HrPayRoundStatus;
  waiting: Waiting | null;
  effectiveFrom: string;
  proposeBy: string | null;
  budget: number | null;
  overBudgetNote: string;
  departmentIds: string[];
}

/** The requests that wait for a decision, by review. The request is the truth: withdrawn, rejected or expired, the review is a draft again. */
export async function waitingRounds(db: Tx): Promise<Map<string, Waiting>> {
  const rows = await db.hrChangeRequest.findMany({ where: { kind: "PAY_ROUND", status: "PENDING", expiresAt: { gt: new Date() } }, select: { id: true, field: true, makerId: true, createdAt: true } });
  return new Map(rows.map(({ field, ...r }) => [field, r]));
}

export async function loadPayRound(db: Tx, id: string): Promise<PayRound | null> {
  const row = await db.hrPayRound.findUnique({ where: { id }, select: ROUND });
  if (row?.id !== id) return null;
  const waiting = row.status === "DRAFT" ? ((await waitingRounds(db)).get(id) ?? null) : null;
  const { budgetEnc, overBudgetNoteEnc, status, kind, effectiveFrom, proposeBy, departmentIds, ...rest } = row;
  const budget = openHrText("HrPayRound", id, "budget", budgetEnc);
  const stored = status as PayRound["stored"];
  return {
    ...rest,
    kind: kind as HrPayRoundKind,
    stored,
    status: waiting ? "WAITING" : stored,
    waiting,
    effectiveFrom: dayKey(effectiveFrom),
    proposeBy: proposeBy === null ? null : dayKey(proposeBy),
    budget: budget === null ? null : Number(budget),
    overBudgetNote: openHrText("HrPayRound", id, "overBudgetNote", overBudgetNoteEnc) ?? "",
    departmentIds: departmentIds as string[]
  };
}

const LINE = { id: true, roundId: true, userId: true, version: true, baseRecordId: true, decision: true, effectiveFrom: true, payEnc: true, noteEnc: true, designationId: true, writerIds: true, applied: true, leftOut: true, erasedAt: true } as const satisfies Prisma.HrPayRoundLineSelect;
type LineRow = Prisma.HrPayRoundLineGetPayload<{ select: typeof LINE }>;

export interface PayLine extends Omit<LineRow, "decision" | "effectiveFrom" | "payEnc" | "noteEnc" | "writerIds" | "leftOut"> {
  decision: HrPayDecision;
  effectiveFrom: string | null;
  pay: HrPay | null;
  note: string;
  /** Whoever wrote it last stands last. */
  writerIds: string[];
  leftOut: HrPayRowProblem | null;
  /** While it is prepared: the pay in force on the first day. Afterwards: the one it was compared with. */
  current: PayRecord | null;
  currentTotal: number | null;
  managerId: string | null;
  problem: HrPayRowProblem | null;
  /** For a manager: what starts on a later day was taken out (round-access.ts, asManager). */
  hidden?: boolean;
}

/** For a load any live record counts: somebody who has pay already is not loaded again. */
function currentOf(round: Pick<PayRound, "kind" | "effectiveFrom">, records: readonly PayRecord[]): PayRecord | null {
  if (round.kind === "LOAD") return records.find((r) => r.live) ?? null;
  return payInForce(records, round.effectiveFrom);
}

/** What the lines' people are doing now. `judged`: only the records that count are opened; history is never compared with. */
async function peopleFacts(db: Tx, userIds: readonly string[], judged: boolean) {
  const among = { in: [...userIds] };
  const [people, active, records, exits, waiting, designations] = await Promise.all([
    db.user.findMany({ where: { id: among }, select: { id: true, managerId: true } }),
    db.user.findMany({ where: { id: among, ...ACTIVE_EMPLOYEE_WHERE }, select: { id: true } }),
    loadPayRecords(db, userIds, judged ? { liveKey: { not: null } } : {}),
    db.hrExit.findMany({ where: { userId: among, status: { in: [...LEAVING] } }, select: { userId: true } }),
    waitingPayFor(db, userIds),
    db.hrDesignation.findMany({ where: { archivedAt: null }, select: { id: true } })
  ]);
  const byPerson = new Map<string, PayRecord[]>();
  for (const r of records) byPerson.set(r.userId, [...(byPerson.get(r.userId) ?? []), r]);
  return {
    managerOf: new Map(people.map((p) => [p.id, p.managerId])),
    active: new Set(active.map((p) => p.id)),
    leaving: new Set(exits.map((e) => e.userId)),
    inUse: new Set(designations.map((d) => d.id)),
    recordsOf: (userId: string) => byPerson.get(userId) ?? [],
    waiting
  };
}

/** `where` narrows by line. `fresh`: judge the lines as on applying, whatever the status is. */
export async function loadPayLines(db: Tx, round: PayRound, where: Prisma.HrPayRoundLineWhereInput = {}, fresh = false): Promise<PayLine[]> {
  const rows = await db.hrPayRoundLine.findMany({ where: { AND: [{ roundId: round.id }, where] }, select: LINE, orderBy: { id: "asc" } });
  const judged = fresh || round.stored === "DRAFT";
  const facts = await peopleFacts(db, rows.map((r) => r.userId), judged);
  return rows.map(({ payEnc, noteEnc, effectiveFrom, decision: storedDecision, writerIds, leftOut, ...row }) => {
    const own = facts.recordsOf(row.userId);
    const now = currentOf(round, own);
    const pay = openPay("HrPayRoundLine", row.id, payEnc);
    const decision = storedDecision as HrPayDecision;
    const current = judged ? now : (own.find((r) => r.id === row.baseRecordId) ?? null);
    const problem = payLineProblem({
      kind: round.kind,
      decision,
      active: facts.active.has(row.userId),
      leaving: facts.leaving.has(row.userId),
      waiting: facts.waiting.has(row.userId),
      current: now === null ? null : { id: now.id, currency: now.pay.currency, total: now.total },
      baseRecordId: row.baseRecordId,
      currency: round.currency,
      newTotal: pay === null ? null : hrPayTotal(pay),
      designationInUse: row.designationId === null ? null : facts.inUse.has(row.designationId)
    });
    return {
      ...row,
      decision,
      effectiveFrom: effectiveFrom === null ? null : dayKey(effectiveFrom),
      pay,
      note: openNote("HrPayRoundLine", row.id, noteEnc),
      writerIds: writerIds as string[],
      leftOut: leftOut as HrPayRowProblem | null,
      current,
      // Another currency cannot be added up.
      currentTotal: current?.pay.currency === round.currency ? current.total : null,
      managerId: facts.managerOf.get(row.userId) ?? null,
      problem: judged ? problem : null
    };
  });
}

export const hashOf = (round: PayRound, lines: readonly PayLine[]) => payRoundHash(round, lines);

/**
 * Who may not approve this review (D18): everybody in it, whoever prepared it or changed its frame, whoever wrote a line, and whoever sent
 * it before, also when that request was withdrawn, sent back or expired. Who changed the frame is read from the audit, whose row is
 * written in the same transaction as the change.
 */
export async function excludedFromRound(db: Tx, round: Pick<PayRound, "id" | "createdById">, lines: ReadonlyArray<Pick<PayLine, "userId" | "writerIds">>): Promise<string[]> {
  const savers = await db.auditLog.findMany({ where: { entity: "HrPayRound", entityId: round.id, action: "hr.pay_review_updated", actorId: { not: null } }, select: { actorId: true }, distinct: ["actorId"] });
  const senders = await db.hrChangeRequest.findMany({ where: { kind: "PAY_ROUND", field: round.id }, select: { makerId: true }, distinct: ["makerId"] });
  return [...new Set([round.createdById, ...savers.map((s) => s.actorId!), ...senders.map((s) => s.makerId), ...lines.flatMap((l) => [l.userId, ...l.writerIds])])];
}
export const isAmong = (ids: readonly string[], id: string) => ids.some((x) => sameUserId(x, id));
export const changesOf = (lines: readonly PayLine[]) => lines.filter((l) => isPayChange(l.decision));

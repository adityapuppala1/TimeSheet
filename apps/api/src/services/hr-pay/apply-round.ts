/**
 * Writing the records of an approved pay review (programme phase 8 D21), straight after the approval and again hourly while one is
 * unfinished. One transaction a person, 50 lines read at a time: locks are held for one person only, a crash loses nothing, and two
 * replicas cannot write twice (the line is locked and `applied` read again; UNIQUE (roundId, userId) stands behind it).
 *
 * Before each line it looks again, under the person's lock: whoever left, is leaving, or whose pay changed meanwhile is left out, with the
 * reason on the page and a notice to the people who prepared the review.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { forEachInOrder } from "../../utils/in-order.js";
import { auditTx } from "../audit.service.js";
import { sendHrWorkNotice } from "../hr-exit-work/notices.js";
import { isHrUserErased } from "../hr-erased.js";
import { hrOrgBusy } from "../hr-organisation/org-shared.js";
import { hrSubjectTransaction, lockProfileSubject } from "../hr-profile/profile.service.js";
import { addPayRecord, lockPayPerson } from "./records.js";
import { loadPayLines, loadPayRound, type PayLine, type PayRound } from "./round-data.js";
import { applyDuePromotions, tellStartedPay } from "./started.js";

type Tx = Prisma.TransactionClient;
const LOG = "[hr-pay]";
const PAGE = 50;
const OPEN_LINES = { decision: { in: ["RAISE", "PROMOTION"] }, applied: null } satisfies Prisma.HrPayRoundLineWhereInput;

interface Approved {
  round: PayRound;
  approvedById: string;
  submittedById: string;
  requestId: string;
}
async function approvedRound(id: string): Promise<Approved | null> {
  const [round, row] = await Promise.all([loadPayRound(prisma, id), prisma.hrPayRound.findUnique({ where: { id }, select: { requestId: true, submittedById: true } })]);
  if (round?.stored !== "APPLYING" || !round.approvedById || !row?.requestId) return null;
  return { round, approvedById: round.approvedById, submittedById: row.submittedById ?? round.createdById, requestId: row.requestId };
}

const reasonOf = (round: PayRound, line: PayLine) => {
  if (round.kind === "LOAD") return "JOINING";
  return line.decision === "PROMOTION" ? "PROMOTION" : "ANNUAL_REVIEW";
};

async function writeLine(tx: Tx, a: Approved, line: PayLine): Promise<void> {
  const { round } = a;
  if (line.problem !== null || line.pay === null) {
    await tx.hrPayRoundLine.update({ where: { id: line.id }, data: { applied: false, leftOut: line.problem ?? "PAY_CHANGED" }, select: { id: true } });
    return;
  }
  await lockPayPerson(tx, line.userId);
  await addPayRecord(tx, {
    userId: line.userId,
    effectiveFrom: line.effectiveFrom ?? round.effectiveFrom,
    pay: line.pay,
    note: line.note,
    reason: reasonOf(round, line),
    source: round.kind === "LOAD" ? "LOAD" : "ROUND",
    roundId: round.id,
    requestId: a.requestId,
    preparedById: line.writerIds.at(-1) ?? a.submittedById,
    approvedById: a.approvedById
  });
  await tx.hrPayRoundLine.update({ where: { id: line.id }, data: { applied: true }, select: { id: true } });
}

async function applyLine(a: Approved, lineId: string, userId: string): Promise<void> {
  await hrSubjectTransaction(async (tx) => {
    // The person first, as every pay write does; the approver's row for the audit rows.
    await lockProfileSubject(tx, userId, a.approvedById);
    await tx.$queryRaw`SELECT id FROM \`HrPayRoundLine\` WHERE id = ${lineId} FOR UPDATE`;
    const [line] = await loadPayLines(tx, a.round, { id: lineId, ...OPEN_LINES }, true);
    if (!line) return;
    // An erased person has left; their proposal was emptied.
    if (await isHrUserErased(tx, userId)) await tx.hrPayRoundLine.update({ where: { id: line.id }, data: { applied: false, leftOut: "LEFT" }, select: { id: true } });
    else await writeLine(tx, a, line);
  }, hrOrgBusy);
}

/** Once every line is settled. The conditional UPDATE lets one replica finish and tell. */
async function finish(a: Approved): Promise<void> {
  const { id } = a.round;
  if ((await prisma.hrPayRoundLine.count({ where: { roundId: id, ...OPEN_LINES } })) > 0) return;
  const [applied, leftOut] = await Promise.all([prisma.hrPayRoundLine.count({ where: { roundId: id, applied: true } }), prisma.hrPayRoundLine.count({ where: { roundId: id, leftOut: { not: null } } })]);
  const done = await prisma.$transaction(async (tx) => {
    const { count } = await tx.hrPayRound.updateMany({ where: { id, status: "APPLYING" }, data: { status: "DONE", finishedAt: new Date() } });
    if (count > 0) await auditTx(tx, a.approvedById, "hr.pay_review_applied", "HrPayRound", id, { applied, leftOut });
    return count > 0;
  });
  if (!done || leftOut === 0) return;
  const text = leftOut === 1 ? "One line was left out" : `${leftOut} lines were left out`;
  await sendHrWorkNotice([a.submittedById, a.round.createdById], { category: "hr.pay_round", title: "A pay review was applied, but not in full", body: `${text}. Open the pay review to see why.`, link: `/app/people/pay/reviews/${id}` });
}

/** Never throws for one line: it stays unfinished and is tried again in an hour. Returns how many lines failed. */
export async function applyPayRound(id: string): Promise<number> {
  const approved = await approvedRound(id);
  if (!approved) return 0;
  let failed = 0;
  let after = "";
  for (;;) {
    const page = await prisma.hrPayRoundLine.findMany({ where: { roundId: id, ...OPEN_LINES, id: { gt: after } }, select: { id: true, userId: true }, orderBy: { id: "asc" }, take: PAGE });
    if (page.length === 0) break;
    after = page.at(-1)!.id;
    await forEachInOrder(page, async (line) => {
      try {
        await applyLine(approved, line.id, line.userId);
      } catch (error) {
        failed += 1;
        console.error(`${LOG} a line was not applied: ${errorCodeOf(error)}`);
      }
    });
  }
  await finish(approved);
  await applyDuePromotions();
  await tellStartedPay();
  return failed;
}

/** Reviews a crash left unfinished. */
export async function applyOpenRounds(): Promise<number> {
  const open = await prisma.hrPayRound.findMany({ where: { status: "APPLYING" }, select: { id: true }, orderBy: { approvedAt: "asc" } });
  await forEachInOrder(open, async ({ id }) => {
    await applyPayRound(id);
  });
  return open.length;
}

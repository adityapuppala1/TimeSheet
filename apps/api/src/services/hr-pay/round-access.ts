/**
 * Who sees a pay review (programme phase 8 D17, D20): whoever may see pay, all of it but the line about themselves; and, once the managers were
 * asked, a direct manager the lines of their own team, without the budget, a total or another team. Everybody else gets the 404.
 */
import type { Prisma } from "@prisma/client";
import type { HrPaySettingsInput } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { seesRounds, seesTeamPay, type HrPayActor } from "./access.js";
import { payNotFound, payOwnLine } from "./errors.js";
import { dayKey } from "./records.js";
import { loadPayLines, loadPayRound, type PayLine, type PayRound } from "./round-data.js";
import { getHrPaySettings } from "./settings.js";

type Tx = Prisma.TransactionClient;

export interface PayRoundSight {
  round: PayRound;
  settings: HrPaySettingsInput;
  staff: boolean;
  /** Staff who stand in this review: they get no total, and neither change its frame nor send it, or their own raise would follow from the rest. */
  ownLine: boolean;
}
export const wasAsked = (round: Pick<PayRound, "kind" | "managersPropose" | "askedAt">) => round.kind === "REVIEW" && round.managersPropose && round.askedAt !== null;

export async function payRoundSight(actor: HrPayActor, id: string, db: Tx = prisma): Promise<PayRoundSight> {
  const [round, settings] = await Promise.all([loadPayRound(db, id), getHrPaySettings(db)]);
  if (!round) throw payNotFound();
  if (seesRounds(actor, settings)) return { round, settings, staff: true, ownLine: (await db.hrPayRoundLine.count({ where: { roundId: round.id, userId: actor.id } })) > 0 };
  if (!seesTeamPay(actor, settings) || !wasAsked(round)) throw payNotFound();
  const team = await teamIds(actor.id, db);
  if ((await db.hrPayRoundLine.count({ where: { roundId: round.id, userId: { in: team } } })) === 0) throw payNotFound();
  return { round, settings, staff: false, ownLine: false };
}
/** For the frame and for sending it, before anything about the lines or the money is said. */
export function assertNoOwnLine(sight: PayRoundSight): void {
  if (sight.ownLine) throw payOwnLine();
}
export async function payRoundStaff(actor: HrPayActor, id: string, db: Tx = prisma): Promise<PayRoundSight> {
  const sight = await payRoundSight(actor, id, db);
  if (!sight.staff) throw payNotFound();
  return sight;
}

export async function teamIds(managerId: string, db: Tx = prisma): Promise<string[]> {
  return (await db.user.findMany({ where: { managerId, deletedAt: null }, select: { id: true } })).map((u) => u.id).filter((id) => !sameUserId(id, managerId));
}

/** The lines this reader may know of. Nobody reads the proposal about themselves. */
export const readable = (sight: PayRoundSight, actor: HrPayActor, line: Pick<PayLine, "userId" | "managerId">): boolean => {
  if (sameUserId(line.userId, actor.id)) return false;
  return sight.staff || (line.managerId !== null && sameUserId(line.managerId, actor.id));
};

/** While it is prepared; a manager until the last day for proposals. */
export function mayWriteLines(sight: PayRoundSight): boolean {
  if (sight.round.status !== "DRAFT") return false;
  return sight.staff || (sight.round.proposeBy !== null && dayKey(hrToday()) <= sight.round.proposeBy);
}

const APPROVED: ReadonlySet<PayRound["stored"]> = new Set(["APPLYING", "DONE"]);
/**
 * Pure. A manager sees what the person sees, so nothing before its first day: neither a record that starts later, against which this review
 * would raise, nor what was approved here until it counts. The day itself is not said.
 */
export function asManager(line: PayLine, round: Pick<PayRound, "stored" | "effectiveFrom">, today: string): PayLine {
  const later = line.current !== null && line.current.effectiveFrom > today;
  const approved = APPROVED.has(round.stored) && round.effectiveFrom > today;
  if (!later && !approved) return line;
  const nothing = { decision: "OPEN", pay: null, designationId: null, note: "", writerIds: [], problem: null, leftOut: null, applied: null, hidden: true } as const;
  return { ...line, ...nothing, writerIds: [], ...(later ? { current: null, currentTotal: null } : {}) };
}

export async function readableLines(actor: HrPayActor, sight: PayRoundSight, db: Tx = prisma, where: Prisma.HrPayRoundLineWhereInput = {}): Promise<PayLine[]> {
  // Narrowed in the database: the pay of the others is not opened for nothing.
  const userId = sight.staff ? { not: actor.id } : { in: await teamIds(actor.id, db) };
  const lines = (await loadPayLines(db, sight.round, { AND: [{ userId }, where] })).filter((l) => readable(sight, actor, l));
  if (sight.staff) return lines;
  const today = dayKey(hrToday());
  return lines.map((l) => asManager(l, sight.round, today));
}

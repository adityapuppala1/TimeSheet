/** What positions, requisitions and the approval engine share about a position (programme phase 2 D7, D10): refusals, locks, codes. */
import type { Prisma } from "@prisma/client";
import { AppError } from "../../middleware/error.js";
import { hrChecklistToday } from "../hr-checklists/run-views.js";
import { hrVacancyOf, type HrHolderFacts } from "./position-rules.js";
import { ACTIVE_EMPLOYEE_WHERE } from "../people-visibility.service.js";

type Tx = Prisma.TransactionClient;

/* Fixed texts, stable codes; none quotes what was typed. */
export const positionNotFound = () => new AppError(404, "This position was not found.", { code: "HR_POSITION_NOT_FOUND" });
export const positionInvalid = (message: string) => new AppError(422, message, { code: "HR_POSITION_INVALID" });
export const positionState = (message: string) => new AppError(409, message, { code: "HR_POSITION_STATE" });
export const positionInUse = (message: string) => new AppError(409, message, { code: "HR_POSITION_IN_USE" });
export const positionNotAvailable = () => new AppError(409, "This position is not open for hiring. Choose a vacant, open position without another requisition.", { code: "HR_POSITION_NOT_AVAILABLE" });

/** Today in the workspace's server zone, as a DATE column holds it. */
export const hrToday = () => new Date(`${hrChecklistToday()}T00:00:00.000Z`);

export async function lockHrPosition(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM \`HrPosition\` WHERE id = ${id} FOR UPDATE`;
  return tx.hrPosition.findUnique({ where: { id } });
}

export async function loadHrHolders(db: Tx, ids: Iterable<string | null>): Promise<Map<string, HrHolderFacts>> {
  const wanted = [...new Set([...ids].filter((id): id is string => id !== null))];
  if (wanted.length === 0) return new Map();
  const [rows, active] = await Promise.all([
    db.user.findMany({ where: { id: { in: wanted } }, select: { id: true, lastWorkingDate: true } }),
    db.user.findMany({ where: { id: { in: wanted }, ...ACTIVE_EMPLOYEE_WHERE }, select: { id: true } })
  ]);
  const live = new Set(active.map((r) => r.id));
  return new Map(rows.map((r) => [r.id, { active: live.has(r.id), lastWorkingDate: r.lastWorkingDate ?? null }]));
}

/** OPEN and vacant. Call it with the position locked. Another open requisition is refused by HrRequisition.openKey. */
export async function isHrPositionAvailable(db: Tx, id: string): Promise<boolean> {
  const row = await db.hrPosition.findUnique({ where: { id }, select: { status: true, holderId: true, vacantSince: true } });
  if (!row) return false;
  const holders = await loadHrHolders(db, [row.holderId]);
  return hrVacancyOf(row, holders.get(row.holderId ?? "")).vacant;
}

const PREFIX = { POSITION: "POS", REQUISITION: "REQ", JOB: "JOB", OFFER: "OFR", CASE: "HRC", EXPENSE: "EXP", EXPENSE_BATCH: "EXB", LETTER: "LTR" } as const;

/** The next codes of a series. The increment holds the counter row until the transaction ends, so no two creates share a code. */
export async function nextHrCodes(tx: Tx, scope: keyof typeof PREFIX, count = 1): Promise<string[]> {
  const { nextNumber } = await tx.hrCodeCounter.upsert({ where: { scope }, create: { scope, nextNumber: 1 + count }, update: { nextNumber: { increment: count } }, select: { nextNumber: true } });
  return Array.from({ length: count }, (_, i) => `${PREFIX[scope]}-${String(nextNumber - count + i).padStart(4, "0")}`);
}

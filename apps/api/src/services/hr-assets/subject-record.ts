/** What the anonymiser and Download my data do with the equipment somebody had (programme phase 5 D33): texts go, ids and days stay. */
import type { Prisma } from "@prisma/client";
import { HR_ASSET_CONDITION_LABELS, type HrAssetCondition, type HrAssetEventKind } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";

type Tx = Prisma.TransactionClient;

/** Moves of an asset whose note is about whoever had it. */
const HOLDER_MOVES: readonly HrAssetEventKind[] = ["ISSUED", "RETURNED", "REPAIR", "LOST", "CONFIRMED", "PROBLEM"];
/** The entry of an issue is written in its transaction, a moment before or after it. */
const SAME_MOVE_MS = 5_000;

/** The history between the day they got it and the next time it was issued. */
async function holderEvents(db: Tx, issues: readonly { assetId: string; createdAt: Date }[]): Promise<string[]> {
  const assetIds = [...new Set(issues.map((i) => i.assetId))];
  if (assetIds.length === 0) return [];
  const [events, all] = await Promise.all([
    db.hrAssetEvent.findMany({ where: { assetId: { in: assetIds }, kind: { in: [...HOLDER_MOVES] }, note: { not: "" } }, select: { id: true, assetId: true, at: true } }),
    db.hrAssetIssue.findMany({ where: { assetId: { in: assetIds } }, select: { assetId: true, createdAt: true } })
  ]);
  const during = (event: { assetId: string; at: Date }, issue: { assetId: string; createdAt: Date }) => {
    if (event.assetId !== issue.assetId || event.at.getTime() < issue.createdAt.getTime() - SAME_MOVE_MS) return false;
    const next = Math.min(...all.filter((a) => a.assetId === issue.assetId && a.createdAt > issue.createdAt).map((a) => a.createdAt.getTime()));
    return event.at.getTime() < next - SAME_MOVE_MS;
  };
  return events.filter((e) => issues.some((i) => during(e, i))).map((e) => e.id);
}

/** "issue:<id>" and "event:<id>" that still hold text. */
export async function assetEraseItems(db: Tx, userId: string): Promise<string[]> {
  const issues = await db.hrAssetIssue.findMany({ where: { userId }, select: { id: true, assetId: true, createdAt: true, note: true, confirmNote: true } });
  const events = await holderEvents(db, issues);
  return [...issues.filter((i) => i.note !== "" || i.confirmNote !== "").map((i) => `issue:${i.id}`), ...events.map((id) => `event:${id}`)];
}

export async function eraseAssetsTx(tx: Tx, rowIds: readonly string[]): Promise<void> {
  const idsOf = (kind: string) => ({ id: { in: rowIds.filter((r) => r.startsWith(`${kind}:`)).map((r) => r.slice(kind.length + 1)) } });
  await tx.hrAssetIssue.updateMany({ where: idsOf("issue"), data: { note: "", confirmNote: "" } });
  await tx.hrAssetEvent.updateMany({ where: idsOf("event"), data: { note: "" } });
}

export const ASSET_EXPORT_KEYS = ["code", "type", "model", "serial", "issuedOn", "conditionOut", "note", "dueBackOn", "confirmed", "confirmedOn", "confirmNote", "returnedOn", "conditionIn"] as const;
const CONFIRMED: Record<string, string> = { WAITING: "Not yet", CONFIRMED: "Yes", PROBLEM: "Something was not right" };
const day = (at: Date | null) => at?.toISOString().slice(0, 10) ?? null;
const conditionOf = (c: string | null) => (c === null ? null : HR_ASSET_CONDITION_LABELS[c as HrAssetCondition]);

/** Everything they were given, returned or not. Never the cost, which is not theirs to know. */
export async function assetsForExport(userId: string): Promise<Record<(typeof ASSET_EXPORT_KEYS)[number], string | null>[]> {
  const issues = await prisma.hrAssetIssue.findMany({ where: { userId }, orderBy: [{ issuedOn: "asc" }, { createdAt: "asc" }] });
  const assets = await prisma.hrAsset.findMany({ where: { id: { in: issues.map((i) => i.assetId) } }, select: { id: true, code: true, model: true, serial: true, typeId: true } });
  const types = await prisma.hrAssetType.findMany({ where: { id: { in: assets.map((a) => a.typeId) } }, select: { id: true, name: true } });
  return issues.map((i) => {
    const asset = assets.find((a) => a.id === i.assetId);
    return {
      code: asset?.code ?? null,
      type: types.find((t) => t.id === asset?.typeId)?.name ?? null,
      model: asset?.model || null,
      serial: asset?.serial || null,
      issuedOn: day(i.issuedOn),
      conditionOut: conditionOf(i.conditionOut),
      note: i.note || null,
      dueBackOn: day(i.dueBackOn),
      confirmed: CONFIRMED[i.confirmState] ?? null,
      confirmedOn: day(i.confirmedAt),
      confirmNote: i.confirmNote || null,
      returnedOn: day(i.returnedOn),
      conditionIn: conditionOf(i.conditionIn)
    };
  });
}

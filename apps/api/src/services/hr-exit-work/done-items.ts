/** What is finished in each clearance area since the exit was accepted, for the ticked lines of the page. Decides nothing. */
import type { Prisma } from "@prisma/client";
import { HR_CLEARANCE_CHECK_LABELS, type HrClearanceArea, type HrClearanceCheck, type HrClearanceItem, type HrExitReturnedAsset } from "@timesheet/shared";
import { claimViewerOf, visibleClaims } from "../hr-expenses/access.js";
import { dayOf, momentDate, type ExitSight } from "./access.js";
import { hrHandoverLeft } from "./handover-left.js";
import { dayAndMonth } from "./open-items.js";
import type { HrExitActor } from "./settings.js";

type Tx = Prisma.TransactionClient;
type Items = Map<HrClearanceArea, HrClearanceItem[]>;
const LINES = 50;

async function doneTasks(db: Tx, sight: ExitSight): Promise<Items> {
  const run = await db.hrChecklistRun.findFirst({ where: { kind: "OFFBOARDING", subjectUserId: sight.exit.userId, status: { in: ["OPEN", "DONE"] } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true } });
  if (!run) return new Map();
  const tasks = await db.hrChecklistTask.findMany({ where: { runId: run.id, status: "DONE" }, orderBy: [{ doneAt: "asc" }, { sortOrder: "asc" }], select: { id: true, title: true, ownerRole: true, action: true, doneAt: true } });
  const items: Items = new Map();
  for (const t of tasks.filter((task) => task.action !== "CLEARANCE")) {
    const area = t.ownerRole as HrClearanceArea;
    const link = sight.hr ? `/app/people/checklists/${run.id}` : null;
    items.set(area, [...(items.get(area) ?? []), { kind: "TASK", id: t.id, label: t.title, detail: t.doneAt ? `Done ${dayAndMonth(momentDate(t.doneAt))}` : "Done", link }]);
  }
  return items;
}

/** The day the exit was accepted: what came back before has nothing to do with leaving. */
const acceptedDay = (sight: ExitSight) => (sight.exit.acceptedAt === null ? sight.exit.lastWorkingDate : momentDate(sight.exit.acceptedAt));

/** Also for the equipment card, beside what is still to return. */
export async function returnedEquipment(db: Tx, sight: ExitSight): Promise<HrExitReturnedAsset[]> {
  const issues = await db.hrAssetIssue.findMany({ where: { userId: sight.exit.userId, openKey: null, returnedOn: { gte: acceptedDay(sight) } }, orderBy: [{ returnedOn: "asc" }, { id: "asc" }], take: LINES, select: { id: true, assetId: true, returnedOn: true } });
  const assets = await db.hrAsset.findMany({ where: { id: { in: issues.map((i) => i.assetId) } }, select: { id: true, code: true, model: true, typeId: true } });
  const types = await db.hrAssetType.findMany({ where: { id: { in: assets.map((a) => a.typeId) } }, select: { id: true, name: true } });
  return issues.map((i) => {
    const asset = assets.find((a) => a.id === i.assetId);
    return { id: i.id, code: asset?.code ?? "", type: types.find((t) => t.id === asset?.typeId)?.name ?? "Equipment", model: asset?.model ?? "", returnedOn: dayOf(i.returnedOn!) };
  });
}

async function returnedAssets(db: Tx, sight: ExitSight): Promise<HrClearanceItem[]> {
  const items = await returnedEquipment(db, sight);
  return items.map((i) => ({ kind: "ASSETS", id: i.id, label: `${i.type} ${i.code}`.trim(), detail: `Returned ${dayAndMonth(new Date(i.returnedOn))}`, link: null }));
}

/** Without the amount: a paid claim is only named here. */
async function paidClaims(db: Tx, viewer: HrExitActor, sight: ExitSight, since: Date): Promise<HrClearanceItem[]> {
  const claims = await db.hrExpenseClaim.findMany({ where: { personId: sight.exit.userId, status: "PAID", erasedAt: null, paidAt: { gte: since } }, orderBy: { code: "asc" }, take: LINES, select: { id: true, code: true, status: true, personId: true, paidAt: true } });
  if (claims.length === 0) return [];
  const visible = new Set((await visibleClaims(db, await claimViewerOf(viewer), claims)).map((c) => c.id));
  return claims.map((c) => ({ kind: "EXPENSES", id: c.id, label: c.code, detail: `Paid ${dayAndMonth(momentDate(c.paidAt!))}`, link: visible.has(c.id) ? `/app/expenses/${c.id}` : null }));
}

async function handedOver(db: Tx, sight: ExitSight): Promise<HrClearanceItem[]> {
  const count = await db.hrExitHandover.count({ where: { exitId: sight.exit.id, doneAt: { not: null } } });
  if (count === 0) return [];
  const link = sight.hr || sight.manager ? `/app/exit-work/${sight.exit.id}/handover` : null;
  const things = count === 1 ? "1 thing" : `${count} things`;
  const left = (await hrHandoverLeft(db, [{ exitId: sight.exit.id, userId: sight.exit.userId }])).get(sight.exit.userId) ?? 0;
  const said = left === 0 ? { label: HR_CLEARANCE_CHECK_LABELS.HANDOVER, detail: things } : { label: `${things} handed over`, detail: "" };
  return [{ kind: "HANDOVER", id: sight.exit.id, ...said, link }];
}

export async function loadDoneItems(db: Tx, viewer: HrExitActor, sight: ExitSight, areas: readonly HrClearanceArea[]): Promise<Items> {
  const wanted = (sight.rules?.areas ?? []).filter((a) => areas.includes(a.area));
  if (wanted.length === 0) return new Map();
  const since = acceptedDay(sight);
  const tasks = await doneTasks(db, sight);
  const checks: Record<HrClearanceCheck, () => Promise<HrClearanceItem[]>> = {
    HANDOVER: () => handedOver(db, sight),
    ASSETS: () => returnedAssets(db, sight),
    EXPENSES: () => paidClaims(db, viewer, sight, since)
  };
  const items: Items = new Map();
  for (const { area, checks: own } of wanted) {
    const found: HrClearanceItem[] = [];
    for (const check of own) found.push(...(await checks[check]()));
    items.set(area, [...found, ...(tasks.get(area) ?? [])]);
  }
  return items;
}

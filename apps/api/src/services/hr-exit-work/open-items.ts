/**
 * What is still open in each clearance area (programme phase 8 D7), read live: the area's unfinished exit checklist tasks that are due by
 * the last working day, and the checks its settings give it. Nothing is stored, so a returned laptop disappears by itself.
 */
import type { Prisma } from "@prisma/client";
import type { HrClearanceArea, HrClearanceCheck, HrClearanceItem } from "@timesheet/shared";
import { hrAssetAccessOf } from "../hr-assets/access.js";
import { claimViewerOf, visibleClaims } from "../hr-expenses/access.js";
import { moneyText, showMoney } from "../hr-expenses/money.js";
import type { ExitSight } from "./access.js";
import { hrHandoverLeft } from "./handover-left.js";
import type { HrExitActor } from "./settings.js";

type Tx = Prisma.TransactionClient;

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;
/** "21 December". */
export const dayAndMonth = (d: Date) => `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;

type Items = Map<HrClearanceArea, HrClearanceItem[]>;

/** The open tasks of the exit's own checklist by owner role. The clearance task itself is what this answers. */
async function taskItems(db: Tx, sight: ExitSight): Promise<Items> {
  const { exit } = sight;
  const run = await db.hrChecklistRun.findFirst({
    where: { kind: "OFFBOARDING", subjectUserId: exit.userId, status: "OPEN" },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true }
  });
  if (!run) return new Map();
  const tasks = await db.hrChecklistTask.findMany({
    where: { runId: run.id, status: { in: ["TODO", "BLOCKED"] }, dueDate: { lte: exit.lastWorkingDate } },
    orderBy: [{ dueDate: "asc" }, { sortOrder: "asc" }],
    select: { id: true, title: true, dueDate: true, ownerRole: true, action: true }
  });
  const items: Items = new Map();
  for (const t of tasks.filter((task) => task.action !== "CLEARANCE")) {
    const area = t.ownerRole as HrClearanceArea;
    const link = sight.hr ? `/app/people/checklists/${run.id}` : null;
    items.set(area, [...(items.get(area) ?? []), { kind: "TASK", id: t.id, label: t.title, detail: `Due ${dayAndMonth(t.dueDate)}`, link }]);
  }
  return items;
}

async function assetItems(db: Tx, viewer: HrExitActor, sight: ExitSight): Promise<HrClearanceItem[]> {
  const issues = await db.hrAssetIssue.findMany({ where: { userId: sight.exit.userId, openKey: { not: null } }, select: { assetId: true } });
  if (issues.length === 0) return [];
  const assets = await db.hrAsset.findMany({ where: { id: { in: issues.map((i) => i.assetId) } }, orderBy: { code: "asc" }, select: { id: true, code: true, model: true, typeId: true } });
  const types = await db.hrAssetType.findMany({ where: { id: { in: assets.map((a) => a.typeId) } }, select: { id: true, name: true } });
  const opens = (await hrAssetAccessOf(viewer)) !== null;
  return assets.map((a) => ({ kind: "ASSETS", id: a.id, label: `${types.find((t) => t.id === a.typeId)?.name ?? "Equipment"} ${a.code}`, detail: a.model, link: opens ? `/app/people/assets/${a.id}` : null }));
}

const CLAIM_WORDS: Record<string, string> = { DRAFT: "draft, not sent", PENDING: "waiting for approval", APPROVED: "approved, not paid" };

/** The amount only for who may open the claim. */
async function expenseItems(db: Tx, viewer: HrExitActor, sight: ExitSight): Promise<HrClearanceItem[]> {
  const claims = await db.hrExpenseClaim.findMany({
    where: { personId: sight.exit.userId, status: { in: Object.keys(CLAIM_WORDS) }, erasedAt: null },
    orderBy: { code: "asc" },
    select: { id: true, code: true, status: true, personId: true, currency: true, total: true }
  });
  if (claims.length === 0) return [];
  const visible = new Set((await visibleClaims(db, await claimViewerOf(viewer), claims)).map((c) => c.id));
  return claims.map((c) => {
    const words = CLAIM_WORDS[c.status];
    const shown = visible.has(c.id);
    const amount = shown && c.total !== null ? `${showMoney(moneyText(c.total, c.currency), c.currency)}, ` : "";
    return { kind: "EXPENSES", id: c.id, label: c.code, detail: amount === "" ? words[0].toUpperCase() + words.slice(1) : amount + words, link: shown ? `/app/expenses/${c.id}` : null };
  });
}

async function handoverItems(db: Tx, sight: ExitSight): Promise<HrClearanceItem[]> {
  const left = (await hrHandoverLeft(db, [{ exitId: sight.exit.id, userId: sight.exit.userId }])).get(sight.exit.userId) ?? 0;
  if (left === 0) return [];
  const opens = sight.hr || sight.manager;
  return [{ kind: "HANDOVER", id: sight.exit.id, label: left === 1 ? "1 thing to hand over" : `${left} things to hand over`, detail: "Tickets, projects, team members and approvals", link: opens ? `/app/exit-work/${sight.exit.id}/handover` : null }];
}

/** Only for the areas asked for. `viewer` decides links and amounts, never whether something counts as open. */
export async function loadOpenItems(db: Tx, viewer: HrExitActor, sight: ExitSight, areas: readonly HrClearanceArea[]): Promise<Items> {
  const wanted = (sight.rules?.areas ?? []).filter((a) => areas.includes(a.area));
  if (wanted.length === 0) return new Map();
  const tasks = await taskItems(db, sight);
  const checks: Record<HrClearanceCheck, () => Promise<HrClearanceItem[]>> = {
    HANDOVER: () => handoverItems(db, sight),
    ASSETS: () => assetItems(db, viewer, sight),
    EXPENSES: () => expenseItems(db, viewer, sight)
  };
  const items: Items = new Map();
  // One after the other: inside a transaction the client runs one statement at a time.
  for (const { area, checks: own } of wanted) {
    const found: HrClearanceItem[] = [];
    for (const check of own) found.push(...(await checks[check]()));
    items.set(area, [...found, ...(tasks.get(area) ?? [])]);
  }
  return items;
}


/** The asset register as the API shows it (programme phase 5 D23, D25, D28, D30): plain rules on the workspace's days, no AI. */
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import {
  HR_ASSET_CONDITION_LABELS,
  HR_ASSET_PAGE_SIZE,
  HR_ASSET_STATUS_LABELS,
  hrAssetListViews,
  type HrAssetCondition,
  type HrAssetConfirmState,
  type HrAssetEventKind,
  type HrAssetIssueView,
  type HrAssetList,
  type HrAssetListView,
  type HrAssetNumbers,
  type HrAssetRow,
  type HrAssetStatus,
  type HrAssetView,
  type HrMyAssets,
  type HrOrgPerson,
  type HrPayCurrency,
  type HrPersonAssets
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { CSV_EOL, csvCell, UTF8_BOM } from "../../utils/csv.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { audit } from "../audit.service.js";
import { hrOrgPersonOf, ipOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { HR_ASSET_ENTITY, hrAssetAccessOf, hrAssetCan, hrAssetNotFound, hrAssetReader, type HrAssetAccess, type HrAssetRecord } from "./access.js";
import { countAssetsWithLeavers, loadHrAssetHolders, type HrHolders } from "./holders.js";
import { getHrAssetSettings, hrAssetPackOf, type HrAssetSettings } from "./settings.js";
import { EMPLOYEE_WHERE } from "../people-visibility.service.js";

type Tx = Prisma.TransactionClient;
type Where = Prisma.HrAssetWhereInput;
export type HrAssetIssueRecord = Prisma.HrAssetIssueGetPayload<object>;

const DAY_MS = 86_400_000;
const daysFrom = (date: Date, days: number) => new Date(date.getTime() + days * DAY_MS);
const dayOf = (date: Date) => date.toISOString().slice(0, 10);
const dayOrNull = (date: Date | null) => (date === null ? null : dayOf(date));

function warrantyOf(endsOn: Date | null, today: Date, warrantyDays: number): HrAssetRow["warranty"] {
  if (endsOn === null) return "NONE";
  if (endsOn < today) return "ENDED";
  return endsOn <= daysFrom(today, warrantyDays) ? "ENDING" : "OK";
}

function overdueOf(issue: HrAssetIssueRecord | undefined, holders: HrHolders, today: Date): HrAssetRow["overdue"] {
  if (!issue) return null;
  if (holders.left(issue.userId)) return "LEFT";
  return issue.dueBackOn !== null && issue.dueBackOn < today ? "LOAN" : null;
}

function issueViewOf(issue: HrAssetIssueRecord, holders: HrHolders, people: ReadonlyMap<string, HrOrgPerson>): HrAssetIssueView {
  return {
    id: issue.id,
    holder: holders.of({ userId: issue.userId, preJoinerId: null })!,
    issuedOn: dayOf(issue.issuedOn),
    issuedBy: hrOrgPersonOf(people, issue.issuedById),
    conditionOut: issue.conditionOut as HrAssetCondition,
    note: issue.note,
    dueBackOn: dayOrNull(issue.dueBackOn),
    confirm: { state: issue.confirmState as HrAssetConfirmState, at: issue.confirmedAt?.toISOString() ?? null, note: issue.confirmNote },
    returnedOn: dayOrNull(issue.returnedOn),
    receivedBy: hrOrgPersonOf(people, issue.receivedById),
    conditionIn: issue.conditionIn as HrAssetCondition | null,
    ended: issue.ended as HrAssetIssueView["ended"]
  };
}

type Can = HrAssetRow["can"];
interface RowContext {
  settings: Pick<HrAssetSettings, "warrantyDays">;
  can: (status: HrAssetStatus) => Can;
}
interface Rows {
  rows: HrAssetRow[];
  issueOf: Map<string, HrAssetIssueRecord>;
  holders: HrHolders;
}

async function rowsOf(db: Tx, assets: readonly HrAssetRecord[], { settings, can }: RowContext): Promise<Rows> {
  const today = hrToday();
  const [issues, types, sites] = await Promise.all([
    db.hrAssetIssue.findMany({ where: { openKey: { in: assets.map((a) => a.id) } } }),
    db.hrAssetType.findMany({ where: { id: { in: [...new Set(assets.map((a) => a.typeId))] } }, select: { id: true, name: true } }),
    db.attendanceSite.findMany({ where: { id: { in: [...new Set(assets.flatMap((a) => a.siteId ?? []))] } }, select: { id: true, name: true } })
  ]);
  const issueOf = new Map(issues.map((i) => [i.assetId, i]));
  const holders = await loadHrAssetHolders(db, [...issues.map((i) => ({ userId: i.userId, preJoinerId: null })), ...assets.map((a) => ({ userId: a.reservedUserId, preJoinerId: a.reservedPreJoinerId }))]);
  const rows = assets.map((asset): HrAssetRow => {
    const status = asset.status as HrAssetStatus;
    const issue = issueOf.get(asset.id);
    return {
      id: asset.id,
      code: asset.code,
      type: types.find((t) => t.id === asset.typeId) ?? { id: asset.typeId, name: "Removed type" },
      model: asset.model,
      condition: asset.condition as HrAssetCondition,
      status,
      holder: holders.of(issue ? { userId: issue.userId, preJoinerId: null } : { userId: asset.reservedUserId, preJoinerId: asset.reservedPreJoinerId }),
      site: sites.find((s) => s.id === asset.siteId) ?? null,
      warrantyEndsOn: dayOrNull(asset.warrantyEndsOn),
      warranty: warrantyOf(asset.warrantyEndsOn, today, settings.warrantyDays),
      overdue: overdueOf(issue, holders, today),
      can: can(status)
    };
  });
  return { rows, issueOf, holders };
}

const contextOf = (access: HrAssetAccess): RowContext => ({ settings: access.settings, can: (status) => hrAssetCan(access, status) });

/* ---------- One asset ---------- */

/** What an asset that was reserved or issued once has in its history: such a one is retired, never deleted. */
export const HR_ASSET_PLAIN_EVENTS: readonly HrAssetEventKind[] = ["ADDED", "IMPORTED", "EDITED"];

export async function hrAssetViewOf(access: HrAssetAccess, id: string, db: Tx = prisma): Promise<HrAssetView> {
  const asset = await db.hrAsset.findUnique({ where: { id } });
  if (!asset) throw hrAssetNotFound();
  const [{ rows }, issues, events] = await Promise.all([
    rowsOf(db, [asset], contextOf(access)),
    db.hrAssetIssue.findMany({ where: { assetId: id }, orderBy: [{ issuedOn: "desc" }, { createdAt: "desc" }, { id: "desc" }] }),
    db.hrAssetEvent.findMany({ where: { assetId: id }, orderBy: [{ at: "desc" }, { id: "desc" }] })
  ]);
  const [holders, people] = await Promise.all([
    loadHrAssetHolders(db, issues.map((i) => ({ userId: i.userId, preJoinerId: null }))),
    loadHrOrgPeople(db, [...issues.flatMap((i) => [i.issuedById, i.receivedById]), ...events.map((e) => e.byId)])
  ]);
  const views = issues.map((i) => ({ open: i.openKey !== null, view: issueViewOf(i, holders, people) }));
  const [row] = rows;
  return {
    ...row,
    seen: asset.version,
    serial: asset.serial,
    purchasedOn: dayOrNull(asset.purchasedOn),
    cost: access.seeCost ? asset.cost : null,
    currency: asset.currency as HrPayCurrency,
    note: asset.note,
    issue: views.find((v) => v.open)?.view ?? null,
    earlier: views.filter((v) => !v.open).map((v) => v.view),
    history: events.map((e) => ({ kind: e.kind as HrAssetEventKind, at: e.at.toISOString(), by: hrOrgPersonOf(people, e.byId), note: e.note })),
    can: { ...row.can, edit: access.work && access.on, remove: access.work && access.on && events.every((e) => HR_ASSET_PLAIN_EVENTS.includes(e.kind as HrAssetEventKind)), seeCost: access.seeCost }
  };
}

export const getHrAsset = async (viewer: HrHiringActor, id: string): Promise<HrAssetView> => hrAssetViewOf(await hrAssetReader(viewer), id);

/* ---------- The list ---------- */

const filters = {
  view: z.enum(hrAssetListViews).default("ALL"),
  typeId: z.string().max(191).default(""),
  siteId: z.string().max(191).default(""),
  q: z.string().trim().max(100).default("")
};
const listQuery = z.strictObject({ ...filters, page: z.string().regex(/^[1-9]\d{0,5}$/).default("1") });
const exportQuery = z.strictObject(filters);
type Filters = z.infer<typeof exportQuery>;

interface OpenIssue {
  assetId: string;
  userId: string;
  dueBackOn: Date | null;
  confirmState: string;
}
/** Every open issue, with who has left: what the numbers and the lists about people are made of. */
async function openIssues() {
  const open: OpenIssue[] = await prisma.hrAssetIssue.findMany({ where: { openKey: { not: null } }, select: { assetId: true, userId: true, dueBackOn: true, confirmState: true } });
  const holders = await loadHrAssetHolders(prisma, open.map((i) => ({ userId: i.userId, preJoinerId: null })));
  return { open, left: open.filter((i) => holders.left(i.userId)) };
}

const warrantyWhere = (settings: HrAssetSettings): Where => ({ warrantyEndsOn: { not: null, lte: daysFrom(hrToday(), settings.warrantyDays) }, status: { notIn: ["RETIRED", "LOST"] } });

function viewWhere(view: HrAssetListView, settings: HrAssetSettings, { open, left }: Awaited<ReturnType<typeof openIssues>>): Where {
  const today = hrToday();
  switch (view) {
    case "ALL":
      return {};
    case "WARRANTY":
      return warrantyWhere(settings);
    case "LEAVERS":
      return { id: { in: left.map((i) => i.assetId) } };
    case "LOANS":
      return { id: { in: open.filter((i) => i.dueBackOn !== null && i.dueBackOn < today).map((i) => i.assetId) } };
    case "CONFIRM":
      return { id: { in: open.filter((i) => i.confirmState !== "CONFIRMED").map((i) => i.assetId) } };
    default:
      return { status: view };
  }
}

/** The number, the make, the serial number, or the holder's name. */
async function searchWhere(q: string): Promise<Where> {
  if (q === "") return {};
  const [people, joiners] = await Promise.all([
    prisma.user.findMany({ where: { name: { contains: q } }, select: { id: true }, take: 500 }),
    prisma.hrPreJoiner.findMany({ where: { name: { contains: q } }, select: { id: true }, take: 500 })
  ]);
  const ids = people.map((p) => p.id);
  const issued = await prisma.hrAssetIssue.findMany({ where: { openKey: { not: null }, userId: { in: ids } }, select: { assetId: true } });
  return {
    OR: [
      { code: { contains: q } },
      { model: { contains: q } },
      { serial: { contains: q } },
      { id: { in: issued.map((i) => i.assetId) } },
      { status: "RESERVED", reservedUserId: { in: ids } },
      { status: "RESERVED", reservedPreJoinerId: { in: joiners.map((j) => j.id) } }
    ]
  };
}

async function whereOf(f: Filters, settings: HrAssetSettings, issues: Awaited<ReturnType<typeof openIssues>>): Promise<Where> {
  return { AND: [viewWhere(f.view, settings, issues), await searchWhere(f.q), f.typeId === "" ? {} : { typeId: f.typeId }, f.siteId === "" ? {} : { siteId: f.siteId }] };
}

async function numbersOf(settings: HrAssetSettings, { open, left }: Awaited<ReturnType<typeof openIssues>>): Promise<HrAssetNumbers> {
  const [byStatus, inStock, repairOver14Days, warrantyEnding] = await Promise.all([
    prisma.hrAsset.groupBy({ by: ["status"], _count: { _all: true } }),
    prisma.hrAsset.groupBy({ by: ["typeId"], where: { status: "IN_STOCK" }, _count: { _all: true } }),
    prisma.hrAsset.count({ where: { status: "REPAIR", statusAt: { lt: daysFrom(new Date(), -14) } } }),
    prisma.hrAsset.count({ where: warrantyWhere(settings) })
  ]);
  const countOf = (status: HrAssetStatus) => byStatus.find((s) => s.status === status)?._count._all ?? 0;
  const top = [...inStock].sort((a, b) => b._count._all - a._count._all || a.typeId.localeCompare(b.typeId))[0];
  const type = top && (await prisma.hrAssetType.findUnique({ where: { id: top.typeId }, select: { name: true } }));
  return {
    issued: countOf("ISSUED"),
    issuedTo: new Set(open.map((i) => i.userId)).size,
    inStock: countOf("IN_STOCK"),
    topInStock: type ? { type: type.name, count: top._count._all } : null,
    repair: countOf("REPAIR"),
    repairOver14Days,
    notReturned: left.length,
    warrantyEnding,
    confirmWaiting: open.filter((i) => i.confirmState !== "CONFIRMED").length
  };
}

export interface HrAssetCount {
  typeId: string;
  siteId: string | null;
  status: HrAssetStatus;
  currency: string;
  assets: number;
  /** Whole units of `currency`; null without a known cost. */
  cost: number | null;
}
/** Counts for the assets report (programme phase 9), and where the assets are that leavers still have. The caller has checked access. */
export async function hrAssetCounts(siteId: string | null): Promise<{ counts: HrAssetCount[]; notReturned: Array<{ typeId: string; siteId: string | null; currency: string }> }> {
  const where: Where = siteId === null ? {} : { siteId };
  const { left } = await openIssues();
  const [groups, notReturned] = await Promise.all([
    prisma.hrAsset.groupBy({ by: ["typeId", "siteId", "status", "currency"], where, _count: { _all: true }, _sum: { cost: true } }),
    prisma.hrAsset.findMany({ where: { AND: [where, { id: { in: left.map((i) => i.assetId) } }] }, select: { typeId: true, siteId: true, currency: true } })
  ]);
  return { counts: groups.map((g) => ({ typeId: g.typeId, siteId: g.siteId, status: g.status as HrAssetStatus, currency: g.currency, assets: g._count._all, cost: g._sum.cost })), notReturned };
}
/** How many assets people who left still have: the register's "Not returned". */
export const countHrAssetsNotReturned = (): Promise<number> => countAssetsWithLeavers(prisma);

const ORDER = [{ code: "asc" }, { id: "asc" }] satisfies Prisma.HrAssetOrderByWithRelationInput[];

export async function listHrAssets(viewer: HrHiringActor, query: unknown): Promise<HrAssetList> {
  const access = await hrAssetReader(viewer);
  const { page: typed, ...f } = listQuery.parse(query);
  const page = Number(typed);
  const issues = await openIssues();
  const where = await whereOf(f, access.settings, issues);
  const [assets, total, numbers, types, sites] = await Promise.all([
    prisma.hrAsset.findMany({ where, orderBy: ORDER, skip: (page - 1) * HR_ASSET_PAGE_SIZE, take: HR_ASSET_PAGE_SIZE }),
    prisma.hrAsset.count({ where }),
    numbersOf(access.settings, issues),
    prisma.hrAssetType.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    prisma.attendanceSite.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } })
  ]);
  const { rows } = await rowsOf(prisma, assets, contextOf(access));
  const edit = access.work && access.on;
  return { items: rows, total, page, numbers, types, sites, can: { add: edit, import: edit, configure: access.configure, seeCost: access.seeCost } };
}

/** As many as a register may hold; a larger one is filtered first. */
const EXPORT_MAX = 20_000;

export async function exportHrAssets(viewer: HrHiringActor, query: unknown): Promise<string> {
  const access = await hrAssetReader(viewer);
  const f = exportQuery.parse(query);
  const assets = await prisma.hrAsset.findMany({ where: await whereOf(f, access.settings, await openIssues()), orderBy: ORDER, take: EXPORT_MAX });
  const { rows, issueOf } = await rowsOf(prisma, assets, contextOf(access));
  const cost = access.seeCost ? ["Purchase cost", "Currency"] : [];
  const head = ["Number", "Type", "Make and model", "Serial number", "Status", "Condition", "Holder", "Issued on", "Due back on", "Site", "Purchased on", ...cost, "Warranty ends on"];
  const lines = rows.map((row, i) => {
    const asset = assets[i];
    const issue = issueOf.get(asset.id);
    const costs = access.seeCost ? [asset.cost, asset.cost === null ? "" : asset.currency] : [];
    return [
      row.code,
      row.type.name,
      row.model,
      asset.serial,
      HR_ASSET_STATUS_LABELS[row.status],
      HR_ASSET_CONDITION_LABELS[row.condition],
      row.holder?.name,
      issue && dayOf(issue.issuedOn),
      issue && dayOrNull(issue.dueBackOn),
      row.site?.name,
      dayOrNull(asset.purchasedOn),
      ...costs,
      row.warrantyEndsOn
    ];
  });
  await audit(viewer.id, "hr.assets_exported", HR_ASSET_ENTITY, "register", { kind: f.view, rows: rows.length, fields: access.seeCost ? ["cost"] : [] }, ipOf(viewer));
  return UTF8_BOM + [head, ...lines].map((cells) => cells.map(csvCell).join(",") + CSV_EOL).join("");
}

/* ---------- One person's ---------- */

const NOTHING: Can = { reserve: false, release: false, issue: false, return: false, repair: false, restock: false, lose: false, retire: false, remind: false };

/** The last working day of an accepted exit. */
async function returnByOf(userId: string): Promise<string | null> {
  const exit = await prisma.hrExit.findFirst({ where: { userId, status: { in: ["ACCEPTED", "COMPLETED"] } }, orderBy: { createdAt: "desc" }, select: { lastWorkingDate: true } });
  return dayOrNull(exit?.lastWorkingDate ?? null);
}

async function cardOf(where: Where, designation: string | null, access: HrAssetAccess | null, settings: HrAssetSettings): Promise<Pick<HrPersonAssets, "holding" | "pack">> {
  const [assets, packTypes] = await Promise.all([prisma.hrAsset.findMany({ where, orderBy: ORDER }), hrAssetPackOf(prisma, settings, designation)]);
  const { rows, issueOf, holders } = await rowsOf(prisma, assets, access ? contextOf(access) : { settings, can: () => NOTHING });
  const [people, stock] = await Promise.all([
    loadHrOrgPeople(prisma, [...issueOf.values()].flatMap((i) => [i.issuedById, i.receivedById])),
    prisma.hrAsset.groupBy({ by: ["typeId"], where: { status: "IN_STOCK", typeId: { in: packTypes.map((t) => t.id) } }, _count: { _all: true } })
  ]);
  return {
    holding: rows.map((row) => {
      const issue = issueOf.get(row.id);
      return { ...row, issue: issue ? issueViewOf(issue, holders, people) : null };
    }),
    pack: packTypes.map((type) => ({ type, has: assets.some((a) => a.typeId === type.id), inStock: stock.find((s) => s.typeId === type.id)?._count._all ?? 0 }))
  };
}

async function whereHeldBy(userId: string): Promise<Where> {
  const issued = await prisma.hrAssetIssue.findMany({ where: { userId, openKey: { not: null } }, select: { assetId: true } });
  return { OR: [{ id: { in: issued.map((i) => i.assetId) } }, { status: "RESERVED", reservedUserId: userId }] };
}

/** For readers of the register, and the person's own manager, who may do nothing here. */
export async function getHrPersonAssets(viewer: HrHiringActor, userId: string): Promise<HrPersonAssets> {
  const [access, settings, person] = await Promise.all([
    hrAssetAccessOf(viewer),
    getHrAssetSettings(),
    prisma.user.findFirst({ where: { id: userId, isAgent: false }, select: { id: true, designation: true, managerId: true, status: true, deletedAt: true, accountType: true } })
  ]);
  if (!person || (!access && person.managerId !== viewer.id)) throw hrAssetNotFound();
  const active = person.status === "ACTIVE" && person.deletedAt === null && person.accountType === EMPLOYEE_WHERE.accountType;
  const card = await cardOf(await whereHeldBy(person.id), person.designation, access, settings);
  return {
    ...card,
    // A keeper learns that somebody leaves once they have.
    returnBy: access?.keeper ? null : await returnByOf(person.id),
    can: { issue: active && !!access?.work && access.on, return: !!access?.work }
  };
}

export async function getHrJoinerAssets(viewer: HrHiringActor, preJoinerId: string): Promise<HrPersonAssets> {
  const access = await hrAssetReader(viewer);
  const joiner = await prisma.hrPreJoiner.findUnique({ where: { id: preJoinerId }, select: { id: true, designation: true, userId: true, status: true } });
  if (!joiner) throw hrAssetNotFound();
  if (joiner.userId !== null) return getHrPersonAssets(viewer, joiner.userId);
  const card = await cardOf({ status: "RESERVED", reservedPreJoinerId: joiner.id }, joiner.designation, access, access.settings);
  return { ...card, returnBy: null, can: { issue: access.work && access.on && joiner.status === "ACCEPTED", return: access.work } };
}

const RETURNED_SHOWN = 50;

export async function getMyHrAssets(viewer: HrHiringActor): Promise<HrMyAssets> {
  const [open, ended, returnBy] = await Promise.all([
    prisma.hrAssetIssue.findMany({ where: { userId: viewer.id, openKey: { not: null } }, orderBy: [{ issuedOn: "desc" }, { id: "asc" }] }),
    prisma.hrAssetIssue.findMany({ where: { userId: viewer.id, openKey: null, returnedOn: { not: null } }, orderBy: [{ returnedOn: "desc" }, { id: "asc" }], take: RETURNED_SHOWN }),
    returnByOf(viewer.id)
  ]);
  const assets = await prisma.hrAsset.findMany({ where: { id: { in: [...open, ...ended].map((i) => i.assetId) } }, select: { id: true, code: true, model: true, serial: true, typeId: true } });
  const types = await prisma.hrAssetType.findMany({ where: { id: { in: assets.map((a) => a.typeId) } }, select: { id: true, name: true } });
  const about = (assetId: string) => {
    const asset = assets.find((a) => a.id === assetId);
    return { code: asset?.code ?? "", model: asset?.model ?? "", serial: asset?.serial ?? "", type: types.find((t) => t.id === asset?.typeId)?.name ?? "" };
  };
  return {
    items: open.map((i) => ({
      ...about(i.assetId),
      issueId: i.id,
      issuedOn: dayOf(i.issuedOn),
      condition: i.conditionOut as HrAssetCondition,
      dueBackOn: dayOrNull(i.dueBackOn),
      note: i.note,
      confirmText: i.confirmText,
      confirm: { state: i.confirmState as HrAssetConfirmState, at: i.confirmedAt?.toISOString() ?? null, note: i.confirmNote }
    })),
    returned: ended.map((i) => {
      const { code, type, model } = about(i.assetId);
      return { issueId: i.id, code, type, model, returnedOn: dayOf(i.returnedOn!), condition: i.conditionIn as HrAssetCondition | null };
    }),
    returnBy
  };
}

/**
 * Positions (programme phase 2 D7, D8). Routes: hr-positions.controller.ts.
 *
 * Filled or vacant is derived from the holder: someone whose account is no longer active counts as no holder, so an exit needs no
 * hook here.
 *
 * LOCKS (the order is in hr-approval-requests/subjects.ts). A write locks its own row. A change of `reportsToId` locks every
 * position in id order instead, so two edits cannot close a loop between them. A create locks the position it reports to, which
 * cannot be closed meanwhile. Audit rows hold ids, codes, statuses and field names, never the reason.
 */
import type { Prisma } from "@prisma/client";
import {
  HR_POSITION_PAGE_SIZE,
  hrPositionHolderSchema,
  hrPositionInputSchema,
  hrPositionListStates,
  hrPositionRecordSchema,
  hrStrictObject,
  permissions,
  type EmploymentTypeKey,
  type HrOrgChartNode,
  type HrOrgPerson,
  type HrPositionAction,
  type HrPositionInput,
  type HrPositionList,
  type HrPositionListState,
  type HrPositionRow,
  type HrPositionStatus,
  type HrPositionSummary,
  type HrPositionView,
  type HrRequisitionStatus
} from "@timesheet/shared";
import { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { auditTx } from "../audit.service.js";
import { openHrApproval, tellHrApproval, withdrawHrApproval, type HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { askedOf, latestHrApproval, may, type HrViewer } from "../hr-approval-requests/views.js";
import { wouldMakeHrOrgCycle } from "../hr-organisation/org-rules.js";
import { assertHrOrgPeople, hrOrgBusy, hrOrgPersonOf, hrOrgTransaction, ipOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { assertHrmsModuleEnabled, getHrmsStatus, isHrmsModuleOn } from "../hrms-settings.service.js";
import { hrAverage, hrDaysSince, hrVacancyOf, hrVisibleParent, type HrHolderFacts } from "./position-rules.js";
import { hrToday, loadHrHolders, lockHrPosition, nextHrCodes, positionInUse, positionInvalid, positionNotFound, positionState } from "./position-shared.js";
import { ACTIVE_EMPLOYEE_WHERE } from "../people-visibility.service.js";

type Tx = Prisma.TransactionClient;
type Row = Prisma.HrPositionGetPayload<object>;

export const HR_POSITION_ENTITY = "HrPosition";
const EDITABLE: readonly string[] = ["DRAFT", "OPEN", "FROZEN"];

const loop = () => new AppError(409, "A position can't report to itself or to a position under it.", { code: "HR_POSITION_LOOP" });
const holderTaken = () => new AppError(409, "This person already holds another position.", { code: "HR_POSITION_HOLDER_TAKEN" });
const configOnly = (message: string) => new AppError(403, message, { code: "HR_POSITION_CONFIG_ONLY" });

const holderClash = (indexes: string[]) => (indexes.some((n) => n === "HrPosition_holderId_key" || n === "holderId") ? holderTaken() : null);

/* ------------------------------------------------------------------ *
 * Reading
 * ------------------------------------------------------------------ */

const listQuerySchema = hrStrictObject({
  state: z.enum(hrPositionListStates, "Choose one of the listed states.").optional(),
  departmentId: z.string().max(191, "Choose a department from the list.").optional(),
  q: z.string().max(100, "Use a shorter search.").optional(),
  page: z.string().regex(/^[1-9]\d{0,4}$/, "Choose a page from 1.").optional()
});

/** Holders who are no longer active people: their positions are vacant. */
export async function formerHrHolders(): Promise<string[]> {
  const rows = await prisma.hrPosition.findMany({ where: { holderId: { not: null } }, select: { holderId: true } });
  const holders = await loadHrHolders(prisma, rows.map((r) => r.holderId));
  return rows.flatMap((r) => (r.holderId !== null && !holders.get(r.holderId)?.active ? [r.holderId] : []));
}

async function stateWhere(state: HrPositionListState): Promise<Prisma.HrPositionWhereInput> {
  if (state === "ALL") return {};
  if (state !== "VACANT" && state !== "FILLED") return { status: state };
  const former = await formerHrHolders();
  if (state === "VACANT") return { status: "OPEN", OR: [{ holderId: null }, { holderId: { in: former } }] };
  return { status: "OPEN", AND: [{ holderId: { not: null } }, { holderId: { notIn: former } }] };
}

export async function listHrPositions(viewer: HrViewer, query: unknown): Promise<HrPositionList> {
  const input = listQuerySchema.parse(query);
  const page = Number(input.page ?? "1");
  const q = (input.q ?? "").trim();
  const where: Prisma.HrPositionWhereInput = {
    AND: [await stateWhere(input.state ?? "ALL"), input.departmentId ? { departmentId: input.departmentId } : {}, q === "" ? {} : { OR: [{ title: { contains: q } }, { code: { contains: q } }] }]
  };
  const [total, rows, moduleOn] = await Promise.all([
    prisma.hrPosition.count({ where }),
    prisma.hrPosition.findMany({ where, orderBy: [{ createdAt: "asc" }, { code: "asc" }], skip: (page - 1) * HR_POSITION_PAGE_SIZE, take: HR_POSITION_PAGE_SIZE }),
    isHrmsModuleOn("positions")
  ]);
  const { items } = await rowsOf(rows);
  return { items, total, page, canManage: moduleOn && may(viewer, permissions.HR_MANAGE), canConfigure: moduleOn && may(viewer, permissions.HR_CONFIG) };
}

const NAMED = { id: true, name: true } as const;
/** An entry whose row is gone still shows as something. */
const named = (rows: readonly { id: string; name: string }[], id: string) => rows.find((r) => r.id === id) ?? { id, name: "Removed" };
const namedOrNull = (rows: readonly { id: string; name: string }[], id: string | null) => (id === null ? null : named(rows, id));
const ids = (values: (string | null)[]) => ({ id: { in: [...new Set(values.filter((v): v is string => v !== null))] } });

async function rowsOf(rows: readonly Row[], otherPeople: readonly (string | null)[] = []) {
  const [departments, designations, sites, people, holders, requisitions] = await Promise.all([
    prisma.hrDepartment.findMany({ where: ids(rows.map((r) => r.departmentId)), select: NAMED }),
    prisma.hrDesignation.findMany({ where: ids(rows.map((r) => r.designationId)), select: { ...NAMED, gradeId: true } }),
    prisma.attendanceSite.findMany({ where: ids(rows.map((r) => r.siteId)), select: NAMED }),
    loadHrOrgPeople(prisma, [...rows.map((r) => r.holderId), ...otherPeople]),
    loadHrHolders(prisma, rows.map((r) => r.holderId)),
    prisma.hrRequisition.findMany({ where: { openKey: { in: rows.map((r) => r.id) } }, select: { id: true, code: true, status: true, openKey: true } })
  ]);
  const gradeIdOf = (r: Row) => r.gradeId ?? designations.find((d) => d.id === r.designationId)?.gradeId ?? null;
  const grades = await prisma.hrGrade.findMany({ where: ids(rows.map(gradeIdOf)), select: NAMED });
  const today = hrToday();
  const items = rows.map((r): HrPositionRow => {
    const holder = holders.get(r.holderId ?? "");
    const { vacant, since } = hrVacancyOf(r, holder);
    const requisition = requisitions.find((q) => q.openKey === r.id);
    const designation = named(designations, r.designationId);
    return {
      id: r.id,
      code: r.code,
      title: r.title,
      department: named(departments, r.departmentId),
      designation: { id: designation.id, name: designation.name },
      grade: namedOrNull(grades, gradeIdOf(r)),
      site: namedOrNull(sites, r.siteId),
      employmentType: r.employmentType as EmploymentTypeKey,
      budgeted: r.budgeted,
      status: r.status as HrPositionStatus,
      holder: holder?.active ? hrOrgPersonOf(people, r.holderId) : null,
      vacant,
      vacantDays: hrDaysSince(since, today),
      requisition: requisition ? { id: requisition.id, code: requisition.code, status: requisition.status as HrRequisitionStatus } : null
    };
  });
  return { items, people };
}

type HrPositionCan = HrPositionView["can"];
const NOTHING: HrPositionCan = { edit: false, editBudget: false, submit: false, assign: false, freeze: false, unfreeze: false, close: false, raiseRequisition: false };

function hrPositionCan(viewer: HrViewer, row: HrPositionRow, liveReports: number, hiringOn: boolean): HrPositionCan {
  const free = row.vacant && row.requisition === null;
  const edit = EDITABLE.includes(row.status);
  return {
    edit,
    editBudget: edit && may(viewer, permissions.HR_CONFIG),
    submit: row.status === "DRAFT",
    assign: row.status === "OPEN",
    freeze: free,
    unfreeze: row.status === "FROZEN",
    close: (free || row.status === "FROZEN" || row.status === "DRAFT") && liveReports === 0,
    raiseRequisition: free && hiringOn
  };
}

/** The view for HR. Someone its approval asked, or who sent it, reads the same position without its requisition or any action. */
async function positionView(id: string, viewer: HrViewer): Promise<HrPositionView> {
  const row = await prisma.hrPosition.findUnique({ where: { id } });
  if (!row) throw positionNotFound();
  const [{ enabled }, manager] = await Promise.all([getHrmsStatus(), row.reportsToId === null ? null : prisma.hrPosition.findUnique({ where: { id: row.reportsToId } })]);
  const [{ items, people }, managerHolders, approval, reports] = await Promise.all([
    rowsOf([row], [row.replacementForId, manager?.holderId ?? null]),
    loadHrHolders(prisma, [manager?.holderId ?? null]),
    latestHrApproval(prisma, "POSITION", row.id, viewer, enabled.positions),
    prisma.hrPosition.count({ where: { reportsToId: row.id, status: { not: "CLOSED" } } })
  ]);
  const base = items[0];
  const asHr = may(viewer, permissions.HR_VIEW);
  const manages = asHr && enabled.positions && may(viewer, permissions.HR_MANAGE);
  return {
    ...base,
    requisition: asHr ? base.requisition : null,
    reportsTo: manager && { id: manager.id, code: manager.code, title: manager.title, holder: managerHolders.get(manager.holderId ?? "")?.active ? hrOrgPersonOf(people, manager.holderId) : null },
    targetDate: row.targetDate?.toISOString().slice(0, 10) ?? null,
    replacementFor: hrOrgPersonOf(people, row.replacementForId),
    gradeInherited: row.gradeId === null,
    reason: row.reason,
    approval,
    can: manages ? hrPositionCan(viewer, base, reports, enabled.hiring) : NOTHING
  };
}

/** Its approval asked this person, or is theirs. */
async function mayReadHrPosition(id: string, personId: string): Promise<boolean> {
  const requests = await prisma.hrApprovalRequest.findMany({ where: { kind: "POSITION", subjectId: id }, select: { id: true, requestedById: true, submittedById: true } });
  if (requests.some((r) => r.requestedById === personId || r.submittedById === personId)) return true;
  return requests.length > 0 && (await prisma.hrApprovalStep.count({ where: { requestId: { in: requests.map((r) => r.id) }, ...askedOf(personId) } })) > 0;
}

export async function getHrPosition(viewer: HrViewer, id: string): Promise<HrPositionView> {
  if (!may(viewer, permissions.HR_VIEW) && !(await mayReadHrPosition(id, viewer.id))) throw positionNotFound();
  return positionView(id, viewer);
}

/** `known`: every person's account, ended ones included, when the caller has read them already. */
type KnownPerson = { id: string; managerId: string | null; active: boolean; lastWorkingDate: Date | null };
export async function getHrPositionSummary(known?: readonly KnownPerson[]): Promise<HrPositionSummary> {
  const [departments, rows, people] = await Promise.all([
    prisma.hrDepartment.findMany({ where: { archivedAt: null }, orderBy: [{ name: "asc" }, { id: "asc" }], select: { id: true, name: true, parentId: true } }),
    prisma.hrPosition.findMany({ where: { status: { in: ["OPEN", "PENDING"] } }, select: { departmentId: true, status: true, holderId: true, vacantSince: true } }),
    known?.filter((p) => p.active) ?? prisma.user.findMany({ where: ACTIVE_EMPLOYEE_WHERE, select: { id: true, managerId: true } })
  ]);
  const holders: ReadonlyMap<string, HrHolderFacts> = known ? new Map(known.map((p) => [p.id, p])) : await loadHrHolders(prisma, rows.map((r) => r.holderId));
  const today = hrToday();
  const open = rows.filter((r) => r.status === "OPEN").map((r) => ({ ...r, ...hrVacancyOf(r, holders.get(r.holderId ?? "")) }));
  const vacantDays = open.map((r) => hrDaysSince(r.since, today)).filter((d) => d !== null);

  const reports = new Map<string, number>();
  for (const p of people) if (p.managerId !== null) reports.set(p.managerId, (reports.get(p.managerId) ?? 0) + 1);
  const spans = people.flatMap((p) => reports.get(p.id) ?? []);
  const filled = open.filter((r) => !r.vacant).length;
  return {
    departments: departments.map((d) => {
      const mine = open.filter((r) => r.departmentId === d.id);
      const vacant = mine.filter((r) => r.vacant).length;
      return { ...d, approved: mine.length, filled: mine.length - vacant, vacant, pending: rows.filter((r) => r.departmentId === d.id && r.status === "PENDING").length };
    }),
    approved: open.length,
    filled,
    vacant: open.length - filled,
    averageDaysVacant: hrAverage(vacantDays),
    managerSpan: { average: hrAverage(spans), largest: spans.length === 0 ? null : Math.max(...spans) },
    peopleWithoutPosition: Math.max(0, people.length - filled)
  };
}

export async function getHrPositionChart(): Promise<{ items: HrOrgChartNode[] }> {
  const all = await prisma.hrPosition.findMany({ orderBy: [{ createdAt: "asc" }, { code: "asc" }], select: { id: true, title: true, status: true, departmentId: true, holderId: true, reportsToId: true } });
  const open = all.filter((p) => p.status === "OPEN");
  const [departments, people, holders] = await Promise.all([
    prisma.hrDepartment.findMany({ select: NAMED }),
    loadHrOrgPeople(prisma, open.map((p) => p.holderId)),
    loadHrHolders(prisma, open.map((p) => p.holderId))
  ]);
  const byId = new Map(all.map((p) => [p.id, p]));
  const shown = new Set(open.map((p) => p.id));
  const names = new Map(departments.map((d) => [d.id, d.name]));
  const holderOf = (id: string | null): HrOrgPerson | undefined => (id !== null && holders.get(id)?.active ? people.get(id) : undefined);
  return {
    items: open.map((p) => {
      const holder = holderOf(p.holderId);
      return { id: p.id, parentId: hrVisibleParent(byId, shown, p.id), title: p.title, department: names.get(p.departmentId) ?? "", holder: holder ? { id: holder.id, name: holder.name, avatarUrl: holder.avatarUrl } : null };
    })
  };
}

/* ------------------------------------------------------------------ *
 * Creating and editing
 * ------------------------------------------------------------------ */

const dateOf = (day: string | null) => (day === null ? null : new Date(`${day}T00:00:00.000Z`));

/** Every id the input names is a live entry, spelled as the database spells it. Unchanged ids are left alone. */
async function checkInput(tx: Tx, input: HrPositionInput, current: Row | null): Promise<void> {
  const fresh = (key: "departmentId" | "designationId" | "gradeId" | "siteId" | "reportsToId" | "replacementForId") => (input[key] !== null && input[key] !== current?.[key] ? input[key] : null);
  const live = { id: true, archivedAt: true } as const;
  const [departmentId, designationId, gradeId, siteId, reportsToId, replacedId] = [fresh("departmentId"), fresh("designationId"), fresh("gradeId"), fresh("siteId"), fresh("reportsToId"), fresh("replacementForId")];
  const isLive = (id: string, row: { id: string; archivedAt: Date | null } | null) => row?.id === id && row.archivedAt === null;
  if (departmentId && !isLive(departmentId, await tx.hrDepartment.findUnique({ where: { id: departmentId }, select: live }))) throw positionInvalid("Choose a department from the list.");
  if (designationId && !isLive(designationId, await tx.hrDesignation.findUnique({ where: { id: designationId }, select: live }))) throw positionInvalid("Choose a designation from the list.");
  if (gradeId && !isLive(gradeId, await tx.hrGrade.findUnique({ where: { id: gradeId }, select: live }))) throw positionInvalid("Choose a grade from the list.");
  if (siteId && !(await isEnabledHrSite(tx, siteId))) throw positionInvalid("Choose a site from the list.");
  if (input.siteId === null && (current === null || current.siteId !== null) && (await tx.attendanceSite.count({ where: { enabled: true } })) > 0) throw positionInvalid("Choose the site.");
  if (reportsToId) await checkManager(tx, reportsToId);
  if (replacedId) await checkReplaced(tx, replacedId);
}

async function checkManager(tx: Tx, id: string): Promise<void> {
  const manager = await tx.hrPosition.findUnique({ where: { id }, select: { id: true, status: true } });
  if (manager?.id !== id || manager.status === "CLOSED") throw positionInvalid("Choose a position it reports to from the list.");
}

/** Someone who already left may be named. */
async function checkReplaced(tx: Tx, id: string): Promise<void> {
  const person = await tx.user.findFirst({ where: { id, isAgent: false }, select: { id: true } });
  if (person?.id !== id) throw positionInvalid("Choose who this replaces from the list.");
}

export async function isEnabledHrSite(db: Tx, id: string): Promise<boolean> {
  const site = await db.attendanceSite.findUnique({ where: { id }, select: { id: true, enabled: true } });
  return site?.id === id && site.enabled;
}

const lockManager = async (tx: Tx, reportsToId: string | null) => {
  if (reportsToId !== null) await lockHrPosition(tx, reportsToId);
};

export async function createHrPosition(actor: HrHiringActor, body: unknown): Promise<HrPositionView> {
  const input = hrPositionInputSchema.parse(body);
  if (input.budgeted && !may(actor, permissions.HR_CONFIG)) throw configOnly("Only someone with the HR configuration permission can mark a position as budgeted.");
  await assertHrmsModuleEnabled("positions");
  const id = await hrOrgTransaction(async (tx) => {
    await lockManager(tx, input.reportsToId);
    await checkInput(tx, input, null);
    return insertPosition(tx, actor, input, { status: "DRAFT", holderId: null }, "hr.position_created");
  });
  return positionView(id, actor);
}

/** D8: a position the company already has, OPEN at once. The route requires hr:config. */
export async function recordHrPosition(actor: HrHiringActor, body: unknown): Promise<HrPositionView> {
  const { holderId, ...input } = hrPositionRecordSchema.parse(body);
  await assertHrmsModuleEnabled("positions");
  const id = await hrOrgTransaction(async (tx) => {
    await lockManager(tx, input.reportsToId);
    await checkInput(tx, input, null);
    if (holderId !== null) await assertHrOrgPeople(tx, [holderId]);
    return insertPosition(tx, actor, input, { status: "OPEN", holderId }, "hr.position_recorded");
  }, holderClash);
  return positionView(id, actor);
}

async function insertPosition(tx: Tx, actor: HrHiringActor, input: HrPositionInput, state: { status: HrPositionStatus; holderId: string | null }, action: string): Promise<string> {
  const [code] = await nextHrCodes(tx, "POSITION");
  const { id } = await tx.hrPosition.create({ data: { ...input, targetDate: dateOf(input.targetDate), ...state, code, createdById: actor.id }, select: { id: true } });
  await auditTx(tx, actor.id, action, HR_POSITION_ENTITY, id, { code, status: state.status }, ipOf(actor));
  return id;
}

async function lockAllPositions(tx: Tx) {
  await tx.$queryRaw`SELECT id FROM \`HrPosition\` ORDER BY id FOR UPDATE`;
  const nodes = await tx.hrPosition.findMany({ select: { id: true, reportsToId: true } });
  return nodes.map((n) => ({ id: n.id, parentId: n.reportsToId }));
}

async function checkEdit(tx: Tx, actor: HrHiringActor, current: Row, changed: readonly string[]): Promise<void> {
  if (!EDITABLE.includes(current.status)) throw positionState(current.status === "PENDING" ? "This position is waiting for approval. Withdraw it to change it." : "This position is closed, so it can't be changed.");
  const config = may(actor, permissions.HR_CONFIG);
  if (changed.includes("budgeted") && !config) throw configOnly("Only someone with the HR configuration permission can change whether a position is budgeted.");
  if (changed.includes("departmentId") && current.status !== "DRAFT") {
    if (!config) throw configOnly("Only someone with the HR configuration permission can move an approved position to another department.");
    if ((await tx.hrRequisition.count({ where: { openKey: current.id } })) > 0) throw positionInUse("This position has an open requisition. Cancel it before moving the position.");
  }
}

export async function updateHrPosition(actor: HrHiringActor, id: string, body: unknown): Promise<HrPositionView> {
  const input = hrPositionInputSchema.parse(body);
  await assertHrmsModuleEnabled("positions");
  const before = await prisma.hrPosition.findUnique({ where: { id }, select: { id: true, reportsToId: true } });
  if (!before) throw positionNotFound();
  const moves = input.reportsToId !== before.reportsToId;
  await hrOrgTransaction(async (tx) => {
    const tree = moves ? await lockAllPositions(tx) : null;
    const current = await lockHrPosition(tx, before.id);
    if (!current) throw positionNotFound();
    // Someone changed it since: without the whole table locked, the loop check below would not hold.
    if (!tree && current.reportsToId !== input.reportsToId) throw hrOrgBusy();
    const data = { ...input, targetDate: dateOf(input.targetDate) };
    const changed = (Object.keys(data) as (keyof typeof data)[]).filter((k) => (k === "targetDate" ? data.targetDate?.getTime() !== current.targetDate?.getTime() : data[k] !== current[k]));
    if (changed.length === 0) return;
    await checkEdit(tx, actor, current, changed);
    if (tree && input.reportsToId !== null && wouldMakeHrOrgCycle(tree, current.id, input.reportsToId)) throw loop();
    await checkInput(tx, input, current);
    await tx.hrPosition.update({ where: { id: current.id }, data: { ...data, updatedById: actor.id }, select: { id: true } });
    await auditTx(tx, actor.id, "hr.position_updated", HR_POSITION_ENTITY, current.id, { code: current.code, changed }, ipOf(actor));
  });
  return positionView(before.id, actor);
}

/* ------------------------------------------------------------------ *
 * Actions
 * ------------------------------------------------------------------ */

async function lockedPosition(tx: Tx, id: string): Promise<Row> {
  const row = await lockHrPosition(tx, id);
  if (!row) throw positionNotFound();
  return row;
}

export async function submitHrPosition(actor: HrHiringActor, id: string): Promise<HrPositionView> {
  await assertHrmsModuleEnabled("positions");
  const { requestId, positionId } = await hrOrgTransaction(async (tx) => {
    const row = await lockedPosition(tx, id);
    if (row.status !== "DRAFT") throw positionState("Only a draft can be submitted.");
    const department = await tx.hrDepartment.findUnique({ where: { id: row.departmentId }, select: { archivedAt: true } });
    if (department?.archivedAt !== null) throw positionInvalid("Its department is archived. Choose another one before submitting.");
    await tx.hrPosition.update({ where: { id: row.id }, data: { status: "PENDING", updatedById: actor.id }, select: { id: true } });
    const opened = await openHrApproval(tx, { kind: "POSITION", subjectId: row.id, ownerId: row.createdById, departmentId: row.departmentId, inBudget: row.budgeted }, actor);
    return { requestId: opened, positionId: row.id };
  });
  tellHrApproval(requestId, actor.id);
  return positionView(positionId, actor);
}

/** Possible while the module is off (D1). */
export async function withdrawHrPosition(actor: HrHiringActor, id: string): Promise<HrPositionView> {
  const positionId = await hrOrgTransaction(async (tx) => {
    const row = await lockedPosition(tx, id);
    if (row.status !== "PENDING" || !(await withdrawHrApproval(tx, "POSITION", row.id, actor))) throw positionState("This position is not waiting for approval.");
    return row.id;
  });
  return positionView(positionId, actor);
}

export async function setHrPositionHolder(actor: HrHiringActor, id: string, body: unknown): Promise<HrPositionView> {
  const { holderId } = hrPositionHolderSchema.parse(body);
  await assertHrmsModuleEnabled("positions");
  const positionId = await hrOrgTransaction(async (tx) => {
    const row = await lockedPosition(tx, id);
    if (row.status !== "OPEN") throw positionState("Only an open position can have a holder.");
    if (row.holderId === holderId) return row.id;
    if (holderId !== null) await assertHrOrgPeople(tx, [holderId]);
    const left = (await loadHrHolders(tx, [row.holderId])).get(row.holderId ?? "");
    const vacantSince = left?.active === false && left.lastWorkingDate !== null ? left.lastWorkingDate : hrToday();
    await tx.hrPosition.update({ where: { id: row.id }, data: { holderId, vacantSince: holderId === null ? vacantSince : null, updatedById: actor.id }, select: { id: true } });
    await auditTx(tx, actor.id, "hr.position_holder_changed", HR_POSITION_ENTITY, row.id, { code: row.code, from: row.holderId, to: holderId }, ipOf(actor));
    return row.id;
  }, holderClash);
  return positionView(positionId, actor);
}

const NEXT: Record<HrPositionAction, HrPositionStatus> = { freeze: "FROZEN", unfreeze: "OPEN", close: "CLOSED" };
const FROM: Record<HrPositionAction, readonly string[]> = { freeze: ["OPEN"], unfreeze: ["FROZEN"], close: ["DRAFT", "OPEN", "FROZEN"] };
const WRONG_STATE: Record<HrPositionAction, string> = {
  freeze: "Only an open position can be frozen.",
  unfreeze: "This position is not frozen.",
  close: "This position can't be closed now. Withdraw it first if it is waiting for approval."
};

export async function actOnHrPosition(actor: HrHiringActor, id: string, action: HrPositionAction): Promise<HrPositionView> {
  await assertHrmsModuleEnabled("positions");
  const positionId = await hrOrgTransaction(async (tx) => {
    const row = await lockedPosition(tx, id);
    if (!FROM[action].includes(row.status)) throw positionState(WRONG_STATE[action]);
    const holder = (await loadHrHolders(tx, [row.holderId])).get(row.holderId ?? "");
    if (action !== "unfreeze") {
      if (holder?.active) throw positionInUse("Someone holds this position. Remove them from it first.");
      if ((await tx.hrRequisition.count({ where: { openKey: row.id } })) > 0) throw positionInUse("This position has an open requisition. Cancel it first.");
    }
    if (action === "close" && (await tx.hrPosition.count({ where: { reportsToId: row.id, status: { not: "CLOSED" } } })) > 0) throw positionInUse("Other positions report to this one. Move or close them first.");
    // A leaver still named on it is cleared, so a reactivated account never lands in a frozen or closed position.
    const cleared = row.holderId === null ? {} : { holderId: null, vacantSince: holder?.lastWorkingDate ?? null };
    await tx.hrPosition.update({ where: { id: row.id }, data: { status: NEXT[action], ...cleared, updatedById: actor.id }, select: { id: true } });
    await auditTx(tx, actor.id, "hr.position_status_changed", HR_POSITION_ENTITY, row.id, { code: row.code, from: row.status, to: NEXT[action] }, ipOf(actor));
    return row.id;
  });
  return positionView(positionId, actor);
}

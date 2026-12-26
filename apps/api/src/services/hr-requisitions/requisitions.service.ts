/**
 * Requisitions (programme phase 2 D10). Routes: hr-requisitions.controller.ts; who may do what: access.ts.
 *
 * A position carries one requisition that is DRAFT, PENDING or APPROVED: `openKey` holds the position id meanwhile, under a unique
 * key. The position must be OPEN and vacant at save, at submission and at the final approval, checked with its row locked.
 *
 * LOCKS: the order is in hr-approval-requests/subjects.ts. A submission without a position locks its department too, so two
 * requisitions cannot both take the last planned opening. Audit rows hold ids, codes, statuses and field names, never the
 * justification or the description.
 */
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Prisma } from "@prisma/client";
import {
  hrJobDraftInputSchema,
  hrRequisitionInputSchema,
  hrRequisitionPathSchema,
  hrRequisitionStatuses,
  hrStrictObject,
  permissions,
  type EmploymentTypeKey,
  type HrJobDraft,
  type HrPayRange,
  type HrRequisitionInput,
  type HrRequisitionList,
  type HrRequisitionOptions,
  type HrRequisitionPath,
  type HrRequisitionReason,
  type HrRequisitionRow,
  type HrRequisitionStatus,
  type HrRequisitionView
} from "@timesheet/shared";
import { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { getHrKeyRing, hrKeyRingConfigured } from "../../utils/hr-crypto.js";
import { auditTx } from "../audit.service.js";
import { noApprover, openHrApproval, tellHrApproval, withdrawHrApproval, type HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { lockHrRequisition } from "../hr-approval-requests/subjects.js";
import { hrSubjectsAskedOf, latestHrApproval, may, type HrViewer } from "../hr-approval-requests/views.js";
import { hrJobAccessOf, isHrRecruiter, listHrRecruiters } from "../hr-hiring/access.js";
import { openableHrRequisitions } from "../hr-hiring/jobs.service.js";
import { getHrInterviewOfferSettings } from "../hr-interviews/settings.js";
import { maySeeHrOfferPay } from "../hr-offers/access.js";
import { openHrBudget, sealHrBudget } from "../hr-offers/secrets.js";
import { draftHrJobDescriptionWithAi, isHrJobDescriptionOn } from "../hr-organisation/ai-features.js";
import { loadHrApprovalChain, loadHrChainFacts } from "../hr-organisation/approval-chains.service.js";
import { resolveHrApprovalChain } from "../hr-organisation/chain-resolver.js";
import { assertHrOrgPeople, HR_ORG_PERSON_WHERE, hrOrgPersonOf, hrOrgTransaction, ipOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { hrDaysSince, hrVacancyOf } from "../hr-positions/position-rules.js";
import { hrToday, isHrPositionAvailable, loadHrHolders, lockHrPosition, nextHrCodes, positionNotAvailable } from "../hr-positions/position-shared.js";
import { formerHrHolders, isEnabledHrSite } from "../hr-positions/positions.service.js";
import { assertHrmsModuleEnabled, getHrmsSettings, getHrmsStatus, isHrmsModuleOn } from "../hrms-settings.service.js";
import { assertCanRaiseHrRequisitions, hrPositionScope, visibleHrRequisitions } from "./access.js";
import { hrBudgetFor } from "./budget.js";

type Tx = Prisma.TransactionClient;
type Row = Prisma.HrRequisitionGetPayload<object>;
type PositionRow = Prisma.HrPositionGetPayload<object>;
type PositionScope = Prisma.HrPositionWhereInput;

const ENTITY = "HrRequisition";
const PAGE_SIZE = 50;
/** A rejected requisition can be changed and sent again. */
const EDITABLE: readonly string[] = ["DRAFT", "REJECTED"];

const notFound = () => new AppError(404, "This requisition was not found.", { code: "HR_REQUISITION_NOT_FOUND" });
const invalid = (message: string) => new AppError(422, message, { code: "HR_REQUISITION_INVALID" });
const wrongState = (message: string) => new AppError(409, message, { code: "HR_REQUISITION_STATE" });
const positionRequired = () => new AppError(422, "Choose the position this requisition is for.", { code: "HR_REQUISITION_POSITION_REQUIRED" });
const overBudget = () => new AppError(403, "This requisition is not in budget. Ask HR to submit it, or to update the headcount plan.", { code: "HR_REQUISITION_OVER_BUDGET" });
const hasJob = () => new AppError(409, "This requisition has a job. Close the job first.", { code: "HR_REQUISITION_HAS_JOB" });
const datePassed = () => invalid("Choose a hire by date that has not passed.");
const OVER_BUDGET_HR_ONLY = " Only someone with the HR configuration permission can submit it.";

const clash = (indexes: string[]) => (indexes.some((n) => n === "HrRequisition_openKey_key" || n === "openKey") ? positionNotAvailable() : null);
const dateOf = (day: string) => new Date(`${day}T00:00:00.000Z`);

/* ------------------------------------------------------------------ *
 * Reading
 * ------------------------------------------------------------------ */

const listQuerySchema = hrStrictObject({
  status: z.enum(hrRequisitionStatuses, "Choose one of the listed statuses.").optional(),
  q: z.string().max(100, "Use a shorter search.").optional(),
  page: z.string().regex(/^[1-9]\d{0,4}$/, "Choose a page from 1.").optional()
});

export async function listHrRequisitions(viewer: HrViewer, query: unknown): Promise<HrRequisitionList> {
  const input = listQuerySchema.parse(query);
  const page = Number(input.page ?? "1");
  const q = (input.q ?? "").trim();
  const where: Prisma.HrRequisitionWhereInput = {
    AND: [await visibleHrRequisitions(viewer), input.status ? { status: input.status } : {}, q === "" ? {} : { OR: [{ title: { contains: q } }, { code: { contains: q } }] }]
  };
  const [total, rows] = await Promise.all([
    prisma.hrRequisition.count({ where }),
    prisma.hrRequisition.findMany({ where, orderBy: [{ createdAt: "desc" }, { code: "desc" }], skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE })
  ]);
  return { items: (await rowsOf(rows)).items, total, page };
}

/** Requisition id -> who its approval waits for. */
async function waitingFor(rows: readonly Row[]): Promise<Map<string, string>> {
  const pending = rows.filter((r) => r.status === "PENDING").map((r) => r.id);
  if (pending.length === 0) return new Map();
  const requests = await prisma.hrApprovalRequest.findMany({ where: { kind: "REQUISITION", status: "PENDING", subjectId: { in: pending } }, select: { id: true, subjectId: true } });
  const steps = await prisma.hrApprovalStep.findMany({ where: { status: "PENDING", requestId: { in: requests.map((r) => r.id) } }, select: { requestId: true, personId: true } });
  return new Map(requests.flatMap((r) => steps.flatMap((s): [string, string][] => (s.requestId === r.id && s.personId !== null ? [[r.subjectId, s.personId]] : []))));
}

async function rowsOf(rows: readonly Row[]) {
  const waiting = await waitingFor(rows);
  const NAMED = { id: true, name: true } as const;
  const [departments, sites, people] = await Promise.all([
    prisma.hrDepartment.findMany({ where: { id: { in: rows.map((r) => r.departmentId) } }, select: NAMED }),
    prisma.attendanceSite.findMany({ where: { id: { in: rows.flatMap((r) => r.siteId ?? []) } }, select: NAMED }),
    loadHrOrgPeople(prisma, [...rows.flatMap((r) => [r.requestedById, r.hiringManagerId, r.replacesId, r.recruiterId]), ...waiting.values()])
  ]);
  const named = (list: readonly { id: string; name: string }[], id: string) => list.find((e) => e.id === id) ?? { id, name: "Removed" };
  const items = rows.map(
    (r): HrRequisitionRow => ({
      id: r.id,
      code: r.code,
      title: r.title,
      department: named(departments, r.departmentId),
      site: r.siteId === null ? null : named(sites, r.siteId),
      openings: r.openings,
      employmentType: r.employmentType as EmploymentTypeKey,
      hireBy: r.hireBy.toISOString().slice(0, 10),
      status: r.status as HrRequisitionStatus,
      inBudget: r.inBudget,
      requestedBy: hrOrgPersonOf(people, r.requestedById),
      hiringManager: hrOrgPersonOf(people, r.hiringManagerId),
      waitingFor: hrOrgPersonOf(people, waiting.get(r.id) ?? null),
      createdAt: r.createdAt.toISOString()
    })
  );
  return { items, people };
}

/** A requisition whose job is not closed cannot be cancelled: its candidates would be left without one. */
const isJobRunning = (job: { status: string } | null) => job !== null && job.status !== "CLOSED";

const isTheirs = (row: Pick<Row, "requestedById">, viewer: HrViewer) => row.requestedById === viewer.id || may(viewer, permissions.HR_MANAGE);

async function viewOf(row: Row, viewer: HrViewer): Promise<HrRequisitionView> {
  const hiringOn = await isHrmsModuleOn("hiring");
  const [{ items, people }, position, approval, job, openable] = await Promise.all([
    rowsOf([row]),
    row.positionId === null ? null : prisma.hrPosition.findUnique({ where: { id: row.positionId }, select: { id: true, code: true, title: true } }),
    latestHrApproval(prisma, "REQUISITION", row.id, viewer, hiringOn),
    prisma.hrJob.findUnique({ where: { requisitionId: row.id }, select: { id: true, code: true, status: true, recruiterId: true, hiringManagerId: true } }),
    prisma.hrRequisition.count({ where: { AND: [{ id: row.id }, openableHrRequisitions(viewer)] } })
  ]);
  const theirs = isTheirs(row, viewer);
  const { budget, budgetHidden } = await budgetFor(row, viewer, job);
  const editable = theirs && hiringOn && EDITABLE.includes(row.status);
  return {
    ...items[0],
    position,
    reason: row.reason as HrRequisitionReason,
    replaces: hrOrgPersonOf(people, row.replacesId),
    experienceMin: row.experienceMin,
    experienceMax: row.experienceMax,
    skills: Array.isArray(row.skills) ? row.skills.filter((s): s is string => typeof s === "string") : [],
    justification: row.justification,
    description: row.description,
    recruiter: hrOrgPersonOf(people, row.recruiterId),
    job: job && hrJobAccessOf(viewer, job).read ? { id: job.id, code: job.code } : null,
    approval,
    budget,
    budgetHidden,
    can: { edit: editable, submit: editable, withdraw: theirs && row.status === "PENDING", cancel: theirs && (row.status === "APPROVED" || row.status === "DRAFT") && !isJobRunning(job), openJob: hiringOn && job === null && openable > 0 }
  };
}

/** Phase 4 D16: the recruiter of its job, HR who may see pay, the requester, and whoever its approval asked while the settings say so. */
async function seesBudget(row: Pick<Row, "id" | "requestedById">, viewer: HrViewer, job: { recruiterId: string; hiringManagerId: string } | null, db: Tx = prisma): Promise<boolean> {
  if (row.requestedById === viewer.id || maySeeHrOfferPay(viewer, job)) return true;
  if (!(await getHrInterviewOfferSettings(db)).approversSeePay) return false;
  return (await hrSubjectsAskedOf(db, "REQUISITION", viewer.id)).includes(row.id);
}

const hasBudget = async (db: Tx, id: string) => (await db.hrRequisition.count({ where: { id, budgetEnc: { not: null } } })) > 0;

/** `budgetHidden`: there is one, and this reader may not see it, or it cannot be read without the HR keys. */
async function budgetFor(row: Row, viewer: HrViewer, job: { recruiterId: string; hiringManagerId: string } | null): Promise<{ budget: HrPayRange | null; budgetHidden: boolean }> {
  if (!(await hasBudget(prisma, row.id))) return { budget: null, budgetHidden: false };
  if (!hrKeyRingConfigured() || !(await seesBudget(row, viewer, job))) return { budget: null, budgetHidden: true };
  return { budget: await openHrBudget(row.id), budgetHidden: false };
}

/** What a save does with the range: left out keeps it, null clears it. Whoever may not see an existing one may not change it. */
async function budgetChange(tx: Tx, row: Row, viewer: HrViewer, budget: HrPayRange | null | undefined): Promise<{ budgetEnc?: string | null }> {
  if (budget === undefined) return {};
  if (await hasBudget(tx, row.id)) {
    const job = await tx.hrJob.findUnique({ where: { requisitionId: row.id }, select: { recruiterId: true, hiringManagerId: true } });
    if (!(await seesBudget(row, viewer, job, tx))) throw new AppError(403, "This requisition has a budget that you cannot see, so you cannot change it.", { code: "HR_REQUISITION_BUDGET_HIDDEN" });
    if (budget !== null && isDeepStrictEqual(await openHrBudget(row.id, tx), budget)) return {};
  } else if (budget === null) return {};
  return { budgetEnc: budget === null ? null : sealHrBudget(row.id, budget) };
}

/** The row, for someone who may see it: anyone else gets the 404 of an unknown id. */
async function visibleRow(viewer: HrViewer, id: string): Promise<Row> {
  const row = await prisma.hrRequisition.findFirst({ where: { AND: [{ id }, await visibleHrRequisitions(viewer)] } });
  if (!row) throw notFound();
  return row;
}

export async function getHrRequisition(viewer: HrViewer, id: string): Promise<HrRequisitionView> {
  return viewOf(await visibleRow(viewer, id), viewer);
}

async function viewAfter(id: string, viewer: HrViewer): Promise<HrRequisitionView> {
  return viewOf(await prisma.hrRequisition.findUniqueOrThrow({ where: { id } }), viewer);
}

/* ------------------------------------------------------------------ *
 * The form
 * ------------------------------------------------------------------ */

async function isPositionRequired(): Promise<boolean> {
  const [settings, positionsOn] = await Promise.all([getHrmsSettings(), isHrmsModuleOn("positions")]);
  return positionsOn && settings.positionRequired === true;
}

export async function getHrRequisitionOptions(viewer: HrViewer): Promise<HrRequisitionOptions> {
  if (!may(viewer, permissions.HR_VIEW)) await assertCanRaiseHrRequisitions(viewer);
  const [status, scope, former, taken] = await Promise.all([
    getHrmsStatus(),
    hrPositionScope(viewer),
    formerHrHolders(),
    prisma.hrRequisition.findMany({ where: { openKey: { not: null } }, select: { openKey: true } })
  ]);
  const [departments, sites, rows, required, aiOn, recruiters, { currency }] = await Promise.all([
    prisma.hrDepartment.findMany({ where: { archivedAt: null }, orderBy: [{ name: "asc" }, { id: "asc" }], select: { id: true, name: true } }),
    prisma.attendanceSite.findMany({ where: { enabled: true }, orderBy: [{ name: "asc" }, { id: "asc" }], select: { id: true, name: true } }),
    prisma.hrPosition.findMany({
      where: { AND: [scope, { status: "OPEN", id: { notIn: taken.flatMap((t) => t.openKey ?? []) }, OR: [{ holderId: null }, { holderId: { in: former } }] }] },
      orderBy: [{ createdAt: "asc" }, { code: "asc" }]
    }),
    isPositionRequired(),
    isHrJobDescriptionOn(),
    listHrRecruiters(),
    getHrInterviewOfferSettings()
  ]);
  const [holders, people] = await Promise.all([loadHrHolders(prisma, rows.map((r) => r.holderId)), loadHrOrgPeople(prisma, rows.flatMap((r) => [r.holderId, r.replacementForId]))]);
  const today = hrToday();
  return {
    departments,
    sites,
    positions: rows.map((r) => ({
      id: r.id,
      code: r.code,
      title: r.title,
      departmentId: r.departmentId,
      siteId: r.siteId,
      employmentType: r.employmentType as EmploymentTypeKey,
      budgeted: r.budgeted,
      vacantDays: hrDaysSince(hrVacancyOf(r, holders.get(r.holderId ?? "")).since, today),
      replaces: hrOrgPersonOf(people, r.holderId ?? r.replacementForId)
    })),
    positionRequired: required,
    aiDraft: aiOn && status.enabled.hiring,
    recruiters,
    currency,
    payReady: hrKeyRingConfigured()
  };
}

/** A position in the scope someone may name, open and vacant, in the department given. */
async function positionFor(db: Tx, scope: PositionScope, positionId: string, departmentId: string) {
  const position = await db.hrPosition.findFirst({ where: { AND: [{ id: positionId }, scope] } });
  if (position?.id !== positionId || !(await isHrPositionAvailable(db, positionId))) throw positionNotAvailable();
  if (position.departmentId !== departmentId) throw invalid("Choose the department this position belongs to.");
  return position;
}

async function assertLiveDepartment(db: Tx, id: string): Promise<string> {
  const department = await db.hrDepartment.findUnique({ where: { id }, select: { id: true, name: true, archivedAt: true } });
  if (department?.id !== id || department.archivedAt !== null) throw invalid("Choose a department from the list.");
  return department.name;
}

/** The path a submission would take now, by the same chain, facts and budget rule. Writes nothing. */
export async function previewHrRequisitionPath(viewer: HrViewer, body: unknown): Promise<HrRequisitionPath> {
  const input = hrRequisitionPathSchema.parse(body);
  // An existing requisition keeps its owner, and its position needs no new permission, as when it is saved and submitted.
  const existing = input.requisitionId === undefined ? null : await theirRow(viewer, input.requisitionId);
  if (!existing) await assertCanRaiseHrRequisitions(viewer);
  await assertLiveDepartment(prisma, input.departmentId);
  const hireBy = dateOf(input.hireBy);
  if (hireBy < hrToday()) throw datePassed();
  const scope = input.positionId !== null && input.positionId === existing?.positionId ? {} : await hrPositionScope(viewer);
  const position = input.positionId === null ? null : await positionFor(prisma, scope, input.positionId, input.departmentId);
  const figures = may(viewer, permissions.HR_VIEW) || (await prisma.hrDepartment.count({ where: { id: input.departmentId, headId: viewer.id } })) > 0;
  const budget = await hrBudgetFor(prisma, { position, departmentId: input.departmentId, openings: input.openings, hireBy, requisitionId: existing?.id ?? null, figures });
  const chain = await loadHrApprovalChain(prisma, "REQUISITION");
  const factsFor = (requesterId: string) => loadHrChainFacts(prisma, chain, { kind: "REQUISITION", requesterId, inBudget: budget.inBudget, departmentId: input.departmentId, excludedIds: [viewer.id, input.replacesId ?? null] });
  const loaded = (await factsFor(existing?.requestedById ?? viewer.id)) ?? (await factsFor(viewer.id));
  if (!loaded) throw noApprover();
  const { steps, blocked } = resolveHrApprovalChain(chain, loaded.facts);
  const refused = !budget.inBudget && (await isOverBudgetRefused(viewer));
  return {
    steps: steps.map(({ approver, outcome, personId }) => ({ approver, outcome, person: hrOrgPersonOf(loaded.people, personId) })),
    blocked,
    inBudget: budget.inBudget,
    budgetNote: refused ? budget.budgetNote + OVER_BUDGET_HR_ONLY : budget.budgetNote
  };
}

const isOverBudgetRefused = async (viewer: HrViewer) => !may(viewer, permissions.HR_CONFIG) && (await getHrmsSettings()).overBudgetRule === "HR_ADMIN_ONLY";

/** D11: only the title, the department's name, the employment type, the experience and the skills leave this function. */
export async function draftHrRequisitionDescription(viewer: HrViewer, body: unknown): Promise<HrJobDraft> {
  const { departmentId, title, employmentType, experienceMin, experienceMax, skills } = hrJobDraftInputSchema.parse(body);
  await assertCanRaiseHrRequisitions(viewer);
  await assertHrmsModuleEnabled("hiring");
  const department = await assertLiveDepartment(prisma, departmentId);
  return draftHrJobDescriptionWithAi({ title, department, employmentType, experienceMin, experienceMax, skills }, viewer.id);
}

/* ------------------------------------------------------------------ *
 * Creating and editing
 * ------------------------------------------------------------------ */

/** The replaced person: active, or the leaver the position itself names. */
async function checkReplaced(tx: Tx, id: string, position: { holderId: string | null; replacementForId: string | null } | null): Promise<void> {
  if (position && (position.holderId === id || position.replacementForId === id)) return;
  const person = await tx.user.findFirst({ where: { id, ...HR_ORG_PERSON_WHERE }, select: { id: true } });
  if (person?.id !== id) throw invalid("Choose who this replaces from the list.");
}

/** The form, strictly. The pay range apart: it is stored encrypted, under the requisition's own id. */
function parseInput(body: unknown): { input: Omit<HrRequisitionInput, "budget">; budget: HrPayRange | null | undefined } {
  const { budget, ...input } = hrRequisitionInputSchema.parse(body);
  if (budget) getHrKeyRing();
  return { input, budget };
}

/** Read before the transaction: the plan is never asked while rows are locked. */
async function rulesFor(actor: HrHiringActor) {
  await assertHrmsModuleEnabled("hiring");
  const [required, scope] = await Promise.all([isPositionRequired(), hrPositionScope(actor)]);
  return { required, scope };
}

/** Everything the input names, with its position locked. An unchanged value is left alone, except the position. */
async function checkInput(tx: Tx, rules: { required: boolean; scope: PositionScope }, input: HrRequisitionInput, current: Row | null): Promise<void> {
  if (input.positionId === null && rules.required) throw positionRequired();
  if (input.departmentId !== current?.departmentId) await assertLiveDepartment(tx, input.departmentId);
  let position: PositionRow | null = null;
  if (input.positionId !== null) {
    // An unchanged position needs no new permission: HR may have chosen it for the requester.
    position = await positionFor(tx, input.positionId === current?.positionId ? {} : rules.scope, input.positionId, input.departmentId);
  }
  if (input.siteId !== null && input.siteId !== current?.siteId && !(await isEnabledHrSite(tx, input.siteId))) throw invalid("Choose a site from the list.");
  if (input.hiringManagerId !== current?.hiringManagerId) await assertHrOrgPeople(tx, [input.hiringManagerId]);
  if (input.replacesId !== null && input.replacesId !== current?.replacesId) await checkReplaced(tx, input.replacesId, position);
  if (input.recruiterId !== null && input.recruiterId !== current?.recruiterId && !(await isHrRecruiter(tx, input.recruiterId))) throw invalid("Choose a recruiter from the list.");
}

export async function createHrRequisition(actor: HrHiringActor, body: unknown): Promise<HrRequisitionView> {
  const { input, budget } = parseInput(body);
  await assertCanRaiseHrRequisitions(actor);
  const rules = await rulesFor(actor);
  const id = await hrOrgTransaction(async (tx) => {
    if (input.positionId !== null) await lockHrPosition(tx, input.positionId);
    await checkInput(tx, rules, input, null);
    const [code] = await nextHrCodes(tx, "REQUISITION");
    const id = randomUUID();
    const row = await tx.hrRequisition.create({ data: { id, ...input, budgetEnc: budget ? sealHrBudget(id, budget) : null, hireBy: dateOf(input.hireBy), code, status: "DRAFT", openKey: input.positionId, requestedById: actor.id }, select: { id: true } });
    await auditTx(tx, actor.id, "hr.requisition_created", ENTITY, row.id, { code, status: "DRAFT" }, ipOf(actor));
    return row.id;
  }, clash);
  return viewAfter(id, actor);
}

/** The visible row, for its requester or hr:manage. Someone who may only read it is refused, not told it is missing. */
async function theirRow(actor: HrHiringActor, id: string): Promise<Row> {
  const row = await visibleRow(actor, id);
  if (!isTheirs(row, actor)) throw new AppError(403, "Forbidden");
  return row;
}

async function lockedRequisition(tx: Tx, id: string): Promise<Row> {
  const row = await lockHrRequisition(tx, id);
  if (!row) throw notFound();
  return row;
}

export async function updateHrRequisition(actor: HrHiringActor, id: string, body: unknown): Promise<HrRequisitionView> {
  const { input, budget } = parseInput(body);
  const before = await theirRow(actor, id);
  const rules = await rulesFor(actor);
  await hrOrgTransaction(async (tx) => {
    // Both positions in id order, before the requisition.
    const positions = [...new Set([before.positionId, input.positionId])].filter((p) => p !== null).sort();
    for (const positionId of positions) await lockHrPosition(tx, positionId);
    const current = await lockedRequisition(tx, before.id);
    if (!EDITABLE.includes(current.status)) throw wrongState(current.status === "PENDING" ? "This requisition is waiting for approval. Withdraw it to change it." : "This requisition can no longer be changed.");
    await checkInput(tx, rules, input, current);
    const data = { ...input, hireBy: dateOf(input.hireBy) };
    const range = await budgetChange(tx, current, actor, budget);
    const changed = [...(Object.keys(data) as (keyof typeof data)[]).filter((k) => JSON.stringify(data[k]) !== JSON.stringify(current[k])), ...(range.budgetEnc === undefined ? [] : ["budget"])];
    if (changed.length === 0 && current.status === "DRAFT") return;
    await tx.hrRequisition.update({ where: { id: current.id }, data: { ...data, ...range, status: "DRAFT", openKey: input.positionId, inBudget: null, updatedById: actor.id }, select: { id: true } });
    await auditTx(tx, actor.id, "hr.requisition_updated", ENTITY, current.id, { code: current.code, changed }, ipOf(actor));
  }, clash);
  return viewAfter(before.id, actor);
}

/* ------------------------------------------------------------------ *
 * Submitting, withdrawing, cancelling
 * ------------------------------------------------------------------ */

export async function submitHrRequisition(actor: HrHiringActor, id: string): Promise<HrRequisitionView> {
  const before = await theirRow(actor, id);
  await assertHrmsModuleEnabled("hiring");
  const [required, refusedOverBudget] = await Promise.all([isPositionRequired(), isOverBudgetRefused(actor)]);
  const requestId = await hrOrgTransaction(async (tx) => {
    if (before.positionId === null) await tx.$queryRaw`SELECT id FROM \`HrDepartment\` WHERE id = ${before.departmentId} FOR UPDATE`;
    const row = await lockedRequisition(tx, before.id);
    if (!EDITABLE.includes(row.status)) throw wrongState("Only a draft can be submitted.");
    // Edited meanwhile: the department locked above is not the one to count.
    if (row.departmentId !== before.departmentId || row.positionId !== before.positionId) throw wrongState("This requisition was just changed. Reload it, then submit it again.");
    if (row.positionId === null && required) throw positionRequired();
    if (row.hireBy < hrToday()) throw datePassed();
    await assertLiveDepartment(tx, row.departmentId);
    if (row.positionId !== null && !(await isHrPositionAvailable(tx, row.positionId))) throw positionNotAvailable();
    const position = row.positionId === null ? null : await tx.hrPosition.findUnique({ where: { id: row.positionId }, select: { budgeted: true, departmentId: true } });
    // HR may have moved the position while this requisition was rejected and did not hold it.
    if (position && position.departmentId !== row.departmentId) throw invalid("The position has moved to another department. Edit this requisition and choose its department again.");
    const { inBudget } = await hrBudgetFor(tx, { position, departmentId: row.departmentId, openings: row.openings, hireBy: row.hireBy, requisitionId: row.id });
    if (!inBudget && refusedOverBudget) throw overBudget();
    await tx.hrRequisition.update({ where: { id: row.id }, data: { status: "PENDING", inBudget, openKey: row.positionId, updatedById: actor.id }, select: { id: true } });
    return openHrApproval(tx, { kind: "REQUISITION", subjectId: row.id, ownerId: row.requestedById, departmentId: row.departmentId, inBudget }, actor);
  }, clash);
  tellHrApproval(requestId, actor.id);
  return viewAfter(before.id, actor);
}

/** Possible while the module is off (D1). */
export async function withdrawHrRequisition(actor: HrHiringActor, id: string): Promise<HrRequisitionView> {
  const before = await theirRow(actor, id);
  await hrOrgTransaction(async (tx) => {
    const row = await lockedRequisition(tx, before.id);
    if (row.status !== "PENDING" || !(await withdrawHrApproval(tx, "REQUISITION", row.id, actor))) throw wrongState("This requisition is not waiting for approval.");
  });
  return viewAfter(before.id, actor);
}

/** An approved requisition, or a draft that would otherwise hold its position. Possible while the module is off (D1). */
export async function cancelHrRequisition(actor: HrHiringActor, id: string): Promise<HrRequisitionView> {
  const before = await theirRow(actor, id);
  await hrOrgTransaction(async (tx) => {
    const row = await lockedRequisition(tx, before.id);
    if (row.status !== "APPROVED" && row.status !== "DRAFT") throw wrongState(row.status === "PENDING" ? "This requisition is waiting for approval. Withdraw it first." : "This requisition is already closed.");
    // Opening a job locks this row too (hr-hiring/jobs.service.ts), so none can appear before this commits.
    if (isJobRunning(await tx.hrJob.findUnique({ where: { requisitionId: row.id }, select: { status: true } }))) throw hasJob();
    await tx.hrRequisition.update({ where: { id: row.id }, data: { status: "CANCELLED", openKey: null, updatedById: actor.id }, select: { id: true } });
    await auditTx(tx, actor.id, "hr.requisition_cancelled", ENTITY, row.id, { code: row.code, from: row.status, to: "CANCELLED" }, ipOf(actor));
  });
  return viewAfter(before.id, actor);
}

/**
 * The approval request engine (programme phase 2 D4 to D6). One request is one run of an approval chain: its steps are copied from
 * the chain at submission, and at most one is PENDING. A step is PENDING only while its request is.
 *
 * WHO DECIDES. Only the person the PENDING step names, while active. The person the request is for and the person who sent it are
 * kept out of every way in: the chain, the fallback copied at submission, a reassignment, and once more at the decision itself.
 * So is the person being replaced, who should not learn it from an approval, and everybody who wrote what is being decided.
 *
 * LOCKS. Every write locks the subject, then the request row (subjects.ts has the order), and reads the steps after that. So a
 * decision, an escalation and a withdrawal of one request run one after the other, and the later one sees what the earlier did.
 *
 * Audit rows hold ids, codes and statuses, never the note.
 */
import type { Prisma } from "@prisma/client";
import {
  hrApprovalDecisionSchema,
  hrApprovalReassignSchema,
  permissions,
  type HrApprovalChainKind,
  type HrApprovalInboxItem,
  type HrApprovalRequestView
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { forEachInOrder } from "../../utils/in-order.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { auditTx } from "../audit.service.js";
import { loadHrApprovalChain, loadHrChainFacts } from "../hr-organisation/approval-chains.service.js";
import { resolveHrApprovalChain } from "../hr-organisation/chain-resolver.js";
import { assertHrOrgPeople, HR_ORG_PERSON_WHERE, hrOrgPersonOf, hrOrgTransaction, ipOf, loadHrOrgPeople, type HrOrgActor } from "../hr-organisation/org-shared.js";
import { assertHrmsModuleEnabled, getHrmsStatus, isHrmsModuleOn } from "../hrms-settings.service.js";
import { approverWithModule } from "../module-access.service.js";
import { APPROVAL_KIND_MODULE } from "../module-access-kinds.js";
import { approvedBy, hrApprovalDueAt, isHrApprovalParty, nextHrApprovalStep } from "./approval-rules.js";
import { noticeHrApproval } from "./notices.js";
import { hrApprovalSubject, type HrApprovalEnd } from "./subjects.js";
import { askedOf, loadHrApprovalView, may, type HrViewer, type RequestRow, type StepRow } from "./views.js";

type Tx = Prisma.TransactionClient;
export type HrHiringActor = HrOrgActor & HrViewer;

const ENTITY = "HrApprovalRequest";
const LOG = "[hr-approvals]";

const notFound = () => new AppError(404, "This approval request was not found.", { code: "HR_APPROVAL_NOT_FOUND" });
const changed = () => new AppError(409, "This request has moved on. Reload to see where it is now.", { code: "HR_APPROVAL_CHANGED" });
const notYours = () => new AppError(403, "This step is waiting for someone else.", { code: "HR_APPROVAL_NOT_YOURS" });
const personInvalid = (message: string) => new AppError(422, message, { code: "HR_APPROVAL_PERSON_INVALID" });
export const noApprover = () =>
  new AppError(409, "Nobody can approve this. Ask HR to set the approval chain and a fallback person who is active and is not the requester.", { code: "HR_APPROVAL_NO_APPROVER" });

/** A locked request with the person being replaced and the writers, so isHrApprovalParty covers them. */
type LockedRequest = RequestRow & { concernsId: string | null; writerIds: string[] };
const writersOf = async (tx: Tx, kind: string, subjectId: string): Promise<string[]> => (await hrApprovalSubject(kind).writers?.(tx, subjectId)) ?? [];

const openKeyOf = (kind: string, subjectId: string) => `${kind}:${subjectId}`;
const stepsOf = (tx: Tx, requestId: string) => tx.hrApprovalStep.findMany({ where: { requestId } });

/** Tells the next approver, or the requester at the end. After the commit, best effort. */
export const tellHrApproval = (requestId: string, actorId: string | null) => runInBackground(noticeHrApproval(requestId, actorId), "hr-approval-notice");

/* ------------------------------------------------------------------ *
 * Moving a request, inside the caller's transaction
 * ------------------------------------------------------------------ */

async function endRequest(tx: Tx, request: RequestRow, end: HrApprovalEnd, now: Date, byId: string | null): Promise<void> {
  await tx.hrApprovalStep.updateMany({ where: { requestId: request.id, status: { in: ["WAITING", "PENDING"] } }, data: { status: "SKIPPED", dueAt: null } });
  await tx.hrApprovalRequest.update({ where: { id: request.id }, data: { status: end, openKey: null, decidedAt: now }, select: { id: true } });
  await hrApprovalSubject(request.kind).settle(tx, request.subjectId, end, byId);
}

/** No step is PENDING: asks the next person, or approves the request when nobody is left to ask. */
async function moveOn(tx: Tx, request: LockedRequest, now: Date, byId: string | null): Promise<void> {
  const steps = await stepsOf(tx, request.id);
  const { skip, ask } = nextHrApprovalStep(steps);
  if (skip.length > 0) await tx.hrApprovalStep.updateMany({ where: { id: { in: skip.map((s) => s.id) } }, data: { status: "SKIPPED" } });
  if (ask) {
    const dueAt = ask.personId === null ? null : hrApprovalDueAt(request, ask.personId, ask.escalateAfterDays, now);
    await tx.hrApprovalStep.update({ where: { id: ask.id }, data: { status: "PENDING", askedAt: now, dueAt }, select: { id: true } });
    return;
  }
  // Skips alone never approve anything.
  if (approvedBy(steps).size === 0) throw noApprover();
  await endRequest(tx, request, "APPROVED", now, byId);
}

export interface HrApprovalSubmission {
  kind: HrApprovalChainKind;
  subjectId: string;
  /** Whose request it is. When they are no longer active it becomes the actor's. */
  ownerId: string;
  /** Omitted: the owner's own. */
  departmentId?: string;
  inBudget: boolean;
}

/** Resolves the chain and opens the request. The caller holds the subject's lock and sets the subject's status. */
export async function openHrApproval(tx: Tx, input: HrApprovalSubmission, actor: HrOrgActor, now = new Date()): Promise<string> {
  const { kind, subjectId, departmentId, inBudget } = input;
  const chain = await loadHrApprovalChain(tx, kind);
  const concernsId = await hrApprovalSubject(kind).concerns(tx, subjectId);
  const writerIds = await writersOf(tx, kind, subjectId);
  const factsFor = (requesterId: string) => loadHrChainFacts(tx, chain, { kind, requesterId, inBudget, departmentId, excludedIds: [actor.id, concernsId, ...writerIds] });
  const loaded = (await factsFor(input.ownerId)) ?? (await factsFor(actor.id));
  if (!loaded) throw noApprover();
  const { steps, blocked } = resolveHrApprovalChain(chain, loaded.facts);
  if (blocked) throw noApprover();
  const request = await tx.hrApprovalRequest.create({
    data: { kind, subjectId, requestedById: loaded.facts.requesterId, submittedById: actor.id, inBudget, fallbackId: chain.fallbackId, status: "PENDING", openKey: openKeyOf(kind, subjectId), createdAt: now }
  });
  // A repeat waits like any other step: it is skipped only once that person has approved, since the earlier step may be reassigned.
  await tx.hrApprovalStep.createMany({
    data: steps.map((s, i) => ({
      requestId: request.id,
      sortOrder: i + 1,
      approver: s.approver,
      outcome: s.outcome,
      personId: s.personId,
      escalateAfterDays: chain.steps[i].escalateAfterDays,
      status: s.outcome === "SKIP_CONDITION" ? "SKIPPED" : "WAITING"
    }))
  });
  await moveOn(tx, { ...request, concernsId, writerIds }, now, actor.id);
  await auditTx(tx, actor.id, "hr.approval_submitted", ENTITY, request.id, { kind, subjectId, counts: { steps: steps.length } }, ipOf(actor));
  return request.id;
}

/** Ends the subject's PENDING request. The caller holds the subject's lock. false: it has none. */
export async function withdrawHrApproval(tx: Tx, kind: HrApprovalChainKind, subjectId: string, actor: HrOrgActor): Promise<boolean> {
  const openKey = openKeyOf(kind, subjectId);
  await tx.$queryRaw`SELECT id FROM \`HrApprovalRequest\` WHERE openKey = ${openKey} FOR UPDATE`;
  const request = await tx.hrApprovalRequest.findUnique({ where: { openKey } });
  if (!request) return false;
  await endRequest(tx, request, "WITHDRAWN", new Date(), actor.id);
  await auditTx(tx, actor.id || undefined, "hr.approval_withdrawn", ENTITY, request.id, { kind, subjectId }, ipOf(actor));
  return true;
}

/* ------------------------------------------------------------------ *
 * Deciding, reassigning, escalating
 * ------------------------------------------------------------------ */

/** Locks a request (its subject first) and returns it with its steps, and the one PENDING step. */
async function lockRequest(tx: Tx, request: RequestRow) {
  await hrApprovalSubject(request.kind).lock(tx, request.subjectId);
  await tx.$queryRaw`SELECT id FROM \`HrApprovalRequest\` WHERE id = ${request.id} FOR UPDATE`;
  const [row, steps] = [await tx.hrApprovalRequest.findUniqueOrThrow({ where: { id: request.id } }), await stepsOf(tx, request.id)];
  const locked: LockedRequest = { ...row, concernsId: await hrApprovalSubject(row.kind).concerns(tx, row.subjectId), writerIds: await writersOf(tx, row.kind, row.subjectId) };
  return { request: locked, steps, current: row.status === "PENDING" ? (steps.find((s) => s.status === "PENDING") ?? null) : null };
}

async function maySee(request: RequestRow, viewer: HrViewer): Promise<boolean> {
  if (may(viewer, permissions.HR_VIEW) || isHrApprovalParty(request, viewer.id)) return true;
  if ((await prisma.hrApprovalStep.count({ where: { requestId: request.id, ...askedOf(viewer.id) } })) > 0) return true;
  return hrApprovalSubject(request.kind).mayAlsoSee(prisma, request.subjectId, viewer.id);
}

/** The request, for someone who may see it: anyone else gets the 404 of an unknown id. */
async function requestFor(id: string, viewer: HrViewer): Promise<RequestRow> {
  const request = await prisma.hrApprovalRequest.findUnique({ where: { id } });
  if (!request || !(await maySee(request, viewer))) throw notFound();
  return request;
}

async function viewAfter(id: string, viewer: HrViewer): Promise<HrApprovalRequestView> {
  const request = await prisma.hrApprovalRequest.findUniqueOrThrow({ where: { id } });
  return loadHrApprovalView(prisma, request, viewer, await isHrmsModuleOn(hrApprovalSubject(request.kind).module));
}

const isActivePerson = async (db: Tx, id: string) => (await db.user.count({ where: { id, ...HR_ORG_PERSON_WHERE } })) > 0;

export async function decideHrApproval(actor: HrHiringActor, id: string, body: unknown): Promise<HrApprovalRequestView> {
  const input = hrApprovalDecisionSchema.parse(body);
  const before = await requestFor(id, actor);
  const wasTheirs = (await prisma.hrApprovalStep.count({ where: { id: input.stepId, requestId: before.id, personId: actor.id } })) > 0;
  const approve = input.decision === "APPROVE";
  // Rejecting stays possible while the module is off (D1).
  if (approve) await assertHrmsModuleEnabled(hrApprovalSubject(before.kind).module);
  await hrOrgTransaction(async (tx) => {
    const { request, current } = await lockRequest(tx, before);
    if (current?.id !== input.stepId) throw changed();
    if (current.personId !== actor.id) throw wasTheirs ? changed() : notYours();
    if (isHrApprovalParty(request, actor.id) || !(await isActivePerson(tx, actor.id))) throw notYours();
    const now = new Date();
    await tx.hrApprovalStep.update({ where: { id: current.id }, data: { status: approve ? "APPROVED" : "REJECTED", decidedAt: now, dueAt: null, note: input.note || null }, select: { id: true } });
    if (approve) await moveOn(tx, request, now, actor.id);
    else await endRequest(tx, request, "REJECTED", now, actor.id);
    await auditTx(tx, actor.id, approve ? "hr.approval_approved" : "hr.approval_rejected", ENTITY, request.id, { kind: request.kind, subjectId: request.subjectId, stepId: current.id }, ipOf(actor));
  });
  tellHrApproval(before.id, actor.id);
  return viewAfter(before.id, actor);
}

/** Hands the PENDING step to someone else. The route requires hr:config. `from`: only while it still waits for this person. */
export async function reassignHrApproval(actor: HrHiringActor, id: string, body: unknown, from?: string): Promise<HrApprovalRequestView> {
  const input = hrApprovalReassignSchema.parse(body);
  const before = await prisma.hrApprovalRequest.findUnique({ where: { id } });
  if (!before) throw notFound();
  await assertHrmsModuleEnabled(hrApprovalSubject(before.kind).module);
  await hrOrgTransaction(async (tx) => {
    const { request, steps, current } = await lockRequest(tx, before);
    if (current?.id !== input.stepId || (from !== undefined && current.personId !== from)) throw changed();
    await assertHrOrgPeople(tx, [input.personId]);
    if (isHrApprovalParty(request, input.personId)) throw personInvalid("Choose someone other than the requester, the person being replaced or somebody who wrote it.");
    if (input.personId === current.personId || approvedBy(steps).has(input.personId)) throw personInvalid("Choose someone who has not been asked to approve this yet.");
    if (!(await canTakeOver(tx, request, input.personId))) throw personInvalid("This person's role can't use the module this request belongs to. Choose someone else.");
    await giveStep(tx, request, current, input.personId, hrApprovalDueAt(request, input.personId, current.escalateAfterDays, new Date()));
    await auditTx(tx, actor.id, "hr.approval_reassigned", ENTITY, request.id, { kind: request.kind, subjectId: request.subjectId, stepId: current.id, from: current.personId, to: input.personId }, ipOf(actor));
  });
  tellHrApproval(before.id, actor.id);
  return viewAfter(before.id, actor);
}

/** Moves the PENDING step to another person, remembering who was asked first. */
async function giveStep(tx: Tx, request: RequestRow, step: StepRow, personId: string, dueAt: Date | null): Promise<void> {
  await tx.hrApprovalStep.update({ where: { id: step.id }, data: { personId, movedFromId: step.movedFromId ?? step.personId, askedAt: new Date(), dueAt }, select: { id: true } });
}

/** Not a party, active, and with a role that can still open a request of this kind. */
const canTakeOver = async (tx: Tx, request: RequestRow, personId: string) =>
  !isHrApprovalParty(request, personId) && (await isActivePerson(tx, personId)) && (await approverWithModule(personId, APPROVAL_KIND_MODULE[request.kind as HrApprovalChainKind])) !== null;

/** Kind and person of a waiting step whose person can't open it any more: gone, or every role they hold lost the module. */
const canStillDecide = async (kind: string, personId: string, active: boolean) => active && (await approverWithModule(personId, APPROVAL_KIND_MODULE[kind as HrApprovalChainKind])) !== null;

/** D6 for one step. false: nothing to do any more, or the fallback cannot decide, so the step stays and HR can reassign it. */
async function escalateOne(before: RequestRow, stepId: string, now: Date): Promise<boolean> {
  return hrOrgTransaction(async (tx) => {
    const { request, steps, current } = await lockRequest(tx, before);
    if (current?.id !== stepId || current.personId === null) return false;
    const late = current.dueAt !== null && current.dueAt <= now;
    if (!late && (await canStillDecide(request.kind, current.personId, await isActivePerson(tx, current.personId)))) return false;
    const { fallbackId } = request;
    if (fallbackId === null || fallbackId === current.personId || !(await canTakeOver(tx, request, fallbackId))) return false;
    if (approvedBy(steps).has(fallbackId)) {
      await tx.hrApprovalStep.update({ where: { id: current.id }, data: { status: "SKIPPED", dueAt: null }, select: { id: true } });
      await moveOn(tx, request, now, null);
    } else {
      await giveStep(tx, request, current, fallbackId, null);
    }
    await auditTx(tx, undefined, "hr.approval_escalated", ENTITY, request.id, { kind: request.kind, subjectId: request.subjectId, stepId: current.id, from: current.personId, to: fallbackId }, { actorType: "SYSTEM", actorLabel: "Approval time limits" });
    return true;
  });
}

/** One workspace's sweep: steps past their time limit, or waiting for someone who left or whose roles all lost the module. Safe to run twice, and on two replicas. */
export async function escalateHrApprovals(now: Date = new Date()): Promise<{ moved: number }> {
  const pending = await prisma.hrApprovalStep.findMany({ where: { status: "PENDING" }, select: { id: true, requestId: true, personId: true, dueAt: true } });
  if (pending.length === 0) return { moved: 0 };
  const people = await prisma.user.findMany({ where: { id: { in: [...new Set(pending.flatMap((s) => s.personId ?? []))] }, ...HR_ORG_PERSON_WHERE }, select: { id: true } });
  const active = new Set(people.map((p) => p.id));
  const requests = await prisma.hrApprovalRequest.findMany({ where: { id: { in: pending.map((s) => s.requestId) } } });
  const kindOf = new Map(requests.map((r) => [r.id, r.kind]));
  const waits = async (s: (typeof pending)[number]) => {
    const late = s.dueAt !== null && s.dueAt <= now;
    return late || !(await canStillDecide(kindOf.get(s.requestId) ?? "", s.personId ?? "", active.has(s.personId ?? "")));
  };
  const flags = await Promise.all(pending.map(waits));
  const due = pending.filter((_, i) => flags[i]);
  if (due.length === 0) return { moved: 0 };
  const status = await getHrmsStatus();
  let moved = 0;
  await forEachInOrder(due, async (step) => {
    try {
      const request = requests.find((r) => r.id === step.requestId);
      if (!request || !status.enabled[hrApprovalSubject(request.kind).module]) return;
      if (!(await escalateOne(request, step.id, now))) return;
      moved += 1;
      tellHrApproval(request.id, null);
    } catch (error) {
      console.error(`${LOG} request ${step.requestId} could not be moved on: ${error instanceof AppError ? error.code : errorCodeOf(error)}`);
    }
  });
  return { moved };
}

/* ------------------------------------------------------------------ *
 * The inbox
 * ------------------------------------------------------------------ */

/** `kindsOff`: the kinds of modules the viewer's role has lost (module-access-kinds.ts). */
export async function listHrApprovalInbox(viewerId: string, kindsOff: readonly HrApprovalChainKind[] = []): Promise<{ items: HrApprovalInboxItem[]; total: number }> {
  const steps = await prisma.hrApprovalStep.findMany({ where: { personId: viewerId, status: "PENDING" }, orderBy: [{ askedAt: "asc" }, { id: "asc" }] });
  if (steps.length === 0) return { items: [], total: 0 };
  const requests = await prisma.hrApprovalRequest.findMany({ where: { id: { in: steps.map((s) => s.requestId) }, ...(kindsOff.length > 0 ? { kind: { notIn: [...kindsOff] } } : {}) } });
  const kinds = [...new Set(requests.map((r) => r.kind))];
  const [people, ...facts] = await Promise.all([
    loadHrOrgPeople(prisma, requests.map((r) => r.requestedById)),
    ...kinds.map((kind) => hrApprovalSubject(kind).describe(prisma, requests.filter((r) => r.kind === kind).map((r) => r.subjectId)))
  ]);
  const items = steps.flatMap((step): HrApprovalInboxItem[] => {
    const request = requests.find((r) => r.id === step.requestId);
    const subject = request && facts[kinds.indexOf(request.kind)].get(request.subjectId);
    if (!request || !subject) return [];
    return [
      {
        requestId: request.id,
        stepId: step.id,
        kind: request.kind as HrApprovalChainKind,
        subjectId: request.subjectId,
        ...subject,
        requestedBy: hrOrgPersonOf(people, request.requestedById),
        since: (step.askedAt ?? step.updatedAt).toISOString(),
        dueAt: step.dueAt?.toISOString() ?? null,
        inBudget: request.inBudget
      }
    ];
  });
  return { items, total: items.length };
}

export const countHrApprovalsWaiting = (viewerId: string) => prisma.hrApprovalStep.count({ where: { personId: viewerId, status: "PENDING" } });

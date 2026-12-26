/**
 * Planning and handing over a leaver's work (programme phase 8 D12). A plan changes nothing. "Hand over" acts on the chosen lines now, each
 * in its own transaction, locked and read again: what is no longer the leaver's is GONE, not an error. The right to do it comes from the
 * exit; what the target needs (project membership, users:manage, hr:config) keeps its own rule.
 */
import type { HrExitHandover, Prisma } from "@prisma/client";
import { HR_HANDOVER_KIND_LABELS, hrHandoverApplySchema, hrHandoverKinds, hrHandoverSaveSchema, permissions, type HrHandoverApplyInput, type HrHandoverApplyResult, type HrHandoverKind, type HrHandoverView, type HrOrgPerson } from "@timesheet/shared";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { forEachInOrder } from "../../utils/in-order.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { prisma } from "../../config/prisma.js";
import { auditTx } from "../audit.service.js";
import { reassignHrApproval } from "../hr-approval-requests/approval-requests.service.js";
import { may } from "../hr-approval-requests/views.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { tickHrChecklistActions } from "../hr-checklists/checklist-actions.js";
import { syncHrChecklistSubjectSafely } from "../hr-checklists/checklist-sync.js";
import { ipOf } from "../hr-organisation/org-shared.js";
import { activeHrPeople, searchHrPeople } from "../hr-support/people.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { mayAssignToProject, writeProjectAssignment } from "../project-assign.service.js";
import { assertValidManager } from "../reporting-line.service.js";
import { writeTicketAssignee } from "../ticket-assign.service.js";
import { assertMayActOn, loadAuthorityTarget } from "../user-authority.service.js";
import { exitWorkTransaction, loadHandoverSight, type ExitSight } from "./access.js";
import { exitChanged, exitForbidden, exitState, handoverPerson } from "./errors.js";
import { hrHandoverLeft } from "./handover-left.js";
import { heldItems } from "./handover-lines.js";
import { ADD_TO_PROJECT_FIRST, appliesHandover, getExitHandover, plansHandover, WHO_APPROVAL, WHO_REPORT } from "./handover-view.js";
import { handoverNotice, tellHrWork } from "./notices.js";
import type { HrExitActor } from "./settings.js";

type Tx = Prisma.TransactionClient;
const ENTITY = "HrExit";
const subjectMeta = (sight: ExitSight) => ({ exitId: sight.exit.id, subjectUserId: sight.exit.userId });

/* ---------- Planning ---------- */

/** Two letters at least, ten people at most, never the leaver. */
export async function searchHandoverPeople(viewer: HrExitActor, exitId: string, query: string): Promise<{ items: HrOrgPerson[] }> {
  const sight = await loadHandoverSight(viewer, exitId);
  if (!plansHandover(sight)) throw exitForbidden();
  const q = query.replace(/[%_\\]/g, "").trim();
  return { items: q.length < 2 ? [] : await searchHrPeople(q, 10, sight.leaver.id) };
}

async function assertNewOwners(tx: Tx, sight: ExitSight, items: ReadonlyArray<{ kind: HrHandoverKind; itemId: string; newOwnerId: string | null }>): Promise<void> {
  const ids = [...new Set(items.flatMap((i) => i.newOwnerId ?? []))];
  const active = await activeHrPeople(tx, ids);
  // A colleague who leaves too is not refused: that would tell. HR is warned on the page (newOwnerLeaving).
  if (!ids.every((id) => active.has(id) && !sameUserId(id, sight.leaver.id))) throw handoverPerson("Choose another active person.");
  if (items.some((i) => i.kind === "REPORT" && i.newOwnerId !== null && sameUserId(i.itemId, i.newOwnerId))) throw handoverPerson("Somebody cannot report to themselves. Choose another person.");
}

/** Refuses a line that is not the leaver's any more; a project that was handed over is finished. */
async function assertHeld(tx: Tx, sight: ExitSight, items: ReadonlyArray<{ kind: HrHandoverKind; itemId: string }>, plans: readonly HrExitHandover[]): Promise<void> {
  for (const kind of hrHandoverKinds) {
    const wanted = items.filter((i) => i.kind === kind).map((i) => i.itemId);
    if (wanted.length === 0) continue;
    const held = new Set(await heldItems(tx, sight.leaver.id, kind, wanted.length, wanted));
    const over = plans.some((p) => p.kind === "PROJECT" && kind === "PROJECT" && p.doneAt !== null && wanted.includes(p.itemId));
    if (over || !wanted.every((id) => held.has(id))) throw exitState("Some of these lines are no longer open. Load the latest, then try again.");
  }
}

export async function saveExitHandover(actor: HrExitActor, exitId: string, body: unknown): Promise<HrHandoverView> {
  const { items } = hrHandoverSaveSchema.parse(body);
  const early = await loadHandoverSight(actor, exitId);
  if (!plansHandover(early)) throw exitForbidden();
  await assertHrmsModuleEnabled("offboarding");
  await exitWorkTransaction(actor, early, async (tx, sight) => {
    if (!plansHandover(sight)) throw exitForbidden();
    // Every write of this exit holds its HrExit row, so what is read here stays.
    const plans = (await tx.hrExitHandover.findMany({ where: { exitId, itemId: { in: items.map((i) => i.itemId) } } })) as HrExitHandover[];
    const planOf = (i: { kind: string; itemId: string }) => plans.find((p) => p.kind === i.kind && p.itemId === i.itemId);
    if (items.some((i) => (planOf(i)?.version ?? 0) !== i.seen)) throw exitChanged();
    await assertHeld(tx, sight, items, plans);
    await assertNewOwners(tx, sight, items);
    for (const { kind, itemId, newOwnerId, note } of items) {
      const plan = planOf({ kind, itemId });
      const data = { newOwnerId, note: note === "" ? null : note, plannedById: actor.id };
      if (plan) await tx.hrExitHandover.update({ where: { id: plan.id }, data: { ...data, doneAt: null, doneById: null, version: { increment: 1 } }, select: { id: true } });
      else await tx.hrExitHandover.create({ data: { exitId, kind, itemId, ...data }, select: { id: true } });
    }
    await auditTx(tx, actor.id, "hr.exit_handover_planned", ENTITY, exitId, { ...subjectMeta(sight), lines: items.length, withOwner: items.filter((i) => i.newOwnerId !== null).length }, ipOf(actor));
  });
  return getExitHandover(actor, exitId);
}

/* ---------- Handing over ---------- */

type Item = HrHandoverApplyInput["items"][number];
/** A refusal of one line. Its words are shown beside the line. */
const lineRefused = (message: string) => new AppError(422, message, { code: "HR_HANDOVER_PERSON" });
type Outcome = "DONE" | "GONE";

/** The plan as the caller saw it, under the lock on the exit. */
async function planTx(tx: Tx, exitId: string, item: Item): Promise<HrExitHandover & { newOwnerId: string }> {
  const plan = await tx.hrExitHandover.findUnique({ where: { exitId_kind_itemId: { exitId, kind: item.kind, itemId: item.itemId } } });
  if (plan?.version !== item.seen || plan.doneAt !== null) throw exitChanged();
  const { newOwnerId } = plan;
  if (newOwnerId === null) throw lineRefused("Choose a new owner first.");
  if (!(await activeHrPeople(tx, [newOwnerId])).has(newOwnerId)) throw lineRefused("This person is not active any more. Choose somebody else.");
  return { ...plan, newOwnerId };
}
async function finishTx(tx: Tx, actor: HrExitActor, sight: ExitSight, plan: HrExitHandover): Promise<void> {
  await tx.hrExitHandover.update({ where: { id: plan.id }, data: { doneAt: new Date(), doneById: actor.id, version: { increment: 1 } }, select: { id: true } });
  await auditTx(tx, actor.id, "hr.exit_handed_over", ENTITY, sight.exit.id, { ...subjectMeta(sight), kind: plan.kind, itemId: plan.itemId, to: plan.newOwnerId }, ipOf(actor));
}

interface Line {
  actor: HrExitActor;
  early: ExitSight;
  item: Item;
  newOwnerId: string;
}
/** One line: the exit and the people locked, the right and the plan read again, then `move` and the tick on the line. */
function lineTransaction({ actor, early, item, newOwnerId }: Line, move: (tx: Tx, sight: ExitSight) => Promise<Outcome>, also: readonly string[] = []): Promise<Outcome> {
  return exitWorkTransaction(actor, early, async (tx, sight) => {
    if (!appliesHandover(sight)) throw exitForbidden();
    const plan = await planTx(tx, sight.exit.id, item);
    if (plan.newOwnerId !== newOwnerId) throw exitChanged();
    const outcome = await move(tx, sight);
    if (outcome === "DONE") await finishTx(tx, actor, sight, plan);
    return outcome;
  }, [newOwnerId, ...also]);
}

const held = async (tx: Tx, sight: ExitSight, { kind, itemId }: Item) => (await heldItems(tx, sight.leaver.id, kind, 1, [itemId])).length > 0;

function handTicket(line: Line): Promise<Outcome> {
  const { actor, item, newOwnerId } = line;
  return lineTransaction(line, async (tx, sight) => {
    await tx.$queryRaw`SELECT id FROM \`Ticket\` WHERE id = ${item.itemId} FOR UPDATE`;
    if (!(await held(tx, sight, item))) return "GONE";
    const ticket = await tx.ticket.findUniqueOrThrow({ where: { id: item.itemId }, select: { id: true, needsReview: true, projectId: true } });
    if ((await tx.userProjectAssignment.count({ where: { projectId: ticket.projectId, userId: newOwnerId } })) === 0) throw lineRefused(ADD_TO_PROJECT_FIRST);
    await writeTicketAssignee(tx, ticket, newOwnerId);
    await auditTx(tx, actor.id, "ticket.assigned", "Ticket", ticket.id, { assigneeId: newOwnerId }, ipOf(actor));
    return "DONE";
  });
}

function handProject(line: Line): Promise<Outcome> {
  const { actor, item, newOwnerId } = line;
  return lineTransaction(line, async (tx, sight) => {
    if (!(await held(tx, sight, item))) return "GONE";
    if (!(await mayAssignToProject(actor, item.itemId, newOwnerId, tx))) throw lineRefused("You can only add yourself or your direct reports to projects you belong to.");
    await writeProjectAssignment(tx, item.itemId, newOwnerId);
    await auditTx(tx, actor.id, "project.user_assigned", "Project", item.itemId, { userId: newOwnerId }, ipOf(actor));
    return "DONE";
  });
}

/** The manager change of Users: who may act on whom, and no loop in the reporting line. */
async function handReport(line: Line): Promise<Outcome> {
  const { actor, item, newOwnerId } = line;
  if (!may(actor, permissions.USERS_MANAGE)) throw lineRefused(WHO_REPORT);
  assertMayActOn({ id: actor.id, role: actor.role ?? "" }, await loadAuthorityTarget(item.itemId));
  await assertValidManager(item.itemId, newOwnerId);
  const outcome = await lineTransaction(line, async (tx, sight) => {
    if (!(await held(tx, sight, item))) return "GONE";
    await tx.user.update({ where: { id: item.itemId }, data: { managerId: newOwnerId }, select: { id: true } });
    await auditTx(tx, actor.id, "user.updated", "User", item.itemId, { managerId: newOwnerId }, ipOf(actor));
    return "DONE";
  }, [item.itemId]);
  if (outcome === "DONE") await syncHrChecklistSubjectSafely(item.itemId);
  return outcome;
}

/** Through the approval engine, which keeps its own rules and tells the new person. The step moves first, then the line is closed. */
async function handApproval(line: Line): Promise<Outcome> {
  const { actor, early, item, newOwnerId } = line;
  if (!may(actor, permissions.HR_CONFIG)) throw lineRefused(WHO_APPROVAL);
  const waits = () => prisma.hrApprovalStep.findFirst({ where: { id: item.itemId, status: "PENDING", personId: early.leaver.id }, select: { requestId: true } });
  // Checked before the step moves, as that is a transaction of its own.
  await lineTransactionCheck(line);
  const step = await waits();
  if (step === null) return "GONE";
  try {
    await reassignHrApproval(actor, step.requestId, { stepId: item.itemId, personId: newOwnerId }, early.leaver.id);
  } catch (error) {
    if ((await waits()) === null) return "GONE";
    throw error;
  }
  return lineTransaction(line, async () => "DONE");
}
const lineTransactionCheck = ({ actor, early, item }: Line) =>
  exitWorkTransaction(actor, early, async (tx, sight) => {
    if (!appliesHandover(sight)) throw exitForbidden();
    await planTx(tx, sight.exit.id, item);
  });

const HAND: Record<HrHandoverKind, (line: Line) => Promise<Outcome>> = { TICKET: handTicket, PROJECT: handProject, REPORT: handReport, APPROVAL: handApproval };

const WORDS: Record<Exclude<HrHandoverKind, "APPROVAL">, [string, string]> = { TICKET: ["ticket", "tickets"], PROJECT: ["project", "projects"], REPORT: ["team member", "team members"] };
/** One notice each, whatever the number of lines. The approval engine told its people already; nobody is told what they gave themselves. */
function tellNewOwners(actor: HrExitActor, moved: ReadonlyArray<{ kind: HrHandoverKind; to: string }>): void {
  for (const to of new Set(moved.map((m) => m.to))) {
    if (sameUserId(to, actor.id)) continue;
    const counts = (["TICKET", "PROJECT", "REPORT"] as const).map((kind) => ({ one: WORDS[kind][0], many: WORDS[kind][1], count: moved.filter((m) => m.to === to && m.kind === kind).length }));
    if (counts.some((c) => c.count > 0)) tellHrWork([to], handoverNotice(counts));
  }
}

function messageOf(error: unknown, item: Item): string {
  if (error instanceof AppError && error.statusCode < 500) return error.message;
  console.error(`[hr-exit-work] a ${item.kind} line was not handed over: ${errorCodeOf(error)}`);
  return `${HR_HANDOVER_KIND_LABELS[item.kind]}: this line could not be handed over. Try again.`;
}

export async function applyExitHandover(actor: HrExitActor, exitId: string, body: unknown): Promise<HrHandoverApplyResult> {
  const { items } = hrHandoverApplySchema.parse(body);
  const early = await loadHandoverSight(actor, exitId);
  if (!appliesHandover(early)) throw exitForbidden();
  const plans = await prisma.hrExitHandover.findMany({ where: { exitId, itemId: { in: items.map((i) => i.itemId) } }, select: { kind: true, itemId: true, newOwnerId: true } });
  const moved: Array<{ kind: HrHandoverKind; to: string }> = [];
  const failed: HrHandoverApplyResult["failed"] = [];
  await forEachInOrder(items, async (item) => {
    try {
      const newOwnerId = plans.find((p) => p.kind === item.kind && p.itemId === item.itemId)?.newOwnerId ?? null;
      if (newOwnerId === null) throw lineRefused("Choose a new owner first.");
      if ((await HAND[item.kind]({ actor, early, item, newOwnerId })) === "DONE") moved.push({ kind: item.kind, to: newOwnerId });
    } catch (error) {
      failed.push({ kind: item.kind, itemId: item.itemId, message: messageOf(error, item) });
    }
  });
  tellNewOwners(actor, moved);
  const { userId } = early.exit;
  if (moved.length > 0 && (await hrHandoverLeft(prisma, [{ exitId, userId }])).get(userId) === 0) runInBackground(tickHrChecklistActions({ userId }, ["HANDOVER"]), "hr-exit-work");
  return { view: await getExitHandover(actor, exitId), done: moved.length, failed };
}

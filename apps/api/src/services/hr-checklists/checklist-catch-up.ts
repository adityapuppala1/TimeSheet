/**
 * HRMS programme phase 5 D14, the other order: a part that was finished BEFORE its checklist started, or before a joiner became an
 * employee. Run after the commit of a start and of a conversion: every open action task whose fact is already true is ticked by
 * tickHrChecklistActions (same locks, same checks, same audit), except a task somebody reopened by hand. Never throws.
 */
import type { HrChecklistAction } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { hasWholeHrPack } from "../hr-assets/moves.js";
import { HR_EXIT_WORK_STATUSES } from "../hr-exit-work/access.js";
import { hrHandoverLeft } from "../hr-exit-work/handover-left.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";
import { getHrJoiningSettings } from "../hr-joining/settings.js";
import { loadHrJoinerState } from "../hr-joining/state.js";
import { hrDetailsComplete } from "../hr-joining/steps.js";
import type { HrPreJoinerRow } from "../hr-pre-joiners/pre-joiner-lock.js";
import { listMyHrPolicies } from "../hr-policy-library/acknowledgement.service.js";
import { tickHrChecklistActions, type HrChecklistActionSubject } from "./checklist-actions.js";

type Fact = (subject: HrChecklistActionSubject) => Promise<boolean>;

const ownerOf = (s: HrChecklistActionSubject) => ("userId" in s ? { userId: s.userId } : { preJoinerId: s.preJoinerId });
/** A fact only a person with an account can have. */
const ofUser = (fact: (userId: string) => Promise<boolean>): Fact => async (s) => ("userId" in s ? fact(s.userId) : false);

async function joinerState(preJoinerId: string) {
  const joiner = await prisma.hrPreJoiner.findUnique({ where: { id: preJoinerId } });
  return joiner ? loadHrJoinerState(prisma, joiner as HrPreJoinerRow, await getHrJoiningSettings()) : null;
}

const detailsDone: Fact = async (s) => {
  if ("userId" in s) return (await prisma.hrChangeRequest.count({ where: { kind: "JOINING_DETAILS", subjectUserId: s.userId, status: "APPROVED" } })) > 0;
  // Nothing saved yet is not "done", even where every field is optional.
  if ((await prisma.hrJoinerDetails.count({ where: { preJoinerId: s.preJoinerId } })) === 0) return false;
  const state = await joinerState(s.preJoinerId);
  return state !== null && hrDetailsComplete(state.steps);
};

const policiesRead: Fact = async (s) => {
  if ("preJoinerId" in s) return (await joinerState(s.preJoinerId))?.steps.some((step) => step.kind === "POLICIES" && step.state === "DONE") ?? false;
  const mine = await listMyHrPolicies({ id: s.userId, role: "EMPLOYEE", permissions: [] });
  const asked = [...(mine.privacyNotice ? [mine.privacyNotice] : []), ...mine.policies];
  return asked.length > 0 && asked.every((p) => p.status === "ACKNOWLEDGED");
};

const planHas = (part: (plan: { buddyId: string | null; firstWeek: unknown; goals: unknown }) => boolean): Fact => async (s) => {
  const plan = await prisma.hrJoiningPlan.findFirst({ where: ownerOf(s), select: { buddyId: true, firstWeek: true, goals: true } });
  return plan !== null && part(plan);
};
const filled = (list: unknown) => Array.isArray(list) && list.length > 0;

const letterIssued = (kind: "APPOINTMENT" | "RELIEVING"): Fact => async (s) => (await prisma.hrLetter.count({ where: { ...ownerOf(s), kind, status: "ISSUED" } })) > 0;

const currentExitId = async (userId: string) =>
  (await prisma.hrExit.findFirst({ where: { userId, status: { in: [...HR_EXIT_WORK_STATUSES] }, erasedAt: null }, orderBy: { createdAt: "desc" }, select: { id: true } }))?.id ?? null;

const FACTS: Record<HrChecklistAction, Fact> = {
  DETAILS: detailsDone,
  POLICIES: policiesRead,
  ASSETS: ofUser((userId) => hasWholeHrPack(userId)),
  // Somebody who never held anything is left to HR: more may still be issued.
  ASSETS_BACK: ofUser(async (userId) => (await prisma.hrAssetIssue.count({ where: { userId } })) > 0 && (await prisma.hrAssetIssue.count({ where: { userId, openKey: { not: null } } })) === 0),
  BUDDY: planHas((plan) => plan.buddyId !== null),
  FIRST_WEEK: planHas((plan) => filled(plan.firstWeek)),
  GOALS: planHas((plan) => filled(plan.goals)),
  APPOINTMENT_LETTER: letterIssued("APPOINTMENT"),
  BACKGROUND_CHECK: async (s) => (await prisma.hrBackgroundCheck.count({ where: { ...ownerOf(s), status: { in: ["CLEAR", "CONCERN", "NOT_NEEDED"] } } })) > 0,
  HANDOVER: ofUser(async (userId) => {
    const exitId = await currentExitId(userId);
    if (exitId === null || (await prisma.hrExitHandover.count({ where: { exitId, doneAt: { not: null } } })) === 0) return false;
    return (await hrHandoverLeft(prisma, [{ exitId, userId }])).get(userId) === 0;
  }),
  CLEARANCE: ofUser(async (userId) => {
    const exitId = await currentExitId(userId);
    if (exitId === null) return false;
    const areas = await prisma.hrExitClearance.findMany({ where: { exitId }, select: { state: true } });
    return areas.length > 0 && areas.every((a) => a.state !== "OPEN");
  }),
  EXIT_LETTERS: letterIssued("RELIEVING")
};

async function holds(subject: HrChecklistActionSubject, action: HrChecklistAction): Promise<boolean> {
  try {
    return await FACTS[action](subject);
  } catch (error) {
    console.error(`[hr-checklist-action] a finished step was not checked: ${errorCodeOf(error)}`);
    return false;
  }
}

/** What the joining page shows as done now: asked before a conversion, which moves or removes what it is read from. */
export async function hrJoinerPageFacts(preJoinerId: string): Promise<HrChecklistAction[]> {
  const actions = ["DETAILS", "POLICIES"] as const;
  const done = await Promise.all(actions.map((a) => holds({ preJoinerId }, a)));
  return actions.filter((_, i) => done[i]);
}

/** After an acceptance in the policy library: ticks the "Policies" task once nothing asked of the person is left to accept. Never throws. */
export async function tickHrPoliciesRead(userId: string): Promise<void> {
  try {
    if (!(await isHrmsModuleOn("onboarding"))) return;
    const run = await prisma.hrChecklistRun.findFirst({ where: { subjectUserId: userId, status: "OPEN" }, select: { id: true } });
    if (run && (await policiesRead({ userId }))) await tickHrChecklistActions({ userId }, ["POLICIES"], { keepReopened: true });
  } catch (error) {
    console.error(`[hr-checklist-action] the policies step was not looked at: ${errorCodeOf(error)}`);
  }
}

/** Ticks the open action tasks whose part is already done. `known` were established before what they are read from moved. */
export async function catchUpHrChecklist(subject: HrChecklistActionSubject, known: readonly HrChecklistAction[] = []): Promise<number> {
  try {
    const where = "userId" in subject ? { subjectUserId: subject.userId } : { preJoinerId: subject.preJoinerId };
    const runs = await prisma.hrChecklistRun.findMany({ where: { ...where, status: "OPEN" }, select: { id: true } });
    if (runs.length === 0) return 0;
    const open = await prisma.hrChecklistTask.findMany({ where: { runId: { in: runs.map((r) => r.id) }, status: { in: ["TODO", "BLOCKED"] } }, select: { action: true } });
    const done: HrChecklistAction[] = [];
    for (const action of new Set(open.map((t) => t.action as HrChecklistAction | null))) {
      if (action && FACTS[action] && (known.includes(action) || (await holds(subject, action)))) done.push(action);
    }
    return await tickHrChecklistActions(subject, done, { keepReopened: true });
  } catch (error) {
    console.error(`[hr-checklist-action] finished steps were not looked for: ${errorCodeOf(error)}`);
    return 0;
  }
}

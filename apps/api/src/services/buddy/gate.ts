/**
 * May this person use Buddy Chat now? Asked first by every route.
 *
 * FOUR THINGS MUST ALL SAY YES: the switch, the role, the kind of account, and the plan. The first three are read again on every
 * request, the last two of them by requireAuth. The plan may be 5 seconds old. The switch comes first, so a workspace that never used
 * Buddy Chat pays one small read and nothing is written for it.
 * What is the same for the whole workspace is read once for requests that ask in the same moment (shared-read.ts, sameMoment): the read begins after
 * the last of them asked, so nobody is let in by an answer from before the switch was turned off.
 *
 * READING GOES ON when the switch or the plan ended: people keep what they have, and nothing can be sent or changed. A role or an
 * account that is refused closes everything, and so does a server without the right keys.
 *
 * This is not the check for ONE CHAT: that is access.ts.
 */
import { BUDDY_ACCOUNT_TYPE, BUDDY_AI_SWITCHES, buddyAiHelpers, deniedForRole, NO_BUDDY_AI, effectiveBuddySettings, mayCreateBuddyGroups, BUDDY_LIMITS, type BuddyAiCan, type BuddyAiHelper, type BuddyOffReason, type BuddyPlan, type BuddyPrivateMode, type BuddyPrivateStop, type BuddySettings, type BuddyStatus, BUDDY_PRIVATE_CODES } from "@timesheet/shared";
import { privateChatPossible } from "../../config/buddy-private-trial.js";
import { onControlChange } from "../../config/control-change-hook.js";
import { env } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { AppError } from "../../middleware/error.js";
import { BUDDY_KEYS_MESSAGE, buddyKeysConfigured, type BuddyWorkspaceKeyInUse } from "../../utils/buddy-crypto.js";
import { ShortCache } from "../../utils/short-cache.js";
import { getModuleRules, hasModule, planLeavesOut } from "../module-access.service.js";
import { rememberBuddyInUse } from "./in-use.js";
import { privateModeOf, privateRoom, type PrivateRoom } from "./private/mode.js";
import { openDevices } from "./private/open-devices.js";
import { assertRulesAccepted, hasAcceptedRules } from "./rules.js";
import { anyBuddyAi, getBuddyPlan, NOT_IN_PLAN_MESSAGE, readBuddyStored, WRONG_KEYS_MESSAGE } from "./settings.js";
import { sameMoment } from "./shared-read.js";
import { getWorkspaceKey, usualWorkspaceKey, workspaceKeyOpens } from "./workspace-key.js";

/** In the same words as services/ai.service.ts#askBuddyHelp. */
const BUDDY_AI_MASTER_MESSAGE = "AI is switched off for this workspace. A super admin can switch it on in Workspace settings, AI.";

export interface BuddyUser {
  id: string;
  role: string;
  deniedModules?: readonly string[];
  /** As it was read for this request (requireAuth). Without it, it is read here. */
  accountType?: string;
  isAgent?: boolean;
  /** Of the sign-in this request comes from. Only investigations ask how it was made. */
  sessionId?: string;
}
interface Decision {
  reason: BuddyOffReason | null;
  /** Said instead of the usual sentence for the reason. */
  message?: string;
  /** 0: the workspace never touched Buddy Chat. */
  version: number;
  settings: BuddySettings;
  plan: BuddyPlan | null;
}

/** Employees only, asked on every request: an account that becomes External loses its chats at once, the old ones too. */
async function accountMayUse(asked: BuddyUser): Promise<boolean> {
  const user = asked.accountType === undefined ? await prisma.user.findUnique({ where: { id: asked.id }, select: { accountType: true, isAgent: true } }) : asked;
  return user !== null && !user.isAgent && user.accountType === BUDDY_ACCOUNT_TYPE;
}

/** What the plan includes, kept for a few seconds: four queries in another database. A plan changed on this server counts at once. The switch, the
 *  role and the account are never kept. */
export const plans = new ShortCache<BuddyPlan>();
onControlChange(() => plans.clear());

/** The cheapest question first. Only the last one goes to the plan. */
async function decide(user: BuddyUser): Promise<Decision> {
  const { orgId } = requireTenantContext();
  const { settings, version } = await sameMoment(`settings:${orgId}`, () => readBuddyStored());
  const no = (reason: BuddyOffReason): Decision => ({ reason, version, settings, plan: null });
  if (!settings.enabled) return no("OFF");
  if (!hasModule(user, "buddy.chat")) return no(planLeavesOut("buddy.chat") ? "NOT_IN_PLAN" : "ROLE");
  if (!(await accountMayUse(user))) return no("ACCOUNT");
  if (!buddyKeysConfigured()) return no("SERVER");
  if (!(await workspaceKeyOpens(orgId))) return { ...no("SERVER"), message: WRONG_KEYS_MESSAGE };
  const plan = await plans.get(orgId, () => getBuddyPlan(orgId));
  return plan.chat ? { reason: null, version, settings: effectiveBuddySettings(settings, plan), plan } : no("NOT_IN_PLAN");
}

/** The switch or the plan said no. May this person still read the chats they have? The role is asked by itself here: what the plan
 *  leaves out is missing for everybody, and would hide that this role was refused as well. */
async function stillReads(user: BuddyUser, { reason, version }: Decision): Promise<boolean> {
  if ((reason !== "OFF" && reason !== "NOT_IN_PLAN") || version === 0) return false;
  const chat = await prisma.buddyChatMember.findFirst({ where: { userId: user.id, OR: [{ leftAt: null }, { toSeq: { not: null } }] }, select: { chatId: true } });
  if (!chat || deniedForRole(user.role, (await getModuleRules()).denies).has("buddy.chat")) return false;
  return (await accountMayUse(user)) && buddyKeysConfigured() && workspaceKeyOpens(requireTenantContext().orgId);
}

const mayCreateGroups = (user: BuddyUser, settings: BuddySettings, plan: BuddyPlan): boolean => plan.groups && hasModule(user, "buddy.groups") && mayCreateBuddyGroups(settings.groupCreators, user.role);

/* ---------- AI help ---------- */

/** The workspace's own switch for all AI. Asked only when a helper of the chat is on. */
const aiIsOn = async (): Promise<boolean> => (await prisma.globalAISettings.findUnique({ where: { id: "global" }, select: { aiEnabled: true } }))?.aiEnabled === true;

async function aiCan(user: BuddyUser, settings: BuddySettings): Promise<BuddyAiCan> {
  if (!anyBuddyAi(settings) || !hasModule(user, "buddy.ai") || !(await sameMoment(`ai:${requireTenantContext().orgId}`, aiIsOn))) return { ...NO_BUDDY_AI };
  return Object.fromEntries(buddyAiHelpers.map((helper) => [helper, settings[BUDDY_AI_SWITCHES[helper]]])) as BuddyAiCan;
}

const AI_REFUSED: Record<BuddyAiHelper, string> = {
  catchUp: "Summaries of what you missed are switched off for this workspace.",
  improveText: "Help with your text is switched off for this workspace.",
  translate: "Translating messages is switched off for this workspace.",
  draftTicket: "Ticket drafts from a chat are switched off for this workspace."
};
/** May this person use this helper now? After buddyWriter, and after the chat itself was opened. The refusal says which part is off. */
export async function assertMayUseAi(user: BuddyUser, caller: BuddyCaller, helper: BuddyAiHelper): Promise<void> {
  const no = (message: string, code: string) => new AppError(403, message, { code });
  // `caller.settings` is cut to the plan: a switch that is on would look switched off.
  const plan = await plans.get(caller.orgId, () => getBuddyPlan(caller.orgId));
  if (!plan.ai || planLeavesOut("buddy.ai")) throw no("AI help in chats is not in your plan.", "BUDDY_AI_NOT_IN_PLAN");
  if (!hasModule(user, "buddy.ai")) throw no("Your role can't use AI help in chats.", "BUDDY_AI_ROLE");
  if (!caller.settings[BUDDY_AI_SWITCHES[helper]]) throw no(AI_REFUSED[helper], "BUDDY_AI_OFF");
  if (!(await aiIsOn())) throw no(BUDDY_AI_MASTER_MESSAGE, "BUDDY_AI_MASTER_OFF");
}

/* ---------- Investigations ---------- */

/** May investigations be asked for, decided and opened now, as far as the switch, the plan and the role go? WHO may is asked by itself
 *  (investigations/people.ts). null: yes. */
async function investigationsRefusal(user: BuddyUser, { settings, plan }: Decision): Promise<AppError | null> {
  const no = (message: string, code: string) => new AppError(403, message, { code });
  if (!plan?.investigations || planLeavesOut("buddy.investigations")) return no("Investigations are not in your plan.", "BUDDY_INVESTIGATIONS_NOT_IN_PLAN");
  if (!hasModule(user, "buddy.investigations")) return no("Your role can't use investigations.", "BUDDY_INVESTIGATIONS_ROLE");
  return settings.investigationsEnabled ? null : no("Investigations are switched off for this workspace.", "BUDDY_INVESTIGATIONS_OFF");
}
export async function investigationWriter(user: BuddyUser): Promise<BuddyCaller> {
  const decision = await decide(user);
  if (decision.reason !== null) throw refusal(decision);
  const refused = await investigationsRefusal(user, decision);
  if (refused) throw refused;
  return callerOf(user, decision);
}
/** The same as an answer. ROLE: only this person can't, OFF: nobody can. */
export async function whyInvestigationsAreOff(user: BuddyUser): Promise<"OFF" | "ROLE" | null> {
  const decision = await decide(user);
  if (decision.reason !== null) return decision.reason === "ROLE" || decision.reason === "ACCOUNT" ? "ROLE" : "OFF";
  const refused = await investigationsRefusal(user, decision);
  if (refused === null) return null;
  return refused.code === "BUDDY_INVESTIGATIONS_ROLE" ? "ROLE" : "OFF";
}
export const investigationsAreOn = async (user: BuddyUser): Promise<boolean> => (await whyInvestigationsAreOff(user)) === null;

/** Said whether or not this person may use the chat: somebody who resets passwords may be one who can't. */
const privatePossible = (): Pick<BuddyStatus, "privatePossible"> => (privateChatPossible(requireTenantContext().orgSlug, env) ? { privatePossible: true } : {});

export async function getBuddyStatus(user: BuddyUser): Promise<BuddyStatus> {
  const decision = await decide(user);
  const { reason, settings, plan } = decision;
  if (reason !== null || plan === null) return { available: false, readOnly: await stillReads(user, decision), reason, can: { createGroups: false, sendFiles: false, useAi: { ...NO_BUDDY_AI }, linkCards: false, stickers: false }, ...privatePossible(), limits: null };
  return {
    available: true,
    readOnly: false,
    reason: null,
    can: { createGroups: mayCreateGroups(user, settings, plan), sendFiles: settings.filesEnabled && hasModule(user, "buddy.files"), useAi: await aiCan(user, settings), linkCards: settings.linkCards, stickers: settings.stickers },
    ...(settings.investigationsEnabled ? { investigations: true as const } : {}),
    ...privatePossible(),
    ...((await hasAcceptedRules(user.id)) ? {} : { askRules: true as const }),
    limits: { maxGroupSize: settings.maxGroupSize, maxFileMb: settings.maxFileMb, messageMaxChars: BUDDY_LIMITS.messageMaxChars }
  };
}

const REFUSALS: Record<BuddyOffReason, string> = {
  OFF: "Buddy Chat is switched off for this workspace.",
  NOT_IN_PLAN: NOT_IN_PLAN_MESSAGE,
  ROLE: "Your role can't use Buddy Chat.",
  ACCOUNT: "This account can't use Buddy Chat.",
  SERVER: BUDDY_KEYS_MESSAGE
};
const refusal = ({ reason, message }: Pick<Decision, "reason" | "message">) => new AppError(reason === "SERVER" ? 503 : 403, message ?? REFUSALS[reason!], { code: `BUDDY_${reason}` });

/** Who asks, as every other file of services/buddy gets it. The workspace key is read here, before any transaction: inside one, a
 *  second connection could wait for the pool that the transactions themselves hold. */
export interface BuddyCaller {
  id: string;
  orgId: string;
  /** As they work now. Not cut to the plan while `readOnly`. */
  settings: BuddySettings;
  readOnly: boolean;
  mayCreateGroups: boolean;
  workspaceKey: BuddyWorkspaceKeyInUse;
}

async function callerOf(user: BuddyUser, { settings, plan }: Decision): Promise<BuddyCaller> {
  const { orgId } = requireTenantContext();
  rememberBuddyInUse(orgId);
  return { id: user.id, orgId, settings, readOnly: plan === null, mayCreateGroups: plan !== null && mayCreateGroups(user, settings, plan), workspaceKey: (await usualWorkspaceKey(orgId)) ?? (await getWorkspaceKey(orgId)) };
}

/** For every route that sends or changes something: a refusal with the code BUDDY_<reason> when Buddy Chat can't be used. */
export async function buddyWriter(user: BuddyUser): Promise<BuddyCaller> {
  const decision = await decide(user);
  if (decision.reason !== null) throw refusal(decision);
  return callerOf(user, decision);
}

/** For every route that brings something in front of other people: they accepted the rules as well (rules.ts). */
export async function buddyPoster(user: BuddyUser): Promise<BuddyCaller> {
  const caller = await buddyWriter(user);
  await assertRulesAccepted(caller.id);
  return caller;
}

/** For every route that only reads. */
export async function buddyReader(user: BuddyUser): Promise<BuddyCaller> {
  const decision = await decide(user);
  if (decision.reason !== null && !(await stillReads(user, decision))) throw refusal(decision);
  return callerOf(user, decision);
}

/* ---------- Private chat ---------- */

/** Who asks for something of Private chat. */
export interface BuddyPrivateCaller extends Pick<BuddyCaller, "id" | "orgId" | "workspaceKey"> {
  mode: Exclude<BuddyPrivateMode, "OFF">;
  /** Only while STOPPED. */
  reason: BuddyPrivateStop | null;
  trial: PrivateRoom["trial"];
  sessionId: string;
  /** As they work now, `privateChats` included. */
  settings: BuddySettings;
}

/** The same for everything one may not know: it is off, or there is no such chat, person or device for you. */
export const privateNotFound = () => new AppError(404, "There is nothing here.", { code: BUDDY_PRIVATE_CODES.NOT_FOUND });

const hasPrivateDevice = async (userId: string): Promise<boolean> => (await prisma.buddyPrivateDevice.findFirst({ where: { userId, ...openDevices() }, select: { id: true } })) !== null;
/** Asked by itself, as in `stillReads`: what the plan leaves out is missing for everybody, and would hide that this role was refused as well. */
async function privateRefused(user: BuddyUser): Promise<boolean> {
  const denied = deniedForRole(user.role, (await getModuleRules()).denies);
  return denied.has("buddy.chat") || denied.has("buddy.private") || !(await accountMayUse(user));
}

/** For every route of Private chat, also those that only read. A 404 while it is OFF for this person, and for whoever has no session of a browser. Whether
 *  something may still be sent or changed is a second question: assertPrivateRuns. */
export async function buddyPrivateCaller(user: BuddyUser): Promise<BuddyPrivateCaller> {
  const { orgId } = requireTenantContext();
  const { settings: stored, version } = await sameMoment(`settings:${orgId}`, () => readBuddyStored());
  // Never touched: nobody can have a device either.
  if (user.sessionId === undefined || version === 0) throw privateNotFound();
  const [room, plan] = await Promise.all([privateRoom(), plans.get(orgId, () => getBuddyPlan(orgId))]);
  const facts = { room, inPlan: plan.chat && plan.private, switchedOn: stored.enabled && stored.privateChats, refused: await privateRefused(user) };
  const { mode, reason } = await privateModeOf(facts, () => hasPrivateDevice(user.id));
  if (mode === "OFF") throw privateNotFound();
  if (!buddyKeysConfigured()) throw refusal({ reason: "SERVER" });
  const workspaceKey = await usualWorkspaceKey(orgId);
  if (!workspaceKey) throw refusal({ reason: "SERVER", message: WRONG_KEYS_MESSAGE });
  rememberBuddyInUse(orgId);
  return { id: user.id, orgId, workspaceKey, mode, reason, trial: room.trial, sessionId: user.sessionId, settings: effectiveBuddySettings(stored, plan, room.mode) };
}

const STOPPED: Record<BuddyPrivateStop, string> = {
  SETTING: "Private chat was switched off for this workspace. You can still read what is on this device.",
  PLAN: "Private chat is no longer in your plan. You can still read what is on this device.",
  TRIAL_ENDED: "The trial of Private chat has ended. You can still read what is on this device.",
  TRIAL_FULL: "The trial of Private chat is paused, because the workspace has too many people for it. You can still read what is on this device.",
  PULLED_BACK: "Private chat is paused. You can still read what is on this device."
};
/** For everything that sends, sets up, joins or approves. Taking a device away, confirming what arrived and reading go on without it. */
export function assertPrivateRuns({ mode, reason }: Pick<BuddyPrivateCaller, "mode" | "reason">): void {
  if (mode === "STOPPED") throw new AppError(409, STOPPED[reason ?? "SETTING"], { code: BUDDY_PRIVATE_CODES.STOPPED, details: { reason } });
}

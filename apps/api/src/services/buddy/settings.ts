/**
 * Buddy Chat for one workspace: its plan and its settings (one versioned row; no row = the defaults, off). Who may use it is decided
 * in gate.ts.
 *
 * SWITCHING SOMETHING OFF ALWAYS WORKS. Only switching on, or raising a number, asks the plan and the keys; when the plan can't be
 * read, that save fails.
 *
 * What is not built yet can't be switched on by anybody (BUDDY_NOT_READY in the shared contract). Private chat stands there too, and only a trial gets
 * past it: private/mode.ts decides, here and at every request.
 */
import type { Prisma } from "@prisma/client";
import {
  BUDDY_ACCOUNT_TYPE,
  BUDDY_AI_SETTINGS,
  BUDDY_ALERT_SETTING_KEYS,
  BUDDY_DEFAULT_SETTINGS,
  BUDDY_LIMITS,
  BUDDY_NOT_READY,
  BUDDY_PRIVATE_TRIAL_LIMITS,
  BUDDY_SETTING_KEYS,
  buddyAlertSettingsShape,
  buddySettingsSaveSchema,
  buddySettingsShape,
  effectiveBuddySettings,
  type BuddyAlertSettingKey,
  type BuddyLock,
  type BuddyPerson,
  type BuddyPlan,
  type BuddySettingKey,
  type BuddySettings,
  type BuddySettingsView
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext, tenantContext } from "../../config/tenant-context.js";
import { AppError } from "../../middleware/error.js";
import { BUDDY_KEYS_MESSAGE, buddyKeysConfigured } from "../../utils/buddy-crypto.js";
import { isHrLockContention } from "../../utils/lock-contention.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { isUniqueViolation } from "../../utils/unique-index.js";
import { auditTx } from "../audit.service.js";
import { ACTIVE_PERSON_WHERE } from "../people-visibility.service.js";
import { getPlanningEntitlements, getSubModuleDenies } from "../plan-limits.service.js";
import { SYSTEM_ACCOUNT_DOMAIN } from "../workspace-metrics.js";
import { assertScannerReady } from "./files/scanner.js";
import { pauseAlerts } from "./dashboard/state.js";
import { approversSince, confirmedOnly, mailInvestigationNotice } from "./investigations/approvers.js";
import { assertTwoSuperAdmins, keepApprovers, TWO_SUPER_ADMINS, twoSuperAdmins, viewProposal } from "./investigations/proposals.js";
import { NO_PRIVATE_ROOM, privateRoom, privateRoomLock, type PrivateRoom } from "./private/mode.js";
import { activeReviewers } from "./reports/reviewers.js";
import { rememberSwitch } from "./switched-on.js";
import { ensureWorkspaceKey, forgetWorkspaceKeyCheck, isWrongKeys, workspaceKeysState } from "./workspace-key.js";

const ROW = "global";
type AnySettingKey = keyof BuddySettings;
/** Everything that is stored, the settings of the alerts included. */
const STORED_KEYS: readonly AnySettingKey[] = [...BUDDY_SETTING_KEYS, ...BUDDY_ALERT_SETTING_KEYS];
const STORED_SHAPE = { ...buddySettingsShape, ...buddyAlertSettingsShape };
const isAlertKey = (key: AnySettingKey): key is BuddyAlertSettingKey => key in buddyAlertSettingsShape;

/* ---------- Reading ---------- */

export interface BuddyStored {
  version: number;
  updatedAt: Date | null;
  settings: BuddySettings;
  unreadable: AnySettingKey[];
}

/** One value that can't be read costs that setting only, and the default is always the careful side. */
function readValue(value: unknown): Pick<BuddyStored, "settings" | "unreadable"> {
  const held = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const unreadable: AnySettingKey[] = [];
  const entries = STORED_KEYS.map((key) => {
    if (held[key] === undefined) return [key, BUDDY_DEFAULT_SETTINGS[key]];
    const parsed = STORED_SHAPE[key].safeParse(held[key]);
    if (!parsed.success) unreadable.push(key);
    return [key, parsed.success ? parsed.data : BUDDY_DEFAULT_SETTINGS[key]];
  });
  return { settings: Object.fromEntries(entries) as BuddySettings, unreadable };
}

export async function readBuddyStored(db: Prisma.TransactionClient = prisma): Promise<BuddyStored> {
  const row = await db.buddyChatSettings.findUnique({ where: { id: ROW } });
  const stored = { version: row?.version ?? 0, updatedAt: row?.updatedAt ?? null, ...readValue(row?.value) };
  const orgId = tenantContext.getStore()?.orgId;
  if (orgId !== undefined) rememberSwitch(orgId, stored.settings.enabled);
  return stored;
}

/** What the plan includes at this moment, the workspace's exceptions applied. */
export async function getBuddyPlan(orgId: string): Promise<BuddyPlan> {
  const [plan, denies] = await Promise.all([getPlanningEntitlements(orgId), getSubModuleDenies(orgId)]);
  const kept = (key: string) => !denies.includes("buddy") && !denies.includes(key);
  const chat = plan.buddyChatEnabled && kept("buddy.chat");
  const number = (value: number, most: number) => (chat ? Math.min(value, most) : 0);
  const maxFileMb = number(plan.buddyMaxFileMb, BUDDY_LIMITS.fileMbMax);
  const storageMb = number(plan.buddyStorageMb, Number.MAX_SAFE_INTEGER);
  const maxGroupSize = number(plan.buddyMaxGroupSize, BUDDY_LIMITS.groupPeopleMax);
  return {
    chat,
    groups: chat && plan.buddyGroupsEnabled && kept("buddy.groups") && maxGroupSize > 0,
    files: chat && plan.buddyFilesEnabled && kept("buddy.files") && maxFileMb > 0 && storageMb > 0,
    ai: chat && plan.buddyAiEnabled && kept("buddy.ai"),
    investigations: chat && plan.buddyInvestigationsEnabled && kept("buddy.investigations"),
    private: chat && plan.buddyPrivateEnabled && kept("buddy.private"),
    maxGroupSize,
    maxFileMb,
    storageMb
  };
}

const EVERYTHING: BuddyPlan = { chat: true, groups: true, files: true, ai: true, investigations: true, private: true, maxGroupSize: BUDDY_LIMITS.groupPeopleMax, maxFileMb: BUDDY_LIMITS.fileMbMax, storageMb: 1 };

/** The switches the access catalogue speaks of. What the plan leaves out is said separately, as for every module. */
export async function readBuddySwitches(): Promise<{ buddyChat: boolean; buddyFiles: boolean; buddyAi: boolean; buddyInvestigations: boolean; buddyPrivate: boolean }> {
  const stored = (await readBuddyStored()).settings;
  // Whether a trial runs is asked only where somebody switched it on.
  const settings = effectiveBuddySettings(stored, EVERYTHING, stored.privateChats ? (await privateRoom()).mode : "OFF");
  return { buddyChat: settings.enabled, buddyFiles: settings.enabled && settings.filesEnabled, buddyAi: settings.enabled && anyBuddyAi(settings), buddyInvestigations: settings.enabled && settings.investigationsEnabled, buddyPrivate: settings.enabled && settings.privateChats };
}

/** Any AI help is switched on. */
export const anyBuddyAi = (settings: BuddySettings): boolean => BUDDY_AI_SETTINGS.some((key) => settings[key]);

export const WRONG_KEYS_MESSAGE = "The keys on this server do not open this workspace's chats. Ask whoever runs it to put the earlier BUDDY_DATA_KEYS back.";
export const NOT_IN_PLAN_MESSAGE = "Buddy Chat is not in your plan.";

/* ---------- Settings, for super admins ---------- */

function lockOf(key: BuddySettingKey, plan: BuddyPlan, room: PrivateRoom = NO_PRIVATE_ROOM): BuddyLock | null {
  if (key === "privateChats") return privateRoomLock(room) ?? (plan.private ? null : { by: "PLAN", reason: "Private chat is not in your plan." });
  const later = BUDDY_NOT_READY[key];
  if (later) return { by: "LATER", reason: later };
  if (key === "enabled" && !buddyKeysConfigured()) return { by: "SERVER", reason: BUDDY_KEYS_MESSAGE };
  if (key === "enabled" && !plan.chat) return { by: "PLAN", reason: NOT_IN_PLAN_MESSAGE };
  if (key === "filesEnabled" && !plan.files) return { by: "PLAN", reason: "Sending files is not in your plan." };
  if (key === "investigationsEnabled" && !plan.investigations) return { by: "PLAN", reason: "Investigations are not in your plan." };
  if ((BUDDY_AI_SETTINGS as readonly string[]).includes(key) && !plan.ai) return { by: "PLAN", reason: "AI help in chats is not in your plan." };
  return null;
}

const namedPeople = (settings: BuddySettings): string[] => [...new Set([...settings.investigationApproverIds, ...settings.reportReviewerIds])];

async function readPeople(ids: string[]): Promise<BuddyPerson[]> {
  if (ids.length === 0) return [];
  const rows = await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, status: true, deletedAt: true, isAgent: true } });
  return ids.map((id) => {
    const row = rows.find((r) => r.id === id);
    return { id, name: row?.name ?? "Former user", active: row !== undefined && row.status === "ACTIVE" && row.deletedAt === null && !row.isAgent };
  });
}

export async function getBuddySettings(viewerId?: string): Promise<BuddySettingsView> {
  const { orgId } = requireTenantContext();
  const [stored, plan, keys, room] = await Promise.all([readBuddyStored(), getBuddyPlan(orgId), workspaceKeysState(orgId).catch(() => null), privateRoom()]);
  const locks: [BuddySettingKey, BuddyLock | null][] = BUDDY_SETTING_KEYS.map((key) => [key, lockOf(key, plan, room)]);
  const people = locks.find(([key, lock]) => key === "investigationsEnabled" && lock === null);
  if (people && !(await twoSuperAdmins(prisma))) people[1] = { by: "PEOPLE", reason: TWO_SUPER_ADMINS };
  const settings = await confirmedOnly(prisma, stored.settings);
  return {
    version: stored.version,
    updatedAt: stored.updatedAt?.toISOString() ?? null,
    settings,
    plan,
    locks: Object.fromEntries(locks.filter(([, lock]) => lock !== null)) as BuddySettingsView["locks"],
    people: await readPeople(namedPeople(settings)),
    approvers: await approversSince(),
    approversProposal: await viewProposal(prisma, viewerId),
    unreadable: stored.unreadable.filter((key): key is BuddySettingKey => !isAlertKey(key)),
    unreadableAlerts: stored.unreadable.filter(isAlertKey),
    keys,
    ...(room.trial ? { privateTrial: { until: room.trial.until, peopleMax: BUDDY_PRIVATE_TRIAL_LIMITS.peopleMax } } : {})
  };
}

const changedMeanwhile = () => new AppError(409, "Somebody else changed these settings. Load the latest, then make your change again.", { code: "BUDDY_SETTINGS_CHANGED" });
const LOCK_CODES = { LATER: "BUDDY_NOT_READY", SERVER: "BUDDY_KEYS_MISSING", PLAN: "BUDDY_NOT_IN_PLAN", PEOPLE: "BUDDY_INVESTIGATION_TWO_ADMINS" } as const;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const changedKeys = (before: BuddySettings, after: BuddySettings) => STORED_KEYS.filter((key) => !same(before[key], after[key]));

async function refuseLocked(keys: readonly BuddySettingKey[], plan: BuddyPlan): Promise<void> {
  const room = keys.includes("privateChats") ? await privateRoom() : NO_PRIVATE_ROOM;
  for (const key of keys) {
    const lock = lockOf(key, plan, room);
    if (lock) throw new AppError(lock.by === "PLAN" ? 403 : 409, lock.reason, { code: LOCK_CODES[lock.by], details: { setting: key } });
  }
}

function refuseAbovePlan(before: BuddySettings, after: BuddySettings, plan: BuddyPlan): void {
  for (const [key, what] of [["maxGroupSize", "people in a group"], ["maxFileMb", "MB for one file"]] as const) {
    if (after[key] > before[key] && after[key] > plan[key]) throw new AppError(422, `Your plan allows up to ${plan[key]} ${what}.`, { code: "BUDDY_ABOVE_PLAN", details: { setting: key, max: plan[key] } });
  }
}

/** Only people added now: somebody who left since must not stand in the way of another change. */
async function assertPeople(db: Prisma.TransactionClient, before: BuddySettings, after: BuddySettings): Promise<void> {
  const known = namedPeople(before);
  const added = namedPeople(after).filter((id) => !known.includes(id));
  if (added.length === 0) return assertApprovers(db, before, after);
  const rows = await db.user.findMany({ where: { AND: [{ id: { in: added } }, ACTIVE_PERSON_WHERE, { NOT: { email: { endsWith: SYSTEM_ACCOUNT_DOMAIN } } }] }, select: { id: true } });
  // Compared here as well: the id column ignores case, and a differently spelt id must not be stored.
  const found = new Set(rows.map((row) => row.id));
  if (!added.every((id) => found.has(id))) throw new AppError(422, "Choose active people of this workspace.", { code: "BUDDY_PERSON_INVALID" });
  await assertApprovers(db, before, after);
}
/** They decide about other people's chats, so only people whose account could use the chat itself. */
async function assertApprovers(db: Prisma.TransactionClient, before: BuddySettings, after: BuddySettings): Promise<void> {
  const approvers = after.investigationApproverIds.filter((id) => !before.investigationApproverIds.includes(id));
  if (approvers.length === 0) return;
  const employees = await db.user.count({ where: { id: { in: approvers }, accountType: BUDDY_ACCOUNT_TYPE } });
  if (employees !== approvers.length) throw new AppError(422, "Approvers need an Employee account.", { code: "BUDDY_PERSON_INVALID", details: { setting: "investigationApproverIds" } });
}

/** Somebody has to be there for reported messages, so Buddy Chat is not switched on without a reviewer, and the last one is not taken away while it is on. The super
 *  admins are reviewers, so this speaks up only where all of them have External accounts. A workspace that has none already can still save everything else; it gets an alert. */
async function assertReviewer(db: Prisma.TransactionClient, before: BuddySettings, after: BuddySettings): Promise<void> {
  if (!after.enabled || (await activeReviewers(after.reportReviewerIds, db)).length > 0) return;
  if (before.enabled && (await activeReviewers(before.reportReviewerIds, db)).length === 0) return;
  throw new AppError(422, "Nobody can review reported messages: no super admin has an employee account. Choose somebody who does it.", { code: "BUDDY_REVIEWER_NEEDED", details: { setting: "reportReviewerIds" } });
}

/** Before anybody can write a message: the workspace has a key, and this server can open it. */
async function prepareKeys(orgId: string): Promise<void> {
  try {
    await ensureWorkspaceKey(orgId);
    forgetWorkspaceKeyCheck(orgId);
  } catch (error) {
    if (!isWrongKeys(error)) throw error;
    throw new AppError(409, WRONG_KEYS_MESSAGE, { code: "BUDDY_KEYS_WRONG" });
  }
}

async function writeSettings(actor: { id: string; ip?: string; sessionId?: string }, version: number, after: BuddySettings, allowed: (before: BuddySettings, tx: Prisma.TransactionClient) => Promise<void>): Promise<void> {
  const tellOf = await prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM \`BuddyChatSettings\` WHERE id = ${ROW} FOR UPDATE`;
      const stored = await readBuddyStored(tx);
      if (stored.version !== version) throw changedMeanwhile();
      const approvers = await keepApprovers(tx, actor, stored.settings, after);
      const changed = changedKeys(stored.settings, approvers.kept);
      // A value that could not be read is put right by the same save.
      if (changed.length === 0 && !approvers.proposed && stored.unreadable.length === 0) return null;
      await allowed(stored.settings, tx);
      const data = { version: version + 1, value: approvers.kept as unknown as Prisma.InputJsonObject, updatedById: actor.id };
      if (version === 0) await tx.buddyChatSettings.create({ data: { id: ROW, ...data }, select: { id: true } });
      else await tx.buddyChatSettings.update({ where: { id: ROW }, data, select: { id: true } });
      if (changed.includes("enabled")) await pauseAlerts(tx);
      // Names of settings, never their values: a blocked word or a person's name does not belong in the log.
      const metadata = { version: data.version, changed, ...(approvers.proposed ? { approversProposed: true } : {}), ...(changed.includes("enabled") ? { switchedOn: after.enabled } : {}) };
      await auditTx(tx, actor.id, "buddy.settings_updated", "BuddyChatSettings", ROW, metadata, actor.ip ? { ipAddress: actor.ip } : undefined);
      return approvers.tell();
    },
    { isolationLevel: "ReadCommitted" }
  );
  // Not waited for: the mail server takes only so many a minute, and a save must not wait for its turn.
  for (const notice of tellOf ?? []) runInBackground(mailInvestigationNotice(notice), "buddy-investigations");
}

/** Why this AI switch can't be turned on now, or null: Buddy Chat itself is off, or the plan. For the AI tab (ai-capability-controls.service.ts). */
export async function buddyAiRefusal(): Promise<AppError | null> {
  const [{ settings }, plan] = await Promise.all([readBuddyStored(), getBuddyPlan(requireTenantContext().orgId)]);
  const lock = lockOf("aiCatchUp", plan);
  if (!plan.chat) return new AppError(403, NOT_IN_PLAN_MESSAGE, { code: LOCK_CODES.PLAN });
  if (lock) return new AppError(lock.by === "PLAN" ? 403 : 409, lock.reason, { code: LOCK_CODES[lock.by] });
  return settings.enabled ? null : new AppError(403, "Buddy Chat is switched off for this workspace.", { code: "BUDDY_OFF" });
}
/** One AI switch, saved as the form of Buddy Chat saves it. Off always works. */
export async function setBuddyAiSwitch(actor: { id: string; ip?: string }, key: (typeof BUDDY_AI_SETTINGS)[number], enabled: boolean): Promise<void> {
  const refusal = enabled ? await buddyAiRefusal() : null;
  if (refusal) throw refusal;
  const { version, settings } = await readBuddyStored();
  if (settings[key] !== enabled) await writeSettings(actor, version, { ...(await confirmedOnly(prisma, settings)), [key]: enabled }, async () => {});
}

/** The switches that something else than the choice itself can hold back. Any other switch is saved without asking the plan. */
const LOCKABLE = new Set<string>(["enabled", "filesEnabled", "investigationsEnabled", "privateChats", ...BUDDY_AI_SETTINGS, ...Object.keys(BUDDY_NOT_READY)]);

/** A form that does not show the settings of the alerts leaves them out, or sends them as it got them. */
function withAlertSettings(body: unknown, before: BuddySettings): unknown {
  const { settings } = (typeof body === "object" && body !== null ? body : {}) as { settings?: unknown };
  if (typeof settings !== "object" || settings === null || Array.isArray(settings)) return body;
  return { ...(body as object), settings: { ...Object.fromEntries(BUDDY_ALERT_SETTING_KEYS.map((key) => [key, before[key]])), ...settings } };
}

export async function saveBuddySettings(actor: { id: string; ip?: string; sessionId?: string }, body: unknown): Promise<BuddySettingsView> {
  const { orgId } = requireTenantContext();
  // The plan and the keys are asked before the row is locked. The locked read decides whether the answer was needed.
  const { settings: before } = await readBuddyStored();
  const { version, settings: after } = buddySettingsSaveSchema.parse(withAlertSettings(body, before));
  const raised = (from: BuddySettings) => after.maxGroupSize > from.maxGroupSize || after.maxFileMb > from.maxFileMb;
  const turnedOn = (from: BuddySettings) => BUDDY_SETTING_KEYS.filter((key) => after[key] === true && from[key] === false && LOCKABLE.has(key));
  const plan = turnedOn(before).length > 0 || raised(before) ? await getBuddyPlan(orgId) : null;
  if (plan) {
    await refuseLocked(turnedOn(before), plan);
    refuseAbovePlan(before, after, plan);
  }
  if (turnedOn(before).includes("investigationsEnabled")) await assertTwoSuperAdmins(prisma, after);
  if (after.enabled && !before.enabled) await prepareKeys(orgId);
  // Files are switched on, or made larger, only when the scanner finds a harmful sample and takes a file of that size.
  if (plan && after.filesEnabled && (!before.filesEnabled || after.maxFileMb > before.maxFileMb)) await assertScannerReady(effectiveBuddySettings(after, plan).maxFileMb);
  try {
    await writeSettings(actor, version, after, async (stored, tx) => {
      // Same version, so the same row as `before`: a difference means somebody saved in between.
      if (!same(stored, before)) throw changedMeanwhile();
      await assertPeople(tx, stored, after);
      await assertReviewer(tx, stored, after);
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw changedMeanwhile();
    if (isHrLockContention(error)) throw new AppError(409, "Somebody else is changing these settings. Try again.", { code: "BUDDY_SETTINGS_BUSY" });
    throw error;
  }
  return getBuddySettings(actor.id);
}

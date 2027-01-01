/**
 * WHAT: Buddy Chat's shared contract (docs/superpowers/plans/2026-12-27-buddy-chat-foundation.md): the workspace's settings with
 * their defaults and limits, what is not built yet, and the answers of /api/buddy.
 *
 * WHO MAY USE IT is decided by four things that must all say yes: the plan, the workspace switch, the role, and the kind of
 * account. The server decides (services/buddy/); nothing here is a permission check.
 *
 * NOT BUILT YET: BUDDY_NOT_READY. A phase that builds one of them takes it out of that list, and nothing else has to change.
 *
 * Type-only imports from ./index.js: index.ts re-exports this file, so a value import back would be a cycle.
 */
import { z } from "zod";
import type { BuddyAiCan } from "./buddy-ai.js";
import type { BuddyKeysState } from "./buddy-dashboard.js";
import { BUDDY_FILE_LIMITS } from "./buddy-files.js";
import type { BuddyPrivateMode } from "./buddy-private.js";
import type { AccountType, PlanTier, RoleName } from "./index.js";

/* ---------- Fixed limits ---------- */

export const BUDDY_LIMITS = {
  messageMaxChars: 8000,
  filesPerMessage: 10,
  uploadsAtOnce: 3,
  newGroupsPerDay: 10,
  /** No plan and no setting goes above these two. */
  groupPeopleMax: 1000,
  fileMbMax: 2000,
  /** Above this many people, a group shows a number instead of names for "read", and nobody sees who is typing. */
  smallGroupPeople: 50,
  storageWarnPercent: 80,
  reviewersMax: 20,
  blockedWordsMax: 200,
  blockedSitesMax: 200
} as const;

/* ---------- The plan ---------- */

export const buddyPlanCapabilities = ["buddyChatEnabled", "buddyGroupsEnabled", "buddyFilesEnabled", "buddyAiEnabled", "buddyInvestigationsEnabled", "buddyPrivateEnabled"] as const;
export const buddyPlanQuotas = ["buddyMaxGroupSize", "buddyMaxFileMb", "buddyStorageMb"] as const;
export type BuddyPlanCapability = (typeof buddyPlanCapabilities)[number];
export type BuddyPlanQuota = (typeof buddyPlanQuotas)[number];
/** Every PlanTierLimit column of Buddy Chat. */
export const BUDDY_PLAN_COLUMNS: readonly string[] = [...buddyPlanCapabilities, ...buddyPlanQuotas];
/** Plans that can never have Buddy Chat, whatever a platform admin or an exception says. */
export const BUDDY_NEVER_TIERS: readonly PlanTier[] = ["STARTER"];
export const BUDDY_NEVER_REASON = "Buddy Chat is for the Team and Enterprise plans.";
/** The largest number a plan or an exception may hold, where the general ceiling makes no sense. */
export const BUDDY_QUOTA_CEILINGS: Readonly<Partial<Record<string, number>>> = { buddyMaxGroupSize: BUDDY_LIMITS.groupPeopleMax, buddyMaxFileMb: BUDDY_LIMITS.fileMbMax };
/** Parts the platform screen lists as "Later". No plan has a switch for them: the row "buddy.<key>" stays locked where there is one already
 *  (plan-access.ts, tierLockReason). */
export const BUDDY_PLAN_LATER: readonly { key: string; title: string }[] = [];

/* ---------- Settings ---------- */

export const buddyContactRules = ["ANYONE", "BUDDIES"] as const;
export const buddyGroupCreators = ["EVERYONE", "MANAGERS", "ADMINS"] as const;
export const buddyChangeWindows = ["HOUR", "DAY", "ANY_TIME", "NEVER"] as const;
export const buddyQuietRules = ["HOLD", "SEND"] as const;
/** Days a message is kept. null = forever. */
export const BUDDY_RETENTION_DAYS = [30, 90, 365, 1095, null] as const;
export type BuddyContactRule = (typeof buddyContactRules)[number];
export type BuddyGroupCreators = (typeof buddyGroupCreators)[number];
export type BuddyChangeWindow = (typeof buddyChangeWindows)[number];
export type BuddyQuietRule = (typeof buddyQuietRules)[number];
export type BuddyRetentionDays = (typeof BUDDY_RETENTION_DAYS)[number];

const on = z.boolean("Choose on or off.");
const whole = (min: number, max: number) => z.number("Enter a number.").int("Enter a whole number.").min(min, `Enter ${min} or more.`).max(max, `Enter ${max} or less.`);
const distinct = (list: readonly string[]) => new Set(list).size === list.length;
const people = z.array(z.string().min(1).max(191)).max(BUDDY_LIMITS.reviewersMax, `Choose ${BUDDY_LIMITS.reviewersMax} people or fewer.`).refine(distinct, "Choose each person once.");
const words = z
  .array(z.string().trim().min(1, "Remove the empty line.").max(60, "Use 60 characters or fewer."))
  .max(BUDDY_LIMITS.blockedWordsMax, `Use ${BUDDY_LIMITS.blockedWordsMax} entries or fewer.`)
  .refine((list) => distinct(list.map((w) => w.toLowerCase())), "Each entry can be there once.");
/** "example.com": it stands for its subdomains too. No scheme, path or port. */
const site = z
  .string()
  .trim()
  .toLowerCase()
  .max(253, "Use 253 characters or fewer.")
  .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/, "Enter a site like example.com, without https:// or a page.");

/** One schema per setting, so that one unreadable value costs that setting only. */
export const buddySettingsShape = {
  // General
  enabled: on,
  // People and groups
  whoCanMessage: z.enum(buddyContactRules, "Choose who can message whom."),
  groupCreators: z.enum(buddyGroupCreators, "Choose who can create groups."),
  maxGroupSize: whole(3, BUDDY_LIMITS.groupPeopleMax),
  projectGroups: on,
  // Messages
  editWindow: z.enum(buddyChangeWindows, "Choose how long a message can be edited."),
  deleteWindow: z.enum(buddyChangeWindows, "Choose how long a message can be deleted."),
  readReceipts: on,
  onlineStatus: on,
  stickers: on,
  polls: on,
  /** Cards for links to tickets, projects and sprints, and "Make a ticket" (buddy-cards.ts). */
  linkCards: on,
  // Files and links
  filesEnabled: on,
  maxFileMb: whole(1, BUDDY_LIMITS.fileMbMax),
  allowPictures: on,
  allowVideos: on,
  allowDocuments: on,
  allowArchives: on,
  allowMacros: on,
  linkPreviews: on,
  blockedSites: z.array(site).max(BUDDY_LIMITS.blockedSitesMax, `Use ${BUDDY_LIMITS.blockedSitesMax} entries or fewer.`).refine(distinct, "Each site can be there once."),
  // Privacy and records
  retentionDays: z.union([z.literal(30), z.literal(90), z.literal(365), z.literal(1095), z.null()], "Choose how long to keep messages."),
  investigationsEnabled: on,
  investigationApproverIds: people,
  /** Two colleagues write so that only their own devices can open it (buddy-private.ts). A stored "on" opens nothing by itself. */
  privateChats: on,
  // Safety
  /** People who review reported messages besides the super admins, who always do. May be empty. */
  reportReviewerIds: people,
  blockedWords: words,
  messagesPerMinute: whole(5, 120),
  // Notifications
  quietHours: z.enum(buddyQuietRules, "Choose what happens outside working hours."),
  showTextInNotifications: on,
  emailMissedMentions: on,
  // AI help
  aiCatchUp: on,
  aiImproveText: on,
  aiTranslate: on,
  aiDraftTicket: on
} as const;

/** Which problems the super admins are told about (buddy-dashboard.ts, buddyProblemCodes). They are part of the settings and are saved with them. Kept
 *  apart from the shape above, so that whatever lists every setting of the form goes on working until it shows these too. */
export const buddyAlertSettingsShape = {
  alertKeys: on,
  alertFailedSends: on,
  alertSlowUpdates: on,
  alertCleanUp: on,
  /** At `storageAlertPercent`, and again at 100%. */
  alertStorage: on,
  alertUnusualSending: on,
  storageAlertPercent: whole(50, 95)
} as const;

export const buddySettingsSchema = z.strictObject({ ...buddySettingsShape, ...buddyAlertSettingsShape });
export type BuddySettings = z.infer<typeof buddySettingsSchema>;
export type BuddyAlertSettingKey = keyof typeof buddyAlertSettingsShape;
export const BUDDY_ALERT_SETTING_KEYS = Object.keys(buddyAlertSettingsShape) as BuddyAlertSettingKey[];
/** Every setting but those of the alerts. */
export type BuddySettingKey = Exclude<keyof BuddySettings, BuddyAlertSettingKey>;
export const BUDDY_SETTING_KEYS = Object.keys(buddySettingsShape) as BuddySettingKey[];

/** Approved on 2026-12-26 and 2026-12-27. Everything is off or at its careful value. */
export const BUDDY_DEFAULT_SETTINGS: Readonly<BuddySettings> = {
  enabled: false,
  whoCanMessage: "ANYONE",
  groupCreators: "EVERYONE",
  maxGroupSize: 200,
  projectGroups: false,
  editWindow: "HOUR",
  deleteWindow: "HOUR",
  readReceipts: true,
  onlineStatus: true,
  stickers: true,
  polls: false,
  linkCards: false,
  filesEnabled: false,
  maxFileMb: 100,
  allowPictures: true,
  allowVideos: true,
  allowDocuments: true,
  allowArchives: false,
  allowMacros: false,
  linkPreviews: false,
  blockedSites: [],
  retentionDays: 365,
  investigationsEnabled: false,
  investigationApproverIds: [],
  privateChats: false,
  reportReviewerIds: [],
  blockedWords: [],
  messagesPerMinute: 30,
  quietHours: "HOLD",
  showTextInNotifications: false,
  emailMissedMentions: false,
  aiCatchUp: false,
  aiImproveText: false,
  aiTranslate: false,
  aiDraftTicket: false,
  alertKeys: true,
  alertFailedSends: true,
  alertSlowUpdates: true,
  alertCleanUp: true,
  alertStorage: true,
  alertUnusualSending: true,
  storageAlertPercent: BUDDY_LIMITS.storageWarnPercent
};

export const BUDDY_AI_SETTINGS = ["aiCatchUp", "aiImproveText", "aiTranslate", "aiDraftTicket"] as const satisfies readonly BuddySettingKey[];

/** Switches that stay off until their part is built, each with the sentence the screen and a refusal show. */
export const BUDDY_NOT_READY: Readonly<Partial<Record<BuddySettingKey, string>>> = {
  projectGroups: "Project groups are not available yet.",
  polls: "Polls are not available yet.",
  linkPreviews: "Link previews are not available yet.",
  /** It is built, and still stays here until BUDDY_PRIVATE_REVIEW is filled (buddy-private.ts): only a trial gets past it. A release puts it back when a
   *  serious fault becomes known, and that stops it everywhere. */
  privateChats: "Private chat is not available yet."
};

/** PUT /api/buddy/settings. The form is saved whole. `version` is the one it was read with. A form that does not know the settings of the alerts may
 *  leave them out: then they stay as they are. */
export const buddySettingsSaveSchema = z.strictObject({ version: z.number().int().min(0), settings: buddySettingsSchema });
export type BuddySettingsSave = z.input<typeof buddySettingsSaveSchema>;

/* ---------- What the plan and the workspace allow together ---------- */

/** What the plan of the workspace includes now, exceptions applied. */
export interface BuddyPlan {
  chat: boolean;
  groups: boolean;
  files: boolean;
  ai: boolean;
  investigations: boolean;
  /** Private chat. Whether it may run is another question: services/buddy/private/mode.ts. */
  private: boolean;
  /** 0 when the plan has no Buddy Chat. */
  maxGroupSize: number;
  maxFileMb: number;
  storageMb: number;
}

/** The settings as they work now: a switch that is not built or not in the plan is off, and no number is above the plan's. The
 *  stored choice is kept, so it is back when the plan allows it again. `privateRoom`: what the server allows this workspace now
 *  (services/buddy/private/mode.ts). Without it Private chat is off, whatever is stored. */
export function effectiveBuddySettings(settings: Readonly<BuddySettings>, plan: BuddyPlan, privateRoom: BuddyPrivateMode = "OFF"): BuddySettings {
  const privateOff = !plan.private || !(privateRoom === "TRIAL" || (privateRoom === "ON" && BUDDY_NOT_READY.privateChats === undefined));
  const off = (key: BuddySettingKey) => (key === "privateChats" ? privateOff : BUDDY_NOT_READY[key] !== undefined) || (key === "filesEnabled" && !plan.files) || (key === "investigationsEnabled" && !plan.investigations) || ((BUDDY_AI_SETTINGS as readonly string[]).includes(key) && !plan.ai);
  const closed = Object.fromEntries(BUDDY_SETTING_KEYS.filter(off).map((key) => [key, false]));
  return { ...settings, ...closed, enabled: settings.enabled && plan.chat, maxGroupSize: Math.min(settings.maxGroupSize, plan.maxGroupSize), maxFileMb: Math.min(settings.maxFileMb, plan.maxFileMb, BUDDY_FILE_LIMITS.checkedMbMax) };
}

const GROUP_CREATOR_ROLES: Record<BuddyGroupCreators, readonly RoleName[] | null> = {
  EVERYONE: null,
  MANAGERS: ["SUPER_ADMIN", "ADMIN", "HR_ADMIN", "MANAGER"],
  ADMINS: ["SUPER_ADMIN", "ADMIN"]
};
export function mayCreateBuddyGroups(rule: BuddyGroupCreators, role: string): boolean {
  const roles = GROUP_CREATOR_ROLES[rule];
  return roles === null || (roles as readonly string[]).includes(role);
}

/** The one kind of account that can ever use Buddy Chat (the owner's decision, 2026-12-27). There is no setting for it. AI teammates are
 *  refused by the server, whatever their account says. */
export const BUDDY_ACCOUNT_TYPE = "EMPLOYEE" satisfies AccountType;

/* ---------- GET /api/buddy/status: every signed-in person ---------- */

export type BuddyOffReason =
  /** Switched off for the workspace. */
  | "OFF"
  | "NOT_IN_PLAN"
  | "ROLE"
  /** The kind of account: an outside or system account, or an AI teammate. */
  | "ACCOUNT"
  /** The server has no keys for it. */
  | "SERVER";

export interface BuddyStatus {
  /** False = nothing can be sent or changed, and no connection is opened. Show nothing of Buddy Chat, unless `readOnly`. */
  available: boolean;
  /** Buddy Chat was switched off or left the plan, and this person has chats: those can still be read. Only while `available` is false. */
  readOnly: boolean;
  reason: BuddyOffReason | null;
  /** What this person may do. All false while `available` is false. */
  can: { createGroups: boolean; sendFiles: boolean; useAi: BuddyAiCan; linkCards: boolean; /** Stickers, and reactions that move. */ stickers: boolean };
  /** Only there while investigations are switched on: then show BUDDY_INVESTIGATIONS_NOTICE wherever it says who can read a chat. */
  investigations?: true;
  /** Only there where people of this workspace can have private chat devices: a password reset removes them, so the form that resets says so first. */
  privatePossible?: true;
  /** Only there until this person accepted the rules (buddy-rules.ts): show them instead of the chats. */
  askRules?: true;
  /** null while `available` is false. */
  limits: { maxGroupSize: number; maxFileMb: number; messageMaxChars: number } | null;
}

/* ---------- GET and PUT /api/buddy/settings: super admins ---------- */

export interface BuddyLock {
  /** LATER: not built, or not open on this server (Private chat). PLAN: not in the plan. SERVER: BUDDY_DATA_KEYS is not set. PEOPLE: there are no two super admins who don't
   *  depend on each other (investigations). */
  by: "LATER" | "PLAN" | "SERVER" | "PEOPLE";
  /** One plain sentence, to be shown as it is. */
  reason: string;
}

export interface BuddyPerson {
  id: string;
  name: string;
  /** False: deactivated or gone, so somebody else should be chosen. */
  active: boolean;
}

/** People who were added to the approvers wait here until another super admin, who doesn't depend on whoever added them, confirms them. */
export interface BuddyApproversProposal {
  /** Send it back with the decision: it stands for everything below. */
  hash: string;
  proposedBy: { id: string; name: string };
  proposedAt: string;
  /** `accountMadeBy` null: not known, for example from before that was written down, or the directory made it. `cantDecide`: why they could not decide about anything as things are, and what
   *  has to be done; a sentence to be shown as it is. It can be confirmed all the same. */
  people: { id: string; name: string; email: string; active: boolean; accountMadeAt: string; accountMadeBy: { id: string; name: string } | null; cantDecide: string | null }[];
  /** About them, whoever proposed them and the whole workspace, within the last 90 days, newest first. Whole phrases to be shown as they are. */
  signInChanges: string[];
  /** This person can confirm it. Refusing is always possible, also for whoever proposed it. */
  mayConfirm: boolean;
  /** Why not. A sentence to be shown as it is. */
  whyNot: string | null;
}
/** POST /api/buddy/settings/approvers */
export const buddyApproversDecisionSchema = z.strictObject({ decision: z.enum(["CONFIRMED", "REFUSED"]), hash: z.string().length(64) });

export interface BuddySettingsView {
  /** Send it back with a save. 409 BUDDY_SETTINGS_CHANGED when somebody saved in between. 0 = never saved. */
  version: number;
  updatedAt: string | null;
  /** The stored choices, not cut to the plan. */
  settings: BuddySettings;
  plan: BuddyPlan;
  /** Switches that can't be turned on now. Turning one off, or saving it unchanged, always works. */
  locks: Partial<Record<BuddySettingKey, BuddyLock>>;
  /** Everybody named in `settings`, by id. */
  people: BuddyPerson[];
  /** Of each saved approver of investigations: from when their approval counts, and that only for requests made after it. "Counts from 7 Oct". `cantDecide`: why they can't decide about anything as things are, and what has to be done. A sentence to be shown as it is. */
  approvers?: { id: string; countsFrom: string; cantDecide: string | null }[];
  /** Approvers somebody proposed and nobody confirmed yet. They are not in `settings` and don't count. null: none. */
  approversProposal?: BuddyApproversProposal | null;
  /** Stored values that could not be read. The default is shown for them; a save puts them right. */
  unreadable: BuddySettingKey[];
  /** The same for the settings of the alerts. */
  unreadableAlerts: BuddyAlertSettingKey[];
  /** Whether this server's keys open the workspace's chats, whoever asks: also for a super admin whose own account may not use the chat. null: not
   *  known. WRONG or MISSING while `settings.enabled`: nobody can use Buddy Chat until it is put right. */
  keys: BuddyKeysState | null;
  /** Only where this server has a trial of Private chat for this workspace: its last day (YYYY-MM-DD) and how many people it is for. Also after it ended or
   *  while it is full: then `locks.privateChats` says so. */
  privateTrial?: { until: string; peopleMax: number };
}

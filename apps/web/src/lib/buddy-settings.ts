/**
 * The rules of Workspace settings > Buddy Chat (pages/settings/BuddyChatSettingsCard.tsx), with no React in them: what the
 * form holds, what is wrong with it, which switches can't be pressed, what a change is called, and what to say when the
 * server refuses a save. The server decides; these only say it before and after.
 */
import {
  BUDDY_ALERT_SETTING_KEYS,
  BUDDY_LIMITS,
  BUDDY_NOT_READY,
  BUDDY_SETTING_KEYS,
  buddySettingsSchema,
  type BuddyPlan,
  type BuddySettingKey,
  type BuddySettings,
  type BuddySettingsView
} from "@timesheet/shared";

/** Every setting of the form, those of the alerts too. */
export type BuddyKey = keyof BuddySettings;
export const BUDDY_ALL_KEYS: readonly BuddyKey[] = [...BUDDY_SETTING_KEYS, ...BUDDY_ALERT_SETTING_KEYS];

export type BuddySectionId = "general" | "people" | "messages" | "files" | "privacy" | "safety" | "notifications" | "ai" | "alerts";
export const BUDDY_SECTIONS: readonly { id: BuddySectionId; title: string; keys: readonly BuddyKey[] }[] = [
  { id: "general", title: "General", keys: ["enabled"] },
  { id: "people", title: "People and groups", keys: ["whoCanMessage", "groupCreators", "maxGroupSize", "projectGroups"] },
  { id: "messages", title: "Messages", keys: ["editWindow", "deleteWindow", "readReceipts", "onlineStatus", "stickers", "polls", "linkCards"] },
  { id: "files", title: "Files and links", keys: ["filesEnabled", "maxFileMb", "allowPictures", "allowVideos", "allowDocuments", "allowArchives", "allowMacros", "linkPreviews", "blockedSites"] },
  { id: "privacy", title: "Privacy and records", keys: ["retentionDays", "investigationsEnabled", "investigationApproverIds", "privateChats"] },
  { id: "safety", title: "Safety", keys: ["reportReviewerIds", "blockedWords", "messagesPerMinute"] },
  { id: "notifications", title: "Notifications", keys: ["quietHours", "showTextInNotifications", "emailMissedMentions"] },
  { id: "ai", title: "AI help", keys: ["aiCatchUp", "aiImproveText", "aiTranslate", "aiDraftTicket"] },
  { id: "alerts", title: "Alerts", keys: BUDDY_ALERT_SETTING_KEYS }
];
export const sectionOf = (key: BuddyKey): BuddySectionId => BUDDY_SECTIONS.find((s) => s.keys.includes(key))!.id;

export const BUDDY_LABELS: Record<BuddyKey, string> = {
  enabled: "Buddy Chat",
  whoCanMessage: "Who can message whom",
  groupCreators: "Who can create groups",
  maxGroupSize: "Largest group",
  projectGroups: "Project groups",
  editWindow: "Edit a message",
  deleteWindow: "Delete a message",
  readReceipts: "Read receipts",
  onlineStatus: "Online status",
  stickers: "Stickers and animated reactions",
  polls: "Polls",
  linkCards: "Show cards for TimeSphere links",
  filesEnabled: "File sharing",
  maxFileMb: "Largest file",
  allowPictures: "Pictures",
  allowVideos: "Videos",
  allowDocuments: "Documents",
  allowArchives: "ZIP archives",
  allowMacros: "Documents with macros",
  linkPreviews: "Link previews",
  blockedSites: "Blocked sites",
  retentionDays: "Keep messages for",
  investigationsEnabled: "Investigations",
  investigationApproverIds: "Investigation approvers",
  privateChats: "Private chat",
  reportReviewerIds: "Extra reviewers",
  blockedWords: "Blocked words",
  messagesPerMinute: "Messages per person each minute",
  quietHours: "Outside working hours",
  showTextInNotifications: "Show message text in notifications",
  emailMissedMentions: "Email about missed mentions",
  aiCatchUp: "Summarise what I missed",
  aiImproveText: "Improve my text",
  aiTranslate: "Translate a message",
  aiDraftTicket: "Draft a ticket from a discussion",
  alertKeys: "Keys do not open the chats",
  alertFailedSends: "Messages fail to save",
  alertSlowUpdates: "Live updates are slow or stopped",
  alertCleanUp: "Nightly clean-up failed",
  alertStorage: "Storage is filling up",
  alertUnusualSending: "Unusual sending",
  storageAlertPercent: "Storage alert at"
};

type Choice = { value: string; label: string };
const WINDOWS: readonly Choice[] = [
  { value: "HOUR", label: "Within 1 hour" },
  { value: "DAY", label: "Within 24 hours" },
  { value: "ANY_TIME", label: "Any time" },
  { value: "NEVER", label: "Never" }
];
/** The words of each list, in the order they are offered. "null" stands for forever. */
export const BUDDY_CHOICES = {
  whoCanMessage: [
    { value: "ANYONE", label: "Anyone" },
    { value: "BUDDIES", label: "Buddies only" }
  ],
  groupCreators: [
    { value: "EVERYONE", label: "Everyone" },
    { value: "MANAGERS", label: "Managers, HR admins and administrators" },
    { value: "ADMINS", label: "Administrators" }
  ],
  editWindow: WINDOWS,
  deleteWindow: WINDOWS,
  retentionDays: [
    { value: "30", label: "30 days" },
    { value: "90", label: "90 days" },
    { value: "365", label: "1 year" },
    { value: "1095", label: "3 years" },
    { value: "null", label: "Forever" }
  ],
  quietHours: [
    { value: "HOLD", label: "No notices until work starts" },
    { value: "SEND", label: "Send as usual" }
  ]
} satisfies Partial<Record<BuddyKey, readonly Choice[]>>;
export type BuddyChoiceKey = keyof typeof BUDDY_CHOICES;

/** The form. The numbers and the two lists are held as typed, so an empty box stays empty while it is retyped. */
export type BuddyDraft = Omit<BuddySettings, "maxGroupSize" | "maxFileMb" | "messagesPerMinute" | "storageAlertPercent" | "blockedWords" | "blockedSites"> & {
  maxGroupSize: string;
  maxFileMb: string;
  messagesPerMinute: string;
  storageAlertPercent: string;
  blockedWords: string;
  blockedSites: string;
};

export const draftFrom = (s: BuddySettings): BuddyDraft => ({
  ...s,
  maxGroupSize: String(s.maxGroupSize),
  maxFileMb: String(s.maxFileMb),
  messagesPerMinute: String(s.messagesPerMinute),
  storageAlertPercent: String(s.storageAlertPercent),
  blockedWords: s.blockedWords.join("\n"),
  blockedSites: s.blockedSites.join("\n")
});

const lines = (text: string) => text.split("\n").map((l) => l.trim()).filter(Boolean);
/** "Line 3: " for a list's nth entry, counting the empty lines the person sees in the box. */
function lineOf(text: string, entry: number): string {
  const rows = text.split("\n").flatMap((row, i) => (row.trim() ? [i + 1] : []));
  return rows[entry] === undefined ? "" : `Line ${rows[entry]}: `;
}
const whole = (text: string) => (/^\d+$/.test(text.trim()) ? Number(text.trim()) : Number.NaN);

/** The draft as it would be sent, without saying yet whether it is allowed. */
export const settingsFrom = (d: BuddyDraft): BuddySettings => ({
  ...d,
  maxGroupSize: whole(d.maxGroupSize),
  maxFileMb: whole(d.maxFileMb),
  messagesPerMinute: whole(d.messagesPerMinute),
  storageAlertPercent: whole(d.storageAlertPercent),
  blockedWords: lines(d.blockedWords),
  blockedSites: lines(d.blockedSites).map((s) => s.toLowerCase())
});

export type BuddyErrors = Partial<Record<BuddyKey, string>>;

/**
 * Approvers as the server counts them when investigations are switched on: the confirmed and the proposed ones. Somebody added in the form
 * makes a new proposal, which takes the place of the open one, so the open one counts only while nobody is added.
 */
function approversNamed(next: BuddySettings, saved: BuddySettings, proposed: readonly string[]): number {
  const adds = next.investigationApproverIds.some((id) => !saved.investigationApproverIds.includes(id));
  return new Set([...next.investigationApproverIds, ...(adds ? [] : proposed)]).size;
}

/** One sentence for each setting that is wrong. A number above the plan is wrong only when it is raised. `proposed`: the ids of the open proposal. */
export function draftErrors(draft: BuddyDraft, saved: BuddySettings, plan: BuddyPlan, proposed: readonly string[] = []): BuddyErrors {
  const next = settingsFrom(draft);
  const errors: BuddyErrors = {};
  const parsed = buddySettingsSchema.safeParse(next);
  for (const issue of parsed.success ? [] : parsed.error.issues) {
    const key = issue.path[0] as BuddyKey;
    const at = issue.path[1];
    errors[key] ??= `${(key === "blockedWords" || key === "blockedSites") && typeof at === "number" ? lineOf(draft[key], at) : ""}${issue.message}`;
  }
  // The schema's own refinement is skipped while another value is wrong.
  // Only when it is being switched on: a list that got short later is allowed, and must not block other saves.
  if (next.investigationsEnabled && !saved.investigationsEnabled && approversNamed(next, saved, proposed) < 2) errors.investigationApproverIds ??= "Choose at least two people. Two different people approve each request.";
  if (!plan.chat) return errors;
  for (const [key, included, what] of [["maxGroupSize", plan.groups, "people in a group"], ["maxFileMb", plan.files, "MB for one file"]] as const) {
    if (included && next[key] > saved[key] && next[key] > plan[key]) errors[key] ??= `Your plan allows up to ${plan[key]} ${what}. Enter ${plan[key]} or less.`;
  }
  return errors;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The settings that differ, in the order of the screen. */
export function changedSettings(saved: BuddySettings, draft: BuddyDraft): BuddyKey[] {
  const next = settingsFrom(draft);
  // By value: "0200" over 200 is no change. A number that can't be read is NaN, which differs from any saved one.
  const numbers = new Set<BuddyKey>(["maxGroupSize", "maxFileMb", "messagesPerMinute", "storageAlertPercent"]);
  return BUDDY_ALL_KEYS.filter((key) => (numbers.has(key) ? next[key] !== saved[key] : !same(saved[key], next[key])));
}

/** Nothing typed differs from the saved form. A second line or a space being typed is not a change yet, but must stay. */
export const sameDraft = (a: BuddyDraft, b: BuddyDraft): boolean => BUDDY_ALL_KEYS.every((key) => same(a[key], b[key]));

/** What I changed, put on top of what somebody else saved in the meantime. */
export function rebaseDraft(base: BuddySettings, draft: BuddyDraft, latest: BuddySettings): BuddyDraft {
  const mine = Object.fromEntries(changedSettings(base, draft).map((key) => [key, draft[key]]));
  return { ...draftFrom(latest), ...mine };
}

/** Why a switch can't be pressed, or null. Switching off, or keeping what is saved, always works. */
export function lockReason(view: BuddySettingsView, draft: BuddyDraft, key: BuddyKey): { reason: string; disabled: boolean } | null {
  const lock = view.locks[key as BuddySettingKey];
  if (!lock) return null;
  return { reason: lock.reason, disabled: draft[key] !== true && view.settings[key] !== true };
}

const longDay = (day: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));

/** The line under the switch of Private chat: whether it is on, and what stands in its way or how long its trial runs. */
export function privateChatStatus(view: BuddySettingsView, draft: BuddyDraft): string {
  const on = draft.privateChats;
  const lock = view.locks.privateChats;
  if (lock) {
    // For "not reviewed" the box under the switch says why, so the line stays short.
    if (lock.by === "LATER" && (BUDDY_NOT_READY.privateChats === undefined || lock.reason === BUDDY_NOT_READY.privateChats)) return on ? "On, but it can't be used yet." : "Off. Can't be switched on yet.";
    return on ? `On, but it can't be used now. ${lock.reason}` : `Off. ${lock.reason}`;
  }
  const state = `${on ? "On" : "Off"}${on === view.settings.privateChats ? "" : " after you save"}`;
  const trial = view.privateTrial;
  return trial ? `${state}. Trial until ${longDay(trial.until)}, for up to ${trial.peopleMax} people.` : `${state}.`;
}

/** A value in words, for the check before saving. `nameOf` turns a person's id into a name. */
export function describeValue(key: BuddyKey, value: unknown, nameOf: (id: string) => string): string {
  if (typeof value === "boolean") return value ? "On" : "Off";
  if (key in BUDDY_CHOICES) return BUDDY_CHOICES[key as BuddyChoiceKey].find((c) => c.value === String(value))?.label ?? String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return "None";
    if (key === "investigationApproverIds" || key === "reportReviewerIds") return (value as string[]).map(nameOf).join(", ");
    return value.length === 1 ? "1 entry" : `${value.length} entries`;
  }
  if (key === "maxFileMb") return `${String(value)} MB`;
  if (key === "storageAlertPercent") return `${String(value)}% of the plan's space`;
  if (key === "maxGroupSize") return `${String(value)} people`;
  return String(value);
}

export interface BuddySaveProblem {
  /** Somebody else saved: offer to load the latest. */
  conflict: boolean;
  message: string;
  /** The setting it is about, to open its section. */
  setting: BuddyKey | null;
}

interface SaveError {
  response?: { data?: { code?: string; message?: string; details?: { setting?: string; max?: number } } };
}

/** Every code of docs/API.md, in a plain sentence with a next step. */
export function saveProblem(error: unknown): BuddySaveProblem {
  const data = (error as SaveError).response?.data;
  const said = data?.message ?? "";
  const named = data?.details?.setting;
  const setting = named && (BUDDY_ALL_KEYS as readonly string[]).includes(named) ? (named as BuddyKey) : null;
  const problem = (message: string, at: BuddyKey | null = setting): BuddySaveProblem => ({ conflict: false, message, setting: at });
  switch (data?.code) {
    case "BUDDY_SETTINGS_CHANGED":
      return { conflict: true, message: "Somebody else saved these settings while you were working.", setting: null };
    case "BUDDY_SETTINGS_BUSY":
      return problem("Another save is in progress. Wait a moment, then save again.");
    case "BUDDY_NOT_READY":
      return problem(`${said || "That part is not available yet."} Switch it off, then save again.`);
    case "BUDDY_KEYS_MISSING":
      return problem("This server has no Buddy Chat key. Ask whoever runs the server to set BUDDY_DATA_KEYS, then save again.", "enabled");
    case "BUDDY_KEYS_WRONG":
      return problem("The keys on this server do not open this workspace's chats. Ask whoever runs the server to put the earlier BUDDY_DATA_KEYS back, then save again.", "enabled");
    case "BUDDY_NOT_IN_PLAN":
    case "MODULE_NOT_IN_PLAN":
      return problem(`${said || "Your plan does not include this."} Switch it off, or change the plan under Billing.`);
    case "BUDDY_ABOVE_PLAN":
      return problem(`${said || "That is more than your plan allows."} Enter ${data.details?.max ?? "a smaller number"}${data.details?.max === undefined ? "" : " or less"}, then save again.`);
    case "BUDDY_REVIEWER_NEEDED":
      return problem("Buddy Chat needs somebody who can review reported messages: a super admin with an Employee account, or an extra reviewer. Add one under Safety, then save again.", "reportReviewerIds");
    // The server's sentence says what to do.
    case "BUDDY_INVESTIGATION_TWO_ADMINS":
      return problem(said, "investigationsEnabled");
    case "BUDDY_INVESTIGATION_SIGN_IN":
      return problem(said, "investigationApproverIds");
    case "BUDDY_PERSON_INVALID":
      if (setting === "investigationApproverIds") return problem(said);
      return problem("Somebody you added is no longer an active colleague. Remove them, choose someone else, then save again.", "reportReviewerIds");
    default:
      return problem(`${said || "Could not save."} Try again.`);
  }
}

export const REVIEWERS_MAX = BUDDY_LIMITS.reviewersMax;

/**
 * WHAT: the board of Workspace settings > Buddy Chat: the order, group, icon and sentence of each section, and what its
 * tile says of the choices as they stand on the screen (also those that are not saved yet).
 */
import { Activity, Bell, BellRing, Lock, MessageSquare, Paperclip, Power, Shield, Sparkles, Users, type LucideIcon } from "lucide-react";
import { BUDDY_AI_SETTINGS, type BuddyHealthState, type BuddySettingsView } from "@timesheet/shared";
import type { SectionState } from "../components/settings/settings-sections";
import { BUDDY_SECTIONS, describeValue, settingsFrom, type BuddyDraft, type BuddyKey, type BuddySectionId } from "./buddy-settings";

interface Tile {
  id: BuddySectionId;
  group: string;
  Icon: LucideIcon;
  blurb: string;
}
interface Says {
  state: SectionState;
  stateLabel: string;
  value?: string;
}

const OVERVIEW = "Overview";
const TALK = "Conversations";
const SAFE = "Privacy and safety";
const HELP = "Help and alerts";

export const BUDDY_HEALTH_TILE = { id: "health", group: OVERVIEW, name: "Usage and health", Icon: Activity, blurb: "Does it work, what to do when not, and how much it is used." };
export const BUDDY_TILES: readonly Tile[] = [
  { id: "general", group: OVERVIEW, Icon: Power, blurb: "The main switch, and who can use Buddy Chat." },
  { id: "people", group: TALK, Icon: Users, blurb: "Who can message whom, and who can create groups." },
  { id: "messages", group: TALK, Icon: MessageSquare, blurb: "Editing, deleting, read receipts, stickers and polls." },
  { id: "files", group: TALK, Icon: Paperclip, blurb: "Which files can be sent, how large, and blocked sites." },
  { id: "notifications", group: TALK, Icon: Bell, blurb: "Outside working hours, and what a notice shows." },
  { id: "privacy", group: SAFE, Icon: Lock, blurb: "How long messages are kept, investigations and Private chat." },
  { id: "safety", group: SAFE, Icon: Shield, blurb: "Who reviews reports, blocked words and a limit against spam." },
  { id: "ai", group: HELP, Icon: Sparkles, blurb: "Summaries, better wording, translation and draft tickets." },
  { id: "alerts", group: HELP, Icon: BellRing, blurb: "What super admins are told about, in the app and by email." }
];

const MESSAGE_SWITCHES: readonly BuddyKey[] = ["readReceipts", "onlineStatus", "stickers", "polls", "linkCards"];
const ALERT_SWITCHES = BUDDY_SECTIONS.find((s) => s.id === "alerts")!.keys;

function figure(id: BuddySectionId, draft: BuddyDraft): string | undefined {
  const settings = settingsFrom(draft);
  const on = (keys: readonly BuddyKey[]) => `${keys.filter((key) => settings[key] === true).length} of ${keys.length} on`;
  const words = (key: BuddyKey) => describeValue(key, settings[key], String);
  switch (id) {
    case "people":
      return `Groups up to ${words("maxGroupSize")}`;
    case "messages":
      return on(MESSAGE_SWITCHES);
    case "files":
      return `Up to ${words("maxFileMb")}`;
    case "notifications":
      // Notices always go out: a count of switches would read as if they did not.
      return settings.showTextInNotifications ? "With the message text" : "Without the message text";
    case "privacy":
      return `Kept: ${words("retentionDays")}`;
    case "safety":
      return `${settings.messagesPerMinute} messages a minute`;
    case "ai":
      return on(BUDDY_AI_SETTINGS);
    case "alerts":
      return on(ALERT_SWITCHES.filter((key) => typeof settings[key] === "boolean"));
    default:
      return undefined;
  }
}

const OFF: Says = { state: "off", stateLabel: "Off" };
const ON: Says = { state: "live", stateLabel: "On" };
const NOT_IN_PLAN: Says = { state: "off", stateLabel: "Not in your plan" };

const missingFromPlan = (id: BuddySectionId, { plan }: BuddySettingsView) => !plan.chat || (id === "files" && !plan.files) || (id === "ai" && !plan.ai);

const keysBad = ({ keys }: BuddySettingsView) => keys === "WRONG" || keys === "MISSING";

/** Of what is saved, not of the switch as it stands on the screen. */
export function buddySummary(view: BuddySettingsView): string {
  if (!view.plan.chat) return "Buddy Chat is not in your plan. Your saved choices are kept.";
  if (!view.settings.enabled) return "Buddy Chat is off. Switch it on under General.";
  return keysBad(view) ? "Buddy Chat is switched on, but nobody can use it now." : "Buddy Chat is on. Changes apply to everyone in the workspace.";
}

function standing(id: BuddySectionId, view: BuddySettingsView, draft: BuddyDraft): Says {
  if (missingFromPlan(id, view)) return NOT_IN_PLAN;
  if (!draft.enabled) return id === "general" ? OFF : { state: "off", stateLabel: "Buddy Chat is off" };
  if (keysBad(view)) return id === "general" ? { state: "attention", stateLabel: "Not working" } : { state: "off", stateLabel: "Not working" };
  if (id === "files" && !draft.filesEnabled) return OFF;
  if (id === "ai" && !BUDDY_AI_SETTINGS.some((key) => draft[key])) return OFF;
  if (id === "alerts" && !ALERT_SWITCHES.some((key) => draft[key] === true)) return OFF;
  return ON;
}

/** `wrong` and `edited` come first: they are what keeps a save from happening, or being forgotten. */
export function buddyTileSays(id: BuddySectionId, view: BuddySettingsView, draft: BuddyDraft, marks: { wrong: boolean; edited: boolean }): Says {
  const value = figure(id, draft);
  if (marks.wrong) return { state: "attention", stateLabel: "Needs attention", value };
  if (marks.edited) return { state: "attention", stateLabel: "Changed, not saved", value };
  return { ...standing(id, view, draft), value };
}

const HEALTH: Record<BuddyHealthState, Says> = {
  WORKING: { state: "live", stateLabel: "Working" },
  ATTENTION: { state: "attention", stateLabel: "Needs attention" },
  NOT_WORKING: { state: "attention", stateLabel: "Not working" },
  OFF,
  UNKNOWN: { state: "off", stateLabel: "Not known" }
};
/** Without an answer, or with one that failed, nothing is claimed. */
export const buddyHealthSays = (status: BuddyHealthState | undefined): Says => HEALTH[status ?? "UNKNOWN"];

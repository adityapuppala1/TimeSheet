/** WHAT: dates, names and the lines a chat writes by itself, in plain words. */
import type { BuddyChatSummary, BuddyMessageView, BuddyPersonView, BuddySystemNote } from "@timesheet/shared";
import { fileWords } from "./files";

export type People = Record<string, BuddyPersonView>;
export const nameOf = (people: People, id: string | null | undefined, meId?: string) => (id && id === meId ? "You" : (id && people[id]?.name) || "Someone");
export const firstName = (name: string) => name.split(" ")[0];
export const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join("") || "?";

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const daysAgo = (date: Date, now: Date) => Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000);

export const timeOf = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
export function dayLabel(iso: string, now = new Date()): string {
  const date = new Date(iso);
  const ago = daysAgo(date, now);
  if (ago === 0) return "Today";
  if (ago === 1) return "Yesterday";
  return date.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}
export function listTime(iso: string | null, now = new Date()): string {
  if (!iso) return "";
  const date = new Date(iso);
  const ago = daysAgo(date, now);
  if (ago === 0) return timeOf(iso);
  if (ago === 1) return "Yesterday";
  if (ago < 7) return date.toLocaleDateString(undefined, { weekday: "short" });
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/** "due today", "due Friday", "was due 3 Dec". */
export function dueText(iso: string, now = new Date()): string {
  const date = new Date(iso);
  const days = -daysAgo(date, now);
  if (days === 0) return "due today";
  if (days === 1) return "due tomorrow";
  if (days === -1) return "was due yesterday";
  if (days > 1 && days < 7) return `due ${date.toLocaleDateString(undefined, { weekday: "long" })}`;
  const day = date.toLocaleDateString(undefined, { day: "numeric", month: "short", ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
  return `${days < 0 ? "was due" : "due"} ${day}`;
}

function names(people: People, ids: string[], meId: string) {
  const all = ids.map((id) => (id === meId ? "you" : nameOf(people, id)));
  if (all.length > 3) return `${all.slice(0, 2).join(", ")} and ${all.length - 2} others`;
  return all.length > 1 ? `${all.slice(0, -1).join(", ")} and ${all.at(-1)}` : (all[0] ?? "someone");
}
const ADDER_WORDS = { OWNERS: "owners", ADMINS: "owners and admins", EVERYONE: "everyone" } as const;
const ROLE_WORDS = { OWNER: "an owner", ADMIN: "an admin", MEMBER: "a member" } as const;

export function systemText(note: BuddySystemNote, people: People, meId: string): string {
  if (note.event === "NEW_OWNER") return `The group had no owner. New owner: ${names(people, note.userIds, meId)}.`;
  const by = nameOf(people, note.byId, meId);
  switch (note.event) {
    case "CREATED": return `${by} created the group "${note.name}"`;
    case "RENAMED": return `${by} renamed the group to "${note.name}"`;
    case "ADDED": return `${by} added ${names(people, note.userIds, meId)}${note.history ? " and shared the history" : ""}`;
    case "REMOVED": return `${by} removed ${names(people, note.userIds, meId)}`;
    case "ROLE": return `${by} made ${names(people, note.userIds, meId)} ${ROLE_WORDS[note.role]}`;
    case "SENDERS": return `${by} changed who can send: ${note.whoCanSend === "ADMINS" ? "owners and admins" : "everyone"}`;
    case "ADDERS": return `${by} changed who can add people: ${ADDER_WORDS[note.whoCanAdd]}`;
    case "PICTURE": return `${by} ${note.removed ? "removed" : "changed"} the group's picture`;
    case "LEFT": return `${by} left`;
    case "DESCRIBED": return `${by} changed the description`;
    case "ARCHIVED": return `${by} archived the group`;
    case "REOPENED": return `${by} reopened the group`;
  }
}

/** The second line of a chat in the list. */
export function previewText(chat: BuddyChatSummary, people: People, meId: string): string {
  const last = chat.lastMessage;
  if (!last) return "No messages yet";
  if (last.kind === "SYSTEM") return last.system ? systemText(last.system, people, meId) : "";
  if (last.folded) return "Message from someone you blocked";
  let who = "";
  if (last.senderId === meId) who = "You: ";
  else if (chat.kind === "GROUP" && last.senderId) who = `${firstName(nameOf(people, last.senderId))}: `;
  return `${who}${last.deleted ? "Message deleted" : last.text || fileWords(last.files) || (last.text ?? "Message can't be opened")}`;
}

/** Same person, same day, within five minutes: the name is not written again. */
/** Whether this person's read mark covers a message: they read up to it, and it was sent after they could see the chat. */
export const hasRead = (read: { lastReadSeq: number; fromSeq?: number }, seq: number) => (read.fromSeq ?? 0) < seq && read.lastReadSeq >= seq;

export function continues(previous: BuddyMessageView | undefined, message: BuddyMessageView): boolean {
  if (!previous || previous.kind !== "TEXT" || message.kind !== "TEXT" || previous.senderId !== message.senderId) return false;
  const gap = Date.parse(message.sentAt) - Date.parse(previous.sentAt);
  return gap >= 0 && gap < 5 * 60_000 && startOfDay(new Date(previous.sentAt)) === startOfDay(new Date(message.sentAt));
}

const HOUR = 3_600_000;
/** For the screen only; the server decides. */
export function withinWindow(rule: "HOUR" | "DAY" | "ANY_TIME" | "NEVER", sentAt: string, now = Date.now()): boolean {
  if (rule === "NEVER") return false;
  if (rule === "ANY_TIME") return true;
  return now - Date.parse(sentAt) < (rule === "HOUR" ? HOUR : 24 * HOUR);
}

/**
 * WHAT: the words and dates of investigations, and how their records are asked for: NOTHING READ IS KEPT. Every query here has no
 * cache time, is never asked again by focus or reconnect, and carries the person in its key.
 */
import { useQuery } from "@tanstack/react-query";
import type { BuddyInvestigationChatView, BuddyInvestigationItem, BuddyInvestigationLogEntry, BuddyInvestigationView } from "@timesheet/shared";
import { buddyInvestigationsApi as api } from "../../services/buddy-investigations-api";
import { useAuthStore } from "../../store/auth";
import { formatDate, formatDayMonth } from "../format";
import { timeOf } from "./format";

export const INVESTIGATIONS_KEY = ["buddy", "investigations"] as const;
/** For every query that carries a record. */
export const UNKEPT = { gcTime: 0, staleTime: 0, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false } as const;

export function useInvestigationsAccess(wanted = true) {
  const meId = useAuthStore((s) => s.user?.id);
  return useQuery({ queryKey: [...INVESTIGATIONS_KEY, meId, "access"], queryFn: api.access, ...UNKEPT, staleTime: 30_000, enabled: wanted && Boolean(meId) });
}
export const showsInvestigations = (a: { mayAsk: boolean; mayApprove: boolean; records: boolean } | undefined) => Boolean(a && (a.mayAsk || a.mayApprove || a.records));

export const requestPath = (id: string) => `/app/chat/safety?tab=investigations&request=${encodeURIComponent(id)}`;
export const readPath = (id: string) => `/app/chat/safety/investigations/${encodeURIComponent(id)}`;

const sameYear = (date: Date, now: Date) => date.getFullYear() === now.getFullYear();
/** "1 Oct, 09:20", with the year when it is not this one. */
export function whenText(iso: string, now = new Date()): string {
  const date = new Date(iso);
  return `${sameYear(date, now) ? formatDayMonth(date) : formatDate(date)}, ${timeOf(iso)}`;
}
export const shortDay = (iso: string, now = new Date()) => (sameYear(new Date(iso), now) ? formatDayMonth(iso) : formatDate(iso));

/** "1 to 15 Sep 2026", for two days as "YYYY-MM-DD". */
export function dayRange(from: string, to: string): string {
  if (from === to) return formatDate(from);
  if (from.slice(0, 7) === to.slice(0, 7)) return `${Number(from.slice(8))} to ${formatDate(to)}`;
  return `${from.slice(0, 4) === to.slice(0, 4) ? formatDayMonth(from) : formatDate(from)} to ${formatDate(to)}`;
}

/** The days as they were asked for. Never worked out from the moments: those are another day in a distant time zone. */
export const coveredText = (item: Pick<BuddyInvestigationItem, "fromDay" | "toDay">) => dayRange(item.fromDay, item.toDay);
/** Said before whatever needs it: approving, refusing, reading, proposing and confirming approvers. */
export const OWN_SIGN_IN_ONLY = "Sign in with your password for this. Single sign-on doesn't count here.";
/** For somebody who could decide or read, but has to wait. */
export const waitsText = (until: string) => `Somebody changed how people sign in. You can go on from ${whenText(until)}.`;

/** Of an approved request that can't be read for now, but has not ended. */
export const pausedText = (why: "OFF" | "ROLE") => (why === "OFF" ? "Investigations are switched off or not in the plan, so nobody can open the chats now." : "Your role can't use investigations now, so you can't open the chats.");

export const namesText = (names: readonly string[]) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? "A person whose data was erased"));
/** How one chat of a request is called. */
export const chatTitle = (chat: Pick<BuddyInvestigationChatView, "kind" | "name" | "people">) => (chat.kind === "GROUP" ? (chat.name ?? "A group") : namesText(chat.people.map((p) => p.name)));

/** "Sales floor and 1 direct chat", "2 direct chats". */
export function chatsSummary(chats: readonly BuddyInvestigationChatView[]): string {
  const groups = chats.filter((c) => c.kind === "GROUP");
  const direct = chats.length - groups.length;
  const parts = groups.map(chatTitle);
  if (direct) parts.push(`${direct} direct ${direct === 1 ? "chat" : "chats"}`);
  return namesText(parts);
}

export type Tone = "warning" | "success" | "muted" | "destructive";
export function stateOf(item: Pick<BuddyInvestigationItem, "state" | "open" | "waitsUntil" | "paused">): { word: string; tone: Tone } {
  if (item.paused) return { word: "Paused", tone: "warning" };
  // Approved and not open, only because this person has to wait: it has not ended.
  if (item.state === "APPROVED" && !item.open && item.waitsUntil) return { word: "On hold", tone: "warning" };
  switch (item.state) {
    case "WAITING": return { word: "Waiting", tone: "warning" };
    case "APPROVED": return item.open ? { word: "Running", tone: "success" } : { word: "Ended", tone: "muted" };
    case "REFUSED": return { word: "Refused", tone: "destructive" };
    case "STOPPED": return { word: "Stopped", tone: "muted" };
    case "LAPSED": return { word: "Lapsed", tone: "muted" };
  }
}

function openedText({ messages, fromSeq, toSeq }: BuddyInvestigationLogEntry): string {
  if (fromSeq !== null && toSeq !== null) return fromSeq === toSeq ? `Opened message ${fromSeq}` : `Opened messages ${fromSeq} to ${toSeq}`;
  return messages === 1 ? "Opened 1 message" : `Opened ${messages ?? 0} messages`;
}

export function logText(entry: BuddyInvestigationLogEntry, chats: BuddyInvestigationView["chats"]): { what: string; chat: string | null } {
  const chat = chats.find((c) => c.position === entry.position);
  const at = chat ? chatTitle(chat) : null;
  const WORDS: Record<BuddyInvestigationLogEntry["what"], string> = {
    ASKED: "Asked for access",
    APPROVED: "Approved",
    REFUSED: "Refused",
    OPENED_CHAT: openedText(entry),
    OPENED_FILE: entry.fromSeq === null ? "Opened a file" : `Opened a file of message ${entry.fromSeq}`,
    STOPPED: "Stopped access",
    CLOSED: "Wrote the closing note",
    SCOPE_WRONG: "Found changed. Nothing was shown"
  };
  return { what: WORDS[entry.what], chat: at };
}

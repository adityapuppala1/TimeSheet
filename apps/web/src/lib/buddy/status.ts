/** WHAT: the one thing said beside a person's name: on leave, shift ended, away or online, in this order. Nothing when nothing is known, which is not the same as offline. */
import type { BuddyPersonStatus } from "@timesheet/shared";
import { useBuddy, type BuddyState } from "./store";

export type Presence = "LEAVE" | "SHIFT_ENDED" | "AWAY" | "ONLINE";

export function presenceOf(state: Pick<BuddyState, "online" | "away" | "standing">, id: string | null | undefined): Presence | null {
  if (!id) return null;
  const standing = state.standing[id];
  if (standing) return standing.state;
  if (state.away.has(id)) return "AWAY";
  return state.online.has(id) ? "ONLINE" : null;
}

const DAY = 86_400_000;
/** "On leave until Monday": by the name of the day within a week, else by its date. */
function leaveText(until: string | null, now: Date): string {
  if (until === null) return "On leave";
  const [year, month, day] = until.split("-").map(Number);
  const back = new Date(year, month - 1, day);
  const days = Math.round((back.getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / DAY);
  if (days <= 0) return "On leave";
  return `On leave until ${back.toLocaleDateString(undefined, days < 7 ? { weekday: "long" } : { day: "numeric", month: "long" })}`;
}

const WORDS: Record<Exclude<Presence, "LEAVE">, string> = { SHIFT_ENDED: "Shift ended", AWAY: "Away", ONLINE: "Online" };
export function presenceWords(presence: Presence, standing: BuddyPersonStatus | undefined, now = new Date()): string {
  if (presence !== "LEAVE") return WORDS[presence];
  return leaveText(standing?.state === "LEAVE" ? standing.until : null, now);
}

export const usePresence = (id: string | null | undefined): Presence | null => useBuddy((s) => presenceOf(s, id));
/** In words, or "". */
export const usePresenceWords = (id: string | null | undefined): string =>
  useBuddy((s) => {
    const presence = presenceOf(s, id);
    return presence ? presenceWords(presence, s.standing[id!]) : "";
  });

/**
 * WHAT: how much is unread, counted on the device: the server doesn't know it. Until Private chat is open in this tab, the menu shows a dot from GET
 * /state, never a number. This file is loaded with Buddy Chat, so it must not import the engine or the library.
 */
import type { BuddyPrivateState } from "@timesheet/shared";
import { useAuthStore } from "../../../store/auth";
import { useBuddyShell } from "../../buddy-shell";
import { privateRoutes } from "./api";
import { isOff } from "./refusal";
import type { KeptMessage } from "./rows";

/** Texts of the other person that came after the last one that was read. */
export const unreadIn = (messages: readonly KeptMessage[], me: string, readUpTo: number): number =>
  messages.filter((one) => one.is === "TEXT" && one.from !== me && one.got > readUpTo).length;

/** Private chat is open here and counts itself. */
let counting = false;
/** null: it doesn't count any more, for instance because another tab does now. A number that nobody keeps right must not stay. */
export function showUnread(count: number | null) {
  if (count !== null || counting) useBuddyShell.setState({ private: { waiting: false, unread: count ?? 0 } });
  counting = count !== null;
}
export function showState(state: BuddyPrivateState | null) {
  if (!counting || !state) useBuddyShell.setState({ private: state && { waiting: state.waiting, unread: 0 } });
}

/** Whoever asked may have signed out while the server answered. */
const isStill = (me: string) => useAuthStore.getState().user?.id === me;
/** At the start of Buddy Chat, and when the live connection says that something changed. */
export async function askDot(me: string): Promise<void> {
  if (counting) return;
  try {
    const state = await privateRoutes(me).state();
    if (state.me.id === me && isStill(me)) showState(state);
  } catch (error) {
    if (isOff(error) && isStill(me)) showState(null);
    // Otherwise the dot stays as it was.
  }
}

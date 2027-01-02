/**
 * WHAT: the person's day for the widget on the phone's home screen ("My day", mobile/): what is handed to the phone app, when, and when it is taken back.
 * Only the Android app has such a widget. In a browser and on an iPhone nothing here does anything.
 *
 * Everybody who sees the phone can read a home screen. So each person switches it on for this phone, and the record has no place for a name, an address or a
 * reason. The app checks it again (DayRecord.java) and deletes it when the day is over; here it is taken back at every sign-out, also one the server made.
 */
import { useSyncExternalStore } from "react";
import { canPunchIn, canPunchOut, hasPunchDay, onClockOf } from "../components/phone/home/logic";
import type { MyToday } from "../services/attendance-api";
import type { LeaveBalance } from "../services/leave-api";
import { useAuthStore } from "../store/auth";
import { localDateKey } from "./local-day";
import { onSignOut } from "./sign-out";

/** DayRecord.java and DayRecord.swift read this; the cases are in mobile/rules/widget-cases.json. */
export interface WidgetDay {
  v: 1;
  day: string;
  zone: string;
  shift: { start: number; end: number } | null;
  off: boolean;
  /** null: nobody expects a punch from this person. Times in milliseconds. */
  punch: { act: "in" | "out" | "none"; in: number | null; out: number | null } | null;
  leave: { name: string; left: number }[];
}
export interface WidgetState {
  /** The widget is on the home screen. */
  placed: boolean;
  /** The phone can be asked to add it. */
  canAdd: boolean;
}

/** As many kinds of leave as the widget has room for, in the workspace's own order. */
const LEAVE_MOST = 3;

const punchOf = (today: MyToday, off: boolean): WidgetDay["punch"] => {
  let act: "in" | "out" | "none" = "none";
  if (!off && canPunchIn(today)) act = "in";
  else if (canPunchOut(today)) act = "out";
  const at = (iso: string | null | undefined) => (iso ? new Date(iso).getTime() : null);
  return { act, in: at(today.record?.punchInAt), out: at(today.record?.punchOutAt) };
};

/** null: there is nothing to show, because the workspace has neither attendance nor leave for this person. */
export function widgetDay(today: MyToday | undefined, balances: readonly LeaveBalance[], zone: string | null | undefined, now = new Date()): WidgetDay | null {
  const punchDay = hasPunchDay(today) ? today : null;
  if (!punchDay && balances.length === 0) return null;
  const shift = punchDay?.shift;
  // Why somebody is off is nobody else's business.
  const off = punchDay?.isWorkingDay === false && !punchDay.record;
  return {
    v: 1,
    day: today?.dateKey ?? localDateKey(onClockOf(now, zone)),
    zone: zone || Intl.DateTimeFormat().resolvedOptions().timeZone,
    shift: shift ? { start: shift.startMinute, end: shift.endMinute } : null,
    off,
    punch: punchDay && punchOf(punchDay, off),
    leave: balances.slice(0, LEAVE_MOST).map((one) => ({ name: one.leaveType.name, left: one.available }))
  };
}

/* ---------- The app ---------- */

interface Bridge {
  postMessage: (text: string) => void;
  onmessage: ((event: { data: string }) => void) | null;
}
type Answer = WidgetState & { ok: boolean };

const bridge = () => (window as unknown as { TimeSphereWidget?: Bridge }).TimeSphereWidget;
/** The Android app of this version, or a newer one. */
export const hasHomeWidget = (): boolean => Boolean(bridge());

let last = 0;
const waiting = new Map<number, (answer: Answer) => void>();

function ask(message: { kind: "state" | "clear" | "add" } | { kind: "show"; day: WidgetDay }): Promise<Answer> {
  const app = bridge();
  if (!app) return Promise.resolve({ ok: false, placed: false, canAdd: false });
  app.onmessage = (event) => {
    const answer = JSON.parse(event.data) as Answer & { id: number };
    waiting.get(answer.id)?.(answer);
    waiting.delete(answer.id);
  };
  last += 1;
  const id = last;
  return new Promise((resolve) => {
    waiting.set(id, resolve);
    app.postMessage(JSON.stringify({ ...message, id }));
  });
}

/** Signed out, and nobody in again: an answer that was still on its way must not put the record back. */
let over = false;
useAuthStore.subscribe((now, before) => {
  if (now.user && now.user.id !== before.user?.id) over = false;
});

export const homeWidget = {
  state: async (): Promise<WidgetState> => {
    const { placed, canAdd } = await ask({ kind: "state" });
    return { placed, canAdd };
  },
  show: async (day: WidgetDay): Promise<boolean> => !over && (await ask({ kind: "show", day })).ok,
  clear: async (): Promise<void> => {
    await ask({ kind: "clear" });
  },
  /** false: the phone did not ask. */
  add: async (): Promise<boolean> => (await ask({ kind: "add" })).ok
};

/** The sign-in is over, whoever ended it. */
export function endHomeWidget(): void {
  over = true;
  if (hasHomeWidget()) homeWidget.clear().catch(() => undefined);
}
onSignOut(endHomeWidget);

/* ---------- The person's choice, on this phone ---------- */

const key = (userId: string) => `home-widget.${userId}`;
const listeners = new Set<() => void>();

export function wantsHomeWidget(userId: string): boolean {
  try {
    return window.localStorage.getItem(key(userId)) === "on";
  } catch {
    return false;
  }
}

export function chooseHomeWidget(userId: string, on: boolean): void {
  try {
    if (on) window.localStorage.setItem(key(userId), "on");
    else window.localStorage.removeItem(key(userId));
  } catch {
    /* storage unavailable: it stays off */
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export const useWantsHomeWidget = (userId: string): boolean => useSyncExternalStore(subscribe, () => wantsHomeWidget(userId));

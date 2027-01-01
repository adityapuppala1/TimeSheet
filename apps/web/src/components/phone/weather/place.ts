/**
 * Where the person is, for the weather.
 *
 * Home asks the browser or phone for the position by itself: its own question is the person's answer. A "no" is remembered on this device and
 * not asked about again; then a button asks. The position is not kept: it is rounded at once, stays in the memory of the open page for half
 * an hour, and goes to our server in the body of one request. Nothing here belongs to attendance.
 */
import { PHONE_PLACE_DECIMALS, roundPlace, type WeatherPlace } from "@timesheet/shared";
import { useMemo, useSyncExternalStore } from "react";
import { isIphone, isStoreApp } from "../../../lib/pwa/install";
import { useAuthStore } from "../../../store/auth";

const MINUTE = 60_000;
export const PLACE_MS = 30 * MINUTE;
/** A position that was not found is looked for again after this. */
const LOOK_AGAIN_MS = MINUTE;
const ROUGH: PositionOptions = { enableHighAccuracy: false, maximumAge: 10 * MINUTE, timeout: 8_000 };
/** Some phones know no rough place, only the satellites: Android with "Location accuracy" off. What leaves the phone is rounded all the same. */
const EXACT: PositionOptions = { enableHighAccuracy: true, maximumAge: 10 * MINUTE, timeout: 12_000 };
const REFUSED = 1;

export const WEATHER_CHOICES = ["here", "off"] as const;
export type WeatherChoice = (typeof WEATHER_CHOICES)[number];
interface Kept {
  choice?: WeatherChoice;
  /** The person said no to the question about the location. */
  refused?: boolean;
}

/* ---------- What is kept ---------- */

const keyOf = (userId: string) => `timesheet:weather:${userId}`;
/** For a browser that keeps nothing: it holds until the page is left. */
const unkept = new Map<string, string>();
const listeners = new Set<() => void>();
const tell = () => {
  for (const listener of listeners) listener();
};

function rawOf(userId: string): string {
  if (unkept.has(userId)) return unkept.get(userId)!;
  try {
    return localStorage.getItem(keyOf(userId)) ?? "";
  } catch {
    return "";
  }
}

export function readKept(raw: string): Kept {
  try {
    const { choice, refused } = JSON.parse(raw || "{}") as Record<string, unknown>;
    return { choice: WEATHER_CHOICES.find((one) => one === choice), refused: refused === true };
  } catch {
    return {};
  }
}

function keep(userId: string, change: Kept): void {
  const raw = JSON.stringify({ ...readKept(rawOf(userId)), ...change });
  try {
    localStorage.setItem(keyOf(userId), raw);
  } catch {
    unkept.set(userId, raw);
  }
  tell();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useWeatherChoice(userId: string): Kept {
  const raw = useSyncExternalStore(subscribe, () => rawOf(userId));
  return useMemo(() => readKept(raw), [raw]);
}

/* ---------- The position ---------- */

export interface Spot {
  place: WeatherPlace;
  /** How far off the device says it can be, before rounding. */
  accuracyM: number | null;
}
/** "refused": the person or the browser said no. null: no position, or no answer yet. */
export type Located = Spot | "refused" | null;

let near: { userId: string; at: number; spot: Spot | null } | null = null;
let forgetting: number | undefined;
/** The question is on the screen. */
let prompting = false;
/** One question at a time. */
let asking: { userId: string; answer: Promise<Located> } | null = null;

function remember(next: typeof near): void {
  window.clearTimeout(forgetting);
  near = next;
  if (next) forgetting = window.setTimeout(() => remember(null), PLACE_MS);
}
// Signed out, or somebody else signed in.
useAuthStore.subscribe(({ user }) => {
  if (near && near.userId !== user?.id) remember(null);
});

export const usePrompting = (): boolean => useSyncExternalStore(subscribe, () => prompting);

export const canLocate = (): boolean => Boolean(navigator.geolocation) && window.isSecureContext;

export function chooseWeather(userId: string, choice: WeatherChoice): void {
  if (choice === "off") remember(null);
  keep(userId, { choice });
}

const spotOf = ({ coords }: GeolocationPosition): Spot | null => {
  const place = roundPlace(coords.latitude, coords.longitude, PHONE_PLACE_DECIMALS);
  return place && { place, accuracyM: coords.accuracy >= 1 ? Math.round(coords.accuracy) : null };
};

function locate(): Promise<Located> {
  return new Promise((resolve) => {
    const ask = (how: PositionOptions) => {
      // Only for the weather on Home, which says so beside the question.
      // eslint-disable-next-line sonarjs/no-intrusive-permissions
      navigator.geolocation.getCurrentPosition(
        (position) => resolve(spotOf(position)),
        ({ code }) => {
          if (code === REFUSED) resolve("refused");
          else if (how === ROUGH) ask(EXACT);
          else resolve(null);
        },
        how
      );
    };
    ask(ROUGH);
  });
}

/** Whether the phone answers without a question of its own. */
async function mayAskQuietly(): Promise<boolean> {
  // The Android app says so itself (mobile/, WorkspaceActivity): its web view gives no usable answer about permissions.
  if (isStoreApp() && !isIphone()) return (window as { timeSphereLocation?: boolean }).timeSphereLocation === true;
  try {
    // Only reads whether it is allowed; it opens nothing.
    // eslint-disable-next-line sonarjs/no-intrusive-permissions
    return (await navigator.permissions.query({ name: "geolocation" })).state === "granted";
  } catch {
    return false;
  }
}

/** Asks the browser or phone, which opens its own question if it has not been answered. */
export function askPosition(userId: string): Promise<Located> {
  if (!canLocate()) return Promise.resolve(null);
  if (asking?.userId === userId) return asking.answer;
  const answer = (async () => {
    prompting = !(await mayAskQuietly());
    if (prompting) tell();
    const found = await locate();
    prompting = false;
    // An answer can come after the person signed out.
    if (useAuthStore.getState().user?.id !== userId) return null;
    remember({ userId, at: Date.now(), spot: found === "refused" ? null : found });
    keep(userId, { refused: found === "refused" });
    return found;
  })().finally(() => {
    asking = null;
  });
  asking = { userId, answer };
  return answer;
}

/**
 * For Home: the position of the last half hour, or a new one. After a "no" nothing is asked, unless the person has allowed it since. While
 * the question is open this waits for the answer: no other place is looked up in the meantime.
 */
export async function whereNow(userId: string): Promise<Located> {
  if (near?.userId === userId && Date.now() - near.at < (near.spot ? PLACE_MS : LOOK_AGAIN_MS)) return near.spot;
  if (!canLocate() || document.hidden) return null;
  if (readKept(rawOf(userId)).refused && !(await mayAskQuietly())) return "refused";
  return askPosition(userId);
}

/** For tests. */
export function forgetPlace(): void {
  remember(null);
  asking = null;
  prompting = false;
  unkept.clear();
}

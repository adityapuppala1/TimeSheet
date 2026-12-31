/**
 * Whose weather it is, and the phone's rough position for it.
 *
 * The choice is kept on this phone, for each person who signs in on it. The position is not: it is rounded at once, stays in the memory of
 * the open page for an hour, and goes to our server in the body of one request. Nothing here belongs to attendance.
 *
 * The phone's own question about the location opens only from a tap (askPhone). Everything else goes through quietPlace, which asks the
 * phone only when that opens no question.
 */
import { PHONE_PLACE_DECIMALS, roundPlace, type WeatherPlace } from "@timesheet/shared";
import { useMemo, useSyncExternalStore } from "react";
import { localDateKey } from "../../../lib/local-day";
import { isIphone, isStoreApp } from "../../../lib/pwa/install";
import { useAuthStore } from "../../../store/auth";

const HOUR = 3_600_000;
const ROUGH: PositionOptions = { enableHighAccuracy: false, maximumAge: HOUR, timeout: 6_000 };
/** Some phones know no rough place, only the satellites: Android with "Location accuracy" off. What leaves the phone is rounded all the same. */
const EXACT: PositionOptions = { enableHighAccuracy: true, maximumAge: HOUR, timeout: 12_000 };
const REFUSED = 1;

export const WEATHER_CHOICES = ["here", "office", "off"] as const;
export type WeatherChoice = (typeof WEATHER_CHOICES)[number];
interface Kept {
  choice?: WeatherChoice;
  /** The day Home first offered the weather "where you are". The offer is gone the day after. */
  offered?: string;
}

/* ---------- The choice ---------- */

const keyOf = (userId: string) => `timesheet:weather:${userId}`;
/** For a browser that keeps nothing: the choice holds until the page is left. */
const unkept = new Map<string, string>();
const listeners = new Set<() => void>();

function rawOf(userId: string): string {
  if (unkept.has(userId)) return unkept.get(userId)!;
  try {
    return localStorage.getItem(keyOf(userId)) ?? "";
  } catch {
    return "";
  }
}

function readKept(raw: string): Kept {
  try {
    const { choice, offered } = JSON.parse(raw || "{}") as Record<string, unknown>;
    return { choice: WEATHER_CHOICES.find((one) => one === choice), offered: typeof offered === "string" ? offered : undefined };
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
  for (const listener of listeners) listener();
}

export function chooseWeather(userId: string, choice: WeatherChoice): void {
  if (choice !== "here") remember(null);
  keep(userId, { choice });
}

/** Home offers it on one day only. */
export function mayOffer(kept: Kept, today: string): boolean {
  return !kept.choice && (!kept.offered || kept.offered === today) && canLocate();
}
export function offered(userId: string): void {
  const today = localDateKey(new Date());
  if (!readKept(rawOf(userId)).offered) keep(userId, { offered: today });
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

/** `place` null: the phone was asked and had none. */
let near: { userId: string; at: number; place: WeatherPlace | null } | null = null;
let forgetting: number | undefined;

function remember(next: typeof near): void {
  window.clearTimeout(forgetting);
  near = next;
  if (next) forgetting = window.setTimeout(() => remember(null), HOUR);
}
// Signed out, or somebody else signed in.
useAuthStore.subscribe(({ user }) => {
  if (near && near.userId !== user?.id) remember(null);
});

export const canLocate = (): boolean => Boolean(navigator.geolocation) && window.isSecureContext;

export type Asked = "found" | "refused" | "failed";

/** Opens the phone's own question when it has not been answered. So: only from a tap, or after mayAskQuietly(). */
export function askPhone(userId: string): Promise<Asked> {
  const answered = (place: WeatherPlace | null) => {
    // An answer can come after the person signed out.
    if (useAuthStore.getState().user?.id === userId) remember({ userId, at: Date.now(), place });
  };
  if (!canLocate()) return Promise.resolve("failed");
  return new Promise((resolve) => {
    const locate = (how: PositionOptions) => {
      // Only for the weather, after the person chose "Where I am".
      // eslint-disable-next-line sonarjs/no-intrusive-permissions
      navigator.geolocation.getCurrentPosition(
        ({ coords }) => {
          const place = roundPlace(coords.latitude, coords.longitude, PHONE_PLACE_DECIMALS);
          answered(place);
          resolve(place ? "found" : "failed");
        },
        ({ code }) => {
          if (code !== REFUSED && how === ROUGH) {
            locate(EXACT);
            return;
          }
          answered(null);
          resolve(code === REFUSED ? "refused" : "failed");
        },
        how
      );
    };
    locate(ROUGH);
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

/** The place of the last hour, or a new one. null: none. "tap": the phone would open its question, so the person has to ask for it. */
export async function quietPlace(userId: string): Promise<WeatherPlace | null | "tap"> {
  if (near?.userId === userId && Date.now() - near.at < HOUR) return near.place;
  if (!canLocate() || document.hidden) return null;
  if (!(await mayAskQuietly())) return "tap";
  await askPhone(userId);
  return near?.place ?? null;
}

/** For tests. */
export function forgetPlace(): void {
  remember(null);
  unkept.clear();
}

/** When the welcome shows: once a day per person on this device, and only when the app was opened on Home. */
const KEY = "timesphere.phone.welcome.";

/** For a browser with closed storage: once per loaded page. */
const memory = new Map<string, string>();

function kept(userId: string): string | null {
  try {
    const day = localStorage.getItem(KEY + userId);
    if (day) return day;
  } catch {
    // Closed storage (a private window): the memory of this page holds.
  }
  return memory.get(userId) ?? null;
}

/** `due`: not shown today. `first`: never shown to this person here. */
export function welcomeDue(userId: string, today: string): { due: boolean; first: boolean } {
  const day = kept(userId);
  return { due: day !== today, first: day === null };
}

export function markWelcome(userId: string, today: string): void {
  memory.set(userId, today);
  try {
    localStorage.setItem(KEY + userId, today);
  } catch {
    // The memory above holds it until the page is left.
  }
}

/** A link to any other page, or to a part of Home, is opened as it is. */
export const opensHome = (pathname: string, search: string, hash: string): boolean => /^\/app\/?$/.test(pathname) && !search && !hash;

/** Data often comes in waves: it has to be quiet for this long. */
const QUIET_MS = 150;

/**
 * Calls `done(true)` once there has been nothing to load for a moment and the browser is idle, so that the opening is not drawn over the
 * page's own work, or `done(false)` once `until` (a performance.now() time) has passed. Returns the way to call it off.
 */
export function whenQuiet(busy: () => boolean, until: number, done: (quiet: boolean) => void): () => void {
  let timer = 0;
  let idle = 0;
  let since = 0;
  const look = () => {
    const now = performance.now();
    if (now >= until) return done(false);
    if (busy()) since = 0;
    else since ||= now;
    if (since && now - since >= QUIET_MS) return done(true);
    timer = window.setTimeout(wait, 50);
  };
  // Safari has no requestIdleCallback.
  const wait = () => {
    if (window.requestIdleCallback) idle = window.requestIdleCallback(look, { timeout: Math.max(1, until - performance.now()) });
    else timer = window.setTimeout(look, 50);
  };
  wait();
  return () => {
    window.clearTimeout(timer);
    window.cancelIdleCallback?.(idle);
  };
}

export function greetingFor(hour: number): string {
  if (hour < 12) return "Good morning";
  return hour < 17 ? "Good afternoon" : "Good evening";
}

/**
 * WHAT: can this browser put the app on the home screen or the desktop, and how?
 *
 * Chrome and Edge say so with an event, which can come before anything of the app is drawn. So main.tsx loads this file first, and it keeps the event until
 * somebody presses the button. An iPhone says nothing: there it is done by hand, and the screen explains how.
 */
import { useSyncExternalStore } from "react";

interface InstallEvent extends Event {
  prompt: () => Promise<{ outcome: "accepted" | "dismissed" }>;
}
/** INSTALLED: this is the installed app. READY: the browser asks when told to. IPHONE: by hand, in Safari's menu. BY_MENU: maybe, in the browser's own menu. */
export type InstallState = "INSTALLED" | "READY" | "IPHONE" | "BY_MENU";

let waiting: InstallEvent | null = null;
let installedNow = false;
const listeners = new Set<() => void>();
const tell = () => {
  for (const listener of listeners) listener();
};

/** The phone app from a store (mobile/): the web app in a web view, which adds this to the browser's name. */
export const isStoreApp = (): boolean => /\bTimeSphereApp\//.test(navigator.userAgent);
/** A link only the phone app understands: back to its list of workspaces (mobile/, NavigationRules). */
export const STORE_APP_WORKSPACES = "timesphere-app://workspaces";

export function isInstalledApp(): boolean {
  if (isStoreApp()) return true;
  const byHand = (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return byHand || window.matchMedia?.("(display-mode: standalone)").matches === true;
}
/** Also an iPad, which calls itself a Mac. */
export const isIphone = (): boolean => /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

export function installState(): InstallState {
  if (installedNow || isInstalledApp()) return "INSTALLED";
  if (waiting) return "READY";
  return isIphone() ? "IPHONE" : "BY_MENU";
}

/** Once, before the app is drawn. */
export function listenForInstall(): void {
  window.addEventListener("beforeinstallprompt", (event) => {
    // The app has its own button. Chrome would otherwise show a bar over the page on a phone.
    event.preventDefault();
    waiting = event as InstallEvent;
    tell();
  });
  window.addEventListener("appinstalled", () => {
    waiting = null;
    installedNow = true;
    tell();
  });
}

/** Asks. The browser allows it once for each event it gave. */
export async function install(): Promise<void> {
  const event = waiting;
  waiting = null;
  try {
    await event?.prompt();
  } finally {
    tell();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export const useInstallState = (): InstallState => useSyncExternalStore(subscribe, installState);

/**
 * Puts the look of the phone design on <html> while the signed-in app is on the screen. looks.css does the rest, below 1024px only.
 * The last look is kept in this browser, so a reload does not start in the old colours while the session is being read.
 */
import { isPhoneLook, phoneLookOf, type AuthUser, type PhoneLook } from "@timesheet/shared";
import { useLayoutEffect } from "react";
import { useAuthStore } from "../store/auth";
import { repaintBar } from "./theme";
import { useMediaQuery } from "./use-media-query";

const KEY = "timesheet:phone-look";

function remembered(): PhoneLook | null {
  try {
    const look = localStorage.getItem(KEY);
    return isPhoneLook(look) ? look : null;
  } catch {
    return null;
  }
}

function remember(look: PhoneLook | null): void {
  try {
    if (look) localStorage.setItem(KEY, look);
    else localStorage.removeItem(KEY);
  } catch {
    // Storage is blocked: the next reload starts in the old colours for a moment.
  }
}

/** An iPad says it is a Mac. */
export function isApple(): boolean {
  return /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
}

/** Whether the page stands in the phone design's frame: the design is on, and the screen is one of its sizes. */
export function usePhoneFrame(): boolean {
  const on = useAuthStore((s) => phoneLookOf(s.user?.phoneDesign, s.user?.appearance?.look) !== null);
  return useMediaQuery("(max-width: 1023.98px)") && on;
}

/** `user`: undefined while the session is being read. */
export function usePhoneLook(user: AuthUser | undefined): void {
  const known = user !== undefined;
  const look = user ? phoneLookOf(user.phoneDesign, user.appearance?.look) : remembered();
  useLayoutEffect(() => {
    if (known) remember(look);
    const root = document.documentElement;
    if (look) {
      root.dataset.look = look;
      root.dataset.os = isApple() ? "apple" : "android";
    } else {
      delete root.dataset.look;
      delete root.dataset.os;
    }
    repaintBar();
  }, [known, look]);
  useLayoutEffect(
    () => () => {
      delete document.documentElement.dataset.look;
      delete document.documentElement.dataset.os;
      repaintBar();
    },
    []
  );
}

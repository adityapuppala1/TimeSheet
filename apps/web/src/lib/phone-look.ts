/**
 * Puts the look of the phone design on <html> while the signed-in app or one of the sign-in pages is on the screen. looks.css does the
 * rest, below 1024px only. The last look is kept in this browser, so a reload does not start in the old colours while the session, or the
 * workspace's public answer, is being read.
 */
import { isPhoneLook, phoneLookOf, type AuthUser, type PhoneLook } from "@timesheet/shared";
import { useQuery } from "@tanstack/react-query";
import { useLayoutEffect } from "react";
import { brandingApi } from "../services/api";
import { useAuthStore } from "../store/auth";
import { repaintBar } from "./theme";
import { useMediaQuery } from "./use-media-query";

/** The look of the person who was signed in here last. */
const KEY = "timesheet:phone-look";
/** What a sign-in page showed last. Apart from the person's look: it is the workspace's choice and must not outlive a change of it. */
const SEEN = "timesheet:phone-look-seen";

function kept(key: string): PhoneLook | null {
  try {
    const look = localStorage.getItem(key);
    return isPhoneLook(look) ? look : null;
  } catch {
    return null;
  }
}

function keep(key: string, look: PhoneLook | null): void {
  try {
    if (look) localStorage.setItem(key, look);
    else localStorage.removeItem(key);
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

function put(look: PhoneLook | null): void {
  const root = document.documentElement;
  if (look) {
    root.dataset.look = look;
    root.dataset.os = isApple() ? "apple" : "android";
  } else {
    delete root.dataset.look;
    delete root.dataset.os;
  }
  repaintBar();
}

const SIGN_IN_PAGES = ["/login", "/forgot-password", "/reset-password", "/find-workspace"];
const toSignIn = () => SIGN_IN_PAGES.includes(location.pathname);
const toApp = () => {
  if (!/^\/app(\/|$)/.test(location.pathname)) return false;
  const { user } = useAuthStore.getState();
  return phoneLookOf(user?.phoneDesign, user?.appearance?.look) !== null;
};

let pages = 0;
/** Takes the look away with the last page that has it, unless `stays` says that the next page has it too and is only being loaded. */
function useLookLeaves(stays: () => boolean): void {
  useLayoutEffect(() => {
    pages += 1;
    return () => {
      pages -= 1;
      if (pages === 0 && !stays()) put(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- both callers pass a function of this file
  }, []);
}

/** For the signed-in app. `user`: undefined while the session is being read. */
export function usePhoneLook(user: AuthUser | undefined): void {
  const known = user !== undefined;
  const look = user ? phoneLookOf(user.phoneDesign, user.appearance?.look) : kept(KEY);
  useLayoutEffect(() => {
    if (known) {
      keep(KEY, look);
      keep(SEEN, null);
    }
    put(look);
  }, [known, look]);
  useLookLeaves(toSignIn);
}

function useSignInLook(look: PhoneLook | null): boolean {
  useLayoutEffect(() => put(look), [look]);
  useLookLeaves(() => toApp() || toSignIn());
  return useMediaQuery("(max-width: 1023.98px)") && look !== null;
}

/**
 * For the pages before sign-in: puts the workspace's look on the page and says whether it stands in the phone design. Until the workspace has
 * answered it is as it was here last; without an answer the page is the old one. `ofWorkspace`: false on the bare root domain, where the
 * answer is about the default workspace and must not be remembered for a page that belongs to none.
 */
export function usePhoneSignIn(ofWorkspace = true): boolean {
  const { data, isError } = useQuery({ queryKey: ["branding"], queryFn: brandingApi.get, staleTime: Infinity });
  let look = isError ? null : (kept(SEEN) ?? kept(KEY));
  if (data) look = phoneLookOf(data.phoneDesign, kept(KEY));
  const known = data !== undefined;
  useLayoutEffect(() => {
    if (!known) return;
    keep(SEEN, ofWorkspace ? look : null);
    if (!look) keep(KEY, null);
  }, [known, look, ofWorkspace]);
  return useSignInLook(look);
}

/** The same for a page that belongs to no workspace: only what this browser remembers. */
export function usePhoneSignInKept(): boolean {
  return useSignInLook(kept(SEEN) ?? kept(KEY));
}

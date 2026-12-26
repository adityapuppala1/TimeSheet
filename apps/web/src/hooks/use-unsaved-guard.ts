/** Asks before unsaved work is lost: the returned blocker for moves inside the app, the browser's own question for closing the tab. */
import { useCallback, useEffect, type RefObject } from "react";
import { useBlocker } from "react-router";

/** `dirtyRef` is read at the moment of leaving, so a save can clear it before it navigates. */
export function useUnsavedGuard(dirtyRef: RefObject<boolean>, dirty: boolean) {
  const blocker = useBlocker(useCallback(() => dirtyRef.current, [dirtyRef]));
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  return blocker;
}

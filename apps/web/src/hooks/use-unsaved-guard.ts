/** Asks before unsaved work is lost: the returned blocker for moves inside the app, the browser's own question for closing the tab. */
import { useCallback, useEffect, type RefObject } from "react";
import { useBlocker, type BlockerFunction } from "react-router";

/** `dirtyRef` is read at the moment of leaving, so a save can clear it before it navigates. `staysOnPage`: a move that changes only the search loses nothing. */
export function useUnsavedGuard(dirtyRef: RefObject<boolean>, dirty: boolean, staysOnPage = false) {
  const blocker = useBlocker(
    useCallback<BlockerFunction>(
      ({ currentLocation, nextLocation }) => dirtyRef.current && !(staysOnPage && currentLocation.pathname === nextLocation.pathname),
      [dirtyRef, staysOnPage]
    )
  );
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

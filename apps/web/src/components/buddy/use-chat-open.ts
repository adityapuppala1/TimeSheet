/** WHAT: while a chat is on screen: load it, and say so for typing and online status. */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { openChat, refreshView, setSurface } from "../../lib/buddy/engine";
import { useBuddy } from "../../lib/buddy/store";
import { runInBackground } from "../../lib/run-in-background";

/** `covered`: held here, but another panel is all there is on screen. */
export function useChatOpen(chatId: number, covered = false) {
  const surface = useId();
  const otherId = useBuddy((s) => s.views[chatId]?.otherId);
  const started = useBuddy((s) => Boolean(s.meId));
  // Losing or getting back the right to write starts the engine afresh, so the chat is asked for again.
  const writable = useBuddy((s) => s.status?.available);
  useEffect(() => {
    if (!started) return;
    // After the engine's own effects have run.
    const next = setTimeout(() => runInBackground(openChat(chatId)));
    return () => clearTimeout(next);
  }, [chatId, started, writable]);
  useEffect(() => {
    if (covered) return;
    setSurface(surface, { chatIds: [chatId], userIds: otherId ? [otherId] : [] });
    return () => setSurface(surface, null);
  }, [surface, chatId, otherId, started, covered]);
  const wasCovered = useRef(covered);
  useEffect(() => {
    const back = wasCovered.current && !covered;
    wasCovered.current = covered;
    // Let go of meanwhile, with too many chats held or because it was closed: load it again.
    if (back && !useBuddy.getState().windows[chatId]) runInBackground(openChat(chatId));
  }, [chatId, covered]);
}

/** The people of a list or a group on screen: whether they are online, away, on leave or after their shift is asked for them. `open`: of the group
 *  that is open, before those of a list. */
export function usePeopleShown(ids: readonly (string | null | undefined)[], open = false) {
  const surface = useId();
  const started = useBuddy((s) => Boolean(s.meId));
  const meId = useBuddy((s) => s.meId);
  const wanted = [...new Set(ids)].filter((id) => id && id !== meId).join(" ");
  useEffect(() => {
    if (!wanted) return;
    setSurface(surface, { chatIds: [], userIds: wanted.split(" ") }, open);
    return () => setSurface(surface, null);
  }, [surface, wanted, started, open]);
}

/** For a panel that can be on screen without its chat: on a phone, after a reload or from a link. */
export function useNeededView(chatId: number) {
  const view = useBuddy((s) => s.views[chatId]);
  const missing = useBuddy((s) => Boolean(s.missing[chatId]));
  const started = useBuddy((s) => Boolean(s.meId));
  const [failed, setFailed] = useState(false);
  const needed = started && !view && !missing;
  const load = useCallback(() => {
    setFailed(false);
    runInBackground(refreshView(chatId).then((found) => setFailed(!found)));
  }, [chatId]);
  useEffect(() => {
    if (!needed) return;
    const next = setTimeout(() => {
      // Beside the conversation, which loads it already, there is nothing to do.
      if (!useBuddy.getState().windows[chatId]) load();
    });
    return () => clearTimeout(next);
  }, [chatId, needed, load]);
  return { view, missing, failed, load };
}

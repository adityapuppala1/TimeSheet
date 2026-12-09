/**
 * The record a page is showing, for Ask AI's page context, when the page keeps its selection in
 * state rather than the URL (the selected sprint, the project being edited, the person whose
 * dialog is open). The side panel reads it through pageContextFrom, which only honours it on the
 * path it was published from. The server re-checks access for every kind, so publishing a record
 * never grants anything: a record the person may not see is dropped server-side.
 */
import { useEffect } from "react";
import { useLocation } from "react-router";
import { create } from "zustand";
import type { PublishedAskContext } from "../lib/ask-ai-page-context";
import type { AskPageContext } from "../services/api";

interface AskPageContextState {
  published: PublishedAskContext | null;
  publish: (value: PublishedAskContext | null) => void;
}

export const useAskPageContextStore = create<AskPageContextState>((set) => ({
  published: null,
  publish: (value) => set({ published: value })
}));

/**
 * Offers `context` as the page's record while the calling component is mounted. Passing null keeps
 * the last record offered on this page (a dialog closing does not take the context away); leaving the
 * page clears it.
 */
export function usePublishAskContext(context: AskPageContext | null): void {
  const { pathname } = useLocation();
  const publish = useAskPageContextStore((s) => s.publish);
  const kind = context?.kind;
  const id = context?.id;
  useEffect(() => {
    if (kind && id) publish({ path: pathname, context: { kind, id } });
  }, [pathname, kind, id, publish]);
  useEffect(
    () => () => {
      const current = useAskPageContextStore.getState().published;
      if (current?.path === pathname) publish(null);
    },
    [pathname, publish]
  );
}

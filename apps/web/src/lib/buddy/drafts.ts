/**
 * WHAT: drafts on their way to the server. What was typed here counts until the server has it: a save that failed is tried again, and
 * an older draft that comes back with the chat meanwhile is not shown in its place. Kept in memory only.
 */
import { canRetry } from "./errors";

export function createDrafts(put: (chatId: number, html: string) => Promise<unknown>) {
  const unsaved = new Map<number, { html: string; refused?: boolean }>();
  const versions = new Map<number, number>();
  const busy = new Set<number>();
  const changed = (chatId: number) => versions.set(chatId, (versions.get(chatId) ?? 0) + 1);

  /** One save at a time for each chat, so that an older text can't arrive after a newer one. */
  async function push(chatId: number) {
    if (busy.has(chatId)) return;
    busy.add(chatId);
    try {
      for (let draft = unsaved.get(chatId); draft && !draft.refused; draft = unsaved.get(chatId)) {
        try {
          await put(chatId, draft.html);
        } catch (error) {
          if (!canRetry(error)) draft.refused = true;
          return;
        }
        changed(chatId);
        if (unsaved.get(chatId) === draft) unsaved.delete(chatId);
      }
    } finally {
      busy.delete(chatId);
    }
  }

  return {
    /** Remembers it at once. `push` sends it. */
    write(chatId: number, html: string) {
      unsaved.set(chatId, { html });
      changed(chatId);
    },
    push,
    /** The text the server does not have yet ("" for a draft that is gone), or undefined. */
    unsaved: (chatId: number) => unsaved.get(chatId)?.html,
    /** Changes with every save: an answer asked for before one may hold the older draft. */
    version: (chatId: number) => versions.get(chatId) ?? 0,
    retry: () => Promise.all([...unsaved.keys()].map(push)),
    clear() {
      unsaved.clear();
      versions.clear();
    }
  };
}

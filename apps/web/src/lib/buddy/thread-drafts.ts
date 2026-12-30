/** WHAT: replies begun in a thread and not sent yet, by chat and thread. In memory only, and forgotten at sign-out. */
const drafts = new Map<string, string>();
const key = (chatId: number, rootSeq: number) => `${chatId}:${rootSeq}`;

export const threadDraft = (chatId: number, rootSeq: number) => drafts.get(key(chatId, rootSeq));
export function keepThreadDraft(chatId: number, rootSeq: number, html: string) {
  if (html) drafts.set(key(chatId, rootSeq), html);
  else drafts.delete(key(chatId, rootSeq));
}
export const clearThreadDrafts = () => drafts.clear();

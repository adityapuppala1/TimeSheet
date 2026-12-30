/**
 * WHAT: "put the focus into the text box of this chat". Asked by whoever closes the place the focus was in (the sheet for a new chat, the
 * box for an edit), and answered by the text box as soon as it is there (components/buddy/Composer.tsx).
 */
import { create } from "zustand";

/** A chat without a text box never answers: then it must not take the focus much later. */
const VALID_MS = 5000;
interface Wanted {
  chatId: number;
  threadSeq: number;
  at: number;
}
export const useBoxFocus = create<{ wanted: Wanted | null }>(() => ({ wanted: null }));

export const wantBoxFocus = (chatId: number, threadSeq = 0) => useBoxFocus.setState({ wanted: { chatId, threadSeq, at: Date.now() } });

/** Whether it is this box that is meant. The answer is given once. */
export function takeBoxFocus(chatId: number, threadSeq = 0): boolean {
  const { wanted } = useBoxFocus.getState();
  if (wanted?.chatId !== chatId || wanted.threadSeq !== threadSeq) return false;
  useBoxFocus.setState({ wanted: null });
  return Date.now() - wanted.at < VALID_MS;
}

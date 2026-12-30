/** WHAT: which of the chats held here one catch-up asks for: the ones on screen, then the ones opened last. */
import { BUDDY_LIVE } from "@timesheet/shared";
import type { ChatWindow } from "./store";

export function chatsToCatchUp(windows: Record<number, ChatWindow>, shown: readonly number[], max: number = BUDDY_LIVE.catchUpChatsMax) {
  const held = Object.entries(windows)
    .map(([id, win]) => ({ chatId: Number(id), win }))
    .filter(({ win }) => !win.loading && !(win.error && !win.messages.length))
    .sort((a, b) => Number(shown.includes(b.chatId)) - Number(shown.includes(a.chatId)) || b.win.openId - a.win.openId);
  return {
    ask: held.slice(0, max).map(({ chatId, win }) => ({ chatId, changeSeq: win.changeSeq })),
    /** Too many to keep up to date: they are loaded again when they are opened. */
    drop: held.slice(max).map(({ chatId }) => chatId)
  };
}

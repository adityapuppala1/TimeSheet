/** WHAT: unread numbers: how they are written, and what reading a chat takes off the badge before the server says so. */
import { BUDDY_CHAT_LIMITS, type BuddyChatSummary } from "@timesheet/shared";

export const badgeText = (count: number) => (count >= BUDDY_CHAT_LIMITS.unreadMax ? `${BUDDY_CHAT_LIMITS.unreadMax - 1}+` : String(count));

export function afterReading(list: readonly BuddyChatSummary[], badge: number, chatId: number): { list: BuddyChatSummary[]; badge: number } {
  const chat = list.find((c) => c.id === chatId);
  if (!chat || (chat.unread === 0 && !chat.mentions)) return { list: list as BuddyChatSummary[], badge };
  return {
    list: list.map((c) => (c.id === chatId ? { ...c, unread: 0, mentions: undefined } : c)),
    badge: chat.muted ? badge : Math.max(0, badge - chat.unread)
  };
}

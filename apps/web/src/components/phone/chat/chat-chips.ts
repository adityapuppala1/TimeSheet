import type { BuddyChatSummary } from "@timesheet/shared";

export type ChatChip = "all" | "unread" | "groups" | "direct";

const KEEPS: Record<ChatChip, (chat: BuddyChatSummary) => boolean> = {
  all: () => true,
  unread: (chat) => chat.unread > 0,
  groups: (chat) => chat.kind === "GROUP",
  direct: (chat) => chat.kind === "DIRECT"
};

export const chatsFor = (chats: readonly BuddyChatSummary[], chip: ChatChip) => chats.filter(KEEPS[chip]);

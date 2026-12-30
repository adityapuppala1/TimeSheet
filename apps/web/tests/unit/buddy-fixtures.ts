import { NO_BUDDY_AI } from "@timesheet/shared";
import type { BuddyChatSummary, BuddyChatView, BuddyMessageView, BuddyStatus } from "@timesheet/shared";

export const message = (seq: number, patch: Partial<BuddyMessageView> = {}): BuddyMessageView => ({
  chatId: 1,
  seq,
  id: `m${seq}`,
  clientId: null,
  kind: "TEXT",
  senderId: "u2",
  html: `<p>message ${seq}</p>`,
  system: null,
  sentAt: new Date().toISOString(),
  editedAt: null,
  deleted: null,
  unreadable: false,
  folded: false,
  reply: null,
  threadSeq: null,
  thread: null,
  reactions: [],
  mentionsMe: false,
  readCount: null,
  changeSeq: seq,
  editChangeSeq: 0,
  ...patch
});

export const summary = (id: number, patch: Partial<BuddyChatSummary> = {}): BuddyChatSummary => ({
  id,
  kind: "DIRECT",
  name: `Chat ${id}`,
  otherId: "u2",
  pictureId: null,
  lastMessage: null,
  lastMessageAt: null,
  unread: 0,
  muted: false,
  mutedUntil: null,
  favourite: false,
  archived: false,
  left: false,
  hasDraft: false,
  ...patch
});

export const chatView = (id: number, patch: Partial<BuddyChatView> = {}): BuddyChatView => ({
  ...summary(id),
  name: "Meera Joshi",
  description: null,
  whoCanSend: "EVERYONE",
  whoCanAdd: "ADMINS",
  myRole: "MEMBER",
  memberCount: 2,
  memberIds: [],
  fromSeq: 0,
  lastSeq: 2,
  lastReadSeq: 2,
  changeSeq: 2,
  draft: null,
  sendBlock: null,
  can: { change: false, addPeople: false, changeRoles: false, archive: false, leave: false, mentionEveryone: false, deleteAny: false },
  lastOwner: false,
  readNames: false,
  editWindow: "ANY_TIME",
  deleteWindow: "ANY_TIME",
  people: [{ id: "u2", name: "Meera Joshi", avatarUrl: null, designation: "Designer", active: true }],
  ...patch
});

export const status = (patch: Partial<BuddyStatus> = {}): BuddyStatus =>
  ({ available: true, readOnly: false, reason: null, can: { createGroups: true, sendFiles: false, useAi: NO_BUDDY_AI, linkCards: false, stickers: true }, limits: { maxGroupSize: 200, maxFileMb: 100, messageMaxChars: 10000 }, ...patch }) as BuddyStatus;

/**
 * WHAT: Buddy Chat's contract for chats, messages, groups and buddies (docs/superpowers/plans/2026-12-27-buddy-chat-messaging.md):
 * what the browser sends to /api/buddy and what it gets back. Settings and GET /status are in buddy-chat.ts.
 *
 * WHO MAY SEE WHAT is decided by the server (services/buddy/access.ts). The `can` flags are for the screen only.
 *
 * MESSAGE TEXT is HTML from a small allow-list (BUDDY_HTML), cleaned on the server when it is saved. Clean it again before showing it.
 * NAMES come once per answer, in `people`; everything else holds ids.
 */
import { z } from "zod";
import { BUDDY_LIMITS, type BuddyChangeWindow } from "./buddy-chat.js";
import type { BuddyFileKind, BuddyFileView } from "./buddy-files.js";
import { BUDDY_STICKER_IDS, type BuddyStickerId } from "./buddy-stickers.js";

/* ---------- Limits and lists ---------- */

export const BUDDY_CHAT_LIMITS = {
  groupNameMax: 80,
  descriptionMax: 500,
  noteMax: 200,
  /** Of the HTML as it is sent, before cleaning. The visible text is limited by BUDDY_LIMITS.messageMaxChars. */
  htmlMax: 60_000,
  reactionsPerMessage: 20,
  peoplePerAdd: 100,
  chatsPage: 50,
  messagesPage: 100,
  membersPage: 100,
  /** An unread count stops here: show "99+" for it. */
  unreadMax: 100,
  /** Of BuddyChatView.newThreads. */
  newThreadsMax: 20,
  buddiesMax: 500,
  invitesPerDay: 20,
  editsPerMinute: 30,
  reactionsPerMinute: 60
} as const;

/** What a message may hold. A checklist is `<ul data-type="taskList"><li data-type="taskItem" data-checked="true|false">`; a mention is
 *  `<span data-mention-id="user id or everyone" data-mention-label="Name">@Name</span>`, with the name written by the server. */
export const BUDDY_HTML = {
  tags: ["p", "br", "strong", "em", "s", "ul", "ol", "li", "blockquote", "code", "pre", "a", "span"],
  attributes: { a: ["href", "rel", "target"], span: ["data-mention-id", "data-mention-label"], ul: ["data-type"], li: ["data-type", "data-checked"] }
} as const;
export const BUDDY_EVERYONE = "everyone";

/** Every emoji a reaction can be, in the groups of the picker. */
export const BUDDY_REACTIONS: readonly { title: string; emoji: readonly string[] }[] = [
  { title: "Often used", emoji: ["👍", "👎", "❤️", "😂", "🎉", "🙏", "👏", "✅", "👀", "🔥"] },
  { title: "Faces", emoji: ["😀", "😄", "😁", "😅", "🙂", "😉", "😊", "😍", "🤩", "😘", "😋", "😎", "🤓", "🤔", "🤨", "😐", "🙄", "😏", "😴", "😮", "😯", "😲", "😳", "🥺", "😢", "😭", "😤", "😡", "🤯", "😱", "😬", "🤗", "🤭", "🤫", "🫡", "🥳", "🤒", "😷", "🤝", "🙃"] },
  { title: "Hands and people", emoji: ["🙌", "👋", "✋", "👌", "✌️", "🤞", "🤙", "💪", "👉", "👈", "👆", "👇", "☝️", "✍️", "🫶", "🙋", "🤷", "🤦", "💁", "🧠"] },
  { title: "Work", emoji: ["💡", "📌", "📎", "📅", "📈", "📉", "📊", "📝", "💻", "🖥️", "📱", "☎️", "📧", "📦", "🔧", "🛠️", "🐛", "🚀", "🎯", "⏰", "⏳", "🔒", "🔑", "🔍", "💰", "🏗️", "🚧", "🚨"] },
  { title: "Signs", emoji: ["❌", "❓", "❗", "⚠️", "⛔", "➕", "➖", "💯", "⭐", "✨", "⚡", "💥", "🆗", "🔴", "🟠", "🟡", "🟢", "🔵", "🏆", "🥇"] },
  { title: "Food and nature", emoji: ["☕", "🍵", "🍕", "🍔", "🍰", "🎂", "🍎", "🍌", "🥗", "🍽️", "🌞", "🌧️", "🌈", "❄️", "🌱", "🌳", "🌸", "🌍", "🐶", "🐱"] },
  { title: "Hearts and fun", emoji: ["🧡", "💛", "💚", "💙", "💜", "🖤", "💔", "🎈", "🎁", "🎵", "⚽", "🏏", "🎮", "🚗", "✈️", "🏠", "🏖️", "🎬"] }
];
const KNOWN_EMOJI = new Set(BUDDY_REACTIONS.flatMap((group) => group.emoji));

export const buddyRoles = ["OWNER", "ADMIN", "MEMBER"] as const;
export type BuddyRole = (typeof buddyRoles)[number];
export const buddySenders = ["EVERYONE", "ADMINS"] as const;
/** ADMINS: owners and admins. */
export type BuddySenders = (typeof buddySenders)[number];
/** Who may add people to a group: its owners, owners and admins, or everybody in it. */
export const buddyAdders = ["OWNERS", "ADMINS", "EVERYONE"] as const;
export type BuddyAdders = (typeof buddyAdders)[number];
export const buddyMutes = ["OFF", "HOUR", "DAY", "WEEK", "ALWAYS"] as const;
export type BuddyMute = (typeof buddyMutes)[number];

/* ---------- What is sent ---------- */

const personId = z.string().min(1, "Choose a person.").max(191);
const people = (max: number) => z.array(personId).min(1, "Choose at least one person.").max(max, `Choose ${max} people or fewer.`);
const seq = z.number().int().min(1).max(2_147_483_647);
const line = (max: number) => z.string().trim().max(max, `Use ${max} characters or fewer.`);
const groupName = line(BUDDY_CHAT_LIMITS.groupNameMax).min(1, "Enter a name.");
const description = line(BUDDY_CHAT_LIMITS.descriptionMax);
const html = z.string().max(BUDDY_CHAT_LIMITS.htmlMax, "This message is too long.");
const whoCanSend = z.enum(buddySenders, "Choose who can send messages.");
const whoCanAdd = z.enum(buddyAdders, "Choose who can add people.");

/** POST /buddy/chats/direct */
export const buddyDirectSchema = z.strictObject({ userId: personId });
/** POST /buddy/groups. You become its owner and are not named in `userIds`. */
export const buddyGroupCreateSchema = z.strictObject({ name: groupName, description: description.optional(), whoCanSend: whoCanSend.optional(), whoCanAdd: whoCanAdd.optional(), userIds: people(BUDDY_LIMITS.groupPeopleMax - 1) });
/** People who joined in so many days. */
export const buddyJoinedDays = [30, 60, 90] as const;
/** POST /buddy/groups/people: whom a new group could begin with. A list of now, to take people out of; the group does not follow it later. */
export const buddyGroupPeopleSchema = z.discriminatedUnion("from", [
  z.strictObject({ from: z.literal("DEPARTMENT"), department: z.string().trim().min(1, "Choose a department.").max(191) }),
  z.strictObject({ from: z.literal("PROJECT"), projectId: z.string().min(1, "Choose a project.").max(191) }),
  z.strictObject({ from: z.literal("JOINED"), days: z.literal(buddyJoinedDays, "Choose 30, 60 or 90 days.") })
]);
/** PATCH /buddy/chats/:chatId. `archived` and `whoCanAdd` are for owners. */
export const buddyGroupChangeSchema = z
  .strictObject({ name: groupName.optional(), description: description.optional(), whoCanSend: whoCanSend.optional(), whoCanAdd: whoCanAdd.optional(), archived: z.boolean().optional() })
  .refine((body) => Object.values(body).some((value) => value !== undefined), "Nothing to change.");
/** POST /buddy/chats/:chatId/members. `shareHistory`: they see what the person adding them can see. Otherwise only what comes next. */
export const buddyMembersAddSchema = z.strictObject({ userIds: people(BUDDY_CHAT_LIMITS.peoplePerAdd), shareHistory: z.boolean().optional() });
/** PATCH /buddy/chats/:chatId/members/:userId. OWNER makes one more owner. */
export const buddyMemberRoleSchema = z.strictObject({ role: z.enum(buddyRoles, "Choose a role.") });
/** POST /buddy/chats/:chatId/leave. The last owner must name the next one. */
export const buddyLeaveSchema = z.strictObject({ newOwnerId: personId.optional() });
/** POST /buddy/chats/:chatId/messages. `clientId`: a UUID made once per message; sending again with it never makes a second one.
 *  `files`: uploads of yours in this chat (buddy-files.ts), in the order they are shown. With files, `html` may be empty.
 *  `sticker`: one of BUDDY_STICKERS, by itself: `html` is "" and there are no files. 403 BUDDY_STICKERS_OFF when the workspace has none. */
export const buddySendSchema = z.strictObject({
  clientId: z.uuid("The message has no valid id."),
  html,
  replyToSeq: seq.optional(),
  threadSeq: seq.optional(),
  files: z
    .array(z.uuid("Choose a file."))
    .max(BUDDY_LIMITS.filesPerMessage, `A message can have ${BUDDY_LIMITS.filesPerMessage} files.`)
    .refine((ids) => new Set(ids).size === ids.length, "Each file can be there once.")
    .optional(),
  sticker: z.enum(BUDDY_STICKER_IDS, "Choose a sticker from the list.").optional()
}).refine((body) => body.sticker === undefined || (body.html === "" && !body.files?.length), "A sticker is sent by itself, without text or files.");
/** PATCH /buddy/chats/:chatId/messages/:seq. 409 BUDDY_NOT_CHANGEABLE for a sticker. */
export const buddyEditSchema = z.strictObject({ html });
/** PUT /buddy/chats/:chatId/messages/:seq/reactions */
export const buddyReactionSchema = z.strictObject({ emoji: z.string().max(32).refine((e) => KNOWN_EMOJI.has(e), "Choose an emoji from the list."), on: z.boolean() });
/** PUT /buddy/chats/:chatId/read: read up to this message. It never goes back. */
export const buddyReadSchema = z.strictObject({ seq });
/** PUT /buddy/chats/:chatId/draft. No text removes it. */
export const buddyDraftSchema = z.strictObject({ html });
/** PUT /buddy/chats/:chatId/mine */
export const buddyMineSchema = z.strictObject({ mute: z.enum(buddyMutes).optional(), favourite: z.boolean().optional() }).refine((body) => body.mute !== undefined || body.favourite !== undefined, "Nothing to change.");
/** POST /buddy/contacts/:userId. REMOVE ends being buddies, or takes your own request back. */
export const buddyContactSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("INVITE"), note: line(BUDDY_CHAT_LIMITS.noteMax).optional() }),
  z.strictObject({ action: z.enum(["ACCEPT", "DECLINE", "REMOVE", "BLOCK", "UNBLOCK"]) })
]);

const pageSize = (max: number, usual: number) => z.coerce.number().int().min(10).max(max).default(usual);
const fromUrl = z.coerce.number().int().min(0).max(2_147_483_647);
/** GET /buddy/chats */
export const buddyChatsQuery = z.object({ cursor: z.string().max(60).optional(), limit: pageSize(BUDDY_CHAT_LIMITS.chatsPage, 30) });
/** GET /buddy/chats/:chatId/messages: the newest ones, or the ones before, after or around a number. */
export const buddyMessagesQuery = z
  .object({ before: fromUrl.optional(), after: fromUrl.optional(), around: fromUrl.optional(), limit: pageSize(BUDDY_CHAT_LIMITS.messagesPage, 50) })
  .refine((q) => [q.before, q.after, q.around].filter((v) => v !== undefined).length <= 1, "Use one of before, after and around.");
/** GET .../changes and .../messages/:seq/thread */
export const buddyAfterQuery = z.object({ after: fromUrl.default(0), limit: pageSize(BUDDY_CHAT_LIMITS.messagesPage, 50) });
/** GET .../members */
export const buddyMembersQuery = z.object({ q: z.string().trim().max(80).default(""), page: z.coerce.number().int().min(1).max(100).default(1) });

export type BuddyDirectInput = z.input<typeof buddyDirectSchema>;
export type BuddyGroupCreateInput = z.input<typeof buddyGroupCreateSchema>;
export type BuddyGroupPeopleInput = z.input<typeof buddyGroupPeopleSchema>;
export type BuddyGroupChangeInput = z.input<typeof buddyGroupChangeSchema>;
export type BuddyMembersAddInput = z.input<typeof buddyMembersAddSchema>;
export type BuddyMemberRoleInput = z.input<typeof buddyMemberRoleSchema>;
export type BuddyLeaveInput = z.input<typeof buddyLeaveSchema>;
export type BuddySendInput = z.input<typeof buddySendSchema>;
export type BuddyEditInput = z.input<typeof buddyEditSchema>;
export type BuddyReactionInput = z.input<typeof buddyReactionSchema>;
export type BuddyReadInput = z.input<typeof buddyReadSchema>;
export type BuddyDraftInput = z.input<typeof buddyDraftSchema>;
export type BuddyMineInput = z.input<typeof buddyMineSchema>;
export type BuddyContactInput = z.input<typeof buddyContactSchema>;

/* ---------- What comes back ---------- */

/** Somebody named in an answer. `active` false: the account is closed; the name stays on what they wrote. */
export interface BuddyPersonView {
  id: string;
  name: string;
  avatarUrl: string | null;
  designation: string | null;
  active: boolean;
}

/** What a line like "Asha added Ravi" says. Kept encrypted like a message. */
export type BuddySystemNote =
  | { event: "CREATED" | "RENAMED"; byId: string; name: string }
  | { event: "ADDED"; byId: string; userIds: string[]; history: boolean }
  | { event: "REMOVED"; byId: string; userIds: string[] }
  | { event: "ROLE"; byId: string; userIds: string[]; role: BuddyRole }
  | { event: "SENDERS"; byId: string; whoCanSend: BuddySenders }
  | { event: "ADDERS"; byId: string; whoCanAdd: BuddyAdders }
  /** `removed`: the group has none now. */
  | { event: "PICTURE"; byId: string; removed: boolean }
  | { event: "LEFT" | "DESCRIBED" | "ARCHIVED" | "REOPENED"; byId: string }
  /** The group had no owner who could use Buddy Chat, so the server chose the person who has been in it longest. */
  | { event: "NEW_OWNER"; userIds: string[] };

export interface BuddyReactionView {
  emoji: string;
  count: number;
  mine: boolean;
}

/** A file in a preview or a quote. */
export interface BuddyFileNote {
  kind: BuddyFileKind;
  name: string;
}

export interface BuddyMessageView {
  chatId: number;
  seq: number;
  id: string;
  /** Of your own messages, to match them with the ones on their way. */
  clientId: string | null;
  kind: "TEXT" | "SYSTEM";
  /** null for a SYSTEM message. */
  senderId: string | null;
  /** "" when it is only files. */
  html: string | null;
  /** In their order. Absent when there are none. */
  files?: BuddyFileView[];
  /** Show this picture instead of `html`, which says its name. Absent when it is none. */
  sticker?: BuddyStickerId;
  /** Somebody pinned it for everybody in the chat (GET .../library?kind=PINNED). Absent when not. */
  pinned?: true;
  system: BuddySystemNote | null;
  sentAt: string;
  editedAt: string | null;
  /** Who removed it. `html` is null then. */
  deleted: { byId: string | null; at: string } | null;
  /** The stored text could not be opened: say so instead of showing an empty message. */
  unreadable: boolean;
  /** Only for somebody who left the group: the text was edited after that, so they don't get it. `unreadable` is true as well. */
  editedLater?: true;
  /** From somebody you blocked: show it folded. */
  folded: boolean;
  /** `gone`: "Earlier message" (deleted, from before you joined, or edited after you left). */
  reply: { seq: number; gone: boolean; senderId: string | null; text: string | null; files?: BuddyFileNote[] } | null;
  /** Set on a message that is part of a thread: the number of its first message. */
  threadSeq: number | null;
  /** On the first message of a thread: how many replies you can see, when the newest of them was sent, its number, and whether you wrote it. Deleted ones
   *  do not count. There is a new one for you when `lastSeq` is higher than what you have seen and `lastMine` is false. */
  thread: { count: number; lastAt: string; lastSeq: number; lastMine: boolean } | null;
  reactions: BuddyReactionView[];
  mentionsMe: boolean;
  /** Of your own messages: how many others have read it. null when receipts are off, when you hide yours, and for other people's messages. */
  readCount: number | null;
  changeSeq: number;
  /** The change that gave it the text it has now. 0: never edited. */
  editChangeSeq: number;
}

/** GET /buddy/chats/:chatId/messages, oldest first. Replies in a thread are not in it, unless its first message is hidden from you. */
export interface BuddyMessagesPage {
  messages: BuddyMessageView[];
  people: BuddyPersonView[];
  olderMore: boolean;
  newerMore: boolean;
  /** Ask /changes for what comes after this. */
  changeSeq: number;
}
/** GET /buddy/chats/:chatId/changes: every message that is new or different, thread replies included, oldest change first. */
export interface BuddyChangesPage {
  messages: BuddyMessageView[];
  people: BuddyPersonView[];
  /** Use it for the next request. */
  changeSeq: number;
  more: boolean;
}
/** GET /buddy/chats/:chatId/messages/:seq/thread */
export interface BuddyThreadPage {
  root: BuddyMessageView;
  messages: BuddyMessageView[];
  people: BuddyPersonView[];
  more: boolean;
}
/** The answer of sending, editing, deleting and reacting. */
export interface BuddyMessageAnswer {
  message: BuddyMessageView;
  people: BuddyPersonView[];
}
/** GET /buddy/chats/:chatId/messages/:seq/reactions, at most 200, oldest first. */
export interface BuddyReactionPeople {
  reactions: { emoji: string; userId: string }[];
  people: BuddyPersonView[];
}

export interface BuddyChatPreview {
  seq: number;
  kind: "TEXT" | "SYSTEM";
  senderId: string | null;
  /** The beginning, as plain text. null when deleted, folded, unreadable or a SYSTEM message. */
  text: string | null;
  /** Absent when there are none, or `text` is null. */
  files?: BuddyFileNote[];
  system: BuddySystemNote | null;
  deleted: boolean;
  folded: boolean;
}
export interface BuddyChatSummary {
  id: number;
  kind: "DIRECT" | "GROUP";
  /** The group's name, or the other person's. */
  name: string;
  /** Of a direct chat. */
  otherId: string | null;
  /** Of a group you are in: GET .../picture/:pictureId/preview. null: it has none. */
  pictureId: string | null;
  lastMessage: BuddyChatPreview | null;
  lastMessageAt: string | null;
  /** Other people's messages after your read mark, up to BUDDY_CHAT_LIMITS.unreadMax. */
  unread: number;
  /** Of these unread messages, the ones that mention you or everyone. Up to BUDDY_CHAT_LIMITS.unreadMax. Absent when there is none. */
  mentions?: number;
  muted: boolean;
  mutedUntil: string | null;
  favourite: boolean;
  archived: boolean;
  /** You are no longer in it: you can read what was written until then. */
  left: boolean;
  hasDraft: boolean;
}
/** GET /buddy/chats: favourites first, then the newest. */
export interface BuddyChatList {
  chats: BuddyChatSummary[];
  people: BuddyPersonView[];
  /** Send it back for the next page. null at the end. */
  cursor: string | null;
}
/** GET /buddy/unread, for the badge: without muted chats, up to BUDDY_CHAT_LIMITS.unreadMax. */
export interface BuddyUnread {
  messages: number;
  /** Of these, the ones that mention you or everyone. Absent when there is none. */
  mentions?: number;
  /** Buddy requests waiting for you. */
  requests: number;
}

export type BuddySendBlock =
  /** Buddy Chat is off or not in the plan. */
  | "READ_ONLY"
  | "LEFT"
  | "ARCHIVED"
  /** Only owners and admins send in this group. */
  | "ADMINS_ONLY"
  | "YOU_BLOCKED"
  /** The workspace wants an accepted buddy request first. */
  | "REQUEST_NEEDED"
  /** The other person's account can't be reached. */
  | "PERSON_UNAVAILABLE";

export interface BuddyChatView extends BuddyChatSummary {
  description: string | null;
  whoCanSend: BuddySenders;
  whoCanAdd: BuddyAdders;
  myRole: BuddyRole;
  /** null when you are no longer in it. */
  memberCount: number | null;
  /** Who is in the group, while it has BUDDY_LIVE.viewPeopleMax people or fewer. Else empty: GET .../members has them by page. */
  memberIds: string[];
  /** You see messages after `fromSeq`, up to `lastSeq`. */
  fromSeq: number;
  lastSeq: number;
  lastReadSeq: number;
  changeSeq: number;
  /** Threads with replies you have not read (above `lastReadSeq`), the newest first, up to BUDDY_CHAT_LIMITS.newThreadsMax: `rootSeq` is the
   *  thread's first message, `lastSeq` its newest reply that is new to you. Your own replies, deleted ones and those of people you blocked
   *  do not count. As it was when the chat was opened: later replies come with the live stream. */
  newThreads: { rootSeq: number; lastSeq: number }[];
  /** There may be more such threads than listed. */
  newThreadsMore: boolean;
  draft: { html: string; updatedAt: string } | null;
  /** Why you can't send. null when you can. */
  sendBlock: BuddySendBlock | null;
  can: { change: boolean; addPeople: boolean; changeRoles: boolean; archive: boolean; leave: boolean; mentionEveryone: boolean; deleteAny: boolean };
  /** You are its last owner: leaving needs the next one. */
  lastOwner: boolean;
  /** Names of readers are shown (GET .../reads). Off above BUDDY_LIMITS.smallGroupPeople people, when receipts are off, or when you hide yours. */
  readNames: boolean;
  editWindow: BuddyChangeWindow;
  deleteWindow: BuddyChangeWindow;
  people: BuddyPersonView[];
}

export interface BuddyMemberView {
  person: BuddyPersonView;
  role: BuddyRole;
  joinedAt: string;
}
/** GET /buddy/chats/:chatId/members: owners, admins, then members by name. */
export interface BuddyMemberPage {
  members: BuddyMemberView[];
  total: number;
  more: boolean;
}
/** GET /buddy/chats/:chatId/reads: empty when names are not shown. */
export interface BuddyReads {
  /** `fromSeq`: they see only messages after it. They count as a reader of a message when fromSeq < seq <= lastReadSeq. */
  reads: { userId: string; lastReadSeq: number; fromSeq?: number }[];
}

/** NONE, or: you asked, they asked, buddies, you blocked them. That somebody blocked you is never said. */
export type BuddyRelation = "NONE" | "INVITED" | "INCOMING" | "BUDDY" | "BLOCKED";
/** GET /buddy/people?q= : colleagues who can use Buddy Chat, at most 20. */
export interface BuddyPeopleFound {
  people: (BuddyPersonView & { department: string | null; relation: BuddyRelation })[];
}
/** GET /buddy/groups/sources: what a new group could begin with, as far as you may see it already. `joinedDays` is empty for whoever can't see when
 *  people joined. */
export interface BuddyGroupSources {
  departments: string[];
  projects: { id: string; name: string }[];
  joinedDays: number[];
}
/** POST /buddy/groups/people: by name, without yourself. `people` holds BUDDY_LIMITS.groupPeopleMax - 1 at most, `total` is how many there are.
 *  When somebody joined is not said. */
export interface BuddyGroupPeople extends BuddyPeopleFound {
  total: number;
}
/** GET /buddy/contacts, and the answer of every change to them. */
export interface BuddyContacts {
  buddies: BuddyPersonView[];
  /** Requests to you, newest first, at most 100. */
  incoming: { person: BuddyPersonView; note: string | null; at: string }[];
  outgoing: { person: BuddyPersonView; at: string }[];
  blocked: BuddyPersonView[];
}

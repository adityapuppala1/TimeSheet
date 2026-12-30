/**
 * WHAT: investigations in Buddy Chat (docs/superpowers/plans/2026-12-28-buddy-chat-investigations-cards-ai.md, part A; server:
 * services/buddy/investigations/). For a serious case, named chats can be read for a few days. Two people approve, and every view is logged.
 *
 * WHO SEES WHAT
 *   the asker             their own requests, and the messages while access runs. Nobody else ever gets a message
 *   an approver           every request made after they had been an approver for three days, with its approvals and its log
 *   a super admin         (with an Employee account) every request, with its approvals and its log
 *   anybody involved      nothing: whoever is named in a request, or was in a chat that fitted it when it was made, gets 404 for it, super admins
 *                         included. It is in no list and no number, and nothing says that something was left out. Whoever joins one of the chats later
 *                         keeps what they could see, and can't decide
 *   everybody else        nothing
 * People in the chats are not told. While the switch is on, everybody is told that it can happen (BUDDY_INVESTIGATIONS_NOTICE).
 */
import { z } from "zod";
import type { BuddyFileView } from "./buddy-files.js";
import type { BuddyPersonView, BuddySystemNote } from "./buddy-messages.js";

/** Notices lead here. */
export const BUDDY_INVESTIGATIONS_PAGE = "/app/chat/safety?tab=investigations";

export const BUDDY_INVESTIGATION_LIMITS = {
  titleMax: 120,
  reasonMin: 20,
  reasonMax: 2000,
  chatsMax: 5,
  groupNameMax: 120,
  /** From the first to the last day, both counted. */
  spanDays: 92,
  accessDaysMax: 14,
  accessDaysDefault: 14,
  noteMax: 1000,
  closingMax: 2000,
  /** Full days until somebody who was chosen as an approver counts, and never for a request made before that. */
  approverWaitDays: 3,
  approvals: 2,
  /** A request that is not decided by then lapses. */
  waitDays: 14,
  perDay: 5,
  /** Pages and files that can be opened for one request within a day. */
  opensPerDay: 500,
  /** Entries of the log at once. */
  logPage: 500,
  page: 50,
  /** Finding people to name. */
  peopleMin: 2,
  peopleMax: 10,
  list: 20
} as const;

/** Say it wherever Buddy Chat says who can read a chat, while `investigations` is in the answer of GET /buddy/status. */
export const BUDDY_INVESTIGATIONS_NOTICE = "In a serious case, named chats can be read for an investigation. Two people must approve, and every view is logged.";
/** Settings, and the form of a request. */
export const BUDDY_INVESTIGATIONS_APPROVERS_HINT = "Choose at least four approvers. People who take part in a chat can't decide about it, and they don't see the request.";

export const buddyInvestigationStates = ["WAITING", "APPROVED", "REFUSED", "STOPPED", "LAPSED"] as const;
export type BuddyInvestigationState = (typeof buddyInvestigationStates)[number];
export const buddyInvestigationResults = ["FOUND", "NONE", "SEVERAL"] as const;
export type BuddyInvestigationResult = (typeof buddyInvestigationResults)[number];
/** Shown on the chat's line once the request was approved, never before. */
export const BUDDY_INVESTIGATION_RESULT_TEXT: Readonly<Record<BuddyInvestigationResult, string | null>> = { FOUND: null, NONE: "No chat was found.", SEVERAL: "More than one group has this name." };
export const buddyInvestigationEvents = ["ASKED", "APPROVED", "REFUSED", "OPENED_CHAT", "OPENED_FILE", "STOPPED", "CLOSED", "SCOPE_WRONG"] as const;
export type BuddyInvestigationEventKind = (typeof buddyInvestigationEvents)[number];

/* ---------- What is sent ---------- */

const L = BUDDY_INVESTIGATION_LIMITS;
const words = (max: number) => z.string().trim().max(max, `Use ${max} characters or fewer.`);
const person = z.string().min(1, "Choose a person.").max(191);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const day = z.string().regex(DAY, "Choose a day.").refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d), "Choose a day.");
const dayNumber = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86_400_000;

const namedChat = z.discriminatedUnion("kind", [
  /** The chat between two people. One of them may have left. */
  z.strictObject({ kind: z.literal("DIRECT"), personIds: z.array(person).length(2, "Choose two people.").refine(([a, b]) => a !== b, "Choose two different people.") }),
  /** A group by its exact name, and one person who is or was in it. */
  z.strictObject({ kind: z.literal("GROUP"), name: words(L.groupNameMax).min(1, "Enter the group's name."), personId: person })
]);
const sameChat = (c: z.infer<typeof namedChat>) => (c.kind === "DIRECT" ? ["D", ...[...c.personIds].sort((a, b) => (a < b ? -1 : 1))].join("\n") : ["G", c.name, c.personId].join("\n"));

/** POST /buddy/investigations. Days are days of the server's time zone. That the last day is not in the future is checked by the server. */
export const buddyInvestigationSchema = z
  .strictObject({
    title: words(L.titleMax).min(1, "Enter a title or a reference."),
    reason: words(L.reasonMax).min(L.reasonMin, `Say why, in ${L.reasonMin} characters or more.`),
    chats: z.array(namedChat).min(1, "Name at least one chat.").max(L.chatsMax, `Name ${L.chatsMax} chats or fewer.`).refine((list) => new Set(list.map(sameChat)).size === list.length, "Name each chat once."),
    from: day,
    to: day,
    days: z.number("Enter a number.").int("Enter a whole number.").min(1, "Enter 1 or more.").max(L.accessDaysMax, `Enter ${L.accessDaysMax} or less.`).default(L.accessDaysDefault)
  })
  .refine((r) => r.from <= r.to, { path: ["to"], message: "The last day can't be before the first day." })
  .refine((r) => dayNumber(r.to) - dayNumber(r.from) < L.spanDays, { path: ["to"], message: `Choose ${L.spanDays} days or fewer.` });
const hash = z.string().regex(/^[0-9a-f]{64}$/, "Open the request again.");
/** POST /buddy/investigations/:id/approval. `scopeHash` is the one the approver was shown (BuddyInvestigationView). */
export const buddyInvestigationDecisionSchema = z.discriminatedUnion("decision", [
  z.strictObject({ decision: z.literal("APPROVED"), scopeHash: hash, note: words(L.noteMax).optional() }),
  z.strictObject({ decision: z.literal("REFUSED"), scopeHash: hash, note: words(L.noteMax).min(1, "Say why you refuse.") })
]);
/** POST /buddy/investigations/:id/closing. Once, and it can't be changed. */
export const buddyInvestigationClosingSchema = z.strictObject({ text: words(L.closingMax).min(1, "Write what was found and what happens next.") });
/** POST /buddy/investigations/:id/chats/:position/messages. `before`: the answer's `before`, for older messages. Without it, the newest in the dates. */
export const buddyInvestigationPageSchema = z.strictObject({ before: z.number().int().positive().max(2_147_483_647).optional() });
/** GET /buddy/investigations/:id/log. `before`: `logBefore` of the request, then `before` of each answer. */
export const buddyInvestigationLogQuery = z.object({ before: z.coerce.number().int().positive().max(2_147_483_647) });
/** GET /buddy/investigations/people, to name somebody in a request. */
export const buddyInvestigationPeopleQuery = z.object({ q: words(100).min(L.peopleMin, `Enter ${L.peopleMin} letters or more.`) });
/** GET /buddy/investigations */
export const buddyInvestigationsQuery = z.object({ cursor: z.string().max(80).optional(), limit: z.coerce.number().int().min(5).max(50).default(L.list) });

export type BuddyInvestigationInput = z.input<typeof buddyInvestigationSchema>;
export type BuddyInvestigationDecisionInput = z.input<typeof buddyInvestigationDecisionSchema>;
export type BuddyInvestigationClosingInput = z.input<typeof buddyInvestigationClosingSchema>;
export type BuddyInvestigationPageInput = z.input<typeof buddyInvestigationPageSchema>;

/* ---------- What comes back ---------- */

/** GET /buddy/investigations/access: every signed-in person, never a refusal. Show the tab when one of the first three is true. */
export interface BuddyInvestigationsAccess {
  /** "New request". */
  mayAsk: boolean;
  /** An approver who counts by now. */
  mayApprove: boolean;
  /** There is at least one request this person may see, also after the switch or the plan ended. */
  records: boolean;
  /** Requests that wait for this person's decision. */
  waiting: number;
}
/** GET /buddy/investigations/people: only for whoever may ask now (`mayAsk`), 404 for everybody else. By name, at most 10, also people who have left. */
export interface BuddyInvestigationPeople {
  people: { id: string; name: string; hasLeft: boolean }[];
}
/** POST /buddy/investigations, 201. */
export interface BuddyInvestigationCreated {
  id: string;
}

export interface BuddyInvestigationChatView {
  position: number;
  kind: "DIRECT" | "GROUP";
  /** As the asker named it. Of a group. */
  name: string | null;
  /** The two people of a direct chat, or the one person named with the group. Empty once one of a direct chat was erased. */
  people: BuddyPersonView[];
  /** null until the request was approved. Nothing says before that whether the chat exists. */
  result: BuddyInvestigationResult | null;
}
export interface BuddyInvestigationItem {
  id: string;
  title: string;
  askedBy: BuddyPersonView;
  at: string;
  /** Also right when the nightly work did not run: a request whose time to be decided is over is LAPSED. */
  state: BuddyInvestigationState;
  chats: BuddyInvestigationChatView[];
  /** The first and the last moment that is covered. */
  from: string;
  to: string;
  /** The first and the last day as they were asked for, YYYY-MM-DD. Show these: a moment is another day in a distant time zone. */
  fromDay: string;
  toDay: string;
  days: number;
  approvals: number;
  /** While it waits: when it lapses. */
  lapsesAt: string | null;
  /** Of an approved one, also when it was stopped or is over. */
  accessEndsAt: string | null;
  /** Access runs now. Only the asker can read, and only while this is true. */
  open: boolean;
  /**
   * Approved, and its time still runs, but nothing can be opened now: investigations are off for everybody (the switch or the plan), or this person's role can't use them.
   * It goes on when that is put right before `accessEndsAt`. So it has not ended.
   */
  paused: "OFF" | "ROLE" | null;
  /** This person asked. */
  mine: boolean;
  /** This person can approve or refuse it now. */
  mayDecide: boolean;
  /** Only for an approver who counts and has not decided: why they can't about this one, now or later, because one person could be behind them and the request. A sentence to be shown as it is, in place of the buttons. */
  cantDecide: string | null;
  /**
   * Set only for somebody who could decide, or read, but has to wait: somebody changed how people sign in, or how this person does. Until then `mayDecide`
   * and (for the asker) `open` are false. Say: "Somebody changed how people sign in. You can go on from ...".
   */
  waitsUntil: string | null;
}
/** Newest first. */
export interface BuddyInvestigationList {
  requests: BuddyInvestigationItem[];
  cursor: string | null;
}

export interface BuddyInvestigationApprovalView {
  by: BuddyPersonView;
  decision: "APPROVED" | "REFUSED";
  at: string;
  note: string | null;
  /** "Approver since ..., chosen by ...". As it was at the moment of the decision. */
  approverSince: string;
  chosenBy: BuddyPersonView | null;
}
export interface BuddyInvestigationLogEntry {
  /** 1, 2, 3 and so on, without a hole. */
  no: number;
  what: BuddyInvestigationEventKind;
  by: BuddyPersonView;
  at: string;
  /** Which chat, for OPENED_CHAT and OPENED_FILE. */
  position: number | null;
  /** How many messages were shown. 0: there were none. */
  messages: number | null;
  /** The numbers of the first and the last message that were shown, or of the message the file belongs to. Never a text or a name. */
  fromSeq: number | null;
  toSeq: number | null;
  /** Which file, for OPENED_FILE. */
  fileId: string | null;
  /** The entry is not as the app wrote it: it was changed in the database, or an entry before it. */
  changed?: true;
}
/** GET /buddy/investigations/:id/log. The newest first, at most 500. */
export interface BuddyInvestigationLogPage {
  log: BuddyInvestigationLogEntry[];
  /** For the next older page. null: that was the first entry of all. */
  before: number | null;
}
/** GET /buddy/investigations/:id. Never a message. */
export interface BuddyInvestigationView extends BuddyInvestigationItem {
  reason: string;
  /** Why `open` is false although the access is neither over nor stopped: whoever approved it is no longer separate from the asker. A sentence to show as it is. Null for everybody but the asker, and
   *  whenever there is another reason (`state`, `accessEndsAt`, `waitsUntil`, `logDamaged`). */
  closedBecause?: string | null;
  /** Send it back with a decision. */
  scopeHash: string;
  decisions: BuddyInvestigationApprovalView[];
  /** About the person who looks, while they have not decided and could (`mayDecide`, or `waitsUntil`): since when they are an approver, and who chose them. Else null. */
  youAsApprover: { approverSince: string; chosenBy: BuddyPersonView | null } | null;
  /** The newest first, at most 500. */
  log: BuddyInvestigationLogEntry[];
  /** There are older ones: `logBefore` leads to them. */
  logMore: boolean;
  logBefore: number | null;
  /** Numbers that are missing in the log: somebody removed entries in the database. Show it as a warning. */
  logMissing: number[];
  /** Any entry is missing or changed. It stays true for good, whatever is written after it. */
  logDamaged: boolean;
  endedAt: string | null;
  /** Who stopped or refused it. null when its time was over. */
  endedBy: BuddyPersonView | null;
  closing: string | null;
  mayStop: boolean;
  /** The asker can write the closing note. */
  mayClose: boolean;
}

export interface BuddyInvestigationMessage {
  seq: number;
  kind: "TEXT" | "SYSTEM";
  senderId: string | null;
  sentAt: string;
  /** Clean it again before showing it, as in a report. "" when it is only files. */
  html: string | null;
  system: BuddySystemNote | null;
  /** Only the newest text exists. */
  editedAt: string | null;
  /** The text is gone, on the server too. */
  deleted: boolean;
  /** The stored text could not be opened. */
  unreadable: boolean;
  files: BuddyFileView[];
  /** `outside`: "Outside the dates". */
  reply: { seq: number; outside: boolean; senderId: string | null; text: string | null } | null;
  /** The first message of the thread it is in. */
  threadSeq: number | null;
  reactions: { emoji: string; count: number }[];
}
/** POST .../chats/:position/messages. Oldest first within the page; the first page holds the newest messages. */
export interface BuddyInvestigationPage {
  position: number;
  kind: "DIRECT" | "GROUP";
  /** Of a group, as the asker named it. */
  name: string | null;
  messages: BuddyInvestigationMessage[];
  /** Everybody named in this page. */
  people: BuddyPersonView[];
  /** Who was in the chat at some time during the dates. */
  members: BuddyPersonView[];
  /** Send it for the next older page. null: that was the oldest. */
  before: number | null;
  accessEndsAt: string;
}

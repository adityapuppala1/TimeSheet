/**
 * WHAT: reporting a message in Buddy Chat, and the work of the reviewers (docs/superpowers/plans/2026-12-27-buddy-chat-search-reports.md;
 * server: services/buddy/reports/).
 *
 * WHO SEES WHAT
 *   the reporter          that they reported, and later that somebody looked at it. Never what was decided.
 *   the reported person   nothing. If the message is removed, they see a deleted message.
 *   a reviewer            (every super admin, and whoever is chosen as well in `reportReviewerIds`; all of them active, with an Employee account)
 *                         every report except those about their own messages and those they made: these do not exist
 *                         for them. The reporter's name only after asking for it with a reason, which is recorded.
 *   a super admin         with an External account: that reports wait and how many. Nothing else.
 *                         Every super admin learns when a report waits that no reviewer may decide, without details.
 *   everybody else        nothing
 *
 * A PRIVATE CHAT (buddy-private.ts, POST /buddy/private/reports) is the third kind, neither a group nor a direct chat. The reporter's own device sent the text, so there is `text` in place of
 * `html`, a `proof`, no `now`, and no REMOVE: the server can't.
 *
 * THE PAGE is /app/chat/safety (BUDDY_SAFETY_PAGE). Notices to reviewers lead there. It must open for a reviewer who can't use the chat itself, and
 * while Buddy Chat is switched off: ask GET /buddy/reports/waiting, which answers everybody.
 */
import { z } from "zod";
import type { BuddyFileView } from "./buddy-files.js";
import type { BuddyPersonView } from "./buddy-messages.js";
import type { BuddyReportProof } from "./buddy-private.js";

export const BUDDY_SAFETY_PAGE = "/app/chat/safety";
export const BUDDY_REPORT_LIMITS = { noteMax: 1000, whyMin: 5, whyMax: 500, decisionNoteMax: 2000, page: 50, perDay: 20, earlier: 5 } as const;

export const buddyReportReasons = ["RUDE", "HARASSMENT", "THREAT", "PRIVATE_INFORMATION", "SPAM", "OTHER"] as const;
export type BuddyReportReason = (typeof buddyReportReasons)[number];
export const BUDDY_REPORT_REASON_LABELS: Record<BuddyReportReason, string> = {
  RUDE: "Rude or offensive",
  HARASSMENT: "Harassment",
  THREAT: "Threat",
  PRIVATE_INFORMATION: "Shares private information",
  SPAM: "Spam",
  OTHER: "Something else"
};
export const buddyReportDecisions = ["REMOVE", "NOTHING_WRONG", "DEALT_WITH", "PASS_TO_HR"] as const;
/** DEALT_WITH: somebody looked, and what follows happens elsewhere. The note says where. */
export type BuddyReportDecision = (typeof buddyReportDecisions)[number];
/** The kinds of private case HR can have open. */
export const buddyReportHrKinds = ["POSH", "GRIEVANCE"] as const;
export type BuddyReportHrKind = (typeof buddyReportHrKinds)[number];

const line = (max: number) => z.string().trim().max(max, `Use ${max} characters or fewer.`);
/** POST /buddy/chats/:chatId/messages/:seq/report */
export const buddyReportSchema = z.strictObject({ reason: z.enum(buddyReportReasons, "Choose a reason."), note: line(BUDDY_REPORT_LIMITS.noteMax).optional() });
/** POST /buddy/reports/:id/reporter */
export const buddyReporterSchema = z.strictObject({ why: line(BUDDY_REPORT_LIMITS.whyMax).min(BUDDY_REPORT_LIMITS.whyMin, "Say in a few words why you need the name.") });
const needed = line(BUDDY_REPORT_LIMITS.decisionNoteMax).min(1, "Write a short note.");
/** POST /buddy/reports/:id/decision */
export const buddyDecisionSchema = z.discriminatedUnion("decision", [
  z.strictObject({ decision: z.literal("REMOVE"), note: needed }),
  z.strictObject({ decision: z.literal("NOTHING_WRONG"), note: line(BUDDY_REPORT_LIMITS.decisionNoteMax).optional() }),
  z.strictObject({ decision: z.literal("DEALT_WITH"), note: needed }),
  z.strictObject({ decision: z.literal("PASS_TO_HR"), note: needed, kind: z.enum(buddyReportHrKinds, "Choose what it is about.") })
]);
/** GET /buddy/reports */
export const buddyReportsQuery = z.object({ state: z.enum(["OPEN", "DECIDED"]).default("OPEN"), cursor: z.string().max(80).optional(), limit: z.coerce.number().int().min(10).max(BUDDY_REPORT_LIMITS.page).default(20) });
export type BuddyReportInput = z.input<typeof buddyReportSchema>;
export type BuddyReporterInput = z.input<typeof buddyReporterSchema>;
export type BuddyDecisionInput = z.input<typeof buddyDecisionSchema>;

/** The answer of reporting (201, or 200 when the person's report of this message is still open), and each entry of GET /buddy/reports/mine. */
export interface BuddyMyReport {
  chatId: number;
  seq: number;
  reason: BuddyReportReason;
  at: string;
  /** When a decision was made. Say "We looked at your report", never what was decided. */
  lookedAt: string | null;
}
/** The newest 50. */
export interface BuddyMyReports {
  reports: BuddyMyReport[];
}

/** GET /buddy/reports/waiting: everybody may ask. */
export interface BuddyReportsWaiting {
  /** Show the page "Buddy Chat safety" with its list. */
  mayReview: boolean;
  /** Of a reviewer: the open reports they can decide. Of a super admin with an External account, who is no reviewer: all open ones. null for everybody else. */
  waiting: number | null;
  /** Super admins only: a report waits that no reviewer can decide. Say "Add another reviewer in the settings", and not why. */
  needsReviewer: boolean;
}

export interface BuddyReportItem {
  id: string;
  at: string;
  reason: BuddyReportReason;
  /** null while it is open. */
  decision: BuddyReportDecision | null;
  decidedAt: string | null;
  chatKind: "DIRECT" | "GROUP" | "PRIVATE";
}
/** The open ones oldest first, the decided ones newest first. */
export interface BuddyReportList {
  reports: BuddyReportItem[];
  cursor: string | null;
}

/** One copied message, as it was when it was reported. */
export interface BuddyReportCopy {
  /** Of a private chat only the place in this report: the server doesn't tell its numbers. */
  seq: number;
  /** "AUTHOR": the person whose message was reported (`author` in the report). Others are not named: 1 is always the same person within one report. */
  from: "AUTHOR" | number;
  /** Of a private message that is not proven, only what the reporter's device said: show that with it. */
  sentAt: string;
  editedAt: string | null;
  /** From the same small allow-list as any message: clean it again before showing it. null: it can't be shown any more. */
  html: string | null;
  /** Only of a private chat, in place of `html`, which is null there: exactly what was sent, to be shown as text and never as HTML. null: it can't be shown any more. */
  text?: string | null;
  /** Of `text`, each by itself: an earlier message can be proven while the reported one is not. */
  proof?: BuddyReportProof;
  /** Only of the reported message, when it had files. The addresses: GET /buddy/reports/:id/files/:place/content and /preview, with `id` of the file as :place. */
  files?: BuddyFileView[];
}
export interface BuddyReportEvent {
  what: "OPENED" | "NAME_ASKED" | "DECIDED";
  at: string;
  by: BuddyPersonView;
  /** Why the name was asked for, or the note of the decision. */
  note: string | null;
}
/** GET /buddy/reports/:id, and the answer of a decision. Every GET is recorded with person and time: say so on the page. */
export interface BuddyReportView extends BuddyReportItem {
  note: string | null;
  /** Whose message it is. */
  author: BuddyPersonView;
  /** Of the reported message, in a private chat. "Proven: this is what Asha's device sent." or "The reporter sent this text, and it can't be checked." "The server has no trace of such a message." null:
   *  not a private chat. */
  proof: BuddyReportProof | null;
  /** Of a group. In a direct chat the reporter is the other person: say so next to "Ask for the name". */
  chatName: string | null;
  message: BuddyReportCopy;
  /** Up to five messages before it, oldest first, from the same conversation or thread. */
  earlier: BuddyReportCopy[];
  /** The text as it stood when the message was removed, when it had been edited since the report. */
  asRemoved: BuddyReportCopy | null;
  /** The message now. null: a private one, which the server can't look at. */
  now: "THERE" | "EDITED" | "GONE" | null;
  /** Which kinds of private case can be opened with "Pass to HR". Empty: don't show the button. */
  hrKinds: BuddyReportHrKind[];
  /** Newest first, at most 100. */
  events: BuddyReportEvent[];
}
/** The answer of POST /buddy/reports/:id/reporter. Only here is the name given; ask again (with a reason) to see it again. null: the person was erased. */
export interface BuddyReporterName {
  reporter: BuddyPersonView | null;
}

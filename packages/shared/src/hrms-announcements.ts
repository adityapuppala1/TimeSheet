/**
 * WHAT: news from HR (part F item 4 of docs/superpowers/plans/2026-12-26-hrms-access-and-gaps.md), served under /api/hr/announcements.
 * HR and HR Admin write; everybody in the audience reads. A published one stays as it is until HR changes or withdraws it.
 */
import { z } from "zod";
import { hrAudienceSchema, hrMoment, hrPlainText, hrSeenVersion, hrWholeNumber, type HrAudienceView } from "./hrms-audience.js";
import { hrStrictObject } from "./hrms-documents.js";
import { hrMediaListSchema, hrTagQuery, type HrRichText, type HrRichTextEdit } from "./hrms-media.js";

export const HR_ANNOUNCEMENT_TITLE_MAX = 150;
export const HR_ANNOUNCEMENT_BODY_MAX = 10_000;

export const hrAnnouncementInputSchema = hrStrictObject({
  title: hrPlainText("Write a title.", HR_ANNOUNCEMENT_TITLE_MAX),
  body: hrPlainText("Write the text.", HR_ANNOUNCEMENT_BODY_MAX),
  /** Left out: it stays as it is. */
  media: hrMediaListSchema.optional(),
  audience: hrAudienceSchema,
  needsConfirm: z.boolean(),
  sendEmail: z.boolean(),
  /** null: at once when it is published. */
  publishAt: hrMoment.nullable(),
  /** null: it stays until it is withdrawn. */
  expiresAt: hrMoment.nullable()
}).refine((a) => a.expiresAt === null || a.publishAt === null || a.expiresAt > a.publishAt, { path: ["expiresAt"], message: "It must end after it starts." });
export type HrAnnouncementInput = z.infer<typeof hrAnnouncementInputSchema>;
export const hrAnnouncementSaveSchema = hrStrictObject({
  version: hrSeenVersion,
  announcement: hrAnnouncementInputSchema,
  /** A published one that people confirmed: ask them again, because the text changed. */
  askAgain: z.boolean()
});

export const hrAnnouncementStates = ["DRAFT", "SCHEDULED", "LIVE", "ENDED", "WITHDRAWN"] as const;
export type HrAnnouncementState = (typeof hrAnnouncementStates)[number];
export const HR_ANNOUNCEMENT_STATE_LABELS: Record<HrAnnouncementState, string> = { DRAFT: "Draft", SCHEDULED: "Scheduled", LIVE: "Published", ENDED: "Ended", WITHDRAWN: "Withdrawn" };

/** Pure. `status` is what is stored; whether it has started or ended follows from the clock. */
export function hrAnnouncementStateOf(a: { status: string; publishAt: Date | null; expiresAt: Date | null }, now: Date): HrAnnouncementState {
  if (a.status === "WITHDRAWN") return "WITHDRAWN";
  if (a.status !== "PUBLISHED" || a.publishAt === null) return "DRAFT";
  if (a.expiresAt !== null && a.expiresAt <= now) return "ENDED";
  return a.publishAt > now ? "SCHEDULED" : "LIVE";
}

/** What HR sees. The counts are over the people it is for today. */
export interface HrAnnouncementRow {
  id: string;
  version: number;
  title: string;
  state: HrAnnouncementState;
  audience: HrAudienceView;
  needsConfirm: boolean;
  publishAt: string | null;
  expiresAt: string | null;
  /** null for a draft: nobody can have read it. */
  counts: { people: number; read: number; confirmed: number } | null;
  tags: string[];
}
export interface HrAnnouncementView extends HrAnnouncementRow, HrRichTextEdit {
  body: string;
  sendEmail: boolean;
  author: string;
  can: { edit: boolean; publish: boolean; withdraw: boolean; remove: boolean; remind: boolean };
}
export interface HrAnnouncementList {
  items: HrAnnouncementRow[];
  total: number;
  page: number;
  pageSize: number;
  aiHelp: boolean;
  can: { write: boolean };
}
export const hrAnnouncementPeopleFilters = ["ALL", "NOT_READ", "NOT_CONFIRMED"] as const;
export type HrAnnouncementPeopleFilter = (typeof hrAnnouncementPeopleFilters)[number];
/** Who has and hasn't read it: HR only. */
export interface HrAnnouncementPeople {
  total: number;
  page: number;
  pageSize: number;
  items: { id: string; name: string; avatarUrl: string | null; department: string | null; readAt: string | null; confirmedAt: string | null }[];
}
export const hrAnnouncementPeopleQuerySchema = hrStrictObject({
  show: z.enum(hrAnnouncementPeopleFilters).optional(),
  page: z.string().regex(/^[1-9]\d{0,3}$/).optional()
});

/** What a reader sees. */
export interface HrMyAnnouncement extends HrRichText {
  id: string;
  title: string;
  body: string;
  publishedAt: string;
  expiresAt: string | null;
  needsConfirm: boolean;
  /** Which text this is: sent back when it is confirmed, so nobody confirms a text they did not see. */
  round: number;
  read: boolean;
  /** null: not confirmed, or HR changed the text and asks again. */
  confirmedAt: string | null;
  /** They confirmed an earlier text. */
  changedSince: boolean;
}
export interface HrMyAnnouncements {
  /** With a hashtag asked for: only those. The two numbers are always over all. */
  items: HrMyAnnouncement[];
  unread: number;
  toConfirm: number;
}

export const hrAnnouncementConfirmSchema = hrStrictObject({ round: hrSeenVersion });
export const hrAnnouncementListQuerySchema = hrStrictObject({ page: z.string().regex(/^[1-9]\d{0,3}$/).optional(), tag: hrTagQuery });

/* ---------- Settings ---------- */

export const hrAnnouncementSettingsSchema = hrStrictObject({
  version: hrSeenVersion,
  /** Days without a confirmation before a reminder, and between two. */
  remindAfterDays: hrWholeNumber(1, 30),
  /** 0: no reminders. */
  remindTimes: hrWholeNumber(0, 10),
  /** What a new announcement starts with. */
  emailByDefault: z.boolean()
});
export type HrAnnouncementSettings = z.infer<typeof hrAnnouncementSettingsSchema>;
export const HR_DEFAULT_ANNOUNCEMENT_SETTINGS: HrAnnouncementSettings = { version: 0, remindAfterDays: 3, remindTimes: 3, emailByDefault: true };

/* ---------- AI wording ---------- */

export const hrAnnouncementTones = ["CLEARER", "SHORTER", "FRIENDLIER"] as const;
export type HrAnnouncementTone = (typeof hrAnnouncementTones)[number];
export const HR_ANNOUNCEMENT_TONE_LABELS: Record<HrAnnouncementTone, string> = { CLEARER: "Make it clearer", SHORTER: "Make it shorter", FRIENDLIER: "Make it friendlier" };
export const hrAnnouncementWordingSchema = hrStrictObject({ body: hrPlainText("Write the text first.", HR_ANNOUNCEMENT_BODY_MAX), tone: z.enum(hrAnnouncementTones) });
export interface HrAnnouncementWording {
  text: string;
}
export const HR_ANNOUNCEMENT_AI_NOTE = "Written by AI from your own text. Read it before you use it. Nothing is published until you do it.";

/**
 * WHAT: the training register (part F item 6 of docs/superpowers/plans/2026-12-26-hrms-access-and-gaps.md), served under
 * /api/hr/training: courses, sessions with seats, who has to take what and until when, certificates and their end.
 * It holds no learning content: a course is a title, a link and dates.
 */
import { z } from "zod";
import { hrDay, hrMoment, hrOptionalPlainText, hrPlainText, hrSeenVersion, hrWholeNumber, type HrAudienceChoice } from "./hrms-audience.js";
import { hrStrictObject } from "./hrms-documents.js";
import type { HrOrgPerson } from "./hrms-organisation.js";

const id = z.string().min(1).max(191);

/* ---------- Courses and sessions ---------- */

const link = z
  .string("Paste a web address.")
  .trim()
  .max(500, "Use 500 characters or fewer.")
  .refine((text) => text === "" || /^https?:\/\/[^\s]+$/i.test(text), "Paste a full web address that starts with https://.");
export const hrTrainingCourseSchema = hrStrictObject({
  title: hrPlainText("Name the course.", 150),
  summary: hrOptionalPlainText(2000),
  provider: hrOptionalPlainText(120),
  link,
  needsCertificate: z.boolean(),
  /** Months the training stays valid. null: for good. */
  validMonths: hrWholeNumber(1, 120).nullable(),
  /** A person may mark it done. Off: HR does. */
  selfComplete: z.boolean()
});
export type HrTrainingCourseInput = z.infer<typeof hrTrainingCourseSchema>;
export const hrTrainingCourseSaveSchema = hrStrictObject({ version: hrSeenVersion, course: hrTrainingCourseSchema });
export const hrTrainingArchiveSchema = hrStrictObject({ version: hrSeenVersion, archived: z.boolean() });

export const hrTrainingSessionSchema = hrStrictObject({
  startsAt: hrMoment,
  endsAt: hrMoment,
  place: hrOptionalPlainText(200),
  /** null: no limit. */
  seats: hrWholeNumber(1, 1000).nullable()
}).refine((s) => s.endsAt > s.startsAt, { path: ["endsAt"], message: "It must end after it starts." });
export type HrTrainingSessionInput = z.infer<typeof hrTrainingSessionSchema>;

export interface HrTrainingSessionView {
  id: string;
  startsAt: string;
  endsAt: string;
  place: string;
  seats: number | null;
  taken: number;
  cancelled: boolean;
}

/* ---------- Giving a course ---------- */

export const hrTrainingTargetKinds = ["PERSON", "DEPARTMENT", "DESIGNATION"] as const;
export type HrTrainingTargetKind = (typeof hrTrainingTargetKinds)[number];
export const HR_TRAINING_TARGET_LABELS: Record<HrTrainingTargetKind, string> = { PERSON: "People", DEPARTMENT: "Department", DESIGNATION: "Job title" };
export const HR_TRAINING_ASSIGN_MAX = 200;
export const hrTrainingAssignSchema = z.discriminatedUnion("kind", [
  hrStrictObject({ kind: z.literal("PERSON"), ids: z.array(id).min(1, "Choose at least one person.").max(HR_TRAINING_ASSIGN_MAX, `Choose ${HR_TRAINING_ASSIGN_MAX} people or fewer.`), dueOn: hrDay.nullable() }),
  /** Newcomers get it too, `dueDays` after the day they get it. */
  hrStrictObject({ kind: z.enum(["DEPARTMENT", "DESIGNATION"]), ids: z.array(id).length(1, "Choose one."), dueDays: hrWholeNumber(1, 365) })
]);
export type HrTrainingAssign = z.infer<typeof hrTrainingAssignSchema>;
export interface HrTrainingRuleView {
  id: string;
  kind: Exclude<HrTrainingTargetKind, "PERSON">;
  name: string;
  dueDays: number;
}
export interface HrTrainingAssigned {
  added: number;
  /** They have it already. */
  skipped: number;
}

/* ---------- One person's course ---------- */

export const hrTrainingStatuses = ["ASSIGNED", "CHECK", "DONE", "CANCELLED"] as const;
export type HrTrainingStatus = (typeof hrTrainingStatuses)[number];
/** What people read: the status with the clock. */
export const hrTrainingStates = ["TO_DO", "OVERDUE", "CHECK", "DONE", "EXPIRING", "EXPIRED", "CANCELLED"] as const;
export type HrTrainingState = (typeof hrTrainingStates)[number];
export const HR_TRAINING_STATE_LABELS: Record<HrTrainingState, string> = {
  TO_DO: "To do",
  OVERDUE: "Overdue",
  CHECK: "Certificate to check",
  DONE: "Done",
  EXPIRING: "Ends soon",
  EXPIRED: "Ended",
  CANCELLED: "Taken back"
};
/** Pure. Days are "YYYY-MM-DD"; `soon` is the last day that counts as soon. */
export function hrTrainingStateOf(r: { status: string; dueOn: string | null; expiresOn: string | null }, today: string, soon: string): HrTrainingState {
  if (r.status === "CANCELLED") return "CANCELLED";
  if (r.status === "CHECK") return "CHECK";
  if (r.status !== "DONE") return r.dueOn !== null && r.dueOn < today ? "OVERDUE" : "TO_DO";
  if (r.expiresOn === null || r.expiresOn > soon) return "DONE";
  return r.expiresOn < today ? "EXPIRED" : "EXPIRING";
}
/** Pure: the day `months` later, the last day of a shorter month when there is no such day. */
export function hrTrainingAddMonths(day: string, months: number): string {
  const [y = 1970, m = 1, d = 1] = day.split("-").map(Number);
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10);
}

export interface HrTrainingCertificateView {
  id: string;
  name: string;
  mime: string;
  sizeBytes: number;
}
export interface HrTrainingGoalRef {
  entryId: string;
  goalId: string;
  title: string;
}
export interface HrTrainingRecordView {
  id: string;
  version: number;
  person: HrOrgPerson;
  department: string | null;
  course: { id: string; title: string; summary: string; provider: string; link: string; needsCertificate: boolean };
  state: HrTrainingState;
  dueOn: string | null;
  completedOn: string | null;
  expiresOn: string | null;
  returnNote: string;
  session: HrTrainingSessionView | null;
  certificate: HrTrainingCertificateView | null;
  goal: HrTrainingGoalRef | null;
  /** The course is learned here (hrms-learning.ts): the person finishes it by its lessons, not with a button. */
  hasLessons?: true;
  can: { finish: boolean; upload: boolean; check: boolean; takeBack: boolean; linkGoal: boolean; chooseSession: boolean };
}
/** The person's own list, with the sessions they can still join. */
export interface HrMyTraining {
  items: (HrTrainingRecordView & { sessions: HrTrainingSessionView[] })[];
  /** Their own goals, to link one. */
  goals: HrTrainingGoalRef[];
}
/** "Training in this period" on a performance entry: done in it, due in it, or linked to one of its goals. */
export interface HrEntryTraining {
  items: HrTrainingRecordView[];
}
export interface HrTeamTraining {
  items: HrTrainingRecordView[];
  counts: { people: number; open: number; overdue: number; expiring: number };
}

export const hrTrainingFinishSchema = hrStrictObject({ version: hrSeenVersion, completedOn: hrDay });
export const hrTrainingCertificateSchema = hrStrictObject({
  version: hrSeenVersion,
  completedOn: hrDay,
  /** null: worked out from the course. */
  expiresOn: hrDay.nullable()
}).refine((c) => c.expiresOn === null || c.expiresOn > c.completedOn, { path: ["expiresOn"], message: "It must end after the day it was given." });
export const hrTrainingCheckSchema = z.discriminatedUnion("decision", [
  hrStrictObject({ decision: z.literal("ACCEPT"), version: hrSeenVersion }),
  hrStrictObject({ decision: z.literal("SEND_BACK"), version: hrSeenVersion, note: hrPlainText("Say what is wrong with it.", 500) })
]);
export type HrTrainingCheck = z.infer<typeof hrTrainingCheckSchema>;
export const hrTrainingSessionChoiceSchema = hrStrictObject({ version: hrSeenVersion, sessionId: id.nullable() });
export const hrTrainingGoalSchema = hrStrictObject({ version: hrSeenVersion, goal: hrStrictObject({ entryId: id, goalId: z.string().min(1).max(40) }).nullable() });

/* ---------- The register ---------- */

export interface HrTrainingCourseRow extends HrTrainingCourseInput {
  id: string;
  version: number;
  archived: boolean;
  counts: { open: number; overdue: number; done: number; toCheck: number };
}
export interface HrTrainingCourseView extends HrTrainingCourseRow {
  sessions: HrTrainingSessionView[];
  rules: HrTrainingRuleView[];
}
export interface HrTrainingRegister {
  courses: HrTrainingCourseRow[];
  can: { write: boolean };
}
export interface HrTrainingOptions {
  departments: HrAudienceChoice[];
  designations: HrAudienceChoice[];
}
export const HR_TRAINING_PAGE_SIZE = 50;
export const hrTrainingRecordsQuerySchema = hrStrictObject({
  courseId: id.optional(),
  state: z.enum(hrTrainingStates).optional(),
  departmentId: id.optional(),
  q: z.string().trim().max(100).optional(),
  page: z.string().regex(/^[1-9]\d{0,3}$/).optional()
});
export type HrTrainingRecordsQuery = z.infer<typeof hrTrainingRecordsQuerySchema>;
export interface HrTrainingRecords {
  items: HrTrainingRecordView[];
  total: number;
  page: number;
  pageSize: number;
}

/* ---------- Settings ---------- */

export const hrTrainingSettingsSchema = hrStrictObject({
  version: hrSeenVersion,
  /** Days before the due date a reminder goes out. A second one goes out once the day has passed. */
  dueRemindDays: hrWholeNumber(1, 60),
  /** Days before a certificate ends the person is told, and gets the course again. */
  expiryRemindDays: hrWholeNumber(7, 180),
  /** Also tell the manager when somebody is late. */
  tellManagers: z.boolean()
});
export type HrTrainingSettings = z.infer<typeof hrTrainingSettingsSchema>;
export const HR_DEFAULT_TRAINING_SETTINGS: HrTrainingSettings = { version: 0, dueRemindDays: 7, expiryRemindDays: 30, tellManagers: true };

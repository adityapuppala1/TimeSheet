/** Interviews as the API shows them (programme phase 4 D7, D8, D10). A name goes through hr-hiring/shown-person.ts and redact.ts. */
import {
  hrInterviewStateOf,
  type HrFeedbackState,
  type HrInterviewMode,
  type HrInterviewStatus,
  type HrInterviewView,
  type HrNoShowParty
} from "@timesheet/shared";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import type { HrViewer } from "../hr-approval-requests/views.js";
import { hrJobAccessOf } from "../hr-hiring/access.js";
import { hrStringsOf } from "../hr-hiring/application-views.js";
import { hideHrContact } from "../hr-hiring/redact.js";
import { hrShownPeople } from "../hr-hiring/shown-person.js";
import { hrOrgPersonOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";
import { hrSeatKey, latestHrScorecards, type HrInterviewRecord, type HrScorecardRecord } from "./access.js";

export function hrFeedbackStateOf(card: Pick<HrScorecardRecord, "submittedAt" | "version"> | undefined, interview: Pick<HrInterviewRecord, "endsAt" | "feedbackDueAt">, now: Date): HrFeedbackState {
  if (card?.submittedAt) return "SUBMITTED";
  if (card && card.version > 1) return "REOPENED";
  if (now < interview.endsAt) return "WAITING";
  return now < interview.feedbackDueAt ? "DUE" : "OVERDUE";
}

interface CanFacts {
  work: boolean;
  moduleOn: boolean;
  running: boolean;
  submitted: number;
  missing: boolean;
  mine: HrFeedbackState | null;
}

/** Cancelling, a no show and giving feedback stay possible while the module is off (D1). */
function canOf(i: HrInterviewRecord, f: CanFacts, now: Date): HrInterviewView["can"] {
  const scheduled = i.status === "SCHEDULED";
  const untouched = f.submitted === 0;
  return {
    edit: f.work && f.moduleOn && f.running && i.status !== "CANCELLED" && untouched,
    cancel: f.work && scheduled && untouched,
    noShow: f.work && scheduled && untouched && i.startsAt <= now,
    remind: f.work && f.moduleOn && scheduled && i.endsAt <= now && f.missing,
    giveFeedback: scheduled && i.startsAt <= now && f.mine !== null && f.mine !== "SUBMITTED"
  };
}

/** In the order of `rows`. The caller has checked that the viewer may see each of them. */
export async function hrInterviewViews(viewer: HrViewer, rows: readonly HrInterviewRecord[], now: Date = new Date()): Promise<HrInterviewView[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const [seats, cards, jobs, applications, moduleOn] = await Promise.all([
    prisma.hrInterviewer.findMany({ where: { interviewId: { in: ids } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
    latestHrScorecards(prisma, ids),
    prisma.hrJob.findMany({ where: { id: { in: rows.map((r) => r.jobId) } }, select: { id: true, code: true, title: true, status: true, recruiterId: true, hiringManagerId: true } }),
    prisma.hrApplication.findMany({ where: { id: { in: rows.map((r) => r.applicationId) } }, select: { id: true, candidateId: true, status: true } }),
    isHrmsModuleOn("hiring")
  ]);
  const [names, people] = await Promise.all([hrShownPeople(viewer, applications), loadHrOrgPeople(prisma, seats.map((s) => s.userId))]);
  return rows.map((r) => {
    const job = jobs.find((j) => j.id === r.jobId);
    const access = job ? hrJobAccessOf(viewer, job) : { contact: false, work: false };
    const name = names.get(r.applicationId)?.name ?? "";
    const own = seats
      .filter((s) => s.interviewId === r.id)
      .map((s) => {
        const card = cards.get(hrSeatKey(r.id, s.userId));
        return { person: hrOrgPersonOf(people, s.userId)!, feedback: hrFeedbackStateOf(card, r, now), submittedAt: card?.submittedAt?.toISOString() ?? null };
      });
    const facts: CanFacts = {
      work: access.work,
      moduleOn,
      running: applications.find((a) => a.id === r.applicationId)?.status === "ACTIVE" && job?.status !== "CLOSED",
      // A reopened one counts: it was submitted.
      submitted: own.filter((o) => o.feedback === "SUBMITTED" || o.feedback === "REOPENED").length,
      missing: own.some((o) => o.feedback !== "SUBMITTED"),
      mine: own.find((o) => o.person.id === viewer.id)?.feedback ?? null
    };
    return {
      id: r.id,
      seen: r.version,
      applicationId: r.applicationId,
      candidateName: access.contact ? name : hideHrContact(name),
      job: { id: r.jobId, code: job?.code ?? "", title: job?.title ?? "" },
      round: { id: r.roundId, name: r.roundName },
      skills: hrStringsOf(r.skills),
      state: hrInterviewStateOf(r.status as HrInterviewStatus, r.endsAt, now),
      startsAt: r.startsAt.toISOString(),
      endsAt: r.endsAt.toISOString(),
      timeZone: r.timeZone,
      mode: r.mode as HrInterviewMode,
      link: r.link ?? "",
      place: r.place ?? "",
      note: r.note ?? "",
      interviewers: own,
      feedbackDueAt: r.feedbackDueAt.toISOString(),
      noShow: r.noShow as HrNoShowParty | null,
      candidateTold: r.candidateTold,
      can: canOf(r, facts, now)
    };
  });
}

export async function hrInterviewView(viewer: HrViewer, id: string): Promise<HrInterviewView> {
  const [view] = await hrInterviewViews(viewer, [await prisma.hrInterview.findUniqueOrThrow({ where: { id } })]);
  return view;
}

/** Interviews of applications that were not erased. */
export async function notErasedHrInterviews(where: Prisma.HrInterviewWhereInput): Promise<Prisma.HrInterviewWhereInput> {
  const rows = await prisma.hrInterview.findMany({ where, select: { applicationId: true }, distinct: ["applicationId"] });
  const erased = await prisma.hrApplication.findMany({ where: { id: { in: rows.map((r) => r.applicationId) }, erasedAt: { not: null } }, select: { id: true } });
  return erased.length === 0 ? where : { AND: [where, { applicationId: { notIn: erased.map((e) => e.id) } }] };
}

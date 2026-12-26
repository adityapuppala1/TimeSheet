/** Interviews and offers on the hiring dashboard (programme phase 4), for the jobs the rest of it is about. */
import type { HrInterviewOfferNumbers } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import type { HrViewer } from "../hr-approval-requests/views.js";
import { HR_DAY_MS } from "../hr-hiring/job-shared.js";
import { hrShownPeople } from "../hr-hiring/shown-person.js";
import { wantedHrFeedback } from "../hr-interviews/access.js";
import { dayAround } from "../hr-interviews/clock.js";
import { notErasedHrInterviews } from "../hr-interviews/interview-views.js";
import { hrOffersExpiringSoon } from "./views.js";

const WINDOW_DAYS = 90;

/** `jobs`: those jobs, or {} for every one. */
export async function hrInterviewOfferNumbers(viewer: HrViewer, jobs: { jobId?: { in: string[] } }, timeZone: string, now: Date): Promise<HrInterviewOfferNumbers> {
  const { from, to } = dayAround(now, timeZone);
  const since = new Date(now.getTime() - WINDOW_DAYS * HR_DAY_MS);
  const [today, overdue, offersWaiting, offersExpiringSoon, offersAccepted, declined, expired] = await Promise.all([
    prisma.hrInterview.findMany({ where: await notErasedHrInterviews({ AND: [jobs, { status: "SCHEDULED", startsAt: { gte: from, lt: to } }] }), orderBy: [{ startsAt: "asc" }, { id: "asc" }] }),
    wantedHrFeedback(prisma, { feedbackDueAt: { lte: now } }, jobs),
    prisma.hrOffer.count({ where: { AND: [jobs, { status: "SENT" }] } }),
    prisma.hrOffer.count({ where: { AND: [jobs, hrOffersExpiringSoon()] } }),
    prisma.hrOffer.count({ where: { AND: [jobs, { status: "ACCEPTED", answeredAt: { gte: since } }] } }),
    prisma.hrOffer.count({ where: { AND: [jobs, { status: "DECLINED", answeredAt: { gte: since } }] } }),
    prisma.hrOffer.count({ where: { AND: [jobs, { status: "EXPIRED", expiresOn: { gte: since } }] } })
  ]);
  const applications = await prisma.hrApplication.findMany({ where: { id: { in: today.map((i) => i.applicationId) } }, select: { id: true, candidateId: true } });
  const [people, titles] = await Promise.all([hrShownPeople(viewer, applications), prisma.hrJob.findMany({ where: { id: { in: today.map((i) => i.jobId) } }, select: { id: true, code: true, title: true } })]);
  return {
    today: today.map((i) => {
      const job = titles.find((j) => j.id === i.jobId);
      return {
        interviewId: i.id,
        applicationId: i.applicationId,
        candidateName: people.get(i.applicationId)?.name ?? "",
        job: job ? `${job.code} ${job.title}` : "",
        round: i.roundName,
        startsAt: i.startsAt.toISOString(),
        timeZone: i.timeZone
      };
    }),
    feedbackOverdue: overdue.length,
    offersWaiting,
    offersExpiringSoon,
    offersClosed: offersAccepted + declined + expired,
    offersAccepted
  };
}

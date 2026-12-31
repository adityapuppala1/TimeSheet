/**
 * Who hears about an interview (programme phase 4 D7, D12), after the commit. The candidate: an email with a calendar file, with the
 * interviewers' names, never their addresses. The interviewers: in-app and an email with their own calendar file, with the job and the
 * round, never the candidate's name. Logs carry ids and codes only.
 */
import { HR_INTERVIEW_MODE_LABELS, type HrInterviewMode } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { hrCompanyName } from "../hr-hiring/company.js";
import { emailHrCandidate } from "../hr-hiring/notices.js";
import { hrShownPerson } from "../hr-hiring/shown-person.js";
import type { HrViewer } from "../hr-approval-requests/views.js";
import { HR_ORG_PERSON_WHERE } from "../hr-organisation/org-shared.js";
import { templates, workspaceMailAddress } from "../mail.service.js";
import { dispatchInAppToMany, dispatchNotification, dispatchTransactional } from "../notify.service.js";
import type { HrInterviewRecord } from "./access.js";
import { whenText } from "./clock.js";
import { buildHrInvitation } from "./invitation.js";

const LOG = "[hr-interviews]";
type JobFacts = { id: string; code: string; title: string; recruiterId: string };
type Change = "SET" | "MOVED" | "OFF";

/** The time as a past or cancelled interview had it may differ from the row: the caller passes what was told. */
const whenOf = (i: Pick<HrInterviewRecord, "startsAt" | "endsAt" | "timeZone">) => whenText(i.startsAt, i.endsAt, i.timeZone);

function detailsOf(i: HrInterviewRecord, names: readonly string[]): string {
  const rows = [
    `When: ${whenOf(i)}`,
    `How: ${HR_INTERVIEW_MODE_LABELS[i.mode as HrInterviewMode]}`,
    i.link ? `Link: ${i.link}` : "",
    i.place ? `Place: ${i.place}` : "",
    names.length > 0 ? `With: ${names.join(", ")}` : "",
    i.note ? `\n${i.note}` : ""
  ];
  return rows.filter((r) => r !== "").join("\n");
}

const activePeople = (ids: readonly string[]) => prisma.user.findMany({ where: { id: { in: [...ids] }, ...HR_ORG_PERSON_WHERE }, orderBy: { name: "asc" }, select: { id: true, name: true, email: true } });
const organiserOf = async () => {
  const [name, email] = await Promise.all([hrCompanyName(), workspaceMailAddress().catch(() => null)]);
  return { name, email };
};

/** Whether the email left. Never throws. `sharedName`: who the caller is shown (shown-person.ts). */
export async function tellHrCandidateOfInterview(actor: HrViewer, i: HrInterviewRecord, job: JobFacts, candidateId: string, change: Change): Promise<boolean> {
  try {
    const seats = await prisma.hrInterviewer.findMany({ where: { interviewId: i.id }, select: { userId: true } });
    const [people, organiser, person] = await Promise.all([activePeople(seats.map((s) => s.userId)), organiserOf(), hrShownPerson(actor, { id: i.applicationId, candidateId })]);
    const details = detailsOf(i, people.map((p) => p.name));
    const key = { SET: "hr.candidate_interview", MOVED: "hr.candidate_interview_changed", OFF: "hr.candidate_interview_cancelled" } as const;
    return await emailHrCandidate(candidateId, key[change], { jobTitle: job.title, when: whenOf(i), details }, person.name, {
      make: (to) => [
        buildHrInvitation({
          interviewId: i.id,
          method: change === "OFF" ? "CANCEL" : "REQUEST",
          sequence: i.sequence,
          startsAt: i.startsAt,
          endsAt: i.endsAt,
          summary: `Interview: ${job.title}, ${organiser.name}`,
          description: change === "OFF" ? "" : details,
          location: i.link || i.place || "",
          organiser,
          attendee: to
        })
      ]
    });
  } catch (error) {
    console.error(`${LOG} the invitation of interview ${i.id} was not sent: ${errorCodeOf(error)}`);
    return false;
  }
}

const TITLES: Record<Change, (job: JobFacts) => string> = {
  SET: (job) => `You are an interviewer for ${job.code}`,
  MOVED: (job) => `Your interview for ${job.code} has changed`,
  OFF: (job) => `Your interview for ${job.code} is cancelled`
};

function interviewerMessage(i: HrInterviewRecord, job: JobFacts, change: Change): string {
  if (change === "OFF") return `The interview for ${job.title}, round ${i.roundName}, on ${whenOf(i)} will not take place, or you are no longer one of its interviewers.`;
  const where = i.link || i.place;
  const at = where ? ` Where: ${where}.` : "";
  const note = i.note ? ` Note: ${i.note}` : "";
  return `You are an interviewer for ${job.title}, round ${i.roundName}. When: ${whenOf(i)}.${at}${note} Open TimeSphere to see the candidate and to give your feedback.`;
}

/** The interviewers, each with a calendar file of their own. Never throws. */
export async function tellHrInterviewers(i: HrInterviewRecord, job: JobFacts, userIds: readonly string[], change: Change): Promise<void> {
  if (userIds.length === 0) return;
  try {
    const [people, organiser] = await Promise.all([activePeople(userIds), organiserOf()]);
    const subject = TITLES[change](job);
    const message = interviewerMessage(i, job, change);
    const path = change === "OFF" ? "/app/my-interviews" : `/app/my-interviews/${i.id}`;
    await dispatchInAppToMany({ userIds: people.map((p) => p.id), category: "hr.interview", title: subject, body: `${job.title}, round ${i.roundName}, ${whenOf(i)}`, link: path });
    for (const p of people) {
      const invitation = buildHrInvitation({
        interviewId: i.id,
        method: change === "OFF" ? "CANCEL" : "REQUEST",
        sequence: i.sequence,
        startsAt: i.startsAt,
        endsAt: i.endsAt,
        summary: `Interview: ${job.code} ${job.title}, ${i.roundName}`,
        description: change === "OFF" ? "" : message,
        location: i.link || i.place || "",
        organiser,
        attendee: p
      });
      await dispatchTransactional({
        to: p.email,
        templateKey: "hr.interview",
        vars: { name: p.name.split(" ")[0], subject, message },
        fallback: { subject, html: templates.hrNotice({ name: p.name, subject, message, path }) },
        skipBcc: true,
        attachments: [invitation]
      });
    }
  } catch (error) {
    console.error(`${LOG} the interviewers of interview ${i.id} were not all told: ${errorCodeOf(error)}`);
  }
}

export type FeedbackAsk = "DUE" | "ASKED" | "REOPENED";

/** Asks one interviewer for their feedback: in-app and by email. Never throws. */
export async function askForHrFeedback(i: Pick<HrInterviewRecord, "id" | "roundName">, job: JobFacts, userId: string, why: FeedbackAsk): Promise<void> {
  const what = `${job.title}, round ${i.roundName}`;
  const texts: Record<FeedbackAsk, { subject: string; message: string }> = {
    DUE: { subject: "Your interview feedback is due", message: `Your feedback for ${what}, is due. It takes a few minutes, and the candidate is waiting for an answer.` },
    ASKED: { subject: "Please give your interview feedback", message: `The recruiter is waiting for your feedback for ${what}.` },
    REOPENED: { subject: "Please correct your interview feedback", message: `Your feedback for ${what}, was opened again so that you can correct it. The reason is on its page.` }
  };
  const { subject, message } = texts[why];
  const path = `/app/my-interviews/${i.id}`;
  try {
    const person = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
    if (!person) return;
    await dispatchNotification({
      userId,
      category: "hr.feedback_due",
      title: subject,
      body: message,
      link: path,
      email: { templateKey: "hr.feedback_due", vars: { name: person.name.split(" ")[0], subject, message }, fallback: { subject, html: templates.hrNotice({ name: person.name, subject, message, path }) } }
    });
  } catch (error) {
    console.error(`${LOG} a feedback reminder of interview ${i.id} failed: ${errorCodeOf(error)}`);
  }
}

/** In-app only. Never throws. */
async function tellRecruiter(i: Pick<HrInterviewRecord, "id" | "roundName" | "applicationId">, job: JobFacts, title: string, state: string): Promise<void> {
  try {
    await dispatchInAppToMany({
      userIds: [job.recruiterId],
      category: "hr.hiring_update",
      title,
      body: `Feedback for ${job.title}, round ${i.roundName}, ${state}.`,
      link: `/app/hiring/candidates/${i.applicationId}`
    });
  } catch (error) {
    console.error(`${LOG} the recruiter was not told about interview ${i.id}: ${errorCodeOf(error)}`);
  }
}

/** Once per interview. */
export const tellRecruiterOfLateFeedback = (i: Pick<HrInterviewRecord, "id" | "roundName" | "applicationId">, job: JobFacts): Promise<void> =>
  tellRecruiter(i, job, `Interview feedback for ${job.code} is late`, "is still missing");

/** Each time an interviewer sends theirs. Not to a recruiter who wrote it themselves. For runInBackground. */
export async function tellRecruiterOfFeedback(i: Pick<HrInterviewRecord, "id" | "roundName" | "applicationId" | "jobId">, writerId: string): Promise<void> {
  const job = await prisma.hrJob.findUnique({ where: { id: i.jobId }, select: { id: true, code: true, title: true, recruiterId: true } });
  if (job && job.recruiterId !== writerId) await tellRecruiter(i, job, `Interview feedback for ${job.code} is in`, "was given");
}

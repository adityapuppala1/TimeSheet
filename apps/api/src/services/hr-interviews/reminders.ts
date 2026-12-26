/**
 * Feedback reminders (programme phase 4 D12), from workers/hr-interviews-offers.worker.ts. An interviewer hears when their feedback
 * falls due and then once a day, three times at most; the recruiter once. Each is claimed by a conditional update before it is sent,
 * so two replicas send one.
 */
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { HR_DAY_MS } from "../hr-hiring/job-shared.js";
import { missingHrFeedback } from "./access.js";
import { askForHrFeedback, tellRecruiterOfLateFeedback } from "./notices.js";

const REMINDERS_MAX = 3;
/** An older one is nobody's task any more. */
const LOOK_BACK_DAYS = 60;

export async function sendHrFeedbackReminders(now: Date = new Date()): Promise<{ reminded: number; failed: number }> {
  const result = { reminded: 0, failed: 0 };
  const due = { status: "SCHEDULED", feedbackDueAt: { lte: now, gte: new Date(now.getTime() - LOOK_BACK_DAYS * HR_DAY_MS) } };
  const missing = await missingHrFeedback(prisma, due);
  if (missing.length === 0) return result;
  const running = await prisma.hrApplication.findMany({ where: { id: { in: missing.map((m) => m.applicationId) }, status: "ACTIVE" }, select: { id: true } });
  const wanted = missing.filter((m) => running.some((r) => r.id === m.applicationId));
  const interviews = await prisma.hrInterview.findMany({ where: { id: { in: wanted.map((m) => m.interviewId) } }, select: { id: true, jobId: true, applicationId: true, roundName: true } });
  const jobs = await prisma.hrJob.findMany({ where: { id: { in: interviews.map((i) => i.jobId) } }, select: { id: true, code: true, title: true, recruiterId: true } });
  const yesterday = new Date(now.getTime() - HR_DAY_MS);
  for (const interview of interviews) {
    const job = jobs.find((j) => j.id === interview.jobId);
    if (!job) continue;
    try {
      for (const { userId } of wanted.filter((m) => m.interviewId === interview.id)) {
        const claimed = await prisma.hrInterviewer.updateMany({
          where: { interviewId: interview.id, userId, reminders: { lt: REMINDERS_MAX }, OR: [{ remindedAt: null }, { remindedAt: { lte: yesterday } }] },
          data: { reminders: { increment: 1 }, remindedAt: now }
        });
        if (claimed.count === 0) continue;
        result.reminded += 1;
        await askForHrFeedback(interview, job, userId, "DUE");
      }
      const told = await prisma.hrInterview.updateMany({ where: { id: interview.id, recruiterRemindedAt: null }, data: { recruiterRemindedAt: now } });
      if (told.count > 0) await tellRecruiterOfLateFeedback(interview, job);
    } catch (error) {
      result.failed += 1;
      console.error(`[hr-interviews] reminders of interview ${interview.id} failed: ${errorCodeOf(error)}`);
    }
  }
  return result;
}

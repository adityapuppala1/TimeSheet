/**
 * What the two interview helpers are asked (programme phase 4 D31). The model sees the job, or the interviewer's own notes: never a
 * rating, a recommendation, the résumé, or who the person is. Nothing is stored; the interviewer uses it or does not.
 */
import type { HrInterviewQuestions, HrResumeEvidence, HrTidyNotes } from "@timesheet/shared";
import { hrTidyNotesSchema } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { suggestHrInterviewQuestions, tidyHrInterviewNotes } from "../hr-hiring/ai/index.js";
import { hrStringsOf } from "../hr-hiring/application-views.js";
import { hrShownPerson } from "../hr-hiring/shown-person.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { hasModule } from "../module-access.service.js";
import { hrInterviewNotFound, hrInterviewState, latestHrScorecards, loadHrInterviewFor, loadHrInterviewForInterviewer, owesHrFeedback, type HrInterviewRecord } from "./access.js";

const nameKey = (text: string) => text.trim().toLocaleLowerCase("en");

/** One of its interviewers, or whoever works on the job. A side whose module is off for the role does not count. */
async function loadForQuestions(actor: HrHiringActor, id: string): Promise<HrInterviewRecord> {
  const jobSide = hasModule(actor, "hiring.interviews");
  try {
    return await loadHrInterviewForInterviewer(actor, id);
  } catch (error) {
    if (!(error instanceof AppError) || !jobSide || (error.statusCode !== 404 && error.code !== "MODULE_OFF_FOR_ROLE")) throw error;
    const { interview, application } = await loadHrInterviewFor(actor, id, "work");
    if (application.erasedAt !== null) throw hrInterviewNotFound();
    return interview;
  }
}

/** Skills somebody rated, as far as this reader may know: who still owes feedback counts their own ratings only (D10). */
async function ratedSkills(actor: HrHiringActor, applicationId: string): Promise<Set<string>> {
  const interviews = await prisma.hrInterview.findMany({ where: { applicationId }, select: { id: true } });
  const [cards, owes] = await Promise.all([latestHrScorecards(prisma, interviews.map((i) => i.id)), owesHrFeedback(prisma, applicationId, actor.id)]);
  const shown = [...cards.values()].filter((c) => c.interviewerId === actor.id || (!owes && c.submittedAt !== null));
  return new Set(shown.flatMap((c) => (c.skills as unknown as Array<{ skill: string; rating: string | null }>).filter((s) => s.rating !== null).map((s) => nameKey(s.skill))));
}

function assertAhead(interview: HrInterviewRecord): void {
  if (interview.status !== "SCHEDULED") throw hrInterviewState("This interview is not arranged any more.");
}

export async function askHrInterviewQuestions(actor: HrHiringActor, id: string): Promise<HrInterviewQuestions> {
  const interview = await loadForQuestions(actor, id);
  await assertHrmsModuleEnabled("hiring");
  assertAhead(interview);
  const [job, application, rated] = await Promise.all([
    prisma.hrJob.findUniqueOrThrow({ where: { id: interview.jobId }, select: { title: true, experienceMin: true, experienceMax: true } }),
    prisma.hrApplication.findUniqueOrThrow({ where: { id: interview.applicationId }, select: { evidence: true } }),
    ratedSkills(actor, interview.applicationId)
  ]);
  const rows = (application.evidence as unknown as HrResumeEvidence | null)?.rows ?? [];
  const quoted = new Set(rows.filter((r) => r.quote !== null).map((r) => nameKey(r.skill)));
  const skills = hrStringsOf(interview.skills).filter((s) => !quoted.has(nameKey(s)) && !rated.has(nameKey(s)));
  return suggestHrInterviewQuestions({ jobTitle: job.title, experienceMin: job.experienceMin, experienceMax: job.experienceMax, skills }, actor.id);
}

export async function tidyHrNotes(actor: HrHiringActor, id: string, body: unknown): Promise<HrTidyNotes> {
  const { notes } = hrTidyNotesSchema.parse(body);
  const interview = await loadHrInterviewForInterviewer(actor, id);
  await assertHrmsModuleEnabled("hiring");
  assertAhead(interview);
  const application = await prisma.hrApplication.findUniqueOrThrow({ where: { id: interview.applicationId }, select: { id: true, candidateId: true } });
  const { name } = await hrShownPerson(actor, application);
  return tidyHrInterviewNotes(notes, { applicationId: application.id, shownName: name }, actor.id);
}

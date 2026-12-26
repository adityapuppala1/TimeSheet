/**
 * The hiring AI helpers (hiring plan D11, interviews and offers plan D31), each behind its own switch in the AI settings and the workspace's AI master switch
 * and budget. They suggest: nothing here stores, moves, rejects or sends anything, and nothing gives a score.
 *
 * Expected pay, screening answers, notes and reasons are never read here (hr-documents-ai-boundary.test.ts pins that). The caller
 * has checked who may ask, and has checked the file (files.ts#checkHrResume).
 */
import type { HrCandidateUpdateDraft, HrInterviewQuestions, HrLetterWording, HrLetterWordingInput, HrResumeEvidence, HrResumeFill, HrTidyNotes } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { AppError } from "../../../middleware/error.js";
import { errorCodeOf } from "../../../utils/error-code.js";
import { draftHrCandidateUpdateText, findHrResumeEvidence, orderHrInterviewNotes, readHrResumeFields, rewordHrOfferLetter, writeHrInterviewQuestions } from "../../ai.service.js";
import { isHrProviderStop } from "../../hr-ai-provider.js";
import type { HrCandidateUpdateFacts } from "../../hr-candidate-update-prompt.js";
import { HR_QUESTION_SKILLS_MAX, holdsHrAmount, type HrInterviewQuestionFacts } from "../../hr-interview-offer-prompt.js";
import { hrHiringAiOn, type HrHiringAi } from "../../hr-organisation/ai-features.js";
import { redactHrResume, removeHrPerson } from "../../hr-resume-redact.js";
import { hrResumeUnreadable, readHrResumeLines, type HrResumeLine } from "../../hr-resume-text.js";
import { readHrApplicationResume } from "../files.js";

export { hrHiringAiOn, hrHiringAiSwitches } from "../../hr-organisation/ai-features.js";
export type { HrCandidateUpdateFacts } from "../../hr-candidate-update-prompt.js";

async function assertOn(feature: keyof HrHiringAi): Promise<void> {
  if (!(await hrHiringAiOn())[feature]) throw new AppError(403, "This help from AI is switched off for this workspace.", { code: "HR_AI_OFF" });
}

/** The answer, or the one 502: a provider's own words can quote the prompt, so only the error's code is logged. */
async function answered<T>(work: Promise<T | null>, message: string): Promise<T> {
  const answer = await work.catch((error: unknown) => {
    if (isHrProviderStop(error)) throw error;
    console.warn(`[hr-hiring] AI failed: ${errorCodeOf(error)}`);
    return null;
  });
  if (answer === null) throw new AppError(502, message, { code: "HR_AI_FAILED" });
  return answer;
}

/** `userId` null: the public careers page. Nothing is stored. */
export async function fillHrResume(file: { buffer: Buffer; originalName: string }, userId: string | null): Promise<HrResumeFill> {
  await assertOn("resumeFill");
  return fillHrResumeLines(await readHrResumeLines(file.buffer), userId);
}

/** The same from text the caller has read already (bulk/), behind the same switch. */
export async function fillHrResumeLines(lines: HrResumeLine[], userId: string | null): Promise<HrResumeFill> {
  await assertOn("resumeFill");
  const message = "The form could not be filled from this résumé. Try again, or fill it in yourself.";
  return answered(readHrResumeFields(lines, userId), message).catch((error: unknown) => {
    // The workspace's settings are not the public's business.
    throw userId === null && isHrProviderStop(error) ? new AppError(502, message, { code: "HR_AI_FAILED" }) : error;
  });
}

/** Where the application's résumé mentions each of the job's skills. Stores nothing. */
export async function readHrResumeEvidence(applicationId: string, userId: string): Promise<HrResumeEvidence> {
  await assertOn("evidence");
  const application = await prisma.hrApplication.findUnique({ where: { id: applicationId }, select: { jobId: true, candidateId: true, sentName: true, sentPhone: true } });
  if (!application) throw new AppError(404, "This application was not found.", { code: "HR_APPLICATION_NOT_FOUND" });
  const [job, candidate, resume] = await Promise.all([
    prisma.hrJob.findUnique({ where: { id: application.jobId }, select: { skills: true } }),
    prisma.hrCandidate.findUnique({ where: { id: application.candidateId }, select: { name: true, email: true, phone: true } }),
    readHrApplicationResume(applicationId)
  ]);
  if (!resume) throw hrResumeUnreadable();
  const skills = (Array.isArray(job?.skills) ? job.skills : []).filter((s): s is string => typeof s === "string");
  // Both names: the one sent with this application, and the one the hiring team corrected.
  const person = { name: [application.sentName, candidate?.name].filter(Boolean).join(" "), email: candidate?.email ?? "", phone: candidate?.phone ?? application.sentPhone ?? "" };
  const lines = redactHrResume(await readHrResumeLines(resume.buffer).finally(() => resume.buffer.fill(0)), person);
  const rows = await answered(findHrResumeEvidence(lines, skills, userId), "The résumé could not be read for skills. Try again in a moment.");
  return { readAt: new Date().toISOString(), rows };
}

export async function draftHrCandidateUpdate(facts: HrCandidateUpdateFacts, userId: string): Promise<HrCandidateUpdateDraft> {
  await assertOn("update");
  return answered(draftHrCandidateUpdateText(facts, userId), "No draft could be written. Try again, or write the message yourself.");
}

/** Two for each skill. Without a skill there is nothing to ask, and no call. */
export async function suggestHrInterviewQuestions(facts: HrInterviewQuestionFacts, userId: string): Promise<HrInterviewQuestions> {
  await assertOn("questions");
  if (facts.skills.length === 0) return { items: [] };
  return answered(writeHrInterviewQuestions({ ...facts, skills: facts.skills.slice(0, HR_QUESTION_SKILLS_MAX) }, userId), "No questions could be suggested. Try again in a moment.");
}

/** The interviewer's own notes in order, for them to read. `shownName`: the name they see, beside the stored one and the one sent. */
export async function tidyHrInterviewNotes(notes: string, about: { applicationId: string; shownName: string }, userId: string): Promise<HrTidyNotes> {
  await assertOn("notes");
  const application = await prisma.hrApplication.findUnique({ where: { id: about.applicationId }, select: { candidateId: true, sentName: true, sentPhone: true } });
  const candidate = application && (await prisma.hrCandidate.findUnique({ where: { id: application.candidateId }, select: { name: true, email: true, phone: true } }));
  const person = { name: [about.shownName, application?.sentName, candidate?.name].filter(Boolean).join(" "), email: candidate?.email ?? "", phone: candidate?.phone ?? application?.sentPhone ?? "" };
  return answered(orderHrInterviewNotes(removeHrPerson(notes, person), userId), "Your notes could not be put in order. They are unchanged. Try again, or keep them as they are.");
}

export async function wordHrOfferLetter(input: HrLetterWordingInput, userId: string): Promise<HrLetterWording> {
  await assertOn("wording");
  if (holdsHrAmount(input.body)) throw new AppError(422, "Take the amounts out of the letter first. Write {{totalPay}} or {{payTable}} where the pay belongs.", { code: "HR_OFFER_INVALID" });
  return answered(rewordHrOfferLetter(input, userId), "No better wording could be written. Your letter is unchanged. Try again in a moment.");
}

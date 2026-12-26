/**
 * The AI help of the HR dashboard and the reports (programme phase 9 D19 to D21), each behind its own switch in the AI settings and the
 * workspace's AI master switch and budget. It suggests: nothing here stores, sends or decides anything.
 *
 * It reads NO table (the AI boundary test pins it): the counts and rows come from services/hr-insights/, which has
 * checked who asks. It is never told about a person, and never gets ratings, attrition, cases or expenses.
 */
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { answerHrReportQuestion, draftHrReminderTexts, writeHrBriefPoints } from "../ai.service.js";
import { isHrProviderStop } from "../hr-ai-provider.js";
import { hrTextRefusal, redactHrSupportText } from "../hr-ai-text-rules.js";
import { hrInsightsAiOn } from "../hr-organisation/ai-features.js";
import type { HrAskFound, HrAskRow, HrBriefFact, HrBriefPoint } from "../hr-insights-prompts.js";

const off = () => new AppError(403, "This help from AI is switched off for this workspace.", { code: "HR_AI_OFF" });
const failed = (message: string) => new AppError(502, message, { code: "HR_AI_FAILED" });

/** The answer, or the one 502: a provider's own words can quote the prompt, so only the error's code is logged. */
async function answered<T>(work: Promise<T>, message: string): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (isHrProviderStop(error)) throw error;
    console.warn(`[hr-insights-ai] failed: ${errorCodeOf(error)}`);
    throw failed(message);
  }
}
async function pointsOf(work: Promise<HrBriefPoint[]>, message: string): Promise<HrBriefPoint[]> {
  const points = await answered(work, message);
  if (points.length === 0) throw failed(message);
  return points;
}

/** Before anything is read for it. */
export async function assertBriefOn(): Promise<void> {
  if (!(await hrInsightsAiOn()).brief) throw off();
}
export async function assertQuestionsOn(): Promise<void> {
  if (!(await hrInsightsAiOn()).questions) throw off();
}

export const writeBrief = (facts: readonly HrBriefFact[], userId: string) => pointsOf(writeHrBriefPoints(facts, userId), "No brief could be written. Try again.");
export const draftReminders = (facts: readonly HrBriefFact[], userId: string) => pointsOf(draftHrReminderTexts(facts, userId), "No reminder could be drafted. Try again, or write it yourself.");

/** A question that sounds like a private or health matter is not sent at all. Job titles and department names are cleaned like it: people typed both. */
export async function askAboutPage(page: string, question: string, rows: readonly HrAskRow[], userId: string): Promise<HrAskFound> {
  if (rows.length === 0 || hrTextRefusal(question) !== null) return { found: false };
  const message = "No answer could be given. Try again, or read the figures on the page.";
  const clean = rows.map((r) => ({ ...r, name: redactHrSupportText(r.name) }));
  const answer = await answered(answerHrReportQuestion(page, redactHrSupportText(question), clean, userId), message);
  if (answer === null) throw failed(message);
  return answer;
}

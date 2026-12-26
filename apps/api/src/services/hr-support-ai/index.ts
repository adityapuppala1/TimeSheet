/**
 * The four support AI helpers (programme phase 7 D30), each behind its own switch in the AI settings and the workspace's AI master switch and
 * budget. They suggest: nothing here stores, sends or decides anything.
 *
 * It reads published policies and nothing else of HR (hr-documents-ai-boundary.test.ts pins that): what a request or a receipt says is
 * handed in by the caller, who has checked who asks. Private reports, internal notes and files on cases never come here.
 */
import { hrSoundsPrivate, type HrCaseCategory, type HrCaseReplyDraft, type HrCaseSuggestion, type HrPolicyAnswer, type HrReceiptFill } from "@timesheet/shared";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { answerHrPolicyQuestion, draftHrCaseReplyText, readHrReceiptFields, suggestHrCaseCategoryIndex } from "../ai.service.js";
import { isHrProviderStop } from "../hr-ai-provider.js";
import { hrSupportAiOn, type HrSupportAi } from "../hr-organisation/ai-features.js";
import { readHrResumeLines } from "../hr-resume-text.js";
import { HR_RECEIPT_UNREAD, type HrCaseReplyFacts } from "../hr-support-prompts.js";
import { policySourcesFor } from "./policy-sections.js";
import { pickSections } from "./policy-text.js";
import { hrTextRefusal, redactHrSupportText } from "./text-rules.js";

const LOG = "[hr-support-ai]";

async function assertOn(feature: keyof HrSupportAi): Promise<void> {
  if (!(await hrSupportAiOn())[feature]) throw new AppError(403, "This help from AI is switched off for this workspace.", { code: "HR_AI_OFF" });
}
const notForThis = (message: string) => new AppError(409, message, { code: "HR_AI_NOT_FOR_THIS" });

/** The answer, or the one 502: a provider's own words can quote the prompt, so only the error's code is logged. */
async function answered<T>(work: Promise<T>, message: string): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (isHrProviderStop(error)) throw error;
    console.warn(`${LOG} failed: ${errorCodeOf(error)}`);
    throw new AppError(502, message, { code: "HR_AI_FAILED" });
  }
}

const NOT_FOUND: HrPolicyAnswer = { result: "NOT_FOUND", answer: "", citations: [] };

export async function answerFromPolicies(question: string, askerId: string): Promise<HrPolicyAnswer> {
  await assertOn("policyAnswers");
  // Judged in code: such a question goes to no model, and the page offers a private report.
  if (hrSoundsPrivate(question)) return { result: "PRIVATE", answer: "", citations: [] };
  if (hrTextRefusal(question) !== null) return NOT_FOUND;
  const asked = redactHrSupportText(question);
  const sources = pickSections(asked, await policySourcesFor(askerId));
  if (sources.length === 0) return NOT_FOUND;
  const answer = await answered(answerHrPolicyQuestion(asked, sources, askerId), "The question could not be answered now. Try again, or ask HR.");
  return answer ? { result: "ANSWERED", ...answer } : NOT_FOUND;
}

/** A category for the form, or none. Text about a private or health matter gets none, and goes to no model. */
export async function suggestCaseCategory(subject: string, details: string, categories: readonly Pick<HrCaseCategory, "id" | "name">[], userId: string): Promise<HrCaseSuggestion> {
  await assertOn("caseCategory");
  if (hrTextRefusal(`${subject}\n${details}`) !== null || categories.length === 0) return { categoryId: null };
  const index = await answered(suggestHrCaseCategoryIndex(redactHrSupportText(subject), redactHrSupportText(details), categories.map((c) => c.name), userId), "No category could be suggested. Choose one yourself.");
  return { categoryId: index === null ? null : categories[index].id };
}

/** `aiAllowed`: of the case's category. `personId`: whose request it is, for the policies that apply to them. */
export async function draftCaseReply(facts: HrCaseReplyFacts, aiAllowed: boolean, personId: string, userId: string): Promise<HrCaseReplyDraft> {
  await assertOn("caseReply");
  if (!aiAllowed) throw notForThis("AI is not used for cases of this category.");
  const texts = [facts.subject, facts.details, ...facts.messages.map((m) => m.text)];
  if (hrTextRefusal(texts.join("\n")) !== null) throw notForThis("This case may be about a private or health matter, so AI does not read it. Write the reply yourself.");
  const clean: HrCaseReplyFacts = { category: facts.category, subject: redactHrSupportText(facts.subject), details: redactHrSupportText(facts.details), messages: facts.messages.map((m) => ({ from: m.from, text: redactHrSupportText(m.text) })) };
  const lastAsked = clean.messages.filter((m) => m.from === "EMPLOYEE").at(-1)?.text ?? "";
  const sources = pickSections(`${clean.subject} ${clean.details} ${lastAsked}`, await policySourcesFor(personId));
  const draft = await answered(draftHrCaseReplyText(clean, sources, userId), "No draft could be written. Try again, or write the reply yourself.");
  if (!draft) throw new AppError(502, "No draft could be written. Try again, or write the reply yourself.", { code: "HR_AI_FAILED" });
  return draft;
}

/** `file`: checked, scanned and re-encoded already. `health`: its category can show health details. */
export async function fillFromReceipt(file: { bytes: Buffer; mime: string }, health: boolean, userId: string): Promise<HrReceiptFill> {
  await assertOn("receiptFill");
  if (health) throw notForThis("Receipts of this category can show health details, so AI does not read them.");
  let lines: string[] | null = null;
  if (file.mime === "application/pdf") {
    const text = await readHrResumeLines(file.bytes).catch(() => null);
    // A scanned PDF has nothing to read: the person types it.
    if (text === null) return HR_RECEIPT_UNREAD;
    lines = text.map((l) => redactHrSupportText(l.text));
    if (hrTextRefusal(lines.join("\n")) === "HEALTH") throw notForThis("This receipt may show health details, so AI does not read it.");
  }
  const images = lines === null ? [{ mediaType: file.mime, base64: file.bytes.toString("base64") }] : [];
  const fill = await answered(readHrReceiptFields(lines, images, userId), "The receipt could not be read. Try again, or fill in the fields yourself.");
  return fill ?? HR_RECEIPT_UNREAD;
}

/**
 * The two AI helpers for leavers (programme phase 8 D25), each behind its own switch in the AI settings and the workspace's AI master switch and
 * budget. They suggest: nothing here stores, sends or decides anything.
 *
 * It reads NO table: what a ticket or an interview says is handed in by the caller, who has checked who asks
 * (tests/unit/hr-exits-pay-boundary.test.ts pins that). It is never told who leaves, why or when, and never anything about pay.
 */
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { draftHrHandoverNotes, findHrLeaverThemes } from "../ai.service.js";
import { isHrProviderStop } from "../hr-ai-provider.js";
import type { HrHandoverFacts, HrInterviewText, HrThemeFound } from "../hr-exit-prompts.js";
import { hrTextRefusal, redactHrSupportText } from "../hr-ai-text-rules.js";
import { hrExitAiOn } from "../hr-organisation/ai-features.js";
import { nameWords, removeNames } from "./names.js";

const off = () => new AppError(403, "This help from AI is switched off for this workspace.", { code: "HR_AI_OFF" });

/** The answer, or the one 502: a provider's own words can quote the prompt, so only the error's code is logged. */
async function answered<T>(work: Promise<T>, message: string): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (isHrProviderStop(error)) throw error;
    console.warn(`[hr-exit-ai] failed: ${errorCodeOf(error)}`);
    throw new AppError(502, message, { code: "HR_AI_FAILED" });
  }
}

/** One note for each item it can say something about, by index. `names`: everybody's, so none of them goes out. */
export async function draftHandoverNotes(items: readonly HrHandoverFacts[], names: Iterable<string>, max: number, userId: string): Promise<Map<number, string>> {
  if (!(await hrExitAiOn()).handover) throw off();
  const words = nameWords(names);
  const clean = (text: string) => removeNames(redactHrSupportText(text), words);
  const sent = items.map((i): HrHandoverFacts => (i.kind === "PROJECT" ? { ...i, title: clean(i.title) } : { ...i, title: clean(i.title), text: clean(i.text) }));
  return answered(draftHrHandoverNotes(sent, max, userId), "No notes could be drafted. Try again, or write them yourself.");
}

/** Whether this interview may go to a model at all: a private or health matter never does. */
export const mayReadInterview = (texts: readonly string[]): boolean => hrTextRefusal(texts.join("\n")) === null;

/** `interviews`: allowed ones, five at least, checked by the caller. */
export async function groupInterviews(interviews: readonly HrInterviewText[], names: Iterable<string>, userId: string): Promise<HrThemeFound[]> {
  if (!(await hrExitAiOn()).themes) throw off();
  const words = nameWords(names);
  const sent = interviews.map((i) => ({ mainReason: i.mainReason, texts: i.texts.map((t) => removeNames(redactHrSupportText(t), words)) }));
  return answered(findHrLeaverThemes(sent, userId), "The themes could not be found now. Try again.");
}
export async function assertThemesOn(): Promise<void> {
  if (!(await hrExitAiOn()).themes) throw off();
}

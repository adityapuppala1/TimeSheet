/**
 * The two AI helpers for announcements and surveys. They suggest: nothing here stores, publishes or sends anything. It reads no table; the
 * caller has checked who asks, and hands in the text. Every call goes through ai.service.ts, so the provider chosen for HR data applies.
 */
import { hrAnnouncementWordingSchema, type HrAnnouncementWording } from "@timesheet/shared";
import { AppError } from "../middleware/error.js";
import { errorCodeOf } from "../utils/error-code.js";
import { findHrSurveyThemes, wordHrAnnouncement } from "./ai.service.js";
import { isHrProviderStop } from "./hr-ai-provider.js";
import { hrTextRefusal, redactHrSupportText } from "./hr-ai-text-rules.js";
import { nameWords, removeNames } from "./hr-exit-ai/names.js";
import { withoutPeople } from "./hr-media/text.js";
import { hrAnnouncementWordingOn, hrSurveyThemesOn } from "./hr-organisation/ai-features.js";

const off = () => new AppError(403, "This help from AI is switched off for this workspace.", { code: "HR_AI_OFF" });
const failed = (message: string) => new AppError(502, message, { code: "HR_AI_FAILED" });

/** A provider's own words can quote the prompt, so only the error's code is logged. */
async function answered<T>(work: Promise<T>, message: string): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (isHrProviderStop(error)) throw error;
    console.warn(`[hr-culture-ai] failed: ${errorCodeOf(error)}`);
    throw failed(message);
  }
}

const NO_WORDING = "No other wording could be written. Try again, or change the text yourself.";
export async function rewordHrAnnouncement(request: unknown, userId: string): Promise<HrAnnouncementWording> {
  const input = hrAnnouncementWordingSchema.parse(request);
  if (!(await hrAnnouncementWordingOn())) throw off();
  // Whom it mentions stays here: the model sees "[person 1]". Pictures and videos never go to it.
  const { text: body, back } = withoutPeople(input.body);
  const text = await answered(wordHrAnnouncement(body, input.tone, userId), NO_WORDING);
  if (text === null) throw failed(NO_WORDING);
  return { text: back(text) };
}

/** Which of these texts may go to a model: a private or health matter never does. The others lose names, emails and numbers. */
export function surveyTextsForAi(texts: readonly string[], names: Iterable<string>): string[] {
  const words = nameWords(names);
  return texts.filter((t) => hrTextRefusal(t) === null).map((t) => removeNames(redactHrSupportText(t), words));
}
/** `texts` from surveyTextsForAi, five at least, checked by the caller. */
export async function groupSurveyTexts(question: string, texts: readonly string[], userId: string) {
  if (!(await hrSurveyThemesOn())) throw off();
  return answered(findHrSurveyThemes(question, texts, userId), "The themes could not be found now. Try again.");
}

/**
 * Joining's two AI helpers (programme phase 5 D21), each behind its own switch in the AI settings and the workspace's AI master switch and
 * budget. They read nothing of HR themselves: the caller hands in one photo with the names to compare, or a question with the guides.
 *
 * Which model reads images is not known from its name, so a picture with three digits is read first, once per model; a model that fails
 * it is not asked again for a month.
 */
import sharp from "sharp";
import type { HrJoiningAnswer, HrPhotoHint } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { answerHrJoiningQuestion, hrImageModel, readHrPhotoFacts, readsHrTestImage } from "../ai.service.js";
import { isHrProviderStop } from "../hr-ai-provider.js";
import { hrJoiningAiOn } from "../hr-organisation/ai-features.js";
import { hrPhotoHintsOf, type HrJoiningGuide } from "../hr-joining-prompts.js";
import { redactHrSupportText } from "../hr-ai-text-rules.js";

const LOG = "[hr-joining-ai]";
const AGAIN_AFTER_MS = 30 * 86_400_000;

const off = () => new AppError(403, "This help is switched off for this workspace.", { code: "HR_AI_OFF" });
/** A provider's own words can quote the prompt, so only the error's code is logged. */
async function answered<T>(work: Promise<T>, message: string): Promise<T> {
  try {
    return await work;
  } catch (error) {
    console.warn(`${LOG} failed: ${errorCodeOf(error)}`);
    throw new AppError(502, message, { code: "HR_AI_FAILED" });
  }
}

/* ---------- The test image: 742 in bars, since a server may have no fonts ---------- */

const BARS: Record<string, string> = { a: "M4 0H36V8H4Z", b: "M32 4H40V40H32Z", c: "M32 40H40V76H32Z", d: "M4 72H36V80H4Z", e: "M0 40H8V76H0Z", f: "M0 4H8V40H0Z", g: "M4 36H36V44H4Z" };
const DIGITS = ["abc", "bcfg", "abdeg"];
const digit = (bars: string, at: number) => `<g transform="translate(${at} 60)"><path d="${[...bars].map((bar) => BARS[bar]).join("")}"/></g>`;
const testImage = () => {
  const digits = DIGITS.map((bars, i) => digit(bars, 60 + i * 80)).join("");
  return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="white"/>${digits}</svg>`)).png().toBuffer();
};

/** What is known of the model in use: null when it was never tried, or long ago. */
async function known(model: string): Promise<boolean | null> {
  const row = await prisma.hrImageModelCheck.findUnique({ where: { model } });
  return row && (row.ok || Date.now() - row.checkedAt.getTime() < AGAIN_AFTER_MS) ? row.ok : null;
}

async function readsImages(model: string): Promise<boolean> {
  const before = await known(model);
  if (before !== null) return before;
  const ok = await readsHrTestImage(await testImage());
  // Nothing to judge by: not stored, so the next photo asks again.
  if (ok === null) throw new Error("no answer");
  const row = { ok, checkedAt: new Date() };
  await prisma.hrImageModelCheck.upsert({ where: { model }, create: { model, ...row }, update: row, select: { model: true } });
  return ok;
}

/** For the settings and the joiner's page. It asks no model. */
export async function hrPhotoCheckState(): Promise<"OFF" | "NO_IMAGE_MODEL" | "ON"> {
  if (!(await hrJoiningAiOn()).photoCheck) return "OFF";
  // The provider chosen for HR data cannot be used: the page works on without the check.
  const model = await hrImageModel().catch((error: unknown) => {
    if (isHrProviderStop(error)) return null;
    throw error;
  });
  if (model === null) return "OFF";
  return (await known(model)) === false ? "NO_IMAGE_MODEL" : "ON";
}

/** `names`: any of them may be on the certificate. The photo is of an education document; the caller has checked that. */
export async function checkHrPhoto(photo: { bytes: Buffer; mime: string }, names: readonly string[]): Promise<HrPhotoHint[]> {
  if (!(await hrJoiningAiOn()).photoCheck) throw off();
  const message = "This photo could not be checked now. Your file is saved; HR will look at it.";
  if (!(await answered(readsImages(await hrImageModel()), message))) throw off();
  const answer = await answered(readHrPhotoFacts({ mediaType: photo.mime, base64: photo.bytes.toString("base64") }), message);
  if (answer === null) throw new AppError(502, message, { code: "HR_AI_FAILED" });
  return hrPhotoHintsOf(answer, names);
}

/** Long numbers and addresses in the question are taken out first. It is not stored. */
export async function askHrJoiningGuides(question: string, guides: readonly HrJoiningGuide[]): Promise<HrJoiningAnswer> {
  if (!(await hrJoiningAiOn()).answers) throw off();
  if (guides.length === 0) return { answer: null, source: null };
  return answered(answerHrJoiningQuestion(redactHrSupportText(question), guides), "Your question could not be answered now. Try again, or ask HR.");
}

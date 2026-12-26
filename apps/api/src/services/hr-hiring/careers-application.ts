/**
 * An application from the careers page (hiring plan D5, D8): checks what a stranger typed, then hands it to intake.ts. The answer is
 * the same for a new, a repeated and a dropped application, and comes at the same time as far as that can be done.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { hrPublicApplicationSchema, type HrPublicApplicationResult } from "@timesheet/shared";
import { AppError } from "../../middleware/error.js";
import { hrNoticeHash, type HrOpenCareersJob } from "./careers-page.js";
import { checkHrAnswers, receiveHrApplication } from "./intake.js";

/** A normal answer leaves only at whole multiples of this, so the time does not tell a stored file from a dropped one. */
export const HR_CAREERS_ANSWER_STEP_MS = 2500;

const invalid = (message: string) => new AppError(422, message, { code: "HR_CANDIDATE_INVALID" });
const UNREADABLE = "The form could not be read. Reload the page and try again.";
const noticeChanged = () => new AppError(409, "The privacy notice has changed since you opened this page. Read it again, then send your application.", { code: "HR_CAREERS_NOTICE_CHANGED" });

/* ---------- What was typed ---------- */

/** Direction marks and overrides can make a text read as another one. Joiners stay: some alphabets need them. */
const DECEIVING = /[\u00AD\u200B\u200E\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u{E0000}-\u{E007F}]/gu;
const DECEIVING_ONCE = new RegExp(DECEIVING.source, "u");
const plain = (text: string) => text.replaceAll(/\r\n?/g, "\n").replaceAll(/[^\n\P{Cc}]/gu, " ").replaceAll(DECEIVING, "");
const oneLine = (text: string) => plain(text).replaceAll("\n", " ").trim();
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const mapTexts = (value: Record<string, unknown>, clean: (text: string) => string) => Object.fromEntries(Object.entries(value).map(([k, v]) => [k, typeof v === "string" ? clean(v) : v]));

/** The name goes into an email to an address nobody has checked, so it cannot carry a link. */
const NAME_SIGNS = /[<>@:\\{}[\]|]/;
const LINK = /www\.|\.\p{L}{2,}\/|\.(?:com|net|org|info|biz|xyz|top|ru|cn|io|link|site|online|shop)(?!\p{L})/iu;
export const isPlainHrName = (name: string): boolean => !NAME_SIGNS.test(name) && !LINK.test(name) && !DECEIVING_ONCE.test(name);

function readForm(data: unknown): Record<string, unknown> {
  let value: unknown = null;
  try {
    value = typeof data === "string" ? JSON.parse(data) : null;
  } catch {
    /* refused below */
  }
  if (!isObject(value)) throw invalid(UNREADABLE);
  return value;
}

/** null: the hidden field was filled in, so this is no person. */
export function parseHrPublicApplication(open: HrOpenCareersJob, data: unknown) {
  const raw = readForm(data);
  if (raw.website !== undefined && raw.website !== "") return null;
  const answers = isObject(raw.answers) ? mapTexts(raw.answers, plain) : raw.answers;
  const parsed = hrPublicApplicationSchema.safeParse({ ...mapTexts(raw, oneLine), answers });
  if (!parsed.success) {
    const [issue] = parsed.error.issues;
    throw invalid(issue.code === "unrecognized_keys" || issue.path[0] === "noticeHash" ? UNREADABLE : issue.message);
  }
  const form = parsed.data;
  if (!isPlainHrName(form.name)) throw invalid("Enter your full name.");
  const { privacyNotice } = open.settings.careers;
  if (form.noticeHash !== hrNoticeHash(privacyNotice)) throw noticeChanged();
  // Here already, so a missing answer uses up no allowance. intake.ts keeps the answers to the job's own questions only.
  checkHrAnswers(open.job.questions, form.answers);
  return {
    person: { name: form.name, email: form.email, phone: form.phone },
    details: { currentCompany: form.currentCompany, currentTitle: form.currentTitle, experienceYears: form.experienceYears, noticeDays: form.noticeDays, location: form.location },
    expectedPay: form.expectedPay,
    answers: form.answers,
    sourceId: open.settings.sources.find((s) => s.id === form.source && !s.archived)?.id ?? null,
    keepForOtherJobs: form.keepForOtherJobs,
    notice: { hash: form.noticeHash, text: privacyNotice }
  };
}
export type HrPublicApplication = NonNullable<ReturnType<typeof parseHrPublicApplication>>;

/* ---------- Taking it in ---------- */

export async function submitHrPublicApplication(open: HrOpenCareersJob, form: HrPublicApplication, ipHash: string, resume: { buffer: Buffer; originalName: string }): Promise<void> {
  await receiveHrApplication({ jobId: open.job.id, origin: "CAREERS", ...form, ipHash, resume });
}

/** The one good answer, at its time. `startedAt`: when the form had arrived. */
export async function hrApplicationReceived(startedAt: number): Promise<HrPublicApplicationResult> {
  const took = performance.now() - startedAt;
  await sleep(Math.ceil(took / HR_CAREERS_ANSWER_STEP_MS) * HR_CAREERS_ANSWER_STEP_MS - took);
  return { received: true };
}

/**
 * What a résumé of a bulk upload says about its person: by AI when the workspace has that on, else the email and phone found in the
 * text and the name from the file's name. A suggestion for the review table; nothing here becomes a candidate.
 */
import { hrCandidateUpdateSchema, type HrCandidateUpdateInput, type HrResumeBatchRead } from "@timesheet/shared";
import { errorCodeOf } from "../../../utils/error-code.js";
import { readHrResumeLines, type HrResumeLine } from "../../hr-resume-text.js";
import { fillHrResumeLines, hrHiringAiOn } from "../ai/index.js";

export interface HrReadResume {
  read: HrResumeBatchRead;
  details: HrCandidateUpdateInput;
}

const EMAIL = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{2,24}){1,4}/;
const PHONE = /\+?\d[\d ().-]{7,24}\d/g;
/** Fewer digits is a pair of years. */
const PHONE_MIN_DIGITS = 10;
const NOT_A_NAME = /^(?:resume|résumé|cv|curriculum|vitae|final|updated|latest|copy|new|profile|of|draft|version|v|docx?|pdf)$/i;

const EMPTY: HrCandidateUpdateInput = { name: "", email: "", phone: "", currentCompany: "", currentTitle: "", experienceYears: null, noticeDays: null, location: "" };

/** "Asha_Rao-CV (2).pdf" is "Asha Rao". */
export function nameFromHrFile(fileName: string): string {
  const words = fileName
    .replace(/\.[A-Za-z0-9]{1,5}$/, "")
    .replaceAll(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .split(/[^\p{L}\p{M}'’.]+/u)
    .filter((word) => /\p{L}/u.test(word) && !NOT_A_NAME.test(word));
  const shown = words.map((w) => (w === w.toLowerCase() || (w === w.toUpperCase() && w.length > 2) ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : w));
  return shown.join(" ").slice(0, 120).trim();
}

/** Each field alone: one the form would refuse is left empty instead of failing the row. */
function kept(found: Partial<HrCandidateUpdateInput>): HrCandidateUpdateInput {
  const fields = hrCandidateUpdateSchema.shape;
  const entries = (Object.keys(EMPTY) as Array<keyof HrCandidateUpdateInput>).map((key) => {
    const parsed = fields[key].safeParse(found[key]);
    return [key, parsed.success ? parsed.data : EMPTY[key]];
  });
  return Object.fromEntries(entries) as HrCandidateUpdateInput;
}

const phoneIn = (text: string) => (text.match(PHONE) ?? []).find((run) => run.replaceAll(/\D/g, "").length >= PHONE_MIN_DIGITS)?.trim() ?? "";

export function findInHrResume(lines: readonly HrResumeLine[], fileName: string): HrReadResume {
  const texts = lines.map((l) => l.text);
  const email = texts.map((t) => EMAIL.exec(t)?.[0]).find(Boolean) ?? "";
  const phone = texts.map(phoneIn).find(Boolean) ?? "";
  return { read: email || phone ? "TEXT" : "NAME", details: kept({ name: nameFromHrFile(fileName), email, phone }) };
}

/** Never throws: whatever cannot be read leaves the row to be filled in by hand. */
export async function readHrResumeDetails(buffer: Buffer, fileName: string, userId: string): Promise<HrReadResume> {
  const lines = await readHrResumeLines(buffer).catch(() => []);
  const plain = findInHrResume(lines, fileName);
  if (lines.length === 0 || !(await hrHiringAiOn()).resumeFill) return plain;
  try {
    const filled = kept({ ...(await fillHrResumeLines(lines, userId)), noticeDays: null });
    return { read: "AI", details: { ...filled, name: filled.name || plain.details.name, email: filled.email || plain.details.email, phone: filled.phone || plain.details.phone } };
  } catch (error) {
    console.warn(`[hr-hiring] a file of a bulk upload was read without AI: ${errorCodeOf(error)}`);
    return plain;
  }
}

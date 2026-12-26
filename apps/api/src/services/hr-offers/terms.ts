/** What an offer says (programme phase 4 D18, D19): the checks made at saving, submitting and sending, and the letter's placeholders. */
import type { Prisma } from "@prisma/client";
import {
  fillHrLetter,
  formatHrPay,
  HR_LETTER_PLACEHOLDER_LABELS,
  HR_OFFER_EXPIRY_MAX_DAYS,
  HR_OFFER_JOINING_MAX_DAYS,
  hrPayTotal,
  type HrLetterPart,
  type HrLetterPlaceholder,
  type HrLetterValues,
  type HrOfferCreateInput,
  type HrOfferPay
} from "@timesheet/shared";
import { AppError } from "../../middleware/error.js";
import { HR_DAY_MS } from "../hr-hiring/job-shared.js";
import { HR_ORG_PERSON_WHERE } from "../hr-organisation/org-shared.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { hrOfferInvalid, type HrOfferRecord, type HrOfferVersionRecord } from "./access.js";

type Tx = Prisma.TransactionClient;
export type HrOfferTerms = Omit<HrOfferCreateInput, "pay" | "letter">;

export const dateOfDay = (day: string) => new Date(`${day}T00:00:00.000Z`);
export const dayOfDate = (date: Date) => date.toISOString().slice(0, 10);
const daysAhead = (n: number) => new Date(hrToday().getTime() + n * HR_DAY_MS);

/* ---------- Checks ---------- */

/** The last day to accept, as it is now or as an extension would make it. */
export function assertHrExpiry(expiresOn: Date, joiningDate: Date): void {
  if (expiresOn < hrToday()) throw hrOfferInvalid("Choose a last day to accept that has not passed.");
  if (expiresOn > daysAhead(HR_OFFER_EXPIRY_MAX_DAYS)) throw hrOfferInvalid(`Choose a last day to accept in the next ${HR_OFFER_EXPIRY_MAX_DAYS} days.`);
  if (expiresOn > joiningDate) throw hrOfferInvalid("The last day to accept is after the joining date.");
}

/** What the terms name still exists, and the dates are still possible. */
export async function assertHrOfferTerms(db: Tx, t: Pick<HrOfferTerms, "gradeId" | "siteId" | "managerId"> & { joiningDate: Date; expiresOn: Date }): Promise<void> {
  if (t.joiningDate < hrToday()) throw hrOfferInvalid("Choose a joining date that has not passed.");
  if (t.joiningDate > daysAhead(HR_OFFER_JOINING_MAX_DAYS)) throw hrOfferInvalid("Choose a joining date in the next year.");
  assertHrExpiry(t.expiresOn, t.joiningDate);
  const sites = await db.attendanceSite.findMany({ where: { enabled: true }, select: { id: true } });
  if (t.siteId === null && sites.length > 0) throw hrOfferInvalid("Choose the site they will work from.");
  if (t.siteId !== null && !sites.some((s) => s.id === t.siteId)) throw hrOfferInvalid("Choose a site from the list.");
  if (t.gradeId !== null && (await db.hrGrade.findFirst({ where: { id: t.gradeId, archivedAt: null }, select: { id: true } }))?.id !== t.gradeId) throw hrOfferInvalid("Choose a grade from the list.");
  if ((await db.user.findFirst({ where: { id: t.managerId, ...HR_ORG_PERSON_WHERE }, select: { id: true } }))?.id !== t.managerId) throw hrOfferInvalid("Choose a manager who is active.");
}

export const termsOfVersion = (v: HrOfferVersionRecord) => ({ gradeId: v.gradeId, siteId: v.siteId, managerId: v.managerId, joiningDate: v.joiningDate });

/* ---------- Letters the PDF can show ---------- */

/** What the standard PDF fonts hold above ASCII, besides U+00A1 to U+00FF: the signs of Windows-1252. */
const MORE_SIGNS = "\u20AC\u201A\u0192\u201E\u2026\u2020\u2021\u02C6\u2030\u0160\u2039\u0152\u017D\u2018\u2019\u201C\u201D\u2022\u2013\u2014\u02DC\u2122\u0161\u203A\u0153\u017E\u0178";
const isPdfSign = (sign: string) => /[\n\t\u0020-\u007E\u00A0-\u00FF]/.test(sign) || MORE_SIGNS.includes(sign);
export const isHrPdfText = (text: string) => [...text.replaceAll("\r\n", "\n")].every(isPdfSign);

const cannotShow = (field: string) => new AppError(422, `The letter can only show letters of the Latin alphabet. Change this: ${field}.`, { code: "HR_OFFER_LETTER_TEXT" });

/** 422 HR_OFFER_LETTER_TEXT naming the first field that cannot be shown. Never quotes it. */
export function assertHrPdfTexts(fields: ReadonlyArray<readonly [field: string, text: string]>): void {
  const bad = fields.find(([, text]) => !isHrPdfText(text));
  if (bad) throw cannotShow(bad[0]);
}

/** What was typed into the form. */
export function assertHrTypedTexts(input: Pick<HrOfferCreateInput, "letterName" | "designation" | "pay" | "letter">): void {
  assertHrPdfTexts([["the candidate's name", input.letterName], ["the designation", input.designation], ["the names of the pay lines", input.pay.lines.map((l) => l.label).join("\n")], ["the letter", input.letter]]);
}

/* ---------- Filling the letter ---------- */

export const EMPLOYMENT_TYPES: Record<string, string> = { FULL_TIME: "Full time", PART_TIME: "Part time", CONTRACT: "Contract", INTERN: "Internship" };
/** "11 January 2027" */
export const hrLetterDay = (date: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" }).format(date);

const nameIn = async (row: Promise<{ name: string } | null>) => (await row)?.name;

/** Every placeholder's value as things are now. A grade, a site or an end date that is not set stays without one. */
export async function hrLetterValues(db: Tx, offer: Pick<HrOfferRecord, "code" | "departmentId">, version: HrOfferVersionRecord, pay: HrOfferPay, by: { company: string; senderId: string }): Promise<HrLetterValues> {
  const NAME = { select: { name: true } } as const;
  return {
    candidateName: version.letterName,
    companyName: by.company,
    offerCode: offer.code,
    letterDate: hrLetterDay(hrToday()),
    designation: version.designation,
    department: await nameIn(db.hrDepartment.findUnique({ where: { id: offer.departmentId }, ...NAME })),
    grade: version.gradeId === null ? undefined : await nameIn(db.hrGrade.findUnique({ where: { id: version.gradeId }, ...NAME })),
    site: version.siteId === null ? undefined : await nameIn(db.attendanceSite.findUnique({ where: { id: version.siteId }, ...NAME })),
    managerName: await nameIn(db.user.findUnique({ where: { id: version.managerId }, ...NAME })),
    employmentType: EMPLOYMENT_TYPES[version.employmentType],
    joiningDate: hrLetterDay(version.joiningDate),
    contractEndDate: version.contractEndsOn === null ? undefined : hrLetterDay(version.contractEndsOn),
    totalPay: formatHrPay(hrPayTotal(pay), pay.currency),
    offerExpiryDate: hrLetterDay(version.expiresOn),
    senderName: await nameIn(db.user.findUnique({ where: { id: by.senderId }, ...NAME }))
  };
}

const labelsOf = (names: readonly HrLetterPlaceholder[]) => names.map((n) => HR_LETTER_PLACEHOLDER_LABELS[n]).join(", ");

/** The letter as it will be sent, or a refusal that names what is missing or cannot be shown. */
export function freezeHrLetter(body: string, values: HrLetterValues): HrLetterPart[] {
  const { parts, missing } = fillHrLetter(body, values);
  if (missing.length > 0) throw new AppError(422, `The letter has no value for: ${labelsOf(missing)}. Fill it in, or take it out of the letter.`, { code: "HR_OFFER_LETTER_INCOMPLETE" });
  const used = (Object.keys(values) as Array<keyof HrLetterValues>).filter((k) => new RegExp(`\\{\\{\\s*${k}\\s*\\}\\}`).test(body));
  assertHrPdfTexts([["the letter", body], ...used.map((k) => [HR_LETTER_PLACEHOLDER_LABELS[k].toLocaleLowerCase("en"), values[k] ?? ""] as const)]);
  return parts;
}

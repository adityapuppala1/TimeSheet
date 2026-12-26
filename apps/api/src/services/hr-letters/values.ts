/** What fills a staff letter, and what a new one starts with (programme phase 5 D17, D18). */
import type { Prisma } from "@prisma/client";
import {
  HR_SKILL_CATEGORY_LABELS,
  HR_STAFF_LETTER_PLACEHOLDER_LABELS,
  fillHrStaffLetter,
  formatHrPay,
  hrOrgTextKey,
  hrPayTotal,
  type HrAddress,
  type HrLetterPart,
  type HrOfferPay,
  type HrSkillCategory,
  type HrStaffLetterList,
  type HrStaffLetterPlaceholder,
  type HrStaffLetterValues
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { auditTx } from "../audit.service.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { hrChecklistToday } from "../hr-checklists/run-views.js";
import { hrCompanyName } from "../hr-hiring/company.js";
import { openHrJoinerData } from "../hr-joining/secrets.js";
import { getHrJoiningSettings } from "../hr-joining/settings.js";
import type { HrJoiningPerson } from "../hr-joining/shared.js";
import { hrExitNoticeDaysOf } from "../hr-offboarding/exit-request-rules.js";
import { openHrOfferVersion } from "../hr-offers/secrets.js";
import { ipOf } from "../hr-organisation/org-shared.js";
import { exitDayOf } from "./exit-letters.js";
import { EMPLOYMENT_TYPES, hrLetterDay, isHrPdfText } from "../hr-offers/terms.js";

type Tx = Prisma.TransactionClient;

export const hrLetterText = (what: string) => new AppError(422, `The letter can only show letters of the Latin alphabet. Change this: ${what}.`, { code: "HR_LETTER_TEXT" });
/** Names the first text that cannot be shown. Never quotes it. */
export function assertHrLetterTexts(texts: ReadonlyArray<readonly [what: string, text: string]>): void {
  const bad = texts.find(([, text]) => !isHrPdfText(text));
  if (bad) throw hrLetterText(bad[0]);
}

export interface HrLetterFacts {
  code: string;
  personName: string;
  letterDate: Date;
  skillCategory: string | null;
  contractEndsOn: Date | null;
  confirmedOn: Date | null;
}

const addressText = (a: HrAddress | null | undefined) => (a ? [a.line1, a.line2, a.city, a.state, a.postalCode, a.country].filter(Boolean).join(", ") : undefined);

/** From the joiner's own details before the first day, from the HR profile after it. */
async function homeOf(db: Tx, person: HrJoiningPerson): Promise<{ parentName?: string; personAddress?: string }> {
  if (person.userId !== null) {
    const profile = await db.employeeProfile.findUnique({ where: { userId: person.userId }, select: { parentName: true, currentAddress: true } });
    return { parentName: profile?.parentName ?? undefined, personAddress: addressText(profile?.currentAddress as HrAddress | null | undefined) };
  }
  const row = await db.hrJoinerDetails.findUnique({ where: { preJoinerId: person.preJoinerId! }, select: { preJoinerId: true, dataEnc: true } });
  const data = row ? openHrJoinerData(row) : {};
  return { parentName: data.parentName, personAddress: addressText(data.currentAddress) };
}

const acceptedOffer = (db: Tx, person: HrJoiningPerson) =>
  person.preJoinerId === null ? null : db.hrOffer.findFirst({ where: { preJoinerId: person.preJoinerId, status: "ACCEPTED", erasedAt: null }, select: { id: true, version: true } });
async function acceptedVersion(db: Tx, person: HrJoiningPerson) {
  const offer = await acceptedOffer(db, person);
  return offer && db.hrOfferVersion.findUnique({ where: { offerId_version: { offerId: offer.id, version: offer.version } }, select: { id: true, version: true, letterName: true, gradeId: true, contractEndsOn: true } });
}

/** By the designation's own grade in the organisation's list, else by the accepted offer. */
async function gradeOf(db: Tx, person: HrJoiningPerson): Promise<string | undefined> {
  const text = person.designation === null ? null : await db.hrOrgText.findFirst({ where: { kind: "DESIGNATION", textKey: hrOrgTextKey(person.designation) }, select: { targetId: true } });
  const designation = text && (await db.hrDesignation.findUnique({ where: { id: text.targetId }, select: { gradeId: true } }));
  const gradeId = designation?.gradeId ?? (await acceptedVersion(db, person))?.gradeId;
  return gradeId ? (await db.hrGrade.findUnique({ where: { id: gradeId }, select: { name: true } }))?.name : undefined;
}

async function noticeDaysOf(db: Tx, person: HrJoiningPerson): Promise<number | null> {
  if (person.userId !== null) return hrExitNoticeDaysOf(db, person.userId);
  const settings = await db.hrmsSettings.findFirst({ select: { noticeDaysByType: true } });
  const days = person.employmentType === null ? undefined : (settings?.noticeDaysByType as Record<string, unknown> | null | undefined)?.[person.employmentType];
  return typeof days === "number" ? days : null;
}

/** Every placeholder's value as things are now; what is not known stays without one. */
export async function hrStaffLetterValues(db: Tx, person: HrJoiningPerson, letter: HrLetterFacts, pay: HrOfferPay | null, senderId: string): Promise<HrStaffLetterValues> {
  const settings = await getHrJoiningSettings(db);
  const sender = await db.user.findUnique({ where: { id: senderId }, select: { name: true, designation: true } });
  const manager = person.managerId === null ? null : await db.user.findUnique({ where: { id: person.managerId }, select: { name: true } });
  const site = person.siteId === null ? null : await db.attendanceSite.findUnique({ where: { id: person.siteId }, select: { name: true } });
  const user = person.userId === null ? null : await db.user.findUnique({ where: { id: person.userId }, select: { employeeCode: true } });
  const noticeDays = await noticeDaysOf(db, person);
  const lastDay = await exitDayOf(db, person.userId);
  const day = (d: Date | null) => (d === null ? undefined : hrLetterDay(d));
  return {
    ...(await homeOf(db, person)),
    personName: letter.personName,
    employeeCode: user?.employeeCode ?? undefined,
    companyName: await hrCompanyName(),
    companyAddress: settings.companyAddress || undefined,
    labourId: settings.labourId || undefined,
    letterCode: letter.code,
    letterDate: day(letter.letterDate),
    designation: person.designation ?? undefined,
    department: person.department ?? undefined,
    grade: await gradeOf(db, person),
    skillCategory: letter.skillCategory === null ? undefined : HR_SKILL_CATEGORY_LABELS[letter.skillCategory as HrSkillCategory],
    site: site?.name,
    managerName: manager?.name,
    employmentType: person.employmentType === null ? undefined : EMPLOYMENT_TYPES[person.employmentType],
    joiningDate: day(person.joiningDate),
    lastWorkingDay: day(lastDay),
    contractEndDate: day(letter.contractEndsOn),
    noticeDays: noticeDays === null ? undefined : String(noticeDays),
    totalPay: pay === null ? undefined : formatHrPay(hrPayTotal(pay), pay.currency),
    confirmedOn: day(letter.confirmedOn),
    senderName: sender?.name,
    senderTitle: sender?.designation ?? undefined
  };
}

/** A table without pay has no value either. */
export function fillHrLetterText(body: string, values: HrStaffLetterValues, pay: HrOfferPay | null): { parts: HrLetterPart[]; missing: HrStaffLetterPlaceholder[] } {
  const { parts, missing } = fillHrStaffLetter(body, values);
  return { parts, missing: pay === null && parts.some((p) => p.kind === "PAY_TABLE") ? [...missing, "payTable"] : missing };
}

/** The letter as it will be issued, or a refusal that names what is missing or cannot be shown. */
export function freezeHrStaffLetter(body: string, values: HrStaffLetterValues, pay: HrOfferPay | null): HrLetterPart[] {
  const { parts, missing } = fillHrLetterText(body, values, pay);
  if (missing.length > 0) {
    const names = missing.map((m) => HR_STAFF_LETTER_PLACEHOLDER_LABELS[m]).join(", ");
    throw new AppError(422, `The letter has no value for: ${names}. Fill it in, or take it out of the letter.`, { code: "HR_LETTER_INCOMPLETE" });
  }
  const used = (Object.keys(values) as Array<keyof HrStaffLetterValues>).filter((k) => new RegExp(String.raw`\{\{\s*${k}\s*\}\}`).test(body));
  assertHrLetterTexts([["the letter", body], ...used.map((k) => [HR_STAFF_LETTER_PLACEHOLDER_LABELS[k].toLocaleLowerCase("en"), values[k] ?? ""] as const), ["the names of the pay lines", (pay?.lines ?? []).map((l) => l.label).join("\n")]]);
  return parts;
}

type Suggested = HrStaffLetterList["options"]["suggested"];
const dayKey = (d: Date | null | undefined) => d?.toISOString().slice(0, 10) ?? null;

/** Showing the offer's pay is a reading of it, recorded as the offer's own page does. */
async function offeredPay(viewer: HrHiringActor, person: HrJoiningPerson, version: { id: string; version: number }): Promise<HrOfferPay | null> {
  const stored = await openHrOfferVersion(version.id);
  const offer = stored && (await prisma.hrOffer.findFirst({ where: { preJoinerId: person.preJoinerId }, select: { id: true, code: true } }));
  if (!stored || !offer) return null;
  await auditTx(prisma, viewer.id, "hr.offer_pay_viewed", "HrOffer", offer.id, { code: offer.code, version: version.version }, ipOf(viewer));
  return stored.pay;
}

export async function hrLetterSuggestions(viewer: HrHiringActor, person: HrJoiningPerson, seePay: boolean): Promise<Suggested> {
  const [version, profile, user] = await Promise.all([
    acceptedVersion(prisma, person),
    person.userId === null ? null : prisma.employeeProfile.findUnique({ where: { userId: person.userId }, select: { skillCategory: true } }),
    person.userId === null ? null : prisma.user.findUnique({ where: { id: person.userId }, select: { probationConfirmedAt: true } })
  ]);
  return {
    personName: version?.letterName ?? person.name,
    skillCategory: (profile?.skillCategory as HrSkillCategory | null | undefined) ?? null,
    contractEndsOn: dayKey(version?.contractEndsOn),
    // A moment, not a day: the workspace's own day of it.
    confirmedOn: user?.probationConfirmedAt ? hrChecklistToday(user.probationConfirmedAt) : null,
    pay: version && seePay ? await offeredPay(viewer, person, version) : null
  };
}

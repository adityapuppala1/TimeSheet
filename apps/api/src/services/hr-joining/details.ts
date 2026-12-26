/** Saving what a joiner fills in (programme phase 5 D7, D8). The joiner's row FOR UPDATE is held by the caller. */
import { Prisma } from "@prisma/client";
import { HR_JOINER_FIELD_LABELS, type HrJoinerDetailsInput, type HrJoinerField, type HrJoinerRules } from "@timesheet/shared";
import { AppError } from "../../middleware/error.js";
import { normalizePhoneNumber } from "../../utils/phone.js";
import { hrChecklistToday } from "../hr-checklists/run-views.js";
import { openHrJoinerData, sealHrJoinerData, type HrJoinerData } from "./secrets.js";
import { hrGivenFields, type HrAskedAgain } from "./steps.js";

type Tx = Prisma.TransactionClient;

/** `message` never repeats a value. */
export const hrJoiningForm = (message: string, field?: string) => new AppError(422, message, { code: "HR_JOINING_FORM", ...(field === undefined ? {} : { details: { field } }) });

/** What the schema cannot know: the joiner's rules, today, and the phone numbers' own check. */
export function checkedHrJoinerInput(input: HrJoinerDetailsInput, rules: HrJoinerRules): HrJoinerDetailsInput {
  const sent = (Object.keys(input) as HrJoinerField[]).filter((f) => input[f] !== undefined);
  const unasked = sent.find((f) => rules.fields[f] === "OFF");
  if (unasked) throw hrJoiningForm(`${HR_JOINER_FIELD_LABELS[unasked]} is not asked for. Reload the page.`, unasked);
  if (input.dateOfBirth && input.dateOfBirth >= hrChecklistToday()) throw hrJoiningForm("A date of birth can't be in the future.", "dateOfBirth");
  if (!input.emergencyContacts) return input;
  const emergencyContacts = input.emergencyContacts.map((contact, i) => {
    const phone = normalizePhoneNumber(contact.phone);
    if (!phone.ok) throw hrJoiningForm(phone.message, `emergencyContacts.${i}.phone`);
    return { ...contact, phone: phone.e164 };
  });
  return { ...input, emergencyContacts };
}

/** null and an empty list clear a field. */
function merged(before: HrJoinerData, input: HrJoinerDetailsInput): HrJoinerData {
  const entries = Object.entries({ ...before, ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) });
  return Object.fromEntries(entries.filter(([, v]) => v !== null && !(Array.isArray(v) && v.length === 0))) as HrJoinerData;
}

export async function writeHrJoinerData(tx: Tx, preJoinerId: string, data: HrJoinerData): Promise<void> {
  const row = { dataEnc: sealHrJoinerData(preJoinerId, data), given: hrGivenFields(data) };
  await tx.hrJoinerDetails.upsert({ where: { preJoinerId }, create: { preJoinerId, ...row, state: "OPEN" }, update: row, select: { preJoinerId: true } });
}

export async function readHrJoinerData(tx: Tx, preJoinerId: string): Promise<HrJoinerData> {
  const row = await tx.hrJoinerDetails.findUnique({ where: { preJoinerId }, select: { preJoinerId: true, dataEnc: true } });
  return row ? openHrJoinerData(row) : {};
}

const sameAccount = (a: HrJoinerData["bank"], b: HrJoinerData["bank"]) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Whether a bank account that was there became another one: the joiner is told by mail (D7). */
export async function saveHrJoinerDataTx(tx: Tx, preJoinerId: string, input: HrJoinerDetailsInput, asked: HrAskedAgain | null): Promise<{ fields: string[]; bankChanged: boolean }> {
  const before = await readHrJoinerData(tx, preJoinerId);
  const next = merged(before, input);
  await writeHrJoinerData(tx, preJoinerId, next);
  const given = new Set<string>(hrGivenFields(next));
  const left = Object.fromEntries(Object.entries(asked ?? {}).filter(([field]) => !given.has(field)));
  if (Object.keys(left).length !== Object.keys(asked ?? {}).length) await tx.hrJoinerPortal.update({ where: { preJoinerId }, data: { again: Object.keys(left).length > 0 ? left : Prisma.DbNull }, select: { preJoinerId: true } });
  return { fields: Object.keys(input).filter((k) => input[k as HrJoinerField] !== undefined), bankChanged: before.bank !== undefined && !sameAccount(before.bank, next.bank) };
}

/** Pure: one row of a pay file (programme phase 8 D19). The messages never repeat what the file says. */
import { hrPaySchema, type HrPay, type HrPayCurrency, type HrPayLoadInput } from "@timesheet/shared";

/** "12,00,000" or "1200000". null: anything else, a decimal point and a minus included. Empty counts as 0. */
export function payFileAmount(text: string): number | null {
  const clean = text.trim();
  if (clean === "") return 0;
  if (!/^\d[\d,]*$/.test(clean)) return null;
  const amount = Number(clean.replaceAll(",", ""));
  return Number.isSafeInteger(amount) ? amount : null;
}

export function payFileDay(text: string): string | null {
  const day = text.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const date = new Date(`${day}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === day ? day : null;
}

export interface PayFilePerson {
  userId: string;
  joinDate: string | null;
  hasPay: boolean;
  inReview: boolean;
  own: boolean;
}
export type PlannedPay = { userId: string; effectiveFrom: string; pay: HrPay };

function personProblem(person: PayFilePerson | undefined): string | null {
  if (!person) return "No active person has this work email or employee code.";
  if (person.own) return "This is your own pay. A colleague has to load it.";
  if (person.hasPay) return "This person has a pay record already. Change it on their page.";
  return person.inReview ? "This person is in this load already." : null;
}

/** The planned line, or why the row cannot go in. */
export function planPayRow(row: HrPayLoadInput["rows"][number], parts: HrPayLoadInput["parts"], currency: HrPayCurrency, person: PayFilePerson | undefined, latest: string): PlannedPay | string {
  const problem = personProblem(person);
  if (problem !== null) return problem;
  const day = payFileDay(row.effectiveFrom);
  if (day === null) return "Write the first day as 2026-12-31.";
  if (day > latest) return "The first day is more than a year away.";
  if (person!.joinDate !== null && day < person!.joinDate) return "The first day is before the joining date.";
  if (row.amounts.length !== parts.length) return "This row does not have one amount for each pay column.";
  const amounts = row.amounts.map(payFileAmount);
  if (amounts.includes(null)) return "Write amounts as whole numbers for the year, without decimals.";
  const pay = hrPaySchema.safeParse({ currency, lines: parts.map((p, i) => ({ label: p.label, basic: p.basic, amount: amounts[i] })) });
  if (!pay.success) return pay.error.issues[0].message;
  return { userId: person!.userId, effectiveFrom: day, pay: pay.data };
}

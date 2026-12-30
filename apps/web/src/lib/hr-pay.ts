/** Pure sums and words of the pay screens. Money is whole numbers only: a decimal point is refused, never cut off. */
import { HR_EXCLUDED_PARTS_TEXT, hrPayTotal, formatHrPayChange, hrPayBasic, hrPayChange, type HrPay, type HrPayComponent, type HrPersonPay } from "@timesheet/shared";
import { wholeAmount } from "./hr-offers";
import { payText } from "./hr-pay-text";

export interface PayLineText {
  label: string;
  basic: boolean;
  text: string;
}

const group = (amount: number, currency: HrPay["currency"]) => new Intl.NumberFormat(currency === "INR" ? "en-IN" : "en-US").format(amount);

/** Empty is nothing paid for that part; anything that is not a whole number is -1, which the schema refuses. */
export const typedAmount = (text: string) => (text.trim() === "" ? 0 : wholeAmount(text));
export const payFrom = (currency: HrPay["currency"], lines: readonly PayLineText[]): HrPay => ({ currency, lines: lines.map((l) => ({ label: l.label, basic: l.basic, amount: typedAmount(l.text) })) });
export const badAmount = (lines: readonly PayLineText[]) => lines.some((l) => typedAmount(l.text) < 0);
/** What can be added up so far. */
export const soFar = (lines: readonly PayLineText[]) => lines.map((l) => ({ label: l.label, basic: l.basic, amount: Math.max(0, typedAmount(l.text)) }));

/** The workspace's parts in the order of its settings, at 0 when this pay has none, then the parts that only this pay has. */
export function allParts(components: readonly HrPayComponent[], pay: Pick<HrPay, "lines">): HrPay["lines"] {
  const own = new Map(pay.lines.map((l) => [l.label, l]));
  const named = new Set(components.map((c) => c.label));
  return [...components.map((c) => own.get(c.label) ?? { label: c.label, basic: c.basic, amount: 0 }), ...pay.lines.filter((l) => !named.has(l.label))];
}
export function startLines(components: readonly HrPayComponent[], pay: HrPay | null): PayLineText[] {
  if (!pay) return components.map((c) => ({ label: c.label, basic: c.basic, text: "" }));
  return allParts(components, pay).map((l) => ({ label: l.label, basic: l.basic, text: group(l.amount, pay.currency) }));
}
/** Parts left at nothing are not stored. */
export const paidLines = (pay: HrPay): HrPay => ({ ...pay, lines: pay.lines.filter((l) => l.amount !== 0) });

const sorted = (pay: HrPay) => JSON.stringify(paidLines(pay).lines.map((l) => [l.label, l.basic, l.amount] as const).sort(([a], [b]) => a.localeCompare(b)));
/** Whatever the order of the parts. */
export const samePay = (a: HrPay, b: HrPay) => a.currency === b.currency && sorted(a) === sorted(b);

export const currentRecord = (person: HrPersonPay) => person.records.find((r) => r.state === "CURRENT") ?? null;

export function changeText(change: number | null): string {
  if (change === null) return "";
  return change > 0 ? `+${formatHrPayChange(change)}` : formatHrPayChange(change);
}

export const changeAgainst = (now: HrPay | null, next: Pick<HrPay, "lines">) => (now ? hrPayChange(hrPayTotal(now), hrPayTotal(next)) : null);

export function basicWarning(pay: Pick<HrPay, "lines">, minPercent: number, after: string): { head: string; rest: string } | null {
  const basic = hrPayBasic(pay, minPercent);
  if (basic.ok || basic.total === 0) return null;
  const why = basic.percent < 50 ? HR_EXCLUDED_PARTS_TEXT : `Your setting asks for at least ${minPercent}%.`;
  return { head: `Basic pay and dearness allowance are ${basic.percent}% of the total.`, rest: `${why} ${after}` };
}

export const money = (amount: number, currency: HrPay["currency"]) => payText(amount, currency);

/** "Over by ₹1,00,000" or "₹50,000 left": the budget against what the raises add in a year. */
export function budgetLine(m: { budget: number | null; cost: number; left: number | null; over: boolean }, currency: HrPay["currency"]): string {
  if (m.budget === null) return "No budget set";
  const left = m.left ?? m.budget - m.cost;
  return m.over ? `Over by ${money(Math.abs(left), currency)}` : `${money(left, currency)} left`;
}

/** A raise typed as "8.5" in hundredths of a percent; null when it is not a number above zero with two places at most. */
export function raiseHundredths(text: string): number | null {
  const found = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!found) return null;
  const value = Number(found[1]) * 100 + Number((found[2] ?? "").padEnd(2, "0"));
  return value > 0 ? value : null;
}

/** "Vikram Menon, Meera Joshi or Farah Ali". Empty for nobody. */
export function eitherName(people: ReadonlyArray<{ name: string }>): string {
  const names = people.map((p) => p.name);
  if (names.length < 2) return names.join("");
  return `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;
}

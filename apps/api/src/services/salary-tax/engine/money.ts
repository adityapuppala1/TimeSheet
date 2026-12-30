/**
 * Exact money. An amount is a whole number of paise in a bigint; a value between two paise is an exact fraction. No number of type
 * `number` ever holds money, a rate or a share, so nothing can drift. Rounding happens only where a rule names it.
 */
import { PayrollStop } from "./errors.js";

/** Whole paise. */
// eslint-disable-next-line sonarjs/redundant-type-aliases -- names the concept at every call site
export type Paise = bigint;

/** An exact fraction with a positive denominator, always in lowest terms. */
export interface Fraction {
  readonly n: bigint;
  readonly d: bigint;
}

const abs = (v: bigint) => (v < 0n ? -v : v);
function gcd(a: bigint, b: bigint): bigint {
  let [x, y] = [abs(a), abs(b)];
  while (y !== 0n) [x, y] = [y, x % y];
  return x;
}

export function fraction(n: bigint, d = 1n): Fraction {
  if (d === 0n) throw new PayrollStop("INPUT_INVALID", "A share can't be divided by zero.");
  const sign = d < 0n ? -1n : 1n;
  const by = gcd(n, d) || 1n;
  return { n: (sign * n) / by, d: (sign * d) / by };
}

export const ZERO: Fraction = { n: 0n, d: 1n };
export const add = (a: Fraction, b: Fraction): Fraction => fraction(a.n * b.d + b.n * a.d, a.d * b.d);
export const subtract = (a: Fraction, b: Fraction): Fraction => fraction(a.n * b.d - b.n * a.d, a.d * b.d);
export const multiply = (a: Fraction, b: Fraction): Fraction => fraction(a.n * b.n, a.d * b.d);
export const divide = (a: Fraction, b: Fraction): Fraction => fraction(a.n * b.d, a.d * b.n);
export const compare = (a: Fraction, b: Fraction): number => {
  const gap = a.n * b.d - b.n * a.d;
  if (gap === 0n) return 0;
  return gap > 0n ? 1 : -1;
};
export const smaller = (a: Fraction, b: Fraction): Fraction => (compare(a, b) <= 0 ? a : b);
export const sumFractions = (all: readonly Fraction[]): Fraction => all.reduce(add, ZERO);
export const sum = (all: readonly Paise[]): Paise => all.reduce((total, v) => total + v, 0n);
export const least = (first: Paise, ...rest: readonly Paise[]): Paise => rest.reduce((low, v) => (v < low ? v : low), first);
export const most = (first: Paise, ...rest: readonly Paise[]): Paise => rest.reduce((high, v) => (v > high ? v : high), first);
export const atLeastZero = (v: Paise): Paise => (v < 0n ? 0n : v);

export const ROUNDING_MODES = ["HALF_UP", "UP", "DOWN"] as const;
/** HALF_UP: half and more goes up. UP: any part goes up. DOWN: any part is dropped. `unit` is in rupees: "0.01", "1" or "10". */
export interface Rounding {
  unit: string;
  mode: (typeof ROUNDING_MODES)[number];
}

/** Rounds away from or towards zero in the same way for a correction downwards, so that a correction undoes what it corrects. */
export function round(value: Fraction, rounding: Rounding): Paise {
  const unit = rupees(rounding.unit);
  if (unit <= 0n) throw new PayrollStop("RULE_INVALID", "A rounding unit must be above zero.");
  const size = abs(value.n);
  const step = value.d * unit;
  const whole = size / step;
  const rest = size % step;
  const up = rounding.mode === "UP" ? rest > 0n : rounding.mode === "HALF_UP" && rest * 2n >= step;
  const rounded = (up ? whole + 1n : whole) * unit;
  return value.n < 0n ? -rounded : rounded;
}

const AMOUNT = /^(\d{1,13})(?:\.(\d{1,2}))?$/;
/** "25000" or "1250.50" to paise. Never a sign, a comma or an exponent. */
export function rupees(text: string): Paise {
  const parts = AMOUNT.exec(text);
  if (parts === null) throw new PayrollStop("RULE_INVALID", "An amount must be written like 25000 or 1250.50.");
  return BigInt(parts[1]) * 100n + BigInt((parts[2] ?? "").padEnd(2, "0"));
}

const RATE = /^(\d{1,4})(?:\.(\d{1,6}))?(?:\/(\d{1,4}))?$/;
/** A percent as an exact share: "8.33" is 833/10000 and "25/3" (eight and one-third) is 1/12. */
export function percent(text: string): Fraction {
  const parts = RATE.exec(text);
  if (parts === null || (parts[2] !== undefined && parts[3] !== undefined)) throw new PayrollStop("RULE_INVALID", "A percent must be written like 12, 8.33 or 25/3.");
  const decimals = parts[2] ?? "";
  return fraction(BigInt(parts[1] + decimals), 10n ** BigInt(decimals.length) * BigInt(parts[3] ?? "1") * 100n);
}

/** A percent for people: "10" and "8.33" as they are written, "25/3" as "8.33". Never for a calculation. */
export function showPercent(text: string): string {
  if (!text.includes("/")) return text;
  const hundredths = percent(text);
  const shown = round(fraction(hundredths.n * 10_000n, hundredths.d), { unit: "0.01", mode: "HALF_UP" });
  const [whole, cents] = [shown / 100n, shown % 100n];
  if (cents === 0n) return whole.toString();
  const rest = cents.toString().padStart(2, "0");
  return `${whole}.${rest.endsWith("0") ? rest.slice(0, 1) : rest}`;
}

/** 1733333n is "17,333.33": Indian grouping, always two decimals. */
export function showRupees(amount: Paise): string {
  const size = abs(amount);
  const whole = (size / 100n).toString();
  const last = whole.slice(-3);
  const head = whole.slice(0, -3);
  const pairs: string[] = [];
  for (let end = head.length; end > 0; end -= 2) pairs.unshift(head.slice(Math.max(0, end - 2), end));
  return `${amount < 0n ? "-" : ""}${[...pairs, last].join(",")}.${(size % 100n).toString().padStart(2, "0")}`;
}

/** For an explanation: exact amounts as they are, others shortened to two decimals and marked "about". */
export function showValue(value: Fraction): string {
  const shown = round(value, { unit: "0.01", mode: "HALF_UP" });
  return shown * value.d === value.n ? showRupees(shown) : `about ${showRupees(shown)}`;
}

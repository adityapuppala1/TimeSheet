/** Money of expense claims (programme phase 7 D22): decimal strings and whole minor units, never a JS float. */
import type { Prisma } from "@prisma/client";
import { hrCurrencyDigits, hrMoneyFromMinor, hrMoneyToMinor } from "@timesheet/shared";

type Dec = Prisma.Decimal;

/** A stored amount, as the contracts write it. */
export const moneyText = (amount: Dec, currency: string): string => amount.toFixed(hrCurrencyDigits(currency));
export const moneyOrNull = (amount: Dec | null, currency: string): string | null => (amount === null ? null : moneyText(amount, currency));

/** 83.25000000 -> "83.25", 2.0 -> "2". Never an exponent. */
export function decimalText(value: Dec, digits: number): string {
  const [whole, part = ""] = value.toFixed(digits).split(".");
  let end = part.length;
  while (part[end - 1] === "0") end -= 1;
  return end === 0 ? whole : `${whole}.${part.slice(0, end)}`;
}

/** What DECIMAL(16,3) holds, far above any claim. */
const MAX_WHOLE = BigInt("9999999999999");
export const fitsMoneyColumn = (amount: string): boolean => BigInt(amount.split(".")[0]) <= MAX_WHOLE;

/** "₹4,500.00", for a sentence. Intl reads the text exactly; no float is made of it. */
export function showMoney(amount: string, currency: string): string {
  try {
    return new Intl.NumberFormat("en-IN", { style: "currency", currency, currencyDisplay: "narrowSymbol" }).format(amount as unknown as number);
  } catch {
    return `${currency} ${amount}`;
  }
}

export interface CurrencySum {
  currency: string;
  minor: bigint;
  claims: number;
}
export const sumText = ({ currency, minor }: Pick<CurrencySum, "currency" | "minor">): string => hrMoneyFromMinor(minor, currency);

/** Adds amounts by key and currency: two currencies never meet. Largest first within a currency. */
export class MoneyGroups<K> {
  private readonly sums = new Map<string, CurrencySum & { key: K }>();

  add(id: string, key: K, currency: string, amount: string): void {
    const at = `${currency}:${id}`;
    const sum = this.sums.get(at) ?? { key, currency, minor: BigInt(0), claims: 0 };
    this.sums.set(at, { ...sum, minor: sum.minor + hrMoneyToMinor(amount, currency), claims: sum.claims + 1 });
  }

  list(): Array<CurrencySum & { key: K }> {
    return [...this.sums.values()].sort((a, b) => a.currency.localeCompare(b.currency) || Number(b.minor > a.minor) - Number(b.minor < a.minor));
  }
}

/**
 * Pure: the accounting journal of one approved month. Every line of every result is booked under one group, each group on the account the
 * company has approved. Debits and credits are equal to the paisa, or there is no journal.
 */
import { hrSalaryJournalGroups, type HrSalaryAccounts, type HrSalaryJournalGroup } from "@timesheet/shared";
import { lastDay, type AmountLine, type MonthResult, type Paise } from "../salary-tax/engine/index.js";
import { payrollMonthLabel } from "../payroll-month-guard.service.js";
import { salaryState } from "./core.js";

export interface JournalLine {
  group: HrSalaryJournalGroup;
  day: string;
  account: string;
  text: string;
  debit: Paise;
  credit: Paise;
}
type Starts = ReadonlyArray<[start: string, group: HrSalaryJournalGroup]>;
const PAID_OUT: Starts = [["PAY:", "PAY"], ["ONCE:", "ONCE"], ["BENEFIT_ALLOWANCE:", "BENEFIT_ALLOWANCE"], ["ARREARS_", "ARREARS"], ["EXPENSE:", "EXPENSES"], ["RETURN:", "RETURNED"], ["LEAVE_ENCASHMENT_", "LEAVE_ENCASHMENT"], ["GRATUITY_", "GRATUITY"], ["NOTICE_PAY", "NOTICE_PAY"]];
/** Loans are booked apart: their interest is income, the rest pays the loan back. */
const TAKEN: Starts = [["PF_EMPLOYEE", "PF_PAYABLE"], ["ESI_EMPLOYEE", "ESI_PAYABLE"], ["PROFESSIONAL_TAX", "PROFESSIONAL_TAX_PAYABLE"], ["WELFARE_FUND_EMPLOYEE", "WELFARE_PAYABLE"], ["INCOME_TAX", "INCOME_TAX_PAYABLE"], ["RECOVERY:", "RECOVERIES"], ["OWED_BACK:", "OWED_BACK"], ["OVERPAID_", "OVERPAID"], ["BENEFIT_SHARE:", "BENEFIT_SHARES"], ["LOAN:", "LOANS"], ["NOTICE_SHORT", "NOTICE_SHORT"]];
const EMPLOYER: ReadonlyArray<[start: string, cost: HrSalaryJournalGroup, payable: HrSalaryJournalGroup]> = [["PF_", "EMPLOYER_PF", "PF_PAYABLE"], ["ESI_EMPLOYER", "EMPLOYER_ESI", "ESI_PAYABLE"], ["WELFARE_FUND_EMPLOYER", "EMPLOYER_WELFARE", "WELFARE_PAYABLE"]];

/** A line the program doesn't know how to book stops the journal: leaving it out would still look balanced. */
const unknown = (code: string) => salaryState(`The journal doesn't know how to book a line of this month (${code.split(":")[0]}).`);
const find = <T extends readonly [string, ...unknown[]]>(list: readonly T[], { code }: AmountLine): T => {
  const found = list.find(([start]) => code.startsWith(start));
  if (!found) throw unknown(code);
  return found;
};

/** What each group comes to, on its usual side. */
export function journalSums(results: readonly MonthResult[]): Map<HrSalaryJournalGroup, Paise> {
  const sums = new Map<HrSalaryJournalGroup, Paise>();
  const add = (group: HrSalaryJournalGroup, amount: Paise) => sums.set(group, (sums.get(group) ?? 0n) + amount);
  for (const r of results) {
    for (const l of [...r.earnings, ...r.expenses, ...r.returned]) add(find(PAID_OUT, l)[1], l.amount);
    for (const l of r.deductions) add(find(TAKEN, l)[1], l.amount);
    for (const l of r.employerCosts) {
      const [, cost, payable] = find(EMPLOYER, l);
      add(cost, l.amount);
      add(payable, l.amount);
    }
    for (const l of r.loans) {
      add("LOANS", -l.interest);
      add("LOAN_INTEREST", l.interest);
    }
    add("OWED", r.owed);
    add("ROUNDING", r.rounding);
    add("NET_PAY", r.netPay);
  }
  return sums;
}

export function journalOf(month: string, results: readonly MonthResult[], accounts: HrSalaryAccounts): JournalLine[] {
  const sums = journalSums(results);
  const used = (Object.keys(hrSalaryJournalGroups) as HrSalaryJournalGroup[]).filter((g) => (sums.get(g) ?? 0n) !== 0n);
  // Accounts approved before OWED_BACK existed don't have it at all.
  const accountOf = (g: HrSalaryJournalGroup): string => (accounts[g] ?? "") || (g === "OWED_BACK" ? accounts.OWED : "");
  const without = used.filter((g) => accountOf(g) === "");
  if (without.length > 0) throw salaryState(`The set-up has no account for: ${without.map((g) => hrSalaryJournalGroups[g].label).join("; ")}.`);
  const lines = used.map((group): JournalLine => {
    const amount = sums.get(group)!;
    const { label, side } = hrSalaryJournalGroups[group];
    const size = amount < 0n ? -amount : amount;
    const debit = (side === "DEBIT") === amount > 0n;
    return { group, day: lastDay(month), account: accountOf(group), text: `${label}, ${payrollMonthLabel(month)}`, debit: debit ? size : 0n, credit: debit ? 0n : size };
  });
  const [debit, credit] = [lines.reduce((t, l) => t + l.debit, 0n), lines.reduce((t, l) => t + l.credit, 0n)];
  if (debit !== credit) throw salaryState("Debits and credits of this month are not equal, so there is no journal. Tell whoever looks after the server.");
  return lines;
}

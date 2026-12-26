/** The fixed checks beside an offer's pay (programme phase 4 D15). Rules, not AI, and a warning only: none stops an offer. */
import { formatHrPay, hrPayBasic, hrPayTotal, type HrOfferCheck, type HrOfferPay, type HrPayRange } from "@timesheet/shared";
import { HR_DAY_MS } from "../hr-hiring/job-shared.js";

export interface HrOfferCheckFacts {
  pay: HrOfferPay;
  budget: HrPayRange | null;
  /** 0 = no minimum. */
  minBasicPercent: number;
  noticeDays: number | null;
  joiningDate: Date;
  today: Date;
}

/** null: nothing to compare with. */
export function isWithinHrBudget(pay: HrOfferPay, budget: HrPayRange | null): boolean | null {
  if (budget === null || budget.currency !== pay.currency) return null;
  const total = hrPayTotal(pay);
  return total >= budget.min && total <= budget.max;
}

function basicShare({ pay, minBasicPercent }: HrOfferCheckFacts): HrOfferCheck[] {
  if (minBasicPercent === 0) return [];
  const { percent, ok } = hrPayBasic(pay, minBasicPercent);
  // Rounded down, so that 49.6 never reads as the 50 it has not reached.
  const verdict = ok ? "meets your setting" : `is less than the ${minBasicPercent}% in your settings`;
  return [{ kind: "BASIC_SHARE", ok, text: `Basic pay is ${percent}% of the total, which ${verdict}.` }];
}

function budgetRange({ pay, budget }: HrOfferCheckFacts): HrOfferCheck[] {
  const ok = isWithinHrBudget(pay, budget);
  if (budget === null || ok === null) return [];
  const range = `${formatHrPay(budget.min, budget.currency)} to ${formatHrPay(budget.max, budget.currency)}`;
  return [{ kind: "BUDGET", ok, text: `The total is ${ok ? "within" : "outside"} the budget range of the requisition, ${range}.` }];
}

function noticePeriod({ noticeDays, joiningDate, today }: HrOfferCheckFacts): HrOfferCheck[] {
  if (noticeDays === null) return [];
  const ok = today.getTime() + noticeDays * HR_DAY_MS <= joiningDate.getTime();
  const notice = noticeDays === 1 ? "1 day" : `${noticeDays} days`;
  return [{ kind: "NOTICE_PERIOD", ok, text: `Their notice period is ${notice}, which ${ok ? "ends by" : "ends after"} the joining date if they resign today.` }];
}

export const hrOfferChecks = (facts: HrOfferCheckFacts): HrOfferCheck[] => [...basicShare(facts), ...budgetRange(facts), ...noticePeriod(facts)];

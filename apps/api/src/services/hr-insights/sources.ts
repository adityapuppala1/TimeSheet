/** Phase 8 owns the numbers of leavers and final settlements. This is the only file here that knows where they come from (D13). */
import { hrHalfYearMonths } from "@timesheet/shared";
import { getExitAttritionTenths, getExitLeavers, getSettlementMonths, getSettlementsDue, type ExitPeople } from "../hr-exit-work/numbers.js";

/** The twelve months that end with this half year, small groups hidden by phase 8. */
export const exitLeaversOf = (half: string, withReasons: boolean) => getExitLeavers(hrHalfYearMonths(half).to, withReasons);
export const attritionTenthsOf = (half: string, read: ExitPeople): Promise<number | null> => getExitAttritionTenths(hrHalfYearMonths(half).to, read);
export const settlementsDue = getSettlementsDue;
export const settlementMonths = getSettlementMonths;

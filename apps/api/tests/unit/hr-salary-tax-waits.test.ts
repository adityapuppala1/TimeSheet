/** Tax from an earlier employer that nobody has checked, when no approved entry can say what is much. */
import { expect, it } from "vitest";
import { HR_SALARY_TAX_UNLIKELY } from "@timesheet/shared";
import { countedTax, waitingWhy, type EmployerLine } from "../../src/services/hr-salary/tax-record.js";

const line = (taxDeducted: string): EmployerLine => ({ id: "a", state: "WAITING", details: { employer: "Example Mills", from: "2026-04-01", to: "2026-04-30", taxable: "100000", professionalTax: "0", taxDeducted }, decision: null, decidedById: null, decidedAt: null, replacesId: null, releasedById: null, changeRefused: null });
const record = (taxDeducted: string) => ({ regime: "NEW" as const, claims: [], previous: [line(taxDeducted)], leaving: [], withdrawn: { claims: [], previous: [] } });
const none = { NEW: null, OLD: null };

it("one rupee waits, and the salary there counts", () => {
  expect([...waitingWhy(record("1"), none)]).toEqual([["a", HR_SALARY_TAX_UNLIKELY]]);
  expect(countedTax(record("1"), none, false)).toMatchObject({ previousEmployer: { taxable: 10_000_000n, taxDeducted: 0n }, held: true });
});
it("no tax there has nothing to wait for", () => {
  expect([...waitingWhy(record("0"), none)]).toEqual([]);
});

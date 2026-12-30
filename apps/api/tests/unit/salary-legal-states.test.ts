/** Set-up names the states whose people can't be worked out, and never sends anybody to the owner for rules the program doesn't have. */
import { expect, it } from "vitest";
import { HR_SALARY_LEGAL_WHO } from "@timesheet/shared";
import { EXAMPLE_RULES } from "../fixtures/payroll-example-rules.js";
import { leavingStop, legalStatesMissing, legalStop, yearWarning } from "../../src/services/salary-tax/legal-gaps.js";

it("says that a state is not known yet, by its name", () => {
  const [text] = legalStatesMissing([], "2026-12", ["IN-KL"]);
  expect(text).toBe("People in Kerala can't be worked out. Salary and tax knows the rules of these states so far: Telangana, Karnataka, Maharashtra.");
});
it("says who approves the rules of a state it knows", () => {
  const [text] = legalStatesMissing([], "2026-12", ["IN-KA"]);
  expect(text).toContain("People in Karnataka can't be worked out for December 2026");
  expect(text).toContain(HR_SALARY_LEGAL_WHO);
});

const rules = EXAMPLE_RULES.map((r) => ({ ...r, approval: { state: "APPROVED", approvedBy: "Test Professional", approvedOn: "2026-04-01" } })) as Parameters<typeof legalStop>[0];
const answered = (follows: string) => [...rules, { ...rules[0]!, id: "YEAR", kind: "TAX_YEAR_OF_PAY", scope: "IN", from: "2027-03-01", to: null, values: { follows } }] as Parameters<typeof legalStop>[0];
const sameMonth = (month: string) => month;
it("the salary of March, paid in the next tax year, needs to be told its year, and February to know whether it is the last", () => {
  for (const month of ["2026-04", "2026-05", "2026-10", "2026-11", "2026-12", "2027-01"]) expect(legalStop(rules, month), month).toBeNull();
  const text = legalStop(rules, "2027-03");
  expect(text).toBe(`The salary of March 2027 is paid in April 2027, in another tax year. No approved legal rule says which of the two years its tax belongs to, so it can't be worked out yet. Missing: Tax year of pay (all of India). ${HR_SALARY_LEGAL_WHO}`);
  expect(legalStop(rules, "2027-02")).toBe(`The salary of March 2027 is paid in April 2027, in another tax year, and no approved legal rule says which of the two years its tax belongs to. Without the answer February 2027 can't be worked out: it may be the last salary of its tax year, and then all the tax that is left is due. Missing: Tax year of pay (all of India). ${HR_SALARY_LEGAL_WHO}`);
  expect(legalStop(answered("SALARY_MONTH"), "2027-02")).toBeNull();
  // Paid in the same month there is no question.
  for (const month of ["2027-02", "2027-03"]) expect(legalStop(rules, month, sameMonth)).toBeNull();
});
it("a final settlement needs its three rules on the last working day, and names each that isn't approved", () => {
  expect(leavingStop(rules, "2026-10-15")).toBeNull();
  const without = (kind: string) => leavingStop(rules.filter((r) => r.kind !== kind), "2026-10-15");
  expect(without("LEAVING_PAY_DAYS")).toBe(`A final settlement can't be worked out for this last working day. These legal rules are not approved: Days to pay on leaving (all of India). ${HR_SALARY_LEGAL_WHO}`);
  for (const kind of ["GRATUITY", "EXIT_EXEMPTIONS"]) expect(without(kind)).toContain("A final settlement can't be worked out");
  // The rule begins on 21 November 2025.
  expect(leavingStop(rules, "2025-11-20")).toContain("Days to pay on leaving");
});
it("the set-up warns from April to January, and not once it is answered", () => {
  for (const month of ["2026-04", "2026-12", "2027-01"]) expect(yearWarning(rules, month), month).toEqual([expect.stringContaining("February 2027 and March 2027 can't be worked out before it is answered.")]);
  // Those two stop, with their own sentence.
  for (const month of ["2027-02", "2027-03"]) expect(yearWarning(rules, month)).toEqual([]);
  expect(yearWarning(answered("PAYMENT_DAY"), "2026-04")).toEqual([]);
  expect(yearWarning(rules, "2026-04", sameMonth)).toEqual([]);
});

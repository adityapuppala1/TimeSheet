/** What a run says about a person beside the figures, and the last month of the tax year. EXAMPLE rules. */
import { describe, expect, it, vi } from "vitest";
import type { MonthFacts, PersonFacts } from "../../src/services/hr-salary/gather.js";
import type { Before } from "../../src/services/hr-salary/result.js";
import { correctionBetween } from "../../src/services/salary-tax/engine/corrections.js";
import { calculateMonth, type MonthInput } from "../../src/services/salary-tax/engine/month.js";
import { exampleBook } from "../fixtures/payroll-example-rules.js";
import { monthInput, part, taxFacts } from "../fixtures/payroll-example-month.js";

vi.mock("../../src/config/prisma.js", () => ({ prisma: {} }));
vi.mock("../../src/config/control-prisma.js", () => ({ controlPrisma: {} }));
const { monthsClosed } = await import("../../src/services/hr-salary/gather.js");
const { figuresOf, hasPayslip, ownFigures, workOut } = await import("../../src/services/hr-salary/result.js");

const facts = { book: exampleBook(), setup: { policy: () => ({ changePercent: 20 }) } } as unknown as MonthFacts;
const flags = (over: Partial<MonthInput>, about: Partial<PersonFacts["about"]> = {}, last: object | null = null) => {
  const input = monthInput(over);
  const p: PersonFacts = { userId: "u", input, refusal: null, uses: { items: [], corrections: [], batches: [] }, about: { bank: "b", pay: ["p"], payFrom: "2020-01-01", joinedOn: input.joinedOn, lastWorkingDay: input.lastWorkingDay, opening: false, lastBank: null, ...about } };
  return new Map(workOut(facts, p, last && ({ sums: last, ruleIds: new Set() } as unknown as Before), true).sums!.flags.map((f) => [f.flag, f.reasons]));
};
const all = (month: string, n: number): MonthInput["unpaid"] => Array.from({ length: n }, (_, i) => ({ day: `${month}-${String(i + 1).padStart(2, "0")}`, part: "FULL" }));
const rich = [{ from: "2019-04-01", components: [part("B", "200000", "BASIC")] }];
const paid = (taxable: bigint) => taxFacts({ earlier: { taxable, professionalTax: 0n, taxDeducted: 0n } });

describe("what the check list says", () => {
  it("tax that didn't fit has a reason while later months can catch up, and wants a note in the last one", () => {
    expect(flags({ month: "2026-10", pay: rich, unpaid: all("2026-10", 31), tax: paid(120_000_000n) }).get("TAX_LEFT")).toEqual(["Later months of the tax year catch up."]);
    expect(flags({ month: "2027-03", pay: rich, unpaid: all("2027-03", 31), tax: paid(220_000_000n) }).get("TAX_LEFT")).toEqual([]);
    expect(flags({ month: "2026-10", pay: rich, tax: paid(120_000_000n) }).has("TAX_LEFT")).toBe(false);
  });
  it("somebody who joined during the tax year without figures of an earlier employer is named", () => {
    expect(flags({ month: "2026-08", joinedOn: "2026-08-10" }).get("NO_EARLIER_PAY")?.[0]).toContain("Joined on 10 August 2026,");
    for (const [over, about] of [[{ month: "2026-04", joinedOn: "2026-04-10" }, {}], [{ month: "2026-08", joinedOn: "2026-08-10" }, { opening: true }], [{ month: "2026-08", joinedOn: "2025-08-10" }, {}]] as const) expect(flags(over, about).has("NO_EARLIER_PAY")).toBe(false);
  });
});

describe("what a person reads of their own result", () => {
  const how = (over: Partial<MonthInput>, own: boolean) => {
    const input = monthInput(over);
    const p: PersonFacts = { userId: "u", input, refusal: null, uses: { items: [], corrections: [], batches: [] }, about: { bank: "b", pay: ["p"], payFrom: "2020-01-01", joinedOn: input.joinedOn, lastWorkingDay: null, opening: false, lastBank: null } };
    const { result } = workOut(facts, p, null, true);
    const figures = figuresOf({ input, result: result! });
    return new Map((own ? ownFigures(figures) : figures).explanation.map((e) => [e.code, e.how]));
  };
  const fund = { pensionFrom: null, employeeOnFullWages: false, employerOnFullWages: false, higherPension: false, memberFrom: null };
  it("holds nothing that somebody typed about them in the set-up, which those who work with salary do read", () => {
    const over = { providentFund: { ...fund, notMemberReason: "Typed one", notInPensionReason: "Typed two" }, state: { state: "IN-KA", taxGroup: "ANY", professionalTaxExemptReason: "Typed three", welfareFundExemptReason: "Typed four" } };
    // The example has the welfare fund in December.
    for (const month of ["2026-10", "2026-12"]) {
      const text = [...how({ ...over, month }, true).values()].join("|");
      expect(text).not.toContain("Typed");
      expect(text).toContain("Not a member. As the company's set-up says. Ask HR if you want to know why.");
      expect(text).toContain("Exempt. As the company's set-up says.");
      expect([...how({ ...over, month }, false).values()].join("|")).toContain("Typed one");
    }
  });
  it("keeps every step the program wrote itself", () => {
    const rich = [{ from: "2019-04-01", components: [part("B", "200000", "BASIC")] }];
    for (const over of [{}, { pay: rich, providentFund: { ...fund, notInPensionReason: "Typed" } }]) expect([...how(over, true)]).toEqual([...how(over, false)]);
  });
});

describe("dates and months in the reasons", () => {
  it("are written in words", () => {
    const correction = { forMonth: "2026-08", reason: "Test", earnings: 0n, taxable: 0n, deductions: [{ code: "PF_EMPLOYEE", label: "PF", amount: -100n }], employerCosts: [], net: 100n };
    const found = [
      flags({ month: "2027-03", joinedOn: "2027-03-01" }),
      flags({ month: "2026-10", lastWorkingDay: "2026-10-03", corrections: [correction] }),
      flags({ month: "2026-10", lastWorkingDay: "2026-09-30", afterLeaving: true, pay: [], unpaid: [] }),
      flags({ month: "2026-10", lastWorkingDay: "2026-10-03", corrections: [correction], returned: [{ code: "RETURN:1", label: "R", amount: 5n }] }, { payFrom: "2026-10-01", pay: ["new"] }, { net: 1n, pay: ["old"], bank: "b", unpaidDays: "0" })
    ].map((f) => Object.fromEntries(f));
    expect(found[0]!.FIRST_PAY).toEqual(["Joined on 1 March 2027."]);
    expect([found[1]!.LAST_PAY, found[1]!.TOO_HIGH![0]]).toEqual([["The last working day is 3 October 2026."], expect.stringContaining("For August 2026.")]);
    expect(found[2]!.ZERO_PAY).toEqual(["Left on 30 September 2026."]);
    expect(found[3]!.PAY_CHANGED).toEqual(["The agreed pay changed on 1 October 2026."]);
    expect(found[3]!.NET_UP).toEqual(["The agreed pay changed on 1 October 2026.", "Correction for August 2026.", "Contributions that the authority has returned are paid.", "The last working day is 3 October 2026."]);
    expect(JSON.stringify(found)).not.toMatch(/\d{4}-\d{2}/);
  });
});

describe("the month that makes up what rounding left over", () => {
  it.each<[string, string, string, string | null, string | null, number]>([
    ["March of a whole year", "2027-03", "2025-01-01", null, null, 12],
    ["any other month", "2027-02", "2025-01-01", null, null, 1],
    ["a pay from the first of October", "2027-03", "2026-10-01", null, null, 6],
    ["a pay from the middle of October", "2027-03", "2026-10-15", null, null, 5],
    ["a pay that begins inside March", "2027-03", "2027-03-10", null, null, 1],
    ["months that were paid elsewhere", "2027-03", "2025-01-01", null, "2026-12", 3],
    ["somebody who leaves in March", "2027-03", "2025-01-01", "2027-03-30", null, 1],
    ["somebody who leaves on the last day", "2027-03", "2025-01-01", "2027-03-31", null, 12]
  ])("%s", (_name, month, payFrom, lastWorkingDay, upTo, months) => expect(monthsClosed(month, payFrom, { joinedOn: "2020-01-01", lastWorkingDay }, upTo)).toBe(months));
  it("counts from the first whole month after joining", () => expect(monthsClosed("2027-03", "2025-01-01", { joinedOn: "2027-01-02", lastWorkingDay: null }, null)).toBe(2));
});

describe("the payslip of somebody who left in an earlier month", () => {
  const august = (memberFrom: string | null) => calculateMonth(exampleBook(), monthInput({ month: "2026-08", pay: [{ from: "2019-04-01", components: [part("B", "50000", "BASIC")] }], providentFund: { memberFrom, pensionFrom: memberFrom, employeeOnFullWages: false, employerOnFullWages: false, higherPension: false }, tax: paid(20_000_000n) }));
  const slip = (corrections: MonthInput["corrections"]) => {
    const input = monthInput({ afterLeaving: true, lastWorkingDay: "2026-09-20", settleLoans: true, pay: [], tax: paid(28_000_000n), corrections });
    const result = calculateMonth(exampleBook(), input);
    return { shown: hasPayslip({ input, result }), result };
  };
  it("is there when only contributions were corrected, although nothing is paid", () => {
    const missed = slip([correctionBetween(august(null), august("2019-04-01"), "Test")!]);
    expect(missed.result).toMatchObject({ gross: 0n, netPay: 0n });
    expect(missed.result.deductionsTotal).toBeGreaterThan(0n);
    expect(missed.shown).toBe(true);
    const high = slip([correctionBetween(august("2019-04-01"), august(null), "Test")!]);
    expect(high.result).toMatchObject({ gross: 0n, netPay: 0n, deductionsTotal: 0n });
    expect(high.result.tooHigh.length).toBeGreaterThan(0);
    expect(high.shown).toBe(true);
  });
  it("is not there when nothing happened", () => expect(slip([]).shown).toBe(false));
});

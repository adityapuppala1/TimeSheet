/** The payroll engine's ground: exact money, calendar days, and rules that stop a calculation when they are missing, not approved or double. */
import { describe, expect, it } from "vitest";
import { dayAfter, dayNumber, monthsLeftInTaxYear, serviceBetween } from "../../src/services/salary-tax/engine/dates.js";
import { fraction, percent, round, rupees, showRupees } from "../../src/services/salary-tax/engine/money.js";
import { openExampleRuleBook, openRuleBook, type AnyRuleEntry } from "../../src/services/salary-tax/engine/rule-book.js";
import { EXAMPLE_RULES, exampleBook, exampleRule, providentFundValues } from "../fixtures/payroll-example-rules.js";

const stop = (code: string) => expect.objectContaining({ name: "PayrollStop", code });
const approved = (entry: AnyRuleEntry): AnyRuleEntry => ({ ...entry, approval: { state: "APPROVED", approvedBy: "Test Person", approvedOn: "2026-01-01" } }) as AnyRuleEntry;
const pf = (id: string, from: string, to: string | null) => exampleRule(id, "PROVIDENT_FUND", "IN", from, to, providentFundValues("15000"));

describe("money", () => {
  it("reads and writes rupees exactly", () => {
    expect(rupees("0.1") + rupees("0.2")).toBe(rupees("0.3"));
    expect(rupees("1250.5")).toBe(125050n);
    expect(showRupees(123456789012n)).toBe("1,23,45,67,890.12");
    expect(showRupees(-5n)).toBe("-0.05");
    for (const bad of ["-1", "1,000", "1.234", "1e5", "", " 1"]) expect(() => rupees(bad)).toThrow(stop("RULE_INVALID"));
  });
  it("keeps eight and one-third percent exact", () => {
    expect(percent("25/3")).toEqual(fraction(1n, 12n));
    expect(percent("8.33")).toEqual(fraction(833n, 10000n));
    expect(() => percent("12.5/3")).toThrow(stop("RULE_INVALID"));
  });
  it.each([
    ["2082.50", "1", "HALF_UP", "2083"],
    ["2082.49", "1", "HALF_UP", "2082"],
    ["92.01", "1", "UP", "93"],
    ["92.00", "1", "UP", "92"],
    ["92.99", "1", "DOWN", "92"],
    ["1234.99", "10", "HALF_UP", "1230"],
    ["1235", "10", "HALF_UP", "1240"]
  ] as const)("rounds %s to %s (%s)", (from, unit, mode, to) => {
    expect(round(fraction(rupees(from)), { unit, mode })).toBe(rupees(to));
    expect(round(fraction(-rupees(from)), { unit, mode })).toBe(-rupees(to));
  });
});

describe("days", () => {
  it("counts days like the calendar", () => {
    for (let day = "2023-12-30", at = Date.UTC(2023, 11, 30); day < "2028-03-02"; day = dayAfter(day), at += 86_400_000) {
      expect(new Date(at).toISOString().slice(0, 10)).toBe(day);
      expect(dayNumber(day) - dayNumber("2023-12-30")).toBe((at - Date.UTC(2023, 11, 30)) / 86_400_000);
    }
  });
  it.each([
    ["2021-04-01", "2026-03-31", 5, 0, 0],
    ["2021-04-01", "2026-03-30", 4, 11, 30],
    ["2019-04-01", "2026-10-15", 7, 6, 15],
    ["2024-02-29", "2025-02-27", 0, 11, 30],
    ["2024-02-29", "2025-02-28", 1, 0, 1],
    // The second month begins on the last day of February.
    ["2026-01-31", "2026-02-28", 0, 1, 1],
    ["2026-10-05", "2026-10-05", 0, 0, 1]
  ])("service from %s to %s", (from, to, years, months, days) => expect(serviceBetween(from, to)).toEqual({ years, months, days }));
  it("knows the months left in the tax year", () => {
    expect(monthsLeftInTaxYear("2026-04", null)).toHaveLength(11);
    expect(monthsLeftInTaxYear("2027-03", null)).toEqual([]);
    expect(monthsLeftInTaxYear("2026-11", "2027-01-10")).toEqual(["2026-12", "2027-01"]);
  });
});

describe("rules", () => {
  it("gives both rates of a month that contains two", () => {
    const parts = exampleBook().parts("PROVIDENT_FUND", "IN", "2026-09-01", "2026-09-30");
    expect(parts.map((p) => [p.entry.id, p.from, p.to])).toEqual([
      ["EXAMPLE-PF-1", "2026-09-01", "2026-09-16"],
      ["EXAMPLE-PF-2", "2026-09-17", "2026-09-30"]
    ]);
  });
  it("stops at a gap, before the first and after the last entry", () => {
    const book = openExampleRuleBook([pf("A", "2026-01-01", "2026-03-10"), pf("B", "2026-03-12", "2026-05-31")]);
    expect(() => book.parts("PROVIDENT_FUND", "IN", "2026-03-01", "2026-03-31")).toThrow("no rule for 2026-03-11");
    expect(() => book.parts("PROVIDENT_FUND", "IN", "2025-12-01", "2026-01-31")).toThrow(stop("RULE_MISSING"));
    expect(() => book.parts("PROVIDENT_FUND", "IN", "2026-05-01", "2026-06-01")).toThrow(stop("RULE_MISSING"));
  });
  it("stops when two entries are in force on one day", () => {
    const book = openExampleRuleBook([pf("A", "2026-01-01", null), pf("B", "2026-03-15", null)]);
    expect(() => book.parts("PROVIDENT_FUND", "IN", "2026-03-01", "2026-03-31")).toThrow(stop("RULE_OVERLAP"));
    expect(book.parts("PROVIDENT_FUND", "IN", "2026-02-01", "2026-02-28")).toHaveLength(1);
  });
  it("stops at a draft, also beside an approved entry, and forgets a withdrawn one", () => {
    const draft = { ...pf("B", "2026-03-15", null), approval: { state: "DRAFT" as const } };
    const list = [approved(pf("A", "2026-01-01", null)), draft];
    expect(() => openRuleBook(list).parts("PROVIDENT_FUND", "IN", "2026-03-01", "2026-03-31")).toThrow(stop("RULE_NOT_APPROVED"));
    expect(() => openRuleBook([draft]).parts("PROVIDENT_FUND", "IN", "2026-03-15", "2026-03-31")).toThrow(stop("RULE_NOT_APPROVED"));
    const withdrawn = { ...draft, approval: { state: "WITHDRAWN" as const } };
    expect(openRuleBook([list[0], withdrawn]).parts("PROVIDENT_FUND", "IN", "2026-03-01", "2026-03-31")).toHaveLength(1);
  });
  it("names a rule by what it is, where it holds and its first day, never by its number", () => {
    const said = (work: () => unknown) => { try { work(); } catch (e) { return (e as Error).message; } return "nothing"; };
    const id = "10824387-aaaa-4bbb-8ccc-1234567890ab";
    const draft = { ...approved(EXAMPLE_RULES.find((r) => r.kind === "PROFESSIONAL_TAX" && r.scope === "IN-KA")!), id, from: "2026-01-01", to: null, approval: { state: "DRAFT" as const } } as AnyRuleEntry;
    expect(said(() => openRuleBook([draft]).parts("PROFESSIONAL_TAX", "IN-KA", "2026-03-01", "2026-03-31"))).toBe("Professional tax (Karnataka): the rule from 2026-01-01 is not approved. The owner of the platform has to approve or withdraw it.");
    const texts = [
      said(() => openExampleRuleBook([pf(id, "2026-01-01", null), pf("B", "2026-03-15", null)]).parts("PROVIDENT_FUND", "IN", "2026-03-01", "2026-03-31")),
      said(() => openExampleRuleBook([{ ...pf(id, "2026-01-01", null), to: "2025-12-31" } as AnyRuleEntry])),
      said(() => openExampleRuleBook([{ ...pf(id, "2026-01-01", null), values: {} } as unknown as AnyRuleEntry]))
    ];
    for (const text of texts) {
      expect(text).toMatch(/^Provident fund \(all of India\): the rules? from 2026-01-01/);
      expect(text).not.toContain(id);
    }
  });
  it("refuses a state without rules, by name", () => {
    expect(() => exampleBook().one("PROFESSIONAL_TAX", "IN-TN", "2026-10-01", "2026-10-31")).toThrow(stop("STATE_NOT_SUPPORTED"));
  });
  it("keeps example and real rules apart", () => {
    expect(() => openRuleBook(EXAMPLE_RULES)).toThrow(stop("RULE_EXAMPLE_ONLY"));
    expect(() => openRuleBook([...EXAMPLE_RULES.map(approved), EXAMPLE_RULES[0]])).toThrow(stop("RULE_EXAMPLE_ONLY"));
    expect(() => openExampleRuleBook([approved(EXAMPLE_RULES[0])])).toThrow(stop("RULE_EXAMPLE_ONLY"));
    expect(openRuleBook(EXAMPLE_RULES.map(approved)).example).toBe(false);
  });
  it("refuses an entry that is not complete or not possible", () => {
    const good = pf("A", "2026-01-01", null);
    const bad: unknown[] = [
      { ...good, source: { ...good.source, reference: " " } },
      { ...good, to: "2025-12-31" },
      { ...good, from: "2026-02-30" },
      { ...good, values: { ...good.values, employeePercent: 12 } },
      { ...good, values: { ...good.values, extra: "1" } },
      { ...good, approval: { state: "APPROVED" } }
    ];
    for (const entry of bad) expect(() => openExampleRuleBook([entry as AnyRuleEntry])).toThrow();
    expect(() => openExampleRuleBook([good, good])).toThrow(stop("RULE_INVALID"));
  });
  it("is not changed by a later change of the caller's list", () => {
    const entry = structuredClone(pf("A", "2026-01-01", null));
    const book = openExampleRuleBook([entry]);
    entry.values.employeePercent = "99";
    expect(book.one("PROVIDENT_FUND", "IN", "2026-01-01", "2026-01-31").values.employeePercent).toBe("12");
  });
});

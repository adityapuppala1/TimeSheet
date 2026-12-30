import { describe, expect, it } from "vitest";
import { calculateMonth, monthlyParts, rupees } from "../../src/services/salary-tax/engine/index.js";
import { exampleBook, exampleRule } from "../fixtures/payroll-example-rules.js";
import { monthInput } from "../fixtures/payroll-example-month.js";

const PAISA = { unit: "0.01", mode: "HALF_UP" } as const;
describe("a year's pay by month", () => {
  it("is one twelfth, and the named line takes the difference", () => {
    const parts = monthlyParts([{ code: "a", yearly: rupees("100000") }, { code: "b", yearly: rupees("100000") }, { code: "c", yearly: rupees("100000") }], PAISA, "c");
    expect([...parts.values()]).toEqual([833333n, 833333n, 833334n]);
    expect([...parts.values()].reduce((a, b) => a + b, 0n)).toBe(2500000n);
  });
  it("stops when the named line is not there and something is left over", () => {
    const thirds = [{ code: "a", yearly: rupees("100000") }, { code: "b", yearly: rupees("100000") }, { code: "c", yearly: rupees("100000") }];
    expect(() => monthlyParts(thirds, PAISA, "x")).toThrow(/rounding difference/);
    expect(monthlyParts([{ code: "a", yearly: rupees("120000") }], PAISA, "x").get("a")).toBe(rupees("10000"));
  });
});
describe("the last month of the tax year", () => {
  const RUPEE = { unit: "1", mode: "HALF_UP" } as const;
  const year = (lines: Array<{ code: string; yearly: bigint }>, months: number, rounding: typeof PAISA | typeof RUPEE) =>
    [...Array.from({ length: months - 1 }, () => monthlyParts(lines, rounding, "c")), monthlyParts(lines, rounding, "c", months)].reduce((t, m) => t + [...m.values()].reduce((a, b) => a + b, 0n), 0n);
  it("makes up what rounding took or added", () => {
    // 11 x 8,333.33 = 91,666.63 leaves 8,333.37, and in rupees 11 x 8,333 = 91,663 leaves 8,337.
    expect(monthlyParts([{ code: "c", yearly: rupees("100000") }], PAISA, "c", 12).get("c")).toBe(rupees("8333.37"));
    expect(monthlyParts([{ code: "c", yearly: rupees("100000") }], RUPEE, "c", 12).get("c")).toBe(rupees("8337"));
  });
  it("so that the months pay the year, also a part of one, whatever the lines", () => {
    const lines = [{ code: "a", yearly: rupees("100000") }, { code: "b", yearly: rupees("77777.77") }, { code: "c", yearly: rupees("250001") }];
    expect(year(lines, 12, PAISA)).toBe(rupees("427778.77"));
    // 427,778.77 x 5 / 12 = 178,241.154.
    expect(year(lines, 5, PAISA)).toBe(rupees("178241.15"));
    expect(year(lines, 12, RUPEE)).toBe(rupees("427779"));
  });
  it("knows at most twelve months", () => expect(() => monthlyParts([], PAISA, "c", 13)).toThrow(/twelve/));
});
describe("the rounding of the net pay", () => {
  it("is shown and adds up", () => {
    const book = exampleBook([exampleRule("NET", "NET_PAY", "COMPANY", "2020-01-01", null, { rounding: { unit: "10", mode: "UP" } })]);
    const input = monthInput({ unpaid: [{ day: "2026-10-10", part: "HALF" }] });
    const [exact, r] = [calculateMonth(exampleBook(), input), calculateMonth(book, input)];
    expect(r.netPay % 1000n).toBe(0n);
    expect(r.rounding).toBe(r.netPay - exact.netPay);
    expect(r.gross + r.expensesTotal - r.deductionsTotal + r.rounding).toBe(r.netPay - r.owed);
    expect(r.explanation.at(-1)?.code === "NET_PAY" || r.explanation.some((l) => l.code === "NET_PAY" && l.ruleIds.includes("EXAMPLE-NET"))).toBe(true);
  });
  it("stops without an entry", () => expect(() => calculateMonth(exampleBook([], ["NET"]), monthInput({}))).toThrow(/Rounding of net pay/));
});

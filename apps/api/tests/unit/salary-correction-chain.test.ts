/**
 * Corrections of one month one after another, by the rules the service uses as far as they are pure: proposed, rejected, opened again, paid,
 * a return by an authority recorded, a run thrown away. EXAMPLE rules. Every correction and return goes through a real month of the
 * calculation, and what was paid and contributed is read off that month.
 */
import { describe, expect, it, vi } from "vitest";
import { stillTooHigh } from "../../src/services/salary-tax/engine/corrections.js";
import { rupees, showRupees, sum } from "../../src/services/salary-tax/engine/money.js";
import { calculateMonth, type AmountLine, type MonthInput, type MonthResult } from "../../src/services/salary-tax/engine/month.js";
import { exampleBook } from "../fixtures/payroll-example-rules.js";
import { monthInput, part, taxFacts } from "../fixtures/payroll-example-month.js";
import type { CorrectionDetails } from "../../src/services/hr-salary/corrections-shared.js";

vi.mock("../../src/config/prisma.js", () => ({ prisma: {} }));
vi.mock("../../src/config/control-prisma.js", () => ({ controlPrisma: {} }));
const { afterReturn, monthOf, nextCorrection, rejectionsCountSince } = await import("../../src/services/hr-salary/correction-chain.js");
const { pack } = await import("../../src/services/hr-salary/core.js");

const book = exampleBook();
const OWN = ["PF_EMPLOYEE", "ESI_EMPLOYEE", "PROFESSIONAL_TAX", "WELFARE_FUND_EMPLOYEE"];
const isOwn = (l: AmountLine) => OWN.some((c) => l.code.startsWith(c));
const amount = (lines: readonly AmountLine[]) => sum(lines.map((l) => l.amount));
const earlier = (taxable: string) => taxFacts({ earlier: { taxable: rupees(taxable), professionalTax: 0n, taxDeducted: 0n } });
const pay = (basic: string): MonthInput["pay"] => [{ from: "2019-04-01", components: [part("B", basic, "BASIC")] }];
const august = (basic: string, unpaid = 0, over: Partial<MonthInput> = {}) =>
  calculateMonth(book, monthInput({ month: "2026-08", pay: pay(basic), unpaid: Array.from({ length: unpaid }, (_, i) => ({ day: `2026-08-${String(i + 1).padStart(2, "0")}`, part: "FULL" as const })), tax: earlier("200000"), ...over }));

/** One person's August and everything that was paid and contributed for it. */
class Story {
  last: CorrectionDetails | null = null;
  waiting = 0n;
  has: bigint;
  contributed: { own: bigint; company: bigint };
  given = { own: 0n, company: 0n };
  constructor(readonly first: MonthResult) {
    this.contributed = { own: amount(first.deductions.filter(isOwn)), company: first.employerCostsTotal };
    this.has = first.gross - this.contributed.own;
  }
  next(again: MonthResult) {
    return nextCorrection(this.last, this.first, again);
  }
  /** The next run. Thrown away it changes nothing. */
  run(correction: CorrectionDetails | null, keep = true) {
    const returned = this.waiting > 0n ? [{ code: "RETURN:1", label: "Returned", amount: this.waiting }] : [];
    const r = calculateMonth(book, monthInput({ month: "2027-01", pay: pay("200000"), tax: earlier("1900000"), corrections: correction ? [correction.diff] : [], returned }));
    const of = (l: AmountLine) => l.code.endsWith("_2026-08");
    if (!keep) return;
    const own = amount(r.deductions.filter((l) => of(l) && isOwn(l)));
    const overpaid = amount([...r.deductions, ...r.carriedForward].filter((l) => l.code.startsWith("OVERPAID_")));
    this.has += amount(r.earnings.filter(of)) - overpaid - own + r.returnedTotal;
    this.contributed.own += own;
    this.contributed.company += amount(r.employerCosts.filter(of));
    this.waiting = 0n;
    if (correction) this.last = correction;
  }
  giveBack(lines: AmountLine[], byId = "x") {
    const { details, own } = afterReturn(this.last!, lines, { note: "", byId, at: "2027-01-01T00:00:00.000Z" });
    this.last = details;
    this.waiting += own;
    this.given.own += amount(lines.filter(isOwn));
    this.given.company += amount(lines.filter((l) => !isOwn(l)));
  }
  listed() {
    return this.last ? stillTooHigh(monthOf(this.last)) : [];
  }
  check() {
    const month: MonthResult = this.last ? monthOf(this.last) : this.first;
    const [own, listed] = [amount(month.deductions.filter(isOwn)), this.listed()];
    const lie = { own: amount(listed.filter(isOwn)), company: amount(listed.filter((l) => !isOwn(l))) };
    expect(this.has).toBe(month.gross - own - lie.own);
    expect(this.contributed.own - this.given.own).toBe(own + lie.own);
    expect(this.contributed.company - this.given.company).toBe(amount(month.employerCosts) + lie.company);
  }
}

describe("a return by the authority", () => {
  it("reaches the person: down, all given back, up again leaves 48,000", () => {
    const s = new Story(august("50000"));
    s.run(s.next(august("50000", 31)));
    s.giveBack(s.listed());
    expect(showRupees(s.waiting)).toBe("2,000.00");
    s.run(null, false);
    s.run(null);
    expect(s.has).toBe(0n);
    s.run(s.next(august("50000")));
    expect(showRupees(s.has)).toBe("48,000.00");
    s.check();
  });
  it("of the company's part pays the person nothing", () => {
    const s = new Story(august("50000"));
    s.run(s.next(august("50000", 31)));
    s.giveBack(s.listed().filter((l) => !isOwn(l)));
    expect(s.waiting).toBe(0n);
  });
  it("whoever recorded it stays a hand in every later correction, and a rejection before it doesn't count any more", () => {
    const s = new Story(august("50000"));
    s.run(s.next(august("10000")));
    s.giveBack(s.listed(), "clerk");
    s.run(s.next(august("9000")));
    expect(s.last!.hands).toEqual(["clerk"]);
    s.run(s.next(august("8000")));
    expect(s.last!.hands).toEqual(["clerk"]);
    s.giveBack(s.listed(), "other");
    expect(s.next(august("50000"))!.hands).toEqual(["clerk", "other"]);
    expect([rejectionsCountSince(5, null), rejectionsCountSince(5, s.last)]).toEqual([5, Date.parse("2027-01-01T00:00:00.000Z")]);
  });
});

describe("any sequence of corrections", () => {
  const member = monthInput().providentFund;
  const FACTS: Array<Partial<MonthInput>> = [{}, {}, {}, { providentFund: { ...member, pensionFrom: null, notInPensionReason: "Test" } }, { providentFund: { ...member, memberFrom: null, pensionFrom: null, notMemberReason: "Test" } }];
  const seeds = Array.from({ length: 300 }, (_, i) => i + 1);
  it("adds up: what was paid and contributed is the last month's worth and what is still listed", () => {
    const seen = { rejected: 0, reopened: 0, returned: 0, discarded: 0, paid: 0 };
    for (const seed of seeds) {
      let a = seed * 7919;
      const upTo = (n: number) => {
        a = (a * 1103515245 + 12345) % 2147483648;
        return Math.floor(a / 65536) % n;
      };
      const facts = () => august(["8000", "10000", "14000", "16000", "22000", "50000"][upTo(6)]!, upTo(3) ? 0 : upTo(32), FACTS[upTo(FACTS.length)]);
      const s = new Story(facts());
      let now = s.first;
      let open: CorrectionDetails | null = null;
      const rejected: Array<{ facts: MonthResult; mark: string }> = [];
      for (let step = 0; step < 14; step += 1) {
        const what = upTo(7);
        if (what <= 1 && open === null) {
          now = facts();
          open = s.next(now);
        } else if (what === 2 && open !== null) {
          rejected.push({ facts: now, mark: pack(open.diff) });
          open = null;
          seen.rejected += 1;
        } else if (what === 3 && open === null && rejected.length > 0) {
          const old = rejected[upTo(rejected.length)]!;
          now = old.facts;
          const fresh = s.next(now);
          // Only the same difference can be opened again, and what is stored with it is worked out anew.
          if (fresh !== null && pack(fresh.diff) === old.mark) {
            open = fresh;
            seen.reopened += 1;
          }
        } else if (what === 4 && open === null && s.listed().length > 0) {
          const lines = s.listed().filter(() => upTo(3) > 0).map((l) => ({ ...l, amount: upTo(2) ? l.amount : (l.amount + 1n) / 2n }));
          if (lines.length > 0) {
            s.giveBack(lines);
            seen.returned += 1;
          }
        } else if (what === 5) {
          s.run(open, false);
          seen.discarded += 1;
        } else if (what === 6) {
          s.run(open);
          open = null;
          seen.paid += 1;
          s.check();
        }
      }
      s.run(open);
      s.check();
    }
    for (const n of Object.values(seen)) expect(n).toBeGreaterThan(40);
  });
});

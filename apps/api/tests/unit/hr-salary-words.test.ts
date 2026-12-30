/** How stored lines read: whose share it is, and months in words. What people typed stays as it is. */
import { describe, expect, it } from "vitest";
import { datesInWords, daysInWords, labelInWords, lineLabel, shareOf, shownLine } from "../../src/services/hr-salary/words.js";

describe("the two shares of a contribution", () => {
  it("are told apart wherever a line stands: taken, missed, too high, used up, of an earlier month", () => {
    expect([lineLabel("PF_EMPLOYEE", "Provident fund"), lineLabel("PF_EMPLOYER_FUND", "Provident fund")]).toEqual(["Provident fund, own share", "Provident fund, employer's share"]);
    expect([lineLabel("ESI_EMPLOYEE", "Employees' State Insurance"), lineLabel("ESI_EMPLOYER", "Employees' State Insurance")]).toEqual(["Employees' State Insurance, own share", "Employees' State Insurance, employer's share"]);
    expect(lineLabel("ESI_EMPLOYER_2026-09", "Employees' State Insurance, 2026-09, employer")).toBe("Employees' State Insurance, employer's share, September 2026");
    expect(lineLabel("LOAN", "Advance, employer")).toBe("Advance, employer");
    expect(lineLabel("PF_EMPLOYEE_2026-04", "Provident fund, 2026-04")).toBe("Provident fund, own share, April 2026");
    expect(lineLabel("TOO_HIGH_WELFARE_FUND_EMPLOYER_2026-04", "Labour welfare fund, 2026-04")).toBe("Labour welfare fund, employer's share, April 2026");
    expect(lineLabel("USED_UP_PF_PENSION_2026-04", "Pension scheme, 2026-04")).toBe("Pension scheme, employer's share, April 2026");
  });
  it("are said once, also by the older totals and the step that says it already", () => {
    expect(lineLabel("PF_EMPLOYER_FUND", "Provident fund, employer")).toBe("Provident fund, employer's share");
    expect(lineLabel("PF_EMPLOYER_ALL", "Provident fund, employer's whole contribution")).toBe("Provident fund, employer's whole contribution");
  });
  it("have nothing to do with a tax or a pay line", () => {
    expect([shareOf("PROFESSIONAL_TAX"), shareOf("INCOME_TAX"), shareOf("PAY:basic"), shareOf("ONCE:PF_EMPLOYEE"), shareOf("LOAN:1")]).toEqual(["OWN", undefined, undefined, undefined, undefined]);
    expect(lineLabel("PROFESSIONAL_TAX_2026-04", "Professional tax, 2026-04")).toBe("Professional tax, April 2026");
    expect(shownLine({ code: "INCOME_TAX", label: "Income tax", amount: 12345n })).toEqual({ code: "INCOME_TAX", label: "Income tax", amount: "123.45" });
  });
});

describe("months and days", () => {
  it("are in words in what the program wrote, and stay as typed in the rest", () => {
    expect(["Correction for 2026-04", "Paid too much for 2026-04", "Owed from the salary of 2026-04", "Carried forward from the salary of 2026-04."].map(labelInWords)).toEqual(["Correction for April 2026", "Paid too much for April 2026", "Owed from the salary of April 2026", "Carried forward from the salary of April 2026."]);
    expect(lineLabel("ONCE:1", "Bonus 2026-04")).toBe("Bonus 2026-04");
    expect(lineLabel("RECOVERY:1", "Laptop, 2026-04")).toBe("Laptop, 2026-04");
  });
  it("are in words in a step and in a refusal", () => {
    expect(daysInWords("12% of 15000 (2026-04-01 to 2026-04-14)")).toBe("12% of 15000 (1 April 2026 to 14 April 2026)");
    expect(datesInWords("The correction for 2026-04, 2026-05 takes away more. The rule from 2026-01-01 is not approved.")).toBe("The correction for April 2026, May 2026 takes away more. The rule from 1 January 2026 is not approved.");
    expect(datesInWords("Order 2026-4, 12026-04, 2026-13")).toBe("Order 2026-4, 12026-04, 2026-13");
  });
});

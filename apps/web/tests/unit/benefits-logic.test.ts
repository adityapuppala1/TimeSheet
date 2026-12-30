/** The pure rules of the benefits screens. Invented data only. */
import { describe, expect, it } from "vitest";
import type { HrBenefitChoiceDetail, HrBenefitMemberView, HrBenefitPlanInfo } from "@timesheet/shared";
import { amountRows, choiceInput, choiceTitle, choosableMembers, coverGroup, isMinor, lowestCost, shareTotal, startFrom, stepsFor, type ChoiceDraft } from "../../src/lib/hr-benefits";

const family: HrBenefitMemberView[] = [
  { id: "p", name: "Ravi Test", relation: "PARTNER", bornOn: "1990-02-01", version: 1, covered: false },
  { id: "c", name: "Anu Test", relation: "CHILD", bornOn: "2020-05-05", version: 1, covered: false },
  { id: "m", name: "Lata Test", relation: "PARENT", bornOn: "1960-01-01", version: 1, covered: false }
];
const plan = { id: "h1", slot: "HEALTH", kind: "HEALTH", relations: ["PARTNER", "CHILD"], levels: ["SELF", "FAMILY"], maxCovered: 3, needsNominees: false } as unknown as HrBenefitPlanInfo;
const draft = (patch: Partial<ChoiceDraft> = {}): ChoiceDraft => ({ occasion: "", slot: "HEALTH", planId: "h1", level: "FAMILY", memberIds: ["p"], nominees: [], ...patch });
const choice = (patch: Partial<HrBenefitChoiceDetail>) => ({ id: "x", version: 4, choice: "ENROL", slot: "HEALTH", planId: "h1", plan: "Care", status: "APPROVED", startsOn: "2027-01-01", endsOn: null, level: "FAMILY", covered: [{ id: "p" }, { id: "gone" }], nominees: [], ...patch }) as unknown as HrBenefitChoiceDetail;

describe("shares", () => {
  it("tells while typing how far from exactly 100% they are", () => {
    expect(shareTotal(["33.33", "33.33", "33.34"])).toEqual({ complete: true, text: "The shares add up to 100%." });
    expect(shareTotal(["33.33", "33.33", "33.33"])).toEqual({ complete: false, text: "99.99% of 100%: 0.01% left to give." });
    expect(shareTotal(["100", "0.50"])).toEqual({ complete: false, text: "100.50% of 100%: 0.50% too much." });
    expect(shareTotal(["", "abc", "1.234"]).text).toBe("0% of 100%: 100% left to give.");
  });
  it("asks for a guardian until the 18th birthday, by the server's day", () => {
    expect(isMinor("2009-03-10", "2027-03-09")).toBe(true);
    expect(isMinor("2009-03-10", "2027-03-10")).toBe(false);
    expect(isMinor("", "2027-03-10")).toBe(false);
  });
});

describe("amounts", () => {
  it("names the employee's and the company's share apart, and an allowance only when there is one", () => {
    expect(amountRows({ currency: "INR", employee: "500.00", employer: "1500.00", allowance: "0.000" }).map((r) => r[0])).toEqual(["You pay, a month", "Company pays, a month"]);
    const rows = amountRows({ currency: "INR", employee: "0", employer: "0", allowance: "250.00" });
    expect(rows).toHaveLength(3);
    expect(rows.flat().join(" ")).not.toMatch(/tax/i);
  });
});

describe("what a choice is", () => {
  it("groups by the server's day", () => {
    const today = "2027-01-15";
    expect(coverGroup(choice({}), today)).toBe("current");
    expect(coverGroup(choice({ startsOn: "2027-02-01" }), today)).toBe("coming");
    expect(coverGroup(choice({ endsOn: "2027-01-14" }), today)).toBe("past");
    expect(coverGroup(choice({ status: "SUBMITTED" }), today)).toBe("waiting");
    expect(coverGroup(choice({ choice: "DECLINE" }), today)).toBe("past");
    expect(choiceTitle(choice({ choice: "DECLINE", slot: "HEALTH", plan: null }))).toBe("Declined: health cover");
  });
});

describe("choosing", () => {
  it("has only the steps the plan needs", () => {
    const offer = { planId: "h1", startsOn: "2027-01-01", costs: [{ level: "SELF" }, { level: "FAMILY" }] } as never;
    expect(stepsFor(draft(), plan, offer)).toEqual(["plan", "people", "check"]);
    expect(stepsFor(draft(), { ...plan, needsNominees: true }, offer)).toEqual(["plan", "people", "nominees", "check"]);
    expect(stepsFor(draft(), plan, { planId: "h1", startsOn: "", costs: [{ level: "SELF" }] } as never)).toEqual(["plan", "check"]);
    expect(stepsFor(draft({ planId: "" }), undefined, undefined)).toEqual(["plan", "check"]);
  });
  it("offers only the family members the level may name", () => {
    expect(choosableMembers(plan, "FAMILY", family).map((m) => m.id)).toEqual(["p", "c"]);
    expect(choosableMembers(plan, "SELF_PARTNER", family).map((m) => m.id)).toEqual(["p"]);
    expect(choosableMembers(plan, "SELF_CHILDREN", family).map((m) => m.id)).toEqual(["c"]);
    expect(choosableMembers(plan, "SELF", family)).toEqual([]);
  });
  it("starts from what the person has, without members no longer listed", () => {
    expect(startFrom([choice({})], "HEALTH", "h1", family)).toEqual({ level: "FAMILY", memberIds: ["p"], nominees: [] });
    expect(startFrom([choice({ status: "REJECTED" })], "HEALTH", "h1", family).level).toBe("");
  });
  it("sends the cost that was shown, and names the waiting choice it replaces", () => {
    const occasion = { kind: "NEW_JOINER" } as const;
    expect(choiceInput(draft(), occasion, "cost9", plan, [])).toEqual({ choice: "ENROL", occasion, planId: "h1", level: "FAMILY", costId: "cost9", memberIds: ["p"], nominees: [], replaces: null });
    expect(choiceInput(draft({ level: "SELF" }), occasion, "c", plan, [choice({ status: "SUBMITTED" })])).toMatchObject({ memberIds: [], replaces: { id: "x", version: 4 } });
    expect(choiceInput(draft({ planId: "" }), occasion, undefined, undefined, [])).toEqual({ choice: "DECLINE", occasion, slot: "HEALTH", replaces: null });
  });
  it("names the cheapest level next to a plan, by amount and not by text", () => {
    const at = (level: string, employee: string) => ({ level, employee, currency: "INR" });
    const say = (...costs: unknown[]) => lowestCost({ planId: "h1", startsOn: "2027-01-01", costs } as never);
    expect(say(at("FAMILY", "1000.00"), at("SELF", "900.00"))).toMatch(/^You pay from .*900.* a month$/);
    expect(say(at("SELF", "0.00"))).toMatch(/^You pay (?!from).*0.* a month$/);
  });
});

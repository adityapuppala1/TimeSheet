/**
 * Benefits: the rules that need no database. Shares, levels, costs by day, windows, eligibility, what an insurer is told, what payroll
 * gets, the emails, and the two migrations against schema.prisma and PLAN_TIER_LIMITS.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  HR_BENEFIT_INSURER_HEADS,
  HR_DEFAULT_BENEFIT_SETTINGS,
  hrBenefitAmountFits,
  hrBenefitChoiceSchema,
  hrBenefitCostOn,
  hrBenefitCostSchema,
  hrBenefitCoverProblem,
  hrBenefitDecisionSchema,
  hrBenefitEventSchema,
  hrBenefitMemberSchema,
  hrBenefitNomineesSchema,
  hrBenefitPlanSchema,
  hrBenefitSettingsSchema,
  hrBenefitSlot,
  hrBenefitWindowSchema,
  hrBenefitWindowState,
  PLAN_TIER_LIMITS,
  type HrBenefitPayrollLine,
  type HrBenefitRules
} from "@timesheet/shared";
import { describe, expect, it } from "vitest";
import { isRerunnable } from "../../scripts/lib/migration-recovery.js";
import { benefitToday, lastDayOf } from "../../src/services/hr-benefits/core.js";
import { insurerCsv, insurerLines, SELF_KEY, type InsurerBook, type InsurerCover, type InsurerLine } from "../../src/services/hr-benefits/insurer.js";
import { isSomebodyElse } from "../../src/services/hr-benefits/family.js";
import { leavingStep } from "../../src/services/hr-benefits/leaving.js";
import { monthStart } from "../../src/services/hr-benefits/occasions.js";
import { benefitCells } from "../../src/services/hr-benefits/payroll.js";
import { coverEnd, endReasonOf, inForceOn, ruleProblem, servedFrom, type BenefitPerson } from "../../src/services/hr-benefits/rules.js";

const nominee = (share: string, over: object = {}) => ({ name: "Dev Test", relation: "SIBLING", bornOn: "1990-01-01", share, guardian: "", ...over });
const plan = (over: object = {}) => ({
  kind: "HEALTH", name: "Health basic", insurer: "", policyNumber: "", summary: "", claimHelp: "", claimLink: "", claimPhone: "", levels: ["SELF", "FAMILY"], relations: ["PARTNER", "CHILD"], maxCovered: 3, needsNominees: false,
  rules: { departmentIds: [], siteIds: [], gradeIds: [], employmentTypes: [], minServiceMonths: 0 }, ...over
});
const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, value: unknown) => schema.safeParse(value).success;

describe("nominees", () => {
  it("must share exactly 100%, counted in whole hundredths", () => {
    expect(ok(hrBenefitNomineesSchema, [nominee("33.33"), nominee("33.33"), nominee("33.34")])).toBe(true);
    expect(ok(hrBenefitNomineesSchema, [nominee("33.33"), nominee("33.33"), nominee("33.33")])).toBe(false);
    // 0.1 + 0.2 and their like: ten shares that floating point would not add up to 100.
    expect(ok(hrBenefitNomineesSchema, ["10.1", "10.2", "9.7", "10", "10", "10", "10", "10", "10", "10"].map((s) => nominee(s)))).toBe(true);
    for (const bad of [["100", "0"], ["100.01"], ["99.99"], ["1e2"], ["-1", "101"], ["100.000"]]) expect(ok(hrBenefitNomineesSchema, bad.map((s) => nominee(s))), bad.join()).toBe(false);
    expect(ok(hrBenefitNomineesSchema, [])).toBe(true);
  });
});

describe("no request has a free text about a person", () => {
  it("refuses a note next to a life event, a family member, a nominee, a choice or a rejection", () => {
    const note = { note: "Has an illness" };
    expect(ok(hrBenefitEventSchema, { kind: "BIRTH", happenedOn: "2026-01-01" })).toBe(true);
    expect(ok(hrBenefitEventSchema, { kind: "BIRTH", happenedOn: "2026-01-01", ...note })).toBe(false);
    expect(ok(hrBenefitMemberSchema, { name: "Mina", relation: "CHILD", bornOn: "2020-01-01" })).toBe(true);
    expect(ok(hrBenefitMemberSchema, { name: "Mina", relation: "CHILD", bornOn: "2020-01-01", ...note })).toBe(false);
    expect(ok(hrBenefitNomineesSchema, [nominee("100", note)])).toBe(false);
    expect(ok(hrBenefitDecisionSchema, { decision: "REJECT", version: 1, reason: "DETAILS_WRONG" })).toBe(true);
    expect(ok(hrBenefitDecisionSchema, { decision: "REJECT", version: 1, reason: "Has an illness" })).toBe(false);
    expect(ok(hrBenefitDecisionSchema, { decision: "APPROVE", version: 1, ...note })).toBe(false);
    expect(ok(hrBenefitChoiceSchema, { choice: "DECLINE", occasion: { kind: "NEW_JOINER" }, slot: "HEALTH", replaces: null, ...note })).toBe(false);
  });
});

describe("a plan", () => {
  it("has levels that fit whom it can cover", () => {
    expect(ok(hrBenefitPlanSchema, plan())).toBe(true);
    // eslint-disable-next-line sonarjs/code-eval -- an address the plan must refuse
    for (const bad of [{ maxCovered: 0 }, { relations: [] }, { levels: [] }, { levels: ["SELF"] }, { levels: ["SELF_PARTNER"], relations: ["CHILD"] }, { levels: ["SELF_CHILDREN"], relations: ["PARTNER"] }, { claimLink: "http://example.test" }, { claimLink: "javascript:alert(1)" }]) expect(ok(hrBenefitPlanSchema, plan(bad)), JSON.stringify(bad)).toBe(false);
  });
  it("covers the people of a level, and no others", () => {
    const p = { levels: ["SELF", "SELF_PARTNER", "SELF_CHILDREN", "FAMILY"] as const, relations: ["PARTNER", "CHILD"] as const, maxCovered: 3 };
    const problem = (level: (typeof p.levels)[number], ...relations: Array<"PARTNER" | "CHILD" | "PARENT">) => hrBenefitCoverProblem({ ...p, levels: [...p.levels], relations: [...p.relations] }, level, relations);
    for (const fits of [problem("SELF"), problem("SELF_PARTNER", "PARTNER"), problem("SELF_CHILDREN", "CHILD", "CHILD"), problem("FAMILY", "PARTNER", "CHILD")]) expect(fits).toBeNull();
    for (const no of [problem("SELF", "CHILD"), problem("SELF_PARTNER"), problem("SELF_PARTNER", "CHILD"), problem("SELF_CHILDREN", "PARTNER", "CHILD"), problem("FAMILY"), problem("FAMILY", "PARENT"), problem("FAMILY", "PARTNER", "PARTNER"), problem("FAMILY", "CHILD", "CHILD", "CHILD", "CHILD")]) expect(no).not.toBeNull();
  });
  it("is one of its kind for insurance and savings, and stands alone for allowances", () => {
    expect([hrBenefitSlot("HEALTH", "a"), hrBenefitSlot("HEALTH", "b"), hrBenefitSlot("WELLNESS", "a")]).toEqual(["HEALTH", "HEALTH", "plan:a"]);
  });
});

describe("a cost", () => {
  it("is the latest that has started, by level", () => {
    const costs = [{ id: 1, level: "SELF", validFrom: "2026-01-01" }, { id: 2, level: "SELF", validFrom: "2027-01-01" }, { id: 3, level: "FAMILY", validFrom: "2026-06-01" }] as const;
    const on = (level: "SELF" | "FAMILY", day: string) => hrBenefitCostOn(costs, level, day)?.id ?? null;
    expect([on("SELF", "2025-12-31"), on("SELF", "2026-12-31"), on("SELF", "2027-01-01"), on("FAMILY", "2026-05-31")]).toEqual([null, 1, 2, null]);
  });
  it("takes a decimal text only, with no more decimals than the currency has", () => {
    const cost = (employee: unknown) => ({ version: 1, level: "SELF", validFrom: "2026-01-01", employee, employer: "0", allowance: "0" });
    expect(ok(hrBenefitCostSchema, cost("1250.50"))).toBe(true);
    for (const bad of [1250.5, "1e3", "-1", "", "1,000", "0x10", "1234567890"]) expect(ok(hrBenefitCostSchema, cost(bad)), String(bad)).toBe(false);
    expect([hrBenefitAmountFits("1.50", "INR"), hrBenefitAmountFits("1.505", "INR"), hrBenefitAmountFits("1.5", "JPY"), hrBenefitAmountFits("1.505", "KWD")]).toEqual([true, false, false, true]);
  });
});

describe("when somebody may choose", () => {
  it("opens and closes a window by whole days", () => {
    const w = { opensOn: "2026-11-01", closesOn: "2026-11-30", cancelled: false };
    expect(["2026-10-31", "2026-11-01", "2026-11-30", "2026-12-01"].map((d) => hrBenefitWindowState(w, d))).toEqual(["PLANNED", "OPEN", "OPEN", "CLOSED"]);
    expect(hrBenefitWindowState({ ...w, cancelled: true }, "2026-11-10")).toBe("CANCELLED");
    const input = { name: "2027", opensOn: "2026-11-01", closesOn: "2026-11-30", coverFrom: "2027-01-01" };
    expect(ok(hrBenefitWindowSchema, input)).toBe(true);
    expect(ok(hrBenefitWindowSchema, { ...input, coverFrom: "2026-11-30" })).toBe(false);
    expect(ok(hrBenefitWindowSchema, { ...input, closesOn: "2026-10-31" })).toBe(false);
  });
  it("counts the day of the workspace, not of UTC", () => {
    // 20:00 UTC is the next day in the default zone (Asia/Kolkata).
    expect([benefitToday(new Date("2026-11-30T12:00:00Z")), benefitToday(new Date("2026-11-30T20:00:00Z"))]).toEqual(["2026-11-30", "2026-12-01"]);
  });
  it("starts with settings that pass their own schema", () => {
    expect(hrBenefitSettingsSchema.parse(HR_DEFAULT_BENEFIT_SETTINGS)).toEqual(HR_DEFAULT_BENEFIT_SETTINGS);
  });
});

describe("who may have a plan", () => {
  const rules = (over: Partial<HrBenefitRules> = {}): HrBenefitRules => ({ departmentIds: [], siteIds: [], gradeIds: [], employmentTypes: [], minServiceMonths: 0, ...over });
  const person: BenefitPerson = { id: "u", name: "Asha", departmentId: "sub", siteId: "s1", gradeId: "g1", employmentType: "FULL_TIME", joinDate: "2026-01-31", lastWorkingDate: null };
  const under = (ids: readonly string[]) => new Set(ids.flatMap((id) => (id === "top" ? ["top", "sub"] : [id])));
  const why = (r: Partial<HrBenefitRules>, over: Partial<BenefitPerson> = {}, day = "2026-06-01") => ruleProblem(rules(r), { ...person, ...over }, under, day);
  it("needs every rule that is not empty, and a department includes the ones under it", () => {
    expect([why({}), why({ departmentIds: ["top"] }), why({ siteIds: ["s1"], gradeIds: ["g1"], employmentTypes: ["FULL_TIME"] })]).toEqual([null, null, null]);
    for (const no of [why({ departmentIds: ["other"] }), why({ siteIds: ["s2"] }), why({ gradeIds: ["g2"] }), why({ employmentTypes: ["INTERN"] }), why({ siteIds: ["s1"] }, { siteId: null }), why({ departmentIds: ["top"], gradeIds: ["g2"] })]) expect(no).not.toBeNull();
  });
  it("counts months of service to the first day of cover, and nobody starts after leaving", () => {
    // Joined on 31 January: a month later is the last day of February.
    expect(servedFrom(rules({ minServiceMonths: 1 }), person)).toBe("2026-02-28");
    expect([why({ minServiceMonths: 3 }, {}, "2026-04-29"), why({ minServiceMonths: 3 }, {}, "2026-04-30")]).toEqual([expect.any(String), null]);
    expect(why({ minServiceMonths: 1 }, { joinDate: null })).not.toBeNull();
    expect([why({}, { lastWorkingDate: "2026-05-31" }), why({}, { lastWorkingDate: "2026-06-01" })]).toEqual([expect.any(String), null]);
  });
  it("ends cover with the last working day, also before the worker has written it", () => {
    const row = { status: "APPROVED", choice: "ENROL", startsOn: new Date("2026-01-01"), endsOn: null, leftOn: null, leftFinal: false };
    const left = new Date("2026-06-15");
    expect(coverEnd(row, left)).toBe("2026-06-15");
    expect(coverEnd({ ...row, endsOn: new Date("2026-03-01") }, left)).toBe("2026-03-01");
    expect(["2025-12-31", "2026-01-01", "2026-06-15", "2026-06-16"].map((d) => inForceOn(row, left, d))).toEqual([false, true, true, false]);
    expect(inForceOn({ ...row, status: "SUBMITTED" }, null, "2026-02-01")).toBe(false);
    expect(inForceOn({ ...row, choice: "DECLINE" }, null, "2026-02-01")).toBe(false);
  });
});

describe("the end of a cover", () => {
  const day = (text: string | null) => (text === null ? null : new Date(text));
  const cover = (over: { endsOn?: string; endReason?: string; leftOn?: string; leftFinal?: boolean } = {}) => ({ endsOn: day(over.endsOn ?? null), endReason: over.endReason ?? null, leftOn: day(over.leftOn ?? null), leftFinal: over.leftFinal ?? false });
  it("follows the last working day on the account, both ways, and stays when that day is taken away", () => {
    const row = cover({ leftOn: "2026-03-20" });
    expect(["2026-04-10", "2026-03-10", null].map((d) => coverEnd(row, day(d)))).toEqual(["2026-04-10", "2026-03-10", "2026-03-20"]);
    // They came back: a later leaving does not bring the old cover back.
    expect(coverEnd({ ...row, leftFinal: true }, day("2027-01-31"))).toBe("2026-03-20");
    const ended = cover({ endsOn: "2026-02-28", endReason: "ENDED" });
    expect([endReasonOf(ended, day("2026-03-20")), endReasonOf(ended, day("2026-02-01")), endReasonOf(cover(), null)]).toEqual(["ENDED", "LEFT", null]);
  });
  it("is written for a last working day that has just passed, and never without one", () => {
    const today = "2026-06-15";
    const row = (over: object = {}) => ({ id: "c", userId: "u", status: "APPROVED", choice: "ENROL", ...cover(), ...over });
    const account = (lastWorkingDate: string | null, status = "ACTIVE") => ({ status, deletedAt: null, lastWorkingDate: day(lastWorkingDate) });
    const nothing = { end: [], extend: [], keep: [], withdraw: [] };
    for (const status of ["ACTIVE", "INACTIVE"]) expect(leavingStep(account(null, status), [row(), row({ id: "w", status: "SUBMITTED" })], today)).toEqual(nothing);
    expect(leavingStep({ ...account(null), deletedAt: new Date() }, [row()], today)).toEqual(nothing);
    expect(leavingStep(account("2026-06-14", "INACTIVE"), [row(), row({ id: "w", status: "SUBMITTED" })], today)).toEqual({ ...nothing, end: ["c"], withdraw: ["w"] });
    expect(leavingStep(account(today), [row()], today)).toEqual(nothing);
    // Entered late, or passed while the module was off: HR confirms it.
    expect([leavingStep(account("2026-06-07"), [row()], today), leavingStep(account("2026-06-07"), [row()], today, true)]).toEqual([nothing, { ...nothing, end: ["c"] }]);
    const waits = row({ id: "w", status: "SUBMITTED" });
    expect([leavingStep(account("2026-06-07"), [waits], today), leavingStep(account("2026-06-07"), [waits], today, true)]).toEqual([nothing, { ...nothing, withdraw: ["w"] }]);
    const written = row({ leftOn: day("2026-03-20") });
    expect(leavingStep(account("2026-04-10"), [written], today)).toEqual({ ...nothing, end: ["c"] });
    expect(leavingStep(account("2026-07-01"), [written], today)).toEqual({ ...nothing, extend: ["c"] });
    expect([leavingStep(account(null), [written], today), leavingStep(account(null, "INACTIVE"), [written], today)]).toEqual([{ ...nothing, keep: ["c"] }, nothing]);
  });
  it("comes at the end of a month for somebody who declines", () => {
    expect(["2026-03-01", "2026-03-02", "2026-03-31", "2026-12-15"].map(monthStart)).toEqual(["2026-03-01", "2026-04-01", "2026-04-01", "2027-01-01"]);
  });
  it("takes a new name with a new birth date for another person", () => {
    const mina = { name: "Mina", relation: "CHILD", bornOn: "2020-01-01" } as const;
    expect([isSomebodyElse(mina, { ...mina, name: "Mira" }), isSomebodyElse(mina, { ...mina, bornOn: "2020-01-02" }), isSomebodyElse(mina, { ...mina, name: "Mira", bornOn: "2021-01-01" })]).toEqual([false, false, true]);
  });
});

describe("the insurer file", () => {
  const cover = (over: Partial<InsurerCover> = {}, cells: Partial<Record<0 | 1 | 2 | 3 | 4 | 5, string>> = {}): InsurerCover => {
    const c = { userId: "u1", enrolmentId: "e1", memberKey: SELF_KEY, startsOn: "2026-01-01", endsOn: null, ...over };
    return { ...c, cells: over.cells ?? ["Asha", "Asha", "Employee", "", "Only me", "", c.startsOn].map((v, i) => cells[i as 0] ?? v) };
  };
  const booked = (lines: readonly InsurerLine[]): InsurerBook[] => lines.map((l) => ({ ...l }));
  const months = (covers: Record<string, InsurerCover[]>) => {
    const books: InsurerBook[] = [];
    return Object.entries(covers).map(([month, all]) => {
      const lines = insurerLines(all, books, lastDayOf(month));
      books.push(...booked(lines));
      return lines.map((l) => [l.change, l.cells[2], l.cells.at(-1)]);
    });
  };
  it("tells what is new once, and a change or an end in the month it is known", () => {
    expect(months({ "2026-01": [cover()], "2026-02": [cover()], "2026-03": [cover({}, { 4: "My family" })], "2026-04": [cover({ endsOn: "2026-04-10" }, { 4: "My family" })], "2026-05": [cover({ endsOn: "2026-04-10" }, { 4: "My family" })] })).toEqual([
      [["ADDED", "Asha", ""]],
      [],
      [["CHANGED", "Asha", ""]],
      [["REMOVED", "Asha", "2026-04-10"]],
      []
    ]);
  });
  it("says a late start or end in the next file, and tells of a cover that came and went", () => {
    // Approved in February for January: January is closed and stays as it is.
    expect(months({ "2026-01": [], "2026-02": [cover()] })).toEqual([[], [["ADDED", "Asha", ""]]]);
    expect(months({ "2026-01": [cover({ endsOn: "2026-01-20" })], "2026-02": [cover({ endsOn: "2026-01-20" })] })).toEqual([[["ADDED", "Asha", ""], ["REMOVED", "Asha", "2026-01-20"]], []]);
    // Told, then cancelled altogether: the insurer hears that it ended on its first day.
    expect(months({ "2026-01": [cover()], "2026-02": [] })).toEqual([[["ADDED", "Asha", ""]], [["REMOVED", "Asha", "2026-01-01"]]]);
  });
  it("does not tell of a cover that has not begun, and follows somebody into the next one", () => {
    const next = cover({ enrolmentId: "e2", startsOn: "2026-03-01" });
    expect(months({ "2026-02": [cover({ endsOn: "2026-02-28" }), next], "2026-03": [cover({ endsOn: "2026-02-28" }), next] })).toEqual([[["ADDED", "Asha", ""]], [["CHANGED", "Asha", ""]]]);
  });
  it("tells a last day that moved again, later, earlier and back to none", () => {
    const until = (endsOn: string | null) => [cover({ endsOn })];
    expect(months({ "2026-02": until(null), "2026-03": until("2026-03-20"), "2026-04": until("2026-04-10"), "2026-05": until("2026-04-10"), "2026-06": until("2026-03-15"), "2026-07": until(null), "2026-08": until(null) })).toEqual([
      [["ADDED", "Asha", ""]],
      [["REMOVED", "Asha", "2026-03-20"]],
      [["REMOVED", "Asha", "2026-04-10"]],
      [],
      [["REMOVED", "Asha", "2026-03-15"]],
      [["ADDED", "Asha", ""]],
      []
    ]);
  });
  it("takes back a cover that was told as ended and turns out never to have begun, once", () => {
    const march = cover({ startsOn: "2026-03-10", endsOn: "2026-03-20" });
    const next = cover({ enrolmentId: "e2", startsOn: "2026-05-01" });
    expect(months({ "2026-03": [march], "2026-04": [], "2026-05": [next], "2026-06": [march, next] })).toEqual([
      [["ADDED", "Asha", ""], ["REMOVED", "Asha", "2026-03-20"]],
      [["REMOVED", "Asha", "2026-03-10"]],
      [["ADDED", "Asha", ""]],
      [["REMOVED", "Asha", "2026-03-20"]]
    ]);
  });
  it("tells every cover that began and ended before the one that runs", () => {
    const [one, two, three] = [cover({ startsOn: "2026-02-01", endsOn: "2026-02-14" }), cover({ enrolmentId: "e2", startsOn: "2026-02-15" }, { 4: "My family" }), cover({ enrolmentId: "e3", startsOn: "2026-03-10" })];
    const from = (rows: InsurerLine[]) => rows.map((l) => [l.change, l.cells[7], l.cells[8]]);
    // Changed on 15 February, before the first file.
    const first = insurerLines([two, one], [], "2026-02-28");
    expect(from(first)).toEqual([["ADDED", "2026-02-01", ""], ["REMOVED", "2026-02-01", "2026-02-14"], ["ADDED", "2026-02-15", ""]]);
    // A short one between the one that was told and the one that runs.
    const told = booked(insurerLines([{ ...one, endsOn: null }], [], "2026-02-28"));
    const march = [{ ...one, endsOn: "2026-02-28" }, { ...two, startsOn: "2026-03-01", endsOn: "2026-03-09", cells: [...two.cells.slice(0, 6), "2026-03-01"] }, three];
    const next = insurerLines(march, told, "2026-03-31");
    expect(from(next)).toEqual([["REMOVED", "2026-02-01", "2026-02-28"], ["ADDED", "2026-03-01", ""], ["REMOVED", "2026-03-01", "2026-03-09"], ["ADDED", "2026-03-10", ""]]);
    expect(insurerLines(march, [...told, ...booked(next)], "2026-04-30")).toEqual([]);
  });
  it("says a day without cover between two, and an end that moved under a cover told since", () => {
    const [one, two] = [cover({ endsOn: "2026-02-20" }), cover({ enrolmentId: "e2", startsOn: "2026-03-01" })];
    const told = booked(insurerLines([cover()], [], "2026-01-31"));
    expect(insurerLines([one, two], told, "2026-03-31").map((l) => [l.change, l.cells[8]])).toEqual([["REMOVED", "2026-02-20"], ["ADDED", ""]]);
    const changed = booked(insurerLines([{ ...one, endsOn: "2026-02-28" }, two], told, "2026-03-31"));
    expect(changed.map((l) => l.change)).toEqual(["CHANGED"]);
    expect(insurerLines([one, two], [...told, ...changed], "2026-04-30").map((l) => [l.change, l.enrolmentId, l.cells[8]])).toEqual([["REMOVED", "e1", "2026-02-20"]]);
  });
  it("lists an employee before the family, whatever the order of the rows", () => {
    const rows = [cover({ memberKey: "m1" }, { 1: "Aaron", 2: "Child" }), cover(), cover({ userId: "u0", enrolmentId: "e0" }, { 0: "Zed", 1: "Zed" })];
    const names = (all: InsurerCover[]) => insurerLines(all, [], "2026-01-31").map((l) => l.cells[2]);
    expect(names(rows)).toEqual(["Asha", "Aaron", "Zed"]);
    expect(names([...rows].reverse())).toEqual(names(rows));
  });
  it("lets no name run as a formula, and has one cell per head", () => {
    const [line] = insurerLines([cover({}, { 0: "=HYPERLINK(\"http://x\")", 1: "+1+cmd", 5: "@SUM(A1)" })], [], "2026-01-31");
    expect(line!.cells).toHaveLength(HR_BENEFIT_INSURER_HEADS.length);
    const csv = insurerCsv([line!.cells]);
    const cells = csv.split("\r\n")[1]!;
    expect(cells).not.toMatch(/(?:^|,)"?[=+@-]/);
    expect(insurerCsv([line!.cells])).toBe(csv);
  });
});

describe("for payroll", () => {
  const line = (over: Partial<HrBenefitPayrollLine> = {}): HrBenefitPayrollLine => ({ enrolmentId: "e", planId: "p", plan: "Health", kind: "HEALTH", currency: "INR", employee: "0.10", employer: "1000.00", allowance: "0.00", ...over });
  it("keeps what the employee and the company pay apart, and adds exactly", () => {
    expect(benefitCells([line(), line({ employee: "0.20", allowance: "50.00" })], "Asha")).toEqual(["INR", "0.30", "2000.00", "50.00"]);
    expect(benefitCells([], "Asha")).toEqual(["", "", "", ""]);
  });
  it("never adds two currencies, and says whose they are", () => {
    expect(() => benefitCells([line(), line({ currency: "USD" })], "Asha")).toThrow(expect.objectContaining({ code: "HR_PAYROLL_BENEFIT_CURRENCIES", message: expect.stringMatching(/^Asha /) }) as Error);
  });
});

describe("the migrations", () => {
  const folder = (path: string) => fileURLToPath(new URL(`../../prisma/${path}`, import.meta.url));
  const read = (path: string) => readFileSync(folder(path), "utf8");
  const tenant = read("migrations/20270215100000_hr_benefits/migration.sql");
  const control = read("control/migrations/20270215100000_hr_benefits_entitlement/migration.sql");
  const code = (sql: string) => sql.split("\n").filter((l) => !l.trimStart().startsWith("--")).join("\n");
  it("switch the module off everywhere and sell it with Enterprise only", () => {
    expect(tenant).toMatch(/`benefitsEnabled` BOOLEAN NOT NULL DEFAULT false/);
    expect([PLAN_TIER_LIMITS.STARTER.hrmsBenefitsEnabled, PLAN_TIER_LIMITS.TEAM.hrmsBenefitsEnabled, PLAN_TIER_LIMITS.ENTERPRISE.hrmsBenefitsEnabled]).toEqual([false, false, true]);
    expect(code(control)).toMatch(/hrmsBenefitsEnabled/);
    expect(code(control)).toMatch(/ENTERPRISE/);
    expect(code(control)).not.toMatch(/TEAM/);
  });
  it("can run twice and take nothing away", () => {
    expect([isRerunnable(folder("migrations"), "20270215100000_hr_benefits"), isRerunnable(folder("control/migrations"), "20270215100000_hr_benefits_entitlement")]).toEqual([true, true]);
    for (const sql of [tenant, control]) expect(code(sql)).not.toMatch(/\b(DROP|DELETE|TRUNCATE|MODIFY)\b/i);
  });
  it("make every table of the schema, and no amount is a floating point number", () => {
    const models = [...read("schema.prisma").matchAll(/^model (HrBenefit\w+)/gm)].map((m) => m[1]);
    expect(models).toHaveLength(11);
    for (const m of models) expect(tenant, m).toContain(`CREATE TABLE IF NOT EXISTS \`${m}\``);
    expect(code(tenant)).not.toMatch(/\b(DOUBLE|FLOAT)\b/i);
  });
});

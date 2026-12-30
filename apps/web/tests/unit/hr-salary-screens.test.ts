/** The salary screens' own rules: what is said while nothing is checked, who is offered an approval, and that no screen works out pay. */
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { HR_SALARY_NOT_CHECKED, type HrSalaryEntryView, type HrSalaryMyAccess } from "@timesheet/shared";
import { approveHint, blankPerson, classText, compareRows, entryLines, hasAmount, inr, missingPolicies, needsNote, nextStep, noticeText, openNotes, pollMs, readsRuns, runStep, setupSteps, sortUnusual } from "../../src/lib/hr-salary";
import { approvalText, readRule, ruleDraft } from "../../src/lib/payroll-rules";

const at = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));
const src = (rel: string) => readFileSync(at(`../../src/${rel}`), "utf8");
const none: HrSalaryMyAccess = { prepare: false, approve: false, setup: false, view: false } as HrSalaryMyAccess;

describe("the notice", () => {
  it("shows while the approval is unknown or not recorded, and a run speaks for itself", () => {
    for (const unknown of [null, undefined, {} as never]) expect(noticeText(unknown)).toBe(HR_SALARY_NOT_CHECKED);
    expect(noticeText({ notChecked: null })).toBeNull();
    expect(noticeText({ notChecked: "said by the server" })).toBe("said by the server");
  });
  it("tells the console the same", () => {
    expect(approvalText({ version: 1, enabled: true, lastCheckOn: null, approval: null, approvalOutdated: false, approvalWaits: null })).toMatch(/Not checked by a payroll professional/);
    expect(approvalText({ version: 1, enabled: true, lastCheckOn: null, approval: null, approvalOutdated: true, approvalWaits: null })).toMatch(/earlier version/);
  });
});

describe("the run", () => {
  it("is read by those who prepare, approve or view, not by set-up alone", () => {
    expect(readsRuns(undefined)).toBe(false);
    expect(readsRuns({ ...none, setup: true })).toBe(false);
    expect(readsRuns({ ...none, view: true })).toBe(true);
  });
  it("never suggests approving a trial", () => {
    expect(nextStep({ state: "READY", trial: true }).next).toBe("Compare the trial");
    const run = { state: "SENT", trial: true, notChecked: "x", can: { approve: false } } as never;
    expect(approveHint(run, { ...none, approve: true })).toBe("A trial can't be approved.");
  });
  it("says why there is no approve button", () => {
    const run = { state: "SENT", trial: false, notChecked: null, can: { approve: false } } as never;
    expect(approveHint(run, { ...none, approve: true })).toMatch(/Somebody else must/);
    expect(approveHint(run, { ...none, prepare: true })).toMatch(/did not prepare/);
    expect(approveHint({ state: "SENT", trial: false, notChecked: null, can: { approve: true } } as never, { ...none, approve: true })).toBeNull();
  });
  it("polls only while it is worked out", () => {
    expect(pollMs({ state: "CALCULATING" })).toBe(2000);
    expect(pollMs({ state: "READY" })).toBe(false);
    expect(runStep("PAID")).toBe(4);
  });
  it("puts the changes without a reason first", () => {
    const list = [{ userId: "1", name: "Asha", reasons: ["Leave."], note: "" }, { userId: "2", name: "Zoya", reasons: [], note: "" }] as never[];
    expect(openNotes(list)).toBe(1);
    expect(sortUnusual(list).map((u: { name: string }) => u.name)).toEqual(["Zoya", "Asha"]);
    expect(needsNote({ reasons: [], note: "seen" } as never)).toBe(false);
  });
});

describe("money and files", () => {
  it("shows the server's text as rupees and never a zero for nothing", () => {
    expect(inr("48250.00")).toBe("₹48,250");
    expect(inr("48250.50")).toBe("₹48,250.50");
    expect(inr(null)).toBe("-");
  });
  it("knows whether there is an amount, from the text", () => {
    for (const no of ["0", "0.00", "-0.00"]) expect(hasAmount(no), no).toBe(false);
    for (const yes of ["0.01", "-10.00", "100"]) expect(hasAmount(yes), yes).toBe(true);
  });
  it("reads a provider's file, and names what is wrong", () => {
    expect(compareRows([["Email", "Gross", "Net pay"], ["a@example.test", "₹1,00,000.00", "90000"]])).toEqual({ rows: [{ person: "a@example.test", values: { GROSS: "100000.00", NET_PAY: "90000" } }], problems: [] });
    expect(compareRows([["Name", "Gross"], ["A", "1"]]).problems[0]).toMatch(/Email or Employee ID/);
    expect(compareRows([["Email", "Gross"], ["a@example.test", "ten"]]).problems[0]).toMatch(/not an amount/);
  });
});

describe("set-up", () => {
  const entry = (patch: Partial<HrSalaryEntryView>) => ({ kind: "POLICY", subject: "NET_PAY", state: "APPROVED", fromMonth: "2027-01", values: null, ...patch }) as HrSalaryEntryView;
  it("hides the reader's own facts", () => expect(entryLines(entry({ kind: "PERSON" }))).toEqual(["Hidden: your own facts."]));
  it("counts what is approved and waiting, and who is missing", () => {
    const steps = setupSteps({ month: "2027-03", missing: ["x"], peopleWithoutTotal: 2, entries: [entry({}), entry({ kind: "SITE", state: "WAITING", subject: "s1" })] });
    expect(steps.map((s) => [s.id, s.state])).toEqual([["POLICY", "TODO"], ["PART", "TODO"], ["SITE", "WAITING"], ["REGISTRATION", "TODO"], ["PERSON", "TODO"]]);
    expect(missingPolicies([entry({})], "2027-03")).not.toContain("NET_PAY");
    expect(missingPolicies([entry({ fromMonth: "2027-04" })], "2027-03")).toContain("NET_PAY");
  });
  it("doesn't look unfinished without the tax days, which are optional", () => {
    const all = ["WORKED_OUT_BY", "PAY_POLICY", "NET_PAY", "PAY_DAY", "LEAVE_ENCASHMENT", "NOTICE_PAY", "LOAN_INTEREST", "RUN_CHECKS", "TAX_DECLARATIONS"].map((subject) => entry({ subject: subject as HrSalaryEntryView["subject"] }));
    const rules = (entries: HrSalaryEntryView[], missing: string[] = []) => setupSteps({ month: "2027-03", missing, peopleWithoutTotal: 0, entries })[0];
    expect(rules(all.slice(0, 8))).toMatchObject({ state: "DONE", detail: "8 of 8 approved. Optional and not set: Tax declarations." });
    expect(rules(all)).toMatchObject({ state: "DONE", detail: "8 of 8 approved." });
    expect(rules(all.slice(1), ["x"]).state).toBe("TODO");
  });
  it("claims nothing for a new person", () => expect(blankPerson()).toMatchObject({ opening: null, providentFund: { memberFrom: null } }));
});

describe("the class of a pay line", () => {
  it("is said in words, also when there is none", () => {
    expect(classText({ wageClass: "HOUSE_RENT", waits: false })).toBe("Class: House rent allowance");
    expect(classText({ wageClass: null, waits: false })).toBe("No class yet");
    expect(classText({ wageClass: null, waits: true })).toBe("No class yet; a class waits for a second person");
  });
});

describe("legal rules in the console", () => {
  it("refuses values that are not JSON and a rule without a source", () => {
    expect(readRule({ ...ruleDraft(null), values: "{" })).toEqual({ errors: { values: "This is not valid JSON." } });
    expect("errors" in readRule({ ...ruleDraft(null), from: "2027-04-01" })).toBe(true);
  });
});

describe("what the screens must not do", () => {
  const files = [
    ...["components/salary", "components/salary/tax"].flatMap((dir) => readdirSync(at(["..", "..", "src", dir].join("/"))).filter((f) => f.includes(".")).map((f) => `${dir}/${f}`)),
    ...["PeopleSalary", "PeopleSalarySetup", "PeopleSalaryRun", "PeopleSalaryResult", "MySalary", "MyTax", "PeopleTaxDeclarations", "PeopleTaxDeclaration"].map((p) => `pages/${p}.tsx`),
    "lib/hr-salary.ts",
    "lib/hr-salary-tax.ts",
    "services/hr-salary-api.ts",
    "services/hr-salary-tax-api.ts"
  ];
  it("keeps no pay data in the browser", () => {
    for (const file of files) expect(src(file), file).not.toMatch(/localStorage|sessionStorage|indexedDB/);
  });
  it("adds up no amount", () => {
    for (const file of files) expect(src(file), file).not.toMatch(/parseFloat|\.reduce\(|Number\([^)]*(amount|gross|net|pay)\w*\)/i);
  });
  it("offers no approval but the server's", () => expect(src("pages/PeopleSalaryRun.tsx")).toMatch(/can\.approve/));
  it("warns on every page", () => {
    for (const page of ["PeopleSalary", "PeopleSalarySetup", "PeopleSalaryRun", "PeopleSalaryResult", "MySalary", "MyTax", "PeopleTaxDeclarations", "PeopleTaxDeclaration"]) expect(src(`pages/${page}.tsx`), page).toMatch(/TrialNote/);
  });
});

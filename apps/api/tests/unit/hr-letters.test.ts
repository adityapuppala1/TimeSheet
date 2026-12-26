/**
 * Programme phase 5 D15 to D20: letters (pay, one's own, their kinds, what is frozen), the background check, and the joining plan: who
 * sees and changes each. In-memory workspace, no email. Races are in tests/integration/hr-joining.integration.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HR_DEFAULT_JOINING_SETTINGS, HR_DEFAULT_LETTER_TEMPLATES, fillHrStaffLetter, hrPresentLetterTemplates, hrStaffLetterProblem } from "@timesheet/shared";
import { as, code, ctx, gate, refused, run, setUpHiringWorld, user } from "../helpers/hr-hiring-world.js";

vi.mock("../../src/services/hrms-settings.service.js", async () => (await import("../helpers/hr-hiring-world.js")).hrmsSettingsMock());
const mail = vi.hoisted(() => ({ transactional: vi.fn(), inApp: vi.fn(), notice: vi.fn() }));
vi.mock("../../src/services/notify.service.js", () => ({ dispatchTransactional: mail.transactional, dispatchInAppToMany: mail.inApp, dispatchNotification: mail.notice }));
vi.mock("../../src/services/hr-hiring/company.js", () => ({ hrCompanyName: async () => "Acme" }));
vi.mock("../../src/services/planning.service.js", async (original) => ({ ...(await original<object>()), getPlanningSettings: async () => ({ workingDays: [1, 2, 3, 4, 5] }) }));
/** Filing writes a real document: the integration test. */
const filing = vi.hoisted(() => vi.fn());
vi.mock("../../src/services/hr-letters/filing.js", async (original) => ({ ...(await original<object>()), fileHrLetter: filing, hrLetterPdf: async () => Buffer.from("%PDF-x") }));

const letters = await import("../../src/services/hr-letters/letters.service.js");
const checks = await import("../../src/services/hr-joining/background.js");
const plans = await import("../../src/services/hr-joining/plan.js");

const PAY = { currency: "INR", lines: [{ label: "Basic", amount: 1_234_567, basic: true }] };
const HAS_PAY = /1234567|12,34,567/;
const WITH_PAY = "Dear {{personName}}, you join as {{designation}} on {{joiningDate}} for {{totalPay}}.";
const NO_PAY = "Dear {{personName}}, you join as {{designation}} on {{joiningDate}}.";
const LETTER = (over: object = {}) => ({ kind: "APPOINTMENT", personName: "Asha Rao", body: WITH_PAY, letterDate: "2026-12-25", skillCategory: null, contractEndsOn: null, confirmedOn: null, pay: PAY, ...over });
const without = (from: object, ...keys: string[]) => Object.fromEntries(Object.entries(from).filter(([k]) => !keys.includes(k)));
/** Manages HR records, but holds neither right that shows pay. */
const clerk = () => ({ ...as("tara"), permissions: ["hr:view", "hr:manage"] });
const reader = () => ({ ...as("tara"), permissions: ["hr:view"] });
const admin = () => ({ ...as("omar"), role: "ADMIN", permissions: ["users:manage", "audit:view", "settings:manage"] });
const row = (id: string) => ctx.world.hrLetter.find((l) => l.id === id)!;
const seen = (id: string) => ({ seen: row(id).seen as number });
const create = (over: object = {}, who: ReturnType<typeof as> = as("hana"), id = "asha") => run(() => letters.createHrLetter(who, "people", id, LETTER(over)));
const NO_PERSON = [404, "HR_PERSON_NOT_FOUND"];

beforeEach(() => {
  setUpHiringWorld();
  gate.onboarding = true;
  gate.documents = true;
  ctx.client.holiday = { findMany: async () => [] };
  ctx.client.hrLetter.delete = (args: { where: { id: string } }) => ctx.client.hrLetter.deleteMany(args);
  Object.assign(user("asha"), { joinDate: new Date("2027-01-11T00:00:00Z") });
  for (const mock of [...Object.values(mail), filing]) mock.mockReset().mockResolvedValue({ ok: true });
});

describe("letters: pay", () => {
  it("one that uses pay is refused without the right to see it, whether pay is sent or not", async () => {
    for (const pay of [PAY, null, undefined]) expect(await code(() => letters.createHrLetter(clerk(), "people", "asha", LETTER({ pay })))).toEqual([403, "HR_LETTER_PAY"]);
    expect(ctx.world.hrLetter).toHaveLength(0);
    expect((await create({ body: NO_PAY, pay: undefined }, clerk())).usesPay).toBe(false);
    expect((await run(() => letters.listHrLetters(clerk(), "people", "asha"))).can).toEqual({ create: true, seePay: false });
  });

  it("is neither shown nor given away by an edit, an issue, a revision or a download, and each reading of it is written down", async () => {
    const { id } = await create();
    const hidden = await run(() => letters.getHrLetter(clerk(), id));
    expect(hidden).toMatchObject({ usesPay: true, pay: null, parts: null, body: null, can: { edit: false, issue: false, seePay: false } });
    expect(JSON.stringify(hidden)).not.toMatch(HAS_PAY);
    const form = without(LETTER(), "kind", "pay");
    expect(await code(() => letters.updateHrLetter(clerk(), id, { ...seen(id), ...form, body: NO_PAY }))).toEqual([403, "HR_LETTER_PAY"]);
    expect(await code(() => letters.issueHrLetter(clerk(), id, seen(id)))).toEqual([403, "HR_LETTER_PAY"]);
    const before = ctx.world.auditLog.length;
    expect((await run(() => letters.getHrLetter(as("hana"), id))).pay).toMatchObject(PAY);
    expect(ctx.world.auditLog.slice(before).map((a) => a.action)).toEqual(["hr.letter_viewed"]);
    await run(() => letters.issueHrLetter(as("hana"), id, seen(id)));
    expect(await code(() => letters.downloadHrLetter(clerk(), id))).toEqual([403, "HR_LETTER_PAY"]);
    expect(await code(() => letters.reviseHrLetter(clerk(), id, seen(id)))).toEqual([403, "HR_LETTER_PAY"]);
    await run(() => letters.downloadHrLetter(as("hana"), id));
    expect(ctx.world.auditLog.at(-1)!.action).toBe("hr.letter_downloaded");
  });

  it("is sealed in the row, and never stands in the audit; a text without pay keeps none", async () => {
    const { id } = await create();
    expect(JSON.stringify([row(id), ctx.world.auditLog])).not.toMatch(/1234567|Asha Rao, you join/);
    expect((await create({ body: NO_PAY })).pay).toBeNull();
  });
});

describe("letters: who, and when", () => {
  it("nobody writes their own, and they see it only once it is issued", async () => {
    const own = { ...clerk(), id: "asha", permissions: as("hana").permissions };
    expect(await code(() => letters.createHrLetter(own, "people", "asha", LETTER()))).toEqual([403, "HR_LETTER_SELF"]);
    const { id } = await create();
    expect(await refused(() => letters.getHrLetter(own, id))).toEqual(await refused(() => letters.getHrLetter(own, "nothing")));
    expect((await run(() => letters.listHrLetters(own, "people", "asha"))).items).toEqual([]);
    for (const write of [() => letters.issueHrLetter(own, id, seen(id)), () => letters.removeHrLetter(own, id, seen(id))]) expect((await refused(write))[0]).toBe(404);
  });

  it("without hr:view a letter does not exist; with it alone nothing can be changed", async () => {
    const { id } = await create({ body: NO_PAY });
    for (const viewer of [admin(), as("ravi"), as("asha")]) {
      expect(await code(() => letters.getHrLetter(viewer, id))).toEqual([404, "HR_LETTER_NOT_FOUND"]);
      expect(await code(() => letters.listHrLetters(viewer, "people", "asha"))).toEqual(NO_PERSON);
    }
    expect((await run(() => letters.getHrLetter(reader(), id))).can).toMatchObject({ edit: false, issue: false, remove: false });
    expect(await code(() => letters.removeHrLetter(reader(), id, seen(id)))).toEqual([403, "HR_LETTER_FORBIDDEN"]);
  });

  it("an exit letter needs an accepted exit; a confirmation is for an employee; one with a gap is not issued", async () => {
    const LEAVING = "{{personName}} {{designation}} {{joiningDate}} {{lastWorkingDay}}";
    for (const kind of ["RELIEVING", "EXPERIENCE"]) expect(await code(() => letters.createHrLetter(as("hana"), "people", "asha", LETTER({ kind, body: LEAVING, pay: null })))).toEqual([409, "HR_LETTER_STATE"]);
    ctx.world.hrPreJoiner.push({ id: "pj-1", name: "Priya", status: "ACCEPTED", erasedAt: null, userId: null, designation: "Engineer", managerId: "ravi", plannedJoinDate: new Date("2027-01-11T00:00:00Z") });
    expect((await refused(() => letters.createHrLetter(as("hana"), "joiners", "pj-1", LETTER({ kind: "CONFIRMATION", body: "{{personName}} {{confirmedOn}}", confirmedOn: "2026-12-01" }))))[1]).toBe("HR_LETTER_KIND");
    const { id, missing } = await create({ body: `${NO_PAY} {{contractEndDate}}` });
    expect(missing).toEqual(["contractEndDate"]);
    expect(await code(() => letters.issueHrLetter(as("hana"), id, seen(id)))).toEqual([422, "HR_LETTER_INCOMPLETE"]);
  });

  it("an issued one is frozen: no edit, no deletion, and what a name holds is not filled again", async () => {
    const { id } = await create({ body: NO_PAY, personName: "Asha {{totalPay}}" });
    await run(() => letters.issueHrLetter(as("hana"), id, seen(id)));
    const form = without(LETTER({ body: NO_PAY }), "kind");
    expect(await code(() => letters.updateHrLetter(as("hana"), id, { ...seen(id), ...form }))).toEqual([409, "HR_LETTER_STATE"]);
    expect(await code(() => letters.removeHrLetter(as("hana"), id, seen(id)))).toEqual([409, "HR_LETTER_STATE"]);
    Object.assign(user("asha"), { designation: "Director" });
    const text = (await run(() => letters.getHrLetter(as("hana"), id))).parts!.map((p) => (p.kind === "TEXT" ? p.text : "")).join("");
    expect(text).toContain("Asha {{totalPay}}");
    expect(text).not.toContain("Director");
    const next = await run(() => letters.reviseHrLetter(as("hana"), id, seen(id)));
    expect([next.version, next.status, row(id).status]).toEqual([2, "DRAFT", "ISSUED"]);
  });

  it("with the module off a letter is read and a draft deleted, and nothing new is made", async () => {
    const { id } = await create();
    gate.onboarding = false;
    expect(await code(() => letters.createHrLetter(as("hana"), "people", "asha", LETTER()))).toEqual([403, "HRMS_MODULE_OFF"]);
    expect((await run(() => letters.getHrLetter(as("hana"), id))).id).toBe(id);
    await run(() => letters.removeHrLetter(as("hana"), id, seen(id)));
    expect(ctx.world.hrLetter).toHaveLength(0);
  });
});

describe("letters: the default texts of an exit", () => {
  const values = { letterCode: "LTR-1", letterDate: "26 December 2026", companyName: "Acme", senderName: "Hana", senderTitle: "HR", personName: "Asha Rao", designation: "Engineer", lastWorkingDay: "21 December 2026", joiningDate: "4 March 2024", employeeCode: "AC-17", department: "Product" };
  const bodyOf = (id: string) => HR_DEFAULT_LETTER_TEMPLATES.find((t) => t.id === id)!.body;
  const filled = (id: string, over: object = {}) => {
    const { parts, missing } = fillHrStaffLetter(bodyOf(id), { ...values, ...over });
    return { missing, text: parts.map((p) => (p.kind === "TEXT" ? p.text : "")).join("") };
  };

  it("name the joining date and the employee code", () => {
    const relieving = filled("relieving");
    expect(relieving.text).toContain("\n\nYou joined us on 4 March 2024. Your employee code was AC-17.\n\n");
    expect(filled("experience").text).toContain("This is to confirm that Asha Rao (employee code AC-17) worked with Acme from 4 March 2024 to 21 December 2026.\n\nThe last role held was Engineer in the Product department.");
    expect([relieving.missing, ...HR_DEFAULT_LETTER_TEMPLATES.map((t) => hrStaffLetterProblem(t.kind, t.body))]).toEqual([[], null, null, null, null]);
  });

  it("leave a sentence out when its value is not known, without a gap or a bracket", () => {
    const none = filled("relieving", { joiningDate: undefined, employeeCode: undefined });
    expect(none.missing).toEqual([]);
    expect(none.text).toContain("on 21 December 2026.\n\nWe thank you");
    expect(filled("relieving", { joiningDate: undefined }).text).toContain("\n\nYour employee code was AC-17.\n\n");
    const short = filled("experience", { employeeCode: undefined, department: "" });
    expect(short.text).toContain("Asha Rao worked with Acme");
    expect(short.text).toContain("The last role held was Engineer.");
    expect(none.text + short.text).not.toMatch(/\[\[|\]\]|\{\{| {2}|\n{3}/);
    // Outside such a part a missing value still stops the letter, and brackets in a value are the value's.
    expect(filled("relieving", { designation: undefined }).missing).toEqual(["designation"]);
    expect(filled("relieving", { designation: "[[x]]" }).text).toContain("role of [[x]] at");
  });

  it("an untouched first text reads as the present one; one that somebody changed stays", async () => {
    const SIGNED = "For {{companyName}}\n{{senderName}}\n{{senderTitle}}";
    const first = ["{{letterCode}}\n{{letterDate}}", "Dear {{personName}},", "You worked at {{companyName}} as {{designation}}. You are relieved of your duties from the end of {{lastWorkingDay}}, your last working day.", "We wish you well.", SIGNED].join("\n\n");
    const stored = { id: "relieving", kind: "RELIEVING" as const, name: "Standard relieving letter", body: first };
    expect(hrPresentLetterTemplates([stored])[0].body).toBe(bodyOf("relieving"));
    for (const own of [{ ...stored, body: `${first} ` }, { ...stored, name: "Ours" }, { ...stored, id: "x-1" }]) expect(hrPresentLetterTemplates([own])).toEqual([own]);
    const { getHrJoiningSettings } = await import("../../src/services/hr-joining/settings.js");
    ctx.world.hrJoiningSettings.push({ id: "default", ...HR_DEFAULT_JOINING_SETTINGS, version: 4, letterTemplates: [stored, { ...stored, id: "ours", body: "{{personName}} {{lastWorkingDay}}" }] });
    expect((await run(() => getHrJoiningSettings())).letterTemplates.map((t) => t.body)).toEqual([bodyOf("relieving"), "{{personName}} {{lastWorkingDay}}"]);
    ctx.world.hrJoiningSettings.length = 0;
  });
});

describe("the background check", () => {
  const CHECK = { seen: 0, status: "CONCERN", provider: "Checkers Ltd", agreed: true, note: "MARKER a gap of two years" };
  const save = (over: object = {}, who = as("hana")) => run(() => checks.saveHrBackgroundCheck(who, "people", "asha", { ...CHECK, ...over }));

  it("without the right to restricted documents only its existence is known, and nothing can be written", async () => {
    expect(await code(() => checks.getHrBackgroundCheck(clerk(), "people", "asha"))).toEqual([404, "HR_BACKGROUND_NOT_FOUND"]);
    expect(await code(() => checks.saveHrBackgroundCheck(clerk(), "people", "asha", CHECK))).toEqual([403, "HR_BACKGROUND_FORBIDDEN"]);
    await save();
    const blank = await run(() => checks.getHrBackgroundCheck(clerk(), "people", "asha"));
    expect(blank).toEqual({ seen: 0, status: "NOT_STARTED", provider: "", agreed: false, note: "", report: null, updatedAt: null, updatedBy: null, can: { see: false, edit: false } });
    expect((await run(() => checks.getHrBackgroundCheck(as("hana"), "people", "asha"))).can).toEqual({ see: true, edit: true });
    for (const viewer of [admin(), as("ravi"), as("asha")]) expect(await code(() => checks.getHrBackgroundCheck(viewer, "people", "asha"))).toEqual(NO_PERSON);
  });

  it("nobody sees their own, whatever their rights", async () => {
    await save();
    const own = { ...as("hana"), id: "asha" };
    expect(await code(() => checks.getHrBackgroundCheck(own, "people", "asha"))).toEqual(NO_PERSON);
    expect(await code(() => checks.saveHrBackgroundCheck(own, "people", "asha", { ...CHECK, seen: 1, status: "CLEAR" }))).toEqual(NO_PERSON);
  });

  it("the note is sealed, stays out of the audit, and opening it is written down", async () => {
    expect((await save()).note).toBe(CHECK.note);
    expect(JSON.stringify([ctx.world.hrBackgroundCheck, ctx.world.auditLog])).not.toContain("MARKER");
    expect(ctx.world.auditLog.map((a) => a.action)).toEqual(["hr.background_check_updated", "hr.background_check_viewed"]);
    expect(await code(() => checks.saveHrBackgroundCheck(as("hana"), "people", "asha", CHECK))).toEqual([409, "HR_JOINING_CHANGED"]);
  });

  it("does not start without the person's agreement", async () => {
    await expect(save({ agreed: false })).rejects.toMatchObject({ name: "ZodError" });
    expect(ctx.world.hrBackgroundCheck).toHaveLength(0);
  });
});

describe("the joining plan", () => {
  const { firstWeek } = HR_DEFAULT_JOINING_SETTINGS;
  const PLAN = (over: object = {}) => ({ seen: 0, buddyId: "tara", firstWeek: [{ id: "w1", day: 1, title: "Welcome", withPersonId: "ravi" }], goals: [{ id: "g1", dueDay: 30, title: "Know the product" }], ...over });
  const save = (who: ReturnType<typeof as>, over: object = {}) => run(() => plans.saveHrJoiningPlan(who, "people", "asha", PLAN(over)));
  const view = (who: ReturnType<typeof as>) => run(() => plans.getHrJoiningPlan(who, "people", "asha"));

  it("is edited by HR and the person's manager, read by a reader of HR and by them, and the buddy sees the first week only", async () => {
    expect((await view(as("ravi"))).firstWeek).toHaveLength(firstWeek.length);
    await save(as("ravi"));
    expect((await view(as("hana"))).can).toEqual({ edit: true, markGoals: true });
    for (const who of [reader(), as("asha")]) expect(await view({ ...who, id: who.id === "tara" ? "fay" : who.id })).toMatchObject({ goals: [{ id: "g1" }], can: { edit: false, markGoals: false } });
    expect(await view(as("tara"))).toMatchObject({ goals: null, firstWeek: [{ id: "w1" }], can: { edit: false } });
    for (const who of [as("omar"), as("mira"), admin()]) expect(await code(() => plans.getHrJoiningPlan(who, "people", "asha"))).toEqual(NO_PERSON);
    for (const who of [as("asha"), as("tara"), as("omar")]) expect(await code(() => plans.saveHrJoiningPlan(who, "people", "asha", PLAN({ seen: 1 })))).toEqual(NO_PERSON);
    expect(await code(() => plans.saveHrJoiningPlan({ ...as("hana"), id: "asha" }, "people", "asha", PLAN({ seen: 1 })))).toEqual(NO_PERSON);
  });

  it("a buddy is somebody else who is active; a goal that is done keeps its text", async () => {
    for (const buddyId of ["asha", "ravi", "bot", "nobody"]) expect((await refused(() => plans.saveHrJoiningPlan(as("hana"), "people", "asha", PLAN({ buddyId }))))[0], buddyId).toBe(422);
    await save(as("hana"));
    await run(() => plans.markHrJoiningGoal(as("ravi"), "people", "asha", "g1", { seen: 1, done: true }));
    for (const goals of [[], [{ id: "g1", dueDay: 30, title: "Something easier" }]]) expect(await code(() => plans.saveHrJoiningPlan(as("ravi"), "people", "asha", PLAN({ seen: 2, goals })))).toEqual([422, "HR_JOINING_INVALID"]);
    expect(await code(() => plans.saveHrJoiningPlan(as("ravi"), "people", "asha", PLAN({ seen: 1 })))).toEqual([409, "HR_JOINING_CHANGED"]);
    expect(JSON.stringify(ctx.world.auditLog)).not.toMatch(/Know the product|Something easier/);
  });

  it("the search for colleagues is only for who may edit this plan", async () => {
    expect(await code(() => plans.searchHrPlanColleagues(as("asha"), "people", "asha", { q: "ta" }))).toEqual(NO_PERSON);
    expect((await run(() => plans.searchHrPlanColleagues(as("ravi"), "people", "asha", { q: String(user("omar").name) }))).items.map((p) => p.id)).toEqual(["omar"]);
  });
});

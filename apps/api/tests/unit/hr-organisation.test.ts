/**
 * Programme phase 1: the organisation, number series, approval chain and AI switch services against the in-memory tenant of
 * tests/helpers/hr-change-world.ts. The AI call and the module gate are mocked. Invented data only. Races and the migration run on
 * real MySQL in tests/integration/hr-organisation.integration.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HR_AI_FEATURES_NOT_READY, hrAiFeatures, type HrAiFeature } from "@timesheet/shared";
import { AppError } from "../../src/middleware/error.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ core: true }));
vi.mock("../../src/services/hrms-settings.service.js", async () => {
  const { AppError: Err } = await import("../../src/middleware/error.js");
  return {
    HRMS_SETTINGS_ID: "global",
    isHrmsModuleOn: vi.fn(async () => gate.core),
    assertHrmsModuleEnabled: vi.fn(async () => {
      if (!gate.core) throw new Err(403, "People (HR) is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
    })
  };
});
type MatchParams = { kind: string; texts: string[]; targets: string[]; userId?: string };
const ai = vi.hoisted(() => ({ ready: true, calls: [] as unknown[], answer: (_p: unknown): Map<number, number> => new Map() }));
vi.mock("../../src/services/ai.service.js", () => ({
  isHrOrgMatchAiReady: vi.fn(async () => ai.ready),
  draftHrJobDescription: vi.fn(async () => ({})),
  matchHrOrgTexts: vi.fn(async (params: unknown) => {
    ai.calls.push(params);
    return ai.answer(params);
  })
}));

const org = await import("../../src/services/hr-organisation/organisation.service.js");
const series = await import("../../src/services/hr-organisation/number-series.service.js");
const chains = await import("../../src/services/hr-organisation/approval-chains.service.js");
const switches = await import("../../src/services/hr-organisation/ai-features.js");

let world: HrChangeWorld;
let client: Record<string, any>;
const HANA = { id: "hana", ip: "10.0.0.9" };
const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, "org-1");

async function refused(fn: () => Promise<unknown>): Promise<AppError> {
  const error = await run(fn).then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(AppError);
  return error as AppError;
}
const code = async (fn: () => Promise<unknown>) => {
  const e = await refused(fn);
  return [e.statusCode, e.code];
};

const DEPT = { name: "Engineering", code: "ENG", parentId: null, headId: null, costCentre: null };
const addDept = (over: Partial<typeof DEPT> | Record<string, unknown> = {}) => run(() => org.saveHrDepartment(HANA, null, { ...DEPT, ...over }));
const view = (canManage = true) => run(() => org.getHrOrganisation(canManage));
const alias = (kind: string, text: string, targetId: string) => run(() => org.addHrOrgAlias(HANA, { kind, text, targetId }));

beforeEach(() => {
  world = emptyHrWorld();
  seedHrRoles(world);
  addHrUser(world, { id: "hana", role: "HR_ADMIN" });
  addHrUser(world, { id: "ravi", role: "MANAGER" });
  addHrUser(world, { id: "gone", role: "MANAGER", status: "INACTIVE" });
  addHrUser(world, { id: "bot", role: "EMPLOYEE", isAgent: true });
  world.hrmsSettings.push({ id: "global", enabled: true, aiFeatures: null });
  client = hrWorldClient(world).client;
  // The people counts are raw SQL: answered here from the world, one row per exact spelling.
  const locks = client.$queryRaw;
  client.$queryRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const column = /GROUP BY u\.(department|designation)/.exec(strings.join("?"))?.[1];
    if (!column) return locks(strings, ...values);
    const counts = new Map<string | null, bigint>();
    for (const u of world.user) if (u.status === "ACTIVE" && !u.deletedAt && !u.isAgent && u.accountType === "EMPLOYEE") counts.set(u[column], (counts.get(u[column]) ?? 0n) + 1n);
    return [...counts].map(([text, people]) => ({ text, people }));
  };
  gate.core = true;
  ai.ready = true;
  ai.calls = [];
  ai.answer = () => new Map();
});

const AI_OFF = Object.fromEntries(hrAiFeatures.map((f) => [f, false])) as Record<HrAiFeature, boolean>;

describe("departments (D3, D4)", () => {
  it("creates one, owns its name, counts its people and audits ids only", async () => {
    addHrUser(world, { id: "p1", role: "EMPLOYEE", department: "engineering " });
    addHrUser(world, { id: "p2", role: "EMPLOYEE", department: "Engineering" });
    const d = await addDept({ headId: "ravi", costCentre: "  " });
    expect(d).toMatchObject({ name: "Engineering", code: "ENG", head: { id: "ravi", active: true }, costCentre: null, aliases: [], people: 2, archived: false });
    expect(world.auditLog).toHaveLength(1);
    expect(world.auditLog[0]).toMatchObject({ actorId: "hana", action: "hr.department_created", entity: "HrDepartment", entityId: d.id, metadata: { changed: [] }, ipAddress: "10.0.0.9" });
  });

  it("a rename keeps the old name as an alias, so people still match, and never touches their text", async () => {
    addHrUser(world, { id: "p1", role: "EMPLOYEE", department: "Engineering" });
    const d = await addDept();
    const renamed = await run(() => org.saveHrDepartment(HANA, d.id, { ...DEPT, name: "Product Engineering" }));
    expect(renamed).toMatchObject({ name: "Product Engineering", aliases: ["Engineering"], people: 1 });
    expect(world.user.find((u) => u.id === "p1")!.department).toBe("Engineering");
    // Back again: its own alias may become the name.
    expect(await run(() => org.saveHrDepartment(HANA, d.id, DEPT))).toMatchObject({ name: "Engineering", aliases: ["Product Engineering"] });
    // The same text in another case only changes how it is written.
    expect(await run(() => org.saveHrDepartment(HANA, d.id, { ...DEPT, name: "ENGINEERING" }))).toMatchObject({ name: "ENGINEERING", aliases: ["Product Engineering"] });
    expect(world.auditLog.at(-1)).toMatchObject({ action: "hr.department_updated", metadata: { changed: ["name"] } });
  });

  it("a name, an alias or a code belongs to one department, archived ones included", async () => {
    const d = await addDept();
    await alias("DEPARTMENT", "Dev", d.id);
    await run(() => org.setHrDepartmentArchived(HANA, d.id, true));
    expect(await code(() => org.saveHrDepartment(HANA, null, { ...DEPT, name: " engineering", code: "E2" }))).toEqual([409, "HR_ORG_NAME_TAKEN"]);
    expect(await code(() => org.saveHrDepartment(HANA, null, { ...DEPT, name: "DEV", code: "E2" }))).toEqual([409, "HR_ORG_NAME_TAKEN"]);
    expect(await code(() => org.saveHrDepartment(HANA, null, { ...DEPT, name: "Other" }))).toEqual([409, "HR_ORG_CODE_TAKEN"]);
    // The refused creates left nothing behind.
    expect(world.hrDepartment).toHaveLength(1);
    expect(world.hrOrgText).toHaveLength(2);
    // A designation may share the text.
    await run(() => org.saveHrDesignation(HANA, null, { name: "Engineering", gradeId: null, jobFamily: null }));
  });

  it("refuses a parent that is itself, a descendant, archived or unknown", async () => {
    const a = await addDept();
    const b = await addDept({ name: "Platform", code: "PLT", parentId: a.id });
    const c = await addDept({ name: "Data", code: "DAT", parentId: b.id });
    const reparent = (parentId: string) => code(() => org.saveHrDepartment(HANA, a.id, { ...DEPT, parentId }));
    expect(await reparent(a.id)).toEqual([409, "HR_ORG_CYCLE"]);
    expect(await reparent(c.id)).toEqual([409, "HR_ORG_CYCLE"]);
    expect(await reparent("nobody")).toEqual([422, "HR_ORG_NOT_FOUND"]);
    const old = await addDept({ name: "Old", code: "OLD" });
    await run(() => org.setHrDepartmentArchived(HANA, old.id, true));
    expect(await reparent(old.id)).toEqual([422, "HR_ORG_NOT_FOUND"]);
    expect(await code(() => org.saveHrDepartment(HANA, "nobody", DEPT))).toEqual([404, "HR_ORG_NOT_FOUND"]);
  });

  it("the head is an active human; an old head who left does not block an unrelated edit", async () => {
    for (const headId of ["gone", "bot", "nobody", "RAVI"]) expect(await code(() => org.saveHrDepartment(HANA, null, { ...DEPT, headId })), headId).toEqual([422, "HR_ORG_PERSON_INVALID"]);
    const d = await addDept({ headId: "ravi" });
    world.user.find((u) => u.id === "ravi")!.status = "INACTIVE";
    expect(await run(() => org.saveHrDepartment(HANA, d.id, { ...DEPT, headId: "ravi", costCentre: "CC1" }))).toMatchObject({ costCentre: "CC1", head: { id: "ravi", active: false } });
  });

  it("archiving needs its live children gone, keeps the match, and restoring needs a live parent", async () => {
    addHrUser(world, { id: "p1", role: "EMPLOYEE", department: "Platform" });
    const a = await addDept();
    const b = await addDept({ name: "Platform", code: "PLT", parentId: a.id });
    expect(await code(() => org.setHrDepartmentArchived(HANA, a.id, true))).toEqual([409, "HR_ORG_HAS_CHILDREN"]);
    expect(await run(() => org.setHrDepartmentArchived(HANA, b.id, true))).toMatchObject({ archived: true, people: 1 });
    expect((await view()).unmatched).toEqual([]);
    await run(() => org.setHrDepartmentArchived(HANA, a.id, true));
    expect(await code(() => org.setHrDepartmentArchived(HANA, b.id, false))).toEqual([409, "HR_ORG_PARENT_ARCHIVED"]);
    // Twice is once.
    const audits = world.auditLog.length;
    await run(() => org.setHrDepartmentArchived(HANA, a.id, true));
    expect(world.auditLog).toHaveLength(audits);
  });

  it("a save that changes nothing writes nothing, and nothing is written with People switched off", async () => {
    const d = await addDept();
    await run(() => org.saveHrDepartment(HANA, d.id, DEPT));
    expect(world.auditLog).toHaveLength(1);
    gate.core = false;
    for (const write of [
      () => org.saveHrDepartment(HANA, null, { ...DEPT, name: "X", code: "X" }),
      () => org.setHrDepartmentArchived(HANA, d.id, true),
      () => org.saveHrGrade(HANA, null, { name: "L1", rank: 1 }),
      () => org.saveHrDesignation(HANA, null, { name: "Analyst", gradeId: null, jobFamily: null }),
      () => org.addHrOrgAlias(HANA, { kind: "DEPARTMENT", text: "Dev", targetId: d.id }),
      () => org.suggestHrOrganisationMatches(HANA),
      () => series.saveHrNumberSeries(HANA, "DEFAULT", SERIES),
      () => chains.saveHrApprovalChain(HANA, "OFFER", CHAIN),
      () => switches.setHrAiFeature(HANA, "DEPARTMENT_MATCH", true, ["core"])
    ]) {
      expect(await code(write)).toEqual([403, "HRMS_MODULE_OFF"]);
    }
    expect(await view()).toMatchObject({ canEdit: false, departments: [{ id: d.id }] });
  });
});

describe("designations and grades", () => {
  it("a designation carries a live grade; an archived grade it already has is kept", async () => {
    const g = await run(() => org.saveHrGrade(HANA, null, { name: "L2", rank: 2 }));
    const d = await run(() => org.saveHrDesignation(HANA, null, { name: "Analyst", gradeId: g.id, jobFamily: "Finance" }));
    expect(d).toMatchObject({ grade: { id: g.id, name: "L2" }, jobFamily: "Finance" });
    expect(await run(() => org.setHrGradeArchived(HANA, g.id, true))).toMatchObject({ archived: true, designations: 1 });
    expect(await code(() => org.saveHrDesignation(HANA, null, { name: "Lead", gradeId: g.id, jobFamily: null }))).toEqual([422, "HR_ORG_NOT_FOUND"]);
    expect(await run(() => org.saveHrDesignation(HANA, d.id, { name: "Analyst", gradeId: g.id, jobFamily: null }))).toMatchObject({ jobFamily: null, grade: { name: "L2" } });
    expect(await run(() => org.setHrDesignationArchived(HANA, d.id, true))).toMatchObject({ archived: true });
  });

  it("a grade name is used once, whatever its case", async () => {
    const g = await run(() => org.saveHrGrade(HANA, null, { name: "Level 1", rank: 1 }));
    expect(await code(() => org.saveHrGrade(HANA, null, { name: "level  1", rank: 2 }))).toEqual([409, "HR_ORG_NAME_TAKEN"]);
    expect(await run(() => org.saveHrGrade(HANA, g.id, { name: "LEVEL 1", rank: 3 }))).toMatchObject({ name: "LEVEL 1", rank: 3 });
  });
});

describe("aliases (D3)", () => {
  it("one owner; adding it again is fine; the current name cannot be removed", async () => {
    const a = await addDept();
    const b = await addDept({ name: "Sales", code: "SAL" });
    await alias("DEPARTMENT", "Dev Team", a.id);
    await alias("DEPARTMENT", " dev  team", a.id);
    expect(world.hrOrgText.filter((t) => t.textKey === "dev team")).toHaveLength(1);
    expect(await code(() => org.addHrOrgAlias(HANA, { kind: "DEPARTMENT", text: "DEV TEAM", targetId: b.id }))).toEqual([409, "HR_ORG_ALIAS_TAKEN"]);
    expect(await code(() => org.addHrOrgAlias(HANA, { kind: "DEPARTMENT", text: "engineering", targetId: b.id }))).toEqual([409, "HR_ORG_ALIAS_TAKEN"]);
    expect(await code(() => org.addHrOrgAlias(HANA, { kind: "DESIGNATION", text: "x1", targetId: a.id }))).toEqual([422, "HR_ORG_NOT_FOUND"]);
    expect(await code(() => org.removeHrOrgAlias(HANA, { kind: "DEPARTMENT", text: "Engineering" }))).toEqual([409, "HR_ORG_ALIAS_TAKEN"]);
    await run(() => org.removeHrOrgAlias(HANA, { kind: "DEPARTMENT", text: "DEV team" }));
    expect(await code(() => org.removeHrOrgAlias(HANA, { kind: "DEPARTMENT", text: "DEV team" }))).toEqual([404, "HR_ORG_NOT_FOUND"]);
    expect(world.auditLog.slice(-2).map((l) => [l.action, l.metadata])).toEqual([
      ["hr.org_alias_added", { kind: "DEPARTMENT" }],
      ["hr.org_alias_removed", { kind: "DEPARTMENT" }]
    ]);
  });
});

describe("unmatched text and suggestions (D7)", () => {
  async function arrange() {
    const d = await addDept();
    await addDept({ name: "Finance", code: "FIN" });
    for (const [i, department] of ["Enginering", "Enginering", "Bean counters", null, "Finance"].entries()) addHrUser(world, { id: `p${i}`, role: "EMPLOYEE", department, designation: "Analyst" });
    return d;
  }

  it("lists text no entry owns, most people first, with a rule's suggestion", async () => {
    const d = await arrange();
    const v = await view();
    expect(v.unmatched).toEqual([
      { kind: "DEPARTMENT", text: "Enginering", people: 2, suggestion: { id: d.id, name: "Engineering", source: "rules" } },
      { kind: "DEPARTMENT", text: "Bean counters", people: 1, suggestion: null },
      { kind: "DESIGNATION", text: "Analyst", people: 5, suggestion: null }
    ]);
    expect(v).toMatchObject({ peopleWithoutDepartment: 3, canEdit: true, aiMatching: false });
    expect((await view(false)).canEdit).toBe(false);
  });

  it("AI is asked only when the switch is on, only about what the rules could not match, and never with a person or a count", async () => {
    await arrange();
    ai.answer = () => new Map([[0, 1]]);
    expect((await run(() => org.suggestHrOrganisationMatches(HANA))).items[1].suggestion).toBeNull();
    expect(ai.calls).toEqual([]);

    await run(() => switches.setHrAiFeature(HANA, "DEPARTMENT_MATCH", true, ["core"]));
    const { items } = await run(() => org.suggestHrOrganisationMatches(HANA));
    // No designations exist, so only the departments were asked about.
    expect(ai.calls as MatchParams[]).toEqual([{ kind: "DEPARTMENT", texts: ["Bean counters"], targets: ["Engineering", "Finance"], userId: "hana" }]);
    expect(items[0].suggestion).toMatchObject({ source: "rules" });
    expect(items[1].suggestion).toMatchObject({ name: "Finance", source: "ai" });
    // A suggestion only: nothing was matched.
    expect(world.hrOrgText.some((t) => t.textKey === "bean counters")).toBe(false);

    ai.ready = false;
    await run(() => org.suggestHrOrganisationMatches(HANA));
    expect(ai.calls).toHaveLength(1);
  });

  it("an AI failure leaves the rules' answer and logs a code, never a text", async () => {
    await arrange();
    world.hrmsSettings[0].aiFeatures = { DEPARTMENT_MATCH: true };
    ai.answer = () => {
      throw Object.assign(new Error("Bean counters exploded"), { code: "AI_DOWN" });
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { items } = await run(() => org.suggestHrOrganisationMatches(HANA));
    expect(items.map((i) => i.suggestion?.source ?? null)).toEqual(["rules", null, null]);
    expect(warn.mock.calls.flat().join(" ")).toContain("AI_DOWN");
    expect(warn.mock.calls.flat().join(" ")).not.toContain("Bean");
  });

  it("does not ask one query per department", async () => {
    await arrange();
    for (let i = 0; i < 8; i++) await addDept({ name: `Unit ${i}`, code: `U${i}` });
    const { client: counted, calls } = hrWorldClient(world);
    client = counted;
    await view();
    expect(calls.length).toBeLessThan(12);
  });
});

describe("the AI switches", () => {
  it("anything but a stored true is off; a save is audited with the switch names", async () => {
    for (const stored of [null, "x", [true], { DEPARTMENT_MATCH: "true" }, { DEPARTMENT_MATCH: 1 }]) {
      world.hrmsSettings[0].aiFeatures = stored;
      expect(await run(() => switches.getHrAiSwitches())).toEqual(AI_OFF);
    }
    await run(() => switches.setHrAiFeature(HANA, "DEPARTMENT_MATCH", true, ["core"]));
    expect(await run(() => switches.getHrAiSwitches())).toEqual({ ...AI_OFF, DEPARTMENT_MATCH: true });
    expect(world.auditLog.at(-1)).toMatchObject({ action: "hr.ai_features_updated", metadata: { changed: ["DEPARTMENT_MATCH"], switches: { DEPARTMENT_MATCH: { from: false, to: true } } } });
    await run(() => switches.setHrAiFeature(HANA, "DEPARTMENT_MATCH", true, ["core"]));
    expect(world.auditLog).toHaveLength(1);
  });
});

describe("AI helpers that are not built yet", () => {
  it("cannot be switched on, and nothing is saved", async () => {
    for (const feature of HR_AI_FEATURES_NOT_READY) {
      expect(await code(() => switches.setHrAiFeature(HANA, feature, true, ["core"])), feature).toEqual([409, "HR_AI_NOT_READY"]);
    }
    expect(await run(() => switches.getHrAiSwitches())).toEqual(AI_OFF);
  });
});

const SERIES = { enabled: true, prefix: "acm", separator: "-", yearMode: "YY", includeDepartment: true, digits: 4, nextNumber: 12, resetYearly: true };

describe("number series (D5)", () => {
  const addPj = (over: Record<string, unknown> = {}) => world.hrPreJoiner.push({ id: "pj", employmentType: "INTERN", department: "dev", ...over });
  const next = (permissions = permissionsOf("HR"), joinDate: unknown = "2027-02-01") => run(() => series.getHrNextEmployeeCode({ permissions }, "pj", joinDate));

  it("shows every scope, off until saved, and saves one", async () => {
    const { items } = await run(() => series.listHrNumberSeries());
    expect(items.map((i) => [i.scope, i.enabled, i.updatedAt])).toEqual(["DEFAULT", "FULL_TIME", "PART_TIME", "CONTRACT", "INTERN"].map((s) => [s, false, null]));
    const saved = await run(() => series.saveHrNumberSeries(HANA, "DEFAULT", SERIES));
    expect(saved).toMatchObject({ ...SERIES, prefix: "ACM", scope: "DEFAULT", counterYear: null, updatedAt: expect.any(String) });
    expect(world.auditLog.at(-1)).toMatchObject({ action: "hr.number_series_updated", entityId: "DEFAULT" });
    expect(await code(() => series.saveHrNumberSeries(HANA, "default", SERIES))).toEqual([404, "HR_ORG_NOT_FOUND"]);
    // The counter's year is dropped with the yearly restart or a new next number, and kept otherwise.
    const put = (over: Record<string, unknown>) => run(() => series.saveHrNumberSeries(HANA, "DEFAULT", { ...SERIES, ...over }));
    world.hrNumberSeries[0].counterYear = 2026;
    expect(await put({ digits: 5 })).toMatchObject({ counterYear: 2026 });
    expect(await put({ nextNumber: 20 })).toMatchObject({ nextNumber: 20, counterYear: null });
    // Codes were given while the form was open: a number HR did not touch keeps the live counter.
    Object.assign(world.hrNumberSeries[0], { nextNumber: 23, counterYear: 2026 });
    expect(await put({ nextNumber: 20, loadedNextNumber: 20, digits: 6 })).toMatchObject({ nextNumber: 23, digits: 6, counterYear: 2026 });
    expect(await put({ nextNumber: 30, loadedNextNumber: 20, digits: 6 })).toMatchObject({ nextNumber: 30, counterYear: null });
    world.hrNumberSeries[0].counterYear = 2026;
    expect(await run(() => series.saveHrNumberSeries(HANA, "DEFAULT", { ...SERIES, resetYearly: false }))).toMatchObject({ counterYear: null });
  });

  it("the preview is what conversion would take, reserves nothing, and says who may override", async () => {
    addPj();
    expect(await next()).toEqual({ automatic: false, preview: null, canOverride: false });
    const d = await addDept();
    await alias("DEPARTMENT", "Dev", d.id);
    await run(() => org.setHrDepartmentArchived(HANA, d.id, true));
    await run(() => series.saveHrNumberSeries(HANA, "DEFAULT", SERIES));
    expect(await next()).toEqual({ automatic: true, preview: "ACM-27-ENG-0012", canOverride: false });
    expect(await next(permissionsOf("HR_ADMIN"))).toMatchObject({ canOverride: true });
    expect(world.hrNumberSeries[0]).toMatchObject({ nextNumber: 12, counterYear: null });
    // A later joining year restarts at 1.
    world.hrNumberSeries[0].counterYear = 2026;
    expect(await next()).toMatchObject({ preview: "ACM-27-ENG-0001" });
    // An earlier one follows the codes used that year.
    addHrUser(world, { id: "old", role: "EMPLOYEE", employeeCode: "ACM-25-SAL-0030" });
    expect(await next(undefined, "2025-12-20")).toMatchObject({ preview: "ACM-25-ENG-0031" });
    // No code left to give.
    Object.assign(world.hrNumberSeries[0], { resetYearly: false, nextNumber: 10_000 });
    expect(await next()).toMatchObject({ automatic: true, preview: null });
  });

  it("needs a real joining date and a known pre-joiner", async () => {
    expect(await code(() => series.getHrNextEmployeeCode({ permissions: [] }, "pj", "2027-02-01"))).toEqual([404, "HR_PRE_JOINER_NOT_FOUND"]);
    addPj();
    for (const bad of [undefined, "", "2027-02-30", "01/02/2027", ["2027-02-01"]]) expect(await code(() => series.getHrNextEmployeeCode({ permissions: [] }, "pj", bad))).toEqual([422, "HR_ORG_INVALID"]);
  });
});

const STEP = { approver: "HR_APPROVER", personId: null, condition: "ALWAYS", escalateAfterDays: 2 };
const CHAIN = { steps: [STEP], fallbackId: "ravi" };

describe("approval chains (D6)", () => {
  it("lists every kind with the suggested steps, not configured, all but goal changes in use; a damaged row reads the same", async () => {
    world.hrApprovalChain.push({ kind: "OFFER", steps: [{ approver: "ANYONE" }], fallbackId: "ravi", updatedAt: new Date() });
    const { items } = await run(() => chains.listHrApprovalChains());
    expect(items.map((i) => i.kind)).toEqual(["REQUISITION", "POSITION", "OFFER", "EXPENSE", "GOAL_CHANGE"]);
    for (const i of items) expect(i).toMatchObject({ configured: false, inUse: i.kind !== "GOAL_CHANGE", fallback: null, updatedAt: null });
    expect(items[2].steps.map((s) => s.approver)).toEqual(["DEPARTMENT_HEAD", "HR_APPROVER"]);
  });

  it("saves people who are active humans only", async () => {
    const person = (personId: string) => ({ ...CHAIN, steps: [{ ...STEP, approver: "PERSON", personId }] });
    for (const bad of ["gone", "bot", "nobody"]) {
      expect(await code(() => chains.saveHrApprovalChain(HANA, "OFFER", person(bad)))).toEqual([422, "HR_ORG_PERSON_INVALID"]);
      expect(await code(() => chains.saveHrApprovalChain(HANA, "OFFER", { ...CHAIN, fallbackId: bad }))).toEqual([422, "HR_ORG_PERSON_INVALID"]);
    }
    expect(await code(() => chains.saveHrApprovalChain(HANA, "LEAVE", CHAIN))).toEqual([404, "HR_ORG_NOT_FOUND"]);
    const saved = await run(() => chains.saveHrApprovalChain(HANA, "OFFER", person("hana")));
    expect(saved).toMatchObject({ configured: true, steps: [{ person: { id: "hana", active: true } }], fallback: { id: "ravi" } });
    // Someone who left still shows, as inactive.
    world.user.find((u) => u.id === "hana")!.status = "INACTIVE";
    expect((await run(() => chains.listHrApprovalChains())).items[2].steps[0].person).toMatchObject({ id: "hana", active: false });
  });

  it("records who approved before and after, and tells the other super admins when an HR admin changes it", async () => {
    addHrUser(world, { id: "sara", role: "SUPER_ADMIN" });
    addHrUser(world, { id: "omar", role: "EMPLOYEE", held: ["SUPER_ADMIN"] });
    const hana = { ...HANA, role: "HR_ADMIN" };
    const named = { ...CHAIN, steps: [{ ...STEP, approver: "PERSON", personId: "ravi" }] };
    await run(() => chains.saveHrApprovalChain(hana, "OFFER", named));
    await run(() => chains.saveHrApprovalChain(hana, "OFFER", { steps: [{ ...STEP, approver: "HR_APPROVER" }], fallbackId: "hana" }));
    const [first, second] = world.auditLog.filter((a) => a.action === "hr.approval_chain_updated").map((a) => a.metadata);
    const person = { approver: "PERSON", personId: "ravi", condition: STEP.condition, escalateAfterDays: STEP.escalateAfterDays };
    expect(first).toMatchObject({ before: null, after: { steps: [person], fallbackId: "ravi" } });
    expect(second).toMatchObject({ before: { steps: [person], fallbackId: "ravi" }, after: { steps: [{ approver: "HR_APPROVER", personId: null }], fallbackId: "hana" } });

    const notices = () => world.notification.filter((n) => n.category === "admin.notice");
    expect(notices().map((n) => n.userId).sort()).toEqual(["omar", "omar", "sara", "sara"]);
    expect(notices()[0]).toMatchObject({ title: "The approval chain for offers was changed", link: "/app/settings?tab=people&section=chains" });
    // A super admin's own change tells nobody.
    await run(() => chains.saveHrApprovalChain({ id: "sara", role: "SUPER_ADMIN" }, "OFFER", named));
    expect(notices()).toHaveLength(4);
  });

  it("the test finds the manager, the nearest department head and an HR approver, and writes nothing", async () => {
    addHrUser(world, { id: "aroot", role: "SUPER_ADMIN" });
    addHrUser(world, { id: "vp", role: "MANAGER" });
    addHrUser(world, { id: "asha", role: "EMPLOYEE", department: "platform", managerId: "ravi" });
    const parent = await addDept({ headId: "vp" });
    await addDept({ name: "Platform", code: "PLT", parentId: parent.id });
    const steps = ["REPORTING_MANAGER", "DEPARTMENT_HEAD", "HR_APPROVER"].map((approver) => ({ ...STEP, approver }));
    const before = JSON.stringify(world);
    const test = (requesterId: string, chain: unknown = { steps, fallbackId: "aroot" }) => run(() => chains.testHrApprovalChain("REQUISITION", { requesterId, inBudget: false, chain }));
    const people = (r: Awaited<ReturnType<typeof test>>) => r.steps.map((s) => [s.outcome, s.person?.id ?? null]);
    // hana before aroot: a super admin stands in only when no HR approver is free.
    expect(people(await test("asha"))).toEqual([["ASK", "ravi"], ["ASK", "vp"], ["ASK", "hana"]]);
    // hana is the requester, so the super admin is asked; she has no manager or department, so those go to the fallback.
    const own = await test("hana");
    expect(people(own)).toEqual([["FALLBACK", "aroot"], ["SKIP_REPEAT", "aroot"], ["SKIP_REPEAT", "aroot"]]);
    expect(own.blocked).toBe(false);
    // Nobody approves their own request.
    expect((await test("ravi", { steps: [{ ...STEP, approver: "PERSON", personId: "ravi" }], fallbackId: "ravi" })).blocked).toBe(true);
    expect(await code(() => chains.testHrApprovalChain("REQUISITION", { requesterId: "gone", inBudget: false }))).toEqual([422, "HR_ORG_PERSON_INVALID"]);
    // Without a chain in the body: the saved one, here the defaults with no fallback.
    expect(await run(() => chains.testHrApprovalChain("REQUISITION", { requesterId: "hana", inBudget: true }))).toMatchObject({ blocked: true });
    expect(JSON.stringify(world)).toBe(before);
  });
});


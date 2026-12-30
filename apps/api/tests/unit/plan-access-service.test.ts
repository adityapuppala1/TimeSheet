/** "Modules by plan" in the platform console and one workspace's exceptions: read, preview, save (services/plan-access.service.ts). */
import { PLAN_ACCESS_COLUMNS, PLAN_TIER_LIMITS, planTiers } from "@timesheet/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const DB_NULL = Symbol("DbNull");
let tiers: Row[] = [];
let orgs: Row[] = [];
const locks: string[] = [];
const plain = (data: Row): Row => Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v === DB_NULL ? null : v]));

const db = {
  planTierLimit: {
    findMany: async () => tiers,
    findUnique: async ({ where }: { where: Row }) => tiers.find((t) => t.tier === where.tier) ?? null,
    findUniqueOrThrow: async ({ where }: { where: Row }) => tiers.find((t) => t.tier === where.tier)!,
    update: vi.fn(async ({ where, data }: { where: Row; data: Row }) => Object.assign(tiers.find((t) => t.tier === where.tier)!, plain(data)))
  },
  organization: {
    findMany: async () => orgs.filter((o) => o.status !== "ARCHIVED"),
    findUnique: async ({ where }: { where: Row }) => orgs.find((o) => o.id === where.id) ?? null,
    findUniqueOrThrow: async ({ where }: { where: Row }) => orgs.find((o) => o.id === where.id)!,
    update: vi.fn(async ({ where, data }: { where: Row; data: Row }) => Object.assign(orgs.find((o) => o.id === where.id)!, plain(data)))
  },
  $queryRaw: async (parts: TemplateStringsArray) => void locks.push(parts.join("?")),
  $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(db)
};
vi.mock("../../src/config/control-prisma.js", () => ({ controlPrisma: db }));
vi.mock("../../src/generated/control-client/index.js", () => ({ Prisma: { DbNull: DB_NULL } }));
const clearAllModuleRules = vi.fn();
const clearModuleRulesFor = vi.fn();
vi.mock("../../src/services/module-access.service.js", () => ({ clearAllModuleRules, clearModuleRulesFor }));

const service = await import("../../src/services/plan-access.service.js");
const { getPlanningEntitlements, getSubModuleDenies, isPlanningCapabilityAllowed } = await import("../../src/services/plan-limits.service.js");
const { deniedByPlan } = await import("@timesheet/shared");
const inPlan = async (orgId: string, key: string) => !deniedByPlan(await getSubModuleDenies(orgId)).has(key);
const audit = vi.fn(async () => undefined);

const org = (id: string, over: Row = {}): Row => ({ id, slug: id, status: "ACTIVE", planTier: "TEAM", trialTier: null, trialEndsAt: null, featureOverrides: null, subModuleOverrides: null, aiMonthlyBudgetCeilingOverride: null, ...over });
const tierOf = async (tier: string) => (await service.getPlanAccess()).tiers.find((t) => t.tier === tier)!;

beforeEach(() => {
  tiers = planTiers.map((tier) => ({ tier, ...PLAN_TIER_LIMITS[tier], subModuleDenies: null }));
  orgs = [org("o1"), org("o2"), org("o3", { planTier: "STARTER", trialTier: "TEAM", trialEndsAt: new Date(Date.now() + 1000) }), org("gone", { status: "ARCHIVED" }), org("small", { planTier: "STARTER" })];
  locks.length = 0;
  vi.clearAllMocks();
});

describe("unchanged until somebody saves", () => {
  it("reads every plan as it is, with the live workspaces on it, trials included", async () => {
    const view = await service.getPlanAccess();
    expect(view.tiers.map((t) => [t.tier, t.workspaces, t.denies])).toEqual([["STARTER", 1, []], ["TEAM", 3, []], ["ENTERPRISE", 0, []]]);
    for (const tier of view.tiers) for (const column of PLAN_ACCESS_COLUMNS) expect(tier.capabilities[column], `${tier.tier} ${column}`).toBe((PLAN_TIER_LIMITS[tier.tier] as unknown as Row)[column]);
    expect(await getSubModuleDenies("o1")).toEqual([]);
  });
  it("an install without stored plans has the shipped ones, exceptions included; a read that fails is not taken for that", async () => {
    tiers = [];
    orgs = [org("o1"), org("o2", { subModuleOverrides: { celebrations: false } })];
    expect(await getSubModuleDenies("o1")).toEqual([]);
    expect(await getSubModuleDenies("o2")).toEqual(["celebrations"]);
    const read = vi.spyOn(db.planTierLimit, "findUnique").mockRejectedValue(new Error("gone"));
    await expect(getSubModuleDenies("o1")).rejects.toThrow("gone");
    read.mockRestore();
  });
  it("a save without a change writes nothing, clears nothing and leaves no audit row", async () => {
    const team = await tierOf("TEAM");
    await service.savePlanAccess("TEAM", { capabilities: team.capabilities, denies: [], version: team.version }, audit);
    expect(db.planTierLimit.update).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
    expect(clearAllModuleRules).not.toHaveBeenCalled();
  });
});

describe("a plan", () => {
  it("previews what stops, what needs it and who is affected, and writes nothing", async () => {
    orgs[1].subModuleOverrides = { "tickets.items": true };
    const preview = await service.previewPlanAccess("TEAM", { capabilities: {}, denies: ["tickets.items"] });
    expect(preview.stops).toContainEqual({ key: "tickets.items", because: null });
    expect(preview.stops).toContainEqual({ key: "planning.sprints", because: "tickets.items" });
    // o2 has its own yes, so nothing stops there.
    expect(preview.workspaces).toEqual({ total: 3, affected: 2 });
    expect(db.planTierLimit.update).not.toHaveBeenCalled();
  });

  it("saves under a lock, is enforced, and records keys only", async () => {
    const team = await tierOf("TEAM");
    const saved = await service.savePlanAccess("TEAM", { capabilities: { goalsEnabled: false }, denies: ["reports.insights"], version: team.version }, audit);
    expect(locks).toEqual([expect.stringContaining("FOR UPDATE")]);
    expect(saved.tiers[1]).toMatchObject({ denies: ["reports.insights"], capabilities: { goalsEnabled: false, ganttEnabled: true } });
    expect(await inPlan("o1", "reports.insights")).toBe(false);
    expect(await isPlanningCapabilityAllowed("o1", "goalsEnabled")).toBe(false);
    expect(await inPlan("small", "reports.insights")).toBe(true);
    expect(clearAllModuleRules).toHaveBeenCalledOnce();
    expect(audit).toHaveBeenCalledWith("plan_tier.modules_changed", "PlanTierLimit", "TEAM", { tier: "TEAM", off: ["planning.goals", "reports.insights"], on: [] });
  });

  it("switching everything back stores nothing again", async () => {
    const first = await service.savePlanAccess("TEAM", { capabilities: {}, denies: ["reports"], version: (await tierOf("TEAM")).version }, audit);
    await service.savePlanAccess("TEAM", { capabilities: {}, denies: [], version: first.tiers[1].version }, audit);
    expect(tiers[1]).toEqual({ tier: "TEAM", ...PLAN_TIER_LIMITS.TEAM, subModuleDenies: null });
  });

  it("answers 409 when somebody saved in between, and keeps theirs", async () => {
    const { version } = await tierOf("TEAM");
    tiers[1].subModuleDenies = ["celebrations"];
    await expect(service.savePlanAccess("TEAM", { capabilities: {}, denies: ["reports"], version }, audit)).rejects.toMatchObject({ statusCode: 409, code: "PLAN_ACCESS_CHANGED" });
    expect(tiers[1].subModuleDenies).toEqual(["celebrations"]);
    expect(audit).not.toHaveBeenCalled();
  });

  it.each([
    [{ capabilities: {}, denies: ["users"] }],
    [{ capabilities: {}, denies: ["own.account"] }],
    [{ capabilities: {}, denies: ["settings.workspace"] }],
    [{ capabilities: {}, denies: ["leave.setup"] }],
    [{ capabilities: {}, denies: "leave" }],
    [{ capabilities: { seatLimit: 1 }, denies: [] }],
    [{ capabilities: { goalsEnabled: "no" }, denies: [] }]
  ])("refuses %j", async (body) => {
    const { version } = await tierOf("TEAM");
    await expect(service.savePlanAccess("TEAM", { ...body, version }, audit)).rejects.toMatchObject({ statusCode: 400, code: "PLAN_ACCESS_INVALID" });
    await expect(service.previewPlanAccess("TEAM", body)).rejects.toMatchObject({ statusCode: 400 });
    expect(db.planTierLimit.update).not.toHaveBeenCalled();
  });
  it("refuses a plan that does not exist and fields it does not know", async () => {
    await expect(service.previewPlanAccess("GOLD", { capabilities: {}, denies: [] })).rejects.toThrow();
    await expect(service.previewPlanAccess("TEAM", { capabilities: {}, denies: [], extra: 1 })).rejects.toThrow();
  });
});

describe("one workspace", () => {
  const save = async (id: string, body: Row) => service.saveOrgPlanAccess(id, { capabilities: {}, parts: {}, version: (await service.getOrgPlanAccess(id)).version, ...body }, audit);

  it("opens what the plan leaves out, for that workspace only", async () => {
    tiers[1].subModuleDenies = ["reports"];
    const saved = await save("o1", { parts: { "reports.insights": true }, acknowledgeGrants: true });
    expect(saved.exceptions).toEqual({ capabilities: {}, parts: { "reports.insights": true } });
    expect(await inPlan("o1", "reports.insights")).toBe(true);
    expect(await inPlan("o1", "reports.timesheets")).toBe(false);
    expect(await inPlan("o2", "reports.insights")).toBe(false);
    expect(clearModuleRulesFor).toHaveBeenCalledWith("o1");
    expect(audit).toHaveBeenCalledWith("organization.modules_changed", "Organization", "o1", { slug: "o1", tier: "TEAM", off: [], on: ["reports.insights"], beyondPlan: ["reports.insights"], exceptions: ["reports.insights"] });
  });

  it("asks for a yes before it gives more than the plan, and names it", async () => {
    await expect(save("o1", { capabilities: { leaveManagementEnabled: true } })).rejects.toMatchObject({ statusCode: 422, code: "PLAN_ACCESS_BEYOND_PLAN", details: { beyondPlan: expect.arrayContaining(["leave.requests"]) } });
    expect(db.organization.update).not.toHaveBeenCalled();
    const preview = await service.previewOrgPlanAccess("o1", { capabilities: { leaveManagementEnabled: true }, parts: {} });
    expect(preview.beyondPlan).toEqual(expect.arrayContaining(["leave.requests", "leave.setup"]));
  });

  it("asks for a yes and names it when a column gives something no part speaks for, or opens nothing yet", async () => {
    const preview = await service.previewOrgPlanAccess("o1", { capabilities: { hrPoliciesEnabled: true }, parts: {} });
    expect(preview.beyondPlan).toContain("hrPoliciesEnabled");
    expect(preview.unlisted).toEqual({ stops: [], starts: ["hrPoliciesEnabled"] });
    await expect(save("o1", { capabilities: { hrPoliciesEnabled: true } })).rejects.toMatchObject({ code: "PLAN_ACCESS_BEYOND_PLAN" });
    await expect(save("small", { capabilities: { attendanceIntegrationsEnabled: true } })).rejects.toMatchObject({ details: { beyondPlan: ["attendanceIntegrationsEnabled"] } });
    // What the plan has already is no gift.
    orgs[0].planTier = "ENTERPRISE";
    expect((await service.previewOrgPlanAccess("o1", { capabilities: { hrPoliciesEnabled: true }, parts: {} })).beyondPlan).toEqual([]);
  });

  it("stores the answer, never the neighbours it leaves closed, so they are there after an upgrade", async () => {
    await save("small", { parts: { "planning.timeline": true }, acknowledgeGrants: true });
    const small = orgs.find((o) => o.id === "small")!;
    expect(small).toMatchObject({ featureOverrides: { ganttEnabled: true }, subModuleOverrides: { "planning.timeline": true } });
    expect(await inPlan("small", "planning.timeline")).toBe(true);
    expect(await inPlan("small", "planning.sprints")).toBe(false);
    small.planTier = "TEAM";
    for (const key of ["planning.sprints", "planning.portfolio", "planning.blueprints", "tickets.requests"]) expect(await inPlan("small", key), key).toBe(true);
    await save("small", {});
    expect(small).toMatchObject({ featureOverrides: null, subModuleOverrides: null });
  });

  it("takes away without a question, and keeps the overrides of the other card", async () => {
    orgs[0].featureOverrides = { maxGoals: 7, faceVerificationEnabled: true, goalsEnabled: true };
    await save("o1", { capabilities: { goalsEnabled: false } });
    expect(orgs[0].featureOverrides).toEqual({ maxGoals: 7, faceVerificationEnabled: true, goalsEnabled: false });
    expect((await getPlanningEntitlements("o1")).goalsEnabled).toBe(false);
    await save("o1", {});
    expect(orgs[0].featureOverrides).toEqual({ maxGoals: 7, faceVerificationEnabled: true });
    expect(orgs[0].subModuleOverrides).toBeNull();
  });

  it("answers 409 when the exceptions or the plan of the workspace changed", async () => {
    const { version } = await service.getOrgPlanAccess("o1");
    orgs[0].planTier = "ENTERPRISE";
    await expect(service.saveOrgPlanAccess("o1", { capabilities: {}, parts: {}, version }, audit)).rejects.toMatchObject({ statusCode: 409, code: "PLAN_ACCESS_CHANGED" });
  });

  it("refuses what no plan can leave out, and an unknown workspace", async () => {
    await expect(save("o1", { parts: { users: false } })).rejects.toMatchObject({ statusCode: 400, code: "PLAN_ACCESS_INVALID" });
    await expect(service.getOrgPlanAccess("nope")).rejects.toMatchObject({ statusCode: 404 });
  });

  it("uses the trial's plan while a trial runs, and the workspace's own limits", async () => {
    orgs[2].featureOverrides = { maxDashboards: 0 };
    expect(await service.getOrgPlanAccess("o3")).toMatchObject({ tier: "TEAM", onTrial: true, limits: { maxDashboards: 0 } });
    expect(await service.getOrgPlanAccess("o1")).toMatchObject({ tier: "TEAM", onTrial: false });
  });
});

describe("the public price list", () => {
  beforeEach(() => {
    service.clearPlanGaps();
    vi.useRealTimers();
  });
  it("names what each plan leaves out now", async () => {
    tiers[1].subModuleDenies = ["reports.statements"];
    const gaps = await service.getPlanGaps();
    expect(gaps.TEAM).toContain("reports.statements");
    // Salary is off by default everywhere.
    expect(gaps.ENTERPRISE.filter((k) => !k.startsWith("salary."))).toEqual([]);
    expect(gaps.STARTER).toContain("leave.requests");
  });
  it("reads once for many visitors, again after a save, and again after a minute or a failed read", async () => {
    const read = vi.spyOn(db.planTierLimit, "findMany");
    await Promise.all([service.getPlanGaps(), service.getPlanGaps()]);
    await service.getPlanGaps();
    expect(read).toHaveBeenCalledTimes(1);
    await service.savePlanAccess("TEAM", { capabilities: {}, denies: ["reports"], version: (await tierOf("TEAM")).version }, audit);
    expect((await service.getPlanGaps()).TEAM).toContain("reports.insights");
    read.mockClear();
    vi.useFakeTimers({ now: Date.now() + 61_000 });
    await service.getPlanGaps();
    expect(read).toHaveBeenCalledTimes(1);
    service.clearPlanGaps();
    read.mockRejectedValueOnce(new Error("down"));
    await expect(service.getPlanGaps()).rejects.toThrow("down");
    expect((await service.getPlanGaps()).TEAM).toContain("reports.insights");
    read.mockRestore();
  });
});

describe("Buddy Chat is never part of Starter", () => {
  const buddy = { buddyChatEnabled: true, buddyGroupsEnabled: true, buddyFilesEnabled: true, buddyAiEnabled: true, buddyInvestigationsEnabled: true, buddyPrivateEnabled: true };
  const refused = { statusCode: 400, code: "PLAN_ACCESS_INVALID", message: "Buddy Chat is for the Team and Enterprise plans." };

  it("can't be switched on for the tier, nor previewed", async () => {
    const { version } = await tierOf("STARTER");
    for (const column of Object.keys(buddy)) await expect(service.savePlanAccess("STARTER", { capabilities: { [column]: true }, denies: [], version }, audit), column).rejects.toMatchObject(refused);
    await expect(service.previewPlanAccess("STARTER", { capabilities: buddy, denies: [] })).rejects.toMatchObject(refused);
    expect(db.planTierLimit.update).not.toHaveBeenCalled();
  });
  it("can't be given to one workspace on it, by a part or by a column", async () => {
    const { version } = await service.getOrgPlanAccess("small");
    for (const body of [{ capabilities: {}, parts: { buddy: true } }, { capabilities: {}, parts: { "buddy.groups": true } }, { capabilities: buddy, parts: {} }]) {
      await expect(service.saveOrgPlanAccess("small", { ...body, version, acknowledgeGrants: true }, audit)).rejects.toMatchObject(refused);
      await expect(service.previewOrgPlanAccess("small", body)).rejects.toMatchObject(refused);
    }
    expect(db.organization.update).not.toHaveBeenCalled();
  });
  it("an exception from a higher tier stays stored, has no effect, and blocks no other save", async () => {
    Object.assign(tiers[0], buddy, { buddyMaxGroupSize: 200, buddyMaxFileMb: 100, buddyStorageMb: 5 });
    orgs.push(org("moved", { planTier: "STARTER", featureOverrides: { ...buddy, buddyMaxGroupSize: 50 }, subModuleOverrides: { buddy: true } }));
    const has = await getPlanningEntitlements("moved");
    expect([has.buddyChatEnabled, has.buddyGroupsEnabled, has.buddyFilesEnabled, has.buddyAiEnabled, has.buddyInvestigationsEnabled, has.buddyPrivateEnabled, has.buddyMaxGroupSize, has.buddyMaxFileMb, has.buddyStorageMb]).toEqual([false, false, false, false, false, false, 0, 0, 0]);
    expect((await tierOf("STARTER")).capabilities.buddyChatEnabled).toBe(false);
    const view = await service.getOrgPlanAccess("moved");
    expect(view.limits.buddyMaxGroupSize).toBe(0);
    await service.saveOrgPlanAccess("moved", { capabilities: view.exceptions.capabilities, parts: { ...view.exceptions.parts, celebrations: false }, version: view.version }, audit);
    expect(orgs.at(-1)!.subModuleOverrides).toEqual({ buddy: true, celebrations: false });
    // Back on Team, it works again.
    orgs.at(-1)!.planTier = "TEAM";
    expect(await getPlanningEntitlements("moved")).toMatchObject({ buddyChatEnabled: true, buddyMaxGroupSize: 50 });
  });
  it("a trial of a higher plan has it for as long as the trial runs", async () => {
    expect((await getPlanningEntitlements("o3")).buddyChatEnabled).toBe(true);
    orgs[2].trialEndsAt = new Date(Date.now() - 1);
    expect((await getPlanningEntitlements("o3")).buddyChatEnabled).toBe(false);
  });
});

it("a part of Buddy Chat can be left out of a plan or of one workspace", async () => {
  await service.savePlanAccess("TEAM", { capabilities: { buddyGroupsEnabled: false }, denies: [], version: (await tierOf("TEAM")).version }, audit);
  expect(await getPlanningEntitlements("o1")).toMatchObject({ buddyChatEnabled: true, buddyGroupsEnabled: false });
  await service.saveOrgPlanAccess("o1", { capabilities: {}, parts: { buddy: false }, version: (await service.getOrgPlanAccess("o1")).version }, audit);
  expect(await inPlan("o1", "buddy.chat")).toBe(false);
  expect(await inPlan("o2", "buddy.chat")).toBe(true);
});

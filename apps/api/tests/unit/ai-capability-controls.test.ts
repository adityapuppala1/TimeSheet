/**
 * The AI tab's one list of capabilities with their switches (correction round, 26 Dec 2026).
 *
 * WHAT THIS HOLDS: a switch is written to the store it already lived in and nowhere else; switching on meets the module's own
 * refusal while switching off never does; and only an active super admin reaches either route. The stores are in memory, the
 * checks (settings-save, the HR switches, the registry, requireSuperAdmin) are the real ones.
 */
import express from "express";
import request from "supertest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { canChangeHrReachSettings, canChangeHrSettings, hrAiFeatures, hrmsModules, isHrAiFeatureReady, type HrmsModule } from "@timesheet/shared";

const world = vi.hoisted(() => ({
  role: "SUPER_ADMIN",
  ai: {} as Record<string, unknown>,
  attendance: {} as Record<string, unknown>,
  hrAi: {} as Record<string, unknown>,
  buddy: null as null | { version: number; value: Record<string, unknown> },
  plan: {} as Record<string, boolean>,
  switchedOff: [] as string[],
  notInPlan: [] as string[],
  lockError: null as unknown,
  planUnreadable: false,
  usage: [] as object[],
  lastUse: [] as object[],
  audits: [] as unknown[][]
}));

vi.mock("../../src/middleware/auth.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = { id: "root", name: "Root", email: "r@x.io", role: world.role, permissions: ["hr:config", "settings:manage"] } as never;
    next();
  }
}));
vi.mock("../../src/config/tenant-context.js", async (importOriginal) => ({ ...(await importOriginal<object>()), requireTenantContext: () => ({ orgId: "org-1" }) }));
vi.mock("../../src/config/prisma.js", () => {
  const row = (of: "ai" | "attendance") => ({
    findUnique: async () => ({ id: "global", ...world[of] }),
    upsert: async ({ update }: { update: object }) => ({ id: "global", ...Object.assign(world[of], update) })
  });
  const db = {
    globalAISettings: row("ai"),
    globalAttendanceSettings: row("attendance"),
    hrmsSettings: {
      findUnique: async () => ({ aiFeatures: world.hrAi }),
      update: async ({ data }: { data: { aiFeatures: Record<string, unknown> } }) => ((world.hrAi = data.aiFeatures), { id: "global" })
    },
    buddyChatSettings: {
      findUnique: async () => world.buddy,
      update: async ({ data }: { data: object }) => Object.assign(world.buddy!, data)
    },
    // Nobody approves investigations here, and nobody was proposed.
    buddyInvestigationApprover: { findMany: async () => [] },
    buddyInvestigationProposal: { findUnique: async () => null },
    aiCapabilityPolicy: { findMany: async () => [], findUnique: async () => null },
    agentProfile: { findMany: async () => [] },
    aIUsageLog: { groupBy: async ({ by }: { by: string[] }) => (by.includes("success") ? world.usage : world.lastUse) },
    $queryRaw: async () => {
      if (world.lockError) throw world.lockError;
      return [];
    },
    $transaction: async (run: (tx: unknown) => unknown) => run(db)
  };
  return { prisma: db };
});
vi.mock("../../src/services/plan-limits.service.js", async (importOriginal) => {
  const plan = () => {
    if (world.planUnreadable) throw new Error("control database unreachable");
    return world.plan;
  };
  return {
    ...(await importOriginal<object>()),
    getEffectiveAiBudgetCeiling: async () => 100,
    getSubModuleDenies: async () => [],
    getPlanningEntitlements: async () => plan(),
    isPlanningCapabilityAllowed: async (_org: string, key: string) => plan()[key]
  };
});
// The refusals are the real ones (hrmsModuleRefusal); only the status they judge is made up.
vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/hrms-settings.service.js")>();
  const status = async () => {
    if (world.planUnreadable) throw new Error("control database unreachable");
    const all = (missing: string[]) => Object.fromEntries(hrmsModules.map((m) => [m, !missing.includes(m)]));
    return { entitled: all(world.notInPlan), enabled: all([...world.switchedOff, ...world.notInPlan]) } as never;
  };
  return {
    ...real,
    getHrmsStatus: status,
    assertHrmsModuleEnabled: async (module: HrmsModule) => {
      const refusal = real.hrmsModuleRefusal(await status(), module);
      if (refusal) throw refusal;
    }
  };
});
vi.mock("../../src/services/audit.service.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  audit: async (...args: unknown[]) => void world.audits.push(args),
  auditTx: async (_tx: unknown, ...args: unknown[]) => void world.audits.push(args)
}));

const { describeCapabilityCatalogue, switchCapability } = await import("../../src/services/ai-capability-controls.service.js");
const { AI_CAPABILITIES, AI_CAPABILITY_AREAS } = await import("../../src/services/ai-capability.registry.js");
const { settingsRouter } = await import("../../src/controllers/settings.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");

const app = express();
app.use(express.json());
app.use("/settings", settingsRouter);
app.use(errorHandler);

const actor = { id: "root", ip: "10.0.0.1" };
const entry = async (id: string) => (await describeCapabilityCatalogue()).capabilities.find((c) => c.capability === id)!;
const setTo = (id: string, enabled: boolean, option?: string) => switchCapability(actor, id, { enabled, option });
const AI_ONLY = AI_CAPABILITIES.find((c) => c.featureToggle)!;
const hrCapability = (key: string) => AI_CAPABILITIES.find((c) => c.moduleSwitch?.source === "hrms" && c.moduleSwitch.key === key)!;

beforeEach(() => {
  Object.assign(world, {
    role: "SUPER_ADMIN",
    ai: { aiEnabled: true, aiAutonomyEnabled: false },
    attendance: { attendanceEnabled: true, celebrationsEnabled: true },
    hrAi: {},
    buddy: { version: 3, value: { enabled: true } },
    plan: { attendanceEnabled: true, attendanceAiInsightsEnabled: true, buddyChatEnabled: true, buddyAiEnabled: true },
    switchedOff: [],
    notInPlan: [],
    lockError: null,
    planUnreadable: false,
    usage: [],
    lastUse: [],
    audits: []
  });
});

describe("the registry covers every switch", () => {
  it("each HR AI feature has exactly one capability: a new one without a card fails here", () => {
    const mapped = AI_CAPABILITIES.flatMap((c) => (c.moduleSwitch?.source === "hrms" ? [c.moduleSwitch.key] : []));
    expect([...mapped].sort()).toEqual([...hrAiFeatures].sort());
  });

  it("each capability has a known area, one switch at most, and the HR ones say what they read", () => {
    for (const spec of AI_CAPABILITIES) {
      expect(AI_CAPABILITY_AREAS, spec.id).toContain(spec.area);
      expect(Boolean(spec.featureToggle) && Boolean(spec.moduleSwitch), spec.id).toBe(false);
      if (spec.moduleSwitch?.source === "hrms") expect(spec.reads, spec.id).toBeTruthy();
    }
  });
});

describe("the catalogue", () => {
  it("keeps the autonomy fields and adds area, reads, control, enabled, lockedReason, options and usage", async () => {
    const { autonomyEnabled, capabilities } = await describeCapabilityCatalogue();
    expect(autonomyEnabled).toBe(false);
    expect(capabilities.map((c) => c.capability)).toEqual(AI_CAPABILITIES.map((c) => c.id));
    for (const c of capabilities) {
      expect(Object.keys(c), c.capability).toEqual(expect.arrayContaining(["capability", "title", "effectiveLevel", "featureEnabled", "claimedBy", "area", "reads", "control", "enabled", "lockedReason", "options", "usage"]));
    }
  });

  it("sums the last 30 days, failures apart, and tells never used from not lately", async () => {
    world.usage = [
      { feature: "ask_ai", success: true, _count: { _all: 7 }, _sum: { costUsdEstimate: 0.1 } },
      { feature: "ask_ai", success: false, _count: { _all: 2 }, _sum: { costUsdEstimate: 0.2 } }
    ];
    world.lastUse = [
      { feature: "ask_ai", _max: { createdAt: new Date("2026-12-20T10:00:00Z") } },
      { feature: "triage", _max: { createdAt: new Date("2026-01-05T10:00:00Z") } }
    ];
    expect((await entry("ask_ai")).usage).toEqual({ sharedWith: null, calls30d: 9, failures30d: 2, costUsd30d: 0.3, lastUsedAt: "2026-12-20T10:00:00.000Z" });
    expect((await entry("triage")).usage).toEqual({ sharedWith: null, calls30d: 0, failures30d: 0, costUsd30d: 0, lastUsedAt: "2026-01-05T10:00:00.000Z" });
    expect((await entry("standup")).usage!.lastUsedAt).toBeNull();
  });

  it("the greetings have a switch, locked while the Celebrations page is off", async () => {
    const control = { source: "ai", key: "celebrationMessagesEnabled" };
    world.ai.celebrationMessagesEnabled = true;
    expect(await entry("celebration_messages")).toMatchObject({ control, enabled: true, lockedReason: null });
    world.attendance.celebrationsEnabled = false;
    expect(await entry("celebration_messages")).toMatchObject({ control, enabled: true, lockedReason: expect.stringContaining("switched off") });
    await expect(setTo("celebration_messages", true)).rejects.toMatchObject({ statusCode: 403, code: "CELEBRATIONS_OFF" });
    expect(await setTo("celebration_messages", false)).toMatchObject({ enabled: false });
  });

  it("a plan that cannot be read locks the switch instead of failing the page", async () => {
    world.planUnreadable = true;
    for (const id of ["attendance_insights", "hr_case_reply"]) expect((await entry(id)).lockedReason, id).toBe("The plan could not be checked. Reload the page to try again.");
  });
});

describe("switching", () => {
  it("an AI toggle goes to the AI settings, audited as the AI settings page does", async () => {
    const key = AI_ONLY.featureToggle!;
    expect(await setTo(AI_ONLY.id, true)).toMatchObject({ capability: AI_ONLY.id, control: { source: "ai", key }, enabled: true });
    expect(world.ai[key]).toBe(true);
    expect(world.audits).toEqual([["root", "settings.ai_updated", "GlobalAISettings", "global", { [key]: true }, { ipAddress: "10.0.0.1" }]]);
    expect((await setTo(AI_ONLY.id, false)).enabled).toBe(false);
  });

  it.each(hrAiFeatures.filter((f) => !isHrAiFeatureReady(f)))("%s has no screens yet: on is refused, off still works", async (key) => {
    const { id } = hrCapability(key);
    await expect(setTo(id, true)).rejects.toMatchObject({ statusCode: 409, code: "HR_AI_NOT_READY" });
    expect((await setTo(id, false)).enabled).toBe(false);
    expect(world.hrAi[key]).not.toBe(true);
  });

  it.each(hrAiFeatures.filter(isHrAiFeatureReady))("%s goes to its own HR switch and leaves the others alone", async (key) => {
    const other = hrAiFeatures.find((f) => f !== key)!;
    world.hrAi = { [other]: true };
    expect(await setTo(hrCapability(key).id, true)).toMatchObject({ control: { source: "hrms", key }, enabled: true });
    expect([world.hrAi[key], world.hrAi[other]]).toEqual([true, true]);
    expect(world.audits).toEqual([["root", "hr.ai_features_updated", "HrmsSettings", expect.any(String), { changed: [key], switches: { [key]: { from: false, to: true } } }, { ipAddress: "10.0.0.1" }]]);
  });

  it("People off: on is refused with the reason the card shows, off still works", async () => {
    const { id } = hrCapability("CASE_REPLY");
    world.hrAi = { CASE_REPLY: true };
    world.switchedOff = ["core"];
    expect(await entry(id)).toMatchObject({ enabled: true, lockedReason: "People (HR) is switched off for this workspace." });
    await expect(setTo(id, true)).rejects.toMatchObject({ statusCode: 403, message: "People (HR) is switched off for this workspace." });
    expect((await setTo(id, false)).enabled).toBe(false);
    expect(world.hrAi.CASE_REPLY).toBe(false);
  });

  it.each(AI_CAPABILITIES.flatMap((c) => (c.moduleSwitch?.source === "hrms" ? c.moduleSwitch.modules.map((m) => [c.id, m, c.moduleSwitch!.key] as const) : [])))("%s needs %s, switched on and in the plan", async (id, module, key) => {
    for (const missing of ["switchedOff", "notInPlan"] as const) {
      Object.assign(world, { switchedOff: [], notInPlan: [], hrAi: { [key]: true }, [missing]: [module] });
      // What is on stays on, and says why it does nothing.
      const { enabled, lockedReason } = await entry(id);
      expect(enabled).toBe(true);
      expect(lockedReason).toMatch(missing === "notInPlan" ? /is not included in this plan\.$/ : /is switched off for this workspace\.$/);
      expect((await setTo(id, false)).enabled).toBe(false);
      await expect(setTo(id, true)).rejects.toMatchObject({ statusCode: 403, message: lockedReason });
    }
    // Only its own modules matter.
    const { modules } = hrCapability(key).moduleSwitch as { modules: readonly string[] };
    Object.assign(world, { switchedOff: hrmsModules.filter((m) => m !== "core" && !modules.includes(m)), notInPlan: [] });
    if (isHrAiFeatureReady(key)) expect((await setTo(id, true)).enabled).toBe(true);
    else await expect(setTo(id, true)).rejects.toMatchObject({ code: "HR_AI_NOT_READY" });
  });

  it.each([{ code: "P2028" }, { code: "P2034" }, { cause: { code: 1205 } }, { cause: { code: 1213 } }])("a lock lost to another save (%o) is a 409 that says what to do, and nothing is written", async (error) => {
    world.lockError = Object.assign(new Error("Lock wait timeout exceeded"), error);
    const res = await request(app).patch("/settings/ai/capabilities/hr_case_reply/switch").send({ enabled: true });
    expect([res.status, res.body.code]).toEqual([409, "HR_REQUEST_BUSY"]);
    expect(res.body.message).toBe("Someone else is saving these settings now, so nothing was changed. Wait a moment, then switch it again.");
    expect([world.hrAi, world.audits]).toEqual([{}, []]);
  });

  it("the weekly team summary can be switched on without the plan's AI item: a template writes it", async () => {
    world.plan = { attendanceEnabled: true, attendanceAiInsightsEnabled: false };
    expect((await entry("attendance_weekly_summary")).lockedReason).toBeNull();
    expect(await setTo("attendance_weekly_summary", true)).toMatchObject({ enabled: true, reads: expect.stringContaining("a fixed template writes the summary") });
  });

  it("attendance switched off: on is refused, off still works", async () => {
    Object.assign(world.attendance, { attendanceEnabled: false, aiInsightsSelf: true });
    for (const id of ["attendance_insights", "attendance_weekly_summary"]) {
      expect((await entry(id)).lockedReason, id).toBe("Attendance is switched off for this workspace.");
      await expect(setTo(id, true), id).rejects.toMatchObject({ code: "ATTENDANCE_OFF" });
      expect((await setTo(id, false)).enabled, id).toBe(false);
    }
  });

  it("attendance insights: one audience by option, all three without", async () => {
    const one = await setTo("attendance_insights", true, "manager");
    expect(one).toMatchObject({ enabled: true, lockedReason: null, control: { source: "attendance", key: "aiInsights" } });
    expect(one.options.map((o) => [o.key, o.enabled])).toEqual([["self", false], ["manager", true], ["org", false]]);
    expect(world.attendance).toMatchObject({ aiInsightsManager: true });
    expect(world.attendance).not.toHaveProperty("aiInsightsSelf");
    expect((await setTo("attendance_insights", true)).options.every((o) => o.enabled)).toBe(true);
    expect((await setTo("attendance_insights", false)).enabled).toBe(false);
    expect(world.audits.map((a) => a[1])).toEqual(Array(3).fill("attendance.settings_updated"));
    expect(world.audits.map((a) => a[5])).toEqual(Array(3).fill({ ipAddress: "10.0.0.1" }));
  });

  it("a plan without AI insights: on is refused with the plan's message, off still works, also with attendance gone from the plan", async () => {
    world.attendance.aiInsightsSelf = true;
    world.plan = { attendanceEnabled: true, attendanceAiInsightsEnabled: false };
    const { lockedReason } = await entry("attendance_insights");
    expect(lockedReason).toContain("not included in this plan");
    await expect(setTo("attendance_insights", true)).rejects.toMatchObject({ statusCode: 403, message: lockedReason });
    world.plan = { attendanceEnabled: false, attendanceAiInsightsEnabled: false };
    await expect(setTo("attendance_weekly_summary", true)).rejects.toMatchObject({ statusCode: 403 });
    expect((await setTo("attendance_insights", false)).enabled).toBe(false);
    expect((await setTo("attendance_weekly_summary", false)).enabled).toBe(false);
  });

  it("refuses an unknown capability and an unknown option, and writes nothing", async () => {
    await expect(setTo("nope", true)).rejects.toMatchObject({ statusCode: 404, code: "AI_CAPABILITY_NOT_FOUND" });
    await expect(setTo("attendance_insights", true, "everyone")).rejects.toMatchObject({ statusCode: 422, code: "AI_CAPABILITY_OPTION" });
    await expect(setTo("ask_ai", true, "self")).rejects.toMatchObject({ statusCode: 422, code: "AI_CAPABILITY_OPTION" });
    expect(world.audits).toEqual([]);
  });
});

/** Every feature name ai.service.ts can log, read from its source: a literal, or a *_FEATURE constant of a prompt file. */
function loggedFeatures(): Set<string> {
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../src/services");
  const constants = new Map<string, string>();
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts"))) {
    for (const [, name, value] of readFileSync(path.join(dir, file), "utf8").matchAll(/export const (\w+_FEATURE) = "(\w+)"/g)) constants.set(name, value);
  }
  const source = readFileSync(path.join(dir, "ai.service.ts"), "utf8");
  return new Set([...source.matchAll(/\bfeature: (?:"(\w+)"|(\w+_FEATURE)\b)/g)].map(([, literal, name]) => literal ?? constants.get(name) ?? name));
}

describe("the helpers of Buddy Chat", () => {
  const CHAT = AI_CAPABILITIES.flatMap((c) => (c.moduleSwitch?.source === "buddy" ? [[c.id, c.moduleSwitch.key] as const] : []));
  it.each(CHAT)("%s is the setting %s of Buddy Chat, saved and recorded as its own form does", async (id, key) => {
    expect(await setTo(id, true)).toMatchObject({ area: "chat", control: { source: "buddy", key }, enabled: true, lockedReason: null });
    expect(world.buddy).toMatchObject({ version: 4, value: { enabled: true, [key]: true } });
    expect(CHAT.filter(([, other]) => world.buddy!.value[other]).map(([other]) => other)).toEqual([id]);
    expect(world.audits).toEqual([["root", "buddy.settings_updated", "BuddyChatSettings", "global", { version: 4, changed: [key] }, { ipAddress: "10.0.0.1" }]]);
    expect(await setTo(id, true)).toMatchObject({ enabled: true });
    expect(world.buddy!.version).toBe(4);
  });
  it("cannot be switched on without the plan or while Buddy Chat is off, and always off", async () => {
    const [id, key] = CHAT[0];
    const refused = async (message: string) => {
      world.buddy!.value[key] = true;
      expect(await entry(id)).toMatchObject({ enabled: true, lockedReason: message });
      expect((await setTo(id, false)).enabled).toBe(false);
      await expect(setTo(id, true)).rejects.toMatchObject({ statusCode: 403, message });
    };
    world.plan.buddyAiEnabled = false;
    await refused("AI help in chats is not in your plan.");
    world.plan.buddyChatEnabled = false;
    await refused("Buddy Chat is not in your plan.");
    Object.assign(world.plan, { buddyAiEnabled: true, buddyChatEnabled: true });
    world.buddy!.value.enabled = false;
    await refused("Buddy Chat is switched off for this workspace.");
  });
});

describe("usage is read under the name the calls are logged with", () => {
  it("each capability names a logged feature, or none at all", () => {
    const logged = loggedFeatures();
    for (const { id, usageFeature } of AI_CAPABILITIES) {
      const name = usageFeature === undefined ? id : usageFeature;
      if (name === null) expect(logged.has(id), `${id} calls a model`).toBe(false);
      else expect(logged.has(name), `${id} -> ${name}`).toBe(true);
    }
  });

  it("each logged feature has a capability, but for the tests of a provider, an agent's own steps and a flag's name", () => {
    const named = new Set(AI_CAPABILITIES.map((c) => c.usageFeature ?? c.id));
    expect([...loggedFeatures()].filter((f) => !named.has(f)).sort()).toEqual(["agent_step", "provider_test", "workspaceSearchEnabled"]);
  });

  it("email intake shows the triage calls and says so; one that never calls a model has no usage", async () => {
    world.usage = [{ feature: "triage", success: true, _count: { _all: 4 }, _sum: { costUsdEstimate: 0.1 } }];
    expect((await entry("email_intake")).usage).toMatchObject({ calls30d: 4, sharedWith: "Ticket triage" });
    for (const id of ["schedule_adjustment", "risk_mitigation", "blueprint_instantiate", "assignment_rebalance"]) expect((await entry(id)).usage, id).toBeNull();
  });
});

describe("who may", () => {
  const url = `/settings/ai/capabilities/${AI_ONLY.id}/switch`;

  it("only an active super admin reads the catalogue or switches, whatever keys another role holds", async () => {
    for (const role of ["HR_ADMIN", "ADMIN", "MANAGER", "EMPLOYEE"]) {
      world.role = role;
      expect((await request(app).get("/settings/ai/autonomy")).status, role).toBe(403);
      expect((await request(app).patch(url).send({ enabled: true })).status, role).toBe(403);
    }
    expect(world.audits).toEqual([]);
    world.role = "SUPER_ADMIN";
    expect((await request(app).get("/settings/ai/autonomy")).body.capabilities).toHaveLength(AI_CAPABILITIES.length);
    const res = await request(app).patch(url).send({ enabled: true });
    expect([res.status, res.body.capability, res.body.enabled]).toEqual([200, AI_ONLY.id, true]);
  });

  it("a body that is not a plain switch is refused", async () => {
    for (const body of [{}, { enabled: "true" }, { enabled: true, level: "AUTONOMOUS" }]) expect((await request(app).patch(url).send(body)).status).toBe(422);
    expect(world.audits).toEqual([]);
  });

  it("HR settings: the active role and the key, both", () => {
    expect(canChangeHrSettings({ role: "SUPER_ADMIN", permissions: ["hr:config"] })).toBe(true);
    expect(canChangeHrSettings({ role: "HR_ADMIN", permissions: ["hr:config"] })).toBe(true);
    for (const role of ["HR", "ADMIN", "MANAGER", undefined]) expect(canChangeHrSettings({ role, permissions: ["hr:config"] })).toBe(false);
    expect(canChangeHrSettings({ role: "SUPER_ADMIN", permissions: [] })).toBe(false);
    expect(canChangeHrSettings({ role: "HR_ADMIN", permissions: ["hr:view"] })).toBe(false);
    expect(canChangeHrSettings(null)).toBe(false);
    // What widens an HR Admin's own reach stays with a super admin.
    expect(canChangeHrReachSettings({ role: "SUPER_ADMIN", permissions: ["hr:config"] })).toBe(true);
    expect(canChangeHrReachSettings({ role: "HR_ADMIN", permissions: ["hr:config"] })).toBe(false);
  });
});

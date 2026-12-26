/**
 * "HR data uses": once a provider is chosen, HR data goes there or nowhere. Run through the real call path with the SDK faked; the
 * model asked for says which provider a prompt went to.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeTenantClient } from "../helpers/fake-prisma-client.js";
import { runInTenant } from "../helpers/tenant-context.js";

const services = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../src/services");

const sdk = vi.hoisted(() => {
  class FakeAPIError extends Error {
    constructor(public status: number, message: string) { super(message); }
  }
  return { FakeAPIError, calls: [] as Array<{ model: string; prompt: string }>, down: new Set<string>(), answers: [] as string[] };
});
vi.mock("@anthropic-ai/sdk", () => ({
  default: Object.assign(
    class {
      messages = {
        create: async (body: { model: string; messages: Array<{ content: unknown }> }) => {
          sdk.calls.push({ model: body.model, prompt: JSON.stringify(body.messages) });
          if (sdk.down.has(body.model)) throw new sdk.FakeAPIError(401, "401 Invalid API Key");
          return { content: [{ type: "text", text: sdk.answers.shift() ?? "Happy birthday, Asha!" }], usage: { input_tokens: 10, output_tokens: 5 } };
        }
      };
    },
    { APIError: sdk.FakeAPIError }
  )
}));
const embeddings = vi.hoisted(() => vi.fn(async () => ({ data: [{ index: 0, embedding: [1, 0] }] })));
vi.mock("openai", () => ({ default: Object.assign(class { embeddings = { create: embeddings }; }, { APIError: sdk.FakeAPIError }) }));
vi.mock("../../src/utils/egress.js", async (original) => ({ ...(await original<object>()), assertPublicEgressTarget: async () => undefined }));
const documents = vi.hoisted(() => vi.fn(async () => []));
vi.mock("../../src/services/ai-doc-retrieval.service.js", async (original) => ({ ...(await original<object>()), searchDocuments: documents }));
vi.mock("../../src/services/plan-limits.service.js", () => ({ getEffectiveAiBudgetCeiling: async () => 100 }));
const audits = vi.hoisted(() => [] as unknown[][]);
vi.mock("../../src/services/audit.service.js", () => ({ audit: async (...args: unknown[]) => void audits.push(args), auditTx: async () => undefined, withAudit: async () => undefined }));

const { askWorkspaceChat, classifyTicket, generateCelebrationMessage, isHrOrgMatchAiReady, planAgentStep } = await import("../../src/services/ai.service.js");
const { assertNotHrDataProvider, hrDataInConversation, isHrDataFeature, isHrDataTool, saveHrDataProvider, usedHrTool } = await import("../../src/services/hr-ai-provider.js");
const { embedTexts } = await import("../../src/services/ai-doc-embeddings.js");
const { executeEvalRun } = await import("../../src/services/ai-eval.service.js");
const { AI_CAPABILITIES } = await import("../../src/services/ai-capability.registry.js");

const provider = (id: string, priority: number, enabled = true) => ({ id, provider: "ANTHROPIC", label: id, baseUrl: null, apiKey: null, model: `model-${id}`, enabled, priority, maxConcurrent: 4 });
const SHARED = provider("shared", 0);
const HR = provider("hr", 1);

function world(chosen: string | null, rows = [SHARED, HR], extra: Record<string, unknown> = {}) {
  const client = createFakeTenantClient();
  const settings = { id: "global", aiEnabled: true, autoTriageEnabled: true, weeklyDigestEnabled: true, celebrationMessagesEnabled: true, aiCaptureEnabled: true, aiCaptureContentEnabled: true, provider: "ANTHROPIC", model: "claude-haiku-4-5", monthlyBudgetUsd: null, baseUrl: null, apiKey: null, hrDataProviderId: chosen, ...extra };
  vi.mocked(client.globalAISettings.upsert).mockResolvedValue(settings as never);
  vi.mocked(client.globalAISettings.findUnique).mockResolvedValue(settings as never);
  vi.mocked(client.aIUsageLog.aggregate).mockResolvedValue({ _sum: { costUsdEstimate: 0 } } as never);
  vi.mocked(client.aIProviderConfig.findMany).mockResolvedValue(rows.filter((r) => r.enabled) as never);
  vi.mocked(client.aIProviderConfig.findUnique).mockImplementation((({ where }: { where: { id: string } }) => Promise.resolve(rows.find((r) => r.id === where.id) ?? null)) as never);
  return client;
}
const greet = () => generateCelebrationMessage({ firstName: "Asha", occasion: "birthday", tone: "warm", kind: "BIRTHDAY", userId: "u1" });
const triage = () => classifyTicket({ title: "Login button does nothing", description: "Nothing happens.", project: { id: "p1", name: "Web", modules: [] }, typeNames: ["BUG"], userId: "u1" } as never);
const step = (transcript: Array<{ tool: string; input: unknown; result: string }>) =>
  planAgentStep({ capability: "triage", featureToggle: "autoTriageEnabled", goal: "Find out", tools: [{ name: "who_is_off", description: "Who is off" }], transcript: transcript as never, stepsRemaining: 3 });
const models = () => sdk.calls.map((c) => c.model);

beforeEach(() => {
  sdk.calls.length = 0;
  sdk.down.clear();
  sdk.answers.length = 0;
  audits.length = 0;
});

describe("which provider gets HR data", () => {
  it("not set: the same as the rest", async () => {
    await runInTenant(world(null), greet);
    expect(models()).toHaveLength(1);
    expect(models()[0]).not.toBe("model-hr");
  });

  it("set: HR data goes there with that provider's own model, and everything else goes where it did", async () => {
    const client = world("hr");
    await runInTenant(client, greet);
    expect(models()).toEqual(["model-hr"]);
    sdk.answers.push(JSON.stringify({ type: "BUG", priority: "HIGH", moduleName: "NONE", confidence: 0.9, reasoning: "r" }));
    await runInTenant(client, triage);
    expect(models()[1]).not.toBe("model-hr");
  });

  it("not answering: it stops with a clear message and tries nobody else", async () => {
    sdk.down.add("model-hr");
    await expect(runInTenant(world("hr"), greet)).rejects.toMatchObject({ code: "HR_AI_PROVIDER", message: expect.stringContaining("not sent to another one") });
    expect(models()).toEqual(["model-hr"]);
  });

  it.each([["switched off", [SHARED, provider("hr", 1, false)]], ["removed", [SHARED]]])("%s: nothing is sent", async (_how, rows) => {
    const client = world("hr", rows);
    await expect(runInTenant(client, greet)).rejects.toMatchObject({ code: "HR_AI_PROVIDER", message: expect.stringContaining("Nothing was sent") });
    // The helpers stay on screen, so somebody learns why.
    expect(await runInTenant(client, isHrOrgMatchAiReady)).toBe(true);
    expect(models()).toEqual([]);
  });

  it("the greetings' own switch, off: no call", async () => {
    await expect(runInTenant(world(null, [SHARED], { celebrationMessagesEnabled: false }), greet)).rejects.toThrow();
    expect(models()).toEqual([]);
  });
});

describe("agents and Ask AI", () => {
  const answer = JSON.stringify({ action: "finish", summary: "done" });
  it("a step moves to the HR provider once an HR tool's answer is in its prompt", async () => {
    const client = world("hr");
    sdk.answers.push(answer, answer, answer);
    await runInTenant(client, () => step([]));
    await runInTenant(client, () => step([{ tool: "search_tickets", input: {}, result: "TKT-1" }]));
    expect(models()).not.toContain("model-hr");
    await runInTenant(client, () => step([{ tool: "who_is_off", input: {}, result: "Asha is on leave" }]));
    expect(models()[2]).toBe("model-hr");
    const kept = vi.mocked(client.aIInteraction.create).mock.calls.map((c) => JSON.stringify(c[0]));
    // Kept text is judged by another model later.
    expect(kept.some((row) => row.includes("Asha is on leave"))).toBe(false);
    expect(kept.some((row) => row.includes("TKT-1"))).toBe(true);
  });

  it("knows an HR tool by the module it belongs to", () => {
    for (const name of ["who_is_off", "my_leave_balance", "my_attendance", "team_attendance", "my_team", "my_approvals", "my_notifications", "audit_log", "face_verification_stats", "workload", "find_people", "user_stats", "get_team_summary"]) expect(isHrDataTool(name), name).toBe(true);
    for (const name of ["search_tickets", "my_timesheets", "sprint_status", "nope"]) expect(isHrDataTool(name), name).toBe(false);
    expect(usedHrTool([{ tool: "search_tickets", detail: "{}" }, { tool: "my_attendance", detail: "{}" }])).toBe(true);
    for (const nothing of [null, undefined, [], [null], "x", [{ tool: 4 }]]) expect(usedHrTool(nothing)).toBe(false);
  });
});

describe("a conversation that has held HR data", () => {
  const ask = (client: ReturnType<typeof world>, hrDataBefore: boolean, replies: string[]) => {
    const sent: Array<boolean | undefined> = [];
    const user = { id: "u1", role: "EMPLOYEE", permissions: [] };
    const deps = {
      preflight: async () => ({ settings: { model: "m", provider: "ANTHROPIC", documentSearchEnabled: true } }),
      callChat: async (_settings: unknown, params: { hrData?: boolean }) => {
        sent.push(params.hrData);
        return { text: replies.shift()!, model: "m", provider: "p", usage: { inputTokens: 1, outputTokens: 1 } };
      },
      logAIUsage: async () => ({ interactionId: null })
    };
    const question = { prompt: "Has anyone written about this before?", history: [], hrDataBefore, toolCtx: { req: { user } }, userId: "u1", asker: { name: "Sam", role: "EMPLOYEE" } };
    return runInTenant(client, () => askWorkspaceChat(question, deps as never)).then(() => sent);
  };
  const search = JSON.stringify({ action: "tool", tool: "search_documents", args: { query: "Asha on leave" } });
  const done = JSON.stringify({ action: "answer", markdown: "Nobody has." });

  it("keeps the mark after the turns that held it are out of the history, and search hears of it", async () => {
    documents.mockClear();
    const client = world("hr", [SHARED, HR], { documentSearchEnabled: true });
    expect(await ask(client, true, [search, done])).toEqual([true, true]);
    expect(documents.mock.calls[0]).toMatchObject([{ hrData: true }, { query: "Asha on leave" }]);
    expect(await ask(client, false, [search, done])).toEqual([false, false]);
    expect(documents.mock.calls[1]).toMatchObject([{ hrData: false }, {}]);
  });

  it("is found however far back the HR answer is, and ends with the history", async () => {
    const client = world("hr");
    const rows = Array.from({ length: 1200 }, () => ({ toolCalls: [{ tool: "search_tickets", detail: "{}" }] as unknown }));
    vi.mocked(client.aiAskExchange.findMany).mockImplementation((({ skip, take }: { skip: number; take: number }) => Promise.resolve(rows.slice(skip, skip + take))) as never);
    expect(await runInTenant(client, () => hrDataInConversation("u1"))).toBe(false);
    rows[1100] = { toolCalls: [{ tool: "who_is_off", detail: "{}" }] };
    expect(await runInTenant(client, () => hrDataInConversation("u1"))).toBe(true);
    expect(vi.mocked(client.aiAskExchange.findMany).mock.calls.every(([args]) => (args as { where: { userId: string } }).where.userId === "u1")).toBe(true);
    const controller = readFileSync(path.join(services, "../controllers/ai-chat.controller.ts"), "utf8");
    expect(controller).toContain("settings.hrDataProviderId ? hrDataInConversation(req.user!.id) : false");
  });

  it("no search text goes to the embeddings provider, unless HR data goes where the rest does", async () => {
    embeddings.mockClear();
    const endpoint = { ...provider("open", 0), provider: "OPENAI_COMPATIBLE", baseUrl: "https://ai.example.com/v1" };
    expect(await runInTenant(world("hr", [endpoint, HR]), () => embedTexts(["Asha on leave"], undefined, true))).toBeNull();
    expect(embeddings).not.toHaveBeenCalled();
    expect(await runInTenant(world("hr", [endpoint, HR]), () => embedTexts(["sso redirect"]))).toMatchObject({ vectors: [[1, 0]] });
    expect(await runInTenant(world(null, [endpoint]), () => embedTexts(["Asha on leave"], undefined, true))).toMatchObject({ vectors: [[1, 0]] });
    expect(readFileSync(path.join(services, "ai-doc-retrieval.service.ts"), "utf8")).toContain("embedTexts([input.query], undefined, ctx.hrData === true)");
  });
});

describe("evaluations of saved examples", () => {
  const example = (tool: string) => ({ id: "i1", expectedKind: "JUDGE", expectedOutput: "Asha is on leave", inputParamsJson: { capability: "ticket_investigation", goal: "Find out", tools: [], transcript: [{ tool, args: {}, result: "Asha is on leave" }], stepsRemaining: 2 } });
  const evaluate = async (tool: string) => {
    const client = world("hr", [SHARED, HR], { aiEvalJudgeEnabled: true, aiEvalEnabled: true });
    const { AI_CAPABILITIES: all } = await import("../../src/services/ai-capability.registry.js");
    const item = example(tool);
    item.inputParamsJson.capability = all.find((c) => c.featureToggle)!.id;
    vi.mocked(client.globalAISettings.upsert).mockResolvedValue({ ...((await client.globalAISettings.upsert({} as never)) as object), ...Object.fromEntries(all.flatMap((c) => (c.featureToggle ? [[c.featureToggle, true]] : []))) } as never);
    Object.assign(client, {
      aIEvalRun: { findUnique: async () => ({ id: "r1", status: "QUEUED", datasetId: "d1", dataset: { feature: "agent_step" } }), update: async () => ({}) },
      aIEvalResult: { create: async () => ({}) },
      aIDatasetItem: { findMany: async () => [item] }
    });
    sdk.answers.push(JSON.stringify({ action: "finish", summary: "Asha is on leave" }), JSON.stringify({ equivalent: true, reason: "same" }));
    await runInTenant(client, () => executeEvalRun("r1"));
    return models();
  };
  it("replay and grading of one with HR data, kept before a provider was chosen, go to the HR provider", async () => {
    expect(await evaluate("who_is_off")).toEqual(["model-hr", "model-hr"]);
  });
  it("the others go where they did", async () => {
    const used = await evaluate("search_tickets");
    expect(used).toHaveLength(2);
    expect(used).not.toContain("model-hr");
  });
});

describe("every AI feature is placed", () => {
  /** Work items, code, security and the product's own running. A new feature not listed here fails: decide where its data may go. */
  const NOT_HR = ["agent_step", "ask_ai", "assignee_suggestion_explanation", "bug_pattern_digest", "change_conflict_brief", "change_draft_assist", "change_pir_assist", "change_risk_narrative", "chat_triage", "ci_failure_triage", "comment_summary", "duplicate_detection", "email_failure_triage", "eval_judge", "plan_breakdown", "pr_inline_review", "pr_review_summary", "practice_update", "project_risk_narrative", "provider_test", "requirements_doc_generate", "requirements_import_analyze", "requirements_interview", "security_finding_triage", "security_weekly_digest", "stale_ticket_nudge", "standup", "status_report", "text_refine", "triage", "weekly_digest", "writing_assistant"];

  it("as HR data, or as something else on purpose", () => {
    const constants = new Map<string, string>();
    for (const file of readdirSync(services).filter((f) => f.endsWith(".ts"))) {
      for (const [, name, value] of readFileSync(path.join(services, file), "utf8").matchAll(/export const (\w+_FEATURE) = "(\w+)"/g)) constants.set(name, value);
    }
    const source = readFileSync(path.join(services, "ai.service.ts"), "utf8");
    const used = new Set([...source.matchAll(/\bfeature: (?:"(\w+)"|(\w+_FEATURE)\b)/g)].map(([, literal, name]) => literal ?? constants.get(name) ?? name));
    expect(used.size).toBeGreaterThan(40);
    expect([...used].filter((f) => !isHrDataFeature(f) && !f.endsWith("Enabled")).sort()).toEqual([...NOT_HR].sort());
    for (const value of constants.values()) if (/^(hr|company_policy|attendance|face|celebration)/.test(value)) expect(isHrDataFeature(value), value).toBe(true);
  });

  it("and every capability of the People area, bar assignee suggestions, carries HR data", () => {
    const loose = AI_CAPABILITIES.filter((c) => c.area === "people" && !isHrDataFeature(c.usageFeature ?? c.id)).map((c) => c.id);
    expect(loose).toEqual([]);
  });
});

describe("the setting", () => {
  const actor = { id: "root", ip: "10.0.0.1" };
  it("takes a working provider or null, and records ids only", async () => {
    const client = world(null);
    expect(await runInTenant(client, () => saveHrDataProvider(actor, { providerId: "hr" }))).toEqual({ hrDataProviderId: "hr" });
    expect(audits).toEqual([["root", "settings.ai_hr_provider_updated", "GlobalAISettings", "global", { from: null, to: "hr" }, { ipAddress: "10.0.0.1" }]]);
    expect(await runInTenant(client, () => saveHrDataProvider(actor, { providerId: null }))).toEqual({ hrDataProviderId: null });
  });

  it.each([[{ providerId: "gone" }, 404], [{ providerId: "off" }, 409]])("refuses %j", async (body, statusCode) => {
    const client = world(null, [SHARED, provider("off", 2, false)]);
    await expect(runInTenant(client, () => saveHrDataProvider(actor, body))).rejects.toMatchObject({ statusCode });
    expect(client.globalAISettings.upsert).not.toHaveBeenCalled();
  });

  it.each([{}, { providerId: 5 }, { providerId: "" }, { providerId: "hr", more: 1 }, null])("refuses the body %j", async (body) => {
    await expect(runInTenant(world(null), () => saveHrDataProvider(actor, body))).rejects.toThrow();
  });

  it("the chosen provider cannot be removed; another one can", async () => {
    const client = world("hr");
    await expect(runInTenant(client, () => assertNotHrDataProvider("hr"))).rejects.toMatchObject({ statusCode: 409, code: "AI_PROVIDER_IN_USE" });
    await expect(runInTenant(client, () => assertNotHrDataProvider("shared"))).resolves.toBeUndefined();
  });

  it("only a super admin reaches it", () => {
    const controller = readFileSync(path.join(services, "../controllers/settings.controller.ts"), "utf8");
    expect(controller).toContain('settingsRouter.put("/ai/hr-data-provider", requireSuperAdmin,');
  });
});

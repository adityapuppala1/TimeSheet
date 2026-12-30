/**
 * AI help in Buddy Chat and its providers, against made-up ones on this computer that speak the OpenAI protocol over real HTTP: which one is asked, in which
 * order, with which settings, what a press on "Cancel" ends, and what of it all the AI layer is told. No real provider is asked.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeTenantClient } from "../helpers/fake-prisma-client.js";
import { runInTenant } from "../helpers/tenant-context.js";
import { __aiSlotsInFlight, __resetAiConcurrencyForTests } from "../../src/services/ai-concurrency.service.js";
import { askBuddyHelp, CONTENT_CAPTURE_DENYLIST, logAIUsage } from "../../src/services/ai.service.js";

/** Off in one part below: then withoutChatText is no wall any more. */
const walls = vi.hoisted(() => ({ chatText: true }));
vi.mock("../../src/services/hr-ai-provider.js", async (original) => {
  const real = await original<typeof import("../../src/services/hr-ai-provider.js")>();
  return { ...real, isBuddyAiFeature: (feature: string) => walls.chatText && real.isBuddyAiFeature(feature) };
});
vi.mock("../../src/services/plan-limits.service.js", () => ({ getEffectiveAiBudgetCeiling: async () => Infinity }));

const MARKER = "zebrafalcon";
interface Fake {
  row: Record<string, unknown> & { id: string; enabled: boolean };
  asked: Record<string, unknown>[];
  /** Connections that ended before they were answered. */
  dropped: number;
  answer: (body: Record<string, unknown>, res: ServerResponse) => unknown;
}
const servers: Server[] = [];
const says = (text: string) => ({ choices: [{ message: { content: text } }], usage: { prompt_tokens: 10, completion_tokens: 5 } });
const GOOD = says('{"text":"ok"}');

async function fake(id: string, answer: Fake["answer"]): Promise<Fake> {
  const one = { asked: [], dropped: 0, answer } as unknown as Fake;
  const server = createServer((req: IncomingMessage, res) => {
    let raw = "";
    req.on("data", (part) => (raw += part));
    req.on("end", () => {
      const body = JSON.parse(raw) as Record<string, unknown>;
      one.asked.push(body);
      res.on("close", () => (one.dropped += res.writableFinished ? 0 : 1));
      void Promise.resolve(one.answer(body, res)).then((value) => {
        if (value === undefined || res.writableEnded) return;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(value));
      });
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  one.row = { id, provider: "OPENAI_COMPATIBLE", label: id, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, apiKey: null, model: `model-${id}`, maxConcurrent: 1, maxOutputTokens: null, contextWindow: null, enabled: true };
  return one;
}
const status = (code: number, message: string) => (_body: unknown, res: ServerResponse) => {
  res.statusCode = code;
  return { error: { message } };
};

let client: ReturnType<typeof createFakeTenantClient>;
let settings: Record<string, unknown>;
let rows: Fake["row"][];
beforeEach(() => {
  walls.chatText = true;
  client = createFakeTenantClient();
  settings = { id: "global", aiEnabled: true, aiCaptureEnabled: true, aiCaptureContentEnabled: true, provider: "ANTHROPIC", model: "m", hrDataProviderId: null, baseUrl: null, apiKey: null, monthlyBudgetUsd: null };
  rows = [];
  vi.mocked(client.globalAISettings.upsert).mockImplementation((async () => ({ ...settings })) as never);
  vi.mocked(client.aIProviderConfig.findMany).mockImplementation((async () => rows.filter((row) => row.enabled).map((row) => ({ ...row }))) as never);
  vi.mocked(client.aIProviderConfig.findUnique).mockImplementation((async ({ where }: { where: { id: string } }) => rows.find((row) => row.id === where.id) ?? null) as never);
  vi.mocked(client.aIUsageLog.create).mockResolvedValue({} as never);
  vi.mocked(client.aIUsageLog.aggregate).mockResolvedValue({ _sum: { costUsdEstimate: 0 } } as never);
  vi.mocked(client.aIInteraction.create).mockResolvedValue({ id: "i" } as never);
});
afterEach(async () => {
  __resetAiConcurrencyForTests();
  await Promise.all(servers.splice(0).map((server) => (server.closeAllConnections(), new Promise((resolve) => server.close(resolve)))));
});

const use = (...some: Fake[]) => (rows = some.map((one) => one.row));
const help = (over: Partial<Parameters<typeof askBuddyHelp>[0]> = {}) =>
  runInTenant(client, () => askBuddyHelp({ helper: "improveText", system: "Rules", prompt: `Text ${MARKER}`, schema: { type: "object" }, userId: "ana", mayReceive: () => true, ...over }));
const refusal = async (work: Promise<unknown>) => work.then(() => null, (error: { statusCode: number; code: string }) => [error.statusCode, error.code]);
const usage = () => vi.mocked(client.aIUsageLog.create).mock.calls.map(([call]) => call.data as Record<string, unknown>);
const captured = () => vi.mocked(client.aIInteraction.create).mock.calls.map(([call]) => call.data as Record<string, unknown>);

describe("an OpenAI-compatible provider", () => {
  it("gets the rules, the text and its own model, and its JSON is the answer", async () => {
    const one = await fake("one", () => GOOD);
    use(one);
    expect(await help()).toEqual({ text: "ok" });
    expect(one.asked).toHaveLength(1);
    expect(one.asked[0]).toMatchObject({ model: "model-one", messages: [{ role: "system" }, { role: "user", content: expect.stringContaining(MARKER) }] });
    expect(usage()).toEqual([expect.objectContaining({ feature: "buddy_improve_text", model: "model-one", inputTokens: 10, outputTokens: 5, success: true })]);
  });
  it.each([
    ["an error inside HTTP 200", (body: Record<string, unknown>) => ({ error: { message: `Rate limited: ${JSON.stringify(body)}`, code: 429 } })],
    ["a refused key", status(401, `Bad key for ${MARKER}`)],
    ["too many requests", status(429, `Slow down ${MARKER}`)],
    ["an overloaded one", status(503, `Busy ${MARKER}`)],
    ["a line that breaks", (_body: unknown, res: ServerResponse) => void res.destroy()]
  ])("%s: the next one is asked, with its own model", async (_what, bad) => {
    const [first, second] = [await fake("one", bad), await fake("two", () => GOOD)];
    use(first, second);
    expect(await help()).toEqual({ text: "ok" });
    expect(second.asked.map((body) => body.model)).toEqual(["model-two"]);
    expect(usage().map((row) => row.success)).toEqual([false, true]);
    expect(JSON.stringify([usage(), captured()])).not.toContain(MARKER);
    expect([__aiSlotsInFlight("one"), __aiSlotsInFlight("two")]).toEqual([0, 0]);
  });
  it("an error inside HTTP 200 of the only one is no answer, and none of its words are said", async () => {
    use(await fake("one", () => ({ error: { message: `No: ${MARKER}` } })));
    await expect(help()).rejects.toMatchObject({ statusCode: 502, code: "BUDDY_AI_FAILED", message: "The AI gave no answer. Try again." });
  });
  it("words that are no JSON are null, not an error", async () => {
    use(await fake("one", () => says("Sure! Here it is.")));
    expect(await help()).toBeNull();
  });
});

describe("settings that change while the first provider is asked", () => {
  const pair = async (change: (second: Fake) => void) => {
    const second = await fake("two", () => GOOD);
    const first = await fake("one", (body, res) => (change(second), status(503, "busy")(body, res)));
    use(first, second);
    return second;
  };
  it("the second one is switched off: it gets nothing", async () => {
    const second = await pair((two) => (two.row.enabled = false));
    expect(await refusal(help())).toEqual([409, "AI_PROVIDER_CHANGED"]);
    expect(second.asked).toHaveLength(0);
  });
  it("the first one is chosen for HR data: the second gets nothing", async () => {
    const second = await pair(() => (settings.hrDataProviderId = "one"));
    expect(await refusal(help())).toEqual([409, "AI_PROVIDER_CHANGED"]);
    expect(second.asked).toHaveLength(0);
  });
  it("the one chosen for HR data can't be used: nobody gets it", async () => {
    const second = await pair(() => (settings.hrDataProviderId = "gone"));
    expect(await refusal(help())).toEqual([503, "BUDDY_AI_PROVIDER"]);
    expect(second.asked).toHaveLength(0);
  });
  it("AI is switched off: nobody gets it", async () => {
    const second = await pair(() => (settings.aiEnabled = false));
    expect(await refusal(help())).toEqual([403, "BUDDY_AI_MASTER_OFF"]);
    expect(second.asked).toHaveLength(0);
  });
  it("the second one has another address by now, which the screen did not name: it gets nothing", async () => {
    const other = await fake("other", () => GOOD);
    const second = await pair((two) => (two.row.baseUrl = other.row.baseUrl));
    const named = second.row.baseUrl;
    expect(await refusal(help({ mayReceive: (row) => row.baseUrl === named || row.id === "one" }))).toEqual([409, "AI_PROVIDER_CHANGED"]);
    expect([second.asked, other.asked]).toEqual([[], []]);
  });
  it("another model at the same place: the new one is used", async () => {
    const second = await pair((two) => (two.row.model = "model-new"));
    expect(await help()).toEqual({ text: "ok" });
    expect(second.asked[0].model).toBe("model-new");
  });
  it("none is asked that the screen did not name, not even the first", async () => {
    const one = await fake("one", () => GOOD);
    use(one);
    expect(await refusal(help({ mayReceive: () => false }))).toEqual([409, "AI_PROVIDER_CHANGED"]);
    expect(one.asked).toHaveLength(0);
    expect(__aiSlotsInFlight("one")).toBe(0);
  });
});

describe("a press on Cancel", () => {
  it("ends the call at the provider, frees its place at once, and asks no other", async () => {
    const [first, second] = [await fake("one", () => undefined), await fake("two", () => GOOD)];
    use(first, second);
    const person = new AbortController();
    const answer = refusal(help({ signal: person.signal }));
    await vi.waitFor(() => expect(first.asked).toHaveLength(1));
    expect(__aiSlotsInFlight("one")).toBe(1);
    person.abort();
    expect(await answer).toEqual([499, "AI_CALL_STOPPED"]);
    expect(__aiSlotsInFlight("one")).toBe(0);
    await vi.waitFor(() => expect(first.dropped).toBe(1));
    expect([first.asked.length, second.asked.length]).toEqual([1, 0]);
    // No failure of the provider.
    expect(usage()).toEqual([]);
    expect(client.aIProviderConfig.update).not.toHaveBeenCalled();
  });
  it("between two providers: the next one is not asked", async () => {
    const person = new AbortController();
    const second = await fake("two", () => GOOD);
    use(await fake("one", status(503, "busy")), second);
    vi.mocked(client.aIUsageLog.create).mockImplementation((async () => person.abort()) as never);
    expect(await refusal(help({ signal: person.signal }))).toEqual([499, "AI_CALL_STOPPED"]);
    expect(second.asked).toHaveLength(0);
  });
  it("while it waits for a place: it is asked for nothing", async () => {
    const one = await fake("one", () => undefined);
    use(one);
    const [holds, waits] = [new AbortController(), new AbortController()];
    const held = refusal(help({ signal: holds.signal }));
    await vi.waitFor(() => expect(one.asked).toHaveLength(1));
    const waiting = refusal(help({ signal: waits.signal }));
    setTimeout(() => waits.abort(), 50);
    expect(await waiting).toEqual([499, "AI_CALL_STOPPED"]);
    holds.abort();
    await held;
    expect(one.asked).toHaveLength(1);
    expect(__aiSlotsInFlight("one")).toBe(0);
  });
});

describe("the walls that keep a chat out of the AI layer's tables, each on its own", () => {
  const FEATURES = ["buddy_catch_up", "buddy_improve_text", "buddy_translate", "buddy_draft_ticket"];
  const leak = (feature: string) => runInTenant(client, () => logAIUsage({ feature, model: "m", provider: "x", inputTokens: 1, outputTokens: 1, prompt: MARKER, output: MARKER, params: { text: MARKER } }));
  it.each(FEATURES)("%s: the denylist alone keeps text, answer and input out", async (feature) => {
    walls.chatText = false;
    await leak(feature);
    expect(captured()).toEqual([expect.objectContaining({ feature, promptText: null, outputText: null })]);
    expect(JSON.stringify(captured())).not.toContain(MARKER);
    // The same call of a feature that is not on the list: this is what the list stops.
    await leak("triage");
    expect(captured()[1]).toMatchObject({ promptText: MARKER, outputText: MARKER, paramsJson: { text: MARKER } });
  });
  it("with both walls disabled, askBuddyHelp still gives logAIUsage no prompt, output or params", async () => {
    walls.chatText = false;
    vi.spyOn(CONTENT_CAPTURE_DENYLIST, "has").mockReturnValue(false);
    use(await fake("one", () => says(`{"text":"${MARKER}"}`)));
    for (const helper of ["catchUp", "improveText", "translate", "draftTicket"] as const) expect(await help({ helper })).toEqual({ text: MARKER });
    expect(captured().map((row) => row.feature)).toEqual(FEATURES);
    for (const row of captured()) expect(row).toMatchObject({ promptText: null, outputText: null, paramsJson: undefined });
    // The same hash for all: that of nothing.
    expect(new Set(captured().map((row) => row.promptHash)).size).toBe(1);
    expect(JSON.stringify([usage(), captured()])).not.toContain(MARKER);
    // The walls really are off.
    await leak("buddy_translate");
    expect(captured().at(-1)).toMatchObject({ promptText: MARKER });
  });
});

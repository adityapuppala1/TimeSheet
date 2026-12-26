/**
 * Ask AI's context: conversation memory, page context, find_entity's access rules, and multi-turn
 * follow-up resolution through the real loop with a scripted model.
 *
 * The properties that matter, and why each is pinned:
 *   - memory carries what earlier turns LOOKED UP (tool + arguments) and never their figures —
 *     a follow-up must re-fetch every number;
 *   - memory is bounded (turns AND characters), dropping whole turns from the oldest end;
 *   - a page context naming a record the person cannot list is dropped silently;
 *   - find_entity sees exactly what the list screens show, and nothing past it;
 *   - two people with one name produce a question with choices, not a guess.
 */
import { describe, expect, it, vi } from "vitest";

/* ---------- an in-memory workspace, filtered the way the Prisma where fragments say ---------- */

type Row = Record<string, unknown>;
const people: Row[] = [
  { id: "u-emp", name: "Asha Employee", designation: "Engineer", managerId: "u-lead", deletedAt: null, isAgent: false },
  { id: "u-lead", name: "Lee Lead", designation: "Lead", managerId: null, deletedAt: null, isAgent: false },
  { id: "u-ravi1", name: "Ravi Kumar", designation: "Engineer", managerId: "u-lead", deletedAt: null, isAgent: false },
  { id: "u-ravi2", name: "Ravi Shah", designation: "Sales", managerId: null, deletedAt: null, isAgent: false },
  { id: "u-bot", name: "Ravi Bot", designation: null, managerId: null, deletedAt: null, isAgent: true }
];
const projects: Row[] = [
  { id: "p-mine", code: "APO", name: "Apollo", deletedAt: null },
  { id: "p-other", code: "SEC", name: "Secret", deletedAt: null }
];
const tickets: Row[] = [
  { id: "t-mine", key: "APO-1", title: "Login bug", status: "OPEN", projectId: "p-mine", deletedAt: null },
  { id: "t-other", key: "SEC-1", title: "Login audit", status: "OPEN", projectId: "p-other", deletedAt: null }
];
const sprints: Row[] = [
  { id: "s-mine", name: "Apollo iteration 2", status: "ACTIVE", projectId: "p-mine", startDate: new Date("2026-12-01"), endDate: new Date("2026-12-14") },
  { id: "s-other", name: "Sprint 14", status: "ACTIVE", projectId: "p-other", startDate: new Date("2026-12-01"), endDate: new Date("2026-12-14") }
];

const contains = (value: unknown, needle: string) => String(value ?? "").toLowerCase().includes(needle.toLowerCase());
function matches(row: Row, where: Row): boolean {
  for (const [key, cond] of Object.entries(where)) {
    if (key === "AND") {
      if (!(cond as Row[]).every((c) => matches(row, c))) return false;
      continue;
    }
    if (key === "OR") {
      if (!(cond as Row[]).some((c) => matches(row, c))) return false;
      continue;
    }
    if (key === "reports") {
      // { reports: { some: { id: me } } } — the row is MY manager.
      const me = ((cond as Row).some as Row).id;
      if (!people.some((p) => p.id === me && p.managerId === row.id)) return false;
      continue;
    }
    if (cond && typeof cond === "object" && !(cond instanceof Date)) {
      const c = cond as Row;
      if ("contains" in c && !contains(row[key], String(c.contains))) return false;
      if ("in" in c && !(c.in as unknown[]).includes(row[key])) return false;
      continue;
    }
    if (row[key] !== cond) return false;
  }
  return true;
}
const table = (rows: Row[], extra: (r: Row) => Row = () => ({})) => ({
  findMany: vi.fn(async ({ where }: { where: Row }) => rows.filter((r) => matches(r, where)).map((r) => ({ ...r, ...extra(r) })))
});

const hrAi = vi.hoisted(() => ({ providerId: null as string | null }));
vi.mock("../../src/config/prisma.js", () => ({
  prisma: {
    globalAISettings: { findUnique: async () => ({ hrDataProviderId: hrAi.providerId }) },
    user: table(people, (r) => ({ manager: people.find((p) => p.id === r.managerId) ?? null })),
    project: table(projects),
    ticket: table(tickets),
    sprint: table(sprints, (r) => ({ project: projects.find((p) => p.id === r.projectId) }))
  }
}));
// The list screens' project rule: admins unrestricted, everyone else their own assignments.
vi.mock("../../src/services/ticket.service.js", () => ({
  ticketProjectScope: async (req: { user: { role: string } }) =>
    req.user.role === "ADMIN" ? { unrestricted: true, projectIds: [] } : { unrestricted: false, projectIds: ["p-mine"] }
}));
const modules = vi.hoisted(() => ({ sprintsOn: true }));
vi.mock("../../src/services/planning.service.js", async () => {
  const { AppError } = await import("../../src/middleware/error.js");
  return {
  assertSprintsEnabled: async () => {
    if (!modules.sprintsOn) throw new AppError(403, "Sprints are turned off for this workspace.");
  },
  assertGoalsEnabled: async () => undefined,
  assertResourcesEnabled: async () => undefined
  };
});

const { buildConversationMemory, resolvePageContext, pageContextLine, userContextLine, MEMORY_MAX_TURNS } = await import("../../src/services/ai-ask-context.js");
const { AI_CHAT_TOOLS } = await import("../../src/services/ai-chat-tools.js");
const { askWorkspaceChat } = await import("../../src/services/ai.service.js");

const employee = { id: "u-emp", role: "EMPLOYEE", permissions: ["tickets:view"] };
const admin = { id: "u-admin", role: "ADMIN", permissions: ["tickets:view", "users:manage"] };
const ctxFor = (user: typeof employee) => ({ req: { user } });
const findEntity = AI_CHAT_TOOLS.find((t) => t.name === "find_entity")!;
const run = async (args: Record<string, unknown>, user = employee) => {
  const out = await findEntity.run(args, ctxFor(user));
  return typeof out === "string" ? out : out.content;
};

describe("conversation memory", () => {
  const turn = (i: number) => ({
    prompt: `Question ${i}`,
    answer: `Ravi logged 32.5 hours, 80% billable, in turn ${i}.`,
    toolCalls: [{ tool: "timesheet_breakdown", detail: JSON.stringify({ user: "u-ravi1", from: "2026-11-30", to: "2026-12-06", groupBy: "project" }) }]
  });

  it("carries each turn's lookups WITH their arguments", () => {
    const memory = buildConversationMemory([turn(1)]);
    expect(memory).toContain("Q: Question 1");
    expect(memory).toContain('looked up timesheet_breakdown {"user":"u-ravi1","from":"2026-11-30","to":"2026-12-06","groupBy":"project"}');
  });

  it("never carries a prior figure — the answer gist has its numbers masked", () => {
    const memory = buildConversationMemory([turn(1)]);
    const gist = memory.split("\n").find((l) => l.includes("answer gist"))!;
    expect(gist).not.toMatch(/32|80/);
    expect(gist).toContain("Ravi logged # hours");
  });

  it("keeps at most the last six turns, oldest first", () => {
    const memory = buildConversationMemory(Array.from({ length: 10 }, (_, i) => turn(i)));
    expect(MEMORY_MAX_TURNS).toBe(6);
    expect(memory).not.toContain("Q: Question 3");
    expect(memory).toContain("Q: Question 4");
    expect(memory.indexOf("Q: Question 4")).toBeLessThan(memory.indexOf("Q: Question 9"));
  });

  it("drops whole turns from the oldest end when over the character cap", () => {
    const memory = buildConversationMemory(Array.from({ length: 6 }, (_, i) => turn(i)), { maxChars: 700 });
    expect(memory.length).toBeLessThanOrEqual(700);
    expect(memory).toContain("Q: Question 5");
    expect(memory).not.toContain("Q: Question 0");
    // Never half a turn: every surviving turn still has its question line.
    for (const block of memory.split("\n---\n")) expect(block.startsWith("Q: ")).toBe(true);
  });

  it("records a clarify turn's choices so the next message can be read as a pick", () => {
    const memory = buildConversationMemory([{ prompt: "hours for Ravi", answer: "Which Ravi?", toolCalls: [{ tool: "clarify", detail: '["Ravi Kumar","Ravi Shah"]' }] }]);
    expect(memory).toContain('asked the person to choose between: ["Ravi Kumar","Ravi Shah"]');
  });
});

describe("page context", () => {
  it("resolves a ticket the person can list", async () => {
    const page = await resolvePageContext({ kind: "ticket", id: "t-mine" }, ctxFor(employee));
    expect(page?.label).toBe("[APO-1] Login bug");
    expect(pageContextLine(page)).toContain("ticket:t-mine");
  });

  it("drops, silently, a ticket in a project the person cannot see", async () => {
    expect(await resolvePageContext({ kind: "ticket", id: "t-other" }, ctxFor(employee))).toBeNull();
    expect(pageContextLine(null)).toBe("");
  });

  it("drops a sprint, project or person outside the list screens' rules", async () => {
    expect(await resolvePageContext({ kind: "sprint", id: "s-other" }, ctxFor(employee))).toBeNull();
    expect(await resolvePageContext({ kind: "project", id: "p-other" }, ctxFor(employee))).toBeNull();
    expect(await resolvePageContext({ kind: "person", id: "u-ravi2" }, ctxFor(employee))).toBeNull();
    // The same rows ARE visible to someone the screens let see them.
    expect(await resolvePageContext({ kind: "sprint", id: "s-other" }, ctxFor(admin))).not.toBeNull();
  });

  // V24: project, sprint and person pages send context too. Each kind: allowed in scope, dropped outside it.
  it("project: resolves an assigned project, drops an unassigned one; the admin sees both", async () => {
    const page = await resolvePageContext({ kind: "project", id: "p-mine" }, ctxFor(employee));
    expect(page).toMatchObject({ kind: "project", id: "p-mine", label: "APO — Apollo" });
    expect(pageContextLine(page)).toContain("project:p-mine");
    expect(await resolvePageContext({ kind: "project", id: "p-other" }, ctxFor(employee))).toBeNull();
    expect(await resolvePageContext({ kind: "project", id: "p-other" }, ctxFor(admin))).toMatchObject({ id: "p-other" });
    expect(await resolvePageContext({ kind: "project", id: "p-missing" }, ctxFor(admin))).toBeNull();
  });

  it("sprint: resolves one in an assigned project, drops another project's; nothing at all while Sprints is off", async () => {
    expect(await resolvePageContext({ kind: "sprint", id: "s-mine" }, ctxFor(employee))).toMatchObject({ kind: "sprint", id: "s-mine", label: "Apollo iteration 2" });
    expect(await resolvePageContext({ kind: "sprint", id: "s-other" }, ctxFor(employee))).toBeNull();
    modules.sprintsOn = false;
    try {
      expect(await resolvePageContext({ kind: "sprint", id: "s-mine" }, ctxFor(employee))).toBeNull();
      expect(await resolvePageContext({ kind: "sprint", id: "s-other" }, ctxFor(admin))).toBeNull();
    } finally {
      modules.sprintsOn = true;
    }
  });

  it("person: self, manager and reports for everyone; peers and strangers only with users:manage; agents never", async () => {
    expect(await resolvePageContext({ kind: "person", id: "u-emp" }, ctxFor(employee))).toMatchObject({ kind: "person", label: "Asha Employee" });
    expect(await resolvePageContext({ kind: "person", id: "u-lead" }, ctxFor(employee))).toMatchObject({ id: "u-lead" });
    const lead = { id: "u-lead", role: "MANAGER", permissions: ["tickets:view"] };
    expect(await resolvePageContext({ kind: "person", id: "u-emp" }, ctxFor(lead))).toMatchObject({ id: "u-emp" });
    // A peer under the same manager, and a stranger, are not on an employee's org view.
    expect(await resolvePageContext({ kind: "person", id: "u-ravi1" }, ctxFor(employee))).toBeNull();
    expect(await resolvePageContext({ kind: "person", id: "u-ravi2" }, ctxFor(lead))).toBeNull();
    expect(await resolvePageContext({ kind: "person", id: "u-ravi2" }, ctxFor(admin))).toMatchObject({ id: "u-ravi2" });
    expect(await resolvePageContext({ kind: "person", id: "u-bot" }, ctxFor(admin))).toBeNull();
  });

  it("rejects a malformed claim without a lookup", async () => {
    expect(await resolvePageContext({ kind: "ticket", id: "x' OR 1=1" } as never, ctxFor(admin))).toBeNull();
    expect(await resolvePageContext({ kind: "invoice", id: "t-mine" } as never, ctxFor(admin))).toBeNull();
  });
});

describe("find_entity", () => {
  it("lets an employee find only themselves, their manager and their reports", async () => {
    const out = await run({ name: "Ravi", kind: "person" });
    // Ravi Kumar is a peer (same manager), Ravi Shah a stranger: neither is on the employee's org view.
    expect(out).toMatch(/^Nothing named "Ravi"/);
    expect(await run({ name: "Lee", kind: "person" })).toContain("person:u-lead");
  });

  it("never returns a ticket, project or sprint outside the employee's projects", async () => {
    const out = await run({ name: "Login" });
    expect(out).toContain("ticket:t-mine");
    expect(out).not.toContain("t-other");
    expect(await run({ name: "Secret", kind: "project" })).toMatch(/^Nothing named/);
    expect(await run({ name: "Sprint 14", kind: "sprint" })).toMatch(/^Nothing named/);
  });

  it("leaves out job title and manager, here and for the open page, when HR data has a provider of its own", async () => {
    const page = () => resolvePageContext({ kind: "person", id: "u-emp" }, ctxFor(employee));
    expect(await run({ name: "Asha", kind: "person" })).toContain("reports to");
    expect((await page())?.detail).toContain("reports to");
    hrAi.providerId = "hr";
    try {
      const out = await run({ name: "Asha", kind: "person" });
      expect(out).toContain("person:u-emp");
      expect(out).not.toContain("reports to");
      expect((await page())?.detail).toBeUndefined();
    } finally {
      hrAi.providerId = null;
    }
  });

  it("never returns an agent, even to the directory", async () => {
    expect(await run({ name: "Ravi Bot", kind: "person" }, admin)).toMatch(/^Nothing named/);
  });

  it("flags two people with one name as AMBIGUOUS for the directory holder", async () => {
    const out = await run({ name: "Ravi", kind: "person" }, admin);
    expect(out.startsWith("AMBIGUOUS — 2 matches")).toBe(true);
    expect(out).toContain("person:u-ravi1");
    expect(out).toContain("person:u-ravi2");
  });
});

describe("the per-request context line", () => {
  it("names the date, weekday, zone, work week and team", () => {
    const line = userContextLine({ today: "2026-12-09", name: "Asha", role: "EMPLOYEE", timezone: "Asia/Kolkata", workingDays: [1, 2, 3, 4, 5], team: "reports to Lee Lead" });
    expect(line).toContain("2026-12-09 (Wednesday)");
    expect(line).toContain("Asia/Kolkata");
    expect(line).toContain("Mon, Tue, Wed, Thu, Fri");
    expect(line).toContain("reports to Lee Lead");
  });
});

/* ---------- the real loop, with a model scripted turn by turn ---------- */

type Reply = (prompt: string, system: string) => object | string;
function scriptedDeps(replies: Reply[]) {
  const prompts: string[] = [];
  const systems: string[] = [];
  return {
    prompts,
    systems,
    deps: {
      preflight: async () => ({ settings: { model: "test-model", provider: "ANTHROPIC", openUiEnabled: false } as never }),
      callChat: async (_s: unknown, params: { prompt: string; system?: string }) => {
        prompts.push(params.prompt);
        systems.push(params.system ?? "");
        const next = replies.shift();
        if (!next) throw new Error("script exhausted");
        const out = next(params.prompt, params.system ?? "");
        return { text: typeof out === "string" ? out : JSON.stringify(out), usage: { inputTokens: 10, outputTokens: 5 }, model: "test-model", provider: "ANTHROPIC" };
      },
      logAIUsage: async () => ({ interactionId: null })
    }
  };
}
const ask = (prompt: string, history: Array<{ prompt: string; answer: string | null; toolCalls: unknown }>, deps: ReturnType<typeof scriptedDeps>["deps"], extra: { userContext?: string; pageContext?: string } = {}) =>
  askWorkspaceChat({ prompt, history, toolCtx: ctxFor(admin), userId: admin.id, asker: { name: "Ada", role: "ADMIN" }, ...extra }, deps as never);

describe("multi-turn follow-ups through the real loop", () => {
  it("asks which Ravi with choice chips instead of guessing, then reads the pick from memory", async () => {
    // Turn 1: an ambiguous name.
    const one = scriptedDeps([
      () => ({ action: "tool", tool: "find_entity", args: { name: "Ravi", kind: "person" } }),
      (prompt) => {
        expect(prompt).toContain("AMBIGUOUS");
        return { action: "clarify", question: "Which Ravi do you mean?", choices: ["Ravi Kumar (Engineer)", "Ravi Shah (Sales)"] };
      }
    ]);
    const first = await ask("How many hours did Ravi log this week?", [], one.deps);
    expect(first.answer).toBe("Which Ravi do you mean?");
    const clarify = first.toolCalls.find((c) => c.tool === "clarify")!;
    expect(JSON.parse(clarify.detail)).toEqual(["Ravi Kumar (Engineer)", "Ravi Shah (Sales)"]);

    // Turn 2: the pick. The model must see the original question and the offered choices.
    const history = [{ prompt: "How many hours did Ravi log this week?", answer: first.answer, toolCalls: first.toolCalls }];
    const two = scriptedDeps([
      (prompt) => {
        expect(prompt).toContain("Q: How many hours did Ravi log this week?");
        expect(prompt).toContain("asked the person to choose between");
        return { action: "tool", tool: "find_entity", args: { name: "Ravi Kumar", kind: "person" } };
      },
      (prompt) => {
        expect(prompt).toContain("person:u-ravi1");
        return { action: "answer", markdown: "Ravi Kumar is the one — fetched fresh." };
      }
    ]);
    const second = await ask("Ravi Kumar (Engineer)", history, two.deps);
    expect(second.answer).toContain("Ravi Kumar");
  });

  it("resolves 'what about last week?' from the previous turn's arguments, never its figures", async () => {
    const history = [
      {
        prompt: "How many hours did Ravi Kumar log this week?",
        answer: "Ravi Kumar logged 37.5 hours this week.",
        toolCalls: [{ tool: "timesheet_breakdown", detail: JSON.stringify({ user: "u-ravi1", from: "2026-12-07", to: "2026-12-09" }) }]
      }
    ];
    const run3 = scriptedDeps([
      (prompt) => {
        expect(prompt).toContain('"user":"u-ravi1"');
        expect(prompt).toContain('"from":"2026-12-07"');
        expect(prompt).not.toContain("37.5");
        // Reused arguments, new range: the follow-up re-fetches.
        return { action: "tool", tool: "find_entity", args: { name: "Ravi Kumar", kind: "person" } };
      },
      () => ({ action: "answer", markdown: "Last week, re-fetched." })
    ]);
    const res = await ask("what about last week?", history, run3.deps, {
      userContext: "Today's date is 2026-12-09 (Wednesday) in the person's time zone, UTC.",
      pageContext: "PAGE CONTEXT: the person is looking at ticket [APO-1] Login bug · ticket:t-mine."
    });
    expect(res.answer).toBe("Last week, re-fetched.");
    // Per-request context lives in the user turn; the cached system part is byte-identical across steps.
    expect(run3.prompts[0]).toContain("2026-12-09 (Wednesday)");
    expect(run3.prompts[0]).toContain("PAGE CONTEXT");
    expect(run3.systems[0]).toBe(run3.systems[1]);
    expect(run3.systems[0]).not.toContain("2026-12-09");
    expect(run3.systems[0]).not.toContain("PAGE CONTEXT: the person is looking at");
  });
});

describe("a follow-up answered from memory is sent back once to re-run the lookups", () => {
  const history = [
    {
      prompt: "How many hours did I log this month?",
      answer: "You logged 120 hours this month.",
      toolCalls: [{ tool: "timesheet_breakdown", detail: JSON.stringify({ from: "2026-12-01", to: "2026-12-09" }) }]
    }
  ];
  const fromMemory = () => ({ action: "answer", markdown: "Last week you logged 38 hours.\n\n| Day | Hours |\n|---|---|\n| Mon | 8 |" });

  it("nudges with the previous tool and args, then delivers the grounded answer", async () => {
    const run = scriptedDeps([
      fromMemory,
      (prompt) => {
        expect(prompt).toContain("Previous turn looked up: timesheet_breakdown");
        expect(prompt).toContain('"from":"2026-12-01"');
        return { action: "tool", tool: "find_entity", args: { name: "Ravi Kumar", kind: "person" } };
      },
      () => ({ action: "answer", markdown: "Last week, re-fetched: 38 hours." })
    ]);
    const res = await ask("and what about last week?", history, run.deps);
    expect(res.answer).toBe("Last week, re-fetched: 38 hours.");
    expect(res.ungroundedOpenUiStripped).toBe(false);
    expect(res.toolCalls.map((c) => c.tool)).toEqual(["find_entity"]);
    expect(run.prompts).toHaveLength(3);
  });

  it("does not use the memory nudge when there is no conversation memory", async () => {
    const run = scriptedDeps([fromMemory, () => ({ action: "answer", markdown: "General answer." })]);
    const res = await ask("and what about last week?", [], run.deps);
    expect(run.prompts.some((p) => p.includes("Previous turn looked up"))).toBe(false);
    expect(res.answer).toBe("General answer.");
  });

  it("also nudges a PLAIN-TEXT reply with figures, though the follow-up itself has no data words", async () => {
    const run = scriptedDeps([
      () => "Last week you logged 38 hours.",
      (prompt) => {
        expect(prompt).toContain("Previous turn looked up: timesheet_breakdown");
        return { action: "tool", tool: "find_entity", args: { name: "Ravi Kumar", kind: "person" } };
      },
      () => ({ action: "answer", markdown: "Last week, re-fetched: 38 hours." })
    ]);
    const res = await ask("and what about last week?", history, run.deps);
    expect(res.answer).toBe("Last week, re-fetched: 38 hours.");
    expect(run.prompts).toHaveLength(3);
  });

  it("re-prompts only once, then accepts the second reply", async () => {
    const run = scriptedDeps([fromMemory, fromMemory]);
    const res = await ask("and what about last week?", history, run.deps);
    expect(run.prompts).toHaveLength(2);
    expect(run.prompts[1].split("Previous turn looked up").length - 1).toBe(1);
    expect(res.answer).toContain("38 hours");
  });

  it("asks the static prompt and the memory block to re-call the tool on a changed follow-up", async () => {
    const run = scriptedDeps([() => ({ action: "tool", tool: "find_entity", args: { name: "Ravi Kumar", kind: "person" } }), () => ({ action: "answer", markdown: "ok" })]);
    await ask("and what about last week?", history, run.deps);
    expect(run.systems[0]).toContain("MUST call the same tool(s) as the previous turn");
    expect(run.prompts[0]).toContain("MUST re-call the previous turn's tool(s)");
  });
});

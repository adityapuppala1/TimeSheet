/**
 * What Ask AI knows about the conversation and the person BEFORE it calls a tool: the memory of
 * earlier turns, the page they are looking at, and who/when they are.
 *
 * THE COMPLAINT THIS EXISTS FOR: "what about last week?", "and for Ravi?", "show his tickets" broke
 * the workflow. The history the model got was each earlier question and the first 500 characters
 * of its answer — the prose, not what was looked up. "His" has nothing to resolve against in prose
 * that says "Ravi logged 32 hours", and the 32 was the very thing the prompt then had to forbid it
 * from copying.
 *
 * So memory now carries the RESOLVED LOOKUPS of each turn — which tool ran, with which arguments
 * (the person, project, ticket, date range and filters) — and only a figure-free gist of the
 * answer. Follow-ups resolve pronouns and ellipsis against those arguments, and every number is
 * fetched again by a tool this turn, because the figures were never carried in the first place.
 *
 * All of this is placed in the USER turn, after the cached system prompt (see ai-ask-prompt.ts):
 * it changes on every question, and one changing byte in the system part would end prompt caching.
 */
import { z } from "zod";
import type { AiChatToolContext } from "./ai-chat-tools.js";
import { sanitiseToolResult } from "./ai-chat-guardrails.js";
import { ENTITY_KINDS, findEntities, type EntityMatch } from "./ai-chat-entity-tools.js";

const NL = "\n";

/** How many earlier turns the model sees, and the character budget they share (~4 chars/token, so
 *  ~1,000 tokens). Oldest turns are dropped first when the budget is exceeded. */
export const MEMORY_MAX_TURNS = 6;
export const MEMORY_MAX_CHARS = 4000;
const QUESTION_CLIP = 300;
const GIST_CLIP = 160;
const ARGS_CLIP = 200;
const MAX_CALLS_PER_TURN = 4;

export interface PriorExchange {
  prompt: string;
  answer: string | null;
  /** As stored on AiAskExchange.toolCalls: `{ tool, detail }`, detail being the JSON args. */
  toolCalls: unknown;
}

/** The tool name the clarify reply is recorded under, so its choices survive in history and the
 *  web can render them as chips. Not a real tool: nothing runs it. */
export const CLARIFY_CALL = "clarify";

/** Digits out, so a gist can never be quoted back as a figure. */
export function stripFigures(text: string): string {
  return text.replace(/\d[\d,.:%]*/g, "#");
}

/** A one-line gist of an answer: first sentence-ish, markup removed, figures masked. */
function answerGist(answer: string | null): string {
  if (!answer) return "";
  const plain = answer
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[|*#>`_[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return stripFigures(plain).slice(0, GIST_CLIP);
}

function callLines(toolCalls: unknown): string[] {
  if (!Array.isArray(toolCalls)) return [];
  const lines: string[] = [];
  for (const call of toolCalls.slice(0, MAX_CALLS_PER_TURN + 1)) {
    if (!call || typeof call !== "object") continue;
    const tool = String((call as { tool?: unknown }).tool ?? "");
    const detail = String((call as { detail?: unknown }).detail ?? "{}").slice(0, ARGS_CLIP);
    if (!tool) continue;
    if (tool === CLARIFY_CALL) lines.push(`  asked the person to choose between: ${detail}`);
    else lines.push(`  looked up ${tool} ${detail}`);
  }
  return lines.slice(0, MAX_CALLS_PER_TURN);
}

/**
 * The conversation memory block, oldest turn first. `rows` is newest-LAST. Bounded twice: at most
 * MEMORY_MAX_TURNS turns, and at most MEMORY_MAX_CHARS characters — whole turns are dropped from the
 * oldest end until it fits, so a turn is never cut in half.
 */
export function buildConversationMemory(rows: ReadonlyArray<PriorExchange>, opts: { maxTurns?: number; maxChars?: number } = {}): string {
  const maxTurns = opts.maxTurns ?? MEMORY_MAX_TURNS;
  const maxChars = opts.maxChars ?? MEMORY_MAX_CHARS;
  const turns = rows.slice(-maxTurns).map((row) => {
    const gist = answerGist(row.answer);
    return [`Q: ${row.prompt.slice(0, QUESTION_CLIP)}`, ...callLines(row.toolCalls), gist ? `  answer gist (figures removed): ${gist}` : ""]
      .filter(Boolean)
      .join(NL);
  });
  while (turns.length > 0 && turns.join(NL + "---" + NL).length > maxChars) turns.shift();
  return turns.join(NL + "---" + NL);
}

/**
 * The lookups of the most recent earlier turn that made any (clarify excluded), newest LAST in
 * `rows`. These are what a follow-up such as "and what about last week?" must re-run with changed
 * arguments — measured live: with nothing forcing it, the model drew last week's chart from memory
 * and the grounding guard withheld it.
 */
export function latestPriorLookups(rows: ReadonlyArray<PriorExchange>): Array<{ tool: string; detail: string }> {
  for (let i = rows.length - 1; i >= 0; i--) {
    const calls = Array.isArray(rows[i].toolCalls) ? (rows[i].toolCalls as unknown[]) : [];
    const lookups = calls
      .map((call) => {
        const c = (call ?? {}) as { tool?: unknown; detail?: unknown };
        return {
          tool: typeof c.tool === "string" ? c.tool : "",
          detail: (typeof c.detail === "string" ? c.detail : "{}").slice(0, ARGS_CLIP)
        };
      })
      .filter((c) => c.tool && c.tool !== CLARIFY_CALL)
      .slice(0, MAX_CALLS_PER_TURN);
    if (lookups.length > 0) return lookups;
  }
  return [];
}

/** The one-shot push back for a follow-up answered from memory: names the calls to re-run. */
export function memoryRefetchNudge(lookups: ReadonlyArray<{ tool: string; detail: string }>): string {
  const calls = lookups.map((c) => `${c.tool} ${c.detail}`).join("; ");
  return [
    "That reply gave figures without calling a tool in THIS question, so none of them came from the workspace.",
    "This is a follow-up: call the same tool(s) the previous turn used, with the arguments the new question changes",
    "(dates, filters, person) and everything else kept, then answer from what they return.",
    `Previous turn looked up: ${calls}.`
  ].join(" ");
}

/** Whether an answer carries figures, a table or a chart — the things that need a source. */
export function answerHasFigures(markdown: string): boolean {
  if (/\d/.test(markdown)) return true;
  return markdown.split(NL).some((line) => {
    const t = line.trim();
    return t.length > 1 && t.startsWith("|") && t.endsWith("|");
  });
}

export const pageContextSchema = z
  .object({
    kind: z.enum(ENTITY_KINDS),
    // uuid in practice; kept loose (but bounded) so a future id format does not 400 the whole ask.
    id: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/)
  })
  .strict();
export type PageContextInput = z.infer<typeof pageContextSchema>;

/**
 * The page the person is on, RE-CHECKED here with the same rule its list screen applies. The web's
 * word is never trusted: a hand-edited request naming a ticket in somebody else's project gets
 * `null`, silently — the question is answered as if no page were open, and the reply says nothing
 * that would confirm the row exists.
 */
export async function resolvePageContext(input: PageContextInput | undefined | null, ctx: AiChatToolContext): Promise<EntityMatch | null> {
  if (!input) return null;
  const parsed = pageContextSchema.safeParse(input);
  if (!parsed.success) return null;
  try {
    const [match] = await findEntities(parsed.data.kind, ctx, { id: parsed.data.id });
    return match ?? null;
  } catch {
    // A failing lookup must never break the question; the page simply is not mentioned.
    return null;
  }
}

/** User-written titles reach the prompt here, so they get the same cleaning as tool results. */
const clean = (t: string): string => sanitiseToolResult(t).slice(0, 200);

export function pageContextLine(match: EntityMatch | null): string {
  if (!match) return "";
  return `PAGE CONTEXT: the person is looking at ${match.kind} ${clean(match.label)}${match.detail ? " (" + clean(match.detail) + ")" : ""} · ${match.kind}:${match.id}. "This ${match.kind}", "here" and similar mean that one.`;
}

export interface AskUserContext {
  /** YYYY-MM-DD in the person's own time zone. */
  today: string;
  name: string;
  role: string;
  timezone: string;
  /** 0 = Sunday … 6 = Saturday. */
  workingDays: ReadonlyArray<number>;
  /** Manager / direct-report summary, or "" when there is nothing to say. */
  team: string;
}

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function userContextLine(c: AskUserContext): string {
  const days = [...c.workingDays].filter((d) => d >= 0 && d <= 6).sort((a, b) => a - b).map((d) => DAY_NAMES[d].slice(0, 3));
  const weekday = DAY_NAMES[new Date(`${c.today}T12:00:00Z`).getUTCDay()];
  return [
    `Today's date is ${c.today} (${weekday}) in the person's time zone, ${c.timezone}. The person asking is ${c.name} (${c.role}).`,
    `Work week: ${days.join(", ") || "Mon-Fri"}; weeks start on Monday.${c.team ? " Team: " + c.team + "." : ""}`
  ].join(NL);
}

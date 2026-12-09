/**
 * OpenUI metrics for AI quality capture. One small JSON per Ask AI answer, stored on
 * AiAskExchange.openUi (and mirrored to AIInteraction.openUi when capture made one).
 *
 * Shape: { program, outcome?, reason?, clicks? }. Output tokens and latency are NOT repeated here:
 * the exchange already carries outputTokens and durationMs. Click-through stores the action NAME only
 * (from the shared allowlist, else "other"), never a target or id.
 *
 * Rendering happens in the browser (the parser decides), so the browser reports the outcome once and
 * the first report wins - a page that re-renders history must not inflate the numbers.
 */
import { z } from "zod";
import { OPENUI_ACTIONS, OPENUI_FENCE } from "@timesheet/shared";
import { prisma } from "../config/prisma.js";

export const OPENUI_FALLBACK_REASONS = ["parse_error", "no_root"] as const;
export type OpenUiFallbackReason = (typeof OPENUI_FALLBACK_REASONS)[number];
/** Server-side only (never accepted from the browser): a numeric program in an answer that consulted
 *  no tool was stripped before it reached the page — its figures could only have been invented. */
export type OpenUiServerReason = "ungrounded";

export interface OpenUiMetrics {
  /** The answer carried a fenced program at all. */
  program: boolean;
  outcome?: "rendered" | "fallback";
  reason?: OpenUiFallbackReason | OpenUiServerReason;
  clicks?: Record<string, number>;
}

export const openUiEventSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("render"), outcome: z.enum(["rendered", "fallback"]), reason: z.enum(OPENUI_FALLBACK_REASONS).optional() }).strict(),
  z.object({ kind: z.literal("click"), action: z.string().max(60) }).strict()
]);
export type OpenUiEvent = z.infer<typeof openUiEventSchema>;

/** Null while the workspace flag is off, so nothing is recorded for answers that could not use it. */
export function openUiAtAnswer(flagOn: boolean, answer: string, opts: { ungroundedStripped?: boolean } = {}): OpenUiMetrics | null {
  if (!flagOn) return null;
  // Decided here, once: the outcome is set, so a later browser render report cannot overwrite it.
  if (opts.ungroundedStripped) return { program: true, outcome: "fallback", reason: "ungrounded" };
  return { program: answer.includes("```" + OPENUI_FENCE) };
}

const ALLOWED = new Set<string>(OPENUI_ACTIONS);
/** Model-written names outside the allowlist collapse to "other" so the keys stay bounded. */
export const clickBucket = (action: string): string => (ALLOWED.has(action) ? action : "other");

/** Most clicks counted per action key on one answer. */
export const OPENUI_CLICK_CAP = 50;

export function applyOpenUiEvent(current: OpenUiMetrics | null, event: OpenUiEvent): OpenUiMetrics | null {
  if (!current) return null;
  if (event.kind === "render") {
    if (current.outcome) return current;
    const next: OpenUiMetrics = { ...current, outcome: event.outcome };
    if (event.outcome === "fallback") next.reason = event.reason ?? "parse_error";
    return next;
  }
  const key = clickBucket(event.action);
  const count = current.clicks?.[key] ?? 0;
  // Capped per key per exchange: a replayed or scripted event cannot inflate the stats past it.
  if (count >= OPENUI_CLICK_CAP) return current;
  return { ...current, clicks: { ...current.clicks, [key]: count + 1 } };
}

export interface OpenUiStats {
  answers: number;
  withProgram: number;
  rendered: number;
  fallback: number;
  fallbackRate: number | null;
  fallbackReasons: Record<string, number>;
  clicks: Record<string, number>;
  avgOutputTokens: number | null;
  avgLatencyMs: number | null;
}

type StatRow = { openUi: unknown; outputTokens: number; durationMs: number };

export function summariseOpenUi(rows: StatRow[]): OpenUiStats {
  const stats: OpenUiStats = {
    answers: 0, withProgram: 0, rendered: 0, fallback: 0, fallbackRate: null, fallbackReasons: {}, clicks: {}, avgOutputTokens: null, avgLatencyMs: null
  };
  let tokens = 0;
  let latency = 0;
  for (const row of rows) {
    const m = row.openUi as OpenUiMetrics | null;
    if (!m || typeof m !== "object") continue;
    stats.answers += 1;
    tokens += row.outputTokens;
    latency += row.durationMs;
    if (!m.program) continue;
    stats.withProgram += 1;
    if (m.outcome === "rendered") stats.rendered += 1;
    if (m.outcome === "fallback") {
      stats.fallback += 1;
      const why = m.reason ?? "parse_error";
      stats.fallbackReasons[why] = (stats.fallbackReasons[why] ?? 0) + 1;
    }
    for (const [name, n] of Object.entries(m.clicks ?? {})) stats.clicks[name] = (stats.clicks[name] ?? 0) + n;
  }
  const decided = stats.rendered + stats.fallback;
  stats.fallbackRate = decided > 0 ? Math.round((stats.fallback / decided) * 1000) / 1000 : null;
  if (stats.answers > 0) {
    stats.avgOutputTokens = Math.round(tokens / stats.answers);
    stats.avgLatencyMs = Math.round(latency / stats.answers);
  }
  return stats;
}

export async function getOpenUiStats(since: Date): Promise<OpenUiStats> {
  const rows = await prisma.aiAskExchange.findMany({
    where: { createdAt: { gte: since }, openUi: { not: null as never } },
    select: { openUi: true, outputTokens: true, durationMs: true }
  });
  return summariseOpenUi(rows);
}

/** Records one browser report against the caller's OWN exchange. Never throws into the caller's flow. */
export async function recordOpenUiEvent(params: { exchangeId: string; userId: string; event: OpenUiEvent }): Promise<boolean> {
  const row = await prisma.aiAskExchange.findFirst({
    where: { id: params.exchangeId, userId: params.userId },
    select: { id: true, openUi: true, interactionId: true }
  });
  if (!row?.openUi) return false;
  const current = row.openUi as unknown as OpenUiMetrics;
  const next = applyOpenUiEvent(current, params.event);
  if (!next || next === current) return true;
  await prisma.aiAskExchange.update({ where: { id: row.id }, data: { openUi: next as never } });
  if (row.interactionId) {
    await prisma.aIInteraction.update({ where: { id: row.interactionId }, data: { openUi: next as never } }).catch(() => undefined);
  }
  return true;
}

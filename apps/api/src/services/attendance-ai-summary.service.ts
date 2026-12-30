/**
 * AI weekly attendance summary for managers (GlobalAttendanceSettings.aiAttendanceSummaryEnabled, OFF
 * by default). Pure rules: attendance-ai-summary.ts.
 *
 * WHO: every MANAGER / TEAM_LEAD / ADMIN / SUPER_ADMIN with at least one direct report, about their
 * DIRECT reports only (peopleWhere with the restricted scope, whatever the role: an admin gets their
 * own team's summary, never an org-wide one). Never about anyone else's people.
 *
 * WHEN: Monday from 08:00 in the manager's own timezone (runWeeklySummaries, hourly from the reminder
 * worker). ONE row per manager per local week: the unique (managerId, weekStart) key IS the claim, so
 * a re-run, a second instance or a slow tick never writes or notifies twice. A writer that crashed
 * leaves a row with no text whose lease expires; the next tick takes it over.
 *
 * HOW: a fact sheet from the services Team → Insights already uses (loadPersonFacts for the day
 * facts, the coverage and leave-liability services for counts), pseudonymised (P1, P2 ...). With the
 * workspace AI switch on, the attendance AI entitlement in the plan and budget left, the model words
 * it (ai.service.ts#generateAttendanceWeeklySummary); otherwise, or when the answer is unusable, a fixed
 * template does. Either way the row records its `source`. Names are put back only when it is shown.
 *
 * SHOWN, NOT REGENERATED, on view (getMyWeeklySummary). The manager may regenerate once per 24 hours
 * (regeneratedAt, taken by a conditional update), through the same AI gates.
 */
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { serverTimezone } from "../config/env.js";
import { requireTenantContext } from "../config/tenant-context.js";
import { AppError } from "../middleware/error.js";
import { zonedParts } from "../utils/recipient-time.js";
import { todayKeyFor } from "./attendance-day-status.js";
import { getAttendanceSettings } from "./attendance-settings.service.js";
import { isAttendanceOn } from "./attendance-punch.service.js";
import { loadPersonFacts } from "./attendance-analytics.service.js";
import { peopleWhere, teamScopeFor } from "./attendance-team.service.js";
import { workHoursRulesOf } from "./attendance-work-hours.js";
import { coverageConfigOf, teamCalendarCoverage } from "./leave-coverage.service.js";
import { computeForecasts, liabilityConfigOf } from "./leave-liability.service.js";
import { isLeaveOn } from "./leave.service.js";
import { isPlanningCapabilityAllowed } from "./plan-limits.service.js";
import { COUNTED_PEOPLE } from "./people-visibility.service.js";
import { dispatchNotification } from "./notify.service.js";
import { summaryListHtml, templates } from "./mail-templates.js";
import { generateAttendanceWeeklySummary, getGlobalAISettings } from "./ai.service.js";
import {
  actionKeyList,
  buildFactSheet,
  factsUsed,
  parseSummaryOutput,
  promptFacts,
  safeActionHref,
  summaryWeeks,
  templateSummary,
  weekLabel,
  withNames,
  type FactSheet,
  type SummaryAction
} from "./attendance-ai-summary.js";

/** Local Monday, from this hour on: the summary is written once that week. */
export const SUMMARY_WEEKDAY = 1;
export const SUMMARY_FROM_HOUR = 8;
/** Longer than one model call times the providers callChat may fall through. */
export const SUMMARY_LEASE_MS = 5 * 60_000;
/** The manager may regenerate at most once in this long. */
export const REGENERATE_EVERY_MS = 24 * 3_600_000;
export const INSIGHTS_LINK = "/app/attendance/team?view=insights";

const PERSON_SELECT = { id: true, name: true, managerId: true, timezone: true, holidayCalendarId: true, weeklyCapacityHours: true } as const;
const LIABILITY_SELECT = { id: true, name: true, timezone: true, createdAt: true, employmentType: true, siteId: true, managerId: true, holidayCalendarId: true, department: true } as const;

const dayDate = (key: string) => new Date(`${key}T00:00:00Z`);
const dayKey = (d: Date) => d.toISOString().slice(0, 10);

/** The manager's direct reports, active and counted: the ONLY people a summary may be about. */
function directReportsWhere(managerId: string): Prisma.UserWhereInput {
  return { ...peopleWhere({ unrestricted: false }, managerId), status: "ACTIVE" };
}

async function isSummaryOn(): Promise<boolean> {
  const s = await getAttendanceSettings();
  return Boolean(s?.aiAttendanceSummaryEnabled) && (await isAttendanceOn());
}

/** AI may word it: the workspace master switch and the plan's attendance-AI entitlement. Budget is preflight's. */
async function aiAllowed(): Promise<boolean> {
  try {
    const ai = await getGlobalAISettings();
    if (!ai?.aiEnabled) return false;
    return await isPlanningCapabilityAllowed(requireTenantContext().orgId, "attendanceAiInsightsEnabled");
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ *
 * The fact sheet
 * ------------------------------------------------------------------ */

type Settings = Awaited<ReturnType<typeof getAttendanceSettings>>;

/** Working days next week a group of the team is over the coverage limit; null while the warning is off. */
async function coverageRiskDays(settings: Settings, managerId: string, from: string, to: string): Promise<number | null> {
  if (!coverageConfigOf(settings as Record<string, unknown> | null)) return null;
  try {
    // The restricted scope on purpose, whatever the manager's role: their own team's groups only.
    const r = await teamCalendarCoverage({ id: managerId, role: "MANAGER" }, from, to);
    return r.enabled ? r.days.filter((d) => d.groups.some((g) => g.over)).length : null;
  } catch (error) {
    console.warn("[attendance.ai_weekly_summary] coverage unavailable:", (error as Error).message);
    return null;
  }
}

/** How many direct reports have leave that will lapse; null while the forecast is off. A count only. */
async function lapseRiskPeople(settings: Settings, managerId: string, now: Date): Promise<number | null> {
  const cfg = liabilityConfigOf(settings);
  if (!cfg) return null;
  try {
    if (!(await isLeaveOn())) return null;
    const people = await prisma.user.findMany({ where: directReportsWhere(managerId), select: LIABILITY_SELECT, take: 1000 });
    const forecasts = await computeForecasts(people, cfg, { now });
    return [...forecasts.values()].filter((f) => f.totalLapse > 0).length;
  } catch (error) {
    console.warn("[attendance.ai_weekly_summary] lapse forecast unavailable:", (error as Error).message);
    return null;
  }
}

/** One manager's fact sheet for the week `now` falls in (their own timezone). */
export async function loadFactSheet(manager: { id: string; timezone: string | null }, now: Date): Promise<FactSheet> {
  const settings = await getAttendanceSettings();
  const localToday = todayKeyFor(now, manager.timezone, serverTimezone);
  const weeks = summaryWeeks(localToday);
  const team = await prisma.user.findMany({ where: directReportsWhere(manager.id), select: PERSON_SELECT, orderBy: { id: "asc" }, take: 1000 });
  const ids = team.map((p) => p.id);
  const { people } = await loadPersonFacts(team, weeks.previous.from, weeks.next.to, now);
  const [leave, corrections, timesheets] = ids.length
    ? await Promise.all([
        prisma.leaveRequest.count({ where: { userId: { in: ids }, status: "PENDING" } }),
        prisma.attendanceRegularizationRequest.count({ where: { userId: { in: ids }, status: "PENDING" } }),
        prisma.timesheet.count({ where: { userId: { in: ids }, status: "SUBMITTED", deletedAt: null } })
      ])
    : [0, 0, 0];
  return buildFactSheet({
    people,
    weeks,
    upcomingFrom: localToday,
    minGroupSize: Math.max(3, Number(settings?.minGroupSize ?? 5)),
    lateness: Boolean(settings?.latenessEnabled),
    workHours: Boolean(workHoursRulesOf(settings)),
    pendingApprovals: { leave, corrections, timesheets },
    coverageRiskDays: await coverageRiskDays(settings, manager.id, weeks.next.from, weeks.next.to),
    lapseRiskPeople: await lapseRiskPeople(settings, manager.id, now)
  });
}

/* ------------------------------------------------------------------ *
 * Wording it
 * ------------------------------------------------------------------ */

export interface ComposedSummary {
  bullets: string[];
  actions: SummaryAction[];
  source: "AI" | "TEMPLATE";
  model: string | null;
  promptVersion: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
}

/** The AI's words when it may and they pass the checks, else the template's. Never throws for the AI. */
export async function composeSummary(sheet: FactSheet, actorId: string, useAi: boolean): Promise<ComposedSummary> {
  if (useAi) {
    try {
      const r = await generateAttendanceWeeklySummary({ facts: JSON.stringify(promptFacts(sheet)), actions: actionKeyList(), userId: actorId });
      const parsed = parseSummaryOutput(r.text, Object.keys(sheet.labels));
      if (parsed) {
        return {
          ...parsed,
          source: "AI",
          model: r.model.slice(0, 120),
          promptVersion: (r.promptVersionId ?? "builtin").slice(0, 64),
          inputTokens: r.inputTokens,
          outputTokens: r.outputTokens,
          costUsd: r.costUsd
        };
      }
      console.warn("[attendance.ai_weekly_summary] the AI answer had no usable lines; using the template.");
    } catch (error) {
      // AI off for this call, over budget, or the provider failed: the template, never an error.
      console.warn("[attendance.ai_weekly_summary] AI unavailable, using the template:", (error as Error).message);
    }
  }
  return { ...templateSummary(sheet), source: "TEMPLATE", model: null, promptVersion: null, inputTokens: null, outputTokens: null, costUsd: null };
}

async function storeSummary(rowId: string, sheet: FactSheet, c: ComposedSummary, now: Date, regenerated: boolean): Promise<void> {
  await prisma.attendanceAiSummary.update({
    where: { id: rowId },
    data: {
      facts: sheet as unknown as Prisma.InputJsonValue,
      text: c.bullets.join("\n"),
      actions: c.actions as unknown as Prisma.InputJsonValue,
      source: c.source,
      model: c.model,
      promptVersion: c.promptVersion,
      inputTokens: c.inputTokens,
      outputTokens: c.outputTokens,
      costUsd: c.costUsd,
      generatedAt: now,
      lockedUntil: null,
      ...(regenerated ? { regeneratedAt: now } : {})
    }
  });
}

/** label -> current name, for the labels this sheet carries. */
async function namesFor(sheet: FactSheet | null): Promise<(label: string) => string | null> {
  const labels = sheet?.labels ?? {};
  const ids = [...new Set(Object.values(labels))];
  if (ids.length === 0) return () => null;
  const users = await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
  const byId = new Map(users.map((u) => [u.id, u.name]));
  return (label) => byId.get(labels[label]) ?? null;
}

/* ------------------------------------------------------------------ *
 * The weekly run
 * ------------------------------------------------------------------ */

/** Takes (manager, week): a new row, or an abandoned one (no text, lease over). The row id when won. */
export async function claimSummaryWeek(managerId: string, weekStart: string, now: Date): Promise<string | null> {
  const lockedUntil = new Date(now.getTime() + SUMMARY_LEASE_MS);
  // skipDuplicates, not create + catch P2002: "already claimed" is the normal answer on every tick, and Prisma logs a
  // thrown unique violation as an error before any catch runs. The unique key still decides the race.
  const id = randomUUID();
  const { count } = await prisma.attendanceAiSummary.createMany({ data: [{ id, managerId, weekStart: dayDate(weekStart), lockedUntil }], skipDuplicates: true });
  if (count === 1) return id;
  const row = await prisma.attendanceAiSummary.findUnique({ where: { managerId_weekStart: { managerId, weekStart: dayDate(weekStart) } }, select: { id: true, text: true } });
  if (!row || row.text !== null) return null;
  const taken = await prisma.attendanceAiSummary.updateMany({
    where: { id: row.id, text: null, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
    data: { lockedUntil }
  });
  return taken.count === 1 ? row.id : null;
}

const AI_SOURCE_TEXT = "Written by AI from the figures in Team insights. Check them before you act.";
const TEMPLATE_SOURCE_TEXT = "Made from the figures in Team insights.";

/** The bell row and, behind emailAiAttendanceSummary (OFF) and the role matrix, the email. Manager only. */
async function notifyManager(manager: { id: string; name: string }, sheet: FactSheet, c: ComposedSummary): Promise<void> {
  const nameOf = await namesFor(sheet);
  const lines = c.bullets.map((b) => withNames(b, nameOf));
  const label = weekLabel(sheet.weeks.last);
  const title = `Your team's week: ${label}`;
  const sourceText = c.source === "AI" ? AI_SOURCE_TEXT : TEMPLATE_SOURCE_TEXT;
  const summaryHtml = summaryListHtml(lines);
  const first = lines[0] ?? "";
  const bulletsText = lines.map((l) => "- " + l).join("\n");
  await dispatchNotification({
    userId: manager.id,
    category: "attendance.ai_weekly_summary",
    title,
    body: first.length > 240 ? `${first.slice(0, 239)}…` : first,
    link: INSIGHTS_LINK,
    email: {
      templateKey: "attendance.ai_weekly_summary",
      // Plain text: a stored template escapes every var but the pre-built, already-escaped summaryHtml
      // (template-store.service.ts#applyVars).
      vars: { name: manager.name, weekLabel: label, summaryHtml, sourceText },
      fallback: { subject: title, html: templates.aiWeeklySummary({ name: manager.name, weekLabel: label, summaryHtml, sourceText }) },
      text: `${title}\n\n${bulletsText}\n\n${sourceText}\n\n{{appUrl}}${INSIGHTS_LINK}\n`
    },
    metadata: { weekStart: sheet.weeks.weekStart, source: c.source }
  });
}

/**
 * Monday, in each manager's own timezone: one summary per manager per week, stored, then one bell row
 * (and the opt-in email). A no-op while the setting or attendance is off.
 */
export async function runWeeklySummaries(now: Date = new Date()): Promise<{ written: number; ai: number }> {
  if (!(await isSummaryOn())) return { written: 0, ai: 0 };
  const reports = await prisma.user.findMany({ where: { ...COUNTED_PEOPLE, status: "ACTIVE", managerId: { not: null } }, select: { managerId: true } });
  const managerIds = [...new Set(reports.map((r) => r.managerId!))];
  if (managerIds.length === 0) return { written: 0, ai: 0 };
  const managers = (
    await prisma.user.findMany({ where: { id: { in: managerIds }, status: "ACTIVE", deletedAt: null }, select: { id: true, name: true, timezone: true, role: { select: { name: true } } } })
  ).filter((m) => teamScopeFor(m.role.name) !== null);
  const due = managers.filter((m) => {
    const parts = zonedParts(now, m.timezone, serverTimezone);
    return parts.weekday === SUMMARY_WEEKDAY && parts.hour >= SUMMARY_FROM_HOUR;
  });
  let written = 0;
  let ai = 0;
  let useAi: boolean | null = null;
  for (const m of due) {
    const weeks = summaryWeeks(todayKeyFor(now, m.timezone, serverTimezone));
    const rowId = await claimSummaryWeek(m.id, weeks.weekStart, now);
    if (!rowId) continue;
    try {
      const sheet = await loadFactSheet(m, now);
      useAi ??= await aiAllowed();
      const composed = await composeSummary(sheet, m.id, useAi);
      await storeSummary(rowId, sheet, composed, now, false);
      await notifyManager(m, sheet, composed);
      written += 1;
      if (composed.source === "AI") ai += 1;
    } catch (error) {
      // The row keeps no text; its lease expires and the next tick takes it over.
      console.error(`[attendance.ai_weekly_summary] could not write the summary for one manager:`, (error as Error).message);
    }
  }
  return { written, ai };
}

/* ------------------------------------------------------------------ *
 * Reading and regenerating (the manager's own, only)
 * ------------------------------------------------------------------ */

type SummaryRow = {
  id: string;
  weekStart: Date;
  facts: unknown;
  text: string | null;
  actions: unknown;
  source: string | null;
  model: string | null;
  generatedAt: Date | null;
  regeneratedAt: Date | null;
  lockedUntil: Date | null;
};

const ROW_SELECT = { id: true, weekStart: true, facts: true, text: true, actions: true, source: true, model: true, generatedAt: true, regeneratedAt: true, lockedUntil: true } as const;

export interface WeeklySummaryView {
  weekStart: string;
  weekLabel: string;
  isCurrentWeek: boolean;
  pending: boolean;
  lines: string[];
  actions: Array<{ label: string; href: string }>;
  source: "AI" | "TEMPLATE";
  model: string | null;
  generatedAt: string | null;
  factsUsed: string[];
}

/** A stored row as the manager reads it: names back in, links re-checked against the allowlist. */
async function present(row: SummaryRow, currentWeekStart: string): Promise<WeeklySummaryView> {
  const sheet = (row.facts ?? null) as FactSheet | null;
  const nameOf = await namesFor(sheet);
  const source = row.source === "AI" ? "AI" : "TEMPLATE";
  const stored = Array.isArray(row.actions) ? (row.actions as Array<Partial<SummaryAction>>) : [];
  return {
    weekStart: dayKey(row.weekStart),
    weekLabel: sheet ? weekLabel(sheet.weeks.last) : dayKey(row.weekStart),
    isCurrentWeek: dayKey(row.weekStart) === currentWeekStart,
    pending: row.text === null,
    lines: (row.text ?? "").split("\n").filter((l) => l.trim()).map((l) => withNames(l, nameOf)),
    // Defence in depth: whatever is stored, only an allowlisted screen is ever served as a link.
    actions: stored
      .map((a) => ({ label: typeof a.label === "string" ? a.label.slice(0, 80) : "", href: safeActionHref(a.href) }))
      .filter((a): a is { label: string; href: string } => Boolean(a.label && a.href)),
    source,
    model: source === "AI" ? row.model : null,
    generatedAt: row.generatedAt ? row.generatedAt.toISOString() : null,
    factsUsed: sheet ? factsUsed(sheet, nameOf, source) : []
  };
}

/** The caller's latest summary (this week's, else the last one), as stored. `{ enabled: false }` while off. */
export async function getMyWeeklySummary(actor: { id: string; role: string }, now: Date = new Date()) {
  const settings = await getAttendanceSettings();
  if (!settings?.aiAttendanceSummaryEnabled || !teamScopeFor(actor.role)) return { enabled: false as const };
  const me = await prisma.user.findUnique({ where: { id: actor.id }, select: { timezone: true } });
  const weeks = summaryWeeks(todayKeyFor(now, me?.timezone, serverTimezone));
  const row = (await prisma.attendanceAiSummary.findFirst({
    where: { managerId: actor.id, weekStart: { lte: dayDate(weeks.weekStart) } },
    orderBy: { weekStart: "desc" },
    select: ROW_SELECT
  })) as SummaryRow | null;
  const current = row && dayKey(row.weekStart) === weeks.weekStart ? row : null;
  const nextAt = current?.regeneratedAt ? new Date(current.regeneratedAt.getTime() + REGENERATE_EVERY_MS) : null;
  const busy = Boolean(current?.lockedUntil && current.lockedUntil > now);
  // No direct reports: nothing to summarise and nothing to write, so the card is not shown at all
  // (an admin or team lead with nobody reporting to them would otherwise see a "Write it now" that
  // can only fail).
  const hasReports = (await prisma.user.count({ where: directReportsWhere(actor.id) })) > 0;
  return {
    enabled: true as const,
    hasReports,
    summary: row ? await present(row, weeks.weekStart) : null,
    canRegenerate: !busy && (!nextAt || nextAt <= now),
    nextRegenerateAt: nextAt && nextAt > now ? nextAt.toISOString() : null
  };
}

/**
 * The manager asks for a fresh one: at most once per 24 hours (a conditional update on regeneratedAt,
 * so two clicks at once write once), through the same AI gates as the weekly run. No notification.
 */
export async function regenerateMyWeeklySummary(actor: { id: string; role: string }, now: Date = new Date()) {
  if (!teamScopeFor(actor.role)) throw new AppError(403, "The weekly summary is for managers, team leads and admins.");
  if (!(await isSummaryOn())) throw new AppError(409, "The weekly summary is switched off for this workspace.");
  const me = await prisma.user.findUnique({ where: { id: actor.id }, select: { id: true, timezone: true } });
  if (!me) throw new AppError(404, "User not found");
  if ((await prisma.user.count({ where: directReportsWhere(actor.id) })) === 0) throw new AppError(409, "No one reports to you yet, so there is nothing to summarise.");
  const weeks = summaryWeeks(todayKeyFor(now, me.timezone, serverTimezone));
  let rowId = await claimSummaryWeek(actor.id, weeks.weekStart, now);
  // The once-a-day slot is TAKEN by stamping regeneratedAt up front (so two clicks write once), and
  // GIVEN BACK if the write then fails: a failure must not lock the manager out for 24 hours.
  let previousRegeneratedAt: Date | null | undefined;
  if (!rowId) {
    const row = await prisma.attendanceAiSummary.findUnique({ where: { managerId_weekStart: { managerId: actor.id, weekStart: dayDate(weeks.weekStart) } }, select: { id: true, regeneratedAt: true } });
    if (!row) throw new AppError(409, "The summary is being written. Try again in a minute.");
    previousRegeneratedAt = row.regeneratedAt;
    const cutoff = new Date(now.getTime() - REGENERATE_EVERY_MS);
    const taken = await prisma.attendanceAiSummary.updateMany({
      where: {
        id: row.id,
        AND: [{ OR: [{ regeneratedAt: null }, { regeneratedAt: { lte: cutoff } }] }, { OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] }]
      },
      data: { regeneratedAt: now, lockedUntil: new Date(now.getTime() + SUMMARY_LEASE_MS) }
    });
    if (taken.count !== 1) throw new AppError(429, "You can regenerate the summary once a day.");
    rowId = row.id;
  }
  try {
    const sheet = await loadFactSheet(me, now);
    const composed = await composeSummary(sheet, actor.id, await aiAllowed());
    await storeSummary(rowId, sheet, composed, now, true);
  } catch (error) {
    await prisma.attendanceAiSummary
      .update({ where: { id: rowId }, data: { lockedUntil: null, ...(previousRegeneratedAt === undefined ? {} : { regeneratedAt: previousRegeneratedAt }) } })
      .catch(() => undefined);
    throw error;
  }
  return getMyWeeklySummary(actor, now);
}

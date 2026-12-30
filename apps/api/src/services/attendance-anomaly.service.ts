/**
 * Attendance anomaly alerts (GlobalAttendanceSettings.attendanceAnomalyAlertsEnabled, OFF by default).
 * The rules are pure and deterministic (attendance-anomaly.ts); no AI is involved.
 *
 * WHO HEARS: the person's manager and the workspace admins (in-app; the email rides
 * emailAttendanceAnomaly, ON by default, and the role matrix). NEVER the person themselves, and never
 * a peer. There is no BCC (NO_AUDIT_BCC in notify.service.ts).
 *
 * HOW OFTEN: at most once per person per rule per 14 days. The AttendanceAnomalyAlert row (unique
 * userId + rule) IS the claim: a fresh row, or one older than 14 days taken over by a conditional
 * update, so two sweeps at once alert once.
 *
 * SILENT BASELINE: the first sweep after the alerts are switched on (anomalyBaselineAt is null; the
 * settings controller clears it on every switch-on) claims whatever already fires without telling
 * anyone, so switching it on never floods managers with changes that came before it.
 *
 * LOCATION: only while location capture is on. Coordinates are read here, compared here, and never
 * leave this module: the alert says how far, never where.
 */
import { prisma } from "../config/prisma.js";
import { serverTimezone } from "../config/env.js";
import { todayKeyFor } from "./attendance-day-status.js";
import { getAttendanceSettings } from "./attendance-settings.service.js";
import { isAttendanceOn } from "./attendance-punch.service.js";
import { loadPersonFacts } from "./attendance-analytics.service.js";
import { COUNTED_PEOPLE, ACTIVE_PERSON_WHERE } from "./people-visibility.service.js";
import { dispatchNotification } from "./notify.service.js";
import { templates } from "./mail-templates.js";
import { addDaysKey } from "./attendance-ai-summary.js";
import {
  ANOMALY_COOLDOWN_DAYS,
  HISTORY_DAYS,
  LOCATION_BASELINE_DAYS,
  anomalyDetail,
  findAnomalies,
  type AnomalyFinding,
  type AnomalyRule,
  type DayPoint,
  type GeoPunch
} from "./attendance-anomaly.js";

const DAY_MS = 86_400_000;
const SWEEP_BATCH = 200;
const TEAM_LINK = "/app/attendance/team";
const PERSON_SELECT = { id: true, name: true, managerId: true, timezone: true, holidayCalendarId: true, weeklyCapacityHours: true } as const;

type Person = { id: string; name: string; managerId: string | null; timezone: string | null; holidayCalendarId: string | null; weeklyCapacityHours: unknown };
type Recipient = { id: string; name: string };

const dayDate = (key: string) => new Date(`${key}T00:00:00Z`);

export interface AnomalyConfig {
  locationOn: boolean;
  locationKm: number;
  punchShiftMinutes: number;
}

/** The sweep's settings, or null while the alerts are off. Pure. */
export function anomalyConfigOf(settings: Record<string, unknown> | null | undefined): AnomalyConfig | null {
  if (!settings?.attendanceAnomalyAlertsEnabled) return null;
  return {
    locationOn: typeof settings.locationMode === "string" && settings.locationMode !== "OFF",
    locationKm: Math.max(1, Number(settings.anomalyLocationKm ?? 5)),
    punchShiftMinutes: Math.max(15, Number(settings.anomalyPunchShiftMinutes ?? 60))
  };
}

/** Claims (person, rule) for 14 days. True when THIS call claimed it. */
export async function claimAnomaly(userId: string, rule: AnomalyRule, now: Date): Promise<boolean> {
  // skipDuplicates, not create + catch P2002: "already claimed" is the normal answer on every tick, and Prisma logs a
  // thrown unique violation as an error before any catch runs. The unique key still decides the race.
  const { count } = await prisma.attendanceAnomalyAlert.createMany({ data: [{ userId, rule, alertedAt: now }], skipDuplicates: true });
  if (count === 1) return true;
  const expired = new Date(now.getTime() - ANOMALY_COOLDOWN_DAYS * DAY_MS);
  const taken = await prisma.attendanceAnomalyAlert.updateMany({ where: { userId, rule, alertedAt: { lt: expired } }, data: { alertedAt: now } });
  return taken.count === 1;
}

async function takeBaseline(baselineAt: Date | null | undefined, now: Date): Promise<"first" | "busy" | "done"> {
  if (baselineAt) return "done";
  const won = await prisma.globalAttendanceSettings.updateMany({ where: { id: "global", anomalyBaselineAt: null }, data: { anomalyBaselineAt: now } });
  return won.count === 1 ? "first" : "busy";
}

/** The manager and the admins, never the person. */
async function recipientsFor(person: { id: string; managerId: string | null }, admins: readonly Recipient[]): Promise<Recipient[]> {
  const out = new Map<string, Recipient>();
  if (person.managerId && person.managerId !== person.id) {
    const manager = await prisma.user.findFirst({ where: { id: person.managerId, status: "ACTIVE", deletedAt: null }, select: { id: true, name: true } });
    if (manager) out.set(manager.id, manager);
  }
  for (const a of admins) if (a.id !== person.id) out.set(a.id, a);
  return [...out.values()];
}

/** The bell row (and the opt-in email) to each recipient. Distances, times and counts; never a coordinate. */
async function announce(person: { id: string; name: string }, finding: AnomalyFinding, recipients: readonly Recipient[]): Promise<number> {
  const detail = anomalyDetail(finding, person.name);
  const title = `Something looks different for ${person.name}`;
  for (const r of recipients) {
    await dispatchNotification({
      userId: r.id,
      category: "attendance.anomaly",
      title,
      body: detail,
      link: TEAM_LINK,
      email: {
        templateKey: "attendance.anomaly",
        // Plain text: a stored template escapes every var (template-store.service.ts#applyVars).
        vars: { name: r.name, personName: person.name, detail },
        fallback: { subject: title, html: templates.attendanceAnomaly({ name: r.name, personName: person.name, detail }) },
        text: `${title}\n\n${detail}\n\nThis is a pattern check, not a judgement: there may be a simple reason. Check before you act.\n\n{{appUrl}}${TEAM_LINK}\n`
      },
      metadata: { subjectUserId: person.id, rule: finding.rule }
    });
  }
  return recipients.length;
}

/** Punch points per person, server-side only. Empty unless location capture is on. */
async function loadGeo(ids: string[], from: string, to: string): Promise<Map<string, GeoPunch[]>> {
  const rows = await prisma.attendanceRecord.findMany({
    where: { userId: { in: ids }, workDate: { gte: dayDate(from), lte: dayDate(to) }, voidedAt: null, lat: { not: null }, lng: { not: null } },
    select: { userId: true, workDate: true, lat: true, lng: true }
  });
  const out = new Map<string, GeoPunch[]>();
  for (const r of rows) {
    const list = out.get(r.userId) ?? [];
    list.push({ date: r.workDate.toISOString().slice(0, 10), lat: Number(r.lat), lng: Number(r.lng) });
    out.set(r.userId, list);
  }
  return out;
}

async function sweepBatch(batch: Person[], cfg: AnomalyConfig, now: Date, baseline: boolean, admins: readonly Recipient[]): Promise<{ notified: number; claimed: number }> {
  const serverToday = todayKeyFor(now, null, serverTimezone);
  // A day of slack either side: every person's own "today" falls inside the range whatever their zone.
  const from = addDaysKey(serverToday, -(HISTORY_DAYS + 1));
  const to = addDaysKey(serverToday, 1);
  const { people } = await loadPersonFacts(batch as never, from, to, now);
  const geo = cfg.locationOn ? await loadGeo(batch.map((p) => p.id), addDaysKey(serverToday, -(LOCATION_BASELINE_DAYS + 3)), to) : new Map<string, GeoPunch[]>();
  let notified = 0;
  let claimed = 0;
  for (const facts of people) {
    const person = batch.find((p) => p.id === facts.userId);
    if (!person) continue;
    const today = todayKeyFor(now, person.timezone, serverTimezone);
    const days: DayPoint[] = facts.days.map((d) => ({ date: d.date, punchMinute: d.punchMinute, unexplained: Boolean(d.unexplained), source: d.source ?? null }));
    const findings = findAnomalies({ days, geo: geo.get(person.id) ?? [], today }, cfg);
    for (const f of findings) {
      if (!(await claimAnomaly(person.id, f.rule, now))) continue;
      claimed += 1;
      if (!baseline) notified += await announce(person, f, await recipientsFor(person, admins));
    }
  }
  return { notified, claimed };
}

/**
 * The sweep (workers/daily-reminder.worker.ts, every two hours). A no-op unless the alerts and
 * attendance are on. Never notifies the person an alert is about.
 */
export async function runAnomalySweep(now: Date = new Date()): Promise<{ notified: number; claimed: number; baseline: boolean }> {
  const settings = await getAttendanceSettings();
  const cfg = anomalyConfigOf(settings as Record<string, unknown> | null);
  if (!cfg || !(await isAttendanceOn())) return { notified: 0, claimed: 0, baseline: false };
  const state = await takeBaseline(settings?.anomalyBaselineAt, now);
  if (state === "busy") return { notified: 0, claimed: 0, baseline: false };
  const baseline = state === "first";
  const admins = baseline
    ? []
    : await prisma.user.findMany({ where: { ...ACTIVE_PERSON_WHERE, role: { name: { in: ["SUPER_ADMIN", "ADMIN"] as never } } }, select: { id: true, name: true }, take: 200 });
  let notified = 0;
  let claimed = 0;
  let cursor: string | undefined;
  for (;;) {
    const batch = (await prisma.user.findMany({
      where: { ...COUNTED_PEOPLE, status: "ACTIVE", ...(cursor ? { id: { gt: cursor } } : {}) },
      select: PERSON_SELECT,
      orderBy: { id: "asc" },
      take: SWEEP_BATCH
    })) as Person[];
    if (batch.length === 0) break;
    cursor = batch[batch.length - 1].id;
    const done = await sweepBatch(batch, cfg, now, baseline, admins);
    notified += done.notified;
    claimed += done.claimed;
    if (batch.length < SWEEP_BATCH) break;
  }
  return { notified, claimed, baseline };
}

/**
 * Ask AI's attendance, approvals and team reads (round B).
 *
 * READS ONLY, like every tool in ai-chat-tools.ts — deciding an approval stays on its page (or the
 * OpenUI approve/reject button, which opens the real record in a confirm dialog first).
 *
 * EVERY TOOL REUSES THE PAGE'S OWN SERVICE, so the chat can never out-see the screen:
 *   - my_attendance   → getDayGrid (the Home grid / Team calendar), the asker's own row only;
 *   - team_attendance → getTeamDay (Team Activity), with its own role scope;
 *   - my_approvals    → the approvals queue's awaitingReviewWhere, the leave inbox ("mine"), and the
 *                       regularization / overtime inboxes;
 *   - my_team         → team.controller.ts's roster rule (managerId = me, counted people).
 *
 * NEVER IN A RESULT: coordinates, IP, face attempt ids or flags (only locationLabel's coarse label),
 * leave reasons, decision notes, documents, regularization reasons or missed-day notes. Module off
 * (or a role the page refuses) answers as DATA, never a throw.
 */
import { permissions } from "@timesheet/shared";
import { prisma } from "../config/prisma.js";
import { AppError } from "../middleware/error.js";
import { clip } from "./ai-chat-clip.js";
import type { AiChatTool, AiChatToolContext } from "./ai-chat-tools.js";
import { localMinuteOf } from "./attendance-analytics.service.js";
import { getDayGrid, MAX_GRID_DAYS } from "./attendance-day-grid.service.js";
import { listOvertimeInbox } from "./attendance-overtime.service.js";
import { assertAttendanceOn, isAttendanceOn } from "./attendance-punch.service.js";
import { listRegularizationInbox } from "./attendance-regularization.service.js";
import { getAttendanceSettings } from "./attendance-settings.service.js";
import { getTeamDay } from "./attendance-team.service.js";
import { isLeaveOn, listInbox as listLeaveInbox } from "./leave.service.js";
import { COUNTED_PEOPLE } from "./people-visibility.service.js";
import { awaitingReviewWhere, loadApprovalAuthority } from "./timesheet-approval-scope.service.js";
import { userClock } from "./user-clock.service.js";
import { LOGGED_HOURS_WHERE } from "./workspace-metrics.js";
import { platformWeekStart } from "../utils/date-window.js";
import { hasModule } from "./module-access.service.js";

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
const NL = "\n";

const pad2 = (n: number) => String(n).padStart(2, "0");
const hhmm = (minute: number) => pad2(Math.floor(minute / 60)) + ":" + pad2(minute % 60);
const localTime = (iso: string | null | undefined, zone: string | null) => (iso ? hhmm(localMinuteOf(new Date(iso), zone)) : "—");
const addDays = (key: string, days: number) => new Date(Date.parse(`${key}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
const ageDays = (from: Date, now: Date) => Math.max(0, Math.floor((now.getTime() - from.getTime()) / DAY_MS));

/** A refusal the page itself would give (module off, role without the view), relayed as data. */
export async function gated<T>(fn: () => Promise<T>): Promise<T | { refused: string }> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof AppError && (error.statusCode === 403 || error.statusCode === 404)) return { refused: error.message };
    throw error;
  }
}
export const isRefused = (v: unknown): v is { refused: string } => typeof v === "object" && v !== null && "refused" in v;

/** Hours between two punch instants, one decimal — the Team calendar's punchHours. */
function punchHours(inAt?: string, outAt?: string | null): number | null {
  if (!inAt || !outAt) return null;
  const ms = Date.parse(outAt) - Date.parse(inAt);
  return Number.isFinite(ms) && ms >= 0 ? Math.round((ms / 3_600_000) * 10) / 10 : null;
}

async function todayFor(ctx: AiChatToolContext): Promise<string> {
  return (await userClock(ctx.req.user.id)).today.toISOString().slice(0, 10);
}

/** Monday of the calendar week containing a YYYY-MM-DD day. */
const mondayOf = (key: string) => addDays(key, -((new Date(`${key}T00:00:00Z`).getUTCDay() + 6) % 7));

/** from/to for my_attendance: default THIS CALENDAR WEEK, Monday to today (the asker's today, in
 *  their timezone) — what "this week" means to a person, not a rolling 7 days. A rolling window is
 *  still one explicit from/to away. A message string when invalid. */
export function attendanceRange(args: Record<string, unknown>, today: string): { from: string; to: string } | string {
  const to = typeof args.to === "string" && args.to ? args.to : today;
  if (typeof args.from === "string" && args.from) return checkedRange(args.from, to);
  return checkedRange(ISO.test(to) ? mondayOf(to) : to, to);
}

function checkedRange(from: string, to: string): { from: string; to: string } | string {
  if (!ISO.test(from) || !ISO.test(to) || Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to))) return "Invalid dates — use YYYY-MM-DD.";
  if (from > to) return "The from date is after the to date — swap them and ask again.";
  if ((Date.parse(to) - Date.parse(from)) / DAY_MS + 1 > MAX_GRID_DAYS) return `Ask for at most ${MAX_GRID_DAYS} days at a time.`;
  return { from, to };
}

type GridDay = { status: string; punchInAt?: string; punchOutAt?: string | null; halfDay?: string; holidayName?: string; leaveTypeCode?: string; late?: boolean };
type Totals = { present: number; late: number; absent: number; holidays: number; hours: number };

function dayNote(d: GridDay): string {
  if (d.status === "HOLIDAY" && d.holidayName) return ` (${d.holidayName})`;
  if (!d.leaveTypeCode) return "";
  return d.halfDay ? ` (${d.leaveTypeCode} half day)` : ` (${d.leaveTypeCode})`;
}

/** One day of my_attendance, folding it into the totals. */
function attendanceLine(date: string, d: GridDay, rules: { zone: string | null; lateOn: boolean; start: number }, totals: Totals): string {
  const h = punchHours(d.punchInAt, d.punchOutAt);
  // Late is PRESENT + punched in after the expected start, only with lateness switched on — the
  // Team calendar's rule (apps/web/src/lib/attendance-rollup.ts).
  // The grid judges each day against its own window (shift start + grace) as `late`; fall back to
  // the workspace start only for a day it did not judge.
  const lateByWindow = d.late ?? (Boolean(d.punchInAt) && localMinuteOf(new Date(d.punchInAt!), rules.zone) > rules.start);
  const isLate = d.status === "PRESENT" && !d.halfDay && rules.lateOn && Boolean(d.punchInAt) && lateByWindow;
  if (d.status === "PRESENT") totals.present++;
  if (isLate) totals.late++;
  if (d.status === "ABSENT") totals.absent++;
  if (d.status === "HOLIDAY") totals.holidays++;
  if (h) totals.hours += h;
  const label = isLate ? "LATE" : d.status;
  if (!d.punchInAt) return date + " " + label + dayNote(d);
  const hours = h === null ? "" : ` · ${h}h`;
  return `${date} ${label}${dayNote(d)} · in ${localTime(d.punchInAt, rules.zone)} · out ${localTime(d.punchOutAt, rules.zone)}${hours}`;
}

type TeamRow = Awaited<ReturnType<typeof getTeamDay>>["rows"][number];

function teamLine(r: TeamRow, zone: string | null): string {
  const parts = [`${r.user.name}: ${r.status}`];
  if (r.leave) parts.push(r.leave.half === "FULL" ? ` (${r.leave.type})` : ` (${r.leave.type} half day)`);
  if (r.holidayName) parts.push(` (${r.holidayName})`);
  if (r.punch) parts.push(` · in ${localTime(r.punch.punchInAt, zone)} · ${r.punch.location}`);
  parts.push(` · timesheet ${r.timesheet.hours}h`);
  return parts.join("");
}

const dateRange = (start: string, end: string) => (end === start ? start : start + " to " + end);

const DECIDE_ON_PAGE = `${NL}(decide these on Attendance → Requests)`;

/** my_approvals' attendance half: corrections and overtime claims, each skipped when its feature is off. */
async function attendanceInboxSections(actor: { id: string; role: string; deniedModules?: readonly string[] }, now: Date): Promise<string[]> {
  const sections: string[] = [];
  const regs = await gated(() => listRegularizationInbox(actor));
  if (!isRefused(regs) && hasModule(actor, "attendance.team")) {
    sections.push(
      `Attendance corrections awaiting you: ${regs.total}` +
        regs.items
          .slice(0, 20)
          .map((r) => `${NL}- ${r.user?.name ?? "—"} · ${r.workDate} · in ${r.punchInAt.slice(11, 16)}Z` + (r.punchOutAt ? " out " + r.punchOutAt.slice(11, 16) + "Z" : "") + ` · waiting ${ageDays(new Date(r.createdAt), now)}d`)
          .join("") +
        (regs.total ? DECIDE_ON_PAGE : "")
    );
  }
  const claims = await gated(() => listOvertimeInbox(actor));
  if (!isRefused(claims) && hasModule(actor, "attendance.overtime")) {
    sections.push(
      `Overtime claims awaiting you: ${claims.total}` +
        claims.items
          .slice(0, 20)
          .map((c) => `${NL}- ${c.user?.name ?? "—"} · week of ${c.weekStart} · ${c.hours}h overtime · waiting ${ageDays(new Date(c.createdAt), now)}d`)
          .join("") +
        (claims.total ? DECIDE_ON_PAGE : "")
    );
  }
  return sections;
}

export const AI_CHAT_PEOPLE_TOOLS: ReadonlyArray<AiChatTool> = [
  {
    name: "my_attendance",
    group: "Attendance",
    description:
      "The asking person's OWN attendance per day (status, first in, last out, hours) plus totals: present, late, absent, leave and attendance % (present ÷ (present + absent), the module's own definition). The tool for 'how was my attendance this week', 'my punch-in times', 'how many days was I late/absent'. Default (no dates): this calendar week, Monday to today. 'this month' → from the 1st; 'last week' → the previous Monday to Sunday; 'last 7 days' → from 6 days ago.",
    args: '{ "from"?: "YYYY-MM-DD", "to"?: "YYYY-MM-DD" }',
    run: async (args, ctx) => {
      const range = attendanceRange(args, await todayFor(ctx));
      if (typeof range === "string") return range;
      const { from, to } = range;
      // The same gate as /attendance/me/history and the analytics routes.
      const on = await gated(assertAttendanceOn);
      if (isRefused(on)) return `Attendance is not available: ${on.refused}`;
      const grid = await getDayGrid({ id: ctx.req.user.id, permissions: ctx.req.user.permissions }, { from, to }, new Date(), { punches: true });
      if (!grid.enabled) return "Attendance is not available: the module is off for this workspace.";
      // The grid is the viewer's scope; this tool reads exactly one row of it — the asker's own.
      const me = grid.people.find((p) => p.userId === ctx.req.user.id);
      if (!me) return "No attendance record for you in that range.";
      const [settings, user] = await Promise.all([
        getAttendanceSettings(),
        prisma.user.findUnique({ where: { id: ctx.req.user.id }, select: { timezone: true } })
      ]);
      const rules = { zone: user?.timezone ?? null, lateOn: Boolean(settings?.latenessEnabled), start: settings?.expectedStartMinute ?? 600 };
      const totals = { present: 0, late: 0, absent: 0, holidays: 0, hours: 0 };
      const lines = Object.keys(me.days).sort().map((date) => attendanceLine(date, me.days[date], rules, totals));
      const leave = Object.values(me.summary.leaveDays).reduce((sum, n) => sum + n, 0);
      const den = totals.present + totals.absent;
      const pct = den > 0 ? Math.round((totals.present / den) * 1000) / 10 + "%" : "n/a (no finished working days)";
      const lateText = rules.lateOn ? ` (of which late=${totals.late})` : " (lateness tracking is off)";
      return clip(
        `Your attendance ${from} to ${to} (times in your timezone):${NL}` +
          `Totals: present=${totals.present}${lateText} absent=${totals.absent} leave=${leave} holidays=${totals.holidays} attendance=${pct} punched hours=${Math.round(totals.hours * 10) / 10}${NL}` +
          lines.join(NL)
      );
    }
  },
  {
    name: "team_attendance",
    group: "Attendance",
    description:
      "Who is present, absent, on leave or late on one day across the people the asker may see (Team Activity's scope: a manager their reports, an admin everyone). Status counts plus each person's punch-in time and a coarse location label. The tool for 'who is in today', 'who is absent', 'team attendance today'.",
    args: '{ "date"?: "YYYY-MM-DD" }',
    run: async (args, ctx) => {
      const date = typeof args.date === "string" && args.date ? args.date : await todayFor(ctx);
      if (!ISO.test(date) || Number.isNaN(Date.parse(date))) return "Invalid date — use YYYY-MM-DD.";
      const on = await gated(assertAttendanceOn);
      if (isRefused(on)) return `Attendance is not available: ${on.refused}`;
      // No managerId from the model: the scope is the actor's, exactly as the page applies it.
      const day = await gated(() => getTeamDay({ id: ctx.req.user.id, role: ctx.req.user.role }, { date, page: 1, pageSize: 100 }));
      if (isRefused(day)) return `Not permitted: ${day.refused}`;
      if (day.total === 0) return `Nobody in your scope on ${date}.`;
      const zones = new Map(
        (await prisma.user.findMany({ where: { id: { in: day.rows.map((r) => r.user.id) } }, select: { id: true, timezone: true } })).map((u) => [u.id, u.timezone])
      );
      const counts = Object.entries(day.summary).filter(([, n]) => n > 0).map(([status, n]) => `${status}=${n}`).join(" ");
      const late = day.late === null ? "" : ` · late=${day.late}`;
      const more = day.total > day.rows.length ? `${NL}…and ${day.total - day.rows.length} more (see Team Activity).` : "";
      return clip(
        `Team attendance on ${date} (${day.total} people): ${counts || "none"}${late}${NL}` +
          day.rows.map((r) => teamLine(r, zones.get(r.user.id) ?? null)).join(NL) +
          more
      );
    }
  },
  {
    name: "my_approvals",
    group: "Approvals",
    typedIds: ["timesheet", "leave"],
    description:
      "What is waiting for the asking person to DECIDE: submitted timesheets in their approval queue, leave requests in their inbox, attendance corrections and overtime claims. Each with who, what, dates/hours and age; timesheet and leave rows end with a typed id (timesheet:<id>, leave:<id>) for approve/reject buttons. The tool for 'what is waiting for me to approve', 'my pending approvals', 'anything to review'.",
    args: "{}",
    run: async (_args, ctx) => {
      const actor = { id: ctx.req.user.id, role: ctx.req.user.role };
      const now = new Date();
      const sections: string[] = [];

      if (ctx.req.user.permissions.includes(permissions.TIMESHEETS_APPROVE)) {
        const where = awaitingReviewWhere(await loadApprovalAuthority(actor.id));
        const [total, rows] = await Promise.all([
          prisma.timesheet.count({ where }),
          prisma.timesheet.findMany({
            where,
            select: { id: true, workDate: true, totalHours: true, activityType: true, submittedAt: true, createdAt: true, user: { select: { name: true } }, project: { select: { code: true } } },
            orderBy: [{ workDate: "asc" }, { id: "asc" }],
            take: 20
          })
        ]);
        sections.push(
          `Timesheets awaiting your review: ${total}` +
            rows
              .map((t) => `${NL}- ${t.user.name} · ${t.workDate.toISOString().slice(0, 10)} · ${t.project?.code ?? "—"} · ${Number(t.totalHours).toFixed(1)}h ${t.activityType} · waiting ${ageDays(t.submittedAt ?? t.createdAt, now)}d · timesheet:${t.id}`)
              .join("")
        );
      }

      if (hasModule(ctx.req.user, "leave.approvals") && (await isLeaveOn())) {
        const inbox = await gated(() => listLeaveInbox(actor, { scope: "mine", status: "PENDING", pageSize: 20 }));
        if (!isRefused(inbox)) {
          sections.push(
            `Leave requests awaiting you: ${inbox.total}` +
              inbox.items
                // Fields picked one by one: the inbox row carries the reason and document for a decider.
                .map((r) => `${NL}- ${r.user?.name ?? "—"} · ${r.leaveType.code} ${dateRange(r.startDate, r.endDate)} · ${r.days} day(s) · waiting ${ageDays(new Date(r.createdAt), now)}d · leave:${r.id}`)
                .join("")
          );
        }
      }

      if (await isAttendanceOn()) sections.push(...(await attendanceInboxSections({ ...actor, deniedModules: ctx.req.user.deniedModules }, now)));

      if (sections.length === 0) return "Nothing can wait on you: you hold no approval rights (timesheets) and leave and attendance are off.";
      return clip(sections.join(NL + NL));
    }
  },
  {
    name: "my_team",
    group: "People",
    description:
      "The asking person's DIRECT REPORTS with today's attendance status, how many timesheet entries each has waiting for approval, and hours logged this week (submitted + approved). The tool for 'how is my team doing', 'my team today', 'my reports'.",
    args: "{}",
    run: async (_args, ctx) => {
      // team.controller.ts's roster rule: direct reports, counted people only.
      const reports = await prisma.user.findMany({
        where: { managerId: ctx.req.user.id, ...COUNTED_PEOPLE },
        select: { id: true, name: true },
        orderBy: { name: "asc" },
        take: 100
      });
      if (reports.length === 0) return "You have no direct reports.";
      const ids = reports.map((r) => r.id);
      const weekStart = platformWeekStart();
      const [pending, week] = await Promise.all([
        prisma.timesheet.groupBy({ by: ["userId"], where: { userId: { in: ids }, deletedAt: null, status: "SUBMITTED" }, _count: { _all: true } }),
        prisma.timesheet.groupBy({ by: ["userId"], where: { userId: { in: ids }, deletedAt: null, ...LOGGED_HOURS_WHERE, workDate: { gte: weekStart } }, _sum: { totalHours: true } })
      ]);
      const statusOf = new Map<string, string>();
      if (await isAttendanceOn()) {
        const today = await todayFor(ctx);
        const day = await gated(() =>
          getTeamDay({ id: ctx.req.user.id, role: ctx.req.user.role }, { date: today, managerId: ctx.req.user.id, page: 1, pageSize: 100 })
        );
        if (!isRefused(day)) for (const r of day.rows) statusOf.set(r.user.id, r.status);
      }
      const pendingOf = new Map(pending.map((p) => [p.userId, p._count._all]));
      const hoursOf = new Map(week.map((w) => [w.userId, Math.round(Number(w._sum.totalHours ?? 0) * 10) / 10]));
      const labels = reports.map((r) => r.name);
      const values = reports.map((r) => hoursOf.get(r.id) ?? 0);
      return clip(
        `Your ${reports.length} direct report(s), week from ${weekStart.toISOString().slice(0, 10)}:${NL}` +
          reports
            .map((r) => `${r.name}: today ${statusOf.get(r.id) ?? "n/a"} · ${pendingOf.get(r.id) ?? 0} entries pending approval · ${hoursOf.get(r.id) ?? 0}h this week`)
            .join(NL) +
          `${NL}Hours this week — labels=${JSON.stringify(labels)} values=${JSON.stringify(values)}`
      );
    }
  }
];

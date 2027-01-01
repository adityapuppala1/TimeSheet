/**
 * /api/attendance — the employee routes (V17 A2): today's status for the punch-in pop-up, and the
 * punch itself. Any signed-in person; the module gate lives in attendance-punch.service.ts.
 *
 * Per-route requireAuth rather than router.use: this router is mounted at /api/attendance, which
 * also prefixes the admin router, and a router-level middleware here would run on every admin
 * request too.
 *
 * IP and user agent are taken from the request, never the body — a client that could name its own
 * IP would make the evidence worthless.
 */
import { getTeamMap } from "../services/attendance-map.service.js";
import { optInHoliday, optOutHoliday } from "../services/holiday-opt-in.service.js";
import { Router } from "express";
import { calendarMonth, getMyCelebrationProfile, listCelebrations, myCelebrationsBody, updateMyCelebrationProfile } from "../services/celebrations.service.js";
import { deleteWish, getCelebrationsMonthPage, getCelebrationsPage, listWishes, occasionQuery, postWish, wishBody } from "../services/celebrations-page.service.js";
import { getMyDay } from "../services/my-day.service.js";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { aiRateLimit } from "../middleware/ai-rate-limit.js";
import { requireAuth } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { audit } from "../services/audit.service.js";
import { dismissGuardHint, getMyGuards, getTeamUnexplained, TEAM_UNEXPLAINED_PERIODS, type TeamUnexplainedPeriod } from "../services/attendance-leave-guards.service.js";
import { assertAttendanceOn, findLeaveForDay, getMyHolidays, getMyToday, punchIn, punchOut } from "../services/attendance-punch.service.js";
import { isoDate } from "../services/attendance-settings.service.js";
import { listEnabledMissedReasonOptions, missedDayReasonState } from "../services/missed-day-reason.service.js";
import { userClock } from "../services/user-clock.service.js";
import {
  getMyHistory,
  getPersonTimeline,
  getTeamDay,
  MAX_HISTORY_DAYS,
  MAX_TIMELINE_DAYS,
  spanDays
} from "../services/attendance-team.service.js";
import { AppError } from "../middleware/error.js";
import { listApprovedRegularizations, revokeAttendanceDay, revokeRegularization } from "../services/admin-revoke.service.js";
import {
  cancelRegularization,
  decideRegularization,
  listMyRegularizations,
  listRegularizationInbox,
  regularizationDecisionBody,
  regularizationRequestBody,
  requestRegularization
} from "../services/attendance-regularization.service.js";
import {
  cancelOvertimeClaim,
  decideOvertimeClaim,
  getMyOvertime,
  listMyOvertimeClaims,
  listOvertimeInbox,
  MAX_OVERTIME_WEEKS,
  overtimeClaimBody,
  overtimeDecisionBody,
  requestOvertimeClaim
} from "../services/attendance-overtime.service.js";
import { getDayGrid, parseGridRange } from "../services/attendance-day-grid.service.js";
import { getMyAbsence, getPersonAbsence, getTeamAbsence } from "../services/absence-score.service.js";
import { getMyWeeklySummary, regenerateMyWeeklySummary } from "../services/attendance-ai-summary.service.js";
import { getTeamFilterOptions, parseListOptions, parseTeamFilters } from "../services/attendance-team-filters.service.js";
import {
  defaultRange,
  getInsights,
  dismissInsight,
  insightPeriod,
  getMyAnalytics,
  getOrgAnalytics,
  getTeamAnalytics,
  MAX_RANGE_DAYS,
  type AnalyticsAudience
} from "../services/attendance-analytics.service.js";

export const attendanceRouter = Router();

const actorOf = (req: { user?: { id: string; role: string } }) => ({ id: req.user!.id, role: req.user!.role });
const regIdParam = (req: { params: Record<string, unknown> }) => z.string().min(1).max(64).parse(String(req.params.id));
/** V28: wishes per author. One per occasion is the database's rule; this only stops a burst. */
const wishRateLimit = rateLimit({ windowMs: 60_000, limit: 10, standardHeaders: true, keyGenerator: (req) => `wish:${req.user?.id ?? "anon"}` });

/* ----------------------------- Regularisation (7.0.0) ----------------------------- */

// 7.0.0 birthday / work-anniversary strip (celebrations.service.ts). Reads answer { enabled:false } while off.
// V28: ?range=upcoming is the Celebrations page (this week + the next 30 days, notes, wish counts).
// Items carry the person's public GitHub login (just the login column) for every viewer.
attendanceRouter.get("/celebrations", requireAuth, async (req, res) => {
  if (req.query.range === "upcoming") {
    res.json(await getCelebrationsPage(actorOf(req), new Date()));
    return;
  }
  res.json(await listCelebrations(actorOf(req), new Date(), "week"));
});

// The phone Home (my-day.service.ts): the person's own birthday or work anniversary, nobody else's, and today's holiday. Open to every role:
// one without Celebrations gets the holiday only, so the service needs what the role has lost.
attendanceRouter.get("/celebrations/my-day", requireAuth, async (req, res) => {
  res.json(await getMyDay({ ...actorOf(req), deniedModules: req.user!.deniedModules }, new Date()));
});

// The Celebrations calendar: one month (YYYY-MM, 12 months either way). Same people and fields; no notes are written.
attendanceRouter.get("/celebrations/month", requireAuth, validate(z.object({ query: z.object({ month: calendarMonth }) })), async (req, res) => {
  res.json(await getCelebrationsMonthPage(actorOf(req), calendarMonth.parse(req.query.month), new Date()));
});

// V28 wishes wall (celebrations-page.service.ts). Every route re-checks the person is in your scope.
attendanceRouter.get("/celebrations/wishes", requireAuth, validate(z.object({ query: occasionQuery })), async (req, res) => {
  res.json(await listWishes(actorOf(req), occasionQuery.parse(req.query)));
});

attendanceRouter.post("/celebrations/wishes", requireAuth, wishRateLimit, validate(z.object({ body: wishBody })), async (req, res) => {
  res.status(201).json(await postWish(actorOf(req), wishBody.parse(req.body)));
});

attendanceRouter.delete("/celebrations/wishes/:id", requireAuth, async (req, res) => {
  res.json(await deleteWish(actorOf(req), regIdParam(req)));
});

attendanceRouter.get("/celebrations/me", requireAuth, async (req, res) => {
  res.json(await getMyCelebrationProfile(req.user!.id));
});

attendanceRouter.put("/celebrations/me", requireAuth, validate(z.object({ body: myCelebrationsBody })), async (req, res) => {
  res.json(await updateMyCelebrationProfile(req.user!.id, myCelebrationsBody.parse(req.body)));
});

attendanceRouter.get("/regularizations/me", requireAuth, async (req, res) => {
  res.json({ items: await listMyRegularizations(req.user!.id) });
});

attendanceRouter.post("/regularizations", requireAuth, validate(z.object({ body: regularizationRequestBody })), async (req, res) => {
  const body = regularizationRequestBody.parse(req.body);
  res.status(201).json(await requestRegularization({ userId: req.user!.id, ...body }));
});

attendanceRouter.post("/regularizations/:id/cancel", requireAuth, async (req, res) => {
  res.json(await cancelRegularization(req.user!.id, regIdParam(req)));
});

/** SUPER_ADMIN only: revoke an APPROVED correction (request CANCELLED, its punch voided), with a reason. */
attendanceRouter.post("/regularizations/:id/revoke", requireAuth, async (req, res) => {
  res.json(await revokeRegularization(actorOf(req), regIdParam(req), req.body?.reason));
});

/** SUPER_ADMIN only: recent APPROVED corrections, each revocable through POST /regularizations/:id/revoke. */
attendanceRouter.get("/regularizations/approved", requireAuth, async (req, res) => {
  res.json(await listApprovedRegularizations(actorOf(req)));
});

attendanceRouter.get("/regularizations/inbox", requireAuth, async (req, res) => {
  res.json(await listRegularizationInbox(actorOf(req)));
});

attendanceRouter.post("/regularizations/:id/decision", requireAuth, validate(z.object({ body: regularizationDecisionBody })), async (req, res) => {
  const body = regularizationDecisionBody.parse(req.body);
  res.json(await decideRegularization({ actor: actorOf(req), requestId: regIdParam(req), decision: body.decision, note: body.note ?? null }));
});

/* ----------------------------- Overtime (7.0.0) ----------------------------- */

attendanceRouter.get("/overtime/me", requireAuth, async (req, res) => {
  const q = z.object({ from: isoDate, to: isoDate }).passthrough().parse(req.query);
  if (q.to < q.from) throw new AppError(422, "`to` must be on or after `from`.");
  if (spanDays(q.from, q.to) > MAX_OVERTIME_WEEKS * 7) throw new AppError(422, `Ask for at most ${MAX_OVERTIME_WEEKS} weeks at a time.`);
  res.json(await getMyOvertime(req.user!.id, { from: q.from, to: q.to }));
});

attendanceRouter.get("/overtime/claims/me", requireAuth, async (req, res) => {
  res.json({ items: await listMyOvertimeClaims(req.user!.id) });
});

attendanceRouter.post("/overtime/claims", requireAuth, validate(z.object({ body: overtimeClaimBody })), async (req, res) => {
  const body = overtimeClaimBody.parse(req.body);
  res.status(201).json(await requestOvertimeClaim({ userId: req.user!.id, weekStart: body.weekStart }));
});

attendanceRouter.post("/overtime/claims/:id/cancel", requireAuth, async (req, res) => {
  res.json(await cancelOvertimeClaim(req.user!.id, regIdParam(req)));
});

attendanceRouter.get("/overtime/claims/inbox", requireAuth, async (req, res) => {
  res.json(await listOvertimeInbox(actorOf(req)));
});

attendanceRouter.post("/overtime/claims/:id/decision", requireAuth, validate(z.object({ body: overtimeDecisionBody })), async (req, res) => {
  const body = overtimeDecisionBody.parse(req.body);
  res.json(await decideOvertimeClaim({ actor: actorOf(req), requestId: regIdParam(req), decision: body.decision, note: body.note ?? null }));
});

attendanceRouter.get("/me/today", requireAuth, async (req, res) => {
  res.json(await getMyToday(req.user!.id, new Date(), req.user!.role));
});

/* ----------------------------- Punch / leave guards ----------------------------- */

/** The caller's own nudges: unexplained past days and short days (attendance-leave-guards.service.ts). */
attendanceRouter.get("/me/guards", requireAuth, async (req, res) => {
  await assertAttendanceOn();
  res.json(await getMyGuards(req.user!.id));
});

const guardDismissBody = z.object({ kind: z.enum(["short-day", "unexplained-day"]), date: isoDate }).strict();

/** Hide one nudge for one day, for the caller only. */
attendanceRouter.post("/me/guards/dismiss", requireAuth, validate(z.object({ body: guardDismissBody })), async (req, res) => {
  await assertAttendanceOn();
  const body = guardDismissBody.parse(req.body);
  await dismissGuardHint(req.user!.id, body.kind, body.date);
  res.status(204).end();
});

/**
 * Team → Insights: unexplained days, for the Team Activity scope only. `?days=7|14|30|90` is a period
 * ending today (the Insights selector); omitted = the fixed last two weeks. Anything else is a 422.
 * Read from the raw query on purpose: validate() discards its parse, so a z.coerce here would be decorative.
 */
attendanceRouter.get("/team/unexplained", requireAuth, async (req, res) => {
  await assertAttendanceOn();
  const raw = (req.query as Record<string, unknown>).days;
  let days: TeamUnexplainedPeriod | undefined;
  if (raw !== undefined) {
    const n = typeof raw === "string" && /^\d{1,3}$/.test(raw) ? Number(raw) : Number.NaN;
    if (!(TEAM_UNEXPLAINED_PERIODS as readonly number[]).includes(n)) throw new AppError(422, `days must be one of ${TEAM_UNEXPLAINED_PERIODS.join(", ")}.`);
    days = n as TeamUnexplainedPeriod;
  }
  res.json(await getTeamUnexplained({ id: req.user!.id, role: req.user!.role }, new Date(), parseTeamFilters(req.query as Record<string, unknown>), days));
});

/** No z.coerce: validate() discards its parse, and JSON already carries real numbers. */
export const punchInBody = z
  .object({
    lat: z.number().min(-90).max(90).nullable().optional(),
    lng: z.number().min(-180).max(180).nullable().optional(),
    accuracyM: z.number().min(0).max(1_000_000).nullable().optional(),
    consentAccepted: z.boolean().optional(),
    verificationId: z.string().min(1).max(64).nullable().optional(),
    /** The web pop-up's "Punch in anyway" on a day of approved leave: recorded for the manager. */
    onLeaveAcknowledged: z.boolean().optional()
  })
  .strict()
  // Half a coordinate is a client bug, not a location.
  .refine((b) => (b.lat == null) === (b.lng == null), { message: "Send both lat and lng, or neither." });

attendanceRouter.post("/punch-in", requireAuth, validate(z.object({ body: punchInBody })), async (req, res) => {
  const body = punchInBody.parse(req.body);
  const ua = req.headers["user-agent"];
  const result = await punchIn({
    userId: req.user!.id,
    lat: body.lat,
    lng: body.lng,
    accuracyM: body.accuracyM,
    consentAccepted: body.consentAccepted,
    verificationId: body.verificationId,
    ip: req.ip ?? null,
    userAgent: typeof ua === "string" ? ua : null
  });
  if (body.onLeaveAcknowledged && result.created) {
    // Re-checked on the server: the flag is only recorded when approved leave really covers the day.
    const leave = await findLeaveForDay(req.user!.id, result.record.workDate);
    if (leave) await audit(req.user!.id, "attendance.punched_on_leave", "AttendanceRecord", result.record.id, { workDate: result.record.workDate, leaveType: leave.type, half: leave.half });
  }
  res.status(result.created ? 201 : 200).json(result);
});

/** Punch out of today's web punch. No body: the server stamps the time, so a client cannot backdate it. */
attendanceRouter.post("/punch-out", requireAuth, async (req, res) => {
  const result = await punchOut({ userId: req.user!.id, userAgent: req.get("user-agent") ?? null });
  res.status(result.updated ? 201 : 200).json(result);
});

/** The signed-in person's holiday calendar over a window (max 400 days): the Holidays screen and .ics. */
attendanceRouter.get("/me/holidays", requireAuth, async (req, res) => {
  await assertAttendanceOn();
  const { from, to } = rangeQuery(req.query, 400);
  res.json(await getMyHolidays(req.user!.id, from, to));
});

/** 7.0.0: take (PUT) or drop (DELETE) one optional holiday in the caller's own calendar. */
attendanceRouter.put("/me/optional-holidays/:holidayId", requireAuth, async (req, res) => {
  res.json(await optInHoliday(req.user!.id, String(req.params.holidayId)));
});
attendanceRouter.delete("/me/optional-holidays/:holidayId", requireAuth, async (req, res) => {
  res.json(await optOutHoliday(req.user!.id, String(req.params.holidayId)));
});

/**
 * V17 A4: the enabled "why was this day missed?" options, for any signed-in person (the timesheet
 * form renders them). Labels and codes only — nothing an employee should not see.
 */
attendanceRouter.get("/missed-reasons/options", requireAuth, async (_req, res) => {
  res.json({ options: await listEnabledMissedReasonOptions() });
});

/**
 * V17 A4: would creating an entry on `date` need a reason, for ME, right now? The form asks this when
 * the date changes so the prompt shows before Save; saveTimesheet enforces the same rule regardless.
 */
attendanceRouter.get("/missed-reasons/check", requireAuth, async (req, res) => {
  const date = isoDate.parse(req.query.date);
  const today = (await userClock(req.user!.id)).today.toISOString().slice(0, 10);
  res.json({ date, ...(await missedDayReasonState(req.user!.id, date, today)) });
});

/* ----------------------------- Team Activity (V17 A5) ----------------------------- */

const dayStatuses = ["WEEKEND", "HOLIDAY", "LEAVE", "PRESENT", "ABSENT", "PENDING"] as const;
const sourceKinds = ["WEB", "API", "WEBHOOK", "MCP", "CSV", "REGULARIZATION"] as const;

/** Parsed here, not by validate(): validate() discards its parse, and these are query strings. */
const teamDayQuery = z.object({
  date: isoDate.optional(),
  search: z.string().max(120).optional(),
  status: z.enum(dayStatuses).optional(),
  source: z.enum(sourceKinds).optional(),
  /** The Late tile: only people counted late (server-side, so it pages like every other filter). */
  late: z.enum(["1", "true"]).optional(),
  managerId: z.string().min(1).max(64).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25)
});

/** Team calendar pages: at most 200 people a page (an export walks the pages). */
const gridPageQuery = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50)
});

/** A from/to window, both required, ordered, and no longer than `maxDays`. */
function rangeQuery(query: unknown, maxDays: number) {
  const { from, to } = z.object({ from: isoDate, to: isoDate }).parse(query);
  if (to < from) throw new AppError(422, "`to` must be on or after `from`.");
  if (spanDays(from, to) > maxDays) throw new AppError(422, `Ask for at most ${maxDays} days at a time.`);
  return { from, to };
}

/**
 * GET /attendance/day-grid?from&to — every visible person's day status over a window, for the Home
 * dashboard's logging grid and timeline and the Reports page's attendance & leave summary. Never
 * 403s for "module off": it answers `{ enabled: false }` so the dashboard can always ask.
 */
attendanceRouter.get("/day-grid", requireAuth, async (req, res) => {
  const query = req.query as Record<string, unknown>;
  const range = parseGridRange(query);
  // `punches=1` adds each day's punch-in/out instants (the team calendar); same people, same scope.
  // `scope=team` is the Team calendar: Team Activity's scope, the filter bar, sort, group and pages.
  const team =
    query.scope === "team"
      ? {
          role: req.user!.role,
          filters: parseTeamFilters(query),
          list: parseListOptions(query),
          ...gridPageQuery.parse({ page: query.page, pageSize: query.pageSize })
        }
      : undefined;
  res.json(await getDayGrid({ id: req.user!.id, permissions: req.user!.permissions }, range, new Date(), { punches: query.punches === "1", team }));
});

attendanceRouter.get("/team/today", requireAuth, async (req, res) => {
  await assertAttendanceOn();
  const query = req.query as Record<string, unknown>;
  const { late, ...q } = teamDayQuery.parse(query);
  const filters = parseTeamFilters(query);
  const list = parseListOptions(query);
  // "Today" is the viewer's own day unless they picked one.
  const date = q.date ?? (await userClock(req.user!.id)).today.toISOString().slice(0, 10);
  res.json(await getTeamDay({ id: req.user!.id, role: req.user!.role }, { ...q, date, lateOnly: Boolean(late), filters, list }));
});

/**
 * Team filter bar: the departments, managers and work sites that at least one person in the
 * caller's Team scope has, with counts and the "none" buckets. Same 403 as every Team route.
 */
attendanceRouter.get("/team/filter-options", requireAuth, async (req, res) => {
  await assertAttendanceOn();
  res.json(await getTeamFilterOptions({ id: req.user!.id, role: req.user!.role }));
});

/** Team → Map: the same people as /team/today, located against the work sites (attendance-map.service.ts). */
const teamMapQuery = z.object({
  date: isoDate.optional(),
  search: z.string().max(120).optional(),
  source: z.enum(sourceKinds).optional(),
  managerId: z.string().min(1).max(64).optional(),
  userId: z.string().min(1).max(64).optional()
});

attendanceRouter.get("/team/map", requireAuth, async (req, res) => {
  await assertAttendanceOn();
  const q = teamMapQuery.parse(req.query);
  const filters = parseTeamFilters(req.query as Record<string, unknown>);
  const date = q.date ?? (await userClock(req.user!.id)).today.toISOString().slice(0, 10);
  res.json(await getTeamMap({ id: req.user!.id, role: req.user!.role }, { ...q, date, filters }));
});

attendanceRouter.get("/team/:userId/timeline", requireAuth, async (req, res) => {
  await assertAttendanceOn();
  const { from, to } = rangeQuery(req.query, MAX_TIMELINE_DAYS);
  res.json(await getPersonTimeline({ id: req.user!.id, role: req.user!.role }, String(req.params.userId), from, to));
});

/** SUPER_ADMIN only: revoke a person's punch for one day (kept, voided), with a reason. */
attendanceRouter.post("/team/:userId/revoke", requireAuth, async (req, res) => {
  const workDate = typeof req.body?.workDate === "string" ? req.body.workDate : "";
  res.json(await revokeAttendanceDay(actorOf(req), String(req.params.userId), workDate, req.body?.reason));
});

attendanceRouter.get("/me/history", requireAuth, async (req, res) => {
  await assertAttendanceOn();
  const { from, to } = rangeQuery(req.query, MAX_HISTORY_DAYS);
  res.json(await getMyHistory(req.user!.id, from, to));
});

/* ----------------------------- Analytics (V17 A6) ----------------------------- */

/** from/to are optional together: neither = the last 30 days ending on the viewer's today. */
async function analyticsRange(query: Record<string, unknown>, userId: string) {
  if (query.from === undefined && query.to === undefined) {
    return defaultRange((await userClock(userId)).today.toISOString().slice(0, 10));
  }
  return rangeQuery(query, MAX_RANGE_DAYS);
}

attendanceRouter.get("/analytics/me", requireAuth, async (req, res) => {
  await assertAttendanceOn();
  res.json(await getMyAnalytics(req.user!.id, await analyticsRange(req.query, req.user!.id)));
});

attendanceRouter.get("/analytics/team", requireAuth, async (req, res) => {
  await assertAttendanceOn();
  const filters = parseTeamFilters(req.query as Record<string, unknown>);
  res.json(await getTeamAnalytics({ id: req.user!.id, role: req.user!.role }, await analyticsRange(req.query, req.user!.id), new Date(), filters));
});

/**
 * 7.x absence insights (absence-score.service.ts decides who sees what): the caller's own score
 * (only while the workspace shows people their own), the Team scope's rows (managers: direct reports,
 * admins: everyone), and one person (same rule; anyone else's id is a 403). `{ enabled: false }`
 * while both the score and the pattern are off.
 */
attendanceRouter.get("/absence/me", requireAuth, async (req, res) => {
  await assertAttendanceOn();
  res.json(await getMyAbsence(req.user!.id));
});

attendanceRouter.get("/absence/team", requireAuth, async (req, res) => {
  await assertAttendanceOn();
  res.json(await getTeamAbsence({ id: req.user!.id, role: req.user!.role }, parseTeamFilters(req.query as Record<string, unknown>)));
});

attendanceRouter.get("/absence/people/:userId", requireAuth, async (req, res) => {
  await assertAttendanceOn();
  const userId = z.string().trim().min(1).max(64).parse(String(req.params.userId));
  res.json(await getPersonAbsence({ id: req.user!.id, role: req.user!.role }, userId));
});

attendanceRouter.get("/analytics/org", requireAuth, async (req, res) => {
  await assertAttendanceOn();
  res.json(await getOrgAnalytics({ id: req.user!.id, role: req.user!.role }, await analyticsRange(req.query, req.user!.id)));
});

// aiRateLimit (per user, shared with the other AI routes) — a cache miss here is a model call.
attendanceRouter.get("/analytics/:audience/insights", requireAuth, aiRateLimit, async (req, res) => {
  await assertAttendanceOn();
  const audience = z.enum(["me", "team", "org"]).parse(req.params.audience) as AnalyticsAudience;
  const filters = parseTeamFilters(req.query as Record<string, unknown>);
  res.json(await getInsights({ id: req.user!.id, role: req.user!.role }, audience, await analyticsRange(req.query, req.user!.id), new Date(), filters));
});

/** The caller's own weekly team summary, as stored (never written on view). */
attendanceRouter.get("/ai-summary/me", requireAuth, async (req, res) => {
  await assertAttendanceOn();
  res.json(await getMyWeeklySummary({ id: req.user!.id, role: req.user!.role }));
});

/** Regenerate it: once a day per manager, through the AI gates (aiRateLimit: this may be a model call). */
attendanceRouter.post("/ai-summary/me/regenerate", requireAuth, aiRateLimit, async (req, res) => {
  await assertAttendanceOn();
  res.json(await regenerateMyWeeklySummary({ id: req.user!.id, role: req.user!.role }));
});

/** 7.0.0: a dismissed suggestion stays dismissed for this person, audience and range. */
attendanceRouter.post("/analytics/:audience/insights/:insightId/dismiss", requireAuth, async (req, res) => {
  await assertAttendanceOn();
  const audience = z.enum(["me", "team", "org"]).parse(req.params.audience) as AnalyticsAudience;
  const insightId = z.string().trim().min(1).max(64).parse(String(req.params.insightId));
  const range = await analyticsRange(req.query, req.user!.id);
  await dismissInsight(req.user!.id, insightId, insightPeriod(audience, range));
  res.status(204).end();
});

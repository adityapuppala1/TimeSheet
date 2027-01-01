/**
 * /api/leave — V17 Phase B leave routes. Every route is signed-in only and refused (403, with the
 * reason) unless the leave gate is open — workspace toggle AND plan (leave.service.ts#assertLeaveOn).
 * GET /status is the one exception: it answers "is leave on?" as a normal 200 so the app shell can
 * decide whether to show leave at all.
 *
 *   employee   /me/*            balances, ledger, own requests, apply, cancel, expected hours
 *   approver   /inbox*          the decisions waiting on me (decisionRight is the rule), single+bulk
 *   manager    /team            who in my team is off (Team Activity's visibility rule)
 *   admin      /admin/*         the settings tab (SUPER_ADMIN, or HR_ADMIN with hr:config): leave settings, types, adjustments;
 *                               balances and the manual accrual run stay with a SUPER_ADMIN
 *
 * Applying accepts JSON or multipart (field `document` carries a supporting file, stored through
 * attachment-storage.service.ts like every other upload). Days are computed server-side; a `days`
 * field in the body is refused by the strict schema.
 */
import { Router } from "express";
import { assertKnownScopeSites } from "../services/policy-scope-sites.service.js";
import { z } from "zod";
import { prisma } from "../config/prisma.js";
import { requireAuth, requireSuperAdmin } from "../middleware/auth.js";
import { AppError } from "../middleware/error.js";
import { MONTH_PATTERN } from "@timesheet/shared";
import { requireAttendanceSettings } from "../middleware/hr-access.js";
import { preserveTenantContext, upload } from "../middleware/upload.js";
import { validate } from "../middleware/validate.js";
import { audit } from "../services/audit.service.js";
import { changedSettings, superAdminOnly } from "../services/super-admin-settings.js";
import { getLeavePunchOverlap } from "../services/attendance-leave-guards.service.js";
import { processUpload } from "../services/attachment-storage.service.js";
import { deleteStoredLeaveUpload } from "../services/leave-upload-cleanup.service.js";
import { getAttendanceEntitlements, getAttendanceSettings, isoDate } from "../services/attendance-settings.service.js";
import { LEAVE_YEAR_LOCKED_MESSAGE, leaveSettingsFor, leaveYearLocked, publicLeaveSettings, saveLeaveSettings } from "../services/settings-save.service.js";

export { LEAVE_YEAR_LOCKED_MESSAGE };
import { spanDays } from "../services/attendance-team.service.js";
import { attendanceOrLeaveOn, expectedHoursFor } from "../services/leave-capacity.service.js";
import {
  adjustBalance,
  adjustmentBody,
  applyLeave,
  applyLeaveBody,
  assertLeaveOn,
  bulkDecisionBody,
  cancelLeave,
  decideLeave,
  decideMany,
  decisionBody,
  getBalances,
  getLedger,
  getMyRequest,
  getInboxRequest,
  isLeaveOn,
  leaveSettingsBody,
  assertTypeHrRuleAllowed,
  leaveTypeBody,
  leaveTypeColumns,
  listInbox,
  listLeaveTypes,
  listMyRequests,
  listTeamLeave,
  previewLeave,
  previewQuery,
  publicLeaveType
} from "../services/leave.service.js";
import { adminCancelLeave } from "../services/admin-revoke.service.js";
import { runLeaveAccrual } from "../workers/leave-accrual.worker.js";
import { payrollCsv, payrollLeftOut } from "../services/payroll-export.service.js";
import { getLockState, lockMonth, payrollExport, unlockMonth } from "../services/payroll-lock.service.js";
import { assertLegacyLockAllowed, assertLegacyUnlockAllowed, assertTwoPersonLockKept, assertPayrollAccess, payrollModeOf } from "../services/hr-payroll/payroll-access.js";
import { payrollComputeOptions } from "../services/hr-payroll/payroll-options.js";
import { parseTeamFilters } from "../services/attendance-team-filters.service.js";
import { coverageForApplicant, coverageForRequests, teamCalendarCoverage } from "../services/leave-coverage.service.js";
import { createDelegation, delegateCandidates, delegationBody, listDelegations, revokeDelegation } from "../services/approval-delegation.service.js";
import { assertLiabilityExportRole, getLiabilityReport, getMyLapseForecast, getPersonForecast, liabilityCsv, parseAsOf } from "../services/leave-liability.service.js";
import {
  cancelCompOff,
  compOffDecisionBody,
  compOffEligibility,
  compOffRequestBody,
  compOffSettingsBody,
  assertCompOffOn,
  decideCompOff,
  expireCompOffCredits,
  isCompOffOn,
  listCompOffInbox,
  listMyCompOff,
  publicCompOffSettings,
  requestCompOff
} from "../services/comp-off.service.js";

export const leaveRouter = Router();


const STATUS = z.enum(["PENDING", "APPROVED", "REJECTED", "CANCELLED"]);
const YEAR = z.string().regex(/^(?:19|2[01])\d{2}$/, "Use a year like 2027");
const yearQuery = z.object({ year: YEAR.optional() }).passthrough();

function rangeQuery(query: unknown, maxDays: number) {
  const { from, to } = z.object({ from: isoDate, to: isoDate }).passthrough().parse(query);
  if (to < from) throw new AppError(422, "`to` must be on or after `from`.");
  if (spanDays(from, to) > maxDays) throw new AppError(422, `Ask for at most ${maxDays} days at a time.`);
  return { from, to };
}

const actorOf = (req: { user?: { id: string; role: string; name?: string | null } }) => ({
  id: req.user!.id,
  role: req.user!.role,
  name: req.user!.name ?? null
});

/* ----------------------------- status (never 403) ----------------------------- */

leaveRouter.get("/status", requireAuth, async (_req, res) => {
  const [enabled, settings, compOff] = await Promise.all([isLeaveOn(), getAttendanceSettings(), isCompOffOn()]);
  res.json({ enabled, leaveYearStartMonth: settings.leaveYearStartMonth, compOffEnabled: compOff });
});

/* ----------------------------- employee ----------------------------- */

leaveRouter.get("/types", requireAuth, async (req, res) => {
  await assertLeaveOn();
  // 7.0.0: only the types in the caller's scope (employment type / site).
  res.json({ items: await listLeaveTypes(false, req.user!.id) });
});

leaveRouter.get("/me/balances", requireAuth, async (req, res) => {
  await assertLeaveOn();
  const { year } = yearQuery.parse(req.query);
  res.json(await getBalances(req.user!.id, { year: year ? Number(year) : undefined }));
});

leaveRouter.get("/me/ledger", requireAuth, async (req, res) => {
  await assertLeaveOn();
  const { year } = yearQuery.parse(req.query);
  const target = year ? Number(year) : (await getBalances(req.user!.id)).leaveYear;
  res.json({ leaveYear: target, items: await getLedger(req.user!.id, target) });
});

leaveRouter.get("/me/requests", requireAuth, async (req, res) => {
  await assertLeaveOn();
  const q = z.object({ status: STATUS.optional(), year: YEAR.optional() }).passthrough().parse(req.query);
  res.json({ items: await listMyRequests(req.user!.id, { status: q.status, year: q.year ? Number(q.year) : undefined }) });
});

/** The Apply screen live summary: days, excluded days, balance before/after, overlap, approver. Writes nothing. */
leaveRouter.get("/me/preview", requireAuth, async (req, res) => {
  await assertLeaveOn();
  const q = previewQuery.parse(req.query);
  const preview = await previewLeave(req.user!.id, q);
  // 7.x coverage warning (advisory, counts only, never a name): only for a span the form could send.
  if (q.end < q.start || spanDays(q.start, q.end) > 93) return res.json(preview);
  const startHalf = q.startHalf ?? "FULL";
  const endHalf = q.start === q.end ? startHalf : (q.endHalf ?? "FULL");
  const coverage = await coverageForApplicant(req.user!.id, { startDate: q.start, endDate: q.end, startHalf, endHalf });
  res.json(coverage ? { ...preview, coverage } : preview);
});

const halfEnum = z.enum(["FULL", "FIRST_HALF", "SECOND_HALF"]);

/**
 * Punch/leave guard: the caller's OWN punches (and approved corrections) inside a span they are
 * about to ask leave for, so the form can say "you punched in at 9:02 on Thu 10 Dec". Self only:
 * there is no user id to pass, so nobody can read another person's punches through it.
 */
leaveRouter.get("/me/punch-overlap", requireAuth, async (req, res) => {
  await assertLeaveOn();
  const q = z.object({ start: isoDate, end: isoDate, startHalf: halfEnum.optional(), endHalf: halfEnum.optional() }).passthrough().parse(req.query);
  if (q.end < q.start) throw new AppError(422, "`end` must be on or after `start`.");
  if (spanDays(q.start, q.end) > 366) throw new AppError(422, "Ask for at most 366 days at a time.");
  const startHalf = q.startHalf ?? "FULL";
  const endHalf = q.start === q.end ? startHalf : (q.endHalf ?? "FULL");
  res.json(await getLeavePunchOverlap(req.user!.id, { startDate: q.start, endDate: q.end, startHalf, endHalf }));
});

leaveRouter.get("/me/requests/:id", requireAuth, async (req, res) => {
  await assertLeaveOn();
  res.json(await getMyRequest(req.user!.id, String(req.params.id)));
});

leaveRouter.post("/me/requests", requireAuth, preserveTenantContext(upload.single("document")), async (req, res) => {
  await assertLeaveOn();
  const body = applyLeaveBody.parse(req.body);
  const file = req.file;
  const attachment = file
    ? await processUpload(file, { userName: req.user!.name ?? req.user!.email, entityType: "leave", entityId: req.user!.id })
    : null;
  let result: Awaited<ReturnType<typeof applyLeave>>;
  try {
    result = await applyLeave({
      userId: req.user!.id,
      ...body,
      attachment: attachment ? { url: attachment.url, fileName: attachment.fileName, mimeType: attachment.mimeType, sizeBytes: attachment.sizeBytes } : null,
      source: "WEB",
      actorId: req.user!.id
    });
  } catch (error) {
    // The document was stored before apply validated the request; nothing points at it now.
    if (attachment) await deleteStoredLeaveUpload(attachment.storageKey);
    throw error;
  }
  res.status(201).json(result);
});

/** The requester cancels their own (a SUPER_ADMIN may cancel anyone's, including started leave). */
leaveRouter.post("/me/requests/:id/cancel", requireAuth, async (req, res) => {
  await assertLeaveOn();
  const comment = typeof req.body?.comment === "string" ? req.body.comment : null;
  res.json(await cancelLeave({ actor: actorOf(req), requestId: String(req.params.id), comment }));
});

/** Gated like its siblings: holidays and leave are Attendance & Leave data (either part on + plan). */
leaveRouter.get("/me/expected-hours", requireAuth, async (req, res) => {
  if (!(await attendanceOrLeaveOn())) {
    throw new AppError(403, "Attendance & Leave is off for this workspace, so there are no holidays or leave to count.");
  }
  const { from, to } = rangeQuery(req.query, 366);
  const result = (await expectedHoursFor([req.user!.id], from, to)).get(req.user!.id);
  if (!result) throw new AppError(404, "User not found");
  res.json({ from, to, ...result });
});

/* ----------------------------- comp-off (7.0.0) ----------------------------- */

leaveRouter.get("/me/comp-off/eligibility", requireAuth, async (req, res) => {
  await assertCompOffOn();
  const { date } = z.object({ date: isoDate }).passthrough().parse(req.query);
  res.json(await compOffEligibility(req.user!.id, date));
});

leaveRouter.get("/me/comp-off", requireAuth, async (req, res) => {
  res.json({ items: await listMyCompOff(req.user!.id) });
});

leaveRouter.post("/me/comp-off", requireAuth, validate(z.object({ body: compOffRequestBody })), async (req, res) => {
  const body = compOffRequestBody.parse(req.body);
  res.status(201).json(await requestCompOff({ userId: req.user!.id, workDate: body.workDate, reason: body.reason ?? null }));
});

leaveRouter.post("/me/comp-off/:id/cancel", requireAuth, async (req, res) => {
  res.json(await cancelCompOff(req.user!.id, String(req.params.id)));
});

leaveRouter.get("/comp-off/inbox", requireAuth, async (req, res) => {
  res.json(await listCompOffInbox(actorOf(req)));
});

leaveRouter.post("/comp-off/inbox/:id/decision", requireAuth, validate(z.object({ body: compOffDecisionBody })), async (req, res) => {
  const body = compOffDecisionBody.parse(req.body);
  res.json(await decideCompOff({ actor: actorOf(req), requestId: String(req.params.id), decision: body.decision, note: body.note ?? null }));
});

/* ----------------------------- approver ----------------------------- */

leaveRouter.get("/inbox", requireAuth, async (req, res) => {
  await assertLeaveOn();
  const q = z
    .object({
      scope: z.enum(["mine", "all"]).optional(),
      status: z.union([STATUS, z.literal("ALL")]).optional(),
      page: z.string().regex(/^\d{1,4}$/).optional(),
      pageSize: z.string().regex(/^\d{1,3}$/).optional()
    })
    .passthrough()
    .parse(req.query);
  const inbox = await listInbox(actorOf(req), {
    scope: q.scope,
    status: q.status,
    page: q.page ? Number(q.page) : undefined,
    pageSize: q.pageSize ? Number(q.pageSize) : undefined
  });
  // 7.0.0: comp-off requests waiting on me, for the nav badge (only when comp-off is on).
  const pendingView = (q.status ?? "PENDING") === "PENDING" && (q.scope ?? "mine") === "mine";
  const compOffPending = pendingView && (await isCompOffOn()) ? (await listCompOffInbox(actorOf(req))).total : undefined;
  // 7.x coverage warning on each pending request (advisory): names only of people in MY Team scope.
  const pending = inbox.items.filter((r) => r.status === "PENDING" && r.user);
  const coverage = pending.length
    ? await coverageForRequests(
        pending.map((r) => ({ id: r.id, userId: r.user!.id, startDate: r.startDate, endDate: r.endDate, startHalf: r.startHalf, endHalf: r.endHalf })),
        actorOf(req)
      )
    : null;
  const items = coverage ? inbox.items.map((r) => (coverage.has(r.id) ? { ...r, coverage: coverage.get(r.id) } : r)) : inbox.items;
  const body = { ...inbox, items };
  res.json(compOffPending === undefined ? body : { ...body, compOffPending });
});

/** One request I could decide, by id (404 otherwise): what a confirm dialog shows before a decision. */
leaveRouter.get("/inbox/:id", requireAuth, async (req, res) => {
  await assertLeaveOn();
  const id = z.string().uuid().safeParse(req.params.id);
  if (!id.success) throw new AppError(404, "Leave request not found");
  res.json(await getInboxRequest(actorOf(req), id.data));
});

leaveRouter.post("/inbox/bulk-decision", requireAuth, validate(z.object({ body: bulkDecisionBody })), async (req, res) => {
  await assertLeaveOn();
  const body = bulkDecisionBody.parse(req.body);
  const results = await decideMany(actorOf(req), body.ids, body.decision, body.note);
  res.status(207).json({ results });
});

/** SUPER_ADMIN only: cancel someone's APPROVED leave with a reason (5–500 chars). Balance restored by cancelLeave. */
leaveRouter.post("/requests/:id/admin-cancel", requireAuth, async (req, res) => {
  await assertLeaveOn();
  res.json(await adminCancelLeave(actorOf(req), String(req.params.id), req.body?.reason));
});

leaveRouter.post("/inbox/:id/decision", requireAuth, validate(z.object({ body: decisionBody })), async (req, res) => {
  await assertLeaveOn();
  const body = decisionBody.parse(req.body);
  res.json(await decideLeave({ actor: actorOf(req), requestId: String(req.params.id), decision: body.decision, note: body.note }));
});

/** 7.x coverage warning on the Team calendar: the days a group in my scope is over the threshold. Counts only. */
leaveRouter.get("/team/coverage", requireAuth, async (req, res) => {
  await assertLeaveOn();
  const { from, to } = rangeQuery(req.query, 93);
  res.json(await teamCalendarCoverage(actorOf(req), from, to));
});

leaveRouter.get("/team", requireAuth, async (req, res) => {
  await assertLeaveOn();
  const { from, to } = rangeQuery(req.query, 93);
  const managerId = typeof req.query.managerId === "string" && req.query.managerId ? req.query.managerId.slice(0, 64) : null;
  res.json(await listTeamLeave(actorOf(req), from, to, managerId));
});

/* ----------------------------- leave liability and lapse forecast (7.x) ----------------------------- */
// Read-only. `{ enabled: false }` while leave or the report is off. Nothing here writes the ledger.

/** The caller's OWN "by the year end: X carry forward, Y lapse" per type. Never anyone else's. */
leaveRouter.get("/me/lapse-forecast", requireAuth, async (req, res) => {
  res.json(await getMyLapseForecast(req.user!.id));
});

/** Managers: their direct reports; admins: everyone. Team filters narrow it; pooled figures respect minGroupSize. */
leaveRouter.get("/liability", requireAuth, async (req, res) => {
  const asOf = parseAsOf(req.query.asOf);
  res.json(await getLiabilityReport(actorOf(req), parseTeamFilters(req.query as Record<string, unknown>), { asOf }));
});

/** ADMIN and SUPER_ADMIN: the per-person report as CSV (formula-injection safe), audited with its filters. */
leaveRouter.get("/liability/export", requireAuth, async (req, res) => {
  assertLiabilityExportRole(req.user!);
  const asOf = parseAsOf(req.query.asOf);
  const filters = parseTeamFilters(req.query as Record<string, unknown>);
  const report = await getLiabilityReport(actorOf(req), filters, { asOf });
  if (!report.enabled) throw new AppError(409, "The leave liability report is switched off.", { code: "LEAVE_LIABILITY_OFF" });
  await audit(req.user!.id, "leave.liability_exported", "LeaveLiabilityReport", asOf ?? "today", {
    asOf: asOf ?? null,
    people: report.people.length,
    filters,
    payrollMonthLocked: report.payrollMonthLocked
  });
  sendCsv(res, `leave-liability-${asOf ?? "today"}.csv`, liabilityCsv(report));
});

/** One person's forecast with the month-by-month table: themselves, a direct report, or (admins) anyone. */
leaveRouter.get("/liability/people/:userId", requireAuth, async (req, res) => {
  const asOf = parseAsOf(req.query.asOf);
  res.json(await getPersonForecast(actorOf(req), String(req.params.userId), { asOf }));
});

/* ----------------------------- admin (the settings tab: SUPER_ADMIN, or HR_ADMIN with hr:config) ----------------------------- */

const admin = Router();
admin.use(requireAuth, requireAttendanceSettings);
leaveRouter.use("/admin", admin);

/** Reads need no entitlement (the settings tab renders its locked state); writes need the plan. */
async function assertLeaveEntitled(): Promise<void> {
  if (!(await getAttendanceEntitlements()).leaveManagementEnabled) {
    throw new AppError(403, "Leave management is not included in this plan. Upgrade to Enterprise to use it.");
  }
}

admin.get("/settings", async (_req, res) => {
  const [settings, entitlements, locked] = await Promise.all([getAttendanceSettings(), getAttendanceEntitlements(), leaveYearLocked()]);
  res.json({
    settings: publicLeaveSettings(settings),
    entitled: entitlements.leaveManagementEnabled,
    effective: settings.leaveEnabled && entitlements.leaveManagementEnabled,
    // The settings UI disables the start-month picker and says why (the PUT refuses with the same text).
    leaveYearLocked: locked,
    leaveYearLockedMessage: locked ? LEAVE_YEAR_LOCKED_MESSAGE : null
  });
});

admin.put("/settings", validate(z.object({ body: leaveSettingsBody })), async (req, res) => {
  await assertLeaveEntitled();
  res.json(await saveLeaveSettings(req.user!.id, await leaveSettingsFor(req.user!, leaveSettingsBody.parse(req.body))));
});


admin.get("/comp-off", async (_req, res) => {
  const [settings, entitlements] = await Promise.all([getAttendanceSettings(), getAttendanceEntitlements()]);
  res.json({ settings: publicCompOffSettings(settings), entitled: entitlements.leaveManagementEnabled });
});

admin.put("/comp-off", validate(z.object({ body: compOffSettingsBody })), async (req, res) => {
  await assertLeaveEntitled();
  const body = compOffSettingsBody.parse(req.body);
  const current = publicCompOffSettings(await getAttendanceSettings());
  const next = { ...current, ...body };
  if (next.compOffHalfDayHours > next.compOffFullDayHours) throw new AppError(422, "The half-day threshold can't be more than the full-day one.");
  if (next.compOffEnabled) {
    const type = await prisma.leaveType.findUnique({ where: { code: next.compOffLeaveTypeCode }, select: { enabled: true } });
    if (!type?.enabled) {
      throw new AppError(409, `Enable the ${next.compOffLeaveTypeCode} leave type first: comp-off credits it, and people spend it by applying for that type.`, { code: "COMPOFF_TYPE_DISABLED" });
    }
  }
  const updated = await prisma.globalAttendanceSettings.upsert({
    where: { id: "global" },
    update: { ...body, updatedById: req.user!.id },
    create: { id: "global", ...body, updatedById: req.user!.id }
  });
  await audit(req.user!.id, "leave.compoff_settings_updated", "GlobalAttendanceSettings", "global", { changed: changedSettings(body, current) });
  res.json(publicCompOffSettings(updated));
});

admin.get("/types", async (_req, res) => {
  res.json({ items: await listLeaveTypes(true) });
});

function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === "P2002";
}

/** A leave type's fields for comparing: an empty list means the same as none (everyone, or no purposes). */
const typeForDiff = (type: object) => Object.fromEntries(Object.entries(type).map(([key, value]) => [key, Array.isArray(value) && value.length === 0 ? null : value]));

/** What an HR Admin may still change on a type that needs no approval; switching it off and switching approval on are theirs too. */
const OPEN_WITHOUT_APPROVAL = new Set(["name", "colour", "sortOrder", "enabled"]);

/**
 * A type without approval lets people, the HR Admin included, approve their own leave, so only a super admin makes one: a new type of an HR
 * Admin's needs approval, and theirs is never to switch approval off nor a type without it on. While a type needs no approval, what it gives
 * (its days, accrual, pay, who can take it...) is a super admin's too. An unchanged value is left out of the write.
 */
function leaveTypeFor<T extends { requiresApproval?: boolean; enabled?: boolean }>(actor: { id: string; role: string }, body: T, existing: Parameters<typeof publicLeaveType>[0] | null): T {
  if (actor.role === "SUPER_ADMIN" || (body.requiresApproval ?? existing?.requiresApproval)) return body;
  if (existing === null || existing.requiresApproval) throw superAdminOnly(["requiresApproval"]);
  if (body.enabled === true && !existing.enabled) throw superAdminOnly(["enabled"]);
  const reserved = changedSettings(typeForDiff(body), typeForDiff(publicLeaveType(existing))).filter((field) => !OPEN_WITHOUT_APPROVAL.has(field));
  if (reserved.length > 0) throw superAdminOnly(reserved, "Only a super admin can change this while the leave type needs no approval. Switch approval on first.");
  return Object.fromEntries(Object.entries(body).filter(([field]) => OPEN_WITHOUT_APPROVAL.has(field))) as T;
}

admin.post("/types", validate(z.object({ body: leaveTypeBody })), async (req, res) => {
  await assertLeaveEntitled();
  const body = leaveTypeFor(req.user!, leaveTypeBody.parse(req.body), null);
  await assertTypeHrRuleAllowed(body);
  await assertKnownScopeSites(body.scopeSiteIds);
  try {
    const created = await prisma.leaveType.create({ data: leaveTypeColumns(body) });
    await audit(req.user!.id, "leave.type_created", "LeaveType", created.id, { fields: Object.keys(body) });
    res.status(201).json(publicLeaveType(created));
  } catch (error) {
    if (isUniqueViolation(error)) throw new AppError(409, "A leave type with that code already exists.");
    throw error;
  }
});

/** No DELETE: a type with history is disabled instead (LeaveType rows are Restrict-referenced). */
admin.put("/types/:id", validate(z.object({ body: leaveTypeBody.partial() })), async (req, res) => {
  await assertLeaveEntitled();
  const id = String(req.params.id);
  const existing = await prisma.leaveType.findUnique({ where: { id } });
  if (!existing) throw new AppError(404, "Leave type not found");
  const body = leaveTypeFor(req.user!, leaveTypeBody.partial().parse(req.body), existing);
  await assertTypeHrRuleAllowed(body);
  await assertKnownScopeSites(body.scopeSiteIds);
  try {
    const updated = await prisma.leaveType.update({ where: { id }, data: leaveTypeColumns(body) });
    await audit(req.user!.id, "leave.type_updated", "LeaveType", id, { fields: changedSettings(typeForDiff(body), typeForDiff(publicLeaveType(existing))) });
    res.json(publicLeaveType(updated));
  } catch (error) {
    if (isUniqueViolation(error)) throw new AppError(409, "A leave type with that code already exists.");
    throw error;
  }
});

admin.post("/adjustments", validate(z.object({ body: adjustmentBody })), async (req, res) => {
  await assertLeaveEntitled();
  res.status(201).json(await adjustBalance(req.user!, adjustmentBody.parse(req.body)));
});

// Not on the settings tab: somebody's balances and ledger, and the accrual run, stay a super admin's.
admin.get("/balances/:userId", requireSuperAdmin, async (req, res) => {
  await assertLeaveOn();
  const { year } = yearQuery.parse(req.query);
  const userId = String(req.params.userId);
  const balances = await getBalances(userId, { year: year ? Number(year) : undefined });
  res.json({ ...balances, ledger: await getLedger(userId, balances.leaveYear) });
});

/** Posts what is due now (idempotent — the same keys the nightly run uses). Sends nothing. */
admin.post("/accrual/run", requireSuperAdmin, async (req, res) => {
  await assertLeaveOn();
  const result = { ...(await runLeaveAccrual()), compOffExpired: await expireCompOffCredits() };
  await audit(req.user!.id, "leave.accrual_run", "LeaveBalanceLedger", undefined, result);
  res.json(result);
});

/* ----------------------------- approval delegation (7.0.0) ----------------------------- */

leaveRouter.get("/delegations", requireAuth, async (req, res) => {
  await assertLeaveOn();
  const scope = req.query.scope === "all" ? "all" : "mine";
  res.json({ items: await listDelegations(actorOf(req), scope) });
});

leaveRouter.get("/delegations/candidates", requireAuth, async (req, res) => {
  await assertLeaveOn();
  const q = typeof req.query.q === "string" ? req.query.q.trim() : undefined;
  res.json({ items: await delegateCandidates(req.user!.id, q || undefined) });
});

leaveRouter.post("/delegations", requireAuth, validate(z.object({ body: delegationBody })), async (req, res) => {
  await assertLeaveOn();
  res.status(201).json(await createDelegation(actorOf(req), delegationBody.parse(req.body)));
});

leaveRouter.post("/delegations/:id/revoke", requireAuth, async (req, res) => {
  await assertLeaveOn();
  res.json(await revokeDelegation(actorOf(req), String(req.params.id)));
});

/* ----------------------------- payroll export (7.0.0, payroll-ready 7.x) ----------------------------- */

const PAYROLL_FORMATS = new Set(["json", "csv", "summary"]);

/** The month (validated by the service), the format and the Department / Manager / Location filters. */
function payrollQuery(req: { query: Record<string, unknown> }) {
  const month = typeof req.query.month === "string" ? req.query.month : "";
  const raw = typeof req.query.format === "string" ? req.query.format : "json";
  if (!PAYROLL_FORMATS.has(raw)) throw new AppError(422, "format must be json, csv or summary.");
  return { month, format: raw as "json" | "csv" | "summary", filters: parseTeamFilters(req.query) };
}

function sendCsv(res: { setHeader: (k: string, v: string) => void; send: (b: string) => void }, filename: string, body: string) {
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.send(body);
}

/**
 * Every /payroll* route (HRMS plan 7 D2): with the payroll module off, ADMIN and SUPER_ADMIN as before; with it on, the
 * hr:payroll key (assertPayrollAccess), the month computed with leavers and the HR columns (payrollComputeOptions), and
 * the direct lock and unlock refused (409): a lock needs a second person and a re-open is a request, in People > Payroll.
 * The mode is read once per request, before anything else.
 *
 * ADMIN and SUPER_ADMIN: the monthly per-person report. JSON (the preview, with the lock state),
 * `format=csv` (the original 7.0.0 columns, unchanged for anyone parsing them) or `format=summary`
 * (the payroll-ready summary with totals and Notes). A LOCKED month answers from its snapshot.
 * Every export is audited with its filters.
 */
leaveRouter.get("/payroll", requireAuth, async (req, res) => {
  const mode = await payrollModeOf();
  assertPayrollAccess(req.user!, mode);
  const { month, format, filters } = payrollQuery(req);
  const out = await payrollExport(month, { filters, ...payrollComputeOptions(mode) });
  await audit(req.user!.id, "attendance.payroll_exported", "PayrollReport", month, {
    month,
    rows: out.report.rows.length,
    format,
    filters,
    locked: Boolean(out.lock),
    ...(out.lock ? { version: out.lock.version, contentHash: out.lock.contentHash } : {})
  });
  if (format === "csv") return sendCsv(res, `payroll-${month}.csv`, payrollCsv(out.report));
  if (format === "summary") return sendCsv(res, `payroll-summary-${month}.csv`, out.summaryCsv);
  const leftOut = out.lock ? [] : await payrollLeftOut(month, payrollComputeOptions(mode));
  res.json({ ...out.report, lock: await getLockState(month), lockedSnapshot: out.lock, leftOut });
});

/** ADMIN and SUPER_ADMIN: the daily attendance register (muster roll) as CSV, one column per day. */
leaveRouter.get("/payroll/register", requireAuth, async (req, res) => {
  const mode = await payrollModeOf();
  assertPayrollAccess(req.user!, mode);
  const { month, filters } = payrollQuery(req);
  const out = await payrollExport(month, { filters, ...payrollComputeOptions(mode) });
  await audit(req.user!.id, "attendance.payroll_register_exported", "PayrollReport", month, {
    month,
    rows: out.register.rows.length,
    format: "csv",
    filters,
    locked: Boolean(out.lock),
    ...(out.lock ? { version: out.lock.version, contentHash: out.lock.contentHash } : {})
  });
  sendCsv(res, `attendance-register-${month}.csv`, out.registerCsv);
});

/** The lock state of a month (who, when, the snapshot hash and the version history). */
leaveRouter.get("/payroll/lock", requireAuth, async (req, res) => {
  assertPayrollAccess(req.user!, await payrollModeOf());
  const month = typeof req.query.month === "string" ? req.query.month : "";
  res.json(await getLockState(month));
});

const payrollLockBody = z.object({ month: z.string().regex(MONTH_PATTERN, "Use YYYY-MM"), force: z.boolean().optional() }).strict();
const payrollUnlockBody = z.object({ month: z.string().regex(MONTH_PATTERN, "Use YYYY-MM"), reason: z.string().max(2000) }).strict();

/** Lock a reviewed month. 409 PAYROLL_PENDING_ITEMS lists what is waiting unless `force` ("lock anyway"). */
leaveRouter.post("/payroll/lock", requireAuth, validate(z.object({ body: payrollLockBody })), async (req, res) => {
  const mode = await payrollModeOf();
  assertPayrollAccess(req.user!, mode);
  assertLegacyLockAllowed(mode);
  const body = payrollLockBody.parse(req.body);
  await assertTwoPersonLockKept("lock", body.month);
  res.json(await lockMonth(actorOf(req), body.month, { force: body.force, ...payrollComputeOptions(mode) }));
});

/** Unlock a month: a reason (5-500 characters) is required and audited; the old snapshot is kept. */
leaveRouter.post("/payroll/unlock", requireAuth, validate(z.object({ body: payrollUnlockBody })), async (req, res) => {
  const mode = await payrollModeOf();
  assertPayrollAccess(req.user!, mode);
  assertLegacyUnlockAllowed(mode);
  const body = payrollUnlockBody.parse(req.body);
  await assertTwoPersonLockKept("unlock", body.month);
  res.json(await unlockMonth(actorOf(req), body.month, body.reason));
});

/**
 * WHAT: admin-only user management — create/update/deactivate, role assignment, manager-chain
 * assignment, password reset, and (re)sending the welcome email.
 * WHY: user creation is the one place seat-limit enforcement (`plan-limits.service.ts`) has to
 * run synchronously before the row is inserted — an org at its plan tier's seat cap can't
 * create another ACTIVE user, checked fresh on every call so a platform admin lowering the
 * limit takes effect on the very next attempt.
 * WHO calls this: `apps/web/src/pages/AdminPages.tsx` (UsersPage).
 */
import { Router } from "express";
import { adminCelebrationFields, joinDateSchema } from "../services/celebrations.service.js";
import { checkUserCsvRow, duplicateInFile, mapUserCsvRecord, profileData, userCsvCells, userCsvHeader, type UserCsvRow } from "../services/user-csv.service.js";
import { todayKeyFor } from "../services/attendance-day-status.js";
import { serverTimezone } from "../config/env.js";
import { z } from "zod";
import { accountTypes, permissions, resolveHeldRoles, roles, type AccountType, type RoleName } from "@timesheet/shared";
import type { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { awaitsFirstPassword, voidOutstandingResetTokens } from "../services/reset-token.service.js";
import { issueSetPasswordLink } from "../services/set-password-link.service.js";
import { requireAuth, requirePermission } from "../middleware/auth.js";
import { AppError, messageFor } from "../middleware/error.js";
import { validate } from "../middleware/validate.js";
import { audit } from "../services/audit.service.js";
import { accountTypeChange, accountTypeImpact, assertEmployedFrom, assertMaySetAccountType, auditAccountTypeChange, newAccountType } from "../services/account-type.service.js";
import { dispatchTransactional } from "../services/notify.service.js";
import { templates } from "../services/mail-templates.js";
import { csvCell, CSV_EOL, UTF8_BOM } from "../utils/csv.js";
import { findCoveredUnenrolledUserIds, notifyEnrollmentRequired } from "../services/face.service.js";
import { getOnlineSeenByUser } from "../services/maintenance.service.js";
import { assertSeatAvailable, syncSeatsAfterChange, takesASeat } from "../services/seats.service.js";
import { assertValidManager, loadReportingRows, managerRefusal } from "../services/reporting-line.service.js";
import { generateTempPassword, hashPassword } from "../utils/security.js";
import { queryText } from "../utils/query-text.js";
import { forEachInOrder } from "../utils/in-order.js";
import { assertPasswordPolicy, passwordPolicyProblem } from "../utils/password-policy.js";
import { forgetWorkspaceMembership, rememberWorkspaceMembership, tenantBaseUrl } from "../services/workspace-directory.service.js";
import { requireTenantContext } from "../config/tenant-context.js";
import { withoutUserSecrets } from "../utils/user-secrets.js";
import { isHrmsModuleOn } from "../services/hrms-settings.service.js";
import { hrSubjectTransaction, lockProfileSubject } from "../services/hr-profile/profile.service.js";
import { guardWorkEmailChange } from "../services/hr-profile/email-swap.js";
import { syncHrChecklistSubjectSafely } from "../services/hr-checklists/checklist-sync.js";
import { deactivateUserTx, revokeUserAccess, type UserAccessCause } from "../services/user-access.service.js";
import { assertNotReactivatingErased } from "../services/hr-erased.js";
import { ACTOR_TX, gainsPower, lockActor, noteSignIn, orBusy, type Actor, type By } from "../services/sign-in-people.js";
import { signInResetBy } from "../services/sign-in-reset.js";
import { endPrivateAfterReset, tellPrivateEnded } from "../services/buddy/private/end.js";
import { tellSignInChangedFor } from "../services/sign-in-changes.js";
import { listDeviceKeys, removeDeviceKey } from "../services/device-keys/keys.js";
import {
  ANY_ROLE,
  checkedProfileFields,
  createUser,
  employeeCodeClash,
  replaceHeldRoles,
  sendInviteEmail,
  sendWelcomeEmail,
  type CreateUserInput
} from "../services/user-create.service.js";
import {
  actOnRefusal,
  assertMayActOn,
  assertMayGrant,
  assertNotLastSuperAdmin,
  assertMayDropOwnRoles,
  assertNotSelfLockout,
  AUTHORITY_TARGET_SELECT,
  grantRefusal,
  isHrDataRole,
  loadAuthorityTarget,
  resolveGrantContext,
  selfGrantedRoles,
  selfRemovedRoles,
  toAuthorityTarget,
  type AuthorityTarget,
  type GrantContext
} from "../services/user-authority.service.js";

const USER_BUSY = "Someone else is changing this person right now. Try again.";

export const userRouter = Router();
userRouter.use(requireAuth, requirePermission(permissions.USERS_MANAGE));

/** A real ceiling rather than a page size: past this the answer is a filtered export, not a bigger
 *  file. The response says whether it truncated, in a header a script can read. */
const USER_EXPORT_ROW_CAP = 10_000;

/** As long as a join-request approval's set-password link (join-request.service.ts#SET_PASSWORD_TTL_MS). */
const HR_GRANT_LINK_TTL_MS = 72 * 60 * 60 * 1000;

/**
 * Separation of duties for an existing account that has just been NEWLY granted HR, HR_ADMIN or RECRUITER: its
 * current password may be known to whoever set or reset it (an admin, the granting super admin), who
 * could then sign in and read HR data as the holder. So every session ends, and the holder is mailed a
 * single-use link to choose a password nobody in the granting chain knows (`mustChangePassword` is set
 * in the same write as the role). Run only after the role write has committed.
 *
 * Never throws: the grant has already committed (and with it a random password nobody knows), so a
 * failure here must not turn the PATCH into a 500 the super admin reads as "nothing happened". The
 * answer says whether the link went out, so the UI can tell them to point the person at Forgot password.
 */
async function rekeyNewHrHolder(actorId: string, user: { id: string; name: string; email: string }): Promise<{ linkSent: boolean }> {
  let sessionsEnded = false;
  let linkSent = false;
  try {
    await endSessionsOf(user.id);
    sessionsEnded = true;
    const resetUrl = await issueSetPasswordLink(user, HR_GRANT_LINK_TTL_MS);
    const result = await dispatchTransactional({
      to: user.email,
      templateKey: "reset",
      vars: { resetUrl, appUrl: tenantBaseUrl() },
      fallback: { subject: "Choose a new password for your HR access", html: templates.reset(resetUrl) },
      // The body carries a live single-use link — see mail.service.ts#SendArgs.sensitive (which also
      // keeps it out of the super-admin audit BCC).
      sensitive: true
    });
    linkSent = result.ok;
    if (!result.ok) console.warn(`[user.hr_grant] set-password link NOT sent to ${user.email}: ${result.errorMessage}`);
  } catch (err) {
    console.error(`[user.hr_grant] re-key of ${user.id} failed after the grant committed: ${(err as Error)?.message ?? err}`);
  }
  await audit(actorId, "hr.grant_rekeyed", "User", user.id, { sessionsEnded, linkSent });
  return { linkSent };
}

/** PATCH's `rekey` field: present only on a new HR grant, where `linkSent: false` tells the super
 *  admin the person must use Forgot password. Empty otherwise, so the response shape is unchanged. */
async function rekeyIfNewHrHolder(
  grantsHrRole: boolean,
  actorId: string,
  user: { id: string; name: string; email: string }
): Promise<{ rekey?: { linkSent: boolean } }> {
  return grantsHrRole ? { rekey: await rekeyNewHrHolder(actorId, user) } : {};
}

/**
 * The links that are out went to the old address, or could be used by somebody else after the new password: they end with the change. Says whether one of them was for a first
 * password, so that the person needs a new one. A new HR holder gets one anyway (rekeyNewHrHolder).
 */
async function voidEarlierLinks(tx: Prisma.TransactionClient, userId: string, { resets, grantsHrRole }: { resets: boolean; grantsHrRole: boolean }): Promise<boolean> {
  if (!resets) return false;
  const owed = !grantsHrRole && (await awaitsFirstPassword(tx, userId));
  await voidOutstandingResetTokens(userId, tx);
  return owed;
}

/**
 * PATCH's `newLink` field, only when the change of address voided the link that somebody was to choose their first password with. A new one goes to the new address, by the mail that
 * new people get. `sent: false` tells the admin to point them at Forgot password.
 */
async function linkToNewAddress(owed: boolean, actorId: string, user: { id: string; name: string; email: string; status: string }): Promise<{ newLink?: { sent: boolean } }> {
  if (!owed || user.status !== "ACTIVE") return {};
  // Never throws: the change is saved.
  const { ok, status } = await sendInviteEmail(user);
  await audit(actorId, ok ? "user.welcome_resent" : "user.welcome_failed", "User", user.id, { template: "user.invite", status });
  return { newLink: { sent: ok } };
}

/**
 * Runs `write` while holding the target's User row lock, after re-reading the roles it holds and
 * re-running the act-on rule against them. The route's guard judged a row read earlier; a super
 * admin's concurrent PATCH may have granted HR or SUPER_ADMIN since (re-keying the account), and a
 * write landing after that would act on an account this actor may no longer touch — a password
 * reset would hand an ADMIN a password to a fresh HR account. So it is refused (409), not re-judged.
 * The actor is asked again as well (lockActor), and `by` is who was behind the change.
 * Keep `write` to database work on `tx`: hash before calling, so the lock is held briefly.
 */
async function writeUnderActOnLock<T>(
  actor: Actor & Parameters<typeof actOnRefusal>[0],
  targetId: string,
  write: (tx: Prisma.TransactionClient, by: () => Promise<By>) => Promise<T>
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    const by = await lockActor(tx, actor, [targetId]);
    const locked = await tx.user.findUnique({ where: { id: targetId }, select: AUTHORITY_TARGET_SELECT });
    if (!locked) throw new AppError(404, "User not found");
    const refusal = actOnRefusal(actor, toAuthorityTarget(locked));
    if (refusal) throw new AppError(409, `This person's roles changed while you were working. ${refusal}`);
    return write(tx, by);
  }, ACTOR_TX).catch(orBusy(USER_BUSY));
}

/** Same members, any order. */
const sameRoleSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((role) => b.includes(role));

userRouter.get("/roles", async (_req, res) => {
  const roles = await prisma.role.findMany({ orderBy: { name: "asc" } });
  res.json(roles);
});

userRouter.get("/", async (req, res) => {
  const search = queryText(req.query.search);
  const [users, onlineSeen] = await Promise.all([
    prisma.user.findMany({
      where: {
        deletedAt: null,
        OR: search ? [{ name: { contains: search } }, { email: { contains: search } }] : undefined
      },
      include: {
        role: true,
        projectAssignments: { include: { project: true } },
        manager: { select: { id: true, name: true, email: true } }
      },
      orderBy: { name: "asc" },
      // This route feeds PICKERS — assignee, manager, approver dropdowns. It was capped at 50,
      // which meant that in any org with more than fifty people those dropdowns silently omitted
      // most of them, ordered by signup date, with nothing on screen to say so. A picker that
      // cannot offer the person you need is worse than a slow one.
      //
      // The management table no longer uses this route at all (see GET /users/paged), so the cap
      // only ever has to cover "everyone who could appear in a dropdown". 2000 is a real ceiling
      // rather than an arbitrary page size; an org past it needs a searchable picker, which is a
      // different design and not something to fake with a bigger number.
      take: 2000
    }),
    // Live presence, same 15-min lastSeenAt definition as the Maintenance panel — one sessions
    // query for the whole page, not one per row.
    getOnlineSeenByUser()
  ]);
  res.json(
    users.map(withoutUserSecrets).map((user) => ({
      ...user,
      online: onlineSeen.has(user.id),
      lastSeenAt: onlineSeen.get(user.id) ?? null
    }))
  );
});


/**
 * GET /users/export.csv — the people table, as a file.
 *
 * IT TAKES THE SAME QUERY THE TABLE DOES, through the same `whereFromQuery`. "Download the current
 * list" has to mean the list actually on screen: an export that quietly ignored the filters would
 * hand somebody a different answer to the question they thought they were asking, and they would
 * not find out until they acted on it.
 *
 * `online` is applied here rather than in SQL for the same reason the paged route does it — it is
 * derived from live sessions, not a column.
 */
userRouter.get("/export.csv", async (req, res) => {
  const q = req.query as Record<string, unknown>;
  const where = whereFromQuery(q);

  // The birth year is private: only a super admin's file carries it (the tenant client omits the
  // column unless a query asks for it — adminCelebrationFields follows the same rule).
  const isSuperAdmin = req.user!.role === "SUPER_ADMIN";
  const [rows, onlineSeen] = await Promise.all([
    prisma.user.findMany({
      where,
      include: {
        role: true,
        manager: { select: { name: true, email: true } },
        site: { select: { name: true } },
        userRoles: { select: { role: { select: { name: true } } } }
      },
      // 7.6: gender is omitted by default too (config/prisma.ts); this file is for USERS_MANAGE holders.
      omit: { gender: false, ...(isSuperAdmin ? { dateOfBirth: false } : {}) },
      orderBy: { name: "asc" },
      take: USER_EXPORT_ROW_CAP
    }),
    getOnlineSeenByUser()
  ]);

  let people = rows;
  if (q.online === "online") people = people.filter((u) => onlineSeen.has(u.id));
  if (q.online === "offline") people = people.filter((u) => !onlineSeen.has(u.id));

  // The headers are the ones the import reads back (services/user-csv.service.ts), so a downloaded
  // file can be edited and uploaded again.
  const lines = [userCsvHeader(isSuperAdmin).map(csvCell).join(",")];
  for (const u of people) {
    const held = resolveHeldRoles(u.role.name as RoleName, u.userRoles.map((ur) => ur.role.name as RoleName))
      .filter((r) => r !== u.role.name)
      .join(" / ");
    const cells = userCsvCells(
      {
        name: u.name,
        email: u.email,
        role: u.role.name,
        alsoGrants: held,
        status: u.status,
        accountType: u.accountType,
        designation: u.designation,
        department: u.department,
        managerName: u.manager?.name ?? null,
        managerEmail: u.manager?.email ?? null,
        employeeCode: u.employeeCode,
        phoneNumber: u.phoneNumber,
        employmentType: u.employmentType,
        siteName: u.site?.name ?? null,
        joinDate: u.joinDate,
        workMode: u.workMode,
        probationEndDate: u.probationEndDate,
        lastWorkingDate: u.lastWorkingDate,
        gender: (u as { gender?: string | null }).gender ?? null,
        dateOfBirth: (u as { dateOfBirth?: Date | null }).dateOfBirth ?? null,
        githubUsername: u.githubUsername,
        faceVerificationRequired: u.faceVerificationRequired,
        online: onlineSeen.has(u.id),
        firstLoginAt: u.firstLoginAt,
        lastLoginAt: u.lastLoginAt
      },
      isSuperAdmin
    );
    lines.push(cells.map(csvCell).join(","));
  }

  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="users-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.setHeader("X-Export-Rows-Included", String(people.length));
  res.setHeader("X-Export-Truncated", rows.length >= USER_EXPORT_ROW_CAP ? "true" : "false");
  res.setHeader("Access-Control-Expose-Headers", "X-Export-Rows-Included, X-Export-Truncated, Content-Disposition");
  await audit(req.user!.id, "user.exported", "User", req.user!.id, { rows: people.length, dateOfBirth: isSuperAdmin });
  res.send(UTF8_BOM + lines.join(CSV_EOL) + CSV_EOL);
});

/**
 * GET /users/paged — the user-management table: filters, search, sort, pagination and the facet
 * values the filter dropdowns need.
 *
 * WHY A SECOND ENDPOINT RATHER THAN CHANGING `GET /users`: six callers use the flat array from
 * that route to populate assignee and manager pickers. Wrapping it in a pagination envelope would
 * break every one of them for no benefit — a picker wants "everyone I could choose", a management
 * table wants "page 3 of the inactive contractors". They are different questions and they now have
 * different endpoints, rather than one endpoint with a mode flag that each caller has to
 * understand.
 *
 * FILTERING BY ONLINE STATUS IS DONE IN MEMORY, deliberately. Presence lives in the Session table
 * under a 15-minute lastSeenAt rule, not on User, so "online" cannot be a WHERE clause without a
 * join that would make every other filter slower for the one filter that is used least. The page
 * is capped at 200 rows, so the in-memory pass is bounded. The cost is that `total` reflects the
 * database filters and the online filter narrows the page — which is why the response reports
 * both numbers instead of pretending one covers everything.
 */
const pagedQuerySchema = z.object({
  query: z.object({
    search: z.string().max(120).optional(),
    roleId: z.string().optional(),
    designation: z.string().max(120).optional(),
    status: z.enum(["ACTIVE", "INACTIVE", "PENDING_VERIFICATION"]).optional(),
    accountType: z.enum(accountTypes).optional(),
    online: z.enum(["online", "offline"]).optional(),
    sort: z.enum(["name", "email", "createdAt", "lastSeenAt", "role"]).default("name"),
    dir: z.enum(["asc", "desc"]).default("asc"),
    page: z.coerce.number().int().min(1).default(1),
    // The ceiling is what protects the server; a floor of 5 was arbitrary and only served to
    // reject legitimate small pages.
    pageSize: z.coerce.number().int().min(1).max(200).default(25)
  })
});

/** Shared by the table and by bulk-by-filter, so "apply to everything matching" can never select
 *  a different set from the one the operator was looking at. Duplicating this is how those two
 *  drift apart, and the failure mode is deleting the wrong people. */
function whereFromQuery(q: Record<string, unknown>) {
  const search = queryText(q.search).trim();
  const needle = search.toUpperCase().replace(/\s+/g, "_");
  const matchedRoles = search ? roles.filter((r) => r.includes(needle)) : [];
  return {
    deletedAt: null,
    ...(queryText(q.roleId) ? { roleId: queryText(q.roleId) } : {}),
    ...(q.status ? { status: q.status as "ACTIVE" | "INACTIVE" | "PENDING_VERIFICATION" } : {}),
    ...(q.accountType ? { accountType: q.accountType as AccountType } : {}),
    ...(queryText(q.designation) ? { designation: queryText(q.designation) } : {}),
    ...(search
      ? {
          OR: [
            { name: { contains: search } },
            { email: { contains: search } },
            { designation: { contains: search } },
            // Searching by role name was asked for explicitly — people think in "find the
            // managers", not "filter by the role dropdown". `Role.name` is an enum, so there is
            // no `contains` to reach for: the match is done against the known values and turned
            // into an `in`. An empty match list would select every role, so it is omitted instead.
            ...(matchedRoles.length ? [{ role: { is: { name: { in: matchedRoles } } } }] : [])
          ]
        }
      : {})
  };
}

/** Role sorts by its name and "last seen" by creation (the closest stored column); anything else is a column. */
function orderByFor(sort: string, dir: "asc" | "desc") {
  if (sort === "role") return { role: { name: dir } };
  if (sort === "lastSeenAt") return { createdAt: dir };
  return { [sort]: dir };
}

userRouter.get("/paged", validate(pagedQuerySchema), async (req, res) => {
  const q = req.query as Record<string, unknown>;
  const page = Number(q.page ?? 1);
  const pageSize = Number(q.pageSize ?? 25);
  const sort = queryText(q.sort, "name");
  const dir: "asc" | "desc" = queryText(q.dir) === "desc" ? "desc" : "asc";
  const where = whereFromQuery(q);

  const orderBy = orderByFor(sort, dir);

  const [total, rows, onlineSeen, designations] = await Promise.all([
    prisma.user.count({ where }),
    prisma.user.findMany({
      where,
      include: {
        role: true,
        manager: { select: { id: true, name: true, email: true } },
        _count: { select: { projectAssignments: true } },
        userRoles: { select: { role: { select: { name: true } } } }
      },
      // 7.6: the edit dialog shows gender (leave eligibility); omitted by default elsewhere.
      omit: { gender: false },
      orderBy,
      skip: (page - 1) * pageSize,
      take: pageSize
    }),
    getOnlineSeenByUser(),
    // Facet values for the designation dropdown. Distinct over live users only — offering a
    // filter that matches nobody is worse than not offering it.
    prisma.user.findMany({
      where: { deletedAt: null, designation: { not: null } },
      select: { designation: true },
      distinct: ["designation"],
      orderBy: { designation: "asc" }
    })
  ]);

  let items = rows.map(withoutUserSecrets).map(({ userRoles, ...user }) => ({
    ...user,
    online: onlineSeen.has(user.id),
    lastSeenAt: onlineSeen.get(user.id) ?? null,
    heldRoles: resolveHeldRoles(user.role.name as RoleName, userRoles.map((ur) => ur.role.name as RoleName))
  }));
  if (q.online === "online") items = items.filter((u) => u.online);
  if (q.online === "offline") items = items.filter((u) => !u.online);

  res.json({
    items,
    total,
    page,
    pageSize,
    /** Present so the UI can say "showing 12 of 25 on this page" when the online filter is on,
     *  rather than silently showing fewer rows than the page size implies. */
    filteredOnPage: items.length,
    onlineFilterApplied: Boolean(q.online),
    designations: designations.map((d) => d.designation).filter((d): d is string => Boolean(d))
  });
});

/**
 * POST /users/bulk-action — one action across many users.
 *
 * TWO WAYS TO CHOOSE THE TARGETS, and the second is the important one: an explicit list of ids,
 * or the CURRENT FILTER. "Select everything matching" cannot be done by sending ten thousand ids
 * from a browser, and re-deriving the set on the server from the same `whereFromQuery` the table
 * used is the only way the operator's selection and the server's selection cannot disagree.
 *
 * REFUSALS ARE PER-USER, NOT PER-REQUEST. A bulk action that aborts on the first protected user
 * leaves the operator with a partially-applied change and no idea which half ran. Each target is
 * evaluated on its own and the response says exactly who was skipped and why.
 */
const bulkActionSchema = z.object({
  body: z
    .object({
      action: z.enum(["DEACTIVATE", "ACTIVATE", "RESET_PASSWORD", "RESEND_WELCOME", "FORCE_LOGOUT", "DELETE"]),
      userIds: z.array(z.string()).max(1000).optional(),
      /** Mirrors the table's query. Ignored when `userIds` is given. */
      filter: z
        .object({
          search: z.string().max(120).optional(),
          roleId: z.string().optional(),
          designation: z.string().max(120).optional(),
          status: z.enum(["ACTIVE", "INACTIVE", "PENDING_VERIFICATION"]).optional(),
          accountType: z.enum(accountTypes).optional()
        })
        .optional(),
      /** Only for RESET_PASSWORD. */
      password: z.string().min(8).max(200).optional()
    })
    .refine((b) => (b.userIds && b.userIds.length > 0) || b.filter, {
      message: "Choose some users, or a filter to apply this to."
    })
});

type BulkAction = "DEACTIVATE" | "ACTIVATE" | "RESET_PASSWORD" | "RESEND_WELCOME" | "FORCE_LOGOUT" | "DELETE";

/** The bulk actions that change how many seats are in use — and so what Stripe should bill. */
const SEAT_CHANGING_ACTIONS = new Set<BulkAction>(["ACTIVATE", "DEACTIVATE", "DELETE"]);

/**
 * Why bulk skips this target without trying, or null. The single-user routes' guards, from the same
 * module (services/user-authority.service.ts), so bulk cannot drift from them — the whole reason bulk
 * does not just call the database with an `in` clause. "Super admin" includes someone holding it
 * through a UserRole grant while switched into another role: they can switch back at will.
 */
function bulkSkipReason(actor: { id: string; role: string }, target: Parameters<typeof toAuthorityTarget>[0], action: BulkAction): string | null {
  const refusal = actOnRefusal(actor, toAuthorityTarget(target));
  if (refusal) return refusal;
  // Locking yourself out mid-bulk is unrecoverable without another admin, so it is refused rather
  // than confirmed — there is no version of this the operator meant.
  if (target.id === actor.id && action !== "RESEND_WELCOME") return "You can't apply this to your own account";
  return null;
}

type BulkTarget = { id: string; name: string; email: string; status: string };
type BulkContext = {
  /** Re-checked against each target under its row lock (writeUnderActOnLock). */
  actor: Actor & Parameters<typeof actOnRefusal>[0];
  password?: string;
  generatedPasswords: Array<{ id: string; name: string; email: string; password: string }>;
};

async function endSessionsOf(userId: string, db: Pick<Prisma.TransactionClient, "session"> = prisma): Promise<void> {
  await db.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
}

/** One function per bulk action. Each answers null when applied, or the reason it skipped that person.
 *  Every User-row write goes through writeUnderActOnLock: bulkSkipReason judged a row read before the
 *  batch started, and a 409 from the lock lands in `skipped`, named, like any other refusal. */
const BULK_ACTIONS: Record<BulkAction, (target: BulkTarget, ctx: BulkContext) => Promise<string | null>> = {
  ACTIVATE: async (target, { actor }) => {
    // Review SF1: no credential from before the deactivation comes back with the account.
    await revokeBeforeReactivation(target.status, "ACTIVE", target.id, "bulk");
    await writeUnderActOnLock(actor, target.id, async (tx, by) => {
      // Plan 6 D20: never an erased former employee (under the row lock writeUnderActOnLock took; the status re-read with it).
      const current = await tx.user.findUnique({ where: { id: target.id }, select: { status: true } });
      await assertNotReactivatingErased(tx, target.id, current?.status ?? target.status, "ACTIVE");
      if (current?.status !== "ACTIVE") await noteSignIn(tx, await by(), "ACTIVE", { ofId: target.id });
      return tx.user.update({ where: { id: target.id }, data: { status: "ACTIVE" } });
    });
    if (target.status !== "ACTIVE") await tellSignInChangedFor(target.id);
    return null;
  },
  DEACTIVATE: async (target, { actor }) => {
    await writeUnderActOnLock(actor, target.id, (tx) => deactivateUserTx(tx, target.id));
    // Deactivating without ending access leaves the person working until their token expires, which
    // is not what "deactivate" means to the person who clicked it. After the commit (plan 6 D8, C6):
    // sessions, the calendar feed, reset links, MCP credentials and approval delegations.
    await revokeUserAccess(target.id, "bulk");
    return null;
  },
  RESET_PASSWORD: async (target, { actor, password, generatedPasswords }) => {
    // No explicit password → a per-person random one (never a fixed default: the old
    // "Admin@12345" fallback is documented in this repo's README, and a default anyone
    // can read is not a password). Either way the person is prompted to choose their own
    // at next sign-in via mustChangePassword.
    // Throws into `skipped`, named — the rest of the batch still gets the password.
    if (password) assertPasswordPolicy(password, { email: target.email });
    const nextPassword = password || generateTempPassword();
    // Hashed before the lock is taken: bcrypt is the slow part, and the lock should be short.
    const passwordHash = await hashPassword(nextPassword);
    const ended = await writeUnderActOnLock(actor, target.id, async (tx, by) => {
      await noteSignIn(tx, await by(), "PASSWORD", { ofId: target.id });
      // A link mailed before this must not set another password after it.
      await voidOutstandingResetTokens(target.id, tx);
      await tx.user.update({ where: { id: target.id }, data: { passwordHash, mustChangePassword: true, ...signInResetBy(actor.id, target.id) } });
      // Same reasoning as the emailed-reset path (auth.service.ts#resetPassword): the reason
      // an admin resets somebody's password is usually that the account is compromised, and
      // a new hash alone evicts nobody — an attacker's refresh token keeps rotating for the
      // rest of the session's 30 days. ALL sessions, not "all but the current": the actor
      // here is the admin, never the target. In the same transaction: a session that outlives the
      // password it came from, even for a moment, could still make a change.
      await endSessionsOf(target.id, tx);
      return endPrivateAfterReset(tx, actor.id, target.id);
    });
    await tellSignInChangedFor(target.id);
    tellPrivateEnded(ended);
    if (!password) generatedPasswords.push({ id: target.id, name: target.name, email: target.email, password: nextPassword });
    return null;
  },
  RESEND_WELCOME: async (target) => {
    if (target.status !== "ACTIVE") return "Not active";
    const result = await sendWelcomeEmail(target);
    return result.ok ? null : result.errorMessage ?? "SMTP refused the message";
  },
  FORCE_LOGOUT: async (target) => {
    await endSessionsOf(target.id);
    return null;
  },
  DELETE: async (target, { actor }) => {
    await writeUnderActOnLock(actor, target.id, (tx) =>
      tx.user.update({ where: { id: target.id }, data: { deletedAt: new Date(), status: "INACTIVE" } })
    );
    await revokeUserAccess(target.id, "delete");
    // Out of the workspace finder too — see the single DELETE route below.
    await forgetWorkspaceMembership(requireTenantContext().orgId, target.email);
    return null;
  }
};

userRouter.post("/bulk-action", validate(bulkActionSchema), async (req, res) => {
  const { action, userIds, filter, password } = req.body as {
    action: BulkAction;
    userIds?: string[];
    filter?: Record<string, unknown>;
    password?: string;
  };

  // A typed password is checked once, before anyone is touched, for what does not depend on who it
  // is for (blocklist, length). The per-person part (not built from their email) runs per target.
  if (action === "RESET_PASSWORD" && password) assertPasswordPolicy(password, {});

  const targets = await prisma.user.findMany({
    where: userIds?.length ? { id: { in: userIds }, deletedAt: null } : whereFromQuery(filter ?? {}),
    select: { ...AUTHORITY_TARGET_SELECT, name: true, email: true, isAgent: true }
  });

  // The seat limit is a limit on the BATCH, unlike every other refusal here: activating "as many as
  // fit" would choose who comes back by database order. So an over-limit batch is refused whole and
  // up front — the rule the CSV import already follows. Only people who would actually take a seat
  // count: the already-active, agent identities, and anyone skipped below do not.
  if (action === "ACTIVATE") {
    await assertSeatAvailable(targets.filter((t) => !bulkSkipReason(req.user!, t, action) && takesASeat(t, "ACTIVE")).length);
  }

  const done: string[] = [];
  const skipped: Array<{ id: string; name: string; reason: string }> = [];
  /** Filled only by RESET_PASSWORD with no explicit password: each person gets their OWN random
   *  one-time password, returned once in this response and stored nowhere in plaintext — the
   *  operator copies them out now or resets again. Never written to the audit log. */
  const generatedPasswords: Array<{ id: string; name: string; email: string; password: string }> = [];

  await forEachInOrder(targets, async (target) => {
    const skipReason = bulkSkipReason(req.user!, target, action);
    if (skipReason) {
      skipped.push({ id: target.id, name: target.name, reason: skipReason });
      return;
    }
    try {
      // Throws (and so lands in `skipped` below, named) when this would leave no active super admin.
      if (action === "DEACTIVATE" || action === "DELETE") {
        await assertNotLastSuperAdmin(toAuthorityTarget(target), { status: "INACTIVE", deleted: action === "DELETE" });
      }
      const refusal = await BULK_ACTIONS[action](target, { actor: { ...req.user!, sessionId: req.sessionId }, password, generatedPasswords });
      if (refusal) skipped.push({ id: target.id, name: target.name, reason: refusal });
      else done.push(target.id);
    } catch (err) {
      skipped.push({ id: target.id, name: target.name, reason: (err as Error)?.message ?? "Failed" });
    }
  });

  // One audit row for the operation plus the target list, rather than N rows: "who ran a bulk
  // deactivate over 60 people" is the question an auditor actually asks, and it is unanswerable
  // from sixty individual rows that look identical to sixty separate clicks.
  await audit(req.user!.id, `user.bulk_${action.toLowerCase()}`, "User", undefined, {
    requested: targets.length,
    applied: done.length,
    skipped: skipped.length,
    selection: userIds?.length ? "explicit" : "filter",
    userIds: done
  });
  // Once for the batch, not per person: Stripe needs the final headcount, not sixty steps to it.
  if (SEAT_CHANGING_ACTIONS.has(action) && done.length > 0) await syncSeatsAfterChange();

  res.json({ applied: done.length, requested: targets.length, skipped, generatedPasswords });
});

/**
 * Force-sign-out ONE user: revokes every unrevoked session they have, server-side. Their next
 * request 401s, the refresh fails, and they're back at /login — the same no-client-cooperation
 * chain as maintenance mode's bulk force-logout, scoped to one person.
 * Guard: only a SUPER_ADMIN may sign out a SUPER_ADMIN — otherwise an ADMIN with users:manage
 * could bounce the one role that outranks them.
 */
userRouter.post("/:id/force-logout", async (req, res) => {
  const id = String(req.params.id);
  const target = await loadAuthorityTarget(id);
  if (target.deletedAt) throw new AppError(404, "User not found");
  assertMayActOn(req.user!, target);

  const result = await prisma.session.updateMany({
    where: { userId: id, revokedAt: null },
    data: { revokedAt: new Date() }
  });
  await audit(req.user!.id, "user.force_logout", "User", id, { revokedSessions: result.count });
  res.json({ revokedSessions: result.count });
});

/** Somebody's phones that sign in with fingerprint or face, for whoever may end their sessions: a lost phone is one of the reasons to. */
userRouter.get("/:id/device-keys", async (req, res) => {
  const target = await loadAuthorityTarget(String(req.params.id));
  assertMayActOn(req.user!, target);
  res.json({ keys: await listDeviceKeys(target.id) });
});
userRouter.delete("/:id/device-keys/:keyId", async (req, res) => {
  const target = await loadAuthorityTarget(String(req.params.id));
  assertMayActOn(req.user!, target);
  await removeDeviceKey({ id: req.user!.id, ip: req.ip }, target.id, String(req.params.keyId));
  res.status(204).end();
});

/**
 * The keys POST /users takes, copied only when present. validate() discards its parse, so the raw body still carries
 * any extra key a caller sent: the C6 fields (joinDate, siteId, employmentType) must not ride in through this route,
 * and an absent profile field must stay absent (checkedProfileFields reads `key in body`).
 */
const CREATE_USER_KEYS = [
  "name",
  "email",
  "role",
  "roles",
  "password",
  "managerId",
  "designation",
  "department",
  "employeeCode",
  "phoneNumber",
  "faceVerificationRequired",
  "githubUsername",
  "accountType"
] as const satisfies ReadonlyArray<keyof CreateUserInput>;

function createUserInputFrom(body: Record<string, unknown>): CreateUserInput {
  return Object.fromEntries(CREATE_USER_KEYS.filter((key) => key in body).map((key) => [key, body[key]])) as unknown as CreateUserInput;
}

userRouter.post(
  "/",
  validate(
    z.object({
      body: z.object({
        name: z.string().min(2),
        email: z.string().email(),
        role: z.enum(roles),
        // Every role this account may hold/switch into — SUPER_ADMIN-only (checked in the
        // handler, since USERS_MANAGE alone also covers ADMIN). Omitted (the common case): the
        // account gets exactly the one `role` above, matching this route's pre-multi-role
        // behavior exactly.
        roles: z.array(z.enum(roles)).min(1).optional(),
        // OPTIONAL, and normally omitted. Every other password path in this file — bulk reset, CSV
        // import, /:id/reset-password — generates a random one-time password rather than accepting
        // a default, for the reason written on `generateTempPassword`: the fixed "Admin@12345" this
        // repo's own README documents is not a password. This route was the last one still
        // demanding a caller-supplied value, and the admin UI satisfied it by pre-filling exactly
        // that string, so every user created through the form shared one publicly-known password.
        password: z.string().min(8).optional(),
        managerId: z.string().uuid().optional().nullable(),
        designation: z.string().max(120).optional().nullable(),
        // Department, employee ID and phone: shape-checked here, then by the CSV's own rules
        // (cleanProfileFields) so the dialog and an upload accept exactly the same values.
        department: z.string().max(200).optional().nullable(),
        employeeCode: z.string().max(200).optional().nullable(),
        phoneNumber: z.string().max(200).optional().nullable(),
        faceVerificationRequired: z.boolean().optional(),
        githubUsername: z.string().max(120).optional().nullable(),
        // Absent = an employee; EXTERNAL needs a super admin, SYSTEM is refused (account-type.service.ts).
        accountType: z.enum(accountTypes).optional()
      })
    })
  ),
  async (req, res) => {
    // Every check (the `roles` shape, grants, password policy, seats, email clash, manager, profile fields), the write
    // and the welcome mail live in services/user-create.service.ts (spec C6; HRMS plan 4b D6), shared with HR's
    // conversion. An admin may create any role its grant rules allow: ANY_ROLE says so explicitly.
    const { user, generatedPassword, welcomeEmail } = await createUser(req.user!, createUserInputFrom(req.body), {
      allowedRoles: ANY_ROLE,
      credential: "temporary-password",
      seatMessage: ({ limit }) => `Seat limit reached (${limit} seats on the current plan). Contact your platform administrator to add more seats.`
    });
    // Secrets stripped here as on every route in this file (createUser strips them too; the route does not rely on
    // it). `generatedPassword` is returned ONCE and stored nowhere in plaintext (null when the admin typed their own).
    res.status(201).json({ ...withoutUserSecrets(user), generatedPassword, welcomeEmail });
  }
);

/**
 * Rows arrive as parsed by the web (papaparse), keyed by whatever headers the file had; every check
 * is per row (services/user-csv.service.ts#checkUserCsvRow), so the schema only bounds the size.
 * A column this import does not know is ignored.
 */
const bulkUsersSchema = z.object({
  body: z.object({
    rows: z.array(z.record(z.string().max(200), z.unknown())).min(1).max(500),
    // Off by default: a row whose email already has an account is an error, as it always was. On,
    // that person's details are filled in from the row instead (see updateImportedUser).
    updateExisting: z.boolean().optional()
  })
});

/**
 * Bulk user import — same shape every bulk-import feature in this app follows (see the CSV
 * template's own header comment for the exact columns): parse client-side (the frontend uses
 * papaparse so malformed CSV never reaches here), POST the already-parsed rows, get back one
 * result per row so a partial failure (one bad email, one bad date) doesn't block the rest.
 *
 * WHY two passes instead of one: `managerEmail` can reference someone else *in the same file*
 * (a manager and their reports uploaded together) — resolving managers only after every row's
 * user has been created means upload order within the CSV never matters.
 */
type ImportResult = {
  row: number;
  email: string;
  success: boolean;
  action?: "created" | "updated";
  error?: string;
  warnings?: string[];
  userId?: string;
};
type ImportActor = { id: string; role: string };
type ExistingAccount = { id: string; name: string; status: string; accountType?: string; deletedAt: Date | null; role: { name: string }; userRoles?: Array<{ role: { name: string } }> };

const isUniqueViolation = (e: unknown) => (e as { code?: string } | null)?.code === "P2002";
/** Email is checked before any write, so a unique clash on a write is the employee ID. */
const uniqueClash = (e: unknown, row: UserCsvRow) =>
  isUniqueViolation(e) && row.employeeCode ? new Error(`Employee ID "${row.employeeCode}" is already used by someone else`) : (e as Error);

/** One CSV row → one account, or a thrown reason that becomes that row's error. */
async function createImportedUser(
  actor: ImportActor,
  row: UserCsvRow,
  roleByName: Map<string, { id: string }>,
  siteId: string | undefined,
  grantCtx: GrantContext
) {
  const role = roleByName.get(row.role);
  if (!role) throw new Error(`Unknown role "${row.role}"`);
  // Per row, like every other refusal here: one SUPER_ADMIN or HR line from an ADMIN must not block
  // the forty employees in the same file. `grantCtx` is the file's, resolved once (see POST /bulk).
  const refusal = grantRefusal(actor, [row.role], grantCtx);
  if (refusal) throw new Error(refusal);
  const accountType = newAccountType(actor, row.accountType);
  // Same policy as POST /users; one weak line fails that line only. (A password under the
  // minimum is still replaced by a generated one, as it always was.)
  const typed = row.password && row.password.length >= 8 ? row.password : null;
  const passwordProblem = typed ? passwordPolicyProblem(typed, { email: row.email }) : null;
  if (passwordProblem) throw new Error(passwordProblem);

  const passwordHash = await hashPassword(typed ?? generateTempPassword());
  try {
    return await prisma.$transaction(async (tx) => {
      const by = await (await lockActor(tx, actor))();
      const user = await tx.user.create({
        data: {
          name: row.name,
          email: row.email,
          roleId: role.id,
          status: row.status ?? "ACTIVE",
          ...(accountType ? { accountType } : {}),
          passwordHash,
          // Whether the CSV carried a password (the uploader knows it) or one was generated
          // (nobody knows it — an admin reset hands it over later), the person should choose
          // their own at first sign-in.
          mustChangePassword: true,
          ...profileData(row, siteId),
          notificationPreference: { create: {} },
          // The account holds the role it was created with — see services/user-authority.service.ts
          // for why a missing row mattered. Nested, so the user and the row land together.
          userRoles: { create: { roleId: role.id } }
        }
      });
      await noteSignIn(tx, by, "CREATED", { ofId: user.id });
      // A generated one is shown to nobody here.
      if (typed) await noteSignIn(tx, by, "PASSWORD", { ofId: user.id });
      return user;
    }, ACTOR_TX).catch(orBusy("Someone else is changing accounts right now. Import this row again."));
  } catch (error) {
    throw uniqueClash(error, row);
  }
}

/**
 * Plan 5 D9 (C12): with People (HR) core and probation on, an existing person's probation end moves only through an
 * extension request (PROBATION_EXTEND). A changed one in an import row is skipped with a warning (the rest of the row
 * still saves); the stored one is no change and is not written either. A new person's end date is initial data.
 */
async function probationEndImportWarnings(userId: string, data: { probationEndDate?: Date }, needsRequest: () => Promise<boolean>): Promise<string[]> {
  if (data.probationEndDate === undefined || !(await needsRequest())) return [];
  const stored = await prisma.user.findUnique({ where: { id: userId }, select: { probationEndDate: true } });
  const changed = !sameDay(stored?.probationEndDate, data.probationEndDate);
  delete data.probationEndDate;
  return changed ? ["Probation end not changed: with People (HR) on, it changes through an extension request."] : [];
}

/**
 * Plan 6 C12: with People (HR) offboarding on, an existing person's last working day moves only through People > Exits. A
 * changed one in an import row is skipped with a warning (the rest of the row still saves); the stored one is no change and
 * is not written either. A new person's last working day is initial data.
 */
async function lastDayImportWarnings(userId: string, data: { lastWorkingDate?: Date | null }, needsExit: () => Promise<boolean>): Promise<string[]> {
  if (data.lastWorkingDate === undefined || !(await needsExit())) return [];
  const stored = await prisma.user.findUnique({ where: { id: userId }, select: { lastWorkingDate: true } });
  const changed = !sameDay(stored?.lastWorkingDate, data.lastWorkingDate);
  delete data.lastWorkingDate;
  return changed ? ["Last working day not changed: with People (HR) offboarding on, it changes through People > Exits."] : [];
}

/** The import's probation switches, read lazily and once per file (plan 5 D9): does a probation end need a request, and the
 *  join-date freeze (null while People (HR) core or probation is off). */
interface ImportProbationGate {
  needsRequest: () => Promise<boolean>;
  freezer: () => Promise<ProbationEndFreezer | null>;
  /** Plan 6 C12: is People (HR) offboarding on (a last working day then moves only through People > Exits)? */
  lastDayNeedsExit: () => Promise<boolean>;
}

/**
 * An existing person's import write. With a freezer (People (HR) core and probation on, a join date in the row) it runs
 * under the subject's row lock, as the PATCH does, so the freeze reads the very row it writes (plan 5 D9, review SF1).
 * Otherwise the plain write, as before. Returns whether the probation end was frozen.
 */
async function writeImportedUser(userId: string, data: ReturnType<typeof profileData>, row: UserCsvRow, freezer: ProbationEndFreezer | null): Promise<boolean> {
  const write = (db: Prisma.TransactionClient) =>
    db.user.update({ where: { id: userId }, data, select: { id: true } }).catch((error: unknown) => {
      throw uniqueClash(error, row);
    });
  if (!freezer) {
    await write(prisma);
    return false;
  }
  return hrSubjectTransaction(async (tx) => {
    await lockProfileSubject(tx, userId);
    const locked = await tx.user.findUnique({ where: { id: userId }, select: PROBATION_FREEZE_SELECT });
    const frozen = locked ? freezeProbationEnd(freezer, locked, data) : false;
    await write(tx);
    return frozen;
  }, userBusy);
}

/** What an import never changes on an existing person, and the file has another value for. */
function differsButKept(row: UserCsvRow, existing: ExistingAccount): string[] {
  const pairs: Array<[string, string | undefined, string | undefined]> = [
    ["name", row.name, existing.name],
    ["role", row.role, existing.role.name],
    ["status", row.status, existing.status],
    ["account type", row.accountType, existing.accountType]
  ];
  return pairs.filter(([, sent, stored]) => sent && sent !== stored).map(([label]) => label);
}

/**
 * An existing person's DETAILS from a row (job title, employee ID, phone, employment type, site,
 * join date, birthday for a super admin, GitHub, face verification; the manager in pass 2). Only
 * the cells the row fills in — an empty cell leaves the field as it is. Name, role, status and
 * password are NOT changed by an import: those go through Edit, with their own guards
 * (last super admin, self-lockout, seats, held roles). The same "may act on" rule PATCH applies.
 */
async function updateImportedUser(
  actor: ImportActor,
  row: UserCsvRow,
  existing: ExistingAccount,
  siteId: string | undefined,
  dateOfBirthNeedsRequest: () => Promise<boolean>,
  probation: ImportProbationGate
): Promise<string[]> {
  const refusal = actOnRefusal(actor, toAuthorityTarget({ ...existing, deletedAt: existing.deletedAt ?? null }));
  if (refusal) throw new Error(refusal);
  const data = profileData(row, siteId);
  const warnings: string[] = [];
  // Plan 2 D9: with People (HR) on, an existing person's date of birth changes only through an HR
  // request. A changed one is skipped with a warning (the rest of the row still saves); the stored
  // one is no change and is not written either.
  if (data.dateOfBirth !== undefined && (await dateOfBirthNeedsRequest())) {
    const stored = await prisma.user.findUnique({ where: { id: existing.id }, select: { dateOfBirth: true } });
    if (!sameDay(stored?.dateOfBirth, data.dateOfBirth)) warnings.push("Date of birth not changed: with People (HR) on, it changes through an HR request.");
    delete data.dateOfBirth;
  }
  // Plan 5 D9 (C12): the same for an existing person's probation end.
  warnings.push(...(await probationEndImportWarnings(existing.id, data, probation.needsRequest)));
  // Plan 6 C12: the same for an existing person's last working day.
  warnings.push(...(await lastDayImportWarnings(existing.id, data, probation.lastDayNeedsExit)));
  const unchanged = differsButKept(row, existing);
  if (unchanged.length) warnings.push(`The ${unchanged.join(", ")} in the file differ but were not changed: an import only fills in details. Use Edit for those.`);
  if (row.password) warnings.push("Password ignored for an existing person: use Reset password.");
  if (Object.keys(data).length === 0) return warnings;
  // Plan 5 D9 (review SF1): a corrected join date keeps the probation end in force (frozen under the row lock).
  const frozen = await writeImportedUser(existing.id, data, row, data.joinDate === undefined ? null : await probation.freezer());
  await auditProbationEndFrozen(actor.id, existing.id, frozen);
  // HR checklists (plan 4a D8): a moved join date re-dates the person's open checklist. After the write (its own
  // committed statement, no lock held); never throws, so the row's outcome stays the import's.
  if (data.joinDate !== undefined) await syncHrChecklistSubjectSafely(existing.id);
  return warnings;
}

/** Work-site names (case-insensitive) and ids → id, read only when some row names a site. */
async function siteLookup(rows: Array<UserCsvRow | null>): Promise<(name: string) => string | undefined> {
  if (!rows.some((r) => r?.workSite)) return () => undefined;
  const sites = await prisma.attendanceSite.findMany({ select: { id: true, name: true } });
  const byKey = new Map(sites.flatMap((site) => [[site.name.toLowerCase(), site.id] as const, [site.id, site.id] as const]));
  return (name) => byKey.get(name.toLowerCase()) ?? byKey.get(name);
}

userRouter.post("/bulk", validate(bulkUsersSchema), async (req, res) => {
  const actor = req.user!;
  const records = req.body.rows as Array<Record<string, unknown>>;
  const updateExisting = req.body.updateExisting === true;
  const today = todayKeyFor(new Date(), null, serverTimezone);

  // Pass 0 — check every row on its own, then against the rest of the file and the directory.
  const checks = records.map((record) => checkUserCsvRow(record, { actorRole: actor.role, today }));
  const dupes = duplicateInFile(checks.map((c) => c.row));
  const existingByRow = new Map<number, ExistingAccount>();
  await forEachInOrder(checks, async (check, i) => {
    if (!check.row || dupes.has(i)) return;
    const found = await prisma.user.findUnique({ where: { email: check.row.email }, select: { ...AUTHORITY_TARGET_SELECT, name: true, accountType: true } });
    if (found) existingByRow.set(i, found as ExistingAccount);
  });
  const siteIdFor = await siteLookup(checks.map((c) => c.row));

  // Seats: only the people this file would CREATE as active take one.
  const newActive = checks.filter((c, i) => c.row && !dupes.has(i) && !existingByRow.has(i) && (c.row.status ?? "ACTIVE") === "ACTIVE").length;
  await assertSeatAvailable(
    newActive,
    ({ limit, used }) =>
      `This upload would create ${newActive} active users, exceeding the seat limit (${limit} seats, ${used} already used). Reduce the file or contact your platform administrator.`
  );
  const roles = await prisma.role.findMany();
  const roleByName = new Map<string, (typeof roles)[number]>(roles.map((r) => [r.name, r]));
  // Every row creates a NEW account, so nothing is already held: one context for the whole file, and
  // the plan's HRMS core read once (only when some row names an HR role), not once per row.
  const grantCtx = await resolveGrantContext(
    checks.flatMap((c) => (c.row ? [c.row.role] : [])),
    { id: null }
  );

  const results: ImportResult[] = [];
  const emailToId = new Map<string, string>();
  // Plan 2 D9: is People (HR) on? Read once for the whole file, and only when an updated row carries
  // a date of birth (a new row's is initial data entry, never a change).
  let coreOn: Promise<boolean> | undefined;
  const dateOfBirthNeedsRequest = () => (coreOn ??= isHrmsModuleOn("core"));
  // Plan 5 D9: the same for a probation end (People (HR) core AND probation on), read lazily, once per file.
  // The join-date freeze (review SF1) reads the same switch, plus the probation months, only for a row with a join date.
  let probationOn: Promise<boolean> | undefined;
  let freezerOn: Promise<ProbationEndFreezer | null> | undefined;
  const needsRequest = () => (probationOn ??= probationEndNeedsRequest(true));
  // Plan 6 C12: the offboarding switch, likewise lazily and once per file, only for an updated row with a last working day.
  let offboardingOn: Promise<boolean> | undefined;
  const probationGate: ImportProbationGate = {
    needsRequest,
    freezer: () => (freezerOn ??= needsRequest().then((on) => (on ? probationEndFreezer() : null))),
    lastDayNeedsExit: () => (offboardingOn ??= lastDayNeedsExit(true))
  };

  // Pass 1 — create (or, when asked, update) every valid row without a manager link yet.
  await forEachInOrder(checks, async (check, i) => {
    const email = String(check.row?.email ?? mapUserCsvRecord(records[i]).email ?? "");
    const warnings = [...check.warnings];
    const fail = (error: string): void => {
      results.push({ row: i, email, success: false, error, ...(warnings.length ? { warnings } : {}) });
    };
    if (!check.row) return fail(check.errors.join(" "));
    if (dupes.has(i)) return fail(dupes.get(i)!);
    const row = check.row;
    let siteId: string | undefined;
    if (row.workSite) {
      siteId = siteIdFor(row.workSite);
      if (!siteId) return fail(`Work site "${row.workSite}" does not exist.`);
    }
    const existing = existingByRow.get(i);
    try {
      if (existing) {
        if (existing.deletedAt) throw new Error("This email belongs to a deleted account (kept for audit history), so it can't be reused");
        if (!updateExisting) throw new Error("A user with this email already exists (tick “Update people who already exist” to fill in their details)");
        warnings.push(...(await updateImportedUser(actor, row, existing, siteId, dateOfBirthNeedsRequest, probationGate)));
        emailToId.set(row.email.toLowerCase(), existing.id);
        results.push({ row: i, email, success: true, action: "updated", userId: existing.id, ...(warnings.length ? { warnings } : {}) });
        return;
      }
      const user = await createImportedUser(actor, row, roleByName, siteId, grantCtx);
      emailToId.set(row.email.toLowerCase(), user.id);
      results.push({ row: i, email, success: true, action: "created", userId: user.id, ...(warnings.length ? { warnings } : {}) });
    } catch (error) {
      fail(messageFor(error as Error));
    }
  });

  // Pass 2 — resolve managerEmail for every successful row, against both this batch and
  // pre-existing users, then link.
  //
  // Every link goes through the same rule PATCH applies (services/reporting-line.service.ts): an
  // active manager, and no loop. One read of the reporting lines, kept current as this pass links
  // people, so a file where Ann reports to Bob and Bob to Ann links the first and refuses the second.
  const reporting = await loadReportingRows();
  const idByEmail = new Map([...reporting.values()].map((person) => [person.email.toLowerCase(), person.id]));
  await forEachInOrder(results, async (result) => {
    const row = checks[result.row].row;
    if (!result.success || !row?.managerEmail) return;
    try {
      const managerId = emailToId.get(row.managerEmail.toLowerCase()) ?? idByEmail.get(row.managerEmail.toLowerCase());
      if (!managerId) throw new Error(`Manager "${row.managerEmail}" not found (create them first, or fix the email)`);
      if (reporting.get(result.userId!)?.managerId === managerId) return;
      const refusal = managerRefusal(reporting, result.userId!, managerId);
      if (refusal) throw new Error(refusal);
      await prisma.user.update({ where: { id: result.userId! }, data: { managerId } });
      const person = reporting.get(result.userId!);
      if (person) person.managerId = managerId;
      // HR checklists (plan 4a D8): open manager tasks follow the new manager. After the write; never throws.
      await syncHrChecklistSubjectSafely(result.userId!);
    } catch (error) {
      result.error = `${result.action === "updated" ? "Details saved" : "User created"}, but manager link failed: ${messageFor(error as Error)}`;
    }
  });
  results.sort((a, b) => a.row - b.row);

  const created = results.filter((r) => r.action === "created");
  const updated = results.filter((r) => r.action === "updated");
  // A welcome email for the people CREATED active — never for an update, and never for an account
  // created inactive (it could not sign in). Best-effort; never blocks the response.
  const welcome = created.filter((r) => (checks[r.row].row?.status ?? "ACTIVE") === "ACTIVE").map((r) => ({ id: r.userId!, name: checks[r.row].row!.name, email: r.email }));
  const { orgId } = requireTenantContext();
  for (const user of welcome) sendWelcomeEmail(user).catch(() => undefined);
  // Findable by email from today, as POST /users does it — independent writes, so together.
  await Promise.all(created.map((r) => rememberWorkspaceMembership(orgId, r.email)));

  // One row for the file. Ids of the people changed, never the values (a birthday is private).
  await audit(actor.id, "user.bulk_imported", "User", undefined, {
    total: records.length,
    created: created.length,
    updated: updated.length,
    failed: results.filter((r) => !r.success).length,
    ...(updated.length ? { updatedUserIds: updated.map((r) => r.userId) } : {}),
    dateOfBirthRows: checks.filter((c) => c.row?.dateOfBirth).length
  });
  // Once for the whole file — the import used to leave Stripe billing the pre-upload headcount.
  if (created.length > 0) await syncSeatsAfterChange();

  res.status(201).json({ results });
});

const patchSchema = z.object({
  body: z.object({
    name: z.string().min(2).optional(),
    email: z.string().email().optional(),
    status: z.enum(["ACTIVE", "INACTIVE", "PENDING_VERIFICATION"]).optional(),
    // Super admins only, EMPLOYEE <-> EXTERNAL only (account-type.service.ts). Re-sending the stored value is no change.
    accountType: z.enum(accountTypes).optional(),
    role: z.enum(roles).optional(),
    // SUPER_ADMIN-only (checked in the handler) — every role this account may hold/switch into.
    // Omitted: the plain `role` field above means "exactly this one role", same as before this
    // existed — only this array can produce more than one held role.
    roles: z.array(z.enum(roles)).min(1).optional(),
    managerId: z.string().uuid().nullable().optional(),
    designation: z.string().max(120).nullable().optional(),
    // Checked again by the CSV's rules (cleanProfileFields) in the handler.
    department: z.string().max(200).nullable().optional(),
    employeeCode: z.string().max(200).nullable().optional(),
    phoneNumber: z.string().max(200).nullable().optional(),
    faceVerificationRequired: z.boolean().optional(),
    githubUsername: z.string().max(120).nullable().optional(),
    // 7.0.0 leave policies: scope leave types and holiday calendars by these. Null clears.
    employmentType: z.enum(["FULL_TIME", "PART_TIME", "CONTRACT", "INTERN"]).nullable().optional(),
    siteId: z.string().min(1).max(64).nullable().optional(),
    // 7.0.0 celebrations: the join date (admins), the birthday (super admins only, checked below).
    joinDate: joinDateSchema,
    dateOfBirth: joinDateSchema,
    // 7.6 HR policies: where the person works (WFH quota), a non-default probation end, the last
    // working day. Null clears.
    workMode: z.enum(["OFFICE", "REMOTE", "HYBRID"]).nullable().optional(),
    probationEndDate: joinDateSchema,
    lastWorkingDate: joinDateSchema,
    // 7.6: gender, for gender-restricted leave types (maternity, paternity). Null = not recorded.
    gender: z.enum(["FEMALE", "MALE", "OTHER"]).nullable().optional()
  })
});

/**
 * The held-role set a PATCH leaves the account with, or null when the call does not touch roles —
 * the held set is then left exactly as-is.
 */
function heldRolesAfterPatch(currentHeld: RoleName[], body: { role?: string; roles?: string[] }): RoleName[] | null {
  // The SUPER_ADMIN-only `roles` array, already validated by the caller — a full replace.
  if (body.roles) return body.roles as RoleName[];
  if (!body.role) return null;
  if (currentHeld.length > 1) {
    // A genuinely multi-role account: the plain field can only switch which already-granted role is
    // active — it can never silently grant or revoke a role on the side. Granting a NEW role onto a
    // multi-role account requires the explicit, SUPER_ADMIN-only `roles` array.
    if (!currentHeld.includes(body.role as RoleName)) {
      throw new AppError(422, "This account holds multiple roles — use the roles field to grant a new one.");
    }
    return null;
  }
  // The common case (one held role, true for every account before this feature and for every
  // account nobody has explicitly granted a second role to): the plain field means exactly what it
  // always has — this is now the account's one and only role.
  return [body.role as RoleName];
}

/**
 * The two ways a PATCH can take access away for good: you, from yourself (deactivating your own
 * account, or dropping SUPER_ADMIN; dropping any other role of your own takes a super admin), and anyone, from the workspace's last active super admin.
 * Echoing your own unchanged role and ACTIVE status back — which the edit dialog always does — is
 * neither, and passes.
 */
async function assertPatchKeepsAccess(
  actor: { id: string; role: string },
  target: AuthorityTarget,
  after: { heldRoles: RoleName[] | null; status?: string }
): Promise<void> {
  if (after.status && after.status !== "ACTIVE") assertNotSelfLockout(actor, target.id, "deactivate");
  assertMayDropOwnRoles(actor, target.id, selfRemovedRoles(actor, target, after.heldRoles));
  await assertNotLastSuperAdmin(target, after);
}

/** The SUPER_ADMIN-only `roles` array must come with an active `role` that is one of them. */
function assertRoleSetShape(actor: { role: string }, body: { role?: string; roles?: string[] }): void {
  if (!body.roles) return;
  if (actor.role !== "SUPER_ADMIN") throw new AppError(403, "Only a super admin can grant more than one role.");
  if (!body.role) throw new AppError(422, "An active role is required when granting a set of roles.");
  if (!body.roles.includes(body.role)) throw new AppError(422, "The active role must be one of the granted roles.");
}

type PatchData = {
  name?: string;
  accountType?: AccountType;
  email?: string;
  employmentType?: "FULL_TIME" | "PART_TIME" | "CONTRACT" | "INTERN" | null;
  siteId?: string | null;
  joinDate?: Date | null;
  dateOfBirth?: Date | null;
  workMode?: "OFFICE" | "REMOTE" | "HYBRID" | null;
  probationEndDate?: Date | null;
  lastWorkingDate?: Date | null;
  gender?: "FEMALE" | "MALE" | "OTHER" | null;
  status?: "ACTIVE" | "INACTIVE" | "PENDING_VERIFICATION";
  roleId?: string;
  managerId?: string | null;
  designation?: string | null;
  department?: string | null;
  employeeCode?: string | null;
  phoneNumber?: string | null;
  faceVerificationRequired?: boolean;
  githubUsername?: string | null;
  /** Never from the body: set only when the PATCH newly grants an HR role (rekeyNewHrHolder). */
  mustChangePassword?: boolean;
  /** Never from the body: a random, never-shown password replaces a known one on a new HR grant. */
  passwordHash?: string;
};

/** The fields a PATCH copies across as they are — everything but role and manager, which are checked. */
function plainPatchFields(body: Record<string, unknown>): PatchData {
  const data: PatchData = {};
  if (body.name) data.name = body.name as string;
  if (body.email) data.email = body.email as string;
  if (body.status) data.status = body.status as PatchData["status"];
  if ("designation" in body) data.designation = (body.designation as string | null) ?? null;
  if ("faceVerificationRequired" in body) data.faceVerificationRequired = Boolean(body.faceVerificationRequired);
  if ("githubUsername" in body) data.githubUsername = (body.githubUsername as string | null) ?? null;
  if ("employmentType" in body) data.employmentType = (body.employmentType as PatchData["employmentType"]) ?? null;
  if ("workMode" in body) data.workMode = (body.workMode as PatchData["workMode"]) ?? null;
  const day = (v: unknown) => (v ? new Date(`${String(v)}T00:00:00Z`) : null);
  if ("probationEndDate" in body) data.probationEndDate = day(body.probationEndDate);
  if ("lastWorkingDate" in body) data.lastWorkingDate = day(body.lastWorkingDate);
  if ("gender" in body) data.gender = (body.gender as PatchData["gender"]) ?? null;
  return data;
}

/** 7.0.0: a site that does not exist is a 422, not an FK error (the edit dialog lists the real ones). */
async function checkedSiteId(siteId: string | null | undefined): Promise<string | null> {
  if (siteId && !(await prisma.attendanceSite.findUnique({ where: { id: siteId }, select: { id: true } }))) {
    throw new AppError(422, "That work site does not exist.");
  }
  return siteId ?? null;
}

/** The keys a PATCH body may carry: anything else never reaches the audit row. */
const PATCH_KEYS: ReadonlySet<string> = new Set(Object.keys(patchSchema.shape.body.shape));

/**
 * Personal and HR fields whose VALUE stays out of the audit row (it is read by anyone with
 * audit:view, far more widely than a profile): the row records `<field>Set` (set, or cleared) instead.
 */
const MASKED_PATCH_KEYS: ReadonlySet<string> = new Set(["dateOfBirth", "gender", "probationEndDate", "lastWorkingDate", "employmentType", "workMode"]);

/**
 * The user.updated audit metadata: known patch keys only (validate() discards its parse, so the raw
 * body still carries any extra key a caller sent), with the masked fields reduced to whether they
 * were set.
 */
function auditablePatch(body: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    if (!PATCH_KEYS.has(key)) continue;
    if (MASKED_PATCH_KEYS.has(key)) out[`${key}Set`] = Boolean(value);
    else out[key] = value;
  }
  return out;
}

/** Two dates of birth are the same day (null = not recorded). */
function sameDay(a: Date | null | undefined, b: Date | null | undefined): boolean {
  return (a ? a.toISOString().slice(0, 10) : null) === (b ? b.toISOString().slice(0, 10) : null);
}

const dateOfBirthNeedsRequestError = () =>
  new AppError(409, "With People (HR) on, a date of birth changes through an HR request: People > the person's HR profile.", {
    code: "HR_FIELD_NEEDS_REQUEST"
  });

/** Plan 5 D9 (C12): with People (HR) core and probation on (`needsRequest`), a CHANGED probation end is refused here
 *  (compared with the value read under the row lock); it moves through a PROBATION_EXTEND request that an hr:approve
 *  holder decides. Re-sending the stored value is no change. */
function assertProbationEndUnchanged(needsRequest: boolean, stored: Date | null, sent: Date | null | undefined): void {
  if (!needsRequest || sameDay(stored, sent)) return;
  throw new AppError(409, "With People (HR) on, a probation end date changes through an extension request: People > Probation.", {
    code: "HR_FIELD_NEEDS_REQUEST"
  });
}

/** Plan 5 D1/D9: does a probation end that was `sent` need an extension request instead (probationNeedsRequest)? False,
 *  with no read, when none was sent. Imported when first needed, so the probation modules load only for a PATCH or an
 *  import that carries a probation end. A control-plane read: never call it inside a transaction. */
async function probationEndNeedsRequest(sent: boolean): Promise<boolean> {
  if (!sent) return false;
  return (await import("../services/hr-probation/probation-access.js")).probationNeedsRequest();
}

/** The default probation end from a join date (YYYY-MM-DD), or null when that probation is long settled. */
type ProbationEndFreezer = (oldJoinDate: string) => string | null;

/**
 * Plan 5 D9 (review SF1): only call it with People (HR) core and probation on. Reads the probation months (and loads the
 * probation module, lazily, like probationEndNeedsRequest) before any transaction. The freezer gives the default end the
 * OLD join date put in force, or null when that end passed more than SETTLED_AFTER_DAYS ago (probationState's `settled`:
 * no probation in force to protect, and freezing it would list a long-confirmed person as overdue).
 */
async function probationEndFreezer(): Promise<ProbationEndFreezer> {
  const [{ defaultProbationEnd, probationState }, { getAttendanceSettings }] = await Promise.all([
    import("../services/probation.service.js"),
    import("../services/attendance-settings.service.js")
  ]);
  const months = Number((await getAttendanceSettings()).probationMonths ?? 3);
  const today = todayKeyFor(new Date(), null, serverTimezone);
  return (oldJoinDate) => {
    const state = probationState({ joinDate: oldJoinDate, probationEndDate: null, confirmedAt: null }, months, today, 0);
    return state.settled ? null : defaultProbationEnd(oldJoinDate, months);
  };
}

const PROBATION_FREEZE_SELECT = { joinDate: true, probationEndDate: true, probationConfirmedAt: true } as const;

/**
 * Plan 5 D9 (review SF1), under the subject's row lock: a join-date edit must not silently move a probation end. When the
 * locked person is unconfirmed, has no explicit end and a join date that `data` changes, the end the OLD join date put in
 * force is written with it (`data.probationEndDate`): the join date is corrected, the end stays, and moving it still needs a
 * PROBATION_EXTEND request. Returns whether it froze one. A confirmed person, an explicit end, no stored join date or no
 * freezer (People (HR) or probation off): unchanged, false.
 */
function freezeProbationEnd(
  freezer: ProbationEndFreezer | null,
  locked: { joinDate: Date | null; probationEndDate: Date | null; probationConfirmedAt: Date | null },
  data: { joinDate?: Date | null; probationEndDate?: Date | null }
): boolean {
  if (!freezer || data.joinDate === undefined || locked.probationConfirmedAt || locked.probationEndDate || !locked.joinDate) return false;
  if (sameDay(locked.joinDate, data.joinDate)) return false;
  const end = freezer(locked.joinDate.toISOString().slice(0, 10));
  if (!end) return false;
  data.probationEndDate = new Date(`${end}T00:00:00Z`);
  return true;
}

/** The freeze's audit row, after the commit: field names and the subject's id only, never a date (the `hr.probation_`
 *  prefix keeps it behind hr:view and out of Ask AI, plan 5 D14). */
async function auditProbationEndFrozen(actorId: string, userId: string, frozen: boolean): Promise<void> {
  if (frozen) await audit(actorId, "hr.probation_end_frozen", "User", userId, { field: "probationEndDate", cause: "joinDate" });
}

/** Plan 6 C12: is People (HR) offboarding on, for a last working day that was `sent`? False, with no read, when none was
 *  sent. A control-plane read: never call it inside a transaction. */
async function lastDayNeedsExit(sent: boolean): Promise<boolean> {
  return sent && isHrmsModuleOn("offboarding");
}

/** Plan 6 C12: with offboarding on (`exitOnly`), a CHANGED last working day is refused (compared with the value read under
 *  the row lock); it moves through People > Exits (an accepted exit or an LWD_CHANGE request). Re-sending the stored value
 *  is no change. Clearing it is allowed while the person has no open exit (review SF2: a stale day left from before
 *  offboarding, or from a withdrawn exit), read through `tx` after the User lock (D14: a plain read). */
async function assertLastDayUnchanged(
  tx: Prisma.TransactionClient,
  exitOnly: boolean,
  userId: string,
  stored: Date | null | undefined,
  sent: Date | null | undefined
): Promise<void> {
  if (!exitOnly || sameDay(stored, sent)) return;
  if (sent === null && (await tx.hrExit.count({ where: { userId, status: { in: ["SUBMITTED", "ACCEPTED"] } } })) === 0) return;
  throw new AppError(409, "With People (HR) offboarding on, a last working day changes through People > Exits.", { code: "HR_FIELD_NEEDS_REQUEST" });
}

/** Plan 6 D8: a PATCH that leaves the person not ACTIVE (INACTIVE, or PENDING_VERIFICATION) revokes their access, after its
 *  commit (revokeUserAccess never throws). */
async function revokeAccessAfterPatch(status: PatchData["status"], userId: string): Promise<void> {
  if (status !== undefined && status !== "ACTIVE") await revokeUserAccess(userId, "admin");
}

/**
 * Plan 6 D8 (review SF1): bringing a person back to ACTIVE first revokes every credential they held, BEFORE the write. The
 * deactivation already revoked them after its commit, but that step never throws: had it failed, the old sessions, feed URL,
 * reset links and MCP tokens would come back to life with the account. Before the write, while the account is not ACTIVE,
 * nobody can sign in or refresh, so no credential slips through between the revocation and the reactivation.
 */
async function revokeBeforeReactivation(before: string, next: string | undefined, userId: string, cause: UserAccessCause): Promise<void> {
  if (next === "ACTIVE" && before !== "ACTIVE") await revokeUserAccess(userId, cause);
}

/** The PATCH's probation switches, read once before its transaction: whether a sent probation end needs a request (D9), and
 *  the join-date freezer (review SF1). No read at all when neither field was sent. */
async function probationPatchRules(data: PatchData): Promise<{ endRequestOnly: boolean; freezer: ProbationEndFreezer | null }> {
  const on = await probationEndNeedsRequest(data.probationEndDate !== undefined || data.joinDate !== undefined);
  return {
    endRequestOnly: on && data.probationEndDate !== undefined,
    freezer: on && data.joinDate !== undefined ? await probationEndFreezer() : null
  };
}

/** A PATCH transaction lost to lock contention (it waits on the same User row as an HR change and a
 *  profile save, D12): 409, nothing written, safe to retry; never a 500. */
const userBusy = () => new AppError(409, USER_BUSY, { code: "USER_BUSY" });

/**
 * 7.0.0: join date (any user manager) and birthday (super admins only: the birth year is private).
 * Plan 2 D9: while People (HR) is on, a CHANGED birthday is refused (the PATCH compares it with the
 * stored value under the row lock; the edit dialog sends it only on change, and re-sending the
 * stored value is accepted).
 */
function celebrationPatchFields(body: Record<string, unknown>, actorRole: string): Pick<PatchData, "joinDate" | "dateOfBirth"> {
  const day = (v: unknown) => (v ? new Date(`${String(v)}T00:00:00Z`) : null);
  const out: Pick<PatchData, "joinDate" | "dateOfBirth"> = {};
  if ("joinDate" in body) out.joinDate = day(body.joinDate);
  if ("dateOfBirth" in body) {
    if (actorRole !== "SUPER_ADMIN") throw new AppError(403, "Only a super admin can set someone's birthday.");
    out.dateOfBirth = day(body.dateOfBirth);
  }
  return out;
}

/**
 * HR checklists (plan 4a D8, D11): a PATCH that sent a join date or a manager re-dates the person's open checklists and
 * moves their AUTO manager tasks. Called only AFTER the PATCH's transaction committed: that transaction holds the person's
 * User row FOR UPDATE, and the sync takes a run row FOR UPDATE before it share-locks that User row, so nesting the two could
 * deadlock with a task action (run, then User). Never throws (syncHrChecklistSubjectSafely logs by id and code).
 */
async function syncChecklistsAfterPatch(body: Record<string, unknown>, userId: string): Promise<void> {
  if ("joinDate" in body || "managerId" in body) await syncHrChecklistSubjectSafely(userId);
}

/** Their own audit actions, with the role names only: a super admin who changes their own roles is worth finding on its own. */
async function auditSelfGrant(actorId: string, userId: string, granted: string[], removed: string[]): Promise<void> {
  if (granted.length > 0) await audit(actorId, "user.self_role_granted", "User", userId, { roles: granted });
  if (removed.length > 0) await audit(actorId, "user.self_role_removed", "User", userId, { roles: removed });
}

const typeFields = (change: ReturnType<typeof accountTypeChange>): Pick<PatchData, "accountType"> => (change ? { accountType: change.to } : {});

/**
 * The manager a PATCH leaves. Only a CHANGE is checked: the edit dialog sends the current manager back on every save, and refusing
 * that because the manager was deactivated since would block fixing a typo in a name.
 */
async function checkedManagerId(targetId: string, sent: string | null | undefined, current: string | null): Promise<string | null> {
  if (sent && sent !== current) await assertValidManager(targetId, sent);
  return sent ?? null;
}

userRouter.patch("/:id", validate(patchSchema), async (req, res) => {
  const targetId = String(req.params.id);
  assertRoleSetShape(req.user!, req.body);

  const row = await prisma.user.findUnique({
    where: { id: targetId },
    select: { ...AUTHORITY_TARGET_SELECT, faceVerificationRequired: true, isAgent: true, managerId: true }
  });
  if (!row) throw new AppError(404, "User not found");
  const target = toAuthorityTarget(row);
  // EVERY field, not only the role: an ADMIN who may change a super admin's email can send that
  // address's password reset to themselves, and one who may set their status can lock them out.
  assertMayActOn(req.user!, target);

  // The held set this PATCH leaves, worked out BEFORE the grant check so the check sees every role
  // the account ends up with (the `roles` array included), diffed against what it already holds:
  // the edit dialog echoes held roles back, and that is not a grant.
  const newHeldRoleNames = heldRolesAfterPatch(target.heldRoles, req.body);
  await assertMayGrant(req.user!, newHeldRoleNames ?? (req.body.role ? [req.body.role] : []), { id: targetId, heldRoles: target.heldRoles });
  await assertPatchKeepsAccess(req.user!, target, { heldRoles: newHeldRoleNames, status: req.body.status });
  // Reactivating somebody takes a seat exactly as creating them does — it was checked on creation
  // only, so deactivate-then-reactivate walked straight past a full plan.
  if (takesASeat(row, req.body.status)) await assertSeatAvailable(1);

  const data = plainPatchFields(req.body);
  if (req.body.role) {
    const role = await prisma.role.findUniqueOrThrow({ where: { name: req.body.role } });
    data.roleId = role.id;
  }
  if ("siteId" in req.body) data.siteId = await checkedSiteId(req.body.siteId);
  Object.assign(data, celebrationPatchFields(req.body, req.user!.role));
  Object.assign(data, await checkedProfileFields(req.body, targetId));
  if ("managerId" in req.body) data.managerId = await checkedManagerId(targetId, req.body.managerId, row.managerId);

  // A NEW HR role on an existing account re-keys it (rekeyNewHrHolder); re-sending held roles does not.
  // Not when a super admin grants it to themselves: nobody else ever knew that password, and replacing it would sign them out.
  const selfGranted = selfGrantedRoles(req.user!, target, newHeldRoleNames ?? null);
  const selfRemoved = selfRemovedRoles(req.user!, target, newHeldRoleNames ?? null);
  const grantsHrRole = targetId !== req.user!.id && (newHeldRoleNames ?? []).some((role) => isHrDataRole(role) && !target.heldRoles.includes(role));
  if (grantsHrRole) {
    // mustChangePassword only prompts at sign-in, so the old password would still open the account
    // until the holder used the link. Replace it with a random one nobody is shown.
    data.mustChangePassword = true;
    data.passwordHash = await hashPassword(generateTempPassword());
  }

  // Plan 2 D9: read once, and only when a date of birth was sent (after the super-admin check above).
  const dateOfBirthNeedsRequest = data.dateOfBirth !== undefined && (await isHrmsModuleOn("core"));
  // Plan 5 D9: likewise for a probation end date (People (HR) core AND probation on), read before the transaction, and
  // the join-date freeze (review SF1) with it.
  const probationRules = await probationPatchRules(data);
  let probationEndFrozen = false;
  let typeChange: ReturnType<typeof accountTypeChange> = null;
  let signInChanged = false;
  let owesLink = false;
  let privateEnded = 0;
  // Plan 6 C12: likewise for a last working day (People (HR) offboarding on), read before the transaction.
  const lastDayExitOnly = await lastDayNeedsExit(data.lastWorkingDate !== undefined);

  // A non-null manager is a second User row this transaction reaches: the update's
  // User_managerId_fkey check share-locks it. Taken after the subject's lock, that could deadlock
  // with an approval that locks {subject, checker} ascending when the checker is the new manager, so
  // it is locked WITH the subject, in one ascending statement (D12). Locked whenever one is sent, not
  // only when it differs from the row read above: that read is outside the lock and may be stale.
  const managerLock = [data.managerId].filter((id): id is string => typeof id === "string");
  const morePower = gainsPower(target.heldRoles, newHeldRoleNames);
  // Review SF1: a reactivation revokes the old credentials before the write.
  await revokeBeforeReactivation(row.status, data.status, targetId, "admin");

  // READ COMMITTED (hrSubjectTransaction, HR_TX_OPTIONS): every read below runs after the lock and
  // sees what committed before it was granted, whatever is read first, so the S1 guard always sees a
  // sensitive request committed while this PATCH waited. Nothing here needs REPEATABLE READ: each
  // value read is either the locked row itself or a check the lock already serialises.
  const user = await hrSubjectTransaction(async (tx) => {
      // The guards above judged the held roles read at the top. Lock the row and re-read them: if a
      // concurrent PATCH changed them since (granted HR, say, which only a super admin may then act on),
      // every check above was answered for a different account, so the edit is refused, not re-judged.
      // The lock is D12's (as lockProfileSubject: the subject's User row, plus the new manager's, in the
      // order of their ids): an HR change, a profile save and this PATCH serialise on it. With it the
      // actor is asked again, and is still the one who may do this.
      const changedBy = await lockActor(tx, { ...req.user!, sessionId: req.sessionId }, [targetId, ...managerLock]);
      const locked = await tx.user.findUnique({
        where: { id: targetId },
        select: { ...AUTHORITY_TARGET_SELECT, email: true, accountType: true, isAgent: true, dateOfBirth: dateOfBirthNeedsRequest, lastWorkingDate: lastDayExitOnly, ...PROBATION_FREEZE_SELECT }
      });
      if (!locked) throw new AppError(404, "User not found");
      if (!sameRoleSet(toAuthorityTarget(locked).heldRoles, target.heldRoles)) {
        throw new AppError(409, "This person's roles changed while you were editing. Reload and try again.");
      }
      // Over the locked row, so the audit names what the change really replaced.
      typeChange = accountTypeChange(req.user!, locked, req.body.accountType);
      assertEmployedFrom(typeChange, data.joinDate);
      Object.assign(data, typeFields(typeChange));
      // Plan 6 D20: an erased former employee is never reactivated (under this lock, which the erase's apply also takes).
      await assertNotReactivatingErased(tx, targetId, locked.status, data.status);
      // D9: compared under the lock, so an approved change that landed meanwhile counts as stored.
      if (dateOfBirthNeedsRequest && !sameDay((locked as { dateOfBirth?: Date | null }).dateOfBirth, data.dateOfBirth)) {
        throw dateOfBirthNeedsRequestError();
      }
      // Plan 5 D9: the same compare for the probation end, so an extension approved while this waited counts as stored.
      assertProbationEndUnchanged(probationRules.endRequestOnly, locked.probationEndDate, data.probationEndDate);
      // Plan 6 C12: the same compare for the last working day, so an LWD_CHANGE approved while this waited counts as stored.
      await assertLastDayUnchanged(tx, lastDayExitOnly, targetId, (locked as { lastWorkingDate?: Date | null }).lastWorkingDate, data.lastWorkingDate);
      // Review SF1: a corrected join date keeps the default end in force (written with it, from this locked row).
      probationEndFrozen = freezeProbationEnd(probationRules.freezer, locked, data);
      // S1 (plan 2 D8): a real change of address (not the same one in another case) is refused while
      // a sensitive HR request about the person waits, and is recorded for the bank cooling and the
      // 30-day old-address notices. Through `tx`, after the lock: a request committed before the lock
      // was granted is seen, and one made after waits for this commit, then meets the cooling.
      const addressChanged = data.email !== undefined && data.email.toLowerCase() !== locked.email.toLowerCase();
      if (addressChanged) await guardWorkEmailChange(tx, locked.id, locked.email, new Date());
      const resets = grantsHrRole || addressChanged;
      const back = data.status === "ACTIVE" && locked.status !== "ACTIVE";
      signInChanged = resets || back;
      if (back) await noteSignIn(tx, await changedBy(), "ACTIVE", { ofId: targetId });
      if (addressChanged) await noteSignIn(tx, await changedBy(), "EMAIL", { ofId: targetId });
      if (grantsHrRole) await noteSignIn(tx, await changedBy(), "PASSWORD", { ofId: targetId });
      if (morePower) await noteSignIn(tx, await changedBy(), "ROLE", { ofId: targetId });
      if (typeChange) await noteSignIn(tx, await changedBy(), "TYPE", { ofId: targetId });
      // With the password it came from, not after it (rekeyNewHrHolder says so in the audit).
      if (grantsHrRole) await endSessionsOf(targetId, tx);
      owesLink = await voidEarlierLinks(tx, targetId, { resets, grantsHrRole });
      const updated = await tx.user
        .update({ where: { id: targetId }, data: { ...data, ...(resets ? signInResetBy(req.user!.id, targetId) : {}) }, include: { role: true }, omit: { gender: false } })
        .catch((e: unknown) => {
          throw employeeCodeClash(e, data.employeeCode);
        });
      if (newHeldRoleNames) await replaceHeldRoles(updated.id, newHeldRoleNames, tx);
      privateEnded = await endPrivateAfterReset(tx, req.user!.id, targetId, resets);
      return updated;
    }, userBusy);
  await audit(req.user!.id, "user.updated", "User", user.id, auditablePatch(req.body));
  if (signInChanged) await tellSignInChangedFor(user.id);
  tellPrivateEnded(privateEnded);
  await auditSelfGrant(req.user!.id, user.id, selfGranted, selfRemoved);
  await auditAccountTypeChange(req.user!.id, user.id, typeChange);
  await auditProbationEndFrozen(req.user!.id, user.id, probationEndFrozen);
  // After the transaction above committed (plan 4a D8, D11); it never throws: the save stands.
  await syncChecklistsAfterPatch(req.body, user.id);
  // Plan 6 D8: a PATCH that deactivates ends the person's access too, after the commit (it used to leave sessions alive).
  await revokeAccessAfterPatch(data.status, user.id);
  const rekeyReport = await rekeyIfNewHrHolder(grantsHrRole, req.user!.id, user);
  const newLink = await linkToNewAddress(owesLink, req.user!.id, user);
  if (req.body.status && req.body.status !== row.status) await syncSeatsAfterChange();

  // The person just became individually covered by the face policy — tell them now, not at
  // their next blocked submission. Compared against the row read before the write, so the prompt
  // only fires on the false→true transition, not on every PATCH that echoes the field back.
  // notifyEnrollmentRequired no-ops unless the policy is live (feature enabled + an action
  // requires it + plan entitlement) and they're unenrolled.
  if (data.faceVerificationRequired === true && !row.faceVerificationRequired) {
    findCoveredUnenrolledUserIds()
      .then((ids) => (ids.includes(user.id) ? notifyEnrollmentRequired([user.id]) : 0))
      .catch(() => undefined);
  }

  // Never the raw row: it carries the password hash and the two-factor secrets.
  res.json({ ...withoutUserSecrets(user), ...rekeyReport, ...newLink });
});

/** What the edit dialog warns about before a super admin changes the account type. Counts only. */
userRouter.get("/:id/account-type-impact", async (req, res) => {
  assertMaySetAccountType(req.user!);
  res.json(await accountTypeImpact(String(req.params.id)));
});

/** 7.0.0 celebrations fields for the edit dialog: join date; the full birthday for super admins only. */
userRouter.get("/:id/celebrations", async (req, res) => {
  const fields = await adminCelebrationFields(String(req.params.id), req.user!.role);
  // With People (HR) on, PATCH refuses a changed birthday; the dialog shows the field read-only instead.
  res.json("dateOfBirth" in fields ? { ...fields, dateOfBirthLocked: await isHrmsModuleOn("core") } : fields);
});

userRouter.delete("/:id", async (req, res) => {
  const id = String(req.params.id);
  const target = await loadAuthorityTarget(id);
  assertMayActOn(req.user!, target);
  assertNotSelfLockout(req.user!, id, "delete");
  await assertNotLastSuperAdmin(target, { deleted: true });
  const deleted = await writeUnderActOnLock({ ...req.user!, sessionId: req.sessionId }, id, (tx) =>
    tx.user.update({ where: { id }, data: { deletedAt: new Date(), status: "INACTIVE" } })
  );
  // Removing somebody frees a seat, and a customer who is billed for people who left will
  // notice long before they mention it.
  await syncSeatsAfterChange();
  // And out of the "find my workspace" index, which is what workspace-directory.service.ts always
  // said happened here — so a departed person's address stops naming their former employer's
  // workspace to whoever holds that mailbox next. Deactivation keeps it: they may come back.
  await forgetWorkspaceMembership(requireTenantContext().orgId, deleted.email);
  // The bulk DELETE path (POST /bulk) already does this; the single-user route didn't, which
  // left the deleted person's Session rows alive and refreshable. Every credential, after the commit
  // (plan 6 D8, C6).
  await revokeUserAccess(id, "delete");
  await audit(req.user!.id, "user.deleted", "User", id);
  res.status(204).send();
});

userRouter.post("/:id/reset-password", async (req, res) => {
  // This route hands the new password back in plaintext, so it is the sharpest one to leave open:
  // an ADMIN resetting a SUPER_ADMIN here could sign in as them. Checked before anything is written.
  assertMayActOn(req.user!, await loadAuthorityTarget(String(req.params.id)));
  // No password supplied → generate a random one-time password and return it ONCE in this
  // response (it is stored only as a hash). The old behavior defaulted to "Admin@12345", which
  // this repo's own README documents — a default the whole internet can read is not a password.
  const provided = typeof req.body.password === "string" && req.body.password.length >= 8 ? req.body.password : null;
  if (provided) {
    // The typed password meets the person's own policy — see POST /users for why it matters here.
    const owner = await prisma.user.findUnique({ where: { id: String(req.params.id) }, select: { email: true } });
    assertPasswordPolicy(provided, { email: owner?.email });
  }
  const password = provided ?? generateTempPassword();
  // Hashed before the lock (bcrypt is the slow part). The guard above read the target before this
  // write; writeUnderActOnLock re-reads it under the row lock, so a super admin's concurrent HR grant
  // (which re-keys the account) cannot be overwritten with a password this actor is about to be shown.
  const passwordHash = await hashPassword(password);
  // See the bulk RESET_PASSWORD case: a new hash on its own does not evict whoever prompted the
  // reset, so every session of the target ends with it, including the one on their own phone.
  const ended = await writeUnderActOnLock({ ...req.user!, sessionId: req.sessionId }, String(req.params.id), async (tx, by) => {
    // Also of one's own: this asks for no present password.
    await noteSignIn(tx, await by(), "PASSWORD", { ofId: String(req.params.id) });
    // A link mailed before this must not set another password after it.
    await voidOutstandingResetTokens(String(req.params.id), tx);
    await tx.user.update({
      where: { id: String(req.params.id) },
      // Admin-known passwords are temporary by definition — prompt the person to pick their own.
      data: { passwordHash, mustChangePassword: true, ...signInResetBy(req.user!.id, String(req.params.id)) }
    });
    await endSessionsOf(String(req.params.id), tx);
    return endPrivateAfterReset(tx, req.user!.id, String(req.params.id));
  });
  await audit(req.user!.id, "user.password_reset", "User", String(req.params.id));
  await tellSignInChangedFor(String(req.params.id));
  tellPrivateEnded(ended);
  res.json({
    message: "Password reset. They've been signed out everywhere.",
    generatedPassword: provided ? null : password
  });
});

/**
 * Resend the welcome email to a user (super-admin / users-manage).
 * Returns 502 with the underlying SMTP error if delivery still fails,
 * so the operator sees the actual cause instead of a fake success toast.
 */
userRouter.post("/:id/resend-welcome", async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: String(req.params.id) },
    select: { ...AUTHORITY_TARGET_SELECT, name: true, email: true }
  });
  if (!user || user.deletedAt) throw new AppError(404, "User not found");
  // The same "may act on" rule bulk RESEND_WELCOME applies (bulkSkipReason).
  assertMayActOn(req.user!, toAuthorityTarget(user));
  if (user.status !== "ACTIVE") throw new AppError(422, "User is not active");

  const result = await sendWelcomeEmail(user);
  await audit(
    req.user!.id,
    result.ok ? "user.welcome_resent" : "user.welcome_failed",
    "User",
    user.id,
    result.errorMessage ? { error: result.errorMessage } : undefined
  );

  if (!result.ok) {
    throw new AppError(502, `Welcome email NOT delivered: ${result.errorMessage ?? "SMTP refused the message"}`);
  }
  res.json({ sent: true, to: user.email, emailLogId: result.emailLogId });
});

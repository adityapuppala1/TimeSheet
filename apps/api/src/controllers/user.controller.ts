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
import { checkUserCsvRow, cleanProfileFields, duplicateInFile, mapUserCsvRecord, profileData, userCsvCells, userCsvHeader, type UserCsvRow } from "../services/user-csv.service.js";
import { todayKeyFor } from "../services/attendance-day-status.js";
import { serverTimezone } from "../config/env.js";
import { z } from "zod";
import { permissions, resolveHeldRoles, roles, type RoleName } from "@timesheet/shared";
import { prisma } from "../config/prisma.js";
import { requireAuth, requirePermission } from "../middleware/auth.js";
import { AppError } from "../middleware/error.js";
import { validate } from "../middleware/validate.js";
import { audit } from "../services/audit.service.js";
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
import {
  actOnRefusal,
  assertMayActOn,
  assertMayGrant,
  assertNotLastSuperAdmin,
  assertNotSelfLockout,
  AUTHORITY_TARGET_SELECT,
  grantRefusal,
  loadAuthorityTarget,
  toAuthorityTarget,
  type AuthorityTarget
} from "../services/user-authority.service.js";

export const userRouter = Router();
userRouter.use(requireAuth, requirePermission(permissions.USERS_MANAGE));

/** A real ceiling rather than a page size: past this the answer is a filtered export, not a bigger
 *  file. The response says whether it truncated, in a header a script can read. */
const USER_EXPORT_ROW_CAP = 10_000;

async function sendWelcomeEmail(user: { id: string; name: string; email: string }) {
  const result = await dispatchTransactional({
    to: user.email,
    templateKey: "welcome",
    vars: { name: user.name, appUrl: tenantBaseUrl() },
    fallback: { subject: "Welcome to TimeSphere", html: templates.welcome(user.name) }
  });
  if (result.ok) {
    console.info(`[user.welcome] sent to ${user.email} (emailLogId=${result.emailLogId})`);
  } else {
    console.warn(`[user.welcome] NOT sent to ${user.email}: ${result.errorMessage}`);
  }
  return result;
}

/**
 * Writes a user's held-role set to exactly `roleNames` — a full replace, not an incremental add.
 * Deliberately not additive: the plain single-`role` field (available to ADMIN too) means "this
 * account now has exactly one role", matching its exact pre-multi-role behavior; only the
 * SUPER_ADMIN-only `roles` array can produce more than one held role. Run after the `roleId`
 * write so the caller's transaction (if any) covers both.
 */
async function replaceHeldRoles(userId: string, roleNames: RoleName[]) {
  const roleRows = await prisma.role.findMany({ where: { name: { in: roleNames } }, select: { id: true } });
  await prisma.userRole.deleteMany({ where: { userId } });
  await prisma.userRole.createMany({ data: roleRows.map((r) => ({ userId, roleId: r.id })) });
}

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
          status: z.enum(["ACTIVE", "INACTIVE", "PENDING_VERIFICATION"]).optional()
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
  password?: string;
  generatedPasswords: Array<{ id: string; name: string; email: string; password: string }>;
};

async function endSessionsOf(userId: string): Promise<void> {
  await prisma.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
}

/** One function per bulk action. Each answers null when applied, or the reason it skipped that person. */
const BULK_ACTIONS: Record<BulkAction, (target: BulkTarget, ctx: BulkContext) => Promise<string | null>> = {
  ACTIVATE: async (target) => {
    await prisma.user.update({ where: { id: target.id }, data: { status: "ACTIVE" } });
    return null;
  },
  DEACTIVATE: async (target) => {
    await prisma.user.update({ where: { id: target.id }, data: { status: "INACTIVE" } });
    // Deactivating without ending sessions leaves the person working until their token
    // expires, which is not what "deactivate" means to the person who clicked it.
    await endSessionsOf(target.id);
    return null;
  },
  RESET_PASSWORD: async (target, { password, generatedPasswords }) => {
    // No explicit password → a per-person random one (never a fixed default: the old
    // "Admin@12345" fallback is documented in this repo's README, and a default anyone
    // can read is not a password). Either way the person is prompted to choose their own
    // at next sign-in via mustChangePassword.
    // Throws into `skipped`, named — the rest of the batch still gets the password.
    if (password) assertPasswordPolicy(password, { email: target.email });
    const nextPassword = password || generateTempPassword();
    await prisma.user.update({
      where: { id: target.id },
      data: { passwordHash: await hashPassword(nextPassword), mustChangePassword: true }
    });
    // Same reasoning as the emailed-reset path (auth.service.ts#resetPassword): the reason
    // an admin resets somebody's password is usually that the account is compromised, and
    // a new hash alone evicts nobody — an attacker's refresh token keeps rotating for the
    // rest of the session's 30 days. ALL sessions, not "all but the current": the actor
    // here is the admin, never the target.
    await endSessionsOf(target.id);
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
  DELETE: async (target) => {
    await prisma.user.update({ where: { id: target.id }, data: { deletedAt: new Date(), status: "INACTIVE" } });
    await endSessionsOf(target.id);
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
      const refusal = await BULK_ACTIONS[action](target, { password, generatedPasswords });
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

userRouter.post(
  "/",
  validate(
    z.object({
      body: z.object({
        name: z.string().min(2),
        email: z.string().email(),
        role: z.string(),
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
        githubUsername: z.string().max(120).optional().nullable()
      })
    })
  ),
  async (req, res) => {
    const actorIsSuperAdmin = req.user!.role === "SUPER_ADMIN";
    if (req.body.roles && !actorIsSuperAdmin) {
      throw new AppError(403, "Only a super admin can grant more than one role.");
    }
    if (req.body.roles && !req.body.roles.includes(req.body.role)) {
      throw new AppError(422, "The active role must be one of the granted roles.");
    }
    // `roles` is already super-admin-only above; the plain `role` field was not, so an ADMIN could
    // create a SUPER_ADMIN — a superior it then had the password of.
    assertMayGrant(req.user!, [req.body.role]);
    // An admin-TYPED password meets the same policy a person's own does. It is temporary (the
    // account must change it at first sign-in), but that gate lets whoever signs in FIRST choose the
    // real one — so a guessable temporary password is an open door until its owner uses it.
    if (req.body.password) assertPasswordPolicy(req.body.password, { email: req.body.email });
    // Plan-tier seat enforcement — re-checked on every creation (not cached) so a platform
    // admin lowering a tier's seat limit, or an org outgrowing its plan, takes effect
    // immediately rather than after some reconciliation job. Counts the same population
    // platform-admin-analytics.service.ts reports as "seats" (ACTIVE, not soft-deleted), so
    // the number an org sees in the console and the number enforced here always agree.
    await assertSeatAvailable(
      1,
      ({ limit }) => `Seat limit reached (${limit} seats on the current plan). Contact your platform administrator to add more seats.`
    );

    // Explicit duplicate check instead of letting the unique index throw: a P2002 here used to
    // surface as an unhandled 500, and the soft-delete case is genuinely non-obvious to the
    // admin — the colliding account is invisible in every list.
    const existing = await prisma.user.findUnique({ where: { email: req.body.email }, select: { deletedAt: true } });
    if (existing) {
      throw new AppError(
        409,
        existing.deletedAt
          ? "This email belongs to a deleted account (kept for audit history), so it can't be reused."
          : "A user with this email already exists."
      );
    }

    const role = await prisma.role.findUniqueOrThrow({ where: { name: req.body.role } });
    // Exists, not deleted, and ACTIVE — the same rule PATCH and the CSV import apply.
    if (req.body.managerId) await assertValidManager(null, req.body.managerId);
    const profileFields = await checkedProfileFields(req.body, null);
    // Returned ONCE in the response below and stored nowhere in plaintext, exactly as
    // /:id/reset-password does it. Null when the admin supplied their own — they already know it.
    const generatedPassword = req.body.password ? null : generateTempPassword();
    const user = await prisma.user.create({
      data: {
        name: req.body.name,
        email: req.body.email,
        roleId: role.id,
        status: "ACTIVE",
        passwordHash: await hashPassword(req.body.password ?? generatedPassword!),
        // The admin knows this password; the person it belongs to should not keep it. Prompts
        // (never forces) a change at first sign-in.
        mustChangePassword: true,
        managerId: req.body.managerId ?? undefined,
        designation: req.body.designation ?? undefined,
        faceVerificationRequired: req.body.faceVerificationRequired ?? undefined,
        githubUsername: req.body.githubUsername ?? undefined,
        ...profileFields,
        notificationPreference: { create: {} }
      }
    }).catch((e: unknown) => {
      throw employeeCodeClash(e, profileFields.employeeCode);
    });
    await replaceHeldRoles(user.id, req.body.roles ?? [req.body.role as RoleName]);
    await audit(req.user!.id, "user.created", "User", user.id);
    // The billed seat count follows the real one (services/seats.service.ts — never throws).
    await syncSeatsAfterChange();
    // In the "find my workspace" index from today, not from their first sign-in — by which point
    // they no longer need to find it. Best-effort; never fails the create.
    await rememberWorkspaceMembership(requireTenantContext().orgId, user.email);

    const welcomeResult = await sendWelcomeEmail(user);
    await audit(
      req.user!.id,
      welcomeResult.ok ? "user.welcome_sent" : "user.welcome_failed",
      "User",
      user.id,
      welcomeResult.errorMessage ? { error: welcomeResult.errorMessage } : undefined
    );

    // Secrets stripped (utils/user-secrets.ts), as on every route here. Prisma's create returns all
    // scalars, so spreading the record put the new account's bcrypt hash in the admin's browser and
    // in whatever proxy logs sit between — a leak with no purpose, since the admin either chose the
    // password or gets it back below in plaintext.
    const created = withoutUserSecrets(user);
    res.status(201).json({
      ...created,
      generatedPassword,
      welcomeEmail: {
        sent: welcomeResult.ok,
        status: welcomeResult.status,
        errorMessage: welcomeResult.errorMessage ?? null,
        emailLogId: welcomeResult.emailLogId ?? null
      }
    });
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
type ExistingAccount = { id: string; name: string; status: string; deletedAt: Date | null; role: { name: string }; userRoles?: Array<{ role: { name: string } }> };

const isUniqueViolation = (e: unknown) => (e as { code?: string } | null)?.code === "P2002";
/** Email is checked before any write, so a unique clash on a write is the employee ID. */
const uniqueClash = (e: unknown, row: UserCsvRow) =>
  isUniqueViolation(e) && row.employeeCode ? new Error(`Employee ID "${row.employeeCode}" is already used by someone else`) : (e as Error);

/** One CSV row → one account, or a thrown reason that becomes that row's error. */
async function createImportedUser(actor: ImportActor, row: UserCsvRow, roleByName: Map<string, { id: string }>, siteId: string | undefined) {
  const role = roleByName.get(row.role);
  if (!role) throw new Error(`Unknown role "${row.role}"`);
  // Per row, like every other refusal here: one SUPER_ADMIN line from an ADMIN must not block
  // the forty employees in the same file.
  const refusal = grantRefusal(actor, [row.role]);
  if (refusal) throw new Error(refusal);
  // Same policy as POST /users; one weak line fails that line only. (A password under the
  // minimum is still replaced by a generated one, as it always was.)
  const typed = row.password && row.password.length >= 8 ? row.password : null;
  const passwordProblem = typed ? passwordPolicyProblem(typed, { email: row.email }) : null;
  if (passwordProblem) throw new Error(passwordProblem);

  try {
    return await prisma.user.create({
      data: {
        name: row.name,
        email: row.email,
        roleId: role.id,
        status: row.status ?? "ACTIVE",
        passwordHash: await hashPassword(typed ?? generateTempPassword()),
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
  } catch (error) {
    throw uniqueClash(error, row);
  }
}

/**
 * An existing person's DETAILS from a row (job title, employee ID, phone, employment type, site,
 * join date, birthday for a super admin, GitHub, face verification; the manager in pass 2). Only
 * the cells the row fills in — an empty cell leaves the field as it is. Name, role, status and
 * password are NOT changed by an import: those go through Edit, with their own guards
 * (last super admin, self-lockout, seats, held roles). The same "may act on" rule PATCH applies.
 */
async function updateImportedUser(actor: ImportActor, row: UserCsvRow, existing: ExistingAccount, siteId: string | undefined): Promise<string[]> {
  const refusal = actOnRefusal(actor, toAuthorityTarget({ ...existing, deletedAt: existing.deletedAt ?? null }));
  if (refusal) throw new Error(refusal);
  const data = profileData(row, siteId);
  const warnings: string[] = [];
  const unchanged = [
    row.name !== existing.name ? "name" : null,
    row.role !== existing.role.name ? "role" : null,
    row.status && row.status !== existing.status ? "status" : null
  ].filter(Boolean);
  if (unchanged.length) warnings.push(`The ${unchanged.join(", ")} in the file differ but were not changed: an import only fills in details. Use Edit for those.`);
  if (row.password) warnings.push("Password ignored for an existing person: use Reset password.");
  if (Object.keys(data).length === 0) return warnings;
  try {
    await prisma.user.update({ where: { id: existing.id }, data, select: { id: true } });
  } catch (error) {
    throw uniqueClash(error, row);
  }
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
    const found = await prisma.user.findUnique({ where: { email: check.row.email }, select: { ...AUTHORITY_TARGET_SELECT, name: true } });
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

  const results: ImportResult[] = [];
  const emailToId = new Map<string, string>();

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
        warnings.push(...(await updateImportedUser(actor, row, existing, siteId)));
        emailToId.set(row.email.toLowerCase(), existing.id);
        results.push({ row: i, email, success: true, action: "updated", userId: existing.id, ...(warnings.length ? { warnings } : {}) });
        return;
      }
      const user = await createImportedUser(actor, row, roleByName, siteId);
      emailToId.set(row.email.toLowerCase(), user.id);
      results.push({ row: i, email, success: true, action: "created", userId: user.id, ...(warnings.length ? { warnings } : {}) });
    } catch (error) {
      fail((error as Error).message);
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
    } catch (error) {
      result.error = `${result.action === "updated" ? "Details saved" : "User created"}, but manager link failed: ${(error as Error).message}`;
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
    role: z.string().optional(),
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
 * account, or dropping a role you hold), and anyone, from the workspace's last active super admin.
 * Echoing your own unchanged role and ACTIVE status back — which the edit dialog always does — is
 * neither, and passes.
 */
async function assertPatchKeepsAccess(
  actor: { id: string; role: string },
  target: AuthorityTarget,
  after: { heldRoles: RoleName[] | null; status?: string }
): Promise<void> {
  if (after.status && after.status !== "ACTIVE") assertNotSelfLockout(actor, target.id, "deactivate");
  const dropsARole = after.heldRoles !== null && target.heldRoles.some((role) => !after.heldRoles!.includes(role));
  if (dropsARole) assertNotSelfLockout(actor, target.id, "demote");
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
};

/**
 * Department, employee ID and phone from a create or PATCH body, by the CSV's own rules
 * (user-csv.service.ts#cleanProfileFields): 422 with the CSV's message when a value is bad, 409 when
 * the employee ID already belongs to someone else (the column is unique, as the import enforces).
 * Only fields present in the body come back; an empty value clears.
 */
async function checkedProfileFields(body: Record<string, unknown>, targetId: string | null) {
  const { data, errors } = cleanProfileFields(body);
  if (errors.length) throw new AppError(422, errors.join(" "));
  if (data.employeeCode) {
    const holder = await prisma.user.findFirst({
      where: { employeeCode: data.employeeCode, ...(targetId ? { id: { not: targetId } } : {}) },
      select: { id: true }
    });
    if (holder) throw new AppError(409, `Employee ID "${data.employeeCode}" is already used by someone else.`);
  }
  return data;
}

/** A race past checkedProfileFields' lookup still lands on the unique index: same 409, not a 500. */
function employeeCodeClash(e: unknown, code: string | null | undefined): unknown {
  return isUniqueViolation(e) && code ? new AppError(409, `Employee ID "${code}" is already used by someone else.`) : e;
}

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

/** Never a birthday in the audit row: it is read far more widely than a profile. */
function auditablePatch(body: Record<string, unknown>): Record<string, unknown> {
  if (!("dateOfBirth" in body)) return body;
  const { dateOfBirth, ...rest } = body;
  return { ...rest, dateOfBirthSet: Boolean(dateOfBirth) };
}

/** 7.0.0: join date (any user manager) and birthday (super admins only: the birth year is private). */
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
  if (req.body.role) assertMayGrant(req.user!, [req.body.role]);

  const newHeldRoleNames = heldRolesAfterPatch(target.heldRoles, req.body);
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
  if ("managerId" in req.body) {
    // Only a CHANGE is checked: the edit dialog sends the current manager back on every save, and
    // refusing that because the manager was deactivated since would block fixing a typo in a name.
    if (req.body.managerId && req.body.managerId !== row.managerId) await assertValidManager(targetId, req.body.managerId);
    data.managerId = req.body.managerId ?? null;
  }

  const user = await prisma.user
    .update({ where: { id: targetId }, data, include: { role: true }, omit: { gender: false } })
    .catch((e: unknown) => {
      throw employeeCodeClash(e, data.employeeCode);
    });
  if (newHeldRoleNames) await replaceHeldRoles(user.id, newHeldRoleNames);
  await audit(req.user!.id, "user.updated", "User", user.id, auditablePatch(req.body));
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
  res.json(withoutUserSecrets(user));
});

/** 7.0.0 celebrations fields for the edit dialog: join date; the full birthday for super admins only. */
userRouter.get("/:id/celebrations", async (req, res) => {
  res.json(await adminCelebrationFields(String(req.params.id), req.user!.role));
});

userRouter.delete("/:id", async (req, res) => {
  const id = String(req.params.id);
  const target = await loadAuthorityTarget(id);
  assertMayActOn(req.user!, target);
  assertNotSelfLockout(req.user!, id, "delete");
  await assertNotLastSuperAdmin(target, { deleted: true });
  const deleted = await prisma.user.update({ where: { id }, data: { deletedAt: new Date(), status: "INACTIVE" } });
  // Removing somebody frees a seat, and a customer who is billed for people who left will
  // notice long before they mention it.
  await syncSeatsAfterChange();
  // And out of the "find my workspace" index, which is what workspace-directory.service.ts always
  // said happened here — so a departed person's address stops naming their former employer's
  // workspace to whoever holds that mailbox next. Deactivation keeps it: they may come back.
  await forgetWorkspaceMembership(requireTenantContext().orgId, deleted.email);
  // The bulk DELETE path (POST /bulk) already does this; the single-user route didn't, which
  // left the deleted person's Session rows alive and refreshable.
  await prisma.session.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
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
  await prisma.user.update({
    where: { id: String(req.params.id) },
    // Admin-known passwords are temporary by definition — prompt the person to pick their own.
    data: { passwordHash: await hashPassword(password), mustChangePassword: true }
  });
  // See the bulk RESET_PASSWORD case: a new hash on its own does not evict whoever prompted the
  // reset, so every session of the target ends here — including the one on their own phone.
  await prisma.session.updateMany({
    where: { userId: String(req.params.id), revokedAt: null },
    data: { revokedAt: new Date() }
  });
  await audit(req.user!.id, "user.password_reset", "User", String(req.params.id));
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
    select: { id: true, name: true, email: true, status: true, deletedAt: true }
  });
  if (!user || user.deletedAt) throw new AppError(404, "User not found");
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

/**
 * WHAT: making one account for somebody else (spec C6; HRMS plan 4b D6, D7). Four parts:
 *  - `prepareUserCreate`: every check `POST /users` ran, in the same order, with NO write. It also hashes the password.
 *  - `insertUserTx`: the writes (the User row with its notification preferences, its held roles, `user.created`),
 *    inside the CALLER's transaction.
 *  - `finishUserCreate`: after the commit. The seat sync, the "find my workspace" index, then the credential mail and
 *    its audit row. It NEVER throws: the account exists by then, and a 500 would tell the caller it does not.
 *  - `createUser`: the three around one transaction. `POST /users` (controllers/user.controller.ts) calls it.
 *
 * WHY: two callers create an account that a person will sign in to: `POST /users` (an admin, who may be shown a
 * temporary password) and HR's "Convert to employee" (plan 4b D9, which composes the first three inside its own
 * transaction and must never see or set a password). One copy of the checks means a seat, grant or email rule
 * cannot be fixed in one of them and missed in the other.
 *
 * THE ONE DELIBERATE CHANGE (D6): the User row, its held roles and the `user.created` audit row now commit TOGETHER.
 * Before, three separate statements ran, and a failure between them left an account with no held roles or no audit.
 * Everything else `POST /users` answers (status codes, messages, the response, the welcome mail) is unchanged; the
 * refusals only GAIN stable codes (USER_EMAIL_TAKEN, USER_EMAIL_DELETED, USER_EMPLOYEE_CODE_TAKEN, USER_SEAT_LIMIT),
 * so a caller such as conversion can map them to its own fixed text instead of relaying one that quotes input.
 *
 * DELIBERATELY NOT MOVED here (each has its own batch, linking or provisioning rules): the CSV import
 * (user.controller.ts#createImportedUser), SCIM provisioning (scim.controller.ts), join-request approval
 * (join-request.service.ts), agent identities (agent-identity.ts) and sign-up/SSO accounts (auth.service.ts).
 *
 * PERSONAL DATA: no log line here names an email address; the set-password-link path logs the user id and an error
 * code only. The welcome path keeps its existing `[user.welcome]` line (sendWelcomeEmail), unchanged.
 */
import type { Prisma } from "@prisma/client";
import type { AccountType, EmploymentTypeKey, RoleName } from "@timesheet/shared";
import { controlPrisma } from "../config/control-prisma.js";
import { prisma } from "../config/prisma.js";
import { requireTenantContext } from "../config/tenant-context.js";
import { AppError } from "../middleware/error.js";
import { errorCodeOf } from "../utils/error-code.js";
import { assertPasswordPolicy } from "../utils/password-policy.js";
import { generateTempPassword, hashPassword, opaqueToken } from "../utils/security.js";
import { withoutUserSecrets } from "../utils/user-secrets.js";
import { newAccountType } from "./account-type.service.js";
import { audit, auditTx } from "./audit.service.js";
import { templates } from "./mail-templates.js";
import { dispatchTransactional } from "./notify.service.js";
import { passwordSignInRefused } from "./password-sign-in.js";
import { assertValidManager } from "./reporting-line.service.js";
import { assertSeatAvailable, syncSeatsAfterChange, type SeatHeadroom } from "./seats.service.js";
import { issueSetPasswordLink } from "./set-password-link.service.js";
import { ACTOR_TX, lockActor, noteSignIn, orBusy, type Actor } from "./sign-in-people.js";
import { cleanProfileFields } from "./user-csv.service.js";
import { assertMayGrant } from "./user-authority.service.js";
import { rememberWorkspaceMembership, tenantBaseUrl } from "./workspace-directory.service.js";

/* ------------------------------------------------------------------ *
 * The contract
 * ------------------------------------------------------------------ */

export interface UserCreateActor {
  id: string;
  role: string;
}

export interface CreateUserInput {
  name: string;
  email: string;
  role: RoleName;
  roles?: RoleName[];
  password?: string;
  managerId?: string | null;
  designation?: string | null;
  department?: string | null;
  employeeCode?: string | null;
  phoneNumber?: string | null;
  faceVerificationRequired?: boolean;
  githubUsername?: string | null;
  /** C6 additions. joinDate YYYY-MM-DD; siteId an existing AttendanceSite (422 USER_SITE_INVALID "Choose a site from the list."). */
  joinDate?: string | null;
  siteId?: string | null;
  employmentType?: EmploymentTypeKey | null;
  /** Absent: an employee. EXTERNAL is a super admin's choice; SYSTEM is never one (account-type.service.ts). */
  accountType?: AccountType;
}

/**
 * `allowedRoles: ANY_ROLE` says, on purpose, "every role the actor may grant" (POST /users). There is no default: a
 * caller that forgets the option does not compile, so the service is never open by accident.
 */
export const ANY_ROLE = "ANY_ROLE" as const;

export interface CreateUserOptions {
  /** REQUIRED. D4/C6: any role (or roles entry) outside this list -> 403 USER_ROLE_NOT_ALLOWED "This account can only be
   *  created as an Employee." `ANY_ROLE` leaves the grant rules (assertMayGrant) as the only limit. */
  allowedRoles: readonly RoleName[] | typeof ANY_ROLE;
  credential: "temporary-password" | "set-password-link";
  /** The seat refusal's text, when the caller has its own wording (POST /users does). The status and code stay. */
  seatMessage?: (headroom: SeatHeadroom) => string;
}

/** The User row's data, minus what `insertUserTx` adds (notification preferences). */
type UserCreateData = Omit<Prisma.UserUncheckedCreateInput, "notificationPreference">;

/**
 * The checked, ready-to-write account. OPAQUE to callers: built only by `prepareUserCreate`, read only by
 * `insertUserTx` and `finishUserCreate` (`withEmployeeCode` sets a late code). It holds the generated password (temporary mode only) and never leaves the API.
 */
export interface PreparedUserCreate {
  readonly data: Readonly<UserCreateData>;
  readonly heldRoles: readonly RoleName[];
  readonly employeeCode: string | null;
  readonly generatedPassword: string | null;
  readonly credential: CreateUserOptions["credential"];
}

export interface FinishResult {
  welcomeEmail: { sent: boolean; status: string | null; errorMessage: string | null; emailLogId: string | null };
}

type CreatedUser = { id: string; name: string; email: string };

/* ------------------------------------------------------------------ *
 * Refusals (status and text exactly as POST /users always answered; the codes are new)
 * ------------------------------------------------------------------ */

const rolesSuperAdminOnly = () => new AppError(403, "Only a super admin can grant more than one role.");
const activeRoleNotGranted = () => new AppError(422, "The active role must be one of the granted roles.");
const passwordNotAllowed = () =>
  new AppError(422, "This account's owner chooses the password through the emailed link, so none can be set here.", { code: "USER_PASSWORD_NOT_ALLOWED" });
const roleNotAllowed = () => new AppError(403, "This account can only be created as an Employee.", { code: "USER_ROLE_NOT_ALLOWED" });
const emailTaken = () => new AppError(409, "A user with this email already exists.", { code: "USER_EMAIL_TAKEN" });
const emailDeleted = () =>
  new AppError(409, "This email belongs to a deleted account (kept for audit history), so it can't be reused.", { code: "USER_EMAIL_DELETED" });
/** Quotes the code the ADMIN typed, as it always has. Conversion maps the code to its own fixed text (plan 4b D8). */
const employeeCodeTaken = (code: string) =>
  new AppError(409, `Employee ID "${code}" is already used by someone else.`, { code: "USER_EMPLOYEE_CODE_TAKEN" });
const siteInvalid = () => new AppError(422, "Choose a site from the list.", { code: "USER_SITE_INVALID" });
const joinDateInvalid = () => new AppError(422, "Enter a real date.", { code: "USER_JOIN_DATE_INVALID" });
const employmentTypeInvalid = () => new AppError(422, "Choose an employment type from the list.", { code: "USER_EMPLOYMENT_TYPE_INVALID" });

const EMPLOYMENT_TYPES: readonly EmploymentTypeKey[] = ["FULL_TIME", "PART_TIME", "CONTRACT", "INTERN"];
/** As long as a join-request approval's link (join-request.service.ts#SET_PASSWORD_TTL_MS): an invite can sit in an inbox over a weekend. */
const INVITE_LINK_TTL_MS = 72 * 60 * 60 * 1000;

const isUniqueViolation = (error: unknown) => (error as { code?: unknown } | null)?.code === "P2002";

/* ------------------------------------------------------------------ *
 * Helpers shared with PATCH /users and the bulk routes (exported, imported back by user.controller.ts)
 * ------------------------------------------------------------------ */

/**
 * The welcome mail with no credential in it (the admin hands the temporary password over themselves). Used by
 * POST /users (through finishUserCreate), the bulk RESEND_WELCOME action, the CSV import and /:id/resend-welcome.
 */
export async function sendWelcomeEmail(user: CreatedUser) {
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
 * write; pass the caller's transaction as `db` so one transaction covers both (PATCH and insertUserTx do).
 */
export async function replaceHeldRoles(userId: string, roleNames: readonly RoleName[], db: Prisma.TransactionClient = prisma) {
  const roleRows = await db.role.findMany({ where: { name: { in: [...roleNames] } }, select: { id: true } });
  await db.userRole.deleteMany({ where: { userId } });
  await db.userRole.createMany({ data: roleRows.map((r) => ({ userId, roleId: r.id })) });
}

/**
 * Department, employee ID and phone from a create or PATCH body, by the CSV's own rules
 * (user-csv.service.ts#cleanProfileFields): 422 with the CSV's message when a value is bad, 409 when
 * the employee ID already belongs to someone else (the column is unique, as the import enforces).
 * Only fields present in the body come back; an empty value clears.
 */
export async function checkedProfileFields(body: Record<string, unknown>, targetId: string | null) {
  const { data, errors } = cleanProfileFields(body);
  if (errors.length) throw new AppError(422, errors.join(" "));
  if (data.employeeCode) {
    const holder = await prisma.user.findFirst({
      where: { employeeCode: data.employeeCode, ...(targetId ? { id: { not: targetId } } : {}) },
      select: { id: true }
    });
    if (holder) throw employeeCodeTaken(data.employeeCode);
  }
  return data;
}

/** A race past checkedProfileFields' lookup still lands on the unique index: same 409, not a 500. */
export function employeeCodeClash(e: unknown, code: string | null | undefined): unknown {
  return isUniqueViolation(e) && code ? employeeCodeTaken(code) : e;
}

/**
 * The index a P2002 names, or null when it names none. Prisma puts the columns in meta.target; through the MariaDB
 * driver adapter the index is in meta.driverAdapterError.cause.constraint (the 4a rule, run.service.ts). Names only,
 * never the message (it quotes the value).
 */
function uniqueIndexOf(error: unknown): "email" | "employeeCode" | "other" | null {
  const meta = (error as { meta?: { target?: unknown; driverAdapterError?: { cause?: { constraint?: { index?: unknown; fields?: unknown } } } } }).meta;
  const constraint = meta?.driverAdapterError?.cause?.constraint;
  const names = [meta?.target, constraint?.index, constraint?.fields].flat().filter((v): v is string => typeof v === "string");
  if (names.length === 0) return null;
  if (names.some((name) => name === "employeeCode" || name === "User_employeeCode_key")) return "employeeCode";
  if (names.some((name) => name === "email" || name === "User_email_key")) return "email";
  return "other";
}

/* ------------------------------------------------------------------ *
 * The C6 additions (only when the caller passes them; POST /users never does)
 * ------------------------------------------------------------------ */

function checkedJoinDate(value: string | null | undefined): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw joinDateInvalid();
  const day = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== value) throw joinDateInvalid();
  return day;
}

async function checkedSite(siteId: string | null | undefined): Promise<string | null | undefined> {
  if (siteId === undefined || siteId === null) return siteId;
  if (typeof siteId !== "string" || !(await prisma.attendanceSite.findUnique({ where: { id: siteId }, select: { id: true } }))) throw siteInvalid();
  return siteId;
}

function checkedEmploymentType(value: EmploymentTypeKey | null | undefined): EmploymentTypeKey | null | undefined {
  if (value === undefined || value === null) return value;
  if (!EMPLOYMENT_TYPES.includes(value)) throw employmentTypeInvalid();
  return value;
}

/** Only the keys that are present, so an absent C6 field writes exactly what POST /users always wrote. */
function defined<T extends Record<string, unknown>>(fields: T): Partial<T> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as Partial<T>;
}

/* ------------------------------------------------------------------ *
 * The four parts
 * ------------------------------------------------------------------ */

/**
 * Every check POST /users runs, in its order, with NO write (D6). Refusals keep their status and message and gain the
 * codes USER_EMAIL_TAKEN, USER_EMAIL_DELETED (409), USER_EMPLOYEE_CODE_TAKEN (409), USER_SEAT_LIMIT (402).
 */
export async function prepareUserCreate(actor: UserCreateActor, input: CreateUserInput, options: CreateUserOptions): Promise<PreparedUserCreate> {
  // The `roles` array's shape: super-admin-only, and it must contain the active `role` (POST /users' first two
  // refusals, moved here unchanged so every caller gets them).
  if (input.roles && actor.role !== "SUPER_ADMIN") throw rolesSuperAdminOnly();
  if (input.roles && !input.roles.includes(input.role)) throw activeRoleNotGranted();
  const heldRoles: RoleName[] = input.roles ?? [input.role];
  const allowed = options.allowedRoles;
  if (allowed !== ANY_ROLE && ![input.role, ...heldRoles].every((role) => allowed.includes(role))) throw roleNotAllowed();
  // A set-password-link account has no password anybody types: refused, never checked and then discarded.
  if (options.credential === "set-password-link" && input.password !== undefined) throw passwordNotAllowed();
  // `roles` is super-admin-only (the route checks it); the plain `role` is not, so every role named is checked:
  // SUPER_ADMIN only by a super admin, HR and HR_ADMIN by their own grantors and with the plan's HRMS core.
  await assertMayGrant(actor, [input.role, ...(input.roles ?? [])], { id: null });
  // An admin-TYPED password meets the same policy a person's own does (it is temporary, but whoever signs in first
  // chooses the real one, so a guessable temporary password is an open door until its owner uses it).
  if (input.password) assertPasswordPolicy(input.password, { email: input.email });
  const accountType = newAccountType(actor, input.accountType);
  // Plan-tier seat enforcement, re-checked on every creation (not cached), counting the population billed.
  await assertSeatAvailable(1, options.seatMessage).catch((error: unknown) => {
    throw error instanceof AppError && error.statusCode === 402 ? new AppError(402, error.message, { code: "USER_SEAT_LIMIT" }) : error;
  });

  // Explicit duplicate check instead of letting the unique index throw: the soft-delete case is genuinely
  // non-obvious to the admin, as the colliding account is invisible in every list.
  const existing = await prisma.user.findUnique({ where: { email: input.email }, select: { deletedAt: true } });
  if (existing) throw existing.deletedAt ? emailDeleted() : emailTaken();

  const role = await prisma.role.findUniqueOrThrow({ where: { name: input.role } });
  // Exists, not deleted, and ACTIVE — the same rule PATCH and the CSV import apply.
  if (input.managerId) await assertValidManager(null, input.managerId);
  const profileFields = await checkedProfileFields(input as unknown as Record<string, unknown>, null);
  const c6 = defined({
    joinDate: checkedJoinDate(input.joinDate),
    siteId: await checkedSite(input.siteId),
    employmentType: checkedEmploymentType(input.employmentType)
  });

  // temporary-password: the typed one, or a generated one returned ONCE (stored nowhere in plaintext).
  // set-password-link: a random token nobody is shown, hashed and discarded (join-request.service.ts does the same);
  // the person sets their own through the mailed link, so there is nothing to change at first sign-in.
  const linkCredential = options.credential === "set-password-link";
  const generatedPassword = linkCredential || input.password ? null : generateTempPassword();
  const passwordHash = await hashPassword(linkCredential ? opaqueToken() : (input.password || generatedPassword!));

  return {
    data: {
      name: input.name,
      email: input.email,
      roleId: role.id,
      status: "ACTIVE",
      accountType,
      passwordHash,
      // The admin knows a temporary password; the person it belongs to should not keep it (prompted, never forced).
      mustChangePassword: !linkCredential,
      managerId: input.managerId ?? undefined,
      designation: input.designation ?? undefined,
      faceVerificationRequired: input.faceVerificationRequired ?? undefined,
      githubUsername: input.githubUsername ?? undefined,
      ...profileFields,
      ...c6
    },
    heldRoles,
    employeeCode: profileFields.employeeCode ?? null,
    generatedPassword,
    credential: options.credential
  };
}

/** The same account with this employee code, for a caller that only knows the code inside its transaction (conversion's automatic
 *  codes). The code's format is checked; whether it is free is the caller's check, and the unique index has the last word. */
export function withEmployeeCode(prepared: PreparedUserCreate, code: string): PreparedUserCreate {
  const { data, errors } = cleanProfileFields({ employeeCode: code });
  if (errors.length || !data.employeeCode) throw new AppError(422, errors.join(" ") || "Enter an employee ID.");
  return { ...prepared, data: { ...prepared.data, employeeCode: data.employeeCode }, employeeCode: data.employeeCode };
}

/**
 * Inside the caller's transaction: User (+ notificationPreference), held roles, auditTx user.created. Returns the
 * created row (every scalar: strip it with withoutUserSecrets before it leaves the API). A P2002 maps to
 * the employee-code or email 409 by its index (meta.target or meta.driverAdapterError.cause.constraint.index); one
 * that names no index is the employee-code 409 when a code was sent (POST /users' rule since before the extraction);
 * anything else is rethrown. `strictIndex: true` (conversion, plan 4b D9) drops that fallback: a P2002 that names no
 * index is rethrown as it is, for the caller to treat as contention.
 */
export async function insertUserTx(tx: Prisma.TransactionClient, prepared: PreparedUserCreate, actor: Actor, options: { strictIndex?: boolean } = {}) {
  // Whoever makes the account is asked again first: signed out meanwhile, or with another role now, they make none.
  const by = await (await lockActor(tx, actor, [], prepared.data.managerId ? [prepared.data.managerId] : []))();
  const user = await tx.user.create({ data: { ...prepared.data, notificationPreference: { create: {} } } }).catch((error: unknown) => {
    if (!isUniqueViolation(error)) throw error;
    const index = uniqueIndexOf(error);
    if (index === "email") throw emailTaken();
    const codeIndex = index === "employeeCode" || (index === null && !options.strictIndex);
    if (codeIndex && prepared.employeeCode) throw employeeCodeTaken(prepared.employeeCode);
    throw error;
  });
  await replaceHeldRoles(user.id, prepared.heldRoles, tx);
  await noteSignIn(tx, by, "CREATED", { ofId: user.id });
  // Typed by whoever makes the account, or shown to them.
  if (prepared.credential === "temporary-password") await noteSignIn(tx, by, "PASSWORD", { ofId: user.id });
  await auditTx(tx, actor.id, "user.created", "User", user.id);
  return user;
}

/** The workspace's display name for the invite, from the control plane. */
async function workspaceName(orgId: string): Promise<string> {
  const org = await controlPrisma.organization.findUnique({ where: { id: orgId }, select: { name: true } });
  return org?.name ?? "TimeSphere";
}

/**
 * D7: the `user.invite` mail. A workspace that accepts passwords gets a single-use 72-hour set-password link; one that
 * signs in through SSO only gets the sign-in page, and no link is issued at all (an unused credential is still one).
 * Sensitive: the body carries a live link, so it stays out of EmailLog bodies and the super-admin BCC.
 */
export async function sendInviteEmail(user: CreatedUser): Promise<MailOutcome> {
  // Logs say which step failed, by user id and error code only: never the address, never the SMTP text.
  let vars: { name: string; workspaceName: string; actionUrl: string; actionLabel: string };
  try {
    vars = await inviteVars(user);
  } catch (error) {
    console.error(`[user.invite] mail NOT attempted for user ${user.id} (workspace, sign-in policy or link failed): ${errorCodeOf(error)}`);
    return { ok: false, status: "NOT_ATTEMPTED" };
  }
  let result: MailOutcome;
  try {
    result = await dispatchTransactional({
      to: user.email,
      templateKey: "user.invite",
      vars,
      fallback: { subject: `Your ${vars.workspaceName} account is ready`, html: templates.userInvite(vars) },
      sensitive: true
    });
  } catch (error) {
    console.error(`[user.invite] mail send FAILED for user ${user.id}: ${errorCodeOf(error)}`);
    return { ok: false, status: null };
  }
  if (result.ok) console.info(`[user.invite] sent for user ${user.id} (emailLogId=${result.emailLogId})`);
  else console.warn(`[user.invite] mail send FAILED for user ${user.id}: ${result.status}`);
  return result;
}

type MailOutcome = { ok: boolean; status: string | null; errorMessage?: string; emailLogId?: string };

/** What the invite says and links to (D7). Throws when the control plane or the link store fails: nothing is mailed then. */
async function inviteVars(user: CreatedUser) {
  const { orgId } = requireTenantContext();
  const name = await workspaceName(orgId);
  const ssoOnly = await passwordSignInRefused(orgId);
  const actionUrl = ssoOnly ? `${tenantBaseUrl()}/login` : await issueSetPasswordLink(user, INVITE_LINK_TTL_MS);
  const actionLabel = ssoOnly ? "Sign in with your company account" : "Choose your password";
  return { name: user.name, workspaceName: name, actionUrl, actionLabel };
}

const MAIL_NOT_SENT = "The email could not be sent.";

/**
 * After the commit. NEVER throws: every failure is logged by user id and error code and reported in the result.
 * The credential mail follows `prepared.credential`: the welcome mail (temporary-password) or user.invite.
 */
export async function finishUserCreate(prepared: PreparedUserCreate, user: CreatedUser, actorId: string): Promise<FinishResult> {
  // The billed seat count follows the real one (seats.service.ts).
  try {
    await syncSeatsAfterChange();
  } catch (error) {
    console.error(`[user.create] seat sync after creating ${user.id} failed: ${errorCodeOf(error)}`);
  }
  // In the "find my workspace" index from today, not from their first sign-in, by which point they no longer need it.
  try {
    await rememberWorkspaceMembership(requireTenantContext().orgId, user.email);
  } catch (error) {
    console.error(`[user.create] workspace membership for ${user.id} failed: ${errorCodeOf(error)}`);
  }

  const invite = prepared.credential === "set-password-link";
  let welcomeEmail: FinishResult["welcomeEmail"];
  try {
    const result = invite ? await sendInviteEmail(user) : await sendWelcomeEmail(user);
    welcomeEmail = { sent: result.ok, status: result.status, errorMessage: result.errorMessage ?? null, emailLogId: result.emailLogId ?? null };
  } catch (error) {
    console.error(`[user.${invite ? "invite" : "welcome"}] mail for ${user.id} failed: ${errorCodeOf(error)}`);
    welcomeEmail = { sent: false, status: null, errorMessage: MAIL_NOT_SENT, emailLogId: null };
  }

  // The invite never reports the SMTP reply (it can quote the address): a failure is the fixed text.
  if (invite && !welcomeEmail.sent) welcomeEmail = { ...welcomeEmail, errorMessage: MAIL_NOT_SENT };

  try {
    await audit(actorId, welcomeEmail.sent ? "user.welcome_sent" : "user.welcome_failed", "User", user.id, mailAuditMetadata(invite, welcomeEmail));
  } catch (error) {
    console.error(`[user.create] mail audit for ${user.id} failed: ${errorCodeOf(error)}`);
  }
  return { welcomeEmail };
}

/** The welcome path records the reason as it always did; the invite path records the template and status only. */
function mailAuditMetadata(invite: boolean, mail: FinishResult["welcomeEmail"]): object | undefined {
  if (invite) return { template: "user.invite", status: mail.status };
  return mail.errorMessage ? { error: mail.errorMessage } : undefined;
}

/**
 * prepare + one transaction (insertUserTx) + finish: the POST /users path. Returns the created row without its secrets,
 * the generated password (temporary mode with no typed password; null otherwise) and the mail result.
 */
export async function createUser(actor: UserCreateActor, input: CreateUserInput, options: CreateUserOptions) {
  const prepared = await prepareUserCreate(actor, input, options);
  const user = await prisma.$transaction((tx) => insertUserTx(tx, prepared, actor), ACTOR_TX).catch(orBusy("Someone else is changing accounts right now. Try again."));
  const { welcomeEmail } = await finishUserCreate(prepared, user, actor.id);
  // Secrets stripped (utils/user-secrets.ts): create returns every scalar, and the bcrypt hash has no business in a browser.
  return { user: withoutUserSecrets(user), generatedPassword: prepared.generatedPassword, welcomeEmail };
}

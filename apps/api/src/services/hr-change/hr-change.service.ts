/**
 * WHAT: the HR maker-checker engine (spec 3.2 and section 6 S2, S3, S7; plan 1b Tasks 4-5). A
 * sensitive HR change is never written directly: one person (the maker) asks for it here, and a
 * second person (the checker) approves it before the module's handler applies it.
 *
 * THE RULES:
 *   - The checker is never the maker and never the subject, whatever roles they hold or which one
 *     is active. Eligibility counts HELD roles (User.roleId plus UserRole), never the active role
 *     (S2): eligibility.ts#checkerVerdict, the only copy of the rule.
 *   - A super admin decides only as the single-HR fallback: HrmsSettings.checkerFallbackToSuperAdmin
 *     is on AND no other active human holds a non-super-admin role granted hr:approve (S2).
 *   - HR approvals never consult approval delegations (S2): an absent HR admin's work is not
 *     handed to whoever covers their timesheets.
 *   - At most one PENDING request per (kind, subject, field), enforced by the unique `pendingKey`
 *     column, which every decision clears (S7). A concurrent duplicate loses on the index (P2002)
 *     and gets 409 HR_REQUEST_PENDING.
 *   - Values are sealed (S3, D5): the payload is encrypted with the HR field cipher under AAD
 *     {orgId, "HrChangeRequest", id, "payload"}, the before value under field "before", and only
 *     masked copies are stored in clear, so lists never decrypt. orgId always comes from
 *     requireTenantContext(), never from input. Audit metadata carries masked values only.
 *   - A handler's warning FLAG (plan 2 D10) is a fixed code, served only to callers holding
 *     hr:approve (to a maker it would say whether a value is on a colleague's record). A handler's
 *     matchIndex is stored as `matchIdx` (a blind index, never served, cleared with pendingKey) so a
 *     clash between two people's PENDING requests flags both; approve recomputes the flag under its
 *     locks and refuses an unflagged request that now clashes (409 HR_FLAG_CHANGED, flag committed).
 *   - A request nobody else could approve is refused at creation (D7, 409 HR_NO_CHECKER) instead
 *     of being left to expire.
 *   - Create and approve need the handler's module enabled (D9); list, reveal, reject and cancel do
 *     not, so data stays readable and closable after a downgrade.
 *   - No production handler exists in 1b (D1) and there is no generic create route: modules from
 *     phase 2 on register a handler (handlers/index.ts) and call createHrChangeRequest from their
 *     own routes.
 *   - Decisions (Task 5) lock the subject's and the checker's User rows in ascending id order, then
 *     the HrChangeRequest row (D10), then, only for a super-admin fallback decision, share-lock the
 *     HrmsSettings row (N6). The checker is judged on facts read under those locks, and the status
 *     flips with a conditional update on PENDING (pendingKey cleared), so a double approve applies
 *     once: the loser gets 409 HR_REQUEST_DECIDED and writes nothing. The apply and its audit row
 *     share that transaction. Approve also re-checks the payload hash (S2) and refuses when the
 *     value being replaced changed since the request was made (N5, HR_BEFORE_CHANGED).
 *   - Create and every decision run at READ COMMITTED (HR_TX_OPTIONS), so facts read after a lock
 *     is granted are the committed ones, not a snapshot from before the wait. Create locks the
 *     subject's and the maker's User rows first too, in one ascending-id statement (D10 order). A
 *     create or decision lost to lock contention (deadlock, lock wait or transaction timeout) is 409
 *     HR_REQUEST_BUSY; a handler fault is 500 HR_APPLY_FAILED, logged by code only, since a driver's
 *     message can quote the value.
 *   - Reveal (hr:sensitive:view, any status) is audited as hr.change_revealed without values, and
 *     the audit row is written before the values are returned. Lists, views and the expiry sweep never
 *     read the sealed columns; approve and reveal ask for them by name (N3).
 *   - CANONICAL IDS (B1): User.id is utf8mb4_unicode_ci, so a lookup by "SUBJECT" finds "subject".
 *     Every id the engine compares, stores, keys or audits is the one the DATABASE returned
 *     (activePerson), never the string a caller sent; set exclusions compare with sameUserId, the
 *     way the database does. A raw id would let a maker make the subject count as "another
 *     checker", dodge the pending key, or slip past a handler's self-rule.
 *   - A PENDING row past expiresAt that the daily sweep has not reached yet is expired (pendingKey
 *     cleared, hr.change_expired audited) by the create that needs its key (S1), so it never blocks
 *     a new request for up to a day.
 *   - A handler's viewPermission (plan 3a Task 7; DOCUMENT_PURGE: hr:documents:sensitive) hides its
 *     kind from a caller whose active role lacks that key, except the requests they made: no inbox
 *     row or count (hrChangeVisibilityWhere, ANDed into every list query), the same 404 as an unknown
 *     id on view, reveal and every decision (maySee), nothing on the subject's list or in the "any
 *     requests" hint, and the requested notice goes only to checkers whose roles hold the key. Its
 *     checkers are only the roles granted hr:approve AND that key (loadCheckerPool's viewKey): the
 *     HR_NO_CHECKER refusal, every verdict (decision and view), the waiting scope and the notice all
 *     count that pool, so a role that approves but cannot see the kind never blocks the fallback.
 *   - Plan 5 D4, generalised by plan 6 D5: a request of an HR_SUBJECT_HIDDEN_KINDS kind (the two
 *     probation kinds and EXIT_INITIATE, NOTICE_WAIVE, LWD_CHANGE, FNF_SIGNOFF, RETENTION_ERASE) about
 *     the caller that they did not make is hidden from them whatever their keys, exactly as a hidden
 *     kind is: no inbox row or count (hrOwnHiddenWhere), the same 404 on view, reveal and every decision
 *     (maySee), and not in the "any requests" hint.
 *   - A handler's allowInactiveSubject (plan 3a Task 7; DOCUMENT_PURGE) lets the SUBJECT be a
 *     deactivated or pending-verification human (never a deleted user or an agent); the maker and the
 *     checker are always active humans. allowDeletedSubject (plan 6 D10; RETENTION_ERASE), only with
 *     allowInactiveSubject, also lets the subject be a DELETED human: never an agent.
 *   - Plan 6 D11: a request whose details the retention erase removed (erasedAt set) answers 409
 *     HR_REQUEST_ERASED on view and reveal, and its list row shows "Erased" for both masks.
 *   - A handler's assertAvailable (plan 5 D7; PROBATION_EXTEND) runs on create and approve right after
 *     the module gate, before any transaction or lock: an AppError refuses, anything else is 500
 *     HR_APPLY_FAILED, logged by code. Reject, cancel, reveal and the expiry sweep never call it, so a
 *     request stays closable. A handler's afterApproved runs once after an approval COMMITS, through
 *     runInBackground, with the canonical ids, the payload parsed in the decision transaction and the
 *     value it replaced; a throw is logged by request id and code and never reaches the caller. Never
 *     for a rejected, flagged or failed approval. Without either hook a handler behaves as in 1b.
 *   - onClosed (HR document changes R8; DOCUMENT_CHANGE): a handler's clean-up when its request closes WITHOUT an approval, in the
 *     same transaction, after the flip: reject, cancel and expireRow (so all three expire paths). It gets ids only. Can it deadlock?
 *     DOCUMENT_CHANGE's updates one proposed HrDocument row by its primary key. Reject, cancel and approve hold User rows, then the
 *     request row, then the document row; an expiry holds the request row, then that same document row. Nobody holds a document row
 *     and then waits for a PENDING request's row, so there is no cycle: the loser of the request row waits holding User rows only,
 *     and an expiry never asks for one.
 *   - Plan 7 D5, WORKSPACE SCOPE (registry.ts; PAYROLL_REOPEN): a workspace handler's requests have no
 *     person subject. subjectUserId is HR_WORKSPACE_SUBJECT_ID ("workspace", never a User id). Create
 *     skips the subject lookup and locks only the maker's row; a decision locks the maker's and the
 *     checker's rows (never a subject's); no subject or fraud notice goes; the view's subject is
 *     HR_WORKSPACE_SUBJECT_REF with scope "workspace"; listSubjectHrChanges never returns one. A
 *     person-scope request naming the workspace id is 404 HR_SUBJECT_NOT_FOUND.
 *   - Plan 7 D5, refuseChecker: a handler's own refusal of a would-be checker, after checkerVerdict. In
 *     approve it runs under the locks on the payload parsed there (403 with its code). In a view it
 *     needs the payload too, so for a PENDING row of such a kind (and only those) the view opens the
 *     sealed payload SERVER-SIDE (checkerRefusals): the payload itself is never served, and any failure
 *     (no keys, a damaged row, a throwing handler) fails closed (canDecide false). This is the one place
 *     a view reads a sealed column.
 *   - Gap fix B1 (2026-12-16), refused checkers and the S2 fallback: a regular checker the handler REFUSES
 *     for a request is not free to decide it, so it does not count as "someone else can decide". In
 *     create (who is told; 409 HR_NO_ELIGIBLE_CHECKER when the refusals leave nobody), in the views
 *     (canDecide; "waiting" adds the few such rows a fallback super admin can decide, judged row by
 *     row), and in approve and reject (lockAndJudge, under the locks, on the payload read there). The
 *     super admin still meets every rule (never the maker or subject, never refused by the handler, the
 *     setting share-locked) and the decision is stored and audited with viaFallback: true. A refusal
 *     the engine cannot trust (HR_CHECKER_UNVERIFIED) narrows nothing, so a faulty handler or an
 *     unreadable payload never opens the fallback. hrChangeDeciderSummary tells HR who can still decide.
 *
 * pendingKey FORMAT: "<kind>:<subjectUserId>:<field>" when that fits the column (191 characters);
 * otherwise "sha256:" + the hex SHA-256 of that same text (71 characters). Neither kind nor field
 * can contain ":" and a kind is upper-case, so the two forms can never collide, and the same
 * (kind, subject, field) always gives the same key. See hrPendingKey.
 */
import { createHash, randomUUID } from "node:crypto";
import { Prisma, type HrChangeKind, type HrChangeRequest } from "@prisma/client";
import { z } from "zod";
import {
  HR_CHANGE_TTL_DAYS,
  HR_SUBJECT_CHANGES_DAYS,
  HR_WORKSPACE_SUBJECT_REF,
  hrApprovalScopes,
  hrChangeKinds,
  isHrChangeFlag,
  permissions,
  resolveHeldRoles,
  type HrApprovalScope,
  type HrApprovalsList,
  type HrChangeFlag,
  type HrChangeRequestView,
  type HrChangeScope,
  type HrPersonRef,
  type HrRevealedValues,
  type HrSubjectChangeView,
  type RoleName
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { AppError } from "../../middleware/error.js";
import { decryptHrField, encryptHrField, getHrKeyRing, type HrAad, type HrKeyRing } from "../../utils/hr-crypto.js";
import { HR_SUBJECT_HIDDEN_KINDS } from "../../utils/hr-audit-visibility.js";
import { auditTx, type AuditProvenance } from "../audit.service.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { isHrLockContention } from "../../utils/lock-contention.js";
import { assertHrmsModuleEnabled, getHrmsSettings } from "../hrms-settings.service.js";
import { ACTIVE_PERSON_WHERE } from "../people-visibility.service.js";
import { checkerVerdict, sameUserId, type CheckerFacts } from "./eligibility.js";
import { noticeChangeDecided, noticeChangeRequested, noticeSubject, type NoticeOutcome, type NoticeRow } from "./notices.js";
import { openPayload, payloadHashMatches, sealPayload } from "./envelope.js";
import {
  hrChangeHandler,
  hrChangeKindsByViewPermission,
  hrChangeKindsHiddenFrom,
  type HrActor,
  type HrAfterApprovedContext,
  type HrChangeHandler,
  type HrCheckerRefusal,
  type HrLongApply,
  type HrMatchIndex
} from "./registry.js";
import { decisionNoteColumns, readDecisionNote } from "./decision-note.js";
import { HR_WORKSPACE_SUBJECT_ID, isWorkspaceSubject } from "./workspace-subject.js";
import { hrChangeKindsOff } from "../module-access-kinds.js";

export { isHrLockContention };

export const HR_CHANGE_ENTITY = "HrChangeRequest";

const SUPER_ADMIN: RoleName = "SUPER_ADMIN";
const DAY_MS = 24 * 60 * 60 * 1000;
const FIELD_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
const PENDING_KEY_MAX = 191;
/** User.id is VARCHAR(191): a longer "id" names nobody, so it is never looked up. */
const USER_ID_MAX = 191;
/** A mask made only of redaction characters shows nothing, even when the value is "X". */
const FULLY_REDACTED = /^[X*•]+$/u;
const FIELD_LABEL_MAX = 80;
const MASK_MAX = 120;
const REASON_MIN = 3;
const REASON_MAX = 500;

/** Active humans: not deactivated or deleted, not an AI agent, and ACTIVE (not awaiting verification). Requesters and approvers hold a
 *  role, so an external person counts here (EMPLOYEE_WHERE is for whom HR is about). */
const ACTIVE_HUMAN = ACTIVE_PERSON_WHERE;

type Db = Pick<typeof prisma, "role" | "user">;

/* ------------------------------------------------------------------ *
 * Keys and AAD
 * ------------------------------------------------------------------ */

/** The unique pending key (S7). Fits VARCHAR(191) always; see the header for the two forms. */
export function hrPendingKey(kind: HrChangeKind, subjectUserId: string, field: string): string {
  const plain = `${kind}:${subjectUserId}:${field}`;
  if (plain.length <= PENDING_KEY_MAX) return plain;
  return `sha256:${createHash("sha256").update(plain, "utf8").digest("hex")}`;
}

/** The AAD for one column of one request. The org is ALWAYS the tenant context's. */
export function hrChangeAad(id: string, field: "payload" | "before"): HrAad {
  return { orgId: requireTenantContext().orgId, entity: HR_CHANGE_ENTITY, id, field };
}

/* ------------------------------------------------------------------ *
 * Who can check
 * ------------------------------------------------------------------ */

interface CheckerPool {
  /** Roles granted hr:approve (and the pool's view key, when it has one). */
  approveRoleNames: string[];
  /** Active humans HOLDING a non-super-admin approve role. */
  regularIds: string[];
  /** Active humans holding SUPER_ADMIN and no regular approve role. */
  superAdminIds: string[];
}

/** The roles that can approve: granted hr:approve and, with `viewKey` (a handler's viewPermission, plan
 *  3a Task 7), that key too, so every name, id and super-admin classification in the pool means "can
 *  see AND approve this kind". A role that approves but cannot see a kind is no checker for it. */
function approveRoleWhere(viewKey: string | undefined): Prisma.RoleWhereInput {
  const grants = (key: string): Prisma.RoleWhereInput => ({ permissions: { some: { permission: { key } } } });
  return viewKey === undefined ? grants(permissions.HR_APPROVE) : { AND: [grants(permissions.HR_APPROVE), grants(viewKey)] };
}

async function loadCheckerPool(db: Db = prisma, viewKey?: string): Promise<CheckerPool> {
  const approveRoles = await db.role.findMany({ where: approveRoleWhere(viewKey), select: { id: true, name: true } });
  const regularRoleIds = new Set(approveRoles.filter((r) => r.name !== SUPER_ADMIN).map((r) => r.id));
  // N1: super admins count for the fallback only while SUPER_ADMIN is itself granted hr:approve.
  const superAdminRole = approveRoles.find((r) => r.name === SUPER_ADMIN) ?? null;
  const roleIds = approveRoles.map((r) => r.id);
  const pool: CheckerPool = { approveRoleNames: approveRoles.map((r) => r.name), regularIds: [], superAdminIds: [] };
  if (roleIds.length === 0) return pool;
  const holders = await db.user.findMany({
    where: { ...ACTIVE_HUMAN, OR: [{ roleId: { in: roleIds } }, { userRoles: { some: { roleId: { in: roleIds } } } }] },
    select: { id: true, roleId: true, userRoles: { select: { roleId: true } } },
    orderBy: { id: "asc" }
  });
  for (const holder of holders) {
    const held = new Set([holder.roleId, ...holder.userRoles.map((r) => r.roleId)]);
    if ([...held].some((id) => regularRoleIds.has(id))) pool.regularIds.push(holder.id);
    else if (superAdminRole && held.has(superAdminRole.id)) pool.superAdminIds.push(holder.id);
  }
  return pool;
}

/** `ids` minus every id in `excludeIds`, compared the way the database compares User.id (B1). */
function withoutIds(ids: readonly string[], excludeIds: readonly string[]): string[] {
  return ids.filter((id) => !excludeIds.some((x) => sameUserId(id, x)));
}

/**
 * Who could decide a request, by HELD role, active humans only, minus `excludeIds` (pass the maker
 * and the subject; any case). `regular` hold a non-super-admin approve role (HR_ADMIN today);
 * `superAdmins` hold SUPER_ADMIN and no regular approve role, and decide only through the fallback.
 * `viewKey`: a kind's viewPermission, for who could decide a request of that kind.
 */
export async function eligibleCheckerIds(excludeIds: readonly string[], viewKey?: string): Promise<{ regular: string[]; superAdmins: string[] }> {
  const pool = await loadCheckerPool(prisma, viewKey);
  return { regular: withoutIds(pool.regularIds, excludeIds), superAdmins: withoutIds(pool.superAdminIds, excludeIds) };
}

/** An active human as the database has them: the CANONICAL id (B1) and every role they HOLD (the
 *  active one plus UserRole rows). Null for an unknown id or anyone who is not an active human
 *  (N4): a deactivated HR admin holds nothing. */
interface ActivePerson {
  id: string;
  heldRoles: RoleName[];
}

/** `anyStatus` (a handler's allowInactiveSubject, for the SUBJECT only, plan 3a Task 7): any status, a
 *  deactivated or pending-verification human included; still never a deleted user or an AI agent.
 *  `includeDeleted` (a handler's allowDeletedSubject, plan 6 D10; only with anyStatus): a deleted human
 *  too. Never an AI agent. */
function personWhere(opts?: { anyStatus?: boolean; includeDeleted?: boolean }): Prisma.UserWhereInput {
  if (!opts?.anyStatus) return ACTIVE_HUMAN;
  return opts.includeDeleted ? { isAgent: false } : { deletedAt: null, isAgent: false };
}

async function activePerson(userId: unknown, db: Db = prisma, opts?: { anyStatus?: boolean; includeDeleted?: boolean }): Promise<ActivePerson | null> {
  if (typeof userId !== "string" || userId === "" || userId.length > USER_ID_MAX) return null;
  const user = await db.user.findFirst({
    where: { id: userId, ...personWhere(opts) },
    select: { id: true, role: { select: { name: true } }, userRoles: { select: { role: { select: { name: true } } } } }
  });
  if (!user) return null;
  return { id: user.id, heldRoles: resolveHeldRoles(user.role.name as RoleName, user.userRoles.map((r) => r.role.name as RoleName)) };
}

/* ------------------------------------------------------------------ *
 * The view (pure)
 * ------------------------------------------------------------------ */

/** One checker pool, as the view needs it. */
export interface HrCheckerPoolFacts {
  approveRoleNames: readonly string[];
  /** Active humans holding a non-super-admin approve role (unfiltered: the view subtracts per row). */
  regularCheckerIds: ReadonlySet<string>;
}

/** What the view needs to know about the caller, loaded once per call (never per row). Its own pool
 *  is hr:approve's, for every kind without a viewPermission. */
export interface CallerFacts extends HrCheckerPoolFacts {
  id: string;
  /** The ACTIVE role's permissions: hr:approve gates the buttons, hr:sensitive:view the reveal. */
  permissions: readonly string[];
  /** HELD roles, for the S2 rule. */
  heldRoles: readonly string[];
  fallbackOn: boolean;
  /** Plan 3a Task 7: per registered viewPermission, the pool of roles granted hr:approve AND that key,
   *  for the kinds it guards. A guarded kind whose pool is missing here has no checker (fail closed). */
  byViewKey?: ReadonlyMap<string, HrCheckerPoolFacts>;
}

const NO_CHECKERS: HrCheckerPoolFacts = { approveRoleNames: [], regularCheckerIds: new Set() };

/** The pool that judges a request of `kind`: the caller's own, or its viewPermission's (plan 3a Task 7). */
function poolForKind(caller: CallerFacts, kind: HrChangeKind): HrCheckerPoolFacts {
  const viewKey = hrChangeHandler(kind)?.viewPermission;
  if (viewKey === undefined) return caller;
  return caller.byViewKey?.get(viewKey) ?? NO_CHECKERS;
}

export type HrChangeRow = Pick<
  HrChangeRequest,
  | "id"
  | "kind"
  | "status"
  | "subjectUserId"
  | "makerId"
  | "checkerId"
  | "field"
  | "fieldLabel"
  | "reason"
  | "decisionNote"
  | "decisionNoteEnc"
  | "beforeMasked"
  | "afterMasked"
  | "payloadHash"
  | "viaFallback"
  | "flag"
  | "createdAt"
  | "decidedAt"
  | "expiresAt"
  | "erasedAt"
>;

/** The columns a view needs. Of the sealed ones (N3) only the decision note, which every reader of the request
 *  sees (decision-note.ts): the values are read only by approve and reveal; never matchIdx (plan 2 D10), a blind index no caller needs. */
const VIEW_SELECT = {
  id: true,
  kind: true,
  status: true,
  subjectUserId: true,
  makerId: true,
  checkerId: true,
  field: true,
  fieldLabel: true,
  reason: true,
  decisionNote: true,
  decisionNoteEnc: true,
  beforeMasked: true,
  afterMasked: true,
  payloadHash: true,
  viaFallback: true,
  flag: true,
  createdAt: true,
  decidedAt: true,
  expiresAt: true,
  erasedAt: true
} as const satisfies Prisma.HrChangeRequestSelect;

/** Plan 6 D11: what a list row shows for a mask the retention erase removed. */
const ERASED_MASK = "Erased";

function personRef(id: string, names: Map<string, HrPersonRef>): HrPersonRef {
  // The request outlives accounts (D6): a removed person still reads as someone.
  return names.get(id) ?? { id, name: "Former user", avatarUrl: null };
}

/** Plan 7 D5: a workspace request's subject is the fixed "Whole workspace" ref (a copy: the web never links it). */
function subjectRef(id: string, names: Map<string, HrPersonRef>): HrPersonRef {
  return isWorkspaceSubject(id) ? { ...HR_WORKSPACE_SUBJECT_REF } : personRef(id, names);
}

const scopeOf = (subjectUserId: string): HrChangeScope => (isWorkspaceSubject(subjectUserId) ? "workspace" : "person");

/**
 * The view of one request for one caller. Pure. `refusal` (plan 7 D5) is the handler's refuseChecker answer for this
 * caller (checkerRefusals), applied only when the engine's own verdict is ok: canDecide false with its message.
 * `refusedCheckers` (gap fix B1) are the kind's regular checkers the handler refuses for this request: they do not count
 * as "someone else can decide", so a super admin on the fallback can decide a request no regular checker is free for.
 */
export function toHrChangeView(
  row: HrChangeRow,
  names: Map<string, HrPersonRef>,
  caller: CallerFacts,
  now: Date,
  refusal: HrCheckerRefusal | null = null,
  refusedCheckers: readonly string[] = []
): HrChangeRequestView {
  const status = row.status === "PENDING" && now.getTime() >= row.expiresAt.getTime() ? "EXPIRED" : row.status;
  let canDecide = false;
  let blockedReason: string | null = null;
  if (status === "PENDING" && caller.permissions.includes(permissions.HR_APPROVE)) {
    // B1: a regular checker the handler refuses for this request (refusedCheckers) is not free to decide it either.
    const excluded = [row.makerId, row.subjectUserId, caller.id, ...refusedCheckers];
    const pool = poolForKind(caller, row.kind);
    const verdict = checkerVerdict({
      actorId: caller.id,
      actorHeldRoles: caller.heldRoles,
      makerId: row.makerId,
      subjectUserId: row.subjectUserId,
      approveRoleNames: pool.approveRoleNames,
      otherCheckerCount: withoutIds([...pool.regularCheckerIds], excluded).length,
      fallbackOn: caller.fallbackOn
    });
    canDecide = verdict.ok && refusal === null;
    if (!verdict.ok) blockedReason = verdict.message;
    else if (refusal) blockedReason = refusal.message;
  }
  return {
    id: row.id,
    kind: row.kind,
    scope: scopeOf(row.subjectUserId),
    status,
    field: row.field,
    fieldLabel: row.fieldLabel,
    subject: subjectRef(row.subjectUserId, names),
    maker: personRef(row.makerId, names),
    checker: row.checkerId ? personRef(row.checkerId, names) : null,
    reason: row.reason,
    decisionNote: readDecisionNote(row),
    beforeMasked: row.erasedAt ? ERASED_MASK : row.beforeMasked,
    afterMasked: row.erasedAt ? ERASED_MASK : row.afterMasked,
    payloadHash: row.payloadHash,
    viaFallback: row.viaFallback,
    // Only a known code reaches the view: a stored value outside the list (free text, a stale code)
    // could name someone, so it is dropped rather than shown. And only an approver sees it: to the
    // maker (or anyone else without hr:approve) a "this account is on another person's record" flag
    // would be an oracle for whether an account number belongs to a colleague (plan 2 D10).
    flag: caller.permissions.includes(permissions.HR_APPROVE) && isHrChangeFlag(row.flag) ? row.flag : null,
    createdAt: row.createdAt.toISOString(),
    decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
    expiresAt: row.expiresAt.toISOString(),
    canDecide,
    blockedReason,
    canCancel: status === "PENDING" && sameUserId(caller.id, row.makerId),
    canReveal: caller.permissions.includes(permissions.HR_SENSITIVE_VIEW)
  };
}

async function namesFor(ids: Iterable<string>): Promise<Map<string, HrPersonRef>> {
  // The workspace subject (plan 7 D5) is not a person: never looked up.
  const unique = [...new Set(ids)].filter((id) => !isWorkspaceSubject(id));
  if (unique.length === 0) return new Map();
  // Deactivated people included on purpose: a request about or by them must still say who.
  const rows = await prisma.user.findMany({ where: { id: { in: unique } }, select: { id: true, name: true, avatarUrl: true } });
  return new Map(rows.map((r) => [r.id, { id: r.id, name: r.name, avatarUrl: r.avatarUrl }]));
}

const poolFacts = (pool: CheckerPool): HrCheckerPoolFacts => ({ approveRoleNames: pool.approveRoleNames, regularCheckerIds: new Set(pool.regularIds) });

function callerFactsFrom(
  actor: HrActor,
  pool: CheckerPool,
  heldRoles: readonly string[],
  fallbackOn: boolean,
  byViewKey: ReadonlyMap<string, CheckerPool> = new Map()
): CallerFacts {
  return {
    id: actor.id,
    permissions: actor.permissions,
    heldRoles,
    ...poolFacts(pool),
    fallbackOn,
    byViewKey: new Map([...byViewKey].map(([key, p]) => [key, poolFacts(p)]))
  };
}

/** callerFactsFrom's byViewKey for one kind's own pool (create's view): keyed by the handler's
 *  viewPermission when it has one, so toHrChangeView judges the new row on the pool create counted. */
function kindPool(handler: Pick<HrChangeHandler, "viewPermission">, pool: CheckerPool): Map<string, CheckerPool> {
  return handler.viewPermission === undefined ? new Map() : new Map([[handler.viewPermission, pool]]);
}

/** One checker pool per distinct registered viewPermission (plan 3a Task 7), keyed by it. */
async function loadViewKeyPools(): Promise<Map<string, CheckerPool>> {
  const keys = [...hrChangeKindsByViewPermission().keys()];
  const pools = await Promise.all(keys.map((key) => loadCheckerPool(prisma, key)));
  return new Map(keys.map((key, i) => [key, pools[i]]));
}

/** The caller's facts for toHrChangeView, in a fixed number of queries (one pool per registered
 *  viewPermission on top). The id is the canonical one from the database (B1); someone who is not an
 *  active human holds no roles (N4). */
export async function loadHrCallerFacts(actor: HrActor): Promise<CallerFacts> {
  const [pool, byViewKey, me, settings] = await Promise.all([loadCheckerPool(), loadViewKeyPools(), activePerson(actor.id), getHrmsSettings()]);
  // The raw actor.id is kept only for a caller who is not an active human, and it is harmless there:
  // they hold no roles, so checkerVerdict never answers ok for them (no canDecide, nothing in
  // "waiting"); every comparison with it is case-insensitive (sameUserId, or SQL under the column's
  // own collation), exactly as the database would compare it; and it is never written to a row or an
  // audit entry (every decision re-reads the caller's row inside its own transaction).
  return callerFactsFrom({ ...actor, id: me?.id ?? actor.id }, pool, me?.heldRoles ?? [], settings.checkerFallbackToSuperAdmin, byViewKey);
}

/* ------------------------------------------------------------------ *
 * A handler's own checker refusal (plan 7 D5)
 * ------------------------------------------------------------------ */

/** What a caller is told when a refusal could not be worked out (no keys, a damaged row, a faulty handler): fail closed. */
const REFUSAL_UNAVAILABLE: HrCheckerRefusal = Object.freeze({
  code: "HR_CHECKER_UNVERIFIED",
  message: "This request can't be checked right now. Try again later."
});
const REFUSAL_CODE = /^[A-Z][A-Z0-9_]{2,63}$/;
const REFUSAL_MESSAGE_MAX = 300;

/** A handler's refusal, shape-checked: a fixed code and a short message, or null. Anything else fails closed. */
function checkedRefusal(value: unknown): HrCheckerRefusal | null {
  if (value === null) return null;
  const r = value as Partial<HrCheckerRefusal> | undefined;
  const codeOk = typeof r?.code === "string" && REFUSAL_CODE.test(r.code);
  const messageOk = typeof r?.message === "string" && r.message.length > 0 && r.message.length <= REFUSAL_MESSAGE_MAX;
  return codeOk && messageOk ? { code: r.code as string, message: r.message as string } : REFUSAL_UNAVAILABLE;
}

/** The handler's refuseChecker for this checker and payload; null without one. Never throws (a throw fails closed). */
function runRefuseChecker(handler: HrChangeHandler, checkerId: string, payload: unknown): HrCheckerRefusal | null {
  if (!handler.refuseChecker) return null;
  try {
    return checkedRefusal(handler.refuseChecker(checkerId, payload));
  } catch (error) {
    console.error(`[hr-change] refuseChecker failed for ${handler.kind}: ${errorTag(error)}`);
    return REFUSAL_UNAVAILABLE;
  }
}

/**
 * Gap fix B1 (2026-12-16): the ids, of `ids`, that the handler's refuseChecker turns away for this payload. A refused
 * regular checker cannot approve, so it is not "someone else who can decide" for the S2 fallback; without this, a request
 * whose every regular checker is refused (a PAYROLL_REOPEN where every approver's own figures changed) could never be
 * approved. Only a REAL refusal counts: a refuser that throws or answers out of shape (HR_CHECKER_UNVERIFIED) narrows
 * nothing, so a faulty handler can never open the fallback. Pure.
 */
function refusedCheckerIds(handler: HrChangeHandler | null | undefined, ids: readonly string[], payload: unknown): string[] {
  if (!handler?.refuseChecker) return [];
  return ids.filter((id) => {
    const refusal = runRefuseChecker(handler, id, payload);
    return refusal !== null && refusal.code !== REFUSAL_UNAVAILABLE.code;
  });
}

/** A row's sealed payload, opened, hash-checked and parsed; throws on any failure (callers fail closed). */
function openRowPayload(handler: HrChangeHandler, row: Pick<HrChangeRow, "id" | "payloadHash">, payloadEnc: string, ring: HrKeyRing): unknown {
  const opened = openPayload(payloadEnc, hrChangeAad(row.id, "payload"), ring);
  if (!payloadHashMatches(opened.hash, row.payloadHash)) throw new Error("payload hash mismatch");
  const parsed = handler.payloadSchema.safeParse(opened.payload);
  if (!parsed.success) throw new Error("payload no longer parses");
  return parsed.data;
}

/** A view's judgement of one row from its handler's refuseChecker: the caller's own refusal, and (B1) which of the
 *  kind's regular checkers are refused, so the fallback can see that none of them is free. */
interface RowRefusals {
  refusal: HrCheckerRefusal | null;
  refusedCheckers: string[];
}

const UNVERIFIED_ROW: RowRefusals = Object.freeze({ refusal: REFUSAL_UNAVAILABLE, refusedCheckers: [] });

/** One row's refusals for a view: its sealed payload opened server-side (never served), hash-checked and parsed. */
function viewRefusal(row: HrChangeRow, payloadEnc: string | undefined, caller: CallerFacts, ring: HrKeyRing): RowRefusals {
  const handler = hrChangeHandler(row.kind);
  if (!handler || payloadEnc === undefined) return UNVERIFIED_ROW;
  try {
    const payload = openRowPayload(handler, row, payloadEnc, ring);
    return {
      refusal: runRefuseChecker(handler, caller.id, payload),
      refusedCheckers: refusedCheckerIds(handler, [...poolForKind(caller, row.kind).regularCheckerIds], payload)
    };
  } catch (error) {
    console.error(`[hr-change] checker refusal unavailable for request ${row.id}: ${errorTag(error)}`);
    return UNVERIFIED_ROW;
  }
}

/**
 * Plan 7 D5: the refuseChecker answers for the rows a caller could decide, keyed by request id. Only an hr:approve
 * holder's PENDING, unexpired rows of a kind whose handler has refuseChecker are looked at, so a list without such a kind
 * reads no sealed column at all. One query for the payloads; any failure fails every row closed (and narrows nothing).
 */
async function checkerRefusals(rows: readonly HrChangeRow[], caller: CallerFacts, now: Date): Promise<Map<string, RowRefusals>> {
  const out = new Map<string, RowRefusals>();
  if (!caller.permissions.includes(permissions.HR_APPROVE)) return out;
  const due = rows.filter((r) => r.status === "PENDING" && now.getTime() < r.expiresAt.getTime() && hrChangeHandler(r.kind)?.refuseChecker !== undefined);
  if (due.length === 0) return out;
  try {
    const ring = getHrKeyRing();
    // N3: the tenant client omits the sealed column; asked for by name, for these rows only.
    const sealed = await prisma.hrChangeRequest.findMany({ where: { id: { in: due.map((r) => r.id) } }, select: { id: true, payloadEnc: true } });
    const byId = new Map(sealed.map((r) => [r.id, r.payloadEnc]));
    for (const row of due) out.set(row.id, viewRefusal(row, byId.get(row.id), caller, ring));
  } catch (error) {
    console.error(`[hr-change] checker refusals unavailable: ${errorTag(error)}`);
    for (const row of due) out.set(row.id, UNVERIFIED_ROW);
  }
  return out;
}

/** toHrChangeView of a row with its refusals (checkerRefusals' answer for it, if any). */
function viewWithRefusals(row: HrChangeRow, names: Map<string, HrPersonRef>, caller: CallerFacts, now: Date, judged: RowRefusals | undefined): HrChangeRequestView {
  return toHrChangeView(row, names, caller, now, judged?.refusal ?? null, judged?.refusedCheckers ?? []);
}

/* ------------------------------------------------------------------ *
 * Who can still decide (gap fix B1, 2026-12-16)
 * ------------------------------------------------------------------ */

/** Who can decide a waiting request: `eligible` regular checkers; with none, `viaFallback` when a free super admin can
 *  decide through the fallback; `none` when nobody can. */
export interface HrDeciderSummary {
  eligible: number;
  viaFallback: boolean;
  none: boolean;
}

/** Pure: the summary from the counts of free regular checkers and free fallback super admins (0 when the setting is off). */
export function deciderSummary(regular: number, fallbackSuperAdmins: number): HrDeciderSummary {
  return { eligible: regular, viaFallback: regular === 0 && fallbackSuperAdmins > 0, none: regular === 0 && fallbackSuperAdmins === 0 };
}

/** The free checkers of a request: the pool minus the maker, the subject and (B1) everyone the handler refuses. */
function freeCheckers(pool: CheckerPool, excluded: readonly string[], refused: readonly string[]): { regular: string[]; superAdmins: string[] } {
  const out = [...excluded, ...refused];
  return { regular: withoutIds(pool.regularIds, out), superAdmins: withoutIds(pool.superAdminIds, out) };
}

/**
 * B1: who can still decide this PENDING, unexpired request, for HR's "no eligible approver" state (People > Payroll's
 * re-open). Server-side only: the payload is opened here and never served. Null when the request is not waiting or its
 * payload can't be read (unknown, never a guess). Not a gate: approve judges again under its locks.
 */
export async function hrChangeDeciderSummary(id: string, now: Date = new Date()): Promise<HrDeciderSummary | null> {
  const row = await prisma.hrChangeRequest.findUnique({ where: { id }, select: VIEW_SELECT });
  if (row?.status !== "PENDING" || now.getTime() >= row.expiresAt.getTime()) return null;
  const handler = hrChangeHandler(row.kind);
  if (!handler) return null;
  const [pool, settings] = await Promise.all([loadCheckerPool(prisma, handler.viewPermission), getHrmsSettings()]);
  let refused: string[] = [];
  if (handler.refuseChecker) {
    try {
      const sealed = await prisma.hrChangeRequest.findUnique({ where: { id: row.id }, select: { payloadEnc: true } });
      if (!sealed) return null;
      const payload = openRowPayload(handler, row, sealed.payloadEnc, getHrKeyRing());
      refused = refusedCheckerIds(handler, [...pool.regularIds, ...pool.superAdminIds], payload);
    } catch (error) {
      console.error(`[hr-change] decider summary unavailable for request ${row.id}: ${errorTag(error)}`);
      return null;
    }
  }
  const free = freeCheckers(pool, [row.makerId, row.subjectUserId], refused);
  return deciderSummary(free.regular.length, settings.checkerFallbackToSuperAdmin ? free.superAdmins.length : 0);
}

/* ------------------------------------------------------------------ *
 * Create
 * ------------------------------------------------------------------ */

function isHrChangeKind(kind: unknown): kind is HrChangeKind {
  return typeof kind === "string" && (hrChangeKinds as readonly string[]).includes(kind);
}

const isUniqueViolation = (e: unknown) => (e as { code?: string } | null)?.code === "P2002";

/**
 * Every HR change transaction (create and each decision) runs at READ COMMITTED, not InnoDB's
 * default REPEATABLE READ. Under REPEATABLE READ every plain read after the first one comes from the
 * snapshot that first read took, so facts re-read AFTER a lock is granted (the fallback setting
 * behind its share lock, the checker pool, the request) could predate a change committed while the
 * transaction waited: a fallback approval could apply after the fallback was switched off. Under
 * READ COMMITTED each statement sees what is committed when it runs, so a read made after a lock
 * sees everything the lock was waiting for. Exported for the HR profile's own writes
 * (services/hr-profile/profile.service.ts), which lock the same User rows.
 */
export const HR_TX_OPTIONS = { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted } as const;

const busy = () => new AppError(409, "Someone else is acting on this request. Try again.", { code: "HR_REQUEST_BUSY" });

/** A create's or a decision's transaction (create, approve, reject, cancel): READ COMMITTED, and a
 *  loss to lock contention is 409 HR_REQUEST_BUSY (nothing was written; trying again is safe), never
 *  a 500. Any other error passes through unchanged. */
async function hrTransaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>, long?: HrLongApply): Promise<T> {
  const started = Date.now();
  let begun = false;
  const timed = (tx: Prisma.TransactionClient) => {
    begun = true;
    return fn(tx);
  };
  try {
    return await prisma.$transaction(timed, long ? { ...HR_TX_OPTIONS, maxWait: 10_000, timeout: long.timeoutMs } : HR_TX_OPTIONS);
  } catch (error) {
    // Nobody else was in the way: it ran for all the time it had.
    if (long && begun && Date.now() - started >= long.timeoutMs && isHrLockContention(error)) throw new AppError(409, long.tooLong.message, { code: long.tooLong.code });
    if (isHrLockContention(error)) throw busy();
    throw error;
  }
}

/**
 * D10: X-locks these User rows (canonical ids; duplicates dropped) in ONE statement, in ascending id
 * order. Create and cancel (subject + maker) and a decision (subject + checker) all go through here,
 * always BEFORE any HrChangeRequest row lock, so two
 * HR transactions about the same people always take the same rows in the same order. Create must
 * hold the maker's row too: its audit insert takes a share lock on the maker's User row through
 * AuditLog_actorId_fkey, and taking that after the subject's X-lock would invert the order against
 * an approval by the same person (subject + checker, ascending) and could deadlock.
 */
async function lockUsersInOrder(tx: Prisma.TransactionClient, ids: string[]): Promise<void> {
  const userIds = [...new Set(ids)].sort((a, b) => a.localeCompare(b));
  await tx.$queryRaw`SELECT id FROM \`User\` WHERE id IN (${Prisma.join(userIds)}) ORDER BY id FOR UPDATE`;
}

/** An error's code or name for the log: a short identifier, never its message (a Prisma message
 *  quotes the query's arguments, which here would be the plaintext value). */
const LOG_TAG = /^\w{1,40}$/;

function errorTag(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if ((typeof code === "string" || typeof code === "number") && LOG_TAG.test(String(code))) return String(code);
  const name = error instanceof Error ? error.name : typeof error;
  return LOG_TAG.test(name) ? name : "unknown";
}

/**
 * Runs a handler's readBefore or apply. An AppError is the handler refusing, and passes through; lock
 * contention passes through for the transaction to answer HR_REQUEST_BUSY. Anything else becomes 500
 * HR_APPLY_FAILED, and only the kind, the step and the error's code or name are logged: the original
 * error never reaches the response or the log, since it can carry the value being changed.
 */
async function runHandlerStep<T>(handler: HrChangeHandler, step: "readBefore" | "flag" | "apply" | "onClosed", fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof AppError || isHrLockContention(error)) throw error;
    console.error(`[hr-change] ${handler.kind} ${step} failed (${errorTag(error)})`);
    throw new AppError(500, "The HR change could not be applied.", { code: "HR_APPLY_FAILED" });
  }
}

/** A handler's optional onClosed, in the transaction that has just closed the request without an approval. */
async function runOnClosed(tx: Prisma.TransactionClient, row: Pick<HrChangeRow, "id" | "kind" | "subjectUserId" | "field">): Promise<void> {
  const handler = hrChangeHandler(row.kind);
  if (!handler?.onClosed) return;
  await runHandlerStep(handler, "onClosed", async () => handler.onClosed?.(tx, { requestId: row.id, subjectUserId: row.subjectUserId, field: row.field }));
}

/**
 * Plan 5 D7: a handler's optional assertAvailable, run before create's and approve's transaction (never
 * under a lock). An AppError is the handler refusing and passes through; anything else is 500
 * HR_APPLY_FAILED, logged by kind and code only.
 */
async function runAssertAvailable(handler: HrChangeHandler): Promise<void> {
  if (!handler.assertAvailable) return;
  try {
    await handler.assertAvailable();
  } catch (error) {
    if (error instanceof AppError) throw error;
    console.error(`[hr-change] ${handler.kind} assertAvailable failed (${errorTag(error)})`);
    throw new AppError(500, "The HR change could not be applied.", { code: "HR_APPLY_FAILED" });
  }
}

/**
 * Plan 5 D7: a handler's optional afterApproved, after the approval committed, in the background. A
 * throw is logged by request id and code only, and never reaches the caller.
 */
function runAfterApproved(handler: HrChangeHandler, ctx: HrAfterApprovedContext<unknown>): void {
  if (!handler.afterApproved) return;
  runInBackground(
    (async () => {
      try {
        await handler.afterApproved?.(ctx);
      } catch (error) {
        console.error(`[hr-change] ${handler.kind} afterApproved failed for request ${ctx.requestId}: ${errorTag(error)}`);
      }
    })(),
    "hr-change-after-approved"
  );
}

/** A handler's own output, checked: a bad one is a programming error (500), and the message never
 *  carries the value. */
function checkedField(handler: HrChangeHandler, payload: unknown): { field: string; fieldLabel: string } {
  const field = handler.field(payload);
  if (typeof field !== "string" || !FIELD_NAME.test(field)) {
    throw new Error(`The ${handler.kind} handler returned an invalid field name.`);
  }
  const fieldLabel = handler.fieldLabel(field);
  if (typeof fieldLabel !== "string" || fieldLabel.trim() === "" || fieldLabel.length > FIELD_LABEL_MAX) {
    throw new Error(`The ${handler.kind} handler returned an invalid field label.`);
  }
  return { field, fieldLabel };
}

function checkedMask(handler: HrChangeHandler, value: string, field: string): string {
  const masked = handler.mask(value, field);
  // A mask longer than the column, or one that contains the whole value (however short), would put
  // plaintext in a clear column and in the audit log. The one exception is a mask that is nothing
  // but redaction ("XXXX" for the value "X"): it shows nothing.
  if (typeof masked !== "string" || masked.length > MASK_MAX || (masked.includes(value) && !FULLY_REDACTED.test(masked))) {
    throw new Error(`The ${handler.kind} handler returned an invalid mask.`);
  }
  return masked;
}

/** A handler's flag, checked: only a code from hrChangeFlags is ever stored (plan 2 D10). Anything else
 *  (free text, a name) is a programming error, refused before anything is written, and the message
 *  never carries what the handler returned. */
function checkedFlag(handler: HrChangeHandler, flag: unknown): HrChangeFlag | null {
  if (flag === null) return null;
  if (!isHrChangeFlag(flag)) throw new Error(`The ${handler.kind} handler returned an invalid flag.`);
  return flag;
}

/** HrChangeRequest.matchIdx is VARCHAR(80). */
const MATCH_INDEX_MAX = 80;

/** A handler's match index, checked like its flag: a bad one is a programming error, refused before
 *  anything is written, and the message never carries what the handler returned. */
function checkedMatchIndex(handler: HrChangeHandler, payload: unknown): HrMatchIndex | null {
  if (!handler.matchIndex) return null;
  const m = handler.matchIndex(payload);
  if (m === null) return null;
  const ok =
    typeof m === "object" &&
    typeof m.index === "string" &&
    m.index !== "" &&
    m.index.length <= MATCH_INDEX_MAX &&
    Array.isArray(m.candidates) &&
    m.candidates.every((c) => typeof c === "string" && c !== "" && c.length <= MATCH_INDEX_MAX) &&
    m.candidates.includes(m.index) &&
    isHrChangeFlag(m.flag);
  if (!ok) throw new Error(`The ${handler.kind} handler returned an invalid match index.`);
  return m;
}

/** Another person's open request whose matchIdx is one of `candidates` (plan 2 D10). Of any kind: an index is keyed by its purpose, so a
 *  bank account given before joining (JOINING_DETAILS) meets one asked for in My HR profile. */
function pendingMatchWhere(candidates: readonly string[], subjectUserId: string, now: Date, excludeId?: string): Prisma.HrChangeRequestWhereInput {
  return {
    status: "PENDING",
    expiresAt: { gt: now },
    matchIdx: { in: [...candidates] },
    // Compared under the column's case-insensitive collation: sameUserId semantics (B1).
    NOT: [{ subjectUserId }, ...(excludeId ? [{ id: excludeId }] : [])]
  };
}

/**
 * The checker's warning for one request (plan 2 D10), read under the subject's lock: the handler's own
 * flag (for PROFILE_SENSITIVE, the account on another person's APPLIED record), else the match
 * index's flag when another person's PENDING request carries the same index. Both
 * lookups always run, so a flagged and an unflagged create cost the same queries. Never who.
 */
async function currentFlag(
  tx: Prisma.TransactionClient,
  handler: HrChangeHandler,
  subjectUserId: string,
  payload: unknown,
  match: HrMatchIndex | null,
  now: Date,
  excludeId?: string
): Promise<HrChangeFlag | null> {
  // Pending requests are read BEFORE applied records: a concurrent approval moves a value from "pending"
  // to "applied" in one commit, so reading in this order sees it in at least one of the two reads.
  const other = match
    ? await tx.hrChangeRequest.findFirst({ where: pendingMatchWhere(match.candidates, subjectUserId, now, excludeId), select: { id: true } })
    : null;
  const flagFn = handler.flag?.bind(handler);
  const own = flagFn ? checkedFlag(handler, await runHandlerStep(handler, "flag", () => flagFn(tx, subjectUserId, payload))) : null;
  if (!match) return own;
  return own ?? (other ? match.flag : null);
}

/**
 * hr.change_flagged: a request gained a D10 flag after it was made (another person's request or
 * record now holds the same value). The CODE only: never the value, the match index or who it
 * matches. Written in the transaction that stores the flag; `actorId`'s User row must already be
 * locked by that transaction (the audit row's FK takes a share lock on it).
 */
async function auditFlagged(
  tx: Prisma.TransactionClient,
  actorId: string,
  row: { id: string; kind: string; field: string },
  flag: HrChangeFlag,
  provenance: AuditProvenance | undefined
): Promise<void> {
  await auditTx(tx, actorId, "hr.change_flagged", HR_CHANGE_ENTITY, row.id, { requestId: row.id, kind: row.kind, field: row.field, flag }, provenance);
}

/**
 * At create (D10): flags another person's unflagged PENDING request that carries the
 * same match index, and audits each one flagged, as the maker (whose User row the create has
 * locked). Each row is claimed by its own conditional update, so a row decided or flagged by someone
 * else in the meantime is neither flagged nor audited here.
 */
async function flagOtherPending(
  tx: Prisma.TransactionClient,
  match: HrMatchIndex,
  subjectUserId: string,
  now: Date,
  makerId: string,
  ip: string | undefined
): Promise<void> {
  const others = await tx.hrChangeRequest.findMany({
    where: { AND: [pendingMatchWhere(match.candidates, subjectUserId, now), { flag: null }] },
    select: { id: true, kind: true, field: true }
  });
  for (const other of others) {
    const { count } = await tx.hrChangeRequest.updateMany({
      where: { id: other.id, status: "PENDING", expiresAt: { gt: now }, flag: null },
      data: { flag: match.flag }
    });
    if (count > 0) await auditFlagged(tx, makerId, other, match.flag, ip ? { ipAddress: ip } : undefined);
  }
}

const flagChanged = () =>
  new AppError(409, "This request needs another look: its bank account now matches another person's.", { code: "HR_FLAG_CHANGED" });

export interface CreateHrChangeInput {
  kind: HrChangeKind;
  subjectUserId: string;
  payload: unknown;
  reason: string;
}

/** What an expiry flip reads and audits: masked values only, never a sealed column. */
const EXPIRING_SELECT = {
  id: true,
  kind: true,
  field: true,
  subjectUserId: true,
  makerId: true,
  beforeMasked: true,
  afterMasked: true
} as const satisfies Prisma.HrChangeRequestSelect;

type ExpiringRow = Pick<HrChangeRow, keyof typeof EXPIRING_SELECT>;

const EXPIRY_ACTOR: AuditProvenance = { actorType: "SYSTEM", actorLabel: "hr-change-expiry" };

/**
 * THE one expiry flip, shared by every expire path (S1): create's in-transaction expiry
 * (expireStalePending), a decision that meets an expired request (assertOpen) and the daily sweep
 * (expireDueHrChangeRequests). Conditional on PENDING and `expiresAt <= now`, so it can never undo a
 * decision or expire a live request; it ALWAYS clears pendingKey, so the same (kind, subject, field)
 * can be asked for again at once; and it audits hr.change_expired with masked values only, as the
 * app's own action (SYSTEM). True when this call flipped the row.
 */
async function expireRow(tx: Prisma.TransactionClient, row: ExpiringRow, now: Date): Promise<boolean> {
  const { count } = await tx.hrChangeRequest.updateMany({
    where: { id: row.id, status: "PENDING", expiresAt: { lte: now } },
    data: { status: "EXPIRED", pendingKey: null, matchIdx: null, decidedAt: now }
  });
  if (count !== 1) return false;
  // Named key by key, never spread: assertOpen hands in a full VIEW_SELECT row, whose reason and
  // payloadHash must not reach the audit log. Every expire path writes exactly these keys.
  const metadata = {
    kind: row.kind,
    field: row.field,
    subjectUserId: row.subjectUserId,
    makerId: row.makerId,
    beforeMasked: row.beforeMasked,
    afterMasked: row.afterMasked
  };
  // No actor (SYSTEM): the insert takes no share lock on any User row, so an expiry holds only the
  // request row and cannot deadlock against a decision's User-then-request lock order (D10).
  await auditTx(tx, undefined, "hr.change_expired", HR_CHANGE_ENTITY, row.id, metadata, EXPIRY_ACTOR);
  await runOnClosed(tx, row);
  return true;
}

/**
 * An expired PENDING row the daily sweep has not reached still holds its pendingKey (S1). Expire it
 * here, inside the create's transaction and before the insert, so it does not block a new request
 * for up to a day.
 */
async function expireStalePending(tx: Prisma.TransactionClient, pendingKey: string, now: Date): Promise<string | null> {
  // pendingKey is unique, so there is at most one.
  const stale = await tx.hrChangeRequest.findFirst({
    where: { pendingKey, status: "PENDING", expiresAt: { lte: now } },
    select: EXPIRING_SELECT
  });
  return stale && (await expireRow(tx, stale, now)) ? stale.id : null;
}

/* ------------------------------------------------------------------ *
 * Notices (Task 6). Always AFTER the transaction committed, handed to runInBackground: a failed
 * send is logged with the request id by notices.ts and never undoes or delays a decision.
 * ------------------------------------------------------------------ */

type NoticeSource = { id: string; kind: HrChangeRow["kind"]; fieldLabel: string; subjectUserId: string; makerId: string };

/** Placeholders for a name that is missing, or that could not be looked up at all. */
const SUBJECT_PLACEHOLDER = "a colleague";
const MAKER_PLACEHOLDER = "Someone";

function noticeRow(r: NoticeSource, names: ReadonlyMap<string, HrPersonRef>): NoticeRow {
  return {
    id: r.id,
    kind: r.kind,
    fieldLabel: r.fieldLabel,
    subjectUserId: r.subjectUserId,
    subjectName: isWorkspaceSubject(r.subjectUserId) ? HR_WORKSPACE_SUBJECT_REF.name : (names.get(r.subjectUserId)?.name ?? SUBJECT_PLACEHOLDER),
    makerId: r.makerId,
    makerName: names.get(r.makerId)?.name ?? MAKER_PLACEHOLDER
  };
}

/**
 * The notice rows, with names. Never throws: when the names cannot be read the notices still go,
 * with placeholders, because the subject's fraud warning must not depend on a lookup (logged by
 * request id and error code only).
 */
async function noticeRowsFor(rows: readonly NoticeSource[]): Promise<NoticeRow[]> {
  let names: ReadonlyMap<string, HrPersonRef> = new Map();
  try {
    names = await namesFor(rows.flatMap((r) => [r.subjectUserId, r.makerId]));
  } catch (error) {
    console.error(`[hr-change-notice] name lookup failed for request(s) ${rows.map((r) => r.id).join(", ")}: ${errorCodeOf(error)}`);
  }
  return rows.map((r) => noticeRow(r, names));
}

/** Tells each maker their request expired. Never throws (one maker's failure does not stop the rest). */
export async function notifyExpiredHrChanges(rows: readonly NoticeSource[]): Promise<void> {
  try {
    // notices.ts uses the handler's subjectLink only when the maker is the subject (Task 4): an
    // employee's own expired request links to their profile, never to the approvals inbox.
    const notices = await noticeRowsFor(rows);
    for (const [i, req] of notices.entries()) {
      await noticeChangeDecided(req, "EXPIRED", null, ...linkArgs(hrChangeHandler(rows[i].kind)?.subjectLink));
    }
  } catch (error) {
    console.error(`[hr-change-notice] expiry notices failed: ${errorCodeOf(error)}`);
  }
}

/** Expiry notices for rows a request path flipped on the way (create's stale row, a decision that met an expired row). */
function noticeExpiredIds(maybeIds: ReadonlyArray<string | null>): void {
  const ids = maybeIds.filter((id): id is string => id !== null);
  if (ids.length === 0) return;
  runInBackground(
    prisma.hrChangeRequest.findMany({ where: { id: { in: [...ids] } }, select: { id: true, kind: true, fieldLabel: true, subjectUserId: true, makerId: true } }).then(notifyExpiredHrChanges),
    "hr-change-expired-notice"
  );
}

/** The notices' link options for a handler's subjectLink (plan 2 D7), as trailing arguments: none at
 *  all without one, so a handler without a subjectLink calls the notices exactly as 1b did. */
const linkArgs = (subjectLink: string | undefined): [] | [{ link: string }] => (subjectLink ? [{ link: subjectLink }] : []);

/** The checkers among `ids` who HOLD (active or not) a role granting `key`: a handler's viewPermission
 *  (plan 3a Task 7), so nobody is told about a request they could not open. */
async function holdersOf(key: string, ids: readonly string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const grants: Prisma.RoleWhereInput = { permissions: { some: { permission: { key } } } };
  const rows = await prisma.user.findMany({
    where: { id: { in: [...ids] }, OR: [{ role: grants }, { userRoles: { some: { role: grants } } }] },
    select: { id: true }
  });
  return ids.filter((id) => rows.some((r) => sameUserId(r.id, id)));
}

function noticeRequested(row: HrChangeRow, checkerIds: readonly string[], handler: Pick<HrChangeHandler, "sensitive" | "subjectLink" | "viewPermission">): void {
  runInBackground(
    (async () => {
      const [req] = await noticeRowsFor([row]);
      // The subject's fraud warning FIRST: it must not wait behind (or on) the checkers' sends.
      if (handler.sensitive) {
        if (handler.subjectLink) await noticeSubject(req, "requested", null, { link: handler.subjectLink });
        else await noticeSubject(req, "requested");
      }
      const recipients = handler.viewPermission ? await holdersOf(handler.viewPermission, checkerIds) : checkerIds;
      await noticeChangeRequested(req, recipients);
    })(),
    "hr-change-requested-notice"
  );
}

function noticeDecision(
  row: HrChangeRow,
  outcome: Exclude<NoticeOutcome, "EXPIRED">,
  sensitive: boolean,
  subjectLink: string | undefined
): void {
  runInBackground(
    (async () => {
      const [req] = await noticeRowsFor([row]);
      // A failed lookup reads as "an HR approver" in the copy; it never costs the notices.
      const checkerId = row.checkerId;
      const checkerName = checkerId ? await namesFor([checkerId]).then((m) => m.get(checkerId)?.name ?? null, () => null) : null;
      // notices.ts uses the link for the maker only when the maker is the subject (Task 4).
      await noticeChangeDecided(req, outcome, checkerName, ...linkArgs(subjectLink));
      if (outcome === "APPROVED" && sensitive) await noticeSubject(req, "applied", checkerName, ...linkArgs(subjectLink));
    })(),
    "hr-change-decision-notice"
  );
}

/** Plan 7 D5: a person-scope request naming the workspace subject is a person that does not exist (404). */
function assertNotWorkspaceSubject(handler: Pick<HrChangeHandler, "scope">, subjectUserId: unknown): void {
  if (handler.scope !== "workspace" && typeof subjectUserId === "string" && isWorkspaceSubject(subjectUserId)) {
    throw new AppError(404, "Person not found", { code: "HR_SUBJECT_NOT_FOUND" });
  }
}

/** The request's subject, canonical (B1): the person looked up as the handler allows, or for a workspace handler (plan 7
 *  D5) the fixed workspace subject, which has no row to look up and holds no roles. */
async function requestSubject(handler: HrChangeHandler, subjectUserId: unknown): Promise<ActivePerson | null> {
  if (handler.scope === "workspace") return { id: HR_WORKSPACE_SUBJECT_ID, heldRoles: [] };
  return activePerson(subjectUserId, prisma, { anyStatus: handler.allowInactiveSubject === true, includeDeleted: handler.allowDeletedSubject === true });
}

/**
 * D7: refuse what nobody could approve, rather than let it sit until it expires. `free` counts the regular checkers and
 * the fallback super admins (0 with the setting off) left after the maker, the subject and (B1) the handler's refusals.
 * When refusals are what emptied the pool, the 409 says so (HR_NO_ELIGIBLE_CHECKER) instead of the generic HR_NO_CHECKER.
 */
function assertSomeoneCanDecide(regular: number, fallbackSuperAdmins: number, someoneRefused: boolean, fallbackOn: boolean): void {
  if (regular > 0 || fallbackSuperAdmins > 0) return;
  if (someoneRefused) {
    // Neutral on purpose: who is not free may be the maker, the subject or someone the handler refuses.
    const message = fallbackOn
      ? "No approver is free to decide this: each one asked for it or is part of the change. Give the approver role to someone else."
      : 'No approver is free to decide this: each one asked for it or is part of the change. Turn on "Let a super admin approve" in HR settings, or give the approver role to someone else.';
    throw new AppError(409, message, { code: "HR_NO_ELIGIBLE_CHECKER" });
  }
  throw new AppError(
    409,
    'Nobody else can approve this yet. A super admin can give someone the HR admin role, or turn on "Let a super admin approve" in HR settings.',
    { code: "HR_NO_CHECKER" }
  );
}

/**
 * D7, early: refuses with create's own codes when nobody could decide a request of `kind` by `makerId` about `subjectUserId`.
 * For a route that must do something costly first (store a file). Create judges again, with the payload; this never replaces it.
 */
export async function assertHrChangeDecidable(kind: HrChangeKind, makerId: string, subjectUserId: string): Promise<void> {
  const [pool, settings] = await Promise.all([loadCheckerPool(prisma, hrChangeHandler(kind)?.viewPermission), getHrmsSettings()]);
  const { regular, superAdmins } = freeCheckers(pool, [makerId, subjectUserId], []);
  assertSomeoneCanDecide(regular.length, settings.checkerFallbackToSuperAdmin ? superAdmins.length : 0, false, settings.checkerFallbackToSuperAdmin);
}

/** A request with its payload, opened on the server for its own module (a DOCUMENT_CHANGE names two documents). 404 when the caller
 *  may not see it or it is of another kind; 409 HR_REQUEST_ERASED once erased. Never serve the payload itself. */
export async function openVisibleHrChange(actor: HrActor, id: string, kind: HrChangeKind): Promise<{ subjectUserId: string; payload: unknown }> {
  const row = await visibleRequest(actor, id);
  const handler = hrChangeHandler(kind);
  if (row.kind !== kind || !handler) throw notFound();
  assertNotErased(row);
  // N3: the sealed column, by name.
  const sealed = await prisma.hrChangeRequest.findUnique({ where: { id: row.id }, select: { payloadEnc: true } });
  if (!sealed) throw notFound();
  const ring = getHrKeyRing();
  try {
    return { subjectUserId: row.subjectUserId, payload: openRowPayload(handler, row, sealed.payloadEnc, ring) };
  } catch (error) {
    console.error(`[hr-change] could not open request ${row.id}: ${errorTag(error)}`);
    throw payloadDamaged();
  }
}

/** The answer to a second request for the same (kind, subject, field) while one waits. */
export const hrRequestPending = () => new AppError(409, "A change to this is already waiting for approval.", { code: "HR_REQUEST_PENDING" });
/** What a request is about is no longer what it was when the request was made (N5). */
export const hrBeforeChanged = () => new AppError(409, "This value changed after the request was made. Reject it and ask again.", { code: "HR_BEFORE_CHANGED" });

/**
 * Asks for an HR change. Called by a module's own route (there is no generic create route, D1).
 * Refusals, in order: 422 HR_KIND_UNAVAILABLE, the module gate (403 HRMS_*), the handler's
 * assertAvailable (plan 5 D7), 403 HR_NOT_MAKER,
 * 422 HR_REASON_INVALID, 422 (ZodError) on the payload, 404 for the subject, 409 HR_NO_CHECKER,
 * 503 HR_KEYS_MISSING, and 409 HR_REQUEST_PENDING when one is already waiting.
 *
 * The maker and the subject are looked up FIRST, and from then on only their canonical database
 * ids are used (B1). A maker who is not an active human is not a maker. With a handler's own
 * mayMake, an unknown subject is refused as HR_NOT_MAKER (the rule cannot run without one); with
 * the default rule a maker gets the 404, after the 422s.
 */
export async function createHrChangeRequest(actor: HrActor, input: CreateHrChangeInput): Promise<HrChangeRequestView> {
  const handler = isHrChangeKind(input.kind) ? hrChangeHandler(input.kind) : null;
  if (!handler) throw new AppError(422, "This kind of HR change isn't available yet.", { code: "HR_KIND_UNAVAILABLE" });

  await assertHrmsModuleEnabled(handler.module);
  assertNotWorkspaceSubject(handler, input.subjectUserId);
  // Plan 5 D7: the handler's own gate, after the module's and before anything is read or locked.
  await runAssertAvailable(handler);

  // B1: canonical ids from here on. `maker` and `subject` are the database's; input ids are dead. The
  // maker is always an active human; a handler's allowInactiveSubject relaxes the SUBJECT only (plan 3a
  // Task 7: a deactivated leaver's document can still be purged), never to a deleted user or an agent;
  // allowDeletedSubject (plan 6 D10: a deleted former employee's HR record can still be erased) also
  // admits a deleted human, never an agent.
  const [maker, subject] = await Promise.all([activePerson(actor.id), requestSubject(handler, input.subjectUserId)]);
  const notMaker = () => new AppError(403, "You can't ask for this HR change.", { code: "HR_NOT_MAKER" });
  if (!maker) throw notMaker();
  const makerActor: HrActor = { ...actor, id: maker.id };
  const mayMake = handler.mayMake ? subject !== null && handler.mayMake(makerActor, subject.id) : actor.permissions.includes(permissions.HR_MANAGE);
  if (!mayMake) throw notMaker();

  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (reason.length < REASON_MIN || reason.length > REASON_MAX) {
    throw new AppError(422, `Give a reason of ${REASON_MIN} to ${REASON_MAX} characters.`, { code: "HR_REASON_INVALID" });
  }

  // A ZodError is a 422 with the field names (middleware/error.ts). Validated before anything is
  // read for the subject, so a malformed payload never reaches readBefore.
  const payload = handler.payloadSchema.parse(input.payload);
  const { field, fieldLabel } = checkedField(handler, payload);

  if (!subject) throw new AppError(404, "Person not found", { code: "HR_PERSON_NOT_FOUND" });

  // D7: refuse what nobody could approve, rather than let it sit until it expires. A kind with a
  // viewPermission counts only checkers whose roles can see it too (plan 3a Task 7).
  const [pool, settings] = await Promise.all([loadCheckerPool(prisma, handler.viewPermission), getHrmsSettings()]);
  const excluded = [makerActor.id, subject.id];
  // B1: a checker the handler refuses for this payload is not free to approve it (and is not told of it).
  const refused = refusedCheckerIds(handler, [...pool.regularIds, ...pool.superAdminIds], payload);
  const { regular, superAdmins } = freeCheckers(pool, excluded, refused);
  assertSomeoneCanDecide(regular.length, settings.checkerFallbackToSuperAdmin ? superAdmins.length : 0, withoutIds(refused, excluded).length > 0, settings.checkerFallbackToSuperAdmin);

  // Fails closed (D2) before anything is written; one ring for the whole request.
  const ring = getHrKeyRing();

  // The id is generated up front: the AAD binds every ciphertext to its row.
  const id = randomUUID();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + HR_CHANGE_TTL_DAYS * DAY_MS);
  const after = handler.after(payload);
  const afterMasked = checkedMask(handler, after, field);
  const pendingKey = hrPendingKey(handler.kind, subject.id, field);

  let row: HrChangeRow;
  let staleExpiredId: string | null = null;
  try {
    row = await hrTransaction(async (tx) => {
      // D10 order, the same as a decision's: the subject's and the maker's User rows first (one
      // ascending-id statement, lockUsersInOrder), then request rows (the stale one
      // expireStalePending flips, the new one). Taking the request row first, or the maker's row
      // later (the audit insert's FK share lock), would invert the order against an approval of the
      // same subject. It also holds the subject still while readBefore reads the value being
      // replaced (the registry contract: a writer of a handler's field locks this row).
      // Plan 7 D5: a workspace request locks the maker's row only (there is no subject row).
      await lockUsersInOrder(tx, [subjectLockId({ subjectUserId: subject.id, makerId: makerActor.id }), makerActor.id]);
      staleExpiredId = await expireStalePending(tx, pendingKey, now);
      const before = await runHandlerStep(handler, "readBefore", () => handler.readBefore(tx, subject.id, payload));
      const beforeMasked = before === null ? null : checkedMask(handler, before, field);
      // D10: a fixed warning code for the checker, read under the same locks as the before value:
      // another person's applied record, or another person's PENDING request, holding the same value.
      const match = await runHandlerStep(handler, "flag", async () => checkedMatchIndex(handler, payload));
      const flag = await currentFlag(tx, handler, subject.id, payload, match, now);
      if (match) {
        // The other person's PENDING request is flagged too: its checker must see the clash as well.
        // The lookup always runs (it usually finds nothing), so an unflagged create costs the same
        // either way; each row it does flag is audited (flagOtherPending).
        await flagOtherPending(tx, match, subject.id, now, makerActor.id, actor.ip);
      }
      const { payloadEnc, payloadHash } = sealPayload(payload, hrChangeAad(id, "payload"), ring);
      const beforeEnc = before === null ? null : encryptHrField(before, hrChangeAad(id, "before"), ring);
      const created = await tx.hrChangeRequest.create({
        data: {
          id,
          kind: handler.kind,
          subjectUserId: subject.id,
          field,
          fieldLabel,
          payloadEnc,
          beforeEnc,
          payloadHash,
          beforeMasked,
          afterMasked,
          flag,
          // The blind index only (never the value), cleared when the request leaves PENDING.
          matchIdx: match?.index ?? null,
          reason,
          makerId: makerActor.id,
          status: "PENDING",
          pendingKey,
          createdAt: now,
          expiresAt
        },
        // The view's columns only: never a sealed column or matchIdx.
        select: VIEW_SELECT
      });
      await auditTx(
        tx,
        makerActor.id,
        "hr.change_requested",
        HR_CHANGE_ENTITY,
        id,
        { kind: handler.kind, field, subjectUserId: subject.id, beforeMasked, afterMasked },
        actor.ip ? { ipAddress: actor.ip } : undefined
      );
      return created;
    });
  } catch (error) {
    // The only unique key a create can hit is pendingKey (the id is a fresh UUID): a request for the
    // same (kind, subject, field) is already waiting, possibly committed a moment ago by a
    // concurrent create.
    if (isUniqueViolation(error)) {
      throw hrRequestPending();
    }
    throw error;
  }

  noticeExpiredIds([staleExpiredId as string | null]);
  // After the commit. The checkers are who could decide it (D7): regular holders, else the fallback super admins.
  noticeRequested(row, regular.length > 0 ? regular : superAdmins, handler);

  const names = await namesFor([row.subjectUserId, row.makerId]);
  return toHrChangeView(row, names, callerFactsFrom(makerActor, pool, maker.heldRoles, settings.checkerFallbackToSuperAdmin, kindPool(handler, pool)), now);
}

/* ------------------------------------------------------------------ *
 * Guards for other modules
 * ------------------------------------------------------------------ */

/**
 * Is a sensitive change about this person waiting for approval (not yet expired)? Phase 2's
 * work-email guard (S1) refuses a work email change while this is true. A kind with no registered
 * handler counts as sensitive: this is a fraud guard, so it fails closed. Pass the transaction client
 * to read inside a transaction (the user PATCH, after its User lock).
 */
export async function hasPendingSensitiveHrRequest(subjectUserId: string, db: Prisma.TransactionClient = prisma): Promise<boolean> {
  const rows = await db.hrChangeRequest.findMany({
    where: { subjectUserId, status: "PENDING", expiresAt: { gt: new Date() } },
    select: { kind: true }
  });
  return rows.some((r) => hrChangeHandler(r.kind)?.sensitive ?? true);
}

/* ------------------------------------------------------------------ *
 * Decide, cancel, expire, reveal, list (plan 1b Task 5)
 * ------------------------------------------------------------------ */

/** HrmsSettings' single row (hrms-settings.service.ts#HRMS_SETTINGS_ID; repeated here so a test that
 *  mocks the settings service cannot blank it). */
const HRMS_SETTINGS_ROW = "global";
const NOTE_MAX = 500;
const NOTE_MIN = 3;
const LIST_TAKE_DEFAULT = 25;
const LIST_TAKE_MAX = 50;
/** HrChangeRequest.id is VARCHAR(191): a longer id names nothing, so it is never looked up. */
const REQUEST_ID_MAX = 191;

const notFound = () => new AppError(404, "Request not found", { code: "HR_REQUEST_NOT_FOUND" });
const alreadyDecided = () => new AppError(409, "This request was already decided.", { code: "HR_REQUEST_DECIDED" });
const payloadChanged = () =>
  new AppError(409, "This request changed since you opened it. Refresh and review it again.", { code: "HR_PAYLOAD_CHANGED" });
const payloadDamaged = () => new AppError(500, "This HR request's stored change is damaged.", { code: "HR_PAYLOAD_INTEGRITY" });
const expiredError = (expiresAt: Date) =>
  new AppError(409, `This request expired on ${expiresAt.toISOString().slice(0, 10)}. Ask for it again.`, { code: "HR_REQUEST_EXPIRED" });

const ipOf = (actor: HrActor): AuditProvenance | undefined => (actor.ip ? { ipAddress: actor.ip } : undefined);

/** May this caller see this request at all? Its maker always; a holder of hr:view every request,
 *  except one of a kind whose handler's viewPermission they lack (plan 3a Task 7) and a request of an
 *  HR_SUBJECT_HIDDEN_KINDS kind about themselves (plan 5 D4, plan 6 D5, isOwnHiddenRequest); anyone else nothing (a handler's own
 *  mayMake can let someone without hr:view ask). Anything else is answered as if the request did not
 *  exist (404). */
function maySee(actor: HrActor, row: { makerId: string; subjectUserId: string; kind: HrChangeKind }): boolean {
  if (sameUserId(actor.id, row.makerId)) return true;
  if (!actor.permissions.includes(permissions.HR_VIEW)) return false;
  if (isOwnHiddenRequest(actor.id, row)) return false;
  const viewKey = hrChangeHandler(row.kind)?.viewPermission;
  return viewKey === undefined || actor.permissions.includes(viewKey);
}

/**
 * Plan 3a Task 7: the where-fragment every list ANDs in, so a request of a kind whose handler's
 * viewPermission the caller lacks is absent from the rows AND the counts, unless the caller made it
 * (`callerId`: the canonical id, compared by SQL under the column's collation, sameUserId semantics).
 * Null when nothing is hidden from this caller. Combine it through AND only.
 */
export function hrChangeVisibilityWhere(permissionKeys: readonly string[], callerId: string): Prisma.HrChangeRequestWhereInput | null {
  const hidden = hrChangeKindsHiddenFrom(permissionKeys);
  if (hidden.length === 0) return null;
  return { OR: [{ kind: { notIn: hidden } }, { makerId: callerId }] };
}

/**
 * Plan 5 D4, generalised by plan 6 D5: a person never reads a request about themselves of an HR_SUBJECT_HIDDEN_KINDS kind (the
 * probation kinds, and the exit and retention kinds: its dates, its status, and the reason the maker wrote for the checker),
 * even holding hr:view. True for such a request whose subject is the caller and whose maker is not (the maker always sees what
 * they asked). Other kinds are untouched: a subject sees their own PROFILE_SENSITIVE requests on My HR profile
 * (listSubjectHrChanges, which serves only the kinds its route names).
 */
function isOwnHiddenRequest(callerId: string, row: { makerId: string; subjectUserId: string; kind: HrChangeKind }): boolean {
  return HR_SUBJECT_HIDDEN_KINDS.includes(row.kind) && sameUserId(callerId, row.subjectUserId) && !sameUserId(callerId, row.makerId);
}

/** isOwnHiddenRequest as the where-fragment every inbox query and count ANDs in (`callerId`: the canonical id, compared by
 *  SQL under the columns' collation, sameUserId semantics). Combine it through AND only. */
export function hrOwnHiddenWhere(callerId: string): Prisma.HrChangeRequestWhereInput {
  return { NOT: { kind: { in: [...HR_SUBJECT_HIDDEN_KINDS] }, subjectUserId: callerId, NOT: { makerId: callerId } } };
}

/** Is there any request this hr:view holder may see (the People nav's approvals hint, plan 2 D6)?
 *  False without hr:view; requests of a kind hidden from them (hrChangeVisibilityWhere) never count. */
export async function hasVisibleHrChangeRequests(actor: HrActor): Promise<boolean> {
  if (!actor.permissions.includes(permissions.HR_VIEW)) return false;
  const visible = hrChangeVisibilityWhere(actor.permissions, actor.id);
  // Plan 5 D4, plan 6 D5: a hidden-kind request about the caller is not one they may see.
  const where: Prisma.HrChangeRequestWhereInput = { AND: [hrOwnHiddenWhere(actor.id), ...(visible ? [visible] : [])] };
  return (await prisma.hrChangeRequest.findFirst({ where, select: { id: true } })) !== null;
}

/** Plan 6 D11: the retention erase removed this request's details (its reason, masks and sealed values). Checked after
 *  visibleRequest, so a caller who may not see it still gets the 404; before any reveal audit, so nothing is recorded. */
function assertNotErased(row: Pick<HrChangeRow, "erasedAt">): void {
  if (row.erasedAt) throw new AppError(409, "This request's details were erased under the retention policy.", { code: "HR_REQUEST_ERASED" });
}

/** The request as a view row, or the same 404 for "no such id" and "not yours to see". The row's own
 *  id is canonical from here on (B1): a re-cased route id is dead. */
async function visibleRequest(actor: HrActor, id: unknown): Promise<HrChangeRow> {
  if (typeof id !== "string" || id === "" || id.length > REQUEST_ID_MAX) throw notFound();
  const row = await prisma.hrChangeRequest.findUnique({ where: { id }, select: VIEW_SELECT });
  if (!row || !maySee(actor, row)) throw notFound();
  return row;
}

/** The caller's canonical User id (B1), active or not; null when there is no such user. */
async function canonicalUserId(id: string): Promise<string | null> {
  if (typeof id !== "string" || id === "" || id.length > USER_ID_MAX) return null;
  const user = await prisma.user.findUnique({ where: { id }, select: { id: true } });
  return user?.id ?? null;
}

/**
 * Refuses a request that can no longer be decided: 409 HR_REQUEST_DECIDED when it is not PENDING,
 * and, when it is PENDING but past expiresAt, expires it (its own transaction, the shared flip) and
 * answers 409 HR_REQUEST_EXPIRED. An expired request can never be approved (spec 3.2).
 */
async function assertOpen(row: HrChangeRow, now: Date): Promise<void> {
  if (row.status !== "PENDING") throw alreadyDecided();
  if (now.getTime() >= row.expiresAt.getTime()) {
    const flipped = await prisma.$transaction((tx) => expireRow(tx, row, now));
    if (flipped) noticeExpiredIds([row.id]);
    throw expiredError(row.expiresAt);
  }
}

/** B1: which of a pool's ids the handler refuses for the request being decided (refusedCheckerIds on its payload). */
type CheckerRefuser = (ids: readonly string[]) => string[];

/** The S2 facts for one decision, read through `tx` (inside the decision transaction). With `refuser` (B1), the regular
 *  checkers the handler refuses are not counted as others who could decide. */
async function deciderFacts(
  tx: Prisma.TransactionClient,
  actorId: string,
  row: HrChangeRow,
  refuser: CheckerRefuser | null = null
): Promise<{ me: ActivePerson | null; facts: CheckerFacts }> {
  const me = await activePerson(actorId, tx);
  // Plan 3a Task 7: a kind with a viewPermission is judged on the pool that can see it too.
  const pool = await loadCheckerPool(tx, hrChangeHandler(row.kind)?.viewPermission);
  const settings = await tx.hrmsSettings.findUnique({ where: { id: HRMS_SETTINGS_ROW }, select: { checkerFallbackToSuperAdmin: true } });
  const id = me?.id ?? actorId;
  return {
    me,
    facts: {
      actorId: id,
      actorHeldRoles: me?.heldRoles ?? [],
      makerId: row.makerId,
      subjectUserId: row.subjectUserId,
      approveRoleNames: pool.approveRoleNames,
      otherCheckerCount: withoutIds(pool.regularIds, [row.makerId, row.subjectUserId, id, ...(refuser ? refuser(pool.regularIds) : [])]).length,
      fallbackOn: settings?.checkerFallbackToSuperAdmin ?? false
    }
  };
}

/** Tests only (the integration races): awaited inside every decision transaction (approve, reject
 *  and cancel), after the row locks (and, for approve and reject, the first read of the request), so a test can hold a decision there while another
 *  connection commits. Always null in production: the setter refuses outside NODE_ENV=test. */
let decisionPause: ((requestId: string) => Promise<void>) | null = null;

export function setHrDecisionPauseForTests(pause: ((requestId: string) => Promise<void>) | null): void {
  if (process.env.NODE_ENV !== "test") throw new Error("setHrDecisionPauseForTests runs only under NODE_ENV=test.");
  decisionPause = pause;
}

interface LockedDecision {
  /** The checker's canonical id, from their User row read inside this transaction (B1). */
  checkerId: string;
  viaFallback: boolean;
  /** The request as it stands under its row lock. */
  current: HrChangeRow;
}

/**
 * The start of every decision transaction (approve and reject). Lock order (D10): the subject's and
 * the checker's User rows in ascending id order, then the HrChangeRequest row, then (fallback only,
 * N6) a share lock on the HrmsSettings row. It cannot deadlock with writeUnderActOnLock, which locks
 * a single User row. Then the request is re-read (refused unless still PENDING) and the caller is
 * judged on facts read INSIDE the transaction: a role revoked after the inbox loaded counts.
 *
 * `actorCanonicalId` is the caller's User id as the database has it (null: no such user). Only that
 * id is locked or returned; the raw `actorRawId` is used only to judge a caller with no row, who
 * holds no roles and is always refused.
 *
 * B1: when the verdict is HR_FALLBACK_NOT_NEEDED and the handler has refuseChecker, the request's sealed
 * payload is read (through `tx`, under the locks; it never changes) and the caller judged again without
 * the regular checkers the handler refuses (rowRefuser); the share-locked re-judge keeps that narrowing.
 *
 * Every read here runs after the locks at READ COMMITTED (HR_TX_OPTIONS), so it sees what committed
 * while the locks were awaited. ACCEPTED RESIDUAL RACE: the checker pool (otherCheckerCount) counts
 * OTHER users, whose rows are not locked. A role granted to, or taken from, a third person by a
 * transaction still open when this one reads the pool is not serialised with this decision, so a
 * fallback decision can be judged on the pool as committed a moment before that grant. Locking every
 * approve-role holder would serialise all decisions against every role change; the window is one
 * uncommitted role edit wide, and the grant itself is audited. LIKEWISE ACCEPTED: the module-switch
 * row (approve re-reads it in this transaction, after the locks, NIT 8) and the maker's User row (not
 * locked here) are read without a lock, so switching the module off, or deactivating the maker, in a
 * transaction that commits after that read is not serialised with this decision.
 */
async function lockAndJudge(
  tx: Prisma.TransactionClient,
  actorRawId: string,
  actorCanonicalId: string | null,
  row: HrChangeRow,
  now: Date,
  handler: HrChangeHandler | null = null
): Promise<LockedDecision> {
  await lockUsersInOrder(tx, [subjectLockId(row), ...(actorCanonicalId ? [actorCanonicalId] : [])]);
  await tx.$queryRaw`SELECT id FROM \`HrChangeRequest\` WHERE id = ${row.id} FOR UPDATE`;

  const current = await tx.hrChangeRequest.findUnique({ where: { id: row.id }, select: VIEW_SELECT });
  if (!current || current.status !== "PENDING") throw alreadyDecided();
  // assertOpen already expired anything due at `now`; expiresAt never changes, so this only guards.
  if (now.getTime() >= current.expiresAt.getTime()) throw expiredError(current.expiresAt);
  await decisionPause?.(current.id);

  const actorId = actorCanonicalId ?? actorRawId;
  let refuser: CheckerRefuser | null = null;
  let judged = await deciderFacts(tx, actorId, current);
  let verdict = checkerVerdict(judged.facts);
  if (!verdict.ok && verdict.code === FALLBACK_NOT_NEEDED && handler?.refuseChecker) {
    // B1: the other regular checkers may all be refused by the handler for this payload (read here, under the locks;
    // the sealed payload never changes). Judged again without them; a payload that can't be read narrows nothing.
    refuser = await rowRefuser(tx, handler, current);
    if (refuser) {
      judged = await deciderFacts(tx, actorId, current, refuser);
      verdict = checkerVerdict(judged.facts);
    }
  }
  if (verdict.ok && verdict.viaFallback) {
    // N6: hold the setting still (a concurrent "turn fallback off" waits on this share lock) and
    // judge again on the facts read after taking it. MariaDB 10.4, the dev box's server, has no
    // FOR SHARE; LOCK IN SHARE MODE is the same lock and MySQL 8 accepts it too.
    await tx.$queryRaw`SELECT id FROM \`HrmsSettings\` WHERE id = ${HRMS_SETTINGS_ROW} LOCK IN SHARE MODE`;
    judged = await deciderFacts(tx, actorId, current, refuser);
    verdict = checkerVerdict(judged.facts);
  }
  if (!verdict.ok) throw new AppError(403, verdict.message, { code: verdict.code });
  // An ok verdict needs held roles, and only an active human (a row read just now) holds any.
  if (!judged.me) throw new AppError(403, "You can't decide HR changes.", { code: "HR_NOT_CHECKER" });
  return { checkerId: judged.me.id, viaFallback: verdict.viaFallback, current };
}

const FALLBACK_NOT_NEEDED = "HR_FALLBACK_NOT_NEEDED";

/** B1: the refuser of the request being decided, from its sealed payload read through `tx`. Null (narrow nothing, so the
 *  fallback stays shut) when the keys, the row, the hash or the parse fail: logged by code only. */
async function rowRefuser(tx: Prisma.TransactionClient, handler: HrChangeHandler, row: HrChangeRow): Promise<CheckerRefuser | null> {
  try {
    const sealed = await tx.hrChangeRequest.findUnique({ where: { id: row.id }, select: { payloadEnc: true } });
    if (!sealed) return null;
    const payload = openRowPayload(handler, row, sealed.payloadEnc, getHrKeyRing());
    return (ids) => refusedCheckerIds(handler, ids, payload);
  } catch (error) {
    console.error(`[hr-change] checker refusals unavailable for request ${row.id}: ${errorTag(error)}`);
    return null;
  }
}

/** The User row a decision or a cancel locks beside the actor's: the subject's, or for a workspace request (plan 7 D5),
 *  which has no subject row, the maker's (the maker and the checker, D15). */
function subjectLockId(row: Pick<HrChangeRow, "subjectUserId" | "makerId">): string {
  return isWorkspaceSubject(row.subjectUserId) ? row.makerId : row.subjectUserId;
}

/** The conditional flip every decision makes: only a PENDING, unexpired row moves, and pendingKey and
 *  matchIdx are always cleared (S7; plan 2 D10: only a PENDING request is matched against). Any other count means someone else decided first: 409, nothing written. */
async function claim(tx: Prisma.TransactionClient, id: string, now: Date, data: Prisma.HrChangeRequestUpdateManyMutationInput): Promise<void> {
  const { count } = await tx.hrChangeRequest.updateMany({
    where: { id, status: "PENDING", expiresAt: { gt: now } },
    data: { ...data, decidedAt: now, pendingKey: null, matchIdx: null }
  });
  if (count !== 1) throw alreadyDecided();
}

async function viewFor(actor: HrActor, row: HrChangeRow, now: Date): Promise<HrChangeRequestView> {
  const [facts, names] = await Promise.all([loadHrCallerFacts(actor), namesFor([row.subjectUserId, row.makerId, ...(row.checkerId ? [row.checkerId] : [])])]);
  const refusals = await checkerRefusals([row], facts, now);
  return viewWithRefusals(row, names, facts, now, refusals.get(row.id));
}

async function reread(tx: Prisma.TransactionClient, id: string): Promise<HrChangeRow> {
  const row = await tx.hrChangeRequest.findUnique({ where: { id }, select: VIEW_SELECT });
  if (!row) throw notFound();
  return row;
}

/** Optional free text: trimmed, at most 500 characters; blank is no note. */
const optionalNote = z.string().trim().max(NOTE_MAX).optional();

const approveBody = z.object({ payloadHash: z.string().regex(/^[0-9a-f]{64}$/, "payloadHash must be 64 lowercase hex characters."), note: optionalNote });
const rejectBody = z.object({ note: z.string().trim().min(NOTE_MIN).max(NOTE_MAX) });
const cancelBody = z.object({ reason: optionalNote });

/**
 * A checker approves a request: the handler applies the change, in the same transaction as the
 * status flip and the audit row, so it applies exactly once or not at all.
 *
 * Before the transaction (cheap refusals, nothing written but an expiry): 422 on the body, 404,
 * 409 HR_REQUEST_DECIDED, 409 HR_REQUEST_EXPIRED (the row is expired on the way), 409
 * HR_PAYLOAD_CHANGED when the hash the checker saw is not the request's, 409 HR_KIND_UNAVAILABLE
 * (no handler, D1), the module gate (D9), the handler's assertAvailable (plan 5 D7) and 503
 * HR_KEYS_MISSING. After the commit: the notices, then the handler's afterApproved (plan 5 D7).
 *
 * Inside it (lockAndJudge): the row locks, the S2 verdict on facts read under the locks (403 with
 * its code), the stored payload decrypted and its salted hash recomputed (500 HR_PAYLOAD_INTEGRITY
 * when the column disagrees; 503 HR_KEY_VERSION_UNKNOWN when its key is gone), the payload re-parsed
 * (409 HR_PAYLOAD_INVALID, never echoing it), and the value it replaces re-read and compared with
 * the one sealed at creation (409 HR_BEFORE_CHANGED, N5: the checker approved a specific
 * before-to-after change and must not apply it over a value they never saw). Then, for an unflagged
 * request, the D10 flag recomputed (plan 2): when the value now matches another person's record or
 * PENDING request, the flag is stored and committed and the approval refused with 409 HR_FLAG_CHANGED,
 * so the checker decides with the warning in front of them. Then the claim, the
 * apply and hr.change_approved (masked values only). Also inside it, after the locks: the module
 * gate again (NIT 8) and 409 HR_MAKER_INACTIVE when the maker is no longer an active human (NIT 9;
 * a deactivated subject is allowed). A handler fault is 500 HR_APPLY_FAILED (runHandlerStep), and a
 * transaction lost to lock contention 409 HR_REQUEST_BUSY (hrTransaction).
 */
export async function approveHrChangeRequest(actor: HrActor, id: string, body: unknown): Promise<HrChangeRequestView> {
  const input = approveBody.parse(body);
  const now = new Date();
  const row = await visibleRequest(actor, id);
  await assertOpen(row, now);
  if (!payloadHashMatches(input.payloadHash, row.payloadHash)) throw payloadChanged();
  const handler = hrChangeHandler(row.kind);
  if (!handler) throw new AppError(409, "This kind of HR change isn't available yet.", { code: "HR_KIND_UNAVAILABLE" });
  // The plan is read here, once, before any lock: the in-transaction re-check below reuses it.
  const plan = await assertHrmsModuleEnabled(handler.module);
  // Plan 5 D7: the handler's own gate (a plan downgrade, a feature switched off), before any lock.
  await runAssertAvailable(handler);
  // Fails closed (D2) before anything is written; one ring for the whole decision.
  const ring = getHrKeyRing();
  const actorId = await canonicalUserId(actor.id);

  type Approved = { flagged: false; row: HrChangeRow; after: HrAfterApprovedContext<unknown> };
  const outcome = await hrTransaction(async (tx): Promise<{ flagged: true } | Approved> => {
    const { checkerId, viaFallback, current } = await lockAndJudge(tx, actor.id, actorId, row, now, handler);
    if (!payloadHashMatches(input.payloadHash, current.payloadHash)) throw payloadChanged();
    // NIT 8: the module gate again, its switches read in this transaction after the locks: a module
    // switched off while this decision waited does not apply. The plan's entitlements are the ones
    // read above: the control plane is never called while this transaction holds row locks.
    await assertHrmsModuleEnabled(handler.module, { tx, plan });
    // NIT 9: an approval applies what the maker asked for, so the maker must still be an active
    // human. A deactivated SUBJECT is fine: exit kinds (offboarding) are about people on their way out.
    if (!(await activePerson(current.makerId, tx))) {
      throw new AppError(409, "The person who asked for this change is no longer active. Reject it, and ask again if it is still needed.", {
        code: "HR_MAKER_INACTIVE"
      });
    }

    // N3: the tenant client omits the sealed columns; ask for them by name.
    const sealed = await tx.hrChangeRequest.findUnique({ where: { id: current.id }, select: { payloadEnc: true, beforeEnc: true } });
    if (!sealed) throw notFound();
    const opened = openPayload(sealed.payloadEnc, hrChangeAad(current.id, "payload"), ring);
    if (!payloadHashMatches(opened.hash, current.payloadHash)) throw payloadDamaged();
    const parsed = handler.payloadSchema.safeParse(opened.payload);
    if (!parsed.success) {
      // Not the ZodError: its issues can quote the stored value.
      throw new AppError(409, "This request no longer fits this kind of change. Reject it and ask again.", { code: "HR_PAYLOAD_INVALID" });
    }
    const payload = parsed.data;
    // Plan 7 D5: the handler's own refusal of this checker, after the engine's rules, on the payload read under the locks.
    const refusal = runRefuseChecker(handler, checkerId, payload);
    if (refusal) throw new AppError(403, refusal.message, { code: refusal.code });

    const sealedBefore = sealed.beforeEnc === null ? null : decryptHrField(sealed.beforeEnc, hrChangeAad(current.id, "before"), ring);
    const before = await runHandlerStep(handler, "readBefore", () => handler.readBefore(tx, current.subjectUserId, payload));
    if (before !== sealedBefore) {
      throw hrBeforeChanged();
    }

    // D10, recomputed under the locks: a clash that appeared after the request was made (another
    // person's request or record now holds the same value; two creates racing past each other) must
    // not apply unseen. The flag is COMMITTED (this transaction returns rather than throws) so the
    // checker sees it on reload; the refusal follows the commit. Already flagged: the checker saw it.
    if (!isHrChangeFlag(current.flag)) {
      const match = await runHandlerStep(handler, "flag", async () => checkedMatchIndex(handler, payload));
      const flag = await currentFlag(tx, handler, current.subjectUserId, payload, match, now, current.id);
      if (flag) {
        const { count } = await tx.hrChangeRequest.updateMany({ where: { id: current.id, status: "PENDING" }, data: { flag } });
        // The checker's User row is locked (lockAndJudge), so the audit FK's share lock is already held.
        if (count > 0) await auditFlagged(tx, checkerId, { id: current.id, kind: current.kind, field: current.field }, flag, ipOf(actor));
        return { flagged: true };
      }
    }

    await claim(tx, current.id, now, { status: "APPROVED", checkerId, ...decisionNoteColumns(current.kind, current.id, input.note || null), viaFallback });
    await runHandlerStep(handler, "apply", () =>
      handler.apply({ tx, requestId: current.id, subjectUserId: current.subjectUserId, makerId: current.makerId, checkerId, field: current.field, payload })
    );
    await auditTx(
      tx,
      checkerId,
      "hr.change_approved",
      HR_CHANGE_ENTITY,
      current.id,
      {
        kind: current.kind,
        field: current.field,
        subjectUserId: current.subjectUserId,
        makerId: current.makerId,
        viaFallback,
        beforeMasked: current.beforeMasked,
        afterMasked: current.afterMasked
      },
      ipOf(actor)
    );
    // Plan 5 D7: what afterApproved gets once this commits (canonical ids, the payload parsed here).
    const after = { requestId: current.id, subjectUserId: current.subjectUserId, makerId: current.makerId, checkerId, payload, before };
    return { flagged: false, row: await reread(tx, current.id), after };
  }, handler.longApply);
  if (outcome.flagged) throw flagChanged();
  const decided = outcome.row;
  noticeDecision(decided, "APPROVED", handler.sensitive, handler.subjectLink);
  // After the commit, in the background; never throws (plan 5 D7).
  runAfterApproved(handler, outcome.after);
  return viewFor(actor, decided, now);
}

/**
 * A checker rejects a request. The same locks and the same S2 verdict as approve (a maker or a
 * subject cannot reject either: they cancel, or ask HR). No payload hash, no apply and no module
 * gate: a request stays closable after a downgrade (D9) or without a handler (D1), and without keys, except that a note about pay is sealed and so needs them.
 */
export async function rejectHrChangeRequest(actor: HrActor, id: string, body: unknown): Promise<HrChangeRequestView> {
  const { note } = rejectBody.parse(body);
  const now = new Date();
  const row = await visibleRequest(actor, id);
  await assertOpen(row, now);
  const actorId = await canonicalUserId(actor.id);

  const decided = await hrTransaction(async (tx) => {
    const { checkerId, viaFallback, current } = await lockAndJudge(tx, actor.id, actorId, row, now, hrChangeHandler(row.kind));
    await claim(tx, current.id, now, { status: "REJECTED", checkerId, ...decisionNoteColumns(current.kind, current.id, note), viaFallback });
    await auditTx(
      tx,
      checkerId,
      "hr.change_rejected",
      HR_CHANGE_ENTITY,
      current.id,
      { kind: current.kind, field: current.field, subjectUserId: current.subjectUserId, makerId: current.makerId },
      ipOf(actor)
    );
    await runOnClosed(tx, current);
    return reread(tx, current.id);
  });
  noticeDecision(decided, "REJECTED", false, hrChangeHandler(decided.kind)?.subjectLink);
  return viewFor(actor, decided, now);
}

/**
 * The maker withdraws their own request. A caller who may not see it gets 404; one who may (hr:view)
 * but did not make it gets 403. Lock order (D10), the same as create and a decision: the subject's
 * and the maker's User rows in one ascending-id statement, THEN the request row. The User lock is not
 * optional: the hr.change_cancelled audit insert takes a share lock on the maker's User row through
 * AuditLog_actorId_fkey, and taking that after the request row would invert the order against an
 * approval (User rows, then the request row). When the maker is also the subject, that inversion
 * deadlocked a cancel against a concurrent approve.
 */
export async function cancelHrChangeRequest(actor: HrActor, id: string, body: unknown): Promise<HrChangeRequestView> {
  const { reason } = cancelBody.parse(body ?? {});
  const now = new Date();
  const row = await visibleRequest(actor, id);
  if (!sameUserId(actor.id, row.makerId)) {
    throw new AppError(403, "Only the person who made this request can cancel it.", { code: "HR_CANCEL_NOT_MAKER" });
  }
  await assertOpen(row, now);

  const decided = await hrTransaction(async (tx) => {
    // Canonical ids from the row (B1); the maker's row covers the audit insert's FK share lock.
    await lockUsersInOrder(tx, [subjectLockId(row), row.makerId]);
    await tx.$queryRaw`SELECT id FROM \`HrChangeRequest\` WHERE id = ${row.id} FOR UPDATE`;
    await decisionPause?.(row.id);
    await claim(tx, row.id, now, { status: "CANCELLED", ...decisionNoteColumns(row.kind, row.id, reason || null) });
    // The maker's canonical id is the row's own (B1).
    await auditTx(
      tx,
      row.makerId,
      "hr.change_cancelled",
      HR_CHANGE_ENTITY,
      row.id,
      { kind: row.kind, field: row.field, subjectUserId: row.subjectUserId, makerId: row.makerId },
      ipOf(actor)
    );
    await runOnClosed(tx, row);
    return reread(tx, row.id);
  });
  return viewFor(actor, decided, now);
}

/**
 * The decrypted before and after values, for a caller who holds hr:sensitive:view and may see the
 * request (S3), in any status. Audited as hr.change_revealed with the request, kind, field and subject
 * (so the Audit log can keep a probation reveal from its subject, plan 5 D4) only, never a value, and written BEFORE the values are returned: a reveal that cannot be recorded does
 * not happen. With no handler registered (D1) the new value is the stored masked copy.
 */
export async function revealHrChangeRequest(actor: HrActor, id: string): Promise<HrRevealedValues> {
  const row = await visibleRequest(actor, id);
  assertNotErased(row);
  if (!actor.permissions.includes(permissions.HR_SENSITIVE_VIEW)) {
    throw new AppError(403, "You can't view HR values.", { code: "HR_REVEAL_FORBIDDEN" });
  }
  const ring = getHrKeyRing();
  const actorId = await canonicalUserId(actor.id);
  if (!actorId) throw notFound();
  // N3: the sealed columns, by name.
  const sealed = await prisma.hrChangeRequest.findUnique({ where: { id: row.id }, select: { payloadEnc: true, beforeEnc: true, payloadHash: true } });
  if (!sealed) throw notFound();
  const opened = openPayload(sealed.payloadEnc, hrChangeAad(row.id, "payload"), ring);
  if (!payloadHashMatches(opened.hash, sealed.payloadHash)) throw payloadDamaged();
  const handler = hrChangeHandler(row.kind);
  const parsed = handler?.payloadSchema.safeParse(opened.payload);
  const after = handler && parsed?.success ? handler.after(parsed.data) : (row.afterMasked ?? "XXXX");
  const before = sealed.beforeEnc === null ? null : decryptHrField(sealed.beforeEnc, hrChangeAad(row.id, "before"), ring);
  // Pay (programme phase 8 D17): reading the figures of a waiting change is reading pay, and is recorded as that.
  const action = row.kind === "PAY_RECORD" ? "hr.pay_viewed" : "hr.change_revealed";
  await auditTx(prisma, actorId, action, HR_CHANGE_ENTITY, row.id, { requestId: row.id, kind: row.kind, field: row.field, subjectUserId: row.subjectUserId }, ipOf(actor));
  return { before, after };
}

/** One request as the caller sees it (404 when they may not; 409 HR_REQUEST_ERASED once erased, plan 6 D11). */
export async function getHrChangeRequestView(actor: HrActor, id: string): Promise<HrChangeRequestView> {
  const row = await visibleRequest(actor, id);
  assertNotErased(row);
  return viewFor(actor, row, new Date());
}

/* ------------------------- the subject's own ------------------------- */

const SUBJECT_LIST_MAX = 50;

/** The columns the subject's list needs. Never the reason, the payload hash or a sealed value. */
const SUBJECT_SELECT = {
  id: true,
  kind: true,
  status: true,
  makerId: true,
  field: true,
  fieldLabel: true,
  decisionNote: true,
  decisionNoteEnc: true,
  beforeMasked: true,
  afterMasked: true,
  createdAt: true,
  decidedAt: true,
  expiresAt: true
} as const satisfies Prisma.HrChangeRequestSelect;

/**
 * The subject's own changes (plan 2 D5): what was asked about this person, so an employee without
 * hr:view sees requests about themselves on My HR profile instead of the approvals inbox. The caller
 * is the subject (canonical id, B1) or holds hr:view; anyone else, and an unknown, agent or deleted
 * user, gets the same 404. Only `kinds` (a later kind, such as a pending probation termination, must
 * not show to its subject); PENDING unexpired ones (and an unswept expired one, read as EXPIRED) plus
 * those decided within HR_SUBJECT_CHANGES_DAYS; newest first; at most 50. Masked values only. The
 * maker's reason is never served here, and the decision note only on the caller's own requests.
 */
export async function listSubjectHrChanges(actor: HrActor, subjectUserId: string, kinds: readonly HrChangeKind[]): Promise<HrSubjectChangeView[]> {
  const subjectNotFound = () => new AppError(404, "Person not found", { code: "HR_PERSON_NOT_FOUND" });
  if (typeof subjectUserId !== "string" || subjectUserId === "" || subjectUserId.length > USER_ID_MAX) throw subjectNotFound();
  // Plan 7 D5: the workspace is nobody's subject; its requests are never a person's list.
  if (isWorkspaceSubject(subjectUserId)) throw subjectNotFound();
  const subject = await prisma.user.findFirst({ where: { id: subjectUserId, isAgent: false, deletedAt: null }, select: { id: true } });
  if (!subject || !(sameUserId(actor.id, subject.id) || actor.permissions.includes(permissions.HR_VIEW))) throw subjectNotFound();
  const wanted = kinds.filter(isHrChangeKind);
  if (wanted.length === 0) return [];

  const now = new Date();
  const since = new Date(now.getTime() - HR_SUBJECT_CHANGES_DAYS * DAY_MS);
  // The subject sees every kind asked about them; anyone else not the kinds hidden from them (plan 3a Task 7).
  const self = sameUserId(actor.id, subject.id);
  const visible = self ? null : hrChangeVisibilityWhere(actor.permissions, actor.id);
  // Plan 8 R2 (plan 5/6 hardening): never a hidden-kind request about the caller that they did not make, whatever `kinds` a
  // route passes (today only PROFILE_SENSITIVE, which the rule leaves alone). The loaded row's id when it is the caller's own.
  const ownHidden = hrOwnHiddenWhere(self ? subject.id : actor.id);
  const rows = await prisma.hrChangeRequest.findMany({
    where: {
      subjectUserId: subject.id,
      kind: { in: wanted },
      // PENDING: still open, or expired recently and not swept yet. Decided: within the window.
      OR: [{ status: "PENDING", expiresAt: { gt: since } }, { decidedAt: { gte: since } }],
      AND: [ownHidden, ...(visible ? [visible] : [])]
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: SUBJECT_LIST_MAX,
    select: SUBJECT_SELECT
  });
  const names = await namesFor(rows.map((r) => r.makerId));
  return rows.map((r) => {
    const status = r.status === "PENDING" && now.getTime() >= r.expiresAt.getTime() ? "EXPIRED" : r.status;
    const madeByMe = sameUserId(actor.id, r.makerId);
    return {
      id: r.id,
      status,
      field: r.field,
      fieldLabel: r.fieldLabel,
      beforeMasked: r.beforeMasked,
      afterMasked: r.afterMasked,
      makerName: personRef(r.makerId, names).name,
      madeByMe,
      decisionNote: madeByMe ? readDecisionNote(r) : null,
      createdAt: r.createdAt.toISOString(),
      decidedAt: r.decidedAt ? r.decidedAt.toISOString() : null,
      expiresAt: r.expiresAt.toISOString(),
      canCancel: madeByMe && status === "PENDING"
    };
  });
}

/* ------------------------------- list ------------------------------- */

const listQuery = z.object({
  scope: z.enum(hrApprovalScopes),
  cursor: z.string().min(1).max(REQUEST_ID_MAX).optional(),
  // validate() discards its parse, so a query string arrives as text: digits only, then a number.
  take: z
    .union([z.number(), z.string().regex(/^\d{1,3}$/).transform(Number)])
    .pipe(z.number().int().min(1).max(LIST_TAKE_MAX))
    .optional()
});

type OrderKey = "createdAt" | "decidedAt" | "id";
type Order = ReadonlyArray<readonly [OrderKey, "asc" | "desc"]>;

/** Waiting and pending oldest first (nearest expiry on top); mine newest first; decided by newest
 *  decision, ties broken by createdAt then id. An unswept expired row has no decidedAt and sorts
 *  after every decided one (MySQL puts NULL last in DESC). */
const LIST_ORDER: Record<HrApprovalScope, Order> = {
  waiting: [["createdAt", "asc"], ["id", "asc"]],
  pending: [["createdAt", "asc"], ["id", "asc"]],
  mine: [["createdAt", "desc"], ["id", "desc"]],
  decided: [["decidedAt", "desc"], ["createdAt", "desc"], ["id", "desc"]]
};

/**
 * Keyset pagination: the rows strictly after `c` in `order`. Written out by hand rather than with
 * Prisma's `cursor`, because decidedAt can be NULL and an equality on NULL never matches (MySQL
 * semantics: NULL sorts first ascending, last descending).
 */
function afterCursor(order: Order, c: Pick<HrChangeRow, OrderKey>): Prisma.HrChangeRequestWhereInput {
  const branches: Prisma.HrChangeRequestWhereInput[] = [];
  for (let i = 0; i < order.length; i++) {
    const equalSoFar = order.slice(0, i).map(([key]) => ({ [key]: c[key] ?? null }) as Prisma.HrChangeRequestWhereInput);
    const [key, dir] = order[i];
    const value = c[key] ?? null;
    let strict: Prisma.HrChangeRequestWhereInput | null;
    if (dir === "desc") strict = value === null ? null : { OR: [{ [key]: { lt: value } }, { [key]: null }] };
    else strict = value === null ? { [key]: { not: null } } : { [key]: { gt: value } };
    if (strict) branches.push({ AND: [...equalSoFar, strict] });
  }
  return { OR: branches };
}

/** "Every request" for waitingWithin: no narrowing beyond waitingWhere's base. */
const ALL: Prisma.HrChangeRequestWhereInput = Object.freeze({});

/** Within one checker pool: ALL (a regular holder, or the fallback with no other checker), the
 *  fallback's narrowing (at most two other regular holders, who must be the maker and/or the subject),
 *  or null (nothing). */
function waitingWithin(f: CallerFacts, pool: HrCheckerPoolFacts): Prisma.HrChangeRequestWhereInput | null {
  const regularRoles = new Set(pool.approveRoleNames.filter((name) => name !== SUPER_ADMIN));
  if (f.heldRoles.some((role) => regularRoles.has(role))) return ALL;
  const onFallback = f.heldRoles.includes(SUPER_ADMIN) && pool.approveRoleNames.includes(SUPER_ADMIN) && f.fallbackOn;
  if (!onFallback) return null;
  const others = withoutIds([...pool.regularCheckerIds], [f.id]);
  if (others.length === 0) return ALL;
  if (others.length === 1) return { OR: [{ makerId: others[0] }, { subjectUserId: others[0] }] };
  if (others.length === 2) {
    const [a, b] = others;
    return { OR: [{ makerId: a, subjectUserId: b }, { makerId: b, subjectUserId: a }] };
  }
  return null;
}

/**
 * "Waiting for me" as SQL: the requests the S2 rule would let this caller decide. It narrows only;
 * the final word per row is still checkerVerdict (toHrChangeView's canDecide), and the tests pin
 * that the two agree. Null when the caller can decide nothing.
 *   - a holder of a regular approve role: every open request they neither made nor are the subject of;
 *   - a super admin on the fallback: only where no OTHER regular holder exists, that is where every
 *     regular holder is the request's maker or subject (so at most two of them);
 *   - anyone else: nothing.
 * Each kind is judged on its own pool (plan 3a Task 7): a kind with a viewPermission on the pool of
 * roles granted hr:approve AND that key (CallerFacts.byViewKey), every other kind on the caller's own.
 */
function waitingWhere(f: CallerFacts, open: Prisma.HrChangeRequestWhereInput): Prisma.HrChangeRequestWhereInput | null {
  if (!f.permissions.includes(permissions.HR_APPROVE)) return null;
  const base: Prisma.HrChangeRequestWhereInput = { AND: [open, { NOT: [{ makerId: f.id }, { subjectUserId: f.id }] }] };
  const guarded = hrChangeKindsByViewPermission();
  if (guarded.size === 0) return narrowed(base, waitingWithin(f, f));
  const branches: Prisma.HrChangeRequestWhereInput[] = [];
  const guardedKinds: HrChangeKind[] = [];
  for (const [viewKey, kinds] of guarded) {
    guardedKinds.push(...kinds);
    const branch = narrowed({ kind: { in: kinds } }, waitingWithin(f, f.byViewKey?.get(viewKey) ?? NO_CHECKERS));
    if (branch) branches.push(branch);
  }
  const rest = narrowed({ kind: { notIn: guardedKinds } }, waitingWithin(f, f));
  if (rest) branches.push(rest);
  return branches.length === 0 ? null : { AND: [base, { OR: branches }] };
}

/** `where` narrowed by waitingWithin's answer: null stays null (nothing), ALL adds nothing. */
function narrowed(where: Prisma.HrChangeRequestWhereInput, within: Prisma.HrChangeRequestWhereInput | null): Prisma.HrChangeRequestWhereInput | null {
  if (within === null) return null;
  return within === ALL ? where : { AND: [where, within] };
}

/** The PENDING rows a fallback list may read when waitingWhere's SQL cannot see them (B1). Bounded: such kinds allow one
 *  pending request per field (a PAYROLL_REOPEN: one per month). */
const FALLBACK_WAITING_MAX = 100;

/**
 * Gap fix B1 (2026-12-16): the open requests of a refuseChecker kind that this caller, a super admin on the fallback,
 * may decide only because every other regular checker is refused by the handler. waitingWhere's SQL cannot see those
 * refusals (they live in the sealed payload), so these few rows are judged here, row by row, by toHrChangeView itself
 * (the same verdict as the "waiting" items), and returned by id. Empty for anyone not on a fallback.
 */
async function fallbackOnlyWaitingIds(
  f: CallerFacts,
  open: Prisma.HrChangeRequestWhereInput,
  scoped: (w: Prisma.HrChangeRequestWhereInput) => Prisma.HrChangeRequestWhereInput,
  now: Date
): Promise<string[]> {
  if (!f.permissions.includes(permissions.HR_APPROVE) || !f.heldRoles.includes(SUPER_ADMIN) || !f.fallbackOn) return [];
  const kinds = hrChangeKinds.filter(isHrChangeKind).filter((k) => {
    const pool = poolForKind(f, k);
    return hrChangeHandler(k)?.refuseChecker !== undefined && pool.approveRoleNames.includes(SUPER_ADMIN) && waitingWithin(f, pool) !== ALL;
  });
  if (kinds.length === 0) return [];
  const rows = await prisma.hrChangeRequest.findMany({
    where: scoped({ AND: [open, { kind: { in: [...kinds] } }, { NOT: [{ makerId: f.id }, { subjectUserId: f.id }] }] }),
    orderBy: { createdAt: "asc" },
    take: FALLBACK_WAITING_MAX,
    select: VIEW_SELECT
  });
  if (rows.length === 0) return [];
  const refusals = await checkerRefusals(rows, f, now);
  return rows.filter((r) => viewWithRefusals(r, new Map(), f, now, refusals.get(r.id)).canDecide).map((r) => r.id);
}

/** waitingWhere's answer widened by the fallback-only ids (B1). */
function withFallbackWaiting(waiting: Prisma.HrChangeRequestWhereInput | null, ids: readonly string[]): Prisma.HrChangeRequestWhereInput | null {
  if (ids.length === 0) return waiting;
  const byId: Prisma.HrChangeRequestWhereInput = { id: { in: [...ids] } };
  return waiting ? { OR: [waiting, byId] } : byId;
}

/**
 * The approvals inbox. Holders of hr:view see every request (but a kind hidden from them, and a probation request about
 * themselves, plan 5 D4); anyone else only the ones they made.
 * Scopes: waiting (PENDING, unexpired, and this caller may decide it), pending (PENDING, unexpired),
 * mine (made by the caller, any status), decided (everything else: an unswept expired row lives here
 * and reads EXPIRED). Masked values only; the caller's facts are loaded once per call, never per row.
 */
export async function listHrChangeRequests(actor: HrActor, query: unknown): Promise<HrApprovalsList> {
  const q = listQuery.parse(query);
  const take = q.take ?? LIST_TAKE_DEFAULT;
  const now = new Date();
  const facts = await loadHrCallerFacts(actor);

  const own: Prisma.HrChangeRequestWhereInput | null = actor.permissions.includes(permissions.HR_VIEW) ? null : { makerId: facts.id };
  // Plan 3a Task 7: kinds hidden from this caller (but their own requests) leave the rows and the counts. Plan 5 D4: so does a
  // probation request about the caller, whatever their keys.
  const off = hrChangeKindsOff(actor);
  const moduleOff: Prisma.HrChangeRequestWhereInput | null = off.length > 0 ? { OR: [{ makerId: facts.id }, { kind: { notIn: off } }] } : null;
  const filters = [own, moduleOff, hrChangeVisibilityWhere(actor.permissions, facts.id), hrOwnHiddenWhere(facts.id)].filter(
    (w): w is Prisma.HrChangeRequestWhereInput => w !== null
  );
  const scoped = (w: Prisma.HrChangeRequestWhereInput): Prisma.HrChangeRequestWhereInput => (filters.length > 0 ? { AND: [w, ...filters] } : w);
  const open: Prisma.HrChangeRequestWhereInput = { status: "PENDING", expiresAt: { gt: now } };
  const waiting = withFallbackWaiting(waitingWhere(facts, open), await fallbackOnlyWaitingIds(facts, open, scoped, now));
  const mine: Prisma.HrChangeRequestWhereInput = { makerId: facts.id };
  // `mine` needs no visibility filter: a maker always sees their own requests (D4 hides only requests the caller did not make).
  const byScope: Record<HrApprovalScope, Prisma.HrChangeRequestWhereInput | null> = { waiting, pending: open, mine, decided: { NOT: open } };

  const [waitingCount, pendingCount, mineCount] = await Promise.all([
    waiting ? prisma.hrChangeRequest.count({ where: scoped(waiting) }) : Promise.resolve(0),
    prisma.hrChangeRequest.count({ where: scoped(open) }),
    prisma.hrChangeRequest.count({ where: mine })
  ]);
  const counts = { waiting: waitingCount, pending: pendingCount, mine: mineCount };

  const where = byScope[q.scope];
  if (!where) return { items: [], counts, nextCursor: null };
  const order = LIST_ORDER[q.scope];
  const conditions = [scoped(where)];
  if (q.cursor) {
    // The cursor row only has to be one the caller may see; it may have changed scope since.
    const c = await prisma.hrChangeRequest.findFirst({ where: scoped({ id: q.cursor }), select: { id: true, createdAt: true, decidedAt: true } });
    if (!c) throw new AppError(422, "This list has changed. Reload it.", { code: "HR_CURSOR_INVALID" });
    conditions.push(afterCursor(order, c));
  }
  const rows = await prisma.hrChangeRequest.findMany({
    where: { AND: conditions },
    orderBy: order.map(([key, dir]) => ({ [key]: dir }) as Prisma.HrChangeRequestOrderByWithRelationInput),
    take: take + 1,
    select: VIEW_SELECT
  });
  const page = rows.slice(0, take);
  const names = await namesFor(page.flatMap((r) => [r.subjectUserId, r.makerId, ...(r.checkerId ? [r.checkerId] : [])]));
  const refusals = await checkerRefusals(page, facts, now);
  const items = page.map((r) => viewWithRefusals(r, names, facts, now, refusals.get(r.id))).filter((v) => q.scope !== "waiting" || v.canDecide);
  return { items, counts, nextCursor: rows.length > take ? page[page.length - 1].id : null };
}

/* ------------------------------ expiry ------------------------------ */

const SWEEP_BATCH = 500;

/** One row of the sweep, its own short transaction and conditional flip. A failure is logged by id and code and skipped. */
async function sweepOne(row: ExpiringRow, now: Date): Promise<boolean> {
  try {
    return await prisma.$transaction((tx) => expireRow(tx, row, now));
  } catch (error) {
    console.error(`[hr-change-expiry] could not expire request ${row.id}: ${errorCodeOf(error)}`);
    return false;
  }
}

export type ExpiredHrChange = { id: string; kind: HrChangeRow["kind"]; makerId: string; fieldLabel: string; subjectUserId: string };

/**
 * The daily sweep (Task 6 runs it once per org per day): expires every PENDING request at or past
 * expiresAt through the shared flip (pendingKey cleared, hr.change_expired audited with masked
 * values), one short transaction per row, reading at most SWEEP_BATCH rows at a time. Returns the
 * rows THIS call expired; a row decided or expired concurrently is skipped.
 *
 * One row whose flip fails is logged (request id and error code only, never the message) and left
 * PENDING for tomorrow; the sweep goes on. Each batch's flipped rows are handed to `onBatch` (the
 * worker's maker notices) as soon as the batch is done, so a later failure (a lost connection on the
 * next read) cannot lose the notices of rows already expired.
 */
export async function expireDueHrChangeRequests(
  now: Date = new Date(),
  onBatch?: (rows: ExpiredHrChange[]) => Promise<void>
): Promise<ExpiredHrChange[]> {
  const expired: ExpiredHrChange[] = [];
  // Batches of SWEEP_BATCH in id order, each starting after the last id seen, so a backlog is never
  // read whole and a row that could not be flipped is never read twice (the loop always ends).
  let afterId: string | null = null;
  for (;;) {
    const due: Array<ExpiringRow & { fieldLabel: string }> = await prisma.hrChangeRequest.findMany({
      where: { status: "PENDING", expiresAt: { lte: now }, ...(afterId === null ? {} : { id: { gt: afterId } }) },
      select: { ...EXPIRING_SELECT, fieldLabel: true },
      orderBy: { id: "asc" },
      take: SWEEP_BATCH
    });
    const batch: ExpiredHrChange[] = [];
    for (const { fieldLabel, ...row } of due) {
      if (await sweepOne(row, now)) batch.push({ id: row.id, kind: row.kind, makerId: row.makerId, fieldLabel, subjectUserId: row.subjectUserId });
    }
    expired.push(...batch);
    if (batch.length > 0 && onBatch) await onBatch(batch);
    if (due.length < SWEEP_BATCH) return expired;
    afterId = due[due.length - 1].id;
  }
}

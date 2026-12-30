/**
 * WHAT: the maker-checker handler registry (spec 3.2; plan 1b Task 4). A handler is the whole
 * definition of one kind of HR change: which module gates it, how its payload is validated, what
 * the current value is, how values are masked, and how the change is applied once a second person
 * approves it. The engine (hr-change.service.ts) is generic and knows no kind by name.
 *
 * WHERE HANDLERS COME FROM (D1): phase 1b shipped none; phase 2 adds PROFILE_SENSITIVE
 * (services/hr-profile/profile-change.handler.ts). Phases 2-7 register theirs in
 * handlers/index.ts, which app.ts imports once for its side effect; each module then calls
 * createHrChangeRequest from its own routes. There is deliberately no generic "create a request"
 * route: a request can only be made through a module that owns the kind. Tests register the
 * test-only handler (tests/helpers/hr-test-handler.ts) and reset the registry afterwards.
 *
 * LOCKING CONTRACT: writers of a handler's field must lock the subject's User row; readBefore/apply
 * may assume it. The engine holds that lock (SELECT ... FOR UPDATE, taken before any request row)
 * around every readBefore and apply, so a write to the field elsewhere that locks the same row cannot
 * slip between "the value being replaced" and the apply. A handler's other writes must keep the
 * engine's lock order (D10): User rows in ascending id order, then anything else.
 *
 * CLOSED WITHOUT APPROVAL (HR document changes, R8; DOCUMENT_CHANGE is the first). A handler that keeps something beside its
 * request (a proposed file) cleans it up in onClosed, which the engine runs in the transaction of EVERY close that is not an
 * approval: reject, cancel, and the one expiry flip (the daily sweep, a create that meets a stale request, a decision that meets
 * an expired one). Reject and cancel hold the User rows and the request row; an expiry holds the request row ONLY. So onClosed
 * may lock rows that no path locks BEFORE a request row while a request of the kind is PENDING, and never a User row.
 *
 * WORKSPACE SCOPE (plan 7 D5; PAYROLL_REOPEN is the first). A handler with `scope: "workspace"` has no
 * person subject: its requests store subjectUserId = HR_WORKSPACE_SUBJECT_ID ("workspace", never a User
 * id). The engine skips the subject lookup and the subject lock (it locks only the maker and checker
 * rows), sends no subject or fraud notice, and never lists the request for a person. Registration
 * refuses it together with allowInactiveSubject, allowDeletedSubject, sensitive: true or a subjectLink
 * (all four are about a person). `refuseChecker` is a handler's own refusal of a would-be checker,
 * after the engine's rules, in both the view (canDecide) and approve (403 with its code).
 *
 * TWO OPTIONAL HOOKS (plan 5 D7; PROBATION_EXTEND is the first to use them). Without them a handler
 * behaves exactly as in 1b.
 *   - assertAvailable: a gate the engine runs before create's and approve's transaction (after the
 *     module gate), never under a lock, so it may read the control plane. An AppError refuses; any
 *     other error is 500 HR_APPLY_FAILED, logged by code. Reject, cancel, reveal and the expiry sweep
 *     never call it: a request stays closable when its feature is switched off.
 *   - afterApproved: a side effect after the approval COMMITTED (a notice), handed to runInBackground.
 *     A throw is logged by request id and code and never reaches the caller or undoes the approval.
 */
import type { HrChangeKind, Prisma } from "@prisma/client";
import type { z } from "zod";
import { hrChangeKinds, hrChangeScopes, hrmsModules, type HrChangeFlag, type HrChangeScope, type HrmsModule } from "@timesheet/shared";

export interface HrActor {
  id: string;
  /** The ACTIVE role (req.user.role). Never the S2 checker rule: that reads HELD roles. */
  role: string;
  /** The active role's resolved permission keys (req.user.permissions). */
  permissions: readonly string[];
  /** What the active role has lost (req.user.deniedModules). The list leaves out requests of those modules. */
  deniedModules?: readonly string[];
  ip?: string;
}

export interface HrApplyContext<P> {
  tx: Prisma.TransactionClient;
  requestId: string;
  subjectUserId: string;
  makerId: string;
  checkerId: string;
  field: string;
  payload: P;
}

/** What afterApproved gets (plan 5 D7): the canonical ids, the payload as parsed inside the decision
 *  transaction, and `before`, the value the approval replaced as readBefore returned it under the locks
 *  (equal to the one sealed at creation). Plaintext: never log it. */
export interface HrAfterApprovedContext<P> {
  requestId: string;
  subjectUserId: string;
  makerId: string;
  checkerId: string;
  payload: P;
  before: string | null;
}

/** What onClosed gets: ids and the request's field, never a value. */
export interface HrClosedContext {
  requestId: string;
  subjectUserId: string;
  field: string;
}

export interface HrMatchIndex {
  index: string;
  candidates: readonly string[];
  flag: HrChangeFlag;
}

export interface HrChangeHandler<P = unknown> {
  kind: HrChangeKind;
  /** Gate on create and approve (D9). */
  module: HrmsModule;
  /** Sensitive changes send the subject an unmuteable notice (D8). */
  sensitive: boolean;
  payloadSchema: z.ZodType<P>;
  /** /^[A-Za-z0-9_.-]{1,64}$/, "-" when the kind has no field. */
  field(payload: P): string;
  /** At most 80 characters. */
  fieldLabel(field: string): string;
  /** Who may make the request. Default: the actor's permissions include "hr:manage". Both ids are
   *  the canonical ones the database returned (B1), so `actor.id === subjectUserId` is a safe
   *  self-check. */
  mayMake?(actor: HrActor, subjectUserId: string): boolean;
  readBefore(tx: Prisma.TransactionClient, subjectUserId: string, payload: P): Promise<string | null>;
  /** The new value as display text. Encrypted inside the payload, never stored plain. */
  after(payload: P): string;
  /** Usually maskLast4. At most 120 characters, and never containing the whole value unless it is
   *  all redaction ("XXXX"). The engine passes the request's field (plan 2 Task 3), so one handler
   *  can mask each of its fields its own way; a one-argument mask still fits. */
  mask(value: string, field: string): string;
  /** Optional: a fixed warning CODE for the checker (plan 2 D10; one of hrChangeFlags), computed
   *  inside create's transaction after readBefore, the subject's User row locked. Never a value or a
   *  name: the engine refuses anything outside hrChangeFlags before writing. */
  flag?(tx: Prisma.TransactionClient, subjectUserId: string, payload: P): Promise<HrChangeFlag | null>;
  /** Optional (plan 2 D10): the requested value's keyed blind index, for duplicate detection across
   *  people's PENDING requests. `index` (the active ring version, at most 80 characters) is stored on
   *  the request as `matchIdx` while it is PENDING and never served; `candidates` (every ring version,
   *  `index` among them) are what other requests are looked up by; `flag` is the code set on both
   *  requests when another person's PENDING request of this kind carries a candidate. Null when the
   *  payload has nothing to match (a PAN change under a bank handler, say). Never plaintext. */
  matchIndex?(payload: P): HrMatchIndex | null;
  /** Optional: the app path where the SUBJECT sees this change (plan 2 D7), used by the subject's
   *  notice and, when the maker is the subject, the maker's decided notice. Must start with "/app/".
   *  Without one the subject's notice carries no link (1b). */
  subjectLink?: string;
  /** Optional (plan 3a Task 7): a permission KEY a caller's active role must hold, on top of the
   *  engine's own rules, to see requests of this kind at all: absent from every inbox scope and count,
   *  the subject's list and the "any requests" hint, and the same 404 as an unknown id on view,
   *  reveal, approve and reject. The maker always sees their own (they could see what they asked
   *  about). Only checkers whose roles hold it are told about a new request. DOCUMENT_PURGE sets
   *  hr:documents:sensitive: its field is a document id, and a medical document's very existence is
   *  hidden from anyone without that key. */
  viewPermission?: string;
  /** Optional (plan 3a Task 7): the subject may be a deactivated or pending-verification human; never a
   *  deleted user or an AI agent. Without it the subject must be an ACTIVE human, as in 1b. Only the
   *  subject is relaxed: the maker and the checker are always active humans. DOCUMENT_PURGE sets it, so
   *  a leaver's document can still be destroyed. */
  allowInactiveSubject?: boolean;
  /** Optional (plan 6 D10; RETENTION_ERASE): the subject may also be a DELETED human, so a deleted former employee's HR
   *  record can still be erased. Only together with allowInactiveSubject: true (registration refuses it alone). Never an AI
   *  agent; the maker and the checker are always active humans. */
  allowDeletedSubject?: boolean;
  /** Runs inside the decision transaction, the subject's User row locked; throw an AppError to
   *  refuse. Any other error is reported as 500 HR_APPLY_FAILED and logged by code only. */
  apply(ctx: HrApplyContext<P>): Promise<void>;
  /** Optional: how long the decision's transaction may take when "apply" does much more than one change, and what is said when that
   *  was not enough. Without it the client's usual limit counts, and running out of time looks like contention. */
  longApply?: HrLongApply;
  /** Optional (plan 5 D7): a gate run before create's and approve's transaction, never under a lock.
   *  Throw an AppError to refuse; anything else is 500 HR_APPLY_FAILED. Never run by reject, cancel,
   *  reveal or the expiry sweep. */
  assertAvailable?(): Promise<void>;
  /** Optional (plan 5 D7): runs once after an approval commits, in the background. Never runs for a
   *  rejected, flagged or failed approval. A throw is logged by request id and code only. */
  afterApproved?(ctx: HrAfterApprovedContext<P>): Promise<void>;
  /** Optional (HR document changes, R8): the request was closed WITHOUT an approval (rejected, cancelled, expired). Runs in the
   *  same transaction, after the status flipped; a throw undoes the close (500 HR_APPLY_FAILED unless it is an AppError). It
   *  gets ids only and must work without the HR keys. Locks: see CLOSED WITHOUT APPROVAL above. */
  onClosed?(tx: Prisma.TransactionClient, closed: HrClosedContext): Promise<void>;
  /** Optional (plan 7 D5): "workspace" = no person subject; subjectUserId is HR_WORKSPACE_SUBJECT_ID.
   *  Default "person". readBefore and apply get HR_WORKSPACE_SUBJECT_ID as the subject id. */
  scope?: HrChangeScope;
  /** Optional (plan 7 D5): a handler-specific refusal of a would-be checker, after the engine's own rules
   *  (self, eligibility). Pure and synchronous: no I/O. A fixed code and message, never a value or a name.
   *  The view sets canDecide false with this message; approve refuses 403 with this code. */
  refuseChecker?(checkerId: string, payload: P): HrCheckerRefusal | null;
}

export interface HrLongApply {
  timeoutMs: number;
  /** Nothing was written then. A fixed text, never a name. */
  tooLong: HrCheckerRefusal;
}

export interface HrCheckerRefusal {
  code: string;
  message: string;
}

/** An in-app path under /app/: letters, digits, "_" and "-" between slashes (no query, no host, no ".."). */
const SUBJECT_LINK = /^\/app\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/;

const handlers = new Map<HrChangeKind, HrChangeHandler>();

/** allowInactiveSubject and allowDeletedSubject are booleans when set, and a deleted subject implies an inactive one
 *  (plan 6 D10): a handler cannot admit a deleted user while refusing a deactivated one. */
function assertSubjectFlags(h: Pick<HrChangeHandler, "kind" | "allowInactiveSubject" | "allowDeletedSubject">): void {
  for (const flag of ["allowInactiveSubject", "allowDeletedSubject"] as const) {
    if (h[flag] !== undefined && typeof h[flag] !== "boolean") throw new Error(`The ${h.kind} handler's ${flag} must be true or false.`);
  }
  if (h.allowDeletedSubject === true && h.allowInactiveSubject !== true) {
    throw new Error(`The ${h.kind} handler's allowDeletedSubject needs allowInactiveSubject: true.`);
  }
}

/** A workspace-scope handler (plan 7 D5) has no person, so none of the person-only options may be set. */
function assertScope(h: Pick<HrChangeHandler, "kind" | "scope" | "allowInactiveSubject" | "allowDeletedSubject" | "sensitive" | "subjectLink">): void {
  if (h.scope === undefined) return;
  if (!(hrChangeScopes as readonly string[]).includes(h.scope)) throw new Error(`The ${h.kind} handler's scope must be "person" or "workspace".`);
  if (h.scope !== "workspace") return;
  const personOnly = [h.allowInactiveSubject === true, h.allowDeletedSubject === true, h.sensitive === true, h.subjectLink !== undefined];
  if (personOnly.some(Boolean)) {
    throw new Error(`The ${h.kind} handler's workspace scope cannot take allowInactiveSubject, allowDeletedSubject, sensitive or a subjectLink.`);
  }
}

/** Registers a FROZEN SHALLOW COPY of the handler, validated after copying: a later mutation of the
 *  caller's object (a subjectLink swapped for an outside URL, a method replaced) can never reach the
 *  engine or slip past the checks below, and the stored copy itself cannot be changed. */
export function registerHrChangeHandler<P>(handler: HrChangeHandler<P>): void {
  const h: HrChangeHandler<P> = Object.freeze({ ...handler });
  if (!(hrChangeKinds as readonly string[]).includes(h.kind)) throw new Error(`Unknown HR change kind "${String(h.kind)}".`);
  if (!(hrmsModules as readonly string[]).includes(h.module)) throw new Error(`Unknown HRMS module "${String(h.module)}" for ${h.kind}.`);
  if (h.subjectLink !== undefined && !SUBJECT_LINK.test(h.subjectLink)) throw new Error(`The ${h.kind} handler's subjectLink must be an /app/ path.`);
  if (h.viewPermission !== undefined && !(typeof h.viewPermission === "string" && /^[a-z]+(?::[a-z]+)+$/.test(h.viewPermission))) {
    throw new Error(`The ${h.kind} handler's viewPermission must be a permission key.`);
  }
  assertSubjectFlags(h);
  assertScope(h);
  for (const hook of ["assertAvailable", "afterApproved", "refuseChecker", "onClosed"] as const) {
    if (h[hook] !== undefined && typeof h[hook] !== "function") throw new Error(`The ${h.kind} handler's ${hook} must be a function.`);
  }
  if (handlers.has(h.kind)) throw new Error(`An HR change handler for ${h.kind} is already registered.`);
  handlers.set(h.kind, h as unknown as HrChangeHandler);
}

export function hrChangeHandler(kind: HrChangeKind): HrChangeHandler | null {
  return handlers.get(kind) ?? null;
}

/** The kinds whose handler's viewPermission these permission keys lack (see HrChangeHandler.viewPermission). */
export function hrChangeKindsHiddenFrom(permissionKeys: readonly string[]): HrChangeKind[] {
  return [...handlers.values()].filter((h) => h.viewPermission !== undefined && !permissionKeys.includes(h.viewPermission)).map((h) => h.kind);
}

/** Every registered viewPermission and the kinds it guards (plan 3a Task 7), in registration order. */
export function hrChangeKindsByViewPermission(): Map<string, HrChangeKind[]> {
  const byKey = new Map<string, HrChangeKind[]>();
  for (const h of handlers.values()) {
    if (h.viewPermission === undefined) continue;
    byKey.set(h.viewPermission, [...(byKey.get(h.viewPermission) ?? []), h.kind]);
  }
  return byKey;
}

/** Tests only: a production process must never be able to drop its handlers. */
export function resetHrChangeHandlersForTests(): void {
  if (process.env.NODE_ENV !== "test") throw new Error("resetHrChangeHandlersForTests runs only under NODE_ENV=test.");
  handlers.clear();
}

/** "XXXX" + at most the last min(4, floor(length / 2)) characters, so a mask never shows more than
 *  half of a short value ("1234" -> "XXXX34", "1" -> "XXXX"). Counted in code points, so a value
 *  ending in an emoji or other astral character is never cut in half. */
export function maskLast4(value: string): string {
  const chars = Array.from(value);
  const shown = Math.min(4, Math.floor(chars.length / 2));
  return shown > 0 ? `XXXX${chars.slice(-shown).join("")}` : "XXXX";
}

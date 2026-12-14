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
 */
import type { Prisma } from "@prisma/client";
import type { z } from "zod";
import { hrChangeKinds, hrmsModules, type HrChangeFlag, type HrChangeKind, type HrmsModule } from "@timesheet/shared";

export interface HrActor {
  id: string;
  /** The ACTIVE role (req.user.role). Never the S2 checker rule: that reads HELD roles. */
  role: string;
  /** The active role's resolved permission keys (req.user.permissions). */
  permissions: readonly string[];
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
  /** Runs inside the decision transaction, the subject's User row locked; throw an AppError to
   *  refuse. Any other error is reported as 500 HR_APPLY_FAILED and logged by code only. */
  apply(ctx: HrApplyContext<P>): Promise<void>;
}

/** An in-app path under /app/: letters, digits, "_" and "-" between slashes (no query, no host, no ".."). */
const SUBJECT_LINK = /^\/app\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/;

const handlers = new Map<HrChangeKind, HrChangeHandler>();

/** Registers a FROZEN SHALLOW COPY of the handler, validated after copying: a later mutation of the
 *  caller's object (a subjectLink swapped for an outside URL, a method replaced) can never reach the
 *  engine or slip past the checks below, and the stored copy itself cannot be changed. */
export function registerHrChangeHandler<P>(handler: HrChangeHandler<P>): void {
  const h: HrChangeHandler<P> = Object.freeze({ ...handler });
  if (!(hrChangeKinds as readonly string[]).includes(h.kind)) throw new Error(`Unknown HR change kind "${String(h.kind)}".`);
  if (!(hrmsModules as readonly string[]).includes(h.module)) throw new Error(`Unknown HRMS module "${String(h.module)}" for ${h.kind}.`);
  if (h.subjectLink !== undefined && !SUBJECT_LINK.test(h.subjectLink)) throw new Error(`The ${h.kind} handler's subjectLink must be an /app/ path.`);
  if (handlers.has(h.kind)) throw new Error(`An HR change handler for ${h.kind} is already registered.`);
  handlers.set(h.kind, h as unknown as HrChangeHandler);
}

export function hrChangeHandler(kind: HrChangeKind): HrChangeHandler | null {
  return handlers.get(kind) ?? null;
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

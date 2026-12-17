/**
 * WHAT: the work-email swap guards (spec 6 S1; plan 2 D8). The fraud they stop: change someone's work
 * email to an address the attacker reads, then change their bank account, so the "your bank details
 * changed" notice goes to the attacker. Three guards:
 *   - guardWorkEmailChange: a work email cannot change while a sensitive HR request about the person
 *     is waiting (409 HR_EMAIL_LOCKED), and a change is recorded (previousWorkEmail,
 *     workEmailChangedAt on EmployeeProfile). Called by the user PATCH inside its transaction, after
 *     its User lock (Task 4), so it reads and writes through that `tx`.
 *   - assertBankCoolingOver: a bank change is refused for HR_BANK_COOLING_HOURS after a work-email
 *     change (409 HR_BANK_COOLING). The request route checks it first for the friendly message; the
 *     PROFILE_SENSITIVE handler checks it under the subject's row lock in readBefore (create AND
 *     approve, whoever calls the engine) and again in apply, which closes the
 *     create-versus-email-change race.
 *   - subjectNoticeAddresses: for HR_EMAIL_SWAP_NOTICE_DAYS after a change, the subject's notices go
 *     to the previous address as well as the current one. A second change inside that window keeps
 *     the first previous address (A -> X -> Y still notifies A). The previous address is skipped when
 *     another live (not deleted) account holds it now, so A's notices never go to B.
 *
 * Retention: previousWorkEmail is kept only while it has a use, i.e. until both windows (the notice
 * window and the bank cooling) are over. After that it and workEmailChangedAt are set to null:
 * lazily where the address is read (subjectNoticeAddresses; guardWorkEmailChange overwrites a stale
 * pair anyway), and by forgetExpiredWorkEmailSwaps, the daily sweep (workers/hr-change-expiry.worker.ts).
 *
 * previousWorkEmail is in TENANT_CLIENT_OMIT: it is asked for by name here and nowhere else outside
 * the profile service. The addresses never reach a log or an error message.
 */
import type { Prisma } from "@prisma/client";
import { HR_BANK_COOLING_HOURS, HR_EMAIL_SWAP_NOTICE_DAYS } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { hasPendingSensitiveHrRequest } from "../hr-change/hr-change.service.js";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const sameAddress = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** How long a recorded swap has a use: the longer of the notice window and the bank cooling. */
const SWAP_RETENTION_MS = Math.max(HR_EMAIL_SWAP_NOTICE_DAYS * DAY_MS, HR_BANK_COOLING_HOURS * HOUR_MS);
/** Rows per batch of the daily sweep. */
const SWAP_SWEEP_BATCH = 200;

/** A swap recorded at or before this has no use left (both windows are over). */
export function workEmailSwapCutoff(now: Date): Date {
  return new Date(now.getTime() - SWAP_RETENTION_MS);
}

/** The pair a forget writes. */
const FORGOTTEN_SWAP = { previousWorkEmail: null, workEmailChangedAt: null } as const;

/** "YYYY-MM-DD HH:mm UTC". */
const utcMinute = (d: Date) => `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)} UTC`;

/**
 * Inside the user PATCH transaction, after its User lock: 409 HR_EMAIL_LOCKED while a sensitive
 * request is pending, else upsert previousWorkEmail = the old address, workEmailChangedAt = now; while
 * the stored change is younger than HR_EMAIL_SWAP_NOTICE_DAYS, the stored previousWorkEmail is kept
 * and only workEmailChangedAt moves (A -> X -> Y still notifies A). The
 * caller decides that the email really changed (case-insensitively); `userId` is canonical.
 */
export async function guardWorkEmailChange(tx: Prisma.TransactionClient, userId: string, previousEmail: string, now: Date): Promise<void> {
  if (await hasPendingSensitiveHrRequest(userId, tx)) {
    throw new AppError(409, "This person has an HR change waiting for approval. Decide or cancel it before changing their work email.", {
      code: "HR_EMAIL_LOCKED"
    });
  }
  // A -> X -> Y inside the notice window: keep A. The address the person had before the FIRST change
  // is the one an attacker who swapped it cannot read, so it keeps getting the notices; only the
  // change time moves (which also restarts the bank cooling and the notice window).
  const stored = await tx.employeeProfile.findUnique({ where: { userId }, select: { previousWorkEmail: true, workEmailChangedAt: true } });
  const changedAt = stored?.workEmailChangedAt;
  const withinWindow = changedAt ? now.getTime() - changedAt.getTime() < HR_EMAIL_SWAP_NOTICE_DAYS * DAY_MS : false;
  const data = withinWindow && stored?.previousWorkEmail ? { workEmailChangedAt: now } : { previousWorkEmail: previousEmail, workEmailChangedAt: now };
  await tx.employeeProfile.upsert({
    where: { userId },
    create: { userId, previousWorkEmail: previousEmail, workEmailChangedAt: now },
    update: data,
    select: { userId: true }
  });
}

/** 409 HR_BANK_COOLING when workEmailChangedAt is within HR_BANK_COOLING_HOURS of now. */
export async function assertBankCoolingOver(db: Prisma.TransactionClient, userId: string, now: Date): Promise<void> {
  const row = await db.employeeProfile.findUnique({ where: { userId }, select: { workEmailChangedAt: true } });
  const changedAt = row?.workEmailChangedAt;
  if (!changedAt) return;
  const until = new Date(changedAt.getTime() + HR_BANK_COOLING_HOURS * HOUR_MS);
  if (now.getTime() < until.getTime()) {
    throw new AppError(
      409,
      `The work email on this record changed less than ${HR_BANK_COOLING_HOURS} hours ago, so bank details can change from ${utcMinute(until)}.`,
      { code: "HR_BANK_COOLING" }
    );
  }
}

/** Does a live account other than `userId` hold this address now? (User.email's collation is case-insensitive.) */
async function heldByAnotherAccount(userId: string, address: string): Promise<boolean> {
  const holders = await prisma.user.count({ where: { email: address.trim(), deletedAt: null, id: { not: userId } } });
  return holders > 0;
}

/**
 * The lazy half of the retention rule: forget this subject's swap once both windows are over. The
 * condition is repeated in the UPDATE, so a change recorded meanwhile (workEmailChangedAt = now) is
 * never undone. One row, one autocommit statement on EmployeeProfile alone, touching no foreign key:
 * it takes no User lock and so needs none of D12's ordering. A failure is logged by code only and
 * never stops the notice that read the row.
 */
async function forgetStaleSwap(userId: string, now: Date): Promise<void> {
  try {
    await prisma.employeeProfile.updateMany({ where: { userId, workEmailChangedAt: { lte: workEmailSwapCutoff(now) } }, data: FORGOTTEN_SWAP });
  } catch (error) {
    console.error(`[hr-email-swap] forgetting a stale swap failed: ${errorCodeOf(error)}`);
  }
}

/** The addresses a subject notice goes to: the current work email, plus previousWorkEmail when it
 *  changed within HR_EMAIL_SWAP_NOTICE_DAYS, differs (case-insensitively) and no other live account
 *  holds it now. Empty for an unknown user. A swap past both windows is forgotten on the way. */
export async function subjectNoticeAddresses(userId: string, now: Date): Promise<string[]> {
  const [user, profile] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { email: true } }),
    prisma.employeeProfile.findUnique({ where: { userId }, select: { previousWorkEmail: true, workEmailChangedAt: true } })
  ]);
  const addresses = user?.email ? [user.email] : [];
  const previous = profile?.previousWorkEmail;
  const changedAt = profile?.workEmailChangedAt;
  if (changedAt && changedAt.getTime() <= workEmailSwapCutoff(now).getTime()) await forgetStaleSwap(userId, now);
  const recent = changedAt ? now.getTime() - changedAt.getTime() < HR_EMAIL_SWAP_NOTICE_DAYS * DAY_MS : false;
  if (previous && recent && !addresses.some((a) => sameAddress(a, previous)) && !(await heldByAnotherAccount(userId, previous))) {
    addresses.push(previous);
  }
  return addresses;
}

/**
 * The daily sweep half of the retention rule, for the current tenant: every swap recorded at or
 * before the cutoff gets previousWorkEmail and workEmailChangedAt set to null. Batches of
 * SWAP_SWEEP_BATCH in userId order, each starting after the last id seen, so a backlog is never read
 * whole and the loop always ends. The ids are read without locks; each UPDATE names them by primary
 * key and repeats the cutoff, so it locks only those rows and never undoes a change recorded since
 * the read (that row no longer matches). Idempotent. Returns how many rows were cleared; never logs
 * an address.
 */
export async function forgetExpiredWorkEmailSwaps(now: Date = new Date()): Promise<number> {
  const stale = { workEmailChangedAt: { lte: workEmailSwapCutoff(now) } };
  let cleared = 0;
  let afterId: string | null = null;
  for (;;) {
    const where: Prisma.EmployeeProfileWhereInput = afterId === null ? stale : { ...stale, userId: { gt: afterId } };
    const rows = await prisma.employeeProfile.findMany({ where, select: { userId: true }, orderBy: { userId: "asc" }, take: SWAP_SWEEP_BATCH });
    if (rows.length === 0) break;
    const { count } = await prisma.employeeProfile.updateMany({ where: { ...stale, userId: { in: rows.map((r) => r.userId) } }, data: FORGOTTEN_SWAP });
    cleared += count;
    if (rows.length < SWAP_SWEEP_BATCH) break;
    afterId = rows[rows.length - 1].userId;
  }
  return cleared;
}

/**
 * HRMS gap fix C4 (2026-12-16): a change of the probation length (GlobalAttendanceSettings.probationMonths) must not silently
 * move every default probation end. Plan 5 D9's join-date freeze (user.controller.ts#freezeProbationEnd) covered a join-date
 * edit; this covers the other input of the default end, the months.
 *
 * THE RULE: while People (HR) core AND probation are on (probationNeedsRequest, read BEFORE the transaction: a control-plane
 * read), a settings save whose probationMonths DIFFERS from the stored value first writes, for everyone currently on probation
 * on a DEFAULT end, the end the OLD months put in force into User.probationEndDate. "On a default end" = a counted person
 * (COUNTED_PEOPLE: not deactivated, not an agent), unconfirmed, no probationEndDate of their own, a join date, and not settled
 * (probationState's rule: a default end more than SETTLED_AFTER_DAYS in the past was never tracked; freezing it would list a
 * long-confirmed person as overdue). Moving a frozen end later still needs a PROBATION_EXTEND request. People joining after the
 * save get the new months.
 *
 * ONE TRANSACTION with the settings write (the caller's), READ COMMITTED: the candidates (a plain read), then the actor's and
 * the candidates' User rows FOR UPDATE in ONE ascending statement (lockProfileSubject: the HR engine's order; the actor's row
 * because the audit insert share-locks it), then the GlobalAttendanceSettings row FOR UPDATE (two saves serialise; the months
 * compared are the ones committed last), then the re-read under the locks and one conditional write per distinct end date (still no end,
 * still unconfirmed; chunked by 1000 ids) and one audit insert, a row per person: hr.probation_end_frozen { field: "probationEndDate", cause: "probationMonths" }: no date, no
 * name (the hr.probation_ prefix keeps it behind hr:view and out of Ask AI, plan 5 D14). User rows before the settings row:
 * no path holds the settings row while waiting for a User row, so the two orders never cycle.
 *
 * WIRING: this module registers its save wrapper with settings-save.service.ts at load (registerAttendanceSettingsSaveWrapper),
 * and app.ts imports it for that side effect: settings-save must import nothing of probation (the policy import reaches it from
 * modules the HR AI boundary guards). A save without probationMonths, or with HRMS off, runs the plain write. A concurrent save
 * of the same row is 409 SETTINGS_BUSY "Someone else is changing these settings right now. Try again."
 *
 * IDEMPOTENT: the same months again change nothing (no write, no audit row, and no User row locked: the settings screen
 * re-sends the stored months on every save); a frozen end is explicit, so a later change skips it. RESIDUAL: a join date written between the candidate read and the locks is not frozen (that person's default end is the
 * new months' one, as if they joined after the save).
 */
import { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { serverTimezone } from "../../config/env.js";
import { todayKeyFor } from "../attendance-day-status.js";
import { auditManyTx } from "../audit.service.js";
import { AppError } from "../../middleware/error.js";
import { HR_TX_OPTIONS, isHrLockContention } from "../hr-change/hr-change.service.js";
import { lockProfileSubject } from "../hr-profile/profile.service.js";
import { COUNTED_PEOPLE } from "../people-visibility.service.js";
import { defaultProbationEnd, probationState } from "../probation.service.js";
import { registerAttendanceSettingsSaveWrapper, type AttendanceSettingsSaveWrapper } from "../settings-save.service.js";
import { probationNeedsRequest } from "./probation-access.js";

const SETTINGS_ID = "global";
const DEFAULT_MONTHS = 3;
const dateKey = (d: Date) => d.toISOString().slice(0, 10);
/** Ids per UPDATE ... WHERE id IN (...). */
const WRITE_CHUNK = 1000;
/** The engine's READ COMMITTED with room for a large freeze (Prisma's default is 5 s): a timeout is still a 409, never a
 *  half-written freeze (the transaction rolls back). */
const FREEZE_TX_OPTIONS = { ...HR_TX_OPTIONS, maxWait: 10_000, timeout: 60_000 } as const;

const storedMonths = async (tx: Prisma.TransactionClient): Promise<number> =>
  Number((await tx.globalAttendanceSettings.findUnique({ where: { id: SETTINGS_ID }, select: { probationMonths: true } }))?.probationMonths ?? DEFAULT_MONTHS);
const lockSettings = (tx: Prisma.TransactionClient) => tx.$queryRaw`SELECT id FROM \`GlobalAttendanceSettings\` WHERE id = ${SETTINGS_ID} FOR UPDATE`;

/** Another save changed the probation length while this one ran (the caller answers 409, nothing written). */
export class ProbationMonthsChanged extends Error {
  constructor() {
    super("probationMonths changed during the save");
    this.name = "ProbationMonthsChanged";
  }
}

/** People on a default end: the freeze's candidates (re-read under the locks with the same filter). */
const ON_DEFAULT_END: Prisma.UserWhereInput = { ...COUNTED_PEOPLE, probationConfirmedAt: null, probationEndDate: null, joinDate: { not: null } };

/** Before the transaction (a control-plane read): may this save need the freeze? Only when it sends probationMonths and People
 *  (HR) core and probation are on now. */
export async function probationMonthsFreezeApplies(body: { probationMonths?: number | null }): Promise<boolean> {
  if (body.probationMonths === undefined || body.probationMonths === null) return false;
  return probationNeedsRequest();
}

/**
 * Inside the save's transaction, BEFORE the settings write: when `nextMonths` differs from the stored months, freezes the
 * default ends the stored months put in force (see the header). Returns the ids frozen (canonical, as locked).
 */
export async function freezeProbationEndsForMonthsTx(tx: Prisma.TransactionClient, actorId: string, nextMonths: number, now: Date = new Date()): Promise<string[]> {
  // The usual save re-sends the stored months: no User row is locked for it. Confirmed under the settings row's lock; a change
  // committed in between (another save) is the 409 the caller maps to "try again", nothing written.
  if ((await storedMonths(tx)) === nextMonths) {
    await lockSettings(tx);
    if ((await storedMonths(tx)) !== nextMonths) throw new ProbationMonthsChanged();
    return [];
  }
  const candidates = (await tx.user.findMany({ where: ON_DEFAULT_END, select: { id: true } })).map((u) => u.id);
  if (candidates.length > 0) await lockProfileSubject(tx, candidates[0], actorId, ...candidates.slice(1));
  await lockSettings(tx);
  if (candidates.length === 0) return [];
  const months = await storedMonths(tx);
  if (months === nextMonths) return [];

  const locked = await tx.user.findMany({ where: { AND: [ON_DEFAULT_END, { id: { in: candidates } }] }, select: { id: true, joinDate: true }, orderBy: { id: "asc" } });
  const frozen = await writeEndsByDate(tx, endsByDate(locked, months, todayKeyFor(now, null, serverTimezone)));
  await auditManyTx(tx, actorId, "hr.probation_end_frozen", "User", frozen, { field: "probationEndDate", cause: "probationMonths" });
  return frozen;
}

/** The locked people grouped by the default end the stored months put in force; settled ones left out. */
function endsByDate(people: ReadonlyArray<{ id: string; joinDate: Date | null }>, months: number, today: string): Map<string, string[]> {
  const byEnd = new Map<string, string[]>();
  for (const person of people) {
    if (!person.joinDate) continue;
    const joinDate = dateKey(person.joinDate);
    if (probationState({ joinDate, probationEndDate: null, confirmedAt: null }, months, today, 0).settled) continue;
    const end = defaultProbationEnd(joinDate, months);
    byEnd.set(end, [...(byEnd.get(end) ?? []), person.id]);
  }
  return byEnd;
}

/**
 * One conditional write per distinct end date (chunked), not one per person: a few hundred people on probation must not run
 * the transaction out of time. The rows are locked and were re-read under the locks with the same filter, so every write
 * lands; a short count would mean the locks did not hold, and the whole save rolls back as a 409 (try again).
 */
async function writeEndsByDate(tx: Prisma.TransactionClient, byEnd: Map<string, string[]>): Promise<string[]> {
  const frozen: string[] = [];
  for (const [end, ids] of byEnd) {
    for (let i = 0; i < ids.length; i += WRITE_CHUNK) {
      const chunk = ids.slice(i, i + WRITE_CHUNK);
      const { count } = await tx.user.updateMany({
        where: { id: { in: chunk }, probationEndDate: null, probationConfirmedAt: null },
        data: { probationEndDate: new Date(`${end}T00:00:00Z`) }
      });
      if (count !== chunk.length) throw new ProbationMonthsChanged();
      frozen.push(...chunk);
    }
  }
  return frozen;
}

const settingsBusy = () => new AppError(409, "Someone else is changing these settings right now. Try again.", { code: "SETTINGS_BUSY" });

/** The settings save's wrapper: a save carrying probationMonths, with the freeze in force, writes inside the freeze's transaction. */
export const probationMonthsSaveWrapper: AttendanceSettingsSaveWrapper = (actorId, body, write) => {
  if (body.probationMonths === undefined || body.probationMonths === null) return null;
  const months = body.probationMonths;
  return (async () => {
    if (!(await probationMonthsFreezeApplies(body))) return write(prisma);
    try {
      return await prisma.$transaction(async (tx) => {
        await freezeProbationEndsForMonthsTx(tx, actorId, months);
        return write(tx);
      }, FREEZE_TX_OPTIONS);
    } catch (error) {
      if (error instanceof ProbationMonthsChanged || isHrLockContention(error)) throw settingsBusy();
      throw error;
    }
  })();
};

registerAttendanceSettingsSaveWrapper(probationMonthsSaveWrapper);

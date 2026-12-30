/**
 * Working out a run, in the background and in small groups. The new results lie beside the old ones under their own number (`calcId`) and
 * count only when the last step puts that number on the run, in one write that needs the run to be still waiting for exactly this
 * calculation. So a stop in the middle, a second calculation or an approval meanwhile can never mix or replace figures.
 */
import { randomUUID } from "node:crypto";
import type { HrSalaryRun, Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { openHrText, sealHrText } from "../hr-support/seal.js";
import { ENGINE_VERSION } from "../salary-tax/engine/index.js";
import { idList, markOf, salaryTransaction, uniqueIds, type Tx } from "./core.js";
import { eachResult, gatherMonth, MonthStop, openSums, type MonthFacts } from "./gather.js";
import { sealResult, Totals, workOut, type Before, type WorkedOut } from "./result.js";
import { gatherSettlement } from "./settlement-facts.js";

const GROUP = 50;
/** A calculation that hasn't said anything for this long is dead: the server stopped. */
export const CALCULATION_DEAD_MS = 5 * 60_000;
export const isCalculating = (run: Pick<HrSalaryRun, "state" | "heartbeatAt">, now = Date.now()): boolean => run.state === "CALCULATING" && run.heartbeatAt !== null && now - run.heartbeatAt.getTime() < CALCULATION_DEAD_MS;

const RUN = "HrSalaryRun";
export const newSalt = (runId: string) => sealHrText(RUN, runId, "salt", randomUUID() + randomUUID());
export const openSalt = (run: Pick<HrSalaryRun, "id"> & { saltEnc: string | null }): string => {
  const salt = openHrText(RUN, run.id, "salt", run.saltEnc);
  if (salt === null) throw new Error("the key of a salary run is missing");
  return salt;
};
export const sealTotals = (runId: string, totals: Totals) => sealHrText(RUN, runId, "totals", JSON.stringify(totals.view()));

export async function leftOutOf(db: Tx, runId: string): Promise<Set<string>> {
  return new Set((await db.hrSalaryNote.findMany({ where: { runId, code: "LEAVE_OUT" }, select: { userId: true } })).map((n) => n.userId));
}

/** Of the figures as a whole: every person with their mark, in order. */
export const fingerprintOf = (salt: string, run: { month: string; factsMac: string }, people: ReadonlyArray<{ userId: string; mac: string }>): string =>
  markOf(salt, [run.month, run.factsMac, [...people].sort((a, b) => a.userId.localeCompare(b.userId)).map((p) => [p.userId, p.mac])]);

/** The last approved month before this one, as the facts name it: another one, or other figures in it, makes the run out of date. */
async function loadBefore(db: Tx, run: MonthFacts["previous"]): Promise<Map<string, Before> | null> {
  if (run === null) return null;
  const out = new Map<string, Before>();
  const rules = new Map((await db.hrSalaryResult.findMany({ where: { calcId: run.calcId }, select: { userId: true, ruleIds: true } })).map((r) => [r.userId, new Set(idList(r.ruleIds))]));
  await eachResult(db, run.calcId, { sumsEnc: false }, (rows) => {
    for (const r of rows) if (r.state === "OK") out.set(r.userId, { sums: openSums(r), ruleIds: rules.get(r.userId) ?? new Set() });
  });
  return out;
}

const breathe = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Still ours? Says that we are alive, and how far. */
async function beat(run: { id: string }, calcId: string, done: number, total: number): Promise<boolean> {
  const { count } = await prisma.hrSalaryRun.updateMany({ where: { id: run.id, state: "CALCULATING", pendingCalcId: calcId }, data: { heartbeatAt: new Date(), done, total } });
  return count === 1;
}

interface Finished {
  facts: MonthFacts;
  factsMac: string;
  fingerprint: string;
  totals: Totals;
  ruleIds: string[];
}

type Asked = Pick<HrSalaryRun, "id" | "month" | "kind">;
const gatherRun = async (db: Tx, run: Asked): Promise<MonthFacts> => (run.kind === "SETTLEMENT" ? gatherSettlement(db, run) : gatherMonth(db, run.month, { leftOut: await leftOutOf(db, run.id) }));

/** null: somebody else took the run over. */
async function workOutAll(run: Asked, salt: string, calcId: string): Promise<Finished | null> {
  const facts = await gatherRun(prisma, run);
  const factsMac = markOf(salt, facts.basis);
  // A settlement is no usual month: it is not compared with one.
  const before = run.kind === "SETTLEMENT" ? null : await loadBefore(prisma, facts.previous);
  const totals = new Totals();
  const marks: Array<{ userId: string; mac: string }> = [];
  const rules = new Set<string>();
  const total = facts.people.length;
  for (let at = 0; at < total; at += GROUP) {
    if (!(await beat(run, calcId, at, total))) return null;
    const rows: Prisma.HrSalaryResultCreateManyInput[] = facts.people.slice(at, at + GROUP).map((p) => {
      const w: WorkedOut = workOut(facts, p, before?.get(p.userId) ?? null, before !== null);
      if (w.result) totals.add(w.result);
      const id = randomUUID();
      const sealed = sealResult(id, salt, w);
      marks.push({ userId: w.userId, mac: sealed.mac });
      for (const rule of w.result?.ruleIds ?? []) rules.add(rule);
      return { id, runId: run.id, calcId, userId: w.userId, state: w.state, refusalCode: w.code, ruleIds: w.result?.ruleIds ?? [], engineVersion: ENGINE_VERSION, ...sealed };
    });
    await prisma.hrSalaryResult.createMany({ data: rows });
    // Other requests have their turn between two groups.
    await breathe();
  }
  return { facts, factsMac, fingerprint: fingerprintOf(salt, { month: run.month, factsMac }, marks), totals, ruleIds: uniqueIds(rules) };
}

const dayIn = (month: string, day: number) => `${month}-${String(day).padStart(2, "0")}`;
/** The day of payment in the month the set-up says (for March the next one is another tax year: legal-gaps.ts), by state where the set-up has a shorter one. Of a settlement: the last day by law. */
export function payDays(facts: Pick<MonthFacts, "paidIn" | "states" | "payDay" | "leavingDays">): Array<{ state: string; day: string }> {
  return facts.states.map((state) => ({ state, day: facts.leavingDays?.wages ?? dayIn(facts.paidIn, facts.payDay.states.find((s) => s.state === state)?.day ?? facts.payDay.day) }));
}

async function finish(run: { id: string }, calcId: string, f: Finished): Promise<boolean> {
  return salaryTransaction(async (tx) => {
    const [row] = await tx.$queryRaw<Array<{ touchedIds: unknown }>>`SELECT touchedIds FROM \`HrSalaryRun\` WHERE id = ${run.id} AND state = 'CALCULATING' AND pendingCalcId = ${calcId} FOR UPDATE`;
    if (!row) return false;
    const touched = typeof row.touchedIds === "string" ? (JSON.parse(row.touchedIds) as unknown) : row.touchedIds;
    await tx.hrSalaryRun.update({
      where: { id: run.id },
      data: {
        state: "READY",
        version: { increment: 1 },
        calcId,
        pendingCalcId: null,
        heartbeatAt: null,
        done: f.facts.people.length,
        total: f.facts.people.length,
        trial: f.facts.trial,
        snapshotId: f.facts.snapshot.id,
        snapshotVersion: f.facts.snapshot.version,
        factsMac: f.factsMac,
        fingerprint: f.fingerprint,
        totalsEnc: sealTotals(run.id, f.totals),
        outOfDate: false,
        stopped: null,
        // Why the figures before were sent back. These are others.
        sentBackReasonEnc: null,
        touchedIds: uniqueIds([...idList(touched), ...f.facts.writers]),
        payBy: payDays(f.facts),
        ruleIds: f.ruleIds,
        engineVersion: ENGINE_VERSION
      },
      select: { id: true }
    });
    const { leavingDays } = f.facts;
    if (leavingDays) await tx.hrSalarySettlement.update({ where: { id: run.id }, data: { wagesDueOn: leavingDays.wages, gratuityDueOn: leavingDays.gratuity }, select: { id: true } });
    await tx.hrSalaryResult.deleteMany({ where: { runId: run.id, calcId: { not: calcId } } });
    return true;
  });
}

/** Back to what it was, with the reason. The figures of the calculation before stay, marked as out of date. */
async function stop(run: { id: string }, calcId: string, reason: string): Promise<void> {
  await prisma.hrSalaryRun.updateMany({ where: { id: run.id, state: "CALCULATING", pendingCalcId: calcId, calcId: null }, data: { state: "NEW", version: { increment: 1 }, pendingCalcId: null, heartbeatAt: null, stopped: reason } });
  await prisma.hrSalaryRun.updateMany({ where: { id: run.id, state: "CALCULATING", pendingCalcId: calcId }, data: { state: "READY", version: { increment: 1 }, pendingCalcId: null, heartbeatAt: null, stopped: reason, outOfDate: true } });
}
const forget = (calcId: string) => prisma.hrSalaryResult.deleteMany({ where: { calcId } });

/** Never throws: the run says what happened. */
export async function calculateRun(run: Asked & { saltEnc: string | null }, calcId: string): Promise<void> {
  try {
    const done = await workOutAll(run, openSalt(run), calcId);
    if (done === null || !(await finish(run, calcId, done))) await forget(calcId);
  } catch (error) {
    if (!(error instanceof MonthStop)) console.error(`[hr-salary] a calculation failed: ${errorCodeOf(error)}`);
    await stop(run, calcId, error instanceof MonthStop ? error.message : "The calculation stopped because of a fault. Start it again.").catch((e: unknown) => console.error(`[hr-salary] a stop was not written: ${errorCodeOf(e)}`));
    await forget(calcId).catch((e: unknown) => console.error(`[hr-salary] unfinished results were not removed: ${errorCodeOf(e)}`));
  }
}

/** The facts, if the records still say what the run was worked out with; otherwise null. */
export async function factsIfTrue(db: Tx, run: HrSalaryRun & { saltEnc: string | null }): Promise<MonthFacts | null> {
  try {
    const facts = await gatherRun(db, run);
    return markOf(openSalt(run), facts.basis) === run.factsMac ? facts : null;
  } catch (error) {
    if (error instanceof MonthStop) return null;
    throw error;
  }
}

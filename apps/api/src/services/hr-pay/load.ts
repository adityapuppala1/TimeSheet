/**
 * Loading today's pay from a file (programme phase 8 D19): up to 500 rows at a time into one review of kind LOAD, all or nothing, a dry run
 * first, one approval at the end. A first day may be older than a year here: it says since when today's pay holds.
 */
import { randomUUID } from "node:crypto";
import { HR_PAY_AHEAD_DAYS, HR_PAY_ROUND_PEOPLE_MAX, hrPayLoadSchema, type HrPayLoadInput, type HrPayLoadResult } from "@timesheet/shared";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { getHrKeyRing } from "../../utils/hr-crypto.js";
import { dateKeyToUtc } from "../../utils/recipient-time.js";
import { auditTx } from "../audit.service.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { ipOf } from "../hr-organisation/org-shared.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { hrDaysAfter } from "../hr-working-days.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import type { HrPayActor } from "./access.js";
import { payLoadInvalid, payNotFound } from "./errors.js";
import { planPayRow, type PayFilePerson, type PlannedPay } from "./load-rules.js";
import { dayKey, sealPay } from "./records.js";
import { payRoundStaff } from "./round-access.js";
import type { PayRound } from "./round-data.js";
import { assertDraft, raiseVersion, writePayRound } from "./round-write.js";
import { ACTIVE_EMPLOYEE_WHERE } from "../people-visibility.service.js";

type Tx = Prisma.TransactionClient;
const keyOf = (text: string) => text.trim().toLowerCase();

/** By work email or employee code. */
async function peopleOf(db: Tx, actor: HrPayActor, roundId: string, rows: HrPayLoadInput["rows"]): Promise<Map<string, PayFilePerson>> {
  const keys = [...new Set(rows.map((r) => keyOf(r.person)).filter((k) => k !== ""))];
  const users = await db.user.findMany({ where: { AND: [ACTIVE_EMPLOYEE_WHERE, { OR: [{ email: { in: keys } }, { employeeCode: { in: keys } }] }] }, select: { id: true, email: true, employeeCode: true, joinDate: true } });
  const among = { in: users.map((u) => u.id) };
  const [paid, there] = await Promise.all([
    db.hrPayRecord.findMany({ where: { userId: among, liveKey: { not: null } }, select: { userId: true } }),
    db.hrPayRoundLine.findMany({ where: { roundId, userId: among }, select: { userId: true } })
  ]);
  const hasPay = new Set(paid.map((r) => r.userId));
  const inReview = new Set(there.map((r) => r.userId));
  const found = new Map<string, PayFilePerson>();
  for (const u of users) {
    const person = { userId: u.id, joinDate: u.joinDate === null ? null : dayKey(u.joinDate), hasPay: hasPay.has(u.id), inReview: inReview.has(u.id), own: sameUserId(u.id, actor.id) };
    // An email wins over somebody else's code that reads the same.
    if (u.employeeCode && !found.has(keyOf(u.employeeCode))) found.set(keyOf(u.employeeCode), person);
    found.set(keyOf(u.email), person);
  }
  return found;
}

async function planFile(db: Tx, actor: HrPayActor, round: PayRound, input: HrPayLoadInput): Promise<{ planned: PlannedPay[]; errors: HrPayLoadResult["errors"] }> {
  const people = await peopleOf(db, actor, round.id, input.rows);
  const latest = dayKey(hrDaysAfter(hrToday(), HR_PAY_AHEAD_DAYS));
  const seen = new Set<string>();
  const planned: PlannedPay[] = [];
  const errors: HrPayLoadResult["errors"] = [];
  input.rows.forEach((row, i) => {
    const plan = planPayRow(row, input.parts, round.currency as never, people.get(keyOf(row.person)), latest);
    if (typeof plan === "string") errors.push({ row: i + 1, message: plan });
    else if (seen.has(plan.userId)) errors.push({ row: i + 1, message: "This person stands twice in the file." });
    else {
      seen.add(plan.userId);
      planned.push(plan);
    }
  });
  return { planned, errors };
}

export async function loadPayFile(actor: HrPayActor, id: string, body: unknown): Promise<HrPayLoadResult> {
  await assertHrmsModuleEnabled("pay");
  const { round } = await payRoundStaff(actor, id);
  if (round.kind !== "LOAD") throw payLoadInvalid("This is a pay review. Make a load for today's pay instead.");
  const input = hrPayLoadSchema.parse(body);
  assertDraft(round);
  getHrKeyRing();
  const first = await planFile(prisma, actor, round, input);
  if (first.errors.length > 0) return { added: 0, errors: first.errors };
  if (input.dryRun) return { added: first.planned.length, errors: [] };
  return writePayRound(actor, id, input.seen, async (tx, sight) => {
    if (!sight.staff) throw payNotFound();
    // Again under the lock: a second file, or a record approved meanwhile.
    const { planned, errors } = await planFile(tx, actor, sight.round, input);
    if (errors.length > 0) return { added: 0, errors };
    if ((await tx.hrPayRoundLine.count({ where: { roundId: id } })) + planned.length > HR_PAY_ROUND_PEOPLE_MAX) throw payLoadInvalid(`One load holds up to ${HR_PAY_ROUND_PEOPLE_MAX} people. Make another for the rest.`);
    const lines = planned.map((p) => ({ ...p, lineId: randomUUID() }));
    await tx.hrPayRoundLine.createMany({
      data: lines.map((l) => ({ id: l.lineId, roundId: id, userId: l.userId, decision: "RAISE", effectiveFrom: dateKeyToUtc(l.effectiveFrom), payEnc: sealPay("HrPayRoundLine", l.lineId, l.pay), writerIds: [actor.id] }))
    });
    await raiseVersion(tx, id);
    await auditTx(tx, actor.id, "hr.pay_loaded", "HrPayRound", id, { people: planned.length }, ipOf(actor));
    return { added: planned.length, errors: [] };
  });
}

/** One person's pay: the page, asking for a change, asking to take a record out, and the person's own page (programme phase 8 D16 to D19). */
import { isDeepStrictEqual } from "node:util";
import {
  HR_PAY_AHEAD_DAYS,
  HR_PAY_BACK_DAYS,
  HR_PAY_REASON_LABELS,
  hrPayBasic,
  hrPayChange,
  hrPayChangeSchema,
  hrPayRemoveSchema,
  type HrMyPay,
  type HrOrgPerson,
  type HrPay,
  type HrPayRecordView,
  type HrPersonPay
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { hrKeyRingConfigured } from "../../utils/hr-crypto.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { createHrChangeRequest, hrPendingKey } from "../hr-change/hr-change.service.js";
import { hrChecklistToday } from "../hr-checklists/run-views.js";
import { assertHrUserNotErased } from "../hr-erased.js";
import { openHrOfferVersion } from "../hr-offers/secrets.js";
import { hrOrgPersonOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { hrDaysAfter } from "../hr-working-days.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { payPersonSight, payPreparerSight, type HrPayActor, type PayPerson } from "./access.js";
import { payApprovers } from "./approvers.js";
import { payChanged, payDate, payInvalid, payWaiting } from "./errors.js";
import { PAY_RECORD_FIELD, type PayRecordPayload } from "./record-change.handler.js";
import { dayKey, loadPayRecords, openNote, payInForce, payRecordState, payVersionOf, type PayRecord } from "./records.js";
import { getHrPaySettings } from "./settings.js";
import { assertEmployee } from "../people-visibility.service.js";

async function waitingOf(userId: string) {
  const row = await prisma.hrChangeRequest.findUnique({ where: { pendingKey: hrPendingKey("PAY_RECORD", userId, PAY_RECORD_FIELD) }, select: { id: true, status: true, makerId: true, createdAt: true, expiresAt: true } });
  return row?.status === "PENDING" && row.expiresAt > new Date() ? row : null;
}

interface OfferPay {
  id: string;
  code: string;
  joiningDate: string;
  pay: HrPay;
}
/** The pay of the offer they accepted (D19). null without one, or once it was erased. */
async function acceptedOffer(userId: string): Promise<OfferPay | null> {
  const joiner = await prisma.hrPreJoiner.findUnique({ where: { userId }, select: { id: true } });
  if (!joiner || !hrKeyRingConfigured()) return null;
  const offer = await prisma.hrOffer.findUnique({ where: { preJoinerId: joiner.id }, select: { id: true, code: true, status: true, version: true, erasedAt: true } });
  if (offer?.status !== "ACCEPTED" || offer.erasedAt !== null) return null;
  const version = await prisma.hrOfferVersion.findUnique({ where: { offerId_version: { offerId: offer.id, version: offer.version } }, select: { id: true, joiningDate: true } });
  const opened = version ? await openHrOfferVersion(version.id) : null;
  return version && opened ? { id: offer.id, code: offer.code, joiningDate: dayKey(version.joiningDate), pay: opened.pay } : null;
}

/** Notes, by record. Read for the page only: a list never needs them. */
async function notesOf(records: readonly PayRecord[]): Promise<Map<string, string>> {
  const rows = await prisma.hrPayRecord.findMany({ where: { id: { in: records.map((r) => r.id) } }, select: { id: true, noteEnc: true } });
  return new Map(rows.map((r) => [r.id, openNote("HrPayRecord", r.id, r.noteEnc)]));
}

/** Pure: against the live record before this one, in the same currency. */
export function changeBefore(records: ReadonlyArray<Pick<PayRecord, "id" | "live" | "effectiveFrom" | "pay" | "total">>, record: Pick<PayRecord, "id" | "live" | "effectiveFrom" | "pay" | "total">): number | null {
  if (!record.live) return null;
  const before = records.find((r) => r.live && r.effectiveFrom < record.effectiveFrom);
  return before && before.pay.currency === record.pay.currency ? hrPayChange(before.total, record.total) : null;
}

/** Pure: the direct manager sees what the person sees, so nothing before its first day. */
export const teamRecords = <R extends Pick<PayRecord, "live" | "effectiveFrom">>(records: readonly R[], today: string): R[] => records.filter((r) => r.live && r.effectiveFrom <= today);

/** `staff` false: the manager reads figures and days, never a note, who prepared it, or what waits. */
async function recordViews(records: readonly PayRecord[], minBasicPercent: number, staff: boolean): Promise<HrPayRecordView[]> {
  const today = dayKey(hrToday());
  const current = payInForce(records, today);
  const roundIds = records.flatMap((r) => r.roundId ?? []);
  const [notes, people, rounds] = await Promise.all([
    staff ? notesOf(records) : new Map<string, string>(),
    loadHrOrgPeople(prisma, staff ? records.flatMap((r) => [r.preparedById, r.approvedById]) : []),
    staff ? prisma.hrPayRound.findMany({ where: { id: { in: roundIds } }, select: { id: true, name: true } }) : []
  ]);
  const roundOf = new Map(rounds.map((r) => [r.id, r]));
  const shown = staff ? records : teamRecords(records, today);
  return shown.map((r) => {
    const basic = hrPayBasic(r.pay, minBasicPercent);
    return {
      id: r.id,
      effectiveFrom: r.effectiveFrom,
      state: payRecordState(r, current?.id ?? null, today),
      pay: r.pay,
      total: r.total,
      reason: r.reason,
      note: notes.get(r.id) ?? "",
      source: r.source,
      round: (r.roundId === null ? null : roundOf.get(r.roundId)) ?? null,
      preparedBy: staff ? hrOrgPersonOf(people, r.preparedById) : null,
      approvedBy: staff ? hrOrgPersonOf(people, r.approvedById) : null,
      approvedAt: hrChecklistToday(r.approvedAt),
      change: changeBefore(records, r),
      basic: { percent: basic.percent, ok: basic.ok }
    };
  });
}

async function headerOf(person: PayPerson): Promise<{ person: HrOrgPerson; about: HrPersonPay["about"] }> {
  const people = await loadHrOrgPeople(prisma, [person.id, person.managerId]);
  const manager = person.managerId === null ? null : (people.get(person.managerId)?.name ?? null);
  return { person: hrOrgPersonOf(people, person.id)!, about: { employeeCode: person.employeeCode, designation: person.designation ?? "", department: person.department ?? "", manager } };
}

/** The controller records the opening before it answers. */
export async function getPersonPay(actor: HrPayActor, userId: string): Promise<HrPersonPay> {
  await assertHrmsModuleEnabled("pay");
  const { person, settings, staff } = await payPersonSight(actor, userId);
  const [records, seen, waiting, header] = await Promise.all([loadPayRecords(prisma, [person.id]), payVersionOf(prisma, person.id), staff ? waitingOf(person.id) : null, headerOf(person)]);
  const [views, offer, approvers, makers] = await Promise.all([
    recordViews(records, settings.minBasicPercent, staff),
    staff && !records.some((r) => r.live) ? acceptedOffer(person.id) : null,
    staff ? payApprovers([actor.id, person.id]) : [],
    loadHrOrgPeople(prisma, [waiting?.makerId ?? null])
  ]);
  return {
    ...header,
    approvers,
    // The version goes up with every record, also with one that starts later.
    seen: staff ? seen : 0,
    records: views,
    waiting: waiting ? { requestId: waiting.id, since: hrChecklistToday(waiting.createdAt), by: hrOrgPersonOf(makers, waiting.makerId), canWithdraw: sameUserId(waiting.makerId, actor.id) } : null,
    offer: offer ? { code: offer.code, joiningDate: offer.joiningDate, pay: offer.pay } : null,
    components: settings.components,
    currency: settings.currency,
    minBasicPercent: settings.minBasicPercent,
    can: { propose: staff }
  };
}

/** Pure: 422 text, or null. */
export function payDateProblem(day: string, facts: { today: Date; joinDate: string | null }): string | null {
  if (day < dayKey(hrDaysAfter(facts.today, -HR_PAY_BACK_DAYS))) return "This day is too long ago. Choose a day of the last year.";
  if (day > dayKey(hrDaysAfter(facts.today, HR_PAY_AHEAD_DAYS))) return "Choose a day within the next year.";
  if (facts.joinDate !== null && day < facts.joinDate) return "This day is before the joining date.";
  return null;
}

async function ask(actor: HrPayActor, userId: string, payload: PayRecordPayload): Promise<HrPersonPay> {
  try {
    // The request's reason is not sealed: it says the kind of change only. The note travels inside the sealed payload.
    const reason = payload.op === "REMOVE" ? "Take out a record" : HR_PAY_REASON_LABELS[payload.reason];
    await createHrChangeRequest({ ...actor, role: "" }, { kind: "PAY_RECORD", subjectUserId: userId, payload, reason });
  } catch (error) {
    if (error instanceof AppError && error.code === "HR_REQUEST_PENDING") throw payWaiting();
    throw error;
  }
  return getPersonPay(actor, userId);
}

async function assertAskable(person: PayPerson, seen: number): Promise<void> {
  assertEmployee(person);
  await assertHrUserNotErased(prisma, person.id);
  if (await waitingOf(person.id)) throw payWaiting();
  if ((await payVersionOf(prisma, person.id)) !== seen) throw payChanged();
}

/** The order of the parts, and a part of nothing, are the form's and no change. */
const partsOf = (pay: HrPay) => ({ currency: pay.currency, lines: pay.lines.filter((l) => l.amount !== 0).sort((a, b) => a.label.localeCompare(b.label)) });

export async function askPayChange(actor: HrPayActor, userId: string, body: unknown): Promise<HrPersonPay> {
  await assertHrmsModuleEnabled("pay");
  const { person } = await payPreparerSight(actor, userId);
  const input = hrPayChangeSchema.parse(body);
  await assertAskable(person, input.seen);
  const problem = payDateProblem(input.effectiveFrom, { today: hrToday(), joinDate: person.joinDate ? dayKey(person.joinDate) : null });
  if (problem !== null) throw payDate(problem);
  const offer = input.fromOffer ? await acceptedOffer(person.id) : null;
  const unchanged = offer !== null && isDeepStrictEqual(partsOf(offer.pay), partsOf(input.pay));
  const { effectiveFrom, pay, reason, note } = input;
  return ask(actor, person.id, { op: "ADD", version: input.seen, effectiveFrom, recordId: null, pay, reason, note, source: unchanged ? "OFFER" : "TYPED", offerId: unchanged ? offer.id : null });
}

export async function askPayRemoval(actor: HrPayActor, userId: string, body: unknown): Promise<HrPersonPay> {
  await assertHrmsModuleEnabled("pay");
  const { person } = await payPreparerSight(actor, userId);
  const input = hrPayRemoveSchema.parse(body);
  await assertAskable(person, input.seen);
  const record = (await loadPayRecords(prisma, [person.id], { liveKey: { not: null } })).find((r) => r.id === input.recordId);
  if (!record) throw payInvalid("This record does not count any more. Load the latest.");
  return ask(actor, person.id, { op: "REMOVE", version: input.seen, effectiveFrom: record.effectiveFrom, recordId: record.id, pay: null, reason: "CORRECTION", note: input.note, source: "TYPED", offerId: null });
}

/** GET /pay/me: what has started, without notes and names. Off, or none yet: `shown` is false. */
export async function getMyPay(actor: HrPayActor): Promise<HrMyPay> {
  await assertHrmsModuleEnabled("pay");
  const { employeesSeePay, components } = await getHrPaySettings();
  if (!employeesSeePay) return { shown: false, components: [], records: [] };
  const today = dayKey(hrToday());
  const records = await loadPayRecords(prisma, [actor.id], { liveKey: { not: null }, effectiveFrom: { lte: hrToday() } });
  const current = payInForce(records, today);
  return {
    shown: records.length > 0,
    components: records.length > 0 ? components : [],
    records: records.map((r) => ({ id: r.id, effectiveFrom: r.effectiveFrom, pay: r.pay, total: r.total, reason: r.reason, state: r.id === current?.id ? "CURRENT" : "PAST" }))
  };
}

/**
 * Loans, recoveries and payments made once. Whoever prepares salary enters them, never about themselves, and whoever entered or changed one
 * can't approve the run that uses it (runs.ts). The balance of an item is the last movement an APPROVED run wrote; nothing else changes it.
 */
import { randomUUID } from "node:crypto";
import type { HrSalaryItem, Prisma } from "@prisma/client";
import { HR_SALARY_IN_KIND_TEXT, HR_SALARY_PAGE, hrSalaryItemChangeSchema, hrSalaryItemCloseSchema, hrSalaryItemSchemas, type HrSalaryClosedHow, type HrSalaryItemInput, type HrSalaryItemKind, type HrSalaryItemState, type HrSalaryItemView, type HrSalaryPage, type HrSalaryWageClass } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { recordHrRecordView } from "../hr-access-report/record-views.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { assertHrUserNotErased } from "../hr-erased.js";
import { hrOrgPersonOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { openHrText, sealHrText } from "../hr-support/seal.js";
import { EMPLOYEE_WHERE } from "../people-visibility.service.js";
import { rupees, type Paise } from "../salary-tax/engine/index.js";
import { requireReader, requireRight } from "./access.js";
import { amountText, idList, salaryAudit, salaryChanged, salaryInvalid, salaryNotFound, salaryOwn, salaryState, pageOf, salaryTransaction, uniqueIds, unpack, pack, type SalaryActor, type Tx } from "./core.js";
import { recordGiveUps } from "./give-ups.js";
import { labelInWords } from "./words.js";
import { loadPartClasses, loadSetup } from "./setup.js";

const ITEM = "HrSalaryItem";
const MOVEMENT = "HrSalaryMovement";

export interface ItemDetails {
  label: string;
  amount: string;
  agreement: string;
  instalment: string | null;
  yearlyInterestPercent: string | null;
  ground: string | null;
  /** It takes back what a run booked as owed by the person: the journal books it against that. */
  owed?: true;
  /** It pays an approved statutory bonus. */
  bonus?: true;
  /** Why it was closed. Of the workplace, so it stays apart from the agreement, which the person may read. */
  closedReason?: string;
}
export interface Movement {
  taken: Paise;
  interest: Paise;
  open: Paise;
}
export type SalaryItem = Omit<HrSalaryItem, "detailsEnc"> & { details: ItemDetails; open: Paise; used: boolean; history: Array<Movement & { month: string }> };

export const sealItem = (id: string, details: ItemDetails) => sealHrText(ITEM, id, "details", JSON.stringify(details));
export const sealMovement = (id: string, movement: Movement) => sealHrText(MOVEMENT, id, "amounts", pack(movement));

const [RECOVERY_START, OWED_START] = ["RECOVERY:", "OWED_BACK:"];
/** The line of a recovery in a result, and the item such a line is about. null: a line of something else. */
export const recoveryCode = (item: Pick<SalaryItem, "id" | "details">): string => `${item.details.owed ? OWED_START : RECOVERY_START}${item.id}`;
export const recoveryItemOf = (code: string): string | null => [RECOVERY_START, OWED_START].flatMap((s) => (code.startsWith(s) ? [code.slice(s.length)] : []))[0] ?? null;

const CLOSED_MARK = "\nClosed: ";
/**
 * Before the reason had its own place, closing wrote it as the last thing under the agreement. It happened once for an item, so the LAST
 * mark is where the reason begins: an agreement that holds the same word stays whole. Only for a closed item that has no reason of its own.
 */
export function apart(state: string, details: ItemDetails): ItemDetails {
  const at = state === "CLOSED" && details.closedReason === undefined ? details.agreement.lastIndexOf(CLOSED_MARK) : -1;
  return at < 0 ? details : { ...details, agreement: details.agreement.slice(0, at), closedReason: details.agreement.slice(at + CLOSED_MARK.length) };
}

/** With balances. Erased ones have no details and are left out. */
export async function loadItems(db: Tx, where: Prisma.HrSalaryItemWhereInput): Promise<SalaryItem[]> {
  const rows = await db.hrSalaryItem.findMany({ where, omit: { detailsEnc: false }, orderBy: [{ month: "asc" }, { createdAt: "asc" }, { id: "asc" }] });
  const moves = await db.hrSalaryMovement.findMany({ where: { itemId: { in: rows.map((r) => r.id) } }, omit: { amountsEnc: false }, orderBy: [{ month: "asc" }, { createdAt: "asc" }] });
  const history = new Map<string, Array<Movement & { month: string }>>();
  for (const m of moves) {
    const text = openHrText(MOVEMENT, m.id, "amounts", m.amountsEnc);
    if (text !== null) history.set(m.itemId, [...(history.get(m.itemId) ?? []), { ...unpack<Movement>(text), month: m.month }]);
  }
  return rows.flatMap(({ detailsEnc, ...row }) => {
    const text = openHrText(ITEM, row.id, "details", detailsEnc);
    if (text === null) return [];
    const details = apart(row.state, JSON.parse(text) as ItemDetails);
    const past = history.get(row.id) ?? [];
    return [{ ...row, details, history: past, used: past.length > 0, open: past.at(-1)?.open ?? rupees(details.amount) }];
  });
}

/** By payment, the bonus whose approval has written it. */
async function bonusYearsOf(items: readonly SalaryItem[]): Promise<Map<string, string>> {
  const lines = items.length === 0 ? [] : await prisma.hrSalaryBonusLine.findMany({ where: { userId: { in: uniqueIds(items.map((i) => i.userId)) }, itemId: { in: items.map((i) => i.id) } }, select: { itemId: true, bonusId: true } });
  return new Map(lines.map((l) => [l.itemId!, l.bonusId]));
}
const viewsOf = async (items: readonly SalaryItem[]): Promise<HrSalaryItemView[]> => {
  const once = items.filter((i) => i.kind === "ONE_OFF");
  const [people, classOf] = await Promise.all([loadHrOrgPeople(prisma, items.flatMap((i) => [i.userId, i.createdById])), once.length === 0 ? (): HrSalaryWageClass | null => null : loadPartClasses(prisma)]);
  const bonuses = await bonusYearsOf(items.filter((i) => i.details.bonus));
  return items.map((i) => ({
    id: i.id,
    kind: i.kind as HrSalaryItemKind,
    person: hrOrgPersonOf(people, i.userId),
    month: i.month,
    state: i.state as HrSalaryItemState,
    version: i.version,
    label: labelInWords(i.details.label),
    amount: i.details.amount,
    open: amountText(i.open),
    instalment: i.details.instalment,
    yearlyInterestPercent: i.details.yearlyInterestPercent,
    ground: i.details.ground,
    agreement: labelInWords(i.details.agreement),
    closedReason: i.details.closedReason ?? null,
    wageClass: i.kind === "ONE_OFF" ? classOf(i.details.label, i.month) : null,
    bonusYearId: bonuses.get(i.id) ?? null,
    history: i.history.map((h) => ({ month: h.month, taken: amountText(h.taken), interest: amountText(h.interest), open: amountText(h.open) })),
    enteredBy: hrOrgPersonOf(people, i.createdById)
  }));
};

/** Of everybody or of one person, the newest first, a page at a time. Never the reader's own. */
export async function listSalaryItems(actor: SalaryActor, kind: HrSalaryItemKind, query: { userId?: string; all?: "1"; page?: string } = {}): Promise<HrSalaryPage<HrSalaryItemView>> {
  await requireReader(actor);
  const where = { kind, erasedAt: null, userId: query.userId ? { equals: query.userId, not: actor.id } : { not: actor.id }, ...(query.all === "1" ? {} : { state: "ACTIVE" }) };
  await recordHrRecordView(actor, { area: "salary_list", list: kind, month: null, subjectUserId: null });
  const page = pageOf(query.page);
  const [total, rows] = await Promise.all([
    prisma.hrSalaryItem.count({ where }),
    prisma.hrSalaryItem.findMany({ where, select: { id: true }, orderBy: [{ createdAt: "desc" }, { id: "asc" }], skip: (page - 1) * HR_SALARY_PAGE, take: HR_SALARY_PAGE })
  ]);
  const found = new Map((await viewsOf(await loadItems(prisma, { id: { in: rows.map((r) => r.id) } }))).map((v) => [v.id, v]));
  return { items: rows.flatMap((r) => found.get(r.id) ?? []), total, page };
}

const detailsOf = (kind: HrSalaryItemKind, input: HrSalaryItemInput<HrSalaryItemKind>): ItemDetails => ({
  label: input.label,
  amount: input.amount,
  agreement: input.agreement,
  instalment: kind === "LOAN" ? (input as HrSalaryItemInput<"LOAN">).instalment : null,
  yearlyInterestPercent: kind === "LOAN" ? (input as HrSalaryItemInput<"LOAN">).yearlyInterestPercent : null,
  ground: kind === "RECOVERY" ? (input as HrSalaryItemInput<"RECOVERY">).ground : null
});

/** The set-up of the month decides: the highest interest, and the class of a payment. */
async function assertAllowed(db: Tx, kind: HrSalaryItemKind, month: string, d: ItemDetails): Promise<void> {
  if (kind === "RECOVERY") return;
  const setup = await loadSetup(db, month);
  if (kind === "ONE_OFF") {
    const part = setup.part(d.label);
    if (part === null) throw salaryInvalid("The name must be a pay part that is approved in the set-up: it gives the class.");
    if (part.wageClass === "IN_KIND") throw salaryInvalid(HR_SALARY_IN_KIND_TEXT);
    return;
  }
  if (rupees(d.instalment ?? "0") > rupees(d.amount)) throw salaryInvalid("The instalment is higher than the loan.");
  if (d.yearlyInterestPercent === null || Number(d.yearlyInterestPercent) === 0) return;
  const limit = setup.policy("LOAN_INTEREST");
  if (limit === null || setup.waiting("POLICY", "LOAN_INTEREST")) throw salaryState("The highest interest on loans is not set and approved for this month.");
  if (Number(d.yearlyInterestPercent) > Number(limit.mostYearlyPercent)) throw salaryInvalid(`Interest can be up to ${limit.mostYearlyPercent}% a year.`);
}

async function assertPerson(tx: Tx, actor: SalaryActor, userId: string): Promise<void> {
  if (sameUserId(userId, actor.id)) throw salaryOwn("Nobody enters something about their own pay. Another person has to do it.");
  await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${userId} FOR UPDATE`;
  const person = await tx.user.findFirst({ where: { AND: [EMPLOYEE_WHERE, { id: userId, deletedAt: null }] }, select: { id: true } });
  if (person?.id !== userId) throw salaryInvalid("Choose an employee.");
  await assertHrUserNotErased(tx, userId);
}

export async function addSalaryItem(actor: SalaryActor, kind: HrSalaryItemKind, body: unknown): Promise<HrSalaryItemView> {
  await requireRight(actor, "prepare");
  const input = hrSalaryItemSchemas[kind].parse(body) as HrSalaryItemInput<HrSalaryItemKind>;
  const details = detailsOf(kind, input);
  const id = randomUUID();
  await salaryTransaction(async (tx) => {
    await assertPerson(tx, actor, input.userId);
    await assertAllowed(tx, kind, input.month, details);
    await tx.hrSalaryItem.create({ data: { id, kind, userId: input.userId, month: input.month, state: "ACTIVE", detailsEnc: sealItem(id, details), createdById: actor.id, updatedById: actor.id, writerIds: [actor.id] }, select: { id: true } });
    await salaryAudit(tx, actor, "item_added", ITEM, id, { subjectUserId: input.userId, kind, month: input.month });
  });
  return itemView(id);
}
const itemView = async (id: string) => (await viewsOf(await loadItems(prisma, { id })))[0];

/** Locked, of this kind, and not about the actor. */
async function lockItem(tx: Tx, actor: SalaryActor, kind: HrSalaryItemKind, id: string, version: number): Promise<SalaryItem> {
  await tx.$queryRaw`SELECT id FROM \`HrSalaryItem\` WHERE id = ${id} FOR UPDATE`;
  const [item] = await loadItems(tx, { id, kind });
  if (item?.id !== id || sameUserId(item.userId, actor.id)) throw salaryNotFound();
  if (item.version !== version) throw salaryChanged();
  if (item.state !== "ACTIVE") throw salaryState("This is closed or settled already.");
  return item;
}
const written = (actor: SalaryActor, item: SalaryItem) => ({ version: { increment: 1 }, updatedById: actor.id, writerIds: uniqueIds([...idList(item.writerIds), actor.id]) });

/** A later month, or a lower amount, instalment or interest gives money up like closing does, for a while or in part. Of a payment made once nobody loses but the person, and only an approved bonus is listed for that: two people have promised it. */
function lessens(kind: HrSalaryItemKind, now: SalaryItem, month: string, next: ItemDetails): HrSalaryClosedHow[] {
  if (kind === "ONE_OFF") return now.details.bonus && month > now.month ? ["LATER"] : [];
  const { amount, instalment, yearlyInterestPercent } = now.details;
  const lower = rupees(next.amount) < rupees(amount) || rupees(next.instalment ?? "0") < rupees(instalment ?? "0") || Number(next.yearlyInterestPercent ?? "0") < Number(yearlyInterestPercent ?? "0");
  return [...(month > now.month ? ["LATER" as const] : []), ...(lower ? ["LOWER" as const] : [])];
}

export async function changeSalaryItem(actor: SalaryActor, kind: HrSalaryItemKind, id: string, body: unknown): Promise<HrSalaryItemView> {
  await requireRight(actor, "prepare");
  const { version, item } = hrSalaryItemChangeSchema.parse(body);
  const input = hrSalaryItemSchemas[kind].parse(item) as HrSalaryItemInput<HrSalaryItemKind>;
  await salaryTransaction(async (tx) => {
    const now = await lockItem(tx, actor, kind, id, version);
    const next: ItemDetails = { ...detailsOf(kind, input), ...(now.details.owed ? { owed: true } : {}), ...(now.details.bonus ? { bonus: true } : {}) };
    if (now.details.bonus && JSON.stringify(next) !== JSON.stringify(now.details)) throw salaryState("This is an approved statutory bonus. Only its month can change; close it with the reason if it isn't to be paid.");
    if (now.details.owed && rupees(next.amount) !== rupees(now.details.amount)) throw salaryState("This is what an approved salary run left open, so its amount can't be changed. Enter anything else the person owes as a recovery of its own.");
    if (!sameUserId(input.userId, now.userId)) throw salaryInvalid("The person of an entry can't be changed. Close it and make another.");
    const fixed = (d: ItemDetails) => JSON.stringify({ ...d, instalment: null });
    if (now.used && (kind !== "LOAN" || input.month !== now.month || fixed(next) !== fixed(now.details))) throw salaryState("An approved run has used this. Only the instalment of a loan can still change.");
    const less = lessens(kind, now, input.month, next);
    if (less.length > 0 && now.fromRunId !== null) throw salaryState("This comes from an approved salary run, so it can't be put off or made lower. Close it with the reason, if it is given up.");
    await assertAllowed(tx, kind, input.month, next);
    await recordGiveUps(tx, actor, { itemId: id }, less);
    await tx.hrSalaryItem.update({ where: { id }, data: { month: input.month, detailsEnc: sealItem(id, next), ...written(actor, now) }, select: { id: true } });
    await salaryAudit(tx, actor, "item_changed", ITEM, id, { subjectUserId: now.userId, kind, month: input.month });
  });
  return itemView(id);
}

/** The rest is not taken or paid any more. The reason is kept, sealed, beside the agreement and never in it. */
export async function closeSalaryItem(actor: SalaryActor, kind: HrSalaryItemKind, id: string, body: unknown): Promise<HrSalaryItemView> {
  await requireRight(actor, "prepare");
  const { version, reason } = hrSalaryItemCloseSchema.parse(body);
  await salaryTransaction(async (tx) => {
    const now = await lockItem(tx, actor, kind, id, version);
    await tx.hrSalaryItem.update({ where: { id }, data: { state: "CLOSED", detailsEnc: sealItem(id, { ...now.details, closedReason: reason }), ...written(actor, now) }, select: { id: true } });
    if (kind !== "ONE_OFF" || now.details.bonus) await recordGiveUps(tx, actor, { itemId: id }, ["CLOSED"]);
    await salaryAudit(tx, actor, "item_closed", ITEM, id, { subjectUserId: now.userId, kind });
  });
  return itemView(id);
}

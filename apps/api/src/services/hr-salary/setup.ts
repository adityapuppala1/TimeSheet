/**
 * The set-up of salary: company rules, the class of each pay line, the state of a site, registrations, and what is stated about a person.
 * Everything is one kind of record, a dated entry: one person enters it, ANOTHER approves it, and it is never edited. A later entry takes
 * over from its first month. An entry that waits for approval stops what depends on it, because somebody thinks the rule is different.
 */
import { createHash, randomUUID } from "node:crypto";
import { Prisma, type HrSalaryEntry } from "@prisma/client";
import {
  HR_SALARY_IN_KIND_TEXT,
  HR_SALARY_OPTIONAL_POLICIES,
  HR_SALARY_PAGE,
  HR_SALARY_POLICY_LABELS,
  HR_SALARY_SUGGESTED,
  hrSalaryDecideEntriesSchema,
  hrSalaryEntriesSchema,
  hrSalaryEntryInputSchema,
  hrSalaryPartKey,
  hrSalaryPolicies,
  type HrSalaryAccounts,
  type HrSalaryEntryInput,
  type HrSalaryEntryKind,
  type HrSalaryEntryState,
  type HrSalaryEntryView,
  type HrSalaryPage,
  type HrSalaryPayLine,
  type HrSalaryPersonFacts,
  type HrSalaryPolicy,
  type HrSalaryPolicyValues,
  type HrSalarySetupView,
  type HrSalarySite,
  type HrSalaryWageClass
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { recordHrRecordView } from "../hr-access-report/record-views.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { assertHrUserNotErased } from "../hr-erased.js";
import { hrOrgPersonOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { getHrPaySettings } from "../hr-pay/settings.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { openHrText, sealHrText } from "../hr-support/seal.js";
import { ACTIVE_EMPLOYEE_WHERE, EMPLOYEE_WHERE } from "../people-visibility.service.js";
import { nextMonth, type PayMonthOf } from "../salary-tax/engine/index.js";
import { legalStatesMissing, legalStop, yearWarning } from "../salary-tax/legal-gaps.js";
import { isSalaryApprovedByProfessional, loadLegalRules, notCheckedText } from "../salary-tax/platform.js";
import { peopleWithRight, requireRight } from "./access.js";
import { BENEFIT_ALLOWANCE_PART } from "./benefit-amounts.js";
import { LONG, monthShift, pageOf, salaryAudit, salaryAuditMany, salaryInvalid, salaryNotFound, salaryOwn, salaryState, salaryTransaction, uniqueIds, unpack, type SalaryActor, type Tx } from "./core.js";

const ENTITY = "HrSalaryEntry";
const ACCOUNTS_NAME = "Accounts of the journal";
export const POLICIES = Object.keys(hrSalaryPolicies) as HrSalaryPolicy[];
export interface PartClass {
  label: string;
  wageClass: HrSalaryWageClass;
  taxable: boolean;
  professionalTax: boolean;
}
export interface SiteFacts {
  state: string;
  stateInsuranceCovered: boolean;
}

/* ---------- Reading what is in force ---------- */

type Entry = Omit<HrSalaryEntry, "detailsEnc" | "noteEnc"> & { detailsEnc?: string | null; noteEnc?: string | null };
const openDetails = (row: Entry): unknown => {
  const text = openHrText(ENTITY, row.id, "details", row.detailsEnc ?? null);
  return text === null ? null : unpack(text);
};
const WITH_DETAILS = { omit: { detailsEnc: false, noteEnc: false } } as const;
const sealNote = (id: string, note: string) => (note === "" ? null : sealHrText(ENTITY, id, "note", note));

/** The entries that count in one month: of each subject the approved one with the latest first month, and those that wait. */
export class SetupBook {
  private readonly approved = new Map<string, Entry>();
  private readonly waits = new Map<string, Entry>();
  constructor(rows: readonly Entry[], readonly month: string) {
    for (const row of [...rows].sort((a, b) => a.fromMonth.localeCompare(b.fromMonth))) {
      if (row.fromMonth > month) continue;
      const key = `${row.kind}|${row.subject}`;
      if (row.state === "APPROVED") this.approved.set(key, row);
      else if (row.state === "WAITING") this.waits.set(key, row);
    }
  }
  entry = (kind: HrSalaryEntryKind, subject: string): Entry | null => this.approved.get(`${kind}|${subject}`) ?? null;
  waiting = (kind: HrSalaryEntryKind, subject: string): boolean => this.waits.has(`${kind}|${subject}`);
  policy<P extends HrSalaryPolicy>(policy: P): HrSalaryPolicyValues<P> | null {
    const row = this.entry("POLICY", policy);
    return row === null ? null : (hrSalaryPolicies[policy].parse(row.values) as HrSalaryPolicyValues<P>);
  }
  part(label: string): PartClass | null {
    const row = this.entry("PART", hrSalaryPartKey(label));
    return row === null ? null : { ...(row.values as unknown as Omit<PartClass, "label">), label: row.name };
  }
  site(siteId: string): SiteFacts | null {
    return (this.entry("SITE", siteId)?.values ?? null) as unknown as SiteFacts | null;
  }
  person(userId: string): HrSalaryPersonFacts | null {
    const row = this.entry("PERSON", userId);
    return row === null ? null : (openDetails(row) as HrSalaryPersonFacts | null);
  }
  /** Where somebody works, by the approved entries of sites and people. */
  states(): string[] {
    const all = [...this.approved.values()].map((r) => {
      if (r.kind === "SITE") return this.site(r.subject)?.state;
      return r.kind === "PERSON" ? this.person(r.subject)?.state : undefined;
    });
    return uniqueIds(all.filter((s): s is NonNullable<typeof s> => typeof s === "string"));
  }
  /** Ids of everything in force or waiting, for the mark of a run. */
  ids = (): string[] => [...this.approved.values(), ...this.waits.values()].filter((r) => r.kind !== "REGISTRATION" && r.kind !== "ACCOUNTS").map((r) => `${r.id}:${r.state}`).sort((a, b) => a.localeCompare(b));
}
/** In which month each salary is paid, by the approved entries for the day of payment. */
export async function loadPayMonths(db: Tx): Promise<PayMonthOf> {
  const rows = await db.hrSalaryEntry.findMany({ where: { kind: "POLICY", subject: "PAY_DAY", state: "APPROVED" } });
  return (month) => (new SetupBook(rows, month).policy("PAY_DAY")?.paidIn === "SAME_MONTH" ? month : nextMonth(month));
}
export async function loadSetup(db: Tx, month: string): Promise<SetupBook> {
  return new SetupBook(await db.hrSalaryEntry.findMany({ where: { state: { in: ["APPROVED", "WAITING"] }, fromMonth: { lte: month }, kind: { notIn: ["REGISTRATION", "ACCOUNTS"] } }, ...WITH_DETAILS }), month);
}
const IN_FORCE = { state: { in: ["APPROVED", "WAITING"] } };
/** The approved class of a pay line in a month. For lists: nothing about a person is read. */
export async function loadPartClasses(db: Tx): Promise<(label: string, month: string) => HrSalaryWageClass | null> {
  const rows = await db.hrSalaryEntry.findMany({ where: { kind: "PART", ...IN_FORCE } });
  const books = new Map<string, SetupBook>();
  return (label, month) => {
    const book = books.get(month) ?? new SetupBook(rows, month);
    books.set(month, book);
    return book.part(label)?.wageClass ?? null;
  };
}
/** What the set-up says or said about one person, oldest first. For the file with their own data. */
export async function personFactsOf(db: Tx, userId: string): Promise<Array<{ fromMonth: string; state: string; values: HrSalaryPersonFacts }>> {
  const rows = await db.hrSalaryEntry.findMany({ where: { kind: "PERSON", userId, state: { in: ["APPROVED", "WAITING"] } }, orderBy: [{ fromMonth: "asc" }, { createdAt: "asc" }], ...WITH_DETAILS });
  return rows.flatMap((r) => {
    const values = openDetails(r) as HrSalaryPersonFacts | null;
    return values === null ? [] : [{ fromMonth: r.fromMonth, state: r.state, values }];
  });
}
/** The accounts of the journal in a month. "WAITING": somebody has entered others that nobody has approved yet. A run doesn't read them, so none becomes out of date by them. */
export async function loadAccounts(db: Tx, month: string): Promise<HrSalaryAccounts | "WAITING" | null> {
  const book = new SetupBook(await db.hrSalaryEntry.findMany({ where: { kind: "ACCOUNTS", ...IN_FORCE } }), month);
  if (book.waiting("ACCOUNTS", "JOURNAL")) return "WAITING";
  return (book.entry("ACCOUNTS", "JOURNAL")?.values ?? null) as unknown as HrSalaryAccounts | null;
}
/** What stops a whole run: a company rule that is missing or waits. */
export function policyGaps(book: SetupBook): string[] {
  return POLICIES.flatMap((p) => {
    if (book.waiting("POLICY", p)) return [`"${HR_SALARY_POLICY_LABELS[p]}" waits for approval by a second person.`];
    return book.entry("POLICY", p) === null && !HR_SALARY_OPTIONAL_POLICIES.has(p) ? [`"${HR_SALARY_POLICY_LABELS[p]}" is not set for this month.`] : [];
  });
}

/* ---------- Views ---------- */

const last4 = (number: string) => (number.length <= 4 ? "****" : `****${number.slice(-4)}`);
/** Whoever has to say that a registration is right sees the whole number. Everybody else its last four characters. */
function shownValues(row: Entry, actor: SalaryActor, decides: boolean): unknown {
  if (row.kind === "REGISTRATION") {
    const details = openDetails(row) as { company: string; number: string } | null;
    return details && { ...details, number: decides ? details.number : last4(details.number) };
  }
  if (row.kind !== "PERSON") return row.values;
  return row.userId !== null && sameUserId(row.userId, actor.id) ? null : openDetails(row);
}
async function entryViews(rows: readonly Entry[], actor: SalaryActor): Promise<HrSalaryEntryView[]> {
  const people = await loadHrOrgPeople(prisma, rows.flatMap((r) => [r.proposedById, r.decidedById]));
  return rows.map((r) => {
    const waits = r.state === "WAITING";
    const own = r.userId !== null && sameUserId(r.userId, actor.id);
    const mine = sameUserId(r.proposedById, actor.id);
    const decide = waits && !own && !mine;
    return {
      id: r.id,
      kind: r.kind as HrSalaryEntryKind,
      subject: r.subject,
      name: r.name,
      userId: r.userId,
      fromMonth: r.fromMonth,
      state: r.state as HrSalaryEntryState,
      values: shownValues(r, actor, decide),
      // What others wrote about the reader, and who did, isn't for the reader: the same as the values.
      proposedBy: own ? null : hrOrgPersonOf(people, r.proposedById),
      proposedAt: r.createdAt.toISOString(),
      decidedBy: own ? null : hrOrgPersonOf(people, r.decidedById),
      decidedAt: r.decidedAt?.toISOString() ?? null,
      note: own ? "" : (openHrText(ENTITY, r.id, "note", r.noteEnc ?? null) ?? ""),
      can: { decide, withdraw: waits && !own && mine }
    };
  });
}
const PEOPLE_SHOWN = 50;
const PERSON_ENTRIES_SHOWN = 500;

/** Facts about people that this person wrote and another refused, while nothing has been entered in their place: the writer has to learn why. */
async function rejectedOfMine(actor: SalaryActor): Promise<string[]> {
  const mine = await prisma.hrSalaryEntry.findMany({ where: { kind: "PERSON", state: "REJECTED", proposedById: actor.id, userId: { not: actor.id } }, select: { id: true, userId: true, createdAt: true }, orderBy: { createdAt: "desc" }, take: PEOPLE_SHOWN });
  if (mine.length === 0) return [];
  const later = await prisma.hrSalaryEntry.findMany({ where: { kind: "PERSON", userId: { in: mine.flatMap((r) => r.userId ?? []) } }, select: { userId: true, createdAt: true } });
  return mine.filter((r) => !later.some((l) => l.userId === r.userId && l.createdAt > r.createdAt)).map((r) => r.id);
}
/** One person enters and another approves, and nobody does either for their own facts. */
async function setupHintFor(setters: ReadonlyArray<{ id: string }>): Promise<string | null> {
  if (setters.length > 2) return null;
  if (setters.length < 2) return "Only one person can set salary up. A second one has to approve every entry: a super admin can name them under Settings.";
  const employees = await prisma.user.count({ where: { AND: [EMPLOYEE_WHERE, { id: { in: setters.map((s) => s.id) } }] } });
  return employees === 0 ? null : "Two people can set salary up. For their own facts a third is needed: nobody enters or approves what is about themselves. A super admin can name one under Settings.";
}

/** `userId`: with all entries of this person. Otherwise the entries of people that wait, and everything of the company. */
export async function getSalarySetup(actor: SalaryActor, query: { month?: string; userId?: string }): Promise<HrSalarySetupView> {
  await requireRight(actor, "setup");
  const month = query.month ?? (await nextSalaryMonth());
  const [rows, book, approved, legal, setters, paid] = await Promise.all([
    prisma.hrSalaryEntry.findMany({
      where: query.userId ? { kind: "PERSON", userId: query.userId } : { OR: [{ kind: { not: "PERSON" } }, { kind: "PERSON", state: "WAITING" }, { id: { in: await rejectedOfMine(actor) } }] },
      orderBy: [{ kind: "asc" }, { name: "asc" }, { fromMonth: "desc" }, { createdAt: "desc" }],
      take: PERSON_ENTRIES_SHOWN,
      ...WITH_DETAILS
    }),
    loadSetup(prisma, month),
    isSalaryApprovedByProfessional(),
    loadLegalRules(),
    peopleWithRight("setup"),
    loadPayMonths(prisma)
  ]);
  // What was paid before is in the facts of a person. The id is that of the entries, never the one that was asked for.
  if (query.userId === undefined || rows.length > 0) await recordHrRecordView(actor, { area: "salary_list", list: "SETUP", month: null, subjectUserId: query.userId === undefined ? null : rows[0].userId });
  const known = new Set((await prisma.hrSalaryEntry.findMany({ where: { kind: "PERSON", state: { in: ["APPROVED", "WAITING"] }, fromMonth: { lte: month } }, select: { userId: true } })).map((r) => r.userId));
  const staff = await prisma.user.findMany({ where: ACTIVE_EMPLOYEE_WHERE, select: { id: true, name: true, avatarUrl: true }, orderBy: [{ name: "asc" }, { id: "asc" }] });
  const without = staff.filter((p) => !known.has(p.id));
  return {
    month,
    notChecked: notCheckedText(approved),
    missing: policyGaps(book),
    legal: legalStop(legal, month, paid),
    legalStates: [...legalStatesMissing(legal, month, book.states()), ...yearWarning(legal, month, paid)],
    setupHint: await setupHintFor(setters),
    suggested: HR_SALARY_SUGGESTED,
    entries: await entryViews(rows, actor),
    peopleWithout: without.slice(0, PEOPLE_SHOWN).map((p) => ({ ...p, active: true })),
    peopleWithoutTotal: without.length
  };
}

/** Every site, with the state the set-up gives it. For whoever sets up, who may be nobody in the attendance settings. */
export async function listSalarySites(actor: SalaryActor, query: { month?: string }): Promise<{ month: string; items: HrSalarySite[] }> {
  await requireRight(actor, "setup");
  const month = query.month ?? (await nextSalaryMonth());
  const [sites, entries] = await Promise.all([prisma.attendanceSite.findMany({ select: { id: true, name: true }, orderBy: [{ name: "asc" }, { id: "asc" }] }), prisma.hrSalaryEntry.findMany({ where: { kind: "SITE", ...IN_FORCE } })]);
  const book = new SetupBook(entries, month);
  return { month, items: sites.map((s) => ({ id: s.id, name: s.name, state: book.site(s.id)?.state ?? null })) };
}

/** The names pay is recorded under (the pay settings, the benefit allowance and what the set-up names already), with their class. */
export async function listSalaryPayLines(actor: SalaryActor, query: { month?: string }): Promise<{ month: string; items: HrSalaryPayLine[] }> {
  await requireRight(actor, "setup", "prepare");
  const month = query.month ?? (await nextSalaryMonth());
  const [pay, entries] = await Promise.all([getHrPaySettings(), prisma.hrSalaryEntry.findMany({ where: { kind: "PART", ...IN_FORCE }, orderBy: [{ name: "asc" }, { createdAt: "asc" }] })]);
  const book = new SetupBook(entries, month);
  const names = new Map([...pay.components.map((c) => c.label), BENEFIT_ALLOWANCE_PART, ...entries.map((e) => e.name)].map((name) => [hrSalaryPartKey(name), name.trim()]));
  return { month, items: [...names].map(([key, name]) => ({ name, wageClass: book.part(name)?.wageClass ?? null, waits: book.waiting("PART", key) })) };
}

/** What is stated about people, everybody's, a page at a time: by name, the newest first month on top. The reader's own carries no values. */
export async function listSalaryPersonEntries(actor: SalaryActor, query: { all?: "1"; page?: string }): Promise<HrSalaryPage<HrSalaryEntryView>> {
  await requireRight(actor, "setup");
  const page = pageOf(query.page);
  const where = { kind: "PERSON", ...(query.all === "1" ? {} : IN_FORCE) };
  await recordHrRecordView(actor, { area: "salary_list", list: "SETUP_PEOPLE", month: null, subjectUserId: null });
  const [total, rows] = await Promise.all([
    prisma.hrSalaryEntry.count({ where }),
    prisma.hrSalaryEntry.findMany({ where, orderBy: [{ name: "asc" }, { userId: "asc" }, { fromMonth: "desc" }, { createdAt: "desc" }, { id: "asc" }], skip: (page - 1) * HR_SALARY_PAGE, take: HR_SALARY_PAGE, ...WITH_DETAILS })
  ]);
  return { items: await entryViews(rows, actor), total, page };
}
/** The month that is paid next: after the last approved run, or the first one that is worked out here. */
export async function nextSalaryMonth(): Promise<string> {
  const [last, open, says] = await Promise.all([
    prisma.hrSalaryRun.findFirst({ where: { kind: "MONTH", state: { in: ["APPROVED", "PAID"] } }, orderBy: { month: "desc" }, select: { month: true } }),
    prisma.hrSalaryRun.findFirst({ where: { kind: "MONTH", liveKey: { not: null } }, orderBy: { month: "asc" }, select: { month: true } }),
    prisma.hrSalaryEntry.findMany({ where: { kind: "POLICY", subject: "WORKED_OUT_BY", ...IN_FORCE }, orderBy: { fromMonth: "asc" }, select: { fromMonth: true, values: true } })
  ]);
  if (last) return monthShift(last.month, 1);
  const start = open?.month ?? says.find((e) => (e.values as { by?: string } | null)?.by === "OWN")?.fromMonth;
  if (start !== undefined) return start;
  const locked = await prisma.payrollMonthLock.findFirst({ where: { status: "LOCKED" }, orderBy: { month: "desc" }, select: { month: true } });
  return locked?.month ?? hrToday().toISOString().slice(0, 7);
}

/* ---------- Writing ---------- */

const liveKeyOf = (r: Pick<HrSalaryEntry, "kind" | "subject" | "fromMonth">, state: "WAITING" | "APPROVED") => createHash("sha256").update(JSON.stringify([r.kind, r.subject.toLowerCase(), r.fromMonth, state])).digest("hex");

interface Draft {
  subject: string;
  name: string;
  userId: string | null;
  values: Prisma.InputJsonValue | null;
  details: unknown;
}
/** What an entry is about, with its name as it is now. */
function draftOf(e: HrSalaryEntryInput, sites: ReadonlyMap<string, string>, people: ReadonlyMap<string, string>): Draft {
  const plain = { userId: null, details: null };
  switch (e.kind) {
    case "POLICY":
      return { ...plain, subject: e.policy, name: HR_SALARY_POLICY_LABELS[e.policy], values: e.values };
    case "PART":
      return { ...plain, subject: hrSalaryPartKey(e.label), name: e.label, values: e.values };
    case "SITE": {
      const name = sites.get(e.siteId);
      if (name === undefined) throw salaryInvalid("Choose a work site.");
      return { ...plain, subject: e.siteId, name, values: e.values };
    }
    case "REGISTRATION":
      return { userId: null, subject: `${e.registration}|${e.state ?? "IN"}`, name: e.registration, values: null, details: e.values };
    case "ACCOUNTS":
      return { ...plain, subject: "JOURNAL", name: ACCOUNTS_NAME, values: e.values };
    case "PERSON": {
      const name = people.get(e.userId);
      if (name === undefined) throw salaryInvalid("Choose an employee.");
      if (e.values.opening && e.values.opening.upTo >= e.fromMonth) throw salaryInvalid("The figures paid before must end before the first month of this entry.");
      return { userId: e.userId, subject: e.userId, name, values: null, details: e.values };
    }
  }
}

/** Salary and an own calculation never both pay one month. Only the month's run counts: a settlement has paid one person, and nobody else. */
async function assertChangeOfProvider(db: Tx, fromMonth: string): Promise<void> {
  if ((await db.hrSalaryRun.count({ where: { kind: "MONTH", month: { gte: fromMonth }, state: { in: ["SENT", "APPROVED", "PAID"] } } })) > 0) throw salaryState("There is an approved salary run in that month or later. Choose a later month.");
}

const assertClass = (values: unknown): void => {
  if ((values as { wageClass?: string } | null)?.wageClass === "IN_KIND") throw salaryInvalid(HR_SALARY_IN_KIND_TEXT);
};
/** An erasure waits until the entries are stored, and an entry waits for an erasure and is then refused. In one order, so that two of these can't block each other. */
async function lockPeople(tx: Tx, ids: readonly string[]): Promise<void> {
  const wanted = uniqueIds(ids);
  if (wanted.length > 0) await tx.$queryRaw`SELECT id FROM \`User\` WHERE id IN (${Prisma.join(wanted)}) ORDER BY id FOR UPDATE`;
  for (const id of wanted) await assertHrUserNotErased(tx, id);
}

export async function proposeSalaryEntries(actor: SalaryActor, body: unknown): Promise<{ added: number }> {
  await requireRight(actor, "setup");
  const inputs = hrSalaryEntriesSchema.parse(body).entries.map((e) => hrSalaryEntryInputSchema.parse(e));
  for (const e of inputs) if (e.kind === "PART") assertClass(e.values);
  if (inputs.some((e) => e.kind === "PERSON" && sameUserId(e.userId, actor.id))) throw salaryOwn("Nobody enters their own facts. Another person has to do it.");
  const [sites, people] = await Promise.all([
    prisma.attendanceSite.findMany({ where: { id: { in: inputs.flatMap((e) => (e.kind === "SITE" ? [e.siteId] : [])) } }, select: { id: true, name: true } }),
    prisma.user.findMany({ where: { AND: [EMPLOYEE_WHERE, { id: { in: inputs.flatMap((e) => (e.kind === "PERSON" ? [e.userId] : [])) }, deletedAt: null }] }, select: { id: true, name: true } })
  ]);
  const drafts = inputs.map((e) => ({ kind: e.kind, fromMonth: e.fromMonth, ...draftOf(e, new Map(sites.map((s) => [s.id, s.name])), new Map(people.map((p) => [p.id, p.name]))) }));
  const rows = drafts.map(({ details, values, ...d }) => {
    const id = randomUUID();
    return { id, ...d, ...(values === null ? {} : { values }), state: "WAITING", liveKey: liveKeyOf(d, "WAITING"), detailsEnc: details === null ? null : sealHrText(ENTITY, id, "details", JSON.stringify(details)), proposedById: actor.id };
  });
  await salaryTransaction(async (tx) => {
    for (const e of inputs) if (e.kind === "POLICY" && e.policy === "WORKED_OUT_BY") await assertChangeOfProvider(tx, e.fromMonth);
    await lockPeople(tx, rows.flatMap((r) => (r.userId === null ? [] : [r.userId])));
    await tx.hrSalaryEntry.createMany({ data: rows });
    await salaryAuditMany(tx, actor, "entry_proposed", ENTITY, rows, (r) => ({ subjectUserId: r.userId, kind: r.kind, fromMonth: r.fromMonth }));
  }, salaryState("One of these waits for approval already. Withdraw it first."), LONG);
  return { added: drafts.length };
}

async function lockEntries(tx: Tx, ids: readonly string[]): Promise<HrSalaryEntry[]> {
  const wanted = uniqueIds(ids);
  // One at a time and in order, so that two of these can't block each other.
  for (const id of wanted) await tx.$queryRaw`SELECT id FROM \`HrSalaryEntry\` WHERE id = ${id} FOR UPDATE`;
  const rows = new Map((await tx.hrSalaryEntry.findMany({ where: { id: { in: wanted } }, ...WITH_DETAILS })).map((r) => [r.id, r]));
  return wanted.map((id) => {
    const row = rows.get(id);
    if (!row) throw salaryNotFound();
    return row;
  });
}

function assertMayDecide(actor: SalaryActor, rows: readonly HrSalaryEntry[]): void {
  if (rows.some((r) => sameUserId(r.proposedById, actor.id))) throw salaryOwn("You entered this, so another person has to approve it.");
  if (rows.some((r) => r.userId !== null && sameUserId(r.userId, actor.id))) throw salaryOwn("Nobody decides about their own facts.");
  if (rows.some((r) => r.state !== "WAITING")) throw salaryState("One of these doesn't wait for approval any more.");
}
/** Checks once more what may have changed since it was entered, and takes the place of the entry before. */
async function makeRoom(tx: Tx, r: HrSalaryEntry): Promise<void> {
  if (r.kind === "PART") assertClass(r.values);
  if (r.kind === "POLICY" && r.subject === "WORKED_OUT_BY") await assertChangeOfProvider(tx, r.fromMonth);
  if (r.userId !== null) await assertHrUserNotErased(tx, r.userId);
  await tx.hrSalaryEntry.updateMany({ where: { liveKey: liveKeyOf(r, "APPROVED") }, data: { state: "REPLACED", liveKey: null } });
}

export async function decideSalaryEntries(actor: SalaryActor, body: unknown): Promise<{ decided: number }> {
  await requireRight(actor, "setup");
  const { ids, decision, note } = hrSalaryDecideEntriesSchema.parse(body);
  const target: HrSalaryEntryState = decision === "APPROVE" ? "APPROVED" : "REJECTED";
  return salaryTransaction(async (tx) => {
    const rows = await lockEntries(tx, ids);
    // The same request again: nothing to do.
    if (rows.every((r) => r.state === target && r.decidedById !== null && sameUserId(r.decidedById, actor.id))) return { decided: rows.length };
    assertMayDecide(actor, rows);
    for (const r of rows) {
      if (target === "APPROVED") await makeRoom(tx, r);
      await tx.hrSalaryEntry.update({ where: { id: r.id }, data: { state: target, liveKey: target === "APPROVED" ? liveKeyOf(r, "APPROVED") : null, decidedById: actor.id, decidedAt: new Date(), noteEnc: sealNote(r.id, note) }, select: { id: true } });
    }
    await salaryAuditMany(tx, actor, target === "APPROVED" ? "entry_approved" : "entry_rejected", ENTITY, rows, (r) => ({ subjectUserId: r.userId, kind: r.kind, fromMonth: r.fromMonth, proposedById: r.proposedById }));
    return { decided: rows.length };
  }, undefined, LONG);
}

export async function withdrawSalaryEntry(actor: SalaryActor, id: string): Promise<{ ok: true }> {
  await requireRight(actor, "setup");
  await salaryTransaction(async (tx) => {
    const [row] = await lockEntries(tx, [id]);
    if (row.userId !== null && sameUserId(row.userId, actor.id)) throw salaryOwn("Nobody decides about their own facts.");
    if (!sameUserId(row.proposedById, actor.id)) throw salaryOwn("Only the person who entered this can withdraw it. Say no to it instead, with the reason.");
    if (row.state === "WITHDRAWN") return;
    if (row.state !== "WAITING") throw salaryState("Only an entry that waits can be withdrawn.");
    await tx.hrSalaryEntry.update({ where: { id }, data: { state: "WITHDRAWN", liveKey: null }, select: { id: true } });
    await salaryAudit(tx, actor, "entry_withdrawn", ENTITY, id, { subjectUserId: row.userId, kind: row.kind, fromMonth: row.fromMonth });
  });
  return { ok: true };
}

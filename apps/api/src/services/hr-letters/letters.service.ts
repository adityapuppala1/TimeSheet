/**
 * Staff letters: appointment and confirmation (programme phase 5 D17 to D19), relieving and experience for a leaver (phase 8 D13:
 * exit-letters.ts).
 *
 *   read   hr:view. One's own draft is hidden; one's own issued letter is with one's documents too.
 *   write  hr:manage with hr:view, never one's own (403 HR_LETTER_SELF)
 *   pay    a letter that uses it needs the sight of an offer's pay (hr:documents:sensitive or hr:sensitive:view): 403 HR_LETTER_PAY
 *
 * A DRAFT holds the text with its placeholders. Issuing fills it in one pass and freezes it: nothing changes it afterwards, a revision is the
 * next version. LOCKS: the person, then the letter. `seen` is the row version the editor was shown.
 */
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import {
  HR_STAFF_LETTER_KINDS_OPEN,
  hrStaffLetterCreateSchema,
  hrStaffLetterProblem,
  hrStaffLetterSeenSchema,
  hrStaffLetterUpdateSchema,
  hrStaffLetterUsesPay,
  type HrJoiningSubject,
  type HrOfferPay,
  type HrOrgPerson,
  type HrSkillCategory,
  type HrStaffLetterKind,
  type HrStaffLetterList,
  type HrStaffLetterRow,
  type HrStaffLetterStatus,
  type HrStaffLetterUpdateInput,
  type HrStaffLetterView
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { auditTx } from "../audit.service.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { tickHrChecklistActions } from "../hr-checklists/checklist-actions.js";
import { getHrJoiningSettings } from "../hr-joining/settings.js";
import { assertHrReads, hrJoiningChanged, hrJoiningOwner, hrJoiningSubjectMeta, hrManages, hrReads, loadHrJoiningPerson, lockHrJoiningPerson, type HrJoiningPerson } from "../hr-joining/shared.js";
import { maySeeHrOfferPay } from "../hr-offers/access.js";
import { dateOfDay } from "../hr-offers/terms.js";
import { hrOrgPersonOf, hrOrgTransaction, ipOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { hrToday, nextHrCodes } from "../hr-positions/position-shared.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { HR_LETTER_WORDS, fileHrLetter, hrLetterPdf } from "./filing.js";
import { exitDayOf, isExitLetter, issueBlock, letterBlock } from "./exit-letters.js";
import { openHrStaffLetter, sealHrStaffLetter, sealHrStaffLetterPay } from "./secrets.js";
import { assertHrLetterTexts, fillHrLetterText, freezeHrStaffLetter, hrLetterSuggestions, hrStaffLetterValues } from "./values.js";

type Tx = Prisma.TransactionClient;
type LetterRow = Omit<Prisma.HrLetterGetPayload<object>, "letterEnc" | "payEnc">;
const ENTITY = "HrLetter";

const letterNotFound = () => new AppError(404, "This letter was not found.", { code: "HR_LETTER_NOT_FOUND" });
const own = () => new AppError(403, "Somebody else has to make your own letter.", { code: "HR_LETTER_SELF" });
const noPay = () => new AppError(403, "This letter holds pay. You need the right to see pay for that.", { code: "HR_LETTER_PAY" });
const forbidden = () => new AppError(403, "You can read letters, but not make them.", { code: "HR_LETTER_FORBIDDEN" });
const wrongKind = (message: string) => new AppError(422, message, { code: "HR_LETTER_KIND" });
const wrongState = (message: string) => new AppError(409, message, { code: "HR_LETTER_STATE" });

const seesPay = (viewer: HrHiringActor) => maySeeHrOfferPay(viewer, null);
const dayKey = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;
const dayOrNull = (text: string | null) => (text === null ? null : dateOfDay(text));
const subjectOf = (row: { preJoinerId: string | null; userId: string | null }): [HrJoiningSubject, string] => (row.userId === null ? ["joiners", row.preJoinerId!] : ["people", row.userId]);

/** The kinds that can be made for this person now. */
function openKinds(person: HrJoiningPerson, exitDay: Date | null): HrStaffLetterKind[] {
  return HR_STAFF_LETTER_KINDS_OPEN.filter((k) => letterBlock(k, person, exitDay) === null && (k !== "CONFIRMATION" || person.userId !== null));
}
/** Under the caller's locks. The day of the exit, for a letter that is about one. */
async function assertWritable(db: Tx, kind: HrStaffLetterKind, person: HrJoiningPerson): Promise<Date | null> {
  const exitDay = isExitLetter(kind) ? await exitDayOf(db, person.userId) : null;
  const block = letterBlock(kind, person, exitDay);
  if (block !== null) throw wrongState(block);
  return exitDay;
}
function assertKind(kind: HrStaffLetterKind, person: HrJoiningPerson): void {
  if (!HR_STAFF_LETTER_KINDS_OPEN.includes(kind)) throw wrongKind("This kind of letter cannot be made yet.");
  if (kind === "CONFIRMATION" && person.userId === null) throw wrongKind("A confirmation letter is for an employee.");
}

/* ---------- Reading ---------- */

const rowOf = (l: LetterRow, people: ReadonlyMap<string, HrOrgPerson>): HrStaffLetterRow => ({
  id: l.id,
  code: l.code,
  kind: l.kind as HrStaffLetterKind,
  status: l.status as HrStaffLetterStatus,
  version: l.version,
  letterDate: dayKey(l.letterDate)!,
  issuedAt: l.issuedAt?.toISOString() ?? null,
  issuedBy: hrOrgPersonOf(people, l.issuedById),
  filed: l.documentId !== null
});

export async function listHrLetters(viewer: HrHiringActor, kind: HrJoiningSubject, id: string): Promise<HrStaffLetterList> {
  assertHrReads(viewer);
  const person = await loadHrJoiningPerson(kind, id);
  const self = person.userId === viewer.id;
  const rows = await prisma.hrLetter.findMany({
    where: { ...(person.userId === null ? { preJoinerId: person.preJoinerId } : { userId: person.userId }), erasedAt: null, ...(self ? { status: { not: "DRAFT" } } : {}) },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }]
  });
  const people = await loadHrOrgPeople(prisma, rows.map((r) => r.issuedById));
  const seePay = seesPay(viewer);
  const kinds = openKinds(person, await exitDayOf(prisma, person.userId));
  const create = hrManages(viewer) && !self && kinds.length > 0;
  const { letterTemplates } = await getHrJoiningSettings();
  const nothing = { personName: "", skillCategory: null, contractEndsOn: null, confirmedOn: null, pay: null };
  return {
    items: rows.map((r) => rowOf(r, people)),
    options: { kinds: create ? kinds : [], templates: create ? letterTemplates.filter((t) => kinds.includes(t.kind)) : [], suggested: create ? await hrLetterSuggestions(viewer, person, seePay) : nothing },
    can: { create, seePay }
  };
}

/** An exact match on purpose: the id columns ignore case. */
async function readLetter(viewer: HrHiringActor, id: string, db: Tx = prisma): Promise<{ row: LetterRow; person: HrJoiningPerson }> {
  if (!hrReads(viewer)) throw letterNotFound();
  const row = await db.hrLetter.findUnique({ where: { id } });
  if (row?.id !== id || row.erasedAt !== null) throw letterNotFound();
  const person = await loadHrJoiningPerson(...subjectOf(row), db).catch(() => null);
  if (person === null || (person.userId === viewer.id && row.status === "DRAFT")) throw letterNotFound();
  return { row, person };
}

const factsOf = (row: LetterRow) => ({ code: row.code, personName: row.personName, letterDate: row.letterDate, skillCategory: row.skillCategory, contractEndsOn: row.contractEndsOn, confirmedOn: row.confirmedOn });

/** Only the newest version of an issued letter can be revised. */
const isNewestIssued = async (row: LetterRow) => row.status === "ISSUED" && (await prisma.hrLetter.count({ where: { code: row.code, version: { gt: row.version } } })) === 0;

async function viewOf(viewer: HrHiringActor, { row, person }: { row: LetterRow; person: HrJoiningPerson }): Promise<HrStaffLetterView> {
  const stored = await openHrStaffLetter(row.id);
  if (stored === null) throw letterNotFound();
  const seePay = seesPay(viewer);
  const shown = !row.usesPay || seePay;
  const draft = row.status === "DRAFT";
  const { letter, pay } = stored;
  const filled = draft ? fillHrLetterText(letter.body, await hrStaffLetterValues(prisma, person, factsOf(row), pay, viewer.id), pay) : { parts: letter.parts ?? [], missing: [] };
  const people = await loadHrOrgPeople(prisma, [row.issuedById]);
  const write = hrManages(viewer) && person.userId !== viewer.id;
  const kind = row.kind as HrStaffLetterKind;
  const exitDay = isExitLetter(kind) ? await exitDayOf(prisma, person.userId) : null;
  const writable = write && letterBlock(kind, person, exitDay) === null;
  const newest = write && (await isNewestIssued(row));
  return {
    ...rowOf(row, people),
    seen: row.seen,
    personName: row.personName,
    body: draft && shown ? letter.body : null,
    skillCategory: row.skillCategory as HrSkillCategory | null,
    contractEndsOn: dayKey(row.contractEndsOn),
    confirmedOn: dayKey(row.confirmedOn),
    usesPay: row.usesPay,
    pay: shown ? pay : null,
    parts: shown ? filled.parts : null,
    missing: filled.missing,
    can: {
      edit: writable && draft && shown,
      issue: writable && draft && shown && issueBlock(kind, exitDay) === null && filled.missing.length === 0,
      revise: newest && shown && writable,
      remove: write && draft,
      download: !draft && shown,
      seePay
    }
  };
}

/** Every read of a letter with pay is recorded, and one that cannot be recorded does not happen (D4). */
async function recordRead(viewer: HrHiringActor, row: LetterRow, person: HrJoiningPerson, action: "hr.letter_viewed" | "hr.letter_downloaded"): Promise<void> {
  await prisma.$transaction((tx) => auditTx(tx, viewer.id, action, ENTITY, row.id, { letterId: row.id, code: row.code, ...hrJoiningSubjectMeta(person) }, ipOf(viewer)));
}

export async function getHrLetter(viewer: HrHiringActor, id: string): Promise<HrStaffLetterView> {
  const found = await readLetter(viewer, id);
  if (found.row.usesPay && seesPay(viewer)) await recordRead(viewer, found.row, found.person, "hr.letter_viewed");
  return viewOf(viewer, found);
}

export async function downloadHrLetter(viewer: HrHiringActor, id: string): Promise<{ bytes: Buffer; fileName: string }> {
  const { row, person } = await readLetter(viewer, id);
  if (row.usesPay && !seesPay(viewer)) throw noPay();
  if (row.status === "DRAFT") throw wrongState("Issue the letter first.");
  const bytes = await hrLetterPdf(row);
  if (bytes === null) throw letterNotFound();
  await recordRead(viewer, row, person, "hr.letter_downloaded");
  return { bytes, fileName: `${HR_LETTER_WORDS[row.kind as HrStaffLetterKind]} ${row.code}.pdf` };
}

/* ---------- Writing ---------- */

function assertWriter(actor: HrHiringActor, person: HrJoiningPerson): void {
  if (!hrManages(actor)) throw forbidden();
  if (person.userId === actor.id) throw own();
}

/** What the form gives, checked: the columns, the text and the pay that is kept. `stored`: the pay there was. */
function contentOf(actor: HrHiringActor, id: string, kind: HrStaffLetterKind, input: Omit<HrStaffLetterUpdateInput, "seen">, stored: HrOfferPay | null) {
  const usesPay = hrStaffLetterUsesPay(input.body);
  if (usesPay && !seesPay(actor)) throw noPay();
  const kept = input.pay === undefined ? stored : input.pay;
  const pay = usesPay ? kept : null;
  assertHrLetterTexts([["the person's name", input.personName], ["the letter", input.body], ["the names of the pay lines", (pay?.lines ?? []).map((l) => l.label).join("\n")]]);
  return {
    personName: input.personName,
    letterDate: dateOfDay(input.letterDate),
    skillCategory: input.skillCategory,
    contractEndsOn: dayOrNull(input.contractEndsOn),
    confirmedOn: kind === "CONFIRMATION" ? dayOrNull(input.confirmedOn) : null,
    usesPay,
    letterEnc: sealHrStaffLetter(id, { body: input.body }),
    payEnc: sealHrStaffLetterPay(id, pay)
  };
}

const audited = (tx: Tx, actor: HrHiringActor, action: string, row: { id: string; code: string; version: number; kind: string }, person: HrJoiningPerson) =>
  auditTx(tx, actor.id, action, ENTITY, row.id, { letterId: row.id, code: row.code, version: row.version, kind: row.kind, ...hrJoiningSubjectMeta(person) }, ipOf(actor));
const after = async (actor: HrHiringActor, id: string) => viewOf(actor, await readLetter(actor, id));

export async function createHrLetter(actor: HrHiringActor, subject: HrJoiningSubject, subjectId: string, body: unknown): Promise<HrStaffLetterView> {
  assertHrReads(actor);
  assertWriter(actor, await loadHrJoiningPerson(subject, subjectId));
  await assertHrmsModuleEnabled("onboarding");
  const { kind, ...input } = hrStaffLetterCreateSchema.parse(body);
  const id = randomUUID();
  await hrOrgTransaction(async (tx) => {
    const person = await lockHrJoiningPerson(tx, subject, subjectId);
    assertWriter(actor, person);
    await assertWritable(tx, kind, person);
    assertKind(kind, person);
    const content = contentOf(actor, id, kind, input, null);
    const [code] = await nextHrCodes(tx, "LETTER");
    await tx.hrLetter.create({ data: { id, code, version: 1, draftKey: code, kind, status: "DRAFT", ...hrJoiningOwner(person), ...content, createdById: actor.id }, select: { id: true } });
    await audited(tx, actor, "hr.letter_created", { id, code, version: 1, kind }, person);
  });
  return after(actor, id);
}

/** The person, then the letter, with the caller's rights and the version they were shown checked again. */
async function lockLetter(tx: Tx, actor: HrHiringActor, id: string, seen: number) {
  const early = await tx.hrLetter.findUnique({ where: { id }, select: { preJoinerId: true, userId: true } });
  if (!early) throw letterNotFound();
  // By the joiner where there is one, so a conversion in between is waited for.
  const [kind, subjectId]: [HrJoiningSubject, string] = early.preJoinerId === null ? subjectOf(early) : ["joiners", early.preJoinerId];
  await lockHrJoiningPerson(tx, kind, subjectId);
  await tx.$queryRaw`SELECT id FROM \`HrLetter\` WHERE id = ${id} FOR UPDATE`;
  const found = await readLetter(actor, id, tx);
  assertWriter(actor, found.person);
  if (found.row.seen !== seen) throw hrJoiningChanged();
  return found;
}
/** Before the transaction: the refusals of a caller who may not write. */
async function assertMayWrite(actor: HrHiringActor, id: string, { whileOff = false } = {}): Promise<void> {
  assertWriter(actor, (await readLetter(actor, id)).person);
  if (!whileOff) await assertHrmsModuleEnabled("onboarding");
}

export async function updateHrLetter(actor: HrHiringActor, id: string, body: unknown): Promise<HrStaffLetterView> {
  await assertMayWrite(actor, id);
  const { seen, ...input } = hrStaffLetterUpdateSchema.parse(body);
  await hrOrgTransaction(async (tx) => {
    const { row, person } = await lockLetter(tx, actor, id, seen);
    if (row.status !== "DRAFT") throw wrongState("This letter was issued. Revise it to change it.");
    await assertWritable(tx, row.kind as HrStaffLetterKind, person);
    if (row.usesPay && !seesPay(actor)) throw noPay();
    const kind = row.kind as HrStaffLetterKind;
    const problem = hrStaffLetterProblem(kind, input.body);
    if (problem !== null) throw new AppError(422, problem, { code: "HR_LETTER_INVALID" });
    const stored = await openHrStaffLetter(id, tx);
    await tx.hrLetter.update({ where: { id }, data: { ...contentOf(actor, id, kind, input, stored?.pay ?? null), updatedById: actor.id, seen: { increment: 1 } }, select: { id: true } });
    await audited(tx, actor, "hr.letter_updated", row, person);
  });
  return after(actor, id);
}

/** Fills the letter in one pass and freezes it. The effects follow the commit: its PDF, its notice, the checklist. */
export async function issueHrLetter(actor: HrHiringActor, id: string, body: unknown): Promise<HrStaffLetterView> {
  await assertMayWrite(actor, id);
  const { seen } = hrStaffLetterSeenSchema.parse(body);
  const { row, person } = await hrOrgTransaction(async (tx) => {
    const held = await lockLetter(tx, actor, id, seen);
    if (held.row.status !== "DRAFT") throw wrongState("This letter was issued already.");
    const exitDay = await assertWritable(tx, held.row.kind as HrStaffLetterKind, held.person);
    const early = issueBlock(held.row.kind as HrStaffLetterKind, exitDay);
    if (early !== null) throw wrongState(early);
    assertKind(held.row.kind as HrStaffLetterKind, held.person);
    if (held.row.usesPay && !seesPay(actor)) throw noPay();
    const stored = await openHrStaffLetter(id, tx);
    if (stored === null) throw letterNotFound();
    const parts = freezeHrStaffLetter(stored.letter.body, await hrStaffLetterValues(tx, held.person, factsOf(held.row), stored.pay, actor.id), stored.pay);
    await tx.hrLetter.updateMany({ where: { code: held.row.code, status: "ISSUED" }, data: { status: "REPLACED" } });
    await tx.hrLetter.update({
      where: { id },
      data: { status: "ISSUED", draftKey: null, letterEnc: sealHrStaffLetter(id, { body: stored.letter.body, parts }), issuedAt: new Date(), issuedById: actor.id, updatedById: actor.id, seen: { increment: 1 } },
      select: { id: true }
    });
    await audited(tx, actor, "hr.letter_issued", held.row, held.person);
    return held;
  });
  runInBackground(fileHrLetter(id), "hr-letters");
  if (row.kind === "APPOINTMENT") await tickHrChecklistActions(person.userId === null ? { preJoinerId: person.preJoinerId! } : { userId: person.userId }, ["APPOINTMENT_LETTER"]);
  if (row.kind === "RELIEVING" && person.userId !== null) await tickHrChecklistActions({ userId: person.userId }, ["EXIT_LETTERS"]);
  return after(actor, id);
}

const draftExists = () => wrongState("This letter has a draft already. Open that one.");

/** The next version, as a draft. The issued one counts until that is issued. */
export async function reviseHrLetter(actor: HrHiringActor, id: string, body: unknown): Promise<HrStaffLetterView> {
  await assertMayWrite(actor, id);
  const { seen } = hrStaffLetterSeenSchema.parse(body);
  const next = randomUUID();
  await hrOrgTransaction(
    async (tx) => {
      const { row, person } = await lockLetter(tx, actor, id, seen);
      if (row.status !== "ISSUED") throw wrongState("Only an issued letter can be revised.");
      await assertWritable(tx, row.kind as HrStaffLetterKind, person);
      if (row.usesPay && !seesPay(actor)) throw noPay();
      const stored = await openHrStaffLetter(id, tx);
      if (stored === null) throw letterNotFound();
      const newest = await tx.hrLetter.aggregate({ where: { code: row.code }, _max: { version: true } });
      if (newest._max.version !== row.version) throw draftExists();
      const { code, kind, preJoinerId, userId, personName, skillCategory, contractEndsOn, confirmedOn, usesPay } = row;
      const version = row.version + 1;
      await tx.hrLetter.create({
        data: {
          id: next, code, version, draftKey: code, kind, status: "DRAFT", preJoinerId, userId, personName, letterDate: hrToday(), skillCategory, contractEndsOn, confirmedOn, usesPay,
          letterEnc: sealHrStaffLetter(next, { body: stored.letter.body }), payEnc: sealHrStaffLetterPay(next, stored.pay), createdById: actor.id
        },
        select: { id: true }
      });
      await audited(tx, actor, "hr.letter_revised", { id: next, code, version, kind }, person);
    },
    draftExists
  );
  return after(actor, next);
}

/** Possible while the module is off. An issued letter stays. */
export async function removeHrLetter(actor: HrHiringActor, id: string, body: unknown): Promise<void> {
  await assertMayWrite(actor, id, { whileOff: true });
  const { seen } = hrStaffLetterSeenSchema.parse(body);
  await hrOrgTransaction(async (tx) => {
    const { row, person } = await lockLetter(tx, actor, id, seen);
    if (row.status !== "DRAFT") throw wrongState("An issued letter cannot be deleted.");
    await tx.hrLetter.delete({ where: { id }, select: { id: true } });
    await audited(tx, actor, "hr.letter_deleted", row, person);
  });
}

/**
 * Private reports: sending, reading and working on them (programme phase 7 D13 to D19).
 *
 * WHO. The person who raised it, and its live readers while they are active members. No permission key opens anything. Everyone else
 * gets the 404 of an unknown id. An account whose sign-in somebody else reset gets 403 HR_PRIVATE_LOCKED before any look at the report,
 * so the refusal says nothing about it.
 *
 * NOTHING LEAVES. No audit row, no metadata, no name in an error or a log. Every opening is a row of the report's own log, written
 * first: when that fails, nothing is shown.
 *
 * LOCKS: the committee's row in share mode where people are let in, then the report, then its readers.
 */
import type { Prisma } from "@prisma/client";
import {
  hrPrivateAboutSchema,
  hrPrivateCloseSchema,
  hrPrivateLetInSchema,
  hrPrivatePeopleSchema,
  hrPrivateProgressSchema,
  hrPrivateRaiseSchema,
  hrPrivateReopenSchema,
  hrPrivateReplySchema,
  hrPrivateUnlockSchema,
  hrPrivateVersionSchema,
  type HrCaseFileView,
  type HrOrgPerson,
  type HrPrivateCaseRow,
  type HrPrivateCaseView,
  type HrPrivateEventKind,
  type HrPrivateHome
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { forEachInOrder } from "../../utils/in-order.js";
import { hrKeyRingConfigured } from "../../utils/hr-crypto.js";
import { hrChecklistToday } from "../hr-checklists/run-views.js";
import { HR_PRIVATE_CASE_FILE_ENTITY, readHrDocumentFile } from "../hr-documents/document-store.js";
import { hrOrgPersonOf, hrOrgTransaction, loadHrOrgPeople, type HrOrgActor } from "../hr-organisation/org-shared.js";
import { withHrSupportFiles, type HeldHrSupportFiles, type HrSupportUpload } from "../hr-support/files.js";
import { tellHrHelpUpdate } from "../hr-support/notices.js";
import { activeHrPeople, searchHrPeople } from "../hr-support/people.js";
import { assertHrKeysReady } from "../hr-support/seal.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { getCommittee, getPrivateSettings, isSignInLocked, loadCommittee, shareCommitteeTx } from "./committee.js";
import { everNamed, keptUntil, nextPoshDate, openKinds, poshDates, readersFor, senderNamed, shutOutOf, type CommitteePerson } from "./private-rules.js";
import {
  addEvent,
  addFile,
  addReader,
  createReport,
  endReader,
  lockReport,
  logOpening,
  openReport,
  personIndexes,
  PRIVATE_CASE,
  privateChanged,
  privateForbidden,
  privateLocked,
  privateNotFound,
  privatePersonInvalid,
  privateState,
  readerRowsOf,
  readEvents,
  readFiles,
  readOpenings,
  readReaders,
  readReport,
  readStoredFile,
  writeReport,
  type PrivateBody,
  type PrivateReport,
  type Tx
} from "./records.js";

export const closedKind = () => new AppError(409, "This kind of report cannot be sent here yet. The page says who else you can turn to.", { code: "HR_PRIVATE_CLOSED_KIND" });
const noReader = (outsideHelp: string) =>
  new AppError(409, "Nobody on the committee could read this report, because it is about them. Nothing was stored. Please use the outside contact.", { code: "HR_PRIVATE_NO_READER", details: { outsideHelp } });

const dayOf = (d: Date) => d.toISOString().slice(0, 10);
/** Members who may read their reports at this moment. */
const able = (committee: readonly CommitteePerson[]) => new Set(committee.filter((m) => m.active && !m.locked).map((m) => m.personId));

/* ---------- Access ---------- */

interface Seen {
  report: PrivateReport;
  /** The caller raised it. */
  mine: boolean;
  /** Everyone who can read it now, besides whoever raised it. */
  readers: string[];
}

async function assertUnlocked(db: Tx, personId: string): Promise<void> {
  if (await isSignInLocked(db, personId)) throw privateLocked();
}

/** What the caller is to this report, or the 404 of an unknown one. */
async function seenBy(db: Tx, actorId: string, report: PrivateReport | null): Promise<Seen> {
  if (!report) throw privateNotFound();
  const [rows, committee] = [await readReaders(db, report.id), await loadCommittee(db)];
  const mayRead = able(committee);
  const shutOut = shutOutOf(report);
  const readers = rows.map((r) => r.personId).filter((id) => mayRead.has(id) && !shutOut.includes(id));
  const mine = report.raisedById === actorId;
  if (!mine && !readers.includes(actorId)) throw privateNotFound();
  return { report, mine, readers };
}

type Need = "any" | "reader" | "raiser";
function assertSide(seen: Seen, need: Need): void {
  if (need === "reader" && seen.mine) throw privateForbidden();
  if (need === "raiser" && !seen.mine) throw privateForbidden();
}

/** The report, locked, for someone who may do this. `version`: what they were looking at; the raiser has their own. */
async function lockFor(tx: Tx, actor: HrOrgActor, id: string, need: Need, version?: number): Promise<Seen> {
  await assertUnlocked(tx, actor.id);
  const seen = await seenBy(tx, actor.id, await lockReport(tx, id));
  assertSide(seen, need);
  if (version !== undefined && version !== (seen.mine ? seen.report.statusVersion : seen.report.version)) throw privateChanged();
  return seen;
}

/** Who hears about something the caller did: the other readers, and whoever raised it when they can see it. */
const others = (seen: Seen, actorId: string, raiserSees: boolean) => [...seen.readers, ...(raiserSees ? [seen.report.raisedById] : [])].filter((id) => id !== actorId);

/** Marks news for each side. Whoever acted has seen their own. */
async function markNews(tx: Tx, seen: Seen, actorId: string, raiserSees: boolean, now: Date): Promise<Prisma.HrPrivateCaseUpdateInput> {
  if (!seen.mine) await markSeen(tx, seen, actorId, now);
  return { readerNewsAt: now, ...(raiserSees && !seen.mine ? { raiserNewsAt: now } : {}), ...(seen.mine ? { raiserSeenAt: now } : {}) };
}

async function markSeen(db: Tx, seen: Pick<Seen, "mine" | "report">, actorId: string, now: Date): Promise<void> {
  if (seen.mine) await writeReport(db, seen.report.id, { raiserSeenAt: now });
  else await db.hrPrivateCaseReader.updateMany({ where: { caseId: seen.report.id, personIdx: { in: personIndexes(actorId) }, endedAt: null }, data: { seenAt: now } });
}

/* ---------- Views ---------- */

/** What the person who raised it is shown of the timeline. */
const RAISER_KINDS: ReadonlySet<HrPrivateEventKind> = new Set(["RAISED", "MESSAGE", "CLOSED", "REOPENED"]);

const fileView = ({ id, name, sizeBytes, mime }: HrCaseFileView): HrCaseFileView => ({ id, name, sizeBytes, mime });
const datesOf = (report: PrivateReport) => poshDates(report.body.dates, hrChecklistToday(report.createdAt), hrChecklistToday());

function rowOf(report: PrivateReport, mine: boolean, seenAt: Date | null): HrPrivateCaseRow {
  const news = mine ? report.raiserNewsAt : report.readerNewsAt;
  const changedAt = news ?? report.createdAt;
  return {
    id: report.id,
    code: report.code,
    kind: report.body.kind,
    status: report.status,
    createdAt: report.createdAt.toISOString(),
    // For the person who raised it: the last thing they can see. That the committee works on it is not theirs to know.
    updatedAt: changedAt.toISOString(),
    unread: news !== null && (seenAt === null || seenAt < news),
    nextDate: mine || report.status === "CLOSED" ? null : nextPoshDate(datesOf(report))
  };
}

const canOf = ({ report, mine, readers }: Seen, mayLetIn: number): HrPrivateCaseView["can"] => {
  const open = report.status !== "CLOSED";
  const desk = !mine;
  return {
    reply: open,
    note: desk && open,
    start: desk && report.status === "RECEIVED",
    about: desk && open,
    progress: desk && open && report.body.dates !== null,
    close: desk && open,
    reopen: !open,
    letIn: desk && open && mayLetIn > 0,
    resend: mine && open && readers.length === 0
  };
};

/** Members who may be let in: they handle this kind, were never named in it, did not raise it, and cannot read it yet. */
function lettable(committee: readonly CommitteePerson[], { report, readers }: Seen): CommitteePerson[] {
  return readersFor(committee, report.body.kind, shutOutOf(report)).filter((m) => !m.locked && !readers.includes(m.personId));
}

async function viewOf(seen: Seen): Promise<HrPrivateCaseView> {
  const { report, mine, readers } = seen;
  const { body } = report;
  const [events, files, openings, committee] = await Promise.all([readEvents(prisma, report.id), readFiles(prisma, report.id), mine ? [] : readOpenings(prisma, report.id), mine ? [] : loadCommittee(prisma)]);
  const mayLetIn = mine ? [] : lettable(committee, seen);
  const people = await loadHrOrgPeople(prisma, [report.raisedById, ...readers, ...(mine ? [] : body.aboutIds), ...events.map((e) => e.by), ...openings.map((o) => o.by)]);
  const personOf = (id: string | null) => hrOrgPersonOf(people, id);
  const present = (ids: readonly string[]) => ids.map((id) => personOf(id)).filter((p): p is HrOrgPerson => p !== null);
  const members = mayLetIn.length > 0 ? (await getCommittee()).members.filter((m) => mayLetIn.some((l) => l.memberId === m.id)) : [];
  return {
    ...rowOf(report, mine, new Date()),
    unread: false,
    version: mine ? report.statusVersion : report.version,
    mine,
    raisedBy: personOf(report.raisedById),
    details: body.details,
    happenedOn: body.happenedOn,
    files: files.filter((f) => f.eventId === null).map(fileView),
    about: mine ? null : { people: present(body.aboutIds).map((p) => ({ ...p, givenBySender: senderNamed(body).includes(p.id) })), text: body.aboutText },
    readers: present(readers),
    timeline: events
      .filter((e) => !mine || RAISER_KINDS.has(e.kind))
      .map((e) => ({ id: e.id, kind: e.kind, at: e.at.toISOString(), by: personOf(e.by), text: e.text, files: files.filter((f) => f.eventId === e.id && !(mine && f.internal)).map(fileView) })),
    dates: mine || body.dates === null ? null : { inquiryEndedOn: body.dates.inquiryEndedOn, items: datesOf(report) },
    accessLog: mine ? null : openings.map((o) => ({ at: o.at.toISOString(), by: personOf(o.by), what: o.what })),
    outcome: mine ? null : body.outcome,
    closedAt: report.closedAt?.toISOString() ?? null,
    // On an open one it is the worker's own mark that nobody can open it (maintenance.ts).
    keepUntil: report.status === "CLOSED" && report.keepUntil ? dayOf(report.keepUntil) : null,
    mayLetIn: members,
    can: canOf(seen, mayLetIn.length)
  };
}

/** One report, for the caller. The opening is on record before anything is read for them. */
export async function getPrivateReport(actor: HrOrgActor, id: string): Promise<HrPrivateCaseView> {
  await assertUnlocked(prisma, actor.id);
  const seen = await seenBy(prisma, actor.id, await readReport(prisma, id));
  await logOpening(prisma, seen.report.id, { by: actor.id, what: "OPENED" });
  const view = await viewOf(seen);
  await markSeen(prisma, seen, actor.id, new Date());
  return view;
}

/** What the caller may still see after acting: a reader who named themselves is out, with the same 404 as anyone. */
const after = (actor: HrOrgActor, id: string) => getPrivateReport(actor, id);

const MINE_SHOWN = 200;
const newestFirst = (a: HrPrivateCaseRow, b: HrPrivateCaseRow) => b.updatedAt.localeCompare(a.updatedAt);

async function mineOf(personId: string): Promise<HrPrivateCaseRow[]> {
  const rows = await prisma.hrPrivateCase.findMany({ where: { raisedByIdx: { in: personIndexes(personId) }, erasedAt: null }, orderBy: { createdAt: "desc" }, take: MINE_SHOWN, select: PRIVATE_CASE });
  return rows.map(openReport).map((r) => rowOf(r, true, r.raiserSeenAt)).sort(newestFirst);
}

async function deskOf(personId: string): Promise<HrPrivateCaseRow[] | null> {
  // Somebody who is no longer an active member reads nothing, whatever their rows say.
  if (!able(await loadCommittee(prisma)).has(personId)) return null;
  const reading = await readerRowsOf(prisma, personId);
  const rows = await prisma.hrPrivateCase.findMany({ where: { id: { in: reading.map((r) => r.caseId) }, erasedAt: null }, select: PRIVATE_CASE });
  return rows.map(openReport).filter((r) => !shutOutOf(r).includes(personId)).map((r) => rowOf(r, false, reading.find((x) => x.caseId === r.id)?.seenAt ?? null)).sort(newestFirst);
}

/** The private part of HR help. A locked account is told so, the same way whether it has reports or not. */
export async function getPrivateHome(actor: HrOrgActor): Promise<HrPrivateHome> {
  const [locked, committee, { outsideHelp }] = await Promise.all([isSignInLocked(prisma, actor.id), getCommittee(), getPrivateSettings()]);
  const ready = hrKeyRingConfigured();
  const shown = !locked && ready;
  const [mine, desk] = shown ? await Promise.all([mineOf(actor.id), deskOf(actor.id)]) : [locked ? null : [], null];
  return { locked, mine, desk, ...committee, open: ready ? committee.open : [], outsideHelp };
}

/* ---------- Files ---------- */

export async function openPrivateFile(actor: HrOrgActor, id: string, fileId: string): Promise<{ bytes: Buffer; mime: string; name: string }> {
  await assertUnlocked(prisma, actor.id);
  const seen = await seenBy(prisma, actor.id, await readReport(prisma, id));
  const file = await readStoredFile(prisma, seen.report.id, fileId);
  if (!file || (seen.mine && file.internal)) throw privateNotFound();
  await logOpening(prisma, seen.report.id, { by: actor.id, what: "FILE_OPENED" });
  const bytes = await readHrDocumentFile({ id: file.id, storageKey: file.storageKey, dataKeyEnc: file.dataKeyEnc, sha256: file.sha256 }, HR_PRIVATE_CASE_FILE_ENTITY);
  return { bytes, mime: file.mime, name: file.name };
}

async function attach(tx: Tx, caseId: string, held: HeldHrSupportFiles, eventId: string | null, internal: boolean): Promise<void> {
  await held.attachTx(tx);
  await forEachInOrder(held.files, (f) => addFile(tx, caseId, f, { name: f.name, mime: f.mime, sha256: f.sha256, eventId, internal }));
}

/* ---------- Sending ---------- */

/** Everyone it names is in the company, once each, and is not the person who raises it. */
async function assertAbout(db: Tx, aboutIds: readonly string[], raisedById: string): Promise<void> {
  if (aboutIds.includes(raisedById)) throw privatePersonInvalid("The person who raises a report cannot be the person it is about.");
  const known = await db.user.findMany({ where: { id: { in: [...aboutIds] }, isAgent: false }, select: { id: true } });
  if (!aboutIds.every((id) => known.some((k) => k.id === id))) throw privatePersonInvalid();
}

/** `alongside`: work of another part of the app that must be stored together with the report or not at all. It answers who may never read the report (`keptOut`). */
async function raise(actor: HrOrgActor, body: unknown, uploads: readonly HrSupportUpload[], alongside: (tx: Tx) => Promise<string[]> = async () => []): Promise<string> {
  const input = hrPrivateRaiseSchema.parse(body);
  await assertHrmsModuleEnabled("helpdesk");
  assertHrKeysReady();
  await assertAbout(prisma, input.aboutIds, actor.id);
  // Asked before the files are stored; asked again below, with the committee held still.
  if (!openKinds(await loadCommittee(prisma)).includes(input.kind)) throw closedKind();
  const { id, readers } = await withHrSupportFiles(uploads, HR_PRIVATE_CASE_FILE_ENTITY, (held) =>
    hrOrgTransaction(async (tx) => {
      const committee = await shareCommitteeTx(tx);
      if (!openKinds(committee).includes(input.kind)) throw closedKind();
      const settings = await getPrivateSettings(tx);
      const keptOut = await alongside(tx);
      const readers = readersFor(committee, input.kind, [...input.aboutIds, actor.id, ...keptOut]);
      if (readers.every((r) => r.locked)) throw noReader(settings.outsideHelp);
      const now = new Date();
      const { kind, details, happenedOn, aboutIds, aboutText } = input;
      const dates: PrivateBody["dates"] = kind === "POSH" ? { days: settings.poshDays, remindBeforeDays: settings.remindBeforeDays, inquiryEndedOn: null, done: [], reminded: [] } : null;
      const id = await createReport(tx, actor.id, { kind, details, happenedOn, aboutIds, aboutText, namedEver: aboutIds, namedBySender: aboutIds, outcome: null, dates, toldNobodyReads: false, ...(keptOut.length > 0 ? { keptOut } : {}) }, now);
      await addEvent(tx, id, { kind: "RAISED", by: actor.id, text: null }, now);
      await forEachInOrder(readers, (r) => addReader(tx, id, r.personId, now));
      await attach(tx, id, held, null, false);
      return { id, readers: readers.map((r) => r.personId) };
    })
  );
  tellHrHelpUpdate(readers);
  return id;
}

export async function raisePrivateReport(actor: HrOrgActor, body: unknown, uploads: readonly HrSupportUpload[]): Promise<HrPrivateCaseView> {
  const id = await raise(actor, body, uploads);
  // Sending works on a locked account too: it gets back what it has just sent, and nothing else is opened by that.
  const seen = await seenBy(prisma, actor.id, await readReport(prisma, id));
  return viewOf(seen);
}

/** For the server itself, never for a request: a report that is stored in one transaction with `alongside`. LOCKS: the committee's row, then those of `alongside`,
 *  then the new report. */
export async function raisePrivateReportWith(actor: HrOrgActor, body: unknown, alongside: (tx: Tx) => Promise<string[]>): Promise<void> {
  await raise(actor, body, [], alongside);
}

export async function searchPrivatePeople(actor: HrOrgActor, body: unknown): Promise<{ items: HrOrgPerson[] }> {
  const { q } = hrPrivatePeopleSchema.parse(body);
  return { items: await searchHrPeople(q, 10, actor.id) };
}

/* ---------- Working on it ---------- */

const closedAlready = () => privateState("This report is closed. Reopen it first.");

export async function replyPrivateReport(actor: HrOrgActor, id: string, body: unknown, uploads: readonly HrSupportUpload[]): Promise<HrPrivateCaseView> {
  const { text, internal } = hrPrivateReplySchema.parse(body);
  assertHrKeysReady();
  await assertUnlocked(prisma, actor.id);
  // Before any file is stored for somebody who may not write here.
  const before = await seenBy(prisma, actor.id, await readReport(prisma, id));
  if (before.mine && internal) throw privateForbidden();
  const told = await withHrSupportFiles(uploads, HR_PRIVATE_CASE_FILE_ENTITY, (held) =>
    hrOrgTransaction(async (tx) => {
      const seen = await lockFor(tx, actor, id, "any");
      if (seen.report.status === "CLOSED") throw closedAlready();
      const now = new Date();
      const eventId = await addEvent(tx, id, { kind: internal ? "NOTE" : "MESSAGE", by: actor.id, text }, now);
      await attach(tx, id, held, eventId, internal);
      await writeReport(tx, id, await markNews(tx, seen, actor.id, !internal, now));
      return others(seen, actor.id, !internal);
    })
  );
  tellHrHelpUpdate(told);
  return after(actor, id);
}

/** One change of a report by the committee: locked, checked against the version, put on its timeline, and told to who may know. */
async function change(actor: HrOrgActor, id: string, need: Need, version: number, work: (tx: Tx, seen: Seen, now: Date) => Promise<{ data: Prisma.HrPrivateCaseUpdateInput; body?: PrivateBody; raiserSees: boolean; alsoTell?: string[] }>, before?: (tx: Tx) => Promise<unknown>): Promise<void> {
  const told = await hrOrgTransaction(async (tx) => {
    await before?.(tx);
    const seen = await lockFor(tx, actor, id, need, version);
    const now = new Date();
    const { data, body, raiserSees, alsoTell = [] } = await work(tx, seen, now);
    const news = await markNews(tx, seen, actor.id, raiserSees, now);
    await writeReport(tx, id, { ...news, ...data, version: { increment: 1 } }, body);
    return [...others(seen, actor.id, raiserSees), ...alsoTell];
  });
  tellHrHelpUpdate(told);
}

const STATUS_MOVED = { statusVersion: { increment: 1 } } as const;

export async function startPrivateReport(actor: HrOrgActor, id: string, body: unknown): Promise<HrPrivateCaseView> {
  const { version } = hrPrivateVersionSchema.parse(body);
  await change(actor, id, "reader", version, async (tx, { report }, now) => {
    if (report.status !== "RECEIVED") throw privateState("Somebody has started on this report already.");
    await addEvent(tx, id, { kind: "STARTED", by: actor.id, text: null }, now);
    // They see the status, so it is news to them.
    return { data: { status: "IN_PROGRESS", ...STATUS_MOVED }, raiserSees: true };
  });
  return after(actor, id);
}

/**
 * Whoever is named loses access in this transaction, and is told nothing. A name the sender gave stays on the list. A name a reader
 * added can come off it, but that person stays shut out: else one reader could take a member's name off and let them in.
 */
export async function setPrivateAbout(actor: HrOrgActor, id: string, body: unknown): Promise<HrPrivateCaseView> {
  const { version, aboutIds, aboutText } = hrPrivateAboutSchema.parse(body);
  await hrOrgTransaction(async (tx) => {
    const seen = await lockFor(tx, actor, id, "reader", version);
    if (seen.report.status === "CLOSED") throw closedAlready();
    const bySender = senderNamed(seen.report.body);
    if (!bySender.every((p) => aboutIds.includes(p))) throw privateState("The person who sent this report gave these names. You can add names, but you cannot remove theirs.");
    await assertAbout(tx, aboutIds, seen.report.raisedById);
    const named = everNamed({ aboutIds, namedEver: everNamed(seen.report.body) });
    const now = new Date();
    await forEachInOrder(named, async (personId) => {
      await endReader(tx, personId, now, id);
    });
    await addEvent(tx, id, { kind: "ABOUT_CHANGED", by: actor.id, text: null }, now);
    const news = await markNews(tx, seen, actor.id, false, now);
    await writeReport(tx, id, { ...news, version: { increment: 1 } }, { ...seen.report.body, aboutIds, aboutText, namedEver: named, namedBySender: bySender });
    return others(seen, actor.id, false).filter((p) => !named.includes(p));
  }).then((told) => tellHrHelpUpdate(told));
  await tellWhoRaisedUnread(id);
  return after(actor, id);
}

export async function setPrivateProgress(actor: HrOrgActor, id: string, body: unknown): Promise<HrPrivateCaseView> {
  const { version, inquiryEndedOn, done } = hrPrivateProgressSchema.parse(body);
  await change(actor, id, "reader", version, async (tx, { report }, now) => {
    const { dates } = report.body;
    if (report.status === "CLOSED") throw closedAlready();
    if (dates === null) throw privateState("This kind of report has no dates.");
    if (inquiryEndedOn !== null && (inquiryEndedOn < hrChecklistToday(report.createdAt) || inquiryEndedOn > hrChecklistToday())) throw privateState("The inquiry ends between the day the report was received and today.");
    await addEvent(tx, id, { kind: "PROGRESS", by: actor.id, text: null }, now);
    return { data: {}, body: { ...report.body, dates: { ...dates, inquiryEndedOn, done } }, raiserSees: false };
  });
  return after(actor, id);
}

export async function closePrivateReport(actor: HrOrgActor, id: string, body: unknown): Promise<HrPrivateCaseView> {
  const { version, outcome, message } = hrPrivateCloseSchema.parse(body);
  await change(actor, id, "reader", version, async (tx, { report }, now) => {
    if (report.status === "CLOSED") throw closedAlready();
    const { keepYears } = await getPrivateSettings(tx);
    await addEvent(tx, id, { kind: "CLOSED", by: actor.id, text: message }, now);
    return { data: { status: "CLOSED", closedAt: now, keepUntil: keptUntil(hrChecklistToday(now), keepYears), ...STATUS_MOVED }, body: { ...report.body, outcome }, raiserSees: true };
  });
  return after(actor, id);
}

export async function reopenPrivateReport(actor: HrOrgActor, id: string, body: unknown): Promise<HrPrivateCaseView> {
  const { version, text } = hrPrivateReopenSchema.parse(body);
  await change(actor, id, "any", version, async (tx, { report }, now) => {
    if (report.status !== "CLOSED") throw privateState("This report is open already.");
    await addEvent(tx, id, { kind: "REOPENED", by: actor.id, text }, now);
    return { data: { status: "IN_PROGRESS", closedAt: null, keepUntil: null, ...STATUS_MOVED }, body: { ...report.body, outcome: null }, raiserSees: true };
  });
  await tellWhoRaisedUnread(id);
  return after(actor, id);
}

/** A reader lets a newer member in. Whoever raised it and the other readers are told. */
export async function letIntoPrivateReport(actor: HrOrgActor, id: string, body: unknown): Promise<HrPrivateCaseView> {
  const { version, memberId } = hrPrivateLetInSchema.parse(body);
  let committee: CommitteePerson[] = [];
  await change(
    actor,
    id,
    "reader",
    version,
    async (tx, seen, now) => {
      if (seen.report.status === "CLOSED") throw closedAlready();
      const member = lettable(committee, seen).find((m) => m.memberId === memberId);
      // The same words for every reason, so they name none.
      if (!member) throw privatePersonInvalid("This member cannot be let in.");
      await addReader(tx, id, member.personId, now);
      await addEvent(tx, id, { kind: "LET_IN", by: actor.id, text: null }, now);
      return { data: {}, raiserSees: true, alsoTell: [member.personId] };
    },
    async (tx) => {
      committee = await shareCommitteeTx(tx);
    }
  );
  return after(actor, id);
}

/** Nobody on the committee can read it any more: whoever raised it hands it to the present members. */
export async function resendPrivateReport(actor: HrOrgActor, id: string, body: unknown): Promise<HrPrivateCaseView> {
  const { version } = hrPrivateVersionSchema.parse(body);
  let committee: CommitteePerson[] = [];
  await change(
    actor,
    id,
    "raiser",
    version,
    async (tx, { report, readers }, now) => {
      if (report.status === "CLOSED") throw closedAlready();
      if (readers.length > 0) throw privateState("The committee can read this report already.");
      const next = readersFor(committee, report.body.kind, shutOutOf(report)).filter((m) => !m.locked);
      if (next.length === 0) throw noReader((await getPrivateSettings(tx)).outsideHelp);
      await forEachInOrder(next, (m) => addReader(tx, id, m.personId, now));
      return { data: { ...STATUS_MOVED }, body: { ...report.body, toldNobodyReads: false }, raiserSees: true, alsoTell: next.map((m) => m.personId) };
    },
    async (tx) => {
      committee = await shareCommitteeTx(tx);
    }
  );
  return after(actor, id);
}

/* ---------- The person who raised it, when nobody reads it ---------- */

/** Tells them once, with the same words as any other update. true: they were told now. */
export async function tellWhoRaisedUnread(id: string): Promise<boolean> {
  const raisedById = await hrOrgTransaction(async (tx) => {
    const report = await lockReport(tx, id);
    if (report.status === "CLOSED" || report.body.toldNobodyReads) return null;
    const mayRead = able(await loadCommittee(tx));
    if ((await readReaders(tx, id)).some((r) => mayRead.has(r.personId))) return null;
    await writeReport(tx, id, { raiserNewsAt: new Date() }, { ...report.body, toldNobodyReads: true });
    return report.raisedById;
  });
  if (raisedById !== null) tellHrHelpUpdate([raisedById]);
  return raisedById !== null;
}

/* ---------- Unlocking a sign-in (D18) ---------- */

const mayNotUnlock = () => new AppError(403, "Forbidden");

/** Another member confirms that they spoke to the person. The answer is the same whether the account was locked or not. */
export async function unlockPrivatePages(actor: HrOrgActor, body: unknown): Promise<void> {
  const { personId } = hrPrivateUnlockSchema.parse(body);
  const told = await hrOrgTransaction(async (tx) => {
    const committee = await shareCommitteeTx(tx);
    const mayRead = able(committee);
    if (!mayRead.has(actor.id)) throw mayNotUnlock();
    if (personId === actor.id) throw privatePersonInvalid("Another member has to do this for you.");
    if (!(await activeHrPeople(tx, [personId])).has(personId)) throw privatePersonInvalid();
    const { count } = await tx.user.updateMany({ where: { id: personId, signInResetByOtherAt: { not: null } }, data: { signInResetByOtherAt: null } });
    // The other members hear of it too, so no single one unlocks an account unseen.
    return count > 0 ? [personId, ...mayRead] : [];
  });
  tellHrHelpUpdate(told.filter((id) => id !== actor.id));
}

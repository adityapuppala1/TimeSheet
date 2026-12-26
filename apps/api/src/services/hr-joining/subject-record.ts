/**
 * What the anonymiser and Download my data do with somebody's joining records and staff letters (programme phase 5 D33). A joiner's rows
 * go with the joiner, or with the employee they became. The PDF of a letter is a document of theirs and follows its type's own period.
 */
import type { Prisma } from "@prisma/client";
import {
  HR_BACKGROUND_STATUS_LABELS,
  HR_JOINER_FIELD_LABELS,
  HR_JOINER_SEALED_FIELDS,
  HR_STAFF_LETTER_KIND_LABELS,
  HR_STAFF_LETTER_STATUS_LABELS,
  type HrBackgroundStatus,
  type HrExportEdition,
  type HrStaffLetterKind,
  type HrStaffLetterStatus
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import type { HrViewer } from "../hr-approval-requests/views.js";
import { loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import type { HrJoinerEmailKey } from "../mail-templates.js";
import { seesHrBackgroundCheck } from "./background.js";
import { hrPersonMailWhere } from "./person-mail.js";
import { openHrCannotJoin, openHrCheckNote, openHrJoinerData, openHrQuestion } from "./secrets.js";
import { hrDetailsViewOf } from "./steps.js";

type Tx = Prisma.TransactionClient;
export interface HrJoiningSubjectIds {
  userId: string | null;
  preJoinerIds: readonly string[];
}

const among = (ids: readonly string[]) => ({ in: [...ids] });
const theirs = ({ userId, preJoinerIds }: HrJoiningSubjectIds) => ({ OR: [{ preJoinerId: among(preJoinerIds) }, ...(userId === null ? [] : [{ userId }])] });

/** Every email to a joiner, or to somebody who left with equipment. */
export const HR_JOINER_EMAIL_KEYS: readonly HrJoinerEmailKey[] = ["hr.joiner_link", "hr.joiner_reminder", "hr.joiner_again", "hr.joiner_answer", "hr.joiner_bank_changed", "hr.asset_return"];
/** The mail log keeps no trace of what went to a private address: the present one, and by the person's id every earlier one. */
export async function forgetHrJoinerEmailsTx(tx: Tx, personIds: readonly string[], addresses: readonly (string | null | undefined)[]): Promise<void> {
  const to = addresses.filter((a): a is string => typeof a === "string" && a !== "");
  if (personIds.length + to.length === 0) return;
  await tx.emailLog.deleteMany({ where: { template: among(HR_JOINER_EMAIL_KEYS), OR: [{ to: among(to) }, ...hrPersonMailWhere(personIds)] } });
}

/* ---------- Erasing ---------- */

/** "joiner:<pre-joiner>", "plan:", "check:" and "letter:" with their own ids. */
export async function joiningEraseItems(db: Tx, subject: HrJoiningSubjectIds): Promise<string[]> {
  const ofJoiner = { where: { preJoinerId: among(subject.preJoinerIds) }, select: { preJoinerId: true } } as const;
  const [portals, links, details, reads, questions, plans, checks, letters] = await Promise.all([
    db.hrJoinerPortal.findMany(ofJoiner),
    db.hrJoinerLink.findMany(ofJoiner),
    db.hrJoinerDetails.findMany(ofJoiner),
    db.hrJoinerPolicyRead.findMany(ofJoiner),
    db.hrJoinerQuestion.findMany(ofJoiner),
    db.hrJoiningPlan.findMany({ where: theirs(subject), select: { id: true } }),
    db.hrBackgroundCheck.findMany({ where: theirs(subject), select: { id: true } }),
    db.hrLetter.findMany({ where: { ...theirs(subject), erasedAt: null }, select: { id: true } })
  ]);
  const joiners = new Set([...portals, ...links, ...details, ...reads, ...questions].map((r) => r.preJoinerId));
  return [...[...joiners].map((id) => `joiner:${id}`), ...plans.map((p) => `plan:${p.id}`), ...checks.map((c) => `check:${c.id}`), ...letters.map((l) => `letter:${l.id}`)];
}

/** Everything goes but the shell of an issued letter: its number, kind and days. */
export async function eraseJoiningTx(tx: Tx, rowIds: readonly string[], erasedText: string, now: Date): Promise<void> {
  const idsOf = (kind: string) => among(rowIds.filter((r) => r.startsWith(`${kind}:`)).map((r) => r.slice(kind.length + 1)));
  const joiners = { where: { preJoinerId: idsOf("joiner") } };
  await tx.hrJoinerLink.deleteMany(joiners);
  await tx.hrJoinerPortal.deleteMany(joiners);
  await tx.hrJoinerDetails.deleteMany(joiners);
  await tx.hrJoinerPolicyRead.deleteMany(joiners);
  await tx.hrJoinerQuestion.deleteMany(joiners);
  await tx.hrJoiningPlan.deleteMany({ where: { id: idsOf("plan") } });
  await tx.hrBackgroundCheck.deleteMany({ where: { id: idsOf("check") } });
  await tx.hrLetter.deleteMany({ where: { id: idsOf("letter"), status: "DRAFT" } });
  await tx.hrLetter.updateMany({ where: { id: idsOf("letter") }, data: { personName: erasedText, letterEnc: null, payEnc: null, erasedAt: now, seen: { increment: 1 } } });
}

/* ---------- Exporting ---------- */

export const JOINING_EXPORT_KEYS = {
  joiningDetails: ["field", "value"],
  joiningQuestions: ["askedOn", "question", "answeredOn", "answer"],
  joiningPlan: ["kind", "day", "title", "withPerson", "doneOn"],
  letters: ["code", "version", "kind", "status", "letterDate", "issuedOn"]
} as const;
export const BACKGROUND_EXPORT_KEYS = ["status", "provider", "agreedOn", "note", "updatedOn"] as const;
type Key = keyof typeof JOINING_EXPORT_KEYS;
type Row = Record<string, string | number | null>;
export type JoiningExport = Record<Key | "backgroundCheck", { rows: Row[]; note: string | null }>;

/** In every copy of the person, word for word, so that it says nothing about them. */
export const HR_EXPORT_BACKGROUND_NOTE = "Background checks are never included in this file. Ask HR if you want to know whether one was made, and what it says.";
export const HR_EXPORT_BACKGROUND_HR_NOTE = "Background checks are not listed: that needs restricted-documents access.";

const day = (at: Date | null) => at?.toISOString().slice(0, 10) ?? null;
/** Addresses and contacts as one line. */
function lineOf(value: unknown): string {
  if (Array.isArray(value)) return value.map(lineOf).filter((t) => t !== "").join("; ");
  if (value !== null && typeof value === "object") return Object.values(value).map(lineOf).filter((t) => t !== "").join(", ");
  return value === null || value === undefined ? "" : String(value);
}

/** Every sealed field as its mask, in both editions. */
async function detailRows(preJoinerIds: readonly string[]): Promise<Row[]> {
  const rows = await prisma.hrJoinerDetails.findMany({ where: { preJoinerId: among(preJoinerIds) }, select: { preJoinerId: true, dataEnc: true } });
  const portals = await prisma.hrJoinerPortal.findMany({ where: { preJoinerId: among(preJoinerIds), cannotJoinEnc: { not: null } }, select: { preJoinerId: true, cannotJoinEnc: true } });
  return [
    ...rows.flatMap((row) => {
      const { open, masked } = hrDetailsViewOf(openHrJoinerData(row));
      const all: Record<string, unknown> = { ...open, ...Object.fromEntries(HR_JOINER_SEALED_FIELDS.map((f) => [f, masked[f]])) };
      return Object.entries(all).flatMap(([field, value]) => {
        const text = lineOf(value);
        return text === "" ? [] : [{ field: HR_JOINER_FIELD_LABELS[field as keyof typeof HR_JOINER_FIELD_LABELS], value: text }];
      });
    }),
    ...portals.map((p) => ({ field: "Why they cannot join", value: openHrCannotJoin(p.preJoinerId, p.cannotJoinEnc!) }))
  ];
}

async function questionRows(preJoinerIds: readonly string[]): Promise<Row[]> {
  const rows = await prisma.hrJoinerQuestion.findMany({ where: { preJoinerId: among(preJoinerIds) }, orderBy: { askedAt: "asc" }, select: { id: true, askedAt: true, textEnc: true, answeredAt: true, answerEnc: true } });
  return rows.map((q) => ({ askedOn: day(q.askedAt), question: openHrQuestion(q.id, "text", q.textEnc), answeredOn: day(q.answeredAt), answer: q.answerEnc === null ? null : openHrQuestion(q.id, "answer", q.answerEnc) }));
}

/** Colleagues are named in HR's copy only (phase 6 D12). */
async function planRows(subject: HrJoiningSubjectIds, edition: HrExportEdition): Promise<Row[]> {
  const plan = await prisma.hrJoiningPlan.findFirst({ where: theirs(subject) });
  if (!plan) return [];
  const week = plan.firstWeek as unknown as Array<{ day: number; title: string; withPersonId: string | null }>;
  const goals = plan.goals as unknown as Array<{ dueDay: number; title: string; doneAt: string | null }>;
  const people = edition === "hr" ? await loadHrOrgPeople(prisma, [plan.buddyId, ...week.map((w) => w.withPersonId)]) : new Map<string, { name: string }>();
  const nameOf = (id: string | null) => (id === null ? null : (people.get(id)?.name ?? null));
  return [
    ...(plan.buddyId === null || edition === "self" ? [] : [{ kind: "Buddy", day: null, title: null, withPerson: nameOf(plan.buddyId), doneOn: null }]),
    ...week.map((w) => ({ kind: "First week", day: w.day, title: w.title, withPerson: nameOf(w.withPersonId), doneOn: null })),
    ...goals.map((g) => ({ kind: "Goal", day: g.dueDay, title: g.title, withPerson: null, doneOn: g.doneAt?.slice(0, 10) ?? null }))
  ];
}

/** Without pay. The person's copy leaves drafts out, as their page does. */
async function letterRows(subject: HrJoiningSubjectIds, edition: HrExportEdition): Promise<Row[]> {
  const rows = await prisma.hrLetter.findMany({ where: { ...theirs(subject), erasedAt: null, ...(edition === "self" ? { status: { not: "DRAFT" } } : {}) }, orderBy: [{ createdAt: "asc" }, { version: "asc" }] });
  return rows.map((l) => ({
    code: l.code,
    version: l.version,
    kind: HR_STAFF_LETTER_KIND_LABELS[l.kind as HrStaffLetterKind],
    status: HR_STAFF_LETTER_STATUS_LABELS[l.status as HrStaffLetterStatus],
    letterDate: day(l.letterDate),
    issuedOn: day(l.issuedAt)
  }));
}

async function checkRows(subject: HrJoiningSubjectIds): Promise<Row[]> {
  const rows = await prisma.hrBackgroundCheck.findMany({ where: theirs(subject), select: { id: true, status: true, provider: true, agreedAt: true, noteEnc: true, updatedAt: true } });
  return rows.map((c) => ({ status: HR_BACKGROUND_STATUS_LABELS[c.status as HrBackgroundStatus], provider: c.provider, agreedOn: day(c.agreedAt), note: c.noteEnc === null ? null : openHrCheckNote(c.id, c.noteEnc), updatedOn: day(c.updatedAt) }));
}

export async function joiningForExport(edition: HrExportEdition, reader: HrViewer, subject: HrJoiningSubjectIds): Promise<JoiningExport> {
  const [details, questions, plan, letters] = await Promise.all([detailRows(subject.preJoinerIds), questionRows(subject.preJoinerIds), planRows(subject, edition), letterRows(subject, edition)]);
  const plain = (rows: Row[]) => ({ rows, note: null });
  let backgroundCheck: JoiningExport["backgroundCheck"] = { rows: [], note: edition === "self" ? HR_EXPORT_BACKGROUND_NOTE : HR_EXPORT_BACKGROUND_HR_NOTE };
  if (edition === "hr" && seesHrBackgroundCheck(reader)) backgroundCheck = plain(await checkRows(subject));
  return { joiningDetails: plain(details), joiningQuestions: plain(questions), joiningPlan: plain(plan), letters: plain(letters), backgroundCheck };
}

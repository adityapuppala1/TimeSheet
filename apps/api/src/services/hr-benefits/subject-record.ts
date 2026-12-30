/** Download my data and the anonymiser, for benefits. All of it goes with the person; a closed insurer file keeps an empty line. */
import type { Prisma } from "@prisma/client";
import { HR_BENEFIT_CHANGE_LABELS, HR_BENEFIT_EVENT_LABELS, HR_BENEFIT_KIND_LABELS, HR_BENEFIT_LEVEL_LABELS, HR_BENEFIT_NOMINEE_RELATION_LABELS, HR_BENEFIT_RELATION_LABELS, HR_BENEFIT_STATUS_LABELS, type HrBenefitLineChange, type HrBenefitNomineeInput } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";
import { hrKeyRingConfigured } from "../../utils/hr-crypto.js";
import { openDetails, openMember, runsBenefits, type HrBenefitActor } from "./core.js";
import { shredBenefitFilesTx } from "./files.js";
import { choiceDetails } from "./views.js";

type Tx = Prisma.TransactionClient;

export const BENEFIT_EXPORT_KEYS = {
  benefits: ["plan", "kind", "choice", "status", "level", "sentOn", "coverFrom", "coverTo", "covered", "nominees", "youPayPerMonth", "companyPaysPerMonth", "allowancePerMonth", "currency", "memberNumber", "card"],
  benefitFamily: ["what", "name", "relation", "date"],
  benefitInsurer: ["month", "change", "person", "relation", "birthDate", "level", "coverFrom", "coverTo"]
} as const;
type Section = keyof typeof BENEFIT_EXPORT_KEYS;
export interface BenefitExport {
  sections: Record<Section, Array<Record<string, string | null>>>;
  note: string | null;
  /** The company does not use benefits, and there is nothing: the file does not name them. */
  absent: boolean;
}
const NO_ACCESS = "Benefits are not listed: that needs access to benefits.";

const nomineeText = (n: HrBenefitNomineeInput): string => {
  const guardian = n.guardian === "" ? "" : `, guardian ${n.guardian}`;
  return `${n.name} (${HR_BENEFIT_NOMINEE_RELATION_LABELS[n.relation]}, born ${n.bornOn}) ${n.share}%${guardian}`;
};
async function choicesFor(userId: string): Promise<BenefitExport["sections"]["benefits"]> {
  const rows = await prisma.hrBenefitEnrolment.findMany({ where: { userId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  if (rows.length === 0) return [];
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { lastWorkingDate: true } });
  return (await choiceDetails(rows, user?.lastWorkingDate ?? null)).map((c) => ({
    plan: c.plan,
    kind: c.kind === null ? null : HR_BENEFIT_KIND_LABELS[c.kind],
    choice: c.choice === "ENROL" ? "Chosen" : "Declined",
    status: HR_BENEFIT_STATUS_LABELS[c.status],
    level: c.level === null ? null : HR_BENEFIT_LEVEL_LABELS[c.level],
    sentOn: c.sentAt.slice(0, 10),
    coverFrom: c.startsOn,
    coverTo: c.endsOn,
    covered: c.covered.map((m) => m.name).join("; ") || null,
    nominees: c.nominees.map(nomineeText).join("; ") || null,
    youPayPerMonth: c.amounts?.employee ?? null,
    companyPaysPerMonth: c.amounts?.employer ?? null,
    allowancePerMonth: c.amounts?.allowance ?? null,
    currency: c.amounts?.currency ?? null,
    memberNumber: c.memberNumber,
    card: c.card?.name ?? null
  }));
}
async function familyFor(userId: string): Promise<BenefitExport["sections"]["benefitFamily"]> {
  const select = { where: { userId }, orderBy: { createdAt: "asc" as const } };
  const [members, events] = await Promise.all([prisma.hrBenefitFamilyMember.findMany({ ...select, select: { id: true, detailsEnc: true, pendingEnc: true, removedAt: true } }), prisma.hrBenefitEvent.findMany({ ...select, select: { id: true, detailsEnc: true } })]);
  return [
    ...members.map((m) => ({ row: openDetails("HrBenefitFamilyMember", m.id, m.detailsEnc), removed: m.removedAt !== null })).map(({ row, removed }) => ({ what: removed ? "Family member, taken off the list" : "Family member", name: row.name, relation: HR_BENEFIT_RELATION_LABELS[row.relation], date: row.bornOn })),
    ...members.flatMap((m) => openMember(m.id, "pending", m.pendingEnc) ?? []).map((m) => ({ what: "Change of a family member, not agreed by HR yet", name: m.name, relation: HR_BENEFIT_RELATION_LABELS[m.relation], date: m.bornOn })),
    ...events.map((e) => openDetails("HrBenefitEvent", e.id, e.detailsEnc)).map((e) => ({ what: `Life event: ${HR_BENEFIT_EVENT_LABELS[e.kind]}`, name: null, relation: null, date: e.happenedOn }))
  ];
}
async function insurerFor(userId: string): Promise<BenefitExport["sections"]["benefitInsurer"]> {
  const lines = await prisma.hrBenefitInsurerLine.findMany({ where: { userId, detailsEnc: { not: null } }, select: { id: true, fileId: true, position: true, change: true, detailsEnc: true } });
  const months = new Map((await prisma.hrBenefitInsurerFile.findMany({ where: { id: { in: lines.map((l) => l.fileId) } }, select: { id: true, month: true } })).map((f) => [f.id, f.month]));
  return lines
    .map((l) => ({ ...l, month: months.get(l.fileId) ?? "" }))
    .sort((a, b) => a.month.localeCompare(b.month) || a.position - b.position)
    .map((l) => {
      const [, , person, relation, birthDate, level, , coverFrom, coverTo] = openDetails("HrBenefitInsurerLine", l.id, l.detailsEnc!);
      return { month: l.month, change: HR_BENEFIT_CHANGE_LABELS[l.change as HrBenefitLineChange], person: person ?? null, relation: relation ?? null, birthDate: birthDate || null, level: level ?? null, coverFrom: coverFrom ?? null, coverTo: coverTo || null };
    });
}

/** The person's own file has all of it. HR's edition needs hr:benefits; the export itself is on record already. */
export async function benefitsForExport(edition: "self" | "hr", viewer: HrBenefitActor, userId: string): Promise<BenefitExport> {
  const absent = !(await isHrmsModuleOn("benefits")) && (await benefitEraseItems(prisma, userId)).length === 0;
  const nothing = (note: string | null): BenefitExport => ({ sections: { benefits: [], benefitFamily: [], benefitInsurer: [] }, note, absent });
  if (absent) return nothing(null);
  if (edition === "hr" && !runsBenefits(viewer)) return nothing(NO_ACCESS);
  if (!hrKeyRingConfigured()) return nothing(null);
  const [benefits, benefitFamily, benefitInsurer] = await Promise.all([choicesFor(userId), familyFor(userId), insurerFor(userId)]);
  return { sections: { benefits, benefitFamily, benefitInsurer }, note: null, absent };
}

/* ---------- Erasure ---------- */

/** "<kind>:<row id>". Whom a choice covers and names goes with the choice. */
export async function benefitEraseItems(db: Tx, userId: string): Promise<string[]> {
  const where = { userId };
  const select = { id: true } as const;
  const [choices, family, events, lines] = await Promise.all([
    db.hrBenefitEnrolment.findMany({ where, select }),
    db.hrBenefitFamilyMember.findMany({ where, select }),
    db.hrBenefitEvent.findMany({ where, select }),
    db.hrBenefitInsurerLine.findMany({ where: { userId, detailsEnc: { not: null } }, select })
  ]);
  return [...choices.map((r) => `choice:${r.id}`), ...family.map((r) => `member:${r.id}`), ...events.map((r) => `event:${r.id}`), ...lines.map((r) => `line:${r.id}`)];
}
/** Somebody still has to decide it, or the worker to take it back. With the module off nobody can, so it holds nothing up. */
export const hasWaitingBenefitChoice = async (db: Tx, userId: string): Promise<boolean> => (await isHrmsModuleOn("benefits")) && (await db.hrBenefitEnrolment.count({ where: { userId, status: "SUBMITTED" } })) > 0;

export async function eraseBenefitsTx(tx: Tx, rowIds: readonly string[], now: Date): Promise<void> {
  const idsOf = (kind: string) => ({ in: rowIds.filter((r) => r.startsWith(`${kind}:`)).map((r) => r.slice(kind.length + 1)) });
  const choices = idsOf("choice");
  await shredBenefitFilesTx(tx, { enrolmentId: choices }, now);
  await tx.hrBenefitCovered.deleteMany({ where: { enrolmentId: choices } });
  await tx.hrBenefitNominee.deleteMany({ where: { enrolmentId: choices } });
  await tx.hrBenefitEnrolment.deleteMany({ where: { id: choices } });
  await tx.hrBenefitFamilyMember.deleteMany({ where: { id: idsOf("member") } });
  await tx.hrBenefitEvent.deleteMany({ where: { id: idsOf("event") } });
  await tx.hrBenefitInsurerLine.updateMany({ where: { id: idsOf("line") }, data: { detailsEnc: null } });
}

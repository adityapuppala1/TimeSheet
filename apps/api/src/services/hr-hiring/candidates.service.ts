/**
 * The person behind the applications: merging two records, erasing, exporting (programme phase 3 D5, D13). hr:config only, except
 * the daily run of workers/hr-hiring-retention.worker.ts.
 *
 * Erasing empties every personal field and every free text and shreds the files; the job, stage, source, reason and dates stay for
 * the numbers. It holds the person's row, which an application must hold too (intake.ts), so nobody joins a person being erased.
 * LOCKS: people in id order, then their applications in id order, then their interviews and offers (hr-offers/erase.ts). Audits hold ids and counts.
 */
import { Prisma } from "@prisma/client";
import { hrCandidateMergeSchema, permissions } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { auditTx } from "../audit.service.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { eraseHrServicesTx, exportHrServices } from "../hr-connectors/life.js";
import { owesHrFeedback } from "../hr-interviews/access.js";
import { hrOrgTransaction, ipOf } from "../hr-organisation/org-shared.js";
import { openHrText } from "../hr-support/seal.js";
import { may } from "../hr-approval-requests/views.js";
import { maySeeHrOfferPay } from "../hr-offers/access.js";
import { eraseHrInterviewsAndOffersTx, exportHrInterviewsAndOffers, hrHeldByOffer, mergeHrOffersTx, tellOfErasedHrInterviews } from "../hr-offers/erase.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { hrExpectedPayOf } from "./application-views.js";
import { removePersonFromUploads } from "./bulk/store.js";
import { hrEraseDueAt, hrEraseDueOfCandidate } from "./erase-rules.js";
import { removeShreddedHrResumes, shredHrResumesTx } from "./files.js";
import { hrStagesOf } from "./job-shared.js";
import { forgetHrCandidateEmailsTx } from "./notices.js";
import { getHrHiringSettings, hrSourceNamed, type HrHiringSettings } from "./settings.js";
import { hrTextWithoutPay } from "./timeline.js";

type Tx = Prisma.TransactionClient;

const ENTITY = "HrCandidate";
const notFound = () => new AppError(404, "This candidate was not found.", { code: "HR_CANDIDATE_NOT_FOUND" });
const notTheSame = () => new AppError(422, "Only two records with the same phone number can be merged.", { code: "HR_CANDIDATE_INVALID" });
const bothRunning = () => new AppError(409, "Both have an application in progress for the same job. Reject or withdraw one of them first.", { code: "HR_APPLICATION_EXISTS" });

/** The personal columns are left out by the client by default (config/prisma.ts), so they are named here. */
const PERSON = { id: true, name: true, email: true, phone: true, phoneKey: true, talentPool: true, erasedAt: true } as const;

async function lockPerson(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM \`HrCandidate\` WHERE id = ${id} FOR UPDATE`;
  const person = await tx.hrCandidate.findUnique({ where: { id }, select: PERSON });
  if (person?.id !== id || person.erasedAt !== null) throw notFound();
  return person;
}

async function lockApplicationsOf(tx: Tx, candidateIds: readonly string[]) {
  const rows = await tx.hrApplication.findMany({ where: { candidateId: { in: [...candidateIds] } }, orderBy: { id: "asc" }, select: { id: true } });
  for (const { id } of rows) await tx.$queryRaw`SELECT id FROM \`HrApplication\` WHERE id = ${id} FOR UPDATE`;
  return tx.hrApplication.findMany({ where: { id: { in: rows.map((r) => r.id) } }, orderBy: { id: "asc" } });
}

/* ---------- Merging ---------- */

/** When they last said themselves whether we may contact them about other jobs, on any of these applications. 0: never. */
const lastSaidAt = (applications: ReadonlyArray<{ candidateId: string; noticeAcceptedAt: Date | null }>, candidateId: string) =>
  Math.max(0, ...applications.filter((a) => a.candidateId === candidateId).map((a) => a.noticeAcceptedAt?.getTime() ?? 0));

type Spoke = { talentPool: boolean; at: number };
/** The answer of the record on which they spoke last. At the same moment, only if both agree: consent taken back never returns. */
function latestAnswer(a: Spoke, b: Spoke): boolean {
  if (a.at === b.at) return a.talentPool && b.talentPool;
  return a.at > b.at ? a.talentPool : b.talentPool;
}

/** `id` stays; the applications of the other record move to it, and the other record is emptied. */
export async function mergeHrCandidates(actor: HrHiringActor, id: string, body: unknown): Promise<void> {
  const { duplicateId } = hrCandidateMergeSchema.parse(body);
  await assertHrmsModuleEnabled("hiring");
  if (duplicateId === id) throw notTheSame();
  await hrOrgTransaction(
    async (tx) => {
      const people = new Map<string, Awaited<ReturnType<typeof lockPerson>>>();
      for (const each of [id, duplicateId].sort()) people.set(each, await lockPerson(tx, each));
      const [kept, other] = [people.get(id)!, people.get(duplicateId)!];
      if (kept.phoneKey === null || kept.phoneKey !== other.phoneKey) throw notTheSame();
      const applications = await lockApplicationsOf(tx, [id, duplicateId]);
      const now = new Date();
      const sentNames = new Map((await tx.hrApplication.findMany({ where: { candidateId: duplicateId }, select: { id: true, sentName: true } })).map((a) => [a.id, a.sentName]));
      const moved = applications.filter((a) => a.candidateId === duplicateId);
      await mergeHrOffersTx(tx, id, duplicateId);
      for (const a of moved) {
        await tx.hrApplication.update({ where: { id: a.id }, data: { candidateId: id, activeKey: a.activeKey === null ? null : `${a.jobId}:${id}` }, select: { id: true } });
        await tx.hrApplicationEvent.create({ data: { applicationId: a.id, kind: "MERGED", at: now, byId: actor.id, text: `This application came from ${sentNames.get(a.id) ?? "another record"}, ${other.email ?? "no email"}.` }, select: { id: true } });
      }
      const talentPool = latestAnswer({ talentPool: kept.talentPool, at: lastSaidAt(applications, id) }, { talentPool: other.talentPool, at: lastSaidAt(applications, duplicateId) });
      await tx.hrCandidate.update({ where: { id }, data: { talentPool }, select: { id: true } });
      await forgetHrCandidateEmailsTx(tx, other.email);
      await tx.hrCandidate.update({ where: { id: duplicateId }, data: { name: "Merged", email: null, phone: null, phoneKey: null, talentPool: false, erasedAt: now }, select: { id: true } });
      await auditTx(tx, actor.id, "hr.candidates_merged", ENTITY, id, { candidateId: id, duplicateId, counts: { applications: moved.length } }, ipOf(actor));
    },
    () => bothRunning()
  );
}

/* ---------- Erasing ---------- */

type Cause = "REQUEST" | "RETENTION";
/** The daily run: no person and no address. */
const SYSTEM = { id: "" };

/** Every column of an application that holds something about the person. */
const ERASED_APPLICATION = {
  activeKey: null,
  sentName: null,
  sentPhone: null,
  currentCompany: null,
  currentTitle: null,
  experienceYears: null,
  noticeDays: null,
  location: null,
  expectedPayEnc: null,
  answers: Prisma.DbNull,
  evidence: Prisma.DbNull,
  ipHash: null,
  keepForOtherJobs: false,
  referralRelationship: null,
  referralNote: null
} satisfies Prisma.HrApplicationUpdateInput;

/** False when the retention run found, with the row locked, that it is not due any more. Works while the module is off. */
async function erase(candidateId: string, cause: Cause, actor: HrHiringActor | null, retention: { settings: HrHiringSettings; now: Date } | null): Promise<boolean> {
  const by = actor ?? SYSTEM;
  const done = await hrOrgTransaction(async (tx) => {
    const person = await lockPerson(tx, candidateId);
    if (retention) {
      const due = await hrEraseDueOfCandidate(tx, candidateId, retention.settings);
      if (due === null || due > retention.now) return null;
    }
    const now = new Date();
    const applications = await lockApplicationsOf(tx, [candidateId]);
    const ids = applications.map((a) => a.id);
    for (const a of applications) {
      await tx.hrApplication.update({ where: { id: a.id }, data: { ...ERASED_APPLICATION, status: a.status === "ACTIVE" ? "WITHDRAWN" : a.status, erasedAt: now }, select: { id: true } });
    }
    const { cancelled, offers } = await eraseHrInterviewsAndOffersTx(tx, ids, actor, now);
    await eraseHrServicesTx(tx, ids, now);
    await tx.hrApplicationEvent.updateMany({ where: { applicationId: { in: ids } }, data: { text: null } });
    const files = await shredHrResumesTx(tx, ids, now);
    await tx.hrResumeBatchItem.updateMany({ where: { applicationId: { in: ids } }, data: { detailsEnc: null } });
    await forgetHrCandidateEmailsTx(tx, person.email);
    await tx.hrCandidate.update({ where: { id: candidateId }, data: { name: "Former candidate", email: null, phone: null, phoneKey: null, talentPool: false, erasedAt: now }, select: { id: true } });
    await auditTx(tx, actor?.id, "hr.candidate_erased", ENTITY, candidateId, { candidateId, cause, counts: { applications: ids.length, files, offers, interviewsCancelled: cancelled.length } }, ipOf(by));
    return { ids, cancelled };
  });
  if (done === null) return false;
  if (done.cancelled.length > 0) runInBackground(tellOfErasedHrInterviews(done.cancelled), "hr-interviews");
  await removeShreddedHrResumes(done.ids);
  return true;
}

export async function eraseHrCandidate(actor: HrHiringActor, id: string): Promise<void> {
  // First: afterwards nobody knows the email and phone to look for.
  const person = await prisma.hrCandidate.findUnique({ where: { id }, select: { email: true, phoneKey: true, erasedAt: true } });
  if (person?.erasedAt === null) await removePersonFromUploads(person);
  await erase(id, "REQUEST", actor, null);
}

const BATCH = 200;

/** Of a batch of people, the ids of those whose time is up. */
async function dueOf(people: ReadonlyArray<{ id: string; talentPool: boolean; createdAt: Date }>, settings: HrHiringSettings, now: Date): Promise<string[]> {
  const applications = await prisma.hrApplication.findMany({ where: { candidateId: { in: people.map((p) => p.id) } }, select: { candidateId: true, jobId: true } });
  const jobs = new Map((await prisma.hrJob.findMany({ where: { id: { in: applications.map((a) => a.jobId) } }, select: { id: true, status: true, closedAt: true } })).map((j) => [j.id, j]));
  const held = await hrHeldByOffer(
    prisma,
    people.map((p) => p.id)
  );
  return people.flatMap((person) => {
    if (held.has(person.id)) return [];
    const theirs = applications.filter((a) => a.candidateId === person.id).flatMap((a) => jobs.get(a.jobId) ?? []);
    const due = hrEraseDueAt(theirs, person.talentPool, settings, theirs.length === 0 ? person.createdAt : new Date(0));
    return due !== null && due <= now ? [person.id] : [];
  });
}

/** People whose time is up now, a batch at a time. Repeatable: whoever is erased is not found again. */
export async function runHrCandidateRetention(now: Date = new Date()): Promise<{ erased: number; failed: number }> {
  const settings = await getHrHiringSettings();
  const result = { erased: 0, failed: 0 };
  let afterId = "";
  for (;;) {
    const people = await prisma.hrCandidate.findMany({ where: { erasedAt: null, id: { gt: afterId } }, orderBy: { id: "asc" }, take: BATCH, select: { id: true, talentPool: true, createdAt: true } });
    for (const id of await dueOf(people, settings, now)) {
      try {
        if (await erase(id, "RETENTION", null, { settings, now })) result.erased += 1;
      } catch (error) {
        result.failed += 1;
        console.error(`[hr-hiring] could not erase candidate ${id}: ${errorCodeOf(error)}`);
      }
    }
    if (people.length < BATCH) return result;
    afterId = people[people.length - 1].id;
  }
}

/* ---------- Exporting ---------- */

const feedbackFirst = () => new AppError(409, "You still owe interview feedback on this candidate, and this file holds what the others wrote. Send your feedback first, or ask somebody else in HR to make the file.", { code: "HR_FEEDBACK_FIRST" });

/** Everything held about the person, as JSON, except the pay of offers for a reader who may not see it (phase 4 D30). Staff are not named: the notes about them are theirs, who wrote them is not. */
export async function exportHrCandidate(actor: HrHiringActor, id: string): Promise<Record<string, unknown>> {
  const person = await prisma.hrCandidate.findUnique({ where: { id }, select: { ...PERSON, createdAt: true } });
  if (person?.id !== id || person.erasedAt !== null) throw notFound();
  const settings = await getHrHiringSettings();
  const applications = await prisma.hrApplication.findMany({ where: { candidateId: id }, orderBy: [{ appliedAt: "asc" }, { id: "asc" }], omit: { sentName: false, sentPhone: false } });
  const ids = applications.map((a) => a.id);
  for (const applicationId of ids) if (await owesHrFeedback(prisma, applicationId, actor.id)) throw feedbackFirst();
  const jobs = await prisma.hrJob.findMany({ where: { id: { in: applications.map((a) => a.jobId) } } });
  const seesPay = (jobId: string) => maySeeHrOfferPay(actor, jobs.find((j) => j.id === jobId) ?? null);
  const [events, files, notices, more, services] = await Promise.all([
    prisma.hrApplicationEvent.findMany({ where: { applicationId: { in: ids } }, orderBy: [{ at: "asc" }, { id: "asc" }] }),
    prisma.hrCandidateFile.findMany({ where: { applicationId: { in: ids }, shreddedAt: null }, select: { applicationId: true, mime: true, sizeBytes: true, createdAt: true } }),
    prisma.hrCandidateNotice.findMany({ where: { hash: { in: applications.flatMap((a) => a.noticeHash ?? []) } }, select: { hash: true, text: true } }),
    exportHrInterviewsAndOffers(ids, seesPay),
    exportHrServices(ids, may(actor, permissions.HR_MANAGE) && may(actor, permissions.HR_DOCUMENTS_SENSITIVE), (rowId, sealed) => openHrText("HrServiceRequest", rowId, "note", sealed))
  ]);
  const expectedPay = new Map<string, string | null>();
  for (const applicationId of ids) expectedPay.set(applicationId, await hrExpectedPayOf(applicationId));
  await auditTx(prisma, actor.id, "hr.candidate_exported", ENTITY, id, { candidateId: id, counts: { applications: ids.length } }, ipOf(actor));
  return {
    person: { name: person.name, email: person.email, phone: person.phone, agreedToOtherJobs: person.talentPool, storedAt: person.createdAt },
    applications: applications.map((a) => {
      const job = jobs.find((j) => j.id === a.jobId);
      const stages = job ? hrStagesOf(job, settings) : [];
      const stageName = (stageId: string | null) => stages.find((s) => s.id === stageId)?.name ?? null;
      return {
        job: job && { code: job.code, title: job.title },
        status: a.status,
        stage: stageName(a.stageId),
        source: hrSourceNamed(settings, a.source).name,
        appliedAt: a.appliedAt,
        hiredAt: a.hiredAt,
        sent: { name: a.sentName, phone: a.sentPhone },
        currentCompany: a.currentCompany,
        currentTitle: a.currentTitle,
        experienceYears: a.experienceYears,
        noticeDays: a.noticeDays,
        location: a.location,
        expectedPay: expectedPay.get(a.id) ?? null,
        answers: a.answers,
        referral: a.referredById === null ? null : { relationship: a.referralRelationship, note: a.referralNote },
        rejection: a.rejectedAt === null ? null : { at: a.rejectedAt, reason: settings.rejectionReasons.find((r) => r.id === a.rejectionReasonId)?.name ?? null },
        resumeEvidence: a.evidence,
        privacyNotice: a.noticeHash === null ? null : { acceptedAt: a.noticeAcceptedAt, text: notices.find((n) => n.hash === a.noticeHash)?.text ?? null, keepForOtherJobs: a.keepForOtherJobs },
        files: files.filter((f) => f.applicationId === a.id).map(({ mime, sizeBytes, createdAt }) => ({ kind: "Résumé", mime, sizeBytes, storedAt: createdAt })),
        interviews: more.get(a.id)?.interviews ?? [],
        offers: more.get(a.id)?.offers ?? [],
        ...services.get(a.id),
        history: events.filter((e) => e.applicationId === a.id).map((e) => ({ kind: e.kind, at: e.at, from: stageName(e.fromStageId), to: stageName(e.toStageId), text: seesPay(a.jobId) ? e.text : hrTextWithoutPay(e.kind, e.text) }))
      };
    })
  };
}

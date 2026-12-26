/**
 * How an application comes in (programme phase 3 D5): the careers page, a referral, the recruiter's own add, an import. One inner
 * function, so the rules are the same: one person per email, one ACTIVE or HIRED application per person and job, nobody applies
 * again within `reapplyDays`, and an application never changes an existing person's name, email or phone.
 *
 * RACES: the job is locked, so two applications to it take turns; the person's row is locked and read again, so an application
 * cannot join a person who is being erased; two jobs creating the same new person meet at the email's unique key, and the loser
 * starts again.
 *
 * No name, address or file name is ever logged or audited here.
 */
import type { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { hrPhoneKey, type HrBuiltInSource, type HrScreeningQuestion } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { AppError } from "../../middleware/error.js";
import { encryptHrField } from "../../utils/hr-crypto.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { auditTx } from "../audit.service.js";
import { hrOrgBusy, hrOrgTransaction } from "../hr-organisation/org-shared.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { hrJobNotFound, lockHrJob, type HrJobRecord } from "./access.js";
import { attachHrResumeTx, holdHrResume, type HeldHrResume, type KeptHrResume } from "./files.js";
import { HR_DAY_MS as DAY_MS, hrStagesOf } from "./job-shared.js";
import { emailHrCandidate, noticeNewHrApplication } from "./notices.js";
import { readHrHiringSettingsTx, type HrHiringSettings } from "./settings.js";

type Tx = Prisma.TransactionClient;
const LIVE = ["ACTIVE", "HIRED"];

export interface HrApplicationIntake {
  jobId: string;
  origin: HrBuiltInSource;
  person: { name: string; email: string; phone: string };
  details: { currentCompany: string; currentTitle: string; experienceYears: number | null; noticeDays: number | null; location: string };
  expectedPay: string;
  /** Checked against the job's own questions. null: nobody was asked. */
  answers: Record<string, string> | null;
  sourceId: string | null;
  /** What they said themselves. null: somebody else sent this. */
  keepForOtherJobs: boolean | null;
  notice: { hash: string; text: string } | null;
  ipHash: string | null;
  /** The member of staff who added, imported or referred them. */
  byId: string | null;
  referral: { relationship: string; note: string } | null;
  /** They never saw the privacy notice, so it has to go to them (hr-connectors/first-contact.ts). */
  noticeDue?: boolean;
  /** A file came with it and could not be accepted. */
  resumeRefused?: boolean;
}

export interface HrPlacedApplication {
  applicationId: string;
  candidateId: string;
  job: HrJobRecord;
  /** They already applied: recorded on the earlier application, or refused by `placeHrApplication`'s caller. */
  repeat: boolean;
}

const careersNotFound = () => new AppError(404, "This page was not found.", { code: "HR_CAREERS_NOT_FOUND" });
const answerInvalid = (message: string) => new AppError(422, message, { code: "HR_CANDIDATE_INVALID" });
const jobNotOpen = () => new AppError(409, "This job is not open, so nobody can be added to it.", { code: "HR_JOB_STATE" });

/** Until and including its last day. */
export const isBeforeHrClosingDate = (job: { closesOn: Date | null }) => job.closesOn === null || job.closesOn >= hrToday();

/** The refusal when this job does not take an application of this origin now, or null. */
function closedTo(job: HrJobRecord | null, origin: HrBuiltInSource): AppError | null {
  if (origin === "CAREERS") return job?.status === "OPEN" && job.visibility !== "INTERNAL" && isBeforeHrClosingDate(job) ? null : careersNotFound();
  if (!job) return hrJobNotFound();
  if (origin === "REFERRAL") return job.status === "OPEN" && job.visibility !== "LINK" && isBeforeHrClosingDate(job) ? null : hrJobNotFound();
  return job.status === "OPEN" || job.status === "ON_HOLD" ? null : jobNotOpen();
}

/* ---------- Answers ---------- */

const ANSWER_OK: Record<HrScreeningQuestion["type"], (answer: string, question: HrScreeningQuestion) => boolean> = {
  TEXT: () => true,
  YES_NO: (answer) => answer === "YES" || answer === "NO",
  NUMBER: (answer) => /^\d{1,12}(?:\.\d{1,4})?$/.test(answer),
  CHOICE: (answer, question) => question.options.includes(answer)
};
const SHOWN: Record<string, string> = { YES: "Yes", NO: "No" };

/** The answers as they are kept, with each question as it was asked. An answer to a question the job no longer has is dropped. */
export function checkHrAnswers(questions: readonly HrScreeningQuestion[], answers: Record<string, string>): Array<{ question: string; answer: string }> {
  return questions.flatMap((question) => {
    const answer = (Object.hasOwn(answers, question.id) ? answers[question.id] : "").trim();
    if (answer === "") {
      if (question.required) throw answerInvalid("Answer every question marked as required.");
      return [];
    }
    if (!ANSWER_OK[question.type](answer, question)) throw answerInvalid("Check your answers to the questions.");
    return [{ question: question.label, answer: question.type === "YES_NO" ? SHOWN[answer] : answer }];
  });
}

/* ---------- The person ---------- */

interface Person {
  id: string;
  isNew: boolean;
  /** What this application says differently, for the hiring team to look at. */
  difference: string | null;
}

/** The person was erased, merged or created meanwhile: the whole transaction starts again. */
class StartAgain extends Error {}

function differenceOf(known: { name: string; phone: string | null }, sent: HrApplicationIntake["person"]): string | null {
  const parts: string[] = [];
  if (known.name.trim().toLocaleLowerCase("en") !== sent.name.trim().toLocaleLowerCase("en")) parts.push(`the name ${sent.name}`);
  if (sent.phone !== "" && hrPhoneKey(sent.phone) !== hrPhoneKey(known.phone ?? "")) parts.push(`the phone ${sent.phone}`);
  return parts.length === 0 ? null : `This application gave ${parts.join(" and ")}.`;
}

async function personFor(tx: Tx, input: HrApplicationIntake): Promise<Person> {
  const { name, email, phone } = input.person;
  const found = await tx.hrCandidate.findUnique({ where: { email }, select: { id: true } });
  if (!found) {
    const data = { name, email, phone: phone || null, phoneKey: hrPhoneKey(phone), talentPool: input.keepForOtherJobs === true };
    const { id } = await tx.hrCandidate.create({ data, select: { id: true } });
    return { id, isNew: true, difference: null };
  }
  await tx.$queryRaw`SELECT id FROM \`HrCandidate\` WHERE id = ${found.id} FOR UPDATE`;
  const known = await tx.hrCandidate.findUnique({ where: { id: found.id }, select: { id: true, name: true, email: true, phone: true, erasedAt: true } });
  if (known?.email !== email || known.erasedAt !== null) throw new StartAgain();
  // Their own latest word on being contacted. It is the one thing an application may change about them.
  if (input.keepForOtherJobs !== null) await tx.hrCandidate.update({ where: { id: known.id }, data: { talentPool: input.keepForOtherJobs }, select: { id: true } });
  return { id: known.id, isNew: false, difference: differenceOf(known, input.person) };
}

/** Their application to this job that is in progress, hired, or too recent to apply again. */
export async function earlierHrApplication(tx: Tx, jobId: string, candidateId: string, reapplyDays: number, now: Date) {
  const rows = await tx.hrApplication.findMany({ where: { jobId, candidateId, erasedAt: null }, orderBy: [{ appliedAt: "desc" }, { id: "desc" }], select: { id: true, status: true, appliedAt: true } });
  const since = now.getTime() - reapplyDays * DAY_MS;
  return rows.find((r) => LIVE.includes(r.status)) ?? rows.find((r) => r.appliedAt.getTime() > since) ?? null;
}

/* ---------- The application ---------- */

/** A live workspace source, or the origin itself. An unknown one is ignored. */
const sourceOf = (settings: HrHiringSettings, input: HrApplicationIntake): string => settings.sources.find((s) => s.id === input.sourceId && !s.archived)?.id ?? input.origin;

async function recordRepeat(tx: Tx, earlierId: string, input: HrApplicationIntake, difference: string | null, now: Date): Promise<void> {
  const last = await tx.hrApplicationEvent.findFirst({ where: { applicationId: earlierId, kind: "APPLIED_AGAIN", byId: input.byId }, orderBy: { at: "desc" }, select: { at: true } });
  // Once a day from the careers page: sending the form again and again cannot fill the timeline.
  if (input.origin === "CAREERS" && last && now.getTime() - last.at.getTime() < DAY_MS) return;
  // For a referral, the name as the colleague wrote it: their own list shows it back to them (referrals.ts).
  const text = input.origin === "REFERRAL" ? input.person.name : difference;
  await tx.hrApplicationEvent.create({ data: { applicationId: earlierId, kind: "APPLIED_AGAIN", at: now, byId: input.byId, text }, select: { id: true } });
}

async function createApplication(tx: Tx, input: HrApplicationIntake, facts: { job: HrJobRecord; settings: HrHiringSettings; person: Person; answers: Array<{ question: string; answer: string }>; now: Date }): Promise<string> {
  const { job, settings, person, now } = facts;
  const id = randomUUID();
  const [firstStage] = hrStagesOf(job, settings);
  const { details, notice, referral } = input;
  await tx.hrApplication.create({
    data: {
      id,
      jobId: job.id,
      candidateId: person.id,
      activeKey: `${job.id}:${person.id}`,
      status: "ACTIVE",
      stageId: firstStage.id,
      stageAt: now,
      reachedKind: "APPLIED",
      source: sourceOf(settings, input),
      appliedAt: now,
      sentName: input.person.name,
      sentPhone: input.person.phone || null,
      currentCompany: details.currentCompany || null,
      currentTitle: details.currentTitle || null,
      experienceYears: details.experienceYears,
      noticeDays: details.noticeDays,
      location: details.location || null,
      expectedPayEnc: input.expectedPay === "" ? null : encryptHrField(input.expectedPay, { orgId: requireTenantContext().orgId, entity: "HrApplication", id, field: "expectedPay" }),
      answers: facts.answers,
      noticeHash: notice?.hash ?? null,
      noticeAcceptedAt: notice ? now : null,
      keepForOtherJobs: input.keepForOtherJobs === true,
      noticeDueAt: input.noticeDue === true ? now : null,
      resumeRefused: input.resumeRefused === true,
      ipHash: input.ipHash,
      addedById: referral ? null : input.byId,
      referredById: referral ? input.byId : null,
      referralRelationship: referral?.relationship ?? null,
      referralNote: referral?.note || null
    },
    select: { id: true }
  });
  await tx.hrApplicationEvent.create({ data: { applicationId: id, kind: "APPLIED", at: now, byId: input.byId, toStageId: firstStage.id, text: person.difference }, select: { id: true } });
  return id;
}

type Resume = HeldHrResume | KeptHrResume | null;

async function attachTx(tx: Tx, resume: Resume, applicationId: string, byId: string | null, now: Date): Promise<void> {
  if (resume === null) return;
  if ("takeOver" in resume) await resume.takeOver(tx, applicationId);
  else await attachHrResumeTx(tx, resume, applicationId, byId, now);
}

/** The same person applied to the same job again. */
async function takeAgain(tx: Tx, id: string, input: HrApplicationIntake, difference: Parameters<typeof recordRepeat>[3], now: Date): Promise<void> {
  // They accepted the notice again and answered again: with its time, for a later merge (candidates.service.ts).
  if (input.notice && input.keepForOtherJobs !== null) {
    await tx.hrApplication.update({ where: { id }, data: { noticeHash: input.notice.hash, noticeAcceptedAt: now, keepForOtherJobs: input.keepForOtherJobs }, select: { id: true } });
  }
  if (input.origin === "CAREERS" || input.origin === "REFERRAL") await recordRepeat(tx, id, input, difference, now);
}

async function placeTx(tx: Tx, input: HrApplicationIntake, held: Resume): Promise<HrPlacedApplication> {
  const now = new Date();
  const settings = await readHrHiringSettingsTx(tx);
  const job = await lockHrJob(tx, input.jobId);
  const refusal = closedTo(job, input.origin);
  if (refusal || !job) throw refusal ?? hrJobNotFound();
  if (input.origin === "CAREERS" && !settings.careers.enabled) throw careersNotFound();
  // Before anything about the person is read, so a wrong answer says nothing about them.
  const answers = input.answers === null ? [] : checkHrAnswers(job.questions as unknown as HrScreeningQuestion[], input.answers);
  if (input.notice) await tx.hrCandidateNotice.upsert({ where: { hash: input.notice.hash }, create: input.notice, update: {}, select: { hash: true } });
  const person = await personFor(tx, input);
  const earlier = person.isNew ? null : await earlierHrApplication(tx, job.id, person.id, settings.reapplyDays, now);
  if (earlier) {
    await takeAgain(tx, earlier.id, input, person.difference, now);
    return { applicationId: earlier.id, candidateId: person.id, job, repeat: true };
  }
  const applicationId = await createApplication(tx, input, { job, settings, person, answers, now });
  await attachTx(tx, held, applicationId, input.byId, now);
  const actor = input.byId ?? undefined;
  await auditTx(tx, actor, "hr.application_created", "HrApplication", applicationId, { jobId: job.id, code: job.code, kind: input.origin });
  return { applicationId, candidateId: person.id, job, repeat: false };
}

const TRIES = 4;

/** One application, in its own transaction. A held résumé is kept when it was stored and discarded otherwise; one already kept stays its owner's. */
export async function placeHrApplication(input: HrApplicationIntake, held: Resume = null): Promise<HrPlacedApplication> {
  if (input.notice && createHash("sha256").update(input.notice.text, "utf8").digest("hex") !== input.notice.hash) throw new Error("The notice does not match its hash.");
  let stored = false;
  try {
    for (let attempt = 1; ; attempt++) {
      try {
        const placed = await hrOrgTransaction((tx) => placeTx(tx, input, held), () => new AppError(409, "", { code: "HR_START_AGAIN" }));
        stored = held !== null && !placed.repeat;
        return placed;
      } catch (error) {
        const again = error instanceof StartAgain || (error instanceof AppError && error.code === "HR_START_AGAIN");
        if (!again) throw error;
        if (attempt === TRIES) throw hrOrgBusy();
      }
    }
  } finally {
    if (held && "settle" in held) await (stored ? held.settle() : held.discard());
  }
}

/** From the careers page. The caller has checked the form, the limits and the notice; the answer is the same whatever happens here. */
export async function receiveHrApplication(input: {
  jobId: string;
  origin: "CAREERS";
  person: HrApplicationIntake["person"];
  details: HrApplicationIntake["details"];
  expectedPay: string;
  answers: Record<string, string>;
  sourceId: string | null;
  keepForOtherJobs: boolean;
  notice: { hash: string; text: string };
  ipHash: string;
  resume: { buffer: Buffer; originalName: string };
}): Promise<void> {
  const { resume, ...application } = input;
  // A cheap look first, so a closed job or a missing answer costs neither a scan nor a write.
  const job = await prisma.hrJob.findUnique({ where: { id: input.jobId } });
  const refusal = (await isHrmsModuleOn("hiring")) ? closedTo(job, "CAREERS") : careersNotFound();
  if (refusal || !job) throw refusal ?? careersNotFound();
  checkHrAnswers(job.questions as unknown as HrScreeningQuestion[], input.answers);
  // The file is stored before the person is looked up: a repeat takes the same work, and its file goes again.
  const held = await holdHrResume(resume);
  const placed = await placeHrApplication({ ...application, byId: null, referral: null }, held);
  if (placed.repeat) return;
  runInBackground(tellAboutNewApplication(placed, "hr.candidate_received"), "hr-hiring");
}

export async function tellAboutNewApplication(placed: HrPlacedApplication, key: "hr.candidate_received" | "hr.candidate_referred", facts: Record<string, string> = {}): Promise<void> {
  await noticeNewHrApplication(placed.job, placed.applicationId);
  await emailHrCandidate(placed.candidateId, key, { ...facts, jobTitle: placed.job.title });
}


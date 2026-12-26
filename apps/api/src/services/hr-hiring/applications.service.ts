/**
 * What the hiring team does with an application (programme phase 3 D6). A person decides everything here: nothing is moved, rejected
 * or written to a candidate by itself.
 *
 * Every change locks the job, then the application (access.ts#lockHrApplicationFor), and names the stage its caller saw, so of two
 * at once the second is told that somebody was first. Two people cannot be hired into the last opening: the count is taken under the
 * job's lock. Audits hold ids, codes and statuses, never a note, a message, a name or a reason's text.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { Prisma } from "@prisma/client";
import {
  hrApplicationMoveSchema,
  hrApplicationNoteSchema,
  hrApplicationRejectSchema,
  hrApplicationWithdrawSchema,
  hrCandidateEmailSchema,
  hrCandidateUpdateSchema,
  hrPhoneKey,
  permissions,
  type HrApplicationEventKind,
  type HrApplicationView,
  type HrCandidateUpdateDraft
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { auditTx } from "../audit.service.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { may, type HrViewer } from "../hr-approval-requests/views.js";
import { stopHrChecksTx } from "../hr-connectors/life.js";
import { assertHrApplicationFree, assertHrOpeningLeft, assertNotJoiningHr, withdrawHrDraftOfferTx } from "../hr-offers/around.js";
import { hrOrgTransaction, ipOf } from "../hr-organisation/org-shared.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { hrForbidden, loadHrApplicationFor, lockHrApplicationFor, workHrJobs, type HrApplicationRecord, type HrJobAccess, type HrJobNeed, type HrJobRecord } from "./access.js";
import { draftHrCandidateUpdate, readHrResumeEvidence } from "./ai/index.js";
import { hrApplicationView } from "./application-views.js";
import { attachHrResumeTx, holdHrResume, hrResumeFileName, readHrApplicationResume, removeShreddedHrResumes } from "./files.js";
import { furthestHrKind, hrDaysBetween, hrStagesOf } from "./job-shared.js";
import { emailHrCandidate, forgetHrCandidateEmailsTx } from "./notices.js";
import { hideHrContact } from "./redact.js";
import { getHrHiringSettings, readHrHiringSettingsTx } from "./settings.js";
import { hrApplicationsBeyond, hrShownPerson, isHrPersonShared } from "./shown-person.js";

type Tx = Prisma.TransactionClient;
interface Locked {
  application: HrApplicationRecord;
  job: HrJobRecord;
  access: HrJobAccess;
}

const ENTITY = "HrApplication";
const changedMeanwhile = () => new AppError(409, "Somebody else changed this application first. Reload it and look again.", { code: "HR_APPLICATION_CHANGED" });
const wrongState = (message: string) => new AppError(409, message, { code: "HR_APPLICATION_STATE" });
const invalid = (message: string) => new AppError(422, message, { code: "HR_CANDIDATE_INVALID" });
const sharedPerson = () =>
  new AppError(403, "This person also applied for a job you do not work on. Only someone with the HR configuration permission can change their name, email or phone. You can still change the work details.", { code: "HR_CANDIDATE_SHARED" });
const noResume = () => new AppError(404, "This application has no résumé.", { code: "HR_APPLICATION_NOT_FOUND" });

export async function getHrApplication(viewer: HrViewer, id: string): Promise<HrApplicationView> {
  return hrApplicationView(viewer, await loadHrApplicationFor(viewer, id, "read"));
}

const event = (tx: Tx, applicationId: string, kind: HrApplicationEventKind, byId: string, data: { at?: Date; fromStageId?: string; toStageId?: string; text?: string | null } = {}) =>
  tx.hrApplicationEvent.create({ data: { applicationId, kind, at: new Date(), byId, ...data }, select: { id: true } });

/** One change under the locks, then the application as the caller sees it now. */
async function change(actor: HrHiringActor, id: string, need: HrJobNeed, work: (tx: Tx, locked: Locked) => Promise<void>): Promise<HrApplicationView> {
  await hrOrgTransaction(async (tx) => work(tx, await lockHrApplicationFor(tx, actor, id, need)));
  return getHrApplication(actor, id);
}

/* ---------- Moving ---------- */

async function assertHirable(tx: Tx, job: HrJobRecord, applicationId: string, now: Date): Promise<void> {
  if (job.status !== "OPEN" && job.status !== "ON_HOLD") throw wrongState("This job is not open, so nobody can be hired into it.");
  // An offer of their own that is not finished, or an interview ahead, would be left behind.
  await assertHrApplicationFree(tx, applicationId, now);
  await assertHrOpeningLeft(tx, job, applicationId);
}

/** Into Hired, or out of it: what an offer of this person has to say about it. */
async function checkOffer(tx: Tx, { application, job }: Locked, hired: boolean, actorId: string, now: Date): Promise<void> {
  if (hired) {
    await assertHirable(tx, job, application.id, now);
    await withdrawHrDraftOfferTx(tx, application.id, actorId, now);
  } else if (application.status === "HIRED") {
    await assertNotJoiningHr(tx, application.id);
  }
}

export async function moveHrApplication(actor: HrHiringActor, id: string, body: unknown): Promise<HrApplicationView> {
  const { fromStageId, toStageId } = hrApplicationMoveSchema.parse(body);
  await loadHrApplicationFor(actor, id, "team");
  await assertHrmsModuleEnabled("hiring");
  const settings = await getHrHiringSettings();
  return change(actor, id, "team", async (tx, locked) => {
    const { application, job, access } = locked;
    if (application.stageId !== fromStageId) throw changedMeanwhile();
    if (application.status !== "ACTIVE" && application.status !== "HIRED") throw wrongState("This application is closed. Reopen it to move it.");
    if (toStageId === fromStageId) return;
    const stage = hrStagesOf(job, settings).find((s) => s.id === toStageId);
    if (!stage) throw invalid("Choose a stage of this job.");
    const hired = stage.kind === "HIRED";
    // Into Hired and out of it: the recruiter or hr:config only.
    if ((hired || application.status === "HIRED") && !access.work) throw hrForbidden();
    // Nobody can be hired into a closed job, so this move could not be taken back.
    if (application.status === "HIRED" && job.status === "CLOSED") throw wrongState("This job is closed, so nobody can be moved out of Hired any more.");
    const now = new Date();
    await checkOffer(tx, locked, hired, actor.id, now);
    await tx.hrApplication.update({
      where: { id: application.id },
      data: {
        stageId: stage.id,
        stageAt: now,
        status: hired ? "HIRED" : "ACTIVE",
        hiredAt: hired ? now : null,
        // Out of Hired: that hire did not happen, so the numbers forget it.
        reachedKind: application.status === "HIRED" ? stage.kind : furthestHrKind(application.reachedKind, stage.kind)
      },
      select: { id: true }
    });
    await event(tx, application.id, hired ? "HIRED" : "MOVED", actor.id, { at: now, fromStageId, toStageId });
    await auditTx(tx, actor.id, hired ? "hr.application_hired" : "hr.application_moved", ENTITY, application.id, { jobId: job.id, from: fromStageId, to: toStageId }, ipOf(actor));
  });
}

/* ---------- Ending and reopening ---------- */

function assertEndable(application: HrApplicationRecord, fromStageId: string): void {
  if (application.stageId !== fromStageId) throw changedMeanwhile();
  if (application.status === "HIRED") throw wrongState("This person is hired. Move them out of Hired first.");
  if (application.status !== "ACTIVE") throw changedMeanwhile();
}

/** Possible while the module is off (D1). The reason and the note stay inside; the email, when asked for, names neither. */
export async function rejectHrApplication(actor: HrHiringActor, id: string, body: unknown): Promise<HrApplicationView> {
  const { fromStageId, reasonId, note, emailCandidate } = hrApplicationRejectSchema.parse(body);
  const { application, job } = await loadHrApplicationFor(actor, id, "work");
  await hrOrgTransaction(async (tx) => {
    const settings = await readHrHiringSettingsTx(tx);
    const locked = await lockHrApplicationFor(tx, actor, id, "work");
    assertEndable(locked.application, fromStageId);
    if (!settings.rejectionReasons.some((r) => r.id === reasonId && !r.archived)) throw invalid("Choose a reason from the list.");
    const now = new Date();
    await assertHrApplicationFree(tx, application.id, now);
    await withdrawHrDraftOfferTx(tx, application.id, actor.id, now);
    await tx.hrApplication.update({ where: { id: application.id }, data: { status: "REJECTED", activeKey: null, rejectionReasonId: reasonId, rejectedAt: now, rejectedById: actor.id }, select: { id: true } });
    await stopHrChecksTx(tx, application.id, now);
    await event(tx, application.id, "REJECTED", actor.id, { at: now, text: note || null });
    await auditTx(tx, actor.id, "hr.application_rejected", ENTITY, application.id, { jobId: job.id, from: "ACTIVE", to: "REJECTED" }, ipOf(actor));
  });
  if (emailCandidate) runInBackground(sendRejection(actor, application, job.title), "hr-hiring");
  return getHrApplication(actor, application.id);
}

/** The rejection stands whatever happens to its email; the timeline tells when it could not be sent. */
async function sendRejection(actor: HrHiringActor, application: HrApplicationRecord, jobTitle: string): Promise<void> {
  // Without it the greeting takes the stored name; that must not stop the email.
  const name = await hrShownPerson(actor, application).then((p) => p.name, () => "");
  const sent = await emailHrCandidate(application.candidateId, "hr.candidate_rejected", { jobTitle }, name);
  await recordEmail(application.id, actor.id, sent ? { kind: "EMAILED", text: `Your application for ${jobTitle}` } : { kind: "EMAIL_FAILED", text: null });
}

const RECORD_TRIES = 4;
const RECORD_PAUSE_MS = 100;

/**
 * What became of an email, once it is known. Never throws: the email has left, and an answer that asks to try again would send it
 * twice. Never on an erased application: its texts are gone for good.
 */
async function recordEmail(applicationId: string, actorId: string, entry: { kind: "EMAILED" | "EMAIL_FAILED"; text: string | null }, also: (tx: Tx) => Promise<unknown> = async () => undefined): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await hrOrgTransaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM \`HrApplication\` WHERE id = ${applicationId} FOR UPDATE`;
        const row = await tx.hrApplication.findUnique({ where: { id: applicationId }, select: { erasedAt: true } });
        if (row?.erasedAt === null) await event(tx, applicationId, entry.kind, actorId, { text: entry.text });
        await also(tx);
      });
    } catch (error) {
      if (attempt === RECORD_TRIES) {
        console.error(`[hr-hiring] an email of application ${applicationId} was not recorded: ${errorCodeOf(error)}`);
        return;
      }
      await sleep(RECORD_PAUSE_MS * attempt);
    }
  }
}

/** The candidate took their application back. Possible while the module is off (D1). */
export async function withdrawHrApplication(actor: HrHiringActor, id: string, body: unknown): Promise<HrApplicationView> {
  const { fromStageId } = hrApplicationWithdrawSchema.parse(body);
  return change(actor, id, "work", async (tx, { application, job }) => {
    assertEndable(application, fromStageId);
    const now = new Date();
    await assertHrApplicationFree(tx, application.id, now);
    await withdrawHrDraftOfferTx(tx, application.id, actor.id, now);
    await tx.hrApplication.update({ where: { id: application.id }, data: { status: "WITHDRAWN", activeKey: null }, select: { id: true } });
    await stopHrChecksTx(tx, application.id, now);
    await event(tx, application.id, "WITHDRAWN", actor.id);
    await auditTx(tx, actor.id, "hr.application_withdrawn", ENTITY, application.id, { jobId: job.id, from: "ACTIVE", to: "WITHDRAWN" }, ipOf(actor));
  });
}

/** Back to the stage it had. */
export async function reopenHrApplication(actor: HrHiringActor, id: string): Promise<HrApplicationView> {
  await loadHrApplicationFor(actor, id, "work");
  await assertHrmsModuleEnabled("hiring");
  await hrOrgTransaction(
    async (tx) => {
      const { application, job } = await lockHrApplicationFor(tx, actor, id, "work");
      if (application.status !== "REJECTED" && application.status !== "WITHDRAWN") throw wrongState("This application is already in progress.");
      if (job.status === "CLOSED") throw wrongState("This job is closed, so its applications can no longer be reopened.");
      const data = { status: "ACTIVE", activeKey: `${job.id}:${application.candidateId}`, stageAt: new Date(), rejectionReasonId: null, rejectedAt: null, rejectedById: null };
      await tx.hrApplication.update({ where: { id: application.id }, data, select: { id: true } });
      await event(tx, application.id, "REOPENED", actor.id);
      await auditTx(tx, actor.id, "hr.application_reopened", ENTITY, application.id, { jobId: job.id, from: application.status, to: "ACTIVE" }, ipOf(actor));
    },
    () => new AppError(409, "This person already has another application in progress for this job.", { code: "HR_APPLICATION_EXISTS" })
  );
  return getHrApplication(actor, id);
}

/* ---------- Notes, details, messages ---------- */

export async function noteHrApplication(actor: HrHiringActor, id: string, body: unknown): Promise<HrApplicationView> {
  const { text } = hrApplicationNoteSchema.parse(body);
  await loadHrApplicationFor(actor, id, "team");
  await assertHrmsModuleEnabled("hiring");
  return change(actor, id, "team", async (tx, { application, job }) => {
    await event(tx, application.id, "NOTE", actor.id, { text });
    await auditTx(tx, actor.id, "hr.application_noted", ENTITY, application.id, { jobId: job.id }, ipOf(actor));
  });
}

export async function updateHrCandidateDetails(actor: HrHiringActor, id: string, body: unknown): Promise<HrApplicationView> {
  const { name, email, phone, ...details } = hrCandidateUpdateSchema.parse(body);
  const { application: before } = await loadHrApplicationFor(actor, id, "work");
  await assertHrmsModuleEnabled("hiring");
  await hrOrgTransaction(
    async (tx) => {
      // The person before the application: hr-approval-requests/subjects.ts. The job is not needed, so it is not locked.
      await tx.$queryRaw`SELECT id FROM \`HrCandidate\` WHERE id = ${before.candidateId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM \`HrApplication\` WHERE id = ${before.id} FOR UPDATE`;
      const { application, job } = await loadHrApplicationFor(actor, id, "work", tx);
      if (application.candidateId !== before.candidateId) throw changedMeanwhile();
      const { email: knownEmail } = await tx.hrCandidate.findUniqueOrThrow({ where: { id: application.candidateId }, select: { email: true } });
      // Compared with what the caller was shown, so that the answer is the same for a right and a wrong guess at the stored ones.
      const shown = await hrShownPerson(actor, application, tx);
      const known = { name: shown.name, email: knownEmail, phone: shown.phone || null };
      const person = { name, email, phone: phone || null };
      const facts = { ...details, currentCompany: details.currentCompany || null, currentTitle: details.currentTitle || null, location: details.location || null };
      const changedPerson = (Object.keys(person) as (keyof typeof person)[]).filter((k) => person[k] !== known[k]);
      const changed = [
        ...changedPerson,
        ...(Object.keys(facts) as (keyof typeof facts)[]).filter((k) => facts[k] !== application[k])
      ];
      if (changed.length === 0) return;
      if (changedPerson.length > 0) {
        const elsewhere = may(actor, permissions.HR_CONFIG) ? new Map<string, string[]>() : await hrApplicationsBeyond(tx, workHrJobs(actor), [application.candidateId]);
        if (isHrPersonShared(elsewhere, application)) throw sharedPerson();
        if (changedPerson.includes("email")) await forgetHrCandidateEmailsTx(tx, knownEmail);
        await tx.hrCandidate.update({ where: { id: application.candidateId }, data: { ...person, phoneKey: hrPhoneKey(phone) }, select: { id: true } });
      }
      await tx.hrApplication.update({ where: { id: application.id }, data: facts, select: { id: true } });
      await auditTx(tx, actor.id, "hr.candidate_updated", ENTITY, application.id, { jobId: job.id, candidateId: application.candidateId, changed }, ipOf(actor));
    },
    () => new AppError(409, "Another candidate has this email address. Check it, or ask an HR admin to merge the two.", { code: "HR_APPLICATION_EXISTS" })
  );
  return getHrApplication(actor, id);
}

/** Sent now, so that the recruiter hears when it could not be. */
export async function emailHrApplicant(actor: HrHiringActor, id: string, body: unknown): Promise<HrApplicationView> {
  const { subject: typed, body: message } = hrCandidateEmailSchema.parse(body);
  const subject = typed.replaceAll(/\s+/g, " ");
  const { application, job } = await loadHrApplicationFor(actor, id, "work");
  await assertHrmsModuleEnabled("hiring");
  const { name } = await hrShownPerson(actor, application);
  if (!(await emailHrCandidate(application.candidateId, "hr.candidate_message", { subject, message }, name))) {
    throw new AppError(502, "The email could not be sent. Check the candidate's address and the workspace's email settings, then try again.", { code: "HR_CANDIDATE_EMAIL_FAILED" });
  }
  await recordEmail(application.id, actor.id, { kind: "EMAILED", text: `${subject}\n${message}` }, (tx) => auditTx(tx, actor.id, "hr.candidate_emailed", ENTITY, application.id, { jobId: job.id }, ipOf(actor)));
  return getHrApplication(actor, application.id);
}

/** A draft the recruiter edits. Only the first name, the job, the stage and the days waiting leave this function (D11). */
export async function draftHrApplicantUpdate(actor: HrHiringActor, id: string): Promise<HrCandidateUpdateDraft> {
  const { application, job } = await loadHrApplicationFor(actor, id, "work");
  await assertHrmsModuleEnabled("hiring");
  if (application.status !== "ACTIVE") throw wrongState("Only somebody in progress gets an update.");
  const [settings, person] = await Promise.all([getHrHiringSettings(), hrShownPerson(actor, application)]);
  const stageName = hrStagesOf(job, settings).find((s) => s.id === application.stageId)?.name ?? "";
  return draftHrCandidateUpdate({ firstName: person.name.trim().split(/\s+/)[0] ?? "", jobTitle: job.title, stageName, waitingDays: hrDaysBetween(application.stageAt, new Date()) }, actor.id);
}

/* ---------- The résumé ---------- */

export async function replaceHrResume(actor: HrHiringActor, id: string, resume: { buffer: Buffer; originalName: string }): Promise<HrApplicationView> {
  await loadHrApplicationFor(actor, id, "work");
  await assertHrmsModuleEnabled("hiring");
  const held = await holdHrResume(resume);
  try {
    await hrOrgTransaction(async (tx) => {
      const { application, job } = await lockHrApplicationFor(tx, actor, id, "work");
      const now = new Date();
      await attachHrResumeTx(tx, held, application.id, actor.id, now);
      // Its quotes were from the old file.
      await tx.hrApplication.update({ where: { id: application.id }, data: { evidence: Prisma.DbNull }, select: { id: true } });
      await event(tx, application.id, "FILE_ADDED", actor.id, { at: now });
      await auditTx(tx, actor.id, "hr.resume_replaced", ENTITY, application.id, { jobId: job.id, fileId: held.id }, ipOf(actor));
    });
  } catch (error) {
    await held.discard();
    throw error;
  }
  await held.settle();
  await removeShreddedHrResumes([id]);
  return getHrApplication(actor, id);
}

/** The file, for whoever may read the application. Audited before a byte leaves; if that fails, nothing leaves. */
export async function downloadHrResume(actor: HrHiringActor, id: string): Promise<{ bytes: Buffer; mime: string; fileName: string }> {
  const { application, job, access } = await loadHrApplicationFor(actor, id, "read");
  const resume = await readHrApplicationResume(application.id);
  if (!resume) throw noResume();
  try {
    const { name } = await hrShownPerson(actor, application);
    await auditTx(prisma, actor.id, "hr.resume_opened", ENTITY, application.id, { jobId: job.id, fileId: resume.id }, ipOf(actor));
    const fileName = hrResumeFileName(access.contact ? name : hideHrContact(name), resume.mime);
    return { bytes: resume.buffer, mime: resume.mime, fileName };
  } catch (error) {
    resume.buffer.fill(0);
    throw error;
  }
}

/** Only when a person asks. Kept on the application until the file changes. */
export async function readHrApplicantEvidence(actor: HrHiringActor, id: string): Promise<HrApplicationView> {
  const { application: before } = await loadHrApplicationFor(actor, id, "team");
  await assertHrmsModuleEnabled("hiring");
  const fileOf = async (db: Tx) => (await db.hrCandidateFile.findUnique({ where: { currentKey: before.id }, select: { id: true } }))?.id ?? null;
  const fileId = await fileOf(prisma);
  if (fileId === null) throw noResume();
  const evidence = await readHrResumeEvidence(before.id, actor.id);
  return change(actor, id, "team", async (tx, { application, job }) => {
    // Another file came in while this one was read: these quotes are not from it.
    if ((await fileOf(tx)) !== fileId) throw changedMeanwhile();
    await tx.hrApplication.update({ where: { id: application.id }, data: { evidence: evidence as unknown as Prisma.InputJsonValue }, select: { id: true } });
    await event(tx, application.id, "EVIDENCE_READ", actor.id);
    await auditTx(tx, actor.id, "hr.resume_evidence_read", ENTITY, application.id, { jobId: job.id, fileId }, ipOf(actor));
  });
}

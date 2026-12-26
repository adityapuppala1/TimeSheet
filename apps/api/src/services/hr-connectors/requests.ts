/**
 * Postings, background checks and signatures as people work with them: on a job, an application or an offer; by hand, or through the
 * connected service. Both ways end in the same row with the same history.
 *
 * WHO. A posting: who may see the job sees it, who works on it changes it. A check: only hr:manage with hr:documents:sensitive, for the
 * request, the result and the report; not a recruiter, a hiring manager or an ADMIN. A signature: who may see the offer's pay, because the
 * letter holds it, and to change it who prepares offers. Not allowed to see is the 404 of an unknown id.
 */
import { randomUUID } from "node:crypto";
import {
  hrCheckFinishSchema,
  hrCheckStartSchema,
  hrPostingStartSchema,
  hrServiceFileSchema,
  hrServiceStepSchema,
  hrSignatureStartSchema,
  HR_WORK_MODE_LABELS,
  permissions,
  type HrBackgroundCheckType,
  type HrCheckResult,
  type HrConsentWay,
  type HrServiceItem,
  type HrServiceKind,
  type HrServicePanel,
  type HrServiceStatus,
  type HrServiceStep
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { may } from "../hr-approval-requests/views.js";
import { hrForbidden, loadHrApplicationFor, loadHrJobFor, lockHrApplicationFor, lockHrJob, type HrJobRecord } from "../hr-hiring/access.js";
import { hrStringsOf } from "../hr-hiring/application-views.js";
import { loadHrOfferFor, lockHrOffer } from "../hr-offers/access.js";
import { EMPLOYMENT_TYPES } from "../hr-offers/terms.js";
import { hrOrgPersonOf, hrOrgTransaction, ipOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { hrToday } from "../hr-positions/position-shared.js";
import type { HrSupportUpload } from "../hr-support/files.js";
import { assertHrKeysReady, openHrText, sealHrText } from "../hr-support/seal.js";
import { auditTx } from "../audit.service.js";
import { connectedHrService, errorCodeOfRow } from "./connections.js";
import {
  addHrServiceEvent,
  auditHrService,
  dateOf,
  dayOf,
  endHrServiceTx,
  HR_BY_HAND,
  HR_SERVICE_REQUEST,
  hrServiceChanged,
  hrServiceInvalid,
  hrServiceNotFound,
  hrServiceState,
  hrServiceTaken,
  isOver,
  kindOf,
  lockHrService,
  openKeyOf,
  type HrServiceActor,
  type HrServiceRow,
  type Tx
} from "./core.js";
import { readHrServiceFile, storeHrServiceFile } from "./files.js";
import { withdrawHrConsentTx } from "./life.js";
import { runHrServiceTasks } from "./outbox.js";
import { hrPostedJobHash, hrPostedJobOf, isPostable, mayBeChecked } from "./payload.js";
import type { HrPostedJob } from "./provider.js";
import { dropWaitingHrServiceTx, queueHrServiceTx, queueHrTakeBackTx, type HrServiceTaskAction } from "./queue.js";

/** What the first call of each kind is. */
const FIRST: Record<HrServiceKind, HrServiceTaskAction> = { JOB_BOARD: "PUBLISH", BACKGROUND_CHECK: "REQUEST", E_SIGNATURE: "SEND" };

/* ---------- The job, application or offer it belongs to ---------- */

interface Target {
  jobId: string;
  applicationId: string | null;
  offerId: string | null;
  offerVersion: number | null;
  /** May start and change. */
  act: boolean;
  /** Why nothing can be started now. */
  blocked: string | null;
  job: HrJobRecord;
}

const NOT_IN_PROGRESS = "This person is no longer in progress.";
const mayDoChecks = (actor: HrServiceActor) => may(actor, permissions.HR_MANAGE) && may(actor, permissions.HR_DOCUMENTS_SENSITIVE);

function postingBlocked(job: HrJobRecord): string | null {
  if (isPostable(job)) return null;
  if (job.status === "CLOSED") return "The job is closed. Take it down wherever it is still online.";
  if (job.visibility === "INTERNAL") return "This job is only for people who work here, so it is not posted outside.";
  return job.status === "OPEN" ? "The last day to apply has passed." : "Open the job first.";
}

async function jobTarget(actor: HrServiceActor, id: string): Promise<Target> {
  const { job, access } = await loadHrJobFor(actor, id, "read");
  return { jobId: job.id, applicationId: null, offerId: null, offerVersion: null, act: access.work, blocked: postingBlocked(job), job };
}
async function applicationTarget(actor: HrServiceActor, id: string): Promise<Target> {
  const { application, job } = await loadHrApplicationFor(actor, id, "read");
  if (!mayDoChecks(actor)) throw hrForbidden();
  const blocked = mayBeChecked(application.status) ? null : NOT_IN_PROGRESS;
  return { jobId: job.id, applicationId: application.id, offerId: null, offerVersion: null, act: true, blocked, job };
}
async function offerTarget(actor: HrServiceActor, id: string): Promise<Target> {
  const { offer, job, access } = await loadHrOfferFor(actor, id, "pay");
  const blocked = offer.status === "SENT" || offer.status === "ACCEPTED" ? null : "Send the offer first. Then its letter can be signed.";
  return { jobId: job.id, applicationId: offer.applicationId, offerId: offer.id, offerVersion: offer.version, act: access.prepare, blocked, job };
}
const TARGETS: Record<HrServiceKind, (actor: HrServiceActor, id: string) => Promise<Target>> = { JOB_BOARD: jobTarget, BACKGROUND_CHECK: applicationTarget, E_SIGNATURE: offerTarget };
const targetIdOf = (row: HrServiceRow): string => ({ JOB_BOARD: row.jobId, BACKGROUND_CHECK: row.applicationId ?? "", E_SIGNATURE: row.offerId ?? "" })[kindOf(row)];
const targetWhere = (kind: HrServiceKind, id: string) => ({ kind, ...{ JOB_BOARD: { jobId: id }, BACKGROUND_CHECK: { applicationId: id }, E_SIGNATURE: { offerId: id } }[kind] });

/* ---------- What a panel shows ---------- */

const WORK_TEXT = (job: HrPostedJob) => [job.location, HR_WORK_MODE_LABELS[job.workMode as keyof typeof HR_WORK_MODE_LABELS], EMPLOYMENT_TYPES[job.employmentType]].filter(Boolean).join(", ");
const experienceText = ({ experienceMin: min, experienceMax: max }: HrPostedJob) => (max === null ? `${min} years or more` : `${min} to ${max} years`);
/** What a person pastes into a board: the job's own words, and where to apply. */
export function hrPostingText(job: HrPostedJob): string {
  const parts = [job.title, WORK_TEXT(job), `Experience: ${experienceText(job)}`, job.skills.length > 0 ? `Skills: ${job.skills.join(", ")}` : "", job.description, job.lastDay ? `Apply by ${job.lastDay}.` : "", job.url ? `Apply here: ${job.url}` : ""];
  return parts.filter((p) => p !== "").join("\n\n");
}

interface PanelFacts {
  act: boolean;
  serviceId: string | null;
  /** Of the job as it is now. null for the other kinds. */
  hash: string | null;
}

/** Recorded by hand, or left behind by a service that is no longer connected. */
const followedByHand = (row: HrServiceRow, serviceId: string | null) => row.provider !== serviceId;
const isOutdated = (row: HrServiceRow, facts: PanelFacts) => row.kind === "JOB_BOARD" && row.status === "OPEN" && !followedByHand(row, facts.serviceId) && row.sentHash !== null && row.sentHash !== facts.hash;

function stepsOf(row: HrServiceRow, facts: PanelFacts, hasFile: boolean): HrServiceItem["can"] {
  const byHand = followedByHand(row, facts.serviceId);
  const [open, failed, posting] = [row.status === "OPEN", row.status === "FAILED", row.kind === "JOB_BOARD"];
  const signature = row.kind === "E_SIGNATURE";
  const act = facts.act;
  const mayUpload = !posting && ((byHand && open) || (row.status === "DONE" && (byHand || !hasFile)));
  return {
    again: act && failed && !byHand,
    changes: act && isOutdated(row, facts),
    close: act && posting && open,
    cancel: act && (failed || row.status === "WAITING" || (open && !posting)),
    refresh: act && open && !byHand,
    declined: act && signature && open && byHand,
    withdrawn: act && row.kind === "BACKGROUND_CHECK" && row.consentOn !== null && row.consentWithdrawnOn === null,
    finish: act && row.kind === "BACKGROUND_CHECK" && open && byHand,
    upload: act && mayUpload
  };
}

type FileRow = { requestId: string; id: string; nameEnc: string | null; createdAt: Date };
type EventRow = { requestId: string | null; at: Date; action: string; outcome: string; code: string | null; byId: string | null };

async function itemsOf(rows: ReadonlyArray<HrServiceRow & { noteEnc: string | null }>, facts: PanelFacts, serviceName: string | null): Promise<HrServiceItem[]> {
  const requestId = { in: rows.map((r) => r.id) };
  const [files, events]: [FileRow[], EventRow[]] = await Promise.all([
    prisma.hrServiceFile.findMany({ where: { requestId, shreddedAt: null }, orderBy: { createdAt: "desc" }, select: { requestId: true, id: true, nameEnc: true, createdAt: true } }),
    prisma.hrServiceEvent.findMany({ where: { requestId, action: { not: "FETCH" } }, orderBy: [{ at: "desc" }, { id: "desc" }], take: 200, select: { requestId: true, at: true, action: true, outcome: true, code: true, byId: true } })
  ]);
  const people = await loadHrOrgPeople(prisma, [...rows.flatMap((r) => [r.createdById, r.consentById]), ...events.map((e) => e.byId)]);
  return rows.map((row): HrServiceItem => {
    const file = files.find((f) => f.requestId === row.id);
    const byHand = followedByHand(row, facts.serviceId);
    return {
      id: row.id,
      kind: kindOf(row),
      status: row.status as HrServiceStatus,
      byHand,
      title: byHand ? row.title : (serviceName ?? row.title),
      url: row.url,
      openedOn: dayOf(row.openedOn),
      doneAt: row.doneAt?.toISOString() ?? null,
      createdBy: hrOrgPersonOf(people, row.createdById),
      outdated: isOutdated(row, facts),
      offerVersion: row.offerVersion,
      error: errorCodeOfRow(row.errorCode),
      consent: row.consentOn && { on: dayOf(row.consentOn)!, how: row.consentHow as HrConsentWay, by: hrOrgPersonOf(people, row.consentById), withdrawnOn: dayOf(row.consentWithdrawnOn) },
      checks: hrStringsOf(row.checks) as HrBackgroundCheckType[],
      result: row.result as HrCheckResult | null,
      note: openHrText("HrServiceRequest", row.id, "note", row.noteEnc),
      file: file ? { id: file.id, name: openHrText("HrServiceFile", file.id, "name", file.nameEnc) ?? "file", addedAt: file.createdAt.toISOString() } : null,
      history: events.filter((e) => e.requestId === row.id).map((e) => ({ at: e.at.toISOString(), action: e.action, outcome: e.outcome, code: errorCodeOfRow(e.code), by: hrOrgPersonOf(people, e.byId) }) as HrServiceItem["history"][number]),
      version: row.version,
      can: stepsOf(row, facts, file !== undefined)
    };
  });
}

async function panelOf(kind: HrServiceKind, id: string, target: Target): Promise<HrServicePanel> {
  const [rows, service, job] = await Promise.all([
    prisma.hrServiceRequest.findMany({ where: targetWhere(kind, id), orderBy: [{ createdAt: "desc" }, { id: "desc" }], omit: { noteEnc: false } }),
    connectedHrService(kind),
    kind === "JOB_BOARD" ? hrPostedJobOf(target.job) : null
  ]);
  const facts: PanelFacts = { act: target.act, serviceId: service?.id ?? null, hash: job && hrPostedJobHash(job) };
  return {
    kind,
    items: await itemsOf(rows, facts, service?.name ?? null),
    service: service && { name: service.name, test: service.test },
    posting: job && target.blocked === null ? { text: hrPostingText(job), url: job.url } : null,
    blocked: target.blocked,
    can: { start: target.act && target.blocked === null }
  };
}

export async function getHrServicePanel(actor: HrServiceActor, kind: HrServiceKind, id: string): Promise<HrServicePanel> {
  return panelOf(kind, id, await TARGETS[kind](actor, id));
}

/* ---------- Starting ---------- */

const START = { JOB_BOARD: hrPostingStartSchema, BACKGROUND_CHECK: hrCheckStartSchema, E_SIGNATURE: hrSignatureStartSchema } as const;
type Started = { by: "SERVICE" | "HAND"; title?: string; url?: string; openedOn?: string; checks?: HrBackgroundCheckType[]; consentHow?: HrConsentWay; consentOn?: string };

function assertNotAhead(...days: Array<string | undefined>): void {
  if (days.some((day) => day !== undefined && dateOf(day) > hrToday())) throw hrServiceInvalid("Choose a day that is not in the future.");
}

/** The thing itself, locked, so that it cannot close, be stopped or be erased while this starts. */
async function lockTarget(tx: Tx, actor: HrServiceActor, kind: HrServiceKind, id: string, target: Target): Promise<void> {
  if (kind === "BACKGROUND_CHECK") {
    const { application } = await lockHrApplicationFor(tx, actor, id, "read");
    if (!mayBeChecked(application.status)) throw hrServiceState(NOT_IN_PROGRESS);
    return;
  }
  await lockHrJob(tx, target.jobId);
  if (kind === "E_SIGNATURE") {
    const offer = await lockHrOffer(tx, id);
    if (offer?.version !== target.offerVersion || (offer?.status !== "SENT" && offer?.status !== "ACCEPTED")) throw hrServiceChanged();
  }
}

export async function startHrService(actor: HrServiceActor, kind: HrServiceKind, id: string, body: unknown): Promise<HrServicePanel> {
  const input: Started = START[kind].parse(body);
  const target = await TARGETS[kind](actor, id);
  if (!target.act) throw hrForbidden();
  if (target.blocked !== null) throw hrServiceState(target.blocked);
  assertNotAhead(input.openedOn, input.consentOn);
  const service = input.by === "SERVICE" ? await connectedHrService(kind) : null;
  if (input.by === "SERVICE" && !service) throw hrServiceState("No service is connected. Reload the page, or record it by hand.");
  const provider = service?.id ?? HR_BY_HAND;
  const requestId = randomUUID();
  const { jobId, applicationId, offerId, offerVersion } = target;
  const base = { id: requestId, kind, jobId, applicationId, offerId, offerVersion, provider, title: input.title ?? service!.name.slice(0, 120) };
  await hrOrgTransaction(
    async (tx) => {
      await lockTarget(tx, actor, kind, id, target);
      const now = new Date();
      const row = await tx.hrServiceRequest.create({
        data: {
          ...base,
          status: service ? "WAITING" : "OPEN",
          url: input.url || null,
          openedOn: input.openedOn ? dateOf(input.openedOn) : null,
          openKey: openKeyOf(base),
          createdById: actor.id,
          ...(input.checks ? { checks: input.checks, consentHow: input.consentHow, consentOn: dateOf(input.consentOn!), consentById: actor.id } : {})
        }
      });
      if (service) await queueHrServiceTx(tx, row, FIRST[kind], "1", now);
      else await addHrServiceEvent(tx, { kind, requestId, direction: "HERE", action: "RECORDED", byId: actor.id });
      await auditHrService(tx, actor, "started", row, { provider, ...(input.checks ? { checks: input.checks, consentHow: input.consentHow } : {}) });
    },
    (names) => (names.some((n) => n.includes("openKey")) ? hrServiceTaken() : null)
  );
  if (service) await sendNow(requestId);
  return panelOf(kind, id, target);
}

/** Tried at once, so the person sees what came of it. What takes longer goes on behind the page. */
const WAIT_MS = 4000;
async function sendNow(requestId: string): Promise<void> {
  const work = runHrServiceTasks({ requestId });
  runInBackground(work, "hr-services");
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([work.catch(() => 0), new Promise((resolve) => (timer = setTimeout(resolve, WAIT_MS)))]);
  clearTimeout(timer);
}

/* ---------- The steps after it ---------- */

/** The item with the caller's right to see it. */
async function loadItem(actor: HrServiceActor, kind: HrServiceKind, requestId: string): Promise<{ row: HrServiceRow; target: Target }> {
  const row = await prisma.hrServiceRequest.findUnique({ where: { id: requestId } });
  if (!row || row.id !== requestId || row.kind !== kind) throw hrServiceNotFound();
  try {
    return { row, target: await TARGETS[kind](actor, targetIdOf(row)) };
  } catch (error) {
    // Which id belongs to what is nobody's business who may not see it.
    if (error instanceof AppError && (error.statusCode === 404 || error.statusCode === 403)) throw hrServiceNotFound();
    throw error;
  }
}

async function change(actor: HrServiceActor, kind: HrServiceKind, requestId: string, version: number, step: keyof HrServiceItem["can"], work: (tx: Tx, row: HrServiceRow, facts: PanelFacts, now: Date) => Promise<void>): Promise<HrServicePanel> {
  const { row: seen, target } = await loadItem(actor, kind, requestId);
  const service = await connectedHrService(kind);
  const job = kind === "JOB_BOARD" ? await hrPostedJobOf(target.job) : null;
  const facts: PanelFacts = { act: target.act, serviceId: service?.id ?? null, hash: job && hrPostedJobHash(job) };
  if (!target.act) throw hrForbidden();
  await hrOrgTransaction(
    async (tx) => {
      const row = await lockHrService(tx, requestId);
      if (!row) throw hrServiceNotFound();
      if (row.version !== version) throw hrServiceChanged();
      const hasFile = (await tx.hrServiceFile.count({ where: { requestId, shreddedAt: null } })) > 0;
      if (!stepsOf(row, facts, hasFile)[step]) throw hrServiceState("This can't be done any more. Reload the page to see how it stands.");
      await work(tx, row, facts, new Date());
      await auditHrService(tx, actor, step, row);
    },
    (names) => (names.some((n) => n.includes("openKey")) ? hrServiceTaken() : null)
  );
  if (seen.provider !== HR_BY_HAND) await sendNow(requestId);
  return panelOf(kind, targetIdOf(seen), await TARGETS[kind](actor, targetIdOf(seen)));
}

type StepWork = (tx: Tx, row: HrServiceRow, facts: PanelFacts, now: Date, actor: HrServiceActor) => Promise<void>;
const byHere = (row: HrServiceRow, actor: HrServiceActor, action: "FINISHED" | "DECLINED" | "CANCEL" | "CLOSE" | "AGAIN" | "WITHDRAWN") => ({ kind: row.kind, requestId: row.id, direction: "HERE" as const, action, byId: actor.id });

const STEPS: Record<HrServiceStep, StepWork> = {
  again: async (tx, row, _facts, now, actor) => {
    const blocked = await stillPossible(tx, row);
    if (blocked) throw hrServiceState(blocked);
    await tx.hrServiceRequest.update({ where: { id: row.id }, data: { status: "WAITING", errorCode: null, openKey: openKeyOf(row), version: { increment: 1 } }, select: { id: true } });
    await addHrServiceEvent(tx, byHere(row, actor, "AGAIN"));
    await queueHrServiceTx(tx, row, FIRST[kindOf(row)], `again-${row.version}`, now);
  },
  changes: (tx, row, facts, now) => queueHrServiceTx(tx, row, "UPDATE", `${facts.hash!.slice(0, 16)}-${row.version}`, now),
  close: async (tx, row, facts, now, actor) => {
    if (!followedByHand(row, facts.serviceId)) {
      await queueHrTakeBackTx(tx, row, "CLOSE", `close-${row.version}`, now);
      return;
    }
    await endHrServiceTx(tx, row, "DONE", {}, now);
    await addHrServiceEvent(tx, byHere(row, actor, "CLOSE"));
  },
  cancel: async (tx, row, _facts, now, actor) => {
    await dropWaitingHrServiceTx(tx, [row.id]);
    await endHrServiceTx(tx, row, "CANCELLED", {}, now);
    await addHrServiceEvent(tx, byHere(row, actor, "CANCEL"));
    // Also when that service is no longer connected: then it goes on the list of what a person deletes there.
    if (row.provider !== HR_BY_HAND) await queueHrTakeBackTx(tx, row, "CANCEL", `cancel-${row.version}`, now);
  },
  refresh: (tx, row, _facts, now) => queueHrServiceTx(tx, row, "FETCH", `asked-${Math.floor(now.getTime() / 10_000)}`, now),
  declined: async (tx, row, _facts, now, actor) => {
    await endHrServiceTx(tx, row, "DECLINED", {}, now);
    await addHrServiceEvent(tx, byHere(row, actor, "DECLINED"));
  },
  withdrawn: async (tx, row, _facts, now, actor) => {
    await withdrawHrConsentTx(tx, row, hrToday(), now);
    await addHrServiceEvent(tx, byHere(row, actor, "WITHDRAWN"));
  }
};

/** Sending again makes sense only for what could be started now. */
async function stillPossible(tx: Tx, row: HrServiceRow): Promise<string | null> {
  if (row.kind === "JOB_BOARD") return postingBlocked(await tx.hrJob.findUniqueOrThrow({ where: { id: row.jobId } }));
  if (row.kind === "BACKGROUND_CHECK") {
    const application = await tx.hrApplication.findUnique({ where: { id: row.applicationId ?? "" }, select: { status: true } });
    return application && mayBeChecked(application.status) ? null : NOT_IN_PROGRESS;
  }
  const offer = await tx.hrOffer.findUnique({ where: { id: row.offerId ?? "" }, select: { version: true } });
  return offer?.version === row.offerVersion ? null : "The offer was revised. Send its new letter instead.";
}

export async function stepHrService(actor: HrServiceActor, kind: HrServiceKind, requestId: string, step: HrServiceStep, body: unknown): Promise<HrServicePanel> {
  const { version } = hrServiceStepSchema.parse(body);
  return change(actor, kind, requestId, version, step, (tx, row, facts, now) => STEPS[step](tx, row, facts, now, actor));
}

/** The result of a check somebody else made, recorded by a person. The note is stored encrypted. */
export async function finishHrCheck(actor: HrServiceActor, requestId: string, body: unknown): Promise<HrServicePanel> {
  const input = hrCheckFinishSchema.parse(body);
  if (input.note !== "") assertHrKeysReady();
  return change(actor, "BACKGROUND_CHECK", requestId, input.version, "finish", async (tx, row, _facts, now) => {
    await endHrServiceTx(tx, row, "DONE", { result: input.result, noteEnc: input.note === "" ? null : sealHrText("HrServiceRequest", row.id, "note", input.note) }, now);
    await addHrServiceEvent(tx, byHere(row, actor, "FINISHED"));
  });
}

/* ---------- Files ---------- */

/** The report of a check, or the signed letter. By hand, the signed letter is what finishes it. It never accepts the offer: a person does. */
export async function uploadHrServiceFile(actor: HrServiceActor, kind: HrServiceKind, requestId: string, form: unknown, upload: HrSupportUpload): Promise<HrServicePanel> {
  const version = Number(hrServiceFileSchema.parse(form).version);
  assertHrKeysReady();
  const { row: seen, target } = await loadItem(actor, kind, requestId);
  const facts: PanelFacts = { act: target.act, serviceId: (await connectedHrService(kind))?.id ?? null, hash: null };
  if (!target.act) throw hrForbidden();
  const assertWanted = (row: HrServiceRow, hasFile: boolean) => {
    if (row.version !== version) throw hrServiceChanged();
    if (!stepsOf(row, facts, hasFile).upload) throw hrServiceState("No file can be added here now.");
  };
  // Refused before the file is stored, and once more with it.
  const hadFile = (await prisma.hrServiceFile.count({ where: { requestId, shreddedAt: null } })) > 0;
  assertWanted(seen, hadFile);
  await storeHrServiceFile(requestId, upload, async (tx, row, now) => {
    assertWanted(row, hadFile);
    if (kind === "E_SIGNATURE" && !isOver(row)) await endHrServiceTx(tx, row, "DONE", {}, now);
    else await tx.hrServiceRequest.update({ where: { id: row.id }, data: { errorCode: null, version: { increment: 1 } }, select: { id: true } });
    await addHrServiceEvent(tx, { kind, requestId, direction: "HERE", action: "FILE", byId: actor.id });
    await auditHrService(tx, actor, "file_added", row);
  });
  return panelOf(kind, targetIdOf(seen), target);
}

/** On record before anything is sent. */
export async function openHrServiceFile(actor: HrServiceActor, kind: HrServiceKind, requestId: string): Promise<{ bytes: Buffer; mime: string; name: string }> {
  const { row } = await loadItem(actor, kind, requestId);
  if ((await prisma.hrServiceFile.count({ where: { requestId, shreddedAt: null } })) === 0) throw hrServiceNotFound();
  await auditTx(prisma, actor.id, "hr.service_file_opened", HR_SERVICE_REQUEST, row.id, { kind, jobId: row.jobId, applicationId: row.applicationId, offerId: row.offerId }, ipOf(actor));
  const opened = await readHrServiceFile(requestId);
  if (!opened) throw hrServiceNotFound();
  return opened;
}

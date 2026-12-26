/**
 * Preparing an offer (programme phase 4 D13 to D20): the draft, its submission, and a new version of one that went out. Sending and
 * what follows are in sending.ts, the answer in answers.ts.
 *
 * LOCKS: the job, the person, the application, the offer (access.ts), then the approval request. Every write names the row version its
 * caller saw. The company's name is read before the transaction: the control plane is never asked while rows are locked.
 * Audits hold ids, codes, versions, statuses and field names: never a name, a date, a letter or a pay figure.
 */
import { isDeepStrictEqual } from "node:util";
import { stopHrSignaturesTx } from "../hr-connectors/life.js";
import type { Prisma } from "@prisma/client";
import {
  hrOfferAdviceSchema,
  hrOfferCreateSchema,
  hrOfferSeenSchema,
  hrOfferUpdateSchema,
  type EmploymentTypeKey,
  type HrApplicationOffers,
  type HrOfferCreateInput,
  type HrOfferOptions,
  type HrOfferView
} from "@timesheet/shared";
import { randomUUID } from "node:crypto";
import { prisma } from "../../config/prisma.js";
import { getHrKeyRing } from "../../utils/hr-crypto.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { auditTx } from "../audit.service.js";
import { openHrApproval, tellHrApproval, withdrawHrApproval, type HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import type { HrViewer } from "../hr-approval-requests/views.js";
import { hrForbidden, loadHrApplicationFor, type HrApplicationRecord, type HrJobRecord } from "../hr-hiring/access.js";
import { hrHiringAiOn } from "../hr-hiring/ai/index.js";
import { hrCompanyName } from "../hr-hiring/company.js";
import { HR_DAY_MS } from "../hr-hiring/job-shared.js";
import { hrShownPerson } from "../hr-hiring/shown-person.js";
import { addHrApplicationEvent } from "../hr-hiring/timeline.js";
import { getHrInterviewOfferSettings } from "../hr-interviews/settings.js";
import { HR_ORG_PERSON_WHERE, hrOrgTransaction, ipOf } from "../hr-organisation/org-shared.js";
import { hrToday, nextHrCodes } from "../hr-positions/position-shared.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { hrOfferExists, hrOfferState, hrOfferVersionOf, loadHrApplicationToOffer, loadHrOfferFor, lockHrOfferFor, lockHrOfferParties, type HrOfferContext, type HrOfferVersionRecord } from "./access.js";
import { addHrOfferEvent, noteHrOfferEdit } from "./approval.js";
import { isWithinHrBudget } from "./checks.js";
import { tellHrOfferAdvice } from "./notices.js";
import { openHrBudget, openHrOfferVersion, sealHrLetter, sealHrPay } from "./secrets.js";
import { assertHrOfferTerms, assertHrTypedTexts, dateOfDay, dayOfDate, freezeHrLetter, hrLetterValues, isHrPdfText, termsOfVersion } from "./terms.js";
import { getHrApplicationOffers, getHrOffer } from "./views.js";

type Tx = Prisma.TransactionClient;
const ENTITY = "HrOffer";

const onOpenKey = (names: string[]) => (names.some((n) => n.includes("openKey")) ? hrOfferExists() : null);

/** Everything that carries an offer forward needs somebody in progress on a job that is not closed. */
export function assertHrOfferable(application: Pick<HrApplicationRecord, "status">, job: Pick<HrJobRecord, "status">): void {
  if (application.status !== "ACTIVE") throw hrOfferState("Only somebody in progress can get an offer.");
  if (job.status !== "OPEN" && job.status !== "ON_HOLD") throw hrOfferState("This job is not open, so nobody can be hired into it.");
}

/** The version's columns. The pay and the letter are sealed under the version's own id. */
const versionData = (input: HrOfferCreateInput) => ({
  letterName: input.letterName,
  designation: input.designation,
  gradeId: input.gradeId,
  joiningDate: dateOfDay(input.joiningDate),
  siteId: input.siteId,
  managerId: input.managerId,
  employmentType: input.employmentType,
  contractEndsOn: input.contractEndsOn === null ? null : dateOfDay(input.contractEndsOn),
  expiresOn: dateOfDay(input.expiresOn)
});

const sealed = (versionId: string, input: Pick<HrOfferCreateInput, "pay" | "letter">) => ({ payEnc: sealHrPay(versionId, input.pay), letterEnc: sealHrLetter(versionId, { body: input.letter }) });

/* ---------- The draft ---------- */

export async function createHrOffer(actor: HrHiringActor, applicationId: string, body: unknown): Promise<HrOfferView> {
  const input = hrOfferCreateSchema.parse(body);
  const before = await loadHrApplicationToOffer(actor, applicationId);
  await assertHrmsModuleEnabled("hiring");
  getHrKeyRing();
  assertHrTypedTexts(input);
  const id = await hrOrgTransaction(async (tx) => {
    await lockHrOfferParties(tx, { jobId: before.job.id, candidateId: before.application.candidateId, applicationId: before.application.id });
    const { application, job } = await loadHrApplicationToOffer(actor, applicationId, tx);
    assertHrOfferable(application, job);
    if ((await tx.hrOffer.count({ where: { openKey: application.id } })) > 0) throw hrOfferExists();
    const data = versionData(input);
    await assertHrOfferTerms(tx, data);
    const requisition = await tx.hrRequisition.findUnique({ where: { id: job.requisitionId }, select: { positionId: true } });
    const [code] = await nextHrCodes(tx, "OFFER");
    const now = new Date();
    const offer = await tx.hrOffer.create({
      data: {
        code,
        applicationId: application.id,
        candidateId: application.candidateId,
        jobId: job.id,
        departmentId: job.departmentId,
        positionId: requisition?.positionId ?? null,
        openKey: application.id,
        status: "DRAFT",
        expiresOn: data.expiresOn,
        preparedById: actor.id
      },
      select: { id: true, version: true }
    });
    const versionId = randomUUID();
    await tx.hrOfferVersion.create({ data: { id: versionId, offerId: offer.id, version: offer.version, ...data, ...sealed(versionId, input) }, select: { id: true } });
    await addHrOfferEvent(tx, offer, "CREATED", actor.id, now);
    await auditTx(tx, actor.id, "hr.offer_created", ENTITY, offer.id, { code, applicationId: application.id, jobId: job.id, status: "DRAFT" }, ipOf(actor));
    return offer.id;
  }, onOpenKey);
  return getHrOffer(actor, id);
}

/** Field names only. */
async function changedFields(tx: Tx, version: HrOfferVersionRecord, data: ReturnType<typeof versionData>, input: HrOfferCreateInput): Promise<string[]> {
  const stored = await openHrOfferVersion(version.id, tx);
  return [
    ...(Object.keys(data) as (keyof typeof data)[]).filter((k) => !isDeepStrictEqual(data[k], version[k])),
    ...(isDeepStrictEqual(stored?.pay, input.pay) ? [] : ["pay"]),
    ...(stored?.letter.body === input.letter ? [] : ["letter"])
  ];
}

/** One change of an offer under its locks. */
async function change(actor: HrHiringActor, id: string, seen: number, work: (tx: Tx, context: HrOfferContext) => Promise<void>): Promise<HrOfferView> {
  await hrOrgTransaction(async (tx) => work(tx, await lockHrOfferFor(tx, actor, id, seen)), onOpenKey);
  return getHrOffer(actor, id);
}

export async function updateHrOffer(actor: HrHiringActor, id: string, body: unknown): Promise<HrOfferView> {
  const { seen, ...input } = hrOfferUpdateSchema.parse(body);
  await loadHrOfferFor(actor, id, "prepare");
  await assertHrmsModuleEnabled("hiring");
  getHrKeyRing();
  assertHrTypedTexts(input);
  return change(actor, id, seen, async (tx, { offer, application, job }) => {
    if (offer.status !== "DRAFT") throw hrOfferState("Only a draft can be changed. Take the approval back, or make a new version.");
    assertHrOfferable(application, job);
    const version = await hrOfferVersionOf(tx, offer);
    const data = versionData(input);
    await assertHrOfferTerms(tx, data);
    const changed = await changedFields(tx, version, data, input);
    if (changed.length === 0) return;
    await tx.hrOfferVersion.update({ where: { id: version.id }, data: { ...data, ...sealed(version.id, input) }, select: { id: true } });
    await tx.hrOffer.update({ where: { id: offer.id }, data: { expiresOn: data.expiresOn, seen: { increment: 1 }, updatedById: actor.id }, select: { id: true } });
    await noteHrOfferEdit(tx, offer, actor.id, new Date());
    await auditTx(tx, actor.id, "hr.offer_updated", ENTITY, offer.id, { code: offer.code, version: offer.version, changed }, ipOf(actor));
  });
}

/* ---------- Submitting ---------- */

/** D20: within the requisition's range, else, without one in the same currency, what the requisition itself was. */
async function offerInBudget(tx: Tx, job: HrJobRecord, pay: HrOfferCreateInput["pay"]): Promise<boolean> {
  const within = isWithinHrBudget(pay, await openHrBudget(job.requisitionId, tx));
  if (within !== null) return within;
  return (await tx.hrRequisition.findUnique({ where: { id: job.requisitionId }, select: { inBudget: true } }))?.inBudget ?? false;
}

/** Freezes the version: the terms, the pay and the letter as it reads today. */
export async function submitHrOffer(actor: HrHiringActor, id: string, body: unknown): Promise<HrOfferView> {
  const { seen } = hrOfferSeenSchema.parse(body);
  await loadHrOfferFor(actor, id, "prepare");
  await assertHrmsModuleEnabled("hiring");
  getHrKeyRing();
  const company = await hrCompanyName();
  let requestId: string | null = null;
  const view = await change(actor, id, seen, async (tx, { offer, application, job }) => {
    if (offer.status !== "DRAFT") throw hrOfferState("Only a draft can be submitted.");
    assertHrOfferable(application, job);
    const version = await hrOfferVersionOf(tx, offer);
    await assertHrOfferTerms(tx, { ...termsOfVersion(version), expiresOn: version.expiresOn });
    const stored = (await openHrOfferVersion(version.id, tx))!;
    assertHrTypedTexts({ letterName: version.letterName, designation: version.designation, pay: stored.pay, letter: stored.letter.body });
    const parts = freezeHrLetter(stored.letter.body, await hrLetterValues(tx, offer, version, stored.pay, { company, senderId: actor.id }));
    const now = new Date();
    const { offerApproval } = await getHrInterviewOfferSettings(tx);
    const status = offerApproval ? "PENDING" : "APPROVED";
    await tx.hrOfferVersion.update({ where: { id: version.id }, data: { letterEnc: sealHrLetter(version.id, { body: stored.letter.body, parts }), submittedAt: now, submittedById: actor.id }, select: { id: true } });
    await tx.hrOffer.update({ where: { id: offer.id }, data: { status, seen: { increment: 1 }, updatedById: actor.id }, select: { id: true } });
    await addHrOfferEvent(tx, offer, "SUBMITTED", actor.id, now);
    if (offerApproval) requestId = await openHrApproval(tx, { kind: "OFFER", subjectId: offer.id, ownerId: actor.id, departmentId: offer.departmentId, inBudget: await offerInBudget(tx, job, stored.pay) }, actor);
    await auditTx(tx, actor.id, "hr.offer_submitted", ENTITY, offer.id, { code: offer.code, version: offer.version, from: "DRAFT", to: status }, ipOf(actor));
  });
  if (requestId !== null) tellHrApproval(requestId, actor.id);
  return view;
}

/** Possible while the module is off (D1). */
export async function withdrawHrOfferApproval(actor: HrHiringActor, id: string, body: unknown): Promise<HrOfferView> {
  const { seen } = hrOfferSeenSchema.parse(body);
  return change(actor, id, seen, async (tx, { offer }) => {
    if (offer.status !== "PENDING" || !(await withdrawHrApproval(tx, "OFFER", offer.id, actor))) throw hrOfferState("This offer is not waiting for approval.");
    await auditTx(tx, actor.id, "hr.offer_approval_withdrawn", ENTITY, offer.id, { code: offer.code, version: offer.version, from: "PENDING", to: "DRAFT" }, ipOf(actor));
  });
}

const REVISABLE = ["APPROVED", "SENT", "DECLINED", "EXPIRED"];

/** A draft of the next version, with the same terms, pay and letter. The candidate's link stops with this commit. */
export async function reviseHrOffer(actor: HrHiringActor, id: string, body: unknown): Promise<HrOfferView> {
  const { seen } = hrOfferSeenSchema.parse(body);
  await loadHrOfferFor(actor, id, "prepare");
  await assertHrmsModuleEnabled("hiring");
  getHrKeyRing();
  return change(actor, id, seen, async (tx, { offer, application, job }) => {
    if (!REVISABLE.includes(offer.status)) throw hrOfferState("This offer cannot be revised now.");
    assertHrOfferable(application, job);
    // A closed one gave its place back, and another offer may have it.
    if (offer.openKey === null && (await tx.hrOffer.count({ where: { openKey: application.id } })) > 0) throw hrOfferExists();
    const { id: oldId, ...old } = await hrOfferVersionOf(tx, offer);
    const { pay, letter } = (await openHrOfferVersion(oldId, tx))!;
    // One that was declined or expired says so already.
    if (old.outcome === null) await tx.hrOfferVersion.update({ where: { id: oldId }, data: { outcome: "WITHDRAWN" }, select: { id: true } });
    await stopHrSignaturesTx(tx, offer.id);
    const next = { id: offer.id, version: offer.version + 1 };
    const versionId = randomUUID();
    const expiresOn = offer.expiresOn;
    await tx.hrOfferVersion.create({
      data: { ...old, id: versionId, version: next.version, createdAt: undefined, updatedAt: undefined, expiresOn, submittedAt: null, submittedById: null, sentAt: null, outcome: null, ...sealed(versionId, { pay, letter: letter.body }) },
      select: { id: true }
    });
    await tx.hrOffer.update({
      where: { id: offer.id },
      data: {
        status: "DRAFT",
        version: next.version,
        openKey: application.id,
        tokenHash: null,
        sentAt: null,
        openedAt: null,
        answeredAt: null,
        answerIpHash: null,
        recordedById: null,
        recordedHow: null,
        declineReason: null,
        declineNote: null,
        seen: { increment: 1 },
        updatedById: actor.id
      },
      select: { id: true }
    });
    await addHrOfferEvent(tx, next, "REVISED", actor.id, new Date());
    await auditTx(tx, actor.id, "hr.offer_revised", ENTITY, offer.id, { code: offer.code, version: next.version, from: offer.status, to: "DRAFT" }, ipOf(actor));
  });
}

/* ---------- The form, and the hiring manager's word ---------- */

export async function getHrOfferOptions(viewer: HrViewer, applicationId: string): Promise<HrOfferOptions> {
  const { application, job } = await loadHrApplicationToOffer(viewer, applicationId);
  const NAMED = { id: true, name: true } as const;
  const BY_NAME = [{ name: "asc" as const }, { id: "asc" as const }];
  const [settings, person, requisition, designations, grades, sites, budget, ai, department, manager] = await Promise.all([
    getHrInterviewOfferSettings(),
    hrShownPerson(viewer, application),
    prisma.hrRequisition.findUnique({ where: { id: job.requisitionId }, select: { positionId: true, siteId: true } }),
    prisma.hrDesignation.findMany({ where: { archivedAt: null }, orderBy: BY_NAME, select: { name: true, gradeId: true } }),
    prisma.hrGrade.findMany({ where: { archivedAt: null }, orderBy: [{ rank: "asc" }, { id: "asc" }], select: NAMED }),
    prisma.attendanceSite.findMany({ where: { enabled: true }, orderBy: BY_NAME, select: NAMED }),
    openHrBudget(job.requisitionId),
    hrHiringAiOn(),
    prisma.hrDepartment.findUnique({ where: { id: job.departmentId }, select: NAMED }),
    prisma.user.findFirst({ where: { id: job.hiringManagerId, ...HR_ORG_PERSON_WHERE }, select: NAMED })
  ]);
  const position = requisition?.positionId ? await prisma.hrPosition.findUnique({ where: { id: requisition.positionId }, select: { title: true } }) : null;
  return {
    suggested: {
      letterName: isHrPdfText(person.name) ? person.name : "",
      designation: position?.title ?? job.title,
      siteId: sites.find((s) => s.id === requisition?.siteId)?.id ?? null,
      employmentType: job.employmentType as EmploymentTypeKey,
      expiresOn: dayOfDate(new Date(hrToday().getTime() + settings.offerDays * HR_DAY_MS)),
      managerId: manager?.id ?? null,
      manager,
      department: department ?? { id: job.departmentId, name: "Removed" }
    },
    designations,
    grades,
    sites,
    templates: settings.offerTemplates.map((t) => ({ ...t })),
    currency: settings.currency,
    minBasicPercent: settings.minBasicPercent,
    budget,
    companyName: await hrCompanyName(),
    aiWording: ai.wording
  };
}

/** The hiring manager recommends an offer: a note on the timeline, and a word to the recruiter. No pay, no record of its own. */
export async function adviseHrOffer(actor: HrHiringActor, applicationId: string, body: unknown): Promise<HrApplicationOffers> {
  const { text } = hrOfferAdviceSchema.parse(body);
  const { job: before } = await loadHrApplicationFor(actor, applicationId, "read");
  if (before.hiringManagerId !== actor.id) throw hrForbidden();
  await assertHrmsModuleEnabled("hiring");
  const job = await hrOrgTransaction(async (tx) => {
    const seen = await loadHrApplicationFor(actor, applicationId, "read", tx);
    await lockHrOfferParties(tx, { jobId: seen.job.id, candidateId: seen.application.candidateId, applicationId: seen.application.id });
    const { application, job } = await loadHrApplicationFor(actor, applicationId, "read", tx);
    if (job.hiringManagerId !== actor.id) throw hrForbidden();
    assertHrOfferable(application, job);
    if ((await tx.hrOffer.count({ where: { openKey: application.id } })) > 0) throw hrOfferExists("An offer is being prepared already.");
    await addHrApplicationEvent(tx, application.id, "OFFER_ADVICE", actor.id, text);
    await auditTx(tx, actor.id, "hr.offer_advised", "HrApplication", application.id, { jobId: job.id }, ipOf(actor));
    return job;
  });
  runInBackground(tellHrOfferAdvice(job, applicationId, actor.id), "hr-offers");
  return getHrApplicationOffers(actor, applicationId);
}

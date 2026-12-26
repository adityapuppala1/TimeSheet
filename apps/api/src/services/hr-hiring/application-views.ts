/**
 * Applications as the API shows them (programme phase 3 D3, D7). Every answer about an application is built here.
 *
 * A hiring manager who is neither the recruiter nor HR gets no contact details in ANY of it: `contact`, `expectedPay` and
 * `privacy.eraseOn` are null, possible duplicates (which say "same phone") are left out, texts written to the candidate or about
 * what they sent are null, and every other typed text goes through hideHrContact. There is no score, count of matches or rank.
 * The name and phone come from shown-person.ts, never straight from the person's row.
 */
import type { Prisma } from "@prisma/client";
import {
  permissions,
  type HrApplicationCard,
  type HrApplicationEventKind,
  type HrApplicationEventView,
  type HrApplicationStatus,
  type HrApplicationView,
  type HrJobStatus,
  type HrPipelineStage,
  type HrResumeEvidence
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { decryptHrField, hrKeyRingConfigured } from "../../utils/hr-crypto.js";
import { may, type HrViewer } from "../hr-approval-requests/views.js";
import { maySeeHrOfferPay } from "../hr-offers/access.js";
import { hrArrangedApplications } from "../hr-offers/around.js";
import { hrCardSteps } from "../hr-offers/card-steps.js";
import { hrOrgPersonOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";
import { contactHrJobs, hrApplicationsOf, hrJobAccessOf, visibleHrJobs, type HrApplicationRecord, type HrJobAccess, type HrJobRecord } from "./access.js";
import { hrHiringAiOn } from "./ai/index.js";
import { hrEraseDueOn } from "./erase-rules.js";
import { hrResumeFileName } from "./files.js";
import { hrDaysBetween, hrStagesOf, isHrWaiting } from "./job-shared.js";
import { hideHrContact } from "./redact.js";
import { getHrHiringSettings, hrSourceNamed, type HrHiringSettings } from "./settings.js";
import { hrApplicationsBeyond, hrShownPeople, hrShownPerson, isHrPersonShared } from "./shown-person.js";
import { hrTextWithoutPay } from "./timeline.js";

export const hrStringsOf = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);

/* ---------- Possible duplicates ---------- */

interface Duplicate {
  candidateId: string;
  name: string;
  applicationId: string;
}

/**
 * Candidate id -> other people with the same phone, each with an application whose contact details the viewer may see. Without those
 * whose stored phone the viewer is not shown (shown-person.ts), on either side: a hint would confirm it.
 */
async function duplicatesOf(viewer: HrViewer, candidateIds: readonly string[]): Promise<Map<string, Duplicate[]>> {
  const own = await prisma.hrCandidate.findMany({ where: { id: { in: [...candidateIds] }, phoneKey: { not: null } }, select: { id: true, phoneKey: true } });
  if (own.length === 0) return new Map();
  const others = await prisma.hrCandidate.findMany({ where: { phoneKey: { in: own.flatMap((c) => c.phoneKey ?? []) }, erasedAt: null }, select: { id: true, name: true, phoneKey: true } });
  if (others.length < 2) return new Map();
  const scope = await hrApplicationsOf(contactHrJobs(viewer));
  const beyond = await hrApplicationsBeyond(prisma, contactHrJobs(viewer), others.map((o) => o.id));
  const rows = await prisma.hrApplication.findMany({ where: { AND: [scope, { candidateId: { in: others.map((o) => o.id) } }] }, orderBy: [{ appliedAt: "desc" }, { id: "asc" }], select: { id: true, candidateId: true } });
  const applications = rows.filter((a) => !isHrPersonShared(beyond, a));
  return new Map(
    own.map((candidate) => [
      candidate.id,
      others
        .filter((o) => o.id !== candidate.id && o.phoneKey === candidate.phoneKey)
        .flatMap((o) => applications.filter((a) => a.candidateId === o.id).slice(0, 1).map((a) => ({ candidateId: o.id, name: o.name, applicationId: a.id })))
    ])
  );
}

/* ---------- Cards ---------- */

export const hrHeadlineOf = (a: { currentTitle: string | null; currentCompany: string | null }) => {
  if (a.currentTitle && a.currentCompany) return `${a.currentTitle} at ${a.currentCompany}`;
  return a.currentTitle ?? a.currentCompany;
};

export interface HrCardContext {
  jobs: ReadonlyMap<string, HrJobRecord>;
  settings: HrHiringSettings;
  now: Date;
}

/** Cards in the order of `rows`. Every row's job is in `ctx.jobs`, and the viewer may read it. */
export async function hrApplicationCards(viewer: HrViewer, rows: readonly HrApplicationRecord[], ctx: HrCardContext): Promise<HrApplicationCard[]> {
  if (rows.length === 0) return [];
  const accessOf = (r: HrApplicationRecord) => hrJobAccessOf(viewer, ctx.jobs.get(r.jobId)!);
  const people = await hrShownPeople(viewer, rows);
  const mayCompare = (r: HrApplicationRecord) => accessOf(r).contact && !people.get(r.id)?.shared;
  const duplicates = await duplicatesOf(viewer, rows.filter(mayCompare).map((r) => r.candidateId));
  const ids = rows.map((r) => r.id);
  const [arranged, steps] = await Promise.all([hrArrangedApplications(prisma, ctx.now, ids), hrCardSteps(ids, ctx.now)]);
  return rows.map((r) => {
    const contact = accessOf(r).contact;
    const name = people.get(r.id)?.name ?? "";
    const headline = hrHeadlineOf(r);
    const stage = hrStagesOf(ctx.jobs.get(r.jobId)!, ctx.settings).find((s) => s.id === r.stageId);
    return {
      id: r.id,
      candidateId: r.candidateId,
      name: contact ? name : hideHrContact(name),
      headline: contact ? headline : hideHrContact(headline),
      experienceYears: r.experienceYears,
      noticeDays: r.noticeDays,
      stageId: r.stageId,
      status: r.status as HrApplicationStatus,
      source: hrSourceNamed(ctx.settings, r.source),
      appliedAt: r.appliedAt.toISOString(),
      stageDays: hrDaysBetween(r.stageAt, ctx.now),
      waiting: isHrWaiting(r, stage, ctx.now, arranged),
      possibleDuplicate: mayCompare(r) && (duplicates.get(r.candidateId) ?? []).length > 0,
      nextStep: steps.get(r.id) ?? null
    };
  });
}

/* ---------- One application ---------- */

/** Texts that repeat what was sent, or a message to the candidate: contact details by nature, so never shown without `contact`. */
const CONTACT_TEXT: readonly string[] = ["APPLIED", "APPLIED_AGAIN", "EMAILED", "MERGED"];

type EventRow = Prisma.HrApplicationEventGetPayload<object>;

/** What the application gave differently from the stored person: its being there or not would confirm a guess (shown-person.ts). */
const isDifference = (event: EventRow) => event.kind === "APPLIED" || (event.kind === "APPLIED_AGAIN" && event.byId === null);

function eventText(event: EventRow, contact: boolean, shared: boolean, offerPay: boolean): string | null {
  if (shared && isDifference(event)) return null;
  const text = offerPay ? event.text : hrTextWithoutPay(event.kind, event.text);
  if (contact) return text;
  return CONTACT_TEXT.includes(event.kind) ? null : hideHrContact(text);
}

async function timelineOf(applicationId: string, stages: readonly HrPipelineStage[], contact: boolean, shared: boolean, offerPay: boolean): Promise<HrApplicationEventView[]> {
  const events = await prisma.hrApplicationEvent.findMany({ where: { applicationId }, orderBy: [{ at: "desc" }, { id: "desc" }] });
  const people = await loadHrOrgPeople(prisma, events.map((e) => e.byId));
  const nameOf = (id: string | null) => (id === null ? null : (stages.find((s) => s.id === id)?.name ?? "Removed stage"));
  return events.map((e) => ({
    id: e.id,
    kind: e.kind as HrApplicationEventKind,
    at: e.at.toISOString(),
    by: hrOrgPersonOf(people, e.byId),
    from: nameOf(e.fromStageId),
    to: e.kind === "APPLIED" ? null : nameOf(e.toStageId),
    text: eventText(e, contact, shared, offerPay)
  }));
}

/** Only for the job's recruiter and hr:config, and for the person's own export. A row whose key is gone shows none. */
export async function hrExpectedPayOf(applicationId: string): Promise<string | null> {
  const row = await prisma.hrApplication.findUnique({ where: { id: applicationId }, select: { expectedPayEnc: true } });
  if (!row?.expectedPayEnc || !hrKeyRingConfigured()) return null;
  return decryptHrField(row.expectedPayEnc, { orgId: requireTenantContext().orgId, entity: "HrApplication", id: applicationId, field: "expectedPay" });
}

async function otherApplicationsOf(viewer: HrViewer, application: HrApplicationRecord): Promise<HrApplicationView["otherApplications"]> {
  const scope = await hrApplicationsOf(visibleHrJobs(viewer));
  const rows = await prisma.hrApplication.findMany({
    where: { AND: [scope, { candidateId: application.candidateId, id: { not: application.id } }] },
    orderBy: [{ appliedAt: "desc" }, { id: "asc" }],
    select: { id: true, jobId: true, status: true, appliedAt: true }
  });
  const jobs = await prisma.hrJob.findMany({ where: { id: { in: rows.map((r) => r.jobId) } }, select: { id: true, code: true, title: true } });
  return rows.map((r) => {
    const job = jobs.find((j) => j.id === r.jobId);
    return { id: r.id, job: job ? `${job.code} ${job.title}` : "", status: r.status as HrApplicationStatus, appliedAt: r.appliedAt.toISOString() };
  });
}

interface CanFacts {
  viewer: HrViewer;
  access: HrJobAccess;
  application: HrApplicationRecord;
  job: HrJobRecord;
  moduleOn: boolean;
  ai: { evidence: boolean; update: boolean };
  hasResume: boolean;
  hasDuplicates: boolean;
}

/** Rejecting, withdrawing, erasing and exporting stay possible while the module is off (D1). */
function canOf({ viewer, access, application, job, moduleOn, ai, hasResume, hasDuplicates }: CanFacts): HrApplicationView["can"] {
  const active = application.status === "ACTIVE";
  const works = access.work && moduleOn;
  const config = may(viewer, permissions.HR_CONFIG);
  return {
    move: moduleOn && ((active && access.team) || (application.status === "HIRED" && access.work && job.status !== "CLOSED")),
    reject: active && access.work,
    reopen: works && !active && application.status !== "HIRED" && job.status !== "CLOSED",
    withdraw: active && access.work,
    note: moduleOn && access.team,
    email: works,
    edit: works,
    addFile: works && hrKeyRingConfigured(),
    readEvidence: moduleOn && access.team && ai.evidence && hasResume,
    draftUpdate: works && active && ai.update,
    merge: config && moduleOn && hasDuplicates,
    erase: config,
    exportData: config
  };
}

export async function hrApplicationView(viewer: HrViewer, { application, job, access }: { application: HrApplicationRecord; job: HrJobRecord; access: HrJobAccess }): Promise<HrApplicationView> {
  const [settings, moduleOn, ai, person] = await Promise.all([getHrHiringSettings(), isHrmsModuleOn("hiring"), hrHiringAiOn(), hrShownPerson(viewer, application)]);
  const now = new Date();
  const stages = hrStagesOf(job, settings);
  const { contact } = access;
  const shown = (text: string | null): string => (contact ? (text ?? "") : hideHrContact(text ?? ""));
  const [[card], candidate, resume, timeline, people, expectedPay, otherApplications, duplicates, eraseOn] = await Promise.all([
    hrApplicationCards(viewer, [application], { jobs: new Map([[job.id, job]]), settings, now }),
    prisma.hrCandidate.findUnique({ where: { id: application.candidateId }, select: { talentPool: true, ...(contact ? { email: true } : {}) } }),
    prisma.hrCandidateFile.findUnique({ where: { currentKey: application.id }, select: { id: true, mime: true, sizeBytes: true } }),
    timelineOf(application.id, stages, contact, person.shared, maySeeHrOfferPay(viewer, job)),
    loadHrOrgPeople(prisma, [application.referredById, application.rejectedById]),
    access.pay ? hrExpectedPayOf(application.id) : null,
    otherApplicationsOf(viewer, application),
    contact && !person.shared ? duplicatesOf(viewer, [application.candidateId]) : new Map<string, Duplicate[]>(),
    contact ? hrEraseDueOn(prisma, application.candidateId, settings) : null
  ]);
  const possibleDuplicates = duplicates.get(application.candidateId) ?? [];
  const answers = (Array.isArray(application.answers) ? application.answers : []) as Array<{ question: string; answer: string }>;
  return {
    ...card,
    job: { id: job.id, code: job.code, title: job.title, status: job.status as HrJobStatus, stages, skills: hrStringsOf(job.skills) },
    contact: contact ? { email: candidate?.email ?? "", phone: person.phone } : null,
    currentCompany: shown(application.currentCompany),
    currentTitle: shown(application.currentTitle),
    location: shown(application.location),
    expectedPay,
    answers: answers.map(({ question, answer }) => ({ question, answer: shown(answer) })),
    referral: application.referredById === null ? null : { by: hrOrgPersonOf(people, application.referredById), relationship: shown(application.referralRelationship), note: shown(application.referralNote) },
    rejection:
      application.status === "REJECTED" && application.rejectedAt !== null
        ? {
            reason: settings.rejectionReasons.find((r) => r.id === application.rejectionReasonId)?.name ?? "Removed reason",
            at: application.rejectedAt.toISOString(),
            by: hrOrgPersonOf(people, application.rejectedById)
          }
        : null,
    resume: resume && { id: resume.id, fileName: hrResumeFileName(card.name, resume.mime), sizeBytes: resume.sizeBytes, mime: resume.mime },
    resumeRefused: application.resumeRefused && resume === null,
    evidence: application.evidence as HrResumeEvidence | null,
    timeline,
    otherApplications,
    possibleDuplicates,
    // Their latest word, given with any application: the person's row alone holds it.
    privacy: { noticeAcceptedAt: application.noticeAcceptedAt?.toISOString() ?? null, keepForOtherJobs: candidate?.talentPool ?? false, eraseOn },
    can: canOf({ viewer, access, application, job, moduleOn, ai, hasResume: resume !== null, hasDuplicates: possibleDuplicates.length > 0 })
  };
}

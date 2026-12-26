/** Phase 3 on top of hr-hiring-world.ts: an approved requisition, a job's form, an application's rows. */
import { randomUUID } from "node:crypto";
import { HR_DEFAULT_PRIVACY_NOTICE, HR_DEFAULT_REJECTION_REASONS, HR_DEFAULT_STAGES } from "@timesheet/shared";
import { ctx, ENG } from "./hr-hiring-world.js";

export const DAY = 24 * 60 * 60 * 1000;
export const daysAgo = (days: number) => new Date(Date.now() - days * DAY);

export const JOB = {
  title: "Backend engineer",
  description: "You will build things.",
  skills: ["TypeScript", "SQL"],
  experienceMin: 2,
  experienceMax: 5 as number | null,
  location: "Hyderabad",
  workMode: "HYBRID",
  visibility: "PUBLIC",
  closesOn: null as string | null,
  pipelineId: "default",
  questions: [] as unknown[],
  recruiterId: "rhea"
};

export const SETTINGS = {
  version: 0,
  pipelines: [{ id: "default", name: "Standard", archived: false, stages: HR_DEFAULT_STAGES.map((s) => ({ ...s })) }],
  rejectionReasons: HR_DEFAULT_REJECTION_REASONS.map((r) => ({ ...r })),
  sources: [] as Array<{ id: string; name: string; archived: boolean }>,
  careers: { enabled: false, headline: "", intro: "", process: "", privacyNotice: HR_DEFAULT_PRIVACY_NOTICE },
  candidateRetentionDays: 180,
  talentPoolDays: 180,
  reapplyDays: 90
};

let counter = 0;
export function approvedRequisition(over: Record<string, unknown> = {}): string {
  const id = `req-${++counter}`;
  ctx.world.hrRequisition.push({
    id,
    code: `REQ-${String(counter).padStart(4, "0")}`,
    positionId: null,
    openKey: null,
    title: "Backend engineer",
    departmentId: ENG,
    siteId: null,
    openings: 1,
    employmentType: "FULL_TIME",
    reason: "NEW",
    replacesId: null,
    hireBy: new Date("2027-02-15T00:00:00.000Z"),
    experienceMin: 2,
    experienceMax: 5,
    skills: ["TypeScript", "SQL"],
    justification: "Private words",
    description: "",
    hiringManagerId: "tara",
    recruiterId: null,
    requestedById: "ravi",
    status: "APPROVED",
    inBudget: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over
  });
  return id;
}

/** A job row as it is once opened. */
export function jobRow(over: Record<string, unknown> = {}): string {
  const id = `job-${++counter}`;
  ctx.world.hrJob.push({
    id,
    code: `JOB-${String(counter).padStart(4, "0")}`,
    requisitionId: `req-of-${id}`,
    slug: `slug-${id}`,
    ...JOB,
    departmentId: ENG,
    hiringManagerId: "tara",
    openings: 1,
    employmentType: "FULL_TIME",
    hireBy: new Date("2027-02-15T00:00:00.000Z"),
    status: "OPEN",
    closeReason: null,
    stages: SETTINGS.pipelines[0].stages,
    openedAt: daysAgo(20),
    closedAt: null,
    createdById: "rhea",
    updatedById: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over
  });
  return id;
}

/** One person with one application. Their contact details are in every text a person could have typed them into. */
export function applicationRow(jobId: string, name: string, over: Record<string, unknown> = {}, person: Record<string, unknown> = {}): { id: string; candidateId: string } {
  const n = ++counter;
  const id = `app-${String(n).padStart(4, "0")}`;
  const candidateId = (over.candidateId as string | undefined) ?? `cand-${String(n).padStart(4, "0")}`;
  if (!over.candidateId) {
    const phone = `+91 90000 ${String(n).padStart(5, "0")}`;
    ctx.world.hrCandidate.push({ id: candidateId, name, email: `${name.split(" ")[0].toLowerCase()}@mail.test`, phone, phoneKey: phone.replaceAll(/\D/g, "").slice(-10), talentPool: false, erasedAt: null, createdAt: daysAgo(10), updatedAt: new Date(), ...person });
  }
  const at = (over.appliedAt as Date | undefined) ?? daysAgo(3);
  const status = (over.status as string | undefined) ?? "ACTIVE";
  ctx.world.hrApplication.push({
    id,
    jobId,
    candidateId,
    activeKey: status === "ACTIVE" || status === "HIRED" ? `${jobId}:${candidateId}` : null,
    status,
    stageId: status === "HIRED" ? "hired" : "applied",
    stageAt: at,
    reachedKind: status === "HIRED" ? "HIRED" : "APPLIED",
    source: "CAREERS",
    appliedAt: at,
    hiredAt: null,
    sentName: name,
    sentPhone: null,
    currentCompany: null,
    currentTitle: null,
    experienceYears: null,
    noticeDays: null,
    location: null,
    expectedPayEnc: null,
    answers: [],
    evidence: null,
    noticeHash: null,
    noticeAcceptedAt: null,
    keepForOtherJobs: false,
    ipHash: null,
    addedById: null,
    referredById: null,
    referralRelationship: null,
    referralNote: null,
    rejectionReasonId: null,
    rejectedAt: null,
    rejectedById: null,
    erasedAt: null,
    createdAt: at,
    updatedAt: at,
    ...over
  });
  ctx.world.hrApplicationEvent.push({ id: randomUUID(), applicationId: id, kind: "APPLIED", at, byId: null, fromStageId: null, toStageId: "applied", text: null });
  return { id, candidateId };
}

export const appOf = (id: string) => ctx.world.hrApplication.find((a) => a.id === id)!;
export const eventsOf = (id: string) => ctx.world.hrApplicationEvent.filter((e) => e.applicationId === id);

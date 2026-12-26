/** A job's interview plan (programme phase 4 D5): its own rounds once it was opened or saved, before that the settings' as they are. */
import { isDeepStrictEqual } from "node:util";
import { Prisma } from "@prisma/client";
import { hrJobInterviewPlanSchema, type HrJobInterviewPlanView, type HrJobRound } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { auditTx } from "../audit.service.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import type { HrViewer } from "../hr-approval-requests/views.js";
import { hrForbidden, hrJobAccessOf, loadHrJobFor, lockHrJob, type HrJobRecord } from "../hr-hiring/access.js";
import { hrOrgTransaction, ipOf } from "../hr-organisation/org-shared.js";
import { assertHrmsModuleEnabled, isHrmsModuleOn } from "../hrms-settings.service.js";
import { hrInterviewInvalid } from "./access.js";
import { getHrInterviewOfferSettings, hrStartingRounds } from "./settings.js";

type Tx = Prisma.TransactionClient;
interface StoredPlan {
  version: number;
  rounds: HrJobRound[];
}

const changedMeanwhile = () => new AppError(409, "Somebody else changed this interview plan first. Reload it and look again.", { code: "HR_INTERVIEW_CHANGED" });

/** version 0: nothing is stored yet. */
export async function hrInterviewPlanOf(db: Tx, job: Pick<HrJobRecord, "interviewPlan" | "pipelineId" | "skills">): Promise<StoredPlan> {
  const stored = job.interviewPlan as unknown as StoredPlan | null;
  return stored ?? { version: 0, rounds: hrStartingRounds(job, await getHrInterviewOfferSettings(db)) };
}

/** What opening a job stores: nothing when its plan was saved before. */
export async function hrInterviewPlanAtOpening(tx: Tx, job: HrJobRecord): Promise<{ interviewPlan?: Prisma.InputJsonValue }> {
  if (job.interviewPlan !== null) return {};
  return { interviewPlan: { version: 1, rounds: (await hrInterviewPlanOf(tx, job)).rounds } as unknown as Prisma.InputJsonValue };
}

const usedRounds = async (db: Tx, jobId: string) => (await db.hrInterview.findMany({ where: { jobId }, select: { roundId: true }, distinct: ["roundId"] })).map((r) => r.roundId);

export async function getHrJobInterviewPlan(viewer: HrViewer, jobId: string): Promise<HrJobInterviewPlanView> {
  const { job, access } = await loadHrJobFor(viewer, jobId, "read");
  const [{ version, rounds }, used, moduleOn] = await Promise.all([hrInterviewPlanOf(prisma, job), usedRounds(prisma, job.id), isHrmsModuleOn("hiring")]);
  return { seen: version, rounds, used, can: { edit: access.work && moduleOn && job.status !== "CLOSED" } };
}

export async function saveHrJobInterviewPlan(actor: HrHiringActor, jobId: string, body: unknown): Promise<HrJobInterviewPlanView> {
  const { seen, rounds } = hrJobInterviewPlanSchema.parse(body);
  const { job: before } = await loadHrJobFor(actor, jobId, "work");
  await assertHrmsModuleEnabled("hiring");
  await hrOrgTransaction(async (tx) => {
    const job = await lockHrJob(tx, before.id);
    if (!job || !hrJobAccessOf(actor, job).work) throw hrForbidden();
    if (job.status === "CLOSED") throw new AppError(409, "This job is closed. Its interview plan can no longer be changed.", { code: "HR_JOB_STATE" });
    const current = await hrInterviewPlanOf(tx, job);
    if (current.version !== seen) throw changedMeanwhile();
    if (seen > 0 && isDeepStrictEqual(current.rounds, rounds)) return;
    const missing = (await usedRounds(tx, job.id)).filter((id) => !rounds.some((r) => r.id === id));
    if (missing.length > 0) throw hrInterviewInvalid("A round with an interview cannot be removed. You can change it instead.");
    const interviewPlan = { version: seen + 1, rounds } as unknown as Prisma.InputJsonValue;
    await tx.hrJob.update({ where: { id: job.id }, data: { interviewPlan, updatedById: actor.id }, select: { id: true } });
    await auditTx(tx, actor.id, "hr.interview_plan_updated", "HrJob", job.id, { code: job.code, version: seen + 1, counts: { rounds: rounds.length } }, ipOf(actor));
  });
  return getHrJobInterviewPlan(actor, before.id);
}

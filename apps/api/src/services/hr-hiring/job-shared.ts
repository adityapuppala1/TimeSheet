/** What the hiring services share about a job: its stages, and which applications wait (programme phase 3 D6, D7). */
import type { Prisma } from "@prisma/client";
import { hrStageKinds, type HrPipelineStage, type HrStageKind } from "@timesheet/shared";
import type { HrHiringSettings } from "./settings.js";

export const HR_DAY_MS = 24 * 60 * 60 * 1000;

/** The job's own copy once it was opened; before that, its pipeline as it is now. */
export function hrStagesOf(job: { stages: unknown; pipelineId: string }, settings: HrHiringSettings): HrPipelineStage[] {
  if (Array.isArray(job.stages)) return job.stages as HrPipelineStage[];
  return (settings.pipelines.find((p) => p.id === job.pipelineId) ?? settings.pipelines[0]).stages;
}

export const hrDaysBetween = (from: Date, to: Date) => Math.max(0, Math.floor((to.getTime() - from.getTime()) / HR_DAY_MS));

/**
 * ACTIVE and at least the stage's reply time in it. A rule, not AI. `arranged`: applications with an open offer or an interview ahead
 * (hr-offers/around.ts), for whom the next step is known.
 */
export function isHrWaiting(a: { id: string; status: string; stageAt: Date }, stage: HrPipelineStage | undefined, now: Date, arranged: ReadonlySet<string>): boolean {
  return a.status === "ACTIVE" && !arranged.has(a.id) && stage !== undefined && stage.replyDays !== null && a.stageAt.getTime() <= now.getTime() - stage.replyDays * HR_DAY_MS;
}

/** isHrWaiting as a filter, over many jobs. Jobs with the same stage and reply time share one condition. */
export function hrWaitingWhere(jobs: ReadonlyArray<{ id: string; stages: HrPipelineStage[] }>, now: Date, arranged: ReadonlySet<string>): Prisma.HrApplicationWhereInput {
  const groups = new Map<string, { stageId: string; before: Date; jobIds: string[] }>();
  for (const job of jobs) {
    for (const stage of job.stages) {
      if (stage.replyDays === null) continue;
      const key = `${stage.id}|${stage.replyDays}`;
      const group = groups.get(key) ?? { stageId: stage.id, before: new Date(now.getTime() - stage.replyDays * HR_DAY_MS), jobIds: [] };
      group.jobIds.push(job.id);
      groups.set(key, group);
    }
  }
  return { status: "ACTIVE", erasedAt: null, id: { notIn: [...arranged] }, OR: [...groups.values()].map((g) => ({ stageId: g.stageId, stageAt: { lte: g.before }, jobId: { in: g.jobIds } })) };
}

/** The further of two stage kinds. */
export function furthestHrKind(a: string, b: HrStageKind): HrStageKind {
  const rank = (kind: string) => hrStageKinds.indexOf(kind as HrStageKind);
  return rank(a) > rank(b) ? (a as HrStageKind) : b;
}

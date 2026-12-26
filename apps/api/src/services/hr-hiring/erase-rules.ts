/** When a candidate is erased (programme phase 3 D13): once every job they applied for has been closed for the keeping period. */
import type { Prisma } from "@prisma/client";
import { hrHeldByOffer } from "../hr-offers/erase.js";
import { HR_DAY_MS } from "./job-shared.js";
import type { HrHiringSettings } from "./settings.js";

/** The moment, or null while a job is open. Someone who agreed to hear about other jobs is kept for `talentPoolDays`. */
export function hrEraseDueAt(jobs: ReadonlyArray<{ status: string; closedAt: Date | null }>, talentPool: boolean, settings: Pick<HrHiringSettings, "candidateRetentionDays" | "talentPoolDays">, since: Date): Date | null {
  if (jobs.some((j) => j.status !== "CLOSED" || j.closedAt === null)) return null;
  const last = Math.max(since.getTime(), ...jobs.map((j) => j.closedAt?.getTime() ?? 0));
  return new Date(last + (talentPool ? settings.talentPoolDays : settings.candidateRetentionDays) * HR_DAY_MS);
}

/** The same for a stored candidate; null too while an offer holds them (phase 4 D30). One without an application counts from the day they were stored. */
export async function hrEraseDueOfCandidate(db: Prisma.TransactionClient, candidateId: string, settings: HrHiringSettings): Promise<Date | null> {
  const candidate = await db.hrCandidate.findUnique({ where: { id: candidateId }, select: { talentPool: true, createdAt: true, erasedAt: true } });
  if (!candidate || candidate.erasedAt !== null || (await hrHeldByOffer(db, [candidateId])).size > 0) return null;
  const applications = await db.hrApplication.findMany({ where: { candidateId }, select: { jobId: true, appliedAt: true } });
  const jobs = await db.hrJob.findMany({ where: { id: { in: applications.map((a) => a.jobId) } }, select: { status: true, closedAt: true } });
  return hrEraseDueAt(jobs, candidate.talentPool, settings, applications.length === 0 ? candidate.createdAt : new Date(0));
}

export async function hrEraseDueOn(db: Prisma.TransactionClient, candidateId: string, settings: HrHiringSettings): Promise<string | null> {
  return (await hrEraseDueOfCandidate(db, candidateId, settings))?.toISOString() ?? null;
}

/** Funnel, time to fill and sources (programme phase 9 D11): the hiring dashboard's own queries with a period, over the jobs the caller may read. */
import type { Prisma } from "@prisma/client";
import { prisma } from "../../../config/prisma.js";
import { contactHrJobs } from "../../hr-hiring/access.js";
import { hrFunnelOf, hrHireDaysOf, hrSourcesOf } from "../../hr-hiring/lists.js";
import { getHrHiringSettings } from "../../hr-hiring/settings.js";
import { STAGE_LABELS } from "../dashboard.js";
import { startOfDay, startOfNextDay } from "../viewer.js";
import { averageOf, bars, byName, column, figure, groupBy, percentOf, rowOf, sumOf, totalOf, type ReportBuilder, type ReportInput } from "./shape.js";

/** The jobs the caller may read, narrowed by the filters. */
export const reportJobs = ({ viewer, filters }: Pick<ReportInput, "viewer" | "filters">): Prisma.HrJobWhereInput => ({
  AND: [contactHrJobs(viewer), filters.departmentId === undefined ? {} : { departmentId: filters.departmentId }, filters.jobId === undefined ? {} : { id: filters.jobId }]
});
const JOB = { id: true, code: true, title: true, departmentId: true } as const;
const jobsOf = (input: ReportInput) => prisma.hrJob.findMany({ where: reportJobs(input), select: JOB });
const during = ({ range }: ReportInput) => ({ gte: startOfDay(range.from), lt: startOfNextDay(range.to) });

export const hiringFunnelReport: ReportBuilder = async (input) => {
  const jobs = await jobsOf(input);
  const stages = await hrFunnelOf({ jobId: { in: jobs.map((j) => j.id) }, appliedAt: during(input) });
  const applied = stages[0].count;
  const hired = stages[stages.length - 1].count;
  const link = input.filters.jobId === undefined ? "/app/hiring/candidates" : `/app/hiring/jobs/${input.filters.jobId}`;
  return {
    notes: [],
    summary: [figure("Applied", applied), figure("Hired", hired), figure("Hired of all", percentOf(hired, applied), "PERCENT")],
    chart: bars("stage", "candidates"),
    columns: [column("stage", "Stage", "TEXT"), column("candidates", "Candidates who reached it"), column("share", "Of all who applied", "PERCENT")],
    rows: stages.map((s) => rowOf([STAGE_LABELS[s.kind], s.count, percentOf(s.count, applied)], link))
  };
};

export const timeToFillReport: ReportBuilder = async (input) => {
  const jobs = await jobsOf(input);
  const byId = new Map(jobs.map((j) => [j.id, j]));
  const hires = await hrHireDaysOf({ jobId: { in: jobs.map((j) => j.id) }, hiredAt: during(input) }, new Date());
  const byDepartment = input.by === "DEPARTMENT";
  const departments = byDepartment ? new Map((await prisma.hrDepartment.findMany({ select: { id: true, name: true } })).map((d) => [d.id, d.name])) : new Map<string, string>();
  const groups = [...groupBy(hires, (h) => (byDepartment ? byId.get(h.jobId)!.departmentId : h.jobId))].map(([id, own]) => {
    const job = byId.get(id);
    const name = job ? `${job.code} ${job.title}` : (departments.get(id) ?? "No department");
    return { name, own, link: job ? `/app/hiring/jobs/${job.id}` : "/app/hiring/jobs" };
  });
  const cells = (name: string, own: typeof hires) => [name, own.length, averageOf(own.flatMap((h) => h.toFill ?? [])), averageOf(own.map((h) => h.toHire))];
  return {
    notes: [],
    summary: [figure("Hires", hires.length), figure("Average days to fill", averageOf(hires.flatMap((h) => h.toFill ?? [])), "DAYS"), figure("Average days to hire", averageOf(hires.map((h) => h.toHire)), "DAYS")],
    chart: bars("group", "fill"),
    columns: [column("group", byDepartment ? "Department" : "Job", "TEXT"), column("hires", "Hires"), column("fill", "Days from opening the job", "DAYS"), column("hire", "Days from applying", "DAYS")],
    rows: [...groups.sort(byName).map((g) => rowOf(cells(g.name, g.own), g.link)), ...(hires.length > 0 ? [totalOf(cells("Total", hires))] : [])]
  };
};

export const sourcesReport: ReportBuilder = async (input) => {
  const [jobs, settings] = await Promise.all([jobsOf(input), getHrHiringSettings()]);
  const sources = await hrSourcesOf({ jobId: { in: jobs.map((j) => j.id) }, appliedAt: during(input) }, settings);
  const [applications, hired] = [sumOf(sources, (s) => s.applications), sumOf(sources, (s) => s.hired)];
  const cells = (name: string, a: number, h: number) => [name, a, h, percentOf(h, a)];
  return {
    notes: [],
    summary: [figure("Applications", applications), figure("Hired", hired), figure("Hired of all", percentOf(hired, applications), "PERCENT")],
    chart: bars("source", "applications", "hired"),
    columns: [column("source", "Source", "TEXT"), column("applications", "Applications"), column("hired", "Hired"), column("share", "Hired of these", "PERCENT")],
    rows: [...sources.map((s) => rowOf(cells(s.source.name, s.applications, s.hired), "/app/hiring/candidates")), ...(sources.length > 0 ? [totalOf(cells("Total", applications, hired))] : [])]
  };
};

/** Who may get a report by mail (programme phase 9 D17): people of this workspace who may open it themselves, asked again at every sending. */
import { permissions, type HrDeliveryPeople, type HrOrgPerson, type HrReportFilters, type HrReportKey } from "@timesheet/shared";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { forEachInOrder } from "../../utils/in-order.js";
import { contactHrJobs } from "../hr-hiring/access.js";
import { accessOf, hasModule } from "../module-access.service.js";
import { HR_ORG_PERSON_WHERE } from "../hr-organisation/org-shared.js";
import { accessReads, mayOpenReport, type AccessReads } from "./reports/access.js";
import { readsHr, type InsightViewer } from "./viewer.js";

export const DELIVERY_PEOPLE_SHOWN = 20;
/** How many names are asked about at most before the list is given as it is. */
const PEOPLE_ASKED = 200;

export interface InsightReader extends InsightViewer {
  name: string;
  email: string;
  avatarUrl: string | null;
}
const READER = { id: true, name: true, email: true, avatarUrl: true, accountType: true, role: { select: { name: true, permissions: { select: { permission: { select: { key: true } } } } } } } as const;
async function readerOf(u: Prisma.UserGetPayload<{ select: typeof READER }>): Promise<InsightReader> {
  const access = await accessOf(u.role.name, u.role.permissions.map((p) => p.permission.key), false, u.accountType);
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    avatarUrl: u.avatarUrl,
    role: u.role.name,
    permissions: access.permissions,
    deniedModules: access.deniedModules
  };
}

/** "Roles & access": somebody whose role has lost the reports gets none by mail either. */
const mayHaveReport = async (reader: InsightViewer, key: HrReportKey, reads: AccessReads) => hasModule(reader, "hr_insights.reports") && (await mayOpenReport(reader, key, reads));

/** Active people of these ids with what they may do now, as sign-in builds them (principal.service.ts). An agent is nobody here. */
export async function loadInsightReaders(ids: Iterable<string>): Promise<Map<string, InsightReader>> {
  const wanted = [...new Set(ids)];
  if (wanted.length === 0) return new Map();
  const rows = await prisma.user.findMany({ where: { id: { in: wanted }, ...HR_ORG_PERSON_WHERE }, select: READER });
  const readers = await Promise.all(rows.map(readerOf));
  return new Map(readers.map((r) => [r.id, r]));
}

const holds = (...keys: string[]): Prisma.UserWhereInput => ({ role: { permissions: { some: { permission: { key: { in: keys } } } } } });
const { HR_VIEW, HR_HIRING, HR_MANAGE, HR_CONFIG } = permissions;

/** Who could open it at all. Only to ask fewer people: mayOpenReport decides. */
async function couldOpen(key: HrReportKey, reads: AccessReads): Promise<Prisma.UserWhereInput> {
  if (key === "HIRING_FUNNEL" || key === "TIME_TO_FILL" || key === "SOURCES") return holds(HR_VIEW, HR_HIRING);
  if (key === "ASSETS") return { OR: [holds(HR_VIEW), { id: { in: (await reads.assets()).keeperIds } }] };
  if (key === "EXPENSES") return { OR: [holds(HR_VIEW, HR_CONFIG), { id: { in: (await reads.expenses()).payerIds } }] };
  if (key !== "CASES") return holds(HR_VIEW);
  const [{ categories }, assignees] = await Promise.all([reads.helpdesk(), reads.assignees()]);
  const named = [...categories.flatMap((c) => [c.ownerId, ...c.handlerIds]), ...assignees];
  return { OR: [holds(HR_MANAGE, HR_CONFIG), { id: { in: named.filter((id): id is string => id !== null) } }] };
}

/** The settings are read once for all of them. */
export async function findReportReaders(key: HrReportKey, search: string): Promise<HrDeliveryPeople> {
  const reads = accessReads();
  const rows = await prisma.user.findMany({ where: { AND: [HR_ORG_PERSON_WHERE, await couldOpen(key, reads), { name: { contains: search } }] }, orderBy: [{ name: "asc" }, { id: "asc" }], take: PEOPLE_ASKED + 1, select: READER });
  const found: HrOrgPerson[] = [];
  // In turn: a few are enough, and most of these may open it. One more than is shown tells whether there are more.
  await forEachInOrder(rows.slice(0, PEOPLE_ASKED), async (row) => {
    if (found.length <= DELIVERY_PEOPLE_SHOWN && (await mayHaveReport(await readerOf(row), key, reads))) found.push({ id: row.id, name: row.name, avatarUrl: row.avatarUrl, active: true });
  });
  return { items: found.slice(0, DELIVERY_PEOPLE_SHOWN), more: found.length > DELIVERY_PEOPLE_SHOWN || rows.length > PEOPLE_ASKED };
}

interface Mailed {
  report: HrReportKey;
  filters: HrReportFilters;
}
/** For all people of one or more mails: `mayOpen` the report at all, and `mayRead` it with these filters, as its page would (reports/filters.ts). */
export function deliveryCheck() {
  const reads = accessReads();
  const jobs = new Map<string, Promise<Array<{ id: string; departmentId: string }>>>();
  const jobsOf = (reader: InsightViewer) => {
    const own = jobs.get(reader.id) ?? prisma.hrJob.findMany({ where: contactHrJobs(reader), select: { id: true, departmentId: true } });
    jobs.set(reader.id, own);
    return own;
  };
  const mayOpen = (reader: InsightViewer, report: HrReportKey) => mayHaveReport(reader, report, reads);
  return {
    mayOpen,
    mayRead: async (reader: InsightViewer, { report, filters: { jobId, departmentId } }: Mailed): Promise<boolean> => {
      if (!(await mayOpen(reader, report))) return false;
      // Everything else they can choose from is the same for everybody who may open the report.
      if ((jobId === undefined && departmentId === undefined) || readsHr(reader)) return true;
      const own = await jobsOf(reader);
      return (jobId === undefined || own.some((j) => j.id === jobId)) && (departmentId === undefined || own.some((j) => j.departmentId === departmentId));
    }
  };
}

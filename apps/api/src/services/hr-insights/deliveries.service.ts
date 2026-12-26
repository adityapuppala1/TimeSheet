/** Scheduled HR reports (programme phase 9 D15 to D17): somebody's own list. What is due is sent by delivery-sender.ts. */
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { HR_DELIVERY_MAX_PER_PERSON, HR_REPORTS, hrDeliveryInputSchema, hrDeliveryPauseSchema, hrReportKeys, type HrDelivery, type HrDeliveryInput, type HrDeliveryPeople } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { serverTimezone } from "../../config/env.js";
import { AppError } from "../../middleware/error.js";
import { auditTx } from "../audit.service.js";
import { hrOrgTransaction, ipOf } from "../hr-organisation/org-shared.js";
import { HR_DELIVERY_WHERE, hourUtcOf, keyOfReport, localHourOf, problemOf, storedOf, type DeliveryRow, type StoredDelivery } from "./delivery-rows.js";
import { deliveryCheck, findReportReaders, loadInsightReaders } from "./readers.js";
import { assertReport } from "./reports/access.js";
import { checkReportFilters } from "./reports/filters.js";
import { insightToday, reportNotFound, type InsightViewer } from "./viewer.js";

const ENTITY = "ReportSubscription";
export const deliveryNotFound = () => new AppError(404, "This scheduled report was not found.", { code: "HR_DELIVERY_NOT_FOUND" });
const personRefused = () => new AppError(422, "Choose only people who may open this report.", { code: "HR_DELIVERY_PERSON", details: { field: "personIds" } });
const tooMany = () => new AppError(409, `You have ${HR_DELIVERY_MAX_PER_PERSON} scheduled reports already. Remove one first.`, { code: "HR_DELIVERY_LIMIT" });

const byIdAsStored = <T>(people: ReadonlyMap<string, T>): ReadonlyMap<string, T> => new Map([...people].map(([id, p]) => [id.toLowerCase(), p]));

/** With the people's names, and whether each may open the report now. Somebody who is gone is left out. */
async function viewsOf(rows: readonly DeliveryRow[]): Promise<HrDelivery[]> {
  const known = rows.flatMap((row) => {
    const stored = storedOf(row);
    return stored === null ? [] : [{ row, stored }];
  });
  const ids = [...new Set(known.flatMap((k) => k.stored.personIds))];
  const [names, readers] = await Promise.all([prisma.user.findMany({ where: { id: { in: ids }, deletedAt: null }, select: { id: true, name: true } }), loadInsightReaders(ids)]);
  const nameOf = new Map(names.map((n) => [n.id.toLowerCase(), n]));
  const readerOf = byIdAsStored(readers);
  const { mayRead } = deliveryCheck();
  const mayOpen = async (id: string, stored: StoredDelivery) => {
    const reader = readerOf.get(id.toLowerCase());
    return reader !== undefined && mayRead(reader, stored);
  };
  const now = new Date();
  return Promise.all(
    known.map(async ({ row, stored }) => ({
      id: row.id,
      report: stored.report,
      filters: stored.filters,
      cadence: row.cadence,
      dayOfWeek: row.dayOfWeek,
      dayOfMonth: row.dayOfMonth,
      hourUtc: hourUtcOf(stored.hour, now),
      hour: stored.hour,
      timeZone: serverTimezone,
      people: (await Promise.all(stored.personIds.map(async (id) => ({ person: nameOf.get(id.toLowerCase()), mayOpen: await mayOpen(id, stored) })))).flatMap((p) => (p.person ? [{ ...p.person, mayOpen: p.mayOpen }] : [])),
      active: row.isActive,
      lastSentAt: row.lastSentAt?.toISOString() ?? null,
      problem: problemOf(row)
    }))
  );
}
const viewOf = async (row: DeliveryRow) => (await viewsOf([row]))[0];

export async function listHrDeliveries(viewer: InsightViewer): Promise<{ items: HrDelivery[] }> {
  return { items: await viewsOf(await prisma.reportSubscription.findMany({ where: { ...HR_DELIVERY_WHERE, createdById: viewer.id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] })) };
}

const peopleQuery = z.strictObject({ report: z.string(), search: z.string().trim().max(120).default("") });
export async function searchDeliveryPeople(viewer: InsightViewer, query: unknown): Promise<HrDeliveryPeople> {
  const { report, search } = peopleQuery.parse(query);
  const key = hrReportKeys.find((k) => k === report);
  if (!key) throw reportNotFound();
  await assertReport(viewer, key);
  return findReportReaders(key, search);
}

type Columns = Pick<Prisma.ReportSubscriptionUncheckedCreateInput, "name" | "reportKey" | "cadence" | "dayOfWeek" | "dayOfMonth" | "hourUtc"> & { filters: Prisma.InputJsonObject };

/** The report, its filters and its people, checked for the caller, as columns. */
async function checkedInput(viewer: InsightViewer, body: unknown): Promise<{ columns: Columns; input: HrDeliveryInput }> {
  const input = hrDeliveryInputSchema.parse(body);
  await assertReport(viewer, input.report);
  // Checked now, but stored as chosen: "the newest cycle" and "the last half year" have to move on.
  await checkReportFilters(viewer, input.report, input.filters, insightToday());
  const readers = await loadInsightReaders(input.personIds);
  const { mayRead } = deliveryCheck();
  const allowed = await Promise.all([...readers.values()].map((r) => mayRead(r, input)));
  if (readers.size !== input.personIds.length || allowed.includes(false)) throw personRefused();
  const now = new Date();
  // The schema asks for one of the two.
  const hour = input.hour ?? localHourOf(input.hourUtc ?? 0, now);
  const filters = Object.fromEntries(Object.entries(input.filters).filter(([, value]) => value !== undefined));
  return {
    input,
    columns: {
      name: `HR report: ${HR_REPORTS[input.report].label}`,
      reportKey: keyOfReport(input.report),
      cadence: input.cadence,
      dayOfWeek: input.dayOfWeek,
      dayOfMonth: input.dayOfMonth,
      hourUtc: hourUtcOf(hour, now),
      filters: { report: input.report, filters, personIds: [...readers.keys()], hour }
    }
  };
}
const facts = (input: HrDeliveryInput) => ({ report: input.report, cadence: input.cadence, people: input.personIds.length });

export async function createHrDelivery(viewer: InsightViewer, body: unknown): Promise<HrDelivery> {
  const { columns, input } = await checkedInput(viewer, body);
  const row = await hrOrgTransaction(async (tx) => {
    // The owner's row, so two at once cannot both be the twentieth.
    await tx.$queryRaw`SELECT id FROM User WHERE id = ${viewer.id} FOR UPDATE`;
    if ((await tx.reportSubscription.count({ where: { ...HR_DELIVERY_WHERE, createdById: viewer.id } })) >= HR_DELIVERY_MAX_PER_PERSON) throw tooMany();
    const created = await tx.reportSubscription.create({ data: { ...columns, recipients: [], format: "HTML", createdById: viewer.id } });
    await auditTx(tx, viewer.id, "hr.report_delivery_created", ENTITY, created.id, facts(input), ipOf(viewer));
    return created;
  });
  return viewOf(row);
}

/** The caller's own row, or the 404 of an unknown one. */
async function ownRow(viewer: InsightViewer, id: string): Promise<DeliveryRow & { stored: StoredDelivery }> {
  const row = await prisma.reportSubscription.findFirst({ where: { ...HR_DELIVERY_WHERE, id, createdById: viewer.id } });
  const stored = row === null ? null : storedOf(row);
  if (row === null || stored === null) throw deliveryNotFound();
  return { ...row, stored };
}

/** The row may be gone since it was read. */
async function change(viewer: InsightViewer, id: string, data: Prisma.ReportSubscriptionUncheckedUpdateManyInput, action: string, detail: object): Promise<HrDelivery> {
  await hrOrgTransaction(async (tx) => {
    const done = await tx.reportSubscription.updateMany({ where: { ...HR_DELIVERY_WHERE, id, createdById: viewer.id }, data });
    if (done.count === 0) throw deliveryNotFound();
    await auditTx(tx, viewer.id, action, ENTITY, id, detail, ipOf(viewer));
  });
  return viewOf(await ownRow(viewer, id));
}

/** What stopped it before is judged anew; a paused one stays paused. */
export async function updateHrDelivery(viewer: InsightViewer, id: string, body: unknown): Promise<HrDelivery> {
  await ownRow(viewer, id);
  const { columns, input } = await checkedInput(viewer, body);
  return change(viewer, id, { ...columns, lastSendError: null }, "hr.report_delivery_updated", facts(input));
}

/** Stopping one's own mail is always allowed. Starting it again needs the report. */
export async function setHrDeliveryActive(viewer: InsightViewer, id: string, body: unknown): Promise<HrDelivery> {
  const { active } = hrDeliveryPauseSchema.parse(body);
  const { stored } = await ownRow(viewer, id);
  if (active) await assertReport(viewer, stored.report);
  return change(viewer, id, active ? { isActive: true, lastSendError: null } : { isActive: false }, active ? "hr.report_delivery_resumed" : "hr.report_delivery_paused", { report: stored.report });
}

export async function removeHrDelivery(viewer: InsightViewer, id: string): Promise<void> {
  await hrOrgTransaction(async (tx) => {
    const row = await tx.reportSubscription.findFirst({ where: { ...HR_DELIVERY_WHERE, id, createdById: viewer.id }, select: { reportKey: true } });
    const gone = await tx.reportSubscription.deleteMany({ where: { ...HR_DELIVERY_WHERE, id, createdById: viewer.id } });
    if (row === null || gone.count === 0) throw deliveryNotFound();
    await auditTx(tx, viewer.id, "hr.report_delivery_removed", ENTITY, id, { report: row.reportKey?.slice(3) }, ipOf(viewer));
  });
}

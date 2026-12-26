/**
 * Sends the HR reports that are due (programme phase 9 D16, D17), from the hourly tick of the scheduled reports. A mail holds a link and no
 * figure; a sensitive report is not named either, for the email log is read by people without an HR key. The owner and every reader are
 * asked again each time, and the row is claimed before the first mail, so two servers send once.
 */
import type { Prisma } from "@prisma/client";
import { HR_REPORTS, type HrDeliveryProblem, type HrReportKey } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { forEachInOrder } from "../../utils/in-order.js";
import { auditTx } from "../audit.service.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";
import { templates } from "../mail-templates.js";
import { dispatchTransactional } from "../notify.service.js";
import { HR_DELIVERY_WHERE, isSlot, momentsOf, sentLately, storedOf, type DeliveryRow, type StoredDelivery } from "./delivery-rows.js";
import { deliveryCheck, loadInsightReaders, type InsightReader } from "./readers.js";

const SUBJECT = "Your HR report is ready";
const REPORTS = "/app/people/reports";

/** The page with the filters chosen for this mail. A sensitive one links to the library alone. */
function mailOf({ report: key, filters }: StoredDelivery, name: string) {
  const { label, sensitive } = HR_REPORTS[key];
  const query = Object.fromEntries(Object.entries(filters).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  const what = sensitive ? "A report" : `The report ${label}`;
  const message = `${what} is ready. Sign in and open Reports to see it with today's figures.`;
  return { vars: { name, subject: SUBJECT, message }, path: sensitive ? REPORTS : `${REPORTS}/${key}`, query: sensitive ? {} : query };
}

const note = (id: string, data: Prisma.ReportSubscriptionUpdateManyMutationInput) => prisma.reportSubscription.updateMany({ where: { id }, data });
const fail = (id: string, problem: HrDeliveryProblem) => note(id, { lastSendError: problem });

async function stop(row: DeliveryRow, report: HrReportKey): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const stopped = await tx.reportSubscription.updateMany({ where: { id: row.id, isActive: true }, data: { isActive: false, lastSendError: "OWNER_LOST_ACCESS" satisfies HrDeliveryProblem } });
    if (stopped.count === 1) await auditTx(tx, undefined, "hr.report_delivery_stopped", "ReportSubscription", row.id, { report });
  });
}

/** Somebody whose account was deleted is taken out of the list for good. */
async function forgetDeleted(row: DeliveryRow, stored: StoredDelivery): Promise<void> {
  const here = new Set((await prisma.user.findMany({ where: { id: { in: stored.personIds }, deletedAt: null }, select: { id: true } })).map((u) => u.id));
  const personIds = stored.personIds.filter((id) => here.has(id));
  // Only while it is the version read here: its owner may be saving it.
  if (personIds.length < stored.personIds.length) await prisma.reportSubscription.updateMany({ where: { id: row.id, updatedAt: row.updatedAt }, data: { filters: { ...stored, personIds } as Prisma.InputJsonObject } });
}

async function mail(reader: InsightReader, stored: StoredDelivery): Promise<boolean> {
  try {
    const { vars, path, query } = mailOf(stored, reader.name);
    const result = await dispatchTransactional({ to: reader.email, templateKey: "hr.report_ready", vars, fallback: { subject: SUBJECT, html: templates.hrNotice({ ...vars, path, query }) }, skipBcc: true });
    // Queued: it will be sent.
    return result.ok || result.status === "QUEUED";
  } catch (error) {
    console.error(`[hr-insights] a report mail failed: ${errorCodeOf(error)}`);
    return false;
  }
}

async function send(row: DeliveryRow, stored: StoredDelivery, now: Date): Promise<void> {
  const readers = await loadInsightReaders([...stored.personIds, ...(row.createdById === null ? [] : [row.createdById])]);
  const owner = readers.get(row.createdById ?? "");
  const { mayOpen, mayRead } = deliveryCheck();
  if (!owner || !(await mayOpen(owner, stored.report))) return stop(row, stored.report);
  await forgetDeleted(row, stored);
  const people = stored.personIds.flatMap((id) => readers.get(id) ?? []);
  const allowed = await Promise.all(people.map((p) => mayRead(p, stored)));
  const wanted = people.filter((_p, i) => allowed[i]);
  if (wanted.length === 0) {
    await fail(row.id, "NOBODY_LEFT");
    return;
  }
  const claimed = await prisma.reportSubscription.updateMany({ where: { id: row.id, isActive: true, lastSentAt: row.lastSentAt }, data: { lastSentAt: now, lastSendError: null } });
  if (claimed.count === 0) return;
  let sent = 0;
  await forEachInOrder(wanted, async (person) => {
    if (await mail(person, stored)) sent += 1;
  });
  if (sent === wanted.length) return;
  // Nobody got it: it does not count as sent. It is not tried again in this hour, for its next slot is the next one.
  await note(row.id, { lastSendError: "MAIL_FAILED" satisfies HrDeliveryProblem, ...(sent === 0 ? { lastSentAt: row.lastSentAt } : {}) });
}

/** One workspace's hour. Answers how many were due. */
export async function sendDueHrReports(now: Date = new Date()): Promise<number> {
  const rows = await prisma.reportSubscription.findMany({ where: { ...HR_DELIVERY_WHERE, isActive: true } });
  if (rows.length === 0 || !(await isHrmsModuleOn("core"))) return 0;
  const moments = momentsOf(now);
  let due = 0;
  await forEachInOrder(rows, async (row) => {
    const stored = storedOf(row);
    if (stored === null || sentLately(row.cadence, row.lastSentAt, now)) return;
    const slot = { cadence: row.cadence, dayOfWeek: row.dayOfWeek, dayOfMonth: row.dayOfMonth, hour: stored.hour };
    if (!moments.some((at) => isSlot(slot, at))) return;
    due += 1;
    await send(row, stored, now).catch((error: unknown) => {
      console.error(`[hr-insights] a scheduled report failed: ${errorCodeOf(error)}`);
      return fail(row.id, "MAIL_FAILED").then(() => undefined);
    });
  });
  return due;
}

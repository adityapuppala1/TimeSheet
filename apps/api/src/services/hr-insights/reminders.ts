/**
 * "A reminder from HR" (programme phase 9 D21): HR sends one text to the people who have to act on a fact. The server finds them; HR hears how
 * many, not who. One a fact and day for the whole workspace: the row's unique key decides between two who send at once.
 */
import { Prisma } from "@prisma/client";
import { HR_INSIGHT_FACTS, hrReminderInputSchema, type HrInsightFactCode, type HrReminderResult } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { forEachInOrder } from "../../utils/in-order.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { auditTx } from "../audit.service.js";
import { overdueHrFeedback } from "../hr-interviews/access.js";
import { overdueHrJoiningTasks } from "../hr-joining/numbers.js";
import { hrOffersExpiringSoon } from "../hr-offers/views.js";
import { HR_ORG_PERSON_WHERE, hrOrgTransaction, ipOf } from "../hr-organisation/org-shared.js";
import { claimPerfReviewReminder, countPerfReviewersLate } from "../hr-performance/reminders.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { templates } from "../mail-templates.js";
import { dispatchNotification } from "../notify.service.js";
import { listProbationDue } from "../probation.service.js";
import { insightSources, loadHrInsightFacts, reviewingCycles } from "./facts.js";
import type { InsightViewer } from "./viewer.js";

type RemindCode = "OFFERS_EXPIRING" | "FEEDBACK_OVERDUE" | "JOINING_TASKS_OVERDUE" | "PROBATION_DUE" | "MANAGER_REVIEWS_OPEN";
export const isRemindCode = (code: HrInsightFactCode): code is RemindCode => HR_INSIGHT_FACTS[code].remind;
const TITLE = "A reminder from HR";

const sentToday = () => new AppError(409, "A reminder about this was sent today already.", { code: "HR_REMINDER_SENT" });
const nobody = () => new AppError(409, "There is nobody to remind about this now.", { code: "HR_REMINDER_NOBODY" });
const noReminder = () => new AppError(422, "Nobody can be reminded about this. Open its list instead.", { code: "HR_REMINDER_FACT", details: { field: "code" } });

/** Each person's own list. */
const LINKS: Record<RemindCode, string> = {
  OFFERS_EXPIRING: "/app/hiring/offers",
  FEEDBACK_OVERDUE: "/app/my-interviews",
  JOINING_TASKS_OVERDUE: "/app/my-work",
  PROBATION_DUE: "/app/team",
  MANAGER_REVIEWS_OPEN: "/app/team/reviews"
};

const WHO: Record<Exclude<RemindCode, "MANAGER_REVIEWS_OPEN">, () => Promise<Array<string | null>>> = {
  OFFERS_EXPIRING: async () => {
    const offers = await prisma.hrOffer.findMany({ where: hrOffersExpiringSoon(), select: { jobId: true } });
    return (await prisma.hrJob.findMany({ where: { id: { in: offers.map((o) => o.jobId) } }, select: { recruiterId: true } })).map((j) => j.recruiterId);
  },
  FEEDBACK_OVERDUE: async () => (await overdueHrFeedback(prisma, new Date())).map((s) => s.userId),
  JOINING_TASKS_OVERDUE: async () => (await overdueHrJoiningTasks(hrToday())).map((t) => t.assigneeId),
  PROBATION_DUE: async () => (await listProbationDue()).map((p) => p.managerId)
};

interface Person {
  id: string;
  name: string;
}
async function activeOf(ids: ReadonlyArray<string | null>): Promise<Person[]> {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
  return wanted.length === 0 ? [] : prisma.user.findMany({ where: { id: { in: wanted }, ...HR_ORG_PERSON_WHERE }, orderBy: { id: "asc" }, select: { id: true, name: true } });
}

/** How many a reminder would reach now. Claims nothing. */
export async function countReminded(viewer: InsightViewer, code: RemindCode): Promise<number> {
  if (code !== "MANAGER_REVIEWS_OPEN") return (await activeOf(await WHO[code]())).length;
  const cycles = await reviewingCycles(insightSources(viewer));
  const late = await Promise.all(cycles.map((c) => countPerfReviewersLate(c.cycle)));
  return (await activeOf(late.flat())).length;
}

/** The day's own reminder of the review step counts here too, both ways round. */
async function claimReviewers(viewer: InsightViewer): Promise<Person[]> {
  const cycles = await reviewingCycles(insightSources(viewer));
  const told = new Set<string>();
  let before = 0;
  await forEachInOrder(cycles, async ({ cycle }) => {
    try {
      for (const id of await claimPerfReviewReminder(viewer, cycle.id)) told.add(id);
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== "HR_PERF_REMINDED") throw error;
      before += 1;
    }
  });
  const people = await activeOf([...told]);
  if (people.length === 0 && before > 0) throw sentToday();
  return people;
}

async function tell(people: readonly Person[], message: string, link: string): Promise<void> {
  await forEachInOrder(people, async (person) => {
    const vars = { name: person.name, subject: TITLE, message };
    await dispatchNotification({
      userId: person.id,
      category: "hr.reminder",
      title: TITLE,
      body: message,
      link,
      email: { templateKey: "hr.reminder", vars, fallback: { subject: TITLE, html: templates.hrNotice({ ...vars, path: link }) } }
    }).catch((error: unknown) => console.error(`[hr-reminder] a notice failed: ${errorCodeOf(error)}`));
  });
}

/** The route has checked hr:manage. */
export async function sendHrReminder(viewer: InsightViewer, body: unknown): Promise<HrReminderResult> {
  const { code, text } = hrReminderInputSchema.parse(body);
  if (!isRemindCode(code)) throw noReminder();
  const day = hrToday();
  if ((await prisma.hrInsightReminder.count({ where: { factCode: code, day } })) > 0) throw sentToday();
  // Only about something the caller's own page shows.
  const { facts } = await loadHrInsightFacts(viewer, undefined, [code]);
  if (facts.length === 0) throw nobody();
  const reviews = code === "MANAGER_REVIEWS_OPEN";
  const found = reviews ? [] : await activeOf(await WHO[code]());
  if (!reviews && found.length === 0) throw nobody();
  const row = await hrOrgTransaction(
    async (tx) => {
      const created = await tx.hrInsightReminder.create({ data: { factCode: code, day, people: found.length, sentById: viewer.id } });
      if (!reviews) await auditTx(tx, viewer.id, "hr.reminder_sent", "HrInsightReminder", created.id, { fact: code, people: found.length }, ipOf(viewer));
      return created;
    },
    () => sentToday()
  );
  const people = reviews ? await reviewersFor(viewer, row.id, code) : found;
  runInBackground(tell(people, text, LINKS[code]), "hr-reminder");
  return { people: people.length };
}

/** After the row, which keeps a second sender out. With nobody left it goes again. */
async function reviewersFor(viewer: InsightViewer, rowId: string, code: RemindCode): Promise<Person[]> {
  const undo = () => prisma.hrInsightReminder.deleteMany({ where: { id: rowId } });
  const people = await claimReviewers(viewer).catch(async (error: unknown) => {
    await undo();
    throw error;
  });
  if (people.length === 0) {
    await undo();
    throw nobody();
  }
  await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    await tx.hrInsightReminder.updateMany({ where: { id: rowId }, data: { people: people.length } });
    await auditTx(tx, viewer.id, "hr.reminder_sent", "HrInsightReminder", rowId, { fact: code, people: people.length }, ipOf(viewer));
  });
  return people;
}

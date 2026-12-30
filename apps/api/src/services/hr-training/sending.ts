/**
 * What the register sends: a new course, dates that come near or have passed, certificates that end. Claimed before it is sent; the claim
 * is given back when nothing went out, so the next round sends it.
 */
import type { HrTrainingCourse, HrTrainingRecord } from "@prisma/client";
import { hrTrainingAddMonths, type HrTrainingSettings } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { loadHrAudience, type HrAudienceDirectory, type HrAudiencePerson } from "../hr-audience.js";
import { getHrModuleSettings } from "../hr-module-settings.js";
import { deliverHrNotice } from "../hr-notice.js";
import { removeShreddedHrSupportFiles } from "../hr-support/files.js";
import { keepWithModule } from "../module-access.service.js";
import { addDays, dateOf, dayOf, giveCourse, trainingToday } from "./core.js";
import { applyRules } from "./rules.js";

const DAY = 86_400_000;
/** Somebody who got a course yesterday needs no reminder today. */
const QUIET_AFTER_TOLD_MS = 2 * DAY;
export const TRAINING_LINK = "/app/training";
/** Learn: what somebody can start, and what they have started themselves. */
export const LEARNING_LINK = "/app/learning";
const TEAM_LINK = "/app/team/training";
const longDay = (day: string) => dateOf(day).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

type Titles = ReadonlyMap<string, string>;
const titlesOf = async (rows: readonly { courseId: string }[]): Promise<Titles> =>
  new Map((await prisma.hrTrainingCourse.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.courseId))] } }, select: { id: true, title: true } })).map((c) => [c.id, c.title]));

export const sendTrainingNotice = (person: Pick<HrAudiencePerson, "id" | "name">, title: string, body: string, link: string = TRAINING_LINK): Promise<boolean> => deliverHrNotice("hr.training", person, { title, body, link, email: true });

/** Everybody who has a new course and has not heard about it. */
export async function tellNewTraining(directory?: HrAudienceDirectory, now: Date = new Date()): Promise<number> {
  const rows = await prisma.hrTrainingRecord.findMany({ where: { status: "ASSIGNED", toldAt: null } });
  if (rows.length === 0) return 0;
  const [titles, { people }] = await Promise.all([titlesOf(rows), directory ?? loadHrAudience(prisma)]);
  const byId = new Map(people.map((p) => [p.id, p]));
  let sent = 0;
  for (const r of rows) {
    const person = byId.get(r.userId);
    if (!person) continue;
    const { count } = await prisma.hrTrainingRecord.updateMany({ where: { id: r.id, toldAt: null }, data: { toldAt: now } });
    if (count === 0) continue;
    const title = titles.get(r.courseId) ?? "A course";
    const until = r.dueOn === null ? "" : ` Finish it by ${longDay(dayOf(r.dueOn)!)}.`;
    if (await sendTrainingNotice(person, `Training for you: ${title}`, `You have a new course: "${title}".${until} Open My training to see it.`)) sent += 1;
    else await prisma.hrTrainingRecord.updateMany({ where: { id: r.id, toldAt: now }, data: { toldAt: null } });
  }
  return sent;
}

/** The course and the date, as the setting says; who it is stands on the page. Not to a manager whose role has lost that page. */
async function tellManager(manager: HrAudiencePerson, title: string, due: string): Promise<boolean> {
  if ((await keepWithModule([manager.id], "training.team")).length === 0) return false;
  return sendTrainingNotice(manager, `Training overdue in your team: ${title}`, `Somebody who reports to you has not finished "${title}". It was due on ${due}. Open Team training to see who.`, TEAM_LINK);
}

/** Once before the day, once after it. The second also reaches the manager when the settings say so. */
async function remindDue(directory: HrAudienceDirectory, settings: HrTrainingSettings, today: string, now: Date): Promise<number> {
  const soon = addDays(today, settings.dueRemindDays);
  const rows = await prisma.hrTrainingRecord.findMany({ where: { status: "ASSIGNED", dueOn: { lte: dateOf(soon) }, toldAt: { lte: new Date(now.getTime() - QUIET_AFTER_TOLD_MS) } } });
  const [titles, byId] = [await titlesOf(rows), new Map(directory.people.map((p) => [p.id, p]))];
  const asked = (r: HrTrainingRecord, late: boolean) => r.dueRemindedAt !== null && (!late || trainingToday(r.dueRemindedAt) > dayOf(r.dueOn)!);
  let sent = 0;
  for (const r of rows) {
    const [person, due] = [byId.get(r.userId), dayOf(r.dueOn)!];
    const late = due < today;
    if (!person || asked(r, late)) continue;
    const { count } = await prisma.hrTrainingRecord.updateMany({ where: { id: r.id, status: "ASSIGNED", dueRemindedAt: r.dueRemindedAt }, data: { dueRemindedAt: now } });
    if (count === 0) continue;
    const title = titles.get(r.courseId) ?? "A course";
    const [subject, line] = late ? ["Training overdue", `was due on ${longDay(due)}`] : ["Training due soon", `is due on ${longDay(due)}`];
    if (!(await sendTrainingNotice(person, `${subject}: ${title}`, `"${title}" ${line}. Open My training to finish it.`))) {
      await prisma.hrTrainingRecord.updateMany({ where: { id: r.id, dueRemindedAt: now }, data: { dueRemindedAt: r.dueRemindedAt } });
      continue;
    }
    sent += 1;
    const manager = late && settings.tellManagers && person.managerId ? byId.get(person.managerId) : undefined;
    if (manager && (await tellManager(manager, title, longDay(due)))) sent += 1;
  }
  return sent;
}

/** Never more than half of the time it is valid: a training of one month is not given again on the day it is done. */
export function expiryWindow(completedOn: string, expiresOn: string, setting: number): number {
  const valid = Math.round((dateOf(expiresOn).getTime() - dateOf(completedOn).getTime()) / DAY);
  return Math.min(setting, Math.floor(valid / 2));
}

const isEnding = (r: HrTrainingRecord, today: string, setting: number): boolean => {
  const ends = dayOf(r.expiresOn)!;
  return addDays(today, expiryWindow(dayOf(r.completedOn) ?? ends, ends, setting)) >= ends;
};
const hasNewerTraining = async (r: HrTrainingRecord): Promise<boolean> =>
  (await prisma.hrTrainingRecord.count({ where: { courseId: r.courseId, userId: r.userId, status: "DONE", id: { not: r.id }, OR: [{ expiresOn: null }, { expiresOn: { gt: r.expiresOn! } }] } })) > 0;

/** Once per training: the person is told and gets the course again, due on the day it ends. */
async function renew(r: HrTrainingRecord, person: HrAudiencePerson, course: HrTrainingCourse, today: string, now: Date): Promise<number> {
  const { count } = await prisma.hrTrainingRecord.updateMany({ where: { id: r.id, expiryRemindedAt: null }, data: { expiryRemindedAt: now } });
  if (count === 0 || (await hasNewerTraining(r))) return 0;
  const ends = dayOf(r.expiresOn)!;
  const id = course.archivedAt === null ? await giveCourse(prisma, { courseId: r.courseId, userId: r.userId, dueOn: ends < today ? today : ends }) : null;
  // The new record needs no message of its own.
  if (id !== null) await prisma.hrTrainingRecord.updateMany({ where: { id }, data: { toldAt: now } });
  // Null: they have it open already, perhaps since a round whose message did not go out.
  const again = course.archivedAt === null ? " The course is on your list again." : "";
  const told = await sendTrainingNotice(person, `Your training ends: ${course.title}`, `"${course.title}" is valid until ${longDay(ends)}.${again} Open My training to see it.`);
  if (!told) await prisma.hrTrainingRecord.updateMany({ where: { id: r.id, expiryRemindedAt: now }, data: { expiryRemindedAt: null } });
  return told ? 1 : 0;
}
async function renewEnding(directory: HrAudienceDirectory, settings: HrTrainingSettings, today: string, now: Date): Promise<number> {
  const rows = await prisma.hrTrainingRecord.findMany({ where: { status: "DONE", expiryRemindedAt: null, expiresOn: { lte: dateOf(addDays(today, settings.expiryRemindDays)) } } });
  if (rows.length === 0) return 0;
  const courses = new Map((await prisma.hrTrainingCourse.findMany({ where: { id: { in: rows.map((r) => r.courseId) } } })).map((c) => [c.id, c]));
  const byId = new Map(directory.people.map((p) => [p.id, p]));
  let sent = 0;
  for (const r of rows.filter((x) => isEnding(x, today, settings.expiryRemindDays))) {
    const [person, course] = [byId.get(r.userId), courses.get(r.courseId)];
    if (person && course) sent += await renew(r, person, course, today, now);
  }
  return sent;
}

/** By the worker, also while the module is off. The bytes first, then the row: nothing points at a certificate that was replaced or erased. */
export const sweepShreddedCertificates = () =>
  removeShreddedHrSupportFiles(
    (afterId, take) => prisma.hrTrainingCertificate.findMany({ where: { id: { gt: afterId }, shreddedAt: { not: null }, storageKey: { not: null } }, orderBy: { id: "asc" }, take, select: { id: true, storageKey: true } }),
    (id) => prisma.hrTrainingCertificate.deleteMany({ where: { id, shreddedAt: { not: null } } })
  );

/** The worker's round. */
export async function runHrTraining(now: Date = new Date()): Promise<number> {
  const [directory, settings] = await Promise.all([loadHrAudience(prisma), getHrModuleSettings("training")]);
  const today = trainingToday(now);
  await applyRules(directory, today);
  const ending = await renewEnding(directory, settings, today, now);
  return ending + (await tellNewTraining(directory, now)) + (await remindDue(directory, settings, today, now));
}

/** When a training that was done on `completedOn` ends; null: never. */
export const trainingEnd = (completedOn: string, validMonths: number | null): string | null => (validMonths === null ? null : hrTrainingAddMonths(completedOn, validMonths));

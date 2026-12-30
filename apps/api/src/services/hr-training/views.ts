/** Training records as somebody may see them: the person their own, HR everything, a manager how far their people are (no file, no note). */
import type { HrTrainingCourse, HrTrainingRecord, HrTrainingSession } from "@prisma/client";
import { hrTrainingStateOf, type HrTrainingGoalRef, type HrTrainingRecordView, type HrTrainingSessionView, type HrTrainingState } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import type { HrAudiencePerson } from "../hr-audience.js";
import { getHrModuleSettings } from "../hr-module-settings.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";
import { whyNotAlone } from "../hr-learning/authors.js";
import { coursesWithLessons } from "../hr-learning/guard.js";
import { openHrText } from "../hr-support/seal.js";
import { mayConfigure, mayView } from "../hr-performance/core.js";
import { goalsOf } from "../hr-performance/records.js";
import { hasModule } from "../module-access.service.js";
import { addDays, dayOf, isOpenRecord, trainingToday, type HrTrainingActor } from "./core.js";

type TrainingActor = Pick<HrTrainingActor, "id" | "permissions" | "deniedModules">;
export type TrainingReader = "SELF" | "HR" | "MANAGER";
export interface TrainingClock {
  today: string;
  soon: string;
}
export async function trainingClock(now: Date = new Date()): Promise<TrainingClock> {
  const [today, { expiryRemindDays }] = [trainingToday(now), await getHrModuleSettings("training")];
  return { today, soon: addDays(today, expiryRemindDays) };
}
export const recordState = (r: Pick<HrTrainingRecord, "status" | "dueOn" | "expiresOn">, { today, soon }: TrainingClock): HrTrainingState => hrTrainingStateOf({ status: r.status, dueOn: dayOf(r.dueOn), expiresOn: dayOf(r.expiresOn) }, today, soon);

/* ---------- Sessions ---------- */

/** Who holds a seat: open and done records alike. */
export async function sessionViews(sessions: readonly HrTrainingSession[]): Promise<Map<string, HrTrainingSessionView>> {
  const seats = await prisma.hrTrainingRecord.groupBy({ by: ["sessionId"], where: { sessionId: { in: sessions.map((s) => s.id) }, status: { not: "CANCELLED" } }, _count: { _all: true } });
  const taken = new Map(seats.map((s) => [s.sessionId, s._count._all]));
  return new Map(sessions.map((s) => [s.id, { id: s.id, startsAt: s.startsAt.toISOString(), endsAt: s.endsAt.toISOString(), place: s.place, seats: s.seats, taken: taken.get(s.id) ?? 0, cancelled: s.cancelledAt !== null }]));
}

/* ---------- Goals ---------- */

const goalKey = (entryId: string, goalId: string) => `${entryId}:${goalId}`;
/**
 * The titles, by the rules of performance (hr-performance/visibility.ts) and not by those of the register: with the module off nobody sees
 * them; the person sees their own copy; the reviewer of that entry and HR see what was last sent. A manager who is not the reviewer, or a
 * reader whose role has lost that part of Performance, sees none.
 */
async function goalTitles(rows: readonly HrTrainingRecord[], reader: TrainingActor): Promise<Map<string, string>> {
  const ids = [...new Set(rows.flatMap((r) => r.perfEntryId ?? []))];
  if (ids.length === 0 || !(await isHrmsModuleOn("performance"))) return new Map();
  const [entries, sheets] = await Promise.all([
    prisma.hrPerfEntry.findMany({ where: { id: { in: ids }, erasedAt: null }, select: { id: true, userId: true, reviewerId: true } }),
    prisma.hrPerfSheet.findMany({ where: { entryId: { in: ids } }, select: { entryId: true, goals: true, sentGoals: true, submittedAt: true } })
  ]);
  const entryOf = new Map(entries.map((e) => [e.id, e]));
  return new Map(
    sheets.flatMap((s) => {
      const copy = goalCopyFor(reader, entryOf.get(s.entryId));
      const sent = s.submittedAt === null ? null : s.sentGoals;
      return goalsOf({ OWN: s.goals, SENT: sent, NONE: null }[copy]).map((g) => [goalKey(s.entryId, g.id), g.title] as const);
    })
  );
}
type GoalCopy = "OWN" | "SENT" | "NONE";
/** Pure: which copy of the goals of an entry this reader may know. */
export function goalCopyFor(reader: TrainingActor, entry: { userId: string; reviewerId: string } | undefined): GoalCopy {
  if (!entry) return "NONE";
  if (entry.userId === reader.id) return hasModule(reader, "performance.mine") ? "OWN" : "NONE";
  if (entry.reviewerId === reader.id && hasModule(reader, "performance.team")) return "SENT";
  return (mayView(reader) || mayConfigure(reader)) && hasModule(reader, "performance.cycles") ? "SENT" : "NONE";
}
/** What a person can link a course to: the goals of their entries that are still running. */
export async function linkableGoals(actor: TrainingActor): Promise<HrTrainingGoalRef[]> {
  if (!hasModule(actor, "performance.mine") || !(await isHrmsModuleOn("performance"))) return [];
  const userId = actor.id;
  const entries = await prisma.hrPerfEntry.findMany({ where: { userId, erasedAt: null, publishedAt: null }, orderBy: { createdAt: "desc" }, take: 5, select: { id: true, cycleId: true } });
  const running = new Set((await prisma.hrPerfCycle.findMany({ where: { id: { in: entries.map((e) => e.cycleId) }, status: "OPEN" }, select: { id: true } })).map((c) => c.id));
  const sheets = await prisma.hrPerfSheet.findMany({ where: { entryId: { in: entries.filter((e) => running.has(e.cycleId)).map((e) => e.id) } }, select: { entryId: true, goals: true } });
  return sheets.flatMap((s) => goalsOf(s.goals).filter((g) => g.title !== "").map((g) => ({ entryId: s.entryId, goalId: g.id, title: g.title })));
}

/* ---------- Records ---------- */

/** The courses the reader may mark done themselves, by the rules of finishMyTraining (mine.ts). */
async function finishedAlone(courses: readonly HrTrainingCourse[], userId: string): Promise<Set<string>> {
  const possible = courses.filter((c) => c.selfComplete && !c.needsCertificate);
  const reasons = await Promise.all(possible.map((c) => whyNotAlone(prisma, c, userId)));
  return new Set(possible.filter((_, i) => reasons[i] === null).map((c) => c.id));
}

function canOf(r: HrTrainingRecord, course: HrTrainingCourse, reader: TrainingReader, own: boolean, alone: boolean): HrTrainingRecordView["can"] {
  const [todo, open, hr, self] = [r.status === "ASSIGNED", isOpenRecord(r), reader === "HR", reader === "SELF"];
  return {
    finish: todo && ((self && alone) || (hr && !own)),
    upload: self && open && course.needsCertificate,
    check: hr && !own && r.status === "CHECK",
    takeBack: hr && open,
    linkGoal: self && open,
    chooseSession: todo && (self || hr)
  };
}

export interface TrainingViewer {
  actor: TrainingActor;
  reader: TrainingReader;
}
/** In the order given. A record of somebody who is not in `people` is left out: the register is about the people who work here. */
export async function recordViews(rows: readonly HrTrainingRecord[], people: ReadonlyMap<string, HrAudiencePerson>, viewer: TrainingViewer, clock?: TrainingClock): Promise<HrTrainingRecordView[]> {
  const seesFiles = viewer.reader !== "MANAGER";
  const [at, courses, sessions, files, goals, lessons] = await Promise.all([
    clock ?? trainingClock(),
    prisma.hrTrainingCourse.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.courseId))] } } }),
    prisma.hrTrainingSession.findMany({ where: { id: { in: rows.flatMap((r) => r.sessionId ?? []) } } }).then(sessionViews),
    seesFiles ? prisma.hrTrainingCertificate.findMany({ where: { recordId: { in: rows.map((r) => r.id) }, shreddedAt: null }, select: { id: true, recordId: true, nameEnc: true, mime: true, sizeBytes: true } }) : [],
    goalTitles(rows, viewer.actor),
    coursesWithLessons(rows.map((r) => r.courseId))
  ]);
  const todo = new Set(rows.filter((r) => r.status === "ASSIGNED").map((r) => r.courseId));
  const alone = viewer.reader === "SELF" ? await finishedAlone(courses.filter((c) => todo.has(c.id)), viewer.actor.id) : new Set<string>();
  const courseOf = new Map(courses.map((c) => [c.id, c]));
  const fileOf = new Map(files.map((f) => [f.recordId, { id: f.id, name: openHrText("HrTrainingCertificate", f.id, "name", f.nameEnc) ?? "Certificate", mime: f.mime, sizeBytes: f.sizeBytes }]));
  return rows.flatMap((r) => {
    const [person, course] = [people.get(r.userId), courseOf.get(r.courseId)];
    if (!person || !course) return [];
    const goalTitle = r.perfEntryId && r.goalId ? goals.get(goalKey(r.perfEntryId, r.goalId)) : undefined;
    return [
      {
        id: r.id,
        version: r.version,
        person: { id: person.id, name: person.name, avatarUrl: person.avatarUrl, active: true },
        department: person.department,
        course: { id: course.id, title: course.title, summary: course.summary, provider: course.provider, link: course.link, needsCertificate: course.needsCertificate },
        state: recordState(r, at),
        dueOn: dayOf(r.dueOn),
        completedOn: dayOf(r.completedOn),
        expiresOn: dayOf(r.expiresOn),
        returnNote: seesFiles ? r.returnNote : "",
        session: r.sessionId === null ? null : (sessions.get(r.sessionId) ?? null),
        certificate: fileOf.get(r.id) ?? null,
        goal: goalTitle === undefined ? null : { entryId: r.perfEntryId!, goalId: r.goalId!, title: goalTitle },
        can: canOf(r, course, viewer.reader, r.userId === viewer.actor.id, alone.has(course.id)),
        ...(lessons.has(course.id) ? { hasLessons: true as const } : {})
      }
    ];
  });
}


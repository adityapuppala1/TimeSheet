/** The list of the register with its filters, its CSV, and the counts the HR report shows. Only people who work here now. */
import type { HrTrainingRecord } from "@prisma/client";
import { HR_TRAINING_PAGE_SIZE, HR_TRAINING_STATE_LABELS, hrTrainingRecordsQuerySchema, type HrTrainingRecords, type HrTrainingRecordsQuery, type HrTrainingState } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { audit } from "../audit.service.js";
import { loadHrAudience, type HrAudiencePerson } from "../hr-audience.js";
import { csvOf } from "../hr-insights/dashboard.js";
import { ipOf } from "../hr-organisation/org-shared.js";
import { assertTrainingWriter, dayOf, trainingInvalid, type HrTrainingActor } from "./core.js";
import { recordState, recordViews, trainingClock, type TrainingClock } from "./views.js";

const EXPORT_MAX = 10_000;
/** What needs somebody first. */
const ORDER: Record<HrTrainingState, number> = { CHECK: 0, OVERDUE: 1, TO_DO: 2, EXPIRED: 3, EXPIRING: 4, DONE: 5, CANCELLED: 6 };

interface Found {
  clock: TrainingClock;
  rows: HrTrainingRecord[];
  people: Map<string, HrAudiencePerson>;
}
async function find({ courseId, state, departmentId, q }: HrTrainingRecordsQuery): Promise<Found> {
  const [clock, directory] = await Promise.all([trainingClock(), loadHrAudience(prisma)]);
  const departments = departmentId === undefined ? null : directory.under([departmentId]);
  const search = q?.toLocaleLowerCase("en") ?? "";
  const wanted = directory.people.filter((p) => (departments === null || (p.departmentId !== null && departments.has(p.departmentId))) && p.name.toLocaleLowerCase("en").includes(search));
  const people = new Map(wanted.map((p) => [p.id, p]));
  const found = await prisma.hrTrainingRecord.findMany({ where: { courseId, status: state === "CANCELLED" ? "CANCELLED" : { not: "CANCELLED" } } });
  const nameOf = (r: HrTrainingRecord) => people.get(r.userId)!.name;
  const rows = found.filter((r) => people.has(r.userId)).map((r) => ({ r, s: recordState(r, clock) })).filter(({ s }) => state === undefined || s === state);
  rows.sort((a, b) => ORDER[a.s] - ORDER[b.s] || (dayOf(a.r.dueOn) ?? "9").localeCompare(dayOf(b.r.dueOn) ?? "9") || nameOf(a.r).localeCompare(nameOf(b.r)) || a.r.id.localeCompare(b.r.id));
  return { clock, rows: rows.map(({ r }) => r), people };
}

export async function listTrainingRecords(actor: HrTrainingActor, query: unknown): Promise<HrTrainingRecords> {
  assertTrainingWriter(actor);
  const filters = hrTrainingRecordsQuerySchema.parse(query);
  const page = Number(filters.page ?? 1);
  const { clock, rows, people } = await find(filters);
  const shown = rows.slice((page - 1) * HR_TRAINING_PAGE_SIZE, page * HR_TRAINING_PAGE_SIZE);
  return { items: await recordViews(shown, people, { actor, reader: "HR" }, clock), total: rows.length, page, pageSize: HR_TRAINING_PAGE_SIZE };
}

/** The same list as a file, on record before it is sent: filter names only. */
export async function exportTrainingRecords(actor: HrTrainingActor, query: unknown): Promise<{ text: string; name: string }> {
  assertTrainingWriter(actor);
  const filters = hrTrainingRecordsQuerySchema.omit({ page: true }).parse(query);
  const { clock, rows, people } = await find(filters);
  if (rows.length > EXPORT_MAX) throw trainingInvalid("This is too much for one file. Choose a course or a department.");
  const views = await recordViews(rows, people, { actor, reader: "HR" }, clock);
  await audit(actor.id, "hr.training_exported", "HrTrainingRecord", "register", { filters: Object.keys(filters), rows: views.length }, ipOf(actor));
  const head = ["Name", "Department", "Course", "Provider", "Status", "Due", "Done on", "Valid until", "Certificate"];
  const lines = views.map((v) => [v.person.name, v.department, v.course.title, v.course.provider, HR_TRAINING_STATE_LABELS[v.state], v.dueOn, v.completedOn, v.expiresOn, v.certificate ? "Yes" : "No"]);
  return { text: csvOf([head, ...lines]), name: `training-${clock.today}.csv` };
}

export interface TrainingCount {
  courseId: string;
  departmentId: string | null;
  state: HrTrainingState;
}
/** One line for each training of somebody who works here, for the HR report. */
export async function trainingCounts(departmentId?: string): Promise<TrainingCount[]> {
  const { clock, rows, people } = await find({ departmentId });
  return rows.map((r) => ({ courseId: r.courseId, departmentId: people.get(r.userId)!.departmentId, state: recordState(r, clock) }));
}

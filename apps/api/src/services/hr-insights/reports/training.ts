/** Training of the people who work here now: what is open, late, done and ended, by course or department. Counts only. */
import { prisma } from "../../../config/prisma.js";
import { trainingCounts, type TrainingCount } from "../../hr-training/records.js";
import { bars, byName, column, figure, groupBy, percentOf, rowOf, totalOf, type ReportBuilder } from "./shape.js";

const COLUMNS = [column("all", "All"), column("open", "Open"), column("overdue", "Overdue"), column("done", "Done"), column("ended", "Ended"), column("share", "Done, percent", "PERCENT")];
function cellsOf(own: readonly TrainingCount[]): (number | null)[] {
  const count = (...states: string[]) => own.filter((r) => states.includes(r.state)).length;
  const done = count("DONE", "EXPIRING");
  return [own.length, count("TO_DO", "OVERDUE", "CHECK"), count("OVERDUE"), done, count("EXPIRED"), percentOf(done, own.length)];
}

export const trainingReport: ReportBuilder = async ({ filters, by }) => {
  const rows = await trainingCounts(filters.departmentId);
  const byDepartment = by === "DEPARTMENT";
  const select = { id: true, name: true } as const;
  const names = new Map(
    byDepartment ? (await prisma.hrDepartment.findMany({ select })).map((d) => [d.id, d.name] as const) : (await prisma.hrTrainingCourse.findMany({ select: { id: true, title: true } })).map((c) => [c.id, c.title] as const)
  );
  const groups = [...groupBy(rows, (r) => (byDepartment ? (r.departmentId ?? "") : r.courseId))].map(([id, own]) => ({ name: names.get(id) ?? "No department", cells: cellsOf(own), link: byDepartment ? "/app/people/training" : `/app/people/training?course=${encodeURIComponent(id)}` }));
  const [all, open, overdue, done, ended, share] = cellsOf(rows);
  return {
    notes: [],
    summary: [figure("Open", open!), figure("Overdue", overdue!), figure("Done and valid", done!), figure("Done, percent", share!, "PERCENT")],
    chart: bars("group", "done", "open"),
    columns: [column("group", byDepartment ? "Department" : "Course", "TEXT"), ...COLUMNS],
    rows: [...groups.sort(byName).map((g) => rowOf([g.name, ...g.cells], g.link)), ...(groups.length > 0 ? [totalOf(["Total", all!, open!, overdue!, done!, ended!, share!])] : [])]
  };
};

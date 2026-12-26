/** Headcount, and joiners and leavers (programme phase 9 D5, D11): people by the day they joined and left, in the department and site of today. */
import type { EmploymentTypeKey, HrReportBreakdown, HrReportNote } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { headcountAt, joinedIn, leftIn, loadDepartmentOf, loadInsightPeople, monthCounts, monthsOf, withoutJoinDate, type InsightPerson } from "../people.js";
import { getHrPositionSummary } from "../../hr-positions/positions.service.js";
import { getHrmsStatus } from "../../hrms-settings.service.js";
import { dayText, monthText } from "../viewer.js";
import { bars, byName, column, figure, groupBy, line, rowOf, sumOf, totalOf, type ReportBody, type ReportBuilder, type ReportInput } from "./shape.js";

export const EMPLOYMENT_TYPES: Record<EmploymentTypeKey, string> = { FULL_TIME: "Full time", PART_TIME: "Part time", CONTRACT: "Contract", INTERN: "Intern" };

type NameOf = (person: InsightPerson) => { id: string; name: string };

async function groupNames(by: HrReportBreakdown): Promise<NameOf> {
  if (by === "SITE") {
    const sites = new Map((await prisma.attendanceSite.findMany({ select: { id: true, name: true } })).map((s) => [s.id, s]));
    return (p) => sites.get(p.siteId ?? "") ?? { id: "", name: "No site" };
  }
  if (by === "EMPLOYMENT_TYPE") return (p) => ({ id: p.employmentType ?? "", name: EMPLOYMENT_TYPES[p.employmentType as EmploymentTypeKey] ?? "Not set" });
  const departmentOf = await loadDepartmentOf();
  return (p) => departmentOf(p.department);
}

/** The people the filters leave. */
async function chosenPeople({ filters }: ReportInput): Promise<InsightPerson[]> {
  const people = await loadInsightPeople();
  const { departmentId, siteId, employmentType } = filters;
  const departmentOf = departmentId === undefined ? null : await loadDepartmentOf();
  return people.filter((p) => (departmentOf === null || departmentOf(p.department).id === departmentId) && (siteId === undefined || p.siteId === siteId) && (employmentType === undefined || p.employmentType === employmentType));
}

interface GroupCounts {
  name: string;
  people: number;
  joined: number;
  left: number;
}
async function groupsOf(people: readonly InsightPerson[], input: ReportInput, by: HrReportBreakdown): Promise<GroupCounts[]> {
  const { range, today } = input;
  const nameOf = await groupNames(by);
  const names = new Map(people.map((p) => [nameOf(p).id, nameOf(p).name]));
  return [...groupBy(people, (p) => nameOf(p).id)]
    .map(([id, own]) => ({ name: names.get(id)!, people: headcountAt(own, range.to, today), joined: joinedIn(own, range.from, range.to, today), left: leftIn(own, range.from, range.to) }))
    .filter((g) => g.people + g.joined + g.left > 0)
    .sort(byName);
}

const notesOf = (people: readonly InsightPerson[], input: ReportInput): HrReportNote[] => {
  const { departmentId, siteId } = input.filters;
  const grouped = input.by === "DEPARTMENT" || input.by === "SITE" || departmentId !== undefined || siteId !== undefined;
  return [...(grouped ? ["CURRENT_DEPARTMENT" as const] : []), ...(withoutJoinDate(people) ? ["NO_JOIN_DATE" as const] : [])];
};

/** Positions belong to a department only, so the tile is there for the whole workspace, and once something is approved. */
async function approvedTile({ filters, range, today }: ReportInput): Promise<ReportBody["summary"]> {
  if (filters.departmentId ?? filters.siteId ?? filters.employmentType) return [];
  if (range.to < today || !(await getHrmsStatus()).enabled.positions) return [];
  const { approved, vacant } = await getHrPositionSummary();
  return approved > 0 ? [figure("Approved positions", approved, "NUMBER", `${vacant} empty`)] : [];
}

async function peopleReport(input: ReportInput, withPeople: boolean): Promise<ReportBody> {
  const { range, today, by = "MONTH" } = input;
  const people = await chosenPeople(input);
  const month = by === "MONTH";
  const groups = month ? monthCounts(people, monthsOf(range.from, range.to, today), today).map((m) => ({ ...m, name: monthText(m.month) })) : await groupsOf(people, input, by);
  const [joined, left] = [joinedIn(people, range.from, range.to, today), leftIn(people, range.from, range.to)];
  const atEnd = headcountAt(people, range.to, today);
  const net = joined - left;
  const cells = (g: Omit<GroupCounts, "name"> & { name: string }) => (withPeople ? [g.name, g.people, g.joined, g.left] : [g.name, g.joined, g.left, g.joined - g.left]);
  const labels = { MONTH: "Month", DEPARTMENT: "Department", SITE: "Site", EMPLOYMENT_TYPE: "Employment type" } as Partial<Record<HrReportBreakdown, string>>;
  const first = column("group", labels[by] ?? "Group", "TEXT");
  // Month ends are not added up: the last one is the headcount.
  const total = month ? { name: "Total", people: atEnd, joined, left } : { name: "Total", people: sumOf(groups, (g) => g.people), joined: sumOf(groups, (g) => g.joined), left: sumOf(groups, (g) => g.left) };
  const values = withPeople ? ["people"] : ["joined", "left"];
  return {
    notes: notesOf(people, input),
    summary: withPeople ? [figure("People", atEnd, "NUMBER", `on ${dayText(range.to)}`), figure("Joined", joined, "NUMBER", "in this period"), figure("Left", left, "NUMBER", "in this period"), ...(await approvedTile(input))] : [figure("Joined", joined), figure("Left", left), figure("Difference", net)],
    chart: month && withPeople ? line("group", ...values) : bars("group", ...values),
    columns: withPeople ? [first, column("people", month ? "People at month end" : "People"), column("joined", "Joined"), column("left", "Left")] : [first, column("joined", "Joined"), column("left", "Left"), column("difference", "Difference")],
    rows: [...groups.map((g) => rowOf(cells(g), "/app/people")), ...(groups.length > 0 ? [totalOf(cells(total))] : [])]
  };
}

export const headcountReport: ReportBuilder = (input) => peopleReport(input, true);
export const joinersLeaversReport: ReportBuilder = (input) => peopleReport(input, false);

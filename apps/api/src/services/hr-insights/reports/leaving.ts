/** Attrition and final settlements (programme phase 9 D12, D13): the numbers of phase 8, its small groups hidden by phase 8. */
import { hrLastFullHalf } from "@timesheet/shared";
import { exitLeaversOf, settlementMonths } from "../sources.js";
import { monthText } from "../viewer.js";
import { bars, column, figure, percentOf, rowOf, sumOf, totalOf, type ReportBuilder } from "./shape.js";

const EXITS = "/app/people/exits?view=numbers";

export const attritionReport: ReportBuilder = async ({ filters, today, by }) => {
  const byReason = by === "REASON";
  const numbers = await exitLeaversOf(filters.half ?? hrLastFullHalf(today), byReason);
  const groups = numbers.reasons ?? numbers.departments;
  return {
    notes: [...(byReason ? [] : ["CURRENT_DEPARTMENT" as const]), ...(groups.others === null ? [] : ["SMALL_GROUPS" as const]), ...(groups.hidden ? ["TOO_FEW" as const] : [])],
    summary: [figure("Attrition", numbers.attritionTenths === null ? null : numbers.attritionTenths / 10, "PERCENT"), figure("Left", numbers.leavers), figure("Resigned", numbers.resigned), figure("Left within a year", numbers.early)],
    chart: groups.items.length > 0 ? bars("group", "left") : null,
    columns: [column("group", byReason ? "Main reason" : "Department", "TEXT"), column("left", byReason ? "Exit interviews" : "Left")],
    rows: [
      ...groups.items.map((i) => rowOf([i.name, i.count], EXITS)),
      ...(groups.others === null ? [] : [{ kind: "OTHERS" as const, cells: [byReason ? "Other reasons" : "Other departments", groups.others], link: null }]),
      ...(groups.total === null || groups.total === 0 ? [] : [totalOf(["Total", groups.total])])
    ]
  };
};

export const settlementsReport: ReportBuilder = async ({ range }) => {
  const months = await settlementMonths(range.from, range.to);
  const [due, onTime, late, unpaid] = [sumOf(months, (m) => m.due), sumOf(months, (m) => m.onTime), sumOf(months, (m) => m.late), sumOf(months, (m) => m.unpaid)];
  return {
    notes: [],
    summary: [figure("Due", due), figure("Paid on time", onTime), figure("On time", percentOf(onTime, due - unpaid), "PERCENT"), figure("Not paid yet", unpaid)],
    chart: bars("month", "due", "onTime"),
    columns: [column("month", "Due in", "TEXT"), column("due", "Due"), column("onTime", "Paid on time"), column("late", "Paid late"), column("unpaid", "Not paid yet")],
    rows: [...months.map((m) => rowOf([monthText(m.month), m.due, m.onTime, m.late, m.unpaid], "/app/people/exits?view=settlement")), ...(due > 0 ? [totalOf(["Total", due, onTime, late, unpaid])] : [])]
  };
};

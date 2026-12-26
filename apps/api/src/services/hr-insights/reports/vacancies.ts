/** Approved, filled and empty positions: the numbers of the Positions page. */
import { getHrPositionSummary } from "../../hr-positions/positions.service.js";
import { bars, column, figure, rowOf, sumOf, totalOf, type ReportBuilder } from "./shape.js";

export const vacanciesReport: ReportBuilder = async ({ department }) => {
  const summary = await getHrPositionSummary();
  const departments = summary.departments.filter((d) => (department === null ? d.approved + d.pending > 0 : d.id === department.id));
  const [approved, filled, vacant, pending] = [sumOf(departments, (d) => d.approved), sumOf(departments, (d) => d.filled), sumOf(departments, (d) => d.vacant), sumOf(departments, (d) => d.pending)];
  return {
    notes: [],
    summary: [
      figure("Approved", department === null ? summary.approved : approved),
      figure("Filled", department === null ? summary.filled : filled),
      figure("Empty", department === null ? summary.vacant : vacant),
      // Known for the whole company only.
      ...(department === null ? [figure("Average days empty", summary.averageDaysVacant, "DAYS")] : [])
    ],
    chart: bars("department", "filled", "vacant"),
    columns: [column("department", "Department", "TEXT"), column("approved", "Approved"), column("filled", "Filled"), column("vacant", "Empty"), column("pending", "Waiting for approval")],
    rows: [...departments.map((d) => rowOf([d.name, d.approved, d.filled, d.vacant, d.pending], "/app/people/organisation?tab=positions")), ...(departments.length > 0 ? [totalOf(["Total", approved, filled, vacant, pending])] : [])]
  };
};

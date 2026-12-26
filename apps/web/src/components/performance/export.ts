/** Saves one of a cycle's CSV files. The server neutralises formula characters and audits the download. */
import type { HrPerfCycleView, HrPerfExportKind } from "@timesheet/shared";
import { hrPerfApi } from "../../services/hr-perf-api";

export async function downloadExport(cycle: Pick<HrPerfCycleView, "id" | "name">, kind: HrPerfExportKind): Promise<void> {
  const blob = await hrPerfApi.exportCsv(cycle.id, kind);
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${cycle.name.replace(/[^\w-]+/g, "-")}-${kind}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

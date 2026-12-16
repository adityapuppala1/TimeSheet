/**
 * HRMS phase 8 (plan 8 D6): the data access log's CSV file. PURE: rows in, text out.
 *
 * Every cell goes through csvCell (utils/csv.ts): formula-injection safe (a cell a spreadsheet would evaluate gets an
 * apostrophe), quotes doubled, newlines collapsed. UTF-8 with a BOM, CRLF line ends, times in UTC ISO 8601. The rows are the
 * same views the page shows (services/hr-access-report/access-report.service.ts builds them), so the file can never carry
 * more than the page: no value, no free text, and no id (a person's id is a link target on the page and is not written here).
 */
import type { HrAccessLogRow, HrAccessLogSubject } from "@timesheet/shared";
import { CSV_EOL, UTF8_BOM, csvCell } from "../../utils/csv.js";

/** Gap fix A1 adds "Device" last, so a reader keyed on the first seven columns is unchanged. */
export const HR_ACCESS_LOG_CSV_COLUMNS = ["When (UTC)", "Who", "What", "Whose data", "Rows", "Detail", "IP address", "Device"] as const;

/** The anonymiser's name for an erased candidate (hr-retention/anonymiser.ts HR_FORMER_CANDIDATE_NAME). */
const FORMER_CANDIDATE = "Former candidate";

/** The Whose column as plain text. The page renders the same subject with a link and a badge. */
export function hrAccessLogWhoseText(subject: HrAccessLogSubject, ownData: boolean): string {
  switch (subject.kind) {
    case "person":
      return ownData ? `${subject.name} (their own data)` : subject.name;
    case "candidate":
      return subject.name === FORMER_CANDIDATE ? FORMER_CANDIDATE : `Candidate: ${subject.name}`;
    case "workspace":
      return "Whole workspace";
    case "none":
      return "";
  }
}

function lineOf(row: HrAccessLogRow): string {
  return [
    new Date(row.at).toISOString(),
    row.actor.name,
    row.label,
    hrAccessLogWhoseText(row.subject, row.ownData),
    row.subject.kind === "workspace" && row.subject.rows !== null ? String(row.subject.rows) : "",
    row.detail ?? "",
    row.ip ?? "Not recorded",
    row.device ?? "Not recorded"
  ]
    .map(csvCell)
    .join(",");
}

/** The whole file: BOM, the header, one line per row, each ending CRLF. */
export function buildHrAccessLogCsv(rows: readonly HrAccessLogRow[]): string {
  return UTF8_BOM + [HR_ACCESS_LOG_CSV_COLUMNS.map(csvCell).join(","), ...rows.map(lineOf)].map((line) => line + CSV_EOL).join("");
}

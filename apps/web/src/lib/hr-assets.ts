/** Pure helpers of the asset screens: the status tag, the warranty month and the import file. */
import type { HrAssetImportInput, HrAssetRow, HrAssetStatus } from "@timesheet/shared";
import { HR_ASSET_STATUS_LABELS } from "@timesheet/shared";
import { toCsv } from "./csv-export";

const TONE: Record<HrAssetStatus, "success" | "default" | "muted" | "warning" | "destructive"> = { IN_STOCK: "muted", RESERVED: "default", ISSUED: "success", REPAIR: "warning", LOST: "destructive", RETIRED: "muted" };

/** Somebody who left still holding it, or a loan past its day, says so before the plain state. */
export function assetTag(row: Pick<HrAssetRow, "status" | "overdue">): { text: string; tone: (typeof TONE)[HrAssetStatus] } {
  if (row.overdue === "LEFT") return { text: "Not returned", tone: "destructive" };
  if (row.overdue === "LOAN") return { text: "Loan overdue", tone: "destructive" };
  return { text: HR_ASSET_STATUS_LABELS[row.status], tone: TONE[row.status] };
}

/** "Mar 2028". */
export const warrantyMonth = (day: string | null) => (day ? new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" }) : "None");

/** The row button's word. Opening the asset is where the allowed actions are. */
export function rowButton(row: Pick<HrAssetRow, "status" | "overdue" | "can">): { text: string; main: boolean; intent: "issue" | "remind" | null } {
  if (row.overdue && row.can.remind) return { text: "Remind", main: false, intent: "remind" };
  if (row.can.issue) return { text: "Issue", main: row.status === "RESERVED", intent: "issue" };
  return { text: "Open", main: false, intent: null };
}

export const ASSET_COLUMNS = ["code", "type", "model", "serial", "condition", "purchased_on", "cost", "warranty_ends_on", "site", "holder"] as const;

export function assetCsvSample(): string {
  return toCsv(ASSET_COLUMNS, [["", "Laptop", "ThinkPad T14", "PF3ABC12", "New", "2026-11-02", "85000", "2029-11-01", "", ""]]);
}

export const assetCsvHeader = (header: string) => header.trim().toLowerCase().replace(/[\s-]+/g, "_");

export function assetCsvRows(data: ReadonlyArray<Record<string, unknown>>): HrAssetImportInput["rows"] {
  const cell = (row: Record<string, unknown>, key: string) => String(row[key] ?? "").trim();
  return data.map((row) => ({
    code: cell(row, "code"),
    type: cell(row, "type"),
    model: cell(row, "model"),
    serial: cell(row, "serial"),
    condition: cell(row, "condition"),
    purchasedOn: cell(row, "purchased_on"),
    cost: cell(row, "cost"),
    warrantyEndsOn: cell(row, "warranty_ends_on"),
    site: cell(row, "site"),
    holder: cell(row, "holder")
  }));
}

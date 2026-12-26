/** Cases, assets and expenses (programme phase 9 D11): the numbers of each page, over what the caller may see there. No satisfaction (D12). */
import { HR_ASSET_STATUS_LABELS, hrAssetStatuses, hrMoneyToMinor } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { hrAssetReader } from "../../hr-assets/access.js";
import { hrAssetCounts } from "../../hr-assets/views.js";
import { isLive } from "../../hr-helpdesk/case-views.js";
import { hrDeskCaseRows } from "../../hr-helpdesk/case-numbers.js";
import { hrCaseCategoryNamed } from "../../hr-helpdesk/settings.js";
import { getHrExpenseSums } from "../../hr-expenses/numbers.js";
import { sumText } from "../../hr-expenses/money.js";
import { monthsOf } from "../people.js";
import { monthText, startOfDay, startOfNextDay } from "../viewer.js";
import { bars, byName, column, figure, groupBy, rowOf, sumOf, totalOf, type ReportBuilder } from "./shape.js";

export const casesReport: ReportBuilder = async ({ viewer, range, today, by }) => {
  const [from, end] = [startOfDay(range.from), startOfNextDay(range.to)];
  const { settings, rows, isLate } = await hrDeskCaseRows(viewer, from);
  const within = (at: Date | null, start: Date, stop: Date) => at !== null && at >= start && at < stop;
  const count = (own: typeof rows, start: Date, stop: Date) => [own.filter((c) => within(c.createdAt, start, stop)).length, own.filter((c) => within(c.resolvedAt, start, stop)).length];
  const [raised, resolved] = count(rows, from, end);
  const open = rows.filter((c) => isLive(c.status));
  const late = rows.filter(isLate);
  const summary = [figure("Raised", raised), figure("Resolved", resolved), figure("Open now", open.length), figure("Past target now", late.length)];
  if (by === "MONTH") {
    const months = monthsOf(range.from, range.to, today).map((m) => [monthText(m.month), ...count(rows, startOfDay(m.from), startOfNextDay(m.to))]);
    return {
      notes: [],
      summary,
      chart: bars("month", "raised", "resolved"),
      columns: [column("month", "Month", "TEXT"), column("raised", "Raised"), column("resolved", "Resolved")],
      rows: [...months.map((cells) => rowOf(cells, "/app/people/cases")), ...(months.length > 0 ? [totalOf(["Total", raised, resolved])] : [])]
    };
  }
  const groups = [...groupBy(rows, (c) => c.categoryId)].map(([id, own]) => ({ name: hrCaseCategoryNamed(settings, id).name, cells: [...count(own, from, end), own.filter((c) => isLive(c.status)).length, own.filter(isLate).length] })).filter((g) => sumOf(g.cells, (n) => n) > 0);
  return {
    notes: [],
    summary,
    chart: bars("category", "raised", "open"),
    columns: [column("category", "Category", "TEXT"), column("raised", "Raised"), column("resolved", "Resolved"), column("open", "Open now"), column("late", "Past target now")],
    rows: [...groups.sort(byName).map((g) => rowOf([g.name, ...g.cells], "/app/people/cases")), ...(groups.length > 0 ? [totalOf(["Total", raised, resolved, open.length, late.length])] : [])]
  };
};

const ASSET_COLUMNS = hrAssetStatuses.filter((s) => s !== "RETIRED");

export const assetsReport: ReportBuilder = async ({ viewer, filters, by }) => {
  const { seeCost } = await hrAssetReader(viewer);
  const { counts, notReturned } = await hrAssetCounts(filters.siteId ?? null);
  const bySite = by === "SITE";
  const names = new Map((bySite ? await prisma.attendanceSite.findMany({ select: { id: true, name: true } }) : await prisma.hrAssetType.findMany({ select: { id: true, name: true } })).map((n) => [n.id, n.name]));
  // Costs of two currencies are never added: a reader of costs gets a line for each.
  const keyOf = (a: { typeId: string; siteId: string | null; currency: string }) => JSON.stringify([bySite ? (a.siteId ?? "") : a.typeId, seeCost ? a.currency : ""]);
  const missing = groupBy(notReturned, keyOf);
  const statusCells = (own: typeof counts) => ASSET_COLUMNS.map((s) => sumOf(own.filter((c) => c.status === s), (c) => c.assets));
  const costOf = (own: typeof counts) => (own.some((c) => c.cost !== null) ? String(sumOf(own, (c) => c.cost ?? 0)) : null);
  const groups = [...groupBy(counts, keyOf)].map(([key, own]) => {
    const [id, currency] = JSON.parse(key) as [string, string];
    const cells = [sumOf(own, (c) => c.assets), ...statusCells(own), missing.get(key)?.length ?? 0, ...(seeCost ? [costOf(own), currency] : [])];
    return { name: names.get(id) ?? (bySite ? "No site" : "Removed type"), cells, link: bySite || id === "" ? "/app/people/assets" : `/app/people/assets?typeId=${encodeURIComponent(id)}` };
  });
  const currencies = [...new Set(counts.map((c) => c.currency))];
  const totalCost = currencies.length === 1 ? [costOf(counts), currencies[0]] : [null, null];
  return {
    notes: [],
    summary: [figure("Issued", sumOf(counts.filter((c) => c.status === "ISSUED"), (c) => c.assets)), figure("In stock", sumOf(counts.filter((c) => c.status === "IN_STOCK"), (c) => c.assets)), figure("In repair", sumOf(counts.filter((c) => c.status === "REPAIR"), (c) => c.assets)), figure("Not returned", notReturned.length)],
    chart: bars("group", "ISSUED", "IN_STOCK"),
    columns: [column("group", bySite ? "Site" : "Type", "TEXT"), column("all", "All"), ...ASSET_COLUMNS.map((s) => column(s, HR_ASSET_STATUS_LABELS[s])), column("missing", "Not returned"), ...(seeCost ? [column("cost", "Purchase cost", "MONEY"), column("currency", "Currency", "TEXT")] : [])],
    rows: [...groups.sort(byName).map((g) => rowOf([g.name, ...g.cells], g.link)), ...(groups.length > 0 ? [totalOf(["Total", sumOf(counts, (c) => c.assets), ...statusCells(counts), notReturned.length, ...(seeCost ? totalCost : [])])] : [])]
  };
};

export const expensesReport: ReportBuilder = async ({ viewer, range, by }) => {
  const sums = await getHrExpenseSums(viewer, range);
  const groupings: Record<"CATEGORY" | "PROJECT" | "DEPARTMENT", { label: string; rows: { name: string; currency: string; amount: string }[] }> = {
    CATEGORY: { label: "Category", rows: sums.byCategory.map((s) => ({ ...s, name: s.category.name })) },
    PROJECT: { label: "Project", rows: sums.byProject.map((s) => ({ ...s, name: s.project?.name ?? "No project" })) },
    DEPARTMENT: { label: "Department", rows: sums.byDepartment.map((s) => ({ ...s, name: s.department ?? "No department" })) }
  };
  const lines = groupings[by === "PROJECT" || by === "DEPARTMENT" ? by : "CATEGORY"];
  const totals = [...groupBy(lines.rows, (r) => r.currency)].map(([currency, own]) => ({ currency, amount: sumText({ currency, minor: own.reduce((sum, r) => sum + hrMoneyToMinor(r.amount, currency), BigInt(0)) }) }));
  return {
    notes: [],
    summary: totals.slice(0, 4).map((t) => figure(`Approved and paid, ${t.currency}`, t.amount, "MONEY")),
    // Bars of two currencies cannot be compared, and an amount is text.
    chart: null,
    columns: [column("group", lines.label, "TEXT"), column("amount", "Approved and paid", "MONEY"), column("currency", "Currency", "TEXT")],
    rows: [...lines.rows.map((r) => rowOf([r.name, r.amount, r.currency])), ...totals.map((t) => totalOf(["Total", t.amount, t.currency]))]
  };
};

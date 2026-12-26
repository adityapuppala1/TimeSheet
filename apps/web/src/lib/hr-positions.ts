/** Pure rules for positions, the org chart and the headcount plan (HRMS programme phase 2). */
import {
  hrPositionInputSchema,
  type HrHeadcountPlanInput,
  type HrHeadcountPlanView,
  type HrOrgChartNode,
  type HrPositionInput,
  type HrPositionListState,
  type HrPositionRow,
  type HrPositionView
} from "@timesheet/shared";
import { fieldErrors } from "./hr-organisation";

export const HR_POSITION_STATE_LABELS: Record<HrPositionListState, string> = {
  ALL: "All statuses",
  VACANT: "Vacant",
  FILLED: "Filled",
  PENDING: "Waiting for approval",
  DRAFT: "Draft",
  FROZEN: "Frozen",
  CLOSED: "Closed"
};

export type TagVariant = "success" | "warning" | "info" | "muted";
const TAGS: Record<Exclude<HrPositionRow["status"], "OPEN">, { label: string; variant: TagVariant }> = {
  DRAFT: { label: "Draft", variant: "muted" },
  PENDING: { label: "Waiting for approval", variant: "info" },
  FROZEN: { label: "Frozen", variant: "muted" },
  CLOSED: { label: "Closed", variant: "muted" }
};

export const daysWord = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;

export function positionTag(row: Pick<HrPositionRow, "status" | "vacant" | "vacantDays">): { label: string; variant: TagVariant } {
  if (row.status !== "OPEN") return TAGS[row.status];
  if (!row.vacant) return { label: "Filled", variant: "success" };
  return { label: row.vacantDays === null ? "Vacant" : `Vacant ${daysWord(row.vacantDays)}`, variant: "warning" };
}

/** A vacant, open position with no requisition yet can start one. */
export const canHire = (row: Pick<HrPositionRow, "status" | "vacant" | "requisition">) => row.status === "OPEN" && row.vacant && row.requisition === null;

export interface PositionDraft {
  title: string;
  departmentId: string;
  designationId: string;
  gradeId: string;
  siteId: string;
  reportsTo: { id: string; name: string } | null;
  employmentType: string;
  budgeted: boolean;
  targetDate: string;
  replacementFor: { id: string; name: string } | null;
  reason: string;
}

export function toPositionDraft(p: HrPositionView | null): PositionDraft {
  return {
    title: p?.title ?? "",
    departmentId: p?.department.id ?? "",
    designationId: p?.designation.id ?? "",
    gradeId: p?.gradeInherited ? "" : (p?.grade?.id ?? ""),
    siteId: p?.site?.id ?? "",
    reportsTo: p?.reportsTo ? { id: p.reportsTo.id, name: `${p.reportsTo.code}, ${p.reportsTo.title}` } : null,
    employmentType: p?.employmentType ?? "FULL_TIME",
    budgeted: p?.budgeted ?? false,
    targetDate: p?.targetDate ?? "",
    replacementFor: p?.replacementFor ? { id: p.replacementFor.id, name: p.replacementFor.name } : null,
    reason: p?.reason ?? ""
  };
}

export function parsePositionDraft(d: PositionDraft): { input: HrPositionInput | null; errors: Record<string, string> } {
  const parsed = hrPositionInputSchema.safeParse({
    title: d.title,
    departmentId: d.departmentId,
    designationId: d.designationId,
    gradeId: d.gradeId || null,
    siteId: d.siteId || null,
    reportsToId: d.reportsTo?.id ?? null,
    employmentType: d.employmentType,
    budgeted: d.budgeted,
    targetDate: d.targetDate || null,
    replacementForId: d.replacementFor?.id ?? null,
    reason: d.reason
  });
  if (parsed.success) return { input: parsed.data, errors: {} };
  const errors = fieldErrors(parsed.error.issues);
  if (errors.departmentId) errors.departmentId = "Choose a department.";
  if (errors.designationId) errors.designationId = "Choose a designation.";
  return { input: null, errors };
}

/* ---------- Org chart ---------- */

export interface ChartBranch {
  node: HrOrgChartNode;
  children: ChartBranch[];
}

/** The flat list as a tree. A missing parent puts a node at the top; a loop never hides anyone. */
export function chartTree(nodes: readonly HrOrgChartNode[]): ChartBranch[] {
  const ids = new Set(nodes.map((n) => n.id));
  const under = new Map<string | null, HrOrgChartNode[]>();
  for (const n of nodes) {
    const key = n.parentId && ids.has(n.parentId) ? n.parentId : null;
    under.set(key, [...(under.get(key) ?? []), n]);
  }
  const seen = new Set<string>();
  const branch = (node: HrOrgChartNode): ChartBranch => {
    seen.add(node.id);
    return { node, children: (under.get(node.id) ?? []).filter((c) => !seen.has(c.id)).map(branch) };
  };
  const roots = (under.get(null) ?? []).map(branch);
  for (const n of nodes) if (!seen.has(n.id)) roots.push(branch(n));
  return roots;
}

/* ---------- Headcount plan ---------- */

export const HR_QUARTERS = ["January to March", "April to June", "July to September", "October to December"] as const;

export const cellKey = (departmentId: string, quarter: number) => `${departmentId}:${quarter}`;

/** The changed cells as a save, or the cells that are wrong. `edits` holds what was typed. */
/** What one typed cell saves: a number, null for "not planned", or why it cannot. */
function readCell(typed: string): { value: number | null; error?: string } {
  if (typed === "") return { value: null };
  if (!/^\d+$/.test(typed)) return { value: null, error: "Enter 0 or more." };
  if (Number(typed) > 100_000) return { value: null, error: "This number is too large." };
  return { value: Number(typed) };
}

export function planChanges(view: HrHeadcountPlanView, edits: Readonly<Record<string, string>>): { cells: HrHeadcountPlanInput["cells"]; errors: Record<string, string> } {
  const cells: HrHeadcountPlanInput["cells"] = [];
  const errors: Record<string, string> = {};
  for (const row of view.rows) {
    for (const [i, before] of row.approved.entries()) {
      const key = cellKey(row.departmentId, i + 1);
      const typed = edits[key]?.trim();
      if (typed === undefined) continue;
      const { value, error } = readCell(typed);
      if (error) errors[key] = error;
      else if (value !== before) cells.push({ departmentId: row.departmentId, quarter: i + 1, approved: value });
    }
  }
  return { cells, errors };
}

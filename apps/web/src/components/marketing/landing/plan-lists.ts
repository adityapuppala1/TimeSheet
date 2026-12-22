/**
 * WHAT: the per-plan lists the landing pricing cards print - a short list of five or six lines and the
 * full, grouped list - computed from the rows `PricingDialog.tsx` already defines.
 *
 * WHY NOTHING IS TYPED HERE. A plan's contents live in ONE place: `PLAN_COMPARISON_GROUPS` in
 * PricingDialog.tsx, whose tier-varying cells are read from `PLAN_TIER_LIMITS` (the constant the
 * control plane seeds and the API enforces). This file only SELECTS and FORMATS rows:
 *
 *  - the full list for a plan is every row whose cell for that plan is on, grouped as the dialog groups
 *    them; Enterprise lists only what it adds over Team ("Everything in Team, plus"), which is the rows
 *    whose Enterprise cell is on and differs from Team's;
 *  - the short list picks rows by LABEL (`SHORT`). A label that no longer exists is simply absent, so
 *    `plan-lists.test.ts` fails loudly instead of the card quietly printing fewer lines.
 *
 * A row that carries a value prints "Label: value" ("Active users: Up to 10"); a plain tick prints the
 * label. The wording is the dialog's own, so the card and the comparison cannot disagree.
 */
import { PLAN_COMPARISON_GROUPS, type Cell, type Row } from "../PricingDialog";

export type PlanKey = "starter" | "team" | "enterprise";
export const PLAN_KEYS: PlanKey[] = ["starter", "team", "enterprise"];

export interface PlanGroup {
  group: string;
  lines: string[];
}

/** Whether a cell means "this plan has it". `false` is the only off value; a string is a limit or a list. */
const isOn = (cell: Cell): boolean => cell !== false;

/** Short list rows, by the dialog's own labels. Five or six per plan. */
export const SHORT_LABELS: Record<PlanKey, string[]> = {
  starter: [
    "Active users",
    "Timesheets with overlap + daily-cap checks",
    "Ticketing: list, Kanban board, checklists, links",
    "Manager approvals with per-project SLA timers",
    "File storage",
    "Dedicated database, never shared with another tenant"
  ],
  team: [
    "Active users",
    "Attendance: punch-in, holiday calendars, missed-day reasons",
    "Employee profiles and HR documents",
    "Your provider, your key",
    "Single sign-on",
    "Automatic database backups"
  ],
  enterprise: [
    "Leave management",
    "Payroll hand-off",
    "Face verification at clock-in and approval",
    "Your own cloud",
    "Dedicated support + uptime SLA"
  ]
};

const ALL_ROWS: Row[] = PLAN_COMPARISON_GROUPS.flatMap(({ rows }) => rows);

/** Enterprise's short list opens with this, the phrase its expanded list already uses ("Everything in Team, plus"). */
export const ENTERPRISE_LEAD = "Everything in Team";

/** Rows whose label only makes sense inside their group ("Your provider, your key" is an AI row). The short
 *  list prints them as "<group lead>: <label>", the lead being the dialog's own group name before its dash. */
const NEEDS_GROUP = new Set(["Your provider, your key"]);

/** The part of a group name before " — " ("AI — always bring your own key" -> "AI"). */
const groupLead = (group: string): string => group.split(" — ")[0];

function groupOf(row: Row): string | undefined {
  return PLAN_COMPARISON_GROUPS.find(({ rows }) => rows.includes(row))?.group;
}

/** "Label" for a tick, "Label: value" for a cell that carries one. */
export function lineFor(row: Row, plan: PlanKey): string {
  const cell = row[plan];
  return typeof cell === "string" ? `${row.label}: ${cell}` : row.label;
}

/** The short list for a plan, in the order of `SHORT_LABELS`. Rows the plan does not include are dropped. */
export function shortLines(plan: PlanKey): string[] {
  const lines = SHORT_LABELS[plan].flatMap((label) => {
    const row = ALL_ROWS.find((candidate) => candidate.label === label);
    if (!row || !isOn(row[plan])) return [];
    const group = NEEDS_GROUP.has(label) ? groupOf(row) : undefined;
    return [group ? `${groupLead(group)}: ${lineFor(row, plan)}` : lineFor(row, plan)];
  });
  return plan === "enterprise" ? [ENTERPRISE_LEAD, ...lines] : lines;
}

/** The full list for a plan, grouped as the comparison dialog groups it. Empty groups are dropped. */
export function fullGroups(plan: PlanKey): PlanGroup[] {
  return PLAN_COMPARISON_GROUPS.map(({ group, rows }) => ({
    group,
    lines: rows
      .filter((row) => isOn(row[plan]) && (plan !== "enterprise" || row.enterprise !== row.team))
      .map((row) => lineFor(row, plan))
  })).filter((entry) => entry.lines.length > 0);
}

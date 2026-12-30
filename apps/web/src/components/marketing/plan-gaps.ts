/**
 * WHAT: which modules each line of the price list promises, and how a line is struck when a plan leaves one of them out.
 *
 * WHY. What a plan includes is decided part by part in the platform console ("Modules by plan"). A line stays only while the
 * plan has everything it names: the standard answer comes from PLAN_TIER_SUB_MODULE_DENIES (what a fresh install seeds), the
 * live one from GET /api/signup/status (`planGaps`). A line is only ever taken away here, never added.
 */
import { accessChildren, deniedByPlan, PLAN_TIER_SUB_MODULE_DENIES, type PlanTier } from "@timesheet/shared";
import type { Row } from "./PricingDialog";

/** Per plan, the modules and parts it leaves out. */
export type PlanGaps = Partial<Record<PlanTier, readonly string[]>>;
export const NO_GAPS: PlanGaps = {};
export interface PlanRowGroup {
  group: string;
  rows: Row[];
}

/** Row label -> everything it promises. A label that is not here promises no module of the catalogue. */
export const ROW_MODULES: Readonly<Record<string, readonly string[]>> = {
  "Timesheets with overlap + daily-cap checks": ["timesheets.log"],
  "Ticketing: list, Kanban board, checklists, links": ["tickets.items"],
  "Manager approvals with per-project SLA timers": ["timesheets.approvals"],
  "Automatic SLA escalation": ["timesheets.approvals"],
  "CSV + PDF exports": ["reports.timesheets"],
  "Timelines, dependencies and the critical path": ["planning.timeline"],
  "Approval chains and proofing on attachments": ["tickets.signoffs", "tickets.proofing"],
  "Capacity and resource management": ["planning.workload"],
  "AI project copilot": ["planning.suggestions"],
  "Attendance: punch-in, holiday calendars, missed-day reasons": ["attendance.punch"],
  "Employee profiles and HR documents": ["directory", "documents.files"],
  "Pre-joiners and onboarding checklists": ["onboarding.joiners", "onboarding.checklists"],
  "Leave management": ["leave.requests", "leave.approvals"],
  "HR policies: work from home, probation, leave encashment": ["leave.wfh", "probation"],
  "Positions and headcount plan": ["organisation.positions"],
  Hiring: ["hiring.requisitions", "hiring.jobs", "hiring.candidates", "hiring.referrals"],
  "Offboarding and exits": ["exits.manage", "exits.work"],
  "Payroll hand-off": ["payroll.months"],
  "Performance: goals, check-ins and review cycles": ["performance.mine", "performance.cycles"],
  "Feedback from colleagues, calibration and improvement plans": ["performance.plans"],
  "HR help: cases, policy answers and private reports": ["helpdesk.ask", "helpdesk.desk"],
  "Expense claims with approvals": ["expenses.claims"],
  "Company assets": ["assets.register"],
  "Pay records and pay reviews, encrypted": ["pay.records", "pay.reviews"],
  "Attendance integrations and AI attendance insights": ["attendance.integrations"],
  "Your provider, your key": ["ai"],
  "Chat and groups between colleagues": ["buddy.chat"],
  "Files in chat, checked for viruses": ["buddy.files"],
  "AI help in chats, on your own key": ["buddy.ai"],
  "Auto-triage, duplicate detection, writing assistant": ["ai.helpers"],
  "Email-to-ticket intake": ["tickets.items"],
  "Quality loop: capture, golden sets, prompt versions, evals": ["ai"],
  "AI activity log with per-decision feedback": ["ai"],
  "Insights: velocity, cycle time, workload, SLA compliance": ["reports.insights"],
  "Verified Work Attestations": ["reports.statements"],
  "Client-viewable share links for attestations": ["reports.statements"],
  "Cost analytics with rate snapshots": ["reports"],
  "Goals with measured progress": ["planning.goals"],
  "Change management": ["changes.requests"],
  "Security finding ingestion + VAPT uploads": ["reports.security"]
};

/** The seeded answer: what each plan leaves out by name, with what can't work without it. */
export const STANDARD_GAPS: PlanGaps = Object.fromEntries(Object.entries(PLAN_TIER_SUB_MODULE_DENIES).map(([tier, keys]) => [tier, [...deniedByPlan(keys).keys()]]));

/** A module is a gap when every part of it is. */
function isGap(gaps: readonly string[], key: string): boolean {
  if (gaps.includes(key)) return true;
  const parts = accessChildren(key);
  return parts.length > 0 && parts.every((part) => gaps.includes(part.key));
}

const COLUMNS = [["starter", "STARTER"], ["team", "TEAM"], ["enterprise", "ENTERPRISE"]] as const;

function strike(row: Row, gaps: PlanGaps): Row {
  const promised = ROW_MODULES[row.label] ?? [];
  const lost = COLUMNS.filter(([column, tier]) => row[column] !== false && promised.some((key) => isGap(gaps[tier] ?? [], key)));
  return lost.length === 0 ? row : { ...row, ...Object.fromEntries(lost.map(([column]) => [column, false])) };
}

export function withGaps(groups: readonly PlanRowGroup[], gaps: PlanGaps): PlanRowGroup[] {
  return groups.map(({ group, rows }) => ({ group, rows: rows.map((row) => strike(row, gaps)) }));
}

/**
 * WHAT: groups the ~70 transactional email templates into the product areas an administrator
 * thinks in (billing, timesheets, attendance, tickets…), and the search / status filter / sort the
 * Email templates screen and its analytics table run over them.
 * WHY BY PREFIX, NOT A LIST: template keys are added by every feature (`services/template-store
 * .service.ts`), and a hand-kept list would silently leave each new key out of its group. The key's
 * dotted prefix already names its area, so a new `leave.*` key lands under Leave the day it
 * ships. The few keys whose prefix is not their area (`sla.breach`, `reminder.punch_in`) are listed
 * explicitly, and anything unrecognised falls into "Other" rather than disappearing.
 * HOW: pure functions only — the page maps category ids to icons, so this file has no React and
 * is pinned by tests/unit/email-template-categories.test.ts.
 */

export type EmailTemplateCategoryId =
  | "account"
  | "billing"
  | "timesheets"
  | "attendance"
  | "leave"
  | "people"
  | "hiring"
  | "joining"
  | "exits"
  | "pay"
  | "tickets"
  | "face"
  | "digests"
  | "operations"
  | "other";

export interface EmailTemplateCategory {
  id: EmailTemplateCategoryId;
  label: string;
  description: string;
}

/** Display order. "Other" is last and only shown when something actually lands in it. */
export const EMAIL_TEMPLATE_CATEGORIES: EmailTemplateCategory[] = [
  { id: "account", label: "Account & access", description: "Sign-up, password, sign-in and joining a workspace." },
  { id: "billing", label: "Billing", description: "Trials, payments, plan changes and file storage limits." },
  { id: "timesheets", label: "Timesheets & approvals", description: "Submissions, approvals, reminders and escalations." },
  { id: "attendance", label: "Attendance", description: "Punches, late marks, payroll and absence alerts." },
  { id: "leave", label: "Leave", description: "Leave requests, decisions and days that will lapse." },
  { id: "people", label: "People & HR", description: "Record changes, documents, help desk, performance, equipment and reports." },
  { id: "hiring", label: "Hiring & candidates", description: "Emails to candidates, interviews and hiring approvals." },
  { id: "joining", label: "Onboarding & joining", description: "Joining pages and checklists for new starters." },
  { id: "exits", label: "Exits & probation", description: "Probation, resignations, clearance, handover and equipment to return." },
  { id: "pay", label: "Pay & expenses", description: "Payroll, pay records and expense claims. No amounts in any of them." },
  { id: "tickets", label: "Tickets", description: "Assignment, status, comments and SLA." },
  { id: "face", label: "Face verification", description: "Enrolment, flagged checks and reviews." },
  { id: "digests", label: "Digests & reports", description: "Scheduled weekly and periodic summaries." },
  { id: "operations", label: "Workflows & changes", description: "Approvals, change requests, maintenance and Buddy Chat alerts." },
  { id: "other", label: "Other", description: "Templates not in any group above." }
];

/** Keys whose prefix does not name their area. Checked before the prefix rules. */
const EXACT: Record<string, EmailTemplateCategoryId> = {
  "sla.breach": "timesheets",
  escalation: "timesheets",
  "deadline.reminder": "timesheets",
  "reminder.daily": "timesheets",
  "reminder.escalation.employee": "timesheets",
  "reminder.escalation.manager": "timesheets",
  "reminder.punch_in": "attendance",
  "reminder.punch_out": "attendance",
  "goal.digest": "digests",
  "report.scheduled": "digests",
  "user.invite": "account",
  // HR keys whose area is narrower than "People & HR", the home of every other hr.* key.
  "hr.wfh_cancelled": "attendance",
  "hr.interview": "hiring",
  "hr.feedback_due": "hiring",
  "hr.approval_waiting": "hiring",
  "hr.approval_decided": "hiring",
  "hr.checklist_overdue": "joining",
  "hr.probation": "exits",
  "hr.asset_return": "exits",
  "hr.payroll": "pay",
  "hr.payroll_action": "pay",
  "hr.pay_record": "pay",
  "hr.pay_round": "pay"
};

const WHOLE_KEYS = new Set(["welcome", "reset"]);

const PREFIX: Array<[string, EmailTemplateCategoryId]> = [
  ["welcome", "account"],
  ["reset", "account"],
  ["workspace.", "account"],
  ["account.", "account"],
  ["billing.", "billing"],
  ["storage.", "billing"],
  ["timesheet.", "timesheets"],
  ["reminder.", "timesheets"],
  ["attendance.", "attendance"],
  ["roster.", "attendance"],
  ["leave.", "leave"],
  ["hr.candidate_", "hiring"],
  ["hr.joiner_", "joining"],
  ["hr.exit", "exits"],
  ["hr.expense_", "pay"],
  ["hr.", "people"],
  ["ticket.", "tickets"],
  ["face.", "face"],
  ["digest.", "digests"],
  ["workflow.", "operations"],
  ["change.", "operations"],
  ["maintenance.", "operations"],
  ["buddy.", "operations"]
];

export function categoryOf(key: string): EmailTemplateCategoryId {
  const exact = EXACT[key];
  if (exact) return exact;
  for (const [prefix, id] of PREFIX) {
    // "welcome" and "reset" are whole keys; everything else is the start of a key.
    if (WHOLE_KEYS.has(prefix) ? key === prefix : key.startsWith(prefix)) return id;
  }
  return "other";
}

export function categoryLabel(id: EmailTemplateCategoryId): string {
  return EMAIL_TEMPLATE_CATEGORIES.find((c) => c.id === id)?.label ?? "Other";
}

/** The fields of a template card the filters read. Structural, so the page's row type fits. */
export interface FilterableTemplate {
  key: string;
  description: string;
  variables: string[];
  hasOverride: boolean;
  enabled: boolean;
}

/** The send counts the filters read — a subset of `EmailTemplateVolumeRow`. */
export interface TemplateVolume {
  total: number;
  failed: number;
  today: number;
}

export type TemplateStatusFilter = "all" | "customized" | "defaults" | "disabled" | "sent" | "never" | "failing";
export type TemplateSort = "category" | "name" | "sends" | "failures";

export const STATUS_FILTER_LABEL: Record<TemplateStatusFilter, string> = {
  all: "Any status",
  customized: "Customized",
  defaults: "Using defaults",
  disabled: "Disabled",
  sent: "Has sends",
  never: "Never sent",
  failing: "Has failures"
};

export const SORT_LABEL: Record<TemplateSort, string> = {
  category: "Group by area",
  name: "Name A–Z",
  sends: "Most sends",
  failures: "Most failures"
};

/**
 * Case-insensitive match on everything an administrator might type: the key with or without its
 * dots/underscores ("trial ending" finds `billing.trial_ending`), the description, the variables,
 * and the category's name ("billing" finds every billing template).
 */
export function matchesTemplateSearch(row: FilterableTemplate, needle: string): boolean {
  const query = needle.trim().toLowerCase();
  if (!query) return true;
  const spaced = row.key.replace(/[._]/g, " ").toLowerCase();
  const haystack = [
    row.key.toLowerCase(),
    spaced,
    row.description.toLowerCase(),
    categoryLabel(categoryOf(row.key)).toLowerCase(),
    ...row.variables.map((v) => v.toLowerCase())
  ];
  // Every word must appear somewhere, so "leave lapse" narrows instead of widening.
  return query.split(/\s+/).every((word) => haystack.some((field) => field.includes(word)));
}

export function matchesStatus(row: FilterableTemplate, volume: TemplateVolume | undefined, status: TemplateStatusFilter): boolean {
  switch (status) {
    case "all":
      return true;
    case "customized":
      return row.hasOverride;
    case "defaults":
      return !row.hasOverride;
    case "disabled":
      return !row.enabled;
    case "sent":
      return (volume?.total ?? 0) > 0;
    case "never":
      return (volume?.total ?? 0) === 0;
    case "failing":
      return (volume?.failed ?? 0) > 0;
  }
}

export interface TemplateFilter {
  search: string;
  category: EmailTemplateCategoryId | "all";
  status: TemplateStatusFilter;
  sort: TemplateSort;
}

/** Filter and sort. The chip counts are computed separately, from the same rows WITHOUT the
 *  category filter (see `countByCategory`), so a chip never reads zero just because another one is
 *  selected. */
export function filterTemplates<T extends FilterableTemplate>(
  rows: T[],
  filter: TemplateFilter,
  volumeOf: (key: string) => TemplateVolume | undefined
): T[] {
  const order = new Map(EMAIL_TEMPLATE_CATEGORIES.map((c, i) => [c.id, i]));
  return rows
    .filter(
      (row) =>
        (filter.category === "all" || categoryOf(row.key) === filter.category) &&
        matchesStatus(row, volumeOf(row.key), filter.status) &&
        matchesTemplateSearch(row, filter.search)
    )
    .sort((a, b) => {
      if (filter.sort === "name") return a.key.localeCompare(b.key);
      if (filter.sort === "sends") return (volumeOf(b.key)?.total ?? 0) - (volumeOf(a.key)?.total ?? 0) || a.key.localeCompare(b.key);
      if (filter.sort === "failures") return (volumeOf(b.key)?.failed ?? 0) - (volumeOf(a.key)?.failed ?? 0) || a.key.localeCompare(b.key);
      // Group order first; inside a group keep the server's order (Array.prototype.sort is stable),
      // which follows TEMPLATE_KEYS and so reads in the sequence each feature registered its emails.
      return (order.get(categoryOf(a.key)) ?? 99) - (order.get(categoryOf(b.key)) ?? 99);
    });
}

/** How many rows each category chip would show, given every filter EXCEPT the category itself. */
export function countByCategory<T extends FilterableTemplate>(
  rows: T[],
  filter: Pick<TemplateFilter, "search" | "status">,
  volumeOf: (key: string) => TemplateVolume | undefined
): Map<EmailTemplateCategoryId, number> {
  const counts = new Map<EmailTemplateCategoryId, number>();
  for (const row of rows) {
    if (!matchesStatus(row, volumeOf(row.key), filter.status) || !matchesTemplateSearch(row, filter.search)) continue;
    const id = categoryOf(row.key);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

/** Rows bucketed by category, in display order — the grouped view's sections. */
export function groupByCategory<T extends { key: string }>(rows: T[]): Array<{ category: EmailTemplateCategory; rows: T[] }> {
  const groups = new Map<EmailTemplateCategoryId, T[]>();
  for (const row of rows) {
    const id = categoryOf(row.key);
    const list = groups.get(id);
    if (list) list.push(row);
    else groups.set(id, [row]);
  }
  return EMAIL_TEMPLATE_CATEGORIES.filter((c) => groups.has(c.id)).map((category) => ({ category, rows: groups.get(category.id)! }));
}

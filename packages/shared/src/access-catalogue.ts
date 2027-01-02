/**
 * WHAT: the one list of everything the product does, as areas > modules > sub-modules, for "Roles & access" (Workspace
 * settings) and for the same choice per plan tier (platform console).
 * WHY one list: the server's route guard, the menus, Ask AI, search, mail and the two screens all read it, so a page and
 * its API can't disagree about who may open it. The rules that read it are in ./access-rules.ts.
 *
 * HOW TO ADD A FEATURE: add its sub-module here with its API rules and pages. tests/unit/role-access-routes.test.ts walks
 * every registered route and fails for one that is neither covered here nor in ACCESS_OPEN_ROUTES with a reason.
 *
 * API RULES are relative to /api and match as a prefix, whole segments only. `*` is one segment. "GET " limits a rule to
 * reading (GET, HEAD), "WRITE " to everything else. The most specific rule wins. The SAME rule under several sub-modules
 * means they share it: it closes only when all of them are off.
 *
 * Type-only import from ./index.js: index.ts re-exports this file, so a value import back would be a cycle.
 */
import type { Permission, RoleName } from "./index.js";

export type AccessAreaKey = "always" | "work" | "attendance" | "people" | "hiring" | "performance" | "money" | "support" | "insights" | "admin";

/** The workspace switches a module can depend on. The server fills in their state (role-access.service.ts). */
export type AccessSwitch =
  | "planning"
  | "timeline"
  | "goals"
  | "sprints"
  | "resourceManagement"
  | "requestForms"
  | "approvals"
  | "proofing"
  | "changeManagement"
  | "attendance"
  | "leave"
  | "wfh"
  | "roster"
  | "overtime"
  | "lateMarks"
  | "corrections"
  | "kiosk"
  | "celebrations"
  | "probation"
  | "faceVerification"
  | "ai"
  | "hrCore"
  | "hrDocuments"
  | "hrOnboarding"
  | "hrOffboarding"
  | "hrPayroll"
  | "hrPositions"
  | "hrHiring"
  | "hrPerformance"
  | "hrHelpdesk"
  | "hrExpenses"
  | "hrAssets"
  | "hrPay"
  | "hrAnnouncements"
  | "hrSurveys"
  | "hrTraining"
  | "hrBenefits"
  | "hrLearning"
  | "hrConnectors"
  | "hrSalary"
  | "buddyChat"
  | "buddyFiles"
  | "buddyAi"
  | "buddyInvestigations"
  | "buddyPrivate";

export interface AccessArea {
  key: AccessAreaKey;
  title: string;
  summary: string;
}

export interface AccessLink {
  key: string;
  /** What is lost when that one is off. One plain sentence. */
  loses: string;
}

export interface AccessByName {
  /** The roles that open it without being named. */
  roles: readonly RoleName[];
  /** Who names the others. One plain sentence. */
  note: string;
}

export interface AccessEntry {
  key: string;
  title: string;
  /** What it does, in one sentence. */
  summary: string;
  area: AccessAreaKey;
  /** null for a module. */
  parent: string | null;
  /** The plan capabilities it needs (PlanTierLimit columns), its module's included. */
  plan: readonly string[];
  /** The workspace switches it needs, its module's included. */
  switches: readonly AccessSwitch[];
  /** The permission keys it uses. A key leaves a role only when every sub-module that uses it is off. */
  permissions: readonly Permission[];
  api: readonly string[];
  pages: readonly string[];
  /** Hard: this can't work without them. */
  needs: readonly string[];
  /** Soft: this works, with something missing. */
  worksWith: readonly AccessLink[];
  /** Email template keys. */
  emails: readonly string[];
  /** The roles it can be offered to. SUPER_ADMIN is always one of them. */
  roles: readonly RoleName[];
  /** Why the other roles can't have it. null when every role can. */
  notForReason: string | null;
  /** Set = the other roles can open it only when they are named for it. It stays in `roles`, so it can be switched off for them. */
  byName: AccessByName | null;
  /** Set = nobody can switch it off, and why. */
  alwaysOn: string | null;
}

export const ACCESS_AREAS: readonly AccessArea[] = [
  { key: "always", title: "Always on", summary: "What every person keeps, whatever their role." },
  { key: "work", title: "Work", summary: "Timesheets, tickets, projects, planning and changes." },
  { key: "attendance", title: "Attendance & Leave", summary: "Punch-in, corrections, roster, leave and work from home." },
  { key: "people", title: "People (HR)", summary: "Employee records, documents, joining, leaving and policies." },
  { key: "hiring", title: "Hiring", summary: "Requisitions, jobs, candidates, interviews and offers." },
  { key: "performance", title: "Performance", summary: "Goals, reviews, feedback and improvement plans." },
  { key: "money", title: "Money", summary: "Pay records, payroll, expenses and company equipment." },
  { key: "support", title: "Support", summary: "HR help and HR cases." },
  { key: "insights", title: "Insights & AI", summary: "Reports, dashboards, Ask AI, agents and workflows." },
  { key: "admin", title: "Administration", summary: "Users, projects, settings and system pages." }
];

/* ---------- Role groups ---------- */

const EVERYONE: readonly RoleName[] = ["SUPER_ADMIN", "ADMIN", "HR_ADMIN", "HR", "MANAGER", "TEAM_LEAD", "RECRUITER", "EMPLOYEE"];
const SUPER: readonly RoleName[] = ["SUPER_ADMIN"];
const ADMINS: readonly RoleName[] = ["SUPER_ADMIN", "ADMIN"];
const LEADS: readonly RoleName[] = ["SUPER_ADMIN", "ADMIN", "MANAGER", "TEAM_LEAD"];
const HR_TEAM: readonly RoleName[] = ["SUPER_ADMIN", "HR_ADMIN", "HR"];
const HR_ADMINS: readonly RoleName[] = ["SUPER_ADMIN", "HR_ADMIN"];
const HIRING_TEAM: readonly RoleName[] = ["SUPER_ADMIN", "HR_ADMIN", "HR", "RECRUITER"];

const SUPER_ONLY = "Only super admins can open this.";
const ADMINS_ONLY = "Only admins can open this.";
const LEADS_ONLY = "Only admins, managers and team leads can open this.";
const HR_ONLY = "It shows other people's HR records, so only the HR roles can open it.";
const HR_ADMIN_ONLY = "Only super admins and HR Admins can open this.";
const HIRING_ONLY = "Only HR and recruiters can open this.";
const SALARY_TEAM: AccessByName = { roles: [], note: "Only for the people a super admin names for salary, whatever their role." };
const JOB_TEAM: AccessByName = { roles: HIRING_TEAM, note: "Only for the jobs they are the hiring manager of." };

/* ---------- Builders ---------- */

interface Options {
  plan?: readonly string[];
  switches?: readonly AccessSwitch[];
  permissions?: readonly Permission[];
  api?: readonly string[];
  pages?: readonly string[];
  needs?: readonly string[];
  worksWith?: readonly (readonly [key: string, loses: string])[];
  emails?: readonly string[];
  roles?: readonly RoleName[];
  why?: string;
  byName?: AccessByName;
  alwaysOn?: string;
}
type Sub = readonly [key: string, title: string, summary: string, options: Options];

const union = <T>(a: readonly T[] | undefined, b: readonly T[] | undefined): T[] => [...new Set([...(a ?? []), ...(b ?? [])])];

function entry(area: AccessAreaKey, parent: string | null, key: string, title: string, summary: string, own: Options, inherited: Options): AccessEntry {
  const roles = own.roles ?? inherited.roles ?? EVERYONE;
  return {
    key,
    title,
    summary,
    area,
    parent,
    plan: union(inherited.plan, own.plan),
    switches: union(inherited.switches, own.switches),
    permissions: own.permissions ?? [],
    api: own.api ?? [],
    pages: own.pages ?? [],
    needs: own.needs ?? [],
    worksWith: (own.worksWith ?? []).map(([to, loses]) => ({ key: to, loses })),
    emails: own.emails ?? [],
    roles,
    notForReason: roles.length === EVERYONE.length ? null : (own.why ?? inherited.why ?? SUPER_ONLY),
    byName: own.byName ?? null,
    alwaysOn: own.alwaysOn ?? inherited.alwaysOn ?? null
  };
}

/** A module and its sub-modules. Sub-modules take the module's plan, switches, roles and always-on reason. A module with
 *  sub-modules holds no API rules or pages of its own: they belong to the sub-modules. */
function mod(area: AccessAreaKey, key: string, title: string, summary: string, options: Options, subs: readonly Sub[] = []): AccessEntry[] {
  const children = subs.map(([sub, subTitle, subSummary, own]) => entry(area, key, `${key}.${sub}`, subTitle, subSummary, own, options));
  const parent = entry(area, null, key, title, summary, options, {});
  if (children.length === 0) return [parent];
  const roles = EVERYONE.filter((role) => children.some((c) => c.roles.includes(role)));
  return [{ ...parent, roles, notForReason: roles.length === EVERYONE.length ? null : (options.why ?? children[0].notForReason) }, ...children];
}

/* ---------- The catalogue ---------- */

const ALWAYS = mod("always", "own", "Your own account", "Sign-in, notifications and each person's own records.", { alwaysOn: "Every person needs this, whatever their role." }, [
  [
    "account",
    "Sign-in and profile",
    "Sign in, change your password, set up two-factor and switch between your roles.",
    { api: ["/auth"], pages: ["/app/profile", "/app/me", "/app/pages", "/app/help", "/app/whats-new"], emails: ["account.password_changed", "account.device_key_changed", "account.role_access_changed"], alwaysOn: "Without it nobody could sign in or switch role." }
  ],
  ["notifications", "Notifications", "The bell and the list of what happened.", { api: ["/notifications"], alwaysOn: "People must hear about what concerns them." }],
  [
    "hr_profile",
    "My HR profile",
    "Your own details, your own documents and the checklist tasks given to you.",
    {
      api: ["/hr/profile/me", "/hr/checklist-tasks", "GET /hr/privacy-notice", "/hr/documents/*/download", "/hr/documents/*/versions", "DELETE /hr/documents/*"],
      pages: ["/app/profile/hr"],
      emails: ["hr.document_decided", "hr.document_expiring", "hr.change_requested", "hr.change_decided"],
      alwaysOn: "People have a right to see and correct the data the company holds about them."
    }
  ],
  ["data_export", "My data export", "Download the data the company holds about you.", { api: ["/hr/exports/me"], alwaysOn: "People have a right to a copy of their data." }],
  [
    "policies",
    "Reading and accepting policies",
    "Read the policies that apply to you and confirm that you have read them.",
    { api: ["/hr/policies/*/acknowledge", "GET /hr/policies/*/versions"], alwaysOn: "The company relies on everybody having read its policies." }
  ],
  [
    "private_reports",
    "Private reports",
    "Report harassment or misconduct to the committee, in private.",
    { switches: ["hrHelpdesk"], api: ["/hr/private-cases"], pages: ["/app/hr-help/private"], alwaysOn: "Every employee must always have a safe way to report." }
  ],
  ["pay", "My pay", "Your own pay records and payroll days.", { api: ["/hr/pay/me", "/hr/pay/access"], pages: ["/app/my-pay"], emails: ["hr.pay_record"], alwaysOn: "People have a right to see their own pay." }],
  [
    "leaving",
    "My leaving steps",
    "Resign, take it back, and follow the steps of your own exit.",
    { api: ["/hr/exits/me", "/hr/exits/*/handover"], emails: ["hr.exit"], alwaysOn: "A person must always be able to resign and to finish leaving." }
  ]
]);

const WORK = [
  ...mod("work", "timesheets", "Timesheets", "Log working time and get it approved.", {}, [
    [
      "log",
      "Log time",
      "Fill in, submit and correct your own timesheets.",
      {
        permissions: ["timesheets:write"],
        api: ["/timesheets", "GET /timesheets/*", "GET /timesheets/week-draft", "GET /reports/daily-status", "GET /leave/me/expected-hours", "GET /leave/me/punch-overlap"],
        pages: ["/app/timesheet", "/app/history"],
        worksWith: [
          ["attendance.punch", "The timesheet can't compare the hours with the punches."],
          ["leave.requests", "Days off are not shown while filling in the week."]
        ],
        emails: ["timesheet.submitted", "timesheet.approved", "timesheet.rejected", "reminder.daily", "reminder.escalation.employee"]
      }
    ],
    [
      "approvals",
      "Approve time",
      "Approve or send back the timesheets of your team.",
      {
        permissions: ["timesheets:approve"],
        api: ["GET /timesheets", "GET /timesheets/*", "GET /timesheets/approval-queue", "GET /timesheets/team-roster", "/timesheets/decide-bulk", "PATCH /timesheets/*/approve", "PATCH /timesheets/*/reject", "/timesheets/*/reopen", "/team/timesheet-anomalies", "/team/reports/*/hours-trend", "/team/escalations", "/team/sla-summary"],
        pages: ["/app/approvals", "/app/history"],
        emails: ["timesheet.awaiting_review", "reminder.escalation.manager"],
        roles: LEADS,
        why: LEADS_ONLY
      }
    ]
  ]),
  ...mod("work", "tickets", "Tickets", "Bugs, tasks and requests.", {}, [
    [
      "items",
      "Tickets",
      "Raise, work on and close tickets, with comments, files and links to code.",
      {
        permissions: ["tickets:view", "tickets:write", "tickets:assign", "tickets:manage"],
        api: ["/tickets", "/labels", "/ticket-types", "/ai/tickets", "/settings/git/repos", "/settings/git/branches", "/settings/git/pulls", "GET /planning/custom-fields", "GET /planning/workflows", "/plan/items/*"],
        pages: ["/app/tickets"],
        emails: ["ticket.assigned", "ticket.commented", "ticket.status_changed", "ticket.needs_review", "ticket.escalation", "ticket.sla_breach", "ticket.stale_nudge", "ticket.closed_digest", "ticket.received_via_email", "deadline.reminder", "digest.bug_pattern"]
      }
    ],
    ["my_work", "My work", "Your own queue across all projects.", { api: ["GET /plan/my-work", "/plan/views"], pages: ["/app/my-work"], needs: ["tickets.items"] }],
    [
      "signoffs",
      "Sign-offs",
      "Ask for and give a formal approval on a ticket.",
      { plan: ["approvalsEnabled"], switches: ["approvals"], permissions: ["approvals:manage", "tickets:view", "tickets:write"], api: ["/approvals", "GET /inbox/sign-offs"], needs: ["tickets.items"], emails: ["workflow.approval"] }
    ],
    ["proofing", "Marking up files", "Pin comments on images and documents of a ticket.", { plan: ["proofingEnabled"], switches: ["proofing"], permissions: ["tickets:view", "tickets:write"], api: ["/proofs"], needs: ["tickets.items"] }],
    [
      "requests",
      "Request forms",
      "Forms that turn an outside request into a ticket.",
      {
        plan: ["ganttEnabled"],
        switches: ["requestForms"],
        permissions: ["forms:configure", "tickets:view", "tickets:assign"],
        api: ["/request-forms"],
        pages: ["/app/requests"],
        worksWith: [["tickets.items", "A request can be read, but the ticket made from it can't be opened."]]
      }
    ]
  ]),
  // Reading chats is among the open routes below: old chats stay readable after the plan or the switch ends, so services/buddy decides.
  ...mod("work", "buddy", "Buddy Chat", "Messages between colleagues.", { plan: ["buddyChatEnabled"], switches: ["buddyChat"] }, [
    ["chat", "Chats", "Write to colleagues and read your own chats.", { api: ["/buddy"], emails: ["buddy.mentions"] }],
    ["groups", "Creating groups", "Start a group and choose who is in it.", { plan: ["buddyGroupsEnabled"], api: ["/buddy/groups"], needs: ["buddy.chat"] }],
    ["files", "Sending files", "Send pictures, videos and documents in a chat.", { plan: ["buddyFilesEnabled"], switches: ["buddyFiles"], needs: ["buddy.chat"] }],
    ["ai", "AI help in chats", "Catch up, improve a text, translate, or draft a ticket.", { plan: ["buddyAiEnabled"], switches: ["ai", "buddyAi"], needs: ["buddy.chat"] }],
    ["investigations", "Investigations", "In a serious case, read named chats after two approvals. Every view is logged.", { plan: ["buddyInvestigationsEnabled"], switches: ["buddyInvestigations"], api: ["/buddy/investigations"], needs: ["buddy.chat"] }],
    // Its routes are among the open ones below: what is on a device stays readable after the plan or the switch ends.
    ["private", "Private chat", "A trial: messages only the two people's own devices can open.", { plan: ["buddyPrivateEnabled"], switches: ["buddyPrivate"], needs: ["buddy.chat"] }],
    ["setup", "Buddy Chat settings", "Switch it on and set its rules.", { api: ["/buddy/settings"], roles: SUPER, why: SUPER_ONLY }]
  ]),
  ...mod("work", "projects", "Projects", "Create projects and choose who works on them.", {
    permissions: ["projects:manage"],
    api: ["/projects", "WRITE /activity-types"],
    pages: ["/app/projects"],
    roles: ADMINS,
    why: "Only admins manage projects. Everybody still sees the names of their own projects.",
    worksWith: [["users", "People can't be looked up in the user list while filling a project."]]
  }),
  ...mod("work", "planning", "Planning", "Timelines, sprints, goals and capacity.", {}, [
    [
      "timeline",
      "Timeline",
      "Gantt chart with dates, dependencies and baselines.",
      { plan: ["ganttEnabled"], switches: ["planning", "timeline"], permissions: ["tickets:view", "plan:write"], api: ["/plan", "/plan/items/*", "/plan/views"], pages: ["/app/timeline"], needs: ["tickets.items"] }
    ],
    ["sprints", "Sprints", "Plan work in iterations and follow the burndown.", { plan: ["ganttEnabled"], switches: ["planning", "sprints"], permissions: ["tickets:view", "plan:write"], api: ["/sprints", "/plan/items/*"], pages: ["/app/sprints"], needs: ["tickets.items"] }],
    [
      "portfolio",
      "Portfolio",
      "Budget, burn and health across projects.",
      {
        plan: ["ganttEnabled"],
        switches: ["planning"],
        permissions: ["portfolios:manage", "reports:view"],
        api: ["/portfolios", "/resources/budget"],
        pages: ["/app/portfolio"],
        roles: LEADS,
        why: LEADS_ONLY,
        worksWith: [["timesheets.log", "Budgets are burned by logged time, so they stand still without it."]]
      }
    ],
    [
      "workload",
      "Workload",
      "Who has how much planned, and where there is room.",
      { plan: ["resourceMgmtEnabled"], switches: ["resourceManagement"], permissions: ["resources:manage"], api: ["/resources"], pages: ["/app/workload"], roles: ADMINS, why: ADMINS_ONLY, needs: ["tickets.items"], worksWith: [["leave.requests", "Days off are not taken off a person's capacity."]] }
    ],
    ["goals", "Goals", "Company and team goals with measured progress.", { plan: ["goalsEnabled"], switches: ["goals"], permissions: ["goals:manage"], api: ["/goals"], pages: ["/app/goals"], emails: ["goal.digest"], worksWith: [["tickets.items", "Goals measured by tickets show their number, but the tickets can't be opened."]] }],
    ["blueprints", "Blueprints", "Start a project from a saved plan.", { plan: ["ganttEnabled"], switches: ["planning"], permissions: ["tickets:view", "plan:write"], api: ["/blueprints"], pages: ["/app/blueprints"], needs: ["tickets.items"] }],
    [
      "requirements",
      "Requirements Studio",
      "Turn a document into goals and tickets.",
      { plan: ["ganttEnabled", "aiPmCopilotEnabled"], switches: ["planning"], permissions: ["tickets:view", "plan:write"], api: ["/requirements-docs"], pages: ["/app/requirements"], needs: ["tickets.items"], worksWith: [["planning.goals", "Requirements can be turned into tickets, but not into goals."]] }
    ],
    ["suggestions", "AI suggestions", "Plan changes the AI proposes and a person decides on.", { plan: ["ganttEnabled", "aiPmCopilotEnabled"], switches: ["planning"], permissions: ["tickets:view", "plan:write"], api: ["/ai-proposals"], pages: ["/app/proposals"], needs: ["tickets.items"] }]
  ]),
  ...mod("work", "changes", "Change management", "Plan, approve and record changes to live services.", { plan: ["changeManagementEnabled"], switches: ["changeManagement"] }, [
    [
      "requests",
      "Changes",
      "Raise a change, get it approved and record how it went.",
      { permissions: ["changes:write", "changes:approve", "changes:manage"], api: ["/changes", "GET /changes/config"], pages: ["/app/changes"], worksWith: [["tickets.items", "A change can't be linked to its tickets."]] }
    ],
    ["calendar", "Change calendar", "Planned changes, freeze windows and maintenance windows on one page.", { api: ["GET /changes/calendar", "GET /changes/config"], pages: ["/app/changes/calendar"] }],
    ["setup", "Change setup", "Risk questions, approval rules, freeze windows and categories.", { permissions: ["changes:manage"], api: ["/changes/config"], roles: ADMINS, why: ADMINS_ONLY }]
  ])
];

const ATTENDANCE = [
  ...mod("attendance", "attendance", "Attendance", "Punch-in, corrections, roster and team attendance.", { plan: ["attendanceEnabled"], switches: ["attendance"] }, [
    [
      "punch",
      "Punch in and out",
      "Punch in and out and see your own days.",
      {
        api: ["/attendance/me", "/attendance/punch-in", "/attendance/punch-out", "/attendance/kiosk", "/attendance/missed-reasons", "/attendance/absence/me", "/attendance/analytics/me", "/attendance/ai-summary"],
        pages: ["/app/attendance"],
        emails: ["reminder.punch_in", "reminder.punch_out", "attendance.auto_punch_out", "attendance.unexplained_day", "attendance.ai_weekly_summary"],
        worksWith: [["attendance.corrections", "A missed punch can't be put right by the person."]]
      }
    ],
    ["corrections", "Corrections", "Ask to correct a missed or wrong punch.", { switches: ["corrections"], api: ["/attendance/regularizations"], needs: ["attendance.punch"], emails: ["attendance.decided"] }],
    ["overtime", "Overtime", "Claim extra hours and have them approved.", { switches: ["overtime"], api: ["/attendance/overtime"], needs: ["attendance.punch"] }],
    ["late_marks", "Late marks", "See your late marks and have them reviewed.", { switches: ["lateMarks"], api: ["/attendance/late-marks"], emails: ["attendance.late_mark_near", "attendance.late_mark_decided", "attendance.late_mark_review"] }],
    ["roster", "Roster", "Shift plans, publishing them and swapping shifts.", { switches: ["roster"], api: ["/attendance/roster"], emails: ["roster.notice"] }],
    [
      "team",
      "Team attendance",
      "Who is in today, the month grid and decisions on corrections.",
      {
        api: ["/attendance/team", "/attendance/day-grid", "/attendance/absence", "/attendance/analytics", "GET /attendance/regularizations/inbox", "GET /attendance/regularizations/approved", "/attendance/regularizations/*/decision", "/attendance/regularizations/*/revoke"],
        pages: ["/app/attendance/team"],
        emails: ["attendance.requested", "attendance.unexplained_digest", "attendance.absence_score", "attendance.anomaly"],
        worksWith: [["leave.who_is_off", "Days off of the team are not listed next to their attendance."]]
      }
    ],
    ["org", "Company attendance", "Attendance figures for the whole company.", { api: ["/attendance/analytics/org"], pages: ["/app/attendance/org"], roles: ADMINS, why: ADMINS_ONLY }],
    ["setup", "Attendance settings", "Shifts, sites, holidays, rules and imports.", { pages: ["/app/settings"], api: ["/attendance/admin", "/attendance/transfer"], roles: HR_ADMINS, why: HR_ADMIN_ONLY, emails: ["attendance.payroll_ready"] }],
    ["kiosks", "Kiosks", "Shared punch-in devices and their codes.", { switches: ["kiosk"], api: ["/attendance/admin/kiosks"], pages: ["/app/attendance/kiosk-punch"], roles: HR_ADMINS, why: HR_ADMIN_ONLY }],
    ["integrations", "Attendance integrations", "Bring punches in from devices and other systems.", { plan: ["attendanceIntegrationsEnabled"], api: ["/attendance/admin/integrations"], roles: SUPER, why: SUPER_ONLY }]
  ]),
  ...mod("attendance", "leave", "Leave", "Days off, comp-off and work from home.", { plan: ["leaveManagementEnabled"], switches: ["leave"] }, [
    [
      "requests",
      "Ask for leave",
      "See your balance and ask for days off.",
      {
        api: ["/leave", "/attendance/me/holidays", "/attendance/me/optional-holidays"],
        pages: ["/app/attendance/leave"],
        emails: ["leave.decided", "leave.lapse_warning"],
        worksWith: [["leave.approvals", "Somebody must still be able to decide the requests."]]
      }
    ],
    ["approvals", "Decide leave", "Approve or refuse the leave of your team.", { api: ["/leave/inbox"], emails: ["leave.requested", "leave.lapse_digest"], worksWith: [["leave.who_is_off", "Decisions are made without seeing who else is off."]] }],
    ["comp_off", "Comp-off", "Days off in return for working on a day off.", { api: ["/leave/me/comp-off", "/leave/comp-off"], needs: ["leave.requests"] }],
    ["who_is_off", "Who is off", "The team's days off on a calendar.", { api: ["/leave/team"], pages: ["/app/attendance/leave/holidays"] }],
    ["delegation", "Stand-ins", "Let somebody else decide while you are away.", { api: ["/leave/delegations"], needs: ["leave.approvals"] }],
    ["liability", "Leave balances report", "What the open leave days of the company add up to.", { api: ["/leave/liability"], roles: LEADS, why: LEADS_ONLY, emails: ["leave.lapse_summary"] }],
    ["wfh", "Work from home", "Ask to work from home and have it decided.", { plan: ["hrPoliciesEnabled"], switches: ["wfh"], api: ["/attendance/wfh"], pages: ["/app/attendance/leave/wfh"], emails: ["hr.wfh_cancelled"] }],
    ["calendar_feed", "Leave in your calendar", "A private link that shows days off in Outlook or Google Calendar.", { api: ["/calendar"], needs: ["leave.requests"] }],
    ["setup", "Leave settings", "Leave types, accrual, balances and comp-off rules.", { pages: ["/app/settings"], api: ["/leave/admin"], roles: HR_ADMINS, why: HR_ADMIN_ONLY, worksWith: [["attendance.setup", "Leave settings can't be opened: they are on the same settings tab."]] }]
  ])
];

const HR_BASE = { plan: ["hrmsCoreEnabled"], switches: ["hrCore"] } as const satisfies Options;

const PEOPLE = [
  ...mod("people", "directory", "People directory", "Employee records and the details HR keeps.", {
    ...HR_BASE,
    permissions: ["hr:view", "hr:manage", "hr:sensitive:view"],
    api: ["/hr/people"],
    pages: ["/app/people"],
    roles: HR_TEAM,
    why: HR_ONLY,
    worksWith: [
      ["documents.files", "A person's page has no documents tab."],
      ["organisation.structure", "Department, designation and grade can't be managed."]
    ]
  }),
  ...mod("people", "organisation", "Organisation", "Departments, positions, headcount and the org chart.", {}, [
    [
      "structure",
      "Departments and grades",
      "Departments, designations, grades, employee codes and approval paths.",
      { ...HR_BASE, permissions: ["hr:view", "hr:config"], api: ["/hr/org", "/hr/number-series", "/hr/approval-chains"], pages: ["/app/people/organisation"], roles: HR_TEAM, why: HR_ONLY }
    ],
    [
      "positions",
      "Positions and headcount",
      "Approved positions, who holds them and the plan for the year.",
      { plan: ["hrmsCoreEnabled", "hrmsPositionsEnabled"], switches: ["hrCore", "hrPositions"], permissions: ["hr:view", "hr:manage", "hr:config"], api: ["/hr/positions", "/hr/headcount-plan"], pages: ["/app/people/organisation/headcount-plan", "/app/people/organisation/chart"], roles: HR_TEAM, why: HR_ONLY, needs: ["organisation.structure"], emails: ["hr.approval_waiting", "hr.approval_decided"] }
    ],
    ["org_chart", "Org chart and my team", "Who reports to whom, and a manager's own team page.", { api: ["/team", "/hr/insights/my-team"], pages: ["/app/team"], worksWith: [["leave.who_is_off", "The team page does not say who is away."]] }]
  ]),
  ...mod("people", "documents", "HR documents", "Employee documents, checks and expiry dates.", { plan: ["hrmsCoreEnabled", "hrmsDocumentsEnabled"], switches: ["hrCore", "hrDocuments"], roles: HR_TEAM, why: HR_ONLY }, [
    ["files", "Documents of people", "Open, check and store the documents of employees.", { permissions: ["hr:view", "hr:manage", "hr:documents:sensitive"], api: ["/hr/documents", "/hr/people/*/documents", "/hr/documents/*/download", "/hr/documents/*/versions", "DELETE /hr/documents/*", "GET /hr/documents/types"], pages: ["/app/people/documents"] }],
    ["types", "Document types", "Which documents are asked for and who may read them.", { permissions: ["hr:view", "hr:config"], api: ["/hr/documents/types"], pages: ["/app/people/document-types"], worksWith: [["documents.files", "The types can be set up, but the documents can't be opened."]] }]
  ]),
  ...mod("people", "onboarding", "Joining", "New joiners from offer to first weeks.", { plan: ["hrmsCoreEnabled", "hrmsOnboardingEnabled"], switches: ["hrCore", "hrOnboarding"] }, [
    [
      "joiners",
      "New joiners",
      "Collect details, letters and checks before the first day.",
      {
        permissions: ["hr:view", "hr:manage", "hr:config"],
        api: ["/hr/pre-joiners", "/hr/joining", "/hr/joining/*/*/plan"],
        pages: ["/app/people/onboarding"],
        roles: HR_TEAM,
        why: HR_ONLY,
        emails: ["hr.joiner_link", "hr.joiner_reminder", "hr.joiner_again", "hr.joiner_answer", "hr.joiner_bank_changed"],
        worksWith: [["onboarding.checklists", "A joiner starts without a list of tasks."]]
      }
    ],
    ["my_joiners", "My joiners", "A manager's view of who is about to join, and a joiner's first-weeks plan.", { api: ["GET /hr/joining/my-joiners", "GET /hr/joining/my-plan", "/hr/joining/*/*/plan"], pages: ["/app/my-joiners"] }],
    [
      "checklists",
      "Checklists",
      "Joining and leaving task lists, and their templates.",
      { permissions: ["hr:view", "hr:manage", "hr:config"], api: ["/hr/checklist-tasks", "/hr/checklists", "/hr/checklist-templates", "/hr/people/*/checklists"], pages: ["/app/people/checklists", "/app/people/templates"], roles: HR_TEAM, why: HR_ONLY, emails: ["hr.checklist_overdue", "hr.reminder"] }
    ]
  ]),
  ...mod("people", "probation", "Probation", "Probation dates, reviews and decisions.", { plan: ["hrPoliciesEnabled"], switches: ["probation"], permissions: ["hr:view", "hr:manage"], api: ["/attendance/probation", "/hr/probation"], pages: ["/app/people/probation"], emails: ["hr.probation"] }),
  ...mod("people", "exits", "Leaving", "Resignations, clearance, handover and settlement.", { plan: ["hrmsCoreEnabled", "hrmsOffboardingEnabled"], switches: ["hrCore", "hrOffboarding"] }, [
    [
      "manage",
      "Exits",
      "Run a person's exit from notice to final settlement.",
      {
        permissions: ["hr:view", "hr:manage", "hr:config"],
        api: ["/hr/exits", "GET /hr/exits/*/work", "/hr/exits/*/clearance", "/hr/exits/*/clearance/*", "/hr/exits/*/clearance/*/remind", "/hr/exits/*/handover"],
        pages: ["/app/people/exits"],
        roles: HR_TEAM,
        why: HR_ONLY,
        emails: ["hr.exit_settlement"],
        worksWith: [
          ["assets.register", "Equipment to be returned is not listed on the exit."],
          ["payroll.months", "The settlement can't be handed to payroll."]
        ]
      }
    ],
    [
      "work",
      "Clearance and handover",
      "Your part when somebody leaves: accept, clear and hand over.",
      {
        api: ["GET /hr/exits/work", "GET /hr/exits/team", "GET /hr/exits/*/work", "/hr/exits/*/manager-accept", "/hr/exits/*/clearance/*", "/hr/exits/*/handover"],
        pages: ["/app/exit-work"],
        emails: ["hr.exit_clearance", "hr.exit_handover"]
      }
    ]
  ]),
  ...mod("people", "policies", "Policy library", "Write policies, publish versions and see who has read them.", { ...HR_BASE, permissions: ["hr:view", "hr:config"], api: ["/hr/policies", "/hr/people/*/policies", "GET /hr/policies/*/versions"], pages: ["/app/people/policies"], roles: HR_TEAM, why: "HR writes the policies. Everybody can always read and accept their own." }),
  ...mod("people", "celebrations", "Celebrations", "Birthdays, work anniversaries and wishes.", { switches: ["celebrations"], api: ["/attendance/celebrations"], pages: ["/app/celebrations"] }),
  ...mod("people", "announcements", "Announcements", "News from HR to everybody, or to some departments, sites or roles.", { plan: ["hrmsCoreEnabled", "hrmsAnnouncementsEnabled"], switches: ["hrCore", "hrAnnouncements"] }, [
    ["read", "Read announcements", "The news meant for you, on Home and on its own page, and confirming that you have read it.", { api: ["/hr/announcements/mine"], pages: ["/app/announcements"], emails: ["hr.announcement"] }],
    [
      "write",
      "Write announcements",
      "Write, schedule and withdraw announcements, and see how many people read them.",
      { permissions: ["hr:view", "hr:manage"], api: ["/hr/announcements"], pages: ["/app/people/announcements"], roles: HR_TEAM, why: "HR writes the announcements. Everybody they are meant for reads them.", worksWith: [["announcements.read", "Roles without it do not see what is written."]] }
    ],
    ["setup", "Announcement settings", "Reminders to confirm, and whether an email goes out.", { permissions: ["hr:config"], api: ["/hr/announcements/settings"], roles: HR_ADMINS, why: HR_ADMIN_ONLY }]
  ]),
  ...mod("people", "surveys", "Surveys", "Short surveys, anonymous if you want.", { plan: ["hrmsCoreEnabled", "hrmsSurveysEnabled"], switches: ["hrCore", "hrSurveys"] }, [
    ["answer", "Answer surveys", "The surveys you are asked to answer.", { api: ["/hr/surveys/mine"], pages: ["/app/surveys"], emails: ["hr.survey"] }],
    [
      "run",
      "Run surveys",
      "Write a survey, choose who is asked and read the results.",
      { permissions: ["hr:view", "hr:manage"], api: ["/hr/surveys"], pages: ["/app/people/surveys"], roles: HR_TEAM, why: "Only the HR roles run surveys and read the results.", worksWith: [["surveys.answer", "Roles without it can't answer."]] }
    ],
    ["setup", "Survey settings", "Reminders, and whether a new survey starts as anonymous.", { permissions: ["hr:config"], api: ["/hr/surveys/settings"], roles: HR_ADMINS, why: HR_ADMIN_ONLY }]
  ]),
  ...mod("people", "training", "Training", "Courses, sessions, certificates and who has done what.", { plan: ["hrmsCoreEnabled", "hrmsTrainingEnabled"], switches: ["hrCore", "hrTraining"] }, [
    [
      "mine",
      "My training",
      "The courses you are asked to take, and your certificates.",
      { api: ["/hr/training/mine", "GET /hr/training/certificates/*", "GET /hr/training/entries/*"], pages: ["/app/training"], emails: ["hr.training"], worksWith: [["performance.mine", "A course can't be linked to a goal."]] }
    ],
    ["team", "Team training", "How far the people who report to you are with their courses.", { api: ["/hr/training/team", "GET /hr/training/entries/*"], pages: ["/app/team/training"], worksWith: [["training.register", "Somebody must still set up the courses."]] }],
    [
      "register",
      "Training register",
      "Set up courses and sessions, give them to people, check certificates and export the list.",
      { permissions: ["hr:view", "hr:manage"], api: ["/hr/training", "GET /hr/training/certificates/*", "GET /hr/training/entries/*"], pages: ["/app/people/training"], roles: HR_TEAM, why: HR_ONLY, worksWith: [["organisation.structure", "Courses can't be given to a whole department or job title."], ["training.mine", "People do not see what they are asked to do."]] }
    ],
    ["setup", "Training settings", "Reminders before a due date and before a certificate ends.", { permissions: ["hr:config"], api: ["/hr/training/settings"], roles: HR_ADMINS, why: HR_ADMIN_ONLY }]
  ]),
  ...mod("people", "learning", "Learning courses", "Courses with lessons, quizzes, paths and certificates.", { plan: ["hrmsCoreEnabled", "hrmsTrainingEnabled", "hrmsLearningEnabled"], switches: ["hrCore", "hrTraining", "hrLearning"] }, [
    ["mine", "Learn", "Take courses, look through the catalogue and open your certificates.", { api: ["/hr/learning/mine"], pages: ["/app/learning"], needs: ["training.mine"], worksWith: [["learning.manage", "Somebody must still write the courses."]] }],
    ["team", "Team learning", "How far the people who report to you are, and suggesting a course to them.", { api: ["/hr/learning/team"], needs: ["training.team"], worksWith: [["learning.mine", "Roles without it can't take the course."]] }],
    [
      "manage",
      "Write courses",
      "Write courses, quizzes and paths, import packages and read the results.",
      { permissions: ["hr:view", "hr:manage"], api: ["/hr/learning"], pages: ["/app/people/learning"], roles: HR_TEAM, why: HR_ONLY, needs: ["training.register"] }
    ],
    ["setup", "Learning settings", "What a new quiz starts with, whether answers are shown, and suggestions by managers.", { permissions: ["hr:config"], api: ["/hr/learning/settings"], roles: HR_ADMINS, why: HR_ADMIN_ONLY }]
  ]),
  ...mod("people", "hr_approvals", "HR approvals", "Changes to HR records that a second person must confirm.", { ...HR_BASE, permissions: ["hr:view", "hr:approve", "hr:sensitive:view"], api: ["/hr/approvals"], pages: ["/app/people/approvals"], roles: HR_TEAM, why: HR_ONLY }),
  ...mod("people", "records", "Records and privacy", "How long records are kept, who opened them, and data exports.", { ...HR_BASE, roles: HR_ADMINS, why: HR_ADMIN_ONLY }, [
    ["retention", "Retention", "Erase the records of people who left when their time is up.", { permissions: ["hr:view", "hr:config"], api: ["/hr/retention"], pages: ["/app/people/retention"], emails: ["hr.retention_due"] }],
    ["access_log", "Data access log", "Who opened whose records.", { permissions: ["hr:view", "hr:config"], api: ["/hr/access-report"], pages: ["/app/people/access-log"] }],
    ["exports", "Data exports", "Download everything held about a person or a candidate.", { permissions: ["hr:view", "hr:config", "hr:sensitive:view"], api: ["/hr/exports"] }]
  ]),
  ...mod("people", "hr_settings", "HR settings", "Switch the HR modules on and set their rules.", { plan: ["hrmsCoreEnabled"], permissions: ["hr:view", "hr:config"], api: ["/hr/settings", "WRITE /hr/privacy-notice"], pages: ["/app/settings"], roles: HR_ADMINS, why: HR_ADMIN_ONLY })
];

const HIRING = mod("hiring", "hiring", "Hiring", "From the request to hire to the accepted offer.", { plan: ["hrmsCoreEnabled", "hrmsHiringEnabled"], switches: ["hrCore", "hrHiring"] }, [
  [
    "requisitions",
    "Requisitions",
    "Ask for a hire and have it approved.",
    { permissions: ["hr:view", "hr:config"], api: ["/hr/requisitions"], pages: ["/app/hiring/requisitions"], emails: ["hr.approval_waiting", "hr.approval_decided"], worksWith: [["organisation.positions", "A requisition is not tied to an approved position."]] }
  ],
  [
    "jobs",
    "Jobs",
    "Open a job, write its text and follow its board.",
    {
      permissions: ["hr:hiring", "hr:view", "hr:config"],
      api: ["/hr/hiring", "GET /hr/hiring/settings", "GET /hr/hiring/interview-offer-settings"],
      pages: ["/app/hiring/jobs"],
      byName: JOB_TEAM,
      worksWith: [
        ["hiring.requisitions", "A job can't be started from an approved requisition."],
        ["hiring.candidates", "The board shows no candidates."]
      ]
    }
  ],
  [
    "candidates",
    "Candidates",
    "Applications, resumes, notes and the talent pool.",
    {
      permissions: ["hr:hiring", "hr:view"],
      api: ["/hr/hiring/applications", "/hr/hiring/candidates", "/hr/hiring/resume-batches"],
      pages: ["/app/hiring/candidates"],
      byName: JOB_TEAM,
      needs: ["hiring.jobs"],
      emails: ["hr.candidate_received", "hr.candidate_rejected", "hr.candidate_message", "hr.candidate_referred", "hr.candidate_board"]
    }
  ],
  [
    "interviews",
    "Interviews",
    "Plan interviews and collect the feedback.",
    {
      permissions: ["hr:hiring", "hr:view"],
      api: ["/hr/hiring/interviews", "/hr/hiring/interviews/*/scorecard/reopen", "/hr/hiring/interviews/*/questions", "GET /hr/hiring/interview-offer-settings", "/hr/hiring/applications/*/interviews"],
      pages: ["/app/hiring/interviews"],
      byName: JOB_TEAM,
      needs: ["hiring.candidates"],
      worksWith: [["hiring.my_interviews", "Interviewers can't fill in their feedback."]],
      emails: ["hr.candidate_interview", "hr.candidate_interview_changed", "hr.candidate_interview_cancelled"]
    }
  ],
  ["my_interviews", "My interviews", "The interviews you are on, with the resume and your scorecard.", { api: ["/hr/hiring/interviews/mine", "/hr/hiring/interviews/*/pack", "/hr/hiring/interviews/*/resume", "/hr/hiring/interviews/*/scorecard", "/hr/hiring/interviews/*/tidy-notes", "/hr/hiring/interviews/*/questions"], pages: ["/app/my-interviews"], emails: ["hr.interview", "hr.feedback_due"] }],
  [
    "offers",
    "Offers",
    "Prepare, approve and send offer letters.",
    {
      permissions: ["hr:hiring", "hr:view", "hr:config"],
      api: ["/hr/hiring/offers", "/hr/hiring/letter-wording", "GET /hr/hiring/interview-offer-settings", "/hr/hiring/applications/*/offers", "/hr/hiring/applications/*/offer-options", "/hr/hiring/applications/*/offer-advice"],
      pages: ["/app/hiring/offers"],
      byName: JOB_TEAM,
      needs: ["hiring.candidates"],
      emails: ["hr.candidate_offer", "hr.candidate_offer_accepted", "hr.candidate_offer_withdrawn", "hr.approval_waiting", "hr.approval_decided"],
      worksWith: [["onboarding.joiners", "An accepted offer does not turn into a new joiner."]]
    }
  ],
  ["referrals", "Refer someone", "Suggest a person for an open job.", { api: ["/hr/hiring/referrals"], pages: ["/app/referrals"], emails: ["hr.candidate_referred"] }],
  ["dashboard", "Hiring dashboard", "Open jobs, who is waiting and how long hiring takes.", { permissions: ["hr:hiring", "hr:view"], api: ["/hr/hiring/dashboard", "/hr/insights/my-jobs"], pages: ["/app/hiring"], needs: ["hiring.jobs"], byName: JOB_TEAM }],
  ["setup", "Hiring settings", "Stages, sources, scorecards and offer rules.", { permissions: ["hr:config"], api: ["/hr/hiring/settings", "/hr/hiring/interview-offer-settings"], roles: HR_ADMINS, why: HR_ADMIN_ONLY }]
]);

/** What can also be done by hand, and through a service of another company where one is connected. */
const HIRING_SERVICES = mod(
  "hiring",
  "connectors",
  "Outside services",
  "Job boards, background checks and e-signature, by hand or through a connected service.",
  { plan: ["hrmsCoreEnabled", "hrmsHiringEnabled", "hrmsConnectorsEnabled"], switches: ["hrCore", "hrHiring", "hrConnectors"] },
  [
    ["postings", "Job postings", "Where a job is posted, on a job's page.", { permissions: ["hr:hiring", "hr:view"], api: ["/hr/services/postings"], byName: JOB_TEAM, needs: ["hiring.jobs"], emails: ["hr.service"] }],
    [
      "checks",
      "Background checks",
      "Ask for a check with the candidate's consent, and record its result.",
      { permissions: ["hr:view", "hr:manage", "hr:documents:sensitive"], api: ["/hr/services/checks"], roles: HR_TEAM, why: HR_ONLY, needs: ["hiring.candidates"], emails: ["hr.service"], worksWith: [["onboarding.joiners", "The check of somebody who already accepted is kept with their onboarding."]] }
    ],
    ["signatures", "Signed letters", "Send an offer letter for a signature, or upload the signed one.", { permissions: ["hr:hiring", "hr:view"], api: ["/hr/services/signatures"], byName: JOB_TEAM, needs: ["hiring.offers"], emails: ["hr.service"] }],
    ["setup", "Connected services", "Which services are connected, whether they work, and what they were asked.", { permissions: ["hr:config"], api: ["/hr/services/setup"], roles: HR_ADMINS, why: HR_ADMIN_ONLY }]
  ]
);

const PERFORMANCE = mod("performance", "performance", "Performance", "Goals, reviews, feedback and improvement plans.", { plan: ["hrmsCoreEnabled", "hrmsPerformanceEnabled"], switches: ["hrCore", "hrPerformance"] }, [
  [
    "mine",
    "My goals and reviews",
    "Your own goals, your own review and feedback asked of you.",
    {
      api: [
        "/hr/performance",
        "/hr/performance/entries",
        "/hr/performance/entries/*/goals",
        "/hr/performance/entries/*/self",
        "/hr/performance/entries/*/acknowledge",
        "/hr/performance/entries/*/ai/goal-wording",
        "/hr/performance/entries/*/check-ins"
      ],
      pages: ["/app/my-goals", "/app/my-reviews", "/app/reviews", "/app/feedback"],
      emails: ["hr.feedback_due"],
      worksWith: [["performance.team", "Somebody must still be able to agree the goals and write the review."]]
    }
  ],
  [
    "team",
    "Team reviews",
    "Agree the goals of your team and write their reviews.",
    {
      api: [
        "/hr/performance/team",
        "/hr/performance/inbox",
        "/hr/performance/people",
        "/hr/performance/entries",
        "/hr/performance/entries/*/check-ins",
        "/hr/performance/entries/*/goals/decision",
        "/hr/performance/entries/*/goals/changes/*/decision",
        "/hr/performance/entries/*/review",
        "/hr/performance/entries/*/ai/comment",
        "/hr/performance/entries/*/ai/gaps",
        "/hr/performance/entries/*/peers"
      ],
      pages: ["/app/team/reviews", "/app/reviews"],
      emails: ["hr.approval_waiting", "hr.approval_decided"]
    }
  ],
  [
    "cycles",
    "Review cycles",
    "Set up review rounds, level the ratings and publish the results.",
    {
      permissions: ["hr:view", "hr:config", "hr:manage"],
      api: [
        "/hr/performance/cycles",
        "/hr/performance/people",
        "/hr/performance/entries",
        "/hr/performance/entries/*/peers",
        "/hr/performance/entries/*/final-rating",
        "/hr/performance/entries/*/reopen",
        "/hr/performance/entries/*/leave-out",
        "/hr/performance/entries/*/leave-goals-out",
        "/hr/performance/entries/*/withdraw-result"
      ],
      pages: ["/app/people/performance", "/app/reviews"],
      roles: HR_TEAM,
      why: HR_ONLY
    }
  ],
  ["plans", "Improvement plans", "Agree a plan with a person and follow it.", { plan: ["hrmsPerformanceAdvancedEnabled"], api: ["/hr/performance/plans"], pages: ["/app/people/performance/plans"] }],
  ["setup", "Performance settings", "Rating scale, weights and reminders.", { permissions: ["hr:config"], api: ["/hr/performance/settings"], roles: HR_ADMINS, why: HR_ADMIN_ONLY }]
]);

const PAY = { plan: ["hrmsCoreEnabled", "hrmsPayEnabled"], switches: ["hrCore", "hrPay"] } as const satisfies Options;

const MONEY = [
  ...mod("money", "pay", "Pay", "Pay records and pay reviews.", PAY, [
    ["records", "Pay records", "The pay history of people, and changes to it.", { permissions: ["hr:pay", "hr:approve"], api: ["/hr/pay", "GET /hr/pay/people/*"], pages: ["/app/people/pay"], roles: HR_TEAM, why: "Pay is private. Only the HR roles named in the pay settings can see it." }],
    [
      "reviews",
      "Pay reviews",
      "Plan a round of raises with a budget.",
      { permissions: ["hr:pay", "hr:approve"], api: ["/hr/pay/rounds", "GET /hr/pay/rounds", "GET /hr/pay/rounds/*/lines.csv", "PUT /hr/pay/rounds/*/lines/*", "/hr/pay/rounds/*/lines/bulk", "/hr/pay/rounds/*/lines/*/refresh"], pages: ["/app/people/pay/reviews"], roles: HR_TEAM, why: "Pay is private. Only the HR roles named in the pay settings can see it.", needs: ["pay.records"], worksWith: [["performance.cycles", "Ratings are not shown next to the raises."]], emails: ["hr.pay_round"] }
    ],
    ["team", "Team pay review", "Propose raises for your own team when HR asks.", { api: ["GET /hr/pay/rounds", "GET /hr/pay/people/*", "PUT /hr/pay/rounds/*/lines/*", "/hr/pay/rounds/*/lines/bulk", "/hr/pay/rounds/*/lines/*/refresh"], pages: ["/app/team-pay"], emails: ["hr.pay_round"] }],
    ["setup", "Pay settings", "Who may see pay, pay parts and currency.", { permissions: ["hr:config"], api: ["/hr/pay/settings"], roles: HR_ADMINS, why: HR_ADMIN_ONLY }]
  ]),
  ...mod("money", "payroll", "Payroll", "Month figures, locking and the export for payroll.", {}, [
    [
      "months",
      "Payroll months",
      "Check a month, lock it and export it.",
      { plan: ["hrmsCoreEnabled", "hrmsPayrollEnabled"], switches: ["hrCore", "hrPayroll"], permissions: ["hr:payroll", "hr:approve"], api: ["/hr/payroll"], pages: ["/app/people/payroll"], roles: HR_TEAM, why: HR_ONLY, emails: ["hr.payroll"], worksWith: [["leave.approvals", "Undecided leave stays open when the month is locked."]] }
    ],
    ["attendance", "Attendance register", "The month's attendance and leave days for payroll, and its lock.", { plan: ["leaveManagementEnabled"], switches: ["leave"], permissions: ["hr:payroll"], api: ["/leave/payroll"], roles: ["SUPER_ADMIN", "ADMIN", "HR_ADMIN", "HR"], why: "Only admins and HR prepare payroll.", emails: ["attendance.payroll_lock"] }]
  ]),
  ...mod("money", "benefits", "Benefits", "Health cover, savings and allowances: the plans, who has what, and the insurer file.", { plan: ["hrmsCoreEnabled", "hrmsBenefitsEnabled"], switches: ["hrCore", "hrBenefits"] }, [
    ["mine", "My benefits", "Your plans, whom they cover, your nominees and your insurance card.", { api: ["/hr/benefits/mine", "GET /hr/benefits/files/*"], pages: ["/app/benefits"], emails: ["hr.benefits"], worksWith: [["benefits.desk", "Somebody must still set up the plans."]] }],
    [
      "desk",
      "Run benefits",
      "Set up plans, costs and windows, decide choices, and close the monthly insurer file.",
      { permissions: ["hr:benefits"], api: ["/hr/benefits", "GET /hr/benefits/files/*"], pages: ["/app/people/benefits"], roles: HR_TEAM, why: "Family and nominee details are private. Only the HR roles with access to benefits see them.", worksWith: [["benefits.mine", "People can't choose a plan."]] }
    ],
    ["setup", "Benefit settings", "Days to choose for new joiners and life events, and the currency.", { permissions: ["hr:config"], api: ["/hr/benefits/settings"], roles: HR_ADMINS, why: HR_ADMIN_ONLY }]
  ]),
  ...mod(
    "money",
    "salary",
    "Salary and tax",
    "Works out the monthly pay for India: a run that one person prepares and another approves.",
    { plan: ["hrmsCoreEnabled", "hrmsPayEnabled", "hrmsPayrollEnabled", "hrmsSalaryEnabled"], switches: ["hrCore", "hrPay", "hrPayroll", "hrSalary"] },
    [
      ["mine", "My salary", "Your own approved results, with how each figure was worked out.", { api: ["/hr/salary/me", "/hr/salary/access"], pages: ["/app/my-salary", "/app/my-tax"], needs: ["pay.records", "payroll.months"], worksWith: [["salary.runs", "There are no new results to see."]] }],
      [
        "runs",
        "Salary runs",
        "Work out a month, check it, approve it, and correct an earlier one.",
        { api: ["/hr/salary", "/hr/salary/access", "/hr/salary/people", "/hr/salary/pay-lines"], pages: ["/app/people/salary", "/app/people/salary/files", "/app/people/salary/settlements/:id", "/app/people/salary/bonus/:id", "/app/people/salary/year/:userId"], needs: ["pay.records", "payroll.months"], emails: ["hr.salary"], byName: SALARY_TEAM }
      ],
      ["declarations", "Tax declarations", "Check what people declare for income tax, and their proofs. Opens no pay results.", { api: ["/hr/salary/declarations", "/hr/salary/access"], pages: ["/app/people/salary/declarations"], needs: ["salary.mine"], emails: ["hr.salary"], byName: SALARY_TEAM }],
      ["setup", "Salary set-up", "Company rules, pay lines, sites, registrations and people. Every change needs a second person.", { api: ["/hr/salary/setup", "/hr/salary/rules", "/hr/salary/access", "/hr/salary/people", "/hr/salary/pay-lines"], pages: ["/app/people/salary/setup"], needs: ["pay.records", "payroll.months"], byName: SALARY_TEAM }]
    ]
  ),
  ...mod("money", "expenses", "Expenses", "Claims, receipts and paying them back.", { plan: ["hrmsCoreEnabled", "hrmsExpensesEnabled"], switches: ["hrCore", "hrExpenses"] }, [
    ["claims", "My expenses", "Claim what you paid for work, and approve the claims asked of you.", { api: ["/hr/expenses"], pages: ["/app/expenses"], emails: ["hr.expense_paid", "hr.expense_returned", "hr.approval_waiting", "hr.approval_decided"] }],
    ["pay", "Paying claims", "Collect approved claims in a batch and mark them paid.", { api: ["/hr/expenses/batches", "/hr/expenses/numbers"], pages: ["/app/expenses/pay"], needs: ["expenses.claims"], byName: { roles: HR_ADMINS, note: "Only for the people named in Expense settings as the ones who pay claims." } }],
    ["setup", "Expense settings", "Categories, limits and who pays the claims.", { permissions: ["hr:config"], api: ["/hr/expenses/settings"], roles: HR_ADMINS, why: HR_ADMIN_ONLY }]
  ]),
  ...mod("money", "assets", "Equipment", "Laptops, phones and other company property.", { plan: ["hrmsCoreEnabled", "hrmsAssetsEnabled"], switches: ["hrCore", "hrAssets"] }, [
    ["mine", "My assets", "What you have been given, and confirming that you have it.", { api: ["/hr/assets/mine"], pages: ["/app/my-assets"], emails: ["hr.asset", "hr.asset_return"] }],
    ["register", "Equipment register", "Give out, take back and track equipment.", { permissions: ["hr:view", "hr:manage", "hr:config"], api: ["/hr/assets"], pages: ["/app/people/assets"], worksWith: [["assets.mine", "The person can't confirm that they got it."]], byName: { roles: HR_TEAM, note: "Only for the people named as keepers in Equipment settings." } }],
    ["setup", "Equipment settings", "Types of equipment, keepers and reminders.", { permissions: ["hr:config"], api: ["/hr/assets/settings", "/hr/assets/types"], roles: HR_ADMINS, why: HR_ADMIN_ONLY }]
  ])
];

/** The person who asked and the desk open the same case. Which side the caller is on, and whether that side is on for the role, is
 *  decided in hr-helpdesk/access.ts. */
const CASE_BOTH_SIDES = ["POST /hr/help/cases", "GET /hr/help/cases/*", "POST /hr/help/cases/*/replies", "GET /hr/help/cases/*/files", "POST /hr/help/cases/*/close", "POST /hr/help/cases/*/reopen"] as const;

const SUPPORT = mod("support", "helpdesk", "HR help", "Questions to HR and the desk that answers them.", { plan: ["hrmsCoreEnabled", "hrmsHelpdeskEnabled"], switches: ["hrCore", "hrHelpdesk"] }, [
  ["ask", "Ask HR", "Ask a question or raise a request, and follow it.", { api: ["/hr/help", "/hr/help/options", ...CASE_BOTH_SIDES, "PUT /hr/help/cases/*/rating"], pages: ["/app/hr-help"], emails: ["hr.case_work"] }],
  ["desk", "HR cases", "Answer the requests of the categories you look after.", { permissions: ["hr:view", "hr:manage"], api: ["/hr/help/cases", "/hr/help/options", "/hr/help/numbers", ...CASE_BOTH_SIDES, "PATCH /hr/help/cases/*", "/hr/help/cases/*/resolve", "/hr/help/cases/*/draft-reply"], pages: ["/app/people/cases"], emails: ["hr.case_work"], byName: { roles: HR_TEAM, note: "Only for the people a case or a category is given to in Help settings." } }],
  ["setup", "Help settings", "Categories, reply times and the committee for private reports.", { permissions: ["hr:config"], api: ["/hr/help/settings", "/hr/help/committee"], roles: HR_ADMINS, why: HR_ADMIN_ONLY }]
]);

const INSIGHTS = [
  ...mod("insights", "reports", "Reports", "Timesheet reports, ticket insights and signed statements.", {}, [
    [
      "timesheets",
      "Timesheet reports",
      "Hours by person, project and activity, with exports.",
      { permissions: ["reports:view"], api: ["/reports", "/projects/export.csv", "/projects/export.xlsx"], pages: ["/app/reports"], roles: LEADS, why: LEADS_ONLY, worksWith: [["timesheets.log", "There are no new hours to report on."]] }
    ],
    ["insights", "Insights", "Velocity, reply times and workload of tickets.", { api: ["/reports/ticket-insights", "/reports/ticket-summary", "/reports/analytics", "/reports/leaderboard", "/reports/employee-summary"], pages: ["/app/insights"] }],
    ["security", "Security insights", "Findings, risk score and time to fix.", { api: ["/reports/security-insights", "/reports/sbom-inventory"], pages: ["/app/security-insights"], emails: ["digest.security_weekly"] }],
    ["statements", "Signed statements", "Statements of work done that a client can check.", { permissions: ["reports:view"], api: ["/attestations"], roles: LEADS, why: LEADS_ONLY, needs: ["reports.timesheets"] }]
  ]),
  ...mod("insights", "dashboards", "Custom dashboards", "Build your own page of figures and have it mailed.", {
    switches: ["planning"],
    permissions: ["dashboards:share", "reports:view"],
    api: ["/dashboards"],
    pages: ["/app/dashboards"],
    emails: ["report.scheduled"],
    worksWith: [
      ["tickets.items", "Ticket figures on a dashboard stay empty."],
      ["timesheets.log", "Hour figures on a dashboard stay empty."],
      ["hr_insights.reports", "HR figures on a dashboard stay empty."]
    ]
  }),
  ...mod("insights", "hr_insights", "HR insights", "Figures from HR records, with small groups hidden.", HR_BASE, [
    ["dashboard", "HR dashboard", "What needs HR today, and how the company is doing.", { permissions: ["hr:view"], api: ["/hr/insights/dashboard", "/hr/insights/brief", "/hr/insights/reminders"], pages: ["/app/people/dashboard"], roles: HR_TEAM, why: HR_ONLY }],
    ["reports", "HR reports", "Headcount, leaving, hiring and performance reports.", { permissions: ["hr:view", "hr:hiring"], api: ["/hr/insights/reports", "/hr/insights/ask"], pages: ["/app/people/reports"], roles: HIRING_TEAM, why: HIRING_ONLY }],
    ["deliveries", "Scheduled HR reports", "Send an HR report to chosen people on a schedule.", { permissions: ["hr:view", "hr:config"], api: ["/hr/insights/deliveries"], roles: HR_TEAM, why: HR_ONLY, needs: ["hr_insights.reports"], emails: ["hr.report_ready"] }]
  ]),
  ...mod("insights", "ai", "AI", "Ask AI, writing help, agents and workflows.", {}, [
    [
      "ask",
      "Ask AI",
      "Ask questions about your work in plain words.",
      {
        switches: ["ai"],
        permissions: ["tickets:view"],
        api: ["/ai-chat", "/ai/ask"],
        pages: ["/app/ask-ai"],
        worksWith: [
          ["tickets.items", "It can't answer questions about tickets."],
          ["timesheets.log", "It can't answer questions about hours."],
          ["leave.requests", "It can't answer questions about leave."]
        ]
      }
    ],
    ["helpers", "Writing help", "Improve a text, draft a standup and other small AI buttons.", { switches: ["ai"], api: ["/ai/text", "/ai/standup"], worksWith: [["tickets.items", "It can't improve ticket texts and comments."]] }],
    ["agents", "Agents", "AI teammates that work on tickets.", { plan: ["aiPmCopilotEnabled"], switches: ["ai"], permissions: ["tickets:view", "tickets:assign"], api: ["/agents"], pages: ["/app/agents", "/app/ai-activity"], needs: ["tickets.items"] }],
    ["workflows", "Workflows", "Steps that run by themselves when something happens.", { plan: ["aiPmCopilotEnabled"], permissions: ["tickets:view"], api: ["/flows", "/agent-runs"], pages: ["/app/studio"], needs: ["tickets.items"], worksWith: [["ai.agents", "Steps given to an AI teammate are skipped."], ["planning.suggestions", "The step that spreads work again is skipped."]] }]
  ])
];

const ADMIN = [
  ...mod("admin", "users", "Users", "Add people, give roles and answer requests to join.", { permissions: ["users:manage"], api: ["/users", "/join-requests"], pages: ["/app/users"], roles: ADMINS, why: ADMINS_ONLY }),
  ...mod("admin", "audit", "Audit log", "Who changed what, and when.", { permissions: ["audit:view"], api: ["/audit"], pages: ["/app/audit"], roles: ADMINS, why: ADMINS_ONLY }),
  ...mod("admin", "face", "Face checks", "Review face check attempts and missing enrolments.", { switches: ["faceVerification"], api: ["/face"], roles: ADMINS, why: ADMINS_ONLY, emails: ["face.review_overdue"] }),
  ...mod("admin", "settings", "Workspace settings", "How the workspace is set up.", { roles: SUPER, why: SUPER_ONLY }, [
    ["workspace", "General settings", "Sign-in, email, storage, planning, branding and access.", { api: ["/settings", "WRITE /planning", "WRITE /branding", "/email-intake", "/chat-integrations", "/finding-routing"], pages: ["/app/settings"], emails: ["storage.warning", "buddy.alert"] }],
    ["ai", "AI settings", "Providers, prompts, limits and quality checks.", { api: ["/settings/ai", "/ai"], pages: ["/app/ai"] }],
    ["email_templates", "Email templates", "Change and test the emails the app sends.", { api: ["/email-templates"], pages: ["/app/email-templates"] }],
    ["practice_update", "Practice update", "The weekly update for leaders.", { plan: ["practiceUpdateEnabled"], api: ["/practice-update"], pages: ["/app/practice-update"] }],
    ["maintenance", "Maintenance", "Pause the workspace and check its health.", { api: ["/maintenance"] }],
    ["billing", "Plan and billing", "The plan, invoices and payment.", { api: ["/billing"], emails: ["billing.payment_failed", "billing.plan_changed", "billing.trial_ending", "billing.trial_ended"] }]
  ])
];

export const ACCESS_CATALOGUE: readonly AccessEntry[] = [...ALWAYS, ...WORK, ...ATTENDANCE, ...PEOPLE, ...HIRING, ...HIRING_SERVICES, ...PERFORMANCE, ...MONEY, ...SUPPORT, ...INSIGHTS, ...ADMIN];

/* ---------- Open on purpose ---------- */

export interface AccessOpenRule {
  /** Exactly this address and nothing under it, unlike the rules of a sub-module: a new route must be opened by name. */
  rule: string;
  reason: string;
}

const BUDDY_READS = "Own chats stay readable when the plan ends. The service refuses a role or account that may not use Buddy Chat.";
const BUDDY_RECORDS = "Records of investigations stay readable, and access can be stopped, when the plan or the switch ends. The service answers only the asker, approvers and super admins who are not involved, and gives no message.";
const BUDDY_REPORTS = "Reports go on when the plan or the switch ends. The service answers only the reviewers, and each person about their own reports.";
/** The same for all of them. A refusal by the role rules would tell that there is something, and would close what is on a device when only the plan ended. */
const BUDDY_PRIVATE = "The service asks server, plan, switch, role and account for each request, and answers 404 when one says no. After the plan or the switch ends, only reading goes on.";

const OWN_DEVICES = "A person's own devices and choices. What a push may be about is asked for each one when it is sent.";

/** Signed-in routes no role can lose, each with its reason. Those marked "filtered" leave out what the role has lost. */
export const ACCESS_OPEN_ROUTES: readonly AccessOpenRule[] = [
  { rule: "GET /inbox", reason: "Filtered: the list leaves out what the role has lost." },
  { rule: "GET /inbox/brief", reason: "Filtered: the brief leaves out what the role has lost." },
  { rule: "PATCH /inbox/*", reason: "Marks a person's own notification as handled." },
  { rule: "POST /inbox/handle-all", reason: "Marks a person's own notifications as handled." },
  { rule: "GET /search", reason: "Filtered: results of modules the role has lost are left out." },
  { rule: "GET /dashboards/my-month", reason: "Filtered: the person's own figures on Home." },
  { rule: "GET /hr/approval-requests/inbox", reason: "Filtered: only requests of the modules the role has. Expenses, offers, requisitions and goals share it." },
  { rule: "POST /hr/approval-requests/*/decision", reason: "Filtered: a request of a module the role has lost is refused." },
  { rule: "POST /hr/approval-requests/*/reassign", reason: "Filtered: a request of a module the role has lost is refused." },
  { rule: "GET /projects", reason: "Forms need the names of the person's own projects." },
  { rule: "GET /projects/*/assignments", reason: "Forms need the people of a project." },
  { rule: "GET /activity-types", reason: "Forms need the list of activities." },
  { rule: "GET /planning/settings", reason: "The menu needs to know what is switched on." },
  { rule: "GET /settings/effective-flags", reason: "The menu needs to know what is switched on." },
  { rule: "GET /billing/standing", reason: "The banner about an unpaid plan." },
  { rule: "GET /billing/status", reason: "The banner about an unpaid plan." },
  { rule: "GET /hr/status", reason: "The menu needs to know what is switched on." },
  { rule: "GET /attendance/hr/status", reason: "The menu needs to know what is switched on." },
  { rule: "GET /attendance/roster/status", reason: "The menu needs to know what is switched on." },
  { rule: "GET /attendance/celebrations/my-day", reason: "Filtered: today's holiday for everybody, the person's own day only with Celebrations." },
  { rule: "GET /leave/status", reason: "The menu needs to know what is switched on." },
  { rule: "GET /buddy/status", reason: "The menu needs to know what is switched on." },
  { rule: "GET /buddy/dashboard", reason: "Super admins only, checked by the route. What was counted stays readable when the plan or the switch ends." },
  { rule: "GET /buddy/unread", reason: BUDDY_READS },
  { rule: "GET /buddy/contacts", reason: BUDDY_READS },
  { rule: "POST /buddy/catch-up", reason: BUDDY_READS },
  { rule: "GET /buddy/chats", reason: BUDDY_READS },
  { rule: "GET /buddy/chats/*", reason: BUDDY_READS },
  { rule: "GET /buddy/chats/*/members", reason: BUDDY_READS },
  { rule: "GET /buddy/chats/*/reads", reason: BUDDY_READS },
  { rule: "GET /buddy/chats/*/changes", reason: BUDDY_READS },
  { rule: "GET /buddy/chats/*/messages", reason: BUDDY_READS },
  { rule: "GET /buddy/chats/*/messages/*/thread", reason: BUDDY_READS },
  { rule: "GET /buddy/chats/*/messages/*/reactions", reason: BUDDY_READS },
  { rule: "GET /buddy/choices", reason: BUDDY_READS },
  { rule: "POST /buddy/search", reason: BUDDY_READS },
  { rule: "POST /buddy/cards", reason: `${BUDDY_READS} Each card asks for the item's own module and permission.` },
  { rule: "POST /buddy/chats/*/messages/*/report", reason: "Whoever can read a message can report it. The service refuses a role or account that may not use Buddy Chat." },
  { rule: "GET /buddy/reports/mine", reason: BUDDY_REPORTS },
  { rule: "GET /buddy/reports/waiting", reason: BUDDY_REPORTS },
  { rule: "GET /buddy/reports", reason: BUDDY_REPORTS },
  { rule: "GET /buddy/reports/*", reason: BUDDY_REPORTS },
  { rule: "POST /buddy/reports/*/reporter", reason: BUDDY_REPORTS },
  { rule: "POST /buddy/reports/*/decision", reason: BUDDY_REPORTS },
  { rule: "GET /buddy/investigations/access", reason: BUDDY_RECORDS },
  { rule: "GET /buddy/investigations", reason: BUDDY_RECORDS },
  { rule: "GET /buddy/investigations/*", reason: BUDDY_RECORDS },
  { rule: "GET /buddy/investigations/*/log", reason: BUDDY_RECORDS },
  { rule: "POST /buddy/investigations/*/stop", reason: BUDDY_RECORDS },
  { rule: "GET /buddy/private/state", reason: BUDDY_PRIVATE },
  { rule: "POST /buddy/private/devices", reason: BUDDY_PRIVATE },
  { rule: "DELETE /buddy/private/devices/*", reason: BUDDY_PRIVATE },
  { rule: "POST /buddy/private/devices/*/approve", reason: BUDDY_PRIVATE },
  { rule: "POST /buddy/private/devices/here/share", reason: BUDDY_PRIVATE },
  { rule: "POST /buddy/private/start-again", reason: BUDDY_PRIVATE },
  { rule: "POST /buddy/private/keys/upload", reason: BUDDY_PRIVATE },
  { rule: "POST /buddy/private/keys/query", reason: BUDDY_PRIVATE },
  { rule: "POST /buddy/private/keys/claim", reason: BUDDY_PRIVATE },
  { rule: "POST /buddy/private/keys/identity", reason: BUDDY_PRIVATE },
  { rule: "POST /buddy/private/keys/signatures", reason: BUDDY_PRIVATE },
  { rule: "GET /buddy/private/people", reason: BUDDY_PRIVATE },
  { rule: "GET /buddy/private/chats", reason: BUDDY_PRIVATE },
  { rule: "POST /buddy/private/chats", reason: BUDDY_PRIVATE },
  { rule: "POST /buddy/private/chats/*/messages", reason: BUDDY_PRIVATE },
  { rule: "GET /buddy/private/inbox", reason: BUDDY_PRIVATE },
  { rule: "POST /buddy/private/inbox/received", reason: BUDDY_PRIVATE },
  { rule: "GET /buddy/private/events/*", reason: BUDDY_PRIVATE },
  { rule: "POST /buddy/private/reports", reason: BUDDY_PRIVATE },
  { rule: "GET /push", reason: OWN_DEVICES },
  { rule: "POST /push/devices", reason: OWN_DEVICES },
  { rule: "POST /push/devices/check", reason: OWN_DEVICES },
  { rule: "DELETE /push/devices/*", reason: OWN_DEVICES },
  { rule: "POST /push/devices/*/test", reason: OWN_DEVICES },
  { rule: "PUT /push/choices", reason: OWN_DEVICES },
  { rule: "GET /push/settings", reason: "Super admins only, checked by the route." },
  { rule: "PUT /push/settings", reason: "Super admins only, checked by the route." },
  { rule: "GET /branding/phone-design", reason: "Super admins only, checked by the route." },
  { rule: "POST /weather", reason: "The weather on Home where the person is now, for whoever is signed in. Nothing about anybody is stored." },
  { rule: "GET /weather/settings", reason: "Super admins only, checked by the route." },
  { rule: "PUT /weather/settings", reason: "Super admins only, checked by the route." },
  { rule: "GET /hr/performance/access", reason: "The menu needs to know what the person may open." },
  { rule: "GET /hr/help/access", reason: "The menu needs to know what the person may open." },
  { rule: "GET /hr/requisitions/access", reason: "The menu needs to know what the person may open." },
  { rule: "GET /hr/expenses/access", reason: "The menu needs to know what the person may open." },
  { rule: "GET /hr/insights/me", reason: "Filtered: the person's own cards on My work." },
  { rule: "GET /team/people-search", reason: "Pickers need names. It holds no more than the name and the photo." },
  { rule: "GET /face/status", reason: "A person's own face check, asked for when signing in or submitting." },
  { rule: "GET /face/image/attempt/*", reason: "The person's own picture. Another person's needs the face check module." },
  { rule: "GET /face/image/enrollment/*", reason: "The person's own picture. Another person's needs the face check module." },
  { rule: "GET /face/export", reason: "A person's own face data." },
  { rule: "POST /face/enroll", reason: "A person's own face check." },
  { rule: "DELETE /face/enrollment", reason: "People may always delete their own face data." },
  { rule: "DELETE /face/enrollment/*", reason: "People may always delete their own face data. Another person's needs the face check module." },
  { rule: "POST /face/verify", reason: "A person's own face check." },
  { rule: "POST /face/skip", reason: "A person's own face check." },
  { rule: "POST /face/challenge", reason: "A person's own face check." }
];

/** Pages no role can lose. */
export const ACCESS_OPEN_PAGES: readonly string[] = ["/app/inbox", "/app/intelligence", "/app/my-approvals", "/app/workflow-approvals"];

/** Mail to candidates and new joiners. They are not colleagues, so a role choice never stops it, even when they also have an account. */
export const ACCESS_OUTSIDE_EMAILS: readonly string[] = [
  "hr.candidate_received",
  "hr.candidate_rejected",
  "hr.candidate_message",
  "hr.candidate_referred",
  "hr.candidate_board",
  "hr.candidate_interview",
  "hr.candidate_interview_changed",
  "hr.candidate_interview_cancelled",
  "hr.candidate_offer",
  "hr.candidate_offer_accepted",
  "hr.candidate_offer_withdrawn",
  "hr.joiner_link",
  "hr.joiner_reminder",
  "hr.joiner_again"
];

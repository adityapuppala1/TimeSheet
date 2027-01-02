/**
 * Routes the switches of "Roles & access" do not simply close, pinned for role-access-routes.test.ts. A new line here is a decision:
 * say why the route may stay open, and for a shared route name the code that tells its two sides apart.
 */

export interface SharedRoutes {
  owners: string[];
  /** Switching off one of these alone leaves the routes open. */
  openWithout: string[];
  why: string;
  routes: string[];
}

export const STAYS_OPEN: SharedRoutes[] = [
  {
    owners: ["salary.mine", "salary.runs", "salary.declarations", "salary.setup"],
    openWithout: ["salary.mine", "salary.runs", "salary.declarations", "salary.setup"],
    why: "What the menu asks: the caller's own rights and the notice, no figure. Each page behind it has its own module.",
    routes: ["GET /api/hr/salary/access"]
  },
  {
    owners: ["salary.runs", "salary.setup"],
    openWithout: ["salary.runs", "salary.setup"],
    why: "Names to choose from in the forms of both, without any pay. hr-salary/access.ts asks for a named right, whatever the role.",
    routes: ["GET /api/hr/salary/pay-lines", "GET /api/hr/salary/people"]
  },
  {
    owners: ["benefits.desk", "benefits.mine"],
    openWithout: ["benefits.desk", "benefits.mine"],
    why: "A plan's document and a card are opened by the person and by the desk: hr-benefits/files.ts asks for the module of the side they are on.",
    routes: ["GET /api/hr/benefits/files/:id", "HEAD /api/hr/benefits/files/:id"]
  },
  {
    owners: ["training.mine", "training.register"],
    openWithout: ["training.mine", "training.register"],
    why: "A certificate is opened by its owner and by HR: hr-training/certificates.ts asks for the module of the side they are on.",
    routes: ["GET /api/hr/training/certificates/:id", "HEAD /api/hr/training/certificates/:id"]
  },
  {
    owners: ["training.mine", "training.register", "training.team"],
    openWithout: ["training.mine", "training.register", "training.team"],
    why: "Training on a performance entry, for the person, their reviewer and HR: hr-training/mine.ts asks for the module of the side they are on.",
    routes: ["GET /api/hr/training/entries/:id"]
  },
  {
    owners: ["changes.calendar", "changes.requests", "changes.setup"],
    openWithout: ["changes.calendar", "changes.requests", "changes.setup"],
    why: "Lists and rules every page of change management reads. Nothing about a single change.",
    routes: [
      "GET /api/changes/config/applications",
      "GET /api/changes/config/blackouts",
      "GET /api/changes/config/categories",
      "GET /api/changes/config/maintenance-windows",
      "GET /api/changes/config/master-data",
      "GET /api/changes/config/risk-parameters",
      "GET /api/changes/config/settings",
      "GET /api/changes/config/sla",
      "GET /api/changes/config/sources"
    ]
  },
  {
    owners: ["documents.files", "own.hr_profile"],
    openWithout: ["documents.files"],
    why: "A person's own files are always on; the HR rights are taken from the request, so only own files are left.",
    routes: [
      "DELETE /api/hr/documents/:documentId",
      "GET /api/hr/documents/:documentId/download",
      "GET /api/hr/documents/:documentId/versions",
      "HEAD /api/hr/documents/:documentId/download",
      "POST /api/hr/documents/:documentId/versions"
    ]
  },
  {
    owners: ["documents.files", "documents.types"],
    openWithout: ["documents.files", "documents.types"],
    why: "The list of document types, read by both pages.",
    routes: [
      "GET /api/hr/documents/types"
    ]
  },
  {
    owners: ["exits.manage", "exits.work", "own.leaving"],
    openWithout: ["exits.manage", "exits.work"],
    why: "The handover serves the leaver, the manager and HR: hr-exit-work/access.ts decides per side.",
    routes: [
      "GET /api/hr/exits/:exitId/handover",
      "GET /api/hr/exits/:exitId/handover/people",
      "POST /api/hr/exits/:exitId/handover/apply",
      "POST /api/hr/exits/:exitId/handover/draft",
      "PUT /api/hr/exits/:exitId/handover"
    ]
  },
  {
    owners: ["exits.manage", "exits.work"],
    openWithout: ["exits.manage", "exits.work"],
    why: "HR and the people who clear an area: hr-exit-work/access.ts decides per side.",
    routes: [
      "GET /api/hr/exits/:exitId/work",
      "POST /api/hr/exits/:exitId/clearance/:area/clear",
      "POST /api/hr/exits/:exitId/clearance/:area/reopen"
    ]
  },
  {
    owners: ["helpdesk.ask", "helpdesk.desk"],
    openWithout: ["helpdesk.ask", "helpdesk.desk"],
    why: "The person who asks and the desk that answers: hr-helpdesk/access.ts decides per side.",
    routes: [
      "GET /api/hr/help/cases/:id",
      "GET /api/hr/help/cases/:id/files/:fileId",
      "GET /api/hr/help/options",
      "HEAD /api/hr/help/cases/:id",
      "HEAD /api/hr/help/cases/:id/files/:fileId",
      "POST /api/hr/help/cases",
      "POST /api/hr/help/cases/:id/close",
      "POST /api/hr/help/cases/:id/reopen",
      "POST /api/hr/help/cases/:id/replies"
    ]
  },
  {
    owners: ["hiring.interviews", "hiring.jobs", "hiring.offers", "hiring.setup"],
    openWithout: ["hiring.interviews", "hiring.jobs", "hiring.offers", "hiring.setup"],
    why: "Labels and limits every hiring page reads.",
    routes: [
      "GET /api/hr/hiring/interview-offer-settings"
    ]
  },
  {
    owners: ["hiring.interviews", "hiring.my_interviews"],
    openWithout: ["hiring.interviews", "hiring.my_interviews"],
    why: "Question ideas for the recruiter and for the interviewer: hr-interviews/assist.ts decides per side.",
    routes: [
      "POST /api/hr/hiring/interviews/:id/questions"
    ]
  },
  {
    owners: ["hiring.jobs", "hiring.setup"],
    openWithout: ["hiring.jobs", "hiring.setup"],
    why: "Labels and limits both pages read.",
    routes: [
      "GET /api/hr/hiring/settings"
    ]
  },
  {
    owners: ["onboarding.checklists", "own.hr_profile"],
    openWithout: ["onboarding.checklists"],
    why: "A person's own tasks are always on; the HR rights are taken from the request, so only own tasks are left.",
    routes: [
      "PATCH /api/hr/checklist-tasks/:taskId",
      "POST /api/hr/checklist-tasks/:taskId/block",
      "POST /api/hr/checklist-tasks/:taskId/complete",
      "POST /api/hr/checklist-tasks/:taskId/reopen",
      "POST /api/hr/checklist-tasks/:taskId/skip"
    ]
  },
  {
    owners: ["onboarding.joiners", "onboarding.my_joiners"],
    openWithout: ["onboarding.joiners", "onboarding.my_joiners"],
    why: "HR on one side, the person, the manager and the buddy on the other: hr-joining/plan.ts (sightOf) decides.",
    routes: [
      "GET /api/hr/joining/:who/:id/plan",
      "GET /api/hr/joining/:who/:id/plan/colleagues",
      "POST /api/hr/joining/:who/:id/plan/goals/:goalId",
      "PUT /api/hr/joining/:who/:id/plan"
    ]
  },
  {
    owners: ["pay.records", "pay.team"],
    openWithout: ["pay.records", "pay.team"],
    why: "HR on one side, the manager on the other: hr-pay/access.ts decides.",
    routes: [
      "GET /api/hr/pay/people/:id"
    ]
  },
  {
    owners: ["pay.reviews", "pay.team"],
    openWithout: ["pay.reviews", "pay.team"],
    why: "HR on one side, the manager on the other: hr-pay/round-access.ts decides.",
    routes: [
      "GET /api/hr/pay/rounds",
      "GET /api/hr/pay/rounds/:id",
      "GET /api/hr/pay/rounds/:id/lines",
      "POST /api/hr/pay/rounds/:id/lines/:lineId/refresh",
      "POST /api/hr/pay/rounds/:id/lines/bulk",
      "PUT /api/hr/pay/rounds/:id/lines/:lineId"
    ]
  },
  {
    owners: ["performance.cycles", "performance.mine", "performance.team"],
    openWithout: ["performance.cycles", "performance.mine", "performance.team"],
    why: "The person, the reviewer and HR read one entry: hr-performance/records.ts (relationTo) decides. HR's side goes with Review cycles, because hr:view and hr:config are then taken from the request.",
    routes: [
      "GET /api/hr/performance/entries/:id"
    ]
  },
  {
    owners: ["performance.cycles", "performance.team"],
    openWithout: ["performance.cycles", "performance.team"],
    why: "The reviewer and HR choose colleagues to ask: hr-performance/records.ts (relationTo) decides. HR's side goes with Review cycles, because hr:view and hr:config are then taken from the request.",
    routes: [
      "GET /api/hr/performance/people",
      "PUT /api/hr/performance/entries/:id/peers"
    ]
  },
  {
    owners: ["performance.mine", "performance.team"],
    openWithout: ["performance.mine", "performance.team"],
    why: "Notes by the person or the reviewer: hr-performance/records.ts (relationTo) decides. HR has no side here: with hr:view and hr:config alone it is refused.",
    routes: [
      "POST /api/hr/performance/entries/:id/check-ins"
    ]
  },
  {
    owners: ["planning.sprints", "planning.timeline", "tickets.items"],
    openWithout: ["planning.sprints", "planning.timeline"],
    why: "Moving a ticket on a plan is the same act on the board and on the timeline.",
    routes: [
      "PATCH /api/plan/items/:id",
      "POST /api/plan/items/:id/baseline"
    ]
  },
  {
    owners: ["planning.timeline", "tickets.my_work"],
    openWithout: ["planning.timeline", "tickets.my_work"],
    why: "A person's own saved views, used by both pages.",
    routes: [
      "DELETE /api/plan/views/:id",
      "GET /api/plan/views",
      "POST /api/plan/views",
      "PUT /api/plan/views/:id"
    ]
  },
  {
    owners: ["own.policies", "policies"],
    openWithout: ["policies"],
    why: "Everybody must be able to read a policy they accept; the HR rights are taken from the request.",
    routes: [
      "GET /api/hr/policies/:policyId/versions/:versionId/download",
      "HEAD /api/hr/policies/:policyId/versions/:versionId/download"
    ]
  },
  {
    owners: ["timesheets.approvals", "timesheets.log"],
    openWithout: ["timesheets.approvals", "timesheets.log"],
    why: "Own entries and other people's: timesheet.controller.ts (entrySides) decides.",
    routes: [
      "GET /api/timesheets",
      "GET /api/timesheets/:id"
    ]
  }
];

/** Open for every role on purpose. The reason is on the rule in packages/shared/src/access-catalogue.ts. */
export const OPEN_ROUTES: string[] = [
  "GET /api/billing/status",
  "GET /api/billing/standing",
  "GET /api/projects",
  "GET /api/projects/:id/assignments",
  "GET /api/search",
  "GET /api/activity-types",
  "GET /api/planning/settings",
  "GET /api/hr/status",
  "GET /api/hr/requisitions/access",
  "GET /api/hr/approval-requests/inbox",
  "POST /api/hr/approval-requests/:id/decision",
  "POST /api/hr/approval-requests/:id/reassign",
  "GET /api/hr/help/access",
  "GET /api/hr/expenses/access",
  // A person's own devices that get notifications; the two below /settings ask for a super admin themselves.
  "GET /api/push",
  "POST /api/push/devices",
  "POST /api/push/devices/check",
  "DELETE /api/push/devices/:id",
  "POST /api/push/devices/:id/test",
  "PUT /api/push/choices",
  "GET /api/push/settings",
  "PUT /api/push/settings",
  "GET /api/branding/phone-design",
  "POST /api/weather",
  "GET /api/weather/settings",
  "PUT /api/weather/settings",
  "GET /api/hr/performance/access",
  "GET /api/hr/insights/me",
  "GET /api/attendance/hr/status",
  "GET /api/attendance/roster/status",
  // The holiday of the phone Home. my-day.service.ts leaves out the own day of a role without Celebrations.
  "GET /api/attendance/celebrations/my-day",
  "GET /api/leave/status",
  "GET /api/buddy/status",
  "GET /api/buddy/dashboard",
  "GET /api/buddy/unread",
  "GET /api/buddy/contacts",
  "POST /api/buddy/catch-up",
  "GET /api/buddy/chats",
  "GET /api/buddy/chats/:chatId",
  "GET /api/buddy/chats/:chatId/members",
  "GET /api/buddy/chats/:chatId/reads",
  "GET /api/buddy/chats/:chatId/changes",
  "GET /api/buddy/chats/:chatId/messages",
  "GET /api/buddy/chats/:chatId/messages/:seq/thread",
  "GET /api/buddy/chats/:chatId/messages/:seq/reactions",
  "GET /api/buddy/choices",
  "GET /api/buddy/private/state",
  "GET /api/buddy/private/people",
  "GET /api/buddy/private/events/:userId",
  "POST /api/buddy/private/devices",
  "DELETE /api/buddy/private/devices/:id",
  "POST /api/buddy/private/devices/:id/approve",
  "POST /api/buddy/private/devices/here/share",
  "POST /api/buddy/private/start-again",
  "POST /api/buddy/private/keys/upload",
  "POST /api/buddy/private/reports",
  "POST /api/buddy/private/keys/query",
  "POST /api/buddy/private/keys/claim",
  "POST /api/buddy/private/keys/identity",
  "POST /api/buddy/private/keys/signatures",
  "GET /api/buddy/private/chats",
  "POST /api/buddy/private/chats",
  "POST /api/buddy/private/chats/:chatId/messages",
  "GET /api/buddy/private/inbox",
  "POST /api/buddy/private/inbox/received",
  "POST /api/buddy/search",
  "POST /api/buddy/cards",
  "POST /api/buddy/chats/:chatId/messages/:seq/report",
  "GET /api/buddy/reports/mine",
  "GET /api/buddy/reports/waiting",
  "GET /api/buddy/reports",
  "GET /api/buddy/reports/:reportId",
  "POST /api/buddy/reports/:reportId/reporter",
  "POST /api/buddy/reports/:reportId/decision",
  "GET /api/buddy/investigations/access",
  "GET /api/buddy/investigations",
  "GET /api/buddy/investigations/people",
  "GET /api/buddy/investigations/:id",
  "GET /api/buddy/investigations/:id/log",
  "POST /api/buddy/investigations/:id/stop",
  "GET /api/inbox",
  "GET /api/inbox/brief",
  "PATCH /api/inbox/:id",
  "POST /api/inbox/handle-all",
  "GET /api/dashboards/my-month",
  "GET /api/team/people-search",
  "GET /api/settings/effective-flags",
  "GET /api/face/status",
  "POST /api/face/skip",
  "POST /api/face/challenge",
  "POST /api/face/enroll",
  "POST /api/face/verify",
  "DELETE /api/face/enrollment",
  "DELETE /api/face/enrollment/:userId",
  "GET /api/face/export",
  "GET /api/face/image/attempt/:id",
  "GET /api/face/image/enrollment/:userId"
];

/** Not behind requireAuth, so the switches never see them: sign-in, public pages, and callers with a key, a signature or a platform
 * session of their own. */
export const WITHOUT_SIGN_IN: string[] = [
  // The signed address of a lesson file names one person, and every request asks again whether they may see it.
  "GET /api/learning-media/:ticket",
  // The same for the button of a notification: one person, one request, once.
  "POST /api/push/approve",
  "POST /api/chat/slack/events/:orgSlug",
  "POST /api/chat/teams/messages/:orgSlug",
  "POST /api/chat/google/events/:orgSlug",
  "POST /api/git/webhook/:orgSlug",
  "POST /api/git/webhook/:orgSlug/:provider",
  "POST /api/hr-services/webhook/:orgSlug/:part",
  "POST /api/billing/webhook",
  "GET /health",
  "GET /api/health",
  "GET /api/system/version",
  "GET /api/system/updates",
  "GET /api/auth/sso/saml/start",
  "GET /api/auth/sso/saml/metadata",
  "POST /api/auth/sso/saml/acs",
  "GET /api/auth/sso/:provider/start",
  "GET /api/auth/sso/:provider/callback",
  "POST /api/platform-admin/auth/login",
  "POST /api/platform-admin/auth/login/totp",
  "POST /api/platform-admin/auth/refresh",
  "POST /api/platform-admin/auth/logout",
  "GET /api/platform-admin/auth/me",
  "POST /api/platform-admin/auth/change-password",
  "GET /api/platform-admin/auth/mfa",
  "POST /api/platform-admin/auth/mfa/begin",
  "POST /api/platform-admin/auth/mfa/confirm",
  "POST /api/platform-admin/auth/mfa/disable",
  "GET /api/platform-admin/organizations",
  "POST /api/platform-admin/organizations",
  "GET /api/platform-admin/organizations/:id",
  "PATCH /api/platform-admin/organizations/:id",
  "POST /api/platform-admin/organizations/:id/restore-password-login",
  "POST /api/platform-admin/organizations/:id/reset-admin-password",
  "GET /api/platform-admin/organizations/:id/domains",
  "POST /api/platform-admin/organizations/:id/domains",
  "POST /api/platform-admin/organizations/:id/domains/:domainId/verify",
  "DELETE /api/platform-admin/organizations/:id/domains/:domainId",
  "GET /api/platform-admin/routing",
  "POST /api/platform-admin/organizations/:id/provision",
  "GET /api/platform-admin/plan-tier-limits",
  "PATCH /api/platform-admin/plan-tier-limits/:tier",
  "GET /api/platform-admin/billing-settings",
  "PATCH /api/platform-admin/billing-settings",
  "GET /api/platform-admin/analytics",
  "GET /api/platform-admin/overview",
  // The legal rules of Salary and tax. Written by "operate", approved by an owner of the platform (payroll-rules.controller.ts).
  "GET /api/platform-admin/payroll-rules",
  "POST /api/platform-admin/payroll-rules",
  "POST /api/platform-admin/payroll-rules/load-drafts",
  "POST /api/platform-admin/payroll-rules/platform/approval",
  "POST /api/platform-admin/payroll-rules/platform/approval/withdraw",
  "PUT /api/platform-admin/payroll-rules/platform",
  "PUT /api/platform-admin/payroll-rules/:id",
  "POST /api/platform-admin/payroll-rules/:id/approve",
  "POST /api/platform-admin/payroll-rules/:id/end",
  "POST /api/platform-admin/payroll-rules/:id/withdraw",
  "GET /api/platform-admin/mail-settings",
  "PUT /api/platform-admin/mail-settings",
  "POST /api/platform-admin/mail-settings/test",
  "GET /api/platform-admin/email-templates",
  "PUT /api/platform-admin/email-templates/:key",
  "DELETE /api/platform-admin/email-templates/:key",
  "POST /api/platform-admin/email-templates/:key/preview",
  "POST /api/platform-admin/email-templates/:key/test",
  "GET /api/platform-admin/email-templates/:key/log",
  "GET /api/platform-admin/email-log",
  "GET /api/platform-admin/email-log/:id",
  "POST /api/platform-admin/email-log/:id/resend",
  "GET /api/platform-admin/email-analytics",
  "GET /api/platform-admin/signup/settings",
  "PUT /api/platform-admin/signup/settings",
  "GET /api/platform-admin/signups",
  "POST /api/platform-admin/signups/digest/run",
  "GET /api/platform-admin/company-domains",
  "POST /api/platform-admin/company-domains",
  "DELETE /api/platform-admin/company-domains/:domain",
  "POST /api/platform-admin/company-domains/backfill",
  "GET /api/platform-admin/retention",
  "PUT /api/platform-admin/retention/settings",
  "POST /api/platform-admin/retention/run",
  "POST /api/platform-admin/retention/:orgId/hold",
  "POST /api/platform-admin/retention/:orgId/send/:marker",
  "POST /api/platform-admin/retention/:orgId/delete",
  "GET /api/platform-admin/feedback",
  "GET /api/platform-admin/sales-leads",
  "PATCH /api/platform-admin/sales-leads/:id",
  "GET /api/platform-admin/audit",
  "GET /api/platform-admin/admins",
  "POST /api/platform-admin/admins",
  "PATCH /api/platform-admin/admins/:id",
  "GET /api/platform-admin/governance/requests",
  "POST /api/platform-admin/governance/requests/:id/approve",
  "POST /api/platform-admin/governance/requests/:id/reject",
  "GET /api/platform-admin/auth/sessions",
  "POST /api/platform-admin/auth/sessions/revoke-others",
  "DELETE /api/platform-admin/auth/sessions/:id",
  "GET /api/platform-admin/maintenance/fleet",
  "POST /api/platform-admin/maintenance/broadcast",
  "GET /api/platform-admin/monitoring/fleet",
  "GET /api/platform-admin/monitoring/:orgId",
  "GET /api/platform-admin/monitoring/:orgId/database",
  "GET /api/platform-admin/monitoring/:orgId/trend",
  "POST /api/platform-admin/monitoring/sample",
  "POST /api/platform-admin/monitoring/:orgId/operation",
  "GET /api/platform-admin/ai/settings",
  "PUT /api/platform-admin/ai/settings",
  "POST /api/platform-admin/ai/advise/:orgId",
  "GET /api/platform-admin/ai/advice/:orgId",
  "POST /api/platform-admin/ai/advice/:adviceId/decision",
  "GET /api/platform-admin/backups/overview",
  "GET /api/platform-admin/backups/disk",
  "GET /api/platform-admin/storage/driver",
  "POST /api/platform-admin/storage/driver/test",
  "POST /api/platform-admin/backups/destinations",
  "PATCH /api/platform-admin/backups/destinations/:id",
  "POST /api/platform-admin/backups/destinations/:id/test",
  "DELETE /api/platform-admin/backups/destinations/:id",
  "PUT /api/platform-admin/backups/policy/:orgId",
  "GET /api/platform-admin/backups/policy/:orgId/retention-preview",
  "POST /api/platform-admin/backups/run/:orgId",
  "POST /api/platform-admin/backups/sweep/:orgId",
  "POST /api/platform-admin/backups/runs/:runId/test-restore",
  "POST /api/platform-admin/backups/tick",
  "GET /api/platform-admin/backups",
  "GET /api/platform-admin/backups/:id/download",
  "POST /api/platform-admin/backups/:id/restore",
  "DELETE /api/platform-admin/backups/:id",
  "GET /api/platform-admin/analytics/summary",
  "GET /api/platform-admin/analytics/revenue",
  "GET /api/platform-admin/analytics/health",
  "GET /api/platform-admin/analytics/usage-trend",
  "GET /api/platform-admin/analytics/org/:orgId",
  "POST /api/platform-admin/analytics/snapshot",
  "GET /api/platform-admin/analytics/billed-revenue",
  "POST /api/platform-admin/analytics/reconcile-billing",
  "GET /api/platform-admin/alerts",
  "PUT /api/platform-admin/alerts/settings",
  "POST /api/platform-admin/alerts/digest/run",
  "POST /api/platform-admin/alerts/webhook/test",
  "GET /api/platform-admin/fleet/schema-drift",
  "GET /api/platform-admin/organizations/:orgId/timeline",
  "GET /api/platform-admin/organizations/:orgId/feature-overrides",
  "PUT /api/platform-admin/organizations/:orgId/feature-overrides",
  "GET /api/platform-admin/plan-access",
  "POST /api/platform-admin/plan-access/:tier/preview",
  "PUT /api/platform-admin/plan-access/:tier",
  "GET /api/platform-admin/organizations/:orgId/plan-access",
  "POST /api/platform-admin/organizations/:orgId/plan-access/preview",
  "PUT /api/platform-admin/organizations/:orgId/plan-access",
  "GET /api/public/trial-feedback/:token",
  "POST /api/public/trial-feedback/:token",
  "GET /api/public/reactivate/:token",
  "POST /api/public/reactivate/:token",
  "POST /api/devops/:orgSlug/findings",
  "POST /api/devops/:orgSlug/findings/sarif",
  "POST /api/devops/:orgSlug/findings/sonar",
  "POST /api/devops/:orgSlug/findings/eslint",
  "POST /api/devops/:orgSlug/quality-gate",
  "POST /api/devops/:orgSlug/test-runs",
  "POST /api/devops/:orgSlug/sbom",
  "POST /api/devops/:orgSlug/error-events",
  "GET /api/scim/:orgSlug/v2/Users",
  "GET /api/scim/:orgSlug/v2/Users/:id",
  "POST /api/scim/:orgSlug/v2/Users",
  "PATCH /api/scim/:orgSlug/v2/Users/:id",
  "DELETE /api/scim/:orgSlug/v2/Users/:id",
  "GET /api/git/callback",
  "GET /api/signup/status",
  "POST /api/signup/start",
  "POST /api/signup/verify",
  "POST /api/signup/complete",
  "POST /api/signup/join",
  "POST /api/contact",
  "POST /api/auth/logout",
  "GET /api/auth/sso-methods",
  "POST /api/auth/login",
  "POST /api/auth/login/mfa",
  "POST /api/auth/login/ldap",
  "POST /api/auth/login/device-key/options",
  "POST /api/auth/login/device-key",
  "POST /api/auth/refresh",
  "POST /api/auth/logout",
  "POST /api/auth/forgot-password",
  "POST /api/auth/sso/handoff",
  "POST /api/auth/workspaces/start",
  "POST /api/auth/workspaces/verify",
  "POST /api/auth/reset-password",
  // The installed app: read by the browser itself, without a sign-in. The workspace's name and logo, as in the two below, and one switch.
  "GET /api/app/config",
  "GET /api/app/manifest.webmanifest",
  "GET /api/app/icon/:kind",
  "GET /api/branding",
  "GET /api/branding/logo",
  "POST /api/integrations/attendance/:sourceId",
  "GET /api/attendance/kiosk/device/code",
  "GET /api/attendance/kiosk/device/code/used",
  "GET /api/calendar/feed/:file",
  "GET /api/shared/attestations/:token",
  "GET /api/shared/request-forms/:token",
  "POST /api/shared/request-forms/:token",
  "POST /api/shared/request-forms/:token/visible",
  "GET /api/shared/careers",
  "GET /api/shared/careers/jobs/:slug",
  "POST /api/shared/careers/jobs/:slug/resume",
  "POST /api/shared/careers/jobs/:slug/applications",
  "HEAD /api/shared/offers",
  "HEAD /api/shared/offers/letter.pdf",
  "GET /api/shared/offers",
  "GET /api/shared/offers/letter.pdf",
  "POST /api/shared/offers/accept",
  "POST /api/shared/offers/decline",
  "HEAD /api/shared/joining",
  "HEAD /api/shared/joining/policies/:versionId/file",
  "GET /api/shared/joining",
  "PUT /api/shared/joining/details",
  "POST /api/shared/joining/documents",
  "POST /api/shared/joining/documents/:id/check",
  "GET /api/shared/joining/policies/:versionId/file",
  "POST /api/shared/joining/policies/:versionId/accept",
  "POST /api/shared/joining/questions",
  "POST /api/shared/joining/ask",
  "POST /api/shared/joining/cannot-join",
  "GET /api/shared/approvals/:token",
  "POST /api/shared/approvals/:token",
  "GET /api/maintenance/status",
  "GET /api/public/v1/tickets",
  "GET /api/public/v1/tickets/:key",
  "POST /api/public/v1/tickets",
  "PATCH /api/public/v1/tickets/:key/status",
  "POST /api/public/v1/tickets/:key/comments",
  "GET /api/public/v1/timesheets",
  "POST /api/public/v1/attendance/punches",
  "GET /api/public/v1/attendance",
  "GET /api/public/v1/attendance/payroll",
  "GET /api/public/v1/holidays",
  "POST /api/public/v1/leave-requests",
  "GET /api/public/v1/leave-requests",
  "POST /api/mcp",
  "GET /api/mcp",
  "DELETE /api/mcp"
];

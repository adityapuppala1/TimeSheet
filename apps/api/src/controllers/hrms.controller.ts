/**
 * HRMS (People (HR)) routes, mounted at /api/hr. Phase 1a: the workspace settings and the status.
 * Phase 1b: the approvals inbox. Phase 2: My HR profile and the People directory. Phases 3a, 3b,
 * 4a and 4b: documents, the policy library, checklists and pre-joiners. Phase 5: probation reviews and
 * extension requests. Phase 6: exits, retention and Download my data. Phase 7: payroll. Later phases add their routes here.
 *
 *   GET /status   - any signed-in user. The web gates the People nav from it, so it answers
 *                   booleans (HrmsStatusView); the document storage quota is zeroed, and
 *                   hasChangeRequests is false, for a caller without hr:view. Served from a
 *                   30-second per-tenant cache (a save drops it); both are per caller, so they are
 *                   applied here, after the cache. hasChangeRequests (plan 2 D6) keeps the "HR
 *                   approvals" link reachable after a downgrade or a switch-off while requests exist;
 *                   a request of a kind hidden from the caller (plan 3a: a document purge without
 *                   hr:documents:sensitive) does not count (hasVisibleHrChangeRequests).
 *   GET /settings - hr:view. Stays readable after a plan downgrade.
 *   PUT /settings - a super admin with hr:config (requireHrSettings, as every module settings write). The service parses the body (validate() discards its parse),
 *                   refuses a false-to-true switch the plan lacks, and audits.
 *   /approvals    - the HR maker-checker inbox (hr-approvals.controller.ts): list and read
 *                   (hr:view), reveal (hr:sensitive:view, rate limited, no-store), approve and
 *                   reject (hr:approve), cancel (signed in; the service decides). No create route.
 *   /profile      - the caller's own HR record (hr-profile.controller.ts): read, low-risk save,
 *                   reveal (shared reveal allowance), sensitive-change requests and their list.
 *                   Signed in; no hr:* key needed.
 *   /people       - HR's directory and person profile (hr-profile.controller.ts): list, read and
 *                   the subject's requests (hr:view), save and request (hr:manage), reveal
 *                   (hr:sensitive:view, shared reveal allowance).
 *   /documents    - phase 3a, HR documents (hr-documents.controller.ts): document types (list signed
 *                   in, writes hr:config), the verification queue (hr:view), download (signed in, own
 *                   download allowance), verify / reject / purge request (hr:manage), delete (signed
 *                   in; the service decides).
 *   /profile/me/documents       - the caller's own documents: list and upload (signed in, own upload
 *                   allowance, multipart). Mounted BEFORE /profile.
 *   /people/:userId/documents   - a person's documents: list (hr:view), upload (hr:manage, upload
 *                   allowance, multipart). Mounted BEFORE /people.
 *   /documents/storage, /documents/expiring - phase 3b: the storage meter and the Expiring view (hr:view).
 *   /policies      - phase 3b, the company policy library (hr-policy-library.controller.ts): list, read and
 *                   who is pending (hr:view); create, edit, archive, publish a version (multipart, upload
 *                   allowance) and the scope's site list (hr:config); download a version (signed in,
 *                   download allowance; the service decides) and accept one (signed in, the caller's own).
 *   /privacy-notice - phase 3b: read (hr:view) and publish a version (hr:config).
 *   /profile/me/policies        - the caller's own policies and privacy notice (signed in). BEFORE /profile.
 *   /people/:userId/policies    - a person's policy statuses (hr:view). Mounted BEFORE /people.
 *   /checklist-templates - phase 4a, checklist templates (hr-checklists.controller.ts): list and read (hr:view or
 *                   hr:config); create, edit and archive (hr:config).
 *   /checklists    - phase 4a: the runs, the Unassigned queue and one run (hr:view); start and cancel (hr:manage).
 *   /checklist-tasks - phase 4a: complete, block and reopen (signed in; the service lets the assignee or hr:manage
 *                   act), skip and edit owner or due date (hr:manage). Every action spends the task allowance.
 *   /profile/me/checklist-tasks - the caller's own open checklist tasks (signed in). Mounted BEFORE /profile.
 *   /people/:userId/checklists  - a person's checklists (hr:view). Mounted BEFORE /people.
 *   /pre-joiners  - phase 4b, People > Onboarding (hr-pre-joiners.controller.ts): list, the seat headroom and one record
 *                   (hr:view); create, edit, accept and withdraw (hr:manage, the checklist write allowance); convert to an
 *                   EMPLOYEE account (hr:manage, its own allowance). The checklist start for a pre-joiner is POST /checklists.
 *   /pre-joiners/:preJoinerId/documents - a pre-joiner's documents: list (hr:view), upload (hr:manage, upload allowance,
 *                   multipart). Mounted BEFORE /pre-joiners.
 *   /probation    - phase 5, probation reviews and extension requests (hr-probation.controller.ts): the caller's reviews to
 *                   write and a person's probation view (signed in; the service lets hr:view or the current manager read),
 *                   submit a review (signed in; the service decides, D3), request an extension (hr:manage; the maker-checker
 *                   PROBATION_EXTEND, decided in /approvals). Writes spend the checklist write allowance. The 7.6 list,
 *                   confirm and legacy extend stay at /api/attendance/probation.
 *   /exits        - phase 6, offboarding: the exit lifecycle, My exit and My team's exits (hr-exits.controller.ts, Task 2)
 *                   and the exit maker-checker requests (hr-exit-requests.controller.ts, Task 3), both mounted here.
 *   /retention    - phase 6: the retention queue, preview, hold and both erase paths (hr-retention.controller.ts, Task 5).
 *   /exports      - phase 6: Download my data and HR's edition of a person's data (hr-export.controller.ts, Task 6).
 *                   All four routers are mounted (Task 1) BEFORE /people; each task fills its own.
 *   /payroll      - phase 7, People > Payroll: the month list and page, the two-person lock and the re-open request
 *                   (hr-payroll.controller.ts, Task 3) and the exports (hr-payroll-export.controller.ts, Task 2), both
 *                   mounted here (Task 1) BEFORE /people. Gated by hr:payroll (assertPayrollAccess).
 *   /profile/me/payroll - phase 7: My payroll days (hr-my-payroll.controller.ts, Task 5; signed in). BEFORE /profile.
 *   /access-report - phase 8, People > Data access log (hr-access-report.controller.ts): the page and the CSV (hr:config AND
 *                   hr:view; no module gate; the file is rate limited). Before /people.
 *   /org          - programme phase 1: departments, designations, grades and the text they own (hr-organisation.controller.ts):
 *                   read (hr:view), every write and the match suggestions (hr:manage).
 *   /number-series, /approval-chains - programme phase 1 settings (same file): read (hr:view), save and the chain
 *                   test (a super admin, requireHrSettings). All three before /people.
 *   /positions, /headcount-plan - programme phase 2 (hr-positions.controller.ts): read (hr:view; one position also by a
 *                   person its approval asked), edit and act (hr:manage), record, back-fill and plan (hr:config).
 *   /requisitions, /approval-requests - programme phase 2 (hr-requisitions.controller.ts): signed in; the services decide by
 *                   relation (requester, hiring manager, approver). Reassigning a step needs hr:config. Before /people.
 *   /performance  - programme phase 6 (hr-performance.controller.ts): goals, reviews, feedback and improvement plans, signed in; the
 *                   services decide by relation to the entry (person, reviewer, peer). Before /people.
 *   /hiring       - programme phase 3 (hr-hiring.controller.ts): jobs, candidates and referrals, signed in; the services decide by
 *                   relation to the job. Merge, erase, export and reading the settings need hr:config. Before /people. The public careers page
 *                   is at /api/shared/careers.
 *   /help, /private-cases, /expenses - programme phase 7 (hr-help, hr-private-cases, hr-expenses controllers): signed in; the services
 *                   decide by relation to the case or claim. Changing the settings is the super admin's; no key opens a private report. Before /people.
 *   /exits/work, /exits/:exitId/work, /clearance, /settlement-paid, /handover, /exits/settings, /numbers, /themes - programme phase 8
 *                   (hr-exit-work.controller.ts): clearance, settlement, handover and exit numbers. Mounted before the older /exits.
 *   /pay          - programme phase 8 (hr-pay.controller.ts): pay records and pay reviews; the services decide from hr:pay, the pay
 *                   settings and the reporting line. Reading the settings needs hr:config. Before /people.
 *   /learning     - learning courses (hr-learning.controller.ts): /mine for everybody, /team for managers, the rest for HR. Before /people.
 *                   The files of lessons are at /api/learning-media, packages on an address of their own (services/hr-learning/scorm-host.ts).
 *   /services     - part F item 7 (hr-services.controller.ts): postings, background checks and signatures, by the right to the job,
 *                   application or offer. The keys of a connected service are the super admin's. Before /people.
 *   /insights     - programme phase 9 (hr-insights.controller.ts): the HR dashboard (hr:view), reports for whoever may open the page behind
 *                   them, scheduled reports (their owner), and the cards of My work and My team. Before /people.
 *
 * Gates are permission keys, never role names (requireHrAccess, middleware/hr-access.ts).
 * SUPER_ADMIN passes through its seeded hr:* grants like anyone else; ADMIN holds every key except
 * hr:*, so "is an admin" is exactly the check that must not appear here.
 */
import { Router } from "express";
import { canViewHrms, permissions, type HrmsStatusView } from "@timesheet/shared";
import { mediaSession } from "../services/hr-media/session.js";
import { requireAuth } from "../middleware/auth.js";
import { requireHrAccess, requireHrSettings } from "../middleware/hr-access.js";
import { hasVisibleHrChangeRequests } from "../services/hr-change/hr-change.service.js";
import { isHrAssetKeeper } from "../services/hr-assets/keepers.js";
import { isLearner } from "../services/hr-learning/core.js";
import { getHrmsSettings, getHrmsStatusCached, saveHrmsSettings } from "../services/hrms-settings.service.js";
import { hrAccessReportRouter } from "./hr-access-report.controller.js";
import { hrApprovalsRouter } from "./hr-approvals.controller.js";
import { hrAnnouncementsRouter } from "./hr-announcements.controller.js";
import { hrSurveysRouter } from "./hr-surveys.controller.js";
import { hrSalaryRouter } from "./hr-salary.controller.js";
import { hrTrainingRouter } from "./hr-training.controller.js";
import { hrBenefitsRouter } from "./hr-benefits.controller.js";
import { hrLearningRouter } from "./hr-learning.controller.js";
import { hrServicesRouter } from "./hr-services.controller.js";
import { hrAssetsRouter } from "./hr-assets.controller.js";
import { hrJoiningRouter } from "./hr-joining.controller.js";
import { hrExitRequestsRouter } from "./hr-exit-requests.controller.js";
import { hrExitWorkRouter } from "./hr-exit-work.controller.js";
import { hrExitsRouter } from "./hr-exits.controller.js";
import { hrExportRouter } from "./hr-export.controller.js";
import { hrExpensesRouter } from "./hr-expenses.controller.js";
import { hrHelpRouter } from "./hr-help.controller.js";
import { hrHiringRouter } from "./hr-hiring.controller.js";
import { hrPayRouter } from "./hr-pay.controller.js";
import { hrPrivateCasesRouter } from "./hr-private-cases.controller.js";
import { hrPerformanceRouter } from "./hr-performance.controller.js";
import { hrMyPayrollRouter } from "./hr-my-payroll.controller.js";
import { hrApprovalChainsRouter, hrNumberSeriesRouter, hrOrganisationRouter } from "./hr-organisation.controller.js";
import { hrHeadcountPlanRouter, hrPositionsRouter } from "./hr-positions.controller.js";
import { hrApprovalRequestsRouter, hrRequisitionsRouter } from "./hr-requisitions.controller.js";
import { hrPayrollExportRouter } from "./hr-payroll-export.controller.js";
import { hrPayrollRouter } from "./hr-payroll.controller.js";
import { hrRetentionRouter } from "./hr-retention.controller.js";
import {
  hrChecklistsRouter,
  hrChecklistTasksRouter,
  hrChecklistTemplatesRouter,
  hrMyChecklistRunsRouter,
  hrMyChecklistTasksRouter,
  hrPersonChecklistsRouter
} from "./hr-checklists.controller.js";
import { hrInsightsRouter } from "./hr-insights.controller.js";
import { hrDocumentsRouter, hrMyDocumentsRouter, hrNoStore, hrPersonDocumentsRouter } from "./hr-documents.controller.js";
import { hrPreJoinerDocumentsRouter, hrPreJoinersRouter } from "./hr-pre-joiners.controller.js";
import { hrMyPoliciesRouter, hrPersonPoliciesRouter, hrPoliciesRouter, hrPrivacyNoticeRouter } from "./hr-policy-library.controller.js";
import { hrProbationRouter } from "./hr-probation.controller.js";
import { hrPeopleRouter, hrProfileRouter } from "./hr-profile.controller.js";

/** Re-exported: the gate's home is middleware/hr-access.ts. */
export { requireHrAccess } from "../middleware/hr-access.js";

export const hrmsRouter = Router();
// Plan 8 R6: every /api/hr response is no-store, set BEFORE the auth gate, so its 401 and an unknown route's 404 carry it too.
hrmsRouter.use(hrNoStore);
// A picture or video in a page sends no sign-in header: whose session asks is in a cookie.
hrmsRouter.use(mediaSession);
hrmsRouter.use(requireAuth);

hrmsRouter.get("/status", async (req, res) => {
  const status = await getHrmsStatusCached();
  const hrViewer = canViewHrms(req.user);
  // Per caller, never cached: only an hr:view holder asks the table at all.
  const user = req.user!;
  const hasChangeRequests = hrViewer && (await hasVisibleHrChangeRequests({ id: user.id, role: user.role, permissions: user.permissions ?? [], deniedModules: user.deniedModules }));
  const view: HrmsStatusView = {
    entitled: status.entitled,
    enabled: status.enabled,
    documentStorageMb: hrViewer ? status.documentStorageMb : 0,
    hasChangeRequests,
    // For the menu of somebody without an HR role (phase 5 D23). A reader of HR sees the register anyway.
    assetKeeper: !hrViewer && status.enabled.assets && !user.isAgent && (await isHrAssetKeeper({ id: user.id })),
    learner: status.enabled.learning && !user.isAgent && (await isLearner(user.id))
  };
  res.json(view);
});

hrmsRouter.get("/settings", requireHrAccess(permissions.HR_VIEW), async (_req, res) => {
  res.json(await getHrmsSettings());
});

hrmsRouter.put("/settings", requireHrSettings, async (req, res) => {
  res.json(await saveHrmsSettings({ id: req.user!.id, role: req.user!.role, ip: req.ip }, req.body));
});

hrmsRouter.use("/approvals", hrApprovalsRouter);
hrmsRouter.use("/documents", hrDocumentsRouter);
hrmsRouter.use("/policies", hrPoliciesRouter);
hrmsRouter.use("/privacy-notice", hrPrivacyNoticeRouter);
hrmsRouter.use("/checklist-templates", hrChecklistTemplatesRouter);
hrmsRouter.use("/checklists", hrChecklistsRouter);
hrmsRouter.use("/checklist-tasks", hrChecklistTasksRouter);
// The pre-joiner document router BEFORE /pre-joiners, which would otherwise answer it.
hrmsRouter.use("/pre-joiners/:preJoinerId/documents", hrPreJoinerDocumentsRouter);
hrmsRouter.use("/pre-joiners", hrPreJoinersRouter);
// Its own prefix: /probation/people/:userId never reaches /people.
hrmsRouter.use("/probation", hrProbationRouter);
// Phase 6: exits (two routers on one prefix), retention and exports, each under its own prefix, before /people.
hrmsRouter.use("/exits", hrExitWorkRouter);
hrmsRouter.use("/exits", hrExitsRouter);
hrmsRouter.use("/exits", hrExitRequestsRouter);
hrmsRouter.use("/retention", hrRetentionRouter);
hrmsRouter.use("/exports", hrExportRouter);
// Phase 7: payroll (two routers on one prefix), before /people.
hrmsRouter.use("/payroll", hrPayrollRouter);
hrmsRouter.use("/payroll", hrPayrollExportRouter);
// Phase 8: the data access log, before /people.
hrmsRouter.use("/access-report", hrAccessReportRouter);
// Programme phase 1: the organisation and its settings, before /people.
hrmsRouter.use("/org", hrOrganisationRouter);
hrmsRouter.use("/number-series", hrNumberSeriesRouter);
hrmsRouter.use("/approval-chains", hrApprovalChainsRouter);
// Programme phase 2.
hrmsRouter.use("/positions", hrPositionsRouter);
hrmsRouter.use("/headcount-plan", hrHeadcountPlanRouter);
hrmsRouter.use("/requisitions", hrRequisitionsRouter);
hrmsRouter.use("/approval-requests", hrApprovalRequestsRouter);
// Programme phase 3.
hrmsRouter.use("/hiring", hrHiringRouter);
// Programme phase 5.
hrmsRouter.use("/assets", hrAssetsRouter);
hrmsRouter.use("/joining", hrJoiningRouter);
// Programme phase 7.
hrmsRouter.use("/help", hrHelpRouter);
hrmsRouter.use("/private-cases", hrPrivateCasesRouter);
hrmsRouter.use("/expenses", hrExpensesRouter);
hrmsRouter.use("/performance", hrPerformanceRouter);
hrmsRouter.use("/insights", hrInsightsRouter);
hrmsRouter.use("/announcements", hrAnnouncementsRouter);
hrmsRouter.use("/surveys", hrSurveysRouter);
hrmsRouter.use("/training", hrTrainingRouter);
hrmsRouter.use("/benefits", hrBenefitsRouter);
hrmsRouter.use("/learning", hrLearningRouter);
hrmsRouter.use("/salary", hrSalaryRouter);
hrmsRouter.use("/services", hrServicesRouter);
// Programme phase 8.
hrmsRouter.use("/pay", hrPayRouter);
// The person-scoped document, policy and checklist routers BEFORE /profile and /people, which would otherwise answer them.
hrmsRouter.use("/profile/me/documents", hrMyDocumentsRouter);
hrmsRouter.use("/profile/me/policies", hrMyPoliciesRouter);
hrmsRouter.use("/profile/me/checklist-tasks", hrMyChecklistTasksRouter);
hrmsRouter.use("/profile/me/checklists", hrMyChecklistRunsRouter);
hrmsRouter.use("/profile/me/payroll", hrMyPayrollRouter);
hrmsRouter.use("/people/:userId/documents", hrPersonDocumentsRouter);
hrmsRouter.use("/people/:userId/policies", hrPersonPoliciesRouter);
hrmsRouter.use("/people/:userId/checklists", hrPersonChecklistsRouter);
hrmsRouter.use("/profile", hrProfileRouter);
hrmsRouter.use("/people", hrPeopleRouter);

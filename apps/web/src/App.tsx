/**
 * WHAT: the top-level router — every page in the app is lazy-loaded here and wrapped in one of
 * two completely separate shells: `AppLayout` (tenant app, requires a tenant session) or
 * `PlatformAdminLayout` (the `/platform-admin` console, requires a platform-admin session).
 * WHY lazy-loaded: keeps the initial bundle small — a first-time visitor to `/login` doesn't
 * pay for the Kanban board or the Insights charts until they actually navigate there.
 * WHY two separate auth bootstraps: `useAuthStore`/`usePlatformAdminAuthStore` are deliberately
 * distinct Zustand stores with zero shared state — see their own file headers for why (a leaked
 * tenant token must never be usable against `/platform-admin`, and vice versa).
 * WHO renders this: `main.tsx`.
 */
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Suspense, useEffect, useState } from "react";
import { endHomeWidget } from "./lib/home-widget";
import { isStoreApp } from "./lib/pwa/install";
import { lazy, pageKey, routesAre } from "./components/phone/move/lazy-page";
import { PageOutline } from "./components/phone/move/PageOutline";
import { AppLoader } from "./components/ui/app-loader";
import { createBrowserRouter, Navigate, RouterProvider, useLocation, useSearchParams } from "react-router";
import { permissions, type Permission, type PlatformRole } from "@timesheet/shared";
import { AppLayout } from "./layouts/AppLayout";
import { Home } from "./pages/Home";
import { BuddyInvestigationReadRoute, BuddyRoute, BuddySafetyRoute } from "./components/buddy/BuddyShell";
import { authApi } from "./services/api";
import { HR_STATUS_KEY, hrApi } from "./services/hr-api";
import { platformAdminAuthApi } from "./services/platform-admin-api";
import { useAuthStore } from "./store/auth";
import { loginUrlFor, safeReturnTo } from "./utils/return-to";
import { canOpenWorkspaceSettings } from "./utils/settings-tabs";
import { initializeTheme } from "./lib/theme";
import { runInBackground } from "./lib/run-in-background";
import { hrSettingsHref } from "./lib/hr-settings-section";
import { hasSeenPlatformAdminSession, usePlatformAdminAuthStore } from "./store/platform-admin-auth";
import { Toaster } from "./components/ui/toaster";
import { CloseReasonPrompt } from "./components/CloseReasonPrompt";
import { TooltipProvider } from "./components/ui/tooltip";
import { BackendHealthGate } from "./components/BackendHealthGate";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { RouteError } from "./components/RouteError";
import { InstalledApp } from "./components/push/InstalledApp";
import { OpenNotification } from "./components/push/OpenNotification";

const Landing = lazy(() => import("./pages/Landing").then((m) => ({ default: m.Landing })));
const PitchDeck = lazy(() => import("./pages/PitchDeck").then((m) => ({ default: m.PitchDeck })));
const Contact = lazy(() => import("./pages/Contact").then((m) => ({ default: m.Contact })));
const Login = lazy(() => import("./pages/Login").then((m) => ({ default: m.Login })));
const ForgotPassword = lazy(() => import("./pages/ForgotPassword").then((m) => ({ default: m.ForgotPassword })));
const FindWorkspace = lazy(() => import("./pages/FindWorkspace").then((m) => ({ default: m.FindWorkspace })));
const SsoHandoff = lazy(() => import("./pages/SsoHandoff").then((m) => ({ default: m.SsoHandoff })));
const Signup = lazy(() => import("./pages/Signup").then((m) => ({ default: m.Signup })));
const ResetPassword = lazy(() => import("./pages/ResetPassword").then((m) => ({ default: m.ResetPassword })));
const KioskDisplayPage = lazy(() => import("./components/attendance/Kiosk").then((m) => ({ default: m.KioskDisplayPage })));
const KioskPunchPage = lazy(() => import("./components/attendance/Kiosk").then((m) => ({ default: m.KioskPunchPage })));
const SharedAttestation = lazy(() => import("./pages/SharedAttestation").then((m) => ({ default: m.SharedAttestation })));
const MaintenancePage = lazy(() => import("./pages/Maintenance").then((m) => ({ default: m.MaintenancePage })));
const PlanLapsedPage = lazy(() => import("./pages/PlanLapsed").then((m) => ({ default: m.PlanLapsedPage })));
const Timesheet = lazy(() => import("./pages/Timesheet").then((m) => ({ default: m.Timesheet })));
const Tickets = lazy(() => import("./pages/Tickets").then((m) => ({ default: m.Tickets })));
const Profile = lazy(() => import("./pages/Profile").then((m) => ({ default: m.Profile })));
const MyHrProfileRedirect = lazy(() => import("./pages/MyHrProfile").then((m) => ({ default: m.MyHrProfileRedirect })));
const PhoneMePage = lazy(() => import("./pages/PhonePages").then((m) => ({ default: m.PhoneMePage })));
const PhoneAllPages = lazy(() => import("./pages/PhonePages").then((m) => ({ default: m.PhoneAllPages })));
const WhatsNewPage = lazy(() => import("./pages/WhatsNew").then((m) => ({ default: m.WhatsNewPage })));
const History = lazy(() => import("./pages/History").then((m) => ({ default: m.History })));
const TimelinePage = lazy(() => import("./pages/Timeline").then((m) => ({ default: m.TimelinePage })));
const MyWorkPage = lazy(() => import("./pages/MyWork").then((m) => ({ default: m.MyWorkPage })));
const PortfolioPage = lazy(() => import("./pages/Portfolio").then((m) => ({ default: m.PortfolioPage })));
const GoalsPage = lazy(() => import("./pages/Goals").then((m) => ({ default: m.GoalsPage })));
const SprintsPage = lazy(() => import("./pages/Sprints").then((m) => ({ default: m.SprintsPage })));
const ChangesPage = lazy(() => import("./pages/Changes").then((m) => ({ default: m.Changes })));
const ChangeDetailPage = lazy(() => import("./pages/ChangeDetail").then((m) => ({ default: m.ChangeDetailPage })));
const ChangeCalendarPage = lazy(() => import("./pages/ChangeCalendar").then((m) => ({ default: m.ChangeCalendarPage })));
const InboxPage = lazy(() => import("./pages/Inbox").then((m) => ({ default: m.InboxPage })));
const AgentsPage = lazy(() => import("./pages/Agents").then((m) => ({ default: m.AgentsPage })));
const StudioPage = lazy(() => import("./pages/Studio").then((m) => ({ default: m.StudioPage })));
const BlueprintsPage = lazy(() => import("./pages/Blueprints").then((m) => ({ default: m.BlueprintsPage })));
const RequirementsStudioPage = lazy(() => import("./pages/RequirementsStudio").then((m) => ({ default: m.RequirementsStudioPage })));
const RequirementsDocViewPage = lazy(() => import("./pages/RequirementsDocView").then((m) => ({ default: m.RequirementsDocViewPage })));
const WorkloadPage = lazy(() => import("./pages/Workload").then((m) => ({ default: m.WorkloadPage })));
const RequestsPage = lazy(() => import("./pages/Requests").then((m) => ({ default: m.RequestsPage })));
const ProposalsPage = lazy(() => import("./pages/Proposals").then((m) => ({ default: m.ProposalsPage })));
const AskAi = lazy(() => import("./pages/AskAi").then((m) => ({ default: m.AskAi })));
const AiOverviewPage = lazy(() => import("./pages/AiOverview").then((m) => ({ default: m.AiOverviewPage })));
const IntelligenceCenterPage = lazy(() => import("./pages/IntelligenceCenter").then((m) => ({ default: m.IntelligenceCenterPage })));
const DashboardsPage = lazy(() => import("./pages/Dashboards").then((m) => ({ default: m.DashboardsPage })));
const PublicRequestFormPage = lazy(() => import("./pages/PublicRequestForm").then((m) => ({ default: m.PublicRequestFormPage })));
const GuestApprovalPage = lazy(() => import("./pages/GuestApproval").then((m) => ({ default: m.GuestApprovalPage })));
const AuditLog = lazy(() => import("./pages/AuditLog").then((m) => ({ default: m.AuditLog })));
const AIActivityLog = lazy(() => import("./pages/AIActivityLog").then((m) => ({ default: m.AIActivityLog })));
const Insights = lazy(() => import("./pages/Insights").then((m) => ({ default: m.Insights })));
const SecurityInsightsPage = lazy(() => import("./pages/SecurityInsights").then((m) => ({ default: m.SecurityInsightsPage })));
const Team = lazy(() => import("./pages/Team").then((m) => ({ default: m.Team })));
const CelebrationsPage = lazy(() => import("./pages/Celebrations").then((m) => ({ default: m.CelebrationsPage })));
const peoplePages = () => import("./pages/People");
const PeopleDirectoryPage = lazy(() => peoplePages().then((m) => ({ default: m.PeopleDirectoryPage })));
const PeoplePersonPage = lazy(() => import("./pages/PeoplePerson").then((m) => ({ default: m.PeoplePersonPage })));
const PeopleApprovalsPage = lazy(() => peoplePages().then((m) => ({ default: m.PeopleApprovalsPage })));
const PeopleDocumentsPage = lazy(() => peoplePages().then((m) => ({ default: m.PeopleDocumentsPage })));
const PeopleDocumentTypesPage = lazy(() => peoplePages().then((m) => ({ default: m.PeopleDocumentTypesPage })));
const peoplePolicyPages = () => import("./pages/PeoplePolicies");
const PeoplePoliciesPage = lazy(() => peoplePolicyPages().then((m) => ({ default: m.PeoplePoliciesPage })));
const PeoplePolicyPage = lazy(() => peoplePolicyPages().then((m) => ({ default: m.PeoplePolicyPage })));
const peopleChecklistPages = () => import("./pages/PeopleChecklists");
const PeopleChecklistsPage = lazy(() => peopleChecklistPages().then((m) => ({ default: m.PeopleChecklistsPage })));
const PeopleChecklistRunPage = lazy(() => peopleChecklistPages().then((m) => ({ default: m.PeopleChecklistRunPage })));
const peopleOnboardingPages = () => import("./pages/PeopleOnboarding");
const PeopleOnboardingPage = lazy(() => peopleOnboardingPages().then((m) => ({ default: m.PeopleOnboardingPage })));
const PeopleOnboardingPersonPage = lazy(() => peopleOnboardingPages().then((m) => ({ default: m.PeopleOnboardingPersonPage })));
const peopleExitPages = () => import("./pages/PeopleExits");
const PeopleExitsPage = lazy(() => peopleExitPages().then((m) => ({ default: m.PeopleExitsPage })));
const PeopleExitPage = lazy(() => peopleExitPages().then((m) => ({ default: m.PeopleExitPage })));
const PeopleSalaryPage = lazy(() => import("./pages/PeopleSalary").then((m) => ({ default: m.PeopleSalaryPage })));
const PeopleSalarySetupPage = lazy(() => import("./pages/PeopleSalarySetup").then((m) => ({ default: m.PeopleSalarySetupPage })));
const PeopleSalaryRunPage = lazy(() => import("./pages/PeopleSalaryRun").then((m) => ({ default: m.PeopleSalaryRunPage })));
const PeopleTaxDeclarationsPage = lazy(() => import("./pages/PeopleTaxDeclarations").then((m) => ({ default: m.PeopleTaxDeclarationsPage })));
const PeopleTaxDeclarationPage = lazy(() => import("./pages/PeopleTaxDeclaration").then((m) => ({ default: m.PeopleTaxDeclarationPage })));
const PeopleSalaryFilesPage = lazy(() => import("./components/salary/files/FilesPages").then((m) => ({ default: m.PeopleSalaryFilesPage })));
const PeopleSalaryRunFilesPage = lazy(() => import("./components/salary/files/FilesPages").then((m) => ({ default: m.PeopleSalaryRunFilesPage })));
const PeopleSalarySettlementPage = lazy(() => import("./components/salary/leaving/SettlementPage").then((m) => ({ default: m.PeopleSalarySettlementPage })));
const PeopleSalaryBonusPage = lazy(() => import("./components/salary/leaving/BonusPage").then((m) => ({ default: m.PeopleSalaryBonusPage })));
const PeopleSalaryYearPage = lazy(() => import("./components/salary/leaving/YearPage").then((m) => ({ default: m.PeopleSalaryYearPage })));
const PeopleSalaryResultPage = lazy(() => import("./pages/PeopleSalaryResult").then((m) => ({ default: m.PeopleSalaryResultPage })));
const PlatformPayrollRulesPage = lazy(() => import("./pages/platform-admin/PayrollRules").then((m) => ({ default: m.PlatformPayrollRulesPage })));
const peoplePayrollPages = () => import("./pages/PeoplePayroll");
const ExitLettersPage = lazy(() => import("./pages/ExitLetters").then((m) => ({ default: m.ExitLettersPage })));
const ExitHandoverPage = lazy(() => import("./pages/ExitHandover").then((m) => ({ default: m.ExitHandoverPage })));
const exitWorkPages = () => import("./pages/ExitWork");
const ExitWorkListPage = lazy(() => exitWorkPages().then((m) => ({ default: m.ExitWorkListPage })));
const ExitWorkPage = lazy(() => exitWorkPages().then((m) => ({ default: m.ExitWorkPage })));
const PeoplePayPage = lazy(() => import("./pages/PeoplePay").then((m) => ({ default: m.PeoplePayPage })));
const TeamPayPage = lazy(() => import("./pages/PeoplePay").then((m) => ({ default: m.TeamPayPage })));
const payPersonPages = () => import("./pages/PeoplePayPerson");
const PeoplePayPersonPage = lazy(() => payPersonPages().then((m) => ({ default: m.PeoplePayPersonPage })));
const PeoplePayChangePage = lazy(() => payPersonPages().then((m) => ({ default: m.PeoplePayChangePage })));
const payReviewNewPages = () => import("./pages/PeoplePayReviewNew");
const PeoplePayReviewNewPage = lazy(() => payReviewNewPages().then((m) => ({ default: m.PeoplePayReviewNewPage })));
const PeoplePayLoadPage = lazy(() => payReviewNewPages().then((m) => ({ default: m.PeoplePayLoadPage })));
const PeoplePayReviewPage = lazy(() => import("./pages/PeoplePayReview").then((m) => ({ default: m.PeoplePayReviewPage })));
const MyTaxPage = lazy(() => import("./pages/MyTax").then((m) => ({ default: m.MyTaxPage })));
const MySalaryPage = lazy(() => import("./pages/MySalary").then((m) => ({ default: m.MySalaryPage })));
const MySalaryMonthPage = lazy(() => import("./pages/MySalary").then((m) => ({ default: m.MySalaryMonthPage })));
const MyPayPage = lazy(() => import("./pages/MyPay").then((m) => ({ default: m.MyPayPage })));
const PeoplePayrollPage = lazy(() => peoplePayrollPages().then((m) => ({ default: m.PeoplePayrollPage })));
const PeoplePayrollMonthPage = lazy(() => peoplePayrollPages().then((m) => ({ default: m.PeoplePayrollMonthPage })));
const PeopleAccessLogPage = lazy(() => import("./pages/PeopleAccessLog").then((m) => ({ default: m.PeopleAccessLogPage })));
const PeopleRetentionPage = lazy(() => import("./pages/PeopleRetention").then((m) => ({ default: m.PeopleRetentionPage })));
const PeopleTemplatesPage = lazy(() => peoplePages().then((m) => ({ default: m.PeopleTemplatesPage })));
const PeopleProbationPage = lazy(() => peoplePages().then((m) => ({ default: m.PeopleProbationPage })));
const PeopleOrganisationPage = lazy(() => import("./pages/PeopleOrganisation").then((m) => ({ default: m.PeopleOrganisationPage })));
const PeopleHeadcountPlanPage = lazy(() => import("./pages/PeopleHeadcountPlan").then((m) => ({ default: m.PeopleHeadcountPlanPage })));
const PeopleOrgChartPage = lazy(() => import("./pages/PeopleOrgChart").then((m) => ({ default: m.PeopleOrgChartPage })));
const HiringRequisitionsPage = lazy(() => import("./pages/HiringRequisitions").then((m) => ({ default: m.HiringRequisitionsPage })));
const HiringRequisitionFormPage = lazy(() => import("./pages/HiringRequisitionForm").then((m) => ({ default: m.HiringRequisitionFormPage })));
const HiringRequisitionDetailPage = lazy(() => import("./pages/HiringRequisitionDetail").then((m) => ({ default: m.HiringRequisitionDetailPage })));
const HiringDashboardPage = lazy(() => import("./pages/HiringDashboard").then((m) => ({ default: m.HiringDashboardPage })));
const HiringJobsPage = lazy(() => import("./pages/HiringJobs").then((m) => ({ default: m.HiringJobsPage })));
const HiringJobFormPage = lazy(() => import("./pages/HiringJobForm").then((m) => ({ default: m.HiringJobFormPage })));
const HiringJobPage = lazy(() => import("./pages/HiringJob").then((m) => ({ default: m.HiringJobPage })));
const HiringResumeUploadPage = lazy(() => import("./pages/HiringResumeUpload").then((m) => ({ default: m.HiringResumeUploadPage })));
const HiringCandidatesPage = lazy(() => import("./pages/HiringCandidates").then((m) => ({ default: m.HiringCandidatesPage })));
const HiringCandidatePage = lazy(() => import("./pages/HiringCandidate").then((m) => ({ default: m.HiringCandidatePage })));
const HrHelpPage = lazy(() => import("./pages/HrHelp").then((m) => ({ default: m.HrHelpPage })));
const HrCasePage = lazy(() => import("./pages/HrCase").then((m) => ({ default: m.HrCasePage })));
const PeopleCasesPage = lazy(() => import("./pages/PeopleCases").then((m) => ({ default: m.PeopleCasesPage })));
const hrPrivatePages = () => import("./pages/HrPrivate");
const HrPrivateHomePage = lazy(() => hrPrivatePages().then((m) => ({ default: m.HrPrivateHomePage })));
const HrPrivateNewPage = lazy(() => hrPrivatePages().then((m) => ({ default: m.HrPrivateNewPage })));
const HrPrivateReportPage = lazy(() => import("./pages/HrPrivateReport").then((m) => ({ default: m.HrPrivateReportPage })));
const expensePages = () => import("./pages/Expenses");
const ExpensesPage = lazy(() => expensePages().then((m) => ({ default: m.ExpensesPage })));
const ExpensesPayPage = lazy(() => expensePages().then((m) => ({ default: m.ExpensesPayPage })));
const ExpenseClaimPage = lazy(() => import("./pages/ExpenseClaim").then((m) => ({ default: m.ExpenseClaimPage })));
const HiringReferralsPage = lazy(() => import("./pages/HiringReferrals").then((m) => ({ default: m.HiringReferralsPage })));
const PerfMyGoalsPage = lazy(() => import("./pages/PerfMyGoals").then((m) => ({ default: m.PerfMyGoalsPage })));
const PerfMyReviewsPage = lazy(() => import("./pages/PerfMyReviews").then((m) => ({ default: m.PerfMyReviewsPage })));
const PerfTeamReviewsPage = lazy(() => import("./pages/PerfTeamReviews").then((m) => ({ default: m.PerfTeamReviewsPage })));
const PerfEntryPage = lazy(() => import("./pages/PerfEntry").then((m) => ({ default: m.PerfEntryPage })));
const PerfFeedbackPage = lazy(() => import("./pages/PerfFeedback").then((m) => ({ default: m.PerfFeedbackPage })));
const PerfCyclesPage = lazy(() => import("./pages/PerfCycles").then((m) => ({ default: m.PerfCyclesPage })));
const PerfCycleNewPage = lazy(() => import("./pages/PerfCycle").then((m) => ({ default: m.PerfCycleNewPage })));
const PerfCyclePage = lazy(() => import("./pages/PerfCycle").then((m) => ({ default: m.PerfCyclePage })));
const PerfPlansPage = lazy(() => import("./pages/PerfPlans").then((m) => ({ default: m.PerfPlansPage })));
const PerfPlanPage = lazy(() => import("./pages/PerfPlans").then((m) => ({ default: m.PerfPlanPage })));
const HiringInterviewsPage = lazy(() => import("./pages/HiringInterviews").then((m) => ({ default: m.HiringInterviewsPage })));
const MyInterviewsPage = lazy(() => import("./pages/MyInterviews").then((m) => ({ default: m.MyInterviewsPage })));
const InterviewKitPage = lazy(() => import("./pages/InterviewKit").then((m) => ({ default: m.InterviewKitPage })));
const HiringOffersPage = lazy(() => import("./pages/HiringOffers").then((m) => ({ default: m.HiringOffersPage })));
const HiringOfferPage = lazy(() => import("./pages/HiringOffer").then((m) => ({ default: m.HiringOfferPage })));
const HiringOfferFormPage = lazy(() => import("./pages/HiringOfferForm").then((m) => ({ default: m.HiringOfferFormPage })));
const JoiningLinkPage = lazy(() => import("./pages/JoiningLink").then((m) => ({ default: m.JoiningLinkPage })));
const AnnouncementsPage = lazy(() => import("./pages/Announcements").then((m) => ({ default: m.AnnouncementsPage })));
const PeopleAnnouncementsPage = lazy(() => import("./pages/PeopleAnnouncements").then((m) => ({ default: m.PeopleAnnouncementsPage })));
const SurveysPage = lazy(() => import("./pages/Surveys").then((m) => ({ default: m.SurveysPage })));
const PeopleSurveysPage = lazy(() => import("./pages/PeopleSurveys").then((m) => ({ default: m.PeopleSurveysPage })));
const MyTrainingPage = lazy(() => import("./pages/MyTraining").then((m) => ({ default: m.MyTrainingPage })));
const TeamTrainingPage = lazy(() => import("./pages/TeamTraining").then((m) => ({ default: m.TeamTrainingPage })));
const PeopleTrainingPage = lazy(() => import("./pages/PeopleTraining").then((m) => ({ default: m.PeopleTrainingPage })));
const MyLearningPage = lazy(() => import("./pages/MyLearning").then((m) => ({ default: m.MyLearningPage })));
const LearningCoursePage = lazy(() => import("./pages/LearningCourse").then((m) => ({ default: m.LearningCoursePage })));
const PeopleLearningPage = lazy(() => import("./pages/PeopleLearning").then((m) => ({ default: m.PeopleLearningPage })));
const PeopleLearningCoursePage = lazy(() => import("./pages/PeopleLearningCourse").then((m) => ({ default: m.PeopleLearningCoursePage })));
const MyBenefitsPage = lazy(() => import("./pages/MyBenefits").then((m) => ({ default: m.MyBenefitsPage })));
const PeopleBenefitsPage = lazy(() => import("./pages/PeopleBenefits").then((m) => ({ default: m.PeopleBenefitsPage })));
const MyAssetsPage = lazy(() => import("./pages/MyAssets").then((m) => ({ default: m.MyAssetsPage })));
const MyJoinersPage = lazy(() => import("./pages/MyJoiners").then((m) => ({ default: m.MyJoinersPage })));
const PeopleDashboardPage = lazy(() => import("./pages/PeopleDashboard").then((m) => ({ default: m.PeopleDashboardPage })));
const peopleReportPages = () => import("./pages/PeopleReports");
const PeopleReportsPage = lazy(() => peopleReportPages().then((m) => ({ default: m.PeopleReportsPage })));
const PeopleReportPage = lazy(() => peopleReportPages().then((m) => ({ default: m.PeopleReportPage })));
const peopleAssetPages = () => import("./pages/PeopleAssets");
const PeopleAssetsPage = lazy(() => peopleAssetPages().then((m) => ({ default: m.PeopleAssetsPage })));
const PeopleAssetPage = lazy(() => peopleAssetPages().then((m) => ({ default: m.PeopleAssetPage })));
const OfferLinkPage = lazy(() => import("./pages/OfferLink").then((m) => ({ default: m.OfferLinkPage })));
const CareersPage = lazy(() => import("./pages/Careers").then((m) => ({ default: m.CareersPage })));
const CareersJobPage = lazy(() => import("./pages/Careers").then((m) => ({ default: m.CareersJobPage })));
const WorkflowApprovalsPage = lazy(() => import("./pages/WorkflowApprovals").then((m) => ({ default: m.WorkflowApprovalsPage })));
const MyApprovalsPage = lazy(() => import("./pages/MyApprovals").then((m) => ({ default: m.MyApprovalsPage })));
const AttendancePage = lazy(() => import("./pages/Attendance").then((m) => ({ default: m.AttendancePage })));
const WorkspaceSettingsPage = lazy(() =>
  import("./pages/WorkspaceSettings").then((m) => ({ default: m.WorkspaceSettingsPage }))
);
const PracticeUpdatePage = lazy(() =>
  import("./pages/PracticeUpdate").then((m) => ({ default: m.PracticeUpdatePage }))
);
const HelpPage = lazy(() => import("./pages/Help").then((m) => ({ default: m.HelpPage })));
const EmailTemplatesPage = lazy(() =>
  import("./pages/EmailTemplates").then((m) => ({ default: m.EmailTemplatesPage }))
);
const adminPages = () => import("./pages/AdminPages");
const ApprovalsPage = lazy(() => adminPages().then((m) => ({ default: m.ApprovalsPage })));
const ProjectsPage = lazy(() => adminPages().then((m) => ({ default: m.ProjectsPage })));
const ReportsPage = lazy(() => adminPages().then((m) => ({ default: m.ReportsPage })));
const UsersPage = lazy(() => adminPages().then((m) => ({ default: m.UsersPage })));

// Lazy like the console pages under it: only platform operators ever render it, and eager it put
// ~60 KB of console code (layout, palette, console UI kit) into every tenant user's first download.
const PlatformAdminLayout = lazy(() => import("./layouts/PlatformAdminLayout").then((m) => ({ default: m.PlatformAdminLayout })));
const PlatformAdminLogin = lazy(() => import("./pages/platform-admin/PlatformAdminLogin").then((m) => ({ default: m.PlatformAdminLogin })));
const PlatformAdminOrganizations = lazy(() => import("./pages/platform-admin/Organizations").then((m) => ({ default: m.PlatformAdminOrganizations })));
const PlatformAdminPlanTiers = lazy(() => import("./pages/platform-admin/PlanTiers").then((m) => ({ default: m.PlatformAdminPlanTiers })));
const PlatformAdminAnalytics = lazy(() => import("./pages/platform-admin/PlatformAnalytics").then((m) => ({ default: m.PlatformAdminAnalytics })));
const PlatformAdminRevenue = lazy(() => import("./pages/platform-admin/Revenue").then((m) => ({ default: m.PlatformAdminRevenue })));
const PlatformAdminOrgProfile = lazy(() => import("./pages/platform-admin/OrgProfile").then((m) => ({ default: m.PlatformAdminOrgProfile })));
const PlatformAdminOverview = lazy(() => import("./pages/platform-admin/Overview").then((m) => ({ default: m.PlatformAdminOverview })));
const PlatformAdminRetention = lazy(() => import("./pages/platform-admin/Retention").then((m) => ({ default: m.PlatformAdminRetention })));
const PlatformAdminEmails = lazy(() => import("./pages/platform-admin/Emails").then((m) => ({ default: m.PlatformAdminEmails })));
const PlatformAdminFeedback = lazy(() => import("./pages/platform-admin/Feedback").then((m) => ({ default: m.PlatformAdminFeedback })));
const PlatformAdminSignups = lazy(() => import("./pages/platform-admin/Signups").then((m) => ({ default: m.PlatformAdminSignups })));
const PlatformAdminCompanyDomains = lazy(() => import("./pages/platform-admin/CompanyDomains").then((m) => ({ default: m.PlatformAdminCompanyDomains })));
const PlatformAdminSalesLeads = lazy(() => import("./pages/platform-admin/SalesLeads").then((m) => ({ default: m.PlatformAdminSalesLeads })));
const PlatformAdminSettings = lazy(() => import("./pages/platform-admin/Settings").then((m) => ({ default: m.PlatformAdminSettings })));
const PlatformAdminAccess = lazy(() => import("./pages/platform-admin/Access").then((m) => ({ default: m.PlatformAdminAccess })));
const PlatformAdminApprovals = lazy(() => import("./pages/platform-admin/Approvals").then((m) => ({ default: m.PlatformAdminApprovals })));
const PlatformAdminBackups = lazy(() => import("./pages/platform-admin/Backups").then((m) => ({ default: m.PlatformAdminBackups })));
const PlatformAdminMaintenance = lazy(() => import("./pages/platform-admin/Maintenance").then((m) => ({ default: m.PlatformAdminMaintenance })));
const PlatformAdminMonitoring = lazy(() => import("./pages/platform-admin/Monitoring").then((m) => ({ default: m.PlatformAdminMonitoring })));
const PlatformAdminAlerts = lazy(() => import("./pages/platform-admin/Alerts").then((m) => ({ default: m.PlatformAdminAlerts })));
const TrialFeedbackPage = lazy(() => import("./pages/TrialFeedback").then((m) => ({ default: m.TrialFeedbackPage })));
const ReactivatePage = lazy(() => import("./pages/Reactivate").then((m) => ({ default: m.ReactivatePage })));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      staleTime: 30_000,
      retry: 1
    }
  }
});

/** Pages that sell the product. The phone apps are for people who have a workspace already, and the stores do not allow buying outside their own payment. */
const OutsideTheApp = ({ children }: { children: ReactNode }) => (isStoreApp() ? <Navigate to="/login" replace /> : children);

const router = createBrowserRouter([
  // Pathless parent: its errorElement catches every route error (incl. a page chunk that failed to
  // load) so users never see React Router's raw developer screen. See components/RouteError.tsx.
  { errorElement: <RouteError />, children: [
  { path: "/", element: <OutsideTheApp><PageShell><Landing /></PageShell></OutsideTheApp> },
  // The pitch — a public, standalone explanation of the product for prospects and reviewers.
  // Separate from `/` on purpose: the landing page sells the features, this one sells the thesis.
  { path: "/pitch", element: <OutsideTheApp><PageShell><PitchDeck /></PageShell></OutsideTheApp> },
  // Talk to sales. NO auth guard and deliberately not wrapped in `RedirectIfAuthenticated`: a
  // signed-in customer asking about an Enterprise upgrade is one of the enquiries this page most
  // wants, and bouncing them to /app would be the product refusing to be sold.
  { path: "/contact", element: <OutsideTheApp><PageShell><Contact /></PageShell></OutsideTheApp> },
  { path: "/login", element: <PageShell><RedirectIfAuthenticated><Login /></RedirectIfAuthenticated></PageShell> },
  { path: "/forgot-password", element: <PageShell><RedirectIfAuthenticated><ForgotPassword /></RedirectIfAuthenticated></PageShell> },
  // Public and unauthenticated, like the two beside it — a person who cannot remember their
  // workspace address has, by definition, no session anywhere to prove anything with.
  { path: "/find-workspace", element: <PageShell><RedirectIfAuthenticated><FindWorkspace /></RedirectIfAuthenticated></PageShell> },
  /* The landing half of an SSO sign-in on a multi-workspace deployment — the callback host parks
     the session behind a one-time code and sends the browser here, on the WORKSPACE's own hostname,
     so the refresh cookie is written for the origin that will use it. Deliberately NOT wrapped in
     RedirectIfAuthenticated: arriving here with a stale session from another tab must still redeem
     the code, or the person is bounced into whichever workspace they were last in. */
  { path: "/sso/handoff", element: <PageShell><SsoHandoff /></PageShell> },
  { path: "/signup", element: <OutsideTheApp><PageShell><RedirectIfAuthenticated><Signup /></RedirectIfAuthenticated></PageShell></OutsideTheApp> },
  { path: "/reset-password", element: <PageShell><ResetPassword /></PageShell> },
  // Public, no-session attestation viewer. Deliberately OUTSIDE /app: the reader is a client
  // with no account, so it must never hit AppLayout (which assumes an authenticated user) or
  // redirect to /login. See pages/SharedAttestation.tsx.
  { path: "/shared/attestation/:token", element: <PageShell><SharedAttestation /></PageShell> },
  // 7.0.0 kiosk screen: PUBLIC, authenticated by its own device token (components/attendance/Kiosk.tsx).
  { path: "/kiosk", element: <PageShell><KioskDisplayPage /></PageShell> },
  // More unauthenticated surfaces, same rule as the attestation viewer above: the people who
  // open these have no account, so they must never touch AppLayout or redirect to /login.
  { path: "/careers", element: <PageShell><CareersPage /></PageShell> },
  { path: "/careers/:slug", element: <PageShell><CareersJobPage /></PageShell> },
  // The candidate's private offer link: the token is after the "#".
  { path: "/offer", element: <PageShell><OfferLinkPage /></PageShell> },
  // The joiner's private page: the token is after the "#".
  { path: "/joining", element: <PageShell><JoiningLinkPage /></PageShell> },
  { path: "/request/:token", element: <PageShell><PublicRequestFormPage /></PageShell> },
  { path: "/shared/approval/:token", element: <PageShell><GuestApprovalPage /></PageShell> },
  // Public lockout screen for maintenance mode. Same outside-/app rule as the attestation
  // viewer: the people sent here have revoked sessions, so it must never assume auth.
  { path: "/maintenance", element: <PageShell><MaintenancePage /></PageShell> },
  // Outside the app shell, like /maintenance beside it: the shell's own queries are exactly
  // what the server is refusing, so rendering this inside it would fill the page with the
  // errors it exists to explain.
  { path: "/plan-lapsed", element: <PageShell><PlanLapsedPage /></PageShell> },
  {
    path: "/app",
    element: <AppLayout />,
    children: [
      { index: true, element: <PageShell><Home /></PageShell> },
      { path: "timesheet", element: <PageShell><Timesheet /></PageShell> },
      { path: "tickets", element: <RequirePermission permission={permissions.TICKETS_VIEW}><PageShell><Tickets /></PageShell></RequirePermission> },
      { path: "history", element: <PageShell><History /></PageShell> },
      // Planning layer (V6). The timeline and portfolio need TICKETS_VIEW to read (editing needs
      // plan:write, checked inside the pages) and each renders its own "planning is off" state
      // rather than 404ing — a nav item that vanishes and a page that explains why are different
      // experiences, and the second is the one that sells the feature.
      { path: "timeline", element: <RequirePermission permission={permissions.TICKETS_VIEW}><PageShell><TimelinePage /></PageShell></RequirePermission> },
      { path: "portfolio", element: <RequirePermission permission={permissions.REPORTS_VIEW}><PageShell><PortfolioPage /></PageShell></RequirePermission> },
      // Goals (V8 phase 1) carry NO permission gate: reading the objectives the workspace is
      // measured against needs no right — a goal nobody can see aligns nobody. goals:manage is
      // checked inside the page for the write affordances, and the page renders its own
      // "goals are off" state for the same reason the planning pages do.
      { path: "goals", element: <PageShell><GoalsPage /></PageShell> },
      // Sprints (V12): reading needs tickets:view like the Tickets page; the page renders its own
      // "sprints are off" state, so the nav gate and the route agree.
      { path: "sprints", element: <RequirePermission permission={permissions.TICKETS_VIEW}><PageShell><SprintsPage /></PageShell></RequirePermission> },
      // No RequirePermission: READING changes needs no key — a change about to take a service down
      // is not a secret from the people who depend on it. The page renders its own "off" or
      // "not in your plan" state, the same way the planning pages do, so somebody who lands here
      // from a link is told which half is missing rather than bounced.
      { path: "changes", element: <PageShell><ChangesPage /></PageShell> },
      { path: "changes/calendar", element: <PageShell><ChangeCalendarPage /></PageShell> },
      { path: "changes/:id", element: <PageShell><ChangeDetailPage /></PageShell> },
      // The inbox is personal: no permission, no entitlement, no feature flag. Everyone has
      // notifications, so everyone has an inbox — the same reasoning as "my-work" above.
      { path: "open/:id", element: <OpenNotification /> },
      { path: "inbox", element: <PageShell><InboxPage /></PageShell> },
      // Reading the roster needs tickets:view — anybody working alongside a teammate may ask what
      // it is and what it has been doing. Creating one is SUPER_ADMIN, checked in the page and
      // enforced by the API; the page renders its own "not in this plan" state on a 403.
      { path: "agents", element: <RequirePermission permission={permissions.TICKETS_VIEW}><PageShell><AgentsPage /></PageShell></RequirePermission> },
      // Same gate as the roster: reading is tickets:view, because what automation touches your work is
      // your business; every write is SUPER_ADMIN, checked by the API and reflected in the page.
      { path: "studio", element: <RequirePermission permission={permissions.TICKETS_VIEW}><PageShell><StudioPage /></PageShell></RequirePermission> },
      // The map of the other four AI surfaces. SUPER_ADMIN, unlike the surfaces it links to: it is the
      // orientation screen for the person who configures all of them, and it reports spend.
      { path: "ai", element: <RequireRole role="SUPER_ADMIN"><PageShell><AiOverviewPage /></PageShell></RequireRole> },
      // Readable with tickets:view (the API lists blueprints at that level); using one needs
      // plan:write, checked inside the page so a viewer sees the shapes without dead buttons.
      { path: "blueprints", element: <RequirePermission permission={permissions.TICKETS_VIEW}><PageShell><BlueprintsPage /></PageShell></RequirePermission> },
      // Same read/write split as Blueprints above: listing and reading a document needs
      // tickets:view, every write (interview turns, generate, materialize) needs plan:write,
      // checked inside the page.
      { path: "requirements", element: <RequirePermission permission={permissions.TICKETS_VIEW}><PageShell><RequirementsStudioPage /></PageShell></RequirePermission> },
      { path: "requirements/:id", element: <RequirePermission permission={permissions.TICKETS_VIEW}><PageShell><RequirementsDocViewPage /></PageShell></RequirePermission> },
      // Shows every person's capacity and hours, so it needs the resource right rather than a
      // reporting one — this is people data, not project data.
      { path: "workload", element: <RequirePermission permission={permissions.RESOURCES_MANAGE}><PageShell><WorkloadPage /></PageShell></RequirePermission> },
      // Readable by anyone who can see tickets — the inbox is triage, not configuration. Building
      // and publishing forms needs forms:configure, checked inside the page.
      { path: "requests", element: <RequirePermission permission={permissions.TICKETS_VIEW}><PageShell><RequestsPage /></PageShell></RequirePermission> },
      // Readable by anyone who can see tickets; applying a suggestion needs plan:write, which
      // the page checks itself — seeing what the assistant proposed is not a privilege.
      { path: "ask-ai", element: <RequirePermission permission={permissions.TICKETS_VIEW}><PageShell><AskAi /></PageShell></RequirePermission> },
      { path: "intelligence", element: <PageShell><IntelligenceCenterPage /></PageShell> },
      { path: "proposals", element: <RequirePermission permission={permissions.TICKETS_VIEW}><PageShell><ProposalsPage /></PageShell></RequirePermission> },
      // No permission gate: a dashboard shows only what its viewer can already see, so building
      // one is not a privilege. Publishing to the workspace needs dashboards:share.
      { path: "dashboards", element: <PageShell><DashboardsPage /></PageShell> },
      // No permission gate: this is the caller's own assigned work, and gating a personal queue
      // would leave most users with an empty nav entry.
      { path: "my-work", element: <PageShell><MyWorkPage /></PageShell> },
      // Buddy Chat: BuddyRoute asks GET /buddy/status first, and loads the page only when there is something to show.
      { path: "chat", element: <PageShell><BuddyRoute page="chat" /></PageShell> },
      { path: "chat/buddies", element: <PageShell><BuddyRoute page="buddies" /></PageShell> },
      // Reported messages. No status check: it must open while Buddy Chat is off; the server says who may review.
      { path: "chat/safety", element: <PageShell><BuddySafetyRoute /></PageShell> },
      // Reading for an approved investigation; the server says who may.
      { path: "chat/safety/investigations/:id", element: <PageShell><BuddyInvestigationReadRoute /></PageShell> },
      { path: "chat/private", element: <PageShell><BuddyRoute page="private" /></PageShell> },
      { path: "chat/private/:chatId", element: <PageShell><BuddyRoute page="private" /></PageShell> },
      { path: "chat/:chatId", element: <PageShell><BuddyRoute page="chat" /></PageShell> },
      { path: "profile", element: <PageShell><Profile /></PageShell> },
      // The phone design's own two; on a computer both lead home.
      { path: "me", element: <PageShell><PhoneMePage /></PageShell> },
      { path: "pages", element: <PageShell><PhoneAllPages /></PageShell> },
      // No permission gate (S8): every signed-in person has an HR record. Reads stay open when People (HR) is off.
      { path: "profile/hr", element: <PageShell><MyHrProfileRedirect /></PageShell> },
      // Version details + release notes. No permission gate: notes describe features people use,
      // and the page itself hides the admin-only update card from non-admins.
      { path: "whats-new", element: <PageShell><WhatsNewPage /></PageShell> },
      // Open to everyone: the page shows the org chart to all, and reveals the approval queue, SLA
      // metrics and direct-reports roll-up only to an approver (see pages/Team.tsx). One page
      // rather than a second, employee-facing copy of the same chart.
      { path: "team", element: <PageShell><Team /></PageShell> },
      // V28. Open to everyone; the page explains itself while the setting is off, and the API scopes every person.
      { path: "celebrations", element: <PageShell><CelebrationsPage /></PageShell> },
      // V17 A5. Open to everyone: "My attendance" is your own days; the Team tab inside is shown to
      // managing roles and the API scopes every row (direct reports, or everyone for an admin).
      { path: "attendance", element: <PageShell><AttendancePage /></PageShell> },
      { path: "attendance/kiosk-punch", element: <PageShell><KioskPunchPage /></PageShell> },
      { path: "attendance/team", element: <PageShell><AttendancePage /></PageShell> },
      { path: "attendance/org", element: <PageShell><AttendancePage /></PageShell> },
      // V17 UI v2: leave. One page, three sub-routes; the page itself explains when leave is off.
      { path: "attendance/leave", element: <PageShell><AttendancePage /></PageShell> },
      { path: "attendance/leave/requests", element: <PageShell><AttendancePage /></PageShell> },
      { path: "attendance/leave/holidays", element: <PageShell><AttendancePage /></PageShell> },
      { path: "attendance/leave/wfh", element: <PageShell><AttendancePage /></PageShell> },
      // People (HR). The API enforces every route; these gates only keep the wrong person off a blank page.
      { path: "people", element: <RequirePermission permission={permissions.HR_VIEW}><RequireHrms><PageShell><PeopleDirectoryPage /></PageShell></RequireHrms></RequirePermission> },
      // Not behind RequireHrms (D9): after a downgrade or with core switched off, the inbox still lists,
      // reveals, rejects and cancels, so open requests stay readable and closable. The API agrees.
      // Not behind RequireHrms either: a link from the inbox must still work after a switch-off. The API gates by hr:view.
      // Documents data stays readable when the module is off (no RequireHrms); the pages show a read-only banner. Types: hr:view reads, hr:config edits (inside).
      { path: "people/documents", element: <RequirePermission permission={permissions.HR_VIEW}><PageShell><PeopleDocumentsPage /></PageShell></RequirePermission> },
      { path: "people/document-types", element: <RequirePermission permission={permissions.HR_VIEW}><PageShell><PeopleDocumentTypesPage /></PageShell></RequirePermission> },
      // Reads stay available when core is off (D8), so no RequireHrms; the pages hide write controls. Declared before people/:userId.
      { path: "people/policies", element: <RequirePermission permission={permissions.HR_VIEW} anyOf={[permissions.HR_VIEW, permissions.HR_CONFIG]}><PageShell><PeoplePoliciesPage /></PageShell></RequirePermission> },
      { path: "people/policies/:policyId", element: <RequirePermission permission={permissions.HR_VIEW} anyOf={[permissions.HR_VIEW, permissions.HR_CONFIG]}><PageShell><PeoplePolicyPage /></PageShell></RequirePermission> },
      // Reads stay available with onboarding off (D12, D18), so no RequireHrms. Declared before people/:userId.
      { path: "people/onboarding", element: <RequirePermission permission={permissions.HR_VIEW}><PageShell><PeopleOnboardingPage /></PageShell></RequirePermission> },
      { path: "people/onboarding/:preJoinerId", element: <RequirePermission permission={permissions.HR_VIEW}><PageShell><PeopleOnboardingPersonPage /></PageShell></RequirePermission> },
      { path: "people/checklists", element: <RequirePermission permission={permissions.HR_VIEW}><PageShell><PeopleChecklistsPage /></PageShell></RequirePermission> },
      { path: "people/checklists/:runId", element: <RequirePermission permission={permissions.HR_VIEW}><PageShell><PeopleChecklistRunPage /></PageShell></RequirePermission> },
      // Reads stay available with offboarding off, so no RequireHrms. Declared before people/:userId.
      { path: "people/exits", element: <RequirePermission permission={permissions.HR_VIEW}><PageShell><PeopleExitsPage /></PageShell></RequirePermission> },
      { path: "people/exits/:exitId", element: <RequirePermission permission={permissions.HR_VIEW}><PageShell><PeopleExitPage /></PageShell></RequirePermission> },
      // The month page also opens for an hr:approve holder (a lock or re-open waiting on them); the server decides what it shows. Reads stay available with payroll off, so no RequireHrms; the pages hide write controls. Declared before people/:userId.
      { path: "people/payroll", element: <RequirePermission permission={permissions.HR_PAYROLL}><PageShell><PeoplePayrollPage /></PageShell></RequirePermission> },
      { path: "people/payroll/:month", element: <RequirePermission permission={permissions.HR_PAYROLL} anyOf={[permissions.HR_PAYROLL, permissions.HR_APPROVE]}><PageShell><PeoplePayrollMonthPage /></PageShell></RequirePermission> },
      { path: "people/retention", element: <RequirePermission permission={permissions.HR_CONFIG}><PageShell><PeopleRetentionPage /></PageShell></RequirePermission> },
      // Needs hr:config AND hr:view (the API requires both). Reads stay available with core off, so no RequireHrms. Declared before people/:userId.
      { path: "people/access-log", element: <RequirePermission permission={permissions.HR_CONFIG}><RequirePermission permission={permissions.HR_VIEW}><PageShell><PeopleAccessLogPage /></PageShell></RequirePermission></RequirePermission> },
      // Organisation (hr:view). Reads stay open with the module off, so not behind RequireHrms. Before :userId.
      { path: "people/organisation", element: <RequirePermission permission={permissions.HR_VIEW}><PageShell><PeopleOrganisationPage /></PageShell></RequirePermission> },
      { path: "people/organisation/headcount-plan", element: <RequirePermission permission={permissions.HR_VIEW}><PageShell><PeopleHeadcountPlanPage /></PageShell></RequirePermission> },
      { path: "people/organisation/chart", element: <RequirePermission permission={permissions.HR_VIEW}><PageShell><PeopleOrgChartPage /></PageShell></RequirePermission> },
      // Hiring (phase 2) needs no hr:* key: the server decides who sees what.
      { path: "hiring", element: <PageShell><HiringDashboardPage /></PageShell> },
      { path: "hiring/jobs", element: <PageShell><HiringJobsPage /></PageShell> },
      { path: "hiring/jobs/new", element: <PageShell><HiringJobFormPage /></PageShell> },
      { path: "hiring/jobs/:id", element: <PageShell><HiringJobPage /></PageShell> },
      { path: "hiring/jobs/:id/edit", element: <PageShell><HiringJobFormPage /></PageShell> },
      { path: "hiring/candidates", element: <PageShell><HiringCandidatesPage /></PageShell> },
      { path: "hiring/candidates/upload/:batchId", element: <PageShell><HiringResumeUploadPage /></PageShell> },
      { path: "hiring/candidates/:applicationId", element: <PageShell><HiringCandidatePage /></PageShell> },
      { path: "referrals", element: <PageShell><HiringReferralsPage /></PageShell> },
      // Performance (phase 6). Pages about one person need no hr:* key: the server decides. Declared before people/:userId.
      { path: "my-goals", element: <PageShell><PerfMyGoalsPage /></PageShell> },
      { path: "my-reviews", element: <PageShell><PerfMyReviewsPage /></PageShell> },
      { path: "team/reviews", element: <PageShell><PerfTeamReviewsPage /></PageShell> },
      { path: "reviews/:entryId", element: <PageShell><PerfEntryPage /></PageShell> },
      { path: "feedback/:requestId", element: <PageShell><PerfFeedbackPage /></PageShell> },
      { path: "people/performance", element: <RequirePermission permission={permissions.HR_VIEW}><PageShell><PerfCyclesPage /></PageShell></RequirePermission> },
      { path: "people/performance/new", element: <RequirePermission permission={permissions.HR_CONFIG}><PageShell><PerfCycleNewPage /></PageShell></RequirePermission> },
      { path: "people/performance/plans", element: <PageShell><PerfPlansPage /></PageShell> },
      { path: "people/performance/plans/:planId", element: <PageShell><PerfPlanPage /></PageShell> },
      { path: "people/performance/:cycleId", element: <RequirePermission permission={permissions.HR_VIEW}><PageShell><PerfCyclePage /></PageShell></RequirePermission> },
      // Interviews and offers (phase 4). Interviewers need no HR key; the server decides.
      { path: "hiring/interviews", element: <PageShell><HiringInterviewsPage /></PageShell> },
      { path: "my-interviews", element: <PageShell><MyInterviewsPage /></PageShell> },
      { path: "my-interviews/:id", element: <PageShell><InterviewKitPage /></PageShell> },
      { path: "hiring/offers", element: <PageShell><HiringOffersPage /></PageShell> },
      { path: "hiring/offers/new", element: <PageShell><HiringOfferFormPage /></PageShell> },
      { path: "hiring/offers/:id", element: <PageShell><HiringOfferPage /></PageShell> },
      { path: "hiring/offers/:id/edit", element: <PageShell><HiringOfferFormPage /></PageShell> },
      { path: "hiring/requisitions", element: <PageShell><HiringRequisitionsPage /></PageShell> },
      { path: "hiring/requisitions/new", element: <PageShell><HiringRequisitionFormPage /></PageShell> },
      { path: "hiring/requisitions/:id", element: <PageShell><HiringRequisitionDetailPage /></PageShell> },
      { path: "hiring/requisitions/:id/edit", element: <PageShell><HiringRequisitionFormPage /></PageShell> },
      // HR help, private reports and expenses (phase 7). No hr:* key: the server decides who sees what. Declared before people/:userId.
      { path: "hr-help", element: <PageShell><HrHelpPage /></PageShell> },
      { path: "hr-help/cases/:id", element: <PageShell><HrCasePage /></PageShell> },
      { path: "hr-help/private", element: <PageShell><HrPrivateHomePage /></PageShell> },
      { path: "hr-help/private/new", element: <PageShell><HrPrivateNewPage /></PageShell> },
      { path: "hr-help/private/:id", element: <PageShell><HrPrivateReportPage /></PageShell> },
      { path: "people/cases", element: <PageShell><PeopleCasesPage /></PageShell> },
      { path: "people/cases/:id", element: <PageShell><HrCasePage /></PageShell> },
      { path: "expenses", element: <PageShell><ExpensesPage /></PageShell> },
      { path: "expenses/pay", element: <PageShell><ExpensesPayPage /></PageShell> },
      { path: "expenses/new", element: <PageShell><ExpenseClaimPage /></PageShell> },
      { path: "expenses/:id", element: <PageShell><ExpenseClaimPage /></PageShell> },
      // Joining and assets (phase 5). Asset keepers may hold no hr:* key, so the server decides. Declared before people/:userId.
      { path: "people/assets", element: <PageShell><PeopleAssetsPage /></PageShell> },
      { path: "people/assets/:id", element: <PageShell><PeopleAssetPage /></PageShell> },
      // Announcements, surveys and training: everybody's own page needs no hr:* key. Declared before people/:userId.
      { path: "announcements", element: <PageShell><AnnouncementsPage /></PageShell> },
      { path: "people/announcements", element: <RequirePermission permission={permissions.HR_MANAGE}><PageShell><PeopleAnnouncementsPage /></PageShell></RequirePermission> },
      { path: "surveys", element: <PageShell><SurveysPage /></PageShell> },
      { path: "people/surveys", element: <RequirePermission permission={permissions.HR_MANAGE}><PageShell><PeopleSurveysPage /></PageShell></RequirePermission> },
      { path: "training", element: <PageShell><MyTrainingPage /></PageShell> },
      { path: "team/training", element: <PageShell><TeamTrainingPage /></PageShell> },
      { path: "people/training", element: <RequirePermission permission={permissions.HR_MANAGE}><PageShell><PeopleTrainingPage /></PageShell></RequirePermission> },
      { path: "learning", element: <PageShell><MyLearningPage /></PageShell> },
      { path: "learning/courses/:courseId", element: <PageShell><LearningCoursePage /></PageShell> },
      { path: "people/learning", element: <RequirePermission permission={permissions.HR_MANAGE}><PageShell><PeopleLearningPage /></PageShell></RequirePermission> },
      { path: "people/learning/courses/:courseId", element: <RequirePermission permission={permissions.HR_MANAGE}><PageShell><PeopleLearningCoursePage /></PageShell></RequirePermission> },
      { path: "benefits", element: <PageShell><MyBenefitsPage /></PageShell> },
      { path: "people/benefits", element: <RequirePermission permission={permissions.HR_BENEFITS}><PageShell><PeopleBenefitsPage /></PageShell></RequirePermission> },
      { path: "my-assets", element: <PageShell><MyAssetsPage /></PageShell> },
      { path: "my-joiners", element: <PageShell><MyJoinersPage /></PageShell> },
      // Insights (phase 9). Reports need no hr:* key: the server decides what each person may open. Before :userId.
      { path: "people/dashboard", element: <RequirePermission permission={permissions.HR_VIEW}><PageShell><PeopleDashboardPage /></PageShell></RequirePermission> },
      { path: "people/reports", element: <PageShell><PeopleReportsPage /></PageShell> },
      { path: "people/reports/:key", element: <PageShell><PeopleReportPage /></PageShell> },
      // Exit work and pay records (phase 8). No hr:* key beyond the letters: the server decides who sees what. Declared before people/:userId.
      { path: "people/exits/:exitId/letters", element: <RequirePermission permission={permissions.HR_VIEW}><PageShell><ExitLettersPage /></PageShell></RequirePermission> },
      { path: "exit-work", element: <PageShell><ExitWorkListPage /></PageShell> },
      { path: "exit-work/:exitId", element: <PageShell><ExitWorkPage /></PageShell> },
      { path: "exit-work/:exitId/handover", element: <PageShell><ExitHandoverPage /></PageShell> },
      // Salary and tax: who may see them is a named right and no role permission; the pages ask /hr/salary/access.
      { path: "people/salary", element: <PageShell><PeopleSalaryPage /></PageShell> },
      { path: "people/salary/setup", element: <PageShell><PeopleSalarySetupPage /></PageShell> },
      { path: "people/salary/declarations", element: <PageShell><PeopleTaxDeclarationsPage /></PageShell> },
      { path: "people/salary/declarations/:id", element: <PageShell><PeopleTaxDeclarationPage /></PageShell> },
      { path: "people/salary/settlements/:id", element: <PageShell><PeopleSalarySettlementPage /></PageShell> },
      { path: "people/salary/bonus/:id", element: <PageShell><PeopleSalaryBonusPage /></PageShell> },
      { path: "people/salary/year/:userId", element: <PageShell><PeopleSalaryYearPage /></PageShell> },
      { path: "people/salary/runs/:id", element: <PageShell><PeopleSalaryRunPage /></PageShell> },
      { path: "people/salary/files", element: <PageShell><PeopleSalaryFilesPage /></PageShell> },
      { path: "people/salary/runs/:id/files", element: <PageShell><PeopleSalaryRunFilesPage /></PageShell> },
      { path: "people/salary/runs/:id/people/:userId", element: <PageShell><PeopleSalaryResultPage /></PageShell> },
      { path: "people/pay", element: <PageShell><PeoplePayPage /></PageShell> },
      { path: "people/pay/reviews/new", element: <PageShell><PeoplePayReviewNewPage /></PageShell> },
      { path: "people/pay/reviews/:id", element: <PageShell><PeoplePayReviewPage /></PageShell> },
      { path: "people/pay/load/:id", element: <PageShell><PeoplePayLoadPage /></PageShell> },
      { path: "people/pay/:userId", element: <PageShell><PeoplePayPersonPage /></PageShell> },
      { path: "people/pay/:userId/change", element: <PageShell><PeoplePayChangePage /></PageShell> },
      // The server takes the person from the sign-in, and answers only while the workspace lets people see their own results.
      { path: "my-salary", element: <PageShell><MySalaryPage /></PageShell> },
      { path: "my-salary/:month", element: <PageShell><MySalaryMonthPage /></PageShell> },
      // Whose tax page it is, is who is signed in. It stays open when "My salary" is off.
      { path: "my-tax", element: <PageShell><MyTaxPage /></PageShell> },
      { path: "my-pay", element: <PageShell><MyPayPage /></PageShell> },
      { path: "team-pay", element: <PageShell><TeamPayPage /></PageShell> },
      { path: "people/:userId", element: <RequirePermission permission={permissions.HR_VIEW}><PageShell><PeoplePersonPage /></PageShell></RequirePermission> },
      { path: "people/approvals", element: <RequirePermission permission={permissions.HR_VIEW}><PageShell><PeopleApprovalsPage /></PageShell></RequirePermission> },
      // Templates: reads stay available when onboarding is off (D12), so no RequireHrms; the page hides writes.
      { path: "people/templates", element: <RequirePermission permission={permissions.HR_CONFIG}><PageShell><PeopleTemplatesPage /></PageShell></RequirePermission> },
      // HR settings are in Workspace settings (super admin and HR Admin). Old links keep their section.
      { path: "people/settings", element: <PeopleSettingsRedirect /> },
      // No permission gate: the page applies the probation rule itself. It works with People (HR) off.
      { path: "people/probation", element: <PageShell><PeopleProbationPage /></PageShell> },
      // Open to everyone signed in: the page only calls the inboxes this person may use, and the API scopes each one.
      { path: "workflow-approvals", element: <PageShell><WorkflowApprovalsPage /></PageShell> },
      { path: "my-approvals", element: <PageShell><MyApprovalsPage /></PageShell> },
      { path: "approvals", element: <RequirePermission permission={permissions.TIMESHEETS_APPROVE}><PageShell><ApprovalsPage /></PageShell></RequirePermission> },
      { path: "users", element: <RequirePermission permission={permissions.USERS_MANAGE}><PageShell><UsersPage /></PageShell></RequirePermission> },
      { path: "projects", element: <RequirePermission permission={permissions.PROJECTS_MANAGE}><PageShell><ProjectsPage /></PageShell></RequirePermission> },
      { path: "reports", element: <RequirePermission permission={permissions.REPORTS_VIEW}><PageShell><ReportsPage /></PageShell></RequirePermission> },
      // Insights and security insights are open to every authenticated member (team leads and
      // employees included), and the matching server endpoints were broadened to match.
      { path: "insights", element: <PageShell><Insights /></PageShell> },
      { path: "security-insights", element: <PageShell><SecurityInsightsPage /></PageShell> },
      { path: "audit", element: <RequirePermission permission={permissions.AUDIT_VIEW}><PageShell><AuditLog /></PageShell></RequirePermission> },
      { path: "ai-activity", element: <RequirePermission permission={permissions.TICKETS_ASSIGN}><PageShell><AIActivityLog /></PageShell></RequirePermission> },
      { path: "settings", element: <RequireSettingsAccess><PageShell><WorkspaceSettingsPage /></PageShell></RequireSettingsAccess> },
      { path: "email-templates", element: <RequireRole role="SUPER_ADMIN"><PageShell><EmailTemplatesPage /></PageShell></RequireRole> },
      { path: "practice-update", element: <RequireRole role="SUPER_ADMIN"><PageShell><PracticeUpdatePage /></PageShell></RequireRole> },
      /* No permission gate: the page filters its own articles by role, and the manual for what you
         CAN do should never itself be a door you can't open. */
      { path: "help", element: <PageShell><HelpPage /></PageShell> }
    ]
  },
  { path: "/platform-admin/login", element: <PageShell><RedirectIfPlatformAdmin><PlatformAdminLogin /></RedirectIfPlatformAdmin></PageShell> },
  {
    path: "/platform-admin",
    element: <RequirePlatformAdmin><PageShell><PlatformAdminLayout /></PageShell></RequirePlatformAdmin>,
    children: [
      { index: true, element: <PageShell><PlatformAdminOverview /></PageShell> },
      { path: "organizations", element: <PageShell><PlatformAdminOrganizations /></PageShell> },
      /* Org 360 — one page composed from the endpoints the other pages already use. Nested under
         `organizations` rather than given a top-level path so the breadcrumb an operator has in
         their head ("the workspace list, then this workspace") matches the URL. */
      { path: "organizations/:orgId", element: <PageShell><PlatformAdminOrgProfile /></PageShell> },
      { path: "plan-tiers", element: <PageShell><PlatformAdminPlanTiers /></PageShell> },
      { path: "payroll-rules", element: <PageShell><PlatformPayrollRulesPage /></PageShell> },
      { path: "analytics", element: <PageShell><PlatformAdminAnalytics /></PageShell> },
      /* Not role-gated: every figure on it is aggregate, and an operator who cannot see the
         business cannot run it. Editing the list price the numbers are derived from IS gated —
         `platform:billing`, on the plan-tiers page and on the server. */
      { path: "revenue", element: <PageShell><PlatformAdminRevenue /></PageShell> },
      { path: "retention", element: <PageShell><PlatformAdminRetention /></PageShell> },
      { path: "emails", element: <PageShell><PlatformAdminEmails /></PageShell> },
      { path: "feedback", element: <PageShell><PlatformAdminFeedback /></PageShell> },
      { path: "signups", element: <PageShell><PlatformAdminSignups /></PageShell> },
      { path: "company-domains", element: <PageShell><PlatformAdminCompanyDomains /></PageShell> },
      { path: "sales-leads", element: <PageShell><PlatformAdminSalesLeads /></PageShell> },
      { path: "backups", element: <PageShell><PlatformAdminBackups /></PageShell> },
      { path: "monitoring", element: <PageShell><PlatformAdminMonitoring /></PageShell> },
      /* Not role-gated. Every figure on it is an operational aggregate about our own fleet, and the
         delivery CONFIGURATION is readable for the same reason a firewall rule is — knowing where
         alerts go is not the same as being able to change it. The writes are `platform:operate` on
         the server, and the console shows the refusal rather than hiding the page. */
      { path: "alerts", element: <PageShell><PlatformAdminAlerts /></PageShell> },
      { path: "maintenance", element: <PageShell><PlatformAdminMaintenance /></PageShell> },
      { path: "settings", element: <PageShell><PlatformAdminSettings /></PageShell> },
      /* Everyone sees the queue — a pending deletion of a customer's workspace is not a secret
         from the operators who work on that customer, and the person best placed to say "wait,
         wrong org" has to be able to see it. Only an OWNER gets the Approve button, and the
         server refuses self-approval regardless of what the console offers. */
      { path: "approvals", element: <PageShell><PlatformAdminApprovals /></PageShell> },
      /* The one genuinely role-gated screen in the console: granting a colleague a role is the
         only action here whose whole subject is who may do what, so a non-owner has nothing to
         read on it. Every other page has a read-only core worth showing. */
      {
        path: "access",
        element: (
          <RequirePlatformRole allowed={["OWNER"]}>
            <PageShell>
              <PlatformAdminAccess />
            </PageShell>
          </RequirePlatformRole>
        )
      }
    ]
  },
  /* The two doors a retention email opens for a customer whose workspace is suspended or gone.
     Public, token-addressed, cross-tenant — mounted at the root, outside every layout. */
  { path: "/feedback/:token", element: <PageShell><TrialFeedbackPage /></PageShell> },
  { path: "/reactivate/:token", element: <PageShell><ReactivatePage /></PageShell> }
  ] }
]);
routesAre(router.routes);

const goTo = (path: string) => runInBackground(router.navigate(path));

export function App() {
  return (
    // ErrorBoundary is outermost so it catches a render throw from ANY of the providers or routes
    // below it — inside the QueryClientProvider it would miss failures in the provider tree itself.
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider delayDuration={200}>
          <AuthBootstrap />
          <PlatformAdminAuthBootstrap />
          <ThemeBootstrap />
          <InstalledApp go={goTo} />
          {/* Mounted at the app root, not inside AppLayout, so the outage overlay also covers
              /login, the public landing page, and the platform-admin console — all of which are
              equally useless with the API down. */}
          <BackendHealthGate />
          <RouterProvider router={router} />
          <Toaster />
          <CloseReasonPrompt />
        </TooltipProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}

function AuthBootstrap() {
  const setUser = useAuthStore((s) => s.setUser);
  useEffect(() => {
    // There's no token in localStorage to check anymore — the refresh token is an httpOnly
    // cookie invisible to this code, so the only way to know if a session exists is to ask
    // the API. A failure here (no cookie, expired, revoked) just means "not logged in", not
    // an error to surface — it's the expected path for every first visit.
    authApi
      .refresh()
      .then(() => authApi.me())
      .then(setUser)
      .catch((error: unknown) => {
        // Refused, not unreachable: the sign-in ended while the app was closed, and so does what the phone's home screen shows of it.
        if ([401, 403].includes((error as { response?: { status?: number } }).response?.status ?? 0)) endHomeWidget();
        setUser(undefined);
      });
  }, [setUser]);
  return null;
}

/** Mirrors AuthBootstrap exactly, but against the platform-admin refresh cookie/endpoint — see
 *  services/platform-admin-api.ts's header comment for why this is a wholly separate path. */
function PlatformAdminAuthBootstrap() {
  const setAdmin = usePlatformAdminAuthStore((s) => s.setAdmin);
  useEffect(() => {
    // Only try to restore a platform-admin session when there is plausibly one to restore: this
    // browser has held one before (the marker), or the visitor deep-linked into the console. A
    // tenant user on /app has neither, so we skip the request entirely rather than firing a
    // guaranteed-401 `POST /platform-admin/auth/refresh` into their console on every load.
    const onConsole = window.location.pathname.startsWith("/platform-admin");
    if (!onConsole && !hasSeenPlatformAdminSession()) {
      setAdmin(undefined);
      return;
    }
    platformAdminAuthApi
      .refresh()
      .then(() => platformAdminAuthApi.me())
      .then(setAdmin)
      .catch(() => setAdmin(undefined));
  }, [setAdmin]);
  return null;
}

function ThemeBootstrap() {
  // The storage key and the class toggle both live in lib/theme.ts now — this used to be a third
  // hand-written copy of them, alongside Topbar's and the command palette's.
  useEffect(initializeTheme, []);
  return null;
}

/**
 * The inverse of `RequirePermission` below: keeps a signed-in person OFF the sign-in pages.
 *
 * The bug this fixes was reported plainly — "even though the session is logged in, the login page
 * still comes and accepts the login again". It did, because nothing was checking. Every guard in
 * this file pointed one way: into protected routes. The public auth pages had none at all, so a
 * person with a perfectly good session was shown a password form and had to use it, and the only
 * way out of the loop was to sign out first.
 *
 * WAITS FOR `hydrated`, for the same reason every guard below does. The session is restored by an
 * async `/auth/refresh` on mount, so acting before it settles would show the login form for a beat
 * to somebody who is signed in — which is the bug, just briefer.
 *
 * `?switch=1` DELIBERATELY BYPASSES IT. Somebody signing in as a different person on a shared
 * machine has a legitimate reason to see the form while holding a session, and a redirect they
 * cannot escape is its own trap. The normal path to it is "Sign out", which clears the store before
 * navigating here; this is the explicit door for the case where they have not.
 */
function RedirectIfAuthenticated({ children }: { children: ReactNode }) {
  const user = useAuthStore((s) => s.user);
  const hydrated = useAuthStore((s) => s.hydrated);
  const [params] = useSearchParams();

  if (!hydrated) return null;
  if (user && params.get("switch") !== "1") {
    return <Navigate to={safeReturnTo(params.get("next"))} replace />;
  }
  return children;
}

function RequirePermission({ permission, anyOf, children }: { permission: Permission; anyOf?: Permission[]; children: ReactNode }) {
  const user = useAuthStore((s) => s.user);
  const hydrated = useAuthStore((s) => s.hydrated);
  const location = useLocation();
  // Wait for the AuthBootstrap fetch to settle so we don't redirect away
  // from a route the user actually has access to during the first paint.
  if (!hydrated) return null;
  // Carries the destination, so signing in returns them to the link they followed instead of
  // dumping them on the dashboard — see utils/return-to.ts.
  if (!user) return <Navigate to={loginUrlFor(location)} replace />;
  if (!(anyOf ?? [permission]).some((p) => user.permissions.includes(p))) return <Navigate to="/app" replace />;
  return children;
}

function PeopleSettingsRedirect() {
  const [params] = useSearchParams();
  return <Navigate to={hrSettingsHref(params.get("section"))} replace />;
}

/**
 * The People pages that need the HR module live (entitled by the plan AND switched on). Waits on the status query, so a direct link never flashes the page first.
 */
function RequireHrms({ children }: { children: ReactNode }) {
  const signedIn = useAuthStore((s) => Boolean(s.user));
  const status = useQuery({ queryKey: HR_STATUS_KEY, queryFn: hrApi.status, enabled: signedIn, staleTime: 60_000, retry: false });
  if (status.isLoading) {
    return (
      <div className="mx-auto w-full max-w-5xl p-4 sm:p-6">
        <AppLoader label="Loading…" />
      </div>
    );
  }
  if (!status.data?.entitled.core || !status.data.enabled.core) return <Navigate to="/app" replace />;
  return children;
}

function RequireRole({ role, children }: { role: string; children: ReactNode }) {
  const user = useAuthStore((s) => s.user);
  const hydrated = useAuthStore((s) => s.hydrated);
  const location = useLocation();
  if (!hydrated) return null;
  if (!user) return <Navigate to={loginUrlFor(location)} replace />;
  if (user.role !== role) return <Navigate to="/app" replace />;
  return children;
}

/** Workspace settings: a super admin, or an HR Admin for their two tabs (the page shows only those). */
function RequireSettingsAccess({ children }: { children: ReactNode }) {
  const user = useAuthStore((s) => s.user);
  const hydrated = useAuthStore((s) => s.hydrated);
  const location = useLocation();
  if (!hydrated) return null;
  if (!user) return <Navigate to={loginUrlFor(location)} replace />;
  if (!canOpenWorkspaceSettings(user)) return <Navigate to="/app" replace />;
  return children;
}

/**
 * `RedirectIfAuthenticated`'s counterpart for the platform console, which had the identical hole:
 * a signed-in platform admin visiting `/platform-admin/login` was shown the form again.
 *
 * A SEPARATE COMPONENT RATHER THAN A PARAMETER, because the two auth planes share no state by
 * design (see the store headers) and the one thing that must never happen is a guard reading the
 * wrong store. Making it generic over "which store" is exactly how that mistake gets made.
 */
function RedirectIfPlatformAdmin({ children }: { children: ReactNode }) {
  const admin = usePlatformAdminAuthStore((s) => s.admin);
  const hydrated = usePlatformAdminAuthStore((s) => s.hydrated);
  const [params] = useSearchParams();

  if (!hydrated) return null;
  if (admin && params.get("switch") !== "1") return <Navigate to="/platform-admin" replace />;
  return children;
}

function RequirePlatformAdmin({ children }: { children: ReactNode }) {
  const admin = usePlatformAdminAuthStore((s) => s.admin);
  const hydrated = usePlatformAdminAuthStore((s) => s.hydrated);
  if (!hydrated) return null;
  if (!admin) return <Navigate to="/platform-admin/login" replace />;
  return children;
}

/**
 * `RequireRole`'s counterpart for the console (5.0.0) — and, exactly like `RedirectIfPlatformAdmin`
 * above, A SEPARATE COMPONENT RATHER THAN A PARAMETER on the tenant guard.
 *
 * The reason is the one already written on that component and it has only got stronger: the two
 * auth planes share no state by design, and the one thing that must never happen is a guard reading
 * the wrong store. Making `RequireRole` generic over "which store" is precisely how that mistake
 * gets made — and here the blast radius is not "an employee sees the wrong page", it is "a tenant
 * user's role decides what happens to every customer's database". Twelve duplicated lines is a
 * cheap price for a mistake that cannot be made.
 *
 * IT IS NOT THE AUTHORIZATION. The server re-reads the role from the control database on every
 * single request (middleware/platform-admin-auth.ts), so this only decides what the console
 * OFFERS. Tampering with the store buys somebody a screen full of 403s.
 */
function RequirePlatformRole({ allowed, children }: { allowed: PlatformRole[]; children: ReactNode }) {
  const admin = usePlatformAdminAuthStore((s) => s.admin);
  const hydrated = usePlatformAdminAuthStore((s) => s.hydrated);
  if (!hydrated) return null;
  if (!admin) return <Navigate to="/platform-admin/login" replace />;
  // Back to the console's own overview, not to the tenant app's `/app` the tenant guard uses —
  // an operator bounced off a page they cannot use should land somewhere they can.
  if (!allowed.includes(admin.role)) return <Navigate to="/platform-admin" replace />;
  return children;
}

/** The same question as usePhoneFrame(), asked at one moment. */
const onPhone = () => Boolean(document.documentElement.dataset.look && document.querySelector(".phone-stage") && window.matchMedia("(max-width: 1023.98px)").matches);

function PageShell({ children }: { children: ReactNode }) {
  // In the phone design a new page gets its own boundary, so its outline shows at once instead of the old page standing still.
  // Asked only when the page changes, so that turning a tablet does not start the page anew.
  const page = pageKey(children);
  const [shown, setShown] = useState({ page, phone: onPhone() });
  if (shown.page !== page) setShown({ page, phone: onPhone() });
  return (
    <Suspense
      key={shown.phone ? page : 0}
      // The generic skeleton this replaced was a stack of grey bars matching no page in the app,
      // so every lazy route flashed one layout on its way to a different one. A loader that does
      // not pretend to be the page is more honest than a placeholder shaped like the wrong one.
      // In-card <Skeleton>s are unaffected and still correct — see components/ui/app-loader.tsx.
      fallback={
        shown.phone ? (
          <PageOutline />
        ) : (
          <div className="mx-auto w-full max-w-5xl p-4 sm:p-6">
            <AppLoader label="Loading…" />
          </div>
        )
      }
    >
      {children}
    </Suspense>
  );
}

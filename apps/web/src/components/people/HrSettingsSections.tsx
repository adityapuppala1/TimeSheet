/**
 * The "People (HR)" tab of Workspace settings: a board over folding sections, the same shape as the
 * other settings tabs. The `section` search param opens one; a section loads when first opened and
 * stays mounted, so folding never throws away unsaved edits.
 */
import { BookOpen, Briefcase, Calculator, CalendarClock, ClipboardList, DoorOpen, FolderClock, GitBranch, GraduationCap, Hash, HeartPulse, IndianRupee, Laptop, LifeBuoy, Lock, Megaphone, Plug, Receipt, ToggleRight, TrendingUp, UserCheck, UserPlus, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Navigate, useSearchParams } from "react-router";
import { HRMS_MODULES_NOT_READY, type HrmsModule } from "@timesheet/shared";
import { useAuthStore } from "../../store/auth";
import { hrSettingsHref, type HrSettingsSection } from "../../lib/hr-settings-section";
import { useHrmsStatus } from "../../lib/use-hrms";
import { useAttendancePeopleSections } from "../../pages/settings/AttendancePeopleSections";
import { SAVE_BARS_CLASS } from "../../pages/settings/attendance-staged";
import { HrmsFields, HrmsReadiness, HrmsSaveBar, useHrmsSettingsForm } from "../../pages/settings/HrmsSettingsCard";
import { BoardSections, useBoardSections, type BoardSection } from "../settings/settings-board";
import type { SectionState } from "../settings/settings-sections";
import { HrAnnouncementSettings } from "./HrAnnouncementSettings";
import { HrSurveySettings } from "./HrSurveySettings";
import { HrTrainingSettings } from "./HrTrainingSettings";
import { HrApprovalChainsSettings } from "./HrApprovalChainsSettings";
import { HrAssetSettings } from "./HrAssetSettings";
import { HrLearningSettings } from "./HrLearningSettings";
import { HrBenefitSettings } from "./HrBenefitSettings";
import { HrExitSettings } from "./HrExitSettings";
import { HrExpenseSettings } from "./HrExpenseSettings";
import { HrHelpdeskSettings } from "./HrHelpdeskSettings";
import { HrHiringSettings } from "./HrHiringSettings";
import { HrInterviewOfferSettings } from "./HrInterviewOfferSettings";
import { HrJoiningSettings } from "./HrJoiningSettings";
import { HrNumberingSettings } from "./HrNumberingSettings";
import { HrPaySettings } from "./HrPaySettings";
import { HrSalarySettings } from "../salary/HrSalarySettings";
import { HrPerfSettings } from "./HrPerfSettings";
import { HrPrivateSettings } from "./HrPrivateSettings";
import { HrServicesSettings } from "./HrServicesSettings";

interface Entry {
  id: HrSettingsSection;
  group: string;
  name: string;
  blurb: string;
  Icon: LucideIcon;
  /** The module whose switch this section's tile reports. */
  module?: HrmsModule;
  render: () => ReactNode;
}

export function HrSettingsSections({ readOnly }: Readonly<{ readOnly: boolean }>) {
  const [params] = useSearchParams();
  const control = useBoardSections({ tab: "people", defaults: ["modules"] });
  const hrms = useHrmsSettingsForm(readOnly, control.reveal);
  const attendance = useAttendancePeopleSections(readOnly, control.reveal);
  const status = useHrmsStatus();
  const superAdmin = useAuthStore((s) => s.user?.role === "SUPER_ADMIN");

  const entries: Entry[] = [
    { id: "modules", group: "Setup", name: "Modules", blurb: "Which HR modules are switched on for this workspace.", Icon: ToggleRight, render: () => <HrmsFields form={hrms} part="modules" /> },
    { id: "numbering", group: "Setup", name: "Numbering", blurb: "How new employees get their code.", Icon: Hash, render: () => <HrNumberingSettings readOnly={readOnly} /> },
    { id: "chains", group: "Setup", name: "Approval chains", blurb: "Who approves each kind of request.", Icon: GitBranch, render: () => <HrApprovalChainsSettings readOnly={readOnly} /> },
    { id: "policies", group: "Setup", name: "Approval and payroll policy", blurb: "Hiring rules, the payroll export and who may approve when no HR checker exists.", Icon: UserCheck, render: () => <HrmsFields form={hrms} part="policies" /> },
    { id: "periods", group: "Setup", name: "Record retention", blurb: "How long HR records and the data access log are kept.", Icon: FolderClock, render: () => <HrmsFields form={hrms} part="periods" /> },
    { id: "hiring", group: "Hiring and joining", name: "Hiring", blurb: "Pipelines, the careers page and keeping candidates.", Icon: Briefcase, module: "hiring", render: () => <HrHiringSettings readOnly={readOnly} /> },
    { id: "interviews", group: "Hiring and joining", name: "Interviews and offers", blurb: "What a job and a new offer start with.", Icon: CalendarClock, module: "hiring", render: () => <HrInterviewOfferSettings readOnly={readOnly} /> },
    { id: "services", group: "Hiring and joining", name: "Outside services", blurb: "Job boards, background checks and e-signature: by hand, or connected.", Icon: Plug, module: "connectors", render: () => <HrServicesSettings /> },
    { id: "joining", group: "Hiring and joining", name: "Onboarding and letters", blurb: "The joiner portal, first week, guides and letter templates.", Icon: UserPlus, module: "onboarding", render: () => <HrJoiningSettings readOnly={readOnly} /> },
    { id: "exits", group: "Probation and leaving", name: "Exits and probation", blurb: "Notice, probation review days, clearance and final settlement.", Icon: DoorOpen, render: () => <HrExitSettings readOnly={readOnly} /> },
    { id: "performance", group: "Performance and culture", name: "Performance", blurb: "Rating scales, competencies, goals and reminders.", Icon: TrendingUp, module: "performance", render: () => <HrPerfSettings readOnly={readOnly} /> },
    { id: "announcements", group: "Performance and culture", name: "Announcements", blurb: "Reminders to confirm, and emails.", Icon: Megaphone, module: "announcements", render: () => <HrAnnouncementSettings readOnly={readOnly} /> },
    { id: "surveys", group: "Performance and culture", name: "Surveys", blurb: "Anonymous by default, and reminders to answer.", Icon: ClipboardList, module: "surveys", render: () => <HrSurveySettings readOnly={readOnly} /> },
    { id: "training", group: "Performance and culture", name: "Training register", blurb: "Reminders for due dates and certificates.", Icon: GraduationCap, module: "training", render: () => <HrTrainingSettings readOnly={readOnly} /> },
    { id: "learning", group: "Performance and culture", name: "Learning courses", blurb: "Quiz defaults, correct answers and manager suggestions.", Icon: BookOpen, module: "learning", render: () => <HrLearningSettings readOnly={readOnly} /> },
    { id: "helpdesk", group: "Help and reports", name: "Helpdesk", blurb: "Categories, who works on them and target times.", Icon: LifeBuoy, module: "helpdesk", render: () => <HrHelpdeskSettings readOnly={readOnly} /> },
    { id: "private", group: "Help and reports", name: "Private reports", blurb: "The committee, the dates and what the form promises.", Icon: Lock, module: "helpdesk", render: () => <HrPrivateSettings readOnly={readOnly} /> },
    { id: "assets", group: "Equipment and money", name: "Assets", blurb: "Types, what each designation gets and who keeps the register.", Icon: Laptop, module: "assets", render: () => <HrAssetSettings readOnly={readOnly} /> },
    { id: "expenses", group: "Equipment and money", name: "Expenses", blurb: "Categories, limits, rules and who pays.", Icon: Receipt, module: "expenses", render: () => <HrExpenseSettings readOnly={readOnly} /> },
    { id: "pay", group: "Equipment and money", name: "Pay records", blurb: "Parts of pay, the basic pay check and who may see pay.", Icon: IndianRupee, module: "pay", render: () => <HrPaySettings readOnly={readOnly} /> },
    { id: "salary", group: "Equipment and money", name: "Salary and tax", blurb: "Who may prepare, approve and set up, and what is still missing.", Icon: Calculator, module: "salary", render: () => <HrSalarySettings readOnly={readOnly} /> },
    { id: "benefits", group: "Equipment and money", name: "Benefits", blurb: "Days to choose, the currency and notices.", Icon: HeartPulse, module: "benefits", render: () => <HrBenefitSettings readOnly={readOnly} /> }
  ];

  const tile = (e: Entry): { state: SectionState; stateLabel: string; value?: string } => {
    if (e.id === "modules" && hrms.data) {
      const on = hrms.rows.filter((r) => r.checked).length;
      const core = hrms.rows[0];
      const value = `${on} of ${hrms.rows.length} on`;
      if (hrms.changes > 0) return { state: "attention", stateLabel: "Unsaved changes", value };
      if (!core.entitled && !core.checked) return { state: "off", stateLabel: "Not in your plan", value };
      return core.checked ? { state: "live", stateLabel: "On", value } : { state: "off", stateLabel: "Off", value };
    }
    if (!e.module || !status) return { state: "off", stateLabel: "Settings" };
    if (!status.entitled[e.module]) return { state: "off", stateLabel: "Not in your plan" };
    return status.enabled[e.module] ? { state: "live", stateLabel: "On" } : { state: "off", stateLabel: "Module off" };
  };

  // A module that is not built yet has no section either.
  const own: BoardSection[] = entries.filter((e) => e.id !== "pay" || !HRMS_MODULES_NOT_READY.includes("pay")).map((e) => ({ ...e, ...tile(e) }));
  // The attendance-backed sections sit beside their subject.
  const groups = ["Setup", "Hiring and joining", "Probation and leaving", "Performance and culture", "Help and reports", "Equipment and money"];
  const sections = groups.flatMap((group) => [...attendance.sections, ...own].filter((s) => s.group === group));

  // AI in People moved to the AI tab, which only a super admin opens; old ?section=ai links follow it. After every hook on purpose.
  if (superAdmin && params.get("section") === "ai") return <Navigate to={hrSettingsHref("ai")} replace />;

  return (
    <div className="grid min-w-0 gap-4 pb-24">
      <BoardSections
        title="People (HR)"
        summary={status?.enabled.core ? "HR is switched on. Pick a section to change how it behaves." : "HR is off. Switch on People (HR) in Modules to use the HR roles and pages."}
        sections={sections}
        control={control}
        between={
          <>
            <HrmsReadiness form={hrms} />
            {hrms.locked && (
              <p className="flex items-center gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground" data-testid="hrms-readonly-note">
                <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
                You can see these settings but not change them. Only a super admin or an HR Admin can change HR settings.
              </p>
            )}
          </>
        }
      />
      <div className={SAVE_BARS_CLASS}>
        <HrmsSaveBar form={hrms} />
        {attendance.bar}
      </div>
      {attendance.dialog}
    </div>
  );
}

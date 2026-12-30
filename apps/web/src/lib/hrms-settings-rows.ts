/**
 * WHAT: the module switch rows of the People (HR) settings card, and the checkpoint-list parser.
 * WHY pure: the rules ("not in your plan", "switch on People (HR) first") are what an admin reads
 * to understand why a switch will not move, so they are tested here rather than inside a component.
 *
 * A switch that is already ON is never locked: after a plan downgrade the server still accepts a
 * turn-off (only a false-to-true change asks the plan), so the admin must be able to do it.
 */
import { isHrmsModuleReady, type HrmsModule, type HrmsSettingsView, type HrmsStatus } from "@timesheet/shared";

export type HrmsSwitchKey = "enabled" | "documentsEnabled" | "onboardingEnabled" | "offboardingEnabled" | "payrollEnabled" | "positionsEnabled" | "hiringEnabled" | "performanceEnabled" | "helpdeskEnabled" | "expensesEnabled" | "assetsEnabled" | "payEnabled" | "announcementsEnabled" | "surveysEnabled" | "trainingEnabled" | "benefitsEnabled" | "learningEnabled" | "connectorsEnabled" | "salaryEnabled";

export interface HrmsSwitchRow {
  key: HrmsSwitchKey;
  label: string;
  description: string;
  checked: boolean;
  entitled: boolean;
  disabledReason: "Not in your plan" | "Switch on People (HR) first" | "Switch on Hiring first" | "Switch on Pay records and Payroll hand-off first" | null;
}

const ROWS: Array<{ key: HrmsSwitchKey; module: HrmsModule; label: string; description: string }> = [
  { key: "enabled", module: "core", label: "People (HR)", description: "The HR roles, people directory and the approvals that sensitive HR changes wait on. Every other HR module needs this one." },
  { key: "documentsEnabled", module: "documents", label: "HR documents", description: "A private store for each person's HR files, such as contracts and ID proofs, with sensitive types kept behind a stricter permission." },
  { key: "onboardingEnabled", module: "onboarding", label: "Onboarding", description: "A joining checklist for each new starter, so nothing on the list is forgotten." },
  { key: "offboardingEnabled", module: "offboarding", label: "Offboarding", description: "An exit checklist and notice-period tracking for people who are leaving." },
  { key: "payrollEnabled", module: "payroll", label: "Payroll hand-off", description: "A monthly pack of attendance and leave figures for your payroll provider. Also needs Attendance in your plan." },
  { key: "positionsEnabled", module: "positions", label: "Positions", description: "Approved positions, vacancies, the headcount plan and the position chart." },
  { key: "hiringEnabled", module: "hiring", label: "Hiring", description: "Hiring requests, jobs, candidates, referrals and a careers page." },
  { key: "performanceEnabled", module: "performance", label: "Performance", description: "Goals, check-ins, review cycles and ratings that people see once they are published." },
  { key: "helpdeskEnabled", module: "helpdesk", label: "HR help", description: "Questions to HR as cases with a reply time, answers from your policies, and private reports." },
  { key: "expensesEnabled", module: "expenses", label: "Expenses", description: "Expense claims with receipts, approvals and a list to pay." },
  { key: "assetsEnabled", module: "assets", label: "Assets", description: "Laptops, badges and other things the company lends, and who holds them." },
  { key: "payEnabled", module: "pay", label: "Pay records", description: "Encrypted pay history and pay reviews with a second person's approval. No salary calculation." },
  { key: "announcementsEnabled", module: "announcements", label: "Announcements", description: "News from HR on Home and on its own page, with who has read and confirmed it." },
  { key: "surveysEnabled", module: "surveys", label: "Surveys", description: "Short surveys of up to ten questions, anonymous if you want." },
  { key: "trainingEnabled", module: "training", label: "Training", description: "Courses, sessions, due dates and certificates that end." },
  { key: "benefitsEnabled", module: "benefits", label: "Benefits", description: "Insurance and other plans, what people choose, whom they cover, and a monthly file for the insurer." },
  { key: "learningEnabled", module: "learning", label: "Learning courses", description: "Lessons, quizzes, paths and certificates for the courses of the register. Needs Training." },
  { key: "connectorsEnabled", module: "connectors", label: "Outside services", description: "Where a job is posted, background checks and signed letters, by hand or through a connected service. Needs Hiring." },
  { key: "salaryEnabled", module: "salary", label: "Salary and tax", description: "Works out the monthly pay for India. One person prepares a month, another approves it. Needs Pay records and Payroll hand-off." }
];

export function hrmsSwitchRows(status: HrmsStatus, settings: HrmsSettingsView): HrmsSwitchRow[] {
  // A module that is not built yet has no switch (HRMS_MODULES_NOT_READY in the shared package).
  return ROWS.filter((r) => isHrmsModuleReady(r.module)).map(({ key, module, label, description }) => {
    const checked = settings[key];
    const entitled = status.entitled[module];
    let disabledReason: HrmsSwitchRow["disabledReason"] = null;
    if (!checked) {
      if (!entitled) disabledReason = "Not in your plan";
      else if (module !== "core" && !settings.enabled) disabledReason = "Switch on People (HR) first";
      else if (module === "connectors" && !settings.hiringEnabled) disabledReason = "Switch on Hiring first";
      else if (module === "salary" && !(settings.payEnabled && settings.payrollEnabled)) disabledReason = "Switch on Pay records and Payroll hand-off first";
    }
    return { key, label, description, checked, entitled, disabledReason };
  });
}

/** "30, 60, 90" to days. Mirrors the server: at most 6, whole days 1 to 730, strictly increasing. */
export function parseCheckpoints(text: string): { ok: true; days: number[] } | { ok: false; message: string } {
  const parts = text.split(",").map((p) => p.trim()).filter((p) => p !== "");
  if (parts.length > 6) return { ok: false, message: "Use at most 6 review days." };
  const days: number[] = [];
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return { ok: false, message: `"${p}" is not a whole number of days.` };
    const n = Number(p);
    if (n < 1 || n > 730) return { ok: false, message: "Each review day must be between 1 and 730." };
    if (days.length > 0 && n <= days[days.length - 1]) return { ok: false, message: "List the review days in increasing order, each one later than the last." };
    days.push(n);
  }
  return { ok: true, days };
}

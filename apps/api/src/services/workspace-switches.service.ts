/** Every on/off switch of the workspace the access catalogue speaks of, in one read. Used by "Roles & access" and by the
 *  sign-in answer, which tells the browser what is switched off. */
import { switchedOffModules, type AccessSwitches } from "@timesheet/shared";
import { getGlobalAISettings } from "./ai.service.js";
import { readBuddySwitches } from "./buddy/settings.js";
import { getAttendanceSettings } from "./attendance-settings.service.js";
import { getChangeSettings } from "./change.service.js";
import { getFaceSettings } from "./face.service.js";
import { getHrmsStatus } from "./hrms-settings.service.js";
import { getEffectivePlanning } from "./planning.service.js";

export async function readSwitches(): Promise<AccessSwitches> {
  const [planning, attendance, hr, changes, face, ai, buddy] = await Promise.all([getEffectivePlanning(), getAttendanceSettings(), getHrmsStatus(), getChangeSettings(), getFaceSettings(), getGlobalAISettings(), readBuddySwitches()]);
  const a = attendance;
  return {
    ...planning.effective,
    changeManagement: changes.enableChangeManagement,
    attendance: a.attendanceEnabled,
    leave: a.leaveEnabled,
    wfh: a.wfhEnabled,
    roster: a.rosterEnabled,
    overtime: a.overtimeEnabled,
    lateMarks: a.lateMarkEnabled,
    corrections: a.regularizationEnabled,
    kiosk: a.kioskEnabled,
    celebrations: a.celebrationsEnabled,
    probation: a.probationEnabled,
    faceVerification: face.enabled,
    ai: ai.aiEnabled,
    hrCore: hr.enabled.core,
    hrDocuments: hr.enabled.documents,
    hrOnboarding: hr.enabled.onboarding,
    hrOffboarding: hr.enabled.offboarding,
    hrPayroll: hr.enabled.payroll,
    hrPositions: hr.enabled.positions,
    hrHiring: hr.enabled.hiring,
    hrPerformance: hr.enabled.performance,
    hrHelpdesk: hr.enabled.helpdesk,
    hrExpenses: hr.enabled.expenses,
    hrAssets: hr.enabled.assets,
    hrPay: hr.enabled.pay,
    hrAnnouncements: hr.enabled.announcements,
    hrSurveys: hr.enabled.surveys,
    hrTraining: hr.enabled.training,
    hrBenefits: hr.enabled.benefits,
    hrLearning: hr.enabled.learning,
    hrConnectors: hr.enabled.connectors,
    hrSalary: hr.enabled.salary,
    ...buddy
  };
}

/** The sub-modules this workspace has switched off, whatever the role. */
export const readClosedModules = async (): Promise<string[]> => switchedOffModules(await readSwitches());

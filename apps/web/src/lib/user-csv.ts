/**
 * User Management CSV upload, the web half: which column a header means (so a file downloaded from
 * the people table uploads again unchanged), the sample sheet, and a quick per-row check for the
 * preview. The server repeats every check and is the authority — apps/api/src/services/user-csv.service.ts
 * holds the same header list; change both together.
 */
import { accountTypeLabels, roles } from "@timesheet/shared";
export type UserCsvKey =
  | "name"
  | "email"
  | "role"
  | "status"
  | "accountType"
  | "designation"
  | "department"
  | "managerEmail"
  | "employeeCode"
  | "phoneNumber"
  | "employmentType"
  | "workSite"
  | "joinDate"
  | "workMode"
  | "probationEndDate"
  | "lastWorkingDate"
  | "gender"
  | "dateOfBirth"
  | "githubUsername"
  | "faceVerification"
  | "password";

export const USER_CSV_COLUMNS: Array<{ key: UserCsvKey; label: string; required?: boolean; superAdminOnly?: boolean; aliases?: string[] }> = [
  { key: "name", label: "Name", required: true, aliases: ["full name"] },
  { key: "email", label: "Email", required: true, aliases: ["email address", "e-mail"] },
  { key: "role", label: "Role", required: true },
  { key: "status", label: "Status" },
  { key: "accountType", label: "Account type", superAdminOnly: true },
  { key: "designation", label: "Job title", aliases: ["designation", "title"] },
  { key: "department", label: "Department", aliases: ["dept", "team"] },
  { key: "managerEmail", label: "Manager email", aliases: ["reports to email"] },
  { key: "employeeCode", label: "Employee ID", aliases: ["employee code", "emp id", "employee number"] },
  { key: "phoneNumber", label: "Phone", aliases: ["phone number", "mobile"] },
  { key: "employmentType", label: "Employment type" },
  { key: "workSite", label: "Work site", aliases: ["site"] },
  { key: "joinDate", label: "Join date", aliases: ["joining date", "date of joining", "start date"] },
  { key: "workMode", label: "Work mode", aliases: ["work location mode", "mode"] },
  { key: "probationEndDate", label: "Probation end", aliases: ["probation end date", "probation ends"] },
  { key: "lastWorkingDate", label: "Last working day", aliases: ["last working date", "exit date", "relieving date"] },
  { key: "gender", label: "Gender", aliases: ["sex"] },
  { key: "dateOfBirth", label: "Date of birth", superAdminOnly: true, aliases: ["dob", "birthday", "birth date"] },
  { key: "githubUsername", label: "GitHub username", aliases: ["github"] },
  { key: "faceVerification", label: "Face verification", aliases: ["face verification required"] },
  { key: "password", label: "Password" }
];

const normalize = (h: string) => h.replace(/^\uFEFF/, "").toLowerCase().replace(/[^a-z0-9]/g, "");
const KEY_BY_HEADER = new Map<string, UserCsvKey>(USER_CSV_COLUMNS.flatMap((c) => [c.key, c.label, ...(c.aliases ?? [])].map((h) => [normalize(h), c.key] as const)));

/** papaparse's transformHeader: a known header becomes its key; an unknown one is kept (and ignored). */
export function userCsvHeaderKey(header: string): string {
  return KEY_BY_HEADER.get(normalize(header)) ?? header.trim();
}

/** The columns this viewer sees in the preview and the sample: no birthday and no account type unless super admin. */
export function userCsvColumns(isSuperAdmin: boolean) {
  return USER_CSV_COLUMNS.filter((c) => isSuperAdmin || !c.superAdminOnly);
}

/** "YYYY-MM-DD" and a day that exists. */
export function isRealIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s && s >= "1900-01-01";
}

/** The preview's quick check of the dates (the server checks everything again). */
export function userCsvDateProblem(row: Partial<Record<string, string>>): string | null {
  const join = row.joinDate?.trim();
  if (join && !isRealIsoDate(join)) return `Join date "${join}" is not a real date (use YYYY-MM-DD)`;
  const probation = row.probationEndDate?.trim();
  if (probation && !isRealIsoDate(probation)) return `Probation end "${probation}" is not a real date (use YYYY-MM-DD)`;
  const lastDay = row.lastWorkingDate?.trim();
  if (lastDay && !isRealIsoDate(lastDay)) return `Last working day "${lastDay}" is not a real date (use YYYY-MM-DD)`;
  const dob = row.dateOfBirth?.trim();
  if (dob && !isRealIsoDate(dob)) return `Date of birth "${dob}" is not a real date (use YYYY-MM-DD)`;
  return null;
}

/**
 * The preview's check of the account type for a NEW account (the server checks again). When the file also updates people, the
 * column is only read for the new ones, which a preview cannot tell apart, so it stays quiet.
 */
export function userCsvAccountTypeProblem(row: Partial<Record<string, string>>, ctx: { isSuperAdmin: boolean; updating: boolean }): string | null {
  const type = row.accountType?.trim().toUpperCase();
  if (!type || type === "EMPLOYEE" || ctx.updating) return null;
  if (type === "SYSTEM") return "System accounts are made by the app and can't be imported";
  if (type !== "EXTERNAL") return `Unknown account type "${row.accountType}". Use ${accountTypeLabels.EMPLOYEE} or ${accountTypeLabels.EXTERNAL}`;
  return ctx.isSuperAdmin ? null : "Only a super admin can add an external account";
}

export function userCsvSample(isSuperAdmin: boolean): string {
  const columns = userCsvColumns(isSuperAdmin).map((c) => c.key);
  const people: Array<Partial<Record<UserCsvKey, string>>> = [
    { name: "Priya Sharma", email: "priya.sharma@example.com", role: "MANAGER", status: "ACTIVE", designation: "Engineering Manager", department: "Engineering", employeeCode: "EMP-1001", phoneNumber: "+919876543210", accountType: "Employee", employmentType: "FULL_TIME", joinDate: "2021-04-01", dateOfBirth: "1990-12-24", githubUsername: "priyasharma", faceVerification: "Workspace default" },
    { name: "Rahul Verma", email: "rahul.verma@example.com", role: "EMPLOYEE", status: "ACTIVE", designation: "Backend Engineer", managerEmail: "priya.sharma@example.com", employeeCode: "EMP-1002", employmentType: "FULL_TIME", joinDate: "2023-01-16", githubUsername: "rahulverma" },
    { name: "Ananya Iyer", email: "ananya.iyer@example.com", role: "EMPLOYEE", designation: "Frontend Engineer", managerEmail: "priya.sharma@example.com", employeeCode: "EMP-1003", employmentType: "INTERN", joinDate: "2026-06-02", faceVerification: "Required" }
  ];
  const cell = (v = "") => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const lines = [
    "# TimeSphere bulk user upload — instructions",
    "# 1. Keep the header row. Headers are matched loosely (case and spaces ignored), and the file you",
    "#    download from the people table (Export) uploads as it is; columns this import does not know",
    "#    (Online, Last login…) are ignored.",
    `# 2. Required: name, email, role. role is one of ${roles.join(", ")} (HR, HR_ADMIN and RECRUITER: super admins only, and only when the plan includes HRMS core).`,
    "# 3. Optional: status (ACTIVE, INACTIVE, PENDING_VERIFICATION; blank = ACTIVE), designation (job title),",
    "#    department (80 characters at most),",
    "#    managerEmail (may name someone else in this same file), employeeCode (unique), phoneNumber",
    "#    (with country code, e.g. +919876543210), employmentType (FULL_TIME, PART_TIME, CONTRACT, INTERN),",
    "#    workSite (a work site's name), joinDate (YYYY-MM-DD), workMode (OFFICE, REMOTE, HYBRID),",
    "#    probationEndDate and lastWorkingDate (YYYY-MM-DD), gender (FEMALE, MALE, OTHER; F and M work too;",
    "#    it decides who can take maternity and paternity leave), githubUsername, faceVerification",
    "#    (Required or Workspace default), password (blank = a random one; they choose their own at first sign-in).",
    ...(isSuperAdmin
      ? [
          "# 4. Super admins only: dateOfBirth (YYYY-MM-DD; colleagues only ever see the day and month) and accountType",
          "#    (Employee or External; blank = Employee). Only employees count in attendance, leave, payroll, HR and reports.",
          "#    System accounts are made by the app and can't be imported."
        ]
      : ["# 4. Birthdays can only be imported by a super admin; a date of birth column is ignored for you."]),
    "# 5. People who already exist: tick “Update people who already exist” to fill in their details from",
    "#    the file. Empty cells leave a field as it is; name, role, status, account type and password are never changed",
    "#    by an import (use Edit). Without the tick, an existing email is reported as an error.",
    "# 6. Lines starting with # are ignored.",
    columns.join(","),
    ...people.map((p) => columns.map((k) => cell(p[k])).join(","))
  ];
  return lines.join("\n") + "\n";
}

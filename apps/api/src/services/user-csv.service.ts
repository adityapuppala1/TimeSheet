/**
 * User Management CSV: the columns, how a header is recognised, how one row is checked, and how one
 * person is written out. Pure — the routes (controllers/user.controller.ts: GET /users/export.csv,
 * POST /users/bulk) do the reading and writing.
 *
 * ONE COLUMN LIST FOR BOTH DIRECTIONS. The export's headers are recognised by the import, so a file
 * downloaded from the people table can be edited and uploaded again. Headers are matched loosely
 * (case, spaces and punctuation ignored, plus a few common names: "Designation" = "Job title",
 * "DOB" = "Date of birth", "Employee ID" = "employeeCode"); a column the import does not know is
 * ignored, never an error — the export carries read-only columns (Online, Last login…) on purpose.
 *
 * THE BIRTHDAY. The birth year is private (celebrations.service.ts): only a super admin may export
 * or import it, the same rule as adminCelebrationFields and PATCH /users/:id. For anyone else the
 * export has no such column, and a value in an uploaded file is dropped with a warning on that row
 * — the rest of the row still goes through.
 *
 * Every check here runs PER ROW and answers with messages, never a throw: one bad date must not
 * block the other 499 people in the file.
 */
import { accountTypeLabels, accountTypes, roles, type AccountType, type RoleName } from "@timesheet/shared";
import { normalizePhoneNumber } from "../utils/phone.js";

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

interface UserCsvField {
  key: UserCsvKey;
  /** The export's header. */
  header: string;
  /** Other headers that mean this column (compared after normalizeHeader). */
  aliases?: string[];
  superAdminOnly?: boolean;
  /** Accepted on upload, never written by the export. */
  importOnly?: boolean;
}

export const USER_CSV_FIELDS: readonly UserCsvField[] = [
  { key: "name", header: "Name", aliases: ["full name"] },
  { key: "email", header: "Email", aliases: ["email address", "e-mail"] },
  { key: "role", header: "Role" },
  { key: "status", header: "Status" },
  { key: "accountType", header: "Account type", aliases: ["account kind"] },
  { key: "designation", header: "Job title", aliases: ["designation", "title"] },
  { key: "department", header: "Department", aliases: ["dept", "team"] },
  { key: "managerEmail", header: "Manager email", aliases: ["reports to email"] },
  { key: "employeeCode", header: "Employee ID", aliases: ["employee code", "employee id", "emp id", "employee number"] },
  { key: "phoneNumber", header: "Phone", aliases: ["phone number", "mobile"] },
  { key: "employmentType", header: "Employment type" },
  { key: "workSite", header: "Work site", aliases: ["site"] },
  { key: "joinDate", header: "Join date", aliases: ["joining date", "date of joining", "start date"] },
  { key: "workMode", header: "Work mode", aliases: ["work location mode", "mode"] },
  { key: "probationEndDate", header: "Probation end", aliases: ["probation end date", "probation ends"] },
  { key: "lastWorkingDate", header: "Last working day", aliases: ["last working date", "exit date", "relieving date"] },
  { key: "gender", header: "Gender", aliases: ["sex"] },
  { key: "dateOfBirth", header: "Date of birth", aliases: ["dob", "birthday", "birth date"], superAdminOnly: true },
  { key: "githubUsername", header: "GitHub username", aliases: ["github"] },
  { key: "faceVerification", header: "Face verification", aliases: ["face verification required"] },
  { key: "password", header: "Password", importOnly: true }
];

export const EMPLOYMENT_TYPES = ["FULL_TIME", "PART_TIME", "CONTRACT", "INTERN"] as const;
export type EmploymentTypeValue = (typeof EMPLOYMENT_TYPES)[number];
export const USER_STATUSES = ["ACTIVE", "INACTIVE", "PENDING_VERIFICATION"] as const;
export type UserStatusValue = (typeof USER_STATUSES)[number];

/** "Join date", "join_date", "JOINDATE" → "joindate". */
export function normalizeHeader(header: string): string {
  return String(header ?? "")
    .replace(/^\uFEFF/, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

const KEY_BY_HEADER = new Map<string, UserCsvKey>(
  USER_CSV_FIELDS.flatMap((f) => [f.key, f.header, ...(f.aliases ?? [])].map((h) => [normalizeHeader(h), f.key] as const))
);

/** The column a header means, or null for one the import ignores. */
export function userCsvKeyFor(header: string): UserCsvKey | null {
  return KEY_BY_HEADER.get(normalizeHeader(header)) ?? null;
}

/** A parsed CSV record (any headers) → the columns the import knows, values trimmed. */
export function mapUserCsvRecord(record: Record<string, unknown>): Partial<Record<UserCsvKey, string>> {
  const out: Partial<Record<UserCsvKey, string>> = {};
  for (const [header, value] of Object.entries(record ?? {})) {
    const key = userCsvKeyFor(header);
    if (!key) continue;
    const text = value === null || value === undefined ? "" : String(value).trim();
    // Two headers for one column (say "Designation" and "Job title"): the first non-empty wins.
    if (!out[key]) out[key] = text;
  }
  return out;
}

/** The export's header row for this viewer. The import ignores the read-only extras. */
export function userCsvHeader(isSuperAdmin: boolean): string[] {
  return [
    "Name",
    "Email",
    "Role",
    "Also grants",
    "Status",
    "Account type",
    "Job title",
    "Department",
    "Manager",
    "Manager email",
    "Employee ID",
    "Phone",
    "Employment type",
    "Work site",
    "Join date",
    "Work mode",
    "Probation end",
    "Last working day",
    "Gender",
    ...(isSuperAdmin ? ["Date of birth"] : []),
    "GitHub username",
    "Face verification",
    "Online",
    "First login",
    "Last login"
  ];
}

const dayKey = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : "");

export interface UserCsvExportPerson {
  name: string;
  email: string;
  role: string;
  alsoGrants: string;
  status: string;
  accountType: AccountType;
  designation: string | null;
  department?: string | null;
  managerName: string | null;
  managerEmail: string | null;
  employeeCode: string | null;
  phoneNumber: string | null;
  employmentType: string | null;
  siteName: string | null;
  joinDate: Date | null;
  workMode?: string | null;
  probationEndDate?: Date | null;
  lastWorkingDate?: Date | null;
  gender?: string | null;
  dateOfBirth?: Date | null;
  githubUsername: string | null;
  faceVerificationRequired: boolean;
  online: boolean;
  firstLoginAt: Date | null;
  lastLoginAt: Date | null;
}

/** One person, in userCsvHeader's order. The birthday only when the viewer is a super admin. */
export function userCsvCells(p: UserCsvExportPerson, isSuperAdmin: boolean): string[] {
  return [
    p.name,
    p.email,
    p.role,
    p.alsoGrants,
    p.status,
    accountTypeLabels[p.accountType] ?? "",
    p.designation ?? "",
    p.department ?? "",
    p.managerName ?? "",
    p.managerEmail ?? "",
    p.employeeCode ?? "",
    p.phoneNumber ?? "",
    p.employmentType ?? "",
    p.siteName ?? "",
    dayKey(p.joinDate),
    p.workMode ?? "",
    dayKey(p.probationEndDate),
    dayKey(p.lastWorkingDate),
    p.gender ?? "",
    ...(isSuperAdmin ? [dayKey(p.dateOfBirth)] : []),
    p.githubUsername ?? "",
    p.faceVerificationRequired ? "Required" : "Workspace default",
    p.online ? "Online" : "Offline",
    p.firstLoginAt ? p.firstLoginAt.toISOString() : "",
    p.lastLoginAt ? p.lastLoginAt.toISOString() : ""
  ];
}

/* ------------------------------------------------------------------ *
 * One uploaded row
 * ------------------------------------------------------------------ */

/** A row that passed: only the fields the file actually filled in. */
export interface UserCsvRow {
  name: string;
  email: string;
  role: RoleName;
  status?: UserStatusValue;
  /** Absent when the file has no such column or cell: a new person is then an employee, an existing one keeps theirs. */
  accountType?: AccountType;
  designation?: string;
  department?: string;
  managerEmail?: string;
  employeeCode?: string;
  phoneNumber?: string;
  employmentType?: EmploymentTypeValue;
  workSite?: string;
  joinDate?: string;
  workMode?: "OFFICE" | "REMOTE" | "HYBRID";
  probationEndDate?: string;
  lastWorkingDate?: string;
  gender?: "FEMALE" | "MALE" | "OTHER";
  dateOfBirth?: string;
  githubUsername?: string;
  faceVerificationRequired?: boolean;
  password?: string;
}

export interface UserCsvCheck {
  row: UserCsvRow | null;
  errors: string[];
  warnings: string[];
}

/** One "@", nothing blank, a dot inside the domain: the same test as /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
 *  written without a backtracking regex. */
export function looksLikeEmail(s: string): boolean {
  if (!s || s.length > 191 || /\s/.test(s)) return false;
  const at = s.indexOf("@");
  if (at < 1 || at !== s.lastIndexOf("@")) return false;
  return s.slice(at + 2, -1).includes(".");
}

/** "YYYY-MM-DD" and a day that exists (no 31 February), from 1900 on. */
export function isRealIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s && s >= "1900-01-01";
}

/** "Team lead", "team-lead", "TEAM_LEAD" → "TEAM_LEAD". */
const enumWord = (s: string) => s.trim().toUpperCase().replace(/[\s-]+/g, "_");

/** 7.6: the spellings HR files use for gender. Anything else is an error, never a guess. */
const GENDER_WORDS: Record<string, "FEMALE" | "MALE" | "OTHER"> = {
  FEMALE: "FEMALE", F: "FEMALE", WOMAN: "FEMALE",
  MALE: "MALE", M: "MALE", MAN: "MALE",
  OTHER: "OTHER", O: "OTHER"
};
const genderWord = (s: string) => GENDER_WORDS[enumWord(s)] ?? null;

const TRUE_WORDS = new Set(["required", "yes", "y", "true", "1", "on"]);
const FALSE_WORDS = new Set(["workspace default", "default", "no", "n", "false", "0", "off", "not required"]);

type CheckCtx = { actorRole: string; today: string; email: string };
type FieldOutcome = { error?: string; warning?: string } | void;

const tooLong = (label: string, max: number) => ({ error: `${label} is too long (${max} characters at most).` });

/** Longest department name (User.department is VARCHAR(80)). */
export const DEPARTMENT_MAX = 80;
/** Longest employee ID (User.employeeCode is VARCHAR(64)). */
export const EMPLOYEE_CODE_MAX = 64;

/**
 * The optional columns, in the order their problems are reported. Each one either writes its
 * cleaned value into the row or says what is wrong with it. An empty cell never reaches these.
 */
const FIELD_CHECKS: ReadonlyArray<[UserCsvKey, (value: string, row: UserCsvRow, ctx: CheckCtx) => FieldOutcome]> = [
  [
    "status",
    (value, row) => {
      const status = enumWord(value);
      if (!(USER_STATUSES as readonly string[]).includes(status)) return { error: `Unknown status "${value}". Use ACTIVE, INACTIVE or PENDING_VERIFICATION.` };
      row.status = status as UserStatusValue;
    }
  ],
  [
    // SYSTEM is read (the export writes it) but never set: user.controller.ts refuses it for a new account.
    "accountType",
    (value, row) => {
      const type = enumWord(value);
      if (!(accountTypes as readonly string[]).includes(type)) return { error: `Unknown account type "${value}". Use Employee or External.` };
      row.accountType = type as AccountType;
    }
  ],
  [
    "designation",
    (value, row) => {
      if (value.length > 120) return tooLong("Job title", 120);
      row.designation = value;
    }
  ],
  [
    "department",
    (value, row) => {
      if (value.length > DEPARTMENT_MAX) return tooLong("Department", DEPARTMENT_MAX);
      row.department = value;
    }
  ],
  [
    "managerEmail",
    (value, row, ctx) => {
      if (!looksLikeEmail(value)) return { error: `Manager email "${value}" is not a valid email address.` };
      if (value.toLowerCase() === ctx.email.toLowerCase()) return { error: "A person cannot be their own manager." };
      row.managerEmail = value;
    }
  ],
  [
    "employeeCode",
    (value, row) => {
      if (value.length > EMPLOYEE_CODE_MAX) return tooLong("Employee ID", EMPLOYEE_CODE_MAX);
      row.employeeCode = value;
    }
  ],
  [
    "phoneNumber",
    (value, row) => {
      const phone = normalizePhoneNumber(value);
      if (!phone.ok) return { error: `Phone: ${phone.message}` };
      row.phoneNumber = phone.e164;
    }
  ],
  [
    "employmentType",
    (value, row) => {
      const type = enumWord(value);
      if (!(EMPLOYMENT_TYPES as readonly string[]).includes(type)) return { error: `Unknown employment type "${value}". Use FULL_TIME, PART_TIME, CONTRACT or INTERN.` };
      row.employmentType = type as EmploymentTypeValue;
    }
  ],
  [
    "workSite",
    (value, row) => {
      if (value.length > 120) return { error: "Work site is too long." };
      row.workSite = value;
    }
  ],
  [
    "joinDate",
    (value, row) => {
      if (!isRealIsoDate(value)) return { error: `Join date "${value}" is not a real date. Use YYYY-MM-DD.` };
      row.joinDate = value;
    }
  ],
  [
    "workMode",
    (value, row) => {
      const mode = enumWord(value);
      if (!["OFFICE", "REMOTE", "HYBRID"].includes(mode)) return { error: `Unknown work mode "${value}". Use OFFICE, REMOTE or HYBRID.` };
      row.workMode = mode as UserCsvRow["workMode"];
    }
  ],
  [
    "probationEndDate",
    (value, row) => {
      if (!isRealIsoDate(value)) return { error: `Probation end "${value}" is not a real date. Use YYYY-MM-DD.` };
      row.probationEndDate = value;
    }
  ],
  [
    "lastWorkingDate",
    (value, row) => {
      if (!isRealIsoDate(value)) return { error: `Last working day "${value}" is not a real date. Use YYYY-MM-DD.` };
      row.lastWorkingDate = value;
    }
  ],
  [
    "gender",
    (value, row) => {
      const gender = genderWord(value);
      if (!gender) return { error: `Unknown gender "${value}". Use FEMALE, MALE or OTHER.` };
      row.gender = gender;
    }
  ],
  [
    "dateOfBirth",
    (value, row, ctx) => {
      if (ctx.actorRole !== "SUPER_ADMIN") return { warning: "Date of birth ignored: only a super admin can set someone's birthday." };
      if (!isRealIsoDate(value)) return { error: `Date of birth "${value}" is not a real date. Use YYYY-MM-DD.` };
      if (value > ctx.today) return { error: "Date of birth cannot be in the future." };
      row.dateOfBirth = value;
    }
  ],
  [
    "githubUsername",
    (value, row) => {
      const login = value.replace(/^@/, "");
      if (login.length > 120) return { error: "GitHub username is too long." };
      if (login) row.githubUsername = login;
    }
  ],
  [
    "faceVerification",
    (value, row) => {
      const word = value.toLowerCase();
      if (TRUE_WORDS.has(word)) row.faceVerificationRequired = true;
      else if (FALSE_WORDS.has(word)) row.faceVerificationRequired = false;
      else return { error: `Face verification "${value}" is not understood. Use "Required" or "Workspace default".` };
    }
  ],
  [
    "password",
    (value, row) => {
      row.password = value;
    }
  ]
];

/** Name, email and role: the three every row must have. */
function requiredProblems(name: string, email: string, rawRole: string, role: string): string[] {
  const errors: string[] = [];
  if (name.length < 2) errors.push("Name is required (at least 2 characters).");
  else if (name.length > 191) errors.push("Name is too long (191 characters at most).");
  if (!looksLikeEmail(email)) errors.push(email ? `"${email}" is not a valid email address.` : "Email is required.");
  if (!role) errors.push("Role is required.");
  else if (!(roles as readonly string[]).includes(role)) errors.push(`Unknown role "${rawRole}". Use one of ${roles.join(", ")}.`);
  return errors;
}

/**
 * Checks one uploaded row. `today` is "YYYY-MM-DD" in the server's zone (a birthday cannot be after
 * it). `actorRole` decides whether a birthday is taken or dropped.
 */
export function checkUserCsvRow(record: Record<string, unknown>, ctx: { actorRole: string; today: string }): UserCsvCheck {
  const v = mapUserCsvRecord(record);
  const name = v.name ?? "";
  const email = v.email ?? "";
  const role = enumWord(v.role ?? "");
  const errors = requiredProblems(name, email, v.role ?? "", role);
  const warnings: string[] = [];
  const row: UserCsvRow = { name, email, role: role as RoleName };
  for (const [key, check] of FIELD_CHECKS) {
    const value = v[key];
    if (!value) continue;
    const outcome = check(value, row, { ...ctx, email });
    if (outcome?.error) errors.push(outcome.error);
    if (outcome?.warning) warnings.push(outcome.warning);
  }
  return { row: errors.length ? null : row, errors, warnings };
}

/** Rows that repeat an email or an employee ID already used higher up in the same file. */
export function duplicateInFile(rows: ReadonlyArray<UserCsvRow | null>): Map<number, string> {
  const out = new Map<number, string>();
  const emails = new Map<string, number>();
  const codes = new Map<string, number>();
  rows.forEach((row, i) => {
    if (!row) return;
    const email = row.email.toLowerCase();
    if (emails.has(email)) out.set(i, `Same email as row ${emails.get(email)! + 1}.`);
    else emails.set(email, i);
    if (row.employeeCode) {
      if (codes.has(row.employeeCode)) out.set(i, `Same employee ID as row ${codes.get(row.employeeCode)! + 1}.`);
      else codes.set(row.employeeCode, i);
    }
  });
  return out;
}

/** The profile fields a row sets (everything but name, email, role, status, account type, password and manager). */
export function profileData(row: UserCsvRow, siteId: string | undefined) {
  const day = (s: string) => new Date(`${s}T00:00:00Z`);
  return {
    ...(row.designation !== undefined ? { designation: row.designation } : {}),
    ...(row.department !== undefined ? { department: row.department } : {}),
    ...(row.githubUsername !== undefined ? { githubUsername: row.githubUsername } : {}),
    ...(row.employeeCode !== undefined ? { employeeCode: row.employeeCode } : {}),
    ...(row.phoneNumber !== undefined ? { phoneNumber: row.phoneNumber } : {}),
    ...(row.employmentType !== undefined ? { employmentType: row.employmentType } : {}),
    ...(siteId !== undefined ? { siteId } : {}),
    ...(row.joinDate !== undefined ? { joinDate: day(row.joinDate) } : {}),
    ...(row.workMode !== undefined ? { workMode: row.workMode } : {}),
    ...(row.probationEndDate !== undefined ? { probationEndDate: day(row.probationEndDate) } : {}),
    ...(row.lastWorkingDate !== undefined ? { lastWorkingDate: day(row.lastWorkingDate) } : {}),
    ...(row.gender !== undefined ? { gender: row.gender } : {}),
    ...(row.dateOfBirth !== undefined ? { dateOfBirth: day(row.dateOfBirth) } : {}),
    ...(row.faceVerificationRequired !== undefined ? { faceVerificationRequired: row.faceVerificationRequired } : {})
  };
}

/* ------------------------------------------------------------------ *
 * The same rules for the edit and invite dialogs
 * ------------------------------------------------------------------ */

type ProfileFieldKey = "department" | "employeeCode" | "phoneNumber";
const PROFILE_FIELD_KEYS: readonly ProfileFieldKey[] = ["department", "employeeCode", "phoneNumber"];

/**
 * POST /users and PATCH /users/:id: department, employee ID and phone, checked by the CSV's own
 * rules above (so a value the dialog accepts is one an upload would too). Only keys present in
 * `body` come back; null, "" or whitespace clears the field (null). Values are trimmed and the
 * phone normalised to E.164. Uniqueness of the employee ID is the caller's job (it needs the DB).
 */
export function cleanProfileFields(body: Partial<Record<ProfileFieldKey, unknown>>): {
  data: Partial<Record<ProfileFieldKey, string | null>>;
  errors: string[];
} {
  const data: Partial<Record<ProfileFieldKey, string | null>> = {};
  const errors: string[] = [];
  for (const key of PROFILE_FIELD_KEYS) {
    if (!(key in body)) continue;
    const raw = body[key];
    const value = raw === null || raw === undefined ? "" : String(raw).trim();
    if (!value) {
      data[key] = null;
      continue;
    }
    const check = FIELD_CHECKS.find(([k]) => k === key)![1];
    const row = {} as UserCsvRow;
    const outcome = check(value, row, { actorRole: "", today: "", email: "" });
    if (outcome?.error) errors.push(outcome.error);
    else data[key] = row[key] ?? null;
  }
  return { data, errors };
}

import type { RoleName } from "@timesheet/shared";

/**
 * Column order for the Email channels matrix: least-privileged first, so the two columns an
 * admin most often wants to clear (Manager, Super Admin — the roles that approve time rather
 * than log it) sit next to each other on the right. Deliberately NOT `roles` from @timesheet/
 * shared, which is ordered by descending privilege for permission checks. Must cover every shared
 * role (tests/unit/hr-roles-web.test.ts): the API's role-mute validation is z.enum(roles).
 */
export const MATRIX_ROLES: ReadonlyArray<{ role: RoleName; label: string; short: string }> = [
  { role: "EMPLOYEE", label: "Employee", short: "Emp" },
  { role: "RECRUITER", label: "Recruiter", short: "Rec" },
  { role: "TEAM_LEAD", label: "Team Leader", short: "TL" },
  { role: "MANAGER", label: "Manager", short: "Mgr" },
  { role: "HR", label: "HR", short: "HR" },
  { role: "HR_ADMIN", label: "HR Admin", short: "HRA" },
  { role: "ADMIN", label: "Admin", short: "Adm" },
  { role: "SUPER_ADMIN", label: "Super Admin", short: "SA" }
];

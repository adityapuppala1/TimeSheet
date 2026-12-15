/**
 * The web's role lists must cover the HR roles: the email matrix, the CSV template, the org chart
 * and the probation views. Each is a hand-kept list that silently went stale before.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { roles } from "@timesheet/shared";
import { describe, expect, it } from "vitest";
import { canManageProbation } from "../../src/lib/attendance-analytics";
import { userCsvSample } from "../../src/lib/user-csv";
import { MATRIX_ROLES } from "../../src/utils/email-matrix-roles";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

describe("HR roles on the web", () => {
  it("the email matrix has a column for every shared role", () => {
    expect(new Set(MATRIX_ROLES.map((c) => c.role))).toEqual(new Set(roles));
    expect(MATRIX_ROLES.find((c) => c.role === "HR_ADMIN")?.label).toBe("HR Admin");
  });

  it("the CSV template lists every role", () => {
    const text = userCsvSample(true);
    for (const r of roles) expect(text).toContain(r);
  });

  it("the org chart styles and legend cover every role", () => {
    const src = read("../../src/components/OrgChartTree.tsx");
    expect(src).toMatch(/\n\s+HR_ADMIN: \{/);
    expect(src).toMatch(/\n\s+HR: \{/);
    expect(src).toContain("roles.map(");
  });

  it("the probation views are open to HR as well as admins", () => {
    expect(canManageProbation({ role: "HR", permissions: ["hr:manage"] })).toBe(true);
    expect(canManageProbation({ role: "HR_ADMIN", permissions: ["hr:manage"] })).toBe(true);
    expect(canManageProbation({ role: "HR", permissions: ["hr:view"] })).toBe(false);
    expect(read("../../src/pages/Attendance.tsx")).toContain("canManageProbation");
  });
});

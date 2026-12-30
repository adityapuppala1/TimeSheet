/**
 * HRMS phase 1a, Task 1: the HR and HR_ADMIN roles and the `hr:*` permission keys. Programme phase 3 added RECRUITER and hr:hiring in a
 * migration of its own (LATER).
 *
 * WHY THREE SOURCES ARE PINNED AGAINST EACH OTHER: the grants live in two places that never meet at
 * runtime. `prisma/seed.ts` writes them on a FRESH install only (it is a one-time bootstrap that
 * never runs on upgrade), and `20261214100000_hrms_roles/migration.sql` writes them on every
 * EXISTING install. A key granted in one and not the other is a workspace that behaves differently
 * depending on when it was created, and nobody would notice until an HR user hit a 403 (or an ADMIN
 * did not). So the migration's grants are parsed and compared with `tenantRoleGrants()`, and the
 * Prisma enum is compared with the shared `roles` list.
 *
 * Separation of duties (spec C3): ADMIN gets every key EXCEPT the `hr:*` ones. An `hr:*` key reaching
 * ADMIN, MANAGER, TEAM_LEAD or EMPLOYEE through either path is the failure these tests exist for.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { HR_PERMISSIONS, isHrPermission, permissions, roles, type RoleName } from "@timesheet/shared";
import { isRerunnable } from "../../scripts/lib/migration-recovery.js";

const { tenantRoleGrants } = await import("../../prisma/seed.js");

const NAME = "20261214100000_hrms_roles";
const LATER = "20261227100000_hrms_hiring";
/** The keys the first migration knew. */
const FIRST_KEYS = HR_PERMISSIONS.filter((k) => k !== permissions.HR_HIRING && k !== permissions.HR_PAY && k !== permissions.HR_BENEFITS);
const PAY = "20270101100000_hrms_exits_pay";
const BENEFITS = "20270215100000_hr_benefits";
const MIGRATIONS_DIR = path.resolve(fileURLToPath(new URL("../../prisma/migrations", import.meta.url)));
const BASELINE = ["timesheets:write", "tickets:view", "tickets:write", "changes:write"];

/** Lower-cased, `--` comments stripped (they describe the very SQL being matched). Read lazily so a
 *  missing file fails these tests by name rather than the whole suite at collection. */
const code = (name = NAME) =>
  readFileSync(path.join(MIGRATIONS_DIR, name, "migration.sql"), "utf8")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .toLowerCase();

/** Every `p.`key` = ''<k>'' and r.name in (<list>)` grant in the migration, as key -> roles. */
function migrationGrants(name = NAME): Map<string, Set<string>> {
  const grants = new Map<string, Set<string>>();
  for (const match of code(name).matchAll(/p\.`key`\s*=\s*''([a-z:_]+)''\s+and\s+r\.name\s+in\s*\(([^)]*)\)/g)) {
    const names = [...match[2].matchAll(/''([a-z_]+)''/g)].map((m) => m[1].toUpperCase());
    const set = grants.get(match[1]) ?? new Set<string>();
    for (const name of names) set.add(name);
    grants.set(match[1], set);
  }
  return grants;
}

describe("tenantRoleGrants (prisma/seed.ts)", () => {
  it("gives SUPER_ADMIN every key, hr:* included", () => {
    expect(new Set(tenantRoleGrants().SUPER_ADMIN)).toEqual(new Set(Object.values(permissions)));
  });

  it("gives ADMIN every key except the hr:* ones (separation of duties)", () => {
    expect(new Set(tenantRoleGrants().ADMIN)).toEqual(new Set(Object.values(permissions).filter((k) => !isHrPermission(k))));
  });

  it("gives HR the EMPLOYEE baseline plus view, manage, payroll and documents:sensitive", () => {
    const g = tenantRoleGrants();
    expect(new Set(g.EMPLOYEE)).toEqual(new Set(BASELINE));
    expect(new Set(g.HR)).toEqual(new Set([...BASELINE, "hr:view", "hr:manage", "hr:payroll", "hr:documents:sensitive"]));
  });

  it("gives HR_ADMIN the EMPLOYEE baseline plus all ten hr:* keys", () => {
    expect(HR_PERMISSIONS).toHaveLength(10);
    expect(new Set(tenantRoleGrants().HR_ADMIN)).toEqual(new Set([...BASELINE, ...HR_PERMISSIONS]));
  });

  it("gives MANAGER, TEAM_LEAD and EMPLOYEE no hr:* key", () => {
    const g = tenantRoleGrants();
    for (const role of ["MANAGER", "TEAM_LEAD", "EMPLOYEE"] as const) {
      expect(g[role].some(isHrPermission), `${role} holds an hr:* key`).toBe(false);
    }
  });

  it("gives RECRUITER the EMPLOYEE baseline and hr:hiring, and nothing else of HR", () => {
    expect(new Set(tenantRoleGrants().RECRUITER)).toEqual(new Set([...BASELINE, permissions.HR_HIRING]));
  });

  it("has a grant list for every role in the shared roles list", () => {
    expect(Object.keys(tenantRoleGrants()).sort()).toEqual([...roles].sort());
  });
});

describe(`migration ${NAME}`, () => {
  it("is marked @rerunnable", () => expect(isRerunnable(MIGRATIONS_DIR, NAME)).toBe(true));

  it("widens BOTH Role.name and JoinRequest.roleGranted, appending HR and HR_ADMIN after the five existing values", () => {
    expect(code()).toMatch(/modify `name` enum\(''super_admin'', ''admin'', ''manager'', ''team_lead'', ''employee'', ''hr'', ''hr_admin''\) not null/);
    expect(code()).toMatch(/modify `rolegranted` enum\(''super_admin'', ''admin'', ''manager'', ''team_lead'', ''employee'', ''hr'', ''hr_admin''\) null/);
  });

  it("guards each MODIFY on information_schema.COLUMNS.COLUMN_TYPE already containing 'HR_ADMIN'", () => {
    expect(code().match(/column_type like '%''hr_admin''%'/g)?.length).toBe(2);
  });

  // Never INSERT IGNORE: it turns an enum value the column does not carry (a MODIFY that did not land)
  // into a warning and a stored '' Role row. INSERT ... SELECT ... WHERE NOT EXISTS fails loudly
  // instead, and is still idempotent (20260817150000_v8_phase1_goals is the house form).
  it("uses no INSERT IGNORE anywhere", () => {
    expect(code()).not.toMatch(/insert\s+ignore/);
  });

  it("inserts the two Role rows with INSERT ... SELECT ... WHERE NOT EXISTS", () => {
    for (const [name, description] of [["hr", "hr"], ["hr_admin", "hr admin"]]) {
      expect(code(), `Role row for ${name}`).toContain(
        `insert into \`role\` (\`id\`, \`name\`, \`description\`) select uuid(), ''${name}'', ''${description}'' where not exists (select 1 from \`role\` where \`name\` = ''${name}'')`
      );
    }
  });

  it("inserts the seven Permission rows with INSERT ... SELECT ... WHERE NOT EXISTS", () => {
    for (const key of FIRST_KEYS) {
      expect(code(), `Permission row for ${key}`).toContain(
        `insert into \`permission\` (\`id\`, \`key\`, \`description\`) select uuid(), ''${key}'', ''${key}'' where not exists (select 1 from \`permission\` where \`key\` = ''${key}'')`
      );
    }
  });

  it("guards every RolePermission grant with NOT EXISTS on the composite key", () => {
    const grants = code().match(/insert into `rolepermission`[^;]*/g) ?? [];
    expect(grants.length).toBe(11);
    for (const grant of grants) {
      expect(grant).toMatch(/and not exists \(select 1 from `rolepermission` rp where rp\.`roleid` = r\.`id` and rp\.`permissionid` = p\.`id`\)/);
    }
  });

  it("grants each key to exactly the roles among SUPER_ADMIN, HR and HR_ADMIN that the seed does", () => {
    const parsed = migrationGrants();
    const seed = tenantRoleGrants();
    const targets: RoleName[] = ["SUPER_ADMIN", "HR", "HR_ADMIN"];
    for (const key of [...FIRST_KEYS, ...BASELINE]) {
      const expected = new Set(targets.filter((role) => (seed[role] as string[]).includes(key)));
      const actual = new Set([...(parsed.get(key) ?? [])].filter((role) => (targets as string[]).includes(role)));
      expect(actual, `roles granted ${key}`).toEqual(expected);
    }
  });

  it("never grants an hr:* key to ADMIN, MANAGER, TEAM_LEAD or EMPLOYEE", () => {
    const parsed = migrationGrants();
    for (const key of FIRST_KEYS) expect(parsed.has(key), `no grant statement for ${key}`).toBe(true);
    for (const [key, names] of parsed) {
      if (!isHrPermission(key)) continue;
      for (const forbidden of ["ADMIN", "MANAGER", "TEAM_LEAD", "EMPLOYEE"]) {
        expect(names.has(forbidden), `${key} granted to ${forbidden}`).toBe(false);
      }
    }
  });
});

describe(`migration ${LATER}: RECRUITER and hr:hiring`, () => {
  it("appends RECRUITER to both columns that store a role", () => {
    const list = `enum(${["super_admin", "admin", "manager", "team_lead", "employee", "hr", "hr_admin", "recruiter"].map((r) => `''${r}''`).join(", ")})`;
    expect(code(LATER)).toContain(`modify \`name\` ${list} not null`);
    expect(code(LATER)).toContain(`modify \`rolegranted\` ${list} null`);
  });

  it("grants hr:hiring, and RECRUITER its keys, exactly as the seed does", () => {
    const parsed = migrationGrants(LATER);
    const seed = tenantRoleGrants();
    const holders = (key: string) => roles.filter((role) => (seed[role] as string[]).includes(key));
    expect(parsed.get(permissions.HR_HIRING)).toEqual(new Set(holders(permissions.HR_HIRING)));
    for (const key of BASELINE) expect(parsed.get(key), key).toEqual(new Set(["RECRUITER"]));
    expect([...parsed.keys()].sort()).toEqual([permissions.HR_HIRING, ...BASELINE].sort());
  });
});

describe(`migration ${PAY}: hr:pay`, () => {
  it("adds the key and grants it exactly as the seed does", () => {
    const seed = tenantRoleGrants();
    expect([...migrationGrants(PAY)]).toEqual([[permissions.HR_PAY, new Set(roles.filter((role) => (seed[role] as string[]).includes(permissions.HR_PAY)))]]);
    expect(new Set(roles.filter((role) => (seed[role] as string[]).includes(permissions.HR_PAY)))).toEqual(new Set(["SUPER_ADMIN", "HR_ADMIN"]));
  });
});

describe(`migration ${BENEFITS}: hr:benefits`, () => {
  it("adds the key and grants it exactly as the seed does", () => {
    const seed = tenantRoleGrants();
    expect([...migrationGrants(BENEFITS)]).toEqual([[permissions.HR_BENEFITS, new Set(roles.filter((role) => (seed[role] as string[]).includes(permissions.HR_BENEFITS)))]]);
    expect(new Set(roles.filter((role) => (seed[role] as string[]).includes(permissions.HR_BENEFITS)))).toEqual(new Set(["SUPER_ADMIN", "HR_ADMIN"]));
  });
});

describe("prisma enum RoleName", () => {
  it("declares exactly the shared roles", () => {
    const schema = readFileSync(fileURLToPath(new URL("../../prisma/schema.prisma", import.meta.url)), "utf8");
    const block = schema.match(/enum RoleName \{([^}]*)\}/);
    expect(block, "enum RoleName not found").not.toBeNull();
    const values = block![1]
      .split("\n")
      .map((line) => line.replace(/\/\/.*$/, "").trim())
      .filter(Boolean);
    expect(new Set(values)).toEqual(new Set(roles));
  });
});

describe("probation roles follow the seeded hr:manage grant (plan 5 D5: permission keys, not role names)", () => {
  const hrManageHolders = () =>
    Object.entries(tenantRoleGrants())
      .filter(([, keys]) => keys.includes(permissions.HR_MANAGE))
      .map(([role]) => role)
      .sort();

  it("probation managers are the admin roles plus the hr:manage holders seeded by tenantRoleGrants", async () => {
    const { mayManageProbation } = await import("../../src/services/hr-probation/probation-access.js");
    const { assertProbationActor, ...rest } = await import("../../src/services/probation.service.js");
    const grants = tenantRoleGrants();
    const managers = Object.entries(grants)
      .filter(([role, keys]) => mayManageProbation({ role, permissions: keys }))
      .map(([role]) => role)
      .sort();
    expect(managers).toEqual([...new Set([...hrManageHolders(), "ADMIN", "SUPER_ADMIN"])].sort());
    // The service gate is the same rule, and a role NAME alone never qualifies (a custom "HR" with no hr:manage).
    for (const [role, keys] of Object.entries(grants)) {
      if (managers.includes(role)) expect(() => assertProbationActor({ role, permissions: keys })).not.toThrow();
      else expect(() => assertProbationActor({ role, permissions: keys })).toThrow(/manage probation/);
    }
    expect(() => assertProbationActor({ role: "HR", permissions: [] })).toThrow(/manage probation/);
    // The role-name sets are gone.
    expect(rest).not.toHaveProperty("PROBATION_MANAGER_ROLES");
    expect(rest).not.toHaveProperty("assertProbationRole");
  });

  it("the probation reminder fallback is the hr:manage + hr:view holders", async () => {
    const { HR_DIGEST_ROLE } = await import("../../src/services/hr-recipients.js");
    const probation = await import("../../src/services/probation.service.js");
    expect(probation).not.toHaveProperty("PROBATION_REMINDER_FALLBACK_ROLES");
    // The digest rule (one role granting both keys) names keys, never roles...
    const rule = JSON.stringify(HR_DIGEST_ROLE);
    expect(rule).toContain(`"key":"${permissions.HR_MANAGE}"`);
    expect(rule).toContain(`"key":"${permissions.HR_VIEW}"`);
    expect(rule).not.toMatch(/"name"/);
    // ...and with the seeded grants it reaches exactly the hr:manage holders (each also holds hr:view), never ADMIN.
    const both = Object.entries(tenantRoleGrants())
      .filter(([, keys]) => keys.includes(permissions.HR_MANAGE) && keys.includes(permissions.HR_VIEW))
      .map(([role]) => role)
      .sort();
    expect(both).toEqual(hrManageHolders());
    expect(both).not.toContain("ADMIN");
  });
});

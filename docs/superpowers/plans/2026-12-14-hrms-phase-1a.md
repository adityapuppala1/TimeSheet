# HRMS Phase 1a (Foundations) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add the HR and HR_ADMIN roles, the `hr:*` permission keys, the HRMS plan entitlements, the grant and act-on authority rules, a per-workspace `HrmsSettings` switch with `/api/hr/settings` and `/api/hr/status`, the HR mail and audit confidentiality rules, and a People nav shell. No HR data features yet.

**Architecture:** Roles stay a fixed enum. Every new capability is a permission key granted by the seed (fresh installs) AND by idempotent tenant-migration SQL (upgrades). Plan entitlements follow the six-places rule plus `OVERRIDABLE_FEATURES` and a guarded control migration. One small API module (`hrms-settings.service.ts` + `hrms.controller.ts` under `/api/hr`) owns the workspace switch and the entitlement-aware status. The web gates the People nav from that status.

**Tech Stack:** Express + TypeScript + Prisma/MySQL (tenant DB + control DB), Vitest + supertest, React + React Query + Tailwind/shadcn, `@timesheet/shared`.

**Spec:** `docs/superpowers/specs/2026-12-14-hrms-design.md`. Section 6 overrides sections 3 and 4. Background: `docs/superpowers/specs/2026-12-14-hrms-research.md`. Executors read both, plus `AGENTS.md`.

## Global Constraints

- Branch `V30-hrms`. Commit after each task, local only. Never push, merge or tag. No attribution lines in commit messages.
- After ANY change under `packages/shared/src`, run `npm run build -w packages/shared` before the API or web tests.
- The tenant seed (`apps/api/prisma/seed.ts`) never runs on upgrade. Every permission key or grant change lands in BOTH the seed and the tenant migration SQL, and a test pins that they agree (C3).
- Tenant migrations follow `apps/api/prisma/migrations/20261213100000_hr_policies/migration.sql`: a `-- @rerunnable` header, every DDL behind an `information_schema` check + `PREPARE/EXECUTE/DEALLOCATE PREPARE`, `CREATE TABLE IF NOT EXISTS`, inserts as `INSERT IGNORE`, no `ADD COLUMN IF NOT EXISTS` (MySQL rejects it), and `) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;` on new tables. `apps/api/tests/unit/migration-portability.test.ts` must stay green.
- Control migrations follow `apps/api/prisma/control/migrations/20261213100000_hr_policies_entitlement/migration.sql`: canonical `PlanTierLimit` casing, plain `ALTER TABLE … ADD COLUMN`, then guarded `UPDATE … WHERE tier = … AND <still default>`. The values mirror `PLAN_TIER_LIMITS`.
- Entitlement values (spec 3.10, copied): `hrmsCoreEnabled`, `hrmsDocumentsEnabled`, `hrmsOnboardingEnabled` = TEAM and ENTERPRISE; `hrmsOffboardingEnabled`, `hrmsPayrollEnabled` = ENTERPRISE; `hrDocumentStorageMb` = STARTER 0, TEAM 2048, ENTERPRISE 20480. Payroll also requires Attendance.
- Grants (C3, S5, S8): HR = EMPLOYEE baseline + `hr:view`, `hr:manage`, `hr:payroll`, `hr:documents:sensitive`. HR_ADMIN = EMPLOYEE baseline + all seven `hr:*`. SUPER_ADMIN = everything. ADMIN = everything EXCEPT `hr:*`. MANAGER, TEAM_LEAD, EMPLOYEE: no `hr:*`. The EMPLOYEE baseline today is `timesheets:write`, `tickets:view`, `tickets:write`, `changes:write`.
- Grant rule (spec 3.1 + C2): HR_ADMIN is granted by SUPER_ADMIN only; HR by SUPER_ADMIN or HR_ADMIN (an ADMIN may NOT grant HR: that is the separation of duties; HR_ADMIN holds no `users:manage`, so in practice only a SUPER_ADMIN reaches the grant routes); nobody grants HR or HR_ADMIN to themselves; both need `hrmsCoreEnabled`. Re-sending a role the target already holds is not a grant.
- `validate()` discards its parse (memory note): handlers receive the raw body. Parse with zod inside the service.
- Prefer permission keys over role-name checks. New `/api/hr/*` routes pass on the key OR `role === "SUPER_ADMIN"`.
- HR mail carries no confidential values, and every `hr.*` notification category is exempt from the super-admin audit BCC.
- React Query keys start with `["hr", ...]`. UI product name: "People (HR)". Platform console labels say "HRMS core" and the hints say "Requires HRMS core."
- Do not start servers. Nothing in this plan sends mail (all mail paths are mocked in tests). Run the API, web and lint gates one after another, never in parallel.
- No ship surfaces in 1a (VERSION, CHANGELOG, help articles text, landing, deck, API.md): that is phase 8.
- Reviewer model per task: security-critical tasks get an Opus implementer and an Opus review; the others Sonnet.

## Review Focus

1. **The edit dialog echoes held roles.** A super admin saving an existing HR_ADMIN holder's name (or their own) sends `role` and `roles` back unchanged; after a plan downgrade it must still save. Pinned in Task 3 (`re-sending roles an account already holds is not a grant…`).
2. **An ADMIN reaches an HR account through a side door.** Bulk actions, CSV "update existing", force-logout and reset-password must all refuse or skip HR and HR_ADMIN holders, not just PATCH. Pinned in Task 3.
3. **A plan downgrade after HRMS was switched on.** The status says not enabled (nav hides), settings stay readable, and saving other fields with `enabled` still `true` is allowed; only a false-to-true switch is refused. Pinned in Task 6.
4. **Bad JSON already in `HrmsSettings`** (null, a string, an object where an array belongs). GET returns defaults and never 500s. Pinned in Task 6.
5. **The audit filter is bypassed by asking precisely.** `?action=hr.probation_extended` from an ADMIN, or the Ask AI `audit_log` tool with `action: "hr."`, returns nothing. Pinned in Task 4.

---

## File map

| File | Responsibility | Task |
|---|---|---|
| `packages/shared/src/index.ts` | `roles`, `permissions`, `HR_ROLES`, `HR_PERMISSIONS`, `PlanTierLimits` + `PLAN_TIER_LIMITS` | 1, 2 |
| `packages/shared/src/hrms.ts` (new) | `HrmsModule`, `HrmsStatus`, `HrmsSettingsView`, `canViewHrms`, `canConfigureHrms` (types and pure helpers, type-only imports from `./index.js`) | 6 |
| `packages/shared/src/help-articles.ts` | HR roles see what EMPLOYEE sees | 1 |
| `apps/api/prisma/schema.prisma` | `RoleName` enum; `HrmsSettings` model | 1, 6 |
| `apps/api/prisma/seed.ts` | exported `tenantRoleGrants()` | 1 |
| `apps/api/prisma/migrations/20261214100000_hrms_roles/` | enum widening (2 columns), Role rows, Permission rows, grants | 1 |
| `apps/api/prisma/migrations/20261214110000_hrms_settings/` | `HrmsSettings` table | 6 |
| `apps/api/prisma/control/schema.prisma`, `control/migrations/20261214100000_hrms_entitlements/` | six entitlement columns + guarded UPDATEs | 2 |
| `apps/api/src/services/plan-limits.service.ts`, `utils/feature-overrides.ts`, `controllers/platform-admin.controller.ts`, `apps/web/src/services/platform-admin-api.ts` | the entitlement surfaces | 2 |
| `apps/api/src/services/user-authority.service.ts` | grant and act-on rules | 3 |
| `apps/api/src/controllers/user.controller.ts`, `services/join-request.service.ts` | call sites | 3 |
| `apps/api/src/utils/hr-audit-visibility.ts` (new), `controllers/audit.controller.ts`, `services/ai-chat-admin-tools.ts` | `hr.*` audit filter | 4 |
| `apps/api/src/services/notify.service.ts`, `services/probation.service.ts` | `hr.probation` category, BCC exemption | 5 |
| `apps/api/src/services/hrms-settings.service.ts` (new), `controllers/hrms.controller.ts` (new), `app.ts` | settings + status API | 6 |
| `apps/web/src/services/hr-api.ts` (new), `lib/use-hrms.ts` (new) | web client + hook | 7 |
| `apps/web/src/utils/user-admin.ts`, `utils/join-requests.ts`, `utils/email-matrix-roles.ts` (new), `pages/AdminPages.tsx`, `pages/JoinRequestsPanel.tsx`, `lib/user-csv.ts`, `components/OrgChartTree.tsx`, `pages/WorkspaceSettings.tsx` | role pickers and labels | 7 |
| `apps/web/src/lib/hrms-settings-rows.ts` (new), `pages/settings/HrmsSettingsCard.tsx` (new), `pages/People.tsx` (new), `components/Sidebar.tsx`, `App.tsx`, `utils/settings-tabs.ts` | settings tab, People nav, placeholder pages | 8 |

---

### Task 1: HR roles, `hr:*` permission keys, seed grants and the roles migration

**SECURITY-CRITICAL. Implementer: Opus. Review: Opus.**

**Files:**
- Modify: `packages/shared/src/index.ts:34` (`roles`), `:54-103` (`permissions` map; add an HRMS block with the same "seed never runs on upgrade" comment the V6/goals/changes blocks carry), after `:105` (new exports)
- Modify: `packages/shared/src/help-articles.ts:1899-1901` (`helpArticleVisible`)
- Modify: `apps/api/prisma/schema.prisma:9-15` (`enum RoleName`)
- Modify: `apps/api/prisma/seed.ts:216-285` (extract the grants map)
- Create: `apps/api/prisma/migrations/20261214100000_hrms_roles/migration.sql`
- Modify: `apps/api/tests/helpers/fake-user-directory.ts:15-21` (`ROLE_IDS`: add `HR: "role-hr"`, `HR_ADMIN: "role-hradmin"`)
- Create: `apps/api/tests/unit/hrms-roles.test.ts`
- Modify: `apps/api/tests/unit/help-articles.test.ts:48-72`

**Interfaces:**
- Produces (shared):
  - `roles = ["SUPER_ADMIN", "ADMIN", "HR_ADMIN", "HR", "MANAGER", "TEAM_LEAD", "EMPLOYEE"] as const` (descending privilege; `resolveHeldRoles` sorts by it).
  - `permissions.HR_VIEW = "hr:view"`, `HR_MANAGE = "hr:manage"`, `HR_APPROVE = "hr:approve"`, `HR_SENSITIVE_VIEW = "hr:sensitive:view"`, `HR_DOCUMENTS_SENSITIVE = "hr:documents:sensitive"`, `HR_CONFIG = "hr:config"`, `HR_PAYROLL = "hr:payroll"`.
  - `export const HR_ROLES = ["HR", "HR_ADMIN"] as const;` `export type HrRoleName = (typeof HR_ROLES)[number];` `export function isHrRole(role: string): role is HrRoleName;`
  - `export const HR_PERMISSIONS: readonly Permission[]` (the seven, map order). `export function isHrPermission(key: string): boolean` (`key.startsWith("hr:")`).
- Produces (API): `export function tenantRoleGrants(): Record<RoleName, Permission[]>` in `apps/api/prisma/seed.ts`; `seedTenant` uses it unchanged in behaviour for the five existing roles.

- [ ] **Step 1: Write the failing tests** in `apps/api/tests/unit/hrms-roles.test.ts`. Reuse the comment-stripping, lower-casing loader shape from `user-role-rows-on-create.test.ts:120-130` and `isRerunnable` from `../../scripts/lib/migration-recovery.js`.

```ts
const NAME = "20261214100000_hrms_roles";
const BASELINE = ["timesheets:write", "tickets:view", "tickets:write", "changes:write"];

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
  it("gives HR_ADMIN the EMPLOYEE baseline plus all seven hr:* keys", () => {
    expect(new Set(tenantRoleGrants().HR_ADMIN)).toEqual(new Set([...BASELINE, ...HR_PERMISSIONS]));
  });
  it("gives MANAGER, TEAM_LEAD and EMPLOYEE no hr:* key", () => { /* each .some(isHrPermission) === false */ });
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
  it("inserts the two Role rows and the seven Permission rows with INSERT IGNORE", () => { /* both statements, all 7 keys present */ });
  it("grants each key to exactly the roles among SUPER_ADMIN, HR and HR_ADMIN that the seed does", () => {
    // parse every  p.`key` = ''<k>'' and r.name in (<list>)  into Map<key, Set<role>>
    // expected: for k in [...HR_PERMISSIONS, ...BASELINE], the roles R in {SUPER_ADMIN, HR, HR_ADMIN} with k in tenantRoleGrants()[R]
  });
  it("never grants an hr:* key to ADMIN, MANAGER, TEAM_LEAD or EMPLOYEE", () => { /* no parsed hr:* entry names those roles */ });
});

describe("prisma enum RoleName", () => {
  it("declares exactly the shared roles", () => { /* read schema.prisma, slice the enum RoleName { } block, compare as sets */ });
});
```

In `help-articles.test.ts`: add `"HR", "HR_ADMIN"` to the role loop at `:70`, and add:

```ts
it("shows HR and HR_ADMIN every article an EMPLOYEE sees, and none of the super-admin SOPs", () => {
  const employee = visibleHelpArticles("EMPLOYEE").map((a) => a.id);
  for (const role of ["HR", "HR_ADMIN"] as const) {
    const ids = visibleHelpArticles(role).map((a) => a.id);
    expect(ids).toEqual(expect.arrayContaining(employee));
    for (const gated of ["ai-settings", "sso-setup", "install-sop", "platform-admin", "billing-plans"]) expect(ids).not.toContain(gated);
  }
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/api -- tests/unit/hrms-roles.test.ts tests/unit/help-articles.test.ts`
Expected: FAIL (`tenantRoleGrants` not exported; migration file missing; `"HR"` not a `RoleName`).

- [ ] **Step 3: Implement the shared keys and help visibility**
  - `roles`, the `permissions` block, `HR_ROLES`, `isHrRole`, `HR_PERMISSIONS`, `isHrPermission` as in Interfaces.
  - `helpArticleVisible`: `!article.roles || article.roles.includes(role) || ((role === "HR" || role === "HR_ADMIN") && article.roles.includes("EMPLOYEE"))`. Inline the two names: `help-articles.ts` may import only TYPES from `./index.js`, because `index.ts` re-exports it (a value import is an ESM cycle). Comment why: HR staff carry the EMPLOYEE baseline (S8).

- [ ] **Step 4: Implement the Prisma enum and the seed**
  - `enum RoleName { SUPER_ADMIN ADMIN MANAGER TEAM_LEAD EMPLOYEE HR HR_ADMIN }`: appended, so MySQL keeps the stored index of every existing value. The shared `roles` order is privilege order and deliberately differs.
  - `tenantRoleGrants()`: the existing literal and the `CHANGES_*` pushes, then `ADMIN: Object.values(permissions).filter((k) => !isHrPermission(k))`, `HR: [...EMPLOYEE, HR_VIEW, HR_MANAGE, HR_PAYROLL, HR_DOCUMENTS_SENSITIVE]`, `HR_ADMIN: [...EMPLOYEE, ...HR_PERMISSIONS]`. Built after the EMPLOYEE push so the baseline includes `changes:write`. Update the "mirrored by idempotent SQL" comment to name `20261214100000_hrms_roles`. `seedTenant` loops over `Object.entries(tenantRoleGrants())`; the description stays `name.replace("_", " ")`.

- [ ] **Step 5: Write the migration** `20261214100000_hrms_roles/migration.sql`, in this order:
  1. Header comment (what, why: C3/C4, "the seed never runs on upgrade") and `-- @rerunnable`.
  2. For `Role`.`name`, then `JoinRequest`.`roleGranted`: `SET @done := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '<t>' AND COLUMN_NAME = '<c>' AND COLUMN_TYPE LIKE '%''HR_ADMIN''%');` then a PREPARE'd `ALTER TABLE ... MODIFY ...` when `@done = 0`. `Role.name` is `NOT NULL`, `roleGranted` is `NULL` (both as in `20261002100000_join_requests`).
  3. `@has_role`, `@has_perm`, `@has_rp` table guards (as `20260819160000_change_management/migration.sql:147-150`).
  4. PREPARE'd `INSERT IGNORE INTO \`Role\` (\`id\`, \`name\`, \`description\`) VALUES (UUID(), ''HR'', ''HR''), (UUID(), ''HR_ADMIN'', ''HR ADMIN'')`.
  5. PREPARE'd `INSERT IGNORE INTO \`Permission\`` for the seven keys (`description` = key, like the seed).
  6. One PREPARE'd `INSERT IGNORE INTO \`RolePermission\` (\`roleId\`, \`permissionId\`) SELECT r.id, p.id FROM \`Role\` r CROSS JOIN \`Permission\` p WHERE p.\`key\` = ''<key>'' AND r.name IN (...)` per key, the shape `change_management` uses: `hr:view`, `hr:manage`, `hr:payroll`, `hr:documents:sensitive` to `SUPER_ADMIN, HR, HR_ADMIN`; `hr:approve`, `hr:sensitive:view`, `hr:config` to `SUPER_ADMIN, HR_ADMIN`; each baseline key to `SUPER_ADMIN, HR, HR_ADMIN` (a no-op for SUPER_ADMIN).
  No hr key may name ADMIN. No REVOKE is needed: the keys are new.

- [ ] **Step 6: Run the tests to verify they pass**

Run: `npm run build -w packages/shared && npm run test -w apps/api -- tests/unit/hrms-roles.test.ts tests/unit/help-articles.test.ts tests/unit/migration-portability.test.ts tests/unit/user-role-rows-on-create.test.ts tests/unit/user-admin-authority.test.ts`
Expected: PASS.

- [ ] **Step 7: Validate the schema and type-check**

Run: `cd apps/api && npx prisma validate --schema prisma/schema.prisma && cd ../.. && npm run prisma:generate -w apps/api && npm run lint -w apps/api`
Expected: "The schema … is valid", the client generated, and tsc exits 0. If `prisma generate` fails with EPERM on the query engine, a running dev server holds the DLL: report it and do not kill a process you did not start.

- [ ] **Step 8: Commit**

```bash
git add packages/shared/src/index.ts packages/shared/src/help-articles.ts apps/api/prisma/schema.prisma apps/api/prisma/seed.ts apps/api/prisma/migrations/20261214100000_hrms_roles apps/api/tests/helpers/fake-user-directory.ts apps/api/tests/unit/hrms-roles.test.ts apps/api/tests/unit/help-articles.test.ts
git commit -m "feat(hr): HR and HR_ADMIN roles, hr:* permission keys, seed and migration grants"
```

---

### Task 2: HRMS plan entitlements (six places, overrides, control migration, console)

**Not security-critical, but billing-adjacent (what a plan sells). Implementer: Opus. Review: Sonnet.**

**Files:**
- Modify: `packages/shared/src/index.ts:1173-1233` (`PlanTierLimits`: add a `/* --- HRMS (8.x) --- */` block after `hrPoliciesEnabled`), `:1331-1436` (`PLAN_TIER_LIMITS`, all three tiers)
- Modify: `apps/api/prisma/control/schema.prisma:849` (after `hrPoliciesEnabled`)
- Create: `apps/api/prisma/control/migrations/20261214100000_hrms_entitlements/migration.sql`
- Modify: `apps/api/src/services/plan-limits.service.ts:106-129` (unions), `:142-172` (`getPlanningEntitlements`)
- Modify: `apps/api/src/utils/feature-overrides.ts:41-63` (`OVERRIDABLE_FEATURES`)
- Modify: `apps/api/src/controllers/platform-admin.controller.ts:822-847` (`capabilityKeys`, `quotaKeys`)
- Modify: `apps/web/src/services/platform-admin-api.ts:229-256` (`PLAN_CAPABILITIES`, `PLAN_QUOTAS`)
- Test: `apps/api/tests/unit/plan-tier-claims.test.ts`, `apps/api/tests/unit/platform-feature-overrides.test.ts`, create `apps/api/tests/unit/hrms-entitlements-migration.test.ts`

**Interfaces:**
- Produces: `PlanTierLimits` fields `hrmsCoreEnabled`, `hrmsDocumentsEnabled`, `hrmsOnboardingEnabled`, `hrmsOffboardingEnabled`, `hrmsPayrollEnabled: boolean`; `hrDocumentStorageMb: number`.
- Produces: `PlanningCapability` gains the five booleans; `PlanningQuota` gains `"hrDocumentStorageMb"`; `getPlanningEntitlements(orgId)` returns all six. Tasks 3 and 6 call `isPlanningCapabilityAllowed(orgId, "hrmsCoreEnabled")` and `getPlanningEntitlements(orgId)`.

- [ ] **Step 1: Write the failing tests**
  - `plan-tier-claims.test.ts`: add the six fields to each tier literal in `"matches the tiers the pricing table sells"` (STARTER all false / 0; TEAM core, documents, onboarding true, offboarding and payroll false, 2048; ENTERPRISE all true, 20480). Add the five booleans to the monotonic capability list (`:192-204`) and `"hrDocumentStorageMb"` to the quota list (`:207-213`).
  - `platform-feature-overrides.test.ts`, in the classification block: `it("reads hrmsCoreEnabled on STARTER as a GRANT and an hrDocumentStorageMb above the tier's as a GRANT", …)` using `classifyOverrides`, and `it("accepts the HRMS keys through validateOverrideInput", …)`.
  - `hrms-entitlements-migration.test.ts` (comment-stripped SQL):
    - `it("adds all six columns with restrictive defaults (false / 0)")`;
    - `it("sets TEAM to core, documents and onboarding with 2048 MB, and never offboarding or payroll")`;
    - `it("sets ENTERPRISE to all five with 20480 MB")`;
    - `it("turns payroll on only where attendanceEnabled is TRUE")`;
    - `it("guards every UPDATE on the column still being at its default")` (each `update` statement has `where` containing `= false` or `= 0`);
    - `it("agrees with PLAN_TIER_LIMITS")`: assert the literal `2048` and `20480` equal `PLAN_TIER_LIMITS.TEAM/ENTERPRISE.hrDocumentStorageMb`.

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/api -- tests/unit/plan-tier-claims.test.ts tests/unit/platform-feature-overrides.test.ts tests/unit/hrms-entitlements-migration.test.ts tests/unit/plan-tier-limit-parity.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement the six places**
  - Shared interface (doc comment per field: fails CLOSED; each module also needs its workspace switch; the dependency) and the three tier values.
  - Control model: five `Boolean @default(false)` + `hrDocumentStorageMb Int @default(0)`, with the "restrictive default; the migration's guarded UPDATE sets Team/Enterprise" comment.
  - Control migration: one `ALTER TABLE \`PlanTierLimit\`` adding the six columns (`BOOLEAN NOT NULL DEFAULT false`, `INTEGER NOT NULL DEFAULT 0`), then:
    - `UPDATE … SET core, documents, onboarding = TRUE, hrDocumentStorageMb = 2048 WHERE tier = 'TEAM' AND hrmsCoreEnabled = FALSE AND hrDocumentStorageMb = 0`;
    - the same for ENTERPRISE plus `hrmsOffboardingEnabled = TRUE`, with 20480;
    - `UPDATE … SET hrmsPayrollEnabled = TRUE WHERE tier = 'ENTERPRISE' AND attendanceEnabled = TRUE AND hrmsPayrollEnabled = FALSE`.
    The header names the fresh-install rule: the control seed's `{ tier, ...limits }` spread writes the same values.
  - `plan-limits.service.ts`: the unions and six lines in `getPlanningEntitlements`.
  - `OVERRIDABLE_FEATURES`: the five as `"boolean"`, `hrDocumentStorageMb: "quota"`.
  - `platform-admin.controller.ts`: the five in `capabilityKeys`, `"hrDocumentStorageMb"` in `quotaKeys` (the existing `max(UNLIMITED_PLAN_ITEMS)` bound covers 20480).
  - Web `PLAN_CAPABILITIES`, appended after `hrPoliciesEnabled`:
    - `hrmsCoreEnabled`, "HRMS core": "HR and HR admin roles, the People area, employee profiles and maker-checker approvals. Every workspace still switches it on in its own settings."
    - `hrmsDocumentsEnabled`, "HR documents": "Secure per-employee documents, verification, expiry reminders and policy acknowledgements. Requires HRMS core. Paired with HR document storage."
    - `hrmsOnboardingEnabled`, "Onboarding": "Pre-joiners and joining checklists. Requires HRMS core."
    - `hrmsOffboardingEnabled`, "Offboarding": "Resignations, notice periods, exit checklists and interviews. Requires HRMS core."
    - `hrmsPayrollEnabled`, "Payroll hand-off": "Monthly payroll checklists and provider export profiles. No salary calculation. Requires HRMS core and Attendance."
  - `PLAN_QUOTAS`: `{ key: "hrDocumentStorageMb", label: "HR document storage (MB)" }`. `PlanTierLimitRow` derives from these, so no type edit is needed. The per-tenant override card (`OrgProfile.tsx`) renders server keys, so it needs no change.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm run build -w packages/shared && npm run test -w apps/api -- tests/unit/plan-tier-claims.test.ts tests/unit/platform-feature-overrides.test.ts tests/unit/hrms-entitlements-migration.test.ts tests/unit/plan-tier-limit-parity.test.ts tests/unit/backup-policy.test.ts`
Expected: PASS (the parity test proves the seed spread is exhaustive).

- [ ] **Step 5: Type-check both apps**

Run: `npm run control:generate -w apps/api && npm run lint -w apps/api && npm run lint -w apps/web`
Expected: exit 0.

- [ ] **Step 6: Commit**

```bash
git add packages/shared/src/index.ts apps/api/prisma/control apps/api/src/services/plan-limits.service.ts apps/api/src/utils/feature-overrides.ts apps/api/src/controllers/platform-admin.controller.ts apps/web/src/services/platform-admin-api.ts apps/api/tests/unit/plan-tier-claims.test.ts apps/api/tests/unit/platform-feature-overrides.test.ts apps/api/tests/unit/hrms-entitlements-migration.test.ts
git commit -m "feat(hr): HRMS plan entitlements, overrides and console labels"
```

---

### Task 3: Grant and act-on authority for HR roles

**SECURITY-CRITICAL. Implementer: Opus. Review: Opus.**

**Files:**
- Modify: `apps/api/src/services/user-authority.service.ts:76-107`
- Modify: `apps/api/src/controllers/user.controller.ts:388-395` (`bulkSkipReason`, no change in shape; it inherits `actOnRefusal`), `:578-590` (POST `/`), `:722-728` (`createImportedUser`), `:795-855` (POST `/bulk`: resolve the entitlement once), `:1082-1097` (PATCH `/:id`)
- Modify: `apps/api/src/services/join-request.service.ts:160-169` (`approveJoinRequest`)
- Create: `apps/api/tests/unit/hrms-role-authority.test.ts`
- Modify: `apps/api/tests/unit/join-request.test.ts:126` (mock), near `:238`
- Modify: `apps/api/tests/unit/scim.controller.test.ts` (one verification test)

**Interfaces:**
- Consumes: `isHrRole`, `HR_ROLES` (Task 1); `isPlanningCapabilityAllowed(orgId, "hrmsCoreEnabled")` (Task 2); `requireTenantContext()` from `../config/tenant-context.js`.
- Produces (replacing today's signatures; tsc then flags every caller):

```ts
/** Who may grant each HR role (spec 3.1). ADMIN is absent on purpose: ADMIN holds no hr:* key. */
export const HR_ROLE_GRANTORS: Record<HrRoleName, readonly RoleName[]> = { HR: ["SUPER_ADMIN", "HR_ADMIN"], HR_ADMIN: ["SUPER_ADMIN"] };

export interface GrantContext {
  /** The account receiving the roles; null while it is being created (so it cannot be the actor). */
  targetId: string | null;
  /** Roles the target already holds. Re-sending one (the edit dialog echoes them) is not a grant. */
  alreadyHeld: readonly string[];
  /** The tenant's hrmsCoreEnabled. Consulted only when an HR role is NEWLY granted. */
  hrmsCoreEnabled: boolean;
}
export function grantRefusal(actor: AuthorityActor, roleNames: readonly string[], ctx: GrantContext): string | null;
/** Reads the entitlement only when `roleNames` newly grants an HR role; otherwise reports false without a control-plane read. */
export async function resolveGrantContext(roleNames: readonly string[], target: { id: string | null; heldRoles?: readonly string[] }): Promise<GrantContext>;
export async function assertMayGrant(actor: AuthorityActor, roleNames: readonly string[], target: { id: string | null; heldRoles?: readonly string[] }): Promise<void>; // was sync
export function holdsHrRole(heldRoles: readonly string[]): boolean;
```

- Refusal order and exact messages:
  1. SUPER_ADMIN rule unchanged (not diffed against `alreadyHeld`): "Only a super admin can grant super admin."
  2. For each newly granted HR role (`roleNames` minus `alreadyHeld`): actor role not in `HR_ROLE_GRANTORS[role]` gives "Only a super admin can grant HR admin." or "Only a super admin or an HR admin can grant HR.";
  3. then `ctx.targetId === actor.id` gives "You can't grant yourself an HR role. Ask another super admin.";
  4. then `!ctx.hrmsCoreEnabled` gives "HR roles need HRMS core, which is not included in this workspace's plan."
- `actOnRefusal`: after the super-admin check, `holdsHrRole(target.heldRoles) && actor.role !== "SUPER_ADMIN"` gives "Only a super admin can change an HR account." This covers HR as well as HR_ADMIN (see the report's flagged point: otherwise an ADMIN resets an HR user's password, receives it in plaintext and reads HR data).

- [ ] **Step 1: Write the failing tests** in `hrms-role-authority.test.ts`, with the setup copied from `user-admin-authority.test.ts:15-72`. Change the plan-limits mock to `({ getEffectiveSeatLimit: vi.fn().mockResolvedValue(100), isPlanningCapabilityAllowed: capability })` with `const capability = vi.fn(async (_org: string, key: string) => key === "hrmsCoreEnabled" && hrmsCore)` and a `let hrmsCore = true` reset in `beforeEach`. Fixtures: `founder` (SUPER_ADMIN, no UserRole row), `sa2` (SUPER_ADMIN), `admin`, `emp`, `hrPerson` (`roleName: "HR", userRoleNames: ["EMPLOYEE", "HR"]`), `hrAdmin` (`roleName: "HR_ADMIN"`).

```ts
describe("granting HR roles", () => {
  it("a SUPER_ADMIN may grant HR and HR_ADMIN to someone else when the plan includes HRMS core");
    // PATCH /api/users/emp {role:"HR"} -> 200; POST /api/users {role:"HR_ADMIN", ...} -> 201
  it("an ADMIN may grant neither HR nor HR_ADMIN, on create or on edit");
    // 403 + message /super admin/; fake.raw.user.update / create not called
  it("nobody grants themselves HR or HR_ADMIN, not even a super admin");
    // actor sa2: PATCH /api/users/sa2 {role:"SUPER_ADMIN", roles:["SUPER_ADMIN","HR_ADMIN"]} -> 403 /yourself/
  it("both roles are refused while the plan lacks HRMS core, with a message that names the plan");
    // hrmsCore=false; SA PATCH emp {role:"HR"} -> 403 /plan/
  it("re-sending roles an account already holds is not a grant, even after a downgrade (Review Focus 1)");
    // hrmsCore=false; SA PATCH hrPerson {name:"Renamed", role:"HR", roles:["EMPLOYEE","HR"]} -> 200
  it("reads the entitlement only when an HR role is newly granted");
    // SA PATCH emp {role:"MANAGER"} -> 200 and capability not called
});

describe("HR accounts are a super admin's to change (Review Focus 2)", () => {
  it("an ADMIN cannot reset an HR_ADMIN's or an HR holder's password, and no password comes back");
  it("an ADMIN cannot PATCH, DELETE or force-logout an HR holder");
  it("bulk actions from an ADMIN skip HR and HR_ADMIN holders and name why");
  it("a SUPER_ADMIN may still act on an HR_ADMIN");
});

describe("POST /users/bulk (CSV import)", () => {
  it("refuses an HR_ADMIN row and an 'HR admin' row from an ADMIN by name, and still creates the other rows");
  it("refuses HR rows when the plan lacks HRMS core, even from a super admin");
  it("reads the entitlement once per file, not once per row"); // 3 HR rows -> capability called once
  it("an ADMIN's update row for an existing HR holder is refused for that row only");
});
```

  - In `join-request.test.ts`, add `isPlanningCapabilityAllowed: vi.fn(async () => hrmsCore)` to the `:126` mock, then:
    - `it("refuses approving someone as HR or HR_ADMIN while the plan lacks HRMS core")`;
    - `it("lets a super admin approve someone as HR when the plan includes HRMS core")`.
  - In `scim.controller.test.ts`: `it("never takes a role from a SCIM payload: roles: [{ value: 'HR_ADMIN' }] still creates an EMPLOYEE and writes no role on PATCH")`. Assert the create's `roleId` is the EMPLOYEE role id; no `user.update` data carries `roleId`; `userRole.create` is not called on PATCH.

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/api -- tests/unit/hrms-role-authority.test.ts tests/unit/join-request.test.ts tests/unit/scim.controller.test.ts`
Expected: FAIL on the new HR cases. The SCIM case is expected to PASS already: it is a verification. If it fails, stop and report (SCIM would then be an escalation path).

- [ ] **Step 3: Implement `user-authority.service.ts`** to the Interfaces above. Update the header comment: the "THE ACTOR'S AUTHORITY" paragraph stays, and a new paragraph states the HR rule and why ADMIN is excluded (C2, separation of duties).

- [ ] **Step 4: Wire the call sites in `user.controller.ts`**
  - POST `/`: `await assertMayGrant(req.user!, [req.body.role, ...(req.body.roles ?? [])], { id: null })`.
  - PATCH `/:id`: compute `newHeldRoleNames = heldRolesAfterPatch(...)` BEFORE the grant check, then `await assertMayGrant(req.user!, newHeldRoleNames ?? (req.body.role ? [req.body.role] : []), { id: targetId, heldRoles: target.heldRoles })`. Keep `assertRoleSetShape` and `assertPatchKeepsAccess` where they are.
  - POST `/bulk`: before pass 1, `const grantCtx = await resolveGrantContext(checks.flatMap((c) => (c.row ? [c.row.role] : [])), { id: null })`. Pass `grantCtx` into `createImportedUser(actor, row, roleByName, siteId, grantCtx)`, which calls `grantRefusal(actor, [row.role], grantCtx)`. `updateImportedUser` already calls `actOnRefusal`; it now covers HR holders with no edit.
  - `join-request.service.ts#approveJoinRequest`: keep the "more than an Employee" check, then `const refusal = grantRefusal(actor, [role], await resolveGrantContext([role], { id: null })); if (refusal) throw new AppError(403, refusal);`. The linked-member path grants nothing, so it needs no check.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npm run test -w apps/api -- tests/unit/hrms-role-authority.test.ts tests/unit/user-admin-authority.test.ts tests/unit/user-csv-import.test.ts tests/unit/user-role-assignment.test.ts tests/unit/user-role-rows-on-create.test.ts tests/unit/join-request.test.ts tests/unit/join-request-routes.test.ts tests/unit/scim.controller.test.ts`
Expected: PASS. The existing authority tests must pass unmodified: the SUPER_ADMIN rule did not change.

- [ ] **Step 6: Type-check**

Run: `npm run lint -w apps/api`
Expected: exit 0. Every former caller of the sync `assertMayGrant` now awaits.

- [ ] **Step 7: Commit**

```bash
git add apps/api/src/services/user-authority.service.ts apps/api/src/controllers/user.controller.ts apps/api/src/services/join-request.service.ts apps/api/tests/unit/hrms-role-authority.test.ts apps/api/tests/unit/join-request.test.ts apps/api/tests/unit/scim.controller.test.ts
git commit -m "feat(hr): grant and act-on rules for HR roles across users, CSV and join requests"
```

---

### Task 4: Hide `hr.*` audit rows from callers without `hr:view`

**SECURITY-CRITICAL. Implementer: Opus. Review: Opus.**

**Files:**
- Create: `apps/api/src/utils/hr-audit-visibility.ts`
- Modify: `apps/api/src/controllers/audit.controller.ts:32-44`
- Modify: `apps/api/src/services/ai-chat-admin-tools.ts:248-270` (the `audit_log` tool)
- Create: `apps/api/tests/unit/hr-audit-visibility.test.ts`

**Interfaces:**
- Consumes: `permissions.HR_VIEW` (Task 1); `AiChatToolContext.req.user.permissions` (`ai-chat-tools.ts:78`).
- Produces:

```ts
export const HR_AUDIT_PREFIX = "hr.";
export function canSeeHrAudit(permissionKeys: readonly string[]): boolean; // includes "hr:view"
/** {} when the caller may see hr.* rows; otherwise { NOT: { action: { startsWith: "hr." } } }. Always combined through AND. */
export function hrAuditWhere(permissionKeys: readonly string[]): Prisma.AuditLogWhereInput;
```

This covers every `hr.*` action, the existing `hr.probation_confirmed`, `hr.probation_extended` and `hr.transfer_*` included (S4). Data transfers are super-admin only (`data-transfer.controller.ts:25`), and a super admin holds `hr:view`.

- [ ] **Step 1: Write the failing tests.** Mount `auditRouter` with the `requireAuth` mock pattern from `hr-policy-ai-draft-route.test.ts:29-39` (a mutable `currentPerms`), and mock `../../src/config/prisma.js` with `auditLog.findMany: vi.fn(async () => [])` capturing args.

```ts
describe("GET /api/audit", () => {
  it("an ADMIN (audit:view, no hr:view) gets a where that excludes hr.* actions");
    // findMany.mock.calls[0][0].where.AND contains { NOT: { action: { startsWith: "hr." } } }
  it("asking for ?action=hr.probation_extended exactly does not bypass the filter (Review Focus 5)");
    // where.action === "hr.probation_extended" AND the NOT clause both present
  it("a caller with hr:view (HR_ADMIN, SUPER_ADMIN) gets no hr filter");
});
describe("Ask AI audit_log tool", () => {
  it("applies the same filter for a caller without hr:view, even when asked for action 'hr.'");
    // AI_CHAT_ADMIN_TOOLS.find(t => t.name === "audit_log")!.run({ action: "hr." }, { req: { user: { id, role: "ADMIN", permissions: ["audit:view"] } } })
  it("does not filter for a caller with hr:view");
});
describe("hrAuditWhere", () => {
  it("is {} exactly when hr:view is held", () => { /* pure */ });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npm run test -w apps/api -- tests/unit/hr-audit-visibility.test.ts`
Expected: FAIL (module missing).

- [ ] **Step 3: Implement.** In `audit.controller.ts`: `where: { action, entity, actorId: actor, AND: [hrAuditWhere(req.user!.permissions)] }`. In the `audit_log` tool: spread the same `AND` into its `where`. Update the controller's header comment (S4: ADMIN holds `audit:view` but no HR data).

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm run test -w apps/api -- tests/unit/hr-audit-visibility.test.ts tests/unit/ask-ai-chat.test.ts tests/unit/audit-provenance.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/utils/hr-audit-visibility.ts apps/api/src/controllers/audit.controller.ts apps/api/src/services/ai-chat-admin-tools.ts apps/api/tests/unit/hr-audit-visibility.test.ts
git commit -m "feat(hr): hide hr.* audit rows from callers without hr:view, Ask AI included"
```

---

### Task 5: `hr.*` mail never goes to the audit BCC; probation mail moves to `hr.probation`

**Not security-critical (confidentiality hygiene). Implementer: Sonnet. Review: Sonnet.**

**Files:**
- Modify: `apps/api/src/services/notify.service.ts:27-120` (`NotificationCategory`), `:220-300` (`SETTINGS_FIELD`), `:303-344` (`NO_AUDIT_BCC` doc + `skipsAuditBcc`)
- Modify: `apps/api/src/services/probation.service.ts:268`, `:300`
- Create: `apps/api/tests/unit/hr-probation-mail.test.ts`

**Interfaces:**
- Produces: the category `"hr.probation"`; `SETTINGS_FIELD["hr.probation"] = "emailLeaveDecided"`; `skipsAuditBcc(category)` returns true for any category starting with `"hr."`.

**Why no new preference key:** the role-mute matrix and the Email channels rows are keyed by the `SETTINGS_FIELD` value (`notificationPreferenceKeys`), not by category. Mapping `hr.probation` to the existing `emailLeaveDecided` keeps today's toggle and mute row for probation mail exactly as it is. So no settings column, migration or matrix row is needed, and the `UncoveredEmailKey` coverage assertion in `WorkspaceSettings.tsx` is untouched. `Notification.category` is a `VarChar(80)`, not an enum. The new category exists only for the BCC exemption (C10).

- [ ] **Step 1: Write the failing test** `hr-probation-mail.test.ts`. Mock `notify.service.js` with `importOriginal` plus a spied `dispatchNotification`. Also mock: `config/prisma.js` (`user.findFirst` returns a person with `joinDate`; `user.updateMany` returns `{ count: 1 }`; `user.update`), `plan-limits.service.js` (`isPlanningCapabilityAllowed` returns true), `attendance-settings.service.js` (`getAttendanceSettings` returns `{ probationEnabled: true, probationMonths: 3, probationReminderDays: 14 }`), `audit.service.js`, and `tenant-context.js`.

```ts
it("hr.probation is exempt from the audit BCC and keeps the leave-decided toggle", () => {
  expect(notify.skipsAuditBcc("hr.probation")).toBe(true);
  expect(notify.emailPreferenceKey("hr.probation")).toBe("emailLeaveDecided");
  expect(notify.skipsAuditBcc("leave.decided")).toBe(false); // unchanged
});
it("any future hr.* category inherits the exemption without a list edit", () => {
  expect(notify.skipsAuditBcc("hr.anything_new" as never)).toBe(true);
});
it("confirmProbation sends its notices under hr.probation", async () => { /* every dispatch call: category "hr.probation" */ });
it("extendProbation sends under hr.probation, and the reason stays out of the email payload", async () => {
  // category "hr.probation"; email.vars.message does not contain the reason; body does
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npm run test -w apps/api -- tests/unit/hr-probation-mail.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement.** Add `| "hr.probation"` with a doc comment (confirm and extend notices; confidential HR outcome; never BCC'd). Add the `SETTINGS_FIELD` entry with a one-line why. Change `skipsAuditBcc` to `NO_AUDIT_BCC.has(category) || category.startsWith("hr.")`, and extend the `NO_AUDIT_BCC` doc ("every hr.* category, structurally: HR-confidential mail (anti-goal)"). Change `probation.service.ts:268` and `:300` to `category: "hr.probation"`. Leave the reminder at `:349` on `"leave.requested"` (see the report).

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm run test -w apps/api -- tests/unit/hr-probation-mail.test.ts tests/unit/notify-dispatch-role-mutes.test.ts tests/unit/email-role-mutes.test.ts tests/unit/attendance-alert-emails.test.ts tests/unit/hr-policies-pure.test.ts`
Expected: PASS.

- [ ] **Step 4b: HR staff still get the "log your time" reminder.** HR and HR_ADMIN hold the EMPLOYEE baseline (Task 1), but the daily timesheet reminder and the workforce card target only EMPLOYEE and TEAM_LEAD by active role. Find those role lists (grep `daily-reminder.worker.ts` and the workforce card service for `"TEAM_LEAD"`) and add `"HR"` and `"HR_ADMIN"`. Test: a fake HR user with no entry today is in the reminder recipient set, and an ADMIN still is not (unchanged). Nobody holds these roles until Task 1 ships, so existing tenants see no change.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/services/notify.service.ts apps/api/src/services/probation.service.ts apps/api/tests/unit/hr-probation-mail.test.ts
git commit -m "feat(hr): hr.* mail skips the audit BCC; probation notices move to hr.probation"
```

---

### Task 6: `HrmsSettings` table, service, `/api/hr/settings` and `/api/hr/status`

**SECURITY-CRITICAL (route permission gates). Implementer: Opus. Review: Opus.**

**Files:**
- Create: `packages/shared/src/hrms.ts`; modify `packages/shared/src/index.ts` (add `export * from "./hrms.js";` beside the other re-exports at `:3-18`)
- Modify: `apps/api/prisma/schema.prisma` (new `model HrmsSettings`, near `GlobalAttendanceSettings` ~`:6304`)
- Create: `apps/api/prisma/migrations/20261214110000_hrms_settings/migration.sql`
- Create: `apps/api/src/services/hrms-settings.service.ts`, `apps/api/src/controllers/hrms.controller.ts`
- Modify: `apps/api/src/app.ts:36-80` (import), `~:620` (mount `app.use("/api/hr", hrmsRouter)` before `/api/attendance`)
- Create: `apps/api/tests/unit/hrms-settings.test.ts` (pure + service), `apps/api/tests/unit/hrms-routes.test.ts` (router)

**Interfaces:**
- Produces (shared `hrms.ts`; type-only imports from `./index.js`):

```ts
export const hrmsModules = ["core", "documents", "onboarding", "offboarding", "payroll"] as const;
export type HrmsModule = (typeof hrmsModules)[number];
export interface HrmsStatus {
  /** What the plan includes after overrides; sub-modules also need core, payroll also needs attendance. */
  entitled: Record<HrmsModule, boolean>;
  /** Entitled AND switched on (sub-modules also need core switched on). */
  enabled: Record<HrmsModule, boolean>;
  documentStorageMb: number;
}
export type EmploymentTypeKey = "FULL_TIME" | "PART_TIME" | "CONTRACT" | "INTERN";
export interface HrmsSettingsView {
  enabled: boolean; documentsEnabled: boolean; onboardingEnabled: boolean; offboardingEnabled: boolean; payrollEnabled: boolean;
  noticeDaysByType: Partial<Record<EmploymentTypeKey, number>>;
  probationReviewCheckpoints: number[];
  includeBankInPayrollExport: boolean;
  checkerFallbackToSuperAdmin: boolean;
  updatedAt: string | null;
}
export type HrmsSettingsInput = Omit<HrmsSettingsView, "updatedAt">;
export const HRMS_DEFAULT_CHECKPOINTS = [30, 60, 90] as const;
export function canViewHrms(user: { role: string; permissions: readonly string[] } | null | undefined): boolean;      // SUPER_ADMIN or "hr:view"
export function canConfigureHrms(user: { role: string; permissions: readonly string[] } | null | undefined): boolean; // SUPER_ADMIN or "hr:config"
```

- Produces (API `hrms-settings.service.ts`):

```ts
export const HRMS_SETTINGS_ID = "global";
export const hrmsSettingsInputSchema: z.ZodType<HrmsSettingsInput>; // .strict(); noticeDaysByType via z.partialRecord(z.enum([...]), z.number().int().min(0).max(365)) (zod 4: z.record over an enum is exhaustive); checkpoints z.array(int 1..730).max(6) refined strictly increasing
export function computeHrmsStatus(e: Pick<PlanningEntitlements, "hrmsCoreEnabled" | "hrmsDocumentsEnabled" | "hrmsOnboardingEnabled" | "hrmsOffboardingEnabled" | "hrmsPayrollEnabled" | "attendanceEnabled" | "hrDocumentStorageMb">, s: HrmsSettingsInput): HrmsStatus; // pure
export async function getHrmsSettings(): Promise<HrmsSettingsView>;   // lazyCreateSettings; corrupt JSON -> defaults, never throws
export async function saveHrmsSettings(actor: { id: string }, body: unknown): Promise<HrmsSettingsView>;
export async function getHrmsStatus(): Promise<HrmsStatus>;
```

  `PlanningEntitlements` here means the return type of `getPlanningEntitlements`.

- Save rules: parse the body or answer 422 with zod's messages. Turning a module from false to true when `!status.entitled[m]` gives 403 `"<Label> is not included in this plan."`, code `HRMS_NOT_IN_PLAN`. A sub-module true while `enabled` is false gives 422 "Switch on People (HR) first.", code `HRMS_CORE_OFF`. An unchanged `true` after a downgrade is accepted. Turning anything off is always accepted. On success, write `audit(actor.id, "hr.settings_updated", "HrmsSettings", "global", { changed: [<keys whose value changed>] })` (key names only).
- Routes (`hrmsRouter`, `requireAuth` router-wide). A local `requireHrAccess(key)` passes on `role === "SUPER_ADMIN"` or `permissions.includes(key)`, else 403:
  - `GET /status`: any signed-in user (the web gates nav from it; booleans only).
  - `GET /settings`: `requireHrAccess(permissions.HR_VIEW)`.
  - `PUT /settings`: `requireHrAccess(permissions.HR_CONFIG)`.

- [ ] **Step 1: Write the failing tests**
  - `hrms-settings.test.ts`:

```ts
describe("computeHrmsStatus", () => {
  it("TEAM-like entitlements with every switch on: offboarding and payroll stay off");
  it("core switched off: every module reads not enabled, entitlement unchanged");
  it("an override granting documents without core is not entitled");
  it("payroll needs the attendance entitlement as well as core");
});
describe("getHrmsSettings", () => {
  it("returns defaults (off, {} notice days, [30,60,90]) when the row is new");
  it("returns defaults for corrupt JSON columns instead of throwing (Review Focus 4)"); // noticeDaysByType: "x", checkpoints: {a:1}
});
describe("saveHrmsSettings", () => {
  it("refuses switching core on when the plan lacks hrmsCoreEnabled, with HRMS_NOT_IN_PLAN");
  it("refuses a sub-module on while core is off, with HRMS_CORE_OFF");
  it("accepts a save that keeps enabled=true after a downgrade, and lets it be switched off (Review Focus 3)");
  it("refuses checkpoints that are not strictly increasing, a notice of 400 days and an unknown key");
  it("audits hr.settings_updated with the changed key names only");
});
```

  - `hrms-routes.test.ts` (router + `requireAuth` mock with mutable role/permissions; service mocked):

```ts
it("GET /api/hr/status answers any signed-in user");
it("GET /api/hr/settings: 403 for an ADMIN without hr:view, 200 for HR (hr:view) and for SUPER_ADMIN");
it("PUT /api/hr/settings: 403 for HR (no hr:config), 200 for HR_ADMIN and for SUPER_ADMIN");
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/api -- tests/unit/hrms-settings.test.ts tests/unit/hrms-routes.test.ts`
Expected: FAIL.

- [ ] **Step 3: Model and migration**
  - `model HrmsSettings { id String @id; enabled, documentsEnabled, onboardingEnabled, offboardingEnabled, payrollEnabled Boolean @default(false); noticeDaysByType Json?; probationReviewCheckpoints Json?; includeBankInPayrollExport Boolean @default(false); checkerFallbackToSuperAdmin Boolean @default(false); updatedById String? @db.VarChar(191); createdAt DateTime @default(now()); updatedAt DateTime @updatedAt }`. Add a doc comment: single row `"global"`; the workspace half of the gate; JSON defaults live in the service.
  - Migration: `-- @rerunnable`, then one `CREATE TABLE IF NOT EXISTS \`HrmsSettings\`` with matching columns (`JSON NULL`, `DATETIME(3)`, the house charset trailer). No other statements.

- [ ] **Step 4: Implement shared `hrms.ts`, the service and the controller** to the Interfaces. `getHrmsStatus` uses `getPlanningEntitlements(requireTenantContext().orgId)` and `getHrmsSettings()`. Mount in `app.ts` with a one-line comment ("HRMS 1a: settings and status; later phases add their routes under /api/hr").

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npm run build -w packages/shared && npm run prisma:generate -w apps/api && npm run test -w apps/api -- tests/unit/hrms-settings.test.ts tests/unit/hrms-routes.test.ts tests/unit/migration-portability.test.ts && npm run lint -w apps/api`
Expected: PASS, tsc exit 0.

- [ ] **Step 6: Commit**

```bash
git add packages/shared/src/hrms.ts packages/shared/src/index.ts apps/api/prisma/schema.prisma apps/api/prisma/migrations/20261214110000_hrms_settings apps/api/src/services/hrms-settings.service.ts apps/api/src/controllers/hrms.controller.ts apps/api/src/app.ts apps/api/tests/unit/hrms-settings.test.ts apps/api/tests/unit/hrms-routes.test.ts
git commit -m "feat(hr): HrmsSettings switch with /api/hr/settings and an entitlement-aware /api/hr/status"
```

---

### Task 7: Web HR client, role pickers, labels and the email role matrix

**Not security-critical (mirrors server rules; the server enforces). Implementer: Sonnet. Review: Sonnet.**

**Files:**
- Create: `apps/web/src/services/hr-api.ts`, `apps/web/src/lib/use-hrms.ts`
- Modify: `apps/web/src/utils/user-admin.ts:12-61` (`assignableRoles`, `rowActionLocks`), add `roleRefusalReason`
- Modify: `apps/web/src/utils/join-requests.ts:38-41` (`grantableRoles`)
- Modify: `apps/web/src/pages/AdminPages.tsx:162` (drop the local `roles` literal; import shared `roles`), `:266`, `:846-856`, `:962-970`, `:1406`, `:1434-1442`
- Modify: `apps/web/src/pages/JoinRequestsPanel.tsx` (the `grantableRoles` call)
- Modify: `apps/web/src/lib/user-csv.ts:98`
- Modify: `apps/web/src/components/OrgChartTree.tsx:41-47`, `:223`
- Create: `apps/web/src/utils/email-matrix-roles.ts`; modify `apps/web/src/pages/WorkspaceSettings.tsx:239-251` (move `MATRIX_ROLES` out and import it)
- Test: `apps/web/tests/unit/user-admin.test.ts`, `apps/web/tests/unit/join-requests.test.ts`, create `apps/web/tests/unit/hr-roles-web.test.ts`

**Interfaces:**
- Consumes: `HrmsStatus`, `HrmsSettingsView`, `HrmsSettingsInput`, `roles`, `HR_ROLES`, `isHrRole` (Tasks 1 and 6).
- Produces:

```ts
// services/hr-api.ts
export const HR_STATUS_KEY = ["hr", "status"] as const;
export const HR_SETTINGS_KEY = ["hr", "settings"] as const;
export const hrApi = {
  status: async (): Promise<HrmsStatus>,
  settings: async (): Promise<HrmsSettingsView>,
  saveSettings: async (input: HrmsSettingsInput): Promise<HrmsSettingsView>
};
// lib/use-hrms.ts
export function useHrmsStatus(): HrmsStatus | undefined; // enabled when signed in, staleTime 60_000, retry false
// utils/user-admin.ts
export function assignableRoles(viewerRole: string | undefined, opts?: { hrmsCore?: boolean; alreadyHeld?: readonly string[] }): RoleName[];
export function roleRefusalReason(viewerRole: string | undefined, role: string, opts?: { hrmsCore?: boolean }): string | null;
// utils/join-requests.ts
export function grantableRoles(viewerRole: string | undefined, opts?: { hrmsCore?: boolean }): RoleName[];
// utils/email-matrix-roles.ts
export const MATRIX_ROLES: ReadonlyArray<{ role: RoleName; label: string; short: string }>;
```

- Rules mirrored from Task 3:
  - A non-super-admin is never offered SUPER_ADMIN, HR or HR_ADMIN.
  - A super admin is offered HR roles only when `hrmsCore` is true.
  - `alreadyHeld` roles are always kept, so the edit select can show the current value.
  - `rowActionLocks` locks every access-changing action when the target holds HR or HR_ADMIN and the viewer is not SUPER_ADMIN, with reason "Only a super admin can change an HR account."
  - `roleRefusalReason` returns "Only a super admin can grant <ROLE>", "HR roles need HRMS core in your plan", or null.
- `MATRIX_ROLES` order: Employee, Team Leader, Manager, HR (`"HR"`), HR Admin (`"HRA"`), Admin, Super Admin.

- [ ] **Step 1: Write the failing tests**
  - `user-admin.test.ts`:
    - `it("never offers an ADMIN HR or HR_ADMIN")`;
    - `it("offers a super admin HR roles only while HRMS core is in the plan")`;
    - `it("keeps a role the account already holds so the edit select still shows it")`;
    - `it("locks an ADMIN out of an HR or HR_ADMIN holder's row, and says why")`;
    - `it("roleRefusalReason names the plan for an HR row from a super admin without HRMS core")`.
  - `join-requests.test.ts`: `it("offers a super admin HR roles only with HRMS core")`. Update the existing `arrayContaining` case to pass `{ hrmsCore: true }` and include `"HR", "HR_ADMIN"`.
  - `hr-roles-web.test.ts`:

```ts
it("the email matrix has a column for every shared role", () => {
  expect(new Set(MATRIX_ROLES.map((c) => c.role))).toEqual(new Set(roles));
});
it("the CSV template lists every role", () => {
  const text = userCsvSample(true);
  for (const r of roles) expect(text).toContain(r);
});
it("the org chart styles and legend cover every role", () => {
  // source-read OrgChartTree.tsx (the settings-tabs.test.ts `read` helper):
  // ROLE_STYLES has HR and HR_ADMIN keys; the legend iterates `roles` rather than a literal
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/web -- tests/unit/user-admin.test.ts tests/unit/join-requests.test.ts tests/unit/hr-roles-web.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**
  - `hr-api.ts` follows `leave-api.ts` (`import { api } from "./api"`).
  - The `user-admin.ts` and `join-requests.ts` helpers as above.
  - `AdminPages.tsx`:
    - `const hrmsCore = useHrmsStatus()?.entitled.core ?? false`;
    - `pickableRoles = assignableRoles(viewerRole, { hrmsCore })`;
    - the "Also grant" checkboxes iterate `assignableRoles(viewerRole, { hrmsCore }).filter(r => r !== draft.role)`;
    - the edit select uses `{ hrmsCore, alreadyHeld: <the user's heldRoles> }`;
    - CSV `validateRow` returns `roleRefusalReason(...)` before the date check.
  - `JoinRequestsPanel.tsx` passes `{ hrmsCore }`.
  - `user-csv.ts:98`: `role is one of ${roles.join(", ")} (HR and HR_ADMIN: super admins only, and only when the plan includes HRMS core).`
  - `OrgChartTree.tsx`: `ROLE_STYLES` gains `HR` and `HR_ADMIN` (icons that exist in the installed `lucide-react`; check its `.d.ts` before importing, plus a distinct badge colour each). The legend maps over the shared `roles`.
  - Move `MATRIX_ROLES` into `email-matrix-roles.ts` with the two new columns.

- [ ] **Step 4: Run the tests to verify they pass, then type-check**

Run: `npm run test -w apps/web -- tests/unit/user-admin.test.ts tests/unit/join-requests.test.ts tests/unit/hr-roles-web.test.ts tests/unit/csv-formula-guard.test.ts && npm run lint -w apps/web`
Expected: PASS, tsc exit 0.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/services/hr-api.ts apps/web/src/lib/use-hrms.ts apps/web/src/utils/user-admin.ts apps/web/src/utils/join-requests.ts apps/web/src/utils/email-matrix-roles.ts apps/web/src/pages/AdminPages.tsx apps/web/src/pages/JoinRequestsPanel.tsx apps/web/src/lib/user-csv.ts apps/web/src/components/OrgChartTree.tsx apps/web/src/pages/WorkspaceSettings.tsx apps/web/tests/unit/user-admin.test.ts apps/web/tests/unit/join-requests.test.ts apps/web/tests/unit/hr-roles-web.test.ts
git commit -m "feat(hr): web role pickers, labels, CSV template and email matrix know HR roles"
```

---

### Task 8: People (HR) settings tab, People nav shell and placeholder pages

**Not security-critical (routes are permission-gated; the API enforces). Implementer: Sonnet. Review: Sonnet.**

**Files:**
- Create: `apps/web/src/lib/hrms-settings-rows.ts`, `apps/web/src/pages/settings/HrmsSettingsCard.tsx`, `apps/web/src/pages/People.tsx`
- Modify: `apps/web/src/pages/WorkspaceSettings.tsx:298-324` (trigger `value="people"` labelled "People (HR)", after "Attendance & Leave"), `~:373` (`TabsContent`)
- Modify: `apps/web/src/utils/settings-tabs.ts` (`SETTINGS_TABS` add `"people"`)
- Modify: `apps/web/src/components/Sidebar.tsx:84` (`NavSection` + `"People"`), `:91` (`SECTION_ORDER`: after `"Team"`), `:93-116` (`NavItem.hrms?: "enabled" | "entitled"`), `:122-198` (four items), `:214-232` (`isVisible`), `:668-672`, `:785-790`, `:808-813` (pass the state)
- Modify: `apps/web/src/App.tsx:80-83` (lazy imports), `~:252-274` (routes)
- Test: create `apps/web/tests/unit/people-nav.test.ts`, `apps/web/tests/unit/hrms-settings-rows.test.ts`; `apps/web/tests/unit/settings-tabs.test.ts` stays green by construction

**Interfaces:**
- Consumes: `hrApi`, `HR_STATUS_KEY`, `HR_SETTINGS_KEY`, `useHrmsStatus` (Task 7); `canConfigureHrms` (Task 6).
- Produces:

```ts
// lib/hrms-settings-rows.ts
export interface HrmsSwitchRow { key: "enabled" | "documentsEnabled" | "onboardingEnabled" | "offboardingEnabled" | "payrollEnabled"; label: string; description: string; checked: boolean; entitled: boolean; disabledReason: "Not in your plan" | "Switch on People (HR) first" | null }
export function hrmsSwitchRows(status: HrmsStatus, settings: HrmsSettingsView): HrmsSwitchRow[];
// Sidebar.tsx
export interface HrmsNavState { entitled: boolean; enabled: boolean }
export function isVisible(item, user?, features?, attendanceOn = false, leaveOn = false, celebrationsOn = false, hrms: HrmsNavState = { entitled: false, enabled: false }): boolean;
// pages/People.tsx
export function PeopleDirectoryPage(): JSX.Element; export function PeopleApprovalsPage(): JSX.Element;
export function PeopleTemplatesPage(): JSX.Element; export function PeopleSettingsPage(): JSX.Element; // mounts HrmsSettingsCard
// pages/settings/HrmsSettingsCard.tsx
export function HrmsSettingsCard(props: { readOnly: boolean }): JSX.Element;
```

- Nav items (section "People"):

| Item | Route | Gate | `hrms` |
|---|---|---|---|
| "People directory" | `/app/people` | `HR_VIEW`, `end: true` | `"enabled"` |
| "HR approvals" | `/app/people/approvals` | `HR_VIEW` | `"enabled"` |
| "HR templates" | `/app/people/templates` | `HR_CONFIG` | `"enabled"` |
| "HR settings" | `/app/people/settings` | `HR_CONFIG` | `"entitled"` |

  "HR settings" is visible once core is entitled, before it is enabled: otherwise an HR_ADMIN could never switch HRMS on, because Workspace settings is a SUPER_ADMIN-only route (`App.tsx:274`). The labels avoid a second bare "Approvals" link next to the timesheet one.
- Routes: `people`, `people/approvals` use `<RequirePermission permission={permissions.HR_VIEW}>`; `people/templates`, `people/settings` use `HR_CONFIG`. All are wrapped in `PageShell`.
- Placeholder copy: one `PageHeader` plus one card each. No phase numbers; plain words:
  - Directory: "Everyone's HR record in one place: joining date, manager, documents and where they are in onboarding, probation or exit. Coming soon."
  - HR approvals: "Sensitive changes, such as bank details, probation extensions and notice waivers, wait here for a second person to approve. Nobody approves their own request. Coming soon."
  - HR templates: "Joining, exit and monthly payroll checklists that HR can edit. Coming soon."
- `HrmsSettingsCard`:
  - one switch row per `hrmsSwitchRows` entry, disabled with the "Not in your plan" badge (the `PlanningSettingsCard.tsx:111-133` look) or "Switch on People (HR) first";
  - the two policy switches (include bank in payroll export, let a super admin approve when no other HR checker exists), each with a one-line consequence;
  - notice days per employment type (number inputs, 0-365);
  - probation review checkpoints (comma-separated days);
  - Save sends the whole `HrmsSettingsInput` and shows the server's 403/422 message; on success it invalidates `HR_SETTINGS_KEY` and `HR_STATUS_KEY`.
  - `readOnly` disables everything. Mobile: rows stack below `md`; touch targets of at least 44px.

- [ ] **Step 1: Write the failing tests**
  - `people-nav.test.ts`:

```ts
it("the four People entries sit in a People section rendered after Team");
it("hides every People entry while HRMS core is not entitled, whatever the permissions");
it("shows People directory and HR approvals to hr:view only once core is entitled AND enabled");
it("never shows People entries to an ADMIN, who holds no hr:* key");
it("shows HR settings to hr:config as soon as core is entitled, so HRMS can be switched on");
it("hides HR templates and HR settings from HR (hr:view without hr:config)");
it("the HR settings route and the Workspace settings tab mount the same HrmsSettingsCard"); // source-read App.tsx/People.tsx and WorkspaceSettings.tsx
```

  - `hrms-settings-rows.test.ts`:
    - `it("marks a module the plan lacks 'Not in your plan' and disabled")`;
    - `it("marks sub-modules 'Switch on People (HR) first' while core is off")`;
    - `it("leaves an entitled module enabled for editing once core is on")`.

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/web -- tests/unit/people-nav.test.ts tests/unit/hrms-settings-rows.test.ts tests/unit/settings-tabs.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** to the Interfaces. In each of the three `Sidebar` render sites, add `const status = useHrmsStatus();` and pass `{ entitled: status?.entitled.core ?? false, enabled: status?.enabled.core ?? false }`. `tour-steps.ts` keeps calling `isVisible` without it (People stays out of the tour).

- [ ] **Step 4: Run the tests to verify they pass, then type-check and lint promises**

Run: `npm run test -w apps/web -- tests/unit/people-nav.test.ts tests/unit/hrms-settings-rows.test.ts tests/unit/settings-tabs.test.ts tests/unit/celebrations-page.test.ts tests/unit/page-header.test.ts && npm run lint -w apps/web && npm run lint:promises`
Expected: PASS; tsc and the promises lint exit 0 (use `runInBackground` for fire-and-forget mutations, per the static-analysis memory).

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/lib/hrms-settings-rows.ts apps/web/src/pages/settings/HrmsSettingsCard.tsx apps/web/src/pages/People.tsx apps/web/src/pages/WorkspaceSettings.tsx apps/web/src/utils/settings-tabs.ts apps/web/src/components/Sidebar.tsx apps/web/src/App.tsx apps/web/tests/unit/people-nav.test.ts apps/web/tests/unit/hrms-settings-rows.test.ts
git commit -m "feat(hr): People (HR) settings tab, People nav shell and placeholder pages"
```

---

### Task 9: Whole-branch gates, migrations and the fresh-install checks

**Verification only. Implementer: Sonnet. Then the final whole-branch review: Opus.**

- [ ] **Step 1: Shared build, then the suites, one after another**

Run: `npm run build -w packages/shared && npm run test -w apps/api`, then `npm run test -w apps/web`
Expected: all pass. A 10-second SMTP timeout in the agent-identity test is a known flake: verify against a `git stash -u` baseline before blaming this branch.

- [ ] **Step 2: Type-check and lint gates**

Run: `npm run lint -w apps/api && npm run lint -w apps/web && npm run lint:promises && npm run lint:ratchet`
Expected: exit 0. The ratchet must stay within its per-rule ceilings: fix new warnings, or suppress at the line with a reason. Never raise the baseline in this branch.

- [ ] **Step 3: Apply the migrations to the dev databases and regenerate clients**

Run: `cd apps/api && npx prisma migrate deploy --schema=prisma/control/schema.prisma && cd ../.. && npm run migrate:tenants -w apps/api && npm run db:generate`
Expected: control `20261214100000_hrms_entitlements` applied; every tenant reports `20261214100000_hrms_roles` and `20261214110000_hrms_settings` applied; both clients generated. Run `npm run migrate:tenants -w apps/api` a second time: it must be a no-op.

- [ ] **Step 4: Upgrade check on the tenant grants.** Run a read-only one-liner from `apps/api` (in an async IIFE with the tenant `PrismaClient`; prefix `node --env-file=.env` if `DATABASE_URL` is not picked up): list `rolePermission` rows whose `permission.key` starts with `hr:`, as `role key` lines.
Expected: exactly:
  - SUPER_ADMIN: the 7 keys;
  - HR_ADMIN: the 7 keys;
  - HR: `hr:view`, `hr:manage`, `hr:payroll`, `hr:documents:sensitive`;
  - no ADMIN, MANAGER, TEAM_LEAD or EMPLOYEE line.

  Also confirm the `HR` and `HR_ADMIN` roles each carry the 4 baseline keys.

- [ ] **Step 5: Fresh-install check on the control seed** (the plan-entitlements memory; use TEAM, not STARTER):
  1. print the TEAM `planTierLimit` row (control client at `src/generated/control-client`) and save the JSON outside the repo;
  2. delete the TEAM row;
  3. `npm run control:seed -w apps/api`;
  4. print the row again.

  Expected: `hrmsCoreEnabled`, `hrmsDocumentsEnabled`, `hrmsOnboardingEnabled` true; `hrmsOffboardingEnabled`, `hrmsPayrollEnabled` false; `hrDocumentStorageMb` 2048; every other field equal to the saved JSON except platform tuning the seed deliberately leaves alone (restore those by hand from the saved JSON if they differ). Repeat the read for ENTERPRISE (no delete): all five true, 20480.

- [ ] **Step 6: Fresh-install check on the tenant seed.** The upgrade path is Step 4. The fresh path is the seed's `deleteMany` + `createMany` from `tenantRoleGrants()`, which Task 1's tests pin against the migration SQL. Re-run them as the final proof:

Run: `npm run test -w apps/api -- tests/unit/hrms-roles.test.ts tests/unit/user-role-rows-on-create.test.ts`
Expected: PASS.

- [ ] **Step 7: Graph and status.** The post-commit hook already ran `python -m graphify update .`. Confirm `git status` is clean except the pre-existing `package-lock.json` and the two untracked spec files (not this plan's to commit). Report the commit list (`git log --oneline main..V30-hrms`).

- [ ] **Step 8: Final whole-branch review (Opus).** Scope: the authority rules (Task 3), grants SQL versus seed (Task 1), the audit filter (Task 4), the `/api/hr` gates (Task 6), and the five Review Focus lines.

---

## Self-review notes

- **Spec coverage:**
  - C2 (Task 3); C3 and C4 (Task 1); C10 (Task 5); S4 (Task 4); S5 and S8 grants (Task 1);
  - 3.10 entitlements and `HrmsSettings` (Tasks 2 and 6); 3.11 People nav (Task 8);
  - "both need hrmsCoreEnabled" (Task 3); "SCIM never, CSV super admin only" (Task 3: SCIM verified by test; the CSV goes through `grantRefusal`, and only a super admin passes the HR grantor rule).
  - Out of 1a by the revised build order: the key ring, the maker-checker, the profile, documents, checklists, probation reviews, offboarding and payroll.
- **Type consistency:** `assertMayGrant` becomes async in Task 3 and every caller awaits it. `HrmsStatus.entitled.core` and `enabled.core` feed `HrmsNavState` in Task 8. `hrDocumentStorageMb` is a `PlanningQuota`, not a capability.
- **Proportion:** bodies are left to implementers. Only the migration statement shapes, the refusal messages and the copy are fixed, because tests or users read them verbatim.

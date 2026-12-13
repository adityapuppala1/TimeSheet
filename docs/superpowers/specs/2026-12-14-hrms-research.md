# HRMS module research (read-only; no repo files changed)

Note: `python -m graphify` failed (module missing from the default venv python), so everything below is from grep and reads. Line numbers are approximate where flagged.

## 1. Codebase map

### A1 Roles and permissions
- Role enum: Prisma `RoleName { SUPER_ADMIN ADMIN MANAGER TEAM_LEAD EMPLOYEE }` at apps/api/prisma/schema.prisma:9. `Role` row (line ~143) has `name RoleName @unique` plus `RolePermission[]`. `Permission` rows are string keys (`users:manage`, `audit:view`, ...). `UserRole` (schema.prisma:133) lets a user hold several roles and switch the active one. `User.role` is the active role.
- Shared list: `roles = [...]` at packages/shared/src/index.ts:34. The `permissions` map is at index.ts:~54 (e.g. `USERS_MANAGE: "users:manage"`). The role to permission grants are seeded in apps/api/prisma/seed.ts (~line 224: SUPER_ADMIN gets all; TEAM_LEAD at 244; later `grants.X.push(...)` calls).
- Guards: apps/api/src/middleware/auth.ts:308 `requirePermission(key)` checks `req.user.permissions`. :315 `requireRole([..])` checks `req.user.role` by name. :322 `requireSuperAdmin = requireRole(["SUPER_ADMIN"])`. Permissions are loaded per request from the DB (`user.role.permissions`), so a new permission key is cheap to add.
- Custom roles are NOT supported. `Role.name` is a DB enum, so roles are fixed. Per-role capabilities are editable only through the permission grants, and there is no UI to create roles.
- What must change to add HR and HR_ADMIN (each is a place that enumerates roles):
  1. Prisma enum `RoleName` plus a tenant migration. In MySQL this is an `ALTER TABLE Role MODIFY name ENUM(...)`, which needs the information_schema guard. The `User.role` column is a relation, so only `Role.name` changes. Then insert the `Role` rows.
  2. `roles` in packages/shared/src/index.ts:34, which feeds `RoleName`. Every `z.enum(roles)` follows it automatically, e.g. user.controller.ts:560 (`roles: z.array(z.enum(roles))`).
  3. seed.ts: add the new roles to the Role upsert and to the grants. New tenants are provisioned from the seed, and existing ones need the migration to insert rows and grants (the same fresh-install versus upgrade trap as plan entitlements).
  4. User CSV import: apps/api/src/services/user-csv.service.ts (the role parser at :253 normalises "Team lead" to TEAM_LEAD) and the template text at apps/web/src/lib/user-csv.ts:98, which hardcodes "role is one of SUPER_ADMIN, ADMIN, ...".
  5. SCIM: apps/api/src/controllers/scim.controller.ts hard-sets new users to the EMPLOYEE role (~:209). No change is needed, but SCIM must never be able to assign HR roles (a privilege-escalation surface).
  6. Authority rules: apps/api/src/services/user-authority.service.ts (who may grant which role; "cannot mint its own superior", ~:95). HR and HR_ADMIN need a place in that rank order. A decision is needed on whether HR_ADMIN may grant HR.
  7. Web: apps/web/src/utils/user-admin.ts:63 (`MANAGER_ROLES` set), the role pickers in apps/web/src/pages/AdminPages.tsx and WorkspaceSettings.tsx, apps/web/src/components/OrgChartTree.tsx, and apps/web/src/lib/attendance-team.ts. The help-article `roles` gating is in packages/shared/src/help-articles.ts.
  8. Email role matrix: `EmailRoleMutes = Partial<Record<keyof NotificationPreferences, RoleName[]>>` (shared index.ts:~778, `isEmailRoleMuted` ~:788). A new role appears in the matrix UI automatically if the UI iterates `roles`. Check apps/web settings and email-templates.controller.ts.
  9. Tests that pin role lists (found by grep for TEAM_LEAD): tests/unit/email-role-mutes.test.ts, user-csv-import.test.ts, user-role-assignment.test.ts, help-articles.test.ts, attendance-leave-route-permissions.test.ts, plus the fake directory in tests/helpers/fake-user-directory.ts. The web tests are tests/unit/user-admin.test.ts and join-requests.test.ts.
  10. Roughly 35 services and controllers hardcode `"SUPER_ADMIN"` or `"ADMIN"` (leave, attendance, tickets, changes, probation, approval-delegation, etc.). HR needs per-feature decisions. Prefer new permission keys (`hr:*`) over new role-name checks.
- Design implication: gate HRMS endpoints with new permission keys and give them to HR and HR_ADMIN in the seed and migration. This follows the existing `requirePermission` pattern. Avoid more `requireRole` checks.

### A2 Plan entitlements, verified against the code
The memory note's six places are confirmed. The seed is covered by a spread, so it is not a separate edit:
1. `PlanTierLimits` interface plus `PLAN_TIER_LIMITS` per tier: packages/shared/src/index.ts (interface ~:1224-1233, STARTER ~:1352, TEAM ~:1395, ENTERPRISE ~:1432). Then rebuild packages/shared/dist.
2. The control Prisma `PlanTierLimit` model: apps/api/prisma/control/schema.prisma:~844-849. Add a control migration, e.g. prisma/control/migrations/20261213100000_hr_policies_entitlement/migration.sql. It has an ALTER TABLE ADD COLUMN plus a guarded `UPDATE ... WHERE tier='ENTERPRISE' AND <dependency> AND <still default>`. It is written in canonical `PlanTierLimit` casing.
3. `PlanningCapability` union: apps/api/src/services/plan-limits.service.ts:~104-120, and the resolver map at :~155-159.
4. `OVERRIDABLE_FEATURES`: apps/api/src/utils/feature-overrides.ts:41-56 (`hrPoliciesEnabled: "boolean"`). Without this entry the per-tenant override cannot be set from the console.
5. Platform admin controller key list: apps/api/src/controllers/platform-admin.controller.ts:~833-837.
6. Web console: `PLAN_CAPABILITIES` in apps/web/src/services/platform-admin-api.ts:~240-244 (key, label, hint).
7. Tests: apps/api/tests/unit/plan-tier-claims.test.ts and plan-tier-limit-parity.test.ts (the shared interface and the Prisma model must declare identical fields). Seed: control seed writes `{tier, ...limits}`, so it is covered, but verify with the TEAM tier delete-and-reseed check from the memory note.
- Closest precedent, `hrPoliciesEnabled` (7.6): Enterprise only, and the migration guard also requires `leaveManagementEnabled=TRUE`. Runtime check: `entitlements.hrPoliciesEnabled && entitlements.leaveManagementEnabled && settings.leaveEnabled && ...` (hr-policies.controller.ts:49). Dependencies are expressed in code and in the hint text ("Requires Attendance").
- `attendanceEnabled` is on in TEAM and ENTERPRISE (shared :1395 and :1432). `leaveManagementEnabled` and `hrPoliciesEnabled` are Enterprise only. Attendance is additionally opt-in per workspace via GlobalAttendanceSettings. So there are two layers: the plan entitlement and the tenant's own switch in settings.
- Web gating: the web reads the entitlement through API responses (e.g. `hrPoliciesEntitled` returned from hr-policies.controller.ts:50, `attendanceEnabled` in day-grid) rather than a global feature-flag store. Each module returns an `*Entitled` flag.

### A3 Platform admin
- Plans/tier matrix and per-tenant overrides are edited in apps/api/src/controllers/platform-admin.controller.ts (key lists ~:833; BILLING area label ~shared:230) with the web console in apps/web/src/services/platform-admin-api.ts. The per-tenant override is written via `platform-feature-overrides.service.ts`.
- Rule (feature-overrides.ts header): an override may never silently GRANT past the plan. `classifyOverrides` is the single definition of "grants". The write route uses it to require explicit confirmation or a reason. An override for a key not in `OVERRIDABLE_FEATURES` is not possible by design. Tier edits are also audited via `platform-audit.service.ts`.

### A4 Existing HR-ish data and engines
- User fields (schema.prisma, model User ~:144-300): `employeeCode` (unique), `employmentType` enum (FULL_TIME, PART_TIME, CONTRACT, INTERN), `joinDate` (Date), `dateOfBirth` (Date, private), `gender` (FEMALE, MALE, OTHER; private), `workMode` (OFFICE, REMOTE, HYBRID), `probationEndDate`, `probationConfirmedAt`, `probationReminderFor`, `lastWorkingDate` ("record only", drives exit leave encashment), `siteId` to `AttendanceSite`, `managerId` (self relation "UserManager"), `holidayCalendarId`, `designation`, `department`, `phoneNumber`, `timezone`, `bio`, `avatarUrl`, `hourlyRate`, `onboardingCompletedAt` (first-run gate: phone and timezone, face enrol), `celebrationsOptOut`, `scimExternalId`. Note the field is `joinDate`, not `joiningDate`, and `lastWorkingDate`, not `lastWorkingDay`. Private fields (dateOfBirth, gender) are omitted from reads unless selected by name, via apps/api/src/config/prisma.ts. Missing: address, emergency contact, PAN, bank details, notice period, resignation date, reason for leaving, employee status beyond ACTIVE / INACTIVE / PENDING_VERIFICATION.
- Probation: services/probation.service.ts. The gate is the hrPoliciesEnabled plan flag AND `GlobalAttendanceSettings.probationEnabled`. End date is probationEndDate, else joinDate + probationMonths - 1 day. It supports confirm and extend with an audit-row reason and a reminder worker, and it never changes leave accrual or deactivates anyone. No review form or ratings exist yet.
- WFH: model `WorkFromHomeRequest` (schema.prisma:7427) with status (`LeaveRequestStatus`), quota by quarter, approver / decidedBy, `overriddenBySuperAdmin`, and a source enum. Service: services/work-from-home.service.ts.
- Leave: leave.service.ts, leave.controller.ts, leave-liability, leave-forecast, comp-off. Approvals have fallback to admins or super admins (`leaveApprovalFallback`) and approval delegation (model `ApprovalDelegation` :7217).
- Attendance: records, sites, kiosk, regularisation, overtime, late mark, exports (the payroll export source data).
- Documents and storage today: there is no employee-document store. Files are multer uploads (apps/api/src/middleware/upload.ts: general attachments 25 MB x 8 files, avatars 5 MB, another 15 MB single, face 4 MB frames). The extension allow-list is at upload.ts:~36 (pdf, office docs, images, zip, code). `.html .js .svg` are excluded. Raw bytes land in a non-public staging dir, then `services/attachment-storage.service.ts` moves them to `<documents>/<orgId>/<name>` (images converted to webp, others gzip, with a sha256 checksum, `storageKey`, `fileCategory`). Disk only; no S3 or MinIO. Paths come from config/storage-paths.ts (`STORAGE_ROOT`, `STORAGE_DOCUMENTS_DIR`, `STORAGE_AVATARS_DIR`, `STORAGE_FACE_DIR`). The face tree is blocked from the public `/uploads` mount (`isInsideNonPublicSubtree`). `/uploads` is served by express.static with `Content-Disposition: attachment` and a signed grant (app.ts) cross-checked against the org id. IMPORTANT: the documents tree is still under that static mount, so the HR document store needs its own non-public subtree and an authenticated streaming route. No virus scanning anywhere. Encryption: only secrets use `utils/encryption.ts` (`encryptSecret/decryptSecret`, e.g. MFA secrets). There is no file encryption at rest and no field-level encryption helper for PII. Note the existing `Attachment` model is timesheet-scoped (FK `timesheetId`), so it cannot be reused for HR documents. Ticket attachments and `TicketDocumentLink` are separate.
- Approval and workflow engines for maker-checker:
  - `ApprovalRequest` / `ApprovalStep` (schema.prisma:4486/4526): ticket-bound (FK `ticketId` required), sequential or parallel, with `quorum`. Cannot be reused directly because it is tied to tickets.
  - `ChangeRequest` + `ChangeApproval` (:5625, :6164): rounds, reason, SLA dueAt. Also ticket-bound, and heavy.
  - Leave and WFH approval (status enum plus approverId, decidedById, onBehalfOf, `overriddenBySuperAdmin`), timesheet approval (approval queue, delegation). All are bespoke per feature.
  - So there is no generic maker-checker. Recommendation: a small generic `HrChangeRequest` table (entityType, entityId, payload before and after, makerId, checkerId, status, reason) with a rule that checker != maker enforced in the service, and reuse `ApprovalDelegation` ideas.
- Checklist-likes: `TicketChecklistItem` (:2928, per ticket), the dashboard first-run checklist and `onboarding.service.ts` (profile and face; not an HR onboarding). No reusable template-based checklist. A new `ChecklistTemplate` / `ChecklistInstance` / `ChecklistTask` model is needed.
- Audit: `audit()` in services/audit.service.ts writes `AuditLog` (actor, action, entity, entityId, metadata, before / after JSON, ipAddress, actorType). Platform side: platform-audit.service.ts. Use before/after for HR changes, and log document READS (audit trail for PII access).
- Notifications and email: `dispatchNotification` (services/notify.service.ts), categories gated by `NotificationPreferences` toggles plus the role-mute matrix. Templates are compiled in services/mail-templates.ts (`templates`), with the variable registry `TEMPLATE_VARIABLES` in services/template-store.service.ts (the admin editor uses it for preview and validation; a new template needs entries in both plus the controller). The super-admin BCC (`bccSuperAdminOnAllEmails`) copies HR mail, which is a PII leak risk for confidential notices (probation.service.ts already keeps the extension reason in-app for that reason).

### A5 Conventions for a new module
- Tenant migrations: apps/api/prisma/migrations/<timestamp>_<name>/migration.sql, with the header `-- @rerunnable` and the guard pattern `SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME=... AND COLUMN_NAME=...); SET @sql := IF(@col=0,'ALTER ...','SELECT 1'); PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;` (see 20261213100000_hr_policies). New tables need the equivalent table guard. Latest tenant migration: 20261213120000_leave_per_event. Control migrations are in prisma/control/migrations, in canonical `PlanTierLimit` casing (the 2.4.0 lesson, docs/DATABASE.md). Every tenant gets the migration via `migrate deploy`.
- Help articles: packages/shared/src/help-articles.ts `HELP_ARTICLES` (:62); each has `id`, `where` (a real nav path), `steps`, `roles`, optional `screenshot`. This also feeds Ask AI. Guard: apps/api/tests/unit/help-articles.test.ts.
- Ship-feature (.claude/skills/ship-feature/SKILL.md): landing `FEATURES` in Landing.tsx, PitchDeck.tsx `SURFACES/MOATS/NEXT` and scripts/pitch-export/content.mjs, help articles, Ask AI tools (add the name to ask-ai-chat.test.ts), screenshots via tests/e2e/screenshots.spec.ts, docs (API.md, README, NEW_ORGANIZATION_SETUP.md), env vars in compose and Helm, then VERSION, CHANGELOG, Chart.yaml appVersion. Plan-tier claims come from `PLAN_TIER_LIMITS` and are guarded by plan-tier-claims.test.ts.

## 2. Domain features per module (MVP / later)

Onboarding / pre-boarding
- MVP: candidate or new-joiner record (name, personal email, planned joinDate, designation, department, manager, site, employmentType) that converts to a User on joining; joining checklist templates with tasks owned by role (HR, IT, manager, employee); due dates relative to joinDate (e.g. -3, 0, +7 days); per-task status, comment and attachment; progress bar; reminders for overdue tasks; new-joiner self-serve tasks (fill profile, upload documents, acknowledge policies).
- Later: offer-letter generation and e-accept (e-signature is a legal grey area; start with "upload signed copy"); welcome-kit/IT provisioning integrations; buddy assignment; 30/60/90-day plans; background-verification tracking.
- Pitfalls: creating a User early means a paid seat and a login before joining (use a pre-joiner record that does not count as a seat); joinDate edits must re-date checklist tasks; checklist templates must be versioned so editing a template does not rewrite live instances; tasks owned by a role need an explicit assignee when that role has several people.

Probation
- MVP: reuse the existing probation service; add review checkpoints (e.g. 30/60/90), a manager review form (rating plus comments), an HR confirmation letter, and the outcomes confirm / extend / terminate.
- Later: configurable review forms, goal tracking.
- Pitfalls: confirmation must not be possible by the manager alone for extend or terminate (maker-checker); extension reasons are confidential (keep out of BCC email); probation length and notice period differ by contract.

Employee self-service profile (My Profile) with change requests
- MVP: view own HR profile (personal details, address, emergency contacts, bank details for payroll hand-off, statutory IDs). Low-risk fields (phone, address, emergency contact, photo) are edit-direct with audit. High-risk fields (legal name, DOB, PAN, Aadhaar reference, bank account, IFSC) go through a change request that HR approves, with before/after shown to the checker.
- Later: custom fields per tenant, field-level visibility per role, bulk HR edit via CSV.
- Pitfalls: a change request for the bank account is the classic payroll-fraud vector (add an out-of-band notice to the employee's work email and a cooling period); only one open request per field; showing the checker the old value masked.

My Documents / document management
- MVP: per-employee folders by type (ID proof, address proof, education, offer letter, appointment letter, relieving letter, payslips as uploads only, policy acknowledgements); upload by employee or HR; document status (pending, verified, rejected with reason) by HR; expiry date with reminders (visa, contracts, certifications); company policy library with read-and-acknowledge tracking; role-based access (employee sees own; HR sees all; manager sees none or only non-sensitive); download audit.
- Later: e-signature, templates with merge fields for letters, retention/auto-purge schedules, OCR of IDs, DigiLocker.
- Pitfalls: the current upload path is served publicly by the signed `/uploads` grant, and HR docs need an authenticated stream route and a non-public tree; no virus scan; no encryption at rest; large 25 MB limits and allow-lists include code and zip (HR docs should allow pdf and images only); deleting a user must not orphan or leak files; legal retention (e.g. keep employment records for 7-8 years after exit under common Indian practice, but confirm with counsel) conflicts with "right to erasure".

Offboarding (exit)
- MVP: resignation request by the employee (or HR on behalf), notice period (from the contract or the policy; auto-computed last working date; the manager and HR can shorten or waive with a reason, a maker-checker action), exit checklist template (asset return, access revocation, knowledge transfer, no-dues from IT, finance and admin, library), task owners and due dates relative to lastWorkingDate, exit interview form, F&F hand-off item (final settlement computed externally, with leave encashment from the existing exit-encashment feature), relieving letter upload, user deactivation on LWD with an audit trail.
- Later: asset register integration, exit interview analytics, rehire flag, alumni portal, notice buyout calculation.
- Pitfalls: LWD changes affect leave encashment and payroll cut-off (the existing `lastWorkingDate` is "record only", so tie it to the checklist); access must be revoked on LWD even if checklist tasks are open (hard deactivation job, with session revocation); a deactivated user must remain visible in reports and approvals history; terminated-for-cause versus resignation have different documents; do not email exit reasons to the super-admin BCC.

Payroll hand-off (checklist plus export, no salary calculation)
- MVP: monthly payroll period (cut-off dates); a checklist per period (attendance finalised, leave approved, regularisations closed, new joiners confirmed, leavers confirmed, bank change requests applied, reimbursements collected, input file generated, file sent, provider confirmation, payslips distributed); a CSV export with one row per employee: employeeCode, name, joinDate, lastWorkingDate, status (new / leaver / active), working days, paid days, LOP days, leave taken by type, overtime hours, late marks, WFH days, bank/PAN only if the tenant opts in, plus a lock of the period after export (re-open needs a checker). Column mapping profiles per provider (keka, greytHR, Zoho Payroll, RazorpayX, generic).
- Later: provider API pushes, variable pay and reimbursement inputs, arrears handling, statutory calendar reminders (PF/ESI/TDS due dates), payroll variance report.
- Pitfalls: LOP depends on approved leave and attendance regularisations that can still change after export, so lock the period and record a hash and snapshot of the exported data; cross-month leave splits; half days; joiners and leavers mid-month (pro-rata is the provider's job, so just supply dates); never put salary figures in this module; CSV injection (prefix `=+-@` cells); the export is PII, so audit each download.

India-specific
- PAN, Aadhaar, bank account, UAN and ESI numbers are statutory identifiers. Aadhaar is regulated (Aadhaar Act and the UIDAI masking rules): store only the last 4 digits or a reference, never the full number unless there is a lawful need; do not store Aadhaar images unless mandated. DPDP Act 2023 applies: purpose limitation, consent notice, and correction and erasure rights balanced against retention duties. Notice periods are contractual (commonly 30-90 days, typically 1-3 months), with the Shops and Establishments Acts of each state setting the minimums. F&F is commonly due within 30-45 days under company policy (the Code on Wages sets 2 working days for dues, which needs confirmation by counsel). Gratuity applies after 5 years of service. Probation is often 3-6 months. Relieving and experience letters are standard exit documents. Leave encashment on exit is already built.

## 3. Recommended role model

Roles (new): `HR` and `HR_ADMIN`, added to the `RoleName` enum.
- HR (operator): runs day-to-day people ops. Create and edit pre-joiner records and checklist instances; complete HR-owned tasks; view all employee profiles and documents (not payroll or bank fields unless granted the `hr:sensitive:view` permission); verify and reject documents; raise change requests on behalf of employees (a maker); extend probation as a maker; log offboarding steps; generate the payroll hand-off draft. Cannot approve their own requests; cannot change role grants, plan or settings.
- HR_ADMIN (policy owner and checker): everything HR can do plus manage checklist templates, probation and notice policies, document types and retention, and payroll periods; approves (checks) HR requests; sees sensitive fields (bank, PAN) and the audit view of PII access; locks and re-opens payroll periods; can waive notice periods (with a reason). Does not get SUPER_ADMIN capabilities (billing, SSO, role grants, plan).
- Relation to the existing roles: ADMIN and SUPER_ADMIN keep their current powers, and the new HR permissions are a separate set (`hr:view`, `hr:manage`, `hr:approve`, `hr:sensitive:view`, `hr:templates:manage`, `hr:payroll:manage`, `hr:documents:verify`). SUPER_ADMIN gets all (already automatic, since the grants use `Object.values(permissions)`). Whether plain ADMIN gets HR permissions is an open decision (see section 5); the safest default is no, to keep the separation of duties. MANAGER and TEAM_LEAD get no HR data except for their own reports' checklist tasks and probation review.
- Multi-role: the existing `UserRole` switching lets a person be an EMPLOYEE and also HR, so HR staff keep their own My Profile as EMPLOYEE. Keep it that way, and note that HR people must not approve their own requests even when they hold both roles (checker != maker by user id, not by role).
- Prefer permission keys over role-name checks (see A1).

Maker-checker matrix (maker acts, a different checker approves; the same user can never do both):

| Action | Maker | Checker | Reason |
|---|---|---|---|
| Change bank account, PAN, legal name, DOB (employee request) | Employee or HR | HR_ADMIN (HR if the maker is an employee) | payroll fraud, identity |
| HR edits another person's sensitive field | HR | HR_ADMIN | four-eyes |
| Extend probation / terminate in probation | Manager or HR | HR_ADMIN | confidentiality, legal |
| Confirm probation | Manager recommends | HR confirms (maker-checker only if the policy requires it) | low risk |
| Waive or shorten notice period; change last working date | HR | HR_ADMIN | payroll impact |
| Accept resignation / approve exit | Manager | HR (then HR_ADMIN for waivers) | |
| F&F hand-off sign-off | HR | HR_ADMIN | financial |
| Lock / re-open a payroll period; export release | HR | HR_ADMIN | the export is a financial input |
| Delete or purge an employee document, override a retention rule | HR | HR_ADMIN | deletion |
| Edit checklist and policy templates | HR_ADMIN | none (audited), or SUPER_ADMIN for a policy change | |
| Grant HR or HR_ADMIN roles | SUPER_ADMIN | second SUPER_ADMIN where there is more than one | privilege |
| Access revocation on exit | automatic on LWD | none | |

## 4. Recommended plan-tier gating

Today: attendance is TEAM and ENTERPRISE; leave and hrPolicies are ENTERPRISE only. Proposed entitlement keys (boolean, all added in the six places and in `OVERRIDABLE_FEATURES`):
- `hrmsCoreEnabled` (HR roles, employee records, My Profile with direct edit, audit): TEAM and ENTERPRISE. This is the master switch. Dependency: none.
- `hrmsDocumentsEnabled` (My Documents, expiry reminders, policy acknowledgements): TEAM and ENTERPRISE. Optional quota `maxHrDocumentStorageMb` per tier (e.g. TEAM 1 GB, ENTERPRISE 10 GB or unlimited) since there is no storage cap today. Requires core.
- `hrmsOnboardingEnabled` (pre-boarding, joining checklists): TEAM and ENTERPRISE. Requires core.
- `hrmsChangeRequestsEnabled` (profile change requests and the maker-checker engine): ENTERPRISE (TEAM keeps direct edit). Requires core.
- `hrmsProbationReviewsEnabled`: extends `hrPoliciesEnabled`, so ENTERPRISE (or fold into hrPolicies).
- `hrmsOffboardingEnabled` (resignation, notice, exit checklist, exit interview): ENTERPRISE. Requires core. The F&F item benefits from leave and hrPolicies.
- `hrmsPayrollHandoffEnabled` (payroll checklists plus export): ENTERPRISE. Requires attendance (and leave for LOP).
- STARTER: none (all false, as with attendance).
- Roles HR and HR_ADMIN exist in every tenant's enum, but a tenant without `hrmsCoreEnabled` should be unable to assign them (enforce in user-authority and CSV and SCIM, otherwise there are phantom roles with no features).
- Each tenant also needs its own settings switch (as with attendance) so enabling the entitlement does not instantly change the product for everyone. Default the HRMS UI to hidden until configured.
- A downgrade should disable creation but keep the data readable, per the plan-limits philosophy ("losing a view is a recoverable annoyance"), and document export stays available.

## 5. Risks and open questions
- Role migration: modifying a MySQL enum on a large `Role` table is trivial, but every tenant DB must receive the inserted Role rows and permission grants. Existing tests and 35+ hardcoded role checks need review. Decide whether ADMIN gets HR permissions by default.
- Seed versus migration trap (plan entitlements memory): new entitlement columns need a guarded migration UPDATE for upgrades AND the seed spread for fresh installs. Verify with the TEAM delete-and-reseed check; STARTER proves nothing.
- Document storage is the largest gap: no authenticated per-file streaming, no non-public documents tree, no virus scan (consider ClamAV or an upload-time scan hook), no encryption at rest (suggest AES-256-GCM envelope encryption with per-tenant keys via `utils/encryption.ts` extended, or a volume-level answer), no storage quota, and the 25 MB general limit is too lax for IDs. Decide whether S3-compatible storage is in scope.
- PII at rest: column-level encryption for bank account, PAN and Aadhaar reference (the existing `encryptSecret` only handles secrets), masked display, reveal-on-click with an audit entry. Search or uniqueness on encrypted columns needs a blind-index hash.
- The super-admin BCC on all mail would copy confidential HR mail. Add an exemption for HR categories, in line with the memory note on the email role matrix.
- Maker-checker: no generic engine exists; building one (HrChangeRequest) is new core. Questions: what if the tenant has only one HR person (allow SUPER_ADMIN as the checker with a flag)? Should the checker's decision be time-limited? Self-approval of a request by someone holding two roles must be blocked by user id.
- Seats: pre-joiners and ex-employees must not consume paid seats (see how `countActiveSeats` excludes agents).
- Retention versus erasure under the DPDP Act: needs a policy per document type, and a legal review of retention periods (the figures above are unverified).
- Aadhaar: confirm the product will not store the full number or image.
- Data model gaps: no notice period, resignation date, reason, exit status, personal email, address or emergency contact fields; decide between columns on `User` (which is already very wide) and a new `EmployeeProfile` 1:1 table with private-by-default access (recommended).
- Scope check: "payroll" excludes salary calculation, so avoid fields for salary or CTC in MVP; if bank details are collected, they are sensitive.
- Existing `lastWorkingDate` and `probationEndDate` have live behaviour (encashment, reminders); the new offboarding flow must write through the existing services rather than duplicating them.
- E-signature and offer letters have legal implications in India (IT Act accepts e-sign, but Aadhaar eSign needs a provider). Defer to "later".
- Ship surfaces: help articles with role gating (HR roles must be recognised by help-articles.test.ts), Ask AI must NOT expose HR data tools without per-role guards (the AI tools are read-only but inherit the caller's permissions: check `ai-capability.registry.ts`), pitch deck and landing entries.

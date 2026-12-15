# HRMS module: design

Date: 2026-12-14. Status: approved by delegation. The user said: "you make the best decision ... take full
control, full responsibility". Research notes: `docs/superpowers/specs/2026-12-14-hrms-research.md`.

## 1. Intent

HICS, the first customer, runs its people operations in spreadsheets and email. TimeSphere already holds
attendance, leave, WFH and probation. The user wants the rest of the employee lifecycle in the same product:
**Onboarding, joining checklists, probation, attendance and leave, My Profile, My Documents, offboarding
(exit) and payroll checklists**. It needs two new roles, **HR** and **HR Admin**, with maker-checker where it
matters, and every HRMS feature must be **configurable per plan tier and controllable from the platform admin
console**.

What success looks like: an HR person can take a new joiner from "offer accepted" to "confirmed after
probation" to "relieved", and hand clean monthly inputs to the payroll provider, without leaving TimeSphere.
Every sensitive change is seen by a second person.

### Goals
- G1. Roles HR and HR_ADMIN, with permission keys `hr:*`, a separation of duties, and maker-checker.
- G2. A reusable checklist engine (templates, then per-person runs, then tasks with owners and relative due
  dates). Onboarding, offboarding and payroll all use it.
- G3. My Profile: an extended employee record (personal, contact, emergency, statutory, bank). Low-risk
  fields are edited directly; sensitive fields go through a change request that a checker approves.
- G4. My Documents: a secure, per-employee document store (non-public, encrypted at rest, an authenticated
  download that is audited), with HR verification, expiry reminders, and a company policy library with
  read-and-acknowledge.
- G5. Onboarding: a pre-joiner record that does NOT take a paid seat and becomes a User on joining, plus a
  joining checklist.
- G6. Probation: the existing service, plus a manager's review and a maker-checker on extension.
- G7. Offboarding: resignation, notice period and last working day, an exit checklist, an exit interview,
  the F&F hand-off item, and automatic deactivation on the last working day.
- G8. Payroll hand-off: monthly periods, a period checklist, a CSV export (with provider column profiles),
  and lock and re-open through maker-checker. **No salary calculation, ever.**
- G9. Plan-tier entitlements per module, with per-tenant overrides from the platform console, and a
  per-workspace on/off switch.

### Non-goals
- Salary, CTC, payslip generation and statutory computation (PF, ESI, TDS). The provider does these.
- E-signature, offer-letter generation, OCR, DigiLocker and background-verification integrations (later).
- Custom roles. Roles stay a fixed enum; only the permission grants change.
- S3 storage. Disk storage stays behind the existing storage-paths abstraction, so S3 can be added later.

### Anti-goals (a failure even if it "works")
- An HR document reachable without authentication, or through the public `/uploads` mount.
- Any user approving their own request, including someone who holds two roles.
- A full Aadhaar number or Aadhaar image stored anywhere.
- HR-confidential mail (exit reasons, probation outcomes, bank changes) copied to the super-admin BCC.
- A plan downgrade that deletes or hides HR data with no way to export it.

## 2. Approaches considered

1. **One generic "HR workflow" engine** (BPMN-like: states, transitions, forms). It is the most flexible,
   but months of work, and most SMB tenants never configure it. Rejected.
2. **Bespoke flows per module**, the way leave and WFH were built. Fast for one module, but onboarding,
   offboarding and payroll would each re-implement tasks, owners, due dates and reminders. Rejected.
3. **Two small shared engines plus thin modules (CHOSEN).**
   - a *checklist engine* (template, run, task);
   - a *maker-checker engine* (`HrChangeRequest`);
   - the modules (profile, documents, onboarding, offboarding, payroll) are thin layers that use them.

   This matches how the codebase already reuses services (the leave approval fallback, approval
   delegation), and each module ships on its own.

## 3. Decisions (my calls, under the user's delegation)

### 3.1 Roles and permissions
- Add `HR` and `HR_ADMIN` to the `RoleName` enum and to the shared `roles` list. The rank (user-authority)
  is SUPER_ADMIN > ADMIN > HR_ADMIN > HR > MANAGER > TEAM_LEAD > EMPLOYEE, for "who may assign which role"
  only.
  - Only SUPER_ADMIN may assign HR_ADMIN. SUPER_ADMIN or HR_ADMIN may assign HR.
  - The plain ADMIN role gets **no** HR data permissions by default (separation of duties). A super admin can
    still grant them.
- New permission keys:
  - `hr:view`: the people directory and HR profiles; sensitive fields masked.
  - `hr:manage`: act as maker; run checklists; edit non-sensitive fields; upload and verify documents.
  - `hr:approve`: act as checker.
  - `hr:sensitive:view`: reveal the masked fields (each reveal is audited).
  - `hr:config`: templates, document types, notice and probation policy, payroll profiles.
  - `hr:payroll`: payroll periods and exports.
- Grants: HR gets view, manage and payroll. HR_ADMIN gets all six. SUPER_ADMIN gets all (automatic).
  MANAGER and TEAM_LEAD get nothing new; they act only on tasks assigned to them and on their reports'
  probation reviews, checked by assignment and not by permission.
- SCIM and the user CSV import can never assign HR or HR_ADMIN (CSV: a super admin only; SCIM: never). A
  tenant without `hrmsCoreEnabled` cannot assign either role.
- People keep multiple roles through `UserRole`, so HR staff use their own My Profile as an EMPLOYEE.

### 3.2 Maker-checker engine
- Table `HrChangeRequest`:
  - `id`, `kind` (PROFILE_SENSITIVE | PROBATION_EXTEND | PROBATION_TERMINATE | NOTICE_WAIVE | LWD_CHANGE |
    PAYROLL_REOPEN | DOCUMENT_PURGE | FNF_SIGNOFF), `subjectUserId`, `payload` (JSON: the change),
    `before` (JSON, masked for sensitive fields), `makerId`, `checkerId?`;
  - `status` (PENDING | APPROVED | REJECTED | CANCELLED | EXPIRED), `reason`, `decisionNote`, `createdAt`,
    `decidedAt`, `expiresAt` (14 days).
- Rules, enforced in the service and covered by unit tests:
  - checker.id != maker.id, and != subjectUserId (no approving your own bank change);
  - the checker needs `hr:approve`;
  - at most ONE pending request per (kind, subject, field);
  - the payload is applied inside the same transaction as the APPROVED status flip, using a conditional
    update on `status=PENDING`, so a double approve applies once;
  - an expired request cannot be approved.
- Single-HR tenants: if no other user holds `hr:approve`, a SUPER_ADMIN can be the checker. The maker can
  still never check.
- Notifications go in-app, plus email WITHOUT the sensitive values. HR categories are exempt from the
  super-admin BCC.
- The subject is always notified of a sensitive change to their own record, by email to their work
  address. This out-of-band notice is the payroll-fraud guard.

### 3.3 Checklist engine
- `HrChecklistTemplate`:
  - `id`, `kind` (ONBOARDING | OFFBOARDING | PAYROLL), `name`, `version`, `active`, `archivedAt`;
  - tasks are stored as `HrChecklistTemplateTask` rows (`title`, `description`, `ownerRole` (HR | IT |
    MANAGER | EMPLOYEE | FINANCE | ADMIN), `ownerUserId?`, `offsetDays` (relative to the anchor date),
    `required`, `sortOrder`, `requiresDocumentTypeId?`).
- `HrChecklistRun`:
  - `id`, `templateId`, `templateVersion`, `kind`, `subjectUserId?` (or `preJoinerId?`), `payrollPeriodId?`;
  - `anchorDate` (the join date, the last working day, or the period end), `status` (OPEN | DONE |
    CANCELLED).
- `HrChecklistTask`:
  - a COPY of the template task: a run never changes when its template is edited (versioning by copy);
  - `assigneeId?` (resolved at start: MANAGER = the subject's manager, EMPLOYEE = the subject, a role = the
    template's ownerUserId or left unassigned in the HR queue);
  - `dueDate`, `status` (TODO | DONE | SKIPPED | BLOCKED), `doneById`, `doneAt`, `note`.
- Moving the anchor date (a join date or last working day change) re-dates the open tasks. Done tasks keep
  their dates.
- A daily worker sends overdue reminders, batched one digest per assignee.
- Seeded starter templates, editable: "Standard joining", "Standard exit" and "Monthly payroll inputs",
  with India-typical tasks.

### 3.4 My Profile (EmployeeProfile)
- A new 1:1 table `EmployeeProfile` keyed by `userId`, rather than more columns on the already wide User
  table. It is private by default and never part of the general user payloads.
- Fields:
  - personal email, address (current and permanent), emergency contacts (JSON, at most 3), blood group,
    marital status, nationality, notice period days (an override);
  - `panEnc`, `panLast4`, `aadhaarLast4` (ONLY the last 4: anti-goal), `uanEnc`;
  - `bankAccountEnc`, `bankAccountLast4`, `bankIfsc`, `bankName`, `accountHolderName`;
  - `legalName`.
- Sensitive fields: legalName, PAN, Aadhaar last 4, UAN, all bank fields, and (on User) dateOfBirth.
  - Encrypted with AES-256-GCM using the existing `utils/encryption.ts` key material, extended with a
    generic `encryptField`/`decryptField`.
  - Shown masked (`XXXX1234`). A reveal needs `hr:sensitive:view` and writes an audit row.
- The employee edits low-risk fields directly (audited). For a sensitive field they submit a change request
  (PROFILE_SENSITIVE) that an HR checker approves.
- HR editing someone else's sensitive field is also a request, approved by a different checker.

### 3.5 My Documents
- `HrDocumentType`:
  - `name`, `category` (IDENTITY | ADDRESS | EDUCATION | EMPLOYMENT | POLICY_ACK | OTHER),
    `employeeCanUpload`, `requiresVerification`, `hasExpiry`, `retentionYearsAfterExit` (default 8),
    `sensitive`;
  - seeded: PAN card, Aadhaar (masked copy only, with a warning), passport, address proof, degree
    certificate, offer letter, appointment letter, relieving letter, experience letter, NDA.
- `HrDocument`:
  - `userId` or `preJoinerId`, `typeId`, `fileName`, `mime`, `sizeBytes`, `sha256`, `storageKey`;
  - `status` (PENDING | VERIFIED | REJECTED), `rejectReason`, `expiresOn?`;
  - `uploadedById`, `verifiedById`, `deletedAt`.
- Storage:
  - a NEW non-public tree `STORAGE_HR_DIR` (default `<STORAGE_ROOT>/hr`), outside the `/uploads` static
    mount, and added to `isInsideNonPublicSubtree` as defence in depth;
  - files are encrypted at rest (AES-256-GCM, a random per-file data key wrapped with the app key);
  - only PDF, PNG, JPEG or WebP, checked by magic bytes and not only the extension; at most 10 MB;
  - served only by `GET /api/hr/documents/:id/download`, which checks access, decrypts, streams as
    attachment with `X-Content-Type-Options: nosniff`, and writes an audit row (`hr.document_viewed`).
- No virus scanning in v1. It is recorded as a known gap in the docs and README, with a pluggable hook
  `scanHrUpload()` that is a no-op unless `CLAMAV_HOST` is set (later).
- Access:
  - the employee sees their own documents;
  - `hr:view` sees all, except that a document of a `sensitive` type needs `hr:sensitive:view`;
  - managers see none.
- Deletion is a soft delete. A purge (the bytes) is a DOCUMENT_PURGE change request.
- A daily worker sends expiry reminders (30 days and 7 days before), to the employee and the HR queue.
- Policy library: an HR_ADMIN uploads a policy (a `POLICY_ACK` type, owned by the company and not by a
  person) and targets "everyone" or the scope axes (employment type, site). Employees read it and click
  "I have read and accept"; the acknowledgement row records the user, version, timestamp and IP. HR sees
  who is still pending.
- Quota per tier: `hrDocumentStorageMb` (TEAM 2048, ENTERPRISE 20480). Uploads are refused above it.

### 3.6 Onboarding
- `HrPreJoiner`:
  - name, personal email, phone, planned join date, designation, department, managerId, siteId,
    employmentType, `status` (OFFERED | ACCEPTED | JOINED | WITHDRAWN), `userId?` (set on conversion);
  - it is NOT a User, so it takes no seat and has no login.
- Pre-boarding tasks that need the joiner (upload documents, fill the profile) are done by HR on their
  behalf in v1. A pre-joiner portal link is a "later" item.
- "Convert to employee" creates the User through the existing user-creation path, so plan seat limits,
  the invite email and the employee code all apply. It then moves the documents and the open checklist run
  to the user, and sets joinDate (which drives the probation dates).
- Starting the joining checklist is a button on the pre-joiner, or automatic when "convert" is used
  without a run.

### 3.7 Probation (extends 7.6)
- `HrProbationReview`:
  - `userId`, `checkpoint` (e.g. 30/60/90 days, from settings), `reviewerId` (the manager);
  - `rating` (1-5), `strengths`, `improvements`, `recommendation` (CONFIRM | EXTEND | TERMINATE), `submittedAt`.
- The manager submits it. HR confirms. EXTEND and TERMINATE become change requests checked by HR_ADMIN.
- It writes through the existing `probation.service.ts` confirm and extend functions, never duplicating
  them.
- The outcome text stays in-app; the email says "an update is waiting".

### 3.8 Offboarding
- `HrExit`:
  - `userId`, `type` (RESIGNATION | TERMINATION | END_OF_CONTRACT | OTHER), `submittedAt`, `reason`
    (confidential), `noticeDays` (the policy default by employment type, or the profile override);
  - `proposedLastDay`, `lastWorkingDate`, `status` (SUBMITTED | ACCEPTED | WITHDRAWN | COMPLETED);
  - `exitInterview` (JSON answers), `fnfStatus` (PENDING | HANDED_OFF | SIGNED_OFF), `rehireEligible?`.
- The employee resigns from My Profile, or HR records it.
  - The manager accepts, then HR accepts.
  - Waiving or shortening the notice period (an LWD_CHANGE or NOTICE_WAIVE) needs a checker.
  - Accepting writes `User.lastWorkingDate` through the existing path (leave encashment already uses it)
    and starts the exit checklist anchored on the last working day.
- The F&F hand-off is a checklist task plus an FNF_SIGNOFF change request.
- Deactivation: a daily worker deactivates the user at the end of their last working day (sessions
  revoked, through the existing deactivate path), even if tasks are still open. History stays.
- The exit interview is a fixed v1 form of five questions, visible only to HR.

### 3.9 Payroll hand-off
- `HrPayrollPeriod`:
  - `month` (YYYY-MM, unique), `cutoffDate`, `status` (OPEN | LOCKED);
  - `lockedById`, `lockedAt`, `exportSha256`, `exportSnapshot` (JSON of the rows as exported);
  - the period checklist run.
- Export, `GET /api/hr/payroll/:month/export.csv?profile=generic|keka|greythr|zoho|razorpayx`:
  - one row per person active in the month: employeeCode, name, join date, last working day, status
    (NEW | LEAVER | ACTIVE), calendar days, working days, paid days, LOP days, leave days by type, half
    days, overtime hours, late marks, WFH days;
  - bank and PAN only if `includeBankInPayrollExport` is on (default off) AND the caller has
    `hr:sensitive:view`;
  - figures come from the existing shared day resolver (the same numbers as the attendance summary);
  - CSV-injection safe, UTF-8 with a BOM, and every download audited.
- Provider profiles change only column names and order, and live in one pure mapping module.
- Lock freezes the snapshot. Changes to leave or attendance after the lock are listed as "changed since
  lock" on the period. Re-opening is a PAYROLL_REOPEN change request.

### 3.10 Plan tiers and switches
- New boolean entitlements (all six places, plus `OVERRIDABLE_FEATURES`):
  - `hrmsCoreEnabled` (roles, profile, maker-checker): TEAM and ENTERPRISE;
  - `hrmsDocumentsEnabled`: TEAM and ENTERPRISE, requires core;
  - `hrmsOnboardingEnabled`: TEAM and ENTERPRISE, requires core;
  - `hrmsOffboardingEnabled`: ENTERPRISE, requires core;
  - `hrmsPayrollEnabled`: ENTERPRISE, requires core and attendance.
- Plus the numeric `hrDocumentStorageMb` (STARTER 0, TEAM 2048, ENTERPRISE 20480).
- Probation reviews ride on the existing `hrPoliciesEnabled` plus core.
- The control migration sets them for existing tiers with a guarded UPDATE. The seed spread covers fresh
  installs; verify with the TEAM delete-and-reseed check.
- Workspace switch: `HrmsSettings` (a single row: `enabled`, per-module switches, `noticeDaysByType`,
  `probationReviewCheckpoints`, `includeBankInPayrollExport`, `checkerFallbackToSuperAdmin`). Configured in
  Workspace settings > People (HR), a new tab that a super admin or `hr:config` can see.
- On a downgrade, creation is blocked but the data stays readable and exportable. Data is never deleted.

### 3.11 Surfaces (web)
- A new top-level nav group "People" (shown when core is entitled AND enabled AND the user has `hr:view`),
  with: Directory, Onboarding, Exits, Approvals (the change-request inbox), Documents (pending verification
  and expiring), Payroll, and Templates (`hr:config`).
- Every employee gets a "My Profile" page extension (tabs: Personal, Contact, Bank & IDs, Documents,
  Policies) and a "Resign" action.
- Manager: the "My team > Probation reviews" and "My tasks" (checklist tasks assigned to me) widgets.
- Mobile first: cards below md, and touch targets of 44px.

### 3.12 Ship surfaces
Help articles (role-gated, including HR roles), API.md, README, NEW_ORGANIZATION_SETUP, landing FEATURES,
the pitch deck, CHANGELOG, VERSION 7.7.0 (or 8.0.0 if roles count as a major change; decided at ship
time). Ask AI gets NO HR data tools in v1.

## 4. Build order (each phase is shippable and tested before the next)
1. Foundations: roles, permissions, entitlements, settings switch, encryption helpers, the
   maker-checker engine, the People nav shell.
2. My Profile (EmployeeProfile) plus sensitive-field change requests.
3. My Documents (secure store, types, verification, expiry, policy acknowledgement).
4. Checklist engine plus Onboarding (pre-joiners, conversion).
5. Probation reviews.
6. Offboarding.
7. Payroll hand-off.
8. Ship surfaces, a full live role test, and the gates.

## 5. Left to the builder
Exact column names, route shapes within the `/api/hr/*` prefix, UI layout details, and the text of the
email templates, following the house conventions (idempotent tenant migrations, zod validation, audit rows,
React Query keys `["hr", ...]`).

## 6. Builder-check corrections (2026-12-14). ALL ACCEPTED; these override sections 3-4 where they differ

Code facts the first draft got wrong:
- C1 Payroll: `PayrollMonthLock`/`PayrollMonthSnapshot` (schema ~7006/7025), `payroll-export.service.ts`,
  `payroll-lock.service.ts` and `payroll-month-guard.service.ts#assertMonthOpen` (which REFUSES changes to
  a locked month) already exist. NO `HrPayrollPeriod`. Phase 7 instead:
  - extends the existing lock and export: the provider column profiles are maps over `payrollCsv`;
  - unlock becomes a PAYROLL_REOPEN change request when HRMS is on;
  - adds a payroll checklist run per month;
  - includes people deactivated within the month (days after their last working day are marked n/a);
  - is gated on `hr:payroll`, or on today's ADMIN gate while HRMS is off.
- C2 user-authority has no rank: `grantRefusal` (`user-authority.service.ts:97`) reserves only SUPER_ADMIN.
  Add:
  - HR_ADMIN is grantable by SUPER_ADMIN only;
  - nobody may grant themselves HR or HR_ADMIN;
  - both roles need `hrmsCoreEnabled`;
  - the same check in `join-request.service.ts:168`;
  - `actOnRefusal` protects HR_ADMIN holders from ADMIN password resets and edits.
- C3 The seed grants ADMIN `Object.values(permissions)`. Filter the `hr:*` keys OUT of ADMIN. The seed
  never runs on upgrade, so the tenant migration must INSERT the Role rows and the RolePermission grants
  for SUPER_ADMIN, HR and HR_ADMIN in SQL. There is no grant-editing UI, so drop the line "a super admin can
  still grant them".
- C4 The enum change touches `Role.name` AND `JoinRequest.roleGranted`.
- C5 Probation:
  - `assertProbationRole` (`probation.service.ts:104`) becomes permission-based: ADMIN/SUPER_ADMIN as
    today, plus `hr:manage`;
  - the direct extend route goes through a PROBATION_EXTEND request when HRMS is on;
  - a new terminate path: an approved PROBATION_TERMINATE creates an `HrExit` of type TERMINATION (needs
    offboarding entitled, otherwise it is refused).
- C6 Extract services out of `user.controller.ts`:
  - `deactivateUser()` (with `endSessionsOf`) from `:414`;
  - `createUser(actor, input, {allowedRoles:["EMPLOYEE"]})` from `:548`, which accepts joinDate, siteId
    and employmentType.
  Pre-joiner conversion uses `createUser`; HR enters the work email and the employee code. Seat headroom
  is shown at ACCEPTED.
- C7 Virus scanning exists: `virus-scan.service.ts#assertUploadIsClean`. Reuse it; no `CLAMAV_HOST`.
- C8 Storage: the HR tree must NOT default under STORAGE_ROOT (that is the `/uploads` mount).
  - Add a new `STORAGE_HR_DIR`, defaulting to a sibling of STORAGE_ROOT (e.g. `<STORAGE_ROOT>/../hr-private`).
  - Make the static handler refuse it explicitly.
  - Fix the private-subtree guard so it resolves against the real documents dir.
  - Uploads use multer memoryStorage (10 MB), so plaintext never touches disk.
  - Downloads decrypt the whole file in memory, then send it (GCM: no plaintext before the tag is
    checked). The web downloads with fetch and a blob, never `signFileUrl`.
  - Document a volume backup for the HR tree.
- C9 Encryption: a new `HR_DATA_KEYS` key ring (a versioned `v1:` prefix; separate from `ENCRYPTION_KEY`,
  which also seeds the kiosk HMAC):
  - AES-256-GCM with AAD = orgId|entity|id|field;
  - file data keys are wrapped by the ring, and rotation re-wraps only those;
  - an HMAC blind index on the bank account number flags the same account on two people;
  - dateOfBirth stays plaintext on User (celebrations queries it), but changing it needs a change request
    when HRMS is on.
- C10 BCC: add the new `hr.*` categories to `NO_AUDIT_BCC` (`notify.service.ts:312`). Move probation mail
  off the `leave.decided` category, to `hr.probation`.
  - As built, `skipsAuditBcc` exempts every category whose name starts with `hr.` by prefix, so the
    `hr.*` categories are NOT listed in `NO_AUDIT_BCC`. This is stricter than listing each one: a new
    `hr.*` category can never be forgotten. Do not "fix" it back to a list.
  - The probation-due reminder moved off `leave.requested` to `hr.probation_reminder` (same
    `emailLeaveRequested` toggle). With no manager it goes to the hr:manage holders (SUPER_ADMIN, HR,
    HR_ADMIN, by primary or held role), not to ADMIN.
- C11 Deactivation is keyed ONLY on `HrExit.status=ACCEPTED` with a last working day in the past. A bare
  `User.lastWorkingDate` never triggers it: HICS already has values, and it would mass-deactivate them.
  - It gets its own daily start, using the `runForEveryOrg` + `claimJobPeriod` pattern.
  - It must not be inside the `SLA_ENABLED` gate of `daily-reminder.worker.ts`.
- C12 Bypass routes: with offboarding/probation on, the user PATCH and the CSV import refuse
  `lastWorkingDate` and `probationEndDate` ("use People > Exits / Probation").

Security additions:
- S1 Payroll-fraud email swap: a sensitive change notice goes to BOTH the old and the new work email. A work
  email change is refused while a sensitive request is pending, and is followed by a 72-hour cooling period
  for bank changes.
- S2 Checker eligibility and the single-HR fallback count HELD roles (UserRole), not the active role.
  SUPER_ADMIN may act as checker only when `checkerFallbackToSuperAdmin` is on AND no other holder of
  `hr:approve` exists (enforced in the service).
  - HR approvals are excluded from ApprovalDelegation.
  - Approve carries `payloadHash`, and the server refuses a mismatch.
- S3 Change-request payloads with sensitive values are encrypted with the field cipher. Audit rows store
  masked values only. The checker sees the new value only with `hr:sensitive:view`; otherwise it is
  masked, with a "last 4 digits" comparison.
- S4 `/api/audit` hides `hr.*` actions unless the caller has `hr:view` (ADMIN has audit:view).
- S5 Document verification: the verifier must differ from the uploader when HR uploaded it. HR gets
  `hr:documents:sensitive` (open sensitive-type documents) separate from `hr:sensitive:view` (field
  reveal). HR gets the documents one, and HR_ADMIN gets both.
- S6 A checklist task that needs a document shows only "uploaded/verified" to managers, never a link.
- S7 One pending request per field: a nullable unique `pendingKey` (kind:subject:field), cleared on decision.
- S8 HR and HR_ADMIN also get the EMPLOYEE baseline permissions (log time, tickets), so HR staff need no
  role switch. My Profile is gated on being signed in, not on a role.

Revised build order (sub-phases):
1a roles/enum (two columns) + grants SQL + authority fixes + entitlements + HrmsSettings + People nav shell.
1b HR key ring + field cipher + maker-checker engine + approvals inbox.
2 My Profile. 3a Secure document store + types + verification. 3b Expiry worker + policy library/acks + quota.
4a Checklist engine + re-dating + digest + My tasks. 4b Pre-joiners + createUser extraction + conversion.
5 Probation reviews (permission-based probation role, extend through a request, terminate).
6 Offboarding (+ deactivateUser extraction, deactivation worker, closing the bypass routes).
7 Payroll (extend the existing lock/export, provider profiles, reopen through a request, payroll checklist).
8 Ship surfaces + full live role test + gates.

## 7. Privacy and compliance additions (2026-12-14, user-approved). These extend the phases above

Goal: support DPDP Act 2023 and GDPR duties (and the UIDAI Aadhaar masking rules) in the product. The software
supports compliance; the workspace owner stays responsible for the legal side (retention periods, notices,
grievance officer/DPO, breach reporting, cross-border transfer). HIPAA does not apply: employment records held
by an employer are excluded from PHI. Medical documents are still sensitive personal data under GDPR/DPDP.

Already in place (phases 1a-2): field encryption with key rotation; Aadhaar last 4 digits only; masked values in
every view, list, log, audit row and email; audited, rate-limited, no-store reveal; least privilege (ADMIN sees
no HR data); maker-checker with a subject notice; tenant-bound ciphertext.

Added to the build order:
- 3a: medical / health document types are restricted (hr:documents:sensitive), never shown in lists or search
  previews, and excluded from AI features.
- 3b: (1) an HR privacy notice per workspace (HR_ADMIN edits the text; versioned) that every employee
  acknowledges, with acknowledgements stored and re-requested when the version changes; built on the policy
  library acknowledgements. (2) a retention rule per document type (`retentionYearsAfterExit`, default 8,
  marked "confirm with counsel" in the UI).
- 4b: pre-joiner personal email and phone are personal data of a non-user: omitted from default reads, shown only
  on the pre-joiner detail view to hr:view, never in lists, audits, logs, mails or AI. They are nulled at
  conversion (the personal email moves to `EmployeeProfile.personalEmail`). A WITHDRAWN pre-joiner shows a 180-day
  `retainUntil` ('confirm with counsel'). Pre-joiner documents follow the 3a rules and cannot be purged by request
  (plan 4b D2, D12).
- 5: probation reviews (rating, strengths, improvements, recommendation) are HR data: shown to hr:view holders and
  the person's current manager only, not to the subject in v1 (also not on the subject's own row of the probation
  list); strengths and improvements are omitted from default reads, never in audits, logs, mails, notices or AI.
  Probation outcome emails say only that an update is waiting; the date stays in-app. An extension's reason lives
  on the PROBATION_EXTEND request only (plan 5 D4, D11, D14).
- 6: (1) the retention clock starts at the exit date; (2) a daily worker lists records past retention for
  HR_ADMIN review, then anonymises the HR profile (encrypted columns nulled, names replaced, blind indexes
  removed) and purges documents through the DOCUMENT_PURGE request (maker-checker), keeping a minimal audit
  stub with no PII. TODO (phase 6): the anonymiser must also null `EmployeeProfile.previousWorkEmail` and
  `workEmailChangedAt` (phase 2 clears them only once the 30-day notice window and the 72-hour bank cooling are
  over, lazily on read and in the daily hr-change expiry sweep); (3) "Download my data": an employee (and HR on their behalf, audited) exports their own HR
  record as JSON + PDF, with sensitive values masked unless the requester passes a fresh reveal check.
  TODO (phase 6): the anonymiser must also null the free text of a subject's checklists (`HrChecklistTask.note`,
  `HrChecklistRun.cancelReason`), and "Download my data" includes the person's checklist tasks as subject
  (plan 4a D14).
  TODO (phase 6): the retention review also lists WITHDRAWN pre-joiners past `retainUntil`, and OFFERED or
  ACCEPTED ones whose planned join date is more than 180 days past. It anonymises them (name 'Former candidate';
  personal email and phone null) and purges their documents (`DOCUMENT_PURGE` gains a pre-joiner subject, or a
  dedicated retention purge). The anonymiser also anonymises the JOINED `HrPreJoiner` row linked to a user past
  retention, and 'Download my data' includes it (plan 4b D2).
  TODO (phase 6): Audit rows written before joining carry only preJoinerId; the user's audit history and
  'Download my data' must join through HrPreJoiner.userId (plan 4b).
  TODO (phase 6): the PROBATION_TERMINATE handler (module offboarding; refused without it): an approved request
  creates the HrExit of type TERMINATION, started from the probation view where a review recommends ending
  employment (spec C5; deferred by plan 5 D10). The anonymiser nulls HrProbationReview.strengths and improvements and
  the confirm note / legacy extend reason in hr.probation_* audit metadata; 'Download my data' includes the person's
  probation reviews (plan 5 D4).
- 8: (1) a PII access report for HR_ADMIN (who revealed or exported whose data, when, from where; filterable,
  CSV export, itself audited); (2) docs/PRIVACY_AND_COMPLIANCE.md for the owner and their counsel: what the
  app does per DPDP/GDPR duty, what the organisation must do, and the unverified retention defaults.
  - PRIVACY_AND_COMPLIANCE.md must flag bloodGroup as health data shown to hr:view holders; the owner and counsel
    decide whether to restrict it.
  - PRIVACY_AND_COMPLIANCE.md: checklist assignees outside HR see the subject's name and their own task
    (plan 4a D15).
  - PRIVACY_AND_COMPLIANCE.md: the pre-joiner data categories, the 180-day default for people who never join, that
    the product never emails a pre-joiner, and the ghost-employee residual: HR converts without a checker; the
    control is phase 7's payroll export and its maker-checker lock (plan 4b D14).
  - PRIVACY_AND_COMPLIANCE.md: probation reviews are not shown to the subject in TimeSphere in v1 (the manager
    discusses them; the access right is met by phase 6's 'Download my data'); the owner and counsel decide whether
    to share them sooner (plan 5 D4).
- 6 (built 2026-12-16, plan 6): HrExit with maker-checker exits and PROBATION_TERMINATE, offboarding checklist auto-start,
  deactivation on the last working day with credential revocation (also on reactivation), retention queue with
  dry-run preview, holds, a crypto-shred erase (RETENTION_ERASE maker-checker; single HR_ADMIN only for former
  candidates) and Download my data. The subject never sees their own exit requests, termination, exit interview,
  exit-kind audit rows, own offboarding run notes or retention rows; exports are always masked; checker emails for
  hidden kinds carry fixed copy with no names (D16). An erased person can't be reactivated and an erased candidate is
  read-only (D20, 409 HR_PERSON_ERASED). Probation reviews and exit interviews are in HR's per-person export, not in
  the self-export (keeps plan 5 D4): an access request for them is answered by HR running that export.
- 8 (from plan 6): PRIVACY_AND_COMPLIANCE.md must state: the 8-year post-exit default retention (unverified, owner
  and counsel confirm); what erase removes and what is kept (User row stub, payroll snapshots as wage records, audit
  rows minus free text); that access requests for reviews/interviews go through HR's export; that leavers are
  deactivated even with offboarding off. Residuals for phase 8: HrPersonExitLink searches only the first page of
  open exits (needs a per-person exit read); HR can still start an offboarding run or F&F sign-off on an erased
  person; the export limiter is per replica (in-memory); ADMIN gets 403 not 404 on HR exit/retention routes.
- 7 (built 2026-12-16, plan 7): payroll hand-off only (no salary). Two-person month lock and PAYROLL_REOPEN (workspace-
  scope maker-checker; a checker whose own figures changed since the lock is refused); locked snapshots are immutable
  wage records kept, not anonymised; bank/PAN only in the permitted provider export, never in snapshots, logs, emails or
  Ask AI; My payroll days shows the person's own locked figures; Download my data carries every snapshot version.
- 8 (from plan 7): PRIVACY_AND_COMPLIANCE.md: payroll snapshots are kept as wage records (statutory retention, counsel
  confirms the period); bank/PAN export rules; the provider export profiles are unverified starting points.
- Every phase: no PII in logs, AI prompts, analytics or error messages; new personal fields go through the
  masking rules and the TENANT_CLIENT_OMIT list when sensitive.

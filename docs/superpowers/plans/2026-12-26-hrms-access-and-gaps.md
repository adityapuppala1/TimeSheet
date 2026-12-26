# HRMS round 3: role access, employee tag, HR Admin settings, and the missing features

Asked by the user on 26 Dec 2026 (answers to the correction-round report). Branch V31-ats-hrms. Nothing is committed; no commit, push or release until the user says so.

## What the user decided
1. Super admins may give ANY role to anyone, themselves included, so they can switch into a role and check what it sees and does. (Reverses the self-grant refusal.)
2. System accounts stay visible but carry a tag. Only accounts tagged Employee count in payroll, attendance, leave, HR lists and reports.
3. Build ALL the missing features (part F).
4. Keep the UI consistent: tables, cards, profiles, forms, buttons, alerts, email templates, AI features.
5. HR Admin may manage the Attendance & Leave and People (HR) configuration too, not only the super admin. (Reverses part of the correction round.)
6. New Workspace settings tab: per role, switch each module / sub-module on or off, close to the Email channels matrix. Connected modules are explained. Managed by the super admin.
7. The platform admin controls the same modules / sub-modules per plan tier.

## Facts from the code (checked 26 Dec)
- Permissions are read from the database on every request: `apps/api/src/middleware/auth.ts:198` loads the active role, `:303` builds `req.user.permissions`, `:310` is `requirePermission`. That is the one place to subtract access.
- Self-grant refusal: `apps/api/src/services/user-authority.service.ts` `grantRefusal` ("You can't grant yourself an HR role"). Form side: `apps/web/src/utils/user-admin.ts` (`withheldRoles`, `roleRefusalReason`, `assignableRoles`). Switching roles already exists: `POST /api/auth/switch-role`.
- Email channels matrix to copy: `apps/web/src/pages/WorkspaceSettings.tsx` around line 617; storage `emailRoleMutes Json?` (deny list per row, schema line 2589), validated in `settings.controller.ts:237`.
- Settings guard: `requireHrSettings` in `middleware/hr-access.ts` + `canChangeHrSettings` in `packages/shared/src/hrms.ts` (20 write routes). Attendance settings: `/api/attendance/admin/settings`.
- Plan tiers: `PlanTierLimit` (control schema line 785) with the `hrms*Enabled` and `attendance*Enabled` columns; `plan-limits.service.ts` `isPlanningCapabilityAllowed`; per-workspace exceptions in `utils/feature-overrides.ts`; platform console code in `platform-admin.controller.ts`.
- People counts: `COUNTED_PEOPLE` in `people-visibility.service.ts`; copies of the same filter in hr-profile/profile.service.ts (HR_PERSON), hr-payroll/*, hr-checklists/checklist-rules.ts, hr-documents/document-expiry.ts, hr-recipients.ts, hr-offboarding/*, attendance-day-grid.service.ts, weekly-digest-*, policy-audience.ts, work-from-home.service.ts. `isAgent` means an AI identity (no seat, no sign-in, no mail): do not reuse it for this.

## Part A. Any role for super admins (Opus: access)
- `grantRefusal`: drop the self check when the actor's active role is SUPER_ADMIN; keep "only a super admin grants super admin" and the plan check. Audit a self-grant as its own action.
- Must stay true, with tests: nobody approves their own request. Approval checks compare user ids, so switching role must not let one person be both maker and checker (HR changes, pay, payroll lock, expenses, offers, private-case committees). Check every approval service.
- Form: unlock the boxes for super admins; delete the "can't give yourself" text; update Help, docs/API.md and tests.

## Part B. Account tag (Opus: migration, payroll)
- `User.accountType` enum: EMPLOYEE (default), EXTERNAL (auditor, client, test account), SYSTEM. Additive migration: `@system.local` and `isAgent` rows become SYSTEM, everyone else EMPLOYEE. Contract and intern staff stay EMPLOYEE (that is `employmentType`).
- One shared constant, `EMPLOYEE_WHERE`, used by every per-person HR, attendance, leave, payroll, roster, probation, celebrations, checklist, policy, headcount and report query. Replace the copies listed above; add a test that fails when a new copy appears.
- Do NOT use it for authentication, seats, ticket reporters or role-holder notices.
- Locked payroll months keep their saved figures. Open months recount; say so in the changelog.
- UI: a badge (Employee / External / System) in Users, the profile card and the CSV; a filter; a field in the user form (super admin; SYSTEM is read-only). The People directory hides non-employees by default, with a filter to show them.

## Part C. HR Admin manages configuration (Opus: access)
- `canChangeHrSettings`: active role SUPER_ADMIN or HR_ADMIN, with hr:config. Same for the attendance and leave settings routes.
- Workspace settings opens for HR Admin with only the Attendance & Leave and People (HR) tabs (page, sidebar, quick search, redirects and the server all agree).
- Super admin only, because these widen the HR Admin's own reach: who may see pay, the super-admin approval fallback, private-case committee members, AI switches, the access tab, email channels. Show them read-only with the reason.
- Settings changes by HR Admin are audited with field names only.

## Part D. Access tab: "Roles & access" (Opus server, Sonnet UI)
### One catalogue
`packages/shared/src/access-catalogue.ts`: areas > modules > sub-modules. Each entry: key, title, one-line description, plan capability (tier), workspace switch, permission keys, API route prefixes, web routes, `needs` (hard: cannot work without), `worksWith` (soft: loses something, and what), roles that can be offered it. Areas: Work (timesheets, tickets, projects, planning, changes), Attendance & Leave (punch-in, roster, leave, WFH, corrections, overtime, reports), People (directory, documents, onboarding, probation, exits, checklists, policies, org chart, celebrations), Hiring, Performance, Money (pay, payroll, expenses, assets), Support (HR help, private reports), Insights & AI, plus everything part F adds.
### How access is decided (all must say yes)
plan tier > workspace module switch > role access (this tab) > permission key > own scope (own team, own record).
- The tab can only REMOVE what a role has by default, never add a permission a role does not hold. Adding (for example pay to Manager) is out: it would bypass the HR privacy rules. The cell shows "Not available for this role" with the reason.
- Storage: deny list `roleModuleDenies Json?` on the global settings (same idea as emailRoleMutes); null = today's behaviour, so an upgrade changes nothing.
- Enforcement on the server: a route guard from the catalogue's API prefixes, run right after authentication, and removal of keys that belong only to denied modules. A test walks all registered routes and fails for one the catalogue does not know (public, self-service and platform routes are listed explicitly).
- Always on, shown locked: sign-in, own profile, reading and accepting policies, private reports for every employee (legal safety), and everything for SUPER_ADMIN (no lock-out).
- Other doors must obey too: Ask AI and MCP tools, public API keys, search, exports, scheduled reports, notifications and mail links, dashboards widgets, socket events. Pending approvals: warn before switching off a role that has open items, and name how many.
### Screen
- Same frame as Email channels / AI capabilities: summary tiles, search, area chips, status filter, folding areas; rows = modules with sub-modules indented, columns = Super admin (locked), Admin, HR Admin, HR, Recruiter, Manager, Team lead, Employee.
- Cell states: on, off, partly (some sub-modules), not in the plan, module off, not available for this role. Never colour alone.
- Row "Details": what it does, "Needs" and "Works with" with links to those rows and their state for the chosen role, which pages and emails it covers.
- Switching off something others need opens a preview: "Also stops for Manager: ...". Switching on something whose needs are off offers to switch those on too.
- "View as role": choose a role, see its menu and modules as they would be after the change. Changes are staged; Save shows a summary; "Back to standard" per role and for all. Copy one role's setup to another.
- Phone: one role at a time (picker on top), list with switches. 44px targets, keyboard, screen-reader names "Leave for Manager".
- Audit: role, module keys, on/off. Email to the other super admins (new template).
## Part E. The same for plan tiers (Opus)
- Platform console > plan tiers: same catalogue and component, columns = tiers, plus the per-workspace exceptions that exist. Keep the existing `*Enabled` columns as the source for modules; add `subModuleDenies Json?` on PlanTierLimit and the override record for sub-modules.
- Same need/works-with preview, and "N workspaces on this tier use it" before switching off. Nothing is deleted; data comes back when it is switched on again. A tier change takes effect within the plan cache time: say so on screen.
- Workspace side shows "Not in your plan". Pricing pages: plan-lists.ts / tier-gates.ts and plan-tier-claims.test.ts must still agree.
- All six places a tier entitlement lands (memory: plan_entitlements_2026-08).

## Part F. Missing features (each: tier + workspace switch + catalogue entry + settings section + Help + emails + tests)
1. HR widgets on custom dashboards: reuse the HR report figures, small-group hiding included; a shared dashboard shows each viewer only what they may see.
2. Many resumes at once: up to 50 files or one zip (zip-bomb and type checks, storage quota), background progress, a review table before saving, duplicate check, consent notice. Works without AI (file + name only).
3. AI model for HR data: one setting in the AI tab ("HR data uses"), a provider profile or "same as the rest"; no silent fallback to another provider when it is set.
4. Announcements: audience (all, department, site, role), schedule, expiry, "please confirm", Home card, email, read counts. AI wording help. HR and HR Admin publish.
5. Short surveys: up to 10 questions, anonymous option with minimum group 5, results never by name, reminders. AI theme summary only at 5 or more answers.
6. Training register: courses, sessions, assign by person / department / designation, due dates, certificate upload with expiry and reminders, link to goals and reviews, report.
7. Connectors (settings, encrypted keys, status, log, test button): job board (Naukri), background checks, e-signature. Build against a common interface and a fake provider; the real vendor needs the user's account and API papers. Until then the manual route works (posting text and link, upload result, upload signed letter).
8. Leftovers: a switch for AI celebration messages; `report.scheduled` as an editable template.
Not in this round: salary and tax calculation (decided), learning courses, benefits, native apps, customer-defined roles.

## Order and helpers
A + B + C together (small, separate files) > D catalogue and server > D screen > E > F1-F3 and F8 > F4-F6 > F7 > full checks, live check on the isolated stack in every role, pictures, report > then ask about the release.
Opus for A-E server work, migrations, F2 and F7 keys; Sonnet for screens, Help, Sonnet UI review. One implementer at a time unless the files do not overlap. Mockup of D: the user said "make it happen", so build; send pictures early, before E copies the design.

## Done means
Every role signed in on the isolated stack: menu, page, API, search, Ask AI and exports agree with the tab. Nothing changes for a workspace that never opens the tab. tsc, promises, ratchet, web, API (3 shards), integration pass. Pictures at 1440 and 360, light and dark.

## Notes for part D from the route survey (26 Dec)
- Put the module guard inside `authenticate` in `middleware/auth.ts`, after the password and two-factor gates and before `req.user` is set. Every signed-in route passes there; `requireAuth` is mounted per router, so match `req.originalUrl.split("?")[0]`, never `req.path` (that mistake once broke the billing gate). Answer 403 with code `MODULE_OFF_FOR_ROLE`.
- Match the longest API prefix first: `/api/attendance/roster`, `/wfh`, `/late-marks`, `/probation`, `/kiosk`, `/admin` sit under `/api/attendance`; most People modules sit under `/api/hr/*` in `hrmsRouter`.
- Doors that do not pass `authenticate` and need their own check: `/api/public/v1`, `/api/mcp`, `/api/calendar` feeds, `/api/shared/approvals`, workers and mail. `/api/shared/careers|offers|joining`, webhooks, SCIM and SSO are not role based: list them as open.
- Always open: `/api/auth`, `/api/branding`, `/api/notifications`, `/api/maintenance`, `/api/billing/standing`, `/api/hr/status`, own profile, own policies, private reports.
- Cache the deny list for a few seconds per tenant and clear it on save (same pattern as the maintenance gate), so the hot path costs no query.
- Email channels matrix: `EmailChannelsCard` in WorkspaceSettings.tsx (sticky first column, column heading switches a whole role, folding groups with a count, sideways scroll kept inside the card, `MATRIX_ROLES`).

# HRMS programme, phase 1: foundations

Date: 2026-12-25. Branch `V31-ats-hrms`. Design: `../specs/2026-12-25-ats-hrms-design.md` (sections 4, 5, 7.1, 7.2, 7.12, 9).
Mockup (approved): `.superpowers/tracker/ats-hrms-mocks/ats-hrms-mockups.html`, screens 2 to 5, 19 and 20.
Contract: `packages/shared/src/hrms-organisation.ts`. It is fixed; change it only for a real defect, and say so.

## Decisions

- D1. **Gate.** Everything here belongs to the existing `core` module (plan entitlement and workspace switch). No control-plane
  change. Reads stay available with core off, like the other HR pages. Writes need core on (403 `HRMS_MODULE_OFF`).
- D2. **Permissions.** Read organisation: `hr:view`. Edit departments, designations, grades, aliases: `hr:manage`. Numbering,
  approval chains and AI switches: read `hr:view`, save `hr:config`. ADMIN holds no `hr:*` key and sees none of it.
- D3. **People's text is never rewritten.** A department owns text through its name and aliases (`hrOrgTextKey`). Renaming a
  department adds its old name as an alias. A name or alias belongs to exactly one department (unique key), archived ones
  included. Archiving keeps the match. There is no delete.
- D4. **Tree.** A department's parent may not be itself or a descendant (checked inside the transaction, under a lock).
  A department with live children cannot be archived. Head: an active, human account.
- D5. **Employee codes.** Off until a series is switched on. DEFAULT serves everyone; an enabled series for an employment type
  wins over it. Automatic = the series that applies is enabled. The code is taken inside the conversion transaction, with the
  series row locked FOR UPDATE just before the account insert, so existing lock order is unchanged. Codes already in use are
  skipped (bounded, then a clear 409). A rolled-back conversion does not use up a number. A yearly restart uses the JOINING
  year: a later year than `counterYear` restarts at 1; an earlier year takes the number after the highest used that year and does
  not move the counter (corrected after review: December and January conversions overlap). A next number set by HR clears the year.
  Uniqueness never depends on that: `User.employeeCode` is unique and used codes are skipped.
  An override needs `hr:config` and a reason; the audit row says an override happened and never holds the code.
  Other ways to create accounts (admin form, CSV, SCIM) are unchanged.
- D6. **Approval chains are configuration and a resolver in phase 1.** No request uses one yet, so the page says "Not used yet"
  (`inUse: false`). The request engine ships with its first user, requisitions, in phase 2. Resolver rules: a failed condition
  is SKIP_CONDITION; a person already asked is SKIP_REPEAT; nobody found, an inactive person, or the requester themselves goes
  to FALLBACK; nobody ever approves their own request. Department head = head of the requester's department, else the nearest
  ancestor's head. HR_APPROVER = an active `hr:approve` holder (deterministic order).
- D7. **AI.** One capability, `hr_department_match`, off by default, SUGGEST only. The prompt carries only unmatched texts and the
  department or designation names: no person, no counts. Rules run first and always. AI only sees what rules could not match,
  and its answer is accepted only when it names an id from the list it was given. AI failure never fails the page.
- D8. **My approvals** (`/app/my-approvals`) is a web page over the inbox and decision endpoints that already exist (timesheets,
  leave, comp-off, regularisation, overtime, work from home, HR changes). No new authority, no new decision route. A source that
  fails shows its own error and never hides the others. The facts shown come from those answers, by rule, not AI.
- D9. Audit every write: ids and field names only, no personal data. Settings changes record key names.
- D10. **Menu.** The People section splits into People (directory, organisation, approvals, documents, onboarding, exits, payroll,
  checklists) and HR admin (document types, policy library, templates, retention, access log, settings). No path changes.

## Routes (all under /api/hr, no-store)

| Route | Key | Answer |
|---|---|---|
| GET /org | hr:view | HrOrganisationView |
| POST /org/departments, PUT /org/departments/:id | hr:manage | HrDepartmentView |
| POST /org/departments/:id/archive, /restore | hr:manage | HrDepartmentView |
| the same four for /org/designations and /org/grades | hr:manage | their view |
| POST /org/aliases | hr:manage | 204 |
| POST /org/aliases/remove `{kind, text}` | hr:manage | 204 |
| POST /org/suggestions | hr:manage | `{ items: HrUnmatchedText[] }`, AI included when switched on; own rate limit |
| GET /number-series | hr:view | `{ items: HrNumberSeriesView[] }`, one per scope, defaults for unsaved ones |
| PUT /number-series/:scope | hr:config | HrNumberSeriesView |
| GET /pre-joiners/:id/next-code?joinDate= | hr:manage | HrNextEmployeeCode |
| GET /approval-chains | hr:view | `{ items: HrApprovalChainView[] }`, one per kind |
| PUT /approval-chains/:kind | hr:config | HrApprovalChainView |
| POST /approval-chains/:kind/test | hr:config | HrChainTestResult |
| GET /ai-features, PUT /ai-features | hr:view, hr:config | HrAiFeaturesView |

Refusal codes: HR_ORG_NAME_TAKEN, HR_ORG_CODE_TAKEN, HR_ORG_NOT_FOUND, HR_ORG_CYCLE, HR_ORG_HAS_CHILDREN, HR_ORG_PERSON_INVALID,
HR_ORG_ALIAS_TAKEN, HR_CODE_IN_USE_RANGE, HR_CODE_OVERRIDE_FORBIDDEN, HR_CODE_OVERRIDE_REASON. Texts are plain sentences.

## Tasks

1. **API:** migration `20261225100000_hrms_organisation` (additive, rerunnable), models, services, routes, conversion change, AI
   capability, unit tests and one integration test file (code race, rollback, cycle race, alias uniqueness, migration re-run).
2. **Web:** Organisation page, HR settings with sub-pages (Modules, Numbering, Approval chains, AI in People) in both mounts, convert
   dialog, My approvals page, menu regrouping, unit tests.
3. **Security and correctness review**, fixes, live check in the running app, help articles, full gates.

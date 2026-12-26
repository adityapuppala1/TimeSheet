# HRMS programme, phase 2: positions and requisitions

Date: 2026-12-25. Branch `V31-ats-hrms`. Design: `../specs/2026-12-25-ats-hrms-design.md` (sections 5, 6, 7.1, 7.3, 7.12, 9, 10).
Mockup (approved): `.superpowers/tracker/ats-hrms-mocks/ats-hrms-mockups.html`; sources `src/screens1.js`, `S.org` (positions tab) and
`S.req` (requisition form). Contract: `packages/shared/src/hrms-positions.ts`, plus the new fields in `hrms.ts`, `hrms-organisation.ts`
and `PLAN_TIER_LIMITS`. It is fixed; change it only for a real defect, and say so. Builds on phase 1 (`2026-12-25-hrms-foundations.md`).

## Decisions

- D1. **Two modules.** `positions` (Enterprise) and `hiring` (Team and Enterprise), each needing core, each off until switched on. New
  plan entitlements `hrmsPositionsEnabled` and `hrmsHiringEnabled` land in every place an entitlement lives (memory: six places, plus
  the control migration pattern of 20261214100000). Neither module needs the other. Reads stay open when a module is switched off or
  lost in a downgrade; writes need it on (403 `HRMS_MODULE_OFF`). Withdrawing, cancelling and rejecting stay possible while off.
- D2. **Settings.** `positionRequired` and `overBudgetRule` (ANYONE, HR_ADMIN_ONLY). Same settings row, same save, audited from/to.
- D3. **Who.** Positions, plan and summary: read `hr:view`, edit `hr:manage`; budget flag, department of an approved position, recording
  existing positions, back-fill and the headcount plan: `hr:config`. Requisitions are open to people without any `hr:*` key, by relation:
  raise = `hr:manage`, or an ACTIVE human with at least one active direct report, or the head of a live department. See one = `hr:view`,
  or its requester, its hiring manager, or a person its approval asked or asks. Anyone else gets the 404 of an unknown id. No role names.
  An AI agent account can do none of this. The position chart is HR's (`/app/people/organisation/chart`): everyone already has the
  company org chart on My Team. A position request is opened by its approver in place, `/app/my-approvals?position=<id>`.
- D4. **One approval engine** for every chain kind (`HrApprovalRequest`, `HrApprovalStep`), with a small handler per kind. Submission
  resolves the saved chain (or the suggested default) through `loadHrChainFacts` and copies the result into steps: later changes to the
  chain do not touch a request in progress. `blocked` is refused (409 `HR_APPROVAL_NO_APPROVER`) with a text that says what to set.
  The department head is the head of the request's OWN department (else the nearest ancestor's), not the requester's: extend
  `loadHrChainFacts` with an optional department id. Steps run in order; only one is PENDING.
- D5. **Deciding.** Only the person a PENDING step names, never the requester or the person who submitted it for them, even through a reassignment or fallback; an inactive person
  cannot. One transaction locks the request row, checks the step id sent, writes the decision and moves on or finishes. A person who
  already approved an earlier step is not asked again. Reject needs a note and ends the request. Two decisions at once: one wins, the
  other is 409 `HR_APPROVAL_CHANGED`.
- D6. **Moving on.** A worker (existing hourly or daily HR tick, per workspace) moves a step past `dueAt`, or whose person is no longer
  active, to the fallback copied at submission. If the fallback cannot decide (inactive, the requester) the step stays where it is and
  HR can reassign: `hr:config`, to an active human who is not the requester. If the fallback already approved an earlier step, the step is
  SKIPPED and the request moves on, but the last approval never comes from a skip alone: at least one real approval is needed.
  Reassigning is audited. Escalation is idempotent and safe on two API replicas.
- D7. **Positions.** Code `POS-0001`, taken with a locked counter in the creating transaction. DRAFT, then submit (chain POSITION), then
  OPEN. Rejected or withdrawn returns to DRAFT. Filled or vacant is derived from the holder: an inactive holder counts as vacant, so an
  exit needs no hook. Vacancy age: from the day it opened, the holder was removed, or the leaver's last working day, else null. One person
  holds one position (unique). Freeze: only a vacant one with no open requisition. Close: the same, and nothing live reports to it.
  `reportsToId` may not form a loop (locked check, like departments).
- D8. **Existing companies.** `hr:config` may record positions that already exist without approval, and create one per person who has none
  from their matched department and designation, 200 at a time, rerunnable, race-safe.
- D9. **Headcount plan.** Approved headcount per department and calendar quarter. A requisition is in budget when its position is
  budgeted; with no position, when the plan for the quarter of `hireBy` covers active people + openings already pending or approved for
  that department + its own openings. No plan for that quarter means not in budget. The rule is one pure function used by the preview
  and by submission, and its sentence tells the requester why.
- D10. **Requisitions.** Code `REQ-0001`. DRAFT, PENDING, APPROVED, REJECTED, CANCELLED. A rejected one can be edited and submitted again (a
  new approval request). Withdraw returns to DRAFT. PENDING is locked. APPROVED can be cancelled by the requester or `hr:manage`.
  A position carries at most one requisition that is DRAFT, PENDING or APPROVED (race-safe). The position must be OPEN and vacant at save,
  submission and final approval (409 `HR_POSITION_NOT_AVAILABLE`). Names in the form come from `/options`, never from the directory.
- D11. **AI.** Capability `hr_job_description`, switch `JOB_DESCRIPTION`, off, SUGGEST only. The prompt carries title, department name,
  employment type, experience and skills, as untrusted data. Never the justification, a person, budget or pay. It returns plain text the
  requester edits. Own rate limit. Wording advice is a fixed list (`hrWordingFlags`), not AI.
- D12. **Telling people.** The next approver, and the requester at the end, get an in-app notification and an email through the existing HR
  notice pattern (its own on/off category if that is how the others work). Title and code only; no justification. Best effort after commit.
- D13. **Erasure and export.** Justifications, notes, reasons, holder, replaced person and approver ids join the subject inventory, the
  "download my data" answer and the anonymiser, by the rules those files already state.
- D14. **Audit** every write: ids, codes, status and field names only, never free text.
- D15. **Later phases.** Budget range (needs the encrypted pay store) comes with offers, phase 4. The recruiter field comes with the
  Recruiter role, phase 3. Filling a position from a converted joiner comes with offers, phase 4. "Similar past hires" needs hires, phase 9.

## Routes (all under /api/hr, no-store)

| Route | Who | Answer |
|---|---|---|
| GET /positions?state=&departmentId=&q=&page= | hr:view | HrPositionList |
| GET /positions/summary | hr:view | HrPositionSummary |
| GET /positions/chart | hr:view | `{ items: HrOrgChartNode[] }` |
| GET /positions/:id | hr:view, its submitter, or a person its approval asked or asks (they get no `can` and no requisition) | HrPositionView |
| POST /positions, PUT /positions/:id | hr:manage | HrPositionView |
| POST /positions/record | hr:config | HrPositionView |
| GET, POST /positions/backfill | hr:config | HrPositionBackfillPreview, HrPositionBackfillResult |
| POST /positions/:id/submit, /withdraw | hr:manage | HrPositionView |
| PUT /positions/:id/holder | hr:manage | HrPositionView |
| POST /positions/:id/freeze, /unfreeze, /close | hr:manage | HrPositionView |
| GET /headcount-plan?year= | hr:view | HrHeadcountPlanView |
| PUT /headcount-plan | hr:config | HrHeadcountPlanView |
| GET /requisitions/access | signed in | HrHiringAccess |
| GET /requisitions/options | canRaise or hr:view | HrRequisitionOptions |
| POST /requisitions/path | canRaise | HrRequisitionPath |
| POST /requisitions/draft-description | canRaise | HrJobDraft |
| GET /requisitions?status=&q=&page= | D3 | HrRequisitionList |
| GET /requisitions/:id | D3 | HrRequisitionView |
| POST /requisitions, PUT /requisitions/:id | canRaise; edit: requester or hr:manage | HrRequisitionView |
| POST /requisitions/:id/submit, /withdraw, /cancel | requester or hr:manage | HrRequisitionView |
| GET /approval-requests/inbox | signed in | `{ items: HrApprovalInboxItem[], total }` |
| POST /approval-requests/:id/decision | the step's person | HrApprovalRequestView |
| POST /approval-requests/:id/reassign | hr:config | HrApprovalRequestView |

People pickers for hiring manager and replaced person: a small names-only search for canRaise (`GET /requisitions/people?q=`,
`{ items: HrOrgPerson[] }`, active humans, at least 2 characters, at most 10, rate limited).

Refusal codes: HR_POSITION_NOT_FOUND, HR_POSITION_INVALID, HR_POSITION_STATE, HR_POSITION_LOOP, HR_POSITION_HOLDER_TAKEN,
HR_POSITION_IN_USE, HR_POSITION_NOT_AVAILABLE, HR_REQUISITION_NOT_FOUND, HR_REQUISITION_INVALID, HR_REQUISITION_STATE,
HR_REQUISITION_POSITION_REQUIRED, HR_REQUISITION_OVER_BUDGET, HR_APPROVAL_NOT_FOUND, HR_APPROVAL_CHANGED, HR_APPROVAL_NO_APPROVER,
HR_APPROVAL_NOT_YOURS, HR_APPROVAL_PERSON_INVALID, HR_APPROVAL_INVALID, HR_POSITION_CONFIG_ONLY, HR_AI_OFF, HR_AI_FAILED,
HR_HIRING_RATE_LIMITED, HR_REQUEST_BUSY. Texts are plain sentences that say what to do.

## Tasks

1. **API** (Opus): control migration and tenant migration `20261226100000_hrms_positions` (additive, rerunnable), models, engine, services,
   routes, worker, AI capability, erasure and export, unit tests, one integration file (submit, decide and escalate races, counters,
   one holder, one open requisition per position, migration re-run).
2. **Web** (Sonnet): Positions, Org chart and Headcount plan under Organisation; Hiring menu group with Requisitions (list, form, detail);
   My approvals source; settings switches; AI switch; platform console and pricing labels; unit tests.
3. **Opus review** (security, money rules, concurrency), fixes, live check, help articles, full gates.

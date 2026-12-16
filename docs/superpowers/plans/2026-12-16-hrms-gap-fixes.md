# HRMS known-gap fixes (2026-12-16)

The user asked (2026-12-16): "fix those all known gaps urgently". The gaps are the accepted residuals recorded in the
phase 3a-8 plans (Outcome / D12 / D13) and in docs/PRIVACY_AND_COMPLIANCE.md "Known limits". This file is the brief
and the record. Each lane appends "Implementation notes (Lane X, as built)" under its section.

Rules for every lane: TDD; never commit, push or touch package-lock.json (the main session commits once at the end);
never touch ports 4000/5173/5174; the dev box sends REAL email (mock mailers; any live run uses a sink on 2525);
lint ratchet 672 warnings / 0 errors; lint:promises and tsc clean; compare self/subject against loaded row ids, never
raw route params; lock User rows FOR UPDATE in ascending id order; new tables/columns via a guarded migration
(information_schema), `migrate:tenants` twice (second a no-op) + `db:generate`; new hr.* audit keys go through the
audit-scrub test and stay excluded from Ask AI; never vi.mock probation.service.js around hr-probation services.
Touch only your lane's files; minimal additive edits to shared files, noted. If a gap turns out to be impossible or
wrong to "fix", say why in your notes instead of forcing it. Migrations: only Lane A and Lane D may add one each
(timestamps 20261216120000 for A, 20261216130000 for D); other lanes that need a column ask the main session.

Not fixable in code (stays a known limit): the four payroll-provider export profiles need real sample import files
from the customer's provider to verify (phase 7).

## Lane A (Opus): data access log, audit and rate limits
- A1. The access log shows no device: record a truncated, sanitised user agent (and IP where it is missing today,
  e.g. hr.transfer_exported) on hr.* audit rows; show "Device" in the report and its CSV.
- A2. Unmasked hr:view reads are not logged: log opening the person page, pre-joiner detail and exit detail (incl.
  interview) as "viewed" rows in the data access log, de-duplicated (one row per viewer + subject + area per hour) so
  the table doesn't flood. The directory list is not logged (no single subject).
- A3. Rate limiters are per replica (in memory): move every HR limiter (documents, exports, access log, reveals,
  Download my data, payroll, pre-joiners, retention) to a shared store. No Redis in this codebase: use a small DB
  table with an atomic upsert-increment per (key, window). Keep the per-area 429 copy.
- A4. An HR Admin sees log rows about their own data: hide rows whose subject is the caller from the caller (other
  admins still see them), and say so on the page.
- A5. Audit rows have no retention period: add an HR setting "Keep data access log rows for N years" (default 7, min
  1) and a worker that deletes expired hr.* access rows only (never other audit rows), dry-run tested.

### Implementation notes (Lane A, as built)
- Migration `20261216120000_hrms_access_log_hardening` (guarded, rerunnable): `AuditLog.userAgent VARCHAR(255) NULL`,
  `HrmsSettings.accessLogRetentionYears INT NOT NULL DEFAULT 7`, table `HrRateLimitCounter(key PK, hits, resetAt, index
  resetAt)`. `migrate:tenants` run twice (second all up-to-date), `db:generate` done.
- A1: the tenant middleware puts `{ ip, userAgent }` on the tenant context (`config/request-provenance.ts`: non-printable
  runs to a space, squeezed, cut to 255). `audit()` adds `userAgent`, and `ipAddress` when the caller passed none (so
  hr.transfer_exported and every other hr.* row now carry it), only for `hr.*` actions by a USER actor inside a request.
  The report parses it to a short label ("Chrome on Windows"); CSV gets a last column "Device", "Not recorded" when null.
  The erase scrub (`hr-retention/audit-scrub.ts`) now clears userAgent with ipAddress.
- A2: `services/hr-access-report/record-views.ts`, called by the three detail GETs with LOADED ids (profile view.userId,
  pre-joiner view.id, exit view.id + view.subject.id). Actions `hr.profile_viewed`, `hr.pre_joiner_viewed`,
  `hr.exit_viewed` (metadata `interview: true|false`), category VIEW "Opened records". De-dup: one row per viewer + area
  + record per hour through the shared counter; your own profile/exit is not logged; the lists and My profile are not.
  If the counter is down the row is written anyway (over-logging beats a gap); if the audit write fails the dedupe key
  is reset and the request fails.
- A3: `middleware/hr-shared-rate-limit.ts` + `services/hr-rate-limit-counter.ts`. One atomic
  `INSERT ... ON DUPLICATE KEY UPDATE` per hit in the tenant DB (so tenant-safe by construction; key also carries org),
  expired rows swept lazily per org and by the daily worker. Every HR limiter moved, same buckets, limits and 429 copy.
  Fail CLOSED (503 `HR_RATE_LIMIT_UNAVAILABLE`, "We couldn't check your allowance just now. Try again in a moment."):
  reveals, document/policy downloads (+ acknowledge), Download my data and person export, access log CSV, payroll
  exports incl. bank. Fail OPEN with a logged warning: uploads, the HR write allowance (checklists, pre-joiners,
  retention, etc.), pre-joiner convert, My payroll days. The upload admission slots stay per process (a concurrency
  cap, not a rate). Unit tests use an in-memory backend; the integration test proves 40 parallel hits count 1..40.
- A4: rows whose subject is the caller (metadata subjectUserId = caller, or preJoinerId = one of their converted
  candidate ids) are hidden from the caller only, NULL-safe in SQL; other admins still see them.
- A5: HR setting `accessLogRetentionYears` (1-50, default 7). Worker `hr-access-log-retention.worker.ts` 03:25 daily
  deletes only actions in `HR_ACCESS_LOG_ACTIONS` older than N years (batches of 5000, re-checked in the delete), then
  writes a system `hr.access_log_pruned { rows, to }` row (itself an access log row). Dry run returns the count only.
- Shared files touched (additive): `middleware/tenant.ts`, `config/tenant-context.ts`, `services/audit.service.ts`,
  `hr-retention/audit-scrub.ts` + `subject-inventory.ts` (HrRateLimitCounter is a non-subject model), `server.ts`
  (worker start), the GET detail routes in `hr-profile`, `hr-pre-joiners`, `hr-exits` controllers,
  `hrms-settings.service.ts`, shared `hrms-access-report.ts` + `hrms.ts`; tests: visibility inventory (retention module is
  SAFE), audit-scrub, route tests (record-views mocked, plus one wiring test each).
- Lane E web work: (1) `HrAccessLogRow.device: string | null`: a "Device" column, "Not recorded" for null. (2) New
  category `VIEW` ("Opened records") appears in the Kind filter from the shared list; labels come from the API.
  (3) Show `HR_ACCESS_LOG_OWN_ROWS_NOTE` on the page ("Rows about your own personal data are hidden from you. Other HR
  admins can see them."). (4) HR settings field `accessLogRetentionYears` (number, 1-50, default 7, optional on save;
  label "Keep data access log rows for N years"; error `HR_ACCESS_LOG_RETENTION_MESSAGE`; shared
  `hrAccessLogRetentionYearsSchema`). (5) Handle 503 `HR_RATE_LIMIT_UNAVAILABLE` like other errors (show its message).
  (6) The D10 footnote copy "does not show ordinary page views" and "Records follow your audit log retention" is now
  wrong: say opened records are logged once an hour and rows are kept for the configured number of years. Help text
  needs the same.
- **Lane A review fixes** (no migration, no web change). (1) A4 on the Audit log page: `audit.controller.ts` now also hides,
  for an hr:view caller, the `HR_ACCESS_LOG_ACTIONS` rows whose metadata.subjectUserId is the caller or whose preJoinerId is
  one of their converted candidate ids (NULL-safe, in the query); other rows untouched, and `hrAuditWhere` is NOT narrowed,
  so Download my data keeps the person's own reveals, opens and exports (both pinned in `hr-audit-visibility.test.ts`).
  (2) Deadlock: the counter's increment retries ONCE on a deadlock (P2034 / MySQL 1213 however wrapped; never 1205/P2028),
  and the sweep reads the ended keys with a plain read then deletes by primary key, so it locks in the increment's order
  (`hr-rate-limit-counter-deadlock.test.ts`). (3) The prune batch select has no ORDER BY; library validation warnings are
  logged as configuration warnings, "fail open" only for a fail-open store's own counter failure (`HrCounterFailedOpen`);
  record-views now writes the row FIRST and sets the hour's marker after, so a failed write never leaves a marker (two opens
  in the same instant may both write a row: accepted, over-logging beats a gap). (4) Lane C3: `hr.data_exported` uses
  `subjectFrom: "documentOwner"`, is in `HR_ACCESS_LOG_CANDIDATE_ACTIONS`, and `EDITION_LABELS.candidate` is "Candidate copy",
  so a candidate export shows the candidate (or the person they became) and the subject filter finds it.

## Lane B (Opus): payroll
- B1. A re-open can be un-approvable when every approver's own figures changed: when no eligible checker remains,
  allow the super-admin fallback (a super admin who is not the maker and whose own figures did not change), and show
  HR a clear "no eligible approver" state.
- B2. The lock checker's own row is in the month they lock: refuse a lock checker whose own row changed since the
  maker sent the month for locking (same rule as re-open), and highlight the checker's own row in the review.

### Implementation notes (Lane B, as built)

No migration. No commit. Files: `hr-change/hr-change.service.ts`, `hr-payroll/{payroll-changes,payroll-diff,payroll-lock-flow,payroll-month-views,payroll-reopen.handler}.ts` (the last: header only), `services/payroll-lock.service.ts`, `packages/shared/src/hrms-payroll.ts` (additive, optional fields; shared rebuilt). Tests: new `tests/unit/hr-change-refused-fallback.test.ts` (7) and `tests/unit/hr-payroll-lock-own-change.test.ts` (8), one new real-MySQL test in `tests/integration/hr-payroll.integration.test.ts` (month 2024-06). Edited: `hr-payroll-reopen.test.ts` (one case: see B1 behaviour change), `hr-payroll-month-views.test.ts` (`isViewer: false` on a line), `hr-payroll-lock-flow.test.ts` (`viaFallback: false` in the audit). Gates: my files add 0 lint warnings; tsc clean for my files; hr-change-*, hr-payroll-*, payroll-* unit (366) and the payroll integration test (8) pass. Full API unit run: 29 failures, all in other lanes' in-progress files (audit-provenance/visibility: A's access-log-retention; ai-boundary, scrub spread, exits-routes: C's settings-save/probation), none in Lane B code.

- **B1 (engine, generic for any handler with `refuseChecker`).** A regular checker the handler REALLY refuses (never `HR_CHECKER_UNVERIFIED`: a throwing handler or an unreadable payload narrows nothing, so it can never open the fallback) no longer counts as "someone else can decide":
  - create: those people are not told; when refusals leave nobody (no free regular, and no free super admin with the fallback on) create is **409 `HR_NO_ELIGIBLE_CHECKER`** with a fixed, neutral message ("No approver is free to decide this: each one asked for it or is part of the change." + fallback off: "Turn on "Let a super admin approve" in HR settings, or give the approver role to someone else."; on: "Give the approver role to someone else."). **Behaviour change**: such a re-open used to be created and wait un-approvable; now HR is told up front. With the fallback on, the free super admins are told instead.
  - approve and reject (`lockAndJudge`): only when the verdict is `HR_FALLBACK_NOT_NEEDED`, the payload is read under the locks and the caller re-judged without the refused regulars; the N6 share lock and re-judge keep the narrowing. The super admin still goes through `refuseChecker` (own figures; the truncated allow list), never the maker. Stored and audited `viaFallback: true` on `hr.change_approved` (existing key).
  - views: `canDecide` narrows the same way; the "waiting" list/count adds the few such rows a fallback super admin can decide, judged row by row (`fallbackOnlyWaitingIds`, max 100).
  - `hrChangeDeciderSummary(id)` (counts only, payload opened server-side, null when unreadable) feeds People > Payroll.
- **B2 (lock).** "Since the maker sent it" already holds for everyone: any row change moves the review hash and the approval is 409 `PAYROLL_CHANGED_SINCE_REVIEW` (now pinned for the checker's own row). The rule added is the re-open's, for a **re-lock**: whoever's own figures changed since the month's LAST lock (`changedSinceLastLock`: row added/removed/changed against the newest snapshot, compared with that snapshot's HR-column option, plus an approved bank change after it for someone in the month) gets **403 `HR_PAYROLL_LOCK_OWN_CHANGE`** "Your own payroll figures changed since the last lock. Someone else must approve this lock." and stops counting against the fallback (a free super admin then approves; `hr.payroll_month_locked` now always carries `viaFallback` (true/false; a listed safe key, so no audit-scrub edit; `hr-payroll-lock-flow.test.ts` exact-metadata check updated). Judged before the claim AND inside the claim window on the settled month with fresh facts (`LockRequestClaim.verifySettled`): a refusal puts the claim back, the request stays, never marked stale. A first lock has no baseline (highlight only). Send back is not narrowed. The month list judges a waiting re-lock the same way (one month compute only for an approver with such a request).
- **Races tested**: two fallback approvals at once (one applies); fallback switched off after create (refused); fallback switched off while the lock settles (refused in-window, claim back); a bank approval landing during the settle (unit and real MySQL: refused in-window, another checker then locks v2).
- **D5 frozen list closed (review fix 3)**: the re-open's apply (inside the engine transaction, after the claim, with `PayrollMonthLock` held FOR UPDATE and re-read at the requested version) recomputes the FULL, untruncated changes list (`computePayrollChanges`) and refuses the approving checker, regular or fallback, whose own row or bank details changed at any time since the lock: 403 `HR_PAYROLL_OWN_CHANGE`, rolled back, request still PENDING. The frozen payload list still drives the views and the pre-check; the live check is the last word. (`hr-change-workspace-scope.test.ts`'s fake-tx apply case now models the moved lock row through `findUnique`.)
- **Module off (review fix 1)**: the month page judges own changes on the module-on computation (`lockOwnChangesNow`) when the page's figures were built with the module off, so it never falsely shows "nobody can approve".
- **Residuals**: a role granted mid-settle is not serialised (narrowed to the settle window). The claim's release leaves `snapshotId` null on an UNLOCKED row (pre-existing, harmless).

**Web work for Lane E** (`HrPayrollMonthView`, all optional in the type, always sent by the API):
- `viewerRow: HrPayrollViewerRow | null` = `{ user, employeeCode, status, joinDate, lastWorkingDate, isViewer: true, paidDays, lopDays, changedSinceLastLock: boolean | null }`: show "Your row" in the review, highlighted; when `changedSinceLastLock` is true say "Your figures changed since the last lock".
- `peopleCheck.joined[] / leaving[]` lines carry `isViewer: boolean`: highlight the true one ("You").
- `approvers: { eligible: number; viaFallback: boolean; none: boolean } | null` (hr:payroll callers, LOCK_REQUESTED or REOPEN_REQUESTED): `none` -> a warning state "No one can approve this: every approver's own figures changed. Turn on "Let a super admin approve" in HR settings, or give the approver role to someone else."; `viaFallback` -> "Only a super admin can approve this (fallback)".
- New codes for `payrollServerMessage`: `HR_PAYROLL_LOCK_OWN_CHANGE` (403, approve; also arrives as `approveRefusal`), `HR_NO_ELIGIBLE_CHECKER` (409, ask to re-open). A decided re-open's view already has `viaFallback` for "Approved by a super admin (fallback)".

## Lane C (Opus): exits, retention, probation
- C1. Deactivation runs at the server zone's midnight: use the workspace time zone for "last working day is over".
- C2. Former employees with no exit date are counted, not reviewed: put them in the retention queue under "Needs an
  exit date", with an HR action to set one (audited), after which they follow the normal clock.
- C3. No candidate self-export: candidates have no login and are never emailed, so add an HR-run candidate export
  (same masking/audit/rate-limit rules as the person export) for answering a candidate's access request.
- C4. Changing probationMonths moves every default end: when the setting changes, freeze the current default end
  into probationEndDate for everyone currently unconfirmed on probation (as phase 5's join-date freeze does), audited.
- C5. An approved extension and a confirm can both land: after an approved extension, confirming before the new end
  requires the extended final review to be submitted (or an explicit HR override with a reason, audited).
- C6. The deactivation only-super-admin variant is unit-tested only: add a real-MySQL integration test.

### Implementation notes (Lane C, as built)

No migration. No commit. Shared files touched (minimal, additive): `services/settings-save.service.ts` (a save-wrapper
registry), `app.ts` (one side-effect import), `services/hr-export/export.service.ts` (exports `hrExportParts` and
`HrExportNames` at the end), `services/hr-export/subject-audit.ts`, `services/hr-retention/audit-scrub.ts` (one free-text key),
`controllers/hr-policies.controller.ts` (confirm passes `overrideReason`), shared `hrms-offboarding.ts` + `hrms-probation.ts`
(shared rebuilt).

- **C1** (`hr-offboarding/exit-deactivation.ts`, `workers/hr-exit.worker.ts`). The schema has no per-workspace zone, so the
  workspace zone is `serverTimezone` (env TZ, the zone the daily reminder already calls the workspace zone). "The last working
  day is over" = the day before today in the PERSON's zone (`User.timezone`, else the workspace zone; an invalid zone falls
  back), re-read under the exit's locks (`exitDayIsOver`). The worker now runs hourly at :30 (once per tick per hour) and only
  looks at exits whose day is before today in UTC+14, then filters by zone; the checklist reconcile runs on the first tick of
  each server day that runs (claimed in PlatformJobClaim as `hr-exit:reconcile` + day, so a missed 00:30 is made up at 01:30).
  Tested with +14, -11, +5:30 and New York across DST. RESIDUAL: a leaver can set their own zone westwards to keep access at
  most to the end of that day in UTC-12.
- **C2** (`hr-retention/retention-exit-date.ts`, `hr-retention.controller.ts`). "Needs an exit date" = former humans (inactive
  or deleted, not agents) with no `lastWorkingDate`, no completed exit carrying a day, not erased; the retention summary's
  no-exit-date count uses the same rule (erased people no longer counted). Setting one: hr:manage, the day on or before today
  and on or after the join date, both User rows locked ascending, then `User.lastWorkingDate` written: the person then follows
  the normal retention clock. Audited as `hr.former_employee_exit_date_set` `{ subjectUserId, to }` + ip (named outside
  `hr.exit_*`/`hr.retention_*` because those prefixes on a User entity are hidden from every reader); it is in
  `HR_SELF_HIDDEN_AUDIT_ACTIONS`, so it never shows in the subject's own history or export.
- **C3** (`hr-export/candidate-export.ts`, route in `hr-export.controller.ts`). The HR edition's builder pieces for one
  HrPreJoiner: About ("Prepared by HR on <day> on the candidate's request. Read it before handing it over: TimeSphere never
  sends it to the candidate."), Candidate record, Documents (restricted ones need hr:documents:sensitive, else a count note),
  Checklists, Checklist tasks, HR history. hr:view AND hr:manage, the person export's limiter bucket (5 an hour, shared),
  audited `hr.data_exported` entity `HrPreJoiner` `{ preJoinerId, edition: "candidate", format }`. Nothing mails anyone.
  A joined candidate is 409 `HR_EXPORT_USE_PERSON` (their data is in the person's export).
- **C4** (`hr-probation/probation-months-freeze.ts`). Registers a wrapper with settings-save at load (app.ts imports it):
  settings-save must not import probation code, because the policy import reaches it from modules the HR AI boundary guards
  (`hr-documents-ai-boundary.test.ts` failed until this). A save whose `probationMonths` DIFFERS from the stored value, with
  People core and probation on, freezes the old default end into `probationEndDate` for counted, unconfirmed people with a
  join date, no end of their own and not settled, in ONE transaction with the settings write: User rows (actor included)
  FOR UPDATE ascending, then the settings row FOR UPDATE, then a re-read. Audited `hr.probation_end_frozen { field:
  "probationEndDate", cause: "probationMonths" }` per person. Review fix: one `updateMany` per distinct end date (chunks of
  1000) and one `auditLog.createMany` (new additive `auditManyTx` in `audit.service.ts`, same provenance as `auditTx`), in a
  READ COMMITTED transaction with `timeout: 60s, maxWait: 10s` (tested with 600 people). A save carrying probationMonths with
  no freeze registered still saves and logs `[settings-save] ...` as an error. The same months again lock no User row and write nothing.
  Covers the screen and the policy import (both call `saveAttendanceSettings`). New 409 `SETTINGS_BUSY` "Someone else is
  changing these settings right now. Try again."
- **C5** (`hr-probation/final-review-gate.ts`, `probation.service.ts`, `review.service.ts`). Under the lock: if the person
  has an APPROVED extension, today is before the (new) end, the review schedule has a final checkpoint, and that final review
  is not SUBMITTED, a plain confirm is 409 `PROBATION_FINAL_REVIEW_REQUIRED` "This probation was extended, so the final review
  is needed before confirming. Ask the reviewer to submit it, or confirm with an override and a reason." An override
  (`overrideReason`, 3-500 chars) needs hr:approve (403 `PROBATION_OVERRIDE_FORBIDDEN`, checked before any read) and is only
  recorded when the gate applied. `hr.probation_confirmed` now always carries `overrideReason` (null unless used; a free-text
  key the erase clears). Behaviour change: `hr-probation.integration.test.ts` "approval then confirm" now expects the 409 and
  an override; the "at once" race now asserts never both (a confirm needs no pending request, and after the approval it needs
  the final review).
- **C6** `tests/integration/hr-exit-deactivation.integration.test.ts` (real MySQL): the founder as the only super admin is
  blocked once, quiet on the next run, completed once a deputy holds SUPER_ADMIN; a UserRole-only super admin is blocked too;
  plus C1's zone rule on real SQL.
- Tests: new unit `hr-exit-deactivation` (C1 cases), `hr-retention-exit-date` (11), `hr-retention-routes` (C2 block),
  `hr-export-candidate` (6), `hr-export-routes` (C3 block), `hr-probation-months-freeze` (8), `hr-probation-final-review-gate`
  (9). Gates: api and web tsc clean; ratchet 672/0; lint:promises clean; neighbour unit run 2115 pass, 1 fail
  (`hrms-documents-migration`: an HrDocument column from another lane); integration hr-exit-deactivation, hr-offboarding,
  hr-probation, hr-pre-joiners pass.
- **For the main session / Lane A** (their files): in `hr-access-report/access-actions.ts`, `hr.data_exported` should use
  `subjectFrom: "documentOwner"`, be added to the candidate actions list, and `EDITION_LABELS` needs `candidate: "Candidate
  copy"`; until then a candidate export row shows no subject. `docs/PRIVACY_AND_COMPLIANCE.md`'s deactivation wording is
  updated (hourly, person's zone); still to update: the retention "no exit date" wording, the candidate access-request
  answer, Help and the ship surfaces.

**Web work for Lane E** (all paths under `/api/hr`):
- Retention page, a "Needs an exit date" list: `GET /retention/needs-exit-date` (hr:config) -> `HrRetentionNeedsExitDate`
  `{ items: [{ userId, name, employeeCode: string | null, status: "INACTIVE" | "DELETED", joinDate: string | null }], total }`
  (max 500 items, by name; show "Showing 500 of N" when `total` is larger). Per row a "Set exit date" action (show only to
  hr:manage): `POST /retention/people/:userId/exit-date` body `{ lastWorkingDate: "yyyy-mm-dd" }` (shared
  `hrRetentionExitDateSchema`) -> `{ userId, lastWorkingDate }`. Errors to show by message: 422 `HR_RETENTION_INVALID`
  ("Choose a day on or before today." / "Choose a day on or after the join date."), 404 `HR_PERSON_NOT_FOUND`, 409
  `HR_PERSON_ERASED`, `HR_RETENTION_CHANGED` ("This person's record changed. Refresh the list and try again."),
  `HR_REQUEST_BUSY`; refresh the list and the summary after a save.
- Pre-joiner detail, a "Download candidate data" button (hr:view AND hr:manage, not for a joined candidate):
  `GET /exports/candidates/:preJoinerId?format=json|pdf`, a file download exactly like the person export (blob; errors read
  `{ code, message }` out of the blob): 429 `HR_EXPORT_RATE_LIMITED`, 503 `HR_RATE_LIMIT_UNAVAILABLE`, 409
  `HR_EXPORT_USE_PERSON`, 404 `HR_PRE_JOINER_NOT_FOUND`. Say near the button that HR hands the file over: it is never sent.
- Probation person view: `HrProbationPersonView` gains `finalReviewRequired: boolean` and `canOverrideFinalReview: boolean`.
  When `finalReviewRequired`, explain "The probation was extended: the final review is needed before confirming." and, when
  `canOverrideFinalReview`, offer "Confirm anyway" with a required reason (3-500 chars). Confirm body is now
  `{ note?: string | null, overrideReason?: string | null }`; new codes 409 `PROBATION_FINAL_REVIEW_REQUIRED`, 403
  `PROBATION_OVERRIDE_FORBIDDEN`.
- Attendance settings save: handle 409 `SETTINGS_BUSY` (show its message). Optional help line near the probation length:
  "Changing this keeps the current end date for people already on probation."

## Lane D (Opus): documents and policies
- D1. Concurrent uploads can overshoot the quota: reserve quota atomically (row lock or conditional update) before
  writing the file; release on failure.
- D2. A reminder claimed before sending is lost if the send fails: on send failure release the claim for retry with
  a bounded attempt count.
- D3. Accepting a policy doesn't prove the file was opened: record an "opened" event when the person opens the
  policy file; the accept endpoint refuses (409) until it exists for that version; the web disables Accept until
  opened, with a plain hint.
- D4. Other 3b/4b items if cheap and safe (the storage meter counting medical bytes separately; the 5000/500 caps
  paged instead of capped; the manager re-check under the lock in pre-joiner convert): fix or say why not.

### Implementation notes (Lane D, as built)
Migration `20261216130000_hrms_gap_fixes_documents` (guarded, `@rerunnable`): `HrDocument.expiryReminderAttempts`
TINYINT NOT NULL DEFAULT 0; tables `HrPolicyVersionOpen` (unique versionId+userId), `HrStorageMeter` (one seeded row
`workspace`), `HrStorageReservation` (id = the document/version id, bytes, selfUploaderId, createdAt). Applied to all
three dev tenants; a second `migrate:tenants` skipped all three; re-running the SQL by hand is a no-op.
- D1 (`hr-documents/document-quota.ts`): `reserveHrStorage` locks the meter row FOR UPDATE in its own short READ
  COMMITTED transaction, reads live reservations then stored bytes (overcount only: fails closed), checks the
  workspace quota and the self-upload cap (own reservations included), and inserts the reservation. Uploads
  (`document.service.ts storeHrUpload`) and policy publishes (`policy.service.ts`) reserve before writing the file,
  keep the existing in-transaction re-check, and consume the reservation in the same commit as the row
  (`consumeHrStorageReservation`; missing = 409 HR_REQUEST_BUSY). Every failure path removes the file and
  releases (`releaseHrStorageReservation`, never throws). Crash leftovers: reservations older than 1 hour stop
  counting, and the daily `hr-change-expiry` worker (`sweepDeadStorageReservations`) deletes them and removes the
  orphan file when no HrDocument row has that id. Real-MySQL tests: two people racing at the quota edge (one 413),
  six unstaged concurrent uploads never overshoot, crash leftovers swept.
- D2 (`document-expiry.ts`): a failed person send puts the claim back (previous stage) and counts the attempt; the
  third failure keeps the claim and logs "given up" (bounded at `HR_DOCUMENT_EXPIRY_SEND_ATTEMPTS = 3` daily
  runs). A success resets the count; nothing already sent is resent. The HR digest only lists first-attempt
  claims, so a retry does not repeat it (a failed digest is not resent; it is a summary of the per-person emails).
  Scope (review follow-up): the email leg is detached and already retried by the mail queue (mail.service, 5
  attempts), so D2 really retries a failed recipient lookup, bell row or the settings read after the bell row.
  For that last case a person whose claims are all retries and who already has this reminder's bell row (same
  category + title, since the first failed attempt) is not dispatched again: settled as sent, no second bell
  row. Limit: that stage then gets no email, and any bell row of this generic copy in the window counts (the
  copy names no document, so one row covers them all).
- D3: the opened record is written by the download route (`GET /policies/:policyId/versions/:versionId/download`)
  in the same transaction as the `hr.policy_viewed` audit row, i.e. only when the file is actually served to that
  person; idempotent per person + version. Accept for kind POLICY without it = 409 `POLICY_NOT_OPENED`, "Open the
  policy and read it before you accept it." The privacy notice is exempt (its accept stays as before). Existing
  acceptances stay valid (the check runs after the "already accepted" path). No new audit key. The opened row is
  committed before the bytes go out (with the view audit row, same as before), so a download aborted mid-transfer
  still counts as opened, exactly as it already counts as a view.
- D4: the 5000 expiry-sweep cap is now keyset-paged (1000 a page, covers all). The pre-joiner convert re-checks
  the manager under a shared lock on the manager's User row inside the convert transaction (409 if deactivated
  meanwhile). Not changed: the storage meter keeps one total including medical files (the quota has to count every
  byte; a separate medical figure would tell more people that medical files exist and needs a web change); the
  500-row Expiring list is not paged (its two-half grouped ordering needs a cursor and a web "Load more"; it
  already says when it is truncated, and the daily reminder sweep sees every row).
- Shared-file edits (additive): `schema.prisma`, `tests/helpers/hr-change-world.ts` (two tables, defaults),
  `hr-retention/subject-inventory.ts` + its test (new column/table KEEP_HIDDEN, meter and reservation tables
  non-subject), `packages/shared/src/hrms-policies.ts`, `workers/hr-change-expiry.worker.ts`,
  `docs/PRIVACY_AND_COMPLIANCE.md`, `docs/API.md`, `tests/unit/hrms-documents-migration.test.ts` (LATER list).
- Lane E (web) shape: `HrMyPolicyItem.opened: boolean` on `GET /policies/mine` items (always true for
  PRIVACY_NOTICE). The existing Open/download button is what records the open; after a successful download set
  `opened` locally or refetch "mine". While `!item.opened` disable the checkbox and Accept with a plain hint, e.g.
  "Open the policy first. You can accept it once you've opened it." On a 409 `POLICY_NOT_OPENED` from accept show
  the server message.
- Checks: tsc clean; ratchet 672/0; targeted + neighbour unit files 242/242 (11 files); integration on real MySQL
  (isolated DB) documents + policies + pre-joiners + rekey 39/39. Follow-up: the crash-sweep integration test now
  keeps a live reservation (and its in-flight file) through the sweep and asserts both survive.

## Lane E (Sonnet): web
- E1. The My team Probation reviews card hides silently on error: show the standard error state with Try again.
- E2. Web parts for A1/A2/A4/A5, B1/B2, C2/C3/C5, D3 as each API lane lands (coordinate through this file).
- E3. Browser look at the screens never looked at (loading states, remaining dialogs) at 360/1280 light/dark.

### Implementation notes (Lane E, as built)
Done: E1, A1, A2, A3, A4, A5, B1, B2, D3. NOT done (Lane C notes did not exist yet): C2 "Needs an exit date" queue + set-date, C3 candidate export button, C5 confirm-after-extension 409 + override dialog. Resume Lane E for those.
- E1 `HrProbationReviewsCard`: a failed first load shows an alert "We couldn't load the probation reviews." with Try again (still hidden with no items or core off).
- A1/A2/A4: Device column (table) and "Device:" line (card), "Not recorded" for null; Kind filter gets "Opened records" from the shared list; labels come from the API; own-rows note under the log; footnote copy rewritten (opened records logged once an hour, rows kept per HR settings).
- A5: HR settings field "Keep data access log rows for this many years" (`#hrms-access-log-retention`, 1-50, default 7, help text), saved as `accessLogRetentionYears`.
- A3: new `lib/hr-rate-limit.ts`; 503 `HR_RATE_LIMIT_UNAVAILABLE` shows "We couldn't check your allowance just now. Try again in a moment." in access log, payroll, offboarding/export, documents and policies messages. Document and policy downloads now unwrap the blob error body so the code is readable. Reveals already showed the server message.
- B: "You" badge + highlight on the viewer's people-check line; "Your row" card with paid/LOP days and "Your figures changed since the last lock..."; approvers note (none = warning alert with what to do; viaFallback = "Fallback" badge); new payroll messages for HR_PAYROLL_LOCK_OWN_CHANGE and HR_NO_ELIGIBLE_CHECKER.
- D3: Accept stays off until `item.opened` (or the open just worked, then "mine" is refetched); hint "Open the policy to read it before you accept."; POLICY_NOT_OPENED message mapped.
- Help articles updated (hr-policies-ack, hr-access-log, payroll). Tests: 26 web files / 367 pass; help-articles test passes; web tsc, lint:promises clean; ratchet 672/0.
- Lane E, second pass (C2/C3/C5 + copy): C2 `HrRetentionNeedsExitDate` section on People > Retention (list, "Showing N of total", "Set exit date" dialog for hr:manage, server refusals shown in the dialog). C3 "Download candidate data" on the pre-joiner page (`HrExportRecordMenu candidate`; hr:view + hr:manage, hidden once joined; note that HR hands the file over; 503 and other codes via `offboardingServerMessage`). C5 the Probation Confirm dialog reacts to 409 `PROBATION_FINAL_REVIEW_REQUIRED`: message, and for hr:approve a required reason field + "Confirm anyway" (sends `overrideReason`); others see only the message. Own-rows note now "Other HR admins, if there are any, can see them." (shared constant + help). Help updated for C2/C3/C5 and the hourly, person-time-zone deactivation. The access log shows no edition label on the web (labels come from the API), so "Candidate copy" needs no web change. Not done: SETTINGS_BUSY gets the server's 4xx message through the existing save error path (no new UI); probation-months help line skipped.

- Final review fixes (API): `accessLogRetentionYears` is audited with {from, to} in `hr.settings_updated`; `hr.former_employee_exit_date_set` is hidden from its subject through `hrOwnSubjectRows` (Audit log page and Download my data, one rule; `HR_SELF_HIDDEN_AUDIT_ACTIONS` removed); `GET /api/audit` omits `userAgent`. Tests in hrms-settings, hr-audit-visibility, hr-retention-exit-date; api tsc clean; ratchet 672/0.

## Outcome (2026-12-16)

All known gaps from phases 6 to 8 are closed except the two left by design (Lane D: medical storage split, 500-row
Expiring list) and one that needs the user (provider export profiles need real sample import files).

- Reviews: one per lane (A, C, D Opus; B Opus earlier; E Sonnet); none found a blocker. Every SHOULD-FIX was applied
  (A: Audit-log own-row bypass, counter deadlock retry; C: batched probation-months freeze, race assertion restored;
  D: test and notice-retry follow-ups; E: accessible disabled Accept, override copy, proactive final-review state).
  Final cross-lane Opus review: no blocker; its code and doc fixes applied (settings audit from/to, one own-subject rule
  for the exit-date action, no raw user agent on GET /api/audit, API.md/DEPLOYMENT.md).
- Docs: PRIVACY_AND_COMPLIANCE.md sections 5, 7, 8, 9 and Known limits; help articles; API.md; DEPLOYMENT.md.
- Gates (sequential, before the final-review fixes): api unit 588 files / 8384 pass, 2 skipped; integration 16 files /
  138; web 173 / 1592; tsc api, web, shared clean; lint:promises clean; ratchet 672/0. After the final-review fixes:
  targeted tests (223 + doc tests 30) pass, api tsc clean, ratchet 672/0.
- Migrations 20261216120000 and 20261216130000: migrate:tenants applied, second run no-op.
- package-lock.json carries unrelated nested-eslint changes; it is not part of this commit.
- Final full runs after every fix: api unit 588 files / 8387 pass, 2 skipped; web 173 / 1592.
- Live check (isolated API 4100, web 5175, mail sink 2525; cleaned up, ports free): every reachable item PASS at 360
  and 1280, light and dark; API checks PASS (opened-record row once an hour, shared limiter 429 with the DB counter,
  POLICY_NOT_OPENED then accept after download). Two small UI defects fixed after it: the Set exit date sheet is
  top-aligned on phones, and the long note in the export menus is no longer uppercase. Not reached for lack of data:
  the final-review-required confirm, the My team reviews card with reviews, the payroll approver states (all
  covered by tests).

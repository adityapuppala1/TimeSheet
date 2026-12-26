# HRMS programme, phase 8: Exits and pay records

Date: 2026-12-26. Branch `V31-ats-hrms`. Design: `../specs/2026-12-25-ats-hrms-design.md` (sections 3.2, 6, 7.9, 7.10, the Exits row of 7.12, 9 to 12). Contract: `packages/shared/src/hrms-exits-pay.ts`. It
is fixed; change it only for a real defect, and say so. Builds on the exit module (plan `2026-12-15-hrms-phase-6.md`, "P6 old"), payroll hand-off (`2026-12-15-hrms-phase-7.md`), and programme phases 1 to 7;
"P5 D.." names a decision of `2026-12-25-hrms-joining.md`. The "leaver" is the person of an `HrExit`.

**Mockups.** The approved set (`.superpowers/tracker/ats-hrms-mocks/src`) has NO screen for an exit, clearance, handover, relieving letter or pay record. Only parts are shown: `S.assets` ("An exit lists
everything to return", "Not returned, left on 21 December"), `S.dash` ("1 final settlement due Wednesday, last working day was Monday 21 December"), `S.org` and `S.req` (vacant position, replacement),
`S.offer` (pay table, tag "Restricted", "Basic pay is 50% of the total, which meets your setting."), `S.calib` (table with a choice per person, groups under five), `S.chain` and `S.exp` (who approves),
`S.settings` (sub-page "Exits and probation"; module "Pay records: Encrypted pay history. No salary calculation"). The screens below are built from those parts, and need the owner's look before release.

## What exists, what is missing, what must not be built twice

| Thing | Today | In this phase |
|---|---|---|
| Exit, notice, last day, interview, sign-off | `services/hr-offboarding/*`, `HrExit`, routes `/api/hr/exits`, page `HrExitDetail` | Kept as is; new parts beside it |
| Exit checklist | `STANDARD_EXIT`, owner roles, `ensureExitChecklist` | Kept. Clearance shows its tasks; it does not copy them |
| Clearance per department | Missing | New: one sign-off per area |
| Equipment to return | P5: `HrAssetIssue`, `getHrPersonAssets`, action `ASSETS_BACK`, card on the exit page | Read only |
| Open expenses | Phase 7: `HrExpenseClaim`, retention blocker OPEN_CLAIM | Read only |
| Settlement | `fnfStatus` with hand-off and two-person `FNF_SIGNOFF`; F&F inputs file | Missing: due date, paid day, alerts |
| Handover | One checklist task "Plan the knowledge handover" | New |
| Letters | P5 engine `HrLetter`, templates and document types for all four kinds; `HR_STAFF_LETTER_KINDS_OPEN` holds two | Two kinds appended, one state check |
| Vacant position | Already derived: a holder who is not active counts as none (`hrVacancyOf`) | A message and a link. `holderId` is NOT cleared |
| Replacement request | `/app/hiring/requisitions/new?positionId=`, reason REPLACEMENT | Linked |
| Two-person approval | Change engine `hr-change` (always two people) and approval chains (may end with one) | Pay uses the change engine |
| Pay shape, currencies, table, basic check | Phase 4: `hrOfferPaySchema`, `sealHrPay`, `minBasicPercent`. The basic rule is written twice (API `hr-offers/checks.ts`, web `lib/hr-offers.ts`) | Reused. Both call the shared `hrPayBasic` |
| Pay history | Missing. Pay lives only in offers and letters | New |
| Hidden small groups | `hrPerfSpread` (tables of counts) | `hrHideSmallCounts`, the same rule for one list |

## Decisions: general

- D1. **Modules.** Clearance, settlement, handover, letters and numbers belong to the existing module `offboarding`. Pay is a new module `pay` ("Pay records"), needs `core`, Enterprise only, switch
  `payEnabled`, off at first. Reads stay open when a module is off or lost; writes answer 403 `HRMS_MODULE_OFF`. Possible while off: clear, reopen, hand over what is planned, set the paid day, withdraw or reject
  a pay request, cancel a pay review, and applying what was approved.
- D2. **New permission `hr:pay`** (`HR_PAY`): read every pay record and prepare changes. Granted by the migration to HR_ADMIN and SUPER_ADMIN, mirrored in the seed through `HR_PERMISSIONS` (now nine).
  HR gets it by name (D14). It starts with `hr:`, so the rules that keep ADMIN, audit readers and email away from HR data already cover it. Update the tests that count eight keys.
- D3. **Tables** (no foreign keys, plain ids, status as text): `HrExitClearance`, `HrExitHandover`, `HrExitSettings`, `HrPayPerson`, `HrPayRecord`, `HrPayRound`, `HrPayRoundLine`, `HrPaySettings`; eight
  columns on `HrExit`; two change kinds. SQL below.
- D4. **Locks.** Exits: User rows (ascending), HrExit, HrExitClearance, HrExitHandover. Pay: the change engine's User rows and request row, then HrPayRound, HrPayRoundLine (by id), HrPayPerson (by id),
  HrPayRecord. The HrPayPerson row is made with INSERT IGNORE before it is locked. Never the other way round. READ COMMITTED through `hrOrgTransaction` or the engine; a lock that cannot be had is 409 `HR_REQUEST_BUSY`. Mail, AI and files run after the commit.
- D5. **Dates** come from the workspace's own day (`hrToday`, `hrChecklistToday`), never UTC and never the browser. Pages get `state` from the server.
- D6. **Audit** every write, every opening of pay, every file and every AI use: ids, codes, statuses, field names and counts. Never an amount, a note, a reason, a name or a percentage. The leaver and the
  person of a pay record do not find rows about themselves in the audit log: add `hr.pay_` and the new `hr.exit_` actions to `hr-audit-visibility.ts` and the access log lists.

## Decisions: clearance and settlement

- D7. **Clearance** is one row per exit and area: MANAGER, IT, FINANCE, ADMIN. What is open in an area is read live: its unfinished exit checklist tasks of the same owner role that are due by the last working
  day, and the checks the settings give it (handover, equipment, expenses). Nothing is copied, so a returned laptop disappears by itself.
  - Off at first (`clearanceOn`), because it starts asking people in IT and Finance. The Exits page says so to `hr:config`, with a link.
  - Rows are made after an exit is accepted, beside each `ensureExitChecklist` call, by `ensureExitClearance` (idempotent, never throws, repaired by the worker). Areas, checks and named people are copied then:
    a later settings change does not touch a running exit. Exits accepted earlier: "Start clearance", by hand. Withdrawn or rescinded: rows stay and are never shown.
  - **Who signs**: MANAGER is the leaver's present manager; the others are the active people named; `hr:manage` with `hr:view` may sign any area, and must say why when the area has people of its own.
    Nobody signs or sees their own. No active owner: HR does it.
  - With something open, signing needs a note, and the state is "Cleared with a note". `hr:manage` or whoever signed may reopen, with a reason, until the settlement is signed off.
  - A checklist task with action CLEARANCE is ticked when all areas are done; the reopening of an area does not untick it.
- D8. **Clearance never stops the settlement.** Hand-off and `FNF_SIGNOFF` work as today; the dialogs list what is open. Wages have a legal deadline, and a missing laptop may not be a reason to miss it.
- D9. **Settlement due date.** `fnfDueOn` is the last working day plus `settlementDays` working or calendar days (default: 2 working days). Working days and holidays are the ones of `weekDates` in
  `hr-joining/plan.ts`: move that loop to one helper both use. The rule is copied to the exit, so a moved last day gives a new date by the old rule (in the `LWD_CHANGE` apply, same transaction). Accepted
  exits without a date whose last day has not passed get one on the worker's first run; older ones show "No due date" and are not counted.
  - `fnfPaidOn` is new: "signed off" says the figures are agreed, "paid" that the money went out. `hr:payroll` with `hr:view` sets it, never for themselves, not in the future, once signed off (409
    `HR_EXIT_SETTLEMENT_STATE`). "On time" is paid day against due date.
  - No amount is stored or worked out. The F&F inputs file keeps its columns.
- D10. **Alerts**, from the existing hourly exit worker, once a day per exit (`fnfRemindedOn`, claimed by a conditional UPDATE): from `settlementWarnDays` before, on the due day, daily for three days after, then
  weekly, until it is paid. To HR and the Finance area's people. The worker also asks the areas `askDaysBefore` days before the last day (or at once), and again on the last day and weekly if still open.

## Decisions: handover, letters, position, numbers

- D11. **The list is read live** and joined with saved plans (`HrExitHandover`, unique by exit, kind and item):
  - TICKET: assigned, not resolved, closed or deleted. PROJECT: active projects the leaver belongs to. REPORT: active people whose manager is the leaver. APPROVAL: chain steps waiting for them.
  - `namedIn`, read only with links: head of a department, approval chain and fallback, portfolio and goal owner, clearance owner, asset keeper, payer, helpdesk owner, reviewer in an open cycle, recruiter or
    hiring manager of an open job. Those are changed where they live.
  - **Suggested owner**, a fixed rule: for a ticket, the active project member (not the leaver, not leaving) who resolved most tickets there in 180 days, then the fewest open, then the name. For a report
    and an approval, the leaver's manager. For a project, none.
- D12. **Who plans**: the leaver, their manager, `hr:manage`. Who hands over: the manager and `hr:manage`; the leaver never. "Hand over" acts on chosen lines now; nothing happens by itself on the last day,
  but the open count stays in clearance and in the alerts.
  - TICKET: move the body of `PATCH /tickets/:id/assign` to `services/ticket-assign.service.ts` and call it from both, the route unchanged. The right to do it here comes from the exit, for the leaver's
    own tickets only. The new owner must belong to the project; else the line fails with "Add them to the project first". One notice "12 tickets were handed over to you" instead of twelve.
  - PROJECT: the new owner is added to the project, with the check of the existing assignment route. The leaver stays a member: their time and history hang on it.
  - REPORT: only with `users:manage`, through the existing manager change with its loop check. Others see "An admin changes this in Users." APPROVAL: only `hr:config`, through `reassignHrApproval`, which
    keeps its own rules (no requester, no writer).
  - Each line is one transaction, locked and read again: no longer the leaver's is GONE, not an error.
  - Titles of tickets and projects the reader cannot open are not sent (`title: null`).
- D13. **Letters.** Append RELIEVING and EXPERIENCE to `HR_STAFF_LETTER_KINDS_OPEN`; add the state check in `services/hr-letters`: an ACCEPTED or COMPLETED exit of that person, else 409 `HR_LETTER_STATE`.
  Drafting is possible after acceptance, issuing a relieving letter from the last working day on, an experience letter too. The person's row may be inactive for these two kinds. Open clearance is a
  warning only. The text says nothing about reason, type or rehire. After leaving the person has no login: HR downloads the PDF and gives it to them. It is filed as in P5 D19.
- D14. **Position.** When the exit completes, the holder is inactive, so the position is vacant from the next day by the existing rule. New: audit `hr.position_vacated`, the message "POS-0012 is vacant", and
  "Start a replacement request" (opens the existing form with the position; who is replaced fills itself). Before that the page says from when. Without positions the button opens the form with
  `?replacesId=`, which the form must learn to read. Shown to `hr:manage` and to the manager, if they may raise requests. A request that exists already is shown instead.
- D15. **Numbers** (hr:view), twelve whole months ending in June or December only (a window that moves by one month would show one person), default to the last such period that is over. A leaver: a person (no agent, no system account) with a last working day in the period and an exit completed, or an
  account that ended without one. Attrition is leavers against the mean of 13 month-start headcounts, `hrAttritionTenths`. Early: left within a year of joining. On time: D9, over exits that have both
  dates. Reasons and departments go through `hrHideSmallCounts`: a group under five is never shown on its own; it joins "Others", with the smallest shown groups when "Others" would still be under five, so it cannot be worked out from the number of leavers. Under five leavers in all: no groups. Anyone with `hr:view` can open a single interview anyway; the rule
  protects what is shown in meetings, exports and later dashboards. CSV: exactly the figures on the page, audited.

## Decisions: pay

- D16. **Records.** One per person and first day: pay (sealed), reason, note (sealed), source, who prepared, who approved. The current one is the latest that has started. `liveKey` (`<userId>:<day>`, unique,
  null once replaced or taken out) allows one live record a day. Nothing is edited: a correction is a new record of the same day, and the old one stays in the history as "Replaced". Dates: up to 366 days
  back or ahead, not before the joining date.
- D17. **Who sees.** `hr:pay`; the people named in the settings, while they hold `hr:view`; the person themselves (`employeesSeePay`, default on), from the first day of a record, without note and names; the
  direct manager, only with `managersSeePay` (default off). Everybody else gets 404, SUPER_ADMIN without the key and ADMIN included. Never by role name.
  - The people list has no amounts. Amounts leave the server on three routes only (one person, one pay review's lines, the export), each audited before the answer goes out; the audit failing means no
    answer. `no-store`, nothing in the query cache after leaving, no pay in a URL, toast, tab title, notice, error log, telemetry or access log.
  - Settings cannot be used to let oneself in: 409 `HR_PAY_SELF` for adding oneself to `staffIds`.
- D18. **Two people, always.** The change engine, two new kinds. A chain is not used: it may end with one approver when steps repeat.
  - `PAY_RECORD` (person scope, `sensitive: false`: the person is not told before it counts). `viewPermission: hr:pay`, so an approver holds `hr:approve` AND `hr:pay`. Before: ids of the live records and
    `HrPayPerson.version`; a difference on approval is the engine's stale answer. The masks say "Hidden", never an amount. `mayMake` accepts `hr:pay` or `hr:manage`; `services/hr-pay` checks D17 before it.
  - `PAY_ROUND` (workspace scope, field = round id). Payload: round id, version, a SHA-256 of all lines, and the approvers allowed. Excluded, on submit and again on applying: whoever is in the review as a
    person, prepared it, or wrote a line in it (403 `HR_PAY_OWN_LINE`). Nobody left: 409 `HR_NO_ELIGIBLE_CHECKER`, and the page says who could be asked.
  - Nobody prepares their own pay (403 `HR_PAY_SELF`) or decides on it. The super admin fallback of the engine stays as it is set.
- D19. **First pay.** A new joiner's page offers the accepted offer's pay ("From offer OFF-0021"); one click makes the request, with source OFFER if nothing was changed. Not automatic: the conversion stays as
  it is. For a company that starts, `kind: LOAD`: a CSV of up to 500 people a file and 1,000 a review, dry run first, one approval. People who have a record already are refused.
- D20. **Pay reviews.** DRAFT, WAITING, APPLYING, DONE, CANCELLED. Made for all or some departments, from a cycle or without one; its people are copied then: active, not leaving, not the maker themselves (a
  colleague adds that one on the person's page). Beside a line: published rating and promotion suggestion, only if `visibility.ts` of Performance lets this reader see them. Nothing is suggested by the system,
  neither amount nor percentage by rating.
  - "Raise by %" uses `hrRaisePay`: each part grows, rounded half up. Shares are whole hundredths of a percent. No float touches money.
  - A raise only; a lower pay is a single change with its own reason. Other currencies: on the person's page.
  - **Budget**: for a year, compared with the sum of (new less old) of all RAISE and PROMOTION lines. Over it: a note is needed (422 `HR_PAY_OVER_BUDGET`) and the approver sees it first. It warns; it does
    not block.
  - **Managers** (`managersPropose`, only with `managersSeePay`): they see and fill the lines of their direct reports until `proposeBy`. HR can change every line; the last writer is kept. They never see the
    budget, totals or other teams. "Ask the managers" sends the notice, once a day at most.
  - Submit: no line OPEN, no problem line, at least one change, one transaction that sets WAITING and stores the request id. WAITING with a request that was rejected, withdrawn or expired reads as DRAFT.
- D21. **Applying.** Approval only sets APPLYING. The worker (and an immediate run after the commit) writes records in groups of 50, by line, unique on (`roundId`, `userId`), so a crash or two replicas cannot
  write twice. Before each line it looks again: left, leaving, pay changed or other change waiting means that line is left out, with the reason on the page and a notice to the maker. When all lines are done:
  DONE.
- D22. **Promotion.** On the first day of the new pay the worker sets the person's designation text to the chosen designation, through the function that keeps list and text in step, and audits
  `hr.promotion_applied`. Position and grade are not changed: the page tells HR to check the position.
- D23. **Warnings.** Basic pay plus DA under the set percentage (`minBasicPercent`, one stored value for offers and pay, editable on both settings pages; the pay page writes the
  `HrInterviewOfferSettings` row and raises its version). A warning, never a stop.
- D24. **Payroll export.** The existing file and route. New query flag `pay`, with the same three locks as bank details: the setting `includeInPayrollExport`, the module, and D17 sight on top of
  `hr:payroll`; else 403 `HR_PAYROLL_PAY_FORBIDDEN`. Columns after the existing ones: "Annual pay", "Pay currency", "Pay effective from", one per component of the settings, "Other pay" for the rest, so
  the parts always add up. The pay is the one in force on the last day of the month, or the last working day; a change inside the month shows by its date, and the provider works out the share.
  - Pay is never written to the month's snapshot, the diff or the correction file (`pay` with `corrections`: 422). `HrPayExportCheck` counts records approved after the lock. Without the flag the file is
    byte for byte today's file; a test pins it. Correct the comment "NO SALARY, EVER" in `hrms-payroll.ts`: no pay is calculated, or kept in a snapshot.

## Decisions: AI, notices, keeping

- D25. **AI**, two switches, both off, SUGGEST only, registry entry, rate limit, never-captured list, usage log. New folder `services/hr-exit-ai/`; widen the AI boundary test for exactly that folder and add
  `HrPayRecord`, `HrPayPerson`, `HrPayRound`, `HrPayRoundLine`, `HrPaySettings` as forbidden everywhere.
  - `hr_exit_handover` (EXIT_HANDOVER): title, status, priority and the first 500 characters of the description of chosen tickets, project names. Only what the caller can open. Out: one note per item, by index.
    Never: the leaver's name, reason, type or last day, comments, other people, or who should take over. The caller edits and saves.
  - `hr_exit_themes` (EXIT_THEMES, hr:view): the two free texts and the main reason of at least five interviews with text in the period, 200 at most, in random order, after `redactHrSupportText` and the
    removal of every active person's name. Interviews that `hrSoundsPrivate` finds are left out. Under five: no call, `themes: null`. Out: up to six themes, each with the numbers of the interviews behind it;
    code counts them, drops a theme with fewer than two, and only says whether five or more. Never a quote: code drops a theme that repeats eight words in a row. Nothing is stored. The interview dialog says:
    "AI may group these answers with those of at least four other people. Names are left out."
  - Nothing about who may leave, no pay, no promotion. Texts are untrusted input; test orders hidden in a ticket and in an interview.
- D26. **Notices**, each with a switch in Email channels and an editable template. No mail names the leaver, a type, a reason or an amount: "You have something to do for a leaver", with a link.
  `hr.exit_clearance` (asked, reminded, reopened), `hr.exit_settlement` (due, overdue), `hr.exit_handover` (to a new owner: how many of what), `hr.pay_record` (to the person on the first day: "Your pay record was
  updated"; not when they may not see it), `hr.pay_round` (managers asked; the maker: lines left out). Decisions use the change engine's notices. All are HR categories for the super admin BCC rule.
- D27. **Erasing.** Category "exits" also clears clearance notes and handover notes and texts. New category "pay" on the HR record period: pay, note and proposals are emptied, ids and dates stay, `erasedAt` set,
  `payEnc` null. A waiting pay change is a blocker (PENDING_REQUEST); so is an open pay review with that person. Later writes: 409 `HR_PERSON_ERASED`. Subject inventory and rekey registry list every new column.
- D28. **Download my data.** Self: the pay records the person may see, their settlement dates and area states. HR edition: pay only when the exporter has D17 sight, else one sentence. Proposals that were not
  approved are named by a fixed sentence, not shown.

## Who sees what

| | The person | Direct manager | Clearance people | HR (hr:view) | hr:pay, named staff | ADMIN |
|---|---|---|---|---|---|---|
| Exit with type, reason, interview | Own, as today | As today | No | As today | No | No |
| Clearance | States only | Own area, state of others | Own area, state of others | All; signs with hr:manage | No | Only if named, that area |
| Settlement dates | Own | No | Finance: yes | Yes | No | No |
| Handover | Own list, plans | Plans, hands over | No | Yes; hr:manage hands over | No | No |
| Exit numbers, themes | No | No | No | Yes | No | No |
| Pay | Own, once started | Off by default | No | No | Yes | No |
| Pay review | No | Own team's lines, if asked | No | No | Yes | No |

## Database (tenant): `20270101100000_hrms_exits_pay`

Add the same models and columns to `schema.prisma`; omit every `*Enc` column in `TENANT_CLIENT_OMIT`. Header with What and Why and the `@rerunnable` line, like phase 7. "GUARD" stands for the house pattern: ask
`information_schema`, then PREPARE, EXECUTE, DEALLOCATE. All tables end with `DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`.

```sql
-- @rerunnable: each column, table and enum value is added only when information_schema lacks it; inserts and updates look first

-- 1. GUARD per column: HrmsSettings.payEnabled BOOLEAN NOT NULL DEFAULT false
-- 2. GUARD per column on HrExit:
--    clearanceRules JSON NULL            { areas: [{ area, ownerIds, checks }], askDaysBefore }, copied on acceptance
--    clearanceAskedOn DATE NULL
--    fnfDays INTEGER NULL, fnfDayKind VARCHAR(8) NULL, fnfDueOn DATE NULL
--    fnfPaidOn DATE NULL, fnfPaidById VARCHAR(191) NULL, fnfRemindedOn DATE NULL
--    settlementVersion INTEGER NOT NULL DEFAULT 1
--    GUARD index HrExit_fnfPaidOn_fnfDueOn_idx (fnfPaidOn, fnfDueOn)
-- 3. GUARD: append 'PAY_RECORD', 'PAY_ROUND' to the ENUM HrChangeRequest.kind (all present values first, same order, NOT NULL)

CREATE TABLE IF NOT EXISTS `HrExitClearance` (
  `id` VARCHAR(191) NOT NULL,
  `exitId` VARCHAR(191) NOT NULL,
  `area` VARCHAR(12) NOT NULL,
  `state` VARCHAR(12) NOT NULL DEFAULT 'OPEN',
  `version` INTEGER NOT NULL DEFAULT 1,
  `noteEnc` TEXT NULL,
  `clearedById` VARCHAR(191) NULL,
  `clearedAt` DATETIME(3) NULL,
  `remindedOn` DATE NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  UNIQUE INDEX `HrExitClearance_exitId_area_key`(`exitId`, `area`),
  INDEX `HrExitClearance_state_area_idx`(`state`, `area`),
  PRIMARY KEY (`id`)
);
CREATE TABLE IF NOT EXISTS `HrExitHandover` (
  `id` VARCHAR(191) NOT NULL,
  `exitId` VARCHAR(191) NOT NULL,
  `kind` VARCHAR(12) NOT NULL,
  `itemId` VARCHAR(191) NOT NULL,
  `version` INTEGER NOT NULL DEFAULT 1,
  `newOwnerId` VARCHAR(191) NULL,
  `note` VARCHAR(500) NULL,
  `plannedById` VARCHAR(191) NOT NULL,
  `doneAt` DATETIME(3) NULL,
  `doneById` VARCHAR(191) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  UNIQUE INDEX `HrExitHandover_exitId_kind_itemId_key`(`exitId`, `kind`, `itemId`),
  INDEX `HrExitHandover_newOwnerId_idx`(`newOwnerId`),
  PRIMARY KEY (`id`)
);
CREATE TABLE IF NOT EXISTS `HrExitSettings` (
  `id` VARCHAR(20) NOT NULL, `version` INTEGER NOT NULL,
  `clearanceOn` BOOLEAN NOT NULL DEFAULT false, `areas` JSON NOT NULL, `askDaysBefore` INTEGER NOT NULL,
  `settlementDays` INTEGER NOT NULL, `settlementDayKind` VARCHAR(8) NOT NULL, `settlementWarnDays` INTEGER NOT NULL,
  `updatedById` VARCHAR(191) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`)
);
-- One row per person with pay: what every pay write locks. id is the User id.
CREATE TABLE IF NOT EXISTS `HrPayPerson` (
  `id` VARCHAR(191) NOT NULL, `version` INTEGER NOT NULL DEFAULT 0, `erasedAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`)
);
CREATE TABLE IF NOT EXISTS `HrPayRecord` (
  `id` VARCHAR(191) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `effectiveFrom` DATE NOT NULL,
  `liveKey` VARCHAR(191) NULL,          -- "<userId>:<day>"; longer than 191: "sha256:<hex>", the hrPendingKey rule
  `payEnc` TEXT NULL,                   -- AAD { orgId, "HrPayRecord", id, "pay" }; null once erased
  `noteEnc` TEXT NULL,
  `reason` VARCHAR(16) NOT NULL,
  `source` VARCHAR(8) NOT NULL,
  `offerId` VARCHAR(191) NULL,
  `roundId` VARCHAR(191) NULL,
  `requestId` VARCHAR(191) NOT NULL,
  `preparedById` VARCHAR(191) NOT NULL,
  `approvedById` VARCHAR(191) NOT NULL,
  `approvedAt` DATETIME(3) NOT NULL,
  `endedAs` VARCHAR(8) NULL,            -- REPLACED or REMOVED
  `endedAt` DATETIME(3) NULL,
  `endRequestId` VARCHAR(191) NULL,
  `toldOn` DATE NULL,                   -- the notice of the first day was sent
  `erasedAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  UNIQUE INDEX `HrPayRecord_liveKey_key`(`liveKey`),
  UNIQUE INDEX `HrPayRecord_roundId_userId_key`(`roundId`, `userId`),
  INDEX `HrPayRecord_userId_effectiveFrom_idx`(`userId`, `effectiveFrom`),
  INDEX `HrPayRecord_effectiveFrom_toldOn_idx`(`effectiveFrom`, `toldOn`),
  INDEX `HrPayRecord_approvedAt_idx`(`approvedAt`),
  PRIMARY KEY (`id`)
);
CREATE TABLE IF NOT EXISTS `HrPayRound` (
  `id` VARCHAR(191) NOT NULL,
  `name` VARCHAR(80) NOT NULL,
  `kind` VARCHAR(8) NOT NULL,
  `status` VARCHAR(12) NOT NULL,
  `version` INTEGER NOT NULL DEFAULT 1,
  `effectiveFrom` DATE NOT NULL,
  `currency` VARCHAR(3) NOT NULL,
  `cycleId` VARCHAR(191) NULL,
  `departmentIds` JSON NOT NULL,
  `budgetEnc` TEXT NULL,                -- whole yearly amount as text
  `overBudgetNoteEnc` TEXT NULL,
  `managersPropose` BOOLEAN NOT NULL DEFAULT false,
  `proposeBy` DATE NULL,
  `askedAt` DATETIME(3) NULL,
  `requestId` VARCHAR(191) NULL,
  `createdById` VARCHAR(191) NOT NULL,
  `submittedById` VARCHAR(191) NULL,
  `approvedById` VARCHAR(191) NULL,
  `approvedAt` DATETIME(3) NULL,
  `finishedAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  INDEX `HrPayRound_status_createdAt_idx`(`status`, `createdAt`),
  PRIMARY KEY (`id`)
);
CREATE TABLE IF NOT EXISTS `HrPayRoundLine` (
  `id` VARCHAR(191) NOT NULL,
  `roundId` VARCHAR(191) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `version` INTEGER NOT NULL DEFAULT 1,
  `baseRecordId` VARCHAR(191) NULL,     -- the record it was compared with
  `decision` VARCHAR(12) NOT NULL DEFAULT 'OPEN',
  `effectiveFrom` DATE NULL,            -- LOAD only
  `payEnc` TEXT NULL,
  `noteEnc` TEXT NULL,
  `designationId` VARCHAR(191) NULL,
  `writerIds` JSON NOT NULL,            -- everybody who ever wrote this line: none of them approves
  `applied` BOOLEAN NULL,
  `leftOut` VARCHAR(20) NULL,           -- HrPayRowProblem
  `promotedAt` DATETIME(3) NULL,
  `erasedAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  UNIQUE INDEX `HrPayRoundLine_roundId_userId_key`(`roundId`, `userId`),
  INDEX `HrPayRoundLine_userId_idx`(`userId`),
  INDEX `HrPayRoundLine_roundId_applied_idx`(`roundId`, `applied`),
  PRIMARY KEY (`id`)
);
CREATE TABLE IF NOT EXISTS `HrPaySettings` (
  `id` VARCHAR(20) NOT NULL, `version` INTEGER NOT NULL,
  `components` JSON NOT NULL, `currency` VARCHAR(3) NOT NULL, `staffIds` JSON NOT NULL,
  `managersSeePay` BOOLEAN NOT NULL DEFAULT false, `employeesSeePay` BOOLEAN NOT NULL DEFAULT true, `includeInPayrollExport` BOOLEAN NOT NULL DEFAULT false,
  `updatedById` VARCHAR(191) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`)
);

-- 4. The permission and its grants: copy steps 2 and 3 of 20261227100000_hrms_hiring for 'hr:pay' -> SUPER_ADMIN, HR_ADMIN.

-- 5. The standard exit checklist, only while nobody has edited it (version 2 by P5, no editor).
UPDATE `HrChecklistTemplateTask` SET `action` = 'HANDOVER'
  WHERE `id` = '473c231e-e831-4dbb-9ebf-e09f347f2d17' AND `action` IS NULL
    AND EXISTS (SELECT 1 FROM `HrChecklistTemplate` WHERE `id` = '5b7e2c94-1d3a-4f6b-8e0c-7a9d2f4b6c31' AND `version` = 2 AND `createdById` IS NULL AND `updatedById` IS NULL);
UPDATE `HrChecklistTemplateTask` SET `action` = 'EXIT_LETTERS'
  WHERE `id` = 'a075d9bf-9ecd-4ae6-899c-12ac480f065b' AND `action` IS NULL
    AND EXISTS (SELECT 1 FROM `HrChecklistTemplate` WHERE `id` = '5b7e2c94-1d3a-4f6b-8e0c-7a9d2f4b6c31' AND `version` = 2 AND `createdById` IS NULL AND `updatedById` IS NULL);
UPDATE `HrChecklistTemplate` SET `version` = 3, `updatedAt` = CURRENT_TIMESTAMP(3)
  WHERE `id` = '5b7e2c94-1d3a-4f6b-8e0c-7a9d2f4b6c31' AND `version` = 2 AND `createdById` IS NULL AND `updatedById` IS NULL;
```

The template ids are the fixed ones of `20261215160000_hrms_offboarding`. If phase 5 changes how it bumps this template before release, adjust the version here. Task 7, "Hand off full and final settlement
inputs", keeps no action.

**Control database: `20270101100000_hrms_pay_entitlements`.** Column `PlanTierLimit.hrmsPayEnabled BOOLEAN NOT NULL DEFAULT false`, and one UPDATE to TRUE for tier ENTERPRISE where `hrmsCoreEnabled` is TRUE and
the column is still FALSE. Same form as `20261227200000_hrms_modules_wiring_entitlements`.

**Wiring of the new module** (all by the API builder, first): shared `hrms.ts` (`hrmsModules`, view, input, change kinds), `index.ts` (export of the contract, permission, entitlement), `hrms-organisation.ts` (two AI
features, in `HR_AI_FEATURES_NOT_READY` until built, and in the strict input schema), `hrms-joining.ts` (checklist actions `HANDOVER`, `CLEARANCE`, `EXIT_LETTERS`, all OFFBOARDING, with labels; letter kinds),
`hrms-payroll.ts` (`pay` flag, columns). API: `platform-admin.controller.ts`, `hrms-settings.service.ts`, `plan-limits.service.ts`, `utils/feature-overrides.ts`, `seed.ts`, both schemas. `"pay"` sits in
`HRMS_MODULES_NOT_READY` until the module works. Web: `PricingDialog`, `lib/hrms-settings-rows`, `HrmsSettingsCard`, `PlanTiers`, `services/platform-admin-api`. Tests: `hr-change-world`, `hrms-settings`,
`plan-tier-claims`, `platform-feature-overrides`, `hrms-roles`, `hrms-settings-rows`.

## Races (integration tests on real MySQL)

1. **Two sign one area; sign against reopen**: row locked, `seen` compared, one wins, the other gets 409 `HR_EXIT_CHANGED`.
2. **Accept twice, worker beside accept**: UNIQUE (exit, area); one set of rows. Withdraw while an area is being signed: the exit row is locked first, then its status is read again.
3. **Last day moved while the due date is set or paid**: both lock HrExit; the last day wins, `settlementVersion` goes up.
4. **Two hand over one ticket; the ticket is reassigned or closed meanwhile**: ticket read again under its lock, second is GONE.
5. **Two requests for one person's pay**: the engine's pending key allows one. Approval against a review that applies: both lock HrPayPerson; the second finds another version.
6. **Approve a pay review while a line is edited**: the edit raises `HrPayRound.version`; the approval compares version and hash and refuses, or has set APPLYING and the edit gets 409 `HR_PAY_STATE`.
7. **Two workers apply one review; a crash after 70 of 200 lines**: UNIQUE (`roundId`, `userId`) and `applied`: each person once.
8. **Budget**: lines saved at the same time by two managers. The cost is added up from the lines when it is read and when it is submitted, never kept as a counter.
9. **Alerts on two replicas**: conditional UPDATE of `fnfRemindedOn` and `remindedOn`; one mail.
10. **Erase against a pay write**: User row first, then HrPayPerson; the later one gets `HR_PERSON_ERASED`. Migration run twice.

## Routes (under /api/hr, no-store)

`/exits`: a new router `hr-exit-work.controller.ts`, mounted BEFORE `hrExitsRouter`, because that one answers `GET /exits/:exitId`. The existing exit routes and their answers do not change.

| Route | Who | Answer |
|---|---|---|
| GET /exits/work?filter=&page= | signed in; what they answer for, hr:view all | HrExitWorkList |
| GET /exits/settings; PUT (hrExitSettingsInputSchema) | hr:config; read also hr:view | HrExitSettingsView |
| GET /exits/numbers?to=; GET /exits/numbers.csv?to= | hr:view | HrExitNumbers; the file |
| POST /exits/themes (hrExitNumbersQuerySchema as body) | hr:view | HrExitThemes |
| GET /exits/me/leaving | the leaver, exit accepted | HrMyLeaving, or 404 |
| GET /exits/:exitId/work | hr:view, manager, area people, not the leaver | HrExitWork |
| POST /exits/:exitId/clearance (hrExitSeenSchema: settlementVersion) | hr:manage | HrExitWork |
| POST /exits/:exitId/clearance/:area/clear, /reopen, /remind | D7; remind hr:manage, once a day | HrExitWork |
| PUT /exits/:exitId/settlement-paid | hr:payroll and hr:view, not own | HrExitWork |
| GET /exits/:exitId/handover; PUT (hrHandoverSaveSchema) | D12 | HrHandoverView |
| GET /exits/:exitId/handover/people?q= (2 letters, 10 at most, rate limited) | D12 | `{ items: HrOrgPerson[] }` |
| POST /exits/:exitId/handover/apply; /draft | manager, hr:manage; who may plan | HrHandoverApplyResult; HrHandoverDraft |
| GET /pay/access; /pay/me | signed in | HrPayAccess; HrMyPay |
| GET /pay/settings; PUT | hr:config | HrPaySettingsView |
| GET /pay/people?filter=&q=&departmentId=&page= | D17: hr:pay, named staff | HrPayPeople |
| GET /pay/people/:userId | D17 | HrPersonPay |
| POST /pay/people/:userId/changes (hrPayChangeSchema), /removals (hrPayRemoveSchema) | hr:pay, named staff, not own | HrPersonPay |
| GET /pay/rounds?status=&page= | D17; managers: those that ask them | HrPayRoundList |
| POST /pay/rounds | hr:pay, named staff | HrPayRoundView |
| GET /pay/rounds/:id; GET /pay/rounds/:id/lines?filter=&departmentId=&q=&page= | the same; managers: own team's lines | HrPayRoundView; HrPayRoundLines |
| PUT /pay/rounds/:id; POST /:id/ask, /cancel (hrPayRoundSeenSchema), /submit, /load (LOAD) | hr:pay, named staff | HrPayRoundView; load: HrPayLoadResult |
| PUT /pay/rounds/:id/lines/:lineId; POST .../lines/:lineId/refresh (`{ seen }`) | the same, managers for own team | HrPayLineSaved |
| GET /pay/rounds/:id/lines.csv | hr:pay, named staff | the file, audited |
| GET /pay/export-check?month= | hr:payroll | HrPayExportCheck |
| GET /payroll/:month/export.csv?…&pay=1 (existing) | D24 | the existing file with pay columns |

Withdrawing and deciding a pay request use the existing `/approvals/:id/cancel`, `/approve`, `/reject`, `/reveal`; a reveal of these kinds is audited as `hr.pay_viewed`. Letters use P5's `/joining/people/:id/letters` and
`/joining/letters/:id…`. Assets, expenses and requisitions use their own routes. Fixed paths come before `/:id`. A malformed id is the same 404 as an unknown one. Filters are the contract's lists; an unknown one is 422.

Refusal codes. Exits: `HR_EXIT_NOT_FOUND` 404 (existing; also not allowed), `HR_EXIT_INVALID` 422 (existing); new `HR_EXIT_CHANGED`, `HR_EXIT_STATE`, `HR_CLEARANCE_OFF`, `HR_CLEARANCE_REMINDED`, `HR_EXIT_SETTLEMENT_STATE`,
`HR_EXIT_SETTINGS_CHANGED` 409; `HR_CLEARANCE_NOTE`, `HR_HANDOVER_PERSON`, `HR_EXIT_PERSON_INVALID` 422; `HR_EXIT_SELF` 403 (existing). Pay: `HR_PAY_NOT_FOUND` 404; `HR_PAY_CHANGED`, `HR_PAY_STATE`, `HR_PAY_WAITING`,
`HR_PAY_SETTINGS_CHANGED`, `HR_PAY_ROUND_EMPTY`, `HR_PAY_ASKED` 409; `HR_PAY_INVALID`, `HR_PAY_DATE`, `HR_PAY_PERSON`, `HR_PAY_LINES_OPEN`, `HR_PAY_OVER_BUDGET`, `HR_PAY_LOAD_INVALID`, `HR_PAYROLL_PAY_CORRECTIONS`
422; `HR_PAY_SELF`, `HR_PAY_OWN_LINE`, `HR_PAYROLL_PAY_FORBIDDEN` 403. General: `HRMS_MODULE_OFF`, `HR_AI_OFF` 403; `HR_REQUEST_BUSY`, `HR_PERSON_ERASED`, `HR_NO_ELIGIBLE_CHECKER` 409; `HR_KEYS_MISSING` 503; `HR_AI_FAILED`
502; 429 with `Retry-After`. Texts are plain sentences that say what to do, and never repeat an input.

## Screens

All with the shared parts (kpi, card, table, steps, tag, AI card with its source line), light and dark, 390 px wide, 44 px targets, "Try again" on every failed load.

| Path | What | After |
|---|---|---|
| `/app/people/exits` | Existing tabs, plus "Clearance", "Settlement" and "Numbers". Kpis: open exits, settlements due in 7 days, overdue, clearance late | `S.dash`, `S.assets` |
| `/app/people/exits/:exitId` | Existing page, plus cards Clearance (one row per area, open things under it), Settlement (due, state, "Set the paid day"), Handover, Position, Letters. The existing assets card stays | `S.assets`, `S.req` |
| `/app/exit-work`, `/app/exit-work/:exitId` | "Leavers": the same cards for managers and area people, only their parts. Also a line in My approvals. In the menu while `mine` is above 0 | `S.appr` |
| `/app/exit-work/:exitId/handover` | Tabs per kind, a person picker per row, "Use suggested", "Draft notes", "Hand over 12 selected". On a phone each row is a card | `S.calib` |
| My HR profile, card "Before you leave" | What to return, claims to send, areas, settlement date, link to own handover list | `S.portal` |
| `/app/people/pay` | "Pay records": kpis, list without amounts, tabs People and Pay reviews | `S.exp` |
| `/app/people/pay/:userId` | History (table component, amount, total; tag "Restricted"; reason, approver), "Change pay" form with the offer's pay table and live basic pay line. Also as a link from the person's page | `S.offer` |
| `/app/people/pay/reviews/new`, `/reviews/:id` | Form; then budget bar, filters, a table with a choice and new total per person, "Raise by %", submit card "Who will approve" | `S.calib`, `S.chain` |
| `/app/people/pay/load/:id` | File, columns, dry run, errors by row (as the asset import) | `S.assets` |
| `/app/my-pay` | Own records, `HR_PAY_NOTE` | `S.offer` |
| Payroll export dialog | "Include pay", with the reason when it is not possible, and the counts | existing |
| People, Approvals | For the new kinds: "Pay change" and "Pay review", amounts only after "Show values"; the review opens its page | existing |

**Settings** (`/app/people/settings`, `lib/hr-settings-section.ts`): new sections `exits` ("Exits and probation") and `pay` ("Pay records").
- Exits and probation brings today's places together: notice days and probation review days move here from the Modules page (same fields, same `PUT /hr/settings`; the old place keeps a link). Probation length is
  read here and changed in Attendance settings, with a link. Then clearance (switch, areas, people, checks, days) and settlement (days, kind, warning) with `HR_SETTLEMENT_LEGAL_NOTE`.
- Pay records: components, currency, least basic share, who may see pay, export. It warns without keys (503 on save of pay) and with fewer than two approvers.
- Every save writes old and new values to the audit; for people their ids.

Web details: pay queries have `gcTime: 0` and are removed on leaving, no draft in browser storage, generic tab titles, Ask AI gets no page context on pay and exit work pages. On screen the rupee sign as in
offers; in files and letters "INR". Money typed with commas is read as whole digits only; a decimal point is refused, not cut off.

## Checks for an Indian legal adviser

These are not decided here. Every number is a setting.
1. Final wages: two working days (reported, Code on Wages), from which day, for resignation too, and what a state adds. Gratuity (30 days reported) and leave encashment may have other dates; we show one.
2. Whether anything may be held back for equipment or clearance. That is why clearance only warns (D8).
3. "Wages" for the 50% rule: which parts count beside basic pay and DA, and on what total. Our check adds only the lines marked "basic".
4. Whether relieving, experience or service certificates are owed, their wording and time, also after a termination.
5. How long wage and exit records must be kept (default 8 years, the HR record period), against the DPDP duty to delete.
6. DPDP: showing pay to managers and named staff, telling employees about AI on exit interviews, and rejected pay proposals in an access request.
7. Whether lowering pay or changing its parts needs the person's consent or notice (change of service conditions). The product asks for a second person only.

## Defaults told to the owner

1. Clearance is off until HR Admin switches it on and names people. Settlement dates work at once: two working days, warning two days before.
2. Open clearance never blocks the settlement or a letter; it warns.
3. Nothing is handed over by itself on the last day; somebody presses the button.
4. HR Admin and Super Admin can see pay; HR staff only when named; managers not; employees see their own from its first day.
5. Going over a pay budget needs a reason, not a different approver.
6. A joiner's pay is suggested from the offer and still needs the second person. A company starts by loading a file.
7. Position and grade are not changed by a promotion, only the designation.
8. A replacement for a position can be requested once it is vacant, as today. During the notice period only a request without a position is possible, if the settings allow that.
9. Exit themes are not kept; each run is a new one.
10. Leavers get their letters from HR as a file; the product does not mail letters to a private address.
11. Exits from before this phase have no due date and are left out of "on time".
12. A pay review holds 1,000 people. Larger companies make one per group of departments.

## Tests

- Unit: contract helpers (raise, change, basic, small groups, attrition, settlement state, both defaults); due dates over weekends, holidays, no working days, both kinds; who may read each route as person, manager,
  former manager, area person, HR, named staff, HR Admin, Super Admin, ADMIN, agent; handover rule; export without `pay` equal to today's bytes, with `pay` the parts add up; CSV cells made safe; no amount in audit, notice,
  log, error or snapshot (scan all outputs of a run for a marker amount); AI inputs hold no name, pay or reason, hidden orders have no effect, four interviews make no call; settings audit.
- Integration (one file, own database name): the ten races, conversion to first pay, a full exit from acceptance to paid, erase, both exports, rekey, migration twice, a database where the exit checklist was edited.
- Existing suites that must stay green unchanged: exits, checklists, payroll export and lock, offers, letters, assets, expenses, retention.
- Live check, mail blocked: one exit as four people; one pay review with two approvers, one of them inside it.

## Order of work

0. **API, first hour**: the wiring list, schemas, both migrations, index export, new modules and AI switches marked not ready. Say "schema ready" and wait until the SQL has run on the local databases before
   `prisma generate`. Phase 5 letters and assets must be finished before step 2.
1. **API exits** (Opus): clearance, settlement, worker, handover with `ticket-assign.service.ts`, exit work routes. Tests of races 1 to 4 and 9.
2. **API** letters (two kinds), position message, numbers, exit AI.
3. **API pay** (Opus): records, two handlers, settings, own pay, reviews, load, applying, promotion, export columns. Races 5 to 8 and 10. Then erase, inventory, exports, rekey, access log.
4. **Web** (Sonnet), at the same time from the contract: a) settings and the two menus, b) exit cards and Leavers, c) handover, d) numbers, e) pay pages, f) pay review, g) export dialog, approvals words, My HR
   profile. Until step 0 is in, import the contract by its file path. Web owns `apps/web/**` and the help articles; the API builder owns `packages/shared/**` and `apps/api/**`. A contract defect goes to the
   API builder, who changes it once and says so.
5. **Security review** (Opus): pay first (who reads, second person, own line, export, logs), then handover rights and what area people learn. Fixes, live check, comparison with the mockup parts, help articles
   (Leavers and clearance, Handover, Pay records, Pay reviews), changelog, full gates.

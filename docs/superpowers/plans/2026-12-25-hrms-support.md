# HRMS programme, phase 7: Support (helpdesk, private reports, expenses)

Date: 2026-12-25. Branch `V31-ats-hrms`. Design: `../specs/2026-12-25-ats-hrms-design.md` (sections 3.2, 5, 6, 7.6, 7.8, 7.12, 8 to 11). Mockup (approved):
`.superpowers/tracker/ats-hrms-mocks/src/screens2.js`, `S.help` and `S.exp`; `S.chain`, `S.appr` in `screens1.js`. Contracts: `packages/shared/src/hrms-helpdesk.ts`,
`packages/shared/src/hrms-expenses.ts`. They are fixed; change them only for a real defect, and say so. Builds on phases 1 to 3. Needs nothing of phases 4 to 6.

**Already added (2026-12-25):** `helpdeskEnabled`, `expensesEnabled`, `hrmsHelpdeskEnabled` and `hrmsExpensesEnabled` (helpdesk: Team and Enterprise; expenses: Enterprise only) by `20261227200000_hrms_modules_wiring` (tenant) and `20261227200000_hrms_modules_wiring_entitlements` (control). Do not add them again: this phase needs no control migration, and deletes the "helpdesk" and "expenses" lines of `HRMS_MODULES_NOT_READY` when they work.

## Decisions: shared
- D1. **Two modules.** `helpdesk` (Team, Enterprise) holds ordinary cases, policy answers and private reports. `expenses` (Enterprise). Each needs core and is off at first.
  Entitlements `hrmsHelpdeskEnabled`, `hrmsExpensesEnabled`, in every place an entitlement lives, with a control migration. No new limit. Reads stay open when a module is off;
  writes answer 403 `HRMS_MODULE_OFF`, except what finishes things. Ordinary cases: reply, resolve, close, rate. Private reports: everything on an existing one, so nobody can
  stop a report by a switch. Expenses: withdraw, reject, delete a draft, send back, mark an open batch paid or cancel it.
- D2. **Schema.** One tenant migration `20261231100000_hrms_support`, additive and rerunnable. Plain ids, no foreign keys, status as text. Codes come from the locked
  `HrCodeCounter`: CASE `HRC-0001`, EXPENSE `EXP-0001`, EXPENSE_BATCH `EXB-0001`. Private codes do not (D13).
- D3. **Who, always by relation.** An id the caller may not see gets the 404 of an unknown one. Seen but not allowed to act is 403. Agent accounts and system accounts get 404
  everywhere here. All answers are `no-store`.
- D4. **Files.** The HR document pipeline: checked by content, scanned, images re-encoded, sealed with a key of their own, inside the same quota and reservations. New AAD
  entities `HrCaseFile`, `HrPrivateCaseFile`, `HrReceiptFile`, one table each. All three join whatever walks HR files: key rotation, storage migration, orphan sweep, quota.
  Downloads are attachments with `nosniff`. Uploaded names are sealed.
- D5. **Audit** of ordinary cases and expenses: every write, every file opened, every CSV; ids, codes, statuses and field names only. The new `hr.case_*` and `hr.expense_*` file
  and CSV actions join the access log registry. Private reports: D15.

## Decisions: ordinary cases
- D6. **Who works on a case.** The desk of a case is: `hr:config`; its category's owner and handlers; its assignee; and `hr:manage` when the category has neither owner nor
  handlers. Owners need no HR role (IT). `hr:view` alone opens nothing: a case can hold private matters. Nobody is ever the desk of their own case, whatever their role: they see
  the employee's side. A case cannot be assigned to its person.
- D7. **Defaults work for ten people.** Seven categories without an owner, so everyone with `hr:manage` shares one queue. A new case goes to the category's owner (ASSIGNED), or
  waits as NEW when there is none, the owner is not active, or it is the owner's own case.
- D8. **Flow.** NEW, ASSIGNED, WAITING, RESOLVED, CLOSED. A desk reply on a NEW case takes it. `waitForEmployee` sets WAITING. The employee's reply on WAITING goes back to
  ASSIGNED; on RESOLVED it reopens. The employee may close their own case at any time. A closed one takes no reply; it reopens within `reopenDays`. Internal notes and escalations
  never reach the employee, in any view, notice or count.
- D9. **The clock.** Working minutes: days outside the workspace's working week (`readWorkingDays`) or on a holiday of the person's calendar do not count, others count 24 hours.
  Stored: `dueAt`, or `minutesLeft` while WAITING. Entering WAITING stores what is left; leaving it sets `dueAt` from now. Below zero stays below zero. Category or priority
  change: the new target minus the working time already used. Reopening gives a fresh target.
- D10. **Worker** (existing HR tick, per workspace, safe on two replicas; every step is a conditional update, and only its winner tells anyone): escalate once past `dueAt`;
  remind once halfway through `waitingDays`; resolve at `waitingDays`; close at `closeAfterDays`.
- D11. **Races.** Status, assignee, category and priority changes lock the case row and check `version`: 409 `HR_CASE_CHANGED`. Replies lock but send no version. A reply and a
  "resolve" at once run one after the other; a reply that comes second reopens.
- D12. **Text** is sealed (details, messages, notes, rating comments). The subject is plain, for the list and search by code or subject; the form says so. The general app search,
  Ask AI and analytics never read these tables; the boundary test names them.

## Decisions: private reports
- D13. **Nothing readable outside.** Own tables (`HrPrivateCase`, `...Event`, `...Reader`, `...File`, `...Access`), folder `services/hr-private-cases/` and routes. A test fails
  when any other folder names a table of theirs, except key rotation, storage quota (bytes only) and the orphan sweep. Every text, name, kind, outcome and person id in them is
  sealed with the HR key ring; people are looked up by keyed blind index (new `source.value` "text" in the rekey registry). A backup without the keys shows how many reports exist
  and when they changed, not who or what. The code is random, so no number shows a gap.
- D14. **Who reads.** The person who raised it, and its readers. Raising copies the active members who handle that kind into `Reader`, without the people it is about and without
  the raiser. Access is a live reader row, plus: still an active member, active account, not locked (D18). No permission key opens anything, `hr:config` included. No reader left:
  409 `HR_PRIVATE_NO_READER`, with `outsideHelp`; nothing is stored.
  - Naming a reader as the person it is about ends their row in the same transaction. They get the 404, and are told nothing. The members' page says that a member who is the
    subject is shut out "of any report about them", never of which.
  - The raiser sees status, messages, closing message, and who can read it. Never notes, the outcome word, dates, the people it is about, or the log.
- D15. **Own log instead of the audit log.** `Access` gets a row before any text or file is sent; if it cannot be written, 503 `HR_PRIVATE_BUSY` and nothing is shown. Every
  opening is one row. Readers see it. The audit log gets no row at all about a report: "this person acted on something private" is already too much. No count leaves the
  committee.
- D16. **No side doors.** Each has a test:
  - Request telemetry stores user and route, which admins can read: `/api/hr/private-cases` joins its skip list. No name or term in a query string.
  - Emails: admins can read recipient, subject and template in the email log. So every notice to an employee or a member about help, ordinary or private, is the same one:
    template `hr.help_update`, "You have an update in HR help", link `/app/hr-help`, no metadata. The page marks what is unread.
  - Reservations for a private file carry no person; rate limits use the helpdesk's bucket. Error logs carry a code only, not the id.
  - Data exports (both editions) always print one fixed sentence: private reports are not included, open them in HR help.
  - Web: generic tab title, no draft in browser storage, nothing kept in the query cache after leaving, Ask AI hidden and given no page context.
- D17. **The committee.** `hr:config` appoints; everyone can see the members, on HR help. A kind opens with 2 active members with an account; removing below 2 is refused
  (`HR_COMMITTEE_TOO_SMALL`): add the new one first. External members without an account can be listed by name; they read nothing.
  - After the first two have been set for a kind, nobody can add themselves or widen their own kinds (`HR_COMMITTEE_SELF`): another `hr:config` holder must.
  - Each change is audited, listed on the settings page, and told to every member before and after it, the removed one included.
  - A new member sees only later reports. A reader may let them into one; the raiser and the other readers are told. The people it is about and the raiser can never be let in.
  - Removal ends all their reader rows. Coming back starts from new. Settings answers never say whether a report exists or how many.
  - A report whose readers have all left cannot be opened by anyone but the raiser, who is told and can choose "Send to the present committee".
- D18. **Reset sign-ins.** An admin who resets a password could sign in as that person. So when somebody ELSE resets a password, changes the sign-in email or removes two-step
  sign-in, `User.signInResetByOtherAt` is set in that same write (single, bulk, platform console, import, SCIM). From then private pages are locked for that account, for members
  and everybody else alike, until another unlocked member confirms they spoke to the person (`/unlock`). The locked page is judged by the reset alone, so it does not tell an
  intruder whether there is a report. An emailed reset by the person themselves does not lock. New accounts are not locked. All members locked: `hr:config` appoints new ones.
- D19. **Dates for POSH.** Settings, copied to the report when it is sent. Default: inquiry 90 days, from the design. The other three are off until someone enters the number
  their adviser confirmed. A worker sends the generic notice `remindBeforeDays` before and on the day. `HR_POSH_DATES_NOTE` stands beside them everywhere. A date closes nothing.
- D20. **Honest text.** The form shows `HR_PRIVATE_PROMISE` and `HR_PRIVATE_LIMITS` before the first field, and the settings page shows both. Also in the help article: company
  sign-in (SSO) administrators, whoever runs the server, and platform operators who hold the keys can still get in; and reports are not anonymous.
- D21. **Closing and keeping.** Closing needs an outcome and a message, and fixes `keepUntil`. A daily worker then erases files, text and people, and leaves an empty row with
  dates. Reports keep their own clock: erasing a leaver's record does not touch them. Reopening clears `keepUntil`.

## Decisions: expenses
- D22. **Money.** Decimal columns (amount and totals 16,3; rate 18,8), strings in JSON, the shared BigInt helpers for every sum. No JS float, no `Number()` on an amount. Each
  line is rounded half up to the claim's currency, then added. Currencies are never added together.
- D23. **Rates.** One per foreign currency on a claim: the company's fixed one if set, else typed by the claimant and shown to approvers. Copied on sending; later settings
  changes do not touch a sent claim. A claim keeps its currency; while it differs from the settings' currency, fixed rates and limits do not apply to it and the page says so.
- D24. **Checks** are one pure function used by the form, sending and the approver's view (`hrExpenseCheckCodes`). Sending runs it again on the server: 422 `HR_EXPENSE_CHECKS`
  with the list. DAY limits count the person's other live claims of that day, so splitting does not help.
  - Same receipt: SHA-256 of the uploaded bytes, against live claims of everyone. Same expense: one person, same day, category, amount, currency. Both only warn. The claimant is
    not told whose claim the other one is.
- D25. **Approval** on the existing engine, kind EXPENSE. `inBudget` is true when no check of level REASON fired and the project's budget is not passed. The default chain
  becomes: reporting manager, then HR approver, both always (today the second is only "not in budget"). Naming a finance person is a PERSON step. Engine changes: subject handler
  `expense`; `EXPENSE` in `IN_USE`; `departmentId` optional in `HrApprovalSubmission` (the claimant's own); `amount` in the inbox item. `useChainApprovals.ts` files every kind
  but POSITION under hiring: give EXPENSE its own type and words.
- D26. **Claims.** DRAFT, PENDING, APPROVED, REJECTED, PAID. Only the person themselves. Sent claims are locked. Withdraw returns to DRAFT; REJECTED can be corrected and sent
  again; drafts can be deleted, files shredded. See one: its person, `hr:view`, whoever its approval asked, payers once APPROVED. The same people may open receipts. `hr:manage`
  cannot edit a claim.
- D27. **Paying.** Payers are named in settings, else `hr:config`. A batch reserves approved claims of one currency, gives the CSV (spreadsheet-safe cells, no bank details), then
  is marked paid as a whole or cancelled. A paid batch is final. Nobody batches or marks paid their own claim: 409 `HR_EXPENSE_OWN_CLAIM`. "Send back" turns an approved claim
  outside a batch into REJECTED, with a note.
- D28. **Races.** Lock order: claim rows (id order), approval request, batch row, counter. A claim is in one live batch (unique key, null when free). Two payers at once, sending
  back while batching, withdrawing while approving: one wins, the other gets a 409. Saves send `version`.
- D29. **Project budget.** Billable lines of APPROVED and PAID claims feed the budget. `ProjectBudget` gains `expenses` and `otherCurrencyExpenses`; `burn` keeps its meaning
  (approved time), so attestations do not change. Percent used and the alert count both; the forecast scales time only, then adds expenses. Only claims in the budget's currency
  count there; the rest is shown apart. No claim, no title, no person on project pages. Projects without expenses give exactly today's figures. Portfolio totals follow. Expense
  numbers are summed per currency only.

## Decisions: AI and housekeeping
- D30. **AI**, all off, SUGGEST only, own switch, rate limit, registry entry, and on the never-captured list; master switch and budget apply.
  - `hr_policy_answer` (POLICY_ANSWERS): current policies that apply to the asker. Publishing extracts numbered sections in a worker with the résumé reader's bounds
    (`HrPolicySection`, older versions on first use). Code picks sections by words, the model answers from those only, and the server keeps a citation only when its quote is in
    that section. No valid citation: NOT_FOUND, "Ask HR instead". A scanned policy has no text: NOT_FOUND.
  - `hr_case_reply` (CASE_REPLY): category name, subject, details and shown messages, plus sections as above. The desk edits and sends.
  - `hr_case_category` (CASE_CATEGORY): the form's text and category names. The answer is one of the ids, or nothing.
  - `hr_receipt_fill` (RECEIPT_FILL): one uploaded receipt to merchant, date, amount, currency. Not for a `health` category. The person checks.
  - Before any call on typed text: refuse when `hrSoundsPrivate`; refuse for a category with `aiAllowed` off (409 `HR_AI_NOT_FOR_THIS`); then code removes emails, phones and
    digit runs that look like bank, card, PAN, Aadhaar or UAN numbers, and refuses on a fixed list of health words. The page says that a fixed list cannot catch everything.
    Notes, files on cases and private reports never reach AI.
  - Text in a policy, case or receipt that gives orders has no effect: fixed answer shapes, tested. The AI boundary test is widened on purpose for exactly one new folder,
    `services/hr-support-ai/`, and gains the private tables as forbidden everywhere.
- D31. **Notices.** Employee and member: D16. Desk: `hr.case_work` (new, reply, escalated; code and category only). Expenses: the engine's notices, plus `hr.expense_paid` and
  `hr.expense_returned` (code only). Best effort after commit.
- D32. **Keeping and erasing.** New retention categories "helpdesk" and "expenses", on the HR record period after exit: text, names, receipts and comments go; amounts, dates,
  category and project stay for the books. Subject inventory, both export editions and the anonymiser follow.

## Routes (under /api/hr, no-store)

| Route | Who | Answer |
|---|---|---|
| GET /help/access, /help/options, /expenses/access, /expenses/options | signed in | HrHelpAccess, HrHelpOptions, HrExpenseAccess, HrExpenseOptions |
| GET, PUT /help/settings | hr:config; read also hr:view | HrHelpdeskSettingsView |
| POST /help/ask, /help/suggest-category | signed in | HrPolicyAnswer, HrCaseSuggestion |
| GET /help/my-cases?page=; POST /help/cases (multipart) | signed in, own | HrCaseList; HrCaseView |
| GET /help/cases?state=&categoryId=&q=&page=, /help/numbers?days= | desk (D6) | HrCaseList, HrCaseNumbers |
| GET /help/cases/:id (marks it read), /:id/files/:fileId | person, desk; a note's file: desk | HrCaseView; the file |
| POST /help/cases/:id/replies (multipart), /close, /reopen | person, desk | HrCaseView |
| PATCH /help/cases/:id; POST /:id/resolve, /:id/draft-reply | desk | HrCaseView; HrCaseReplyDraft |
| PUT /help/cases/:id/rating | person | HrCaseView |
| GET /help/committee | hr:config, members (read only) | HrCommitteeSettingsView |
| POST /help/committee; PATCH, DELETE /help/committee/:memberId; PUT /help/committee/settings | hr:config | HrCommitteeSettingsView |
| GET /private-cases; POST /private-cases (multipart) | signed in | HrPrivateHome; HrPrivateCaseView |
| POST /private-cases/people; /private-cases/unlock | signed in; unlocked member, not for oneself | `{ items: HrOrgPerson[] }`, active people; 204 |
| GET /private-cases/:id, /:id/files/:fileId | raiser, reader; a note's file: reader | HrPrivateCaseView; the file |
| POST /private-cases/:id/replies (multipart), /reopen | raiser, reader | HrPrivateCaseView |
| POST /private-cases/:id/resend `{version}` | raiser, when no reader is left | HrPrivateCaseView |
| POST /private-cases/:id/start `{version}`, /close, /let-in; PUT /:id/about, /:id/progress | reader | HrPrivateCaseView |
| GET, PUT /expenses/settings | hr:config; read also hr:view | HrExpenseSettingsView |
| GET /expenses?scope=&status=&q=&page=; GET /expenses/numbers?days= | by scope (D26); hr:view, payers | HrExpenseList; HrExpenseNumbers |
| GET /expenses/:id, /:id/receipts/:receiptId | D26 | HrExpenseClaimView; the file |
| POST /expenses; PUT, DELETE /expenses/:id; POST /:id/submit, /:id/withdraw `{version}` | the person | HrExpenseClaimView; delete 204 |
| POST /expenses/:id/lines/:lineId/receipts (multipart `file`); DELETE .../receipts/:receiptId | the person | HrExpenseClaimView |
| POST /expenses/:id/path, /:id/read-receipt | the person | HrChainTestResult, HrReceiptFill |
| POST /expenses/:id/return; GET, POST /expenses/batches; GET /expenses/batches/:id, /:id.csv; POST /:id/paid, /:id/cancel | payers | HrExpenseClaimView; `{ items: HrExpenseBatchRow[] }`, HrExpenseBatchView, CSV |

Approve and reject go through `/approval-requests/:id/decision`. Declare fixed paths before `/:id`.

Refusal codes. `HR_CASE_`: NOT_FOUND, INVALID, CHANGED, STATE, PERSON_INVALID. `HR_HELP_`: SETTINGS_CHANGED, SETTINGS_IN_USE. `HR_SUPPORT_`: FILE_INVALID, FILE_TOO_LARGE,
RATE_LIMITED. `HR_PRIVATE_`: NOT_FOUND, CHANGED, STATE, CLOSED_KIND, NO_READER, LOCKED, BUSY, PERSON_INVALID, SETTINGS_CHANGED. `HR_COMMITTEE_`: NOT_FOUND, SELF, TOO_SMALL,
EXISTS. `HR_EXPENSE_`: NOT_FOUND, INVALID, CHANGED, STATE, CHECKS, OWN_CLAIM, BATCHED, MIXED_CURRENCY, SETTINGS_CHANGED, SETTINGS_IN_USE. `HR_AI_NOT_FOR_THIS`, plus the earlier
HR_AI_OFF, HR_AI_FAILED, HR_REQUEST_BUSY, HR_APPROVAL_* and the key and storage codes. Texts are plain sentences that say what to do.

## Tasks
1. **API private reports** (Opus, first): migrations, committee, private cases, sign-in lock, rekey value "text", telemetry skip, worker, tests of D13 to D18 as an HR Admin, a
   Super Admin, the subject, a new member, a removed member and a locked account.
2. **API helpdesk and expenses** (Opus): cases, clock, worker, claims, batches, engine changes, budget, retention, exports, AI. One integration file: the races of D11 and D28,
   codes, let-in, naming a reader, migration run twice.
3. **Web** (Sonnet, beside 1 and 2): HR help (`/app/hr-help`, mock `S.help`), private report form and page (`/app/hr-help/private/:id`), HR cases (`/app/people/cases`), My
   expenses and claim form (`/app/expenses`, mock `S.exp`), Pay expenses (`/app/expenses/pay`), settings pages Helpdesk, Private reports and Expenses, chain words, My approvals,
   AI switches, project budget card, plan labels, unit tests.
4. **Opus security review** of 1 above all, then money and files; fixes; live check with mail blocked; help articles; full gates.

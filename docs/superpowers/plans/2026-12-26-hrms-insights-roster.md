# HRMS programme, phase 9: Insights and roster (dashboards, reports, scheduled mail, AI brief, weekly roster)

Date: 2026-12-26. Branch `V31-ats-hrms`. Design: `../specs/2026-12-25-ats-hrms-design.md` (sections 7.11 roster only, 7.12 HR dashboard row, 8 to 12). Mockup (approved):
`.superpowers/tracker/ats-hrms-mocks/src/screens1.js`, `S.dash`. Contracts: `packages/shared/src/hrms-insights.ts`, `packages/shared/src/hrms-roster.ts`. They are fixed; change
them only for a real defect, and say so. Builds on phases 1 to 7. Phase 8 (`2026-12-26-hrms-exits-pay.md`, `hrms-exits-pay.ts`) gives two
of the sources (D13); only those two reports wait for it.

**There is no approved mockup for the report library or the roster.** Only the HR dashboard was drawn. Both screens below are derived from `S.dash`, the page kit and the existing
tables. Show the owner a screenshot of each before release. Surveys, training and announcements are "later" and are not in this phase.

## What exists, what is missing, what would be a duplicate
| Area | Exists and is reused | Missing, built here | Would be a second one: do not build |
|---|---|---|---|
| Small groups | `hrPerfSpread` (ratings), `hrHideSmallCounts` (exits, phase 8) | Nothing | A third rule |
| Recruiter | `/app/hiring`, `GET /api/hr/hiring/dashboard` (`getHrHiringDashboard`): funnel, waiting candidates, today's interviews, late feedback, offers | "My jobs" card | A recruiter dashboard |
| Employee, manager | My work (`HrMyTasksCard`, `HrMyReviewCard`); My team (`HrTeamExitsCard`, `HrProbationReviewsCard`, `HrTeamReviewCard`); My approvals; `whoIsOff` | Policies, goals, requests, leave balance; away today, open positions, waiting approvals | A new personal home page |
| HR | Numbers inside single pages: positions, joining, cases, expenses, assets, review progress, rating spread | One HR dashboard over them | Second calculations of the same numbers |
| Reports | Project reports, custom dashboards | HR report library | A second report builder |
| Scheduled mail | `ReportSubscription` with unused `reportKey` and `filters`, its worker | HR rows, checked per person | A second table or worker |
| Log, CSV | `HR_ACCESS_LOG_ACTIONS`, access report, `utils/csv.ts` | One action `hr.report_downloaded` | A download log |
| Shifts | `AttendanceShift`, assignments, `attendance-shift.service.ts` (the one place that says which shift counts), Settings screen | A published week that this place reads first | A second shift, or a second rule for lateness |
| Cover | Leave cover warning (`leave-coverage.service.ts`), by group | People needed per shift and weekday | A change to the leave warning |

## Decisions: access and dashboards
- D1. **No new module, no entitlement.** Dashboard and reports come with People (core). Each card and report follows the module and the access rule of its own data. Module off: old data
  stays readable with a note; a card with nothing saved says OFF. The roster belongs to Attendance and its existing entitlement, with its own switch, off at first (D22).
- D2. **Permission keys or a relation, never role names.** ADMIN holds no HR key, so sees no dashboard and no report. "HR Admin and leaders" means `hr:config`: a leader gets the
  cards through a role that holds it. Not signed for it is 404, the same as an unknown report (`HR_REPORT_NOT_FOUND`).
- D3. **One HR dashboard**, `GET /dashboard`, for `hr:view`. The cards trend, attrition and rating spread need `hr:config`. A card is `null` when the caller may not see it, and the
  page then leaves it out without a word. Each card loads by itself: one that fails says FAILED with "Try again", the others show. A failure is logged by card and error code only.
- D4. **Every number is the number of an existing service.** Extend these with a period or a narrower select; never copy their query: `getHrPositionSummary`, `hrPeopleByDepartment`,
  `hrOpeningsByDepartment`, the joining numbers, `getHrHiringDashboard`, `hrInterviewOfferNumbers`, `getHrCaseNumbers`, `getHrExpenseNumbers`, the asset numbers, `perfProgress`,
  `getPerfSpread`. A test compares each card with the page behind it. Every number links to its list.
- D5. **Periods.** Calendar month, quarter and year of the app's own day (`hrChecklistToday`), through `hrReportPeriodOf`. Never the UTC day or the browser clock: the page prints
  the `day` and `period` the server sent. People = `HR_ORG_PERSON_WHERE`. Joined: `joinDate` in the period. Left: a COMPLETED exit with its last day in the period; without a
  row in `HrExit`, a deactivated person's `lastWorkingDate`: the same people as phase 8 D15. One person counts once. On a past day somebody counts when they had joined and had not left.
- D6. **Facts.** `attention` is a list of `HrInsightFact`: code, count, nearest due date, link. The card "Needs attention", the brief, reminders and AI all use this one list, from
  one function `loadHrInsightFacts(viewer)`. Each fact is asked for only when the viewer may open its list: CASES_LATE needs a desk (their cases only), the hiring ones `hr:view` or
  own jobs, ASSETS `hrAssetAccessOf`. **Private reports and anonymous feedback are in no count**: this folder never names an `HrPrivate*` table, and an anonymous round gives no
  peer number.
- D7. **Employee and manager cards** are small additions to My work and My team: `GET /me`, `GET /my-team` (team by `User.managerId`). Tasks, reviews, exits and who is away are
  already there: do not repeat them as lists. "Approvals waiting" is the total of My approvals: move the inbox queries of `MyApprovals.tsx` into one hook and use it in both places.
- D8. **Recruiter.** The hiring dashboard gets a "My jobs" card (`GET /my-jobs`, `workHrJobs`). Its existing route and shape do not change.

## Decisions: reports
- D9. **Thirteen reports, one shape.** `HR_REPORTS` in the contract is the catalogue: filters, breakdowns, sensitive, open to questions. One builder file per report returns
  `HrReportView`; the page, the CSV and AI all print that same object. A filter the report does not take is 422 `HR_REPORT_FILTER`, never ignored. At most 500 rows, then MORE_ROWS.
- D10. **Counts, not people.** A report holds no name of a person. The list stays on the page that owns it, with that page's rules, and a row links there. Jobs may be named.
- D11. **Who may open what:**

| Report | Who | Source |
|---|---|---|
| HEADCOUNT, JOINERS_LEAVERS | `hr:view` | `User`, `HrExit`, D5 |
| VACANCIES | `hr:view` | `getHrPositionSummary` |
| HIRING_FUNNEL, TIME_TO_FILL, SOURCES | `hr:view`: all. `hr:hiring`: own jobs (`contactHrJobs`), note OWN_JOBS | the hiring dashboard's queries, with a period |
| GOALS_REVIEWS | `hr:view` | `perfProgress`, by department |
| RATINGS | `hr:view` or `hr:config`, CLOSED cycles only | `getPerfSpread`, printed as it is |
| CASES | who has a desk, only their cases (`deskCasesWhere`), note OWN_CASES. `hr:view` alone does not | case numbers, without satisfaction |
| ASSETS | `hrAssetAccessOf`; the cost column only with `seeCost` | asset numbers |
| EXPENSES | as `getHrExpenseNumbers` allows | per currency, decimal strings, never added across currencies |
| ATTRITION, SETTLEMENTS | `hr:view` | D13 |

- D12. **Small groups, and what cannot be subtracted.** That somebody joined or left is no secret to `hr:view`: the exit list shows it. Why people left and how they were rated is
  what the rule protects. Two different ways of hiding the same data could be subtracted from each other, so **this phase has no rule of its own and hides nothing again**:
  - RATINGS prints the result of `getPerfSpread` (`hrPerfSpread`), closed cycles only, the same as the performance page.
  - ATTRITION prints phase 8's `HrExitNumbers` (`hrHideSmallCounts`): its groups, its "others", its total or no total.
  - Fixed periods only: a closed cycle, or the twelve months that end with a full half year. One breakdown at a time, no other filter, never two breakdowns together.
  - No other report shows a reason, a type of leaving or a rating. CASES leaves satisfaction out, because its 30, 90 and 365 days overlap.
  - Screen, CSV and dashboard get only this result. What was hidden never leaves the service that owns it.
- D13. **Attrition and settlement: phase 8 owns the numbers.** Source: the service behind `GET /exits/numbers` (phase 8 D15), called with `to` = `hrHalfYearMonths(half).to`. `sources.ts` is the
  only file here that knows it.
  - ATTRITION: rate (`attritionTenths`), leavers, resigned, early, average headcount as summary; departments or reasons as rows.
  - SETTLEMENTS: per month of `fnfDueOn`, how many were due, and how many were paid by then (`hrSettlementState`). Ask for a month breakdown inside phase 8's file, not here.
  - The fact SETTLEMENTS_DUE and `settlementsDueIn7Days`: `now.settlementDueIn7Days` plus `now.settlementOverdue`.
  - **While phase 8 is not built:** both reports say MISSING in one plain sentence, the attrition card is MISSING, `settlementsDueIn7Days` is null, the fact is left out. Nothing fails.
  - **To settle with phase 8:** its page lets the reader choose any last month. Two windows that differ by one month can be subtracted. It should offer only months 06 and 12 too.
- D14. **Download.** `GET /reports/:key/csv` and `/dashboard/csv`: the same columns and rows, `csvCell`, UTF-8 with BOM, attachment, `no-store`. The access row `hr.report_downloaded`
  (EXPORT; report key, filter names, number of rows; no values) is written before the first byte; if it cannot be written, 503 and no file. The HR export limiter, closed on failure.
  Opening a report on screen is not logged; opening a sensitive one is (`hr.report_opened`, VIEW), once per person, report and day.

## Decisions: scheduled mail
- D15. **The existing table and worker.** An HR row has `reportKey` `"hr:<KEY>"`, `dashboardId` null, `filters` `{ report, personIds }` and `recipients` `[]`. No schema change. Ids, not
  addresses: nobody outside the workspace, and a changed address is followed. `format` is "HTML".
- D16. **The mail holds a link and no figure.** Subject for every report: "Your HR report is ready". The text names the report only when it is not sensitive. So the email log, which
  ADMIN reads, shows neither a number nor a rating. The reader signs in and opens the report with their own access.
- D17. **Checked at every sending.** The owner must still be active and still open the report, else the row stops with OWNER_LOST_ACCESS. Each reader is checked the same way and silently left
  out; nobody left: NOBODY_LEFT, and it tries again next time. These rows do not need `reports:view` or planning: in `tickForOneOrg` load them before the planning return, and
  keep the old path as it is for rows with a dashboard. Claim the row by a conditional update of `lastSentAt` before sending, so two replicas send once.
- D18. **Side doors.** These readers of `ReportSubscription` must leave HR rows out (`dashboardId: { not: null }`): `GET /dashboards/subscriptions/all`, PATCH and DELETE
  `/dashboards/subscriptions/:id` (404), and the Ask AI tool `scheduled_reports`. One test names every file that reads the table.

## Decisions: AI
- D19. **Two switches**, off at first, SUGGEST only: `HR_BRIEFING`, `REPORT_QUESTIONS`. Own folder `services/hr-insights-ai/`; it receives finished facts or a finished `HrReportView` and
  touches no table. Widen `hr-documents-ai-boundary.test.ts` for exactly this folder. The general Ask AI gets no HR data, as today. Prompts are on the never-captured list. Only error codes
  are logged. Rate limited per person. Off: 403 `HR_AI_OFF`. Failed or refused by a check: 502 `HR_AI_FAILED`.
- D20. **The brief** gets fact codes, counts, due dates and fixed words. No name, no department, no category, nothing about health, private reports, pay, bank or ID. The model answers
  with fact codes and sentences; the server drops a point when its code was not given, or a number or date in it is not that fact's. No point left: 502. **Without AI** the card shows the
  first three facts as plain sentences (`hrInsightFactText`), so it is useful from the first day. Nothing is stored.
- D21. **Questions** are about the page the caller has open. The server loads it again for that caller and gives the model that one object: only `askable` reports, at most 100 rows. RATINGS,
  ATTRITION, CASES and EXPENSES are never sent, and a question about the dashboard leaves out its attrition and rating cards. The model returns row numbers; the server checks every number in the answer against those rows. Not there: `found: false` and "The
  figures on this page do not answer this." It never guesses who will leave, never ranks people and never suggests a decision about a person. The question is not stored.
  **Reminders:** `brief/reminders` drafts up to three texts. A person edits and sends one with `POST /reminders` (`hr:manage`). The server finds who has to act: recruiter, interviewer, task
  owner, reviewer. In app and by mail, "A reminder from HR", with a link to that person's own list. For MANAGER_REVIEWS_OPEN use the rule of `remindPerfStep` (its once a day counts here
  too). One reminder per fact and day for the whole workspace: 409 `HR_REMINDER_SENT`. The answer says how many people, not who.

## Decisions: roster
- D22. **Part of Attendance.** Settings > Attendance > Roster: `rosterEnabled` (off at first) and `rosterSwapsEnabled` (on at first), saved by the existing `saveAttendanceSettings`. Off: old
  rosters can be read, writes are 403 `ROSTER_OFF`, except withdrawing or refusing a swap. **Switching off changes no past day:** in the same transaction the published days from tomorrow on
  are removed and waiting swaps end, so attendance goes back to the usual shifts from tomorrow. The setting asks first and says how many days that is. Drafts stay.
- D23. **A team is everybody who reports to one manager** (`User.managerId`, active people, at most 100; more is 422 `ROSTER_TEAM_TOO_LARGE`). That manager plans it. `hr:manage` may plan any
  team, never their own days. Everybody else gets 404. People without a manager keep their usual shift. A manager's own days are planned by their manager.
- D24. **Draft and published are apart.** The draft is one JSON value in the week row, only for who plans. Publishing writes one `AttendanceRosterDay` per person and day, or removes it for
  USUAL. Nobody outside sees a draft or hears of it.
- D25. **Published days go into the one shift rule** (`attendance-shift.service.ts`), before a person's own assignment, their team's and the workspace day. So punching, lateness, absence, overtime,
  leave checks and the payroll export follow without a change of their own.
  - A SHIFT day returns the times saved at publishing, with `workingDays` = the shift's own plus that weekday. An OFF day returns the usual shift (or the workspace day) with that
    weekday taken out. Keep the other weekdays: some readers count `workingDays`.
  - Both functions, `shiftsForUsers` and `shiftsForUsersInRange`, get one extra bounded query on the unique key (person, day), whatever the switch says, because past
    rostered days keep counting. No rows: every answer is as before, byte for byte. Tests that mock `prisma` need the new table in their mock.
  - Holidays and approved leave still win over a rostered day, as they do over any shift.
- D26. **Only from tomorrow on.** Today and earlier are locked, by the workspace's day and by the person's own: 409 `ROSTER_DAY_LOCKED`. So a punch, a late mark or a locked payroll month can
  never change afterwards. Today's change goes through the existing correction. At most 12 weeks ahead.
- D27. **Shift changed or deleted.** The published times stay (a roster is a promise); the board warns SHIFT_CHANGED until it is published again. Deleting a shift that a day from tomorrow on, a
  draft or a need still uses is 409 `SHIFT_ON_ROSTER`; past days keep their own copy of name and times.
- D28. **Swaps.** One rule: two people of the same team exchange what the roster says on one or two published days. ASKED, the colleague agrees, the manager (or `hr:manage`, never one of the
  two) approves, and only then the days change. A person has one waiting swap per day. The days are compared with what they were when it was asked: anything changed is 409
  `ROSTER_SWAP_STALE` and ends it. Publishing a week ends waiting swaps on days it changes. The worker ends those whose first day is no longer after today. Both people get an answer.
- D29. **Warnings are rules, not AI**, from the pure `rosterWarnings` on both sides: too few people, on leave, holiday, under 11 hours of rest, no day off, new shift times. They never block. The
  planner sees "Away", "Half day away" or "Away, not approved yet", never which leave or why. Team mates see only published shifts and days off, no leave.
- D30. **Seen by an employee:** their own week and the published week of the team, under Attendance > Roster. "Usual" days show their usual times.

## Schema: migration `20270102100000_hrms_roster` (tenant, `-- @rerunnable`, additive, no foreign keys)
```prisma
// GlobalAttendanceSettings gets:
  rosterEnabled      Boolean @default(false)
  rosterSwapsEnabled Boolean @default(true)

/// One per team. Its row is the lock for everything the roster of that team writes.
model AttendanceRosterTeam {
  managerId    String   @id @db.VarChar(191)
  needsVersion Int      @default(0)
  needs        Json
  updatedById  String?  @db.VarChar(191)
  createdAt    DateTime @default(now())
  updatedAt    DateTime @updatedAt
}
model AttendanceRosterWeek {
  id            String    @id @default(cuid())
  managerId     String    @db.VarChar(191)
  weekStart     DateTime  @db.Date
  version       Int       @default(0)
  /// [{ personId, date, kind, shiftId }], changed days only. Null: no draft.
  draft         Json?
  publishedAt   DateTime?
  publishedById String?   @db.VarChar(191)
  createdAt     DateTime  @default(now())
  updatedAt     DateTime  @updatedAt
  @@unique([managerId, weekStart])
}
/// Published days only. kind: SHIFT | OFF. The times are a copy, so a changed or deleted shift changes no past day.
model AttendanceRosterDay {
  id             String   @id @default(cuid())
  userId         String   @db.VarChar(191)
  date           DateTime @db.Date
  managerId      String   @db.VarChar(191)
  kind           String   @db.VarChar(10)
  shiftId        String?  @db.VarChar(191)
  shiftName      String?  @db.VarChar(80)
  startMinute    Int?
  endMinute      Int?
  breakMinutes   Int?
  graceMinutes   Int?
  shiftWeekdays  Json?
  updatedAt      DateTime @updatedAt
  @@unique([userId, date])
  @@index([managerId, date])
  @@index([shiftId, date])
}
model AttendanceRosterSwap {
  id           String    @id @default(cuid())
  managerId    String    @db.VarChar(191)
  askerId      String    @db.VarChar(191)
  colleagueId  String    @db.VarChar(191)
  firstDate    DateTime  @db.Date
  date         DateTime  @db.Date
  otherDate    DateTime? @db.Date
  /// The four or two cells as they were when it was asked.
  days         Json
  status       String    @db.VarChar(12)
  version      Int       @default(0)
  note         String?   @db.VarChar(300)
  decisionNote String?   @db.VarChar(300)
  decidedById  String?   @db.VarChar(191)
  answeredAt   DateTime?
  decidedAt    DateTime?
  createdAt    DateTime  @default(now())
  updatedAt    DateTime  @updatedAt
  @@index([managerId, status])
  @@index([askerId, status])
  @@index([colleagueId, status])
  @@index([status, firstDate])
}
/// One reminder per fact and day. No text and no names.
model HrInsightReminder {
  id        String   @id @default(cuid())
  factCode  String   @db.VarChar(40)
  day       DateTime @db.Date
  people    Int
  sentById  String   @db.VarChar(191)
  createdAt DateTime @default(now())
  @@unique([factCode, day])
}
```
SQL, in the form of `20261231100000_hrms_support`: every statement below runs through `information_schema`, `PREPARE` and `EXECUTE`, and only when the column or table is missing.
```sql
ALTER TABLE `GlobalAttendanceSettings` ADD COLUMN `rosterEnabled` BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE `GlobalAttendanceSettings` ADD COLUMN `rosterSwapsEnabled` BOOLEAN NOT NULL DEFAULT true;
CREATE TABLE IF NOT EXISTS `AttendanceRosterTeam` (
  `managerId` VARCHAR(191) NOT NULL, `needsVersion` INTEGER NOT NULL DEFAULT 0, `needs` JSON NOT NULL, `updatedById` VARCHAR(191) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`managerId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS `AttendanceRosterWeek` (
  `id` VARCHAR(191) NOT NULL, `managerId` VARCHAR(191) NOT NULL, `weekStart` DATE NOT NULL, `version` INTEGER NOT NULL DEFAULT 0, `draft` JSON NULL,
  `publishedAt` DATETIME(3) NULL, `publishedById` VARCHAR(191) NULL, `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), `updatedAt` DATETIME(3) NOT NULL,
  UNIQUE INDEX `AttendanceRosterWeek_managerId_weekStart_key` (`managerId`, `weekStart`), PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS `AttendanceRosterDay` (
  `id` VARCHAR(191) NOT NULL, `userId` VARCHAR(191) NOT NULL, `date` DATE NOT NULL, `managerId` VARCHAR(191) NOT NULL, `kind` VARCHAR(10) NOT NULL,
  `shiftId` VARCHAR(191) NULL, `shiftName` VARCHAR(80) NULL, `startMinute` INTEGER NULL, `endMinute` INTEGER NULL, `breakMinutes` INTEGER NULL,
  `graceMinutes` INTEGER NULL, `shiftWeekdays` JSON NULL, `updatedAt` DATETIME(3) NOT NULL,
  UNIQUE INDEX `AttendanceRosterDay_userId_date_key` (`userId`, `date`), INDEX `AttendanceRosterDay_managerId_date_idx` (`managerId`, `date`),
  INDEX `AttendanceRosterDay_shiftId_date_idx` (`shiftId`, `date`), PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS `AttendanceRosterSwap` (
  `id` VARCHAR(191) NOT NULL, `managerId` VARCHAR(191) NOT NULL, `askerId` VARCHAR(191) NOT NULL, `colleagueId` VARCHAR(191) NOT NULL,
  `firstDate` DATE NOT NULL, `date` DATE NOT NULL, `otherDate` DATE NULL, `days` JSON NOT NULL, `status` VARCHAR(12) NOT NULL, `version` INTEGER NOT NULL DEFAULT 0,
  `note` VARCHAR(300) NULL, `decisionNote` VARCHAR(300) NULL, `decidedById` VARCHAR(191) NULL, `answeredAt` DATETIME(3) NULL, `decidedAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), `updatedAt` DATETIME(3) NOT NULL,
  INDEX `AttendanceRosterSwap_managerId_status_idx` (`managerId`, `status`), INDEX `AttendanceRosterSwap_askerId_status_idx` (`askerId`, `status`),
  INDEX `AttendanceRosterSwap_colleagueId_status_idx` (`colleagueId`, `status`), INDEX `AttendanceRosterSwap_status_firstDate_idx` (`status`, `firstDate`), PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS `HrInsightReminder` (
  `id` VARCHAR(191) NOT NULL, `factCode` VARCHAR(40) NOT NULL, `day` DATE NOT NULL, `people` INTEGER NOT NULL, `sentById` VARCHAR(191) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE INDEX `HrInsightReminder_factCode_day_key` (`factCode`, `day`), PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
```
It runs after phase 8's `20270101100000_hrms_exits_pay`, and needs nothing from it. No control migration, no permission key.

## Races, each with an integration test
Lock order for every roster write: the settings row (shared), the `AttendanceRosterTeam` row (insert-ignore, then `FOR UPDATE`), then the shift rows in id order, then week, swap and day rows. A swap never leaves its team,
so nobody needs two team rows. `hrOrgTransaction`; a deadlock is 409 `ROSTER_BUSY`. Team membership is read again inside the transaction.
1. Two people save the same week: `version` moves once, the second gets 409 `ROSTER_CHANGED`. The board keeps the unsaved cells and offers "Load the new version".
2. Publish against publish, and publish against a late draft save: one after the other; the loser gets 409.
3. Publish against approving a swap on the same day: the second one sees the other's result; the swap ends EXPIRED or the version is stale. Never half of a swap.
4. Colleague agrees while the asker withdraws; two managers decide at once: `version`, one winner, one notice.
5. Two swaps of one person on one day at once: checked under the team lock, 409 `ROSTER_SWAP_EXISTS`.
6. Delete a shift while it is published: both lock the shift row; delete is 409 or publish is 422 `ROSTER_SHIFT_UNKNOWN`.
7. A person moves to another manager between save and publish: no longer in the team, 409 `ROSTER_CHANGED`. A day the old manager published stays until the new one publishes over it;
   the unique key (person, day) decides, and the loser gets 409 `ROSTER_BUSY`.
8. A day becomes today while the page is open: publish checks the day inside the transaction.
9. Two replicas send the same scheduled mail; two people send the same reminder: conditional update, unique key; one mail.
10. Roster switched off against a publish: the publish reads the switch inside its transaction with a share lock on the settings row; no future day is left behind.
11. Access taken away between two mails, and during a download: checked in the same request that reads the data.

## Routes: insights (under `/api/hr/insights`, `no-store`, `hrRouteErrors`)
Mount in `hrms.controller.ts`. Declare fixed paths before `/reports/:key`. Bodies are the schemas of the same name. No name or question in a query string.
| Route | Who | Answer |
|---|---|---|
| GET `/dashboard?period=` | `hr:view` | `HrInsightDashboard` |
| GET `/dashboard/csv?period=` | `hr:view` | CSV: card, figure, value. Not the rating spread |
| GET `/me` | everybody with core on | `HrPersonalCards` |
| GET `/my-team` | who has reports by `managerId`, else 404 | `HrPersonalCards` |
| GET `/my-jobs` | `hr:hiring` | `HrMyJobs` |
| GET `/reports` | everybody; an empty list for who has none | `HrReportLibrary` |
| GET `/reports/:key/options` | D11 | `HrReportOptions` |
| GET `/reports/:key?...` (`hrReportFiltersSchema`) | D11 | `HrReportView` |
| GET `/reports/:key/csv?...` | D11 | CSV, D14 |
| GET `/deliveries` | own rows only | `{ items: HrDelivery[] }` |
| GET `/deliveries/people?report=&search=` | who may schedule that report | `{ items: HrOrgPerson[] }`, at most 20, only people who may open it |
| POST `/deliveries` (`hrDeliveryInputSchema`) | who may open the report | 201 `HrDelivery` |
| PUT `/deliveries/:id` (the same body) | owner | `HrDelivery` |
| POST `/deliveries/:id/active` (`hrDeliveryPauseSchema`) | owner | `HrDelivery` |
| DELETE `/deliveries/:id` | owner | 204 |
| POST `/brief` (`hrBriefInputSchema`) | `hr:view`, switch | `HrBrief` |
| POST `/brief/reminders` (`hrBriefInputSchema`) | `hr:manage`, switch | `HrReminderDrafts` |
| POST `/reminders` (`hrReminderInputSchema`) | `hr:manage`, no AI needed | `HrReminderResult` |
| POST `/ask` (`hrAskInputSchema`) | who may open that page, switch | `HrAskAnswer` |

Refusals: 404 `HR_REPORT_NOT_FOUND`, 404 `HR_DELIVERY_NOT_FOUND`, 422 `HR_REPORT_FILTER` (with the field), 422 `HR_DELIVERY_PERSON` (somebody may not open it; the same answer for an unknown id),
409 `HR_DELIVERY_LIMIT` (20 a person), 409 `HR_REMINDER_SENT`, 409 `HR_REMINDER_NOBODY`, 422 `HR_REMINDER_FACT`, 422 `HR_ASK_NOT_HERE`, 403 `HR_AI_OFF`, 502 `HR_AI_FAILED`, 503 `HR_LOG_BUSY`, 429.
A department, site, job or cycle the caller may not use as a filter is the same 422 as an unknown one.

## Routes: roster (under `/api/attendance/roster`, `no-store`)
Mount in `app.ts` BEFORE `app.use("/api/attendance", attendanceRouter)`, whose prefix is shorter.
| Route | Who | Answer |
|---|---|---|
| GET `/status` | everybody signed in | `RosterStatus` |
| GET `/my?week=` | everybody, own | `RosterMyWeek` |
| GET `/teams` | planners (D23); others an empty list | `RosterTeams` |
| GET `/board?managerId=&week=` | planner of that team | `RosterBoard` |
| PUT `/board` (`rosterDraftInputSchema`) | planner | `RosterBoard` |
| POST `/board/publish`, `/board/discard` (`rosterWeekActionSchema`) | planner | `RosterBoard` |
| PUT `/needs` (`rosterNeedsInputSchema`) | planner | `{ needs, needsVersion }` |
| GET `/swap-options?date=` | own published day | `RosterSwapOptions` |
| GET `/swaps?scope=` | `mine`: the two people. `decide`: planners | `RosterSwapList` |
| POST `/swaps` (`rosterSwapInputSchema`) | asker | 201 `RosterSwap` |
| POST `/swaps/:id/answer` (`rosterSwapAnswerSchema`) | colleague | `RosterSwap` |
| POST `/swaps/:id/decide` (`rosterSwapDecisionSchema`) | planner, never one of the two | `RosterSwap` |
| POST `/swaps/:id/withdraw` (`rosterSwapWithdrawSchema`) | asker, while ASKED or AGREED | `RosterSwap` |

Refusals: 404 `ROSTER_TEAM_NOT_FOUND`, 404 `ROSTER_SWAP_NOT_FOUND`, 403 `ROSTER_OFF`, 403 `ROSTER_SWAPS_OFF`, 409 `ROSTER_CHANGED`, `ROSTER_BUSY`, `ROSTER_DAY_LOCKED`, `ROSTER_SWAP_STALE`,
`ROSTER_SWAP_EXISTS`, `ROSTER_SWAP_DONE`, 422 `ROSTER_WEEK` (not a Monday, or more than 12 weeks ahead), `ROSTER_SHIFT_UNKNOWN`, `ROSTER_NOT_PUBLISHED`, `ROSTER_TEAM_TOO_LARGE`.
Existing `DELETE /api/attendance/admin/shifts/:id` gains 409 `SHIFT_ON_ROSTER`; nothing else in it changes. The attendance settings body takes the two new switches as optional keys, so an old page
still saves.

## Screens
- **HR dashboard**, `/app/people/dashboard`, first entry of People for `hr:view`. The existing directory keeps `/app/people`. Follows `S.dash` from top to bottom: title and line, tabs This month,
  Quarter, Year, "Export"; four tiles (`HrStatTile`); "Today in brief" with "Draft reminders" and "Write again"; Approved and filled positions beside Hiring funnel; Needs attention beside
  Performance cycle (`HrStepper`). Below, for `hr:config` only: headcount trend, attrition, rating spread. The Ask AI panel at the side (`ContextualAiPanel`), only while its switch is on.
  - Different from the mockup, on purpose: the cases line shows no category (a category can point to health or a person's trouble); real figures only, so a source that is missing says
    so; the brief never names IT or a department (D20).
  - Two columns on tablet, one on a phone; tiles in two columns from 360px.
- **Reports**, `/app/people/reports` and `/app/people/reports/:key`, second entry of People; for a recruiter under Hiring. Library: cards by group, one line each, no charts. One report: filters in
  the address, the period in words, summary tiles, chart, table, notes in plain text above the table, "Download CSV", "Send by mail". Filters come from `HR_REPORTS[key]`.
- **Scheduled**: a tab of Reports with own deliveries: what, when, to whom, last sent, pause, remove. The times follow the wording of the existing "Scheduled delivery" tab.
- **Charts.** `RankedBars` for bars and the trend as a line like `AttendanceTrendChart`. Values as text beside every bar, different dash and marker per line, `role="img"` with a one-sentence
  summary, and the table always reachable by the existing Chart and Table toggle. Colour never carries meaning alone. OTHERS is the last bar.
- **My work**: one card "For you" (policies, goals, requests, leave balance). **My team**: one card "Your team now" (approvals, away, goal sheets, reviews, probation, open positions). A line with
  0 is quiet text, not a warning. **Hiring dashboard**: card "My jobs".
- **Roster**, a tab of Attendance (`/app/attendance?tab=roster`), shown when `status.on` or `hasRoster`. Employee: the week as seven rows, "Ask to swap" in a sheet, own swaps, team week. Planner:
  team and week picker, a table of people by days; a cell opens a menu with the shifts, Day off and Usual; also "Copy last week" (fills the draft from the week before, in the page), "Fill
  the row". Per shift and day a line "2 of 3". Warnings as a list, each jumps to its cell. "Save draft", "Publish" with a summary of how many people and days change. A draft cell has a
  dashed edge and the word "Draft". On a phone: one day at a time with a list of people. Cells are buttons, arrow keys move, 44px.
- Everywhere: loading skeletons, `HrEmptyState`, `HrLoadError` with "Try again", no lost input after a refusal, focus returns to the button that opened a sheet, plain words.
- **Switched off:** "The roster is switched off" with a link to the setting only for who may change it.

## Notices and mail
| When | To | How |
|---|---|---|
| Week published | people whose days changed, once per publishing | in app and mail |
| Swap asked | colleague | in app and mail |
| Swap agreed | who plans that team (the manager; without an active one, nobody: it waits in `decide`) | in app and mail |
| Swap approved, refused, ended | both | in app and mail |
| Reminder from HR | who has to act | in app and mail |
| Scheduled report | readers who may open it | mail only |

Through `dispatchNotification`, with a switch per kind in the existing notification settings. Subjects name no person, shift or number. Links only to pages the reader may open.
The dev machine sends real mail: tests and the live check run with mail blocked.

## Audit, erase, retention, export
- Audit through `auditTx`: `attendance.roster_published` (team, week, number of days), `roster_discarded`, `roster_needs_updated`, `roster_swap_*` (ids, status), `hr.report_downloaded`,
  `hr.report_opened`, `hr.report_delivery_*` (report key, cadence, number of people), `hr.reminder_sent` (fact, number). No notes, names or figures. Saving a draft is not logged.
- Roster days are working-time records, like punches: kept as long as attendance records are, and never changed by the HR eraser. Swap notes are free text: the eraser blanks `note` and
  `decisionNote` where the person is asker or colleague. "Download my data" gets own roster days and own swaps; the other person only as "a colleague".
- `HrInsightReminder` holds no person's data except `sentById`: put it in `HR_INVENTORY_NON_SUBJECT_MODELS`. Deleting a person removes them from `personIds` at the next sending.

## Performance
Dashboard: at most 25 queries, whatever the size of the company; no query per row or card item. Reports: grouped in the database or over ids and days only, never whole `User` rows. Trend and
headcount: one read of `joinDate`, last day and department, folded in memory, for up to 20,000 people under one second. Board: at most 10 queries for 100 people. A test counts queries.
Existing index to check for `User.managerId`; add none without `EXPLAIN`.

## Tests
- Pure: periods at month and year ends, half years, `rosterWarnings` (night shift, both ends of the week), filter refusals.
- **Subtraction test:** for seeded data, take every view a caller can get of RATINGS and ATTRITION (every breakdown, period, CSV, dashboard, the performance and the exit numbers page at months 06 and 12) and check by brute
  force that no group under five follows from adding or subtracting them.
- Access: every report and card for ADMIN, a manager, an employee, a recruiter, HR, HR Admin, and a custom role with one key. Private reports: raise one, every number stays the same.
- Resolver: without roster rows, all existing attendance, payroll and leave tests unchanged; with it on, a rostered Saturday, an OFF Monday, a night shift over midnight, a holiday and leave;
  punch, lateness, absence, overtime, payroll export and the leave cover all give the same shift.
- Boundary tests: AI folder, private tables, readers of `ReportSubscription`, inventory, access log registry, every route in the no-store and no-telemetry-name lists it needs.
- AI with a fake model: an invented number, an unknown code, a text that gives orders inside a job title, an empty answer.
- Web: each state of a card, filters kept in the address, keyboard use of the board, a stale save, 360px.

## Wiring list (whoever builds the API does this first; the web builder waits only for step 1)
1. `packages/shared/src/index.ts`: export `./hrms-insights.js` and `./hrms-roster.js` (checked: no name clashes today, phase 8's contract included). `hrms-organisation.ts`: add `HR_BRIEFING` and
   `REPORT_QUESTIONS` to `hrAiFeatures` and `hrAiFeaturesInputSchema`, and to `HR_AI_FEATURES_NOT_READY` until each works. These two lists are exhaustive: the settings page needs both labels.
2. `schema.prisma`, migration, generated client. Settings body and `saveAttendanceSettings`.
3. Access log actions (`utils/hr-audit-visibility.ts`, `services/hr-access-report/access-actions.ts`), notification kinds, mail templates `hr.report_ready`, `hr.reminder`, `roster.notice`.
4. `ai-capability.registry.ts`: two entries, SUGGEST, `actsOnUntrustedInput` for questions.
5. Help articles (dashboard, reports, scheduled mail, roster for planners, roster and swaps for everybody), changelog and the list in `ship-feature` when the owner releases.

## Order of work
**API builder (Opus):** 1 wiring 1 and 2. 2 roster in the resolver with all old tests green, then routes, swaps, worker. 3 facts, dashboard, personal cards. 4 report builders and CSV:
headcount and vacancies first, sensitive ones last with the subtraction test. 5 deliveries and the three side doors. 6 AI and reminders.
**Web builder (Sonnet), at the same time against the contracts:** 1 dashboard page with fixtures typed by the contract. 2 one generic report page (it draws any `HrReportView`), library, scheduled tab.
3 roster: my week, board, swaps. 4 cards in My work, My team and Hiring; the shared approvals hook. 5 settings and help. Fixtures are deleted when the routes answer.
**Files are apart:** API `apps/api/src/services/hr-insights/`, `hr-insights-ai/`, `attendance-roster/`, `controllers/hr-insights.controller.ts`, `attendance-roster.controller.ts`; web
`pages/PeopleDashboard.tsx`, `pages/PeopleReports.tsx`, `components/people/insights/`, `components/attendance/roster/`, `lib/hr-insights-api.ts`, `lib/roster-api.ts`.
**Then:** one Opus review (access, small groups, resolver, locks, mail), one Sonnet review of the screens, live check with mail blocked, full gates once.

## Defaults told to the owner
1. Dashboard and reports come with People, no extra price tier. The roster comes with Attendance, off at first.
2. Leaders see the HR dashboard through a role with the HR keys; there is no "leader" kind of account.
3. Reports hold counts only. Lists with names stay on their own pages.
4. Attrition is shown for the twelve months to June or December, ratings only for closed cycles. Groups under five are never shown alone.
5. Scheduled mails hold a link, no figures, and go only to people of the workspace who may open the report.
6. Quarters and years are calendar ones.
7. A published roster decides lateness and pay days. It can be changed from tomorrow on, not today.
8. A roster week runs from Monday to Sunday; a team is the people who report to one manager.
9. Every swap needs the colleague and the manager.
10. Warnings do not block. The rest rule is 11 hours, fixed.
11. AI never sees cases, expenses, ratings or attrition, and its two helpers are off at first.
12. One HR reminder per topic and day.

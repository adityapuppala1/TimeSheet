# HRMS programme, phase 6: Performance

Date: 2026-12-25. Branch `V31-ats-hrms`. Design: `../specs/2026-12-25-ats-hrms-design.md` (sections 5, 6, 7.5, 7.12, 8 to 11). Mockup (approved): `.superpowers/tracker/ats-hrms-mocks/src/screens2.js`
(`S.goals`, `S.review`, `S.calib`). Contract: `packages/shared/src/hrms-performance.ts`, plus new fields in `hrms.ts` (module, switch), `hrms-organisation.ts` (three AI switches) and `index.ts` (two
entitlements). It is fixed; change it only for a real defect, and say so. Needs phase 1 only. An ENTRY is one person in one cycle; the word never appears on screen.

**Already added (2026-12-25):** `performanceEnabled`, `hrmsPerformanceEnabled` and `hrmsPerformanceAdvancedEnabled` by `20261227200000_hrms_modules_wiring` (tenant) and `20261227200000_hrms_modules_wiring_entitlements` (control). Do not add them again: this phase needs no control migration, and deletes the "performance" line of `HRMS_MODULES_NOT_READY` when it works.

## Decisions

- D1. **Module** `performance` (needs core), switch `performanceEnabled`, off at first. Entitlements `hrmsPerformanceEnabled` (Team, Enterprise) and `hrmsPerformanceAdvancedEnabled` (Enterprise: peer
  feedback, calibration, improvement plans), in every place an entitlement lives, with a control migration. Reads stay open and everything already open can be finished when the module is off or lost. Only
  these need it on (403 `HRMS_MODULE_OFF`): settings, creating, editing or opening a cycle, adding people, asking peers, starting a plan, AI, reminders. The advanced entitlement is asked only when a cycle
  opens or a plan starts (403 `HR_PERF_NOT_IN_PLAN`).
- D2. **Who.** No new permission key. Cycles: read `hr:view`, remind `hr:manage`, the rest `hr:config`. All other access is by relation: the person, the entry's reviewer, a peer who was asked, a plan's
  manager. Never a role name; ADMIN gets nothing; humans only. Unknown and not allowed are the same 404; allowed to read but not to act is 403.
- D3. **The reviewer is written on the entry**: on opening, the person's active manager, or whoever HR named. It does not follow a later manager change, because ADMIN can edit managers in Users and could
  open reviews that way. `hr:config` hands over (one, several, all flagged); until then the old reviewer keeps access, then loses it at once. The daily worker tells HR once per change. The draft review
  goes to the new reviewer. Nobody reviews themselves.
- D4. **One's own entry.** There an `hr:config` holder has only the person's view and rights (403 `HR_PERF_OWN`) and is left out of the grid, spread and ratings export they see until published. Opening,
  publishing and closing the whole cycle stay allowed. With a single HR Admin, their own rating stays the manager's.
- D5. **Settings**: one versioned row, defaults from the contract, so nothing has to be set up first. Opening copies scale and competencies, so later changes never touch a cycle. A person gets the
  competencies for everyone plus those of their grade: of the position they hold, else of the designation matching their text, else none.
- D6. **Cycle**: DRAFT, OPEN, CLOSED. One screen filled by `hrPerfCycleDefaults`; peer feedback and calibration are two switches under "More". Opening is one transaction: lock, freeze, one entry per
  person with reviewer, department and grade. `people` must equal the count now. People without a reviewer are left out and listed in the preview; inactive, agent and system accounts are never included.
  Cycles may overlap: reviewing one half and planning the next happen together. After opening only name and dates change; a draft can be deleted, an open cycle only closed.
- D7. **Dates never lock anyone out.** A step opens on its start day (server zone); the due date drives reminders and "overdue". Exception: anonymous peer feedback ends on its due date, which cannot move
  once it has passed.
- D8. **Goal sheet**: DRAFT, SUBMITTED, APPROVED, RETURNED. Saved whole, as JSON in one row. `hrPerfGoalProblems` must be empty to submit. The person may take back an undecided sheet. Approved goals are
  locked; a change is a proposal with a reason, one at a time, and the approved goals stay in force until the reviewer agrees. Goals keep their id and check-ins. No change after the self or manager review
  is submitted. The reviewer decides directly: the phase 1 chain kind GOAL_CHANGE stays unused and the web hides it. Both kinds of request join My approvals.
- D9. **Links** go to an ACTIVE company goal (while Goals is on) or a project the person belongs to, checked when newly set; plain id, and a deleted target shows "No longer available". Progress comes from
  `measureGoal` and fills in nothing. **Check-ins** are added, never edited, by the person or the reviewer, from approval until the manager review is submitted.
- D10. **Reviews.** Self review: from its start until the manager review is submitted. Manager review: from its start, once goals are approved (or `hr:config` left them out for this person, with a reason)
  and the self review is submitted or overdue. The server runs the contract's problem check and `hrPerfScore`, ignores any score sent, and stores score, `finalRating` and work facts. With goals left out
  and no competencies: 409 `HR_PERF_NOTHING_TO_RATE`.
- D11. **Score**: `hrPerfScore` for web and API. Whole-number arithmetic, two decimals, half goes up, rating from the score as shown; a part with nothing to rate gives its weight to the other. Nobody
  types an overall rating. Tests pin the mockup: 3.95, 3.67, 3.87.
- D12. **Work facts**: tickets assigned to the person and closed in the period, share on time (the ON_TIME_RATE rule, moved to one shared function), approved hours. Counts only; the person sees the same.
  Not an input of the score; a test pins it.
- D13. **Peer feedback.** The reviewer or `hr:config` asks up to 10 active people, not the person or reviewer; when anonymous, at least `minimum` (3 or more). Peers first read who will see it, and that
  the manager knows who was asked. They can decline. Anonymous: no view, export, error or notice gives an author; texts and counts show only after the due date and with `minimum` answers, without dates,
  in an order from a hash. People can be added, not taken off, so nobody can probe who answered. Nobody with `hr:config` is asked, and an author who can read the entry later is not shown the answers. An
  answer or a decline writes no audit row at all, request telemetry skips the route, the access log hides the request, and reminders go to
  everybody who was asked. With names, an audit row names the cycle, not the entry. The database holds the author, for their own draft
  and export.
- D14. **Calibration.** `hr:config` sees submitted reviews by reviewer, the guide beside the real share, and rule-based points to discuss. A change of the final rating needs a reason and writes a log row;
  score and texts never change. Finishing locks what is submitted; later reviews are calibrated and locked the same way. Reopening, with a reason, unlocks what is not published.
- D15. **Publishing** by hand, for everybody ready: submitted, locked if calibration is on, active. `ready` and `missing` as shown must still be true; the rest can follow later. Before that nothing
  reaches the person, also not through notices, exports or list states. A published result is final: `hr:config` takes it back with a reason (the person is told), corrects it, publishes again.
  **Acknowledging** means "I have read this", said on the button, with an optional comment, once.
- D16. **Leavers.** An inactive person gets no reminders, is not overdue or missing and is never published. An inactive reviewer flags the entry for a hand-over. HR can leave someone out, with a reason.
  Closing marks the rest "Not finished". Nothing is deleted.
- D17. **Improvement plans.** Drafted by the person's reviewer (open cycle, or published within 180 days) or `hr:config`; only `hr:config` starts one. The person sees it from then on and marks it read.
  Reason, targets and support are then fixed; dates can be extended with a reason. Closing needs an outcome, and no outcome triggers anything: no exit, pay or probation.
- D18. **Numbers and export.** Progress for `hr:view`; rating spread for `hr:config`, and for `hr:view` once closed (watching it grow would name people). `hrPerfSpread` hides groups under 5 and a total
  that would give them away. CSV `progress` (hr:view) and `ratings` (hr:config; no texts), formula characters neutralised, downloads audited.
- D19. **Reminders**: daily at 09:15, `runOncePerTick`: `daysBefore`, the due date, then weekly, three at most. A claim row (cycle, recipient, step, day) goes first, so two replicas send once. One notice
  per recipient and step, in-app and email, category `hr.performance`, with the cycle's name and a count only. HR can remind once a day per step; `HrPerfStepProgress.canRemind` says whether that would work now, by the same rule.
- D20. **AI**, all off, SUGGEST only, each with its switch, rate limit and registry entry. Nothing is stored until a person inserts and saves.
  - `hr_goal_wording` (GOAL_WORDING), the person: title, measure, category in, the same out. Code turns every number or date not in the request into a gap, "[how many]".
  - `hr_review_comment` (REVIEW_COMMENT), the reviewer: goals, check-ins, submitted self review texts and work facts as numbered sources, names removed. Code drops a sentence with no valid source, a
    number not in its sources, a word on a fixed list (rating, grade, promotion, pay), "5 out of 5", or the name of a level of the scale.
  - `hr_review_gaps` (REVIEW_GAPS), the reviewer: goals and own comments in, `hrPerfGaps` codes out, nothing else.
  - Never sent: ratings, scores, promotion, peer feedback, calibration, plans, leave, attendance, health, other people. All text is untrusted input; test orders hidden in it. Ask AI, search, MCP and the
    public API get no performance data.
- D21. **Cheap drafts.** Saving a draft is one conditional UPDATE (`id`, `version`, `status`) after two indexed reads, under a shared lock on the entry so that nothing lands on an erased one: no audit or notice; the answer is `HrPerfSaved`. 160 KB (the contract's longest review in UTF-8), 60 a minute per person.
  The browser waits `HR_PERF_AUTOSAVE_MS`, sends one at a time, and on 409 keeps the text and offers to reload.
- D22. **Storage, erasing, export.** Texts are plain columns in `TENANT_CLIENT_OMIT`, like probation reviews. Every column joins the inventory, export and anonymiser (`record`). Erased: goals, texts,
  reasons, ratings and scores about the person; ids, dates and statuses stay, and what they wrote about others stays with those people. Every later write is 409 `HR_PERSON_ERASED`. The self export gives what the person may see now plus feedback they
  wrote; the HR edition adds the rest, never the author of anonymous feedback.
- D23. **Audit** every action except draft saves and answers to anonymous feedback requests; rows about improvement plans need `hr:config`; and every submitted review, self or manager, `hr:config` or `hr:view` opens: ids, step, status, field names. Never a rating, score, reason or comment; a changed rating says
  which entry only.

## Who sees what

"Reviewer" is the entry's own. The person's column holds for anybody on their own entry. `hr:view` alone means without `hr:config`.

| Part | Person | Reviewer | hr:config | hr:view alone |
|---|---|---|---|---|
| Goal sheet | always | once sent; a returned one as last sent | as reviewer | as reviewer |
| Check-ins, goal changes | always | always | always | always |
| Self review | always | once submitted | once submitted | after publishing, if `hrReadsPublished` |
| Manager review: ratings, comments, strengths, improvements, development, score | after publishing | always (own draft) | once submitted | as above |
| Promotion suggestion | never | always | once submitted | never |
| Final rating | after publishing | once locked, or submitted if no calibration | once submitted | as above |
| Rating changes and reasons | only that it was changed | once locked | always | never |
| Peer feedback | after publishing, if shared | by D13 | by D13 | never |
| Peers who were asked | never | always | always | never |
| Work facts | always | always | always | never |
| Acknowledgement and comment | own | always | always | that it was read |
| HR's reasons (left out, returned review, taken back) | that it happened | always | always | never |

A part not allowed is null, never empty text. "After publishing" ends again when a result is taken back. A returned sheet is stored twice: the draft and what was last sent.

## Races, each with an integration test

Lock order: HrPerfCycle, HrPerfEntry rows by id, then the sheet, review, feedback and change rows. Phase 1 to 5 tables are only read. Any lost race is a 409.

1. **Two saves**: one conditional UPDATE matches, the other gets `HR_PERF_CHANGED`. Every submit, reopen, hand-over, leave-out, publish and close raises the versions below it, so a late draft save, also
   by a former reviewer, cannot land on something finished.
2. **Submit or decide against reopen, take back or hand-over; self against manager review**: cycle FOR SHARE, entry FOR UPDATE, then version and status are checked again.
3. **Publish against calibration**: publish and finish take the cycle FOR UPDATE and count again; a rating change takes it FOR SHARE, sends `from`, and is refused once locked.
4. **Open, close or publish twice; someone deactivated meanwhile**: status and people are read again under the cycle lock. UNIQUE (cycleId, userId) and (entryId, authorId).

## Routes (under /api/hr/performance, no-store; "own", "reviewer": of that entry)

| Route | Who | Answer |
|---|---|---|
| GET /access, /mine, /inbox | signed in | HrPerfAccess, HrPerfMine, `{ items: HrPerfInboxItem[], total }` |
| GET /team?cycleId=&filter=&page= ; GET /cycles/:id/entries?filter=&q=&page= | signed in (entries they review); hr:view | HrPerfEntryList |
| GET /link-options?q= ; GET /people?q= (2 letters, 10 at most, rate limited) | in an open cycle; a reviewer, hr:config | HrPerfLinkOptions; `{ items: HrOrgPerson[] }` |
| GET, PUT /settings | hr:config | HrPerfSettingsView |
| GET /cycles?status=&page= ; GET /cycles/:id | hr:view | HrPerfCycleList; HrPerfCycleView |
| GET /cycles/options ; POST /cycles/preview (HrPerfCycleInput) | hr:config | HrPerfCycleOptions; HrPerfCyclePreview |
| POST /cycles (HrPerfCycleInput); PUT /cycles/:id (hrPerfCycleSaveSchema, DRAFT) | hr:config | HrPerfCycleView |
| POST /cycles/:id/open, /close ; PUT /cycles/:id/dates ; DELETE /cycles/:id (DRAFT) | hr:config | HrPerfCycleView; 204 |
| POST /cycles/:id/people, /hand-over, /publish ; /remind | hr:config; hr:manage | HrPerfCycleView; `{ told: number }` |
| GET /cycles/:id/calibration ; POST .../calibration/finish, /reopen (hrPerfReasonSchema) | hr:config | HrPerfCalibrationView |
| GET /cycles/:id/spread ; GET /cycles/:id/export.csv?kind= | D18 | HrPerfSpread; the file |
| GET /entries/:id | own, reviewer, hr:view | HrPerfEntryView |
| PUT /entries/:id/goals ; PUT /self ; PUT /review | own; own; reviewer | HrPerfSaved |
| POST /entries/:id/goals/submit, /goals/withdraw, /goals/changes, /goals/changes/:changeId/withdraw, /self/submit, /acknowledge | own | HrPerfEntryView |
| POST /entries/:id/goals/decision, /goals/changes/:changeId/decision, /review/submit ; /check-ins | reviewer; own, reviewer | HrPerfEntryView |
| PUT /entries/:id/peers ; POST /entries/:id/reopen, /leave-out, /leave-goals-out, /withdraw-result | reviewer, hr:config; hr:config | HrPerfEntryView |
| POST /entries/:id/final-rating | hr:config | HrPerfCalibrationView |
| POST /entries/:id/ai/goal-wording ; /ai/comment, /ai/gaps | own; reviewer | HrPerfGoalWording; HrPerfCommentDraft, HrPerfGapList |
| GET /peer-requests/:id ; PUT ; POST /submit, /decline | the peer | HrPerfPeerRequestView; PUT: HrPerfSaved |
| GET /plans?status=&page= ; POST /plans | hr:config (all), its manager, a reviewer (D17) | HrImprovementPlanList; HrImprovementPlanView |
| GET /plans/:id | hr:config, its manager, the person once started | HrImprovementPlanView |
| PUT, DELETE /plans/:id (DRAFT), POST /notes ; POST /start, /extend, /close ; POST /read | hr:config, its manager; hr:config; the person | HrImprovementPlanView; DELETE: 204 |

Bodies are the schemas of the same name; an action without one takes `hrPerfVersionSchema` (DELETE: `?version=`), "/calibration/reopen" and "/publish" have their own. "version" (0 before the first save)
is that of what the action changes: sheet for goals, self, review, peer request, plan, cycle, else the entry's. Problems found on submit are 422 with `problems: HrPerfProblem[]`.

Refusal codes: 404 HR_PERF_CYCLE_NOT_FOUND, HR_PERF_ENTRY_NOT_FOUND, HR_PERF_REQUEST_NOT_FOUND, HR_PERF_PLAN_NOT_FOUND; 409 HR_PERF_CHANGED, HR_PERF_SETTINGS_CHANGED, HR_PERF_STATE, HR_PERF_NOT_STARTED
(the step has not begun), HR_PERF_GOALS_NOT_APPROVED, HR_PERF_SELF_WAITING, HR_PERF_NOTHING_TO_RATE, HR_PERF_CHANGE_WAITING, HR_PERF_NO_REVIEWER, HR_PERF_REMINDED; 422 HR_PERF_INVALID, HR_PERF_INCOMPLETE,
HR_PERF_PERSON_INVALID, HR_PERF_LINK_INVALID; 403 HR_PERF_OWN, HR_PERF_NOT_IN_PLAN, HRMS_MODULE_OFF, HR_AI_OFF; 429 HR_PERF_RATE_LIMITED; 502 HR_AI_FAILED; plus HR_REQUEST_BUSY and HR_PERSON_ERASED. Texts
are plain sentences that say what to do.

## Pages

My goals `/app/my-goals`; My reviews `/app/my-reviews` (results, feedback asked of me, my plan); Team reviews `/app/team/reviews`; one entry `/app/reviews/:entryId` (goals, self review, manager review
with the goals beside it); feedback `/app/feedback/:requestId`; Performance `/app/people/performance`, `/new`, `/:cycleId` (tabs Progress, Calibration, Results), `/plans`, `/plans/:planId` (open to its
people by the server's answer, no `hr:*` gate); HR settings sub-page `performance`. Menus follow HrPerfAccess. "Review" cards on My Work and My Team link here.

## Tasks

1. **API** (Opus): tenant and control migrations `20261230100000_hrms_performance*` (additive, rerunnable; each must sort after the last one applied), models HrPerfSettings, HrPerfCycle, HrPerfEntry, HrPerfSheet,
   HrPerfGoalChange, HrPerfCheckIn, HrPerfReview, HrPerfPeerRequest, HrPerfRatingChange, HrPerfReminder, HrImprovementPlan, HrImprovementPlanNote (plain ids, no FK to User); services, routes, worker,
   notices, AI, inventory, export, anonymiser; unit tests, one test per cell of "Who sees what", one integration file for the races.
2. **Web** (Sonnet): the pages above, My approvals source, settings, module and AI switches, platform console and pricing labels, unit tests.
3. **Opus review** (visibility, anonymity, concurrency, AI), fixes, live check with email blocked, help articles, full gates.

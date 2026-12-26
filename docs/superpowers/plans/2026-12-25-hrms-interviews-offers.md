# HRMS programme, phase 4: Interviews and offers

Date: 2026-12-25. Branch `V31-ats-hrms`. Design: `../specs/2026-12-25-ats-hrms-design.md` (sections 6, 7.3, 7.4 letters, 7.9, 7.12, 8 to 11). Mockup (approved):
`.superpowers/tracker/ats-hrms-mocks/`, sources `src/screens1.js` (`S.score`, `S.cand`) and `src/screens2.js` (`S.offer`). Contract: `packages/shared/src/hrms-interviews-offers.ts`, plus
new fields in `hrms-hiring.ts` (event kinds, dashboard), `hrms-positions.ts` (requisition budget, hiring access) and `hrms-organisation.ts` (three AI switches). It is fixed; change it only
for a real defect, and say so. Builds on phase 3 (`2026-12-25-hrms-hiring.md`): "work", "team", "read" and "contact" are its D3 (`hr-hiring/access.ts`).

**Already added (2026-12-25):** the shared wiring of phases 4 to 7 by `20261227200000_hrms_modules_wiring` (tenant) and `20261227200000_hrms_modules_wiring_entitlements` (control). This phase needs no settings or limit column from them; do not add any module column again.

## Decisions: general
- D1. **Module.** The existing `hiring` module; no new entitlement or limit. Reads stay open while it is off; writes need it (403 `HRMS_MODULE_OFF`). Possible while off: cancel an
  interview, record a no show, submit feedback that is due, withdraw an offer or its approval, reject an approval, decline, expire, and the candidate's answer: an offer that was sent is a
  promise, so its link keeps working. To stop it, withdraw it. All of it is optional: a job may have no rounds, and a hire by hand (phase 3 D6) still works without an offer.
- D2. **Tables** (no FKs, plain ids): `HrInterview`, `HrInterviewer`, `HrScorecard`, `HrOffer`, `HrOfferVersion`, `HrOfferEvent`, `HrInterviewOfferSettings` (one versioned row, defaults
  from the contract); columns `HrJob.interviewPlan` and `HrRequisition.budgetEnc`; code `OFR-0001`, scope OFFER of the locked counter. Migration `20261228100000_hrms_interviews_offers`,
  additive and rerunnable.
- D3. **Locks.** Order: HrJob, HrCandidate, HrApplication, HrInterview or HrOffer, HrApprovalRequest, HrPreJoiner, HrPosition, HrCodeCounter. Conversion takes HrPreJoiner, then HrPosition,
  never a hiring row. Access and state are checked again under the lock. Interviews and offers have a row version, `seen`: another one is 409 (`HR_INTERVIEW_CHANGED`, `HR_OFFER_CHANGED`).
  Mail and files happen after the commit.
- D4. **Audit** every write, and every read of pay, a letter, feedback or an interviewer's résumé: ids, codes, statuses, field names only.

## Decisions: interviews
- D5. **Plan.** Settings hold default rounds and, if wanted, rounds per pipeline. Opening a job copies them (`hrRoundsForJob`) unless its plan was saved before; a job opened earlier shows
  that copy until it is first saved or its first interview is arranged, which stores it. "work" may change a job's plan until it is closed. A round with an interview cannot be removed. An interview copies round name, guidance and skills
  when it is arranged, so later changes never touch a scorecard.
- D6. **Arranging** ("work"; application ACTIVE, job not CLOSED). One SCHEDULED interview per application and round (unique key). 1 to 6 active humans, no AI agents. Clock time plus IANA
  zone, stored as an instant and the zone; a skipped hour is 422. From 30 days ago (recording one that took place: nobody is mailed an invitation) to 180 days ahead. An interviewer or the
  candidate already in an interview then: 409 `HR_INTERVIEW_CLASH`, naming who but not what; `allowClash` goes on. Only a warning: two at once may both pass.
  - Change, cancel and no show: "work". Changing is possible until any feedback is submitted; after NO_SHOW it arranges it again. An interviewer who submitted cannot be removed. Arranging
    never moves the stage. HELD is derived from the end time.
- D7. **Invitations.** One email per person with an `.ics`: UID `interview-<id>@timesphere`, SEQUENCE raised by each change, METHOD REQUEST or CANCEL, times in UTC, the zone named in the
  text, only that person as attendee, no reply asked for. The candidate sees the interviewers' names, never their addresses; the interviewers' mail has job, round and a link to the app,
  never the candidate's name (phase 3 D12). Someone taken off gets a cancellation. `sendMail` gains `attachments`, kept with the queued body for a retry.
- D8. **Interviewers** need no HR key: access is by the `HrInterviewer` row. My interviews and the pack show name (through `hideHrContact`), headline, years, round, guidance, skills. Never
  contact, expected pay, answers, notes, other rounds or offers. The résumé: until their own feedback is in, while the interview is not cancelled and the application is ACTIVE. Taken off
  or deactivated: 404 at once.
- D9. **Scorecards.** One per interviewer and interview. Drafts and rough notes: only their writer. Submitting is possible from the start time on: every skill rated 1 to 5 with evidence,
  or marked "not covered"; at least one rated; a recommendation. Then it is locked and the rough notes are deleted. No total, average, sort, filter or comparison of ratings anywhere; a
  test pins this, as phase 3 D7.
- D10. **Who reads submitted feedback:** "read" of the job (its recruiter, its hiring manager, hr:view). An interviewer: the others' of the same interview, after their own. **One rule over
  all of it:** whoever still owes feedback on this application (interview not cancelled or missed) sees nobody else's, of any round, whatever their role. The answer is `null`, "hidden",
  and who has submitted is shown.
- D11. **Reopening.** `hr:config`, with a reason, while the application is ACTIVE; never one's own. The submitted version stays, readable and marked as being corrected, until the new one
  replaces it; then it is listed under `earlier`. D10 applies to the writer again.
- D12. **Reminders.** Due `feedbackDueHours` after the end. An hourly worker tells the interviewer (in-app and email) when it falls due and then daily, three times at most, and the
  recruiter once, in-app. A conditional update claims each reminder before it is sent. "Remind" by hand: once a day each.
  - Counts, lists and card badges of missing feedback are about ACTIVE applications and interviewers who are still active. Hiding (D10) is not: it asks only whether this person owes any.

## Decisions: offers
- D13. **Who prepares:** "work", or HR with `hr:view`, `hr:manage` and `hr:documents:sensitive`. The hiring manager recommends: a note on the timeline and a notice to the recruiter. Read
  without pay: "read" of the job, and whoever the approval asked or asks. Others get the 404.
- D14. **Who sees pay** (offer, letter, budget): the job's recruiter ("work"); `hr:view` with `hr:documents:sensitive` or `hr:sensitive:view`. Hiring managers do not; an approver does only
  when `approversSeePay` is on (off at first). Pay has its own routes, never a list, a notice, an error or a log. Approval notes on an offer are `null` for readers without pay, except
  their own. So are the decline note, the withdrawal note and, on the timeline, how a recorded answer came.
- D15. **Pay** is lines of whole yearly amounts in one currency; the app only adds them up. It is AES encrypted with the HR field key (`HrOfferVersion`, fields `pay` and `letter`;
  `HrRequisition`, field `budget`), left out by `TENANT_CLIENT_OMIT`, and part of key rotation. Without keys: 503 `HR_KEYS_MISSING`. Checks (basic share, budget range, notice period past
  the joining date) are rules, warn only, and need pay sight except the last.
- D16. **Budget range** on a requisition, optional. Seen by D14, by its requester, and by its approvers when `approversSeePay` is on. In a save, leaving it out keeps it and `null` clears
  it; someone who may not see an existing one gets `budgetHidden` and may not change it (403).
- D17. **States.** DRAFT, PENDING, APPROVED, SENT, then ACCEPTED, DECLINED, EXPIRED or WITHDRAWN. One live offer (the first four) per application (unique `openKey`). Submitting freezes a
  version: terms, pay, and the letter as filled. Rejected or withdrawn approval: back to DRAFT. **Revise** (APPROVED, SENT, DECLINED, EXPIRED) makes a DRAFT with the next version, which
  needs approval again; the old link stops at once.
- D18. **Terms.** Department and position are the job's. Designation is free text with suggestions, like a person's record. Joining date today to 365 days ahead; last day to accept today
  to 90 days ahead, not after the joining date; a site when the workspace has one enabled; the manager an active human. All checked at save, submission and sending. The PDF fonts are Latin
  only: other letters are 422 `HR_OFFER_LETTER_TEXT` naming the field, and money reads "INR 24,00,000". Fixed term is CONTRACT or INTERN with an end date.
- D19. **Letter.** Plain text from a template with the contract's placeholders; copied into the draft, where it may be edited. Filled in one pass, by `fillHrLetter`; a placeholder without
  a value refuses submission (422 `HR_OFFER_LETTER_INCOMPLETE`). The PDF is made with `pdf-kit` when asked for, from the frozen version. `letterDate` is the day of submission; `senderName`
  is who submitted.
- D20. **Approval** through the existing engine, kind OFFER (new subject handler, `IN_USE`): the requester is who submits; the department is the job's; `inBudget` is "the total is within
  the budget range", and without a range in the same currency the requisition's own answer. Titles are designation and code, never the candidate. With `offerApproval` off, submitting goes
  straight to APPROVED. Who prepared an offer may send it, not decide it. Nor may anybody who
  wrote any of its versions (events CREATED, EDITED, REVISED), by the chain, a reassignment or as the fallback.
- D21. **Sending.** Needs APPROVED, an ACTIVE application, a job OPEN or ON_HOLD, a last day not past, no open pre-joiner with this email (409 `HR_OFFER_JOINER_EXISTS`), and no other SENT
  offer or accepted one still joining for this person (409 `HR_OFFER_EXISTS`). **Last opening:** hired + SENT offers must stay within the openings, under the job's lock (409
  `HR_JOB_FULL`); a move into Hired by hand counts SENT offers of others too. So an answer never finds the job full. If the mail does not leave, the offer returns to APPROVED (if still the
  same token) and the answer is 502 `HR_CANDIDATE_EMAIL_FAILED`.
- D22. **Extend** (APPROVED, SENT, EXPIRED) sets a later last day without a new approval; EXPIRED goes back to SENT after all checks of D21. Extending or sending again mails a new link and
  the old one stops. The page and the email state the new date, which counts.
- D23. **Around it.** While an offer is PENDING, APPROVED or SENT: rejecting or withdrawing the application, moving it by hand into Hired and closing the job are 409
  `HR_APPLICATION_HAS_OFFER` (job: `HR_JOB_HAS_OFFER`); a DRAFT is withdrawn with the application. An upcoming interview: 409 `HR_APPLICATION_HAS_INTERVIEW` on reject, withdraw, hire and
  sending an offer, so that no cancellation is mailed unasked; and no interview is arranged while an offer is SENT (`HR_APPLICATION_HAS_OFFER`). Out of Hired after an accepted offer: only
  once the pre-joiner is withdrawn. A candidate with an open offer or an upcoming interview does not count as waiting on us.

## Decisions: the candidate's link and what follows
- D24. **Link.** `<workspace>/offer#<token>`: 256 random bits, base64url, only the SHA-256 stored, new for each sending. The part after # reaches no log; the page sends it in
  `X-Offer-Token`, and reading changes nothing except `openedAt`. Mail is `sensitive` and `skipBcc`. Rules of the careers page: host is the tenant, `no-store`, `noindex`, `Referrer-Policy:
  no-referrer`, own error handler with fixed texts, counters by salted address hash that refuse when they cannot be read: 60 requests a minute, 10 answers and 10 PDFs an hour. A
  wrong link or a mistyped name gives its place back. Wrong links are not counted: 256 bits cannot be guessed, and a count only shuts out others at the same address.
  - Malformed, unknown, replaced, revised, withdrawn, expired and erased: one identical 404 `HR_OFFER_LINK`. Job state and module do not matter.
  - The last day counts to its end in the workspace's day (`hrToday`), checked under the lock whether or not the worker has run.
  - After an answer the link shows the letter for 30 more days. Accepting needs the name in the letter (`hrSameLetterName`: case, spaces, apostrophe and dash shapes and combining
    marks do not count) and a tick; only an address hash is kept.
- D25. **Accepting**, once, in one transaction: offer ACCEPTED; application HIRED in the job's Hired stage; a pre-joiner created as ACCEPTED (name, email, phone when it fits, joining date,
  designation, department name when it fits 80 characters, manager if still active, site, type). Unique `HrOffer.preJoinerId`. An open pre-joiner with this email made by hand meanwhile is
  taken over and gets the offer's terms, never a second one. It is created even when Onboarding is off; the page then says to switch it on. No seat. "Record the answer" by the preparer
  does the same.
- D26. **After the commit:** notices to the recruiter, the preparer and `hr:manage` (code and title only), a confirmation to the candidate, and the letter is filed as a document of the
  pre-joiner under a new sensitive type ACCEPTED_OFFER; it moves to the employee at conversion. If filing fails (space, keys), the worker tries again, the longest untried first; accepting never fails for it. After a day `hr:manage` is told, once (event
  LETTER_NOT_FILED).
- D27. **Position.** Conversion, in its own transaction, makes the new person the holder of the offer's position if that is still OPEN and vacant. If not, it goes on without, audits it and
  tells the recruiter.
- D28. **Races, each with an integration test:** accept twice: one pre-joiner, both answers 200. Accept against decline: the first wins, the other is 409 `HR_OFFER_ANSWERED`. Accept
  against withdraw, revise, extend or expiry: the first to lock wins; a late accept is the 404, a late staff action 409. Two offers for one application or person: one wins. Two sends for
  the last opening, a send against a hire by hand, a send against closing the job: one wins. Two arrangements of one round; submit against cancel; reopen twice; reminder on two replicas.
- D29. **Worker** `hr-interviews-offers`, hourly, claimed once per tick, per workspace: expires offers (module on or off), reminders (on), filing (on or off).
- D30. **Erasing and export.** Erasing a candidate, by button or worker, ends a live offer (and its approval) and cancels upcoming interviews in the same transaction (interviewers are
  told, without a name), empties link, place, notes, ratings, evidence, texts, letter name, pay, letters, decline note and tokens, and deletes the new candidate emails from the mail log.
  Dates, states, reasons and versions stay. The worker does not erase while an offer is live, its pre-joiner is still open, or its letter is not filed; the last
  ends 30 days after HR was told. An erase by hand waits for none of these. The export holds interviews, submitted feedback without who wrote it, and offers. Pay, letters and the notes
  of D14 are in it only when its maker may see offer pay; if not, the file says so. While its maker owes feedback on that person it is 409 `HR_FEEDBACK_FIRST`. Erasing a pre-joiner or the later employee empties their offer too. Staff ids join subject inventory, export and
  anonymiser.
- D31. **AI**, all off, SUGGEST only, each its own switch, registry entry and rate limit; it never gets pay, a rating, a recommendation or contact details.
  - `hr_interview_questions` (INTERVIEW_QUESTIONS): job title, experience range and those of the round's skills without a résumé quote or a rating. For someone who owes feedback only their
    own ratings count, so nothing leaks. Nothing about the person is sent. Two questions a skill, not stored.
  - `hr_interview_notes` (INTERVIEW_NOTES): the interviewer's own notes, name and contact removed. A number that is not in the notes refuses the answer. It is shown beside the form and put
    in by hand; it can never set a rating or the recommendation.
  - `hr_offer_wording` (OFFER_WORDING): the letter with its placeholders, never filled. A text with an amount (a currency sign, or a number of four digits that is not a year) is refused,
    and so is an answer whose placeholders differ. The careers page's AI notice names the notes feature.

## Routes (under /api/hr/hiring, no-store, humans only)

| Route | Who | Answer |
|---|---|---|
| GET, PUT /interview-offer-settings | hr:config | HrInterviewOfferSettingsView |
| POST /letter-wording; GET /people?q= (2 characters, 10 at most) | hr:config, work on any job, or D13 | HrLetterWording; `{ items: HrOrgPerson[] }` |
| GET, PUT /jobs/:id/interview-plan | read; work | HrJobInterviewPlanView |
| GET, POST /applications/:id/interviews | read; work | HrApplicationInterviews; HrInterviewView |
| GET /interviews?state=&jobId=&page=; GET /interviews/mine | read; signed in | HrInterviewList, by time; HrMyInterviews |
| PUT /interviews/:id, POST /interviews/:id/cancel, /no-show, /remind | work | HrInterviewView |
| GET /interviews/:id/pack, /resume; PUT .../scorecard; POST .../scorecard/submit | its interviewers | HrInterviewPack; the file |
| POST /interviews/:id/scorecard/reopen | hr:config | HrApplicationInterviews |
| POST /interviews/:id/questions, /tidy-notes | its interviewers (questions: also work) | HrInterviewQuestions, HrTidyNotes |
| GET, POST /applications/:id/offers; GET .../offer-options | read; D13; D13 | HrApplicationOffers; HrOfferView; HrOfferOptions |
| POST /applications/:id/offer-advice | hiring manager | HrApplicationOffers |
| GET /offers?state=&jobId=&q=&page= | D13 | HrOfferList, newest first |
| GET, PUT /offers/:id | D13 read; prepare | HrOfferView |
| POST /offers/:id/submit, /withdraw-approval, /send, /resend, /revise, /extend, /withdraw, /record-answer | prepare | HrOfferView |
| GET /offers/:id/pay, /letter, /letter.pdf (`?version=`) | D14 | HrOfferPayView, HrOfferLetterView, the file |
| Public, /api/shared/offers: GET /, GET /letter.pdf, POST /accept, /decline | the token | HrPublicOffer; the file |

Web paths: `/app/hiring/interviews`, `/app/my-interviews`, `/app/my-interviews/:id`, `/app/hiring/offers`, `/app/hiring/offers/new?application=`, `/app/hiring/offers/:id`,
`/app/hiring/offers/:id/edit`, the settings sub-page "Interviews and offers", and the public `/offer`.

Refusal codes: HR_INTERVIEW_NOT_FOUND, _INVALID, _STATE, _CHANGED, _EXISTS (the round has one), _CLASH; HR_SCORECARD_INVALID, _LOCKED, _EARLY; HR_FEEDBACK_REMINDED; HR_OFFER_NOT_FOUND,
_INVALID, _STATE, _CHANGED, _EXISTS, _LETTER_INCOMPLETE, _LETTER_TEXT, _JOINER_EXISTS; HR_JOB_HAS_OFFER, HR_APPLICATION_HAS_OFFER, HR_APPLICATION_HAS_INTERVIEW; public: HR_OFFER_LINK
(404), HR_OFFER_ANSWERED (409), HR_OFFER_NAME (422), HR_OFFER_BUSY (503); plus phase 3's codes. NOT_FOUND is 404, INVALID, NAME, EARLY and LETTER_* 422, the rest 409. Texts are plain
sentences that say what to do.

## Tasks

1. **API interviews** (Opus): migration and models for the whole phase, settings, plan, interviews, `.ics` and mail attachments, scorecards, reminders, dashboard.
2. **API offers** (Opus, after 1's migration): pay store, budget, engine subject, letter and PDF, offers, public link, acceptance, position link, worker, erasing and export of the whole
   phase, the three AI capabilities; unit tests with 1, one integration file for D28 and the migration re-run.
3. **Web** (Sonnet, beside 1 and 2): the pages above, the interview and offer cards on the candidate page, plan editor on the job, budget on the requisition, dashboard tiles, menu, AI
   switches, the public page (phone first), unit tests.
4. **Opus security review** (pay sight, feedback hiding, public link, races, erasing), fixes, live check on the isolated stack with fake SMTP, help, full gates.

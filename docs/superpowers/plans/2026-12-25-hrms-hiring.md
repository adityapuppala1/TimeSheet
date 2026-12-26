# HRMS programme, phase 3: Hiring core

Date: 2026-12-25. Branch `V31-ats-hrms`. Design: `../specs/2026-12-25-ats-hrms-design.md` (sections 5, 6, 7.2, 7.12, 8 to 11).
Mockup (approved): `.superpowers/tracker/ats-hrms-mocks/`, sources `src/screens1.js` (`S.board`, `S.cand`) and `src/screens2.js`
(`S.careers`). Contract: `packages/shared/src/hrms-hiring.ts`, plus new fields in `hrms-positions.ts` (requisition recruiter and job,
hiring access), `hrms-organisation.ts` (three AI switches) and `index.ts` (role RECRUITER, key `hr:hiring`, limit `maxOpenJobs`).
It is fixed; change it only for a real defect, and say so. Builds on phase 2 (`2026-12-25-hrms-positions.md`).

## Decisions

- D1. **Module.** The existing `hiring` module. Reads stay open when it is switched off or lost in a downgrade; writes need it on
  (403 `HRMS_MODULE_OFF`). Rejecting, withdrawing, closing, erasing and exporting stay possible while off. Public and referral routes
  answer 404 while off. New plan limit `maxOpenJobs`: Starter 0, Team 5, Enterprise unlimited, in every place a limit lives, with a
  control migration. OPEN and ON_HOLD jobs count. Opening is checked under a lock; jobs already open after a downgrade stay open.
- D2. **Recruiter role.** `RECRUITER`, appended to the Prisma enums, with `hr:hiring` and the EMPLOYEE baseline. `hr:hiring` also goes to
  HR_ADMIN and SUPER_ADMIN, not to HR (HR views) or ADMIN. All by idempotent SQL in the migration AND the seed. Granting or removing
  RECRUITER follows the same authority rules as HR: ADMIN cannot grant it (an ADMIN could otherwise read candidates through it). It is
  not in `HR_ROLES`: it opens no employee records, no People admin pages.
- D3. **Who.**
  - See a job and its candidates: `hr:view` (all); the job's recruiter while their role holds `hr:hiring`; its hiring manager, by relation.
  - Work on it (edit, open, hold, close, add, email, edit details, files): `hr:hiring` and (its recruiter, or `hr:config`).
  - The hiring manager also reads the résumé, adds notes and moves between stages, but not into HIRED. They do not get contact
    fields, expected pay, export, or the talent pool. The page says that the résumé file itself may contain them.
  - Erase, export and merge a candidate, and hiring settings: `hr:config`.
  - Recruiters see APPROVED requisitions that name them or nobody as recruiter, and may open a job from those. Opening one with no
    recruiter takes it. Only `hr:config` may name someone else on a job, or hand over a job.
  - Anyone else gets the 404 of an unknown id. AI agent accounts can do none of this.
- D4. **Jobs.** One per approved requisition (unique). Code `JOB-0001`, scope JOB in the locked counters. DRAFT, OPEN, ON_HOLD, CLOSED;
  a closed job stays closed. Opening copies the pipeline's stages to the job, so later settings changes never touch it. Closing
  leaves active applications as they are and the page says how many still need an answer; nobody is rejected in bulk by a machine. A
  requisition with a job that is not closed cannot be cancelled (409 `HR_REQUISITION_HAS_JOB`). HIRED cannot exceed the openings.
  `closesOn` passed means no more applications (public, referral); the job itself stays open. "Interview plan" comes with phase 4.
- D5. **Candidates.** One row per person, matched on lower-case email. A match by phone alone is never merged: it is shown as a possible
  duplicate and `hr:config` may merge. The details sent with an application are stored on the application, and a public application
  NEVER changes an existing candidate's name, email or phone (someone could apply in another person's name); a difference is shown to
  the recruiter in the APPLIED event. One ACTIVE application per person and job (unique key). A repeat within `reapplyDays` is recorded as
  APPLIED_AGAIN on the earlier one, its new file is not kept, and the answer is the normal one. Candidates are not users: no seat.
- D6. **Moving.** Every move sends the stage seen; a changed one is 409 `HR_APPLICATION_CHANGED`. Any stage to any stage of the job's own
  list; into HIRED sets status HIRED (needs OPEN or ON_HOLD, a free opening, recruiter or `hr:config`), out of it back to ACTIVE.
  Reject needs a reason in use; the reason and the note are never sent. Reopen returns to the stage it had. In phase 3 HIRED
  creates no joiner: offers do that in phase 4, and the page links to the existing joiner form.
- D7. **Order.** Board, table and waiting list are ordered by time only. There is no score, rank, match figure or "x of y found" anywhere, and
  no filter or sort on answers or evidence. A test pins this.
- D8. **Public careers page.** `GET /api/shared/careers`, `GET /careers/jobs/:slug`, `POST /careers/jobs/:slug/resume` (reads into the form),
  `POST /careers/jobs/:slug/applications` (multipart: `data` JSON, `resume` file). Mounted after `resolveTenant`; the host is the tenant.
  - Page off, module off, unknown slug, draft, on hold, closed or INTERNAL: one identical 404.
  - The slug is the title plus 128 random bits, so a LINK job cannot be guessed.
  - Limits: per IP at the mount, per job and hour, and per workspace and day; résumé reading has much smaller ones, because it costs
    money. One bounded number of files in work at a time, shared with nothing that HR staff use. Size is enforced while reading.
  - File: PDF or Word by content, 5 MB, macros refused, virus scan before anything is stored, encrypted at rest. If the scanner is
    required and down, refuse. Text extraction is bounded (pages, characters, time, unpacked size).
  - The answer never tells whether someone applied before, in text, status or (as far as practical) time.
  - IP kept only as a salted hash, erased with the application. No name, email or file name in logs or audits.
  - Everything a stranger typed is plain text everywhere. `Cache-Control: no-store`; LINK jobs `noindex`.
- D9. **Files.** Own table `HrCandidateFile`, same encryption, key ring and store as HR documents (AAD by its own id). It must join whatever
  walks HR files: key rotation, storage migration, orphan sweep, storage quota. Downloads are attachments with `nosniff`, go through
  the access check of D3, and are audited. One current résumé per application; a new one replaces and shreds the old.
- D10. **Referrals.** Any active human may refer to an OPEN job that is PUBLIC or INTERNAL, not themselves. They see a coarse state only,
  and only of their own referrals. The referred person gets the notice by email. Rate limited per person.
- D11. **AI**, all off, SUGGEST only, each with its own switch, rate limit and registry entry; needs the AI master switch and budget.
  - `hr_resume_fill` (RESUME_FILL): résumé text to form fields, for the person to check. Public route: a low daily ceiling per workspace.
  - `hr_resume_evidence` (RESUME_EVIDENCE): only when a person asks. The text sent has numbered lines and no name, email, phone, link,
    photo, birth date, age, gender, marital status, religion, nationality, address or college; those are removed by code first. The
    model answers per skill with a quote; the server keeps a quote only if it is in the text, and works out page and line itself.
    Text in a résumé that gives orders has no effect: the answer is limited to quotes and a fixed shape. Test this.
  - `hr_candidate_update` (CANDIDATE_UPDATE): a short status email from first name, job title, stage name and days waiting. Never a reason,
    a note or a promise of a result. The recruiter edits and sends it.
  - Expected pay, answers and notes never reach AI. "Waiting on us" is a rule, not AI. The careers page states what AI does.
- D12. **Emails.** Templates "application received", "you were referred" (with the notice), "not selected", and the recruiter's own message.
  Existing notice and template pattern, best effort after commit, never to an address on the wrong tenant. Staff notices carry the job code and
  title, not the candidate's name. A new application is an in-app notice to the recruiter, no email.
- D13. **Keeping and erasing.** A daily, idempotent worker erases a candidate when every application's job has been closed for
  `candidateRetentionDays` (or `talentPoolDays` with consent). Erasing shreds files, empties every personal field and all free text and
  evidence, and keeps job, stage, source, reason and dates for the numbers. Same routine for the `hr:config` erase button. Export gives the
  person's data as JSON. Staff ids in the new tables join the subject inventory, the export and the anonymiser.
- D14. **Expected pay** is encrypted with the HR field encryption already used for profiles.
- D15. **Audit** every write and every résumé opened: ids, codes, statuses and field names only.
- D16. **Settings** are one versioned row; ids in use cannot disappear, only be archived. The three defaults (pipeline, reasons, notice) come
  from the contract when the row does not exist yet.

## Routes (under /api/hr/hiring, no-store)

| Route | Who | Answer |
|---|---|---|
| GET /dashboard | hr:view, hr:hiring (their jobs) | HrHiringDashboard |
| GET, PUT /settings | hr:config | HrHiringSettingsView |
| GET /jobs?status=&q=&page= | D3 | HrJobList |
| GET /jobs/options | hr:hiring, hr:view | HrJobOptions |
| GET /jobs/:id | D3 | HrJobView |
| POST /jobs, PUT /jobs/:id, POST /jobs/:id/open, /hold, /resume, /close | work | HrJobView |
| GET /jobs/:id/board?q=&source= | D3 | HrBoardView |
| GET /applications?state=&jobId=&stageId=&source=&q=&page= | D3 | HrApplicationList |
| GET /applications/:id | D3 | HrApplicationView |
| POST /applications (multipart) | work | HrApplicationView |
| POST /applications/read-resume (multipart, jobId) | work | HrResumeFill |
| POST /applications/import | work | HrCandidateImportResult |
| POST /applications/:id/move, /notes | work, hiring manager | HrApplicationView |
| POST /applications/:id/reject, /withdraw, /reopen, /email, /update-draft; PUT /applications/:id/details | work | HrApplicationView or HrCandidateUpdateDraft |
| PUT /applications/:id/resume (multipart), GET /applications/:id/resume | work; read: D3 | HrApplicationView; the file |
| POST /applications/:id/evidence | work, hiring manager | HrApplicationView |
| POST /candidates/:id/merge, /erase; GET /candidates/:id/export | hr:config | 204, 204, JSON |
| GET /referrals, POST /referrals (multipart) | active human | HrReferralsView |

Refusal codes: HR_JOB_NOT_FOUND, HR_JOB_INVALID, HR_JOB_STATE, HR_JOB_LIMIT, HR_JOB_EXISTS, HR_JOB_FULL, HR_REQUISITION_HAS_JOB,
HR_APPLICATION_NOT_FOUND, HR_APPLICATION_CHANGED, HR_APPLICATION_STATE, HR_APPLICATION_EXISTS, HR_CANDIDATE_NOT_FOUND,
HR_CANDIDATE_INVALID, HR_RESUME_INVALID, HR_RESUME_TOO_LARGE, HR_RESUME_UNREADABLE, HR_HIRING_SETTINGS_CHANGED, HR_HIRING_SETTINGS_IN_USE,
HR_CAREERS_NOT_FOUND, HR_CAREERS_BUSY, HR_CAREERS_NOTICE_CHANGED, HR_REFERRAL_SELF, plus phase 2's HR_AI_OFF, HR_AI_FAILED,
HR_HIRING_RATE_LIMITED, HR_REQUEST_BUSY and the HR key and storage codes. Texts are plain sentences that say what to do.

## Tasks

1. **API core** (Opus): both migrations (`20261227100000_hrms_hiring`, control `20261227100000_hrms_hiring_entitlements`), models, role, key,
   limit, settings, jobs, applications, files, import, referrals, dashboard, erase, worker, unit tests, one integration file (open-limit, one
   job per requisition, one active application, move and hire races, erase, migration re-run).
2. **API public and AI** (Opus, after 1's services exist): careers routes, the three AI capabilities, redaction, adversarial tests.
3. **Web** (Sonnet): Hiring dashboard, Jobs, job form, job page (board and table), candidate page, Candidates and talent pool, Referrals,
   careers pages, settings sub-page, role and limit labels, requisition recruiter, unit tests.
4. **Opus security review** of the public surface, access and files; fixes; live check; help articles; full gates.

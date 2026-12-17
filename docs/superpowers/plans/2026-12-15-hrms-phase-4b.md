# HRMS Phase 4b (pre-joiners, createUser extraction, conversion) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build spec G5, onboarding: a **pre-joiner** record that takes no seat and has no login, and that becomes a User on joining. This phase adds:
- People > Onboarding: HR records a person who has been offered a job, marks the offer accepted (seeing the seat headroom then), and withdraws one who does not join;
- pre-joiner documents: HR files and checks documents on a pre-joiner's record before they have an account;
- a joining checklist that starts on a pre-joiner (spec 3.6: "a button on the pre-joiner") and follows their planned join date and manager;
- the `createUser` extraction (spec C6) out of `user.controller.ts`, with `POST /api/users` moved onto it unchanged;
- **"Convert to employee"**: one transaction that creates the EMPLOYEE account through `createUser`, moves the documents and the open checklist run to it, starts the joining checklist when there is none, and sets the join date. The person gets a set-password email at their work address.

**Architecture:**
- One new tenant table, `HrPreJoiner`, plus `HrChecklistRun.preJoinerId` and two indexes, in migration `20261215120000_hrms_pre_joiners`.
- The checklist engine (4a) learns a second **subject**: a run belongs to a user (`subjectUserId`) or to a pre-joiner (`preJoinerId`), never both. The kind registry, the open key, the start, the views, the sync, the digest and the task rules all ask one helper, `hrChecklistSubjectOf(run)`, instead of reading `subjectUserId` directly.
- An HR document belongs to a user (`userId`) or to a pre-joiner (`preJoinerId`); 3a already made both columns nullable and keyed the file's AAD by the document id, so conversion re-owns rows without re-encryption.
- User creation becomes `services/user-create.service.ts`: `prepareUserCreate` (every check, no write), `insertUserTx` (the writes, inside a caller's transaction), `finishUserCreate` (after the commit, never throws) and `createUser` (the three, for `POST /users`). Conversion composes the first three inside its own transaction.
- Services live in `apps/api/src/services/hr-pre-joiners/`, routes in `controllers/hr-pre-joiners.controller.ts`.
- On the web: People > Onboarding (list, create and edit), the pre-joiner page (details, status actions, documents, checklist, convert), and the 4a checklist pages linking pre-joiner subjects correctly.

**Tech Stack:** Express + TypeScript + Prisma/MySQL (tenant DB, MariaDB 10.4), zod 4 (in `@timesheet/shared`), Vitest + supertest and the real-MySQL integration tier, React + React Query + Tailwind/shadcn.

**Spec:** `docs/superpowers/specs/2026-12-14-hrms-design.md`. Read these parts:
- 3.5 (documents: `userId` or `preJoinerId`), 3.6 (onboarding, in full), 3.3 (`preJoinerId?` on the run), 3.11 ("People" nav: Onboarding);
- all of section 6: C6 (the `createUser` extraction, "HR enters the work email and the employee code. Seat headroom is shown at ACCEPTED"), the revised build order line "4b Pre-joiners + createUser extraction + conversion", S5 (verifier differs from uploader), S6, S7, S8, C10;
- section 7: the 3a line (medical documents), the phase 6 line (retention, anonymiser, "Download my data"), the phase 8 line, and the "Every phase" line.

Section 6 overrides 3-4 where they differ. Research notes: `docs/superpowers/specs/2026-12-14-hrms-research.md` lines 65-68 ("creating a User early means a paid seat and a login before joining") and line 101 (HR creates and edits pre-joiner records).

This phase builds on the committed 1a-4a plans (`docs/superpowers/plans/2026-12-1[45]-hrms-phase-*.md`; the latest commit is 5da40386). Do not re-plan them. Their decisions still hold unless a decision below says otherwise. Executors read the spec, this plan, the 4a plan (its Decisions and Outcome sections), `AGENTS.md` and `.claude/skills/ship-feature/SKILL.md`.

## Decisions this plan makes (the spec left them open)

- **Decision D1. The pre-joiner record.**
  - Fields (spec 3.6): `name` (2-120), `personalEmail` (optional, at most 254, an email), `phone` (optional, `^\+?[0-9 ()-]{6,20}$`), `plannedJoinDate` (required), `designation` (at most 120), `department` (at most 80), `managerId`, `siteId`, `employmentType` (`FULL_TIME | PART_TIME | CONTRACT | INTERN`, the `User` enum). Limits match the `User` columns the values are copied into on conversion.
  - `plannedJoinDate` must be from 30 days before today to 365 days after it, on create and on edit (422 `HR_PRE_JOINER_PLANNED_DATE_RANGE` "Choose a join date from 30 days ago to a year ahead."). The window is checked on the server's today (D16), never in the shared schema.
  - `managerId` must name an active human (`HR_CHECKLIST_ACTIVE_HUMAN_WHERE`): 422 `HR_PRE_JOINER_MANAGER_INVALID` "Choose an active person as the manager." `siteId` must name an `AttendanceSite`: 422 `HR_PRE_JOINER_SITE_INVALID` "Choose a site from the list." Neither has a foreign key (1b D6), so conversion checks both again.
  - It is NOT a User: it takes no seat (`countActiveSeats` never reads it), has no login, and never appears in the People directory, the user pickers or Ask AI.
  - Duplicates: a create or edit whose personal email matches another OFFERED or ACCEPTED pre-joiner's (case-insensitive, the collation does it) is 409 `HR_PRE_JOINER_DUPLICATE` "Someone with this personal email is already in Onboarding." This is a plain lookup, not a unique key: two simultaneous creates can both pass, and HR withdraws one. A duplicate record is harmless, and a unique key would need a second copy of the email (D2).
- **Decision D2. A pre-joiner's personal data (section 7).** A pre-joiner is a person who is not (yet) a user. Their name, personal email, phone and planned join date are personal data of a non-user.
  - **Not encrypted.** None is "sensitive" in the spec 3.4 sense (legalName, PAN, Aadhaar, UAN, bank, DOB). They are the same class as `EmployeeProfile.personalEmail` and `User.phoneNumber`, which are plain. No `HR_DATA_KEYS` use, no `*Enc` column, no `hr:rekey` change.
  - **Omitted by default.** `personalEmail` and `phone` go into `TENANT_CLIENT_OMIT` (`config/prisma.ts`), so only a select that names them reads them. Only the pre-joiner detail view and conversion name them.
  - **Who sees them.** `hr:view` holders, on the pre-joiner detail view only. Lists, the checklist views, My tasks (a manager or IT assignee sees the name only, 4a D15), audit rows, logs, notices, emails and errors never carry them.
  - **Collected minimally.** No date of birth, no identity numbers and no profile fields before joining. `EmployeeProfile` is keyed by `userId`, so the profile is filled after conversion; the documents a joiner brings are filed as pre-joiner documents (D12).
  - **No mail to a personal address.** The product never emails a pre-joiner. The first mail is the set-password email to the work address at conversion (D7). A pre-joiner portal is a spec "later" item.
  - **Moved, then cleared, at conversion.** The personal email is copied into the new user's `EmployeeProfile.personalEmail`. Then the pre-joiner's `personalEmail` and `phone` are set to null. The phone is not copied anywhere: `User.phoneNumber` is visible to colleagues, and a personal number must not land there by default. HR may type a work phone in the convert dialog.
  - **Retention for people who never join.** A WITHDRAWN pre-joiner is kept for `HR_PRE_JOINER_RETENTION_DAYS = 180` days after `withdrawnAt`. The view carries `retainUntil`, and the page shows "Kept until <date>. Confirm this period with your counsel." Nothing is erased in 4b: no record reaches day 180 before phase 6 ships. Task 10 writes the phase 6 duty into spec section 7: phase 6's retention review lists WITHDRAWN pre-joiners past `retainUntil`, and OFFERED or ACCEPTED ones whose planned join date is more than 180 days past; it anonymises them (`name` to "Former candidate", personal email and phone nulled) and purges their documents. The phase 6 anonymiser also anonymises the JOINED pre-joiner row linked to a user past retention, and "Download my data" includes it.
- **Decision D3. The status machine.** `OFFERED → ACCEPTED → JOINED`; `OFFERED | ACCEPTED → WITHDRAWN`.
  - Create starts at OFFERED.
  - **Accept** (OFFERED → ACCEPTED) sets `acceptedAt` and returns the view with the seat headroom (D5).
  - **Withdraw** (`{ reason }`, a fixed enum: `DECLINED_OFFER | OFFER_WITHDRAWN | NO_SHOW | OTHER`) sets `withdrawnAt` and `withdrawReason`. In the same transaction it cancels the open joining checklist (D10). There is no free-text reason: an enum carries no personal detail (D2). WITHDRAWN is terminal; HR makes a new record if the person comes back.
  - **JOINED** happens only through conversion (D9).
  - Edit is allowed while OFFERED or ACCEPTED.
  - Repeating a transition that already happened (accept an ACCEPTED one, withdraw a WITHDRAWN one with the same reason) is a success that returns the current view and writes no audit row (4a D7). Any other transition from the current status is 409 `HR_PRE_JOINER_CHANGED` "This joiner changed. Reload and try again." Every write on a JOINED or WITHDRAWN pre-joiner other than that repeat is 409 `HR_PRE_JOINER_CLOSED` "This joiner has already joined or withdrawn."
- **Decision D4. Who may do what (permission keys, never role names).**
  - `hr:view`: list, read (personal email and phone included, D2), the seat headroom, and the pre-joiner's documents (3a visibility rules) and checklist.
  - `hr:manage` AND `hr:view`, with the onboarding module on: create, edit, accept, withdraw, start the checklist, convert. Uploading a pre-joiner document also needs the documents module on. Without the keys: 403 `HR_PRE_JOINER_FORBIDDEN` "You can't change joiners."
  - Reads work with the module off (4a D12). Writes refused by a switched-off module are 403 `HRMS_MODULE_OFF` (`assertHrmsModuleEnabled`).
  - An unknown id, or one the caller may not see, is 404 `HR_PRE_JOINER_NOT_FOUND` "Joiner not found."
  - **Conversion needs no `users:manage`** (spec C6: HR converts). It can create only an EMPLOYEE account (`allowedRoles: ["EMPLOYEE"]`), so it grants no HR data rights.
- **Decision D5. Seat headroom at ACCEPTED (C6).**
  - `HrSeatHeadroomView { limit, used, free, acceptedWaiting }` comes from `seatHeadroom()` (`seats.service.ts`) plus the count of ACCEPTED pre-joiners. `free = max(0, limit - used)`.
  - It is shown on the pre-joiner view while ACCEPTED, and on People > Onboarding as a banner when `acceptedWaiting > 0`. The banner reads "<n> accepted joiners are waiting, and <m> seats are free." When `acceptedWaiting > free` it adds "Some of them can't be converted until seats are freed."
  - It is **advisory, never a reservation**: a pre-joiner takes no seat (spec G5). The seat is checked only by conversion's `prepareUserCreate` (402 `HR_PRE_JOINER_NO_SEAT` "There's no free seat. Free one, or ask your platform administrator for more."). Like every creation path (`seats.service.ts` "NOT A LOCK"), two conversions of the last seat at once can both pass; the nightly quantity sweep bills what is really active.
- **Decision D6. The `createUser` extraction (C6).** New `apps/api/src/services/user-create.service.ts`, in four parts:
  - `prepareUserCreate(actor, input, options)` runs every check `POST /users` runs today, in the same order, with no write. The checks:
    - `allowedRoles` (403 `USER_ROLE_NOT_ALLOWED` "This account can only be created as an Employee.");
    - `assertMayGrant`;
    - the password policy;
    - `assertSeatAvailable` (402);
    - the email clash (409, the two existing messages);
    - the role row;
    - `assertValidManager`;
    - `checkedProfileFields` (department, employee ID, phone);
    - the C6 additions: `joinDate` (YYYY-MM-DD), `siteId` (an existing site), `employmentType`.

    It hashes the password: the typed one, or a generated temporary one, or (for `credential: "set-password-link"`) a random unseen one, as `join-request.service.ts` does.
  - `insertUserTx(tx, prepared, actorId)` writes the User row (with `notificationPreference`), the held roles (the `replaceHeldRoles` rule) and `auditTx user.created`, inside the caller's transaction. A P2002 maps to the existing employee-code and email 409s.
  - `finishUserCreate(prepared, user, actorId)` runs after the commit and **never throws**: `syncSeatsAfterChange`, `rememberWorkspaceMembership`, then the credential mail (D7) and its audit (`user.welcome_sent` / `user.welcome_failed`, as today).
  - `createUser(actor, input, options)` runs the three around one transaction, for `POST /users`.
  - The existing refusals keep their status and their exact message text, and gain stable codes: `USER_EMAIL_TAKEN`, `USER_EMAIL_DELETED`, `USER_EMPLOYEE_CODE_TAKEN`, `USER_SEAT_LIMIT`. Conversion maps these codes to its own fixed texts (D8); it never relays a message that quotes input.
  - `POST /users` keeps its body schema, its route-only checks (`roles` is super-admin-only and must include `role`) and its response shape (`generatedPassword`, `welcomeEmail`).
  - **One behaviour change, on purpose:** the user row, its held roles and the `user.created` audit now commit together. Before, a failure between them left an account with no held roles.
  - The CSV import, SCIM, join requests, agent identities and `auth.service.ts` keep their own creation code (out of scope: each has its own batch, linking or provisioning rules). The service header names them.
- **Decision D7. The converted person's credential.**
  - HR never sees or sets a password. `credential: "set-password-link"` stores a random unseen hash with `mustChangePassword false`.
  - Then `finishUserCreate` mails the work address with the new transactional template `user.invite`. Its vars are `name`, `workspaceName`, `actionUrl`, `actionLabel` and `appUrl`. Its fallback copy is fixed: subject "Your <workspace> account is ready", body "Your account is ready. <actionLabel> to get started.", with one button. The template is `sensitive: true` (the link stays out of the super-admin BCC).
    - When the workspace allows password sign-in, `actionUrl` is `issueSetPasswordLink(userId, 72h)` and the label is "Choose your password".
    - When it is SSO-only (the join-request rule, moved to `services/password-sign-in.ts#passwordSignInRefused` and imported back by `join-request.service.ts`), it is `<tenant>/login` with "Sign in with your company account". No link is issued.
  - `POST /users` keeps `credential: "temporary-password"` and the `welcome` template, unchanged.
  - The conversion answer says whether the mail went out (`inviteEmail.sent`). When it did not, the web tells HR to point the person at "Forgot password".
- **Decision D8. Conversion inputs.** `POST /pre-joiners/:id/convert { workEmail, employeeCode, joinDate, workPhone?, templateId? }`.
  - `workEmail`: an email of at most 191 characters (the `User.email` index). If it belongs to any account, deleted ones included: 409 `HR_PRE_JOINER_EMAIL_TAKEN` "This work email already belongs to an account."
  - `employeeCode` is **required**: 1-64 characters by the CSV rule (`cleanProfileFields`). The spec says HR enters it, and phase 7's payroll export keys on it. A taken one is 409 `HR_PRE_JOINER_CODE_TAKEN` "This employee ID is already used by someone else."
  - `joinDate` must be within 30 days either side of today: 422 `HR_PRE_JOINER_JOIN_DATE_RANGE` "Choose a join date within 30 days of today." It need not equal the planned date. Converting months early would give a login and a seat before employment (research line 68); converting long after would flood the checklist with overdue tasks (4a D6).
  - The pre-joiner must be ACCEPTED: 409 `HR_PRE_JOINER_NOT_ACCEPTED` "Mark the offer as accepted first."
  - The manager and site saved on the pre-joiner are checked again. An inactive manager is 422 `HR_PRE_JOINER_MANAGER_INVALID`. A deleted site is 422 `HR_PRE_JOINER_SITE_INVALID`. HR edits the pre-joiner and converts again.
  - The account copies `name`, `designation`, `department`, `managerId`, `siteId` and `employmentType` from the pre-joiner, with role EMPLOYEE only, status ACTIVE, `phoneNumber = workPhone ?? null`, and `joinDate`. `probationEndDate` stays null, so probation runs from `joinDate` (spec 3.6).
  - `templateId` is allowed only when the pre-joiner has no open joining checklist: otherwise 422 `HR_PRE_JOINER_HAS_CHECKLIST` "This joiner already has a joining checklist." It must name a live, startable, non-archived ONBOARDING template (the 4a 404 or 409 otherwise).
  - When `templateId` is absent and there is no open run, conversion **starts one automatically** (spec 3.6). It uses the seeded `STANDARD_JOINING` template when it is not archived; otherwise the first non-archived ONBOARDING template by name; otherwise none. The answer says which (`checklistStarted`).
  - The seat (402 `HR_PRE_JOINER_NO_SEAT`), an unexpected `prepareUserCreate` refusal (passed through), and contention (409 `HR_REQUEST_BUSY`) complete the list.
- **Decision D9. The conversion transaction (exactly once; nothing after the commit can fail it).**
  1. Before the transaction: the gates (D4), the parse, an early read with the D8 checks, the template choice, and `prepareUserCreate` (with its code mapping). No write.
  2. In one READ COMMITTED transaction (`HR_TX_OPTIONS`), in the D13 lock order:
     1. the pre-joiner row `FOR UPDATE`, re-read; not ACCEPTED is 409 `HR_PRE_JOINER_CHANGED`;
     2. the open run, if any, `FOR UPDATE`; else, when a template was chosen, `startHrChecklistRunTx` with the pre-joiner as subject and `anchorDate = joinDate`;
     3. `insertUserTx`;
     4. `EmployeeProfile` created with `personalEmail` when the pre-joiner had one;
     5. `moveHrPreJoinerDocumentsTx`: `userId = U`, `preJoinerId = null`, for every row of the pre-joiner, deleted ones included (they are still the person's record);
     6. `moveHrChecklistRunToUserTx`: the run becomes the user's (D10);
     7. the pre-joiner set to JOINED, with `joinedAt`, `userId`, `convertedById`, `plannedJoinDate = joinDate`, and `personalEmail` and `phone` null (D2);
     8. `auditTx hr.pre_joiner_converted { preJoinerId, userId, runId, checklistStarted, documents }` (ids and counts only);
     9. the result view, built inside the transaction.
  3. Contention (1205/1213, P2028/P2034) is 409 `HR_REQUEST_BUSY`. A P2002 maps to its own code only for its own unique index (the 4a rule: `meta.target`, or the MariaDB adapter's `meta.driverAdapterError.cause.constraint.index`):
     - `User_email_key` → `HR_PRE_JOINER_EMAIL_TAKEN`;
     - `User_employeeCode_key` → `HR_PRE_JOINER_CODE_TAKEN`;
     - `HrChecklistRun_openKey_key` → `HR_CHECKLIST_RUN_EXISTS`;
     - anything else → 409 `HR_REQUEST_BUSY`.
  4. After the commit, awaited but never throwing: `finishUserCreate` (seats, membership, the invite mail). Then `runInBackground(noticeHrChecklistAssigned(...))` to the new assignees (the user for the EMPLOYEE tasks; everyone on a run started now).
  5. A double click, or two HR people at once: one JOINED and one user; the loser gets 409 `HR_PRE_JOINER_CHANGED` (or `HR_REQUEST_BUSY`).
- **Decision D10. The checklist engine's second subject.**
  - `HrChecklistRun.preJoinerId` (nullable). Every run has exactly one of `subjectUserId` and `preJoinerId`. `hrChecklistSubjectOf(run)` returns `{ kind: "user", id } | { kind: "preJoiner", id }` and throws on neither or both, so a half-converted row fails loudly.
  - Open key: `"<kind>:prejoiner:<preJoinerId>"`, in `hrChecklistPreJoinerOpenKey` (`checklist-keys.ts`, the sha256 rule past 191). It never collides with the user form. One open joining checklist per pre-joiner: 409 `HR_CHECKLIST_RUN_EXISTS`.
  - **Start from the pre-joiner** (spec 3.6: "a button on the pre-joiner"). It is `POST /checklists { templateId, preJoinerId }`: `hrChecklistStartSchema` takes exactly one of `subjectUserId` and `preJoinerId`.
    - The pre-joiner must be OFFERED or ACCEPTED: 409 `HR_PRE_JOINER_CLOSED`.
    - The anchor is `plannedJoinDate`, with the 4a 30-day window (422 `HR_CHECKLIST_ANCHOR_PAST`).
    - There is no own-run rule: the subject is not a user.
  - **Assignees on a pre-joiner run** (4a D4 with no subject user): `resolveHrChecklistAssignee` takes `subject.id: string | null`.
    - EMPLOYEE tasks resolve to null, so they sit in the HR queue (People > Checklists > Unassigned). That is how spec 3.6's "done by HR on their behalf in v1" works.
    - MANAGER tasks go to the pre-joiner's manager when that is an active human.
    - Named owners go to the template's owner as in 4a.
    - An EMPLOYEE task of a pre-joiner run cannot be given to anyone (any `assigneeId`, null included, is the 4a 422 `HR_CHECKLIST_ASSIGNEE_EMPLOYEE_TASK`). HR completes or skips it with `hr:manage`.
  - **"Active" subject:** a pre-joiner who is OFFERED or ACCEPTED. A WITHDRAWN one's tasks leave My tasks, the queue and the digest, like a deactivated user's (`remindWhenSubjectInactive` false).
  - **Document state (4a D9)** on a pre-joiner run is read from the pre-joiner's documents (`preJoinerId`, on file).
  - **The run's subject in views:** `HrChecklistSubjectRef = HrPersonRef & { active: boolean; preJoiner: boolean }`. For a pre-joiner the id is the pre-joiner id, `avatarUrl` is null and `preJoiner` is true. The web links it to `/app/people/onboarding/<id>`, not to `/app/people/<id>`.
  - **Withdraw** cancels the open run in its own transaction: CANCELLED, `cancelledAt`, `cancelledById`, `cancelReason` null, `openKey` null. It audits `hr.checklist_cancelled { runId }` (4a's row, never a reason).
  - **Move at conversion** (`moveHrChecklistRunToUserTx(tx, runId, preJoinerId, userId, joinDate, actorId)`; as built it takes the run lock itself and also re-owns a DONE run, see the Task 4 implementation notes):
    1. `subjectUserId = U`, `preJoinerId = null`, `openKey = hrChecklistOpenKey(kind, U)`;
    2. `anchorDate = joinDate`, re-dating TODO and BLOCKED tasks (`redatedHrChecklistTasks`) and resetting their `lastRemindedOn`;
    3. TODO and BLOCKED EMPLOYEE tasks with `assigneeId = null` get `assigneeId = U`, `assigneeSource AUTO`; done ones stay as HR did them;
    4. audit `hr.checklist_moved { runId }` (new; entity `HrChecklistRun`).

    It returns the new assignee ids.
- **Decision D11. The pre-joiner sync (4a D8 for the second subject).**
  - `syncHrPreJoinerChecklist(preJoinerId)` re-dates and re-resolves every OPEN run of that pre-joiner. Per run, in its own transaction: the pre-joiner row `LOCK IN SHARE MODE` FIRST, then the run `FOR UPDATE` (the D13 order, the reverse of 4a's user sync), then the 4a rules against `plannedJoinDate` and the pre-joiner's `managerId`. It writes 4a's system audit rows.
  - The hook `syncHrPreJoinerChecklistSafely(preJoinerId)` runs after an edit that sent `plannedJoinDate` or `managerId` has committed. It never throws and logs `[hr-checklist-sync] <id>: <code>`.
  - The digest's `reconcileHrChecklistRuns` covers pre-joiner runs too, in the same pre-joiner-first order.
- **Decision D12. Pre-joiner documents (the 3a carry-overs).**
  - **The null-owner guard (carry-over).** `HrDocAccessDoc.userId` becomes `string | null`. Via "self", a null owner is hidden. `isSubject` is false when it is null (no `sameUserId(x, null)` anywhere). Every 3a rule (D7 visibility, MEDICAL hidden without `hr:documents:sensitive`, restricted locked, S5 verifier differs from uploader) applies to pre-joiner documents unchanged, via "hr" only.
  - **The index (carry-over).** `@@index([preJoinerId])` on `HrDocument`, through 4b's own migration (3a D12).
  - `document.service.ts` generalises its owner: `type HrDocumentOwner = { kind: "user"; id: string } | { kind: "preJoiner"; id: string }`, read from the row (`hrDocumentOwnerOf`). Upload, list, verify, reject, delete and download handle both. The changes:
    - an action's lock (3a `lockActionTarget`) takes the type row (S), then the pre-joiner row `FOR UPDATE`, then the actor's User row `FOR UPDATE` (`lockProfileSubject(tx, actorId)`), then re-reads. An owner that changed meanwhile (a conversion moved it) is 3a's 409 `HR_REQUEST_BUSY`;
    - the audit metadata carries `{ preJoinerId, documentId }` instead of `{ subjectUserId, documentId }`.
  - Routes: `GET` and `POST /pre-joiners/:id/documents` (list; multipart upload through `hrUploadChain`). Verify, reject, delete and download use the existing `/documents/:documentId/...` routes.
  - Uploads need the pre-joiner OFFERED or ACCEPTED (409 `HR_PRE_JOINER_CLOSED`, checked again under the lock). Verify and reject need the same. Delete and download are allowed in any status (a soft delete reduces exposure; D11 of 3a).
  - **No purge request** for a pre-joiner document. `DOCUMENT_PURGE` needs a user subject (`HrChangeRequest.subjectUserId` is NOT NULL). `can.requestPurge` is false, and `hrDocumentPurgeTarget` answers 409 `HR_DOCUMENT_NOT_JOINED` "This person hasn't joined. Delete the document instead; the retention rule removes it later." Phase 6's retention purge covers them (D2).
  - Not in the 3a verification queue (it stays `userId: { not: null }`). The pre-joiner page has Verify and Reject, and the Onboarding list shows `documentsToCheck`.
  - No expiry reminders (the 3b sweep reads user-owned rows only). A document moved at conversion joins the sweep from then on.
  - No decision notice (`noticeHrDocumentDecided` only runs for a user owner): the pre-joiner has no login.
  - The quota counts pre-joiner bytes like any other (`hrDocumentUsageBytes` sums every row).
  - `HrDocumentView` gains `preJoinerId: string | null`, and `userId` becomes `string | null`.
- **Decision D13. Lock order** (the 1b-4a rules stand: User rows ascending `FOR UPDATE` → request → settings → profile/document; a type row before User rows; template → run → task → User). The new rule is that **the pre-joiner row comes first**:
  - **[HrDocumentType S — document actions only, first in their transaction] → pre-joiner (X; S for the start and the sync) → template S → run X → task X → User rows (FOR UPDATE only for the document action's actor; every other 4b User lock is S, explicit or through a foreign key) → document rows → profile row. Conversion never locks or share-reads a HrDocumentType row, and the document actions never lock a template, run or task row.**
    - Edit, accept, withdraw and convert take the pre-joiner `FOR UPDATE` first.
    - A start for a pre-joiner, and the pre-joiner sync, take it `LOCK IN SHARE MODE` first. `startHrChecklistRunTx` with a pre-joiner subject requires the caller to hold it already, and then takes the template S as in 4a.
  - A pre-joiner document action takes the type S, then the pre-joiner `FOR UPDATE`. That is the 3a "type before owner" rule, and conversion never locks a type row, so the two cannot cycle.
  - Conversion's User insert takes foreign-key share locks on the manager, role and site rows. The user PATCH, which holds User rows `FOR UPDATE`, never locks a pre-joiner, template or run (its syncs run after its commit, 4a D8), so the two cannot cycle.
  - No path locks a pre-joiner row after a run row. **No 4b path takes an existing User row `FOR UPDATE`, except the pre-joiner document action's actor row** (the 3a rule).
  - Every write is READ COMMITTED (`HR_TX_OPTIONS`). Contention is 409 `HR_REQUEST_BUSY` via `isHrLockContention`, never a 500.
- **Decision D14. No maker-checker on create or convert.**
  - The research table (line 101) gives pre-joiner records to HR alone, and the spec lists no change-request kind for them.
  - A converted account is EMPLOYEE-only, with no HR data rights.
  - Every step is audited (`hr.pre_joiner_*` plus `user.created`, which ADMIN's audit log shows).
  - The financial control on a "ghost employee" is phase 7: the payroll export lists NEW joiners, and lock/reopen is maker-checker.

  Task 10 records the ghost-employee residual on spec section 7's phase 8 line for `PRIVACY_AND_COMPLIANCE.md`.
- **Decision D15. Audit, AI and analytics boundary.**
  - Audit actions: `hr.pre_joiner_created`, `hr.pre_joiner_updated { preJoinerId, fields }` (field names only), `hr.pre_joiner_accepted`, `hr.pre_joiner_withdrawn { preJoinerId, reason }` (the enum code), `hr.pre_joiner_converted` (D9), and `hr.checklist_moved` (D10). All are on entity `HrPreJoiner` (or `HrChecklistRun`), with ids only, never a name, an email, a phone or a date. `/api/audit` hides them from callers without `hr:view` (S4, by the `hr.` prefix).
  - `askAiAuditExclusion()` gains `{ action: { startsWith: "hr.pre_joiner_" } }`, `hr.checklist_moved` (already covered by `hr.checklist_`), and the entity `HrPreJoiner`.
  - `hr-documents-ai-boundary.test.ts` gains `MENTIONS_HR_PRE_JOINERS = /hr-pre-joiners|HrPreJoiner|hrPreJoiner/` and the delegate pattern `/\.(hrPreJoiner)\s*\.\s*[a-zA-Z]+\s*\(/`, in both layers. It also pins that `user-create.service.ts` is not imported by any Ask AI module.
  - No new notification category: conversion's only mail is the `user.invite` transactional email (D7), and the checklist notices are 4a's.
- **Decision D16. "Today" and server-computed state.**
  - "Today" is the server zone's day (`todayKeyFor(now, null, serverTimezone)`, 4a `hrChecklistToday`).
  - Every pre-joiner view carries `joinState` (`upcoming | today | past`, judged on `plannedJoinDate`), `daysToJoin` (negative when past) and `retainUntil`.
  - The web formats calendar days with `timeZone: "UTC"` and never reads the browser clock for these.
- **Decision D17. Ship surfaces.**
  - No new env var, volume, entitlement or plan field: `hrmsOnboardingEnabled` and the onboarding module exist since 1a.
  - One new transactional template (`user.invite`), wired in the template store like `workspace.join_approved`.
  - Help articles, API.md, README, NEW_ORGANIZATION_SETUP, the landing page, the deck, CHANGELOG and VERSION wait for phase 8 (4a D17).
- **Decision D18. The web surfaces.**
  - People > Onboarding (`/app/people/onboarding`), behind `hr:view` and the onboarding entitlement. It has tabs: Upcoming (OFFERED and ACCEPTED, by planned join date), Joined, and Withdrawn.
  - The pre-joiner page is `/app/people/onboarding/:preJoinerId`.
  - Both routes are declared before `people/:userId`, with no `RequireHrms` (reads stay available, 4a D12).
  - The 4a checklist list, run page and Unassigned tab link a pre-joiner subject to the pre-joiner page and label its anchor "Planned join date".

## Global Constraints

- Branch `V30-hrms`. **One commit for the whole phase, made in Task 10 after the final review**: `feat(hrms): phase 4b - pre-joiners, createUser extraction and conversion`. No task commits on its own. Never push, merge, tag or bump VERSION. No attribution lines. **Never commit `package-lock.json`** (it has a pre-existing change that stays out).
- **HICS data is confidential.** Never use real names, HICS people or documents in the repo. Tests, fixtures and screenshots use invented, masked data only: "Asha Test", "Ravi Test", `asha.personal@example.com`, `+91 90000 00000`.
- **No PII in logs, audit metadata, error messages, emails, notifications or AI prompts.**
  - Log lines carry ids and `errorCodeOf` codes only. Never the work email: the existing `[user.welcome] sent to <email>` log line is NOT copied into `finishUserCreate`'s set-password-link path, which logs the user id.
  - Every new audit row carries ids, counts, enum codes or field names only.
  - Every new error message is fixed text that never quotes input. Conversion never relays a `prepareUserCreate` message that quotes the email or the employee ID (D6, D8).
- **Key material is never printed.** Never edit `apps/api/.env`. 4b adds no cipher column. Tests use the throwaway `HR_DATA_KEYS` ring already in `apps/api/vitest.config.ts` / `vitest.integration.config.ts`.
- **The dev box sends REAL email.** Live checks point SMTP at a sink on `127.0.0.1:2525`, run the API on `API_PORT=4100` and the web on port **5175**. Never use 4000, 5173 or 5174.
- `orgId` comes only from `requireTenantContext()`, never from input.
- **Tenant migrations** copy the 4a style (`apps/api/prisma/migrations/20261215100000_hrms_checklists/migration.sql`) and run on MariaDB 10.4. The new folder is `20261215120000_hrms_pre_joiners`. It is **guarded and rerunnable**:
  - a `-- @rerunnable` header;
  - every DDL behind an `information_schema` check (TABLES, COLUMNS or STATISTICS) + `PREPARE/EXECUTE/DEALLOCATE PREPARE`;
  - `CREATE TABLE IF NOT EXISTS`, never `ADD COLUMN IF NOT EXISTS`;
  - the utf8mb4_unicode_ci charset;
  - no foreign keys (1b D6);
  - no seed.

  `tests/unit/migration-portability.test.ts` stays green.
- **Prisma enum names clash** between `@prisma/client` and `@timesheet/shared` (`HrPreJoinerStatus`, `HrPreJoinerWithdrawReason`, and the 4a ones): import the shared ones under an alias.
- **Lock order:** D13. The pre-joiner row comes first. The pre-joiner sync runs only after its edit has committed.
- **Permission keys, never role names.** Gates use `requireHrAccess(key)` / `actor.permissions`. Owner and subject checks use `sameUserId` on canonical ids, and never with a null.
- `validate()` discards its parse. Controllers and services parse with STRICT zod schemas built with `hrStrictObject` (fixed messages). No `z.coerce` on bodies or queries.
- After ANY change under `packages/shared/src`, run `npm run build -w packages/shared` before API or web tests.
- Every new audit action is `hr.*` (except `createUser`'s existing `user.*` rows). The `user.invite` mail is `sensitive: true`.
- The Ask AI / analytics boundary is extended (D15), never weakened.
- **"Today" is the server zone's day** (D16). The web never reads the browser clock for join dates or retention.
- React Query keys start with `["hr", ...]`. Fire-and-forget promises go through `runInBackground` (`npm run lint:promises`).
- **UI:** plain-English copy, 44px touch targets, no horizontal scroll at 360px, both themes, cards below md and tables from md. **No ids are shown to users**: ids live in URLs and requests only.
- **The lint ratchet ceiling is 672, and the count is AT 672 (zero headroom)**: new code must add no warnings. Never edit `lint-baseline.json`. The `user.controller.ts` extraction should lower its complexity, not raise it.
- **Integration tests run only through `apps/api/vitest.integration.config.ts`** against the `*_test` databases.
- Do not start servers before Task 10.
- Models per task are named in each task header. Opus implements and reviews security, auth/permissions, migrations and concurrency. Sonnet implements and reviews UI. One implementer at a time, one review per task. Re-review only when the review found a blocking issue.

## Review Focus

1. **Converting twice, or racing another change.**
   - A double click on "Convert", or two HR people at once, gives one account, one JOINED pre-joiner, documents moved once and one run moved once; the loser gets 409, never a 500 or a second account.
   - A withdraw racing a convert: exactly one wins.
   - A document upload racing a convert: it either lands on the pre-joiner and is moved, or sees JOINED and is refused. The file never orphans on a pre-joiner who has joined.
   - Two pre-joiners converted with the same work email: one account, and the other gets `HR_PRE_JOINER_EMAIL_TAKEN`.

   Pinned in Tasks 5 and 6 (real MySQL).
2. **No seat, or a bad input, at conversion.** The plan is full, the work email or employee ID is taken, or the manager was deactivated after the offer.
   - The answer is the fixed message and code.
   - NOTHING is written: no user, no document moved, the run untouched, the pre-joiner still ACCEPTED.
   - The headroom banner said so before HR clicked.
   - A message never quotes the email or the code.

   Pinned in Tasks 2 and 6.
3. **The dates move before joining.** Asha's planned date moves from the 5th to the 19th after HR started her checklist, and she actually joins on the 21st.
   - Her open tasks move twice; done ones keep their dates.
   - Her manager change moves the AUTO manager tasks.
   - At conversion, the EMPLOYEE tasks HR has not done go to Asha's new account and she sees them on My work.
   - If she withdraws instead, her tasks leave the manager's My tasks, the queue and the digest.

   Pinned in Tasks 4 and 6.
4. **What a non-user's data reaches.**
   - Asha's personal email and phone appear only on her detail view, for `hr:view`, and nowhere after conversion except her profile's personal email.
   - Never in a list, an audit row, a log line, a notice or the invite mail.
   - Her medical document (if HR files one) is hidden from HR without the documents key, and is never reachable through `/profile/me`.
   - A purge request on her documents is refused with a reason.
   - Ask AI reads none of it.

   Pinned in Tasks 1, 3, 5 and 7.
5. **`POST /users` still behaves exactly as before.**
   - The same messages, statuses, `generatedPassword` and welcome mail.
   - The same authority refusals (HR roles, super admin, last-super-admin rules).
   - The same seat refusal text.
   - CSV import, SCIM and join requests are untouched.
   - An ADMIN still cannot reach conversion (no `hr:*` key), and an HR user still cannot reach `POST /users` (no `users:manage`).

   Pinned in Tasks 2 and 7.

---

## File map

| File | Responsibility | Task |
|---|---|---|
| `packages/shared/src/hrms-pre-joiners.ts` (new), `packages/shared/src/index.ts`, `packages/shared/src/hrms-checklists.ts`, `packages/shared/src/hrms-documents.ts` | the pre-joiner contract; the start schema's second subject; `HrChecklistSubjectRef`; `HrDocumentView` owners | 1 |
| `apps/api/prisma/schema.prisma`, `prisma/migrations/20261215120000_hrms_pre_joiners/` (new), `src/config/prisma.ts`, `tests/helpers/hr-change-world.ts` | `HrPreJoiner`, `HrChecklistRun.preJoinerId`, two indexes, the omit list, the test world | 1 |
| `apps/api/src/services/user-create.service.ts` (new), `src/services/password-sign-in.ts` (new), `src/services/join-request.service.ts`, `src/controllers/user.controller.ts`, `src/services/template-store.service.ts`, `src/services/mail-templates.ts` | the C6 extraction, `POST /users` on top of it, the `user.invite` template | 2 |
| `apps/api/src/services/hr-pre-joiners/pre-joiner-rules.ts` (new, pure), `pre-joiner-lock.ts` (new, the leaf: lock, select, shared refusals), `pre-joiner.service.ts` (new), `pre-joiner-views.ts` (new) | create, edit, accept, withdraw, the views and the seat headroom | 3 |
| `apps/api/src/services/hr-checklists/checklist-keys.ts`, `checklist-kinds.ts`, `checklist-rules.ts`, `run.service.ts`, `run-views.ts`, `task.service.ts`, `checklist-sync.ts`, `checklist-digest.ts` | the second checklist subject, start for a pre-joiner, the pre-joiner sync, cancel on withdraw, move at conversion | 4 |
| `apps/api/src/services/hr-documents/document-access.ts`, `document.service.ts` | the null-owner guard, pre-joiner documents, the move | 5 |
| `apps/api/src/services/hr-pre-joiners/pre-joiner-convert.ts` (new) | conversion | 6 |
| `apps/api/src/controllers/hr-pre-joiners.controller.ts` (new), `hrms.controller.ts`, `hr-checklists.controller.ts`, `src/utils/hr-audit-visibility.ts`, `tests/unit/hr-documents-ai-boundary.test.ts` | routes, the audit exclusion, the AI boundary | 7 |
| `apps/web/src/services/hr-api.ts`, `lib/hr-pre-joiners.ts` (new), `pages/PeopleOnboarding.tsx` (new), `components/people/HrPreJoinerList.tsx` (new), `HrPreJoinerDialog.tsx` (new), `HrSeatHeadroomBanner.tsx` (new), `App.tsx`, `components/Sidebar.tsx` | the web client, People > Onboarding, create and edit, nav | 8 |
| `apps/web/src/components/people/HrPreJoinerDetail.tsx` (new), `HrPreJoinerWithdrawDialog.tsx` (new), `HrPreJoinerConvertDialog.tsx` (new), `HrDocumentsTab.tsx`, `HrDocumentUploadDialog.tsx`, `HrChecklistStartDialog.tsx`, `HrChecklistRuns.tsx`, `HrChecklistRunView.tsx`, `HrChecklistTaskRow.tsx` | the pre-joiner page, pre-joiner documents and checklist, convert, the 4a pages' pre-joiner links | 9 |

---

### Task 1: The shared contract, the migration, the schema and the test world

**Migration, schema, contract. Implementer: Opus. Review: Opus.**

**Files:**
- Create: `packages/shared/src/hrms-pre-joiners.ts`; modify `packages/shared/src/index.ts` (`export * from "./hrms-pre-joiners.js"`)
- Modify: `packages/shared/src/hrms-checklists.ts`:
  - `hrChecklistStartSchema` takes exactly one of `subjectUserId` and `preJoinerId`, with the message "Choose a person from the list.";
  - add `HrChecklistSubjectRef`, used by `HrChecklistRunSummary.subject` and `HrUnassignedChecklistTask.subject`.
- Modify: `packages/shared/src/hrms-documents.ts`: `HrDocumentView.userId: string | null`, plus `preJoinerId: string | null`.
- Modify: `apps/api/prisma/schema.prisma` (after the 4a models; `HrChecklistRun` and `HrDocument` gain their lines)
- Create: `apps/api/prisma/migrations/20261215120000_hrms_pre_joiners/migration.sql`
- Modify: `apps/api/src/config/prisma.ts` (`TENANT_CLIENT_OMIT.hrPreJoiner = { personalEmail: true, phone: true }`, D2)
- Modify: `apps/api/tests/helpers/hr-change-world.ts`:
  - the `HrPreJoiner` table with its unique `userId`;
  - `HrChecklistRun.preJoinerId`;
  - `$queryRaw` logs `FOR UPDATE` and `LOCK IN SHARE MODE` on `HrPreJoiner`.
- Create: `apps/api/tests/unit/hrms-pre-joiners-migration.test.ts`, `apps/api/tests/unit/hrms-pre-joiners-schema.test.ts`

**Interfaces:**
- Produces (Prisma):

```prisma
enum HrPreJoinerStatus { OFFERED ACCEPTED JOINED WITHDRAWN }
enum HrPreJoinerWithdrawReason { DECLINED_OFFER OFFER_WITHDRAWN NO_SHOW OTHER }

/// A person offered a job who is not a user yet (spec 3.6, G5; plan 4b D1-D3). NOT a User: no seat, no login.
/// No FKs (1b D6): managerId, siteId, userId and the actor ids are plain ids. personalEmail and phone are personal data of a
/// non-user (D2): omitted by default (TENANT_CLIENT_OMIT), nulled at conversion, never logged, audited or mailed.
model HrPreJoiner {
  id              String                     @id @default(uuid()) @db.VarChar(191)
  name            String                     @db.VarChar(120)
  personalEmail   String?                    @db.VarChar(254)
  phone           String?                    @db.VarChar(40)
  plannedJoinDate DateTime                   @db.Date
  designation     String?                    @db.VarChar(120)
  department      String?                    @db.VarChar(80)
  managerId       String?                    @db.VarChar(191)
  siteId          String?                    @db.VarChar(191)
  employmentType  EmploymentType?
  status          HrPreJoinerStatus          @default(OFFERED)
  /// Set on conversion: the account this person became. Unique: one account per pre-joiner (D9).
  userId          String?                    @unique @db.VarChar(191)
  acceptedAt      DateTime?
  joinedAt        DateTime?
  withdrawnAt     DateTime?
  withdrawReason  HrPreJoinerWithdrawReason?
  createdById     String                     @db.VarChar(191)
  updatedById     String?                    @db.VarChar(191)
  convertedById   String?                    @db.VarChar(191)
  createdAt       DateTime                   @default(now())
  updatedAt       DateTime                   @updatedAt
  /// The Upcoming list, by planned date (D18).
  @@index([status, plannedJoinDate])
  /// The duplicate check (D1) reads by personal email among open rows.
  @@index([personalEmail])
}
```

  `HrChecklistRun` gains `preJoinerId String? @db.VarChar(191)` and `@@index([preJoinerId])`. Its doc comment says "exactly one of subjectUserId and preJoinerId (plan 4b D10)". `HrDocument` gains `@@index([preJoinerId])` (the 3a carry-over), and its `userId` comment drops "Every 3a path sets and requires it".

- The migration does, in order:
  1. a guarded `CREATE TABLE IF NOT EXISTS HrPreJoiner`. Its enums are MySQL `ENUM(...)` in the order above; `employmentType` is `ENUM('FULL_TIME','PART_TIME','CONTRACT','INTERN')` exactly as `User`'s;
  2. `HrChecklistRun.preJoinerId`, guarded by an `information_schema.COLUMNS` check;
  3. `HrChecklistRun_preJoinerId_idx` and `HrDocument_preJoinerId_idx`, each guarded by an `information_schema.STATISTICS` check.

  The header says what and why (spec 3.6, C6; plan 4b D1, D2, D10, D12), "no FK (1b D6)", "no seed", and "personalEmail and phone are personal data of a non-user: never logged or audited (D2)".
- Produces (`hrms-pre-joiners.ts`; zod from the shared package; `HrPersonRef` and `EmploymentTypeKey` are type imports from `./hrms.js`, `HrChecklistProgress` from `./hrms-checklists.js`; schemas use `hrStrictObject` and `hasHiddenFormatting`):

```ts
export const hrPreJoinerStatuses = ["OFFERED", "ACCEPTED", "JOINED", "WITHDRAWN"] as const;
export type HrPreJoinerStatus = (typeof hrPreJoinerStatuses)[number];
export const HR_PRE_JOINER_STATUS_LABELS: Record<HrPreJoinerStatus, string> =
  { OFFERED: "Offer made", ACCEPTED: "Offer accepted", JOINED: "Joined", WITHDRAWN: "Withdrawn" };
export const hrPreJoinerWithdrawReasons = ["DECLINED_OFFER", "OFFER_WITHDRAWN", "NO_SHOW", "OTHER"] as const;
export type HrPreJoinerWithdrawReason = (typeof hrPreJoinerWithdrawReasons)[number];
export const HR_PRE_JOINER_WITHDRAW_REASON_LABELS: Record<HrPreJoinerWithdrawReason, string> =
  { DECLINED_OFFER: "They declined the offer", OFFER_WITHDRAWN: "We withdrew the offer", NO_SHOW: "They didn't join", OTHER: "Another reason" };
export const HR_PRE_JOINER_NAME_MIN = 2, HR_PRE_JOINER_NAME_MAX = 120;
export const HR_PRE_JOINER_DESIGNATION_MAX = 120, HR_PRE_JOINER_DEPARTMENT_MAX = 80;
export const HR_PRE_JOINER_EMAIL_MAX = 254, HR_PRE_JOINER_WORK_EMAIL_MAX = 191, HR_PRE_JOINER_EMPLOYEE_CODE_MAX = 64;
export const HR_PRE_JOINER_PHONE_PATTERN = /^\+?[0-9 ()-]{6,20}$/;
export const HR_PRE_JOINER_PLANNED_PAST_DAYS = 30, HR_PRE_JOINER_PLANNED_FUTURE_DAYS = 365;  // D1
export const HR_PRE_JOINER_CONVERT_WINDOW_DAYS = 30;                                          // D8
export const HR_PRE_JOINER_RETENTION_DAYS = 180;                                              // D2
export interface HrPreJoinerInput {
  name: string; personalEmail: string | null; phone: string | null; plannedJoinDate: string;
  designation: string | null; department: string | null; managerId: string | null; siteId: string | null;
  employmentType: EmploymentTypeKey | null;
}
/** Create: strict; trims; "" -> null; name and plannedJoinDate required; YYYY-MM-DD a real day; ids 1-191; hidden formatting refused. */
export const hrPreJoinerCreateSchema: z.ZodType<HrPreJoinerInput>;
/** Edit: the same keys, all optional, at least one ("Change at least one detail."). */
export const hrPreJoinerUpdateSchema: z.ZodType<Partial<HrPreJoinerInput>>;
export const hrPreJoinerWithdrawSchema: z.ZodType<{ reason: HrPreJoinerWithdrawReason }>;
export interface HrPreJoinerConvertInput { workEmail: string; employeeCode: string; joinDate: string; workPhone: string | null; templateId?: string }
export const hrPreJoinerConvertSchema: z.ZodType<HrPreJoinerConvertInput>;  // strict; workEmail lower-cased and trimmed
export const hrPreJoinerListQuerySchema: z.ZodType<{ status?: "upcoming" | "joined" | "withdrawn"; cursor?: string; take?: number }>; // take 1-50, from text
export type HrPreJoinerJoinState = "upcoming" | "today" | "past";
export interface HrPreJoinerSummary {
  id: string; name: string; status: HrPreJoinerStatus; plannedJoinDate: string; joinState: HrPreJoinerJoinState; daysToJoin: number;
  designation: string | null; department: string | null; employmentType: EmploymentTypeKey | null;
  manager: HrPersonRef | null; site: { id: string; name: string } | null;
  checklist: { runId: string; progress: HrChecklistProgress } | null;   // the OPEN joining checklist, if any
  documentsToCheck: number;                                              // PENDING, on file, visible to the viewer (3a D7)
  userId: string | null;                                                 // set once JOINED
}
/** D5. free = max(0, limit - used). */
export interface HrSeatHeadroomView { limit: number; used: number; free: number; acceptedWaiting: number }
export interface HrPreJoinerView extends HrPreJoinerSummary {
  personalEmail: string | null; phone: string | null;                    // D2: this view only
  acceptedAt: string | null; joinedAt: string | null; withdrawnAt: string | null;
  withdrawReason: HrPreJoinerWithdrawReason | null; retainUntil: string | null;   // WITHDRAWN only (D2)
  seats: HrSeatHeadroomView | null;                                      // ACCEPTED only (D5)
  can: { edit: boolean; accept: boolean; withdraw: boolean; convert: boolean; startChecklist: boolean; uploadDocuments: boolean };
}
export interface HrPreJoinersPage { items: HrPreJoinerSummary[]; nextCursor: string | null }
export interface HrPreJoinerConvertResult {
  preJoiner: HrPreJoinerView; userId: string; checklistRunId: string | null; checklistStarted: boolean;
  documentsMoved: number; inviteEmail: { sent: boolean };
}
```

  In `hrms-checklists.ts`: `export type HrChecklistSubjectRef = HrPersonRef & { active: boolean; preJoiner: boolean }`.

  The fixed messages are:
  - "Enter a name of 2 to 120 characters."
  - "Enter a valid email address."
  - "Enter a phone number of 6 to 20 digits, spaces or + ( ) -."
  - "Enter a real date."
  - "Enter a designation of at most 120 characters."
  - "Enter a department of at most 80 characters."
  - "Choose a person from the list."
  - "Choose a site from the list."
  - "Choose an employment type from the list."
  - "Choose a reason from the list."
  - "Enter an employee ID of 1 to 64 characters."
  - "Change at least one detail."
  - "Remove hidden formatting characters."

- [ ] **Step 1: Write the failing tests**
  - `hrms-pre-joiners-migration.test.ts` (the comment-stripped SQL helper of `hrms-checklists-migration.test.ts`):

```ts
it("is marked @rerunnable and every CREATE, ADD COLUMN and ADD INDEX sits behind its information_schema guard");
it("creates HrPreJoiner IF NOT EXISTS with the house charset, the unique userId and no foreign keys");
it("the status, withdraw-reason and employment-type ENUMs match the shared lists and User's enum in order");
it("adds HrChecklistRun.preJoinerId and indexes it, and indexes HrDocument.preJoinerId (the 3a carry-over)");
it("seeds nothing");
it("Prisma models and the migration list the same columns");
```

  - `hrms-pre-joiners-schema.test.ts`:

```ts
it("hrPreJoinerCreateSchema is strict, trims, turns '' into null, needs name and plannedJoinDate, and enforces every limit");
it("refuses a bad email, a phone with letters, 2026-02-30 and an unknown employment type with the fixed messages");
it("hrPreJoinerUpdateSchema needs at least one key");
it("hrPreJoinerConvertSchema needs workEmail, employeeCode and joinDate, lower-cases the email, and refuses a 65-character employee ID");
it("hrChecklistStartSchema takes exactly one of subjectUserId and preJoinerId");
it("refuses hidden formatting in the name, designation and department");
it("no issue message contains the input it refused"); // marker string, as in 3a-4a
it("TENANT_CLIENT_OMIT omits HrPreJoiner.personalEmail and phone (D2)");
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/api -- tests/unit/hrms-pre-joiners-migration.test.ts tests/unit/hrms-pre-joiners-schema.test.ts`
Expected: FAIL (missing files and exports).

- [ ] **Step 3: Implement** the schema, the migration, the shared module, the omit entry and the world, to the Interfaces. Fix every web and API compile error the `HrDocumentView.userId: string | null` change raises with the narrowest change that keeps today's behaviour (a user-owned document still has a string). Web `supersededHrDocumentIds` groups by `userId ?? preJoinerId`.

- [ ] **Step 4: Run the tests to verify they pass; validate, generate and type-check**

Run: `npm run build -w packages/shared && npm run test -w apps/api -- tests/unit/hrms-pre-joiners-migration.test.ts tests/unit/hrms-pre-joiners-schema.test.ts tests/unit/migration-portability.test.ts tests/unit/hr-rekey.test.ts tests/unit/hrms-checklists-schema.test.ts && cd apps/api && npx prisma validate --schema prisma/schema.prisma && cd ../.. && npm run prisma:generate -w apps/api && npm run lint -w apps/api && npm run lint -w apps/web`
Expected: PASS; schema valid; both tsc exit 0; `hr-rekey.test.ts` green with no registry change (no new `*Enc` column). If `prisma generate` hits EPERM, a running dev server holds the engine DLL: report it, and never kill a process you did not start.

**Implementation notes (Task 1, as built):**
- The hidden-formatting refusal uses the existing shared `HR_HIDDEN_CHARACTERS_MESSAGE` ("Remove hidden formatting characters from the text."), the one text every HRMS schema uses, not the shorter wording in the list above.
- `personalEmail` is trimmed AND lower-cased, like `EmployeeProfile.personalEmail`, which conversion copies it into.
- Ids (`managerId`, `siteId`) follow the 4a `personId` rule: 1-191 characters, `null` for none; `""` is refused, not turned into null.
- `hrChecklistStartSchema` is typed `z.ZodType<HrChecklistStartInput>`, a new exported union (`{ templateId, subjectUserId }` or `{ templateId, preJoinerId }`). `run.service.ts` is unchanged in Task 1: a `preJoinerId` body reaches `visibleHrSubject(undefined)` and is a 404 `HR_PERSON_NOT_FOUND` until Task 4 wires the pre-joiner start.
- zod 4 runs `hrPreJoinerUpdateSchema`'s at-least-one refine even after an unknown-key issue, so `{ status }` alone carries both fixed messages; the test pins the unknown-key message with `toContain`.
- The list query schema's messages, which this plan does not name, are "Choose which joiners to list." and 4a's page-size and cursor texts.
- Compile fixes for the new types:
  - `run-views.ts#subjectOf` returns `HrChecklistSubjectRef` with `preJoiner: false`.
  - The Unassigned items now carry the full subject (`active` and `preJoiner` added). `hr-checklist-views.test.ts` pins the new shape.
  - `document.service.ts` selects `preJoinerId` and puts it on the view.
  - The web `HrDocumentsTab` groups superseded copies by `userId ?? preJoinerId`.
- Two existing migration tests read the 4b migration as a "later" migration, as the 3a test already did for 3b:
  - `hrms-documents-migration.test.ts`: the `HrDocument` index list gains `preJoinerId`.
  - `hrms-checklists-migration.test.ts`: the `HrChecklistRun` columns are the union with 4b's ADD COLUMN.
- The test world's `$queryRaw` already records every raw statement, so the `HrPreJoiner` locks needed only the comment. The world gained the table, its unique `userId`, the D2 omit list, the defaults, and `HrChecklistRun.preJoinerId`.
- The `personalEmail` index is on a VARCHAR(254). There is a precedent: `User.scimExternalId` is a unique VARCHAR(255). The migration was applied by `migrate deploy` on the MariaDB `*_test` database through the integration tier, then re-run twice with `prisma db execute`; it ended with 21 columns and all five indexes.

---

### Task 2: The `createUser` extraction (C6) and the `user.invite` mail

**Auth (role grants, seats, credentials). Implementer: Opus. Review: Opus.**

**Files:**
- Create: `apps/api/src/services/user-create.service.ts`
- Create: `apps/api/src/services/password-sign-in.ts` (`passwordSignInRefused(orgId)`, moved out of `join-request.service.ts`, which imports it back; no behaviour change)
- Modify: `apps/api/src/controllers/user.controller.ts`. `POST /` becomes: the route-only checks, then `createUser(req.user!, body, { credential: "temporary-password" })`, then the same response. `sendWelcomeEmail`, `replaceHeldRoles`, `checkedProfileFields` and `employeeCodeClash` move into the service when only creation uses them. When PATCH or the CSV import also use them, they are exported from the service and imported back. Nothing else in the file changes.
- Modify: `apps/api/src/services/template-store.service.ts`: `"user.invite"` in the vars map (`["name", "workspaceName", "actionUrl", "actionLabel", "appUrl"]`), the description ("A new account made for someone (for example an HR conversion). The link lets them choose a password, or sign in with the company account."), and both default-template maps, wired like `workspace.join_approved`.
- Modify: `apps/api/src/services/mail-templates.ts`: `templates.userInvite({ name, workspaceName, actionUrl, actionLabel })`, with the D7 copy.
- Create: `apps/api/tests/unit/user-create.service.test.ts`; keep the existing `user-create-password.test.ts`, `user-admin-authority.test.ts`, `hrms-role-authority.test.ts` and `admin-password-reset-revocation.test.ts` green **unchanged**.

**Interfaces:**
- Consumes: `assertMayGrant`, `assertSeatAvailable` (+ `SeatHeadroom`), `assertValidManager`, `cleanProfileFields`, `assertPasswordPolicy`, `generateTempPassword`, `hashPassword`, `opaqueToken` (as `join-request.service.ts` imports it), `issueSetPasswordLink`, `dispatchTransactional`, `auditTx`/`audit`, `syncSeatsAfterChange`, `rememberWorkspaceMembership`, `tenantBaseUrl`, `requireTenantContext`, `withoutUserSecrets`.
- Produces (`user-create.service.ts`). Its header lists D6: what moved, the one deliberate change (one transaction), and the creation paths deliberately NOT moved (CSV import, SCIM, join requests, agent identities, `auth.service.ts`).

```ts
export interface UserCreateActor { id: string; role: string }
export interface CreateUserInput {
  name: string; email: string; role: RoleName; roles?: RoleName[]; password?: string;
  managerId?: string | null; designation?: string | null; department?: string | null; employeeCode?: string | null; phoneNumber?: string | null;
  faceVerificationRequired?: boolean; githubUsername?: string | null;
  /** C6 additions. joinDate YYYY-MM-DD; siteId an existing AttendanceSite (422 USER_SITE_INVALID "Choose a site from the list."). */
  joinDate?: string | null; siteId?: string | null; employmentType?: EmploymentTypeKey | null;
}
export interface CreateUserOptions {
  /** D4/C6: any role (or roles entry) outside this list -> 403 USER_ROLE_NOT_ALLOWED "This account can only be created as an Employee." */
  allowedRoles?: readonly RoleName[];
  credential: "temporary-password" | "set-password-link";
}
/** Every check POST /users runs today, in its order, with NO write (D6). Refusals keep their status and message and gain the codes
 *  USER_EMAIL_TAKEN, USER_EMAIL_DELETED (409), USER_EMPLOYEE_CODE_TAKEN (409), USER_SEAT_LIMIT (402). */
export async function prepareUserCreate(actor: UserCreateActor, input: CreateUserInput, options: CreateUserOptions): Promise<PreparedUserCreate>;
/** Inside the caller's transaction: User (+ notificationPreference), held roles, auditTx user.created. P2002 -> the employee-code or
 *  email 409 by its index (meta.target or meta.driverAdapterError.cause.constraint.index), else rethrown. */
export async function insertUserTx(tx: Prisma.TransactionClient, prepared: PreparedUserCreate, actorId: string): Promise<{ id: string; name: string; email: string }>;
/** After the commit. NEVER throws (every failure is logged by user id and error code and reported in the result). */
export async function finishUserCreate(prepared: PreparedUserCreate, user: { id: string; name: string; email: string }, actorId: string):
  Promise<{ welcomeEmail: { sent: boolean; status: string | null; errorMessage: string | null; emailLogId: string | null } }>;
/** prepare + one transaction (insertUserTx) + finish: the POST /users path. */
export async function createUser(actor: UserCreateActor, input: CreateUserInput, options: CreateUserOptions):
  Promise<{ user: ReturnType<typeof withoutUserSecrets>; generatedPassword: string | null; welcomeEmail: FinishResult["welcomeEmail"] }>;
```

  `PreparedUserCreate` is an opaque, exported type. It holds the checked data, the password hash, the generated password (temporary mode only), the role ids and the credential mode, and never leaves the API.

- [ ] **Step 1: Write the failing tests** `user-create.service.test.ts` (Prisma faked the way `user-create-password.test.ts` does it):

```ts
it("prepareUserCreate runs grant, password policy, seat, email, manager and profile-field checks in POST /users' order and writes nothing");
it("allowedRoles ['EMPLOYEE'] refuses MANAGER, HR and a roles array with 403 USER_ROLE_NOT_ALLOWED");
it("the seat refusal is 402 with code USER_SEAT_LIMIT and the caller's message when given");
it("a taken email is 409 USER_EMAIL_TAKEN; a deleted account's is USER_EMAIL_DELETED; a taken employee ID is USER_EMPLOYEE_CODE_TAKEN, with today's texts");
it("joinDate, siteId and employmentType are written when given; an unknown site is 422 USER_SITE_INVALID");
it("insertUserTx writes the user, its held roles and user.created in the caller's transaction; a P2002 on the employee-code index maps to USER_EMPLOYEE_CODE_TAKEN and on another index rethrows");
it("set-password-link: a random unseen hash, mustChangePassword false, no generatedPassword, a user.invite mail with a 72-hour link marked sensitive");
it("set-password-link in an SSO-only workspace: the login URL and 'Sign in with your company account', and no link issued");
it("finishUserCreate never throws: a failed seat sync, membership write or mail is reported and logged by user id and code, never by email");
it("createUser for POST /users returns generatedPassword and the welcome mail result exactly as before");
```

  In `join-request` tests: `it("approval still sends the login link in an SSO-only workspace (passwordSignInRefused moved)")` stays green unchanged.

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/api -- tests/unit/user-create.service.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** to the Interfaces. `POST /users` must keep its body schema, its status codes, its messages and its response keys. The existing four test files must pass without edits. If one needs an edit, stop and report it: that is a behaviour change.

- [ ] **Step 4: Run the tests to verify they pass, plus every user, join-request and template neighbour**

Run: `npm run test -w apps/api -- tests/unit/user-create.service.test.ts tests/unit/user-create-password.test.ts tests/unit/user-admin-authority.test.ts tests/unit/hrms-role-authority.test.ts tests/unit/admin-password-reset-revocation.test.ts && npm run test -w apps/api -- user join-request template && npm run lint -w apps/api && npm run lint:promises`
Expected: PASS; exit 0; `user.controller.ts` adds no lint warning (the ratchet is at 672).

**Implementation notes (Task 2, as built):**
- **Characterisation first.** `user-create.service.test.ts` opens with a "POST /users (characterisation)" block: the exact row written, held roles, response keys, the welcome mail args, the audit rows, every refusal's status and text, and the check order. It ran green against the old controller before the refactor, and runs green after it.
- **Test harness edits (no assertion changed).** The deliberate one-transaction change needs `prisma.$transaction` and `auditTx`. Six existing files faked neither:
  - `auditTx: vi.fn()` added to the `audit.service.js` mock in `user-create-password`, `admin-set-password-policy`, `hrms-role-authority`, `user-role-assignment`, `workspace-directory-membership` and `user-csv-import`;
  - a `$transaction` pass-through added to `user-create-password`'s hand-rolled client.

  The step above said to stop on any edit. These edits change no expectation and no route behaviour: the fakes now support the transaction the plan asks for. `user-admin-authority` and `admin-password-reset-revocation` pass untouched.
- **The service is closed on roles by default (review fix).** `CreateUserOptions.allowedRoles` is REQUIRED: a role list, or `ANY_ROLE` to say on purpose "whatever the grant rules allow". POST /users passes `ANY_ROLE`. The two `roles` rules POST /users ran in the route moved to the top of `prepareUserCreate`, before `allowedRoles` and the grant check, with the same status and text: 403 "Only a super admin can grant more than one role." and 422 "The active role must be one of the granted roles.". They carry no code. POST /users' order and answers are unchanged, and the behaviour tests pass untouched.
- **A typed password is refused in set-password-link mode (review fix):** 422 `USER_PASSWORD_NOT_ALLOWED`. The password is not checked against the policy or hashed first.
- **`insertUserTx(..., { strictIndex: true })`** drops the "unnamed index + a code sent → employee-code 409" fallback and rethrows the raw P2002. Conversion uses it (see Task 6's notes).
- **Invite logs name the failing step (review fix).** When the workspace name, the sign-in policy or the link fails, the log line is `[user.invite] mail NOT attempted for user <id> ...: <code>` and the result has `status: "NOT_ATTEMPTED"`. When the send throws or is refused, it is `[user.invite] mail send FAILED for user <id>: <code|status>`. A log line never carries an email.
- `CreateUserOptions` gained `seatMessage?: (headroom) => string`. That is how "the caller's message when given" is passed. POST /users passes its own text; without it, `assertSeatAvailable`'s default text is used. Either way the code is `USER_SEAT_LIMIT`.
- **C6 refusals.** A bad `joinDate` is 422 `USER_JOIN_DATE_INVALID` "Enter a real date.". A bad `employmentType` is 422 `USER_EMPLOYMENT_TYPE_INVALID` "Choose an employment type from the list.". The plan names only `USER_SITE_INVALID`. An absent C6 field writes nothing, so POST /users' row is byte-identical.
- **Only known keys reach the service.** POST /users copies only its schema keys into `CreateUserInput` (`createUserInputFrom`). This matters because `validate()` discards its parse: a raw `joinDate`, `siteId` or `employmentType` sent to POST /users stays ignored, as before.
- **P2002 at the insert.** It maps by index: email → `USER_EMAIL_TAKEN`, employee code → `USER_EMPLOYEE_CODE_TAKEN`, any other named index → rethrown. A P2002 that names no index keeps the old rule (the employee-code 409 when a code was sent). The one visible difference: an email race used to answer with the employee-code text (when a code was sent) or the error handler's generic 409. It now answers "A user with this email already exists."
- **Codes on PATCH too.** `checkedProfileFields`, `employeeCodeClash`, `replaceHeldRoles` and `sendWelcomeEmail` moved to the service and are imported back by PATCH, the bulk routes and resend-welcome. PATCH's employee-ID 409 therefore also carries `USER_EMPLOYEE_CODE_TAKEN`. Its text is unchanged.
- **`finishUserCreate` never throws.** A welcome mail that throws is now `welcomeEmail.sent: false` with "The email could not be sent." and a 201. Before, the account was created and the route answered 500.
  - For the invite path, the SMTP reply is never reported or audited, because it can quote the address. The response says "The email could not be sent.", and the audit row carries `{ template: "user.invite", status }`.
  - The welcome path keeps `{ error }` and its existing `[user.welcome]` log line.
- POST /users still calls `withoutUserSecrets` itself, as every route in the file does. `createUser` strips the secrets too. Keeping both also keeps `user-secrets.test.ts`'s source guard green.
- **The invite's workspace name.** It comes from `controlPrisma.organization` (`"TimeSphere"` if the row is missing). The set-password link lives 72 hours. It is a local constant mirroring `join-request.service.ts#SET_PASSWORD_TTL_MS`: importing that module would pull the join-request stack into every user test.
- **Web.** `apps/web/src/lib/email-template-categories.ts` maps `user.invite` to "Account & access". Without it, `email-template-categories.test.ts` fails: a new key lands in "Other".

---

### Task 3: Pre-joiner records: create, edit, accept, withdraw, the views and the seat headroom

**Permissions, personal data of a non-user, concurrency. Implementer: Opus. Review: Opus.**

**Files:**
- Create: `apps/api/src/services/hr-pre-joiners/pre-joiner-rules.ts` (pure), `pre-joiner-views.ts`, `pre-joiner.service.ts`
- Create: `apps/api/tests/unit/hr-pre-joiner-rules.test.ts`, `apps/api/tests/unit/hr-pre-joiners.test.ts`, `apps/api/tests/integration/hr-pre-joiners.integration.test.ts`

**Interfaces:**
- Consumes: Task 1; `assertHrmsModuleEnabled`, `getHrmsStatus`; `auditTx`; `HR_TX_OPTIONS`, `isHrLockContention`; `HR_CHECKLIST_ACTIVE_HUMAN_WHERE`; `hrChecklistToday`; `seatHeadroom`; `healthHrDocumentTypeIds`, `hrDocumentListWhere`; `hrChecklistProgress`. Task 4's `cancelHrPreJoinerRunsTx` and `syncHrPreJoinerChecklistSafely` are called here. Task 4 is built AFTER this task, so this task adds them as stubs: `cancelHrPreJoinerRunsTx` returns `{ runIds: [] }`, and `syncHrPreJoinerChecklistSafely` resolves. Task 4 replaces both. The stubs live in `services/hr-checklists/pre-joiner-subject.ts` with Task 4's signatures.
- Produces (`pre-joiner-rules.ts`, pure, no Prisma import):

```ts
/** D16: upcoming | today | past, and whole days from today to plannedJoinDate (negative when past). */
export function hrPreJoinerJoinState(plannedJoinDate: string, today: string): { joinState: HrPreJoinerJoinState; daysToJoin: number };
/** D1: plannedJoinDate within [today - 30, today + 365]. */
export function hrPreJoinerPlannedDateAllowed(plannedJoinDate: string, today: string): boolean;
/** D8: joinDate within [today - 30, today + 30]. */
export function hrPreJoinerConvertDateAllowed(joinDate: string, today: string): boolean;
/** D2: withdrawnAt's server-zone day + 180, or null when not WITHDRAWN. */
export function hrPreJoinerRetainUntil(status: HrPreJoinerStatus, withdrawnAt: Date | null, serverTimezone: string): string | null;
/** D3: the transition table. "repeat" = already there (success, no audit); "closed" = JOINED/WITHDRAWN; "changed" = any other refusal. */
export function hrPreJoinerTransition(from: HrPreJoinerStatus, action: "edit" | "accept" | "withdraw" | "convert" | "start" | "upload"): "ok" | "repeat" | "closed" | "changed";
/** D5. */
export function hrSeatHeadroomView(headroom: { limit: number; used: number }, acceptedWaiting: number): HrSeatHeadroomView;
/** D10: whether a pre-joiner counts as an active checklist subject (OFFERED or ACCEPTED). */
export function isHrPreJoinerActive(status: HrPreJoinerStatus): boolean;
```

- Produces (`pre-joiner.service.ts`). Every write follows the same sequence:
  1. `hr:manage` AND `hr:view` (403 `HR_PRE_JOINER_FORBIDDEN`);
  2. a strict parse;
  3. `assertHrmsModuleEnabled("onboarding")`;
  4. the canonical actor id;
  5. a READ COMMITTED transaction: the pre-joiner `FOR UPDATE` first (except create), re-read, `hrPreJoinerTransition`, the checks under the lock, the write, `auditTx` (ids only, D15), and the view built inside;
  6. the post-commit hook.

```ts
/** D1 checks (date window on the server's today, manager active human, site exists, duplicate personal email among OFFERED/ACCEPTED).
 *  Audit hr.pre_joiner_created { preJoinerId }. */
export async function createHrPreJoiner(actor: HrActor, body: unknown): Promise<HrPreJoinerView>;
/** OFFERED/ACCEPTED only. Re-checks what was sent. Audit hr.pre_joiner_updated { preJoinerId, fields } (names only). A body equal to the
 *  stored values writes and audits nothing. After commit, when plannedJoinDate or managerId changed: await syncHrPreJoinerChecklistSafely(id). */
export async function updateHrPreJoiner(actor: HrActor, preJoinerId: string, body: unknown): Promise<HrPreJoinerView>;
/** OFFERED -> ACCEPTED (acceptedAt). Audit hr.pre_joiner_accepted { preJoinerId }. The view carries seats (D5). */
export async function acceptHrPreJoiner(actor: HrActor, preJoinerId: string): Promise<HrPreJoinerView>;
/** OFFERED/ACCEPTED -> WITHDRAWN (withdrawnAt, withdrawReason); cancelHrPreJoinerRunsTx in the same transaction (D10).
 *  Audit hr.pre_joiner_withdrawn { preJoinerId, reason }. */
export async function withdrawHrPreJoiner(actor: HrActor, preJoinerId: string, body: unknown): Promise<HrPreJoinerView>;
/** The pre-joiner row FOR UPDATE (or LOCK IN SHARE MODE with mode "share"), then re-read; unknown -> 404 HR_PRE_JOINER_NOT_FOUND.
 *  The one lock helper Tasks 4-6 use (D13). AS BUILT it lives in the leaf `pre-joiner-lock.ts`, not in pre-joiner.service.ts (see
 *  the Task 3 notes): import it from there. */
export async function lockHrPreJoiner(tx: Prisma.TransactionClient, preJoinerId: string, mode: "update" | "share"): Promise<HrPreJoinerRow>;
```

- Produces (`pre-joiner-views.ts`). Every list is bounded, with ONE batched read each for the managers, sites, open runs (progress) and pending document counts (no N+1). It reads `personalEmail` and `phone` only in `getHrPreJoiner`.

```ts
/** hr:view. hrPreJoinerListQuerySchema: upcoming (OFFERED+ACCEPTED, plannedJoinDate asc, id) is the default; joined and withdrawn
 *  are newest first. take 1-50 (25); a cursor naming no row in the list -> 422 HR_CURSOR_INVALID. No module gate. */
export async function listHrPreJoiners(actor: HrActor, query: unknown): Promise<HrPreJoinersPage>;
/** hr:view; unknown -> 404 HR_PRE_JOINER_NOT_FOUND. The only reader of personalEmail and phone (D2). can.* from D3/D4 and the modules. */
export async function getHrPreJoiner(actor: HrActor, preJoinerId: string): Promise<HrPreJoinerView>;
/** hr:view. D5. */
export async function getHrSeatHeadroom(actor: HrActor): Promise<HrSeatHeadroomView>;
/** The view builder, exported for Task 6's in-transaction result. */
export async function hrPreJoinerViewOf(db: Prisma.TransactionClient, actor: HrActor, preJoinerId: string, context?: HrPreJoinerViewContext): Promise<HrPreJoinerView>;
// AS BUILT: context { hrms?, seats?: SeatHeadroom | null, today? }. Inside a transaction pass hrms, and seats read BEFORE it or null.
```

  `can`:
  - `edit`, `accept`, `withdraw` and `startChecklist`: `hr:manage` + `hr:view`, onboarding on, and the transition is "ok". `startChecklist` also needs no open run.
  - `convert`: the same keys, onboarding on, and ACCEPTED.
  - `uploadDocuments`: the same keys, onboarding AND documents on, and OFFERED or ACCEPTED.
  - `documentsToCheck` counts through `hrDocumentListWhere` (MEDICAL dropped without the key).

- [ ] **Step 1: Write the failing tests**
  - `hr-pre-joiner-rules.test.ts`:

```ts
it("hrPreJoinerJoinState: yesterday past -1, today, tomorrow upcoming 1, across a month end");
it("hrPreJoinerPlannedDateAllowed: 30 days ago and 365 ahead are allowed; 31 ago and 366 ahead are not");
it("hrPreJoinerConvertDateAllowed is 30 days either side, inclusive");
it("hrPreJoinerRetainUntil is the withdrawal's server-zone day + 180, and null unless WITHDRAWN");
it("hrPreJoinerTransition covers every status and action: repeats, closed and changed (D3)");
it("hrSeatHeadroomView never reports negative free seats");
```

  - `hr-pre-joiners.test.ts` (world helper; `getHrmsStatus` mocked; `seatHeadroom` mocked):

```ts
it("HR creates Asha Test as OFFERED; the audit carries her id only; the list shows no personal email or phone, the detail view does");
it("an EMPLOYEE, an ADMIN (no hr:*) and an hr:view-only holder get 403 on every write; the first two get 403 on reads too");
it("onboarding switched off: writes are 403 HRMS_MODULE_OFF and reads still answer (4a D12)");
it("a planned date 31 days ago is 422 HR_PRE_JOINER_PLANNED_DATE_RANGE; an inactive or agent manager is HR_PRE_JOINER_MANAGER_INVALID; an unknown site is HR_PRE_JOINER_SITE_INVALID");
it("an open pre-joiner with the same personal email (other case) is 409 HR_PRE_JOINER_DUPLICATE; a withdrawn one is not");
it("accept moves OFFERED to ACCEPTED once; a second accept returns the view and writes no audit row; the view carries the seat headroom");
it("withdraw stores the reason code, calls cancelHrPreJoinerRunsTx inside its transaction (spied: Task 4 owns the cancel itself), and shows retainUntil 180 days on");
it("every write on a JOINED or WITHDRAWN pre-joiner is 409 HR_PRE_JOINER_CLOSED; accepting a WITHDRAWN one is not a repeat");
it("an edit of plannedJoinDate or managerId calls the pre-joiner sync after the commit; an edit of the name does not; an identical body writes nothing");
it("every write locks the pre-joiner FOR UPDATE first and never a User row FOR UPDATE (D13)"); // world $queryRaw log
it("documentsToCheck drops MEDICAL documents for a viewer without hr:documents:sensitive (Review Focus 4)");
it("no error message, audit row or log line contains the name, the personal email or the phone"); // marker strings
```

  - `hr-pre-joiners.integration.test.ts` (real MySQL; patterned on `hr-checklists.integration.test.ts`):

```ts
it("the migration runs twice and leaves one HrPreJoiner table, one preJoinerId column and the two indexes");
it("accept and withdraw at once on real MySQL: exactly one wins, and the other gets 409 HR_PRE_JOINER_CHANGED or HR_PRE_JOINER_CLOSED");
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/api -- tests/unit/hr-pre-joiner-rules.test.ts tests/unit/hr-pre-joiners.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** to the Interfaces. The header of `pre-joiner.service.ts` states D1-D5, the D13 lock order, and the D2 data rules.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm run build -w packages/shared && npm run test -w apps/api -- tests/unit/hr-pre-joiner-rules.test.ts tests/unit/hr-pre-joiners.test.ts && npm run test:integration -w apps/api -- tests/integration/hr-pre-joiners.integration.test.ts && npm run lint -w apps/api && npm run lint:promises`
Expected: PASS; exit 0. If local MySQL is down, report it and do not skip.

**Implementation notes (Task 3, as built):**
- **What "changed" means.** `transitionUnderLock` compares the status read under the lock with the status the caller read before its transaction. An accept or withdraw whose transition is "ok" but whose status moved meanwhile is 409 `HR_PRE_JOINER_CHANGED`. Examples:
  - a withdraw that read OFFERED and finds ACCEPTED is CHANGED;
  - an accept that finds ACCEPTED is a repeat;
  - an accept that finds WITHDRAWN is CLOSED.

  This is what makes "accept and withdraw at once: exactly one wins" hold. Without it, accept-then-withdraw is a legal sequence and both would succeed. An edit does not depend on the status, only on the record being open, so an edit has no expectation.
- **The transition table's corners.** Convert from OFFERED is "changed": Task 6 answers `HR_PRE_JOINER_NOT_ACCEPTED` before its transaction. Convert from JOINED is "closed". Withdraw from WITHDRAWN is "repeat" in the table, and the service compares the reason: the same reason is a repeat, another reason is 409 `HR_PRE_JOINER_CLOSED`.
- **Reads without `hr:view`** are 403 `HR_PRE_JOINER_FORBIDDEN` "You can't view joiners." (the test asks for 403; the plan named only the write text). Accept takes no body.
- **An edit re-checks only what changed.** The fields sent with a value other than the stored one (ids compared case-insensitively) are re-checked: the date window, the manager, the site, the duplicate. So the whole form sent back for a record whose planned date is now more than 30 days past still saves a name change. An identical body writes, audits and syncs nothing. Clearing an optional field is a change. The audit names the fields in the body's key order.
- **The control plane is never called while a row is locked.** `hrPreJoinerViewOf(db, actor, id, context?)` takes an optional 4th argument `{ hrms?, seats?: SeatHeadroom | null, today? }`.
  - Every write passes the module status it already has (`getHrmsStatus` reads the control plane too).
  - An edit or an accept whose early read was OFFERED or ACCEPTED reads the seats BEFORE its transaction. That covers a joiner accepted between the early read and the lock.
  - Every other write passes `seats: null`, which means "show no seats, read nothing". Only a read outside any transaction (`getHrPreJoiner`) leaves `seats` absent, and the view then reads them itself.
  - Task 6 passes `{ hrms, seats: null, today }`: a JOINED view shows no seats.
  - A unit test asserts zero `seatHeadroom` calls inside a transaction, including the accepted-meanwhile edit.
- **The leaf module `pre-joiner-lock.ts` (review fix: no import cycle).**
  - It holds `lockHrPreJoiner`, `HR_PRE_JOINER_SELECT`, `HrPreJoinerRow` and `HR_PRE_JOINER_ENTITY`.
  - It also holds the shared refusals: `hrPreJoinerNotFound`, `hrPreJoinerForbidden`, `hrPreJoinerClosed`, `hrPreJoinerChanged`, `hrPreJoinerManagerInvalid`, `hrPreJoinerSiteInvalid` and `hrPreJoinerBusy` (409 `HR_REQUEST_BUSY`).
  - It imports only `@prisma/client` types and `AppError`; a unit test pins its import list.
  - Tasks 4-7 import these from `services/hr-pre-joiners/pre-joiner-lock.ts`, never from `pre-joiner.service.ts`. The service imports the checklist hooks (`pre-joiner-subject.ts`), so importing the service from Task 4's `pre-joiner-subject.ts` would close a cycle. Nothing is re-exported from the service.
  - `pre-joiner-views.ts` and `pre-joiner.service.ts` import from the leaf.
  - `pre-joiner-rules.ts` also exports the `HrPreJoinerAction` type.
- **Contention and unique collisions.** No Task 3 write owns a unique index, so any P2002 is 409 `HR_REQUEST_BUSY`, like contention. A unit `it.each` pins P2034, a nested `{ cause: { errno: 1213 } }` and P2002 on create, edit, accept and withdraw: each is 409 `HR_REQUEST_BUSY` "Someone else is changing this joiner. Try again.", rolled back, with no audit row. Any other error passes through unchanged.
- **The stubs.** `services/hr-checklists/pre-joiner-subject.ts` holds only the two stubs (`cancelHrPreJoinerRunsTx`, `syncHrPreJoinerChecklistSafely`); Task 4 adds the rest and imports the lock from `pre-joiner-lock.ts`.
- **The lists.** Joined and Withdrawn sort by `joinedAt` / `withdrawnAt` descending, then id. The cursor handles a null timestamp (NULLs last). `documentsToCheck` counts PENDING documents that are not deleted and not purged, through `hrDocumentListWhere`, with ONE `groupBy`.
- **The integration test.**
  - Windows MariaDB reports table names in lower case (`lower_case_table_names`), so the migration test compares them lower-cased.
  - The accept/withdraw race holds the pre-joiner row in a separate transaction, so both requests pass their early read and queue. That makes the test deterministic, and it fails if the FOR UPDATE is dropped.
  - A second, truly simultaneous pair checks that any refusal is a 409, never a 500. There, accept-then-withdraw is allowed to both succeed.

---

### Task 4: The checklist engine's second subject

**Concurrency (lock order), the 4a engine. Implementer: Opus. Review: Opus.**

**Files:**
- Modify: `apps/api/src/services/hr-checklists/checklist-keys.ts` (`hrChecklistPreJoinerOpenKey`), `checklist-kinds.ts` (`currentAnchor`/`currentAnchors` take `{ subjectUserId, preJoinerId }`; ONBOARDING reads `plannedJoinDate` for a pre-joiner run), `checklist-rules.ts` (`resolveHrChecklistAssignee` with `subject.id: string | null`), `run.service.ts`, `run-views.ts`, `task.service.ts`, `checklist-sync.ts`, `checklist-digest.ts`
- Replace: the Task 3 stubs in `apps/api/src/services/hr-checklists/pre-joiner-subject.ts`
- Modify: `apps/api/tests/unit/hr-checklist-*.test.ts` (new cases only; the 4a cases stay green unchanged), `apps/api/tests/integration/hr-checklists.integration.test.ts`
- Create: `apps/api/tests/unit/hr-checklist-pre-joiner.test.ts`

**Interfaces:**
- Consumes: Tasks 1 and 3 (`lockHrPreJoiner` and the shared refusals from the leaf `hr-pre-joiners/pre-joiner-lock.ts`, never from `pre-joiner.service.ts`, which imports this task's `pre-joiner-subject.ts`; `isHrPreJoinerActive` from `pre-joiner-rules.ts`); the 4a internals. Keep `pre-joiner-lock.ts` a leaf: a unit test pins its imports.
- Produces:

```ts
// checklist-keys.ts
/** "<kind>:prejoiner:<preJoinerId>", or "sha256:<hex>" of it past 191 characters (D10). */
export function hrChecklistPreJoinerOpenKey(kind: SharedHrChecklistKind, preJoinerId: string): string;
// pre-joiner-subject.ts
export type HrChecklistSubject = { kind: "user"; id: string } | { kind: "preJoiner"; id: string };
/** Exactly one of subjectUserId and preJoinerId, else throws a fixed Error("HR_CHECKLIST_SUBJECT_INVALID") (D10). */
export function hrChecklistSubjectOf(run: { subjectUserId: string | null; preJoinerId: string | null }): HrChecklistSubject;
/** D10 withdraw: every OPEN run of the pre-joiner -> CANCELLED (cancelledAt, cancelledById, cancelReason null, openKey null),
 *  auditTx hr.checklist_cancelled { runId } each. The caller holds the pre-joiner FOR UPDATE; each run is locked FOR UPDATE here. */
export async function cancelHrPreJoinerRunsTx(tx: Prisma.TransactionClient, preJoinerId: string, actorId: string, ip?: string): Promise<{ runIds: string[] }>;
/** D10 conversion, the run already FOR UPDATE: subject to the user, open key re-keyed, anchor = joinDate and open tasks re-dated
 *  (lastRemindedOn reset), unassigned open EMPLOYEE tasks -> userId (AUTO); auditTx hr.checklist_moved { runId }. Returns new assignee ids. */
export async function moveHrChecklistRunToUserTx(tx: Prisma.TransactionClient, runId: string, preJoinerId: string, userId: string, joinDate: string, actorId: string): Promise<{ assigneeIds: string[] }>; // as built (Task 4 review): takes the run lock itself
/** D11. Per OPEN run of the pre-joiner, its own READ COMMITTED tx: pre-joiner LOCK IN SHARE MODE first, then the run FOR UPDATE, then
 *  the 4a re-date (plannedJoinDate) and AUTO manager follow (the pre-joiner's managerId). System audit rows as 4a. Notices after each commit. */
export async function syncHrPreJoinerChecklist(preJoinerId: string): Promise<{ runs: number; redated: number; reassigned: number }>;
/** Never throws; logs `[hr-checklist-sync] <id>: <code>`. Callers call it after their own commit. */
export async function syncHrPreJoinerChecklistSafely(preJoinerId: string): Promise<void>;
// run.service.ts: the input's subject becomes a union
export async function startHrChecklistRunTx(
  tx: Prisma.TransactionClient,
  input: { templateId: string; kind: SharedHrChecklistKind; subject: HrChecklistSubject; anchorDate: string; actorId: string; ip?: string; recheck?: { today: string } }
): Promise<{ runId: string; assigneeIds: string[] }>;
```

  `startHrChecklistRunTx` with a pre-joiner subject:
  - the caller MUST already hold the pre-joiner row lock (D13);
  - then the template `LOCK IN SHARE MODE`, then the actor's User row `LOCK IN SHARE MODE`;
  - `recheck`: the pre-joiner is active (`isHrPreJoinerActive`, else 409 `HR_PRE_JOINER_CLOSED`), and the anchor is `plannedJoinDate` inside the window;
  - assignees through `resolveHrChecklistAssignee(task, { id: null, managerId: preJoiner.managerId }, active)`;
  - `preJoinerId` set, `subjectUserId` null, `openKey` from `hrChecklistPreJoinerOpenKey`.

  `startHrChecklistRun` (the route service):
  - parses the two-subject schema. For a pre-joiner it checks `hr:view` (else 404 `HR_PRE_JOINER_NOT_FOUND`) and the pre-joiner's existence, takes `lockHrPreJoiner(tx, id, "share")` FIRST in its transaction, then calls the core;
  - for a user, nothing changes.

  The rest of the engine reads the subject only through `hrChecklistSubjectOf`:
  - **views:** `HrChecklistSubjectRef` (pre-joiner: its name, `avatarUrl` null, `active = isHrPreJoinerActive`, `preJoiner: true`), batched with one pre-joiner read;
  - **D9 document state:** on-file documents by `preJoinerId` for a pre-joiner run;
  - **task rules:** no own-run check for a pre-joiner run; every `assigneeId` on an EMPLOYEE task of a pre-joiner run is 422 `HR_CHECKLIST_ASSIGNEE_EMPLOYEE_TASK`;
  - **reopen of a DONE pre-joiner run:** re-sets the pre-joiner open key, and a P2002 is `HR_CHECKLIST_RUN_EXISTS`. The post-commit resync calls `syncHrPreJoinerChecklistSafely`;
  - **My tasks, Unassigned and the digest:** a pre-joiner run counts while `isHrPreJoinerActive`;
  - **reconcile:** includes pre-joiner runs and repairs them in the D11 order (pre-joiner S, then run X).

- [ ] **Step 1: Write the failing tests** `hr-checklist-pre-joiner.test.ts` (world helper):

```ts
it("HR starts Standard joining for pre-joiner Asha: due dates from her planned date, the manager assigned, EMPLOYEE tasks unassigned in the HR queue, one audit row");
it("a second start for her is 409 HR_CHECKLIST_RUN_EXISTS; a start for a WITHDRAWN or JOINED pre-joiner is 409 HR_PRE_JOINER_CLOSED; a planned date 31 days ago is HR_CHECKLIST_ANCHOR_PAST");
it("the start locks the pre-joiner LOCK IN SHARE MODE before the template, and never a User row FOR UPDATE (D13)");
it("the pre-joiner and user open keys never collide, and a 191-plus key is hashed");
it("an EMPLOYEE task of a pre-joiner run cannot be given to anyone (null included); HR completes and skips it with hr:manage");
it("the run and unassigned views show the pre-joiner as subject with preJoiner true and no avatar; no personal email or phone anywhere in the JSON");
it("a PAN task on a pre-joiner run reads her pre-joiner documents: missing, uploaded, then verified");
it("a planned date moved 14 days moves her open tasks; DONE ones keep theirs; a manager change moves the AUTO manager tasks (Review Focus 3)");
it("the pre-joiner sync locks the pre-joiner LOCK IN SHARE MODE before the run FOR UPDATE");
it("reconcile repairs a pre-joiner run whose hook was missed");
it("withdrawing cancels her open run; its tasks leave the manager's My tasks, the Unassigned list and the digest (Review Focus 3)");
it("moveHrChecklistRunToUserTx re-owns the run, re-keys it, re-dates the open tasks to the join date, gives the open unassigned EMPLOYEE tasks to the new user, keeps DONE tasks as they were, and audits hr.checklist_moved");
it("hrChecklistSubjectOf throws on a run with both subjects or neither");
```

  Integration:

```ts
it("two starts for the same pre-joiner at once leave one OPEN run; the loser gets 409 HR_CHECKLIST_RUN_EXISTS or HR_REQUEST_BUSY");
it("a pre-joiner edit moving the planned date while HR completes one of her tasks on real MySQL ends consistent with no deadlock");
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/api -- tests/unit/hr-checklist-pre-joiner.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** to the Interfaces. Update the header comments of `checklist-kinds.ts`, `run.service.ts` and `checklist-sync.ts`: the second subject, and the pre-joiner-first lock order (D13). Remove the "4b adds the pre-joiner form" notes, now that 4b has added it.

- [ ] **Step 4: Run the tests to verify they pass, plus every 4a neighbour**

Run: `npm run test -w apps/api -- tests/unit/hr-checklist-pre-joiner.test.ts && npm run test -w apps/api -- hr-checklist && npm run test:integration -w apps/api -- tests/integration/hr-checklists.integration.test.ts && npm run lint -w apps/api && npm run lint:promises`
Expected: PASS; exit 0; every 4a test green without edits to its existing cases.

**Implementation notes (Task 4, as built):**
- **Where the subject helper lives (no import cycle).** `HrChecklistSubject` and `hrChecklistSubjectOf` are defined in the leaf `checklist-keys.ts` (beside `hrChecklistPreJoinerOpenKey` and a small `hrChecklistSubjectOpenKey(kind, subject)`), and `pre-joiner-subject.ts` re-exports them. `run.service.ts`, `checklist-sync.ts` and `task.service.ts` need the subject, and `pre-joiner-subject.ts` imports `run.service.ts` and `checklist-sync.ts`; defining it in `pre-joiner-subject.ts` would close a cycle.
- **The pre-joiner sync lives in `checklist-sync.ts`.** `syncHrPreJoinerChecklist` and `syncHrPreJoinerChecklistSafely` share the private per-run `syncRun` (the re-date and the manager follow) with the user form, so they are defined there and re-exported by `pre-joiner-subject.ts` with the Task 3 signatures. `syncRun(runId, preJoinerId)` takes the pre-joiner row LOCK IN SHARE MODE first, then the run FOR UPDATE, and leaves alone a run that is no longer OPEN or no longer that pre-joiner's (a conversion moved it meanwhile). The user form is byte-for-byte the 4a order (run FOR UPDATE, then the User row shared).
- **`startHrChecklistRunTx` still takes the 4a form.** The input is `{ subject: HrChecklistSubject }` OR the 4a `{ subjectUserId }`, which means `{ kind: "user" }`. The 4a integration test and any 4a caller stay unchanged. A pre-joiner subject: the caller holds the pre-joiner lock; the core then takes the template S, the actor's User row S, and re-reads the pre-joiner (never its personal email or phone). With `recheck`, a pre-joiner that is not OFFERED or ACCEPTED is 409 `HR_PRE_JOINER_CLOSED` and the anchor is its `plannedJoinDate` within the window.
- **The pre-joiner start's order of answers.** The template checks come first, as for a user (404 not found, 422 kind unavailable, 409 archived, then the module), then the pre-joiner: no `hr:view` or an unknown id is 404 `HR_PRE_JOINER_NOT_FOUND`, WITHDRAWN or JOINED is 409 `HR_PRE_JOINER_CLOSED`, and a planned date more than 30 days past is 422 `HR_CHECKLIST_ANCHOR_PAST`. All of these are checked again under the lock.
- **Reads never throw on a malformed row.** The views, the task actions' reopen and resync, the digest and the reconcile read the subject with a non-throwing rule: a pre-joiner's run has `subjectUserId` null and a `preJoinerId`; anything else is read as a user's run, as 4a did. That way one bad row never breaks a list or a task action. The throwing `hrChecklistSubjectOf` guards the write that must never half-happen: `moveHrChecklistRunToUserTx`.
- **"Active" subject in the lists.** My tasks and the digest already dropped an inactive subject's runs; a pre-joiner's run now counts there only while OFFERED or ACCEPTED (one batched read). HR's Unassigned list drops a WITHDRAWN or JOINED pre-joiner's runs the same way. User runs in the Unassigned list are unchanged: 4a never filtered them by subject.
- **Views.** `HR_CHECKLIST_RUN_SELECT` includes `preJoinerId`. `loadHrChecklistLookups` items take an optional `preJoinerId`, and the function takes an optional fifth argument `extraPreJoiners`. The lookups carry `preJoiners` (id, name, status only). The D9 document state of a pre-joiner's task is read with a second, separate `hrDocument` query on `preJoinerId`, so the user query is unchanged.
- **`moveHrChecklistRunToUserTx(tx, runId, preJoinerId, userId, joinDate, actorId)`** (signature changed by the Task 4 review). The caller holds the pre-joiner FOR UPDATE; the function takes the run FOR UPDATE itself (D13: pre-joiner, then run). An unknown run is 404 `HR_CHECKLIST_RUN_NOT_FOUND`. A run that is not a pre-joiner's, or is another pre-joiner's, throws `Error("HR_CHECKLIST_SUBJECT_INVALID")`. A CANCELLED run is 409 `HR_CHECKLIST_RUN_CLOSED` and is never moved.
  - **OPEN:** re-owned, re-keyed to the user's open key, re-dated to the join date, and the open unassigned EMPLOYEE tasks become the user's. `lastRemindedOn` is reset only on the tasks it re-dates or gives a new owner (the 4a sync rule), not on every open task.
  - **DONE:** only re-owned: `subjectUserId` set, `preJoinerId` cleared, `openKey` stays null, no re-dating, no task changes. That way conversion never needs a second ONBOARDING run for someone whose checklist was already finished.
  - Both audit `hr.checklist_moved` with the actor id and `{ runId }`. The result is `[userId]` when at least one EMPLOYEE task became the user's, else `[]` (always `[]` for DONE).
- **Reopen on a closed pre-joiner (Task 4 review).** Reopening a DONE or SKIPPED task on a pre-joiner's run first does a plain read (no lock, so D13 is never reversed) of the pre-joiner's status inside the run-locked transaction. A missing, WITHDRAWN or JOINED pre-joiner is 409 `HR_PRE_JOINER_CLOSED`, and nothing is written. The check covers every reopen of a closed task, not only the one that reopens a DONE run, because the task view's `can.reopen` is false for an inactive pre-joiner subject and the action must agree with the view.
- **Only ONBOARDING for a pre-joiner (Task 4 review).** The pre-joiner start refuses any other kind with 422 `HR_CHECKLIST_KIND_UNAVAILABLE`, even one that is live and startable. The unit test fakes a live OFFBOARDING spec to prove it.
- **A run whose pre-joiner row is gone (Task 4 review).** The sync's pre-joiner lock is a raw `LOCK IN SHARE MODE` on the id plus a plain existence read. A missing row returns null and the run is skipped quietly, as the user form does, so the daily reconcile never logs `HR_PRE_JOINER_NOT_FOUND`.
- **`cancelHrPreJoinerRunsTx`** locks each OPEN run FOR UPDATE in id order (the caller holds the pre-joiner FOR UPDATE), re-reads it, and skips one closed or moved meanwhile.
- **Test harness edits (no existing case changed).**
  - `tests/helpers/hr-checklist-fixtures.ts#addRun` takes `preJoinerId` (with the pre-joiner open key); `subjectUserId` became optional.
  - In `hr-checklists.integration.test.ts`, the two identical `watched` helpers moved to file scope. That fixes a sonarjs `no-identical-functions` error that was already in the file. `seats.service` is mocked, because the pre-joiner edit reads the seats from the control plane.
- **Pinned.** `hr-checklist-pre-joiner.test.ts` has 25 cases: the 13 planned, plus the recheck under the lock, the reopen of a DONE pre-joiner run (pre-joiner key restored, then the pre-joiner resync), a run moved meanwhile left alone by the sync, the leftover OPEN run on a WITHDRAWN pre-joiner, the cancel leaving other runs alone, and from the review: the DONE move (re-own only), the move's refusals (CANCELLED, a user's run, another pre-joiner's run), the reopen refused for WITHDRAWN and for JOINED (with `can.reopen` false) and allowed for OFFERED, the ONBOARDING-only start, and the quiet reconcile skip of a missing pre-joiner. The integration file has the two planned races, and the second also runs five truly simultaneous edit-versus-Done rounds.

---

### Task 5: Pre-joiner documents (the null-owner guard and the 3a carry-overs)

**Security (document access), concurrency. Implementer: Opus. Review: Opus.**

**Files:**
- Modify: `apps/api/src/services/hr-documents/document-access.ts` (D12: `userId: string | null`; self hidden on null; `isSubject` false on null; `requestPurge` false for a pre-joiner document; the header table gains a "pre-joiner document" note)
- Modify: `apps/api/src/services/hr-documents/document.service.ts` (the owner union, the pre-joiner lock in `lockActionTarget`, the two new entry points, `moveHrPreJoinerDocumentsTx`, `hrDocumentPurgeTarget`'s refusal)
- Modify: `apps/api/tests/unit/hr-document-access.test.ts` (or its 3a name) and the 3a document service tests (new cases only)
- Create: `apps/api/tests/unit/hr-pre-joiner-documents.test.ts`; modify `apps/api/tests/integration/hr-pre-joiners.integration.test.ts`

**Interfaces:**
- Consumes: Tasks 1 and 3 (`lockHrPreJoiner`, `hrPreJoinerClosed`, `hrPreJoinerNotFound` from `hr-pre-joiners/pre-joiner-lock.ts`; `hrPreJoinerTransition` from `pre-joiner-rules.ts`); every 3a helper (`assertTypeAllows`, `checkHrUpload`, `assertUploadIsClean`, `normaliseHrUpload`, `writeHrDocumentFile`, `removeHrDocumentFile`, `lockHrDocumentTypeForUpload`, `assertHrStorageRoom`, `committedView`).
- Produces (`document.service.ts`):

```ts
export type HrDocumentOwner = { kind: "user"; id: string } | { kind: "preJoiner"; id: string };
/** userId -> user; else preJoinerId -> preJoiner; else null (a policy file: never served here). */
export function hrDocumentOwnerOf(row: { userId: string | null; preJoinerId: string | null }): HrDocumentOwner | null;
/** hr:view (404 HR_PRE_JOINER_NOT_FOUND otherwise, the same as unknown). The pre-joiner's documents, not deleted (includeDeleted "true" for
 *  hr:manage), never purged, hrDocumentListWhere applied; newest first, at most 200. No module gate. */
export async function listHrPreJoinerDocuments(actor: HrActor, preJoinerId: string, query: unknown): Promise<HrDocumentView[]>;
/** The 3a upload steps via "hr" with the pre-joiner as owner: hr:manage + hr:view; onboarding AND documents on; the pre-joiner OFFERED/ACCEPTED
 *  (409 HR_PRE_JOINER_CLOSED, re-checked under the lock). Lock order: type S, then the pre-joiner FOR UPDATE, then the actor's User row FOR UPDATE.
 *  The duplicate check is on (preJoinerId, typeId, sha256). Audit hr.document_uploaded { preJoinerId, documentId }. */
export async function uploadHrPreJoinerDocument(actor: HrActor, preJoinerId: string, upload: HrDocumentUpload): Promise<HrDocumentView>;
/** Conversion (Task 6), the pre-joiner already FOR UPDATE: every row of the pre-joiner (deleted ones too) -> userId = userId, preJoinerId = null.
 *  Returns the count. Never touches the bytes (the AAD is the document id, 3a D12). */
export async function moveHrPreJoinerDocumentsTx(tx: Prisma.TransactionClient, preJoinerId: string, userId: string): Promise<number>;
```

  The existing verify, reject, delete and download work on a pre-joiner document through its owner:
  - verify and reject also need the pre-joiner OFFERED or ACCEPTED (409 `HR_PRE_JOINER_CLOSED`) and send no decision notice;
  - download audits `{ preJoinerId, documentId }`;
  - `hrDocumentPurgeTarget` on one is 409 `HR_DOCUMENT_NOT_JOINED`.

- [ ] **Step 1: Write the failing tests**
  - In the 3a access test:

```ts
it("a document with no user owner is hidden via self, and isSubject is never true for it (the 4b carry-over)");
it("a pre-joiner document follows the 3a visibility table via hr: MEDICAL hidden without hr:documents:sensitive, restricted locked, open otherwise");
it("requestPurge is false for a pre-joiner document");
```

  - `hr-pre-joiner-documents.test.ts` (world helper):

```ts
it("HR uploads Asha's PAN card to her pre-joiner record; the audit carries preJoinerId and documentId only");
it("a second HR person verifies it; the uploader gets 403 HR_DOCUMENT_SELF_CHECK (S5); no decision notice is sent");
it("an upload or a verify on a WITHDRAWN or JOINED pre-joiner is 409 HR_PRE_JOINER_CLOSED; delete and download still work");
it("an upload needs documents and onboarding switched on");
it("the duplicate check is per pre-joiner: the same file for two pre-joiners is fine, twice for one is 409 HR_DOCUMENT_DUPLICATE");
it("a purge request on a pre-joiner document is 409 HR_DOCUMENT_NOT_JOINED");
it("/profile/me never lists or serves a pre-joiner document, whoever asks (Review Focus 4)");
it("the 3a queue and the 3b expiry sweep ignore pre-joiner documents");
it("an action locks the type S, then the pre-joiner FOR UPDATE, then the actor; a document moved meanwhile is 409 HR_REQUEST_BUSY");
it("moveHrPreJoinerDocumentsTx re-owns every row, deleted ones included, and the moved file still downloads (same AAD)");
it("every 3a user-document test still passes unchanged");
```

  - Integration:

```ts
it("an upload racing a conversion on real MySQL either lands and is moved, or is refused with HR_PRE_JOINER_CLOSED; no row is left on a joined pre-joiner (Review Focus 1)");
```

  Write this test after Task 6 lands, or mark it `it.todo` here and fill it in during Task 6.

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/api -- tests/unit/hr-pre-joiner-documents.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** to the Interfaces. Keep each new path a thin wrapper over the 3a internals with an owner parameter, so the ratchet stays at 672. Update `document.service.ts`'s and `document-access.ts`'s header comments. The "(4b pre-joiners)" notes become the rule as built.

- [ ] **Step 4: Run the tests to verify they pass, plus every 3a and 3b document neighbour**

Run: `npm run test -w apps/api -- tests/unit/hr-pre-joiner-documents.test.ts && npm run test -w apps/api -- hr-document hr-policy && npm run test:integration -w apps/api -- tests/integration/hr-documents.integration.test.ts && npm run lint -w apps/api && npm run lint:promises`
Expected: PASS; exit 0.

**Implementation notes (Task 5, as built):**
- **The null-owner guard is one exported helper.** `document-access.ts#isHrDocumentSubject(viewerId, doc)` is false when the owner is null or `""`, or the viewer id is `""`. Otherwise it is `sameUserId`. Every ownership comparison in the document code goes through it: the "self" visibility, `hrDocumentCan`'s `isSubject`, `assertMayDecide`'s S5 check, and the self-or-hr choice in download and delete. `requestPurge` also needs `doc.userId !== null`.
- **Who owns a row.** `hrDocumentOwnerOf` checks `userId` first, then `preJoinerId`; a row with neither is null. A row naming both belongs to the user. The 3a policy files have neither, so they stay the 404 on every per-document route, as before.
- **The upload, in order** (the D4 write pattern of Task 3):
  1. `hr:manage` AND `hr:view`, else 403 `HR_PRE_JOINER_FORBIDDEN`;
  2. the strict upload fields;
  3. `assertHrmsModuleEnabled("onboarding")`, then `("documents")` (the second returns the quota);
  4. the canonical actor id (an unknown actor is 403 `HR_PRE_JOINER_FORBIDDEN`);
  5. the pre-joiner as a plain read: 404 `HR_PRE_JOINER_NOT_FOUND`, or 409 `HR_PRE_JOINER_CLOSED`;
  6. the 3a steps 4-10.

  `uploadHrDocument` and `uploadHrPreJoinerDocument` share those steps (`storeHrUpload`, with an `UploadTarget` carrying the owner and its lock callback). The user path's queries and locks are byte-for-byte the same as 3a's.
- **The list.** Without `hr:view`, the answer is 404 `HR_PRE_JOINER_NOT_FOUND`, the same as an unknown id. It filters `preJoinerId = id AND userId IS NULL`, so a moved row, or a malformed row that names a user, is never listed as the pre-joiner's.
- **`buildHrDocumentViews` now builds pre-joiner rows.** Before, it dropped any row with no `userId`. For a pre-joiner row, `BuiltView.subject` is `{ id: preJoinerId, name, avatarUrl: null }` ("Former joiner" if the row is gone). The names come from ONE `hrPreJoiner` read (id and name only, never the personal email or phone). That read is issued only when a pre-joiner row is present, so the 3a lists make exactly the queries they made before. The 3a queue (`userId: { not: null }`) and the 3b Expiring view and sweep (`userId IN` active humans) still never read pre-joiner rows.
- **Verify and reject, in order:** hidden is 404, locked is 403, no `hr:manage` is 403, the uploader is 403 `HR_DOCUMENT_SELF_CHECK`, already decided or deleted is 409. Then, for a pre-joiner's document, a plain read of the pre-joiner: 409 `HR_PRE_JOINER_CLOSED`, or 404 `HR_PRE_JOINER_NOT_FOUND` when the row is gone. Then the documents module. So nothing about a hidden document is ever said.
- **Under the lock:** the type S, then `lockHrPreJoiner(tx, id, "update")`, then `lockProfileSubject(tx, actorId)`, then the re-read. A changed owner (a conversion moved the row) is checked FIRST and answers 409 `HR_REQUEST_BUSY`. Only then, for verify and reject, is the status read under the lock checked (409 `HR_PRE_JOINER_CLOSED`).
- **Decision notices.** `noticeHrDocumentDecided` is called only when the owner read under the lock is a user.
- **Purge.** `hrDocumentPurgeTarget` refuses a pre-joiner's document with 409 `HR_DOCUMENT_NOT_JOINED`. That check comes AFTER the hidden (404), locked (403) and no-`hr:manage` (403) answers. `requestHrDocumentPurge` therefore refuses it before the engine runs, and no change request is written.
- **`moveHrPreJoinerDocumentsTx`** is `updateMany WHERE preJoinerId = P AND userId IS NULL SET userId = U, preJoinerId = NULL`.
  - It moves deleted AND purged rows: both are still the person's record.
  - The `userId IS NULL` guard means a malformed row that already names a user is never moved from one account to another.
  - It writes no audit row; Task 6's `hr.pre_joiner_converted` carries the count.
  - The file AAD and the wrapped-key AAD are `orgId|HrDocument|<document id>|...` (`document-store.ts`) and name no owner, so the move needs no re-encryption. The unit and integration tests download a moved file to prove it.
- **The quota is unchanged.** `hrDocumentUsageBytes` already sums every row. A pre-joiner upload has no self-upload cap (`selfUploaderId` null).
- **Tests.**
  - `hr-document-access.test.ts`: 3 new cases.
  - `hr-pre-joiner-documents.test.ts`: 16 cases. Beyond the planned ones: the status re-checked under the lock (a withdraw or a join committed after the early read), the key gates and the 404s, the list filters, the quota, `hrDocumentOwnerOf`, and a user document's audit shape and notice.
  - No existing case was edited.
  - Each guard was mutation-checked by removing it: the `requestPurge` null guard, the null-owner subject guard, the status check under the lock, and the owner-changed check. Each removal fails a test.
- **Integration.** `hr-pre-joiners.integration.test.ts` gains two races:
  - "an upload racing a conversion": the conversion holds the pre-joiner, so the upload queues, sees JOINED and is 409 `HR_PRE_JOINER_CLOSED`, and its file is removed. Or the upload lands first and is moved, and the moved file still decrypts. Plus three truly simultaneous rounds.
  - "a decision on a document a conversion moved while it waited is 409 HR_REQUEST_BUSY". It writes nothing; a retry then verifies the moved row as the new account's.

  Task 6 has not landed, so the conversion here is a stand-in with the same locks and writes: the pre-joiner FOR UPDATE, `moveHrPreJoinerDocumentsTx`, then JOINED. An `it.todo` asks Task 6 to repeat the upload race against the real `convertHrPreJoiner`.
- **No routes.** The pre-joiner document routes (`GET`/`POST /pre-joiners/:id/documents`) are Task 7's.
- **Task 5 review fixes.**
  - **Delete with the pre-joiner row gone.** Delete works in any pre-joiner status (D12), so it no longer reads the status. It takes the same `SELECT id FROM HrPreJoiner WHERE id = ? FOR UPDATE` statement, so the lock order is unchanged, and it soft-deletes even when the pre-joiner row is gone. Verify and reject are unchanged: they still go through `lockHrPreJoiner`, so a missing row is 404 `HR_PRE_JOINER_NOT_FOUND`.
  - **`sameOwner` matches ids the way the collation does.** It now uses `sameUserId` with the null/empty guard. Another spelling of the same pre-joiner id is not a move; a really different owner is still 409 `HR_REQUEST_BUSY`.
  - Both are pinned in `hr-pre-joiner-documents.test.ts`, which now has 18 cases. The collation case was mutation-checked: going back to strict `===` fails it.
  - D13's chain now names the `HrDocumentType` S lock and when User rows are locked FOR UPDATE. Task 6 has a note on inserting the user before moving the run. Task 10 Step 7 carries the phase 6 audit-history join.

---

### Task 6: Conversion

**Concurrency (exactly once), auth (account creation), seats. Implementer: Opus. Review: Opus.**

**Files:**
- Create: `apps/api/src/services/hr-pre-joiners/pre-joiner-convert.ts`
- Create: `apps/api/tests/unit/hr-pre-joiner-convert.test.ts`; modify `apps/api/tests/integration/hr-pre-joiners.integration.test.ts` (and fill in Task 5's upload-race case)

**Interfaces:**
- Consumes:
  - Task 2: `prepareUserCreate`, `insertUserTx`, `finishUserCreate`;
  - Task 3: `lockHrPreJoiner` and the shared refusals (`hrPreJoinerChanged`, `hrPreJoinerClosed`, `hrPreJoinerManagerInvalid`, `hrPreJoinerSiteInvalid`, `hrPreJoinerBusy`, `hrPreJoinerNotFound`) from `pre-joiner-lock.ts`, `hrPreJoinerConvertDateAllowed` from `pre-joiner-rules.ts`, `hrPreJoinerViewOf` (pass `{ hrms, seats: null, today }` inside the transaction) from `pre-joiner-views.ts`;
  - Task 4: `startHrChecklistRunTx`, `moveHrChecklistRunToUserTx`, `hrChecklistPreJoinerOpenKey`, `noticeHrChecklistAssigned`;
  - Task 5: `moveHrPreJoinerDocumentsTx`;
  - `HR_TX_OPTIONS`, `isHrLockContention`, `runInBackground`.
- Produces:

```ts
/** D8, D9. Gates (hr:manage + hr:view, onboarding on) -> hrPreJoinerConvertSchema -> early read and D8 checks -> template choice ->
 *  prepareUserCreate(actor, { name, email: workEmail, role: "EMPLOYEE", managerId, designation, department, employeeCode, phoneNumber: workPhone,
 *  joinDate, siteId, employmentType }, { allowedRoles: ["EMPLOYEE"], credential: "set-password-link" }) with its codes mapped:
 *    USER_EMAIL_TAKEN | USER_EMAIL_DELETED -> 409 HR_PRE_JOINER_EMAIL_TAKEN; USER_EMPLOYEE_CODE_TAKEN -> 409 HR_PRE_JOINER_CODE_TAKEN;
 *    USER_SEAT_LIMIT -> 402 HR_PRE_JOINER_NO_SEAT; USER_SITE_INVALID -> 422 HR_PRE_JOINER_SITE_INVALID; a manager refusal -> 422 HR_PRE_JOINER_MANAGER_INVALID;
 *    a profile-field refusal -> 422 HR_PRE_JOINER_CODE_INVALID "Enter an employee ID of 1 to 64 characters."
 *  -> the D9 transaction -> after commit: finishUserCreate, then runInBackground(noticeHrChecklistAssigned("ONBOARDING", assignees)). */
export async function convertHrPreJoiner(actor: HrActor, preJoinerId: string, body: unknown): Promise<HrPreJoinerConvertResult>;
/** D8: the template auto-start uses when the body names none: STANDARD_JOINING if not archived, else the first non-archived ONBOARDING
 *  template by name, else null. A plain read; the start re-checks archived under the template's share lock. */
export async function defaultHrJoiningTemplateId(db: Prisma.TransactionClient): Promise<string | null>;
```

- [ ] **Step 1: Write the failing tests** `hr-pre-joiner-convert.test.ts` (world helper; `getHrmsStatus` and `seatHeadroom` mocked; the mail and `issueSetPasswordLink` spied):

```ts
it("HR converts ACCEPTED Asha: one EMPLOYEE account with her name, manager, site, employment type and join date; JOINED with userId; personal email and phone cleared on the pre-joiner and the personal email on her profile");
it("her documents (deleted ones too) and her open run move to the account; the run is re-dated to the actual join date; her unassigned EMPLOYEE tasks become hers and she gets one in-app notice");
it("with no open run, conversion starts Standard joining on the account (checklistStarted true); with it archived, the next template by name; with none, no run");
it("a templateId while a run is open is 422 HR_PRE_JOINER_HAS_CHECKLIST");
it("the work email gets one user.invite mail with a set-password link, marked sensitive; HR's answer carries no password (D7)");
it("an OFFERED pre-joiner is 409 HR_PRE_JOINER_NOT_ACCEPTED; a JOINED or WITHDRAWN one is HR_PRE_JOINER_CLOSED");
it("a join date 31 days away is 422 HR_PRE_JOINER_JOIN_DATE_RANGE");
it("no seat (402 HR_PRE_JOINER_NO_SEAT), a taken work email, a taken employee ID and a deactivated manager each write NOTHING: no user, no document moved, the run and the pre-joiner unchanged (Review Focus 2)");
it("no refusal message quotes the work email or the employee ID");
it("an ADMIN without hr:* gets 403; an HR user converts without users:manage; the account holds EMPLOYEE only");
it("onboarding switched off: 403 HRMS_MODULE_OFF");
it("the transaction locks the pre-joiner FOR UPDATE first, then the template or run, and never an existing User row FOR UPDATE (D13)");
it("a P2002 on the user email index maps to HR_PRE_JOINER_EMAIL_TAKEN, on the open-key index to HR_CHECKLIST_RUN_EXISTS, and on any other index to HR_REQUEST_BUSY");
it("a failed invite mail or seat sync after the commit still answers 200 with inviteEmail.sent false");
it("the audit rows are hr.pre_joiner_converted with ids and counts, user.created, and hr.checklist_moved or hr.checklist_started: no name, email, phone or date");
```

  Integration (real MySQL):

```ts
it("two conversions of Asha at once give one account and one JOINED row; the loser gets 409 HR_PRE_JOINER_CHANGED or HR_REQUEST_BUSY (Review Focus 1)");
it("a convert racing a withdraw: exactly one wins, and the other answers 409");
it("two pre-joiners converted at once with the same work email: one account; the other gets 409 HR_PRE_JOINER_EMAIL_TAKEN or HR_REQUEST_BUSY and keeps its documents");
it("a conversion racing a task completion on her run ends consistent with no deadlock");
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/api -- tests/unit/hr-pre-joiner-convert.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** to the Interfaces. The header states D8 and D9 step by step, the D13 lock order, and the post-commit rule. Keep each step a small function so the ratchet stays at 672.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm run test -w apps/api -- tests/unit/hr-pre-joiner-convert.test.ts tests/unit/hr-pre-joiners.test.ts tests/unit/hr-pre-joiner-documents.test.ts tests/unit/hr-checklist-pre-joiner.test.ts tests/unit/user-create.service.test.ts && npm run test:integration -w apps/api -- tests/integration/hr-pre-joiners.integration.test.ts && npm run lint -w apps/api && npm run lint:promises`
Expected: PASS; exit 0.

**Implementer notes (from the Task 2 review):**
- **The insert's errors arrive as `USER_*` codes, not raw P2002s.** `insertUserTx` already maps a P2002 on `User_email_key` to `USER_EMAIL_TAKEN` and one on `User_employeeCode_key` to `USER_EMPLOYEE_CODE_TAKEN` (409s whose text quotes the input). So the D9 P2002 mapping for the user indexes is a CODE mapping inside the transaction's catch: `USER_EMAIL_TAKEN` (and `USER_EMAIL_DELETED`) → `HR_PRE_JOINER_EMAIL_TAKEN`, `USER_EMPLOYEE_CODE_TAKEN` → `HR_PRE_JOINER_CODE_TAKEN`. Never relay the `USER_*` message.
- **Call `insertUserTx(tx, prepared, actorId, { strictIndex: true })`.** Without it, a P2002 that names no index while an employee code was sent becomes the employee-code 409 (POST /users' old rule). For conversion that guess is wrong: with `strictIndex` the raw P2002 is rethrown, and D9 maps it to 409 `HR_REQUEST_BUSY` (an unknown index is contention, not a taken code). Only a P2002 that names `HrChecklistRun_openKey_key` maps to `HR_CHECKLIST_RUN_EXISTS`.
- Pass `allowedRoles: ["EMPLOYEE"]` (the option is required) and no `password`: with `credential: "set-password-link"`, a typed password is 422 `USER_PASSWORD_NOT_ALLOWED`.
- `finishUserCreate`'s `welcomeEmail` is the invite result: `sent` maps to `inviteEmail.sent`. `status: "NOT_ATTEMPTED"` means the link, the sign-in policy or the workspace name failed before any mail was tried.

**Implementer notes (from the Task 3 review): the status under the lock (resolves D3 vs D9).** D3 says a write on a JOINED pre-joiner is CLOSED, and D9 says the loser of a double click is CHANGED. Both hold, by when the status was read:
- **Before the transaction.** The early read is JOINED or WITHDRAWN: 409 `HR_PRE_JOINER_CLOSED`. It is OFFERED: 409 `HR_PRE_JOINER_NOT_ACCEPTED`.
- **Under the lock.** The pre-joiner is re-read under `lockHrPreJoiner(tx, id, "update")`. When the early read was ACCEPTED and the locked read is anything else, the answer is 409 `HR_PRE_JOINER_CHANGED`. That covers JOINED by a concurrent conversion and WITHDRAWN by a concurrent withdraw. It is the same rule as Task 3's "what changed means": the status moved after the caller's read. Check `current !== expected` BEFORE consulting the transition table, which would say "closed" for JOINED.
- **The tests.** The double-click race test asserts `HR_PRE_JOINER_CHANGED` (or `HR_REQUEST_BUSY`) for the loser, never CLOSED. A unit case converts a record whose early read was already JOINED and asserts CLOSED.
- **Seats.** Pass `{ hrms, seats: null, today }` to `hrPreJoinerViewOf` inside the transaction: the result is JOINED, and the control plane is never called under the lock. `prepareUserCreate`'s seat check runs before the transaction.

**Implementer note (from the Task 4 review): which run conversion moves.** Conversion picks the pre-joiner's run in this order: the OPEN run (move it); else the most recent DONE run (move = re-own only); else (none, or only CANCELLED) auto-start per D8, then move. Never two ONBOARDING runs for one person. Call `moveHrChecklistRunToUserTx(tx, runId, preJoinerId, userId, joinDate, actorId)` while holding the pre-joiner FOR UPDATE; the function takes the run FOR UPDATE itself, so do not lock the run first. A CANCELLED run is 409 `HR_CHECKLIST_RUN_CLOSED` from the move, so never pass one.

**Implementer note (from the Task 5 review): the user insert before the run move.** D9 inserts the user (FK share locks) before the run move (run X); this is safe only because no path holds a run X and then wants a User row FOR UPDATE — keep it that way.

**Implementation notes (Task 6, as built):**
- **The order of the early answers** (no write, D9 step 1): the keys (403 `HR_PRE_JOINER_FORBIDDEN`); the strict parse; `assertHrmsModuleEnabled("onboarding")`; the early read (404, then JOINED/WITHDRAWN 409 `HR_PRE_JOINER_CLOSED`, then OFFERED 409 `HR_PRE_JOINER_NOT_ACCEPTED`); the canonical actor id; the join-date window; the saved manager (an active HUMAN, `HR_CHECKLIST_ACTIVE_HUMAN_WHERE`, so an agent is refused too, which `assertValidManager` alone would allow) and site; the body's `templateId`; the employee ID's and work phone's CSV rules; then `prepareUserCreate` (the seat read from the control plane happens here, never under a lock).
- **A new refusal: 422 `HR_PRE_JOINER_PHONE_INVALID`** "Enter the work phone with its country code, for example +91 98765 43210." The shared `workPhone` pattern accepts a number without a country code, and the account's phone rule (`normalizePhoneNumber`, E.164) refuses it with a 422 that has no code. Answering that with `HR_PRE_JOINER_CODE_INVALID`'s employee-ID text would be wrong, so both CSV rules are checked before `prepareUserCreate`. An uncoded 422 that still comes out of `prepareUserCreate` can then only be the manager rule (a deactivation after the early check): it maps to `HR_PRE_JOINER_MANAGER_INVALID`. `USER_JOIN_DATE_INVALID` maps to `HR_PRE_JOINER_JOIN_DATE_RANGE`. No `USER_*` text is ever relayed.
- **"Changed" under the lock covers the copied fields too.** The account is prepared from the early read. Under the pre-joiner FOR UPDATE, anything other than ACCEPTED is 409 `HR_PRE_JOINER_CHANGED` (checked first, so a double click's loser is never CLOSED), and so is a change to a field the account copies (name, designation, department, employment type, manager, site; ids compared case-insensitively) committed by an edit after the early read. Otherwise the account would be made from values HR no longer sees.
- **Which run, and `templateId`.** Under the lock: the OPEN ONBOARDING run, else the most recent DONE one (re-owned only), else a start. A body `templateId` is 422 `HR_PRE_JOINER_HAS_CHECKLIST` when the pre-joiner has an OPEN **or DONE** run (the text says "already has a joining checklist", and two runs per person are never made); a CANCELLED run does not count. It is checked early (plain read) and again under the lock. A `templateId` that is missing, not ONBOARDING, or not startable is 404 `HR_CHECKLIST_TEMPLATE_NOT_FOUND`; archived is 409 `HR_CHECKLIST_TEMPLATE_ARCHIVED` (`run.service.ts` now exports `hrChecklistTemplateArchived` so the code keeps one text). Without a `templateId`, `defaultHrJoiningTemplateId(tx)` is read INSIDE the transaction, after the pre-joiner lock and only when no run exists (a plain read; the start re-checks archived under the template's share lock).
- **A run started at conversion** is started on the pre-joiner (anchor = `joinDate`, no `recheck`: the planned date is not the anchor any more) and then moved like any other, so the audit has both `hr.checklist_started` and `hr.checklist_moved`, and the EMPLOYEE tasks reach the account through the move. The notice goes to the start's assignees plus the move's (the manager, named owners, and the account), only when there is someone to tell.
- **The profile row** is `EmployeeProfile { userId, personalEmail, updatedById: actor }`, created only when the pre-joiner had a personal email.
- **`afterCommit`** awaits `finishUserCreate` inside a try/catch as well (it never throws; the catch logs the user id and a code only), and answers `inviteEmail.sent` from its `welcomeEmail.sent`.
- **Tests.** `hr-pre-joiner-convert.test.ts`: 20 cases (the 15 planned, plus no-profile-without-personal-email, the DONE/CANCELLED run choice, the CHANGED-under-the-lock cases with nothing written, contention, and the strict schema). The world (`hr-change-world.ts`) gained `findUniqueOrThrow` (prepareUserCreate reads the role so) and the User columns' defaults (`deletedAt`, `isAgent`, `avatarUrl`) for a row created through `insertUserTx`. `hr-pre-joiners.integration.test.ts` gained the four planned races and Task 5's upload race against the real `convertHrPreJoiner` (the `it.todo` is gone); conversion's seat check and sync, the invite dispatch, its link, the workspace index and the assigned notice are mocked there. Removing the status-under-the-lock check fails one unit case and two integration races.

---

### Task 7: `/api/hr` routes, the Ask AI audit exclusion and the AI boundary

**Auth, IDOR, the AI boundary. Implementer: Opus. Review: Opus.**

**Files:**
- Create: `apps/api/src/controllers/hr-pre-joiners.controller.ts` (`hrPreJoinersRouter`)
- Modify: `apps/api/src/controllers/hrms.controller.ts` (mount `/pre-joiners`, and the header route list), `apps/api/src/controllers/hr-checklists.controller.ts` (the start route passes the two-subject body through; map `HR_PRE_JOINER_CLOSED`, `HR_PRE_JOINER_NOT_FOUND`)
- Modify: `apps/api/src/utils/hr-audit-visibility.ts` (D15)
- Modify: `apps/api/tests/unit/hr-documents-ai-boundary.test.ts`, `apps/api/tests/unit/hr-audit-visibility.test.ts`, `apps/api/tests/unit/hrms-routes.test.ts`, `apps/api/tests/unit/hr-checklists-routes.test.ts`
- Create: `apps/api/tests/unit/hr-pre-joiners-routes.test.ts`

**Interfaces:**
- Routes:
  - Every response is `no-store`.
  - A `:preJoinerId` that is not 1-191 characters gets the same 404 as not found.
  - Errors go through `hrRouteErrors("hr-pre-joiners")`.
  - Writes are rate-limited with the 4a `hrChecklistTaskRateLimit` limiter (signed-in writes, 60/min). Conversion has its own `hrPreJoinerConvertRateLimit` (10/min): it creates accounts.
  - The upload goes through `hrUploadChain` (multer memoryStorage, 10 MB).
  - Every service gets `{ id, role, permissions, ip: req.ip }`, never a body user id for the actor.

| Method and path | Gate | Service |
|---|---|---|
| `GET /pre-joiners?status=&cursor=&take=` | `HR_VIEW` | `listHrPreJoiners` |
| `GET /pre-joiners/seats` | `HR_VIEW` | `getHrSeatHeadroom` (declared before `/:preJoinerId`) |
| `GET /pre-joiners/:preJoinerId` | `HR_VIEW` | `getHrPreJoiner` |
| `POST /pre-joiners` | `HR_MANAGE` | `createHrPreJoiner` |
| `PATCH /pre-joiners/:preJoinerId` | `HR_MANAGE` | `updateHrPreJoiner` |
| `POST /pre-joiners/:preJoinerId/accept` | `HR_MANAGE` | `acceptHrPreJoiner` |
| `POST /pre-joiners/:preJoinerId/withdraw` | `HR_MANAGE` | `withdrawHrPreJoiner` |
| `POST /pre-joiners/:preJoinerId/convert` | `HR_MANAGE` | `convertHrPreJoiner` |
| `GET /pre-joiners/:preJoinerId/documents?includeDeleted=` | `HR_VIEW` | `listHrPreJoinerDocuments` |
| `POST /pre-joiners/:preJoinerId/documents` (multipart) | `HR_MANAGE` | `uploadHrPreJoinerDocument` |
| `POST /checklists` `{ templateId, preJoinerId }` | `HR_MANAGE` | `startHrChecklistRun` (4a route, the second subject) |

  Status codes by error code:
  - 404: `HR_PRE_JOINER_NOT_FOUND`;
  - 403: `HR_PRE_JOINER_FORBIDDEN`;
  - 409: `HR_PRE_JOINER_CHANGED`, `HR_PRE_JOINER_CLOSED`, `HR_PRE_JOINER_DUPLICATE`, `HR_PRE_JOINER_NOT_ACCEPTED`, `HR_PRE_JOINER_EMAIL_TAKEN`, `HR_PRE_JOINER_CODE_TAKEN`, `HR_DOCUMENT_NOT_JOINED`, `HR_REQUEST_BUSY`;
  - 422: `HR_PRE_JOINER_PLANNED_DATE_RANGE`, `HR_PRE_JOINER_JOIN_DATE_RANGE`, `HR_PRE_JOINER_MANAGER_INVALID`, `HR_PRE_JOINER_SITE_INVALID`, `HR_PRE_JOINER_HAS_CHECKLIST`, `HR_PRE_JOINER_CODE_INVALID`, and a ZodError;
  - 402: `HR_PRE_JOINER_NO_SEAT`.

- Boundary (D15):
  - `MENTIONS_HR_PRE_JOINERS = /hr-pre-joiners|HrPreJoiner|hrPreJoiner/` and the delegate pattern `/\.(hrPreJoiner)\s*\.\s*[a-zA-Z]+\s*\(/`, in both layers (by name and by import graph);
  - a case pinning that no guarded Ask AI module imports `services/user-create.service.ts`;
  - `askAiAuditExclusion` gains `{ action: { startsWith: "hr.pre_joiner_" } }` and the entity `HrPreJoiner`. `hr.checklist_moved` is already covered by `hr.checklist_`, and a test pins it.

- [x] **Step 1: Write the failing tests** `hr-pre-joiners-routes.test.ts` (router + mutable `requireAuth` mock; services mocked):

```ts
it("an EMPLOYEE and an ADMIN (no hr:*) get 403 on every pre-joiner route (Review Focus 5)");
it("HR reads, creates, edits, accepts, withdraws, uploads and converts; an hr:view-only holder reads and gets 403 on every write");
it("GET /pre-joiners/seats is not swallowed by /:preJoinerId");
it("a 192-character :preJoinerId is the 404 not-found code");
it("the actor passed to every service is req.user's id and req.ip; a body userId, actorId or createdById is 422 with HR_UNKNOWN_KEY_MESSAGE");
it("the upload goes through the 3a multipart chain: no file, a 10 MB+ file and a wrong type get the 3a fixed answers");
it("maps every HR_PRE_JOINER_* code, HR_DOCUMENT_NOT_JOINED, HR_REQUEST_BUSY and HRMS_MODULE_OFF with its status and code");
it("conversion is rate-limited at 10 a minute");
it("every response, refusals included, is Cache-Control: no-store");
```

  Also:
  - `hrms-routes.test.ts`: `it("mounts /pre-joiners, and /people/:userId and /checklists still answer")`;
  - `hr-checklists-routes.test.ts`: `it("POST /checklists passes a preJoinerId body through and maps HR_PRE_JOINER_CLOSED")`;
  - `hr-audit-visibility.test.ts`: `it("askAiAuditExclusion drops hr.pre_joiner_* actions, hr.checklist_moved and the HrPreJoiner entity")`;
  - the boundary test: the D15 cases;
  - `it("POST /users still answers 403 for an HR user without users:manage")` in `user-admin-authority.test.ts` (new case; the existing ones unchanged).

- [x] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/api -- tests/unit/hr-pre-joiners-routes.test.ts tests/unit/hrms-routes.test.ts tests/unit/hr-checklists-routes.test.ts tests/unit/hr-documents-ai-boundary.test.ts tests/unit/hr-audit-visibility.test.ts`
Expected: FAIL.

- [x] **Step 3: Implement** to the Interfaces. The existing HR routes keep their behaviour: their route tests stay green unchanged, apart from the added cases.

- [x] **Step 4: Run the tests to verify they pass**

Run: `npm run test -w apps/api -- tests/unit/hr-pre-joiners-routes.test.ts tests/unit/hrms-routes.test.ts tests/unit/hr-checklists-routes.test.ts tests/unit/hr-documents-ai-boundary.test.ts tests/unit/hr-audit-visibility.test.ts tests/unit/user-admin-authority.test.ts && npm run lint -w apps/api && npm run lint:promises`
Expected: PASS; exit 0.

**Implementation notes (Task 7, as built):**
- **Two routers, as 3a does it.** `hr-pre-joiners.controller.ts` exports `hrPreJoinersRouter` (at `/pre-joiners`) and `hrPreJoinerDocumentsRouter` (`mergeParams`, at `/pre-joiners/:preJoinerId/documents`). `hrmsRouter` mounts the document one first, like `/people/:userId/documents` before `/people`. The document router checks the mount param itself, before any gate.
- **The id check is 1-191 characters, as the plan says, not the 4a UUID rule.** A longer id is the service's own 404 `HR_PRE_JOINER_NOT_FOUND` (the leaf's `hrPreJoinerNotFound`), answered before any gate, so a caller with no `hr:*` key gets the same answer.
- **Validation codes.** The plan names none. A ZodError on the pre-joiner routes is 422 `HR_PRE_JOINER_INVALID`, with the first issue's fixed message. On the two document routes it is 3a's `HR_DOCUMENT_INVALID`, so the upload form answers exactly as 3a's does. An unknown key is always `HR_UNKNOWN_KEY_MESSAGE`. Accept takes no body: any key is refused. The list query is bounded at the route (`status`, `cursor` and `take`, one string of at most 191 characters each) and parsed exactly by the service. The documents query is `includeDeleted=true|false`.
- **Limiters.**
  - `hrPreJoinerConvertRateLimit` (10 a minute, its own `hr-pre-joiner-convert` bucket) lives in `middleware/hr-document-rate-limit.ts`, beside the others, because `keyFor` is private there. Its answer is 429 `HR_PRE_JOINER_RATE_LIMITED` "Too many conversions in a minute. Wait a moment, then try again."
  - Create, edit, accept and withdraw spend `hrChecklistTaskRateLimit`, as the plan says. Its 429 therefore reads "Too many checklist updates in a minute..." with `HR_CHECKLIST_RATE_LIMITED`. A separate bucket would need its own limiter; this one follows the plan.
  - The upload spends 3a's upload allowance through `hrUploadChain(hrDocumentUpload)` and `runHrUpload`.
  - Every limiter sits after the gate.
- **No error mapping table in the controller.** Every `HR_PRE_JOINER_*` refusal is already an `AppError` with its status, thrown by the Task 3-6 services, and it passes through unchanged. The test pins each listed code, plus Task 6's 422 `HR_PRE_JOINER_PHONE_INVALID`, `HR_CHECKLIST_RUN_EXISTS`, the template 404/409 from conversion, `HR_CURSOR_INVALID` and `HRMS_MODULE_OFF`. `hrRouteErrors("hr-pre-joiners")` turns escaped contention into 409 `HR_REQUEST_BUSY` and anything else into a 500 logged by code only.
- **`POST /checklists` needed no code change.** `hrChecklistStartSchema` has taken the second subject since Task 1, and the service since Task 4. The route already parses with it and passes the parsed body on. Only the header comment changed. The new case pins the pass-through, the both-or-neither 422, and the pre-joiner refusals.
- **D15.**
  - `askAiAuditExclusion` gains `{ action: { startsWith: "hr.pre_joiner_" } }` and `HrPreJoiner` at the end of the entity list (exported as `HR_PRE_JOINER_AUDIT_PREFIX` / `HR_PRE_JOINER_AUDIT_ENTITY`).
  - The boundary test gains six cases: by name, by import graph, `user-create.service.ts` unreachable from any guarded module, the pattern self-test, the leave-policy AI draft reaching neither, and the pre-joiner module importing no `ai-*` module.
  - Today no guarded module reaches `user-create.service.ts`.
- **Test harness edits (no existing assertion changed).**
  - `hr-audit-visibility.test.ts`: the shared `AI_HIDE_DOCS` constant gains the new prefix and entity, so the three existing exact-equality cases follow the wider exclusion.
  - `hrms-routes.test.ts`: the `document.service.js` mock gains `listHrPreJoinerDocuments` and `uploadHrPreJoinerDocument`, and the three pre-joiner service modules are mocked.
  - `user-admin-authority.test.ts`: the `requirePermission` mock can run the real gate (`realGate`, off by default), and the actor's keys became a variable (default `["users:manage"]`), so the new case sends an HR user's real keys through the real `users:manage` gate.
- **Counts.** `hr-pre-joiners-routes.test.ts` has 14 cases. There are 11 new cases across the five neighbours: hrms-routes 1, hr-checklists-routes 1, hr-audit-visibility 2, the boundary test 6, user-admin-authority 1. The Step 4 run is 120 tests in 6 files, all green; `npm run lint -w apps/api` (tsc), `npm run lint:promises` and `npx tsc --noEmit -p apps/api` exit 0; `eslint` on the five changed source files reports nothing.
- **Not run here** (the task brief limited the run to Step 4's files): the other route tests that load `hrmsRouter` (`hr-documents-routes`, `hr-policies-routes`, `hr-profile-routes`, `hr-approvals-routes`, `hr-policy-ai-draft-route`). They now load the pre-joiner controller too. Their mocks of `document.service.js` lack the two pre-joiner functions, but those are read only when a pre-joiner route is called. Task 10's full run covers them.

---

### Task 8: The web client and People > Onboarding (web)

**UI. Implementer: Sonnet. Review: Sonnet.**

**Files:**
- Modify: `apps/web/src/services/hr-api.ts` (append)
- Create: `apps/web/src/lib/hr-pre-joiners.ts` (pure)
- Create: `apps/web/src/pages/PeopleOnboarding.tsx` (`PeopleOnboardingPage`, `PeopleOnboardingPersonPage` (Task 9 fills it)), `components/people/HrPreJoinerList.tsx`, `HrPreJoinerDialog.tsx` (create and edit), `HrSeatHeadroomBanner.tsx`
- Modify: `apps/web/src/App.tsx`. The routes `people/onboarding` and `people/onboarding/:preJoinerId` sit behind `RequirePermission HR_VIEW`, with no `RequireHrms` (D18), and are declared before `people/:userId`.
- Modify: `apps/web/src/components/Sidebar.tsx`: an entry "Onboarding", `/app/people/onboarding`, `HR_VIEW`, icon `UserPlus`, `section: "People"`, `hrms: "onboarding"`, placed above "Checklists".
- Create: `apps/web/tests/unit/hr-pre-joiners.test.ts`; modify `apps/web/tests/unit/people-nav.test.ts`

**Interfaces:**
- Consumes: Task 1 shared types; Task 7 routes; `useHrmsStatus`; the 4a person picker used by `HrChecklistAssignDialog` (for the manager field); the attendance sites API the 3b policy scope uses (for the site select).
- Produces:

```ts
// services/hr-api.ts
export const hrPreJoinersKey = (status: "upcoming" | "joined" | "withdrawn") => ["hr", "pre-joiners", "list", status] as const;
export const hrPreJoinerKey = (id: string) => ["hr", "pre-joiners", "detail", id] as const;
export const hrPreJoinerDocumentsKey = (id: string, includeDeleted: boolean) => ["hr", "pre-joiners", "documents", id, includeDeleted] as const;
export const hrSeatHeadroomKey = ["hr", "pre-joiners", "seats"] as const;
export const hrPreJoinersApi = {
  list: (status, cursor?) => Promise<HrPreJoinersPage>, get: (id) => Promise<HrPreJoinerView>, seats: () => Promise<HrSeatHeadroomView>,
  create: (body: HrPreJoinerInput) => Promise<HrPreJoinerView>, update: (id, body: Partial<HrPreJoinerInput>) => Promise<HrPreJoinerView>,
  accept: (id) => Promise<HrPreJoinerView>, withdraw: (id, reason: HrPreJoinerWithdrawReason) => Promise<HrPreJoinerView>,
  convert: (id, body: HrPreJoinerConvertInput) => Promise<HrPreJoinerConvertResult>,
  documents: (id, includeDeleted?) => Promise<HrDocumentView[]>, upload: (id, file: File, fields) => Promise<HrDocumentView>
};
// hrChecklistsApi.start gains a second form: start({ templateId, preJoinerId }).
// lib/hr-pre-joiners.ts (pure; no Date.now(), no new Date() for "today": D16)
export function joinLabel(p: Pick<HrPreJoinerSummary, "plannedJoinDate" | "joinState" | "daysToJoin" | "status">): { text: string; tone: "neutral" | "warning" | "danger" | "success" };
  // upcoming: "Joins 19 Jan 2027 (in 12 days)"; today: "Joins today" warning; past and not JOINED: "Was due to join 3 days ago" danger;
  // JOINED: "Joined" success. Dates in UTC.
export function preJoinerStatusLabel(status: HrPreJoinerStatus): string;   // HR_PRE_JOINER_STATUS_LABELS
export function seatBannerText(s: HrSeatHeadroomView): string | null;       // D5 copy; null when acceptedWaiting is 0
export function preJoinerServerMessage(error: unknown): string;             // the server message for every HR_PRE_JOINER_* code, else a fixed fallback
```

- UI rules:
  - **People > Onboarding** (`PageHeader` "Onboarding", description "People who have accepted or been offered a job. They don't take a seat until you convert them."):
    - `HrSeatHeadroomBanner` above the tabs, when `seatBannerText` is non-null;
    - tabs by `?view=`: "Upcoming" (default), "Joined", "Withdrawn";
    - rows show the name (linking to the pre-joiner page), the status badge, `joinLabel`, the designation and department, the manager's name, a checklist progress line ("4 of 11 done" from the 4a `progressLabel`), and "<n> documents to check" when above 0;
    - **never the personal email or phone** (D2);
    - "Load more" by cursor;
    - "Add joiner" (`hr:manage` and onboarding on) opens `HrPreJoinerDialog`;
    - empty states: "Nobody is waiting to join.", "Nobody has joined through Onboarding yet." and "No withdrawn offers."
  - **`HrPreJoinerDialog`** (full-screen sheet below md). Fields:
    - "Name";
    - "Personal email (optional)", help "Used only by HR to contact them before they join.";
    - "Phone (optional)";
    - "Planned join date";
    - "Designation", "Department";
    - "Manager" (person picker);
    - "Site" (select);
    - "Employment type" (select).

    Client checks mirror the shared limits and fixed messages. 409 `HR_PRE_JOINER_DUPLICATE` and every 422 show the server message. "Save" is disabled while sending.
  - With onboarding switched off: the read-only banner, and no write controls.
  - Mobile first: 44px targets, no horizontal scroll at 360px, both themes, no ids in visible text.

- [x] **Step 1: Write the failing tests** `hr-pre-joiners.test.ts`:

```ts
it("joinLabel covers upcoming, today, past and joined in UTC, and never reads the browser clock"); // vi.setSystemTime far away changes nothing
it("seatBannerText is null with nobody waiting, says how many are waiting and free, and warns when waiting exceeds free");
it("the list renders Upcoming by default and ?view=withdrawn opens Withdrawn; rows never show a personal email or phone (Review Focus 4)");
it("Add joiner is hidden without hr:manage and with onboarding off");
it("the dialog checks the name, the phone pattern and a real date with the shared messages, and shows HR_PRE_JOINER_DUPLICATE's server message");
it("Save is disabled while sending; a double click sends once");
it("App.tsx serves people/onboarding and people/onboarding/:preJoinerId behind HR_VIEW, not behind RequireHrms, before people/:userId");
it("no visible text contains an id");
```

  `people-nav.test.ts`: `it("Onboarding shows for hr:view when core and onboarding are entitled")`.

- [x] **Step 2: Run to verify they fail**

Run: `npm run build -w packages/shared && npm run test -w apps/web -- tests/unit/hr-pre-joiners.test.ts tests/unit/people-nav.test.ts`
Expected: FAIL.

- [x] **Step 3: Implement.** Follow `PeopleChecklists.tsx` and `HrChecklistRuns.tsx` for the tabs, the cards and "Load more", and `HrDocumentTypeDialog.tsx` for the dialog.

- [x] **Step 4: Run the tests to verify they pass, then type-check and lint promises**

Run: `npm run test -w apps/web -- tests/unit/hr-pre-joiners.test.ts tests/unit/people-nav.test.ts && npm run lint -w apps/web && npm run lint:promises`
Expected: PASS; exit 0.

**Implementation notes (Task 8, as built)**

- Steps 1-4 ticked. Tests and code were written together, so the red run of Step 2 was not observed separately. Targeted run: `hr-pre-joiners.test.ts` + `people-nav.test.ts` 24 passed; `hr-checklist-pages.test.ts` still 17 passed; `tsc --noEmit -p apps/web`, `npm run lint -w apps/web` and `npm run lint:promises` exit 0.
- `hrChecklistsApi.start` keeps its 4a positional form `(templateId, subjectUserId)` and gains the object form `({ templateId, preJoinerId })`, so no 4a caller changed.
- The site select uses `hrPoliciesApi.scopeOptions` (`/hr/policies/scope-options`, the 3b D17 list). The manager picker is a small inline directory search (`hrProfileApi.directory`, active people only), not a shared component, because `HrChecklistAssignDialog`'s picker is embedded in that dialog.
- `HrPreJoinerDialog` edit mode sends the whole form through the create schema to `PATCH`, so "Change at least one detail." never shows in the web.
- `PeopleOnboardingPersonPage` is only a shell here (name, back link, error and loading states); Task 9 fills it.
- Rows show a "Late" or "Today" badge for the danger and warning join states, besides the `joinLabel` text.
- `people-nav.test.ts`'s two existing entry-list assertions grew to nine entries (Onboarding sits above Checklists).
- No API contract question: the web codes against the Task 7 table (`GET /hr/pre-joiners?status&cursor`, `/seats`, `POST accept|withdraw|convert`, `GET|POST /:id/documents`, `POST /hr/checklists { templateId, preJoinerId }`). Only list, seats, create and update are exercised by this task's UI.

Review fixes:
- Manager field: the label now has an id; the search input and the chosen-person group both use `aria-labelledby`, and `htmlFor` is set only while the input exists.
- Site select: a saved site missing from the options renders as "Current site"; if the options fail to load the select is disabled with a short message (test added).
- App.tsx: removed the duplicated route comment.
- Manager-search query key moved to `["hr","directory","pre-joiner-manager",term]`.
- Planned join date input is now `required`.
- Removed the redundant `sendingRef.current = false` before `onSaved` (the `finally` still resets it).

---

### Task 9: The pre-joiner page, its documents and checklist, conversion, and the 4a pages' pre-joiner links (web)

**UI. Implementer: Sonnet. Review: Sonnet.**

**Files:**
- Create: `apps/web/src/components/people/HrPreJoinerDetail.tsx`, `HrPreJoinerWithdrawDialog.tsx`, `HrPreJoinerConvertDialog.tsx`; fill `PeopleOnboardingPersonPage` in `pages/PeopleOnboarding.tsx`
- Modify: `apps/web/src/components/people/HrDocumentsTab.tsx` and `HrDocumentUploadDialog.tsx`. They take an `owner` prop (`{ kind: "user"; userId: "me" | string } | { kind: "preJoiner"; preJoinerId: string }`) in place of `userId`, and update every caller. A pre-joiner owner uses `hrPreJoinersApi.documents`/`upload` and the HR mode rules, with no self mode and no purge action.
- Modify: `apps/web/src/components/people/HrChecklistStartDialog.tsx` (a `subject` prop: a user or a pre-joiner; the copy says "planned join date" for a pre-joiner), `HrChecklistRuns.tsx`, `HrChecklistRunView.tsx`, `HrChecklistTaskRow.tsx`. When `subject.preJoiner`, they:
  - link to `/app/people/onboarding/<id>`;
  - label the anchor "Planned join date";
  - point "Open their documents" at `/app/people/onboarding/<id>#documents`;
  - hide "Change owner" on EMPLOYEE tasks.
- Create: `apps/web/tests/unit/hr-pre-joiner-page.test.ts`; modify `apps/web/tests/unit/hr-checklist-pages.test.ts` (new cases only)

**Interfaces:**
- Consumes: Task 8's client, keys and labels; the 4a checklist components and `progressLabel`; the 3a document components.
- UI rules:
  - **The page header:** the name, the status badge, `joinLabel`, and the designation, department, manager (linking to `/app/people/<managerId>`), site and employment type.
  - **"Contact (HR only)" card:** the personal email and phone, with the help "Personal details. Don't copy them into notes or tasks." (D2).
  - **Actions by `can`:**
    - "Edit" (`HrPreJoinerDialog`, pre-filled);
    - "Mark offer accepted";
    - "Withdraw": `HrPreJoinerWithdrawDialog`, a reason select over `HR_PRE_JOINER_WITHDRAW_REASON_LABELS`, with the line "Their joining checklist stops. Their record and documents are kept for 180 days, then removed.";
    - "Convert to employee".

    Every action button is disabled while its request is in flight.
  - **ACCEPTED:** the seat line "Converting uses 1 seat. <free> of <limit> seats are free." When `free` is 0 it reads "No seat is free. Free one before converting.", and "Convert" stays enabled: the server has the last word.
  - **WITHDRAWN:** "Withdrawn on <date> (<reason label>). Kept until <retainUntil>. Confirm this period with your counsel." (D2).
  - **JOINED:** "Joined on <date>." and "Open their person page" (`/app/people/<userId>`). No other actions.
  - **Documents card** (anchor `#documents`): `HrDocumentsTab` with the pre-joiner owner. Upload follows `can.uploadDocuments`; Verify, Reject, Delete and Download follow each document's `can`.
  - **Checklist card:** the open joining checklist's progress, linking to the run page. Otherwise "Start joining checklist" (`can.startChecklist`) opens `HrChecklistStartDialog` with the pre-joiner subject, with the line "Due dates count from <name>'s planned join date. Tasks for <name> wait in HR's Unassigned list until they join."
  - **`HrPreJoinerConvertDialog`:**
    - the fields: "Work email", "Employee ID", "Join date" (default the planned date), "Work phone (optional)", and "Joining checklist" (a template select, shown only when there is no open run, defaulting to the starter template);
    - the summary: "This creates an Employee account for <name>, emails a link to choose a password to the work address, moves <n> documents and the joining checklist to the account, and uses 1 seat.";
    - "Convert" is disabled while sending;
    - on success: "<name> is now an employee." plus, when `inviteEmail.sent` is false, "The email didn't go out. Ask them to use Forgot password on the sign-in page.", and "Open their person page";
    - every 402, 409 and 422 shows the server message.
  - With onboarding switched off: the read-only banner, and every write control hidden.
  - Mobile first: 44px targets, no horizontal scroll at 360px, both themes, no ids in any visible text.

- [x] **Step 1: Write the failing tests** `hr-pre-joiner-page.test.ts`:

```ts
it("the page shows the contact card with the personal-details help, and the actions follow can.*");
it("ACCEPTED shows the seat line, and 'No seat is free' when free is 0, with Convert still enabled");
it("the withdraw dialog lists the four reasons and the 180-day line; WITHDRAWN shows Kept until in UTC with the counsel note");
it("JOINED shows Open their person page and no other action");
it("the documents card uses the pre-joiner owner: upload, verify and reject follow can; there is no purge action and no self mode");
it("Start joining checklist sends { templateId, preJoinerId } and shows the Unassigned line");
it("the convert dialog sends workEmail, employeeCode, joinDate and the template only when there is no open run; Convert sends once on a double click");
it("a 402 HR_PRE_JOINER_NO_SEAT and a 409 HR_PRE_JOINER_EMAIL_TAKEN show the server message (Review Focus 2)");
it("a success with inviteEmail.sent false shows the Forgot password line");
it("onboarding off: the banner shows and every write control is hidden");
it("no visible text contains an id");
```

  In `hr-checklist-pages.test.ts`:

```ts
it("a pre-joiner run links its subject to /app/people/onboarding/<id>, labels the anchor Planned join date, and hides Change owner on EMPLOYEE tasks");
```

- [x] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/web -- tests/unit/hr-pre-joiner-page.test.ts tests/unit/hr-checklist-pages.test.ts`
Expected: FAIL.

- [x] **Step 3: Implement.** Follow `PeoplePerson.tsx` for the page and `HrChecklistStartDialog.tsx` for the dialogs. Every existing `HrDocumentsTab` caller (My HR profile, the person page) keeps its behaviour through the `owner` prop.

- [x] **Step 4: Run the tests to verify they pass, then type-check and lint promises**

Run: `npm run test -w apps/web -- tests/unit/hr-pre-joiner-page.test.ts tests/unit/hr-pre-joiners.test.ts tests/unit/hr-checklist-pages.test.ts tests/unit/hr-checklists-self.test.ts && npm run test -w apps/web -- hr-document hr-people && npm run lint -w apps/web && npm run lint:promises`
Expected: PASS; exit 0.

**Implementation notes (Task 9, as built)**

- Steps 1-4 ticked. Tests and code were written together, so the red run of Step 2 was not observed separately. Targeted run: `hr-pre-joiner-page.test.ts` 14, `hr-pre-joiners.test.ts`, `hr-checklist-pages.test.ts` (now with the pre-joiner case) and `hr-checklists-self.test.ts` 53 passed in total; `hr-document`/`hr-people`/`hr-profile` 87 passed; `tsc --noEmit -p apps/web`, `npm run lint -w apps/web` and `npm run lint:promises` exit 0.
- `HrDocumentsTab` takes `owner` (`HrDocumentOwner`, exported) plus an optional `mode` (user owners; default "self") and `canUpload` (pre-joiner owner: the page's `can.uploadDocuments`). A pre-joiner owner forces HR mode and hides "Request purge". `HrDocumentUploadDialog` takes `owner`. The three 3a test call sites in `hr-documents.test.ts` changed from `userId` to `owner` (no assertion changed); `HrProfileTabs` is the one source caller.
- A pre-joiner's document actions refresh `["hr","documents"]`, `["hr","pre-joiners"]` and `["hr","checklists"]`, so the page's "documents to check" and the run's document task state follow.
- `HrChecklistStartDialog` takes `subject` (`{kind:"user",userId}` or `{kind:"preJoiner",preJoinerId}`) in place of `userId`; `HrPersonChecklists` is its only other caller.
- `lib/hr-pre-joiners.ts` gained `preJoinerPath`, `subjectPath`, `anchorLabel`, `subjectDocumentsPath`, `seatLine` and the contact/withdraw copy; the run page and run cards use them. "Change owner" was already hidden on EMPLOYEE tasks (4a), so `HrChecklistTaskRow` needed no change; the new test pins it. The Unassigned list gained a "Joiner page" link for pre-joiner subjects.
- The convert and withdraw dialogs are the confirmation (summary or retention line plus a named button), built on the app's `Dialog`. The convert summary's document count reads the same cached documents query as the page. The convert form is `noValidate`, so the shared schema's fixed messages show instead of the browser's.
- Convert success stays in the dialog (name, optional "didn't go out" line, "Open their person page"). No password is shown or typed.
- Review fixes: starting a checklist for a pre-joiner also refreshes `["hr","pre-joiners"]`, so "Start joining checklist" disappears.
- Review fixes: a successful convert also refreshes `["hr","people"]` and `["users"]`.
- Review fixes: `preJoinerServerMessage` maps 429 / `HR_PRE_JOINER_RATE_LIMITED` (even with no message) to the "Too many changes in a minute" copy; test added.
- Review fixes: the upload dialog runs a pre-joiner owner's errors through `preJoinerServerMessage`, so CLOSED/NOT_FOUND show real text.
- Review fixes: the Documents and checklist copy is reworded for JOINED/WITHDRAWN joiners; the convert summary shows the document count only once loaded; "Mark offer accepted" guards double clicks with a ref; convert inputs get `aria-describedby`/`aria-invalid` pointing at the error.
- Not exercised in a browser here (Task 10's live check covers the 360px and both-theme look).

---

### Task 10: Gates, migration, live check, final review and the phase commit

**Verification. Implementer: Sonnet. Then the final whole-branch review: Opus.**

- [ ] **Step 1: The suites, one after another.** Run `npm run build -w packages/shared && npm run test -w apps/api`, then `npm run test:integration -w apps/api`, then `npm run test -w apps/web`.
Expected: all pass. A 10-second SMTP timeout in the agent-identity test is a known flake: check it against a `git stash -u` baseline before blaming this phase.

- [ ] **Step 2: Lint gates.** Run `npm run lint -w apps/api && npm run lint -w apps/web && npm run lint:promises && npm run lint:ratchet`.
Expected: exit 0, and the ratchet still at or below **672** (zero headroom: any new warning is this phase's to fix). Never edit `lint-baseline.json`.

- [ ] **Step 3: Migrate the dev tenants.** Run `npm run migrate:tenants -w apps/api` twice (the second run must be a no-op), then `npm run db:generate`.
Expected: every tenant reports `20261215120000_hrms_pre_joiners` applied. `HrPreJoiner` exists, and `HrChecklistRun.preJoinerId` and both indexes exist exactly once. The 4a `STANDARD_JOINING` template is untouched.

- [ ] **Step 4: Live check on an isolated stack** (the `run-timesphere` skill; one batched browser session). Never touch 4000, 5173 or 5174.
  - API on `API_PORT=4100`, with `SMTP_HOST=127.0.0.1 SMTP_PORT=2525` pointed at a local sink you start.
  - Web on **5175**, proxied to 4100.
  - Use the dev `HR_DATA_KEYS` already in `apps/api/.env`, and never print it.
  - In Git Bash, prefix any command with an `/app/...` argument with `MSYS_NO_PATHCONV=1`.
  - Make sure the onboarding and documents modules are switched on in HR settings for the dev org (restore their previous values in cleanup).
  - Seed with a TEMPORARY script `apps/api/scripts/_live-seed-hr4b.tmp.ts` (`seed` | `cleanup`). It creates:
    - a manager "Ravi Test" and a second masked manager;
    - an HR user and a second HR user (for the S5 check), and an HR_ADMIN;
    - a seat limit you can lower for check 6: record the org's override first and restore it in cleanup.

    The script records every row it creates (including the converted account) and deletes them in cleanup, and is itself deleted after cleanup.
  - Check:
    1. HR: People > Onboarding > "Add joiner": "Asha Test", `asha.personal@example.com`, planned date today + 5, manager Ravi.
       - The list shows no personal email or phone.
       - The detail view shows them under "Contact (HR only)".
       - The audit table rows carry ids only (Review Focus 4).
    2. "Start joining checklist":
       - the run dates from the planned date;
       - Ravi's manager tasks are his (he sees them on My work, "For Asha Test");
       - the EMPLOYEE tasks sit in Checklists > Unassigned, linked to Asha's pre-joiner page.
    3. Edit the planned date to today + 12, and change the manager to the second manager: the open tasks move 7 days, and the manager tasks follow (Review Focus 3).
    4. Documents: HR uploads a PAN card (a generated `%PDF-1.4` file).
       - The uploader cannot verify it (S5); the second HR user verifies it.
       - The run's PAN task shows "Checked".
       - A purge request answers `HR_DOCUMENT_NOT_JOINED`.
    5. "Mark offer accepted": the seat line shows the real headroom, and the Onboarding banner counts one waiting.
    6. Lower the seat limit to the used count. "Convert" answers 402 `HR_PRE_JOINER_NO_SEAT`, and nothing changed: no user, the documents and run still on the pre-joiner, still ACCEPTED (Review Focus 2). Restore the limit.
    7. Convert with work email `asha.test@example.com`, an employee ID, and join date today + 1. Then:
       - one account exists: EMPLOYEE only, with the manager, site and join date;
       - the sink holds ONE `user.invite` mail at the work address with a set-password link, and nothing at the personal address;
       - HR's screen shows no password;
       - the PAN card is on the person's Documents tab;
       - the run is the person's, re-dated to the join date, and the open EMPLOYEE tasks are Asha's;
       - the pre-joiner is JOINED, and its contact card is empty;
       - her My HR profile shows the personal email.

       Open the set-password link and sign in as Asha: My work lists her tasks.
    8. Double-click "Convert" on a second ACCEPTED pre-joiner: one account and one JOINED row, and a converted record refuses a second convert (Review Focus 1).
    9. A third pre-joiner: "Withdraw" (They declined the offer). Its checklist is cancelled, its tasks leave the manager's My work, and the page shows "Kept until <date>".
    10. As an ADMIN (no `hr:*`): Onboarding is absent from the nav, and a forced `GET /api/hr/pre-joiners` is 403. As HR: a forced `POST /api/users` is 403. As the super admin: Users > Add user still returns a generated password and sends the old welcome mail (Review Focus 5).
    11. Switch onboarding off: Onboarding and the pre-joiner page are read-only, and a forced POST answers `HRMS_MODULE_OFF`. Switch it back on.
    12. 360px and both themes on Onboarding (three tabs and the banner), the joiner dialog, the pre-joiner page (each status), the withdraw and convert dialogs, the documents card, and a pre-joiner run page.
  - Then run `cleanup`, restore the HR settings and the seat override, delete the script, and stop only the processes you started (by pid).

- [ ] **Step 5: No live rotation smoke.** 4b adds no cipher column and no key use.

- [ ] **Step 6: Final whole-branch review (Opus).** Scope:
  - the migration's guards (Task 1);
  - D2 on every surface (omit list, views, logs, audits, mails, errors, AI);
  - the `createUser` extraction's behaviour preservation and its one-transaction change (D6);
  - the credential path and the `sensitive` mail (D7);
  - the conversion's checks, its exactly-once transaction, its P2002 mapping and its post-commit rule (D8, D9);
  - the second checklist subject everywhere `subjectUserId` was read (D10, `hrChecklistSubjectOf`);
  - the pre-joiner sync order (D11);
  - the document owner generalisation and the null-owner guard (D12);
  - the lock order (D13);
  - the module gates and the permission matrix (D4);
  - the AI boundary and the audit exclusion (D15);
  - the server-computed "today" (D16);
  - the five Review Focus lines.

  Fix the findings; re-review only a blocking one.

- [ ] **Step 7: Carry-forwards, graph, status and the phase commit.**
  - Insert a 4b line into spec section 7 after the 3b line:

    "4b: pre-joiner personal email and phone are personal data of a non-user: omitted from default reads, shown only on the pre-joiner detail view to hr:view, never in lists, audits, logs, mails or AI. They are nulled at conversion (the personal email moves to `EmployeeProfile.personalEmail`). A WITHDRAWN pre-joiner shows a 180-day `retainUntil` ('confirm with counsel'). Pre-joiner documents follow the 3a rules and cannot be purged by request (plan 4b D2, D12)."
  - Append to the phase 6 line:

    "TODO (phase 6): the retention review also lists WITHDRAWN pre-joiners past `retainUntil`, and OFFERED or ACCEPTED ones whose planned join date is more than 180 days past. It anonymises them (name 'Former candidate'; personal email and phone null) and purges their documents (`DOCUMENT_PURGE` gains a pre-joiner subject, or a dedicated retention purge). The anonymiser also anonymises the JOINED `HrPreJoiner` row linked to a user past retention, and 'Download my data' includes it (plan 4b D2)."
  - Also append to the phase 6 line (Task 5 review):

    "TODO (phase 6): Audit rows written before joining carry only preJoinerId; the user's audit history and 'Download my data' must join through HrPreJoiner.userId (plan 4b)."
  - Append to the phase 8 line:

    "PRIVACY_AND_COMPLIANCE.md: the pre-joiner data categories, the 180-day default for people who never join, that the product never emails a pre-joiner, and the ghost-employee residual: HR converts without a checker; the control is phase 7's payroll export and its maker-checker lock (plan 4b D14)."
  - Confirm with `git status` that only this phase's files changed, plus the pre-existing `package-lock.json`, which stays out. Then:

```bash
git add <every phase-4b file listed in the File map and tests, plus the spec and this plan; never package-lock.json, never apps/api/.env>
git commit -m "feat(hrms): phase 4b - pre-joiners, createUser extraction and conversion"
```

  The post-commit hook runs `python -m graphify update .`. Never push, merge or tag.

  Update `.superpowers/tracker/HR_POLICIES_RESUME.md` "CURRENT STATE" with the commit and "next: phase 5 (probation reviews)". Append an "Outcome" section to this plan (the gates' counts, the live check result, review fixes, accepted residuals), as 3a-4a did.

**Final review fixes (2026-12-15).**
- SHOULD-FIX 1, a pre-joiner whose joining checklist is DONE. The view (`pre-joiner-views.ts#loadChecklists`) now reports the run conversion would move, the same choice as `joiningRunOf`: the OPEN run, else the newest DONE one (CANCELLED never counts). So `can.startChecklist` is false with a DONE run, and the convert dialog (`needsTemplate = checklist === null`) sends no `templateId`, letting conversion re-own the DONE run. The view shape is unchanged; only the shared doc comments moved. HR's start (`run.service.ts#startForPreJoiner`) reads for a DONE ONBOARDING run right after the pre-joiner's share lock and refuses with 422 `HR_PRE_JOINER_HAS_CHECKLIST`, the D8 code for "never two per person". The error moved to the leaf `pre-joiner-lock.ts` (`hrPreJoinerHasChecklist`) so conversion and the start share one text. The web's `checklistServerMessage` knows the code, via `Object.hasOwn`, so a prototype key is never a match. Tests: the api views (DONE counts, OPEN wins, CANCELLED doesn't), the start refusal (no run and no audit row written, refused before the template lock), a templateId on a DONE run in convert; on the web, the DONE page and dialog, plus the message maps.
- NIT 1: the conversion and document headers no longer claim the paths "cannot cycle". They describe the rare User-row S/X cycle: conversion share-locks the actor's row, then the manager's; a user PATCH (lockProfileSubject) locks rows FOR UPDATE in ascending id order. InnoDB answers that cycle with 1213, and both paths return 409 `HR_REQUEST_BUSY`. D13's "the two cannot cycle" line above is left as the plan's wording.
- NIT 2: `hr-pre-joiners.ts` FALLBACK_MESSAGES now has `HR_CHECKLIST_RUN_EXISTS`, `HR_CHECKLIST_TEMPLATE_ARCHIVED` and `HR_CHECKLIST_TEMPLATE_NOT_FOUND`.
- NIT 3: a JOINED pre-joiner's checklist card says "Any joining checklist moved to their account when they joined." A WITHDRAWN one keeps "No joining checklist was started."
- Accepted residual: a task action that completes the last task (OPEN to DONE) does not lock the pre-joiner. If it commits while a start waits on the open key, the start can still insert, leaving one DONE run and one OPEN run. Conversion then moves the OPEN one. The window is a single concurrent click.
- Gates: targeted api unit (7 files, 148) and the `hr-pre-joiners` + `hr-checklists` integration suites (25) pass, as do the targeted web tests (4 files, 56). Both tsc runs are clean. `npm run lint` passes, including lint:promises, and the ratchet stays at 672 warnings, 0 errors.

---

## Self-review notes

- **Spec coverage:**
  - 3.6 `HrPreJoiner` with name, personal email, phone, planned join date, designation, department, managerId, siteId, employmentType, status OFFERED/ACCEPTED/JOINED/WITHDRAWN, `userId` set on conversion: Task 1, D1, D3.
  - 3.6 "NOT a User, so it takes no seat and has no login": D1, D5.
  - 3.6 "pre-boarding tasks done by HR on their behalf": D10 (EMPLOYEE tasks wait in the HR queue) and D12 (HR files documents).
  - 3.6 "Convert creates the User through the existing user-creation path, so plan seat limits, the invite email and the employee code all apply; then moves the documents and the open checklist run, and sets joinDate": D6-D9, Tasks 2 and 6.
  - 3.6 "Starting the joining checklist is a button on the pre-joiner, or automatic when convert is used without a run": D10 (the button), D8 (automatic), Tasks 4, 6 and 9.
  - 3.3 `preJoinerId?` on the run: Task 1, D10. 3.5 `userId` or `preJoinerId` on documents: D12.
  - 3.11 People nav "Onboarding": Task 8.
  - C6 `createUser(actor, input, {allowedRoles:["EMPLOYEE"]})`, accepting joinDate, siteId and employmentType: D6, Task 2. "HR enters the work email and the employee code": D8. "Seat headroom is shown at ACCEPTED": D5.
  - S5 (the verifier differs from the uploader) on pre-joiner documents: Task 5. S4 and C10: every new audit action is `hr.*`, and there is no new notification category. S8: permission keys only.
  - The tracker carry-overs: the null-`userId` guard in `document-access` (Task 5, D12) and `@@index([preJoinerId])` on `HrDocument` through 4b's own migration (Task 1).
  - **Section 7 items carried:**
    - "Every phase": no PII in logs, audits, mails, notices, errors or AI (Global Constraints, D2, D15). The new personal fields go through the omit list (D2); none is "sensitive", so no cipher.
    - The 3a medical line: pre-joiner documents follow the same visibility (D12, Task 5).
    - Retention for people who never join: `retainUntil` now, the purge in phase 6 (D2), written into section 7 by Task 10.
    - Minimisation: no profile, DOB or identity fields before joining, and personal contact cleared at conversion (D2).
    - The phase 8 privacy-doc duties, the ghost-employee residual included (D14), are written by Task 10.
- **Deliberately NOT here:**
  - A pre-joiner portal or any mail to a personal address (spec "later").
  - Purging or anonymising pre-joiner data: phase 6 (D2).
  - Pre-joiner documents in the 3a verification queue and the 3b expiry reminders (D12).
  - Moving the CSV import, SCIM, join requests and agent identities onto `createUser` (D6).
  - A maker-checker on conversion (D14).
  - `deactivateUser()` (the other half of C6): phase 6 extracts it with the deactivation worker.
  - Phase 5 probation reviews; phase 6 `OFFBOARDING`; phase 7 `PAYROLL` and the employee-code-keyed export.
- **Spec ambiguities resolved:**
  - which personal data is encrypted or omitted, who sees it, and how long a non-joiner's data is kept (D2);
  - the status machine and the withdraw reason (D3);
  - who converts without `users:manage` (D4);
  - what "seat headroom at ACCEPTED" means (D5: advisory);
  - how much of `user.controller.ts` moves (D6);
  - what "the invite email" is for an HR-made account (D7: a set-password link, never a password shown to HR);
  - whether the employee code is required, and the join-date window (D8);
  - which template "automatic" uses (D8);
  - what a run's EMPLOYEE tasks do before there is an employee (D10);
  - whether documents and runs keep `preJoinerId` after the move (D9, D10: no; provenance lives in the audit row and `HrPreJoiner.userId`);
  - the lock order with a new first row (D13).
- **Spec conflicts resolved:**
  - Spec 3.2's maker-checker list has no onboarding kind, while 1. "Intent" says every sensitive change is seen by a second person. D14 keeps the spec's list (account creation is EMPLOYEE-only and audited) and records the residual for phase 8.
  - Spec 3.6 says documents move on conversion, but `DOCUMENT_PURGE` (3a) needs a user subject. D12 refuses purge requests on pre-joiner documents and leaves their removal to phase 6's retention purge.
  - Spec 3.6 says "the invite email ... apply", while `POST /users` returns a generated password to the admin. D7 keeps that for `POST /users` and gives conversion the join-request style set-password link, so HR never holds an employee's password.
- **Type consistency:**
  - Task 1's `HrPreJoinerView`, `HrPreJoinerSummary`, `HrSeatHeadroomView`, `HrPreJoinersPage`, `HrPreJoinerConvertResult` and `HrChecklistSubjectRef` are used unchanged in Tasks 3-9.
  - `lockHrPreJoiner` (Task 3, in the leaf `hr-pre-joiners/pre-joiner-lock.ts`) is used by Tasks 4-6.
  - `cancelHrPreJoinerRunsTx` and `syncHrPreJoinerChecklistSafely` (Task 4, stubbed in Task 3 at the same path and signature) are used by Task 3.
  - `startHrChecklistRunTx` (the 4a core, its `subject` union from Task 4) is used by Tasks 4 and 6.
  - `moveHrChecklistRunToUserTx` (Task 4) and `moveHrPreJoinerDocumentsTx` (Task 5) are used by Task 6.
  - `prepareUserCreate`, `insertUserTx` and `finishUserCreate` (Task 2) are used by Task 6.
  - `hrPreJoinersApi` and the keys (Task 8) are consumed by Task 9.
- **Proportion:** signatures, codes, fixed copy and test names only. Bodies are left to the implementers. Exact copy is fixed only where users, tests or mail read it verbatim.

---

## Outcome (2026-12-15)

Built in one parallel run (T6 review + T7 build + T8 build at once; then T7/T8 reviews with the T9 build; then the
T10 verification alongside the final review). Every task had one review; the fixes are in each task's notes.

- **Gates (sequential):** API unit 7671 passed / 2 skipped (524 files); integration 87 (10 files); web 1430 (165
  files); `lint` api+web, `lint:promises`, `tsc --noEmit` api+web all exit 0; ratchet 672 warnings / 0 errors (two
  4b web lint regressions fixed in `lib/hr-pre-joiners.ts` and `HrPreJoinerDetail.tsx`). After the final-review
  fixes: targeted API 148 unit + 25 integration, web 56, both tsc, lint and ratchet 672/0 re-run green.
- **Migration:** `20261215120000_hrms_pre_joiners` applied to acme, default and globex-labs; the second
  `migrate:tenants` run skipped all three; `db:generate` OK.
- **Live check** (4100/5175/2525, SMTP to the sink): 12/12 PASS. Create (PII on the detail view only); run dated
  from the planned date and re-dated on a date move; maker-checker on verify and 409 HR_DOCUMENT_NOT_JOINED on
  purge; accept; 402 NO_SEAT leaves the record untouched; convert = one EMPLOYEE account, exactly one `user.invite`
  to the work address, no password or hash in the answer, documents + run + open tasks moved, PII nulled,
  set-password link signs in; two concurrent converts = 200 + 409 CHANGED, re-convert 409 CLOSED; withdraw cancels
  the run, retainUntil +180 d; ADMIN 403 on pre-joiners, HR 403 on POST /users, super admin POST /users unchanged;
  onboarding off = reads 200, writes 403 HRMS_MODULE_OFF. Browser look at 360/1280 px, both themes, no overflow
  (dialogs not clicked through). All live-check data deleted; only the check's own processes stopped.
- **Reviews:** T6 approve (NIT1 applied: a run cancelled mid-conversion answers 409 CHANGED). T7 approve (NIT1
  applied: onboarding module checked before the upload body is read). T8 and T9: all should-fixes and nits applied.
  Final Opus review: no blockers; SF1 fixed (a DONE joining run now counts as the pre-joiner's checklist in the view,
  in conversion and in the start path, so a second run can't start and conversion re-owns it); NIT1-3 fixed.
- **Accepted residuals:** T6 NIT2 (an uncoded 422 from `prepareUserCreate` is read as the manager error), T6 NIT3
  (the manager is not re-checked under the lock; POST /users has the same gap), T7 NIT2 (a pre-joiner 429 says
  "checklist updates"), T7 NIT3 (401s and app-level 404s under /api/hr lack no-store), final NIT4 (a task reopen
  racing a withdraw can leave an OPEN run on a WITHDRAWN pre-joiner; views and digest hide it), and the
  last-task-done vs start race above (one DONE + one OPEN run; conversion moves the OPEN one).

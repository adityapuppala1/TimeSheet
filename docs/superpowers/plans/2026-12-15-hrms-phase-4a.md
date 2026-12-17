# HRMS Phase 4a (checklist engine, re-dating, overdue digest, My tasks) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the reusable checklist engine (spec G2, 3.3) that onboarding (4b), offboarding (6) and payroll (7) will use, and ship it for its first kind, the **joining checklist of an existing employee**. This phase adds:
- checklist templates (versioned by copy), edited by HR admins, with one seeded starter template, "Standard joining";
- checklist runs for a person, started by HR, with tasks copied from the template, assignees resolved at start, and due dates relative to the join date;
- task actions (done, blocked, skipped, reopened, reassigned, re-dated by hand) and automatic run completion;
- **re-dating**: when a person's join date moves, their open tasks move with it; when their manager changes, the manager's open tasks follow;
- a daily **overdue digest**: one notice per assignee, and one to HR for tasks nobody owns;
- **My tasks**: every assignee (a manager, an IT person, the new joiner) sees their open checklist tasks on My work.

Nothing here builds pre-joiners (4b), probation reviews (5), exits (6) or payroll checklists (7). Their kinds exist in the schema so those phases add no enum DDL, but only `ONBOARDING` is live.

**Architecture:** There are four new tenant tables: `HrChecklistTemplate`, `HrChecklistTemplateTask`, `HrChecklistRun` and `HrChecklistTask`. The migration seeds one template.
- A run copies its template's tasks at start. Editing a template bumps its `version` and never touches a run.
- A **kind registry** (`services/hr-checklists/checklist-kinds.ts`) is the one place a kind says which HRMS module gates it, where its anchor date comes from, whether HR may start it directly, and whether its tasks still count once the subject leaves. 4a registers `ONBOARDING` (anchor `User.joinDate`). Phases 4b, 6 and 7 add their kinds there and call the engine's exported entry points (`startHrChecklistRunTx`, `syncHrChecklistSubject`).
- One open run per (kind, subject) is a nullable unique `openKey`, the S7 `pendingKey` pattern.
- Re-dating stores each task's `offsetDays`. A new anchor recomputes `dueDate = anchor + offsetDays` for open tasks only. A due date HR changes by hand is stored as a new offset, so it survives the next re-date.
- The services live in `apps/api/src/services/hr-checklists/`, with routes in `controllers/hr-checklists.controller.ts` and a daily worker `workers/hr-checklist-digest.worker.ts`.
- On the web there is:
  - a "Checklist tasks" card at the top of My work;
  - People > Checklists (open runs, unassigned tasks, finished runs) and a run page;
  - a Checklists card with "Start joining checklist" on the person page;
  - the real People > HR templates page, replacing the 1a placeholder.

**Tech Stack:** Express + TypeScript + Prisma/MySQL (tenant DB, MariaDB 10.4), node-cron + `runOncePerTick` + `runForEveryOrg`, zod 4 (in `@timesheet/shared`), Vitest + supertest and the real-MySQL integration tier, React + React Query + Tailwind/shadcn.

**Spec:** `docs/superpowers/specs/2026-12-14-hrms-design.md`. Read these parts:
- 3.3 (the checklist engine, in full), 3.6 (only to see what 4b adds on top), 3.11 ("Templates (`hr:config`)", "My tasks");
- all of section 6: the revised build order line "4a Checklist engine + re-dating + digest + My tasks", S6 (managers see "uploaded/verified", never a link), S7 (the nullable unique key pattern), C10 (the BCC rule), C11 (why `User.lastWorkingDate` never drives automation);
- section 7: the 3a line (medical documents), the phase 6 line (what is NOT done here) and the "Every phase" line.

Section 6 overrides 3-4 where they differ. Research notes: `docs/superpowers/specs/2026-12-14-hrms-research.md`: the onboarding pitfalls (line 68: "joinDate edits must re-date checklist tasks; checklist templates must be versioned; tasks owned by a role need an explicit assignee") and the maker-checker table (line 120: "Edit checklist and policy templates: HR_ADMIN; none (audited)").

This phase builds on the committed 1a-3b plans (`docs/superpowers/plans/2026-12-14-hrms-phase-*.md`; the latest commit is 19449114). Do not re-plan them. Their decisions still hold unless a decision below says otherwise. Executors read the spec, this plan, the 3b plan (its Outcome section too), `AGENTS.md` and `.claude/skills/ship-feature/SKILL.md`.

## Decisions this plan makes (the spec left them open)

- **Decision D1. Only `ONBOARDING` is live in 4a; the schema carries all three kinds.**
  - The kind enum is `ENUM('ONBOARDING','OFFBOARDING','PAYROLL')` from the start, so phases 6 and 7 add no enum DDL.
  - `HR_CHECKLIST_LIVE_KINDS = ["ONBOARDING"]` (shared) and the kind registry (D2) are the gate. Every template write, every start and every list filter refuses a kind that is not live with 422 `HR_CHECKLIST_KIND_UNAVAILABLE` "This kind of checklist isn't available yet." Phases 6 and 7 widen the list and register their kind.
  - 4a seeds only "Standard joining". "Standard exit" is seeded in phase 6, and "Monthly payroll inputs" in phase 7, by their own migrations: a template for a kind nobody can start would be dead configuration.
- **Decision D2. The kind registry is the engine's extension point.** `checklist-kinds.ts` maps each live kind to an `HrChecklistKindSpec`:
  - `module`: the HRMS module that gates it (`ONBOARDING` → `onboarding`; 6 → `offboarding`; 7 → `payroll`);
  - `currentAnchor(db, run)`: the anchor as the records say now (`ONBOARDING`: the subject's `User.joinDate`, or null when unset, which keeps the stored anchor);
  - `startableByHr`: whether `POST /checklists` may start it (`ONBOARDING`: yes; 6 will say no, because accepting an exit starts it);
  - `remindWhenSubjectInactive`: `ONBOARDING` false (a deactivated joiner's tasks are nobody's work); 6 will say true (spec 3.8: deactivation happens "even if tasks are still open");
  - `startWindowPastDays`: `ONBOARDING` 30 (D6).

  No module outside `hr-checklists/` switches on a kind string.
- **Decision D3. Templates are versioned by copy, edited whole, and never deleted.**
  - `PUT /checklist-templates/:id` replaces the name, description and the whole ordered task list in one transaction, and bumps `version` by one. The task rows are deleted and re-inserted (task ids are not stable across versions; nothing outside the template references them).
  - A run stores `templateId`, `templateVersion` and `templateName` (a copy, so a rename never changes a started run), plus a full copy of each task.
  - Templates are archived and restored, never deleted. An archived template cannot be started. Its runs are unaffected.
  - Gates follow the research table (line 120, as 3b D4): `hr:config` creates, edits and archives with no maker-checker, audited; `hr:view` or `hr:config` reads (HR, who holds `hr:manage` but not `hr:config`, must pick a template when starting).
  - Limits: name 3-80, description at most 300, 1-50 tasks, task title 3-120, task description at most 500, `offsetDays` -90..365. `(kind, name)` is unique: 409 `HR_CHECKLIST_TEMPLATE_EXISTS`.
- **Decision D4. Task owners and assignees.** The owner role is one of `HR`, `IT`, `MANAGER`, `EMPLOYEE`, `FINANCE`, `ADMIN` (spec 3.3). These are labels for who does the work, not RoleName values and not permissions. Assignees are resolved at start, by one pure function:
  - `EMPLOYEE` → the subject;
  - `MANAGER` → the subject's manager, when that is an active human and not the subject; else unassigned;
  - the others → the template task's `ownerUserId`, when that is an active human and not the subject; else unassigned.
  - `ownerUserId` is allowed only for `HR`, `IT`, `FINANCE` and `ADMIN` ("The manager and the person are found automatically.").
  - **A non-`EMPLOYEE` task never goes to the subject.** Resolution sends it to the queue, and a manual assignment of one to the subject is 422 `HR_CHECKLIST_ASSIGNEE_SUBJECT`. A joiner who is also in HR must not tick off HR's checks on their own joining.
  - **An `EMPLOYEE` task never leaves the subject.** A manual assignment of one to anyone else, or back to the queue (null), is 422 `HR_CHECKLIST_ASSIGNEE_EMPLOYEE_TASK` "This task is for the new joiner and can't be given to someone else." HR can still complete or skip it (Task 4 review).
  - Unassigned tasks, and tasks whose assignee is no longer an active human (computed at read time, never written), form the **HR queue** (People > Checklists > Unassigned).
  - Each task records `assigneeSource`: `AUTO` (resolved) or `MANUAL` (HR chose). Only `AUTO` manager tasks follow a manager change (D8).
- **Decision D5. Who may do what.**
  - `hr:view`: read every run, the queue and a person's runs (`visibleHrSubject` for the person routes).
  - `hr:manage` (module on): start, cancel, skip, reopen any task, reassign, change a due date.
  - The **assignee** (an active human, matched with `sameUserId` on the canonical id): complete, block, and unblock (BLOCKED → TODO) their own task. Nobody else without `hr:manage`. Anything else is the same 404 `HR_CHECKLIST_TASK_NOT_FOUND` as an unknown id (no existence oracle).
  - **No `hr:manage` power on your own run.** Starting, cancelling, skipping, reopening, reassigning or re-dating a task of a run whose subject is the actor is 403 `HR_CHECKLIST_OWN_RUN` "Someone else in HR must change your own checklist." Completing a task assigned to you stays allowed.
  - Permission checks use keys (`requireHrAccess`, `actor.permissions`), never role names.
- **Decision D6. Starting a joining checklist.**
  - `POST /checklists { templateId, subjectUserId }`. The template must be live-kind, `startableByHr` and not archived. The subject must be an active human, not the actor, and must have a join date.
    - No join date: 422 `HR_CHECKLIST_NO_ANCHOR` "Add this person's join date first."
    - A join date more than 30 days ago: 422 `HR_CHECKLIST_ANCHOR_PAST` "A joining checklist can start up to 30 days after the join date." This stops a checklist for a long-serving employee from flooding the next digest with overdue tasks. There is no upper bound: a future join date is fine.
  - The transaction:
    1. share-locks the template (D11);
    2. reads its tasks;
    3. inserts the run with `openKey = "ONBOARDING:user:<subjectId>"` (a P2002 is 409 `HR_CHECKLIST_RUN_EXISTS` "This person already has an open joining checklist.");
    4. copies the tasks with their resolved assignees and `dueDate = anchor + offsetDays`;
    5. audits `hr.checklist_started { runId, templateId, templateVersion }`.
  - After the commit, one in-app notice goes to each distinct assignee (D10).
  - The transactional core is exported as `startHrChecklistRunTx(tx, input)` with no permission checks, for 4b's conversion and 6's exit acceptance. The route wrapper adds the gates.
- **Decision D7. Task actions, run completion and idempotency.** Every action locks the run row `FOR UPDATE` first, then re-reads the task under the lock.
  - **Done** (`{ note? }`): TODO or BLOCKED → DONE, with `doneById` and `doneAt`. A task that needs a document (D9) needs it `verified` while documents is on: 409 `HR_CHECKLIST_DOCUMENT_MISSING` "This task needs the document on file and checked by HR first."
  - **Blocked** (`{ note }`, 3-500 characters): TODO → BLOCKED.
  - **Unblock**: BLOCKED → TODO.
  - **Skip** (`{ note }`, required): TODO or BLOCKED → SKIPPED (`hr:manage`).
  - **Reopen**: DONE or SKIPPED → TODO (`hr:manage`). Reopening a task of a DONE run reopens the run: `openKey` is set again, and a P2002 there is 409 `HR_CHECKLIST_RUN_EXISTS`.
  - **Repeating an action that already happened is a success**: it returns the current view and writes no audit row (a double click, a retry). Any other transition from the current status is 409 `HR_CHECKLIST_TASK_CHANGED` "This task changed. Reload and try again."
  - When the last open task closes (every task DONE or SKIPPED), the same transaction sets the run DONE, `completedAt`, `openKey = null`, and audits `hr.checklist_completed { runId }`.
  - Reopening a task of a DONE run also audits `hr.checklist_reopened { runId }` (entity `HrChecklistRun`), the counterpart of `hr.checklist_completed` (Task 4 review).
  - `hr:manage` may skip a **required** task too: that is the escape hatch for a step that does not apply, and the skip is audited (`hr.checklist_task_skipped`) with its note stored on the task.
  - "HR power" over tasks (skip, reopen a closed task, edit, and acting on a task not assigned to you) needs `hr:manage` AND `hr:view`, the same pair start and cancel need (Task 4 review).
  - **Cancel** (`{ reason }`, `hr:manage`, an OPEN run): CANCELLED, `cancelledAt`, `cancelledById`, `cancelReason`, `openKey = null`. Open tasks stay as they are and are no longer anyone's work.
  - Any action on a task of a run that is not OPEN (except reopen) is 409 `HR_CHECKLIST_RUN_CLOSED` "This checklist is finished or cancelled."
- **Decision D8. Re-dating and the manager follow ("subject sync").**
  - `syncHrChecklistSubject(userId)` re-dates and re-resolves every OPEN run of a live kind whose subject is that user. Per run, in its own transaction (run row `FOR UPDATE`, then a `LOCK IN SHARE MODE` read of the subject's `joinDate` and `managerId`, at READ COMMITTED):
    - if the kind's `currentAnchor` is non-null and differs from `run.anchorDate`: set the anchor, set `dueDate = anchor + offsetDays` on TODO and BLOCKED tasks (DONE and SKIPPED keep theirs, spec 3.3), and audit `hr.checklist_redated { runId, tasks: <count> }` (no dates: the audit rule is ids only);
    - for TODO and BLOCKED tasks with `ownerRole MANAGER` and `assigneeSource AUTO`: set `assigneeId` to the resolution of D4 against the current manager, and audit `hr.checklist_task_reassigned { runId, taskId, reason: "manager_changed" }` per moved task;
    - a sync that changes nothing writes nothing.
  - **It always runs after the anchor's write has committed, never inside a transaction that holds User row locks.** The user PATCH holds the subject's User row `FOR UPDATE` (`lockProfileSubject`), and a task action holds the run, then share-locks the actor's User row through the audit foreign key. Nesting the two would deadlock. Phase 6's LWD_CHANGE apply must call it after its commit too.
  - **The hooks.** The user PATCH (`user.controller.ts`, when `joinDate` or `managerId` was sent) and the CSV import (`updateImportedUser` when it wrote `joinDate`; the pass-2 manager update) call `syncHrChecklistSubjectSafely(userId)` after their write. It awaits the sync, never throws, and logs only `[hr-checklist-sync] <userId>: <code>`. A failed sync never fails the user save.
  - The daily digest (D10) **reconciles** every OPEN run first, so a missed hook (a failure, or a writer nobody wired) is repaired by the next morning.
  - It does not run on a module switch: re-dating is data upkeep, so it runs even while onboarding is switched off, and dates are right when it comes back on.
- **Decision D9. A task that needs a document (S6, section 7 3a).**
  - A template task may name `requiresDocumentTypeId`. The type must exist and be neither `MEDICAL` (`isHealthHrDocumentType`) nor `POLICY_ACK`: 422 `HR_CHECKLIST_DOCUMENT_TYPE` "Choose a document type from the list." A health document's existence must never reach a manager or an IT assignee through a checklist (3a D7).
  - The task view carries `documentRequirement: { typeName, state }`, with `state`:
    - `verified`: an on-file document of that type for the subject is VERIFIED or NOT_REQUIRED;
    - `uploaded`: one is PENDING;
    - `missing`: none (deleted, purged and REJECTED rows do not count).
  - Everyone who sees the task sees the same words and **never a link, a file name or a document id** (S6). HR's run page links to the person's Documents tab by the person, not by document.
  - The gate on Done applies only while documents is enabled (D7). With documents off, the state is still shown and Done is allowed, so a switched-off module never traps a checklist.
- **Decision D10. The overdue digest and the assignment notice.**
  - A daily worker runs at 08:30 server time, with its own `runOncePerTick("hr-checklist-digest", "day")` and `runForEveryOrg`, outside any `SLA_ENABLED` gate. It is 15 minutes after the 3b expiry sweep, so the two mails do not race each other.
  - Per org it does nothing unless at least one live kind's module is enabled. Steps:
    1. reconcile (D8);
    2. pick candidates: TODO or BLOCKED tasks of OPEN runs whose kind's module is enabled, `dueDate < today`, skipping runs whose subject is not an active human unless the kind says `remindWhenSubjectInactive` (at most 5000 per org);
    3. claim each with a conditional `updateMany` on `lastRemindedOn` (`IS NULL OR <= today - 7`), so **the first reminder goes the day after the due date and repeats weekly while the task stays open**, never daily;
    4. send one notice per assignee who is an active human, and one notice per HR digest recipient when any claimed task is in the HR queue.
  - HR digest recipients use the 3b rule: active humans holding ONE role that grants both `hr:manage` and `hr:view`. This rule is extracted from `document-expiry.ts` into `services/hr-recipients.ts` with no behaviour change.
  - Category `hr.checklist_overdue` (new): BCC-exempt by its `hr.` prefix, `emailLeaveRequested` toggle (it asks someone to act, like `hr.document_expiring`). The copy is fixed. It names no person, no task and no count:
    - to an assignee: title "You have overdue checklist tasks", body "Open My work to see them.", link `/app/my-work#hr-tasks`;
    - to HR: title "Some checklist tasks are overdue and have no owner", body "Open People > Checklists > Unassigned to give them an owner.", link `/app/people/checklists?view=unassigned`.
  - Category `hr.checklist_assigned` (new, `SETTINGS_FIELD` null: **in-app only**, like `hr.policy_published`):
    - title "You have new checklist tasks", body "Open My work to see them.", link `/app/my-work#hr-tasks`;
    - sent after the commit through `runInBackground`, one per distinct new assignee: on start, on a manual reassignment (to the new assignee only), and on a manager follow.
  - A notice failure is logged by error code only and never stops the sweep. Reminders are claimed before they are sent: a lost notice is better than a repeated one (the 3b residual).
- **Decision D11. Lock order** (the 1b, 3a and 3b rules stand: User rows ascending `FOR UPDATE` → request → settings → profile/document; a type row before User rows; a policy row before User rows):
  - **template row → run row → task rows → User rows.** Start takes the template `LOCK IN SHARE MODE`. A template edit or archive takes it `FOR UPDATE`. Every task action, cancel and sync takes the run `FOR UPDATE`.
  - **No 4a path takes a User row `FOR UPDATE`.** User rows are reached only by plain reads, by the sync's `LOCK IN SHARE MODE` read of the subject (after the run lock), and by `auditTx`'s foreign key share lock on the actor (last).
  - No path locks a template after a run, or a run after a User row lock it holds `FOR UPDATE`. Sync runs post-commit (D8).
  - Every write runs at READ COMMITTED (`HR_TX_OPTIONS`). Contention (1205/1213, P2028/P2034) is 409 `HR_REQUEST_BUSY` via `isHrLockContention`.
- **Decision D12. Module gates (3b D8 spirit).**
  - Every write (template writes, start, cancel, task actions) needs its kind's module enabled (`assertHrmsModuleEnabled`).
  - HR reads (templates, runs, the queue, a person's runs) work when it is off.
  - With a kind's module off, nobody is ASKED: My tasks omits that kind's tasks, the digest skips it, and no assignment notice is sent.
- **Decision D13. "Today" and the views.**
  - "Today" is the server zone's day: `todayKeyFor(now, null, serverTimezone)`, as the 3b expiry sweep uses.
  - Every task view carries the server-computed `dueState` (`done | overdue | today | upcoming`) and `overdueDays`.
  - Every run view carries `progress { done, total, overdue }`.
  - The web formats these and never reads the browser clock for due dates.
- **Decision D14. Free text is HR data (section 7 "Every phase").**
  - These fields may hold personal details: template and task descriptions, task notes, and a run's `cancelReason`.
  - They are never logged, never put in an audit row, a notice or a mail, and never reach Ask AI or analytics (D16).
  - Every note and reason field carries the help text "Don't type personal details here."
  - Hidden formatting characters are refused with the 3b `hasHiddenFormatting` rule.
  - None is "sensitive" in the field-cipher sense, so `TENANT_CLIENT_OMIT` and `HR_CIPHER_COLUMNS` are unchanged. The phase 6 anonymiser must null them for a subject past retention. Task 11 records that in spec section 7 and in the tracker.
- **Decision D15. What a non-HR assignee sees (data minimisation).**
  - Through `/profile/me/checklist-tasks`, an assignee gets their own open tasks only: the title, the description, the due state, their own task's note, the document state words (D9), the kind label, and the subject as `HrPersonRef` (name and avatar).
  - They never get the run's other tasks, the template, the join date, or other assignees.
- **Decision D16. The AI and analytics boundary grows.**
  - `hr-documents-ai-boundary.test.ts` refuses any guarded module that mentions or reaches `services/hr-checklists/` or the four tables. The new pattern is `hr-checklists|HrChecklist|hrChecklist`.
  - `askAiAuditExclusion()` excludes the `hr.checklist_` audit actions and the four entities.
  - `my_notifications` already excludes every `hr.*` category (3b), so the two new categories are covered. A test pins it.
- **Decision D17. Ship surfaces.**
  - No new env var, volume, entitlement or plan field. The onboarding module and `hrmsOnboardingEnabled` exist since 1a, so the six entitlement places are untouched.
  - Help articles, API.md, README, NEW_ORGANIZATION_SETUP, the landing page, the deck, CHANGELOG and VERSION wait for phase 8 (3a D18, 3b D19).
- **Decision D18. My tasks lives on My work.**
  - My work (`/app/my-work`) has no permission gate and is every person's queue, which is where a manager, an IT owner or a joiner looks.
  - A "Checklist tasks" card (anchor `#hr-tasks`) renders above the planning buckets only when the person has at least one open task of an enabled kind.
  - There is no new nav entry and no Dashboard widget in 4a (spec 3.11's "widgets" are met by this card plus the notices).

## Global Constraints

- Branch `V30-hrms`. **One commit for the whole phase, made in Task 11 after the final review**: `feat(hrms): phase 4a - checklist engine, re-dating, overdue digest and My tasks`. No task commits on its own. Never push, merge, tag or bump VERSION. No attribution lines. **Never commit `package-lock.json`** (it has a pre-existing change that stays out).
- **HICS data is confidential.** Never use real names, HICS people, balances or documents in the repo. Tests, fixtures and screenshots use invented, masked data only ("Asha Test", "Ravi Test", `example.com` addresses).
- **No PII in logs, audit metadata, error messages, emails, notifications or AI prompts.**
  - Log lines carry ids and `errorCodeOf` codes only.
  - Every new audit row and notification carries ids (and counts or field names) only: no task titles, no template names, no notes, no reasons, no dates.
  - Every error message is fixed text that never quotes input.
- **Key material is never printed.** Never edit `apps/api/.env`. 4a adds no cipher column. Tests use the throwaway `HR_DATA_KEYS` ring already in `apps/api/vitest.config.ts` / `vitest.integration.config.ts`.
- **The dev box sends REAL email.** Live checks point SMTP at a sink on `127.0.0.1:2525`, run the API on `API_PORT=4100` and the web on port **5175**. Never use 4000, 5173 or 5174.
- `orgId` comes only from `requireTenantContext()`, never from input.
- **Tenant migrations** copy the 3b style (`apps/api/prisma/migrations/20261214150000_hrms_policies_expiry/migration.sql`) and run on MariaDB 10.4. The new folder is `20261215100000_hrms_checklists`. It is **guarded and rerunnable**:
  - a `-- @rerunnable` header;
  - every DDL behind an `information_schema` check + `PREPARE/EXECUTE/DEALLOCATE PREPARE`;
  - `CREATE TABLE IF NOT EXISTS`, never `ADD COLUMN IF NOT EXISTS`;
  - the utf8mb4_unicode_ci charset;
  - no foreign keys (1b D6);
  - every INSERT is `INSERT ... SELECT ... WHERE NOT EXISTS`.

  **`sensitive` is a MySQL reserved word**: backtick it wherever it appears, including in a subselect on `HrDocumentType`. `tests/unit/migration-portability.test.ts` stays green.
- **Prisma enum names clash** between `@prisma/client` and `@timesheet/shared` (`HrChecklistKind`, `HrChecklistOwnerRole`, `HrChecklistRunStatus`, `HrChecklistTaskStatus`): import the shared ones under an alias (`type HrChecklistKind as SharedHrChecklistKind`).
- **Lock order:** D11 plus the earlier rules. Template → run → task → User. No 4a path takes a User row `FOR UPDATE`. The subject sync runs only after its anchor's write has committed.
- **Permission keys, never role names.** Gates use `requireHrAccess(key)` / `requireAnyHrAccess(...)` / `actor.permissions`. Owner and assignee checks use `sameUserId` and canonical ids.
- `validate()` discards its parse. Controllers and services parse with STRICT zod schemas built with `hrStrictObject` (fixed messages). No `z.coerce` on bodies or queries.
- After ANY change under `packages/shared/src`, run `npm run build -w packages/shared` before API or web tests.
- Every audit action and notification category is `hr.*` (BCC-exempt by prefix; never added to `NO_AUDIT_BCC`). `/api/audit` hides them from callers without `hr:view` (S4, already built).
- The Ask AI / analytics boundary is extended (D16), never weakened.
- **"Today" is the server zone's day** (`todayKeyFor(now, null, serverTimezone)`). The web never reads the browser clock for due dates: views carry server-computed state (D13).
- React Query keys start with `["hr", ...]`. Fire-and-forget promises go through `runInBackground` (`npm run lint:promises`).
- **UI:** plain-English copy, 44px touch targets, no horizontal scroll at 360px, both themes, cards below md and tables from md. **No ids are shown to users**: ids live in URLs and requests only.
- **The lint ratchet ceiling is 672, and the count is AT 672 (zero headroom)**: new code must add no warnings. Never edit `lint-baseline.json`.
- **Integration tests run only through `apps/api/vitest.integration.config.ts`** against the `*_test` databases.
- Do not start servers before Task 11.
- Models per task are named in each task header. Opus implements and reviews security, auth/permissions, migrations and concurrency. Sonnet implements and reviews UI. One implementer at a time, one review per task. Re-review only when the review found a blocking issue.

## Review Focus

1. **A join date moves after the checklist started.** Asha's join date moves from the 5th to the 19th after HR started her checklist. Two tasks are done and one has a due date HR changed by hand.
   - Her open tasks move 14 days.
   - The done ones keep their dates.
   - The hand-dated task keeps its shift relative to the new join date.
   - Saving the same date again writes nothing.
   - If the hook failed, the next digest run's reconcile makes the same change.

   Pinned in Tasks 5 and 11.
2. **Her manager changes mid-checklist.**
   - The auto-assigned manager tasks move to the new manager, who gets an in-app notice.
   - A manager task HR reassigned by hand stays where HR put it.
   - The old manager's My tasks no longer shows them.
   - A new manager who is Asha herself (impossible by the org rules, but defend anyway) or an inactive person leaves the task in the HR queue.

   Pinned in Task 5.
3. **Double clicks and races.**
   - Two "Done" clicks complete the task once, with one audit row.
   - The last task closing completes the run exactly once.
   - Two HR people starting Asha's checklist at once get one run and one 409 `HR_CHECKLIST_RUN_EXISTS`.
   - A re-date racing a task action never deadlocks (or answers 409 `HR_REQUEST_BUSY`, never a 500).

   Pinned in Tasks 3, 4 and 5 (real MySQL).
4. **What a non-HR assignee learns.** An IT person assigned "Prepare laptop" sees only that task, Asha's name and the due state. A manager whose task needs Asha's PAN card sees "Checked" or "Not on file yet", never a link or a file name (S6).
   - A template cannot require a MEDICAL type.
   - No mail or notice names a person, a task or a count.
   - Ask AI reads none of it.

   Pinned in Tasks 2, 3, 6 and 7.
5. **The digest is useful, not noisy.**
   - One notice per assignee per run, however many tasks.
   - Tasks nobody owns (or whose owner left) go to HR's digest.
   - A still-overdue task is reminded again after 7 days, not daily.
   - With onboarding switched off, nothing is sent and My tasks hides those tasks.
   - A deactivated joiner's tasks are never reminded.

   Pinned in Tasks 6 and 8.

---

## File map

| File | Responsibility | Task |
|---|---|---|
| `packages/shared/src/hrms-checklists.ts` (new), `packages/shared/src/index.ts` | the checklist contract: kinds, owners, statuses, limits, schemas, views | 1 |
| `apps/api/prisma/schema.prisma`, `prisma/migrations/20261215100000_hrms_checklists/` (new), `tests/helpers/hr-change-world.ts` | four tables, enums, the "Standard joining" seed, the test world | 1 |
| `apps/api/src/services/hr-checklists/checklist-kinds.ts` (new), `checklist-rules.ts` (new, pure), `template.service.ts` (new) | kind registry, pure rules, templates | 2 |
| `apps/api/src/services/hr-checklists/run.service.ts` (new), `run-views.ts` (new), `checklist-notices.ts` (new), `src/services/notify.service.ts`, `src/services/template-store.service.ts` | start, cancel, the read views, the assigned notice and both categories | 3 |
| `apps/api/src/services/hr-checklists/task.service.ts` (new) | task actions, run completion, reopen | 4 |
| `apps/api/src/services/hr-checklists/checklist-sync.ts` (new), `src/controllers/user.controller.ts` | re-dating, the manager follow, the post-commit hooks | 5 |
| `apps/api/src/services/hr-checklists/checklist-digest.ts` (new), `src/services/hr-recipients.ts` (new, extracted), `src/services/hr-documents/document-expiry.ts`, `src/workers/hr-checklist-digest.worker.ts` (new), `src/server.ts` | reconcile + overdue sweep + worker | 6 |
| `apps/api/src/controllers/hr-checklists.controller.ts` (new), `hrms.controller.ts`, `src/utils/hr-audit-visibility.ts`, `tests/unit/hr-documents-ai-boundary.test.ts` | routes, the Ask AI audit exclusion, the AI boundary | 7 |
| `apps/web/src/services/hr-api.ts`, `lib/hr-checklists.ts` (new), `components/people/HrMyTasksCard.tsx` (new), `HrChecklistTaskRow.tsx` (new), `HrChecklistNoteDialog.tsx` (new), `pages/MyWork.tsx` | the web client, pure labels, My tasks | 8 |
| `apps/web/src/pages/PeopleChecklists.tsx` (new), `components/people/HrChecklistRuns.tsx` (new), `HrChecklistRunView.tsx` (new), `HrChecklistAssignDialog.tsx` (new), `HrChecklistDueDialog.tsx` (new), `HrPersonChecklists.tsx` (new), `HrChecklistStartDialog.tsx` (new), `pages/PeoplePerson.tsx`, `App.tsx`, `components/Sidebar.tsx` | People > Checklists, the run page, the person card, nav | 9 |
| `apps/web/src/components/people/HrChecklistTemplates.tsx` (new), `HrChecklistTemplateDialog.tsx` (new), `pages/People.tsx`, `App.tsx` | People > HR templates | 10 |

---

### Task 1: The shared contract, the migration, the seeded template and the test world

**Migration, schema, contract. Implementer: Opus. Review: Opus.**

**Files:**
- Create: `packages/shared/src/hrms-checklists.ts`; modify `packages/shared/src/index.ts` (`export * from "./hrms-checklists.js"`)
- Modify: `apps/api/prisma/schema.prisma` (after the 3b models)
- Create: `apps/api/prisma/migrations/20261215100000_hrms_checklists/migration.sql`
- Modify: `apps/api/tests/helpers/hr-change-world.ts`:
  - the four tables, with their unique keys (`HrChecklistTemplate.code`, `(kind, name)`, `HrChecklistRun.openKey`);
  - `$queryRaw` logs `FOR UPDATE` and `LOCK IN SHARE MODE` on `HrChecklistTemplate`, `HrChecklistRun` and `User`.
- Create: `apps/api/tests/unit/hrms-checklists-migration.test.ts`, `apps/api/tests/unit/hrms-checklists-schema.test.ts`

**Interfaces:**
- Produces (Prisma):

```prisma
enum HrChecklistKind { ONBOARDING OFFBOARDING PAYROLL }
enum HrChecklistOwnerRole { HR IT MANAGER EMPLOYEE FINANCE ADMIN }
enum HrChecklistRunStatus { OPEN DONE CANCELLED }
enum HrChecklistTaskStatus { TODO DONE SKIPPED BLOCKED }
enum HrChecklistAssigneeSource { AUTO MANUAL }

/// A checklist template (spec 3.3; plan 4a D1, D3). Versioned by copy: runs never read it after start. No FKs (1b D6).
model HrChecklistTemplate {
  id          String          @id @default(uuid()) @db.VarChar(191)
  code        String?         @unique @db.VarChar(40)    // 'STANDARD_JOINING' on the seeded row; null for HR-made ones
  kind        HrChecklistKind
  name        String          @db.VarChar(80)
  description String?         @db.VarChar(300)
  version     Int             @default(1)
  archivedAt  DateTime?
  createdById String?         @db.VarChar(191)           // null for the seeded row
  updatedById String?         @db.VarChar(191)
  createdAt   DateTime        @default(now())
  updatedAt   DateTime        @updatedAt
  @@unique([kind, name])
  @@index([kind, archivedAt])
}

model HrChecklistTemplateTask {
  id                     String               @id @default(uuid()) @db.VarChar(191)
  templateId             String               @db.VarChar(191)
  title                  String               @db.VarChar(120)
  description            String?              @db.VarChar(500)
  ownerRole              HrChecklistOwnerRole
  ownerUserId            String?              @db.VarChar(191)   // HR | IT | FINANCE | ADMIN only (D4)
  offsetDays             Int                  @db.SmallInt       // -90..365, relative to the anchor
  required               Boolean              @default(true)
  requiresDocumentTypeId String?              @db.VarChar(191)   // never MEDICAL or POLICY_ACK (D9)
  sortOrder              Int
  @@index([templateId, sortOrder])
}

/// One person's checklist (spec 3.3). subjectUserId is nullable for 4b (pre-joiners) and 7 (payroll); 4a always sets it.
model HrChecklistRun {
  id              String               @id @default(uuid()) @db.VarChar(191)
  templateId      String               @db.VarChar(191)
  templateVersion Int
  templateName    String               @db.VarChar(80)    // a copy: a rename never changes a started run (D3)
  kind            HrChecklistKind
  subjectUserId   String?              @db.VarChar(191)
  anchorDate      DateTime             @db.Date
  status          HrChecklistRunStatus @default(OPEN)
  openKey         String?              @unique @db.VarChar(191)   // "<kind>:user:<subjectId>" while OPEN; null otherwise (S7 pattern)
  startedById     String               @db.VarChar(191)
  cancelledById   String?              @db.VarChar(191)
  cancelReason    String?              @db.VarChar(500)            // free text (D14)
  completedAt     DateTime?
  cancelledAt     DateTime?
  createdAt       DateTime             @default(now())
  updatedAt       DateTime             @updatedAt
  @@index([status, kind])
  @@index([subjectUserId])
}

model HrChecklistTask {
  id                     String                    @id @default(uuid()) @db.VarChar(191)
  runId                  String                    @db.VarChar(191)
  title                  String                    @db.VarChar(120)
  description            String?                   @db.VarChar(500)
  ownerRole              HrChecklistOwnerRole
  assigneeId             String?                   @db.VarChar(191)
  assigneeSource         HrChecklistAssigneeSource @default(AUTO)
  offsetDays             Int                       @db.SmallInt       // a manual due date rewrites it (D8)
  dueDate                DateTime                  @db.Date
  required               Boolean
  requiresDocumentTypeId String?                   @db.VarChar(191)
  sortOrder              Int
  status                 HrChecklistTaskStatus     @default(TODO)
  note                   String?                   @db.VarChar(500)   // free text (D14)
  doneById               String?                   @db.VarChar(191)
  doneAt                 DateTime?
  lastRemindedOn         DateTime?                 @db.Date           // D10 claim
  createdAt              DateTime                  @default(now())
  updatedAt              DateTime                  @updatedAt
  @@index([runId, sortOrder])
  @@index([assigneeId, status])
  @@index([status, dueDate])
}
```

- The migration does, in order:
  1. four guarded `CREATE TABLE`s, with the enums as MySQL `ENUM(...)` in the order above;
  2. the guarded seed of "Standard joining": one template row with a **fixed UUID literal** id (named in the header), code `STANDARD_JOINING`, kind `ONBOARDING`, version 1. It is guarded `WHERE NOT EXISTS (code = 'STANDARD_JOINING' OR (kind = 'ONBOARDING' AND name = 'Standard joining'))`. The table is new, so the second arm only matters on a rerun after HR renamed things.
  3. its tasks, inserted only `WHERE EXISTS (the template with that fixed id) AND NOT EXISTS (any task of that template)`, so a rerun never duplicates them and an HR edit (which re-inserts tasks) is never undone. Document requirements are subselects by code: `(SELECT id FROM HrDocumentType WHERE code = 'PAN_CARD' LIMIT 1)`. NULL when that type is missing.

  The seeded tasks (title, owner, offset, required, document) are plain English:

  | # | Title | Owner | Days | Required | Document |
  |---|---|---|---|---|---|
  | 1 | Send the welcome email and first-day plan | HR | -3 | yes | |
  | 2 | Prepare the laptop and work accounts | IT | -2 | yes | |
  | 3 | Set up building access and the ID card | ADMIN | 0 | yes | |
  | 4 | Share your PAN card | EMPLOYEE | 0 | yes | PAN_CARD |
  | 5 | Fill in your bank and emergency contact details in My HR profile | EMPLOYEE | 3 | yes | |
  | 6 | First-week check-in | MANAGER | 5 | yes | |
  | 7 | Share your address proof | EMPLOYEE | 7 | yes | ADDRESS_PROOF |
  | 8 | Read and accept the company policies | EMPLOYEE | 7 | yes | |
  | 9 | Add to payroll and statutory registrations (PF and ESI where they apply) | FINANCE | 7 | yes | |
  | 10 | Share your degree certificate | EMPLOYEE | 14 | no | DEGREE_CERTIFICATE |
  | 11 | 30-day check-in | MANAGER | 30 | no | |

  The header says what and why (spec 3.3; plan 4a D1, D3, D9), "no FK (1b D6)", "only ONBOARDING is live; OFFBOARDING and PAYROLL are seeded by phases 6 and 7", and "task text and notes are free text: never logged or audited (D14)".
- Produces (`hrms-checklists.ts`; zod from the shared package; `HrPersonRef` is a type import from `./hrms.js`; schemas use `hrStrictObject`, `HR_UNKNOWN_KEY_MESSAGE` and `hasHiddenFormatting` from the 3a/3b modules):

```ts
export const hrChecklistKinds = ["ONBOARDING", "OFFBOARDING", "PAYROLL"] as const;
export type HrChecklistKind = (typeof hrChecklistKinds)[number];
/** D1: the kinds the engine serves now. Phases 6 and 7 widen it. */
export const HR_CHECKLIST_LIVE_KINDS: readonly HrChecklistKind[] = ["ONBOARDING"];
export const HR_CHECKLIST_KIND_LABELS: Record<HrChecklistKind, string> = { ONBOARDING: "Joining", OFFBOARDING: "Exit", PAYROLL: "Monthly payroll" };
export const hrChecklistOwnerRoles = ["HR", "IT", "MANAGER", "EMPLOYEE", "FINANCE", "ADMIN"] as const;
export type HrChecklistOwnerRole = (typeof hrChecklistOwnerRoles)[number];
export const HR_CHECKLIST_OWNER_LABELS: Record<HrChecklistOwnerRole, string> =
  { HR: "HR", IT: "IT", MANAGER: "Their manager", EMPLOYEE: "The person", FINANCE: "Finance", ADMIN: "Admin" };
/** D4: the owners a template may name a person for. */
export const HR_CHECKLIST_NAMED_OWNER_ROLES: readonly HrChecklistOwnerRole[] = ["HR", "IT", "FINANCE", "ADMIN"];
export const hrChecklistRunStatuses = ["OPEN", "DONE", "CANCELLED"] as const;
export type HrChecklistRunStatus = (typeof hrChecklistRunStatuses)[number];
export const hrChecklistTaskStatuses = ["TODO", "DONE", "SKIPPED", "BLOCKED"] as const;
export type HrChecklistTaskStatus = (typeof hrChecklistTaskStatuses)[number];
export const HR_CHECKLIST_NAME_MIN = 3, HR_CHECKLIST_NAME_MAX = 80, HR_CHECKLIST_DESCRIPTION_MAX = 300;
export const HR_CHECKLIST_TASK_TITLE_MIN = 3, HR_CHECKLIST_TASK_TITLE_MAX = 120, HR_CHECKLIST_TASK_DESCRIPTION_MAX = 500;
export const HR_CHECKLIST_TASKS_MAX = 50, HR_CHECKLIST_OFFSET_MIN = -90, HR_CHECKLIST_OFFSET_MAX = 365;
export const HR_CHECKLIST_NOTE_MIN = 3, HR_CHECKLIST_NOTE_MAX = 500;
export const HR_CHECKLIST_START_PAST_DAYS = 30;       // D6
export const HR_CHECKLIST_REMIND_EVERY_DAYS = 7;      // D10
export interface HrChecklistTemplateTaskInput {
  title: string; description: string | null; ownerRole: HrChecklistOwnerRole; ownerUserId: string | null;
  offsetDays: number; required: boolean; requiresDocumentTypeId: string | null;
}
export interface HrChecklistTemplateInput { kind: HrChecklistKind; name: string; description: string | null; tasks: HrChecklistTemplateTaskInput[] } // order = array order
export const hrChecklistTemplateInputSchema: z.ZodType<HrChecklistTemplateInput>;  // strict; trims; "" -> null; limits above; whole-number offsets; ownerUserId only for named owners; ids UUID or 1-191 chars (User ids are not all UUIDs: check the 1b USER_ID_MAX rule); hidden formatting refused
export const hrChecklistArchiveSchema: z.ZodType<{ archived: boolean }>;
export const hrChecklistStartSchema: z.ZodType<{ templateId: string; subjectUserId: string }>;
export const hrChecklistCancelSchema: z.ZodType<{ reason: string }>;            // 3-500
export const hrChecklistDoneSchema: z.ZodType<{ note?: string }>;               // optional, 3-500 when present
export const hrChecklistNoteSchema: z.ZodType<{ note: string }>;                // block and skip: required, 3-500
export const hrChecklistTaskEditSchema: z.ZodType<{ assigneeId?: string | null; dueDate?: string }>; // at least one key; dueDate YYYY-MM-DD, a real day
export type HrChecklistDueState = "done" | "overdue" | "today" | "upcoming";
export type HrChecklistDocumentState = "missing" | "uploaded" | "verified";
export interface HrChecklistTemplateTaskView {
  id: string; title: string; description: string | null; ownerRole: HrChecklistOwnerRole; owner: HrPersonRef | null;
  offsetDays: number; required: boolean; requiresDocumentType: { id: string; name: string } | null;
}
export interface HrChecklistTemplateView {
  id: string; kind: HrChecklistKind; name: string; description: string | null; version: number; archived: boolean; seeded: boolean;
  taskCount: number; updatedAt: string; can: { edit: boolean; archive: boolean; start: boolean };
}
export interface HrChecklistTemplateDetailView extends HrChecklistTemplateView { tasks: HrChecklistTemplateTaskView[] }
export interface HrChecklistTaskView {
  id: string; title: string; description: string | null; ownerRole: HrChecklistOwnerRole;
  assignee: HrPersonRef | null; assigneeInactive: boolean; dueDate: string; dueState: HrChecklistDueState; overdueDays: number;
  status: HrChecklistTaskStatus; required: boolean; note: string | null; doneAt: string | null; doneBy: HrPersonRef | null;
  documentRequirement: { typeName: string; state: HrChecklistDocumentState } | null;
  can: { complete: boolean; block: boolean; unblock: boolean; skip: boolean; reopen: boolean; edit: boolean };
}
export interface HrChecklistProgress { done: number; total: number; overdue: number }
export interface HrChecklistRunSummary {
  id: string; kind: HrChecklistKind; subject: HrPersonRef & { active: boolean }; templateName: string; templateVersion: number;
  anchorDate: string; status: HrChecklistRunStatus; progress: HrChecklistProgress; startedAt: string; completedAt: string | null; cancelledAt: string | null;
}
export interface HrChecklistRunView extends HrChecklistRunSummary { tasks: HrChecklistTaskView[]; cancelReason: string | null; can: { cancel: boolean } }
export interface HrChecklistRunsPage { items: HrChecklistRunSummary[]; nextCursor: string | null }
export interface HrUnassignedChecklistTask { runId: string; kind: HrChecklistKind; subject: HrPersonRef; task: HrChecklistTaskView }
export interface HrUnassignedChecklistPage { items: HrUnassignedChecklistTask[]; nextCursor: string | null }
/** D15: what an assignee gets. No run id, no other tasks, no anchor. */
export interface HrMyChecklistTask { kind: HrChecklistKind; subject: HrPersonRef; task: HrChecklistTaskView }
export interface HrMyChecklistTasksView { items: HrMyChecklistTask[] }   // open tasks of enabled kinds, overdue first, then by due date
```

  The fixed messages are:
  - "Enter a name of 3 to 80 characters."
  - "Enter a description of at most 300 characters."
  - "Enter a task title of 3 to 120 characters."
  - "Enter a task description of at most 500 characters."
  - "Add between 1 and 50 tasks."
  - "Enter a number of days between -90 and 365."
  - "The manager and the person are found automatically."
  - "Choose a person from the list."
  - "Enter a note of 3 to 500 characters."
  - "Enter a real date."
  - "Change the owner or the due date."
  - "Remove hidden formatting characters."

- [ ] **Step 1: Write the failing tests**
  - `hrms-checklists-migration.test.ts` (the comment-stripped SQL helper of `hrms-policies-migration.test.ts`):

```ts
it("is marked @rerunnable and every CREATE sits behind its information_schema guard");
it("creates the four tables IF NOT EXISTS with the house charset and no foreign keys");
it("the kind, owner, status and source ENUMs match the shared lists in order");
it("seeds Standard joining once, under a fixed id, guarded on its code and name; its tasks only when the template has none");
it("requires document types by code through subselects, never MEDICAL or POLICY_ACK codes, and backticks any `sensitive` reference");
it("Prisma models and the migration list the same columns");
it("seeds no OFFBOARDING or PAYROLL template (D1)");
```

  - `hrms-checklists-schema.test.ts`:

```ts
it("hrChecklistTemplateInputSchema is strict, trims, turns '' into null, and enforces every limit");
it("refuses an ownerUserId on a MANAGER or EMPLOYEE task with the fixed message");
it("refuses a fractional or out-of-range offset and 0 or 51 tasks");
it("refuses hidden formatting in a title, a description and a note");
it("hrChecklistTaskEditSchema needs at least one key and refuses 2026-02-30");
it("no issue message contains the input it refused"); // marker string, as in 3a/3b
it("HR_CHECKLIST_LIVE_KINDS is exactly ONBOARDING in 4a");
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/api -- tests/unit/hrms-checklists-migration.test.ts tests/unit/hrms-checklists-schema.test.ts`
Expected: FAIL (missing files and exports).

- [ ] **Step 3: Implement** the schema, the migration, the shared module and the world tables, to the Interfaces.

- [ ] **Step 4: Run the tests to verify they pass; validate, generate and type-check**

Run: `npm run build -w packages/shared && npm run test -w apps/api -- tests/unit/hrms-checklists-migration.test.ts tests/unit/hrms-checklists-schema.test.ts tests/unit/migration-portability.test.ts tests/unit/hr-rekey.test.ts && cd apps/api && npx prisma validate --schema prisma/schema.prisma && cd ../.. && npm run prisma:generate -w apps/api && npm run lint -w apps/api`
Expected: PASS; schema valid; tsc exit 0; `hr-rekey.test.ts` green with no registry change (no new `*Enc` column). If `prisma generate` hits EPERM, a running dev server holds the engine DLL: report it, and never kill a process you did not start.

---

### Task 2: The kind registry, the pure rules and the template service

**Permissions, validation, the health-document rule. Implementer: Opus. Review: Opus.**

**Files:**
- Create: `apps/api/src/services/hr-checklists/checklist-kinds.ts`, `checklist-rules.ts` (pure), `template.service.ts`
- Create: `apps/api/tests/unit/hr-checklist-rules.test.ts`, `apps/api/tests/unit/hr-checklist-templates.test.ts`

**Interfaces:**
- Consumes: Task 1; `assertHrmsModuleEnabled`, `getHrmsStatus`; `isHealthHrDocumentType`; `auditTx`; `HR_TX_OPTIONS`, `isHrLockContention`; `sameUserId`; `todayKeyFor` + `serverTimezone`.
- Produces (`checklist-kinds.ts`):

```ts
export interface HrChecklistKindSpec {
  kind: HrChecklistKind;
  module: HrmsModule;
  /** The anchor as the records say now (YYYY-MM-DD), or null to keep the stored one. ONBOARDING: the subject's User.joinDate. */
  currentAnchor(db: Prisma.TransactionClient, run: { subjectUserId: string | null }): Promise<string | null>;
  startableByHr: boolean;
  remindWhenSubjectInactive: boolean;
  startWindowPastDays: number | null;
}
/** Only the live kinds (D1). Unknown or not live -> null. */
export function hrChecklistKindSpec(kind: unknown): HrChecklistKindSpec | null;
/** Throws 422 HR_CHECKLIST_KIND_UNAVAILABLE "This kind of checklist isn't available yet." */
export function requireHrChecklistKind(kind: unknown): HrChecklistKindSpec;
export function liveHrChecklistKindSpecs(): readonly HrChecklistKindSpec[];
/** "<kind>:user:<subjectId>" (D6), or "sha256:<hex>" of it when longer than VARCHAR(191) (the hrPendingKey rule);
 *  4b adds the pre-joiner form. Built in Task 1 as services/hr-checklists/checklist-keys.ts; this module re-exports it. */
export function hrChecklistOpenKey(kind: HrChecklistKind, subjectUserId: string): string;
```

- Produces (`checklist-rules.ts`, pure, no Prisma import):

```ts
/** anchor + offsetDays, UTC day arithmetic; a fixed RangeError on an impossible day. */
export function hrChecklistDueDate(anchor: string, offsetDays: number): string;
/** The inverse, for a manual due date (D8): whole days from anchor to dueDate. */
export function hrChecklistOffsetFor(anchor: string, dueDate: string): number;
/** DONE/SKIPPED -> done; dueDate < today -> overdue; == today -> today; else upcoming. overdueDays = max(0, today - dueDate). */
export function hrChecklistDueState(status: HrChecklistTaskStatus, dueDate: string, today: string): { dueState: HrChecklistDueState; overdueDays: number };
/** D4. active(id) says whether an id is an active human. */
export function resolveHrChecklistAssignee(
  task: { ownerRole: HrChecklistOwnerRole; ownerUserId: string | null },
  subject: { id: string; managerId: string | null },
  active: (id: string) => boolean
): string | null;
/** D9: verified if any VERIFIED or NOT_REQUIRED; uploaded if any PENDING; else missing. The caller passes on-file rows only. */
export function hrChecklistDocumentState(docs: readonly { status: string }[]): HrChecklistDocumentState;
/** D10: overdue and (never reminded, or reminded HR_CHECKLIST_REMIND_EVERY_DAYS or more days ago). */
export function hrChecklistReminderDue(dueDate: string, lastRemindedOn: string | null, today: string): boolean;
/** D8: open tasks (TODO/BLOCKED) whose dueDate differs from anchor + offsetDays, with their new date. */
export function redatedHrChecklistTasks(tasks: readonly { id: string; status: HrChecklistTaskStatus; offsetDays: number; dueDate: string }[], anchor: string): { id: string; dueDate: string }[];
/** D7: a run is complete when it has tasks and every one is DONE or SKIPPED. */
export function hrChecklistRunComplete(statuses: readonly HrChecklistTaskStatus[]): boolean;
/** D6: the anchor is more than pastDays days before today (null pastDays: never). Exactly pastDays ago still starts. Task 3's start uses it. */
export function hrChecklistAnchorTooOld(anchor: string, today: string, pastDays: number | null): boolean;
export function hrChecklistProgress(tasks: readonly { status: HrChecklistTaskStatus; dueDate: string }[], today: string): HrChecklistProgress;
```

- Produces (`template.service.ts`). Writes: `hr:config` (403 `HR_CHECKLIST_TEMPLATE_FORBIDDEN` "You can't change checklist templates.") → `requireHrChecklistKind` → `assertHrmsModuleEnabled(spec.module)` → a transaction (template `FOR UPDATE` first for edit and archive) → `auditTx` with ids only.

```ts
/** hr:view or hr:config. query { kind?, includeArchived?: "true" } strict; live kinds only; ordered by kind, name. No module gate. */
export async function listHrChecklistTemplates(actor: HrActor, query: unknown): Promise<HrChecklistTemplateView[]>;
/** hr:view or hr:config. Unknown or not-live kind -> 404 HR_CHECKLIST_TEMPLATE_NOT_FOUND "Checklist template not found." */
export async function getHrChecklistTemplate(actor: HrActor, templateId: string): Promise<HrChecklistTemplateDetailView>;
/** hrChecklistTemplateInputSchema; owners and document types checked (below); (kind, name) taken -> 409 HR_CHECKLIST_TEMPLATE_EXISTS
 *  "A checklist template with this name already exists." (P2002 too). Audit hr.checklist_template_created { templateId }. */
export async function createHrChecklistTemplate(actor: HrActor, body: unknown): Promise<HrChecklistTemplateDetailView>;
/** Same schema; the kind cannot change (422 HR_CHECKLIST_TEMPLATE_KIND "A template's kind can't change."). Replaces the task rows,
 *  version + 1. Audit hr.checklist_template_updated { templateId, version, fields } (field names only: name, description, tasks). */
export async function updateHrChecklistTemplate(actor: HrActor, templateId: string, body: unknown): Promise<HrChecklistTemplateDetailView>;
/** hrChecklistArchiveSchema. Audit hr.checklist_template_archived / hr.checklist_template_restored { templateId }. Open runs are untouched. */
export async function setHrChecklistTemplateArchived(actor: HrActor, templateId: string, body: unknown): Promise<HrChecklistTemplateView>;
/** Validation shared by create and update, inside the transaction:
 *  - every ownerUserId is an active human (422 HR_CHECKLIST_OWNER_INVALID "Choose an active person as the owner.");
 *  - every requiresDocumentTypeId exists and is neither MEDICAL nor POLICY_ACK (422 HR_CHECKLIST_DOCUMENT_TYPE "Choose a document type from the list."). */
```

  `can` on the view: `edit` and `archive` = `hr:config` AND the kind's module enabled; `start` = `hr:manage` AND enabled AND not archived AND `startableByHr`. `seeded` = `code !== null`.

- [ ] **Step 1: Write the failing tests**
  - `hr-checklist-rules.test.ts`:

```ts
it("hrChecklistDueDate crosses months, years and 29 February; offset 0 is the anchor; hrChecklistOffsetFor inverts it");
it("hrChecklistDueState: done wins; yesterday overdue 1; today; tomorrow upcoming");
it("resolveHrChecklistAssignee: EMPLOYEE is the subject; MANAGER is an active manager; an inactive or self manager is null; a named owner who is the subject or inactive is null (D4)");
it("hrChecklistDocumentState: VERIFIED or NOT_REQUIRED -> verified; PENDING -> uploaded; none -> missing");
it("hrChecklistReminderDue: never on the due day; the day after; not again for 6 days; again on day 7 (Review Focus 5)");
it("redatedHrChecklistTasks moves TODO and BLOCKED only and skips tasks already on the right date (Review Focus 1)");
it("hrChecklistRunComplete: empty false; all DONE/SKIPPED true; one BLOCKED false");
```

  - `hr-checklist-templates.test.ts` (world helper; `getHrmsStatus` mocked):

```ts
it("HR_ADMIN creates a template, edits it to version 2 with reordered tasks, archives and restores it; audits carry ids and field names only");
it("HR (no hr:config) reads templates and gets 403 on every write; an EMPLOYEE gets 403 on reads");
it("onboarding switched off: writes are 403 HRMS_MODULE_OFF, reads still answer (D12)");
it("an OFFBOARDING or PAYROLL template is refused with HR_CHECKLIST_KIND_UNAVAILABLE on create, list filter and read (D1)");
it("a MEDICAL or POLICY_ACK required document type is 422 HR_CHECKLIST_DOCUMENT_TYPE (Review Focus 4)");
it("an inactive, deleted or agent owner is 422 HR_CHECKLIST_OWNER_INVALID");
it("a duplicate (kind, name), case-insensitive, is 409 HR_CHECKLIST_TEMPLATE_EXISTS");
it("the seeded Standard joining template lists as seeded with 11 tasks and can be edited like any other");
it("an edit locks the template row FOR UPDATE before anything else"); // world $queryRaw log
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/api -- tests/unit/hr-checklist-rules.test.ts tests/unit/hr-checklist-templates.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** to the Interfaces. The header comment of `checklist-kinds.ts` explains D1, D2 and how phases 4b, 6 and 7 extend it.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm run build -w packages/shared && npm run test -w apps/api -- tests/unit/hr-checklist-rules.test.ts tests/unit/hr-checklist-templates.test.ts && npm run lint -w apps/api`
Expected: PASS; tsc exit 0.

---

### Task 3: Starting and cancelling runs, the read views, the assigned notice and both categories

**Concurrency (one open run), permissions, data minimisation. Implementer: Opus. Review: Opus.**

**Files:**
- Create: `apps/api/src/services/hr-checklists/run.service.ts`, `run-views.ts`, `checklist-notices.ts`
- Modify: `apps/api/src/services/notify.service.ts`:
  - `"hr.checklist_assigned"` and `"hr.checklist_overdue"` in `NotificationCategory`, with doc comments;
  - toggles `"hr.checklist_assigned": null` (in-app only) and `"hr.checklist_overdue": "emailLeaveRequested"`.
- Modify: `apps/api/src/services/template-store.service.ts`:
  - `hr.checklist_overdue` in the vars map (`["name", "subject", "message", "appUrl"]`), the description ("HR checklists: a person or HR is told some checklist tasks are overdue. Never a person, a task or a count."), and both default-template maps, wired like `hr.document_expiring`;
  - a "Deliberately absent: hr.checklist_assigned (in-app only, plan 4a D10)" comment.
- Create: `apps/api/tests/unit/hr-checklist-runs.test.ts`, `apps/api/tests/unit/hr-checklist-views.test.ts`, `apps/api/tests/integration/hr-checklists.integration.test.ts`

**Interfaces:**
- Consumes: Tasks 1-2; `visibleHrSubject`, `canonicalHrActorId`; `healthHrDocumentTypeIds` (never needed for display, because D9 forbids health types, but used to defend: a requirement naming a type that became MEDICAL after the template was saved shows `documentRequirement: null` to anyone without `hr:documents:sensitive`); `dispatchInAppToMany`; `runInBackground`.
- Produces (`run.service.ts`):

```ts
/** No permission checks: for 4b conversion and 6 exit acceptance (D6). Inside the caller's transaction:
 *  template LOCK IN SHARE MODE (archived -> 409 HR_CHECKLIST_TEMPLATE_ARCHIVED "This template is archived. Restore it or choose another."),
 *  read tasks, read the subject (joinDate, managerId) and the owners' active state, insert the run (openKey from hrChecklistOpenKey, which
 *  stores "sha256:<hex>" when "<kind>:user:<subjectId>" would overflow VARCHAR(191); P2002 -> 409 HR_CHECKLIST_RUN_EXISTS),
 *  copy tasks (assigneeSource AUTO, dueDate = anchor + offsetDays), auditTx hr.checklist_started { runId, templateId, templateVersion }.
 *  Returns the run id and the distinct assignee ids for the after-commit notice. */
export async function startHrChecklistRunTx(
  tx: Prisma.TransactionClient,
  input: { templateId: string; kind: HrChecklistKind; subjectUserId: string; anchorDate: string; actorId: string }
): Promise<{ runId: string; assigneeIds: string[] }>;
/** hr:manage (403 HR_CHECKLIST_FORBIDDEN "You can't change HR checklists."); hrChecklistStartSchema; template kind live and startableByHr;
 *  module on; subject via visibleHrSubject, an active human, not the actor (403 HR_CHECKLIST_OWN_RUN); anchor from the kind spec
 *  (null -> 422 HR_CHECKLIST_NO_ANCHOR; hrChecklistAnchorTooOld(anchor, today, startWindowPastDays) -> 422 HR_CHECKLIST_ANCHOR_PAST);
 *  hrSubjectTransaction-style READ COMMITTED tx around startHrChecklistRunTx; after commit runInBackground(noticeHrChecklistAssigned(ids)). */
export async function startHrChecklistRun(actor: HrActor, body: unknown): Promise<HrChecklistRunView>;
/** hr:manage; hrChecklistCancelSchema; module on; not your own run (403 HR_CHECKLIST_OWN_RUN). tx: run FOR UPDATE; not OPEN -> 409 HR_CHECKLIST_RUN_CLOSED;
 *  CANCELLED, cancelledAt, cancelledById, cancelReason, openKey null; auditTx hr.checklist_cancelled { runId } (never the reason). */
export async function cancelHrChecklistRun(actor: HrActor, runId: string, body: unknown): Promise<HrChecklistRunView>;
```

- Produces (`run-views.ts`). Every list is a bounded query with ONE batched read each for the people, the document states and the progress counts (no N+1). Each takes `today` from `todayKeyFor(now, null, serverTimezone)`.

```ts
/** hr:view. query { status?: "open"|"done"|"cancelled" (default open), kind?, cursor?, take? 1-50 (25) } strict. Ordered startedAt desc, id.
 *  A cursor naming no run in the list -> 422 HR_CURSOR_INVALID. No module gate. */
export async function listHrChecklistRuns(actor: HrActor, query: unknown): Promise<HrChecklistRunsPage>;
/** hr:view. Unknown id or not-live kind -> 404 HR_CHECKLIST_RUN_NOT_FOUND "Checklist not found." Tasks in sortOrder, each with `can` for this actor. */
export async function getHrChecklistRun(actor: HrActor, runId: string): Promise<HrChecklistRunView>;
/** hr:view + visibleHrSubject (404 HR_PERSON_NOT_FOUND). That person's runs, newest first, at most 20. */
export async function listPersonHrChecklists(actor: HrActor, subjectUserId: string): Promise<HrChecklistRunSummary[]>;
/** hr:view. TODO/BLOCKED tasks of OPEN runs whose assignee is null or not an active human (D4), overdue first, then dueDate, id; cursor as above. */
export async function listUnassignedHrChecklistTasks(actor: HrActor, query: unknown): Promise<HrUnassignedChecklistPage>;
/** Signed in (any active human). The actor's TODO/BLOCKED tasks of OPEN runs of ENABLED kinds (D12), skipping runs whose subject is inactive
 *  unless the kind says remindWhenSubjectInactive; at most 200; overdue first, then dueDate. D15: no run id, no other tasks, no anchor. */
export async function listMyHrChecklistTasks(actor: HrActor): Promise<HrMyChecklistTasksView>;
/** The one task view builder (D9, D13): dueState, documentRequirement words, `can` from D5/D7 for this actor. Exported for Task 4. */
export function hrChecklistTaskView(row: TaskRow, ctx: TaskViewContext): HrChecklistTaskView;
```

- Produces (`checklist-notices.ts`):

```ts
/** Never throws. In-app only (category hr.checklist_assigned, D10), one per distinct ACTIVE HUMAN id, metadata {}, fixed copy,
 *  link "/app/my-work#hr-tasks". Skipped when the kind's module is off. Logs `[hr-checklist-notice] sent <n>` or the error code. */
export async function noticeHrChecklistAssigned(kind: HrChecklistKind, userIds: readonly string[]): Promise<void>;
```

- [ ] **Step 1: Write the failing tests**
  - `hr-checklist-runs.test.ts` (world helper; `getHrmsStatus` mocked; `dispatchInAppToMany` spied):

```ts
it("HR starts Standard joining for Asha: 11 tasks, due dates from her join date, the manager and Asha assigned, IT/ADMIN/FINANCE in the queue, one audit row");
it("a named owner from the template is assigned when active, and goes to the queue when deactivated (D4)");
it("a non-EMPLOYEE task whose named owner is the subject goes to the queue, never to the subject");
it("no join date is 422 HR_CHECKLIST_NO_ANCHOR; 31 days ago is HR_CHECKLIST_ANCHOR_PAST; 30 days ago and a future date start");
it("a second start for the same person is 409 HR_CHECKLIST_RUN_EXISTS; after cancel a new one starts");
it("an archived template is 409 HR_CHECKLIST_TEMPLATE_ARCHIVED; an EMPLOYEE and an ADMIN (no hr:*) get 403; HR starting their own is 403 HR_CHECKLIST_OWN_RUN");
it("onboarding switched off: start and cancel are 403 HRMS_MODULE_OFF");
it("start locks the template LOCK IN SHARE MODE and never a User row FOR UPDATE (D11)"); // world $queryRaw log
it("the assigned notice goes once per distinct active assignee, in-app only, fixed copy, after commit; none for a failed start");
it("cancel stores the reason, clears the open key, audits { runId } only; cancelling twice is 409 HR_CHECKLIST_RUN_CLOSED");
it("editing the template after the start changes nothing in the run (versioning by copy, D3)");
```

  - `hr-checklist-views.test.ts`:

```ts
it("listHrChecklistRuns pages by startedAt with a stable cursor, filters by status, and refuses a foreign cursor");
it("progress counts done, total and overdue from the server's today (D13)");
it("the unassigned list includes tasks whose assignee was deactivated and excludes closed runs");
it("listMyHrChecklistTasks returns only the actor's open tasks of enabled kinds, without run ids, other tasks or the join date (D15, Review Focus 4)");
it("my tasks hide a deactivated joiner's tasks (ONBOARDING remindWhenSubjectInactive false)");
it("documentRequirement shows words only: no document id, file name or link anywhere in the JSON (S6)");
it("listPersonHrChecklists needs hr:view and is 404 for a person the caller may not see");
it("runs and tasks of a not-live kind (a hand-inserted OFFBOARDING row) are invisible everywhere");
```

  - `hr-checklists.integration.test.ts` (real MySQL; patterned on `hr-policies.integration.test.ts`):

```ts
it("two starts for the same person at once leave one OPEN run; the loser gets 409 HR_CHECKLIST_RUN_EXISTS or HR_REQUEST_BUSY (Review Focus 3)");
it("the seeded template exists once after the migration runs twice, with 11 tasks and the PAN and address document requirements");
it("two concurrent template edits give versions N+1 and N+2"); // the template row FOR UPDATE serialises them (D11)
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/api -- tests/unit/hr-checklist-runs.test.ts tests/unit/hr-checklist-views.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement.** Before adding the categories, grep the tests for `hr.document_expiring` and keep every catalogue test green: template store, email role matrix, notification category lists.

- [ ] **Step 4: Run the tests to verify they pass, plus the neighbours**

Run: `npm run test -w apps/api -- tests/unit/hr-checklist-runs.test.ts tests/unit/hr-checklist-views.test.ts tests/unit/hr-checklist-templates.test.ts && npm run test -w apps/api -- template && npm run test:integration -w apps/api -- tests/integration/hr-checklists.integration.test.ts && npm run lint -w apps/api && npm run lint:promises`
Expected: PASS; exit 0. If local MySQL is down, report it and do not skip.

---

### Task 4: Task actions, run completion and reopening

**Concurrency (double clicks, the last task), permissions. Implementer: Opus. Review: Opus.**

**Files:**
- Create: `apps/api/src/services/hr-checklists/task.service.ts`
- Create: `apps/api/tests/unit/hr-checklist-tasks.test.ts`; modify `apps/api/tests/integration/hr-checklists.integration.test.ts`

**Interfaces:**
- Consumes: Tasks 1-3 (`hrChecklistTaskView`, `noticeHrChecklistAssigned`); `getHrmsStatus` (is documents on, for the D9 gate); the 3a on-file document where (`hrDocumentListWhere` is for lists; use a plain on-file filter: owner = subject, type = requirement, not deleted, not purged, not REJECTED).
- Produces (`task.service.ts`). Every action runs this sequence:
  1. parse;
  2. load the task and its run; unknown → 404 `HR_CHECKLIST_TASK_NOT_FOUND` "Checklist task not found.";
  3. permission (D5): an actor who is neither the assignee nor an `hr:manage` holder gets the same 404;
  4. kind live and module on;
  5. a READ COMMITTED transaction: run `FOR UPDATE`, re-read the task, apply the D7 transition (or return as-is when already in the target state), `auditTx`, completion check;
  6. return the fresh `HrChecklistTaskView` (with `runStatus` alongside, so the web knows the run closed).

```ts
type HrChecklistTaskResult = { task: HrChecklistTaskView; runStatus: HrChecklistRunStatus };
/** Assignee or hr:manage. hrChecklistDoneSchema. D9 gate while documents is on. Audit hr.checklist_task_done { runId, taskId }. */
export async function completeHrChecklistTask(actor: HrActor, taskId: string, body: unknown): Promise<HrChecklistTaskResult>;
/** Assignee or hr:manage. hrChecklistNoteSchema. Audit hr.checklist_task_blocked { runId, taskId }. */
export async function blockHrChecklistTask(actor: HrActor, taskId: string, body: unknown): Promise<HrChecklistTaskResult>;
/** BLOCKED -> TODO: the assignee or hr:manage. DONE/SKIPPED -> TODO: hr:manage only (the assignee gets the 404). Reopening a DONE run:
 *  status OPEN, completedAt null, openKey set again (P2002 -> 409 HR_CHECKLIST_RUN_EXISTS). Audit hr.checklist_task_reopened { runId, taskId }. */
export async function reopenHrChecklistTask(actor: HrActor, taskId: string): Promise<HrChecklistTaskResult>;
/** hr:manage, not your own run. hrChecklistNoteSchema. Audit hr.checklist_task_skipped { runId, taskId }. */
export async function skipHrChecklistTask(actor: HrActor, taskId: string, body: unknown): Promise<HrChecklistTaskResult>;
/** hr:manage, not your own run, an OPEN run, a TODO/BLOCKED task. hrChecklistTaskEditSchema.
 *  assigneeId: an active human (422 HR_CHECKLIST_ASSIGNEE_INVALID "Choose an active person."), never the subject for a non-EMPLOYEE task
 *  (422 HR_CHECKLIST_ASSIGNEE_SUBJECT "Only the person's own tasks can be given to them."); null = back to the queue; assigneeSource MANUAL.
 *  An EMPLOYEE task stays with the subject: any other assigneeId (null included) is 422 HR_CHECKLIST_ASSIGNEE_EMPLOYEE_TASK (D4).
 *  dueDate: offsetDays = hrChecklistOffsetFor(run.anchorDate, dueDate), checked -365..365 inclusive (422 HR_CHECKLIST_DUE_DATE_RANGE "Choose a date within a year of the
 *  join date."); dueDate set. Audit hr.checklist_task_reassigned { runId, taskId, reason: "manual" } and/or hr.checklist_task_redated
 *  { runId, taskId } (no dates, no names). After commit: noticeHrChecklistAssigned(kind, [newAssignee]) when it changed. */
export async function editHrChecklistTask(actor: HrActor, taskId: string, body: unknown): Promise<HrChecklistTaskResult>;
```

  The note field: Done sets `note` only when a note is given. Block and skip set it. Reopen keeps it. The audit never carries it.

- [ ] **Step 1: Write the failing tests** `hr-checklist-tasks.test.ts` (world helper):

```ts
it("the assignee completes their task with a note; the audit carries ids only; a second Done returns the same view and writes no second audit row (Review Focus 3)");
it("someone who is neither the assignee nor hr:manage gets 404 HR_CHECKLIST_TASK_NOT_FOUND for every action, the same as an unknown id");
it("a PAN task cannot be done while the PAN card is missing or only uploaded, can once verified, and can with documents switched off (D9)");
it("blocking needs a note; the assignee unblocks; only hr:manage reopens a DONE or SKIPPED task");
it("skipping needs hr:manage and a note; HR cannot skip, reassign or re-date tasks of their own run (HR_CHECKLIST_OWN_RUN)");
it("the last open task closing completes the run once, clears the open key and audits hr.checklist_completed; reopening a task reopens it");
it("reopening a task of a DONE run is 409 HR_CHECKLIST_RUN_EXISTS when the person has a newer open run");
it("a cancelled run refuses every action with HR_CHECKLIST_RUN_CLOSED");
it("reassigning to an inactive person is 422; a non-EMPLOYEE task to the subject is 422 HR_CHECKLIST_ASSIGNEE_SUBJECT; null returns it to the queue; the new assignee gets one in-app notice");
it("a manual due date rewrites offsetDays so the next re-date keeps the shift (Review Focus 1)");
it("every action locks the run FOR UPDATE first and never a User row FOR UPDATE (D11)"); // world $queryRaw log
it("onboarding switched off: every action is 403 HRMS_MODULE_OFF");
```

  Integration:

```ts
it("two Done requests at once on real MySQL leave one DONE task and one audit row");
it("the last two tasks completed at once complete the run exactly once");
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/api -- tests/unit/hr-checklist-tasks.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** to the Interfaces. Keep each action a small function over one shared `withRunLock(taskId, fn)` helper, so the ratchet stays at 672 (sonarjs complexity).

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm run test -w apps/api -- tests/unit/hr-checklist-tasks.test.ts tests/unit/hr-checklist-runs.test.ts tests/unit/hr-checklist-views.test.ts && npm run test:integration -w apps/api -- tests/integration/hr-checklists.integration.test.ts && npm run lint -w apps/api && npm run lint:promises`
Expected: PASS; exit 0.

---

### Task 5: Re-dating, the manager follow and the post-commit hooks

**Concurrency (lock order across the user PATCH), the 1a user controller. Implementer: Opus. Review: Opus.**

**Files:**
- Create: `apps/api/src/services/hr-checklists/checklist-sync.ts`
- Modify: `apps/api/src/controllers/user.controller.ts`:
  - the PATCH `/:id` handler: after `audit(...)`, when `"joinDate" in req.body || "managerId" in req.body`, call `await syncHrChecklistSubjectSafely(user.id)`;
  - `updateImportedUser`: after its update, when `data.joinDate !== undefined`;
  - the CSV pass-2 manager update (the `prisma.user.update({ ... data: { managerId } })`): after it.

  Nothing else in the file changes: no new lock, and no call inside `hrSubjectTransaction`.
- Create: `apps/api/tests/unit/hr-checklist-sync.test.ts`; modify the user PATCH and CSV import unit tests (a spy proves the call happens after the commit and only when those fields were sent); modify `apps/api/tests/integration/hr-checklists.integration.test.ts`

**Interfaces:**
- Consumes: Tasks 1-4; `redatedHrChecklistTasks`, `resolveHrChecklistAssignee`; `noticeHrChecklistAssigned`.
- Produces (`checklist-sync.ts`):

```ts
/** D8. Every OPEN run of a live kind whose subject is userId, each in its own READ COMMITTED tx: run FOR UPDATE, then the subject's
 *  joinDate and managerId read LOCK IN SHARE MODE, then the re-date and the AUTO manager-task follow. System audit rows
 *  (actorType SYSTEM, actorLabel "hr-checklist-sync", as hr-change's EXPIRY_ACTOR): hr.checklist_redated { runId, tasks },
 *  hr.checklist_task_reassigned { runId, taskId, reason: "manager_changed" }. A run with nothing to change writes nothing.
 *  After each commit: noticeHrChecklistAssigned(kind, newAssignees). Returns counts. NOT gated on the module (D8). */
export async function syncHrChecklistSubject(userId: string): Promise<{ runs: number; redated: number; reassigned: number }>;
/** The hook form: awaits syncHrChecklistSubject, never throws, logs `[hr-checklist-sync] <userId>: <errorCode>` on failure.
 *  Callers MUST call it after their own transaction committed (D8, D11). */
export async function syncHrChecklistSubjectSafely(userId: string): Promise<void>;
/** The digest's reconcile (Task 6): every OPEN run of a live kind, at most 2000 per org, one batched read of the subjects'
 *  joinDate/managerId; only drifted runs get the per-run transaction above. */
export async function reconcileHrChecklistRuns(): Promise<{ runs: number; redated: number; reassigned: number }>;
```

- [ ] **Step 1: Write the failing tests** `hr-checklist-sync.test.ts` (world helper):

```ts
it("a join date moved 14 days later moves TODO and BLOCKED tasks 14 days; DONE and SKIPPED keep their dates; one audit row with a count, no dates (Review Focus 1)");
it("a task HR re-dated by hand keeps its shift relative to the new join date");
it("the same join date again writes nothing and audits nothing");
it("a cleared join date (null) keeps the stored anchor and dates");
it("a new manager takes the AUTO manager tasks that are still open and gets one in-app notice; a MANUAL one stays; a done one stays (Review Focus 2)");
it("a new manager who is inactive, or the subject, leaves the task unassigned (the HR queue)");
it("it runs with onboarding switched off (data upkeep, D8) but sends no notice then (D12)");
it("each run locks the run FOR UPDATE, then reads the subject LOCK IN SHARE MODE; no User row is locked FOR UPDATE (D11)");
it("syncHrChecklistSubjectSafely swallows and logs a failure by code with no PII");
it("reconcileHrChecklistRuns repairs a drift the hook missed and touches only drifted runs");
```

  In the user PATCH test:

```ts
it("a PATCH with joinDate or managerId calls the sync once after the transaction committed; one without them never calls it; a sync failure still returns 200");
```

  In the CSV import test:

```ts
it("an import that changes a join date or a manager calls the sync for that person after the write");
```

  Integration:

```ts
it("a user PATCH moving the join date while the assignee completes a task on real MySQL ends consistent with no deadlock: the task is DONE with its old date, and the open ones moved (Review Focus 3)");
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/api -- tests/unit/hr-checklist-sync.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement.** The header of `checklist-sync.ts` states D8's post-commit rule and names phase 6's LWD_CHANGE apply as a future caller that must follow it.

- [ ] **Step 4: Run the tests to verify they pass, plus the user neighbours**

Run: `npm run test -w apps/api -- tests/unit/hr-checklist-sync.test.ts && npm run test -w apps/api -- user && npm run test:integration -w apps/api -- tests/integration/hr-checklists.integration.test.ts && npm run lint -w apps/api && npm run lint:promises`
Expected: PASS; exit 0. The 1a/2 user-controller tests (authority, act-on lock, date-of-birth request) stay green unchanged.

---

### Task 6: The overdue digest, its worker and the shared HR recipients

**Worker, claims, notices. Implementer: Opus. Review: Opus.**

**Files:**
- Create: `apps/api/src/services/hr-recipients.ts`. Move `grants`, `holdsRoleWhere` and `HR_DIGEST_ROLE` out of `services/hr-documents/document-expiry.ts`, plus a new `loadHrDigestRecipients()` (active humans, ordered by id, at most `HR_RECIPIENTS_MAX`). `document-expiry.ts` imports them: no behaviour change, and its tests stay green unchanged.
- Create: `apps/api/src/services/hr-checklists/checklist-digest.ts`, `apps/api/src/workers/hr-checklist-digest.worker.ts`
- Modify: `apps/api/src/server.ts` (start the worker beside `startHrDocumentExpiryWorker`)
- Modify: `apps/api/tests/unit/scheduled-workers-once.test.ts` if it keeps an inventory of started workers: the new one must schedule through `runOncePerTick`.
- Create: `apps/api/tests/unit/hr-checklist-digest.test.ts`; modify `apps/api/tests/integration/hr-checklists.integration.test.ts`

**Interfaces:**
- Consumes: Tasks 1-5 (`reconcileHrChecklistRuns`, `hrChecklistReminderDue`, `liveHrChecklistKindSpecs`); `getHrmsStatus`; `dispatchNotification`; `templates.hrNotice`; `todayKeyFor` + `serverTimezone`; `runOncePerTick`, `runForEveryOrg`.
- Produces (`checklist-digest.ts`):

```ts
/** One org's run (D10). Zero work beyond the status read when no live kind's module is enabled. Steps:
 *  1. reconcileHrChecklistRuns();
 *  2. candidates: TODO/BLOCKED tasks of OPEN runs of ENABLED live kinds with dueDate < today, take 5000, ordered dueDate, id; drop runs whose
 *     subject is not an active human unless the kind's remindWhenSubjectInactive;
 *  3. per candidate with hrChecklistReminderDue: updateMany WHERE id AND (lastRemindedOn IS NULL OR lastRemindedOn <= today - 7)
 *     SET lastRemindedOn = today; only a count-1 claim counts;
 *  4. one assignee notice per active-human assignee with >= 1 claimed task; one HR notice per loadHrDigestRecipients() recipient when
 *     >= 1 claimed task has no active-human assignee. */
export async function runHrChecklistDigest(now?: Date): Promise<{ redated: number; claimed: number; assigneeNotices: number; hrNotices: number }>;
```

- The notices go through `dispatchNotification` (category `hr.checklist_overdue`, `metadata: {}`; email through the `hr.checklist_overdue` template with the `hrNotice` fallback), with the D10 copy. A failure is logged by error code only and never stops the sweep.
- Produces (`hr-checklist-digest.worker.ts`): `startHrChecklistDigestWorker()` and an exported `runHrChecklistDigestForOrg(now?)` that logs `orgSlug` plus counts only.
  - Cron `"30 8 * * *"`, a `running` guard, `runOncePerTick("hr-checklist-digest", "day", () => runForEveryOrg("hr-checklist-digest", ...))`, outside any `SLA_ENABLED` gate.
  - A header comment like `hr-document-expiry.worker.ts`'s explains its own tick, the reconcile-first order (D8), and the weekly repeat (D10).

- [ ] **Step 1: Write the failing tests** `hr-checklist-digest.test.ts` (world helper; `getHrmsStatus` mocked; `dispatchNotification` spied):

```ts
it("an assignee with three overdue tasks gets one notice; fixed copy with no person, task or count (Review Focus 5)");
it("a task due today is not reminded; due yesterday it is; a second run the same day claims nothing; the next reminder is 7 days later");
it("tasks with no assignee, or an inactive one, produce one HR notice per digest recipient who holds hr:view and hr:manage in one role");
it("a deactivated joiner's tasks are never reminded (remindWhenSubjectInactive false)");
it("DONE, SKIPPED, cancelled-run and done-run tasks are never reminded");
it("onboarding switched off: no reconcile notices, no claim and no notice");
it("the reconcile runs first: a drifted run is re-dated, and a task that moved into the future is not reminded");
it("two concurrent digests claim each task once"); // Promise.all over the world
it("hr.checklist_overdue is BCC-exempt by prefix, uses the leave-requested toggle and has a template-store entry with the four vars; hr.checklist_assigned is in-app only");
it("document-expiry's HR digest still picks the same recipients after the extraction"); // the 3b tests stay green too
```

  Integration: `it("the digest claims with a conditional update on real MySQL: two runs at once notify each assignee once")`.

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/api -- tests/unit/hr-checklist-digest.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** to the Interfaces.

- [ ] **Step 4: Run the tests to verify they pass, plus the neighbours**

Run: `npm run test -w apps/api -- tests/unit/hr-checklist-digest.test.ts tests/unit/hr-document-expiry.test.ts tests/unit/scheduled-workers-once.test.ts && npm run test:integration -w apps/api -- tests/integration/hr-checklists.integration.test.ts tests/integration/hr-documents.integration.test.ts && npm run lint -w apps/api && npm run lint:promises`
Expected: PASS; exit 0.

---

### Task 7: `/api/hr` routes, the Ask AI audit exclusion and the AI boundary

**Auth, IDOR, the AI boundary. Implementer: Opus. Review: Opus.**

**Files:**
- Create: `apps/api/src/controllers/hr-checklists.controller.ts`
- Modify: `apps/api/src/controllers/hrms.controller.ts` (mounts, and the header route list)
- Modify: `apps/api/src/utils/hr-audit-visibility.ts` (`askAiAuditExclusion` gains `{ action: { startsWith: "hr.checklist_" } }` and the entities `HrChecklistTemplate`, `HrChecklistRun`, `HrChecklistTask`; D16)
- Modify: `apps/api/tests/unit/hr-documents-ai-boundary.test.ts` (D16), `apps/api/tests/unit/hr-audit-visibility.test.ts`
- Create: `apps/api/tests/unit/hr-checklists-routes.test.ts`; modify `apps/api/tests/unit/hrms-routes.test.ts`

**Interfaces:**
- Produces:
  - `hrChecklistTemplatesRouter` at `/checklist-templates`;
  - `hrChecklistsRouter` at `/checklists`;
  - `hrChecklistTasksRouter` at `/checklist-tasks`;
  - `hrMyChecklistTasksRouter` at `/profile/me/checklist-tasks`, mounted before `/profile`;
  - `hrPersonChecklistsRouter` at `/people/:userId/checklists` (`mergeParams`), mounted before `/people`.
- Routes:
  - Every response is `no-store`.
  - A non-UUID `:templateId`, `:runId` or `:taskId` gets the same 404 as not found.
  - Errors go through `hrRouteErrors("hr-checklists")`.
  - The task action routes are rate-limited with the 3b acknowledge limiter (signed-in writes).
  - Every service gets `{ id, role, permissions, ip: req.ip }`, never a body user id for the actor.

| Method and path | Gate | Service |
|---|---|---|
| `GET /checklist-templates?kind=&includeArchived=` | `HR_VIEW` or `HR_CONFIG` | `listHrChecklistTemplates` |
| `GET /checklist-templates/:templateId` | `HR_VIEW` or `HR_CONFIG` | `getHrChecklistTemplate` |
| `POST /checklist-templates` | `HR_CONFIG` | `createHrChecklistTemplate` |
| `PUT /checklist-templates/:templateId` | `HR_CONFIG` | `updateHrChecklistTemplate` |
| `POST /checklist-templates/:templateId/archive` | `HR_CONFIG` | `setHrChecklistTemplateArchived` |
| `GET /checklists?status=&kind=&cursor=&take=` | `HR_VIEW` | `listHrChecklistRuns` |
| `GET /checklists/unassigned?cursor=&take=` | `HR_VIEW` | `listUnassignedHrChecklistTasks` (declared before `/:runId`) |
| `GET /checklists/:runId` | `HR_VIEW` | `getHrChecklistRun` |
| `POST /checklists` | `HR_MANAGE` | `startHrChecklistRun` |
| `POST /checklists/:runId/cancel` | `HR_MANAGE` | `cancelHrChecklistRun` |
| `POST /checklist-tasks/:taskId/complete` | signed in (service: assignee or `hr:manage`) | `completeHrChecklistTask` |
| `POST /checklist-tasks/:taskId/block` | signed in (same) | `blockHrChecklistTask` |
| `POST /checklist-tasks/:taskId/reopen` | signed in (same) | `reopenHrChecklistTask` |
| `POST /checklist-tasks/:taskId/skip` | `HR_MANAGE` | `skipHrChecklistTask` |
| `PATCH /checklist-tasks/:taskId` | `HR_MANAGE` | `editHrChecklistTask` |
| `GET /profile/me/checklist-tasks` | signed in | `listMyHrChecklistTasks` |
| `GET /people/:userId/checklists` | `HR_VIEW` | `listPersonHrChecklists` |

- Boundary (D16): add `MENTIONS_HR_CHECKLISTS = /hr-checklists|HrChecklist|hrChecklist/` and the delegate pattern `/\.(hrChecklist(?:Template(?:Task)?|Run|Task))\s*\.\s*[a-zA-Z]+\s*\(/` to both layers (by name and by import graph). Add a case pinning that `my_notifications` (Ask AI) excludes `hr.checklist_assigned` and `hr.checklist_overdue`.

- [ ] **Step 1: Write the failing tests** `hr-checklists-routes.test.ts` (router + mutable `requireAuth` mock; services mocked):

```ts
it("an EMPLOYEE reaches /profile/me/checklist-tasks and the complete, block and reopen routes, and gets 403 on every template, run, skip, edit and person route");
it("an ADMIN (no hr:*) reaches only the signed-in routes (S8)");
it("HR reads templates and runs, starts, cancels, skips and edits, and gets 403 on template writes; HR_ADMIN reaches everything");
it("GET /checklists/unassigned is not swallowed by /:runId");
it("a non-UUID :templateId, :runId or :taskId is the 404 not-found code");
it("the actor passed to every service is req.user's id and req.ip; a body userId or actorId is 422 with HR_UNKNOWN_KEY_MESSAGE");
it("maps HR_CHECKLIST_RUN_EXISTS, HR_CHECKLIST_TASK_CHANGED, HR_CHECKLIST_RUN_CLOSED, HR_CHECKLIST_DOCUMENT_MISSING, HR_CHECKLIST_OWN_RUN, HR_CHECKLIST_KIND_UNAVAILABLE, HR_REQUEST_BUSY and HRMS_MODULE_OFF with their status and code");
it("every response, refusals included, is Cache-Control: no-store");
```

  Also:
  - `hrms-routes.test.ts`: `it("mounts the five checklist routers, and /profile/me and /people/:userId/profile still answer")`;
  - `hr-audit-visibility.test.ts`: `it("askAiAuditExclusion drops hr.checklist_* actions and the checklist entities")`; the case also pins `hr.checklist_reopened` (Task 4's extra run audit, D7) among the excluded actions;
  - the boundary test: the new cases (D16).

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/api -- tests/unit/hr-checklists-routes.test.ts tests/unit/hrms-routes.test.ts tests/unit/hr-documents-ai-boundary.test.ts tests/unit/hr-audit-visibility.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** to the Interfaces. The profile, approvals, documents and policy routes keep their behaviour: their route tests stay green unchanged, apart from the added cases.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm run test -w apps/api -- tests/unit/hr-checklists-routes.test.ts tests/unit/hrms-routes.test.ts tests/unit/hr-documents-ai-boundary.test.ts tests/unit/hr-audit-visibility.test.ts tests/unit/hr-profile-routes.test.ts tests/unit/hr-policies-routes.test.ts && npm run lint -w apps/api && npm run lint:promises`
Expected: PASS; exit 0.

---

### Task 8: The web client, the pure labels and My tasks on My work (web)

**UI. Implementer: Sonnet. Review: Sonnet.**

**Files:**
- Modify: `apps/web/src/services/hr-api.ts` (append)
- Create: `apps/web/src/lib/hr-checklists.ts` (pure)
- Create: `apps/web/src/components/people/HrChecklistTaskRow.tsx` (shared by My tasks and the run page), `HrChecklistNoteDialog.tsx` (Done with an optional note, Blocked and Skip with a required note), `HrMyTasksCard.tsx`
- Modify: `apps/web/src/pages/MyWork.tsx` (render `<HrMyTasksCard />` above the buckets, D18)
- Create: `apps/web/tests/unit/hr-checklists-self.test.ts`

**Interfaces:**
- Consumes: Task 1 shared types; Task 7 routes; `useHrmsStatus`.
- Produces:

```ts
// services/hr-api.ts
export const hrMyChecklistTasksKey = ["hr", "checklist-tasks", "me"] as const;
export const hrChecklistTemplatesKey = (kind: HrChecklistKind | "all", includeArchived: boolean) => ["hr", "checklist-templates", kind, includeArchived] as const;
export const hrChecklistTemplateKey = (id: string) => ["hr", "checklist-templates", "detail", id] as const;
export const hrChecklistRunsKey = (status: "open" | "done" | "cancelled") => ["hr", "checklists", "list", status] as const;
export const hrChecklistUnassignedKey = ["hr", "checklists", "unassigned"] as const;
export const hrChecklistRunKey = (runId: string) => ["hr", "checklists", "detail", runId] as const;
export const hrPersonChecklistsKey = (userId: string) => ["hr", "checklists", "person", userId] as const;
export const hrChecklistsApi = {
  myTasks: () => Promise<HrMyChecklistTasksView>,
  complete: (taskId: string, note?: string) => Promise<{ task: HrChecklistTaskView; runStatus: HrChecklistRunStatus }>,
  block: (taskId: string, note: string) => Promise<...>, reopen: (taskId: string) => Promise<...>, skip: (taskId: string, note: string) => Promise<...>,
  edit: (taskId: string, body: { assigneeId?: string | null; dueDate?: string }) => Promise<...>,
  runs: (status, cursor?) => Promise<HrChecklistRunsPage>, unassigned: (cursor?) => Promise<HrUnassignedChecklistPage>,
  run: (runId: string) => Promise<HrChecklistRunView>, person: (userId: string) => Promise<HrChecklistRunSummary[]>,
  start: (templateId: string, subjectUserId: string) => Promise<HrChecklistRunView>, cancel: (runId: string, reason: string) => Promise<HrChecklistRunView>,
  templates: (kind?: HrChecklistKind, includeArchived?: boolean) => Promise<HrChecklistTemplateView[]>, template: (id: string) => Promise<HrChecklistTemplateDetailView>,
  createTemplate: (body: HrChecklistTemplateInput) => Promise<HrChecklistTemplateDetailView>,
  updateTemplate: (id: string, body: HrChecklistTemplateInput) => Promise<HrChecklistTemplateDetailView>,
  setTemplateArchived: (id: string, archived: boolean) => Promise<HrChecklistTemplateView>
};
// lib/hr-checklists.ts (pure; no Date.now(), no new Date() for "today": D13)
export function dueLabel(task: Pick<HrChecklistTaskView, "dueDate" | "dueState" | "overdueDays">): { text: string; tone: "neutral" | "warning" | "danger" | "success" };
  // overdue: "Overdue by 1 day" / "Overdue by N days" danger; today: "Due today" warning; upcoming: "Due 19 Jan 2027" neutral (UTC format); done: "Done" success
export function taskStatusLabel(status: HrChecklistTaskStatus): string;    // "To do" | "Done" | "Skipped" | "Blocked"
export function documentStateLabel(state: HrChecklistDocumentState): string; // "Not on file yet" | "Uploaded, waiting for HR" | "Checked"
export function ownerLabel(task: Pick<HrChecklistTaskView, "ownerRole" | "assignee" | "assigneeInactive">): string;
  // assignee -> their name (+ " (no longer active)"); else "Unassigned (" + HR_CHECKLIST_OWNER_LABELS[role] + ")"
export function progressLabel(p: HrChecklistProgress): string;              // "4 of 11 done" (+ ", 2 overdue")
export function checklistServerMessage(error: unknown): string;             // the server message for every HR_CHECKLIST_* code, else a fixed fallback
```

- UI rules:
  - `HrMyTasksCard`:
    - queries `hrMyChecklistTasksKey` only when `useHrmsStatus()?.enabled.core`;
    - renders nothing at 0 items, on error, or while loading the first time (My work must not jump);
    - otherwise a Card with id `hr-tasks`, title "Checklist tasks", description "Tasks from HR checklists that are yours to do.";
    - rows are `HrChecklistTaskRow` in mode `"mine"`: the title, "For <subject name>" with the kind label ("Joining checklist"), the `dueLabel` badge, the description (collapsed after two lines), and the document line "Document: <typeName>: <state label>" (text only, never a link, S6);
    - actions by `can`: "Mark done" (opens the note dialog, note optional), "Blocked" (note required), "Unblock";
    - every action button is disabled while its request is in flight (no double submit); on success it invalidates `["hr", "checklist-tasks"]` and `["hr", "checklists"]`;
    - a 409 shows the server message and refetches.
  - `HrChecklistNoteDialog`: a textarea with a live count (3-500), the help "Don't type personal details here." (D14), and "Save" disabled while sending.
  - When the URL hash is `#hr-tasks`, the card scrolls into view once loaded.
  - Mobile first: 44px targets, no horizontal scroll at 360px, both themes.

- [ ] **Step 1: Write the failing tests** `hr-checklists-self.test.ts`:

```ts
it("dueLabel covers overdue 1 and n days, today, upcoming in UTC, and done; it never reads the browser clock"); // vi.setSystemTime far away changes nothing
it("documentStateLabel and ownerLabel cover every state, an unassigned owner and an inactive assignee");
it("the card is absent at 0 items, on error and with core off, and lists tasks with the subject name and kind label otherwise");
it("a task that needs a document shows the state words and no link or file name (Review Focus 4)");
it("Mark done is disabled while sending; a double click sends once (Review Focus 3)");
it("Blocked needs a note of 3 characters; the note dialog shows the personal-details help");
it("a 409 HR_CHECKLIST_DOCUMENT_MISSING shows the server message and refetches");
it("MyWork renders the card above the buckets with id hr-tasks");
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm run build -w packages/shared && npm run test -w apps/web -- tests/unit/hr-checklists-self.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement.** Follow `HrPoliciesTab.tsx` for the cards and `HrDocumentReasonDialog.tsx` for the note dialog.

- [ ] **Step 4: Run the tests to verify they pass, then type-check and lint promises**

Run: `npm run test -w apps/web -- tests/unit/hr-checklists-self.test.ts && npm run test -w apps/web -- my-work && npm run lint -w apps/web && npm run lint:promises`
Expected: PASS; exit 0.

---

### Task 9: People > Checklists, the run page, the person card and the nav (web)

**UI. Implementer: Sonnet. Review: Sonnet.**

**Files:**
- Create: `apps/web/src/pages/PeopleChecklists.tsx` (`PeopleChecklistsPage`, `PeopleChecklistRunPage`)
- Create: `apps/web/src/components/people/HrChecklistRuns.tsx`, `HrChecklistRunView.tsx`, `HrChecklistAssignDialog.tsx`, `HrChecklistDueDialog.tsx`, `HrPersonChecklists.tsx`, `HrChecklistStartDialog.tsx`
- Modify: `apps/web/src/pages/PeoplePerson.tsx` (render `<HrPersonChecklists userId=... />` under the tabs; not on My HR profile)
- Modify: `apps/web/src/App.tsx`. The routes `people/checklists` and `people/checklists/:runId` sit behind `RequirePermission HR_VIEW`, with no `RequireHrms` (reads stay available, D12), and are declared before `people/:userId`.
- Modify: `apps/web/src/components/Sidebar.tsx`:
  - an entry "Checklists", `/app/people/checklists`, `HR_VIEW`, icon `ListChecks`, `section: "People"`;
  - a new `hrms: "onboarding"` gate mirroring `"documents"` (entitled AND the onboarding module from `/hr/status`).

  Check that `/hr/status` already carries the onboarding module. If it does not, add the boolean the way `documents` was added in 3a.
- Create: `apps/web/tests/unit/hr-checklist-pages.test.ts`; modify `apps/web/tests/unit/people-nav.test.ts`

**Interfaces:**
- Consumes: Task 8 client, keys, labels and `HrChecklistTaskRow`; the 1b/2 people directory API (`hrApi` people search, `hr:view`) for the person picker.
- UI rules:
  - **People > Checklists** (`PageHeader` "Checklists", description "Joining checklists in progress, and tasks that need an owner."). Tabs by `?view=`:
    - "In progress" (default): run cards or table rows with the person (avatar and name, linking to the run page), the template name, "Join date <date>", `progressLabel`, and an overdue badge. "Load more" by cursor.
    - "Unassigned": task rows with the person, the task title, the owner label, the `dueLabel` badge and an "Assign" action (`can.edit`). The empty state is "Every open task has an owner."
    - "Finished": done and cancelled runs (status badge, completed or cancelled date).
    - Empty states: "No checklists in progress." and "No finished checklists yet."
  - **The run page** (`/app/people/checklists/:runId`):
    - the header: the person (linking to `/app/people/<id>`), "Joining checklist", the template name and "version <n>", "Join date <date>", `progressLabel`, and the status;
    - tasks in order as `HrChecklistTaskRow` mode `"hr"`: the owner line (`ownerLabel`), the status, `dueLabel`, the note (when present), and "Done by <name> on <date>";
    - actions by `can`: Mark done, Blocked, Unblock, Skip (note required), Reopen, "Change owner" (`HrChecklistAssignDialog`: a person search over the directory, plus "Assign to me" and "Return to the queue"), "Change due date" (`HrChecklistDueDialog`: a date input with "Later join-date changes keep this shift.");
    - a document requirement shows the state words plus "Open their documents", linking to `/app/people/<id>?tab=documents`, by person and never by document;
    - "Cancel checklist" (`can.cancel`): a dialog with a required reason, the help "Don't type personal details here." and "Open tasks stop being anyone's work.";
    - a cancelled run shows its reason to HR.
  - **The person card** (`HrPersonChecklists`): "Checklists". It lists the person's runs (template name, status, `progressLabel`, link). "Start joining checklist" shows when the viewer holds `hr:manage`, onboarding is enabled, the person has no open joining checklist, and the person is not the viewer.
  - **`HrChecklistStartDialog`**:
    - a template select (active ONBOARDING templates with `can.start`);
    - the line "Due dates count from <name>'s join date. You can change any of them later.";
    - 422 `HR_CHECKLIST_NO_ANCHOR` / `HR_CHECKLIST_ANCHOR_PAST` and 409 `HR_CHECKLIST_RUN_EXISTS` show the server message;
    - on success, navigate to the run page.
  - With onboarding switched off: the read-only banner on both pages and the person card; every write control hidden.
  - Mobile first: 44px targets, no horizontal scroll at 360px, both themes, no ids in any visible text.

- [ ] **Step 1: Write the failing tests**
  - `hr-checklist-pages.test.ts`:

```ts
it("App.tsx serves people/checklists and people/checklists/:runId behind HR_VIEW, not behind RequireHrms, before people/:userId");
it("?view=unassigned opens the Unassigned tab; the default is In progress");
it("the run page renders owners, due badges from server fields, notes and Done by; HR actions follow can.*");
it("the assign dialog offers Assign to me and Return to the queue and shows HR_CHECKLIST_ASSIGNEE_SUBJECT's message");
it("the start dialog lists startable templates only and shows the server message for HR_CHECKLIST_NO_ANCHOR");
it("Start joining checklist is hidden on your own record, without hr:manage, with an open run, and with onboarding off");
it("a document requirement links to the person's Documents tab and never to a document (S6)");
it("onboarding off: the banner shows and every write control is hidden; lists still render");
it("no visible text contains an id"); // render with known ids and assert they never appear in textContent
```

  - `people-nav.test.ts`: `it("Checklists shows for hr:view when core and onboarding are entitled and on")`.

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/web -- tests/unit/hr-checklist-pages.test.ts tests/unit/people-nav.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement.** Follow `PeoplePolicies.tsx` and `HrPolicyPeople.tsx` for the pages, tabs and "Load more".

- [ ] **Step 4: Run the tests to verify they pass, then type-check and lint promises**

Run: `npm run test -w apps/web -- tests/unit/hr-checklist-pages.test.ts tests/unit/people-nav.test.ts tests/unit/hr-checklists-self.test.ts tests/unit/hr-people.test.ts && npm run lint -w apps/web && npm run lint:promises`
Expected: PASS; exit 0.

---

### Task 10: People > HR templates: the checklist template editor (web)

**UI. Implementer: Sonnet. Review: Sonnet.**

**Files:**
- Create: `apps/web/src/components/people/HrChecklistTemplates.tsx`, `HrChecklistTemplateDialog.tsx`
- Modify: `apps/web/src/pages/People.tsx`: `PeopleTemplatesPage` renders `HrChecklistTemplates` instead of `ComingSoon`; the header comment drops "Templates is an honest placeholder".
- Modify: `apps/web/src/App.tsx`. `people/templates` keeps `RequirePermission HR_CONFIG` but drops `RequireHrms` (reads stay available, D12; the page hides writes).
- Create: `apps/web/tests/unit/hr-checklist-templates.test.ts`

**Interfaces:**
- Consumes: Task 8 `hrChecklistsApi` and keys; the 3a document types API (`hrDocumentsApi.types` or its 3a name) for the document select; the directory API for owner people.
- UI rules:
  - The page (`PageHeader` "HR templates", description "Checklists HR starts for a person. Editing a template never changes checklists already started."):
    - a "Joining" section: template cards or table rows with the name, a "Starter" badge when `seeded`, "Version <n>", "<n> tasks" and an "Archived" badge;
    - actions by `can`: Edit, Archive / Restore;
    - "Show archived" and "New template";
    - only live kinds are shown (D1), with no empty Exit or Payroll sections.
  - `HrChecklistTemplateDialog` (full-screen sheet below md):
    - name and description;
    - an ordered task list. Each row has: title, description, owner (a select over `HR_CHECKLIST_OWNER_LABELS`), and "Person" (only for the named owners, D4: a directory search, optional, with "Leave empty to put it in HR's unassigned list.");
    - "Days from the join date" (a whole number, help "Use a negative number for tasks before the first day."), "Required" (a checkbox), and "Needs a document" (a select of document types, filtered to drop MEDICAL and POLICY_ACK categories; the server refuses them anyway);
    - "Move up" / "Move down" (44px buttons; no drag-and-drop needed) and "Remove";
    - "Add task" (disabled at 50);
    - client checks mirror the shared limits, with the shared fixed messages;
    - an edit's confirm line: "Checklists already started keep their tasks. New checklists use this version.";
    - 409 `HR_CHECKLIST_TEMPLATE_EXISTS` and every 422 show the server message.
  - With onboarding switched off: the read-only banner and no write controls.
  - Mobile first: 44px targets, no horizontal scroll at 360px, both themes.

- [ ] **Step 1: Write the failing tests** `hr-checklist-templates.test.ts`:

```ts
it("the templates page replaces the placeholder and lists Standard joining with the Starter badge, its version and task count");
it("the Person field shows only for HR, IT, Finance and Admin owners");
it("the document select never offers a MEDICAL or POLICY_ACK type (Review Focus 4)");
it("Move up and Move down reorder tasks, and the saved body sends them in that order");
it("Add task stops at 50; an offset of 366 shows the shared message; Save is disabled while sending");
it("an edit shows the 'already started keep their tasks' line; a duplicate name shows the server message");
it("onboarding off: the banner shows and Edit, Archive and New template are hidden");
it("App.tsx keeps people/templates behind HR_CONFIG without RequireHrms");
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/web -- tests/unit/hr-checklist-templates.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement.** Follow `HrDocumentTypes.tsx` and `HrDocumentTypeDialog.tsx`.

- [ ] **Step 4: Run the tests to verify they pass, then type-check and lint promises**

Run: `npm run test -w apps/web -- tests/unit/hr-checklist-templates.test.ts tests/unit/hr-checklist-pages.test.ts tests/unit/people-nav.test.ts && npm run lint -w apps/web && npm run lint:promises`
Expected: PASS; exit 0.

---

### Task 11: Gates, migration, live check, final review and the phase commit

**Verification. Implementer: Sonnet. Then the final whole-branch review: Opus.**

- [ ] **Step 1: The suites, one after another.** Run `npm run build -w packages/shared && npm run test -w apps/api`, then `npm run test:integration -w apps/api`, then `npm run test -w apps/web`.
Expected: all pass. A 10-second SMTP timeout in the agent-identity test is a known flake: check it against a `git stash -u` baseline before blaming this phase.

- [ ] **Step 2: Lint gates.** Run `npm run lint -w apps/api && npm run lint -w apps/web && npm run lint:promises && npm run lint:ratchet`.
Expected: exit 0, and the ratchet still at or below **672** (zero headroom: any new warning is this phase's to fix). Never edit `lint-baseline.json`.

- [ ] **Step 3: Migrate the dev tenants.** Run `npm run migrate:tenants -w apps/api` twice (the second run must be a no-op), then `npm run db:generate`.
Expected: every tenant reports `20261215100000_hrms_checklists` applied, with exactly one `STANDARD_JOINING` template and 11 tasks. After the second run there are no duplicates.

- [ ] **Step 4: Live check on an isolated stack** (the `run-timesphere` skill; one batched browser session). Never touch 4000, 5173 or 5174.
  - API on `API_PORT=4100`, with `SMTP_HOST=127.0.0.1 SMTP_PORT=2525` pointed at a local sink you start.
  - Web on **5175**, proxied to 4100.
  - Use the dev `HR_DATA_KEYS` already in `apps/api/.env`, and never print it.
  - In Git Bash, prefix any command with an `/app/...` argument with `MSYS_NO_PATHCONV=1`.
  - Make sure the onboarding module is switched on in HR settings for the dev org (restore its previous value in cleanup).
  - Seed with a TEMPORARY script `apps/api/scripts/_live-seed-hr4a.tmp.ts` (`seed` | `cleanup`). It creates:
    - a masked joiner "Asha Test" with a join date of today + 3, and a manager "Ravi Test";
    - a second masked manager for the manager-change check;
    - an IT person;
    - an HR user and an HR_ADMIN.

    The script is deleted after cleanup.
  - Check:
    1. HR_ADMIN: People > HR templates shows "Standard joining" (Starter, version 1, 11 tasks). Edit it to name the IT person as the owner of "Prepare the laptop" and save: version 2.
    2. HR: on Asha's person page, "Start joining checklist". The run page shows 11 tasks dated from her join date:
       - the manager and Asha are assigned, and so is the IT person;
       - Admin and Finance are unassigned and appear under Checklists > Unassigned;
       - the in-app notices arrived, and the sink holds no mail for the start.
    3. As Asha, My work shows her tasks.
       - "Share your PAN card" refuses Done until HR uploads and verifies a PAN card (a generated `%PDF-1.4` file), and then completes.
       - As Ravi, the same task shows "Checked" and no link (Review Focus 4).
    4. As HR_ADMIN, edit Asha in Users: move her join date 14 days later.
       - The open tasks move 14 days, and the done ones keep their dates.
       - Change her manager to the second manager: the open manager tasks move, and the new manager sees them on My work (Review Focus 1, 2).
    5. Backdate: set a task's due date to yesterday through "Change due date", then run `runHrChecklistDigestForOrg()` once manually for the dev org.
       - The sink holds one "You have overdue checklist tasks" mail for that assignee and one HR mail for an unassigned overdue task, with no names, tasks or counts.
       - A second run sends nothing (Review Focus 5).
    6. Double-click "Mark done" (check the audit table: one row). Complete every task: the run shows Done. Reopen one as HR: the run is in progress again (Review Focus 3).
    7. Switch onboarding off in HR settings:
       - My work hides the card;
       - the run page and templates are read-only;
       - a forced POST answers `HRMS_MODULE_OFF`.

       Switch it back on.
    8. 360px and both themes on My work's card, the note dialog, Checklists (all three tabs), the run page and its dialogs, the person card, the start dialog, and the template editor.
  - Then run `cleanup`, restore the HR settings, delete the script, and stop only the processes you started (by pid).

- [ ] **Step 5: No live rotation smoke.** 4a adds no cipher column and no key use.

- [ ] **Step 6: Final whole-branch review (Opus).** Scope:
  - the migration's guards and the seed (Task 1);
  - the kind registry as the only kind switch (D1, D2);
  - assignee resolution and the "never the subject" rule (D4);
  - the permission matrix and the own-run refusal (D5);
  - the one-open-run key and the start window (D6);
  - idempotent actions and the exactly-once completion (D7);
  - the post-commit sync and the lock order (D8, D11);
  - the document requirement words and the health rule (D9, S6);
  - the digest claims, recipients and copy (D10);
  - the module gates (D12);
  - the server-computed "today" (D13);
  - free text never leaving (D14, D15);
  - the AI boundary and the audit exclusion (D16);
  - the five Review Focus lines.

  Fix the findings; re-review only a blocking one.

- [ ] **Step 7: Carry-forwards, graph, status and the phase commit.**
  - Append to spec section 7's phase 6 line: "TODO (phase 6): the anonymiser must also null the free text of a subject's checklists (`HrChecklistTask.note`, `HrChecklistRun.cancelReason`), and 'Download my data' includes the person's checklist tasks as subject (plan 4a D14)."
  - Append to the phase 8 line: "PRIVACY_AND_COMPLIANCE.md: checklist assignees outside HR see the subject's name and their own task (plan 4a D15)."
  - Confirm with `git status` that only this phase's files changed, plus the pre-existing `package-lock.json`, which stays out. Then:

```bash
git add <every phase-4a file listed in the File map and tests, plus the spec and this plan; never package-lock.json, never apps/api/.env>
git commit -m "feat(hrms): phase 4a - checklist engine, re-dating, overdue digest and My tasks"
```

  The post-commit hook runs `python -m graphify update .`. Never push, merge or tag. Update `.superpowers/tracker/HR_POLICIES_RESUME.md` with the commit and "next: phase 4b (pre-joiners, createUser extraction, conversion)", and carry the 4b items listed in the Self-review notes. Append an "Outcome" section to this plan (the gates' counts, the live check result, review fixes, accepted residuals), as 3a and 3b did.

---

## Self-review notes

- **Spec coverage:**
  - 3.3 `HrChecklistTemplate` with kind, name, version, active/archived, and task rows (title, description, ownerRole, ownerUserId, offsetDays, required, sortOrder, requiresDocumentTypeId): Task 1, D3.
  - 3.3 `HrChecklistRun` (templateId, templateVersion, kind, subject, anchorDate, status OPEN/DONE/CANCELLED): Task 1, D6. `preJoinerId` is deferred to 4b; `subjectUserId` is nullable for it. `payrollPeriodId` is gone per C1, so phase 7 adds its own subject column.
  - 3.3 `HrChecklistTask` as a copy, with assignee resolution (MANAGER = the subject's manager, EMPLOYEE = the subject, a role = ownerUserId or the HR queue), dueDate, status TODO/DONE/SKIPPED/BLOCKED, doneById, doneAt, note: Tasks 3-4, D4, D7.
  - 3.3 "Moving the anchor date re-dates the open tasks. Done tasks keep their dates": D8, Task 5.
  - 3.3 "A daily worker sends overdue reminders, batched one digest per assignee": D10, Task 6.
  - 3.3 seeded starter templates: "Standard joining" only (D1). "Standard exit" goes to phase 6 and "Monthly payroll inputs" to phase 7.
  - 3.11 "Templates (`hr:config`)": Task 10. "My tasks (checklist tasks assigned to me)": D18, Task 8. People > Onboarding as a pre-joiner list is 4b. Checklists (Task 9) is its in-progress view.
  - Section 6 S6 (managers see uploaded/verified, never a link): D9, Tasks 3, 8 and 9. S7 pattern: `openKey`. C10: both categories are `hr.*`. S4: every audit action is `hr.*`.
  - Research pitfalls: re-dating (D8), versioning by copy (D3), explicit assignees for role-owned tasks (D4, the HR queue).
  - **Section 7 items carried:**
    - "Every phase": no PII in logs, audits, mails, notices, errors or AI (Global Constraints, D14); the AI boundary and the Ask AI audit exclusion are extended (D16); no new sensitive field, so no omit or cipher change (D14).
    - The 3a medical line: a checklist can never require a MEDICAL type, and a type that became MEDICAL later is hidden from people without the key (D9, Task 3).
    - Data minimisation for non-HR assignees (D15).
    - The phase 6 and phase 8 duties this phase creates are written into spec section 7 in Task 11.
- **Deliberately NOT here:**
  - **4b:**
    - `HrPreJoiner`, the `preJoinerId` subject on runs and its open-key form;
    - the `createUser` extraction (C6) and conversion, which calls `startHrChecklistRunTx` and moves the run;
    - "start automatically on convert", and seat headroom at ACCEPTED;
    - the tracker carry-overs: the null-`userId` guard in `document-access` (`sameUserId`) and `@@index([preJoinerId])` on `HrDocument` through 4b's own migration.
  - **5:** probation reviews and the permission-based probation role. No checklist is involved.
  - **6:**
    - the `OFFBOARDING` kind registration (anchor `HrExit.lastWorkingDate`, `startableByHr` false, `remindWhenSubjectInactive` true) and the "Standard exit" seed;
    - LWD_CHANGE calling `syncHrChecklistSubject` after its commit (D8);
    - the deactivation worker;
    - the tracker carry-over "purge path for soft-deleted users' documents";
    - the anonymiser and "Download my data" covering checklist text.
  - **7:** the `PAYROLL` kind with a month subject, and the "Monthly payroll inputs" seed.
  - **8:** help articles and ship surfaces (D17); the privacy doc line; the tracker carry-over "custom role with hr:approve in the checker pool" (final review).
  - Not planned at all in v1: a pre-joiner or employee view of their whole joining checklist's progress; task attachments; drag-and-drop ordering.
- **Spec ambiguities resolved:**
  - which kinds 4a makes live (D1);
  - how later phases plug in (D2);
  - how a template is versioned and edited (D3);
  - what "a role = ownerUserId or the HR queue" means for MANAGER and EMPLOYEE, and for the subject (D4);
  - who may act on a task (D5);
  - starting for long-serving staff (D6: a 30-day window);
  - what "done" means for a document task (D9: verified, and only while documents is on);
  - a manual due date versus re-dating (D8: it rewrites the offset);
  - a manager change (D8: AUTO manager tasks follow);
  - how often "daily" reminds (D10: the day after the due date, then weekly);
  - where "My tasks" lives (D18).
- **Type consistency:**
  - The Task 1 views are used unchanged in Tasks 3-10: `HrChecklistTemplateView`, `HrChecklistTemplateDetailView`, `HrChecklistTaskView`, `HrChecklistRunSummary`, `HrChecklistRunView`, `HrChecklistRunsPage`, `HrUnassignedChecklistPage` and `HrMyChecklistTasksView`.
  - `hrChecklistKindSpec` / `requireHrChecklistKind` / `liveHrChecklistKindSpecs` (Task 2) are used by Tasks 3-6.
  - `startHrChecklistRunTx` (Task 3) is the 4b/6 entry point.
  - `hrChecklistTaskView` (Task 3) is used by Task 4.
  - `noticeHrChecklistAssigned` (Task 3) is called by Tasks 3, 4 and 5.
  - `syncHrChecklistSubject`, `syncHrChecklistSubjectSafely` and `reconcileHrChecklistRuns` (Task 5) are used by `user.controller.ts` and Task 6.
  - `loadHrDigestRecipients` (Task 6) is used by both the 3b expiry sweep and the 4a digest.
  - `hrChecklistsApi` and the keys (Task 8) are consumed by Tasks 9 and 10.
- **Proportion:** signatures, codes, fixed copy and test names only. Bodies are left to the implementers. Exact copy is fixed only where users, tests or mail read it verbatim.

---

## Outcome (2026-12-15)

**Gates (Task 11 Steps 1-2):**
- shared build OK;
- API unit: 515 files, 7487 passed, 2 skipped;
- integration: 9 files, 76 passed;
- web: 163 files, 1402 passed;
- lint api/web, lint:promises and the ratchet at 672 with 0 errors;
- api and web tsc clean.

Two web tests were corrected during the gate run:
- `hr-approvals.test.ts` now expects the templates route without RequireHrms (D12: the editor stays reachable read-only when onboarding is off);
- the "Add task stops at 50" test has a 30 s timeout under full-suite load.

**Migration (Step 3):** `20261215100000_hrms_checklists` was applied to the acme and default dev tenants. The second run was a no-op. Each tenant holds exactly one `STANDARD_JOINING` template with 11 tasks.

**Live check (Step 4), all 8 PASS.** Isolated stack: API on 4100, web on 5175, mail sink on 2525. Checks 1-7 were driven through the HTTP API and check 8 in a browser.
- Template v1 to v2.
- A start with 11 dated tasks; the right assignees; Admin/Finance unassigned; in-app notices only; no start mail.
- PAN card Done refused until the document was verified; the manager sees the document state in words with no link.
- Re-dating by +14 days moved only the open tasks; a manager change moved the manager tasks.
- The digest sent 1 assignee mail and HR mails with fixed copy (no names, titles or counts); the second run sent nothing.
- A double Done wrote one audit row; completion and reopen are correct.
- Module off: read-only, with 403 `HRMS_MODULE_OFF` on forced writes.
- 360 px in both themes with no horizontal overflow.

Plan text correction: Step 4 check 4 says "as HR_ADMIN, edit Asha in Users", but HR_ADMIN does not hold `users:manage`. User edits are a workspace-admin action, so the check used the super admin. The behaviour is correct; the wording was wrong. Cleanup restored the seed rows, the template and HrmsSettings, and the temp script was deleted.

**Final review (Step 6, Opus).** No blocker. Fixed:
- A P2002 on a template write now maps to `HR_CHECKLIST_TEMPLATE_EXISTS` only for the `(kind, name)` index (meta.target or the adapter's index name). Any other unique loss is 409 `HR_REQUEST_BUSY`. Pinned by tests.
- A start now share-locks the subject's and the actor's User rows in one statement, ascending by id. That matches `lockProfileSubject`'s FOR UPDATE order and closes a deadlock against a user PATCH that names one as the other's manager. Its loser was already a 409, never a 500.
- The "Done by … on" and the finished-run dates use the viewer's zone (`formatDate`). Due dates stay UTC calendar days.
- `HrChecklistTemplateTask` is added to the Ask AI audit-entity exclusion.
- The task row: the button reads "Mark blocked"; action buttons are `aria-describedby` the task title; the duplicate "Done" pill on done tasks in the HR view is gone (found by the live check).

**Accepted residuals:**
- People > Checklists, the person card and the template list are card lists at every width, not md+ tables. Revisit with the phase 8 UI pass.
- "Mark done" shows on a document task the server will refuse; the 409 message explains why.
- The real-MySQL race test accepts `HR_REQUEST_BUSY` as well as `HR_CHECKLIST_RUN_EXISTS` for the losing start, because a lock-wait loss is legitimate.

**Carry-forwards written into spec section 7:**
- phase 6: the anonymiser nulls `HrChecklistTask.note` and `HrChecklistRun.cancelReason`, and "Download my data" includes checklist tasks;
- phase 8: PRIVACY_AND_COMPLIANCE.md notes that checklist assignees outside HR see the subject's name and their own task.

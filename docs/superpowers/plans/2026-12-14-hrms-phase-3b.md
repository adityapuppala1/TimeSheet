# HRMS Phase 3b (document expiry, policy library and acknowledgements, privacy notice, storage quota, retention rule) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Finish My Documents (spec G4) and the phase 3b privacy duties (spec section 7). This phase adds:
- a daily expiry worker that reminds the person and HR 30 and 7 days before a document expires, and an "Expiring" view;
- a company policy library: HR admins publish versioned policies, people read and accept them, and HR sees who is still pending;
- a versioned HR privacy notice that everyone accepts, and accepts again when it changes;
- the plan's HR document storage quota, enforced on upload;
- the retention rule per document type, written down as one shared definition, with no purge and no eligibility marking (that is phase 6).

**Architecture:** There are three new tenant tables: `HrCompanyPolicy`, `HrCompanyPolicyVersion` and `HrPolicyAcknowledgement`. There is one new column, `HrDocument.expiryRemindedDays`, and one new seeded document type, `COMPANY_POLICY` (category `POLICY_ACK`).
- A policy file is stored as an `HrDocument` row with `userId` null. It goes through the 3a encrypted store unchanged: same cipher, same rotation and same quota. Every 3a person path already answers 404 for a row without an owner.
- The privacy notice is a singleton `HrCompanyPolicy` of kind `PRIVACY_NOTICE` whose versions carry plain text, not a file.
- Who a policy applies to is decided by one pure module, at read time, over active people. A new joiner is asked automatically, and someone who leaves stops counting.
- Expiry lives in `services/hr-documents/document-expiry.ts` with its own daily worker. The quota lives in `document-quota.ts`. The policy library lives in `services/hr-policy-library/`, with routes in `controllers/hr-policies.controller.ts`.
- On the web, there is:
  - a Policies tab on the shared `HrProfileTabs`;
  - an app-wide "policies to accept" banner;
  - expiry badges on the Documents tab;
  - an Expiring view and a storage meter on People > HR documents;
  - a new People > Policy library page with the privacy notice editor.

**Tech Stack:** Express + TypeScript + Prisma/MySQL (tenant DB, MariaDB 10.4), multer 2 (`memoryStorage`), the 3a document store and `utils/hr-crypto.ts` ring, node-cron + `runOncePerTick` + `runForEveryOrg`, zod 4 (in `@timesheet/shared`), Vitest + supertest and the real-MySQL integration tier, React + React Query + Tailwind/shadcn.

**Spec:** `docs/superpowers/specs/2026-12-14-hrms-design.md`. Read these parts:
- 3.5: the expiry, policy library and quota lines;
- 3.10 (the quota) and 3.11 (People > Documents "pending verification and expiring"; the My Profile "Policies" tab);
- all of section 6: the revised build order line "3b Expiry worker + policy library/acks + quota". C10 binds the BCC rule, and S4 binds the audit visibility;
- section 7: the 3b line (privacy notice, retention rule), the phase 6 line (what is NOT done here) and the "Every phase" line.

Section 6 overrides 3-4 where they differ. Research notes: `docs/superpowers/specs/2026-12-14-hrms-research.md` (the policy rows of the maker-checker table at lines 114-120). This phase builds on `docs/superpowers/plans/2026-12-14-hrms-phase-3a.md` (built and committed in 9986d4b6; do not re-plan it). Its D1-D18 still hold unless a decision below says otherwise. Executors read the spec, this plan, the 3a plan, `AGENTS.md` and `.claude/skills/ship-feature/SKILL.md`.

## Decisions this plan makes (the spec left them open)

- **Decision D1. A policy file is an `HrDocument` row with no owner.** Spec 3.5 says a policy is "a `POLICY_ACK` type, owned by the company and not by a person".
  - The 3b migration seeds one type: code `COMPANY_POLICY`, name "Company policy", category `POLICY_ACK`, employeeCanUpload false, requiresVerification false, not sensitive, sortOrder 200.
  - The seed is three guarded INSERTs, each a no-op once a `COMPANY_POLICY` row exists, so the tenant migration never halts on `HrDocumentType_name_key` (names compare case-insensitively under `utf8mb4_unicode_ci`):
    1. name "Company policy", guarded on `code = 'COMPANY_POLICY' OR name = 'Company policy'`;
    2. the fallback name "Company policy (policy library)" when an HR-made type already holds the first name, guarded on `code = 'COMPANY_POLICY' OR name = 'Company policy (policy library)'`;
    3. the last resort when HR-made types hold both names: `CONCAT('Company policy (policy library) ', CONVERT(LEFT(UUID(), 8) USING utf8mb4))`, guarded on the code only.
  - Code finds the type by `HR_COMPANY_POLICY_TYPE_CODE` (`@timesheet/shared`), never by its name.
  - Each published file version is an `HrDocument` row: `userId` null, `preJoinerId` null, `typeId` = that type, status `NOT_REQUIRED`, `fileName` = `hrDocumentFileName(policy title, publish day, mime)`. It is written by the 3a store (`writeHrDocumentFile`), so it is encrypted with its own data key, rotated by `hr:rekey`, and counted by the quota.
  - It is never purged by `DOCUMENT_PURGE`: the 3a purge target needs an owner and answers 404, and a policy version people accepted is the evidence of what they accepted.
  - Every 3a person path (lists, queue, download, verify, reject, delete, purge) already answers 404 or skips a row with `userId` null. Task 4 pins that with tests rather than changing 3a code.
  - Why not a separate file table: it would need a new cipher column, a new AAD entity, a new rotation entry and a second store. This way is one store, proven in 3a.
- **Decision D2. Accepted policy file types: the 3a set** (PDF, PNG, JPEG, WebP, sniffed by magic bytes, at most 10 MB). The file goes through `checkHrUpload` → `assertUploadIsClean(buffer, "HR policy")` → `normaliseHrUpload`, unchanged. Reusing the pipeline beats a PDF-only rule that would need its own sniffing path.
- **Decision D3. The privacy notice is TEXT, versioned on every publish.**
  - It is the one `HrCompanyPolicy` row with `kind = PRIVACY_NOTICE` and `singletonKey = 'PRIVACY_NOTICE'` (unique). The row is created lazily on the first publish; a race loses on the unique key and re-reads, as `lazyCreateSettings` does.
  - A version's `body` is plain text, 50-20 000 characters. It is rendered as text (`whitespace-pre-wrap`), never as HTML or Markdown, so no sanitiser is needed and no script can ride in.
  - The editor is pre-filled with `HR_PRIVACY_NOTICE_STARTER`, a plain-language draft with `[bracketed]` placeholders. It is never published automatically, because the workspace owner is responsible for the wording (spec 7).
  - It applies to every active person (no scope).
- **Decision D4. Policies are published without maker-checker, gated on `hr:config`.** The research table (line 120) says "Edit checklist and policy templates: HR_ADMIN; none (audited)", and the spec says "an HR_ADMIN uploads a policy". So:
  - `hr:config` creates, edits, archives and publishes policies, and publishes the privacy notice;
  - `hr:view` reads the library, the versions and who is pending;
  - every signed-in human reads and accepts what applies to them.

  No `HrChangeKind` is added.
- **Decision D5. Publishing is two steps; every version asks again.**
  - `POST /policies` creates the policy's title, description and scope. It has no version yet, so nobody is asked.
  - `POST /policies/:id/versions` (multipart) publishes the next version at once: no drafts table.
  - Every new version needs acceptance again: an acceptance names a version, and the spec's privacy notice rule ("re-requested when the version changes") is applied to policies too, so both behave the same.
  - A title, description or scope edit makes no new version.
  - Archived policies are no longer asked for. Their versions and acceptances stay.
- **Decision D6. Who a policy applies to: worked out at read time.**
  - Scope uses the existing leave axes (`scopeEmploymentTypes`, `scopeSiteIds`; empty = everyone), checked by `inPolicyScope` from `leave-calc.ts`.
  - The people counted are active humans only: `status ACTIVE`, `deletedAt null`, `isAgent false`. This is never a snapshot taken at publish, so a joiner, a site move or a deactivation shows up on the next read.
  - Scope site ids are checked with `assertKnownScopeSites`. A deleted site is removed from policy scopes by `removeSiteFromScopes`, extended in Task 6.
  - Counts and the pending and accepted lists cover active, in-scope people. Acceptances by people who left stay in the table, not in the counts.
- **Decision D7. The acceptance record.**
  - `HrPolicyAcknowledgement` stores `(policyId, versionId, userId, acknowledgedAt, ipAddress)` (spec: "user, version, timestamp and IP"), unique on `(versionId, userId)`.
  - `ipAddress` is in `TENANT_CLIENT_OMIT` and served by no route in 3b. It is evidence for the database and the audit trail (the audit row carries the IP through its provenance), not a value HR browses.
  - Accepting twice (a double click, a retry) returns the existing record (a P2002 is a success).
  - Accepting a version that is no longer current is 409 `HR_POLICY_VERSION_STALE`.
  - The server does not check that the person opened the file first. The click is the person's statement, and a download log would not prove reading anyway. The web asks them to open it first.
- **Decision D8. Module gates (3a D11 spirit).**
  - The policy library belongs to the **documents** module: the research's `hrmsDocumentsEnabled` covers "policy acknowledgements".
  - The privacy notice belongs to **core**, because it covers the profile data that exists with core alone.
  - Writes and acceptances need their module on.
  - HR-side reads (the library, versions, pending lists, the Expiring view, the storage meter) work when the module is off.
  - With a module off, nobody is ASKED. With documents off, `/profile/me/policies` returns `policies: []`. With core off, the notice item (if any) has `requested: false`. Neither counts in `pendingCount`, so the banner hides.
- **Decision D9. Expiry reminders.**
  - A daily worker runs at 08:15 server time, with its own `runOncePerTick("hr-document-expiry", "day")` and `runForEveryOrg`. Morning mail reads better than the 02:40 sweep.
  - Per org, it runs only while documents is enabled.
  - Stages are 30 and 7 days before `expiresOn` (spec 3.5). `expiryReminderDue(daysLeft, remindedDays)` is pure. A missed day still sends the stage it is now in. A document already inside 7 days gets only the 7-day reminder. An expired one gets none.
  - The stage is claimed with a conditional `updateMany` on `expiryRemindedDays` before any notice (at most once: a lost notice is better than a repeated one).
  - Which documents count:
    - on file only: owned, not deleted, not purged, not `REJECTED`;
    - the owner is an active human (a leaver's passport is nobody's task);
    - not **superseded**: the same person has an on-file document of the same type with a later `expiresOn` (a renewed passport silences the old one).
  - One notice per person per run, and one per HR recipient per run (a digest, not one per document).
- **Decision D10. Expiry notices carry no type names, dates or counts.**
  - The category is `hr.document_expiring` (new), BCC-exempt by its `hr.` prefix.
  - It uses the `emailLeaveRequested` toggle, because it asks someone to act, like `hr.probation_reminder`.
  - The copy is fixed:
    - to the person: "Some of your HR documents expire soon";
    - to HR: "Some HR documents expire soon".
  - HR recipients are active humans holding `hr:manage` by primary or held role. A recipient without `hr:documents:sensitive` is not told about MEDICAL documents, and gets no notice when those were the only ones (3a D7: their existence must not leak through a count or a mail).
- **Decision D11. The Expiring view.**
  - `GET /documents/expiring?within=30|60|90` (default 30) lists on-file, non-superseded documents of active people whose `expiresOn` is on or before today + `within`, expired ones included. It is ordered by `expiresOn`, then id.
  - It applies `hrDocumentListWhere` and the 3a view builder (`hr:view`).
  - It is not paged: at most 500 rows, with `truncated: true` beyond that. Superseded rows are filtered after the read, and a cursor over a filtered list would have to name rows it drops (3a's rule forbids that).
- **Decision D12. Quota.**
  - The workspace quota is `HrmsStatus.documentStorageMb` (the plan's `hrDocumentStorageMb` after overrides; already 0 when documents is not entitled).
  - Usage is `SUM(sizeBytes)` of every `HrDocument` not purged: deleted ones still occupy disk until a purge, and policy files count.
  - An upload that would cross the quota is refused before any write: 409 `HR_STORAGE_FULL`.
  - A quota of 0 refuses every upload: 409 `HR_STORAGE_NONE`. This fails closed when a platform override switches documents on without storage.
  - The check runs early, and again inside the upload transaction after its locks.
  - Accepted residual: concurrent uploads for different people may overshoot by their combined size (each at most 10 MB, bounded by the 20-per-minute limiter). A workspace-wide lock would serialise every HR upload and add a lock to the 3a order. The quota is a plan limit, not a security boundary.
- **Decision D13. A per-person cap on self-uploads (the spec has none; the brief asks for "per-person").**
  - The cap is a fixed constant `HR_DOCUMENT_SELF_UPLOAD_CAP_MB = 200`, not a setting.
  - It applies only to a person uploading to their own record, and counts their own uploads there that are not purged, deleted ones included, so an upload-and-delete loop cannot fill the workspace quota.
  - HR uploads to a person never count against it. The refusal is 409 `HR_DOCUMENT_PERSON_CAP`.
  - Why: one account must not be able to use up the storage everyone shares. A setting would be configuration nobody asked for.
- **Decision D14. Retention: one shared definition, shown; nothing computed per person and nothing marked eligible.**
  - Spec 7 puts "the retention clock starts at the exit date" and the purge and anonymiser in **phase 6**, where `HrExit` (an accepted exit with a last working day) first exists.
  - The only exit date 3b could use is `User.lastWorkingDate` or `deactivatedAt`. C11 says HICS already holds `lastWorkingDate` values that must never drive automation, so a "keep until" date or an "eligible for purge" mark computed from them would be wrong in a compliance tool. No mark beats a wrong one.
  - So 3b ships:
    1. the pure `hrRetentionUntil(exitDay, years)` in shared. A 29 February exit rounds UP to 1 March, so nothing is ever kept for less than the full years. Phase 6 consumes it.
    2. The type editor's retention field, already "Default 8 years. Confirm with your counsel." (3a), plus a note under the Document types table: "Retention periods are defaults. Confirm them with your counsel."
    3. `hr.document_type_updated` audit metadata gains `retention: { from, to }` when the retention changes. A retention period is a compliance decision with no PII in it, and the 3a "field names only" rule exists for values that might be personal.
- **Decision D15. Lock order additions** (the 3a header rules stand: never lock a type row after a User row; User rows ascending `FOR UPDATE`):
  - **policy row before User rows.** Publish, edit and archive take `HrCompanyPolicy` `FOR UPDATE` first; acceptance takes it `LOCK IN SHARE MODE` first. Then come the inserts, and `auditTx` (whose foreign key share-locks the actor's User row).
  - No path locks a policy row after a User row, and no policy path locks an `HrDocumentType` row (the `POLICY_ACK` type cannot be edited, 3a D5).
  - The upload's quota re-check is a plain read inside the existing 3a transaction: no new lock.
- **Decision D16. Publish notices.**
  - A new policy version or privacy notice version sends an in-app notice to everyone it applies to. Category `hr.policy_published` (new), with `SETTINGS_FIELD` null: in-app only, no email.
  - Why in-app only: a company-wide email per version is mass mail, the dev box sends real mail, and the app-wide banner carries the request anyway.
  - The copy is fixed and names no policy (ids-only rule). It is sent after the commit through `runInBackground`, sequentially; a failure is logged by policy id and error code.
  - `template-store.service.ts` gets the same "Deliberately absent" comment `hr.change_notice` has.
- **Decision D17. HR people can't list sites.** The attendance sites API is super-admin only, so `GET /policies/scope-options` (`hr:config`) returns `{ sites: { id, name }[] }`. The web `ScopePicker` gains an optional `sites` prop that replaces its own query when given.
- **Decision D18. The AI and analytics boundary grows.** `hr-documents-ai-boundary.test.ts` also refuses any guarded module that mentions or reaches `services/hr-policy-library/` or the three new tables. Acceptances are HR data, so Ask AI gets none in v1 (spec 3.12). The existing `hr-policy-ai-draft*` modules (leave policies, unrelated) stay legal: the new pattern is `hr-policy-library|HrCompanyPolic|hrCompanyPolic|HrPolicyAcknowledg|hrPolicyAcknowledg`, never a bare `hr-policy`.
- **Decision D19. Ship surfaces.** 3b adds no env var, no volume and no compose or Helm change. Everything user-facing (help articles, API.md, README, NEW_ORGANIZATION_SETUP, landing, deck, CHANGELOG, VERSION) waits for phase 8, as in 3a D18. Ask AI stays untouched.

## Global Constraints

- Branch `V30-hrms`. **One commit for the whole phase, made in Task 10 after the final review**: `feat(hrms): phase 3b - document expiry, policy library and acknowledgements, privacy notice, storage quota`. No task commits on its own. Never push, merge, tag or bump VERSION. No attribution lines. Never commit `package-lock.json` (it has a pre-existing change that stays out).
- **HICS data is confidential.** Never put real names, balances or documents in the repo. Tests, fixtures and screenshots use invented, masked data only ("Asha Test", `ABCDE1234F`, a generated `%PDF-1.4` body with `TS-PLAINTEXT-MARKER`).
- **No PII in logs, audit metadata, error messages, emails, notifications or AI prompts.**
  - Log lines carry ids and `errorCodeOf` codes only.
  - Every new audit row and notification carries ids only. No document type names, and no policy titles in mail or notifications.
  - Every error message is fixed text that never quotes input.
- **Key material is never printed.** Never edit `apps/api/.env`. Tests use the throwaway `HR_DATA_KEYS` ring already in `apps/api/vitest.config.ts` / `vitest.integration.config.ts`.
- **The dev box sends REAL email.** Live checks point SMTP at a sink on `127.0.0.1:2525`, run the API on `API_PORT=4100` and the web on port **5175**. Never use 4000, 5173 or 5174.
- `orgId` comes only from `requireTenantContext()`, never from input.
- Tenant migrations copy the 3a style (`apps/api/prisma/migrations/20261214140000_hrms_documents/migration.sql`) and run on MariaDB 10.4:
  - a `-- @rerunnable` header;
  - every DDL behind an `information_schema` (TABLES / COLUMNS / STATISTICS) check + `PREPARE/EXECUTE/DEALLOCATE PREPARE`;
  - `CREATE TABLE IF NOT EXISTS`, never `ADD COLUMN IF NOT EXISTS`;
  - the utf8mb4_unicode_ci charset;
  - no foreign keys (1b D6);
  - every INSERT is `INSERT ... SELECT ... WHERE NOT EXISTS`;
  - `sensitive` is a reserved word: backtick it wherever it appears.

  `tests/unit/migration-portability.test.ts` stays green.
- Prisma enum names clash between `@prisma/client` and `@timesheet/shared` (`HrPolicyKind` here, as `HrDocumentCategory` in 3a): import the shared one under an alias (`type HrPolicyKind as SharedHrPolicyKind`).
- Lock order: D15 plus the 3a header rules. **Never lock an `HrDocumentType` row after a User row; User rows ascending `FOR UPDATE`; a policy row before any User row.** Contention (1205/1213, P2028/P2034) is 409 `HR_REQUEST_BUSY` via `isHrLockContention`.
- Every new sensitive column goes into `TENANT_CLIENT_OMIT` (`apps/api/src/config/prisma.ts`): `hrPolicyAcknowledgement.ipAddress`. No new `*Enc` column is added, so `HR_CIPHER_COLUMNS` is unchanged (policy files reuse `HrDocument.dataKeyEnc`).
- Permission gates check keys through `requireHrAccess(key)` / `actor.permissions`, never role names. Owner checks use `sameUserId` and canonical ids.
- `validate()` discards its parse. Controllers and services parse with STRICT zod schemas built with `hrStrictObject` (fixed messages). No `z.coerce` on bodies.
- After ANY change under `packages/shared/src`, run `npm run build -w packages/shared` before API or web tests.
- Every audit action and notification category is `hr.*` (BCC-exempt by prefix; never added to `NO_AUDIT_BCC`). `/api/audit` hides them from callers without `hr:view` (S4, already built).
- The Ask AI / analytics boundary (`hr-documents-ai-boundary.test.ts`) is extended (D18), never weakened.
- React Query keys start with `["hr", ...]`. Fire-and-forget promises go through `runInBackground` (`npm run lint:promises`). File bytes never enter a query cache (3a D17).
- **Lint ratchet ceiling 672, currently AT 672 (zero headroom): new code must add no warnings.** Never edit `lint-baseline.json`.
- Integration tests run only through `apps/api/vitest.integration.config.ts` against the `*_test` databases.
- UI copy: plain language, 44px touch targets, no horizontal scroll at 360px, both themes.
- Do not start servers before Task 10.
- Models per task are named in each task header. Opus implements and reviews security, crypto, migrations, permissions and concurrency; Sonnet implements and reviews UI and docs. One implementer at a time, one review per task. Re-review only when the review found a blocking issue.

## Review Focus

1. **A renewed passport.** Asha's passport expires in 20 days, and she uploads the renewed one (expiring in 10 years).
   - No reminder goes out for the old one.
   - The old one leaves the Expiring view.
   - Her Documents tab marks it "Replaced by a newer copy", not "Expires in 20 days".

   Pinned in Tasks 1, 3 and 7.
2. **A policy re-published while someone has the old version open.** Their "I accept" answers 409 `HR_POLICY_VERSION_STALE`. The dialog reloads the new version and says so. Their earlier acceptance of v1 stays recorded, they show as pending for v2, and a double click on accept never makes two rows. Pinned in Tasks 5 and 8.
3. **HR without `hr:documents:sensitive`, with only a medical certificate expiring.** They get no expiry notice. Their Expiring view, its count and the digest never mention it. HR holding the key gets the notice. Pinned in Task 3.
4. **A workspace over its quota after a downgrade or a lowered override.**
   - Every document still lists and downloads.
   - Uploads (person and policy) answer 409 `HR_STORAGE_FULL` with a plain message saying that a deleted document frees space only once it is deleted for good.
   - The meter reads over 100% without breaking its layout at 360px.
   - A quota of 0 with documents switched on refuses with `HR_STORAGE_NONE`.

   Pinned in Tasks 2 and 8.
5. **People change after publishing.**
   - A person who joins later, or moves into a policy's site, is asked on their next page load.
   - A person deactivated while pending leaves the pending count.
   - An archived policy is asked of nobody, and its acceptances stay readable by HR.

   Pinned in Tasks 4 and 5.

---

## File map

| File | Responsibility | Task |
|---|---|---|
| `packages/shared/src/hrms-policies.ts` (new), `packages/shared/src/hrms-documents.ts`, `packages/shared/src/index.ts` | policy contract, expiry/superseded/retention/quota helpers and views | 1 |
| `apps/api/prisma/schema.prisma`, `prisma/migrations/20261214150000_hrms_policies_expiry/` (new), `src/config/prisma.ts`, `tests/helpers/hr-change-world.ts` | three tables, one column, the seeded type, the omit list, the test world | 1 |
| `apps/api/src/services/hr-documents/document-quota.ts` (new), `document.service.ts`, `document-type.service.ts` | quota, self cap, storage view, retention audit | 2 |
| `apps/api/src/services/hr-documents/document-expiry.ts` (new), `src/workers/hr-document-expiry.worker.ts` (new), `src/server.ts`, `src/services/notify.service.ts`, `src/services/template-store.service.ts` | Expiring view, reminder sweep, worker, category | 3 |
| `apps/api/src/services/hr-policy-library/policy-audience.ts` (new, pure), `policy.service.ts` (new) | HR side: policies, versions, people, download | 4 |
| `apps/api/src/services/hr-policy-library/acknowledgement.service.ts` (new), `privacy-notice.service.ts` (new), `policy-notices.ts` (new) | mine, accept, privacy notice, person statuses, publish notices | 5 |
| `apps/api/src/controllers/hr-policies.controller.ts` (new), `hr-documents.controller.ts`, `hrms.controller.ts`, `src/services/policy-scope-sites.service.ts`, `tests/unit/hr-documents-ai-boundary.test.ts` | routes, site cleanup, AI boundary | 6 |
| `apps/web/src/services/hr-api.ts`, `lib/hr-policies.ts` (new), `lib/hr-documents.ts`, `lib/hr-profile.ts`, `components/people/HrPoliciesTab.tsx` (new), `HrPolicyAcceptDialog.tsx` (new), `HrPolicyBanner.tsx` (new), `HrProfileTabs.tsx`, `HrDocumentsTab.tsx`, `layouts/AppLayout.tsx` | self side: Policies tab, banner, expiry badges | 7 |
| `apps/web/src/components/people/HrDocumentExpiring.tsx` (new), `HrDocumentStorageMeter.tsx` (new), `HrDocumentQueue.tsx`, `HrDocumentTypes.tsx`, `pages/People.tsx` | HR documents page: Expiring, meter, retention note | 8 |
| `apps/web/src/pages/PeoplePolicies.tsx` (new), `components/people/HrPolicyLibrary.tsx`, `HrPolicyDialog.tsx`, `HrPolicyVersionDialog.tsx`, `HrPrivacyNoticeDialog.tsx`, `HrPolicyPeople.tsx` (new), `components/attendance/ScopePicker.tsx`, `App.tsx`, `components/Sidebar.tsx` | Policy library pages and nav | 9 |

---

### Task 1: The shared contract, the migration, the seeded policy type and the omit list

**Migration, schema, privacy contract. Implementer: Opus. Review: Opus.**

**Files:**
- Create: `packages/shared/src/hrms-policies.ts`; modify `packages/shared/src/hrms-documents.ts` (append), `packages/shared/src/index.ts` (`export * from "./hrms-policies.js"`)
- Modify: `apps/api/prisma/schema.prisma` (after `model HrDocument`; `HrDocument` gains one field and one index), `apps/api/src/config/prisma.ts` (`TENANT_CLIENT_OMIT`, plus a "HRMS phase 3b" header line)
- Create: `apps/api/prisma/migrations/20261214150000_hrms_policies_expiry/migration.sql`
- Modify: `apps/api/tests/helpers/hr-change-world.ts`:
  - the three new tables, with their unique keys;
  - `hrDocument.expiryRemindedDays`;
  - `$queryRaw` logs `FOR UPDATE` and `LOCK IN SHARE MODE` on `HrCompanyPolicy`.
- Modify: `apps/api/tests/unit/hrms-documents-migration.test.ts`. Its "Prisma models and the migration list the same columns" check reads the UNION of the 3a and 3b migrations for `HrDocument` (the way phase 2 extended the 1b test for `flag`/`matchIdx`). Its seeded-code check stays at the 11 codes of 3a.
- Create: `apps/api/tests/unit/hrms-policies-migration.test.ts`, `apps/api/tests/unit/hrms-policies-schema.test.ts`, `apps/api/tests/unit/hrms-document-expiry-rules.test.ts`

**Interfaces:**
- Produces (Prisma):

```prisma
enum HrPolicyKind { POLICY PRIVACY_NOTICE }

/// Company policy or the privacy notice (spec 3.5, 7; plan 3b D1, D3, D5, D6). No FKs (1b D6).
model HrCompanyPolicy {
  id                   String       @id @default(uuid()) @db.VarChar(191)
  kind                 HrPolicyKind
  singletonKey         String?      @unique @db.VarChar(20)   // 'PRIVACY_NOTICE' on the one notice row; null for policies
  title                String       @db.VarChar(120)
  description          String?      @db.VarChar(300)
  scopeEmploymentTypes Json?                                  // leave-calc scope lists; null/[] = everyone (D6)
  scopeSiteIds         Json?
  currentVersionId     String?      @db.VarChar(191)          // null until the first version: nobody is asked
  archivedAt           DateTime?
  createdById          String       @db.VarChar(191)
  updatedById          String?      @db.VarChar(191)
  createdAt            DateTime     @default(now())
  updatedAt            DateTime     @updatedAt
  @@unique([kind, title])
  @@index([archivedAt])
}

model HrCompanyPolicyVersion {
  id            String   @id @default(uuid()) @db.VarChar(191)
  policyId      String   @db.VarChar(191)
  number        Int
  documentId    String?  @unique @db.VarChar(191)  // POLICY: the HrDocument row holding the file (D1)
  body          String?  @db.MediumText            // PRIVACY_NOTICE: the text (D3)
  changeNote    String?  @db.VarChar(300)
  publishedById String   @db.VarChar(191)
  publishedAt   DateTime @default(now())
  @@unique([policyId, number])
}

model HrPolicyAcknowledgement {
  id             String   @id @default(uuid()) @db.VarChar(191)
  policyId       String   @db.VarChar(191)
  versionId      String   @db.VarChar(191)
  userId         String   @db.VarChar(191)
  acknowledgedAt DateTime @default(now())
  ipAddress      String?  @db.VarChar(45)   // omitted; served by no 3b route (D7)
  @@unique([versionId, userId])
  @@index([userId])
  @@index([policyId, userId])
}
// HrDocument gains:
//   expiryRemindedDays Int? @db.TinyInt   // the smallest stage already reminded (30 or 7), D9
//   @@index([expiresOn])
```

- `TENANT_CLIENT_OMIT.hrPolicyAcknowledgement = { ipAddress: true }`.
- The migration does, in order:
  1. the guarded `ADD COLUMN expiryRemindedDays TINYINT NULL` and the guarded `ADD INDEX` on `HrDocument(expiresOn)`;
  2. three guarded `CREATE TABLE`s, with `kind` as `ENUM('POLICY','PRIVACY_NOTICE')` and `body` as `MEDIUMTEXT`;
  3. the three guarded `COMPANY_POLICY` INSERTs (D1). The first is `WHERE NOT EXISTS (code = 'COMPANY_POLICY' OR name = 'Company policy')`. The second inserts the fallback name `WHERE NOT EXISTS (code = 'COMPANY_POLICY' OR name = 'Company policy (policy library)')`. The third, the last resort, inserts the fallback name plus `CONVERT(LEFT(UUID(), 8) USING utf8mb4)` `WHERE NOT EXISTS (code = 'COMPANY_POLICY')`. The `` `sensitive` `` column name is backticked in all three.

  The header says what and why (spec 3.5, 7; plan 3b D1, D3, D7, D9), "no FK (1b D6)", and "the privacy notice text is not personal data; the acceptance IP is, and is omitted".
- Produces (`hrms-policies.ts`; zod from the shared package; `HrPersonRef` and `EmploymentTypeKey` are type imports from `./hrms.js`; schemas use `hrStrictObject` from `./hrms-documents.js`):

```ts
export const hrPolicyKinds = ["POLICY", "PRIVACY_NOTICE"] as const;
export type HrPolicyKind = (typeof hrPolicyKinds)[number];
export const HR_POLICY_TITLE_MIN = 3, HR_POLICY_TITLE_MAX = 120, HR_POLICY_TEXT_MAX = 300;
export const HR_PRIVACY_NOTICE_BODY_MIN = 50, HR_PRIVACY_NOTICE_BODY_MAX = 20_000;
export const HR_PRIVACY_NOTICE_TITLE = "HR privacy notice";
/** D3: a plain-language starter with [bracketed] placeholders (who the employer is, what HR data is kept and why, who sees it,
 *  how long (retention defaults, "confirm with counsel"), the person's rights, the grievance contact). Never auto-published. */
export const HR_PRIVACY_NOTICE_STARTER: string;
export interface HrPolicyScope { employmentTypes: EmploymentTypeKey[]; siteIds: string[] }   // [] = everyone on that axis
export interface HrPolicyInput { title: string; description: string | null; scope: HrPolicyScope }
export const hrPolicyInputSchema: z.ZodType<HrPolicyInput>;            // strict; title trimmed 3-120; description "" -> null, max 300; types unique from the 4 keys; siteIds unique UUIDs, max 50
export const hrPolicyVersionFieldsSchema: z.ZodType<{ changeNote?: string }>;   // multipart text; strict; trimmed, max 300
export const hrPrivacyNoticeInputSchema: z.ZodType<{ body: string; changeNote: string | null }>; // strict; body trimmed 50-20000
export const hrPolicyAcceptSchema: z.ZodType<{ versionId: string }>;   // strict; UUID
export const hrPolicyArchiveSchema: z.ZodType<{ archived: boolean }>;  // strict
export type HrPolicyAckStatus = "PENDING" | "ACKNOWLEDGED";
export interface HrPolicyVersionView {
  id: string; number: number; publishedAt: string; publishedBy: HrPersonRef | null; changeNote: string | null;
  file: { fileName: string; mime: HrDocumentMime; sizeBytes: number } | null;   // POLICY
  body: string | null;                                                           // PRIVACY_NOTICE
}
export interface HrPolicyCounts { inScope: number; acknowledged: number; pending: number }
export interface HrPolicyAdminView {
  id: string; kind: HrPolicyKind; title: string; description: string | null; scope: HrPolicyScope; archived: boolean;
  currentVersion: HrPolicyVersionView | null; counts: HrPolicyCounts; can: { edit: boolean; publish: boolean; archive: boolean };
}
export interface HrPolicyDetailView extends HrPolicyAdminView { versions: HrPolicyVersionView[] }   // newest first, at most 50
export interface HrPolicyPersonRow { person: HrPersonRef; status: HrPolicyAckStatus; acknowledgedAt: string | null; acknowledgedVersion: number | null }
export interface HrPolicyPeoplePage { items: HrPolicyPersonRow[]; nextCursor: string | null }
export interface HrMyPolicyItem {
  policyId: string; kind: HrPolicyKind; title: string; description: string | null; version: HrPolicyVersionView;
  status: HrPolicyAckStatus; acknowledgedAt: string | null; acknowledgedVersion: number | null;
  /** The module is on, so this is being asked of the person (D8). */
  requested: boolean;
}
export interface HrMyPoliciesView { privacyNotice: HrMyPolicyItem | null; policies: HrMyPolicyItem[]; pendingCount: number } // pendingCount counts requested PENDING items only
export interface HrPolicyScopeOptions { sites: { id: string; name: string }[] }
```

  The fixed messages are:
  - "Enter a title of 3 to 120 characters."
  - "Enter a description of at most 300 characters."
  - "Enter a change note of at most 300 characters."
  - "Choose employment types from the list."
  - "Choose work sites from the list."
  - "Enter a privacy notice of 50 to 20,000 characters."
  - "This policy version is not valid. Reload the page."
- Produces (appended to `hrms-documents.ts`):

```ts
export const HR_DOCUMENT_EXPIRY_SOON_DAYS = 30;
export const HR_DOCUMENT_EXPIRY_STAGES = [30, 7] as const;
export const HR_DOCUMENT_SELF_UPLOAD_CAP_MB = 200;
export type HrDocumentExpiryState = "none" | "ok" | "soon" | "expired";
/** Whole days from `today` to `day` (both YYYY-MM-DD, UTC arithmetic). */
export function hrDaysUntil(day: string, today: string): number;
/** none: no date; expired: day < today; soon: 0..HR_DOCUMENT_EXPIRY_SOON_DAYS days left; else ok. */
export function hrDocumentExpiryState(expiresOn: string | null, today: string): HrDocumentExpiryState;
export type HrDocumentExpiryStage = (typeof HR_DOCUMENT_EXPIRY_STAGES)[number];
/** D9: the stage to send now, or null, derived from HR_DOCUMENT_EXPIRY_STAGES. daysLeft < 0 -> null; <= 7 and (reminded null or > 7) -> 7;
 *  <= 30 and reminded null -> 30. (hrDaysUntil and hrDocumentExpiryState throw a fixed RangeError on an impossible day such as 2026-02-30.) */
export function expiryReminderDue(daysLeft: number, remindedDays: number | null): HrDocumentExpiryStage | null;
/** D9: ids of documents another one of the same userId + typeId outdates (a strictly later expiresOn). The caller passes on-file rows only. */
export function supersededHrDocumentIds(docs: readonly { id: string; userId: string; typeId: string; expiresOn: string | null }[]): Set<string>;
/** D14: exitDay + years; a 29 February that does not exist in the target year becomes 1 March (never short).
 *  years outside 0..50 (the type retention maximum) or not whole -> fixed RangeError. */
export function hrRetentionUntil(exitDay: string, years: number): string;
export interface HrDocumentStorageView { usedBytes: number; quotaBytes: number }
export type HrDocumentExpiringWithin = 30 | 60 | 90;
export interface HrExpiringDocumentItem extends HrDocumentQueueItem { expiryState: "soon" | "expired"; daysLeft: number }
export interface HrExpiringDocumentsView { within: HrDocumentExpiringWithin; items: HrExpiringDocumentItem[]; truncated: boolean }
```

- [ ] **Step 1: Write the failing tests**
  - `hrms-policies-migration.test.ts` (the comment-stripped SQL helper of `hrms-documents-migration.test.ts`):

```ts
it("is marked @rerunnable and every CREATE, ADD COLUMN and ADD INDEX sits behind its information_schema guard");
it("creates HrCompanyPolicy, HrCompanyPolicyVersion and HrPolicyAcknowledgement IF NOT EXISTS with the house charset and no foreign keys");
it("seeds COMPANY_POLICY as POLICY_ACK, not employee-uploadable, not verified, not sensitive, in three steps that never collide on the name");
it("backticks every `sensitive` column reference");
it("Prisma models and the migration list the same columns; the kind ENUM matches hrPolicyKinds");
it("TENANT_CLIENT_OMIT hides hrPolicyAcknowledgement.ipAddress");
it("HrDocument gains expiryRemindedDays and an index on expiresOn");
```

  - `hrms-policies-schema.test.ts`:

```ts
it("hrPolicyInputSchema is strict, trims, turns '' into null and refuses duplicate or unknown employment types and non-UUID sites");
it("hrPrivacyNoticeInputSchema refuses 49 characters and 20 001, and accepts 50 after trimming");
it("hrPolicyAcceptSchema refuses a non-UUID and an unknown key with HR_UNKNOWN_KEY_MESSAGE");
it("no issue message contains the input it refused"); // marker string, as in 3a
it("HR_PRIVACY_NOTICE_STARTER is between the body limits and contains no real company name or address");
```

  - `hrms-document-expiry-rules.test.ts`:

```ts
it("hrDocumentExpiryState: yesterday expired, today soon, today+30 soon, today+31 ok, null none");
it("expiryReminderDue table: 31->null, 30->30, 12->30, 12 after 30->null, 7->7, 3 after 30->7, 3 after 7->null, -1->null");
it("supersededHrDocumentIds: the older passport is superseded by a later expiry for the same person and type; other people and types and equal dates are untouched (Review Focus 1)");
it("hrRetentionUntil: 2026-12-14 + 8 = 2034-12-14; 2028-02-29 + 1 = 2029-03-01; 2028-02-29 + 4 = 2032-02-29");
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/api -- tests/unit/hrms-policies-migration.test.ts tests/unit/hrms-policies-schema.test.ts tests/unit/hrms-document-expiry-rules.test.ts`
Expected: FAIL (missing files and exports).

- [ ] **Step 3: Implement** the schema, the migration, the omit entry, the shared modules and the world tables, to the Interfaces.

- [ ] **Step 4: Run the tests to verify they pass; validate, generate and type-check**

Run: `npm run build -w packages/shared && npm run test -w apps/api -- tests/unit/hrms-policies-migration.test.ts tests/unit/hrms-policies-schema.test.ts tests/unit/hrms-document-expiry-rules.test.ts tests/unit/hrms-documents-migration.test.ts tests/unit/migration-portability.test.ts tests/unit/hr-rekey.test.ts && cd apps/api && npx prisma validate --schema prisma/schema.prisma && cd ../.. && npm run prisma:generate -w apps/api && npm run lint -w apps/api`
Expected: PASS; schema valid; tsc exit 0; `hr-rekey.test.ts` green with no registry change (no new `*Enc` column). If `prisma generate` hits EPERM, a running dev server holds the engine DLL: report it, and never kill a process you did not start.

---

### Task 2: Workspace quota, the self-upload cap, the storage view and the retention audit

**Concurrency, plan limits, audit. Implementer: Opus. Review: Opus.**

**Files:**
- Create: `apps/api/src/services/hr-documents/document-quota.ts`
- Modify: `apps/api/src/services/hr-documents/document.service.ts`:
  - the upload calls the quota early (after step 6) and again in the transaction after `lockProfileSubject`;
  - its header gets one line naming D12's accepted residual.
- Modify: `apps/api/src/services/hr-documents/document-type.service.ts` (`updateHrDocumentType` audit metadata gains `retention: { from, to }` only when it changed, D14)
- Create: `apps/api/tests/unit/hr-document-quota.test.ts`; modify `apps/api/tests/unit/hr-document-service.test.ts`, `apps/api/tests/unit/hr-document-types.test.ts`, `apps/api/tests/integration/hr-documents.integration.test.ts`

**Interfaces:**
- Consumes: `getHrmsStatus` (`documentStorageMb`), `HR_DOCUMENT_SELF_UPLOAD_CAP_MB`, the 3a world helper.
- Produces (`document-quota.ts`):

```ts
const MB = 1024 * 1024;
/** SUM(sizeBytes) of HrDocument rows with purgedAt null (deleted ones and policy files included, D12). */
export async function hrDocumentUsageBytes(db: Prisma.TransactionClient): Promise<number>;
/** A person's own uploads to their own record, purgedAt null, deleted included (D13). */
export async function hrSelfUploadBytes(db: Prisma.TransactionClient, userId: string): Promise<number>;
/** Refuses before any write. quotaMb <= 0 -> 409 HR_STORAGE_NONE "This workspace's plan includes no HR document storage.";
 *  used + addBytes > quotaMb*MB -> 409 HR_STORAGE_FULL "This workspace has used all of its HR document storage. A deleted
 *  document frees space only once it is deleted for good. Ask an HR admin.";
 *  selfUploaderId set and own + addBytes > cap -> 409 HR_DOCUMENT_PERSON_CAP "You've reached the 200 MB limit for documents
 *  you upload yourself. Ask HR to delete old ones for good." Never logs a size per person. */
export async function assertHrStorageRoom(db: Prisma.TransactionClient, quotaMb: number, addBytes: number, selfUploaderId: string | null): Promise<void>;
/** hr:view (403 HR_DOCUMENT_QUEUE_FORBIDDEN, the 3a code). No module gate (D8 reads). */
export async function getHrDocumentStorage(actor: HrActor): Promise<HrDocumentStorageView>;
```

  In `uploadHrDocument`, `selfUploaderId` is the subject's id when `via === "self"`, else null. `quotaMb` comes from the status that `assertHrmsModuleEnabled("documents")` already returns (step 3), so the control plane is never called inside the transaction. Task 4's policy publish calls `assertHrStorageRoom(tx, quotaMb, size, null)` the same way.

- [ ] **Step 1: Write the failing tests**
  - `hr-document-quota.test.ts` (world helper):

```ts
it("usage sums un-purged rows, deleted and owner-less policy files included, purged excluded");
it("quota 0 is HR_STORAGE_NONE; exactly at the quota is allowed; one byte over is HR_STORAGE_FULL (Review Focus 4)");
it("the self cap counts the person's own uploads to their own record, deleted included, and ignores HR's uploads to them");
it("getHrDocumentStorage needs hr:view and works with documents switched off");
it("no refusal message or log line contains a byte count for a named person");
```

  - `hr-document-service.test.ts`:

```ts
it("an employee upload over the workspace quota writes no file and no row (HR_STORAGE_FULL) (Review Focus 4)");
it("an HR upload for a person ignores the person's self cap but not the workspace quota");
it("the in-transaction re-check runs after the subject lock and refuses when usage grew meanwhile"); // world: bump usage between early check and tx
it("a refused upload removes nothing it did not write, and a written file is removed when the in-tx check refuses (3a D15)");
```

  - `hr-document-types.test.ts`: `it("a retention change audits retention { from, to }; other changes keep field names only")`.
  - Integration: `it("an upload at the quota edge on real MySQL is refused with HR_STORAGE_FULL and leaves no file behind")`.

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/api -- tests/unit/hr-document-quota.test.ts tests/unit/hr-document-service.test.ts tests/unit/hr-document-types.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** to the Interfaces. The upload's in-transaction check comes after `lockProfileSubject` and before the duplicate check. A refusal there throws, so the existing catch removes the written file (3a step 9).

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm run test -w apps/api -- tests/unit/hr-document-quota.test.ts tests/unit/hr-document-service.test.ts tests/unit/hr-document-types.test.ts && npm run test:integration -w apps/api -- tests/integration/hr-documents.integration.test.ts && npm run lint -w apps/api`
Expected: PASS; tsc exit 0. If local MySQL is down, report it and do not skip.

---

### Task 3: The Expiring view, the reminder sweep, its worker and the expiring notice

**Worker, concurrency, health-data hiding in notices. Implementer: Opus. Review: Opus.**

**Files:**
- Create: `apps/api/src/services/hr-documents/document-expiry.ts`, `apps/api/src/workers/hr-document-expiry.worker.ts`
- Modify: `apps/api/src/server.ts` (start the worker beside `startHrChangeExpiryWorker`)
- Modify: `apps/api/src/services/notify.service.ts`:
  - `"hr.document_expiring"` in `NotificationCategory`, with a doc comment;
  - `"hr.document_expiring": "emailLeaveRequested"` in the toggle map;
  - `"hr.policy_published"` with `null` (in-app only, for Task 5).
- Modify: `apps/api/src/services/template-store.service.ts`:
  - `hr.document_expiring` in the vars map (`["name", "subject", "message", "appUrl"]`), the description ("HR documents: a person or HR is told some documents expire soon. Never a type, a date or a count."), and both default-template maps, wired like `hr.document_decided`;
  - a "Deliberately absent: hr.policy_published (in-app only, plan 3b D16)" comment.
- Modify: `apps/api/src/services/hr-documents/document.service.ts`: export the existing `buildViews` as `buildHrDocumentViews` (rename only, no behaviour change), so the Expiring view reuses the 3a view builder.
- Create: `apps/api/tests/unit/hr-document-expiry.test.ts`; modify `apps/api/tests/integration/hr-documents.integration.test.ts`

**Interfaces:**
- Consumes: Task 1 helpers; 3a `hrDocumentListWhere`, `healthHrDocumentTypeIds`, `buildHrDocumentViews`; `getHrmsStatus`; `dispatchNotification`; `templates.hrNotice`; `todayKeyFor` + `serverTimezone`; `runOncePerTick`, `runForEveryOrg`.
- Produces (`document-expiry.ts`):

```ts
/** hr:view (403 HR_DOCUMENT_QUEUE_FORBIDDEN). query { within?: "30"|"60"|"90" } strict (default 30). D11: on-file, owned by an active human,
 *  not superseded, expiresOn <= today + within (expired included), hrDocumentListWhere ANDed in; ordered expiresOn, id; at most 500
 *  (truncated). Each item = the 3a queue item + expiryState + daysLeft. No module gate. */
export async function listExpiringHrDocuments(actor: HrActor, query: unknown): Promise<HrExpiringDocumentsView>;
/** One org's sweep (D9, D10). Returns { claimed, personNotices, hrNotices }. Zero and no reads beyond the status when documents is off.
 *  Candidates: on-file, owner active, expiresOn in [today, today+30], take 5000; superseded ones via ONE query over the candidates'
 *  (userId, typeId) pairs. Per candidate with expiryReminderDue(...) !== null: updateMany WHERE id AND (expiryRemindedDays IS NULL OR
 *  expiryRemindedDays > stage) SET expiryRemindedDays = stage; only a count-1 claim is notified. Then one person notice per subject and one
 *  HR notice per hr:manage holder whose visible claimed count > 0 (MEDICAL claimed ones count only for holders of hr:documents:sensitive). */
export async function runHrDocumentExpiryReminders(now?: Date): Promise<{ claimed: number; personNotices: number; hrNotices: number }>;
```

- The notices (`dispatchNotification`, category `hr.document_expiring`, `metadata: {}`; email through the `hr.document_expiring` template with the `hrNotice` fallback). Only active humans receive them; a failure is logged by error code only and never stops the sweep.
  - Person: title "Some of your HR documents expire soon", body "Open My HR profile > Documents to see which ones and upload new copies.", link `/app/profile/hr?tab=documents`.
  - HR: title "Some HR documents expire soon", body "Open People > HR documents > Expiring to see which ones.", link `/app/people/documents?view=expiring`.
- Produces (`hr-document-expiry.worker.ts`): `startHrDocumentExpiryWorker()`. Cron `"15 8 * * *"`, a `running` guard, `runOncePerTick("hr-document-expiry", "day", () => runForEveryOrg("hr-document-expiry", ...))`, outside any `SLA_ENABLED` gate. It logs `orgSlug` plus counts only. A header comment like `hr-change-expiry.worker.ts`'s explains why it has its own tick: morning delivery, and a failure in one sweep never delays the other.

- [ ] **Step 1: Write the failing tests** `hr-document-expiry.test.ts` (world helper; `getHrmsStatus` mocked; `dispatchNotification` spied):

```ts
it("sends the 30-day stage once: a second run the same day and a run the next day claim nothing");
it("a document first seen at 5 days left gets only the 7-day stage; an expired one gets nothing");
it("a renewed passport silences the old one: no claim, no notice, absent from the Expiring view (Review Focus 1)");
it("deleted, purged, REJECTED, owner-less (policy file) and deactivated-owner documents are never reminded");
it("one person notice per subject per run, however many documents; fixed copy with no type, date or count");
it("HR without hr:documents:sensitive is not told about a MEDICAL document and gets no notice when it was the only one; HR with the key is told (Review Focus 3)");
it("documents switched off: the sweep claims nothing and sends nothing");
it("two concurrent sweeps claim each document once"); // Promise.all over the world
it("listExpiringHrDocuments: within 30/60/90, expired included, ordered by date, hidden MEDICAL absent for a viewer without the key, truncated beyond 500");
it("listExpiringHrDocuments works with documents switched off and refuses a caller without hr:view");
it("hr.document_expiring is BCC-exempt by prefix, uses the leave-requested toggle and has a template-store entry with the four vars; hr.policy_published is in-app only");
```

  Integration: `it("the sweep claims with a conditional update on real MySQL: two runs at once notify once")`.

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/api -- tests/unit/hr-document-expiry.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement.** Before adding the categories, grep the tests for `hr.document_decided` and keep every catalogue test green: template store, email role matrix, notification category lists.

- [ ] **Step 4: Run the tests to verify they pass, plus the neighbours**

Run: `npm run test -w apps/api -- tests/unit/hr-document-expiry.test.ts tests/unit/hr-document-notices.test.ts tests/unit/hr-document-service.test.ts && npm run test -w apps/api -- template && npm run test:integration -w apps/api -- tests/integration/hr-documents.integration.test.ts && npm run lint -w apps/api && npm run lint:promises`
Expected: PASS; exit 0.

---

### Task 4: The policy library, HR side: policies, versions, audience counts, people and download

**Permissions, crypto store reuse, locks. Implementer: Opus. Review: Opus.**

**Files:**
- Create: `apps/api/src/services/hr-policy-library/policy-audience.ts` (pure, plus one loader), `apps/api/src/services/hr-policy-library/policy.service.ts`
- Create: `apps/api/tests/unit/hr-policy-audience.test.ts`, `apps/api/tests/unit/hr-policy-service.test.ts`, `apps/api/tests/integration/hr-policies.integration.test.ts`

**Interfaces:**
- Consumes: 3a `writeHrDocumentFile`, `readHrDocumentFile`, `removeHrDocumentFile`, `checkHrUpload`, `normaliseHrUpload`, `hrDocumentFileName`, `HR_DOCUMENT_ENTITY`; Task 1 `HR_COMPANY_POLICY_TYPE_CODE` (`@timesheet/shared`; the only way the code finds the seeded type, since its name may be a fallback); Task 2 `assertHrStorageRoom`; `assertHrmsModuleEnabled`; `assertKnownScopeSites`; `inPolicyScope`, `scopeList` (`leave-calc.ts`); `assertUploadIsClean`; `auditTx`; `HR_TX_OPTIONS`, `isHrLockContention`.
- Produces (`policy-audience.ts`):

```ts
export interface AudiencePerson { id: string; employmentType: string | null; siteId: string | null }
export interface AudiencePolicy { kind: "POLICY" | "PRIVACY_NOTICE"; scopeEmploymentTypes: unknown; scopeSiteIds: unknown }
/** PRIVACY_NOTICE: everyone; POLICY: inPolicyScope over the two axes (D6). Pure. */
export function policyAppliesTo(policy: AudiencePolicy, person: AudiencePerson): boolean;
/** The person's status against the current version: ACKNOWLEDGED only for an ack of the CURRENT version; acknowledgedVersion = the
 *  highest version number they ever accepted (null if none). Pure. */
export function ackStatusFor(currentVersionId: string | null, acks: readonly { versionId: string; number: number; acknowledgedAt: Date }[]): { status: HrPolicyAckStatus; acknowledgedAt: string | null; acknowledgedVersion: number | null };
/** Active humans (status ACTIVE, deletedAt null, isAgent false), take 20000, select id, employmentType, siteId. */
export async function loadAudience(db: Prisma.TransactionClient): Promise<AudiencePerson[]>;
```

- Produces (`policy.service.ts`). Every write: `hr:config` (403 `HR_POLICY_FORBIDDEN` "You can't change HR policies.") → `assertHrmsModuleEnabled("documents")` → a transaction locking the policy row FIRST (D15) → `auditTx` with ids only.

```ts
/** hr:view. kind POLICY only (the notice has its own service); archived only with includeArchived "true". Counts by one audience load
 *  and ONE ack query over the current versions (no N+1). */
export async function listHrPolicies(actor: HrActor, query: unknown): Promise<HrPolicyAdminView[]>;
/** hr:view; any kind (the notice's detail page reuses it); versions newest first, at most 50. Unknown -> 404 HR_POLICY_NOT_FOUND "Policy not found." */
export async function getHrPolicy(actor: HrActor, policyId: string): Promise<HrPolicyDetailView>;
/** hrPolicyInputSchema; sites checked; (kind, title) taken -> 409 HR_POLICY_EXISTS "A policy with this title already exists." (P2002 too).
 *  Audit hr.policy_created { policyId }. No version: nobody is asked yet (D5). */
export async function createHrPolicy(actor: HrActor, body: unknown): Promise<HrPolicyAdminView>;
/** Same schema; title, description and scope only; never a PRIVACY_NOTICE row (422 HR_POLICY_KIND "Edit the privacy notice from its own card.").
 *  Audit hr.policy_updated { policyId, fields } (names only). */
export async function updateHrPolicy(actor: HrActor, policyId: string, body: unknown): Promise<HrPolicyAdminView>;
/** hrPolicyArchiveSchema; PRIVACY_NOTICE refused as above. Audit hr.policy_archived / hr.policy_restored { policyId }. */
export async function setHrPolicyArchived(actor: HrActor, policyId: string, body: unknown): Promise<HrPolicyAdminView>;
/** The next version of a POLICY (archived -> 409 HR_POLICY_ARCHIVED "Restore this policy before publishing a new version.").
 *  Steps: parse hrPolicyVersionFieldsSchema; gates; checkHrUpload -> assertUploadIsClean(buffer, "HR policy") -> normaliseHrUpload;
 *  early assertHrStorageRoom(prisma, quotaMb, size, null); COMPANY_POLICY type by code, looked up with the shared
 *  HR_COMPANY_POLICY_TYPE_CODE constant, never a literal or the name (missing -> 500 HR_POLICY_TYPE_MISSING
 *  "The policy library isn't set up on this server. Run the tenant migrations."); id = randomUUID(); writeHrDocumentFile;
 *  tx: SELECT policy FOR UPDATE, re-check archived, assertHrStorageRoom(tx, ...), hrDocument.create (userId null, NOT_REQUIRED,
 *  fileName from the title), version.create (number = max + 1), policy.currentVersionId = version, auditTx hr.policy_version_published
 *  { policyId, versionId, number }. On any tx failure removeHrDocumentFile (3a D15). After commit: runInBackground(noticeHrPolicyPublished(policyId)) (Task 5). */
export async function publishHrPolicyVersion(actor: HrActor, policyId: string, upload: HrDocumentUpload): Promise<HrPolicyDetailView>;
/** hr:view; status "pending" | "acknowledged" (required); active in-scope people only (D6); sorted by name, id; cursor = the last
 *  person id served; take 1-50 (default 25); a cursor naming nobody in the list -> 422 HR_CURSOR_INVALID. */
export async function listHrPolicyPeople(actor: HrActor, policyId: string, query: unknown): Promise<HrPolicyPeoplePage>;
/** hr:view: any version of any policy (archived included). Otherwise: the policy is not archived, applies to the actor, and the version is
 *  CURRENT; anything else is 404 HR_POLICY_NOT_FOUND (one answer). A PRIVACY_NOTICE version has no file: 404. readHrDocumentFile with
 *  the version's document row; audit hr.policy_viewed { policyId, versionId } BEFORE returning (3a D13); no module gate. */
export async function downloadHrPolicyVersion(actor: HrActor, policyId: string, versionId: string): Promise<HrDocumentDownload>;
/** hr:config: { sites: [{ id, name }] } from AttendanceSite, names only (D17). */
export async function hrPolicyScopeOptions(actor: HrActor): Promise<HrPolicyScopeOptions>;
```

  `can` on the admin view is `hr:config` AND documents enabled (`publish` and `archive` also need `kind === "POLICY"`; `edit` too).

- [ ] **Step 1: Write the failing tests**
  - `hr-policy-audience.test.ts`:

```ts
it("an unscoped policy applies to everyone; a site-scoped one only to that site; a person with no site is out of a site-scoped policy");
it("the privacy notice applies to everyone regardless of scope columns");
it("ackStatusFor: an ack of v1 with current v2 is PENDING with acknowledgedVersion 1; an ack of v2 is ACKNOWLEDGED");
```

  - `hr-policy-service.test.ts` (world helper; temp store dir via `setHrDocumentsDirForTests`; `getHrmsStatus` mocked; `assertUploadIsClean` mocked):

```ts
it("HR_ADMIN creates a policy (no version: nobody counted as pending), publishes v1 from a PDF, then v2; numbers 1 and 2; currentVersionId follows");
it("the policy file is an HrDocument row with userId null, NOT_REQUIRED, typeId COMPANY_POLICY, fileName from the title, ciphertext on disk");
it("3a paths never serve a policy file: person lists, the queue, /documents/:id/download, verify, reject, delete and purge all answer 404 (D1)");
it("HR (no hr:config) gets 403 on every write; an EMPLOYEE gets 403 on the admin list");
it("documents switched off: writes are 403 HRMS_MODULE_OFF, the HR list and people list still answer (D8)");
it("counts: in-scope active people only; a deactivated pending person leaves the count; a new joiner in scope is pending at once (Review Focus 5)");
it("an archived policy counts nobody as pending, keeps its versions and acknowledgements readable, and refuses a new version");
it("an employee downloads only the current version of a policy that applies to them; an old version, another site's policy and an archived one are 404; HR downloads any version; each download audits hr.policy_viewed first");
it("the publish quota check refuses over the workspace quota and removes the written file (Review Focus 4)");
it("a scope naming an unknown site is 422; audit rows carry ids (and field names) only, never the title");
it("listHrPolicyPeople pages by name with a stable cursor and refuses a cursor naming someone outside the list");
it("a publish locks the policy row FOR UPDATE before any User row"); // world $queryRaw log order
```

  - `hr-policies.integration.test.ts` (real MySQL; patterned on `hr-documents.integration.test.ts`):

```ts
it("two publishes of the same policy at once produce versions 1 and 2, or one 409 HR_REQUEST_BUSY, never a duplicate number");
it("hr:rekey re-wraps a policy file's data key (userId null) and the version still downloads byte-identical"); // replaces a live rotation smoke (Task 10)
it("the default tenant client never returns hrPolicyAcknowledgement.ipAddress");
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/api -- tests/unit/hr-policy-audience.test.ts tests/unit/hr-policy-service.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** to the Interfaces. The header comment of `policy.service.ts` covers D1, D4, D5, D6, D15, and "the only module besides hr-documents/ that names HrDocument's omitted columns (it hands a version's row to the store)".

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm run test -w apps/api -- tests/unit/hr-policy-audience.test.ts tests/unit/hr-policy-service.test.ts tests/unit/hr-document-service.test.ts tests/unit/hr-document-purge.test.ts && npm run test:integration -w apps/api -- tests/integration/hr-policies.integration.test.ts tests/integration/hr-rekey.integration.test.ts && npm run lint -w apps/api`
Expected: PASS; exit 0.

---

### Task 5: Acceptances, the privacy notice and the publish notices

**Concurrency (stale versions, double submits), privacy. Implementer: Opus. Review: Opus.**

**Files:**
- Create: `apps/api/src/services/hr-policy-library/acknowledgement.service.ts`, `privacy-notice.service.ts`, `policy-notices.ts`
- Modify: `apps/api/src/services/hr-policy-library/policy.service.ts` (the after-commit `noticeHrPolicyPublished` call)
- Create: `apps/api/tests/unit/hr-policy-acknowledgement.test.ts`, `apps/api/tests/unit/hr-privacy-notice.test.ts`, `apps/api/tests/unit/hr-policy-notices.test.ts`; modify `apps/api/tests/integration/hr-policies.integration.test.ts`

**Interfaces:**
- Consumes: Task 4 (`policyAppliesTo`, `ackStatusFor`, `loadAudience`, `getHrPolicy`); `visibleHrSubject`; `getHrmsStatus`; `dispatchNotification`.
- Produces (`acknowledgement.service.ts`):

```ts
/** Signed in (any active human). The privacy notice item when it has a version, plus every non-archived POLICY with a version that applies
 *  to the actor. requested = core on (notice) / documents on (policies); with documents off, policies is [] (D8). pendingCount = requested
 *  PENDING items. The notice item carries its body; policy items carry file metadata only. */
export async function listMyHrPolicies(actor: HrActor): Promise<HrMyPoliciesView>;
/** hrPolicyAcceptSchema. The policy must be visible to the actor exactly as listMyHrPolicies would show it, else 404 HR_POLICY_NOT_FOUND.
 *  Its module must be on (HRMS_MODULE_OFF / HRMS_NOT_IN_PLAN). tx: SELECT policy LOCK IN SHARE MODE (D15); versionId !== currentVersionId
 *  -> 409 HR_POLICY_VERSION_STALE "This policy was updated. Read the new version, then accept it."; create the ack { ipAddress: actor.ip ?? null };
 *  auditTx hr.policy_acknowledged { policyId, versionId } with the IP provenance. A P2002 (already accepted) returns the existing item, writes no
 *  second audit row. Returns the actor's HrMyPolicyItem. */
export async function acknowledgeHrPolicy(actor: HrActor, policyId: string, body: unknown): Promise<HrMyPolicyItem>;
/** hr:view + visibleHrSubject (404 HR_PERSON_NOT_FOUND). That person's items as listMyHrPolicies computes them, WITHOUT the notice body. */
export async function listPersonHrPolicies(actor: HrActor, subjectUserId: string): Promise<HrMyPolicyItem[]>;
```

- Produces (`privacy-notice.service.ts`):

```ts
/** hr:view. { notice: HrPolicyDetailView | null; starter: string } (starter = HR_PRIVACY_NOTICE_STARTER, for the editor's first draft). No module gate. */
export async function getHrPrivacyNoticeAdmin(actor: HrActor): Promise<{ notice: HrPolicyDetailView | null; starter: string }>;
/** hr:config (HR_POLICY_FORBIDDEN); assertHrmsModuleEnabled("core"); hrPrivacyNoticeInputSchema. Ensure the singleton row
 *  (create kind PRIVACY_NOTICE, singletonKey 'PRIVACY_NOTICE', title HR_PRIVACY_NOTICE_TITLE; a P2002 re-reads), then tx: SELECT it FOR UPDATE,
 *  version.create (number = max + 1, body), currentVersionId, auditTx hr.privacy_notice_published { policyId, versionId, number } (never the
 *  text). After commit: runInBackground(noticeHrPolicyPublished(policyId)). */
export async function publishHrPrivacyNotice(actor: HrActor, body: unknown): Promise<HrPolicyDetailView>;
```

- Produces (`policy-notices.ts`):

```ts
/** Never throws. Reads the policy; to every active human it applies to (loadAudience + policyAppliesTo), sequentially, an in-app
 *  dispatchNotification, category "hr.policy_published" (in-app only, D16), metadata {}. Fixed copy, no title:
 *  POLICY: title "A company policy needs your acceptance", body "HR published a policy for you to read and accept. Open My HR profile > Policies."
 *  PRIVACY_NOTICE: title "HR's privacy notice has changed", body "Read how your HR data is used and confirm you've seen it. Open My HR profile > Policies."
 *  link "/app/profile/hr?tab=policies". Logs `[hr-policy-notice] <policyId>: sent <n>` or the error code. */
export async function noticeHrPolicyPublished(policyId: string): Promise<void>;
```

- [ ] **Step 1: Write the failing tests**
  - `hr-policy-acknowledgement.test.ts`:

```ts
it("an employee in scope sees the policy PENDING, accepts the current version, and sees ACKNOWLEDGED with the time; the ack row stores the IP; the audit carries ids only");
it("accepting a version that is no longer current is 409 HR_POLICY_VERSION_STALE and writes nothing; after reading v2 they accept v2 and acknowledgedVersion becomes 2 (Review Focus 2)");
it("a second accept of the same version returns the first record and writes no second ack or audit row (Review Focus 2)");
it("a policy for another site, an archived policy and an unknown id are the same 404 HR_POLICY_NOT_FOUND");
it("documents off: policies are not listed for the employee, accepting one is 403 HRMS_MODULE_OFF, the privacy notice is still requested with core on (D8)");
it("pendingCount counts requested PENDING items only, and a new joiner is asked at once (Review Focus 5)");
it("an AI agent identity and a deactivated user can neither list nor accept");
it("listPersonHrPolicies needs hr:view, never returns the notice body, and is 404 for someone the caller may not see");
it("accept takes the policy row LOCK IN SHARE MODE before any User row"); // world $queryRaw log
it("no response anywhere carries ipAddress");
```

  - `hr-privacy-notice.test.ts`:

```ts
it("the first publish creates the singleton and v1; a second publish makes v2 and everyone, the publisher included, is asked again");
it("two first publishes at once leave one singleton row"); // P2002 path
it("needs hr:config and core on; HR gets 403; with core off it is 403 HRMS_MODULE_OFF");
it("a body of 49 characters is refused; the body never appears in an audit row or a log line");
it("updateHrPolicy and setHrPolicyArchived refuse the notice row with HR_POLICY_KIND");
it("getHrPrivacyNoticeAdmin returns the starter when nothing was published, and never publishes it");
```

  - `hr-policy-notices.test.ts`:

```ts
it("sends one in-app notice per active in-scope person, fixed copy, no policy title, category hr.policy_published, no email");
it("a dispatch failure for one person is logged by policy id and code and the rest still get theirs");
```

  - Integration: `it("an accept racing a publish on real MySQL either records v1 (and v2 then shows pending) or answers 409 stale; a double accept leaves one row")`.

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/api -- tests/unit/hr-policy-acknowledgement.test.ts tests/unit/hr-privacy-notice.test.ts tests/unit/hr-policy-notices.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** to the Interfaces.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm run test -w apps/api -- tests/unit/hr-policy-acknowledgement.test.ts tests/unit/hr-privacy-notice.test.ts tests/unit/hr-policy-notices.test.ts tests/unit/hr-policy-service.test.ts && npm run test:integration -w apps/api -- tests/integration/hr-policies.integration.test.ts && npm run lint -w apps/api && npm run lint:promises`
Expected: PASS; exit 0.

---

### Task 6: `/api/hr` routes, site-scope cleanup and the AI boundary

**Auth, IDOR, headers. Implementer: Opus. Review: Opus.**

**Files:**
- Create: `apps/api/src/controllers/hr-policies.controller.ts`
- Modify: `apps/api/src/controllers/hr-documents.controller.ts` (two GET routes on `hrDocumentsRouter`, declared before the `/:documentId` routes)
- Modify: `apps/api/src/controllers/hrms.controller.ts` (mounts, and the header route list)
- Modify: `apps/api/src/services/policy-scope-sites.service.ts`. `removeSiteFromScopes` strips the site from `HrCompanyPolicy.scopeSiteIds` too; the `Db` pick gains `hrCompanyPolicy`.
- Modify: `apps/api/tests/unit/hr-documents-ai-boundary.test.ts` (D18)
- Create: `apps/api/tests/unit/hr-policies-routes.test.ts`; modify `apps/api/tests/unit/hr-documents-routes.test.ts`, `apps/api/tests/unit/hrms-routes.test.ts`, and the existing `removeSiteFromScopes` test

**Interfaces:**
- Produces: `hrPoliciesRouter` (at `/policies`), `hrPrivacyNoticeRouter` (at `/privacy-notice`), `hrMyPoliciesRouter` (at `/profile/me/policies`, before `/profile`), `hrPersonPoliciesRouter` (at `/people/:userId/policies`, `mergeParams`, before `/people`).
- Routes. Every response is `no-store`. A non-UUID `:policyId` / `:versionId` is the same 404 as not found. Errors go through `hrRouteErrors("hr-policies")`. The 3a limiters are mounted after the permission gate, and multipart uses `preserveTenantContext(hrDocumentUpload.single("file"))` plus `hrDocumentUploadAdmission` as on the 3a upload routes.

| Method and path | Gate | Service |
|---|---|---|
| `GET /documents/storage` | `HR_VIEW` | `getHrDocumentStorage` |
| `GET /documents/expiring?within=` | `HR_VIEW` | `listExpiringHrDocuments` |
| `GET /policies?includeArchived=` | `HR_VIEW` | `listHrPolicies` |
| `POST /policies` | `HR_CONFIG` | `createHrPolicy` |
| `GET /policies/scope-options` | `HR_CONFIG` | `hrPolicyScopeOptions` (declared before `/:policyId`) |
| `GET /policies/:policyId` | `HR_VIEW` | `getHrPolicy` |
| `PATCH /policies/:policyId` | `HR_CONFIG` | `updateHrPolicy` |
| `POST /policies/:policyId/archive` | `HR_CONFIG` | `setHrPolicyArchived` |
| `POST /policies/:policyId/versions` | `HR_CONFIG`, upload limiter, multipart | `publishHrPolicyVersion` |
| `GET /policies/:policyId/people?status=&cursor=&take=` | `HR_VIEW` | `listHrPolicyPeople` |
| `GET /policies/:policyId/versions/:versionId/download` | signed in, download limiter | `downloadHrPolicyVersion` (3a D13 headers exactly) |
| `POST /policies/:policyId/acknowledge` | signed in | `acknowledgeHrPolicy` |
| `GET /privacy-notice` | `HR_VIEW` | `getHrPrivacyNoticeAdmin` |
| `POST /privacy-notice/versions` | `HR_CONFIG` | `publishHrPrivacyNotice` |
| `GET /profile/me/policies` | signed in | `listMyHrPolicies` |
| `GET /people/:userId/policies` | `HR_VIEW` | `listPersonHrPolicies` |

- Boundary (D18): add `MENTIONS_HR_POLICY_LIBRARY = /hr-policy-library|HrCompanyPolic|hrCompanyPolic|HrPolicyAcknowledg|hrPolicyAcknowledg/` and the delegate pattern `/\.(hrCompanyPolicy(?:Version)?|hrPolicyAcknowledgement)\s*\.\s*[a-zA-Z]+\s*\(/` to both layers (by name and by import graph). Add a case that `hr-policy-ai-draft*.ts` reaches nothing under `services/hr-policy-library/`.

- [ ] **Step 1: Write the failing tests** `hr-policies-routes.test.ts` (router + mutable `requireAuth` mock; services mocked):

```ts
it("an EMPLOYEE reaches /profile/me/policies, acknowledge and download, and gets 403 on every /policies admin route, /privacy-notice and /people/:id/policies");
it("an ADMIN (no hr:*) reaches only the signed-in routes (S8)");
it("HR reaches the reads and gets 403 on create, patch, archive, versions, scope-options and the privacy notice publish; HR_ADMIN reaches them");
it("a non-UUID :policyId or :versionId is the 404 not-found code");
it("download sends the exact 3a D13 header set and the service's bytes");
it("a version upload over 10 MB is 413 before the service; no file is 422 HR_DOCUMENT_NO_FILE; an unknown multipart field is 422");
it("acknowledge passes req.user.id and req.ip, never a body userId; an extra body key is 422 with HR_UNKNOWN_KEY_MESSAGE");
it("maps HR_POLICY_VERSION_STALE, HR_STORAGE_FULL, HR_STORAGE_NONE, HR_POLICY_ARCHIVED and HRMS_MODULE_OFF with their status and code");
it("every response, refusals included, is Cache-Control: no-store");
```

  Also:
  - `hr-documents-routes.test.ts`: `it("GET /documents/storage and /documents/expiring need hr:view and are not swallowed by /:documentId")`;
  - `hrms-routes.test.ts`: `it("mounts the four policy routers and /profile/me and /people/:userId/profile still answer")`;
  - the site-scope test: `it("deleting a site removes it from HrCompanyPolicy.scopeSiteIds and leaves an emptied list as NULL")`;
  - the boundary test: the two new cases (D18).

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/api -- tests/unit/hr-policies-routes.test.ts tests/unit/hr-documents-routes.test.ts tests/unit/hrms-routes.test.ts tests/unit/hr-documents-ai-boundary.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** to the Interfaces. The profile, approvals and documents routes keep their behaviour: their route tests stay green unchanged, apart from the added cases.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm run test -w apps/api -- tests/unit/hr-policies-routes.test.ts tests/unit/hr-documents-routes.test.ts tests/unit/hrms-routes.test.ts tests/unit/hr-documents-ai-boundary.test.ts tests/unit/hr-profile-routes.test.ts tests/unit/hr-approvals-routes.test.ts && npm run test -w apps/api -- scope && npm run lint -w apps/api && npm run lint:promises`
Expected: PASS; exit 0.

---

### Task 7: My HR profile > Policies, the accept dialog, the banner and the expiry badges (web)

**UI. Implementer: Sonnet. Review: Sonnet.**

**Files:**
- Modify: `apps/web/src/services/hr-api.ts` (append)
- Create: `apps/web/src/lib/hr-policies.ts` (pure)
- Modify: `apps/web/src/lib/hr-profile.ts` (`HR_PROFILE_TABS` gains `{ id: "policies", label: "Policies" }`; the id union widens)
- Modify: `apps/web/src/lib/hr-documents.ts` (server messages for the new codes)
- Create: `apps/web/src/components/people/HrPoliciesTab.tsx`, `HrPolicyAcceptDialog.tsx`, `HrPolicyBanner.tsx`
- Modify: `apps/web/src/components/people/HrProfileTabs.tsx`:
  - render the Policies tab when `useHrmsStatus()?.entitled.core`;
  - the initial tab from `?tab=` when it names a visible tab.
- Modify: `apps/web/src/components/people/HrDocumentsTab.tsx`:
  - expiry badges and "Replaced by a newer copy";
  - `uploadableTypes` drops `POLICY_ACK` types (the seeded `COMPANY_POLICY` would otherwise be offered to HR and refused with a 422).
- Modify: `apps/web/src/layouts/AppLayout.tsx` (`<HrPolicyBanner />` under `PasswordChangeBanner`)
- Create: `apps/web/tests/unit/hr-policies-self.test.ts`; modify `apps/web/tests/unit/hr-documents.test.ts`

**Interfaces:**
- Consumes: Task 1 shared types and helpers; Task 6 routes; `saveBlob`; `useHrmsStatus`.
- Produces:

```ts
// services/hr-api.ts
export const hrMyPoliciesKey = ["hr", "policies", "me"] as const;
export const hrPersonPoliciesKey = (userId: string) => ["hr", "policies", "person", userId] as const;
export const hrPoliciesKey = (includeArchived: boolean) => ["hr", "policies", "list", includeArchived] as const;
export const hrPolicyKey = (policyId: string) => ["hr", "policies", "detail", policyId] as const;
export const hrPolicyPeopleKey = (policyId: string, status: "pending" | "acknowledged") => ["hr", "policies", "people", policyId, status] as const;
export const hrPrivacyNoticeKey = ["hr", "privacy-notice"] as const;
export const hrDocumentStorageKey = ["hr", "document-storage"] as const;
export const hrExpiringDocumentsKey = (within: 30 | 60 | 90) => ["hr", "documents-expiring", within] as const;
export const hrPoliciesApi = {
  mine: () => Promise<HrMyPoliciesView>, person: (userId: string) => Promise<HrMyPolicyItem[]>,
  accept: (policyId: string, versionId: string) => Promise<HrMyPolicyItem>,
  /** Plain async straight to saveBlob; never in a query or mutation cache (3a D17). */
  download: (policyId: string, version: Pick<HrPolicyVersionView, "id" | "file">) => Promise<void>,
  list: (includeArchived?: boolean) => Promise<HrPolicyAdminView[]>, get: (policyId: string) => Promise<HrPolicyDetailView>,
  create: (body: HrPolicyInput) => Promise<HrPolicyAdminView>, update: (policyId: string, body: HrPolicyInput) => Promise<HrPolicyAdminView>,
  setArchived: (policyId: string, archived: boolean) => Promise<HrPolicyAdminView>,
  publishVersion: (policyId: string, file: File, changeNote: string) => Promise<HrPolicyDetailView>,   // FormData
  people: (policyId: string, status: "pending" | "acknowledged", cursor?: string) => Promise<HrPolicyPeoplePage>,
  scopeOptions: () => Promise<HrPolicyScopeOptions>,
  privacyNotice: () => Promise<{ notice: HrPolicyDetailView | null; starter: string }>,
  publishPrivacyNotice: (body: string, changeNote: string | null) => Promise<HrPolicyDetailView>
};
// documents additions on hrDocumentsApi: storage: () => Promise<HrDocumentStorageView>; expiring: (within: 30 | 60 | 90) => Promise<HrExpiringDocumentsView>
// lib/hr-policies.ts (pure)
export function policyStatusLabel(item: Pick<HrMyPolicyItem, "status" | "acknowledgedAt" | "acknowledgedVersion" | "version">): string;
  // "Accepted on 14 Dec 2026" | "Needs your acceptance" | "Accepted version 1. Version 2 needs your acceptance."
export function policyBannerText(pendingCount: number): string | null;   // 0 -> null; 1 -> "You have 1 HR policy to read and accept."; n -> "... n HR policies ..."
export function expiryBadge(expiresOn: string | null, today: string, superseded: boolean): { label: string; tone: "neutral" | "warning" | "danger" } | null;
  // superseded -> "Replaced by a newer copy" neutral; expired -> "Expired" danger; soon -> "Expires in N days" / "Expires today" warning; ok/none -> null
```

- UI rules:
  - `HrPoliciesTab` (props `{ userId: "me" | string; mode: "self" | "hr" }`):
    - mode self: a "Privacy notice" card first (title `HR_PRIVACY_NOTICE_TITLE`, status, "Read" / "Read and accept"), then the policies as cards below md and a table from md (title, description, version, status, action);
    - mode hr: the same rows, read-only, from `hrPoliciesApi.person`;
    - the empty state: "No policies to show yet.".
  - `HrPolicyAcceptDialog`:
    - for the notice, the body as text in a scrollable region (`whitespace-pre-wrap`, never `dangerouslySetInnerHTML`);
    - for a policy, "Open the policy" (plain async download with a spinner);
    - both: the checkbox "I have read and accept this" (for a policy, enabled only after "Open the policy" succeeded once in this dialog), then "Accept";
    - on 409 `HR_POLICY_VERSION_STALE`: refetch `hrMyPoliciesKey`, keep the dialog open on the NEW version with the message "This policy was updated. Read the new version, then accept it." (Review Focus 2);
    - the Accept button is disabled while sending (no double submit);
    - on success, invalidate `["hr", "policies"]`;
    - an already-accepted current version shows "Accepted on <date>" and no checkbox.
  - `HrPolicyBanner`:
    - queries `hrMyPoliciesKey` only when `useHrmsStatus()?.enabled.core`, with `staleTime` 5 minutes;
    - renders `policyBannerText(pendingCount)` with the button "Open" → `/app/profile/hr?tab=policies`;
    - hidden at 0 and on error;
    - styled like `PasswordChangeBanner`, wrapping at 360px.
  - Documents tab:
    - `expiryBadge` with today as the browser's local day;
    - superseded = `supersededHrDocumentIds` over the listed rows that are not deleted and not REJECTED.
  - Every new error shows the server message.

- [ ] **Step 1: Write the failing tests** `hr-policies-self.test.ts`:

```ts
it("policyStatusLabel and policyBannerText cover accepted, pending, accepted-older-version, and 0/1/n");
it("expiryBadge: superseded wins over expired; today+3 is 'Expires in 3 days'; today is 'Expires today'; yesterday 'Expired' (Review Focus 1)");
it("the accept checkbox stays disabled until the policy was opened; the notice body renders as text (a <script> body shows literally)");
it("a 409 HR_POLICY_VERSION_STALE refetches and shows the new version with the message (Review Focus 2)");
it("Accept is disabled while sending; a double click sends once");
it("the banner shows for pendingCount > 0 with core enabled, hides at 0, on error and with core off");
it("HR_PROFILE_TABS includes policies; ?tab=policies opens it; ?tab=unknown falls back to personal");
it("download is never wrapped in useQuery or useMutation"); // source-read, as 3a
```

  In `hr-documents.test.ts`: `it("HR's upload type list never offers a POLICY_ACK type")`.

- [ ] **Step 2: Run to verify they fail**

Run: `npm run build -w packages/shared && npm run test -w apps/web -- tests/unit/hr-policies-self.test.ts tests/unit/hr-documents.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement.** Follow `HrDocumentsTab.tsx` for the cards and table, and `PasswordChangeBanner.tsx` for the banner.

- [ ] **Step 4: Run the tests to verify they pass, then type-check and lint promises**

Run: `npm run test -w apps/web -- tests/unit/hr-policies-self.test.ts tests/unit/hr-documents.test.ts tests/unit/hr-profile.test.ts && npm run lint -w apps/web && npm run lint:promises`
Expected: PASS; exit 0.

---

### Task 8: People > HR documents: the Expiring view, the storage meter and the retention note (web)

**UI. Implementer: Sonnet. Review: Sonnet.**

**Files:**
- Create: `apps/web/src/components/people/HrDocumentExpiring.tsx`, `HrDocumentStorageMeter.tsx`
- Modify: `apps/web/src/pages/People.tsx`. `PeopleDocumentsPage` gets two tabs, "Waiting to be checked" (the 3a `HrDocumentQueue`) and "Expiring", selected by `?view=expiring`. The meter sits above them. The description becomes "Documents waiting for HR to check them, and documents that expire soon."
- Modify: `apps/web/src/components/people/HrDocumentTypes.tsx` (under the table: "Retention periods are defaults. Confirm them with your counsel." (D14))
- Create: `apps/web/tests/unit/hr-document-expiring.test.ts`

**Interfaces:**
- Consumes: Task 7 keys and `hrDocumentsApi.storage` / `.expiring`; `expiryBadge`; 3a `documentStatusTone`, `formatDocumentSize`.
- UI rules:
  - `HrDocumentStorageMeter`:
    - "<used> of <quota> used" (`formatDocumentSize`), a bar capped visually at 100% while the text shows the true figure;
    - warning tone at 90% or more, and danger at 100% or more with "Uploads are paused until space is freed. A deleted document frees space only once it is deleted for good.";
    - quota 0: "This plan includes no HR document storage.";
    - no horizontal scroll at 360px with a value over 100% (Review Focus 4).
  - `HrDocumentExpiring`:
    - a "Within" select of 30 / 60 / 90 days;
    - rows: the person (linking to `/app/people/<id>`), type, "Expires <date>" plus the `expiryBadge`, status, Download by `can.download`;
    - locked rows say "Restricted";
    - `truncated` shows "Showing the first 500. Narrow the window to see the rest.";
    - the empty state: "No documents expire in this window.";
    - cards below md, a table from md.

- [ ] **Step 1: Write the failing tests** `hr-document-expiring.test.ts`:

```ts
it("?view=expiring opens the Expiring tab; the default is Waiting to be checked");
it("the meter shows the true percentage text over 100% with the paused message, and the no-storage text at quota 0 (Review Focus 4)");
it("the Expiring list renders person links, badges and locked rows without Download, and the truncated note");
it("the Document types page shows the counsel note under the table");
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/web -- tests/unit/hr-document-expiring.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run the tests to verify they pass, then type-check**

Run: `npm run test -w apps/web -- tests/unit/hr-document-expiring.test.ts tests/unit/hr-document-pages.test.ts && npm run lint -w apps/web && npm run lint:promises`
Expected: PASS; exit 0.

---

### Task 9: People > Policy library, the privacy notice editor, the policy page and the nav (web)

**UI. Implementer: Sonnet. Review: Sonnet.**

**Files:**
- Create: `apps/web/src/pages/PeoplePolicies.tsx` (`PeoplePoliciesPage`, `PeoplePolicyPage`), `apps/web/src/components/people/HrPolicyLibrary.tsx`, `HrPolicyDialog.tsx`, `HrPolicyVersionDialog.tsx`, `HrPrivacyNoticeDialog.tsx`, `HrPolicyPeople.tsx`
- Modify: `apps/web/src/components/attendance/ScopePicker.tsx` (optional `sites?: { id: string; name: string }[]`; when given, its own sites query is not run, D17)
- Modify: `apps/web/src/App.tsx`. The routes `people/policies` and `people/policies/:policyId` sit behind `RequirePermission HR_VIEW`, with no `RequireHrms` (reads stay available, D8), and are declared before `people/:userId`.
- Modify: `apps/web/src/components/Sidebar.tsx` (entry "Policy library", `/app/people/policies`, `HR_VIEW`, icon `ScrollText`, `section: "People"`, `hrms: "enabled"`)
- Create: `apps/web/tests/unit/hr-policy-library.test.ts`; modify `apps/web/tests/unit/people-nav.test.ts`

**Interfaces:**
- Consumes: Task 7 `hrPoliciesApi`, keys and `policyStatusLabel`; `ScopePicker`; `scopeSummary`.
- UI rules:
  - The "Policy library" page (`PageHeader` "Policy library", description "Company policies and the HR privacy notice. People read them and accept each new version."):
    1. A privacy notice card: current version and date, "<acknowledged> of <inScope> accepted", "See who" (→ `/app/people/policies/<id>`), and for `hr:config` "Edit and publish". Before the first publish: "No privacy notice published yet." with "Write the privacy notice".
    2. The policies list, shown when documents is entitled: title, scope summary, version, accepted / pending counts, an "Archived" badge. Actions by `can.*`: Edit, Upload new version, Archive / Restore. A "Show archived" toggle and "New policy".
    3. When the module is off, the read-only banner, and write controls hidden.
  - `HrPolicyDialog`: title, description, then `ScopePicker` with `sites` from `hrPoliciesApi.scopeOptions` and `what="policy"`. Create says "Nobody is asked to accept it until you upload its first version."
  - `HrPolicyVersionDialog`:
    - a file input `accept={HR_DOCUMENT_ACCEPT}`, checked with `uploadFileProblem`;
    - an optional change note (help "Don't type personal details here.");
    - the confirmation line "Everyone it applies to will be asked to accept this new version.";
    - 409 `HR_STORAGE_FULL` / `HR_STORAGE_NONE` show the server message.
  - `HrPrivacyNoticeDialog`:
    - a textarea pre-filled with the current body, else `starter`, with a live character count of 50-20 000;
    - a "Preview" toggle rendering the text exactly as employees see it (text, `whitespace-pre-wrap`);
    - an optional change note;
    - the confirm line "Everyone in the workspace, you included, will be asked to read and accept it again.";
    - a note "You are responsible for this wording. Check it with your counsel." (spec 7).
  - The policy page (`/app/people/policies/:policyId`):
    - the versions list, newest first: number, date, publisher, change note, Download (plain async);
    - the privacy notice versions show "View text" instead;
    - tabs "Still to accept" / "Accepted" (`HrPolicyPeople`, "Load more" by cursor): person link, status label, accepted date;
    - the empty states "Everyone has accepted." / "Nobody has accepted yet.".
  - Mobile first: 44px targets, no horizontal scroll at 360px, both themes.

- [ ] **Step 1: Write the failing tests**
  - `hr-policy-library.test.ts`:

```ts
it("App.tsx serves people/policies and people/policies/:policyId behind HR_VIEW, not behind RequireHrms, before people/:userId");
it("the privacy notice card offers 'Write the privacy notice' to hr:config before the first publish, pre-filled with the starter");
it("the notice preview renders text, not HTML; the publish button stays disabled under 50 characters");
it("HR without hr:config sees counts and 'See who' but no Edit, Upload new version or Archive");
it("the policy dialog passes the server's sites to ScopePicker and ScopePicker then runs no sites query of its own");
it("the version dialog shows the server message for HR_STORAGE_FULL");
it("the people tabs page with Load more and link each person");
it("documents off: the banner shows and policy write controls are hidden; the privacy notice card still works with core on");
```

  - `people-nav.test.ts`: `it("Policy library shows for hr:view when core is enabled")`.

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/web -- tests/unit/hr-policy-library.test.ts tests/unit/people-nav.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run the tests to verify they pass, then type-check and lint promises**

Run: `npm run test -w apps/web -- tests/unit/hr-policy-library.test.ts tests/unit/people-nav.test.ts tests/unit/hr-policies-self.test.ts && npm run lint -w apps/web && npm run lint:promises`
Expected: PASS; exit 0.

---

### Task 10: Gates, migration, live check, final review and the phase commit

**Verification. Implementer: Sonnet. Then the final whole-branch review: Opus.**

- [ ] **Step 1: The suites, one after another.** Run `npm run build -w packages/shared && npm run test -w apps/api`, then `npm run test:integration -w apps/api`, then `npm run test -w apps/web`.
Expected: all pass. A 10-second SMTP timeout in the agent-identity test is a known flake: check it against a `git stash -u` baseline before blaming this phase.

- [ ] **Step 2: Lint gates.** Run `npm run lint -w apps/api && npm run lint -w apps/web && npm run lint:promises && npm run lint:ratchet`.
Expected: exit 0, and the ratchet still at or below **672** (zero headroom: any new warning is this phase's to fix). Never edit `lint-baseline.json`.

- [ ] **Step 3: Migrate the dev tenants.** Run `npm run migrate:tenants -w apps/api` twice (the second run must be a no-op), then `npm run db:generate`.
Expected: every tenant reports `20261214150000_hrms_policies_expiry` applied, with exactly one `COMPANY_POLICY` type. After the second run there are no duplicates and `HrDocument.expiryRemindedDays` exists once.

- [ ] **Step 4: Live check on an isolated stack** (the `run-timesphere` skill; one batched browser session). Never touch 4000, 5173 or 5174.
  - API on `API_PORT=4100`, with:
    - `SMTP_HOST=127.0.0.1 SMTP_PORT=2525` pointed at a local sink you start;
    - `STORAGE_HR_DIR` set to a throwaway absolute directory.
  - Web on **5175**, proxied to 4100.
  - Use the dev `HR_DATA_KEYS` already in `apps/api/.env`, and never print it.
  - In Git Bash, prefix any command with an `/app/...` argument with `MSYS_NO_PATHCONV=1`.
  - Seed with a TEMPORARY script `apps/api/scripts/_live-seed-hr3b.tmp.ts` (`seed` | `cleanup`). It creates:
    - two masked test employees on different sites;
    - an HR user and an HR_ADMIN;
    - documents with `expiresOn` at today+20 (a passport), today+5, and today+20 (a medical type with expiry, created for the test);
    - a renewed passport for one employee;
    - for check 3 only: the `hr:documents:sensitive` grant removed from the HR role and restored by `cleanup`, as in the 3a live check.

    The script is deleted after cleanup.
  - Check:
    1. Run `runHrDocumentExpiryReminders()` once manually for the dev org.
       - The sink holds one "Some of your HR documents expire soon" mail per employee, with no type, date or count.
       - The old passport is not reminded (Review Focus 1).
       - A second run sends nothing.
    2. People > HR documents > Expiring as HR_ADMIN: the rows, the badges and the 30/60/90 switch work. The storage meter shows usage.
    3. HR without the documents key gets no mail for the medical-only person, and the medical row is absent from their Expiring view (Review Focus 3).
    4. HR_ADMIN: People > Policy library.
       - Write and publish the privacy notice from the starter, then create a site-scoped policy and upload v1 (a generated PDF).
       - The employee on that site sees the banner and accepts both from My HR profile > Policies. The other site's employee sees only the notice.
       - HR sees the counts and the "Still to accept" list.
    5. Upload v2 while the employee has v1's dialog open, then click Accept: the stale message appears and the new version loads. Accepting v2 works, and a double click makes one row (check the table) (Review Focus 2).
    6. Lower the workspace quota with a platform override below the usage (or set a test tenant override). The employee's upload and HR_ADMIN's policy upload answer with the full-storage message, and downloads still work (Review Focus 4). Restore the override.
    7. Switch documents off in HR settings: the policies leave the employee's list and the banner, the notice stays, and the HR library is read-only. Switch it back on.
    8. 360px and both themes on the Policies tab, the accept dialog, the banner, the Expiring view, the meter and the Policy library pages.
  - Then run `cleanup`, delete the script and the throwaway HR directory, and stop only the processes you started (by pid).

- [ ] **Step 5: No live rotation smoke.** 3b adds no cipher column: policy files reuse `HrDocument.dataKeyEnc`, already in `HR_CIPHER_COLUMNS`. Task 4's integration test re-wraps a policy-file row with `userId` null and downloads it byte-identical, which is the one new case. A live `hr:rekey` would repeat 3a's smoke.

- [ ] **Step 6: Final whole-branch review (Opus).** Scope:
  - the migration's guards and the omit list (Task 1);
  - the quota and cap, and their accepted residual (D12, D13);
  - the expiry claim, the health hiding in counts and mails, and the worker's tick (D9-D11);
  - the policy file as an owner-less `HrDocument` and every 3a path's 404 for it (D1);
  - the audience rules (D6);
  - the stale and double accept and the lock order (D7, D15);
  - the privacy notice's text-only rendering (D3);
  - the route gates and the download headers (Task 6);
  - the AI boundary (D18);
  - the retention decision (D14);
  - the five Review Focus lines.

  Fix the findings; re-review only a blocking one.

- [ ] **Step 7: Graph, status and the phase commit.** Confirm with `git status` that only this phase's files changed, plus the pre-existing `package-lock.json`, which stays out. Then:

```bash
git add <every phase-3b file listed in the File map and tests; never package-lock.json, never apps/api/.env>
git commit -m "feat(hrms): phase 3b - document expiry, policy library and acknowledgements, privacy notice, storage quota"
```

  The post-commit hook runs `python -m graphify update .`. Never push, merge or tag. Update `.superpowers/tracker/HR_POLICIES_RESUME.md` with the commit and "next: phase 4a (checklist engine, re-dating, digest, My tasks)". Append an "Outcome" section to this plan (the gates' counts, the live check result, review fixes, accepted residuals), as 3a did.

---

## Self-review notes

- **Spec coverage:**
  - 3.5 "A daily worker sends expiry reminders (30 days and 7 days before), to the employee and the HR queue": D9, D10, Task 3.
  - 3.11 "Documents (pending verification and expiring)": D11, Tasks 3 and 8.
  - 3.5 policy library:
    - HR_ADMIN uploads a `POLICY_ACK`-type policy owned by the company: D1, D4, Task 4;
    - targets everyone or the scope axes (employment type, site): D6;
    - "I have read and accept", recording user, version, timestamp and IP: D7, Task 5;
    - HR sees who is pending: Tasks 4 and 9.
  - 3.11 the My Profile "Policies" tab: Task 7.
  - 3.5 / 3.10 the quota `hrDocumentStorageMb`, "uploads are refused above it": D12, Task 2. The per-person cap is a stated addition (D13).
  - Section 7, 3b line:
    - (1) the privacy notice: HR_ADMIN edits the text, versioned, every employee accepts, re-requested on a version change, built on the policy acceptances: D3, Task 5, Task 9;
    - (2) the retention rule per type, default 8, "confirm with counsel" in the UI: already in 3a's editor, plus D14's table note, audit trail and shared rule.
  - Section 7 "Every phase": no PII in logs, mails or audits (Global Constraints); the new personal field (`ipAddress`) is omitted (Task 1); the AI boundary is extended (D18).
  - C10 BCC: both new categories are `hr.*`. S4: every new audit action is `hr.*`.
  - Deliberately NOT here: the retention clock, the anonymiser and the purge of records past retention (phase 6, spec 7); "Download my data" (phase 6); the PII access report and PRIVACY_AND_COMPLIANCE.md (phase 8); help articles and ship surfaces (phase 8, D19).
- **Spec ambiguities resolved:**
  - where a company-owned policy file lives (D1);
  - text versus file for the notice (D3);
  - whether publishing needs a checker (D4: no, per the research table);
  - whether a new version asks again (D5: always);
  - a snapshot versus a live audience (D6: live);
  - which module gates the library versus the notice (D8);
  - what "the HR queue" means for reminders (D10: active `hr:manage` holders, health-filtered);
  - whether deleted documents count toward the quota (D12: yes, until purged);
  - per-person quota (D13: a fixed self-upload cap);
  - what 3b does about retention dates (D14: nothing per person, because the authoritative exit date arrives in phase 6 and `lastWorkingDate` is unsafe per C11).
- **Type consistency:**
  - `HrMyPolicyItem`, `HrPolicyAdminView`, `HrPolicyDetailView`, `HrPolicyPeoplePage`, `HrPolicyScopeOptions`, `HrDocumentStorageView` and `HrExpiringDocumentsView` (Task 1) are used unchanged in Tasks 4-9.
  - `assertHrStorageRoom(db, quotaMb, addBytes, selfUploaderId)` (Task 2) is called by Task 2's upload and Task 4's publish.
  - `buildHrDocumentViews` (Task 3's rename of 3a's `buildViews`) is used only by `document-expiry.ts`.
  - `policyAppliesTo`, `ackStatusFor` and `loadAudience` (Task 4) are used by Task 5.
  - `noticeHrPolicyPublished` (Task 5) is called by Task 4's publish and Task 5's notice publish.
  - `hrPoliciesApi` and the keys (Task 7) are consumed by Tasks 8 and 9.
- **Proportion:** signatures, codes, fixed copy and test names only. Bodies are left to the implementers. Exact copy is fixed only where users, tests or mail read it verbatim.

---

## Outcome (2026-12-15)

All ten tasks were built, each followed by one review whose fixes were applied (Opus for Tasks 1-6, Sonnet for Tasks 7-9). The final whole-phase review (Opus) found no blockers. Its three should-fix items and seven nits were applied before the commit.

**Gates (after the final fixes):**
- API unit tests: 505 files, 7320 passed and 2 skipped.
- Integration: 8 files, 62 passed.
- Web: 160 files, 1361 passed.
- Both type checks, lint and `lint:promises` are clean. The ratchet stays at 672 warnings, 0 errors.

**Migration:** `20261214150000_hrms_policies_expiry` was applied to the `acme` and `default` dev tenants. The second run was a no-op. Each tenant has one `COMPANY_POLICY` type, and `HrDocument.expiryRemindedDays` exists once.

**Live check:** all 8 checks passed on the isolated stack (API 4100, web 5175, SMTP sink 2525, throwaway `STORAGE_HR_DIR`).
- The expiry reminders carry no type, date or count. A renewed passport is not reminded, and a second run sends nothing.
- Medical documents are hidden from HR without the sensitive key.
- Policies, the privacy notice and scope by site behave as designed.
- A stale accept answers 409 and loads the new version; a double click leaves one row.
- When the quota is full, uploads are refused while downloads keep working.
- With documents switched off, the library is read-only.
- 360px works in both themes.

Cleanup was verified against the pre-seed row counts. The grant, the override and the HR settings were restored. Every process was stopped and the ports are free.

**Final-review fixes:**
- **Deleting a site (D15):** `deleteSiteAndScopes` locks the policy rows before the site delete. Before, the `User.siteId` cascade took User rows first, which could deadlock against an accept.
- **Restoring a policy:** a restore is refused with 409 `HR_POLICY_SCOPE_REQUIRED` while the stored site list is `[]`. A deliberate "everyone" edit writes NULL instead. The web gained a Restore action (hr:config), and the archive wording now says HR can restore.
- **Ask AI:** `my_notifications` excludes `hr.*` notification categories (D18).
- **Smaller fixes:**
  - hr:config may download any policy version.
  - More hidden characters are refused. The zero-width non-joiner and joiner (U+200C, U+200D) stay allowed for Indic scripts and emoji.
  - The audit metadata uses `fields` throughout.
  - The Expiring view serves upcoming documents first, then expired ones.
  - The meter shows sizes with units.
  - Expiry dates are formatted in UTC.

**Other decisions made during the build:**
- "Today" for expiry is the server zone's day. The views carry the server-computed `expiryState` and `expiryDaysLeft`, so the web never reads the browser clock.
- When a site delete empties a policy's site list, the policy is archived (audited with `reason: "site_removed"`) instead of widening to everyone.
- The library and the privacy notice are readable with hr:view OR hr:config. The people lists (names) need hr:view.
- Policy acknowledgement shares the 3a download rate limiter.
- The `emailLeaveRequested` toggle also gates the HR request and expiry reminder emails, and its description now says so.

**Accepted residuals (to record in the phase 8 privacy doc where relevant):**
- **Quota (D12):** concurrent uploads for different people can overshoot the quota by their combined size.
- **Storage meter:** the total includes MEDICAL bytes. It is one workspace-wide number.
- **Reminders:** a reminder is claimed before it is sent, so a failed notice is lost, not retried. The sweep reads at most 5000 candidates per org per day.
- **Expiring view:** it is capped at 500 rows, flagged `truncated`, and not paged.
- **Privacy notice:** a failed first publish leaves a notice row with no version, which every read ignores.
- **Accepting a policy:** the server does not check that the person opened the file first.
- **HR digest recipients:** they must hold one role that grants both hr:view and hr:manage.
- **Downloads:** hr:view or hr:config can download any version, archived versions included.
- **The acceptance IP:** it sits in the audit row's IP column, which the audit log page shows to hr:view holders. Ask AI never reads it.

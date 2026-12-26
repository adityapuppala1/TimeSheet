# HRMS programme, phase 5: Joining and assets

Date: 2026-12-25. Branch `V31-ats-hrms`. Design: `../specs/2026-12-25-ats-hrms-design.md` (sections 3.2, 5, 6, 7.4, 7.7, 7.12, 8 to 11). Mockup (approved): `.superpowers/tracker/ats-hrms-mocks/src/screens2.js`
(`S.portal`, `S.assets`). Contracts: `packages/shared/src/hrms-joining.ts`, `packages/shared/src/hrms-assets.ts`. They are fixed; change them only for a real defect, and say so. Builds on phase 4
(`2026-12-25-hrms-interviews-offers.md`): "P4 D.." names its decisions. "Joiner" is an `HrPreJoiner`.

**Already added (2026-12-25):** `assetsEnabled` and `hrmsAssetsEnabled` by `20261227200000_hrms_modules_wiring` (tenant) and `20261227200000_hrms_modules_wiring_entitlements` (control). Do not add them again: this phase needs no control migration, and deletes the "assets" line of `HRMS_MODULES_NOT_READY` when assets work.

## Decisions: general
- D1. **Modules.** Joining is part of the existing `onboarding` module, with its own portal switch in the settings (off at first). Assets is a new module `assets` (D22). Reads stay open when a module is off;
  writes answer 403 `HRMS_MODULE_OFF`. Possible while off: end a link, answer a question, send back or reject, delete a draft letter, and the asset actions of D22.
- D2. **Tables** (no FKs, plain ids, status as text): `HrJoinerLink`, `HrJoinerPortal` (rules copy, opened, cannot join), `HrJoinerDetails` (one sealed JSON, names of the fields given), `HrJoinerPolicyRead`,
  `HrJoinerQuestion`, `HrDocumentHint`, `HrJoiningPlan`, `HrBackgroundCheck`, `HrLetter`, `HrJoiningSettings`; `HrAssetType`, `HrAsset`, `HrAssetIssue`, `HrAssetEvent`, `HrAssetSettings`. Columns:
  `HrChecklistTemplateTask.action`, `HrChecklistTask.action`, `HrDocumentType.hiddenFromPerson`, `EmployeeProfile.parentName`, `.skillCategory`, `.esiEnc`, `.esiLast4`. Change kind `JOINING_DETAILS` appended to
  the enum. Migration `20261229100000_hrms_joining`, additive and rerunnable; control `20261229100000_hrms_assets_entitlements`.
- D3. **Locks.** Order: HrDocumentType, HrPreJoiner, HrJoinerPortal, HrJoinerDetails, User, HrPosition, HrAsset (by id), HrLetter, HrCodeCounter, HrDocument. Every write for a joiner, by the link or by HR, locks
  HrPreJoiner first and checks status and link again under it. Rows people edit have a version, `seen`: another one is 409. Mail, files and AI run outside transactions.
- D4. **Audit** every write, every file opened, every CSV, and every read of a letter with pay: ids, codes, statuses and field names only. What the joiner does has no actor id, label "joiner".

## Decisions: the joiner portal
- D5. **Link.** `<workspace>/joining#<token>`: 256 random bits, base64url, only the SHA-256 stored, sent back in `X-Joining-Token`. No login, no seat. Mailed when an offer is accepted (`sendAfterOffer`; after the
  commit, retried by the worker) and by HR for any ACCEPTED joiner with a personal email, one added by hand included. It lasts `linkDays` from its mail.
  - Because only a hash is kept, each later mail (a reminder, "HR sent something back", an answer) carries a link of its own, with the last day of the present one; a reminder starts a new period. Older links go
    on working, so a page in use is not cut off. At most 10 live ones; the oldest ends first.
  - "Send a new link" has `endOthers` (the form suggests yes): all earlier ones stop at once. A page in use then gets the 404, keeps what was typed, and says to open the newest email.
  - "End access", conversion, withdrawal, erasing and a changed personal email end all of them. Mail is `sensitive` and `skipBcc` and names no document, reason or detail.
- D6. **Public surface**, the careers page's rules: host is the tenant, `no-store`, `noindex`, `no-referrer`, own error handler with fixed texts, counters by salted address hash that refuse when they cannot be
  read. Malformed, unknown, expired, ended, joined, withdrawn, erased, portal off or module off: one identical 404 `HR_JOINING_LINK`, whose text also says to sign in with the work account after joining. Limits:
  60 requests a minute and 20 wrong tokens an hour per address; per joiner 60 saves and 30 files an hour, 10 questions a day. Files being received have their own places, shared with nothing that staff use.
- D7. **What a link can show.** Whoever holds the link may be somebody else, so it can take in private things but not give them back: files and letters cannot be opened, and the sealed fields (contract list:
  legal name, birth date, ID numbers, bank) come back masked. Address and emergency contact are shown for editing. Of other people only the names of the manager, the buddy and first-week hosts. A changed bank
  account mails the joiner that it changed, without the number. The account number is typed twice (web only).
- D8. **Steps.** Offer, personal details, emergency contact, one per document, bank, policies. What is asked comes from the rules of the employment type (none set: full time), copied to the joiner with the first
  link; changing the employment type copies them again, and nothing already given is lost. A missing step never blocks conversion: the convert dialog lists what is missing. Saving is per field, incomplete is
  fine; a field that is not asked for is 422. Without encryption keys the portal saves nothing: 503 `HR_KEYS_MISSING`, and the settings say so first.
- D9. **Documents** go through the existing store: content check, re-encoding, scan, encryption, quota and reservations. They need the `documents` module; without it these steps are left out. `uploadedById` holds
  the joiner's id until conversion makes it the user's, so "nobody checks their own file" keeps working. A new file for a type is a new version of the same document; a VERIFIED one cannot be replaced (409
  `HR_JOINING_DOCUMENT_DONE`). At most 40 files and 100 MB each joiner. Health types cannot be asked for.
  - HR verifies and rejects in the existing queue. The reason shows on the page; the joiner gets a mail that something needs a new copy. Existing checklist sync ticks "Share your PAN card".
- D10. **Policies** (documents module on, `askPolicies`): the privacy notice first, then the current policies whose audience matches the joiner's employment type and site, by the existing audience rule. A file
  must have been opened before it is accepted. Opened and accepted are kept with version and time.
- D11. **Conversion**, in its one existing transaction, does this once: documents change owner (existing), no file is copied; address, contacts, parent's name and the other low-risk fields go into the new
  EmployeeProfile; accepted policies become acknowledgements with their original time and opens (a version that is no longer current is asked again by the policy library, as for everyone); plan, background check,
  letters and asset reservations change owner; all links end. The person is then asked only for what was missing. Questions stay with the joiner's record.
- D12. **Sealed details need a second person.** After the commit ONE request of the new kind `JOINING_DETAILS` is raised on the existing change engine: maker and subject are the new employee, any `hr:approve`
  holder decides, the converter included. Its payload is all sealed fields; the inbox shows field names, the values come from its reveal. It follows `PROFILE_SENSITIVE` wherever that is named in code: hash,
  shared-bank flag, cooling, work email locked while it waits, notice, payroll changes, access log, rekey. Approving writes the fields that are still empty in the profile, so nothing newer is overwritten.
  `esiNumber` becomes a seventh sensitive profile field; parent's name is low-risk; skill category is set by `hr:manage`.
  - `HrJoinerDetails` stays sealed until the decision, then is deleted. No request could be made, or it expired: the worker raises it again. So the person never types it twice. Rejected: the person is told to
    enter it in My HR profile. Until approval My HR profile shows these fields as waiting.
- D13. **Withdrawal** (existing route) also, in the same transaction: ends the links, deletes the sealed details at once, releases reservations, deletes draft letters. Documents, questions, plan and check follow
  the existing 180 days. The joiner's "I cannot join" only tells HR: a click on a link must not end a job. HR then withdraws with a reason, which feeds the drop-out figure.
- D14. **Checklist actions.** A task may have an `action`; it links to that page and the system ticks it when the thing is done (details given or approved, policies accepted, pack issued, nothing left to return,
  buddy, week or goals set, letter issued, check finished), as the document sync does, after the commit. Anyone who may complete the task can also tick it by hand. A task whose module is off when the checklist
  starts is left out. The migration sets actions on the two standard templates, and adds buddy, first week, goals and appointment letter to the joining one, only while HR never edited them (version 1, no editor)
  and raises them to version 2, which also makes it rerunnable. Runs already started stay as they are.
- D15. **Joining plan** (buddy, first week, goals for 30, 60 and 90 days): one per joiner or employee, made from the settings on first save; before that the view shows that copy. Edited by `hr:manage` with
  `hr:view` and by the person's manager, by relation. The manager marks goals done. The buddy sees the first week only, with no contact data; removed or inactive: 404. The person sees the plan in the app after
  joining. First-week dates count working days from the joining date; goals are 30, 60 and 90 calendar days after it. Both move with it. Goals are text and a tick, no rating; phase 6 goal sheets stay separate.
- D16. **Background check**: status, provider, note (sealed) and one report, a document of the new sensitive type BACKGROUND_REPORT. `hr:manage` with `hr:documents:sensitive`; others with `hr:view` see that one
  exists, not its status. The person must have agreed. The type has `hiddenFromPerson`: not in their own list or export, which say to ask HR. CONCERN by itself changes nothing.
- D20. **Questions** are sealed, one answer each, 30 at most. HR (`hr:manage`) gets an in-app notice with the joiner's name; the joiner a mail that there is an answer, without its text.

## Decisions: letters and AI
- D17. **Engine.** Phase 4's: same text rules, `HrLetterPart`, `pdf-kit`, Latin letters only, money as "INR 24,00,000". `HrLetter` holds all four kinds from now on, with templates and placeholders per kind; codes
  `LTR-0001`, scope LETTER. `HR_STAFF_LETTER_KINDS_OPEN` names what can be made: appointment (an ACCEPTED joiner or an active employee) and confirmation (an active employee; the day comes from the probation
  review and may be changed). Relieving and experience answer 422 `HR_LETTER_KIND` until phase 8 adds them to that list and the exit's state check.
- D18. **Making one.** `hr:manage` with `hr:view`, never one's own. DRAFT from a template, text editable, preview; "Issue" fills it in one pass, freezes text, values and pay (sealed), and refuses a placeholder
  without a value (422 `HR_LETTER_INCOMPLETE`). Pay is suggested from the accepted offer or typed; it needs P4 D14's sight, and so does issuing a letter that uses it. No approval step: an offer was approved
  already. There is no placeholder for an ID number or bank account. "Revise" makes the next version; the issued one counts until then.
- D19. **Filing.** After the commit the PDF becomes a document of the person under the sensitive, HR-only types ISSUED_APPOINTMENT, ISSUED_CONFIRMATION, ISSUED_RELIEVING, ISSUED_EXPERIENCE (the seeded relieving
  and experience types mean a previous employer's). A revision is a new version of that document. Filing that fails is retried by the worker; until then the PDF is made when asked for. It is in the person's My
  documents, with a notice; for a joiner after conversion, and HR can hand over the PDF before.
- D21. **AI.** Both off, SUGGEST only, own switch, registry entry and limits. The app can already send images to its models (`callChat` with `images`), but a local model may not read them. So:
  - **Plain checks on every photo, always, no AI**: size, sharpness, light. Hints only; the file is stored either way. PDFs are not checked.
  - `hr_document_photo_check` (DOCUMENT_CHECK): on request after an upload, for photos of types in the category EDUCATION that are not sensitive. Identity, address, health, employment and other types never reach
    a model, because they show ID numbers, bank details or pay. The model returns whether it is readable and the name it reads; code compares the name. The page shows fixed texts, never the model's words, so text
    in the photo has no effect. A test image is read first, once per model; if that fails the feature says so and stays off. 20 a day per joiner, 100 per workspace.
  - `hr_joining_answers` (JOINING_ANSWERS): the question (long numbers and addresses removed) with the workspace's guides and office text, nothing about the person. An answer counts only if its quote stands word
    for word in the named guide; else "The guides do not say", with "Ask HR". Not stored. 20 a day per joiner, 200 per workspace.

## Decisions: assets
- D22. **Module** `assets`: Team and Enterprise, needs core only. Entitlement `hrmsAssetsEnabled`, switch `assetsEnabled`. Off: the contract's `HR_ASSET_ACTIONS_WHEN_OFF` and confirming still work.
- D23. **Who.** Read: `hr:view`. Work: `hr:view` with `hr:manage`. Types, settings: `hr:config`. **Keepers**, up to 20 people named in the settings (IT without an HR role), do the same work without cost or
  settings, and see a holder's name, department, and that they left only once they have. A manager sees what their reports hold. Everybody sees their own. Else 404.
- D24. **Numbers.** Each type has a prefix (AST at first); numbers run per prefix in the locked counter, scope `ASSET:<prefix>`, `AST-00171`. An own label may be typed; the counter skips taken ones (bounded, then
  409). Codes never change and are never used again. A serial number is unique within a type (409 `HR_ASSET_SERIAL_TAKEN`).
- D25. **States** and moves: the contract's `HR_ASSET_ACTION_FROM`. Reserve for an employee or an ACCEPTED joiner; issue only to an active employee, whoever it was reserved for. One open issue per asset (unique
  `openKey`). Repair or lost while issued ends the issue. An asset with a mistake and no history may be deleted; anything else is retired.
- D26. **Confirmation.** The employee gets a notice, sees My assets and confirms, or says what is wrong; the text they saw is kept. One reminder after three days. Nothing is assumed from silence.
- D27. **Packs.** What each designation gets (matched through the organisation's names and aliases), one line for everybody else. It is a suggestion: shown on the joiner, the person and the issue form. The ASSETS
  task is done when every type of the pack is issued; without a pack it is ticked by hand.
- D28. **Leavers.** The exit page, My exit and the person's page list what must come back, by the last working day. "Not returned" is issued to someone who has left. Remind, once a day each: to the work account
  while active, else to the personal email on file, else 409 `HR_ASSET_NO_ADDRESS`. Nothing here stops an exit; phase 8's clearance reads the same list.
- D29. **Import.** The browser splits the CSV; dry run first; 500 rows; all or nothing. An unknown type, site or person is a row error. With a holder the asset is issued and they are asked to confirm. CSV export
  has no cost for keepers and guards against formulas.
- D30. **Lists and numbers** come from plain rules on the workspace's days and months, no AI. Each number opens the list behind it.

## Decisions: races and keeping
- D31. **Races, each with an integration test.** Issue one asset twice, or issue against reserve, retire or delete: the version and `openKey` let one win, the other is 409. Issue against deactivating the person:
  User is share-locked. Convert while the joiner saves or uploads: the first to lock HrPreJoiner wins; what was saved first moves along, a later save is the 404, its file and reservation removed. Renew or end
  while in use: the same. Two uploads of a type: two versions, one current. Convert twice: one plan, one request. Issue a letter twice: one version, one document. Reminder, filing and re-raise on two replicas:
  claimed by a conditional update. Withdraw against convert: existing.
- D32. **Worker** `hr-joining`, hourly, claimed per workspace: portal mails that did not leave, the one reminder, filing, D12's request, asset confirmations. Reminders only with the module on.
- D33. **Erasing and export.** Every new column joins the subject inventory, the export and the anonymiser; sealed ones the key rotation and `TENANT_CLIENT_OMIT`. Erasing a joiner or a former employee deletes
  details, questions, reads, plan and check, empties letters (pay, text, name) and asset notes, and deletes the joining mails from the mail log. Asset history keeps ids and dates. The export masks details.

## Routes: joining (under /api/hr/joining, no-store, humans only). `:who` is `joiners` or `people`

| Route | Who | Answer |
|---|---|---|
| GET, PUT /settings | hr:config | HrJoiningSettingsView |
| GET /numbers; GET /questions?state=waiting,all&page= | hr:view | HrJoiningNumbers; HrJoinerQuestionList |
| GET /joiners/:id/portal | hr:view | HrJoinerPortalView |
| POST /joiners/:id/link, /end-access, /send-back; POST /questions/:id/answer | hr:view with hr:manage | HrJoinerPortalView |
| GET, PUT /:who/:id/plan; POST .../plan/goals/:goalId; GET .../plan/colleagues?q= (2 characters, 10 at most) | D15; the last: who may edit | HrJoiningPlanView; `{ items: HrOrgPerson[] }` |
| GET /my-joiners; GET /my-plan | signed in | HrMyJoiners; HrJoiningPlanView or null |
| GET, PUT /:who/:id/background-check; POST .../report (multipart `file`) | D16 | HrBackgroundCheckView |
| GET, POST /:who/:id/letters | hr:view; D18 | HrStaffLetterList; HrStaffLetterView |
| GET, PUT, DELETE /letters/:id; POST /letters/:id/issue, /revise; GET /letters/:id/letter.pdf | read: hr:view; D18 | HrStaffLetterView; 204; the file |

Public, /api/shared/joining, by the token: GET / · PUT /details · POST /documents (multipart `data`, `file`) · POST /documents/:id/check · POST /policies/:versionId/accept · POST /questions · POST /cannot-join,
all answering HrPublicJoining; GET /policies/:versionId/file, the file; POST /ask, HrJoiningAnswer.

## Routes: assets (under /api/hr/assets, no-store, humans only)

| Route | Who | Answer |
|---|---|---|
| GET /?view=&typeId=&siteId=&q=&page=; GET /export.csv (same filters) | hr:view, keepers | HrAssetList; the file |
| GET, PUT /settings; POST /types; PUT /types/:id; POST /types/:id/archive | hr:config | HrAssetSettingsView |
| POST /; POST /import | work (D23) | HrAssetView; HrAssetImportResult |
| GET, PUT, DELETE /:id; POST /:id/reserve, /issue, /return, /release, /repair, /restock, /lose, /retire, /remind | read; work | HrAssetView; 204 |
| GET /holders?q= (2 characters, 10 at most) | work | `{ items: Array<{ userId, preJoinerId, name, detail }> }` |
| GET /people/:userId; GET /joiners/:id | read, manager (people); read | HrPersonAssets |
| GET /mine; POST /mine/:issueId/confirm | signed in, own | HrMyAssets |

Fixed paths come before `/:id`. Web paths: `/app/people/onboarding` (numbers, questions), the joiner page (tabs Portal, Plan, Letters, Background check, Assets), the same cards on `/app/people/:userId`,
`/app/my-joiners`, `/app/my-assets`, `/app/people/assets`, `/app/people/assets/:id`, settings sub-pages "Onboarding and letters" and "Assets", and the public `/joining`.

Refusal codes: HR_JOINING_INVALID, _CHANGED, _SETTINGS_CHANGED, _NO_EMAIL (no personal email), _PORTAL_OFF, _MAIL_FAILED (502), _NOT_ACCEPTED (the joiner has not accepted, or is closed); HR_BACKGROUND_INVALID;
HR_LETTER_NOT_FOUND, _INVALID, _KIND, _STATE, _INCOMPLETE, _TEXT (letters the PDF lacks), _SELF (403); HR_ASSET_NOT_FOUND, _INVALID, _STATE, _CHANGED, _CODE_TAKEN, _SERIAL_TAKEN, _HOLDER (not an active employee
or accepted joiner), _TYPE_IN_USE, _NO_ADDRESS, _REMINDED; public: HR_JOINING_LINK (404), _FORM (422), _DOCUMENT_DONE, _POLICY_CHANGED, _POLICY_UNOPENED (409), _FULL (413, files used up), _BUSY (503), _LIMIT
(429); plus the existing HR_PRE_JOINER_*, HR_DOCUMENT_*, HR_STORAGE_*, HR_AI_*, HR_KEYS_MISSING and HR_REQUEST_BUSY. NOT_FOUND is 404, INVALID, KIND, INCOMPLETE, TEXT and HOLDER 422, the rest 409 unless stated.
Texts are plain sentences that say what to do.

## Tasks
1. **API joining** (Opus): both migrations, models, settings, links and public routes, steps, documents by the joiner, policies, conversion, `JOINING_DETAILS`, withdrawal, plan, check, checklist actions,
   questions, worker, numbers, erasing and export of the whole phase; unit tests and one integration file for D31 and the migration re-run.
2. **API letters, assets, AI** (Opus, after 1's migration): letters and filing, the assets module, import, photo checks, the two AI capabilities with hostile-input tests.
3. **Web** (Sonnet, beside 1 and 2): the pages above, the public page (phone first, 360 px), settings, module and AI switches, platform console and pricing labels, unit tests.
4. **Opus security review** (public link, conversion, sealed details, letters with pay, keepers, races), fixes, live check on the isolated stack with fake SMTP, help, full gates.

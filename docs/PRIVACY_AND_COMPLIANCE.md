# Privacy and compliance for People (HR)

This guide covers the People (HR) module, and in [section 12](#12-private-chat-of-buddy-chat-a-trial) Private chat of Buddy Chat; nothing else. It says what TimeSphere does with personal data, what your organisation must still do, and which defaults nobody has verified.

Some sentences carry a hidden code pointer, written as `<!-- code: path -->`. Your engineers can open it to check the claim. Paths are under `apps/api/src/` unless they say otherwise.

## 1. Who this is for and what it is not

This guide is for the workspace owner and their legal counsel.

- **It is not legal advice.** It says what the product does. It does not say that you comply with any law.
- **Your organisation is the data fiduciary** (India, DPDP Act 2023) **and the controller** (GDPR). Confirm with counsel.
- **For a hosted deployment**, whether the party that runs TimeSphere is a processor or something else is for counsel to decide.
- **HIPAA is not treated as applying.** The reasoning is that employment records an employer holds as an employer are generally outside its definition of health information. Confirm with counsel. Medical documents are still sensitive personal data.
- **Nothing here states a legal date.** For the DPDP Rules and when they apply, check the current status with counsel.

People (HR) is off until someone with HR settings access (HR Admin or Super Admin) switches it on. Each part works only if your plan includes it. <!-- code: services/hrms-settings.service.ts, controllers/hrms.controller.ts (PUT /settings, hr:config) -->

Apart from *Salary and tax for India*, People (HR) holds no salary, pay component, payslip or tax figure. Payroll in TimeSphere is a hand-off of day counts to your payroll provider, who works out the pay. Salary and tax is a trial that is off by default and not checked by a payroll professional; switched on, it holds salary, tax figures and declarations. <!-- code: services/hr-payroll/payroll-render.ts -->

## 2. What People (HR) holds

"Encrypted" means field-level encryption with a key ring kept separate from the database and from the app's other keys (`HR_DATA_KEYS`). <!-- code: utils/hr-crypto.ts, config/hr-key-ring.ts -->

| Data | Who can see it | Where and how it is stored |
|---|---|---|
| Profile fields, low risk (personal email, addresses, emergency contacts, marital status, nationality, notice period) | Holders of `hr:view` (HR, HR Admin, Super Admin) and the person. Not managers. Not Admin <!-- code: services/hr-profile/profile.service.ts (D4) --> | Database, not encrypted |
| Profile fields, sensitive: legal name, date of birth, PAN, Aadhaar last 4, UAN, bank details | Shown masked to everyone, the person included. The full value is shown only by a reveal, to the person or a holder of `hr:sensitive:view` (HR Admin, Super Admin). Each reveal is audited and rate-limited <!-- code: services/hr-profile/profile.service.ts (revealHrProfileField), middleware/hr-reveal-rate-limit.ts --> | PAN, UAN and the bank account number are encrypted. Legal name, Aadhaar last 4, IFSC, bank name and account holder are **not encrypted**, but are left out of every default database read. Date of birth is on the user account, not encrypted <!-- code: prisma/schema.prisma (EmployeeProfile), services/hr-profile/profile-fields.ts --> |
| Aadhaar | Masked like the other sensitive fields | Only the last 4 digits are stored. The full number is never stored, and a pasted full number is refused <!-- code: packages/shared/src/hrms-profile.ts --> |
| **Blood group** | **Shown to every `hr:view` holder. It is health data.** See the note below | Database, not encrypted <!-- code: packages/shared/src/hrms-profile.ts, prisma/schema.prisma (EmployeeProfile.bloodGroup) --> |
| HR documents | The person, and `hr:view` holders. Medical types are hidden outright from anyone without `hr:documents:sensitive` (HR, HR Admin and Super Admin hold it). Other restricted types are listed but cannot be opened without it. Every opening is audited <!-- code: services/hr-documents/document-access.ts --> | Encrypted files in `STORAGE_HR_DIR`, each with its own key, outside every other storage folder. The uploader's file name is never stored <!-- code: services/hr-documents/document-store.ts, services/hr-documents/document.service.ts --> |
| Privacy-notice and policy acceptances | `hr:view` holders, and the person | Database. The row keeps the IP address the person used. No screen shows it; it also sits on the audit row <!-- code: services/hr-policy-library/acknowledgement.service.ts --> |
| Checklists (onboarding, offboarding, payroll) | `hr:view` holders. Payroll checklists: `hr:payroll` holders only. Task assignees see only their own task (section 3) <!-- code: services/hr-checklists/run-views.ts --> | Database. Free text is treated as HR data and removed by an erase |
| Pre-joiner data (a candidate who is not yet a user) | `hr:view` holders. Personal email and phone appear on the pre-joiner detail view only | Database: name, personal email, phone, planned join date. At conversion the personal email moves to the new person's HR profile and the phone is dropped. TimeSphere never emails a candidate <!-- code: services/hr-pre-joiners/pre-joiner-convert.ts, services/hr-pre-joiners/pre-joiner.service.ts (D2) --> |
| Probation reviews | `hr:view` holders and the person's current manager. **Not the person** (in this version) | Database, not encrypted. Strengths and improvements are left out of every default database read <!-- code: services/hr-probation/review.service.ts --> |
| Exits: type, dates, resignation reason, exit interview | HR (`hr:view`) sees all of it. The person sees their own exit and their own resignation reason, never the interview. The current manager sees type, status and dates, never a reason <!-- code: services/hr-offboarding/exit-access.ts, services/hr-offboarding/exit-views.ts --> | Database. The reason and the interview are encrypted |
| Retention cases | `hr:config` holders (HR Admin, Super Admin) <!-- code: services/hr-retention/retention-cases.ts --> | Database. The queue shows names, employee codes and days. A legal hold is a reason code, never free text |
| Payroll snapshots (a locked month: name, work email, employee code, department, designation, join date, day and hour counts, leave by type, and with HR payroll on, leaver status and last working day) | `hr:payroll` holders (HR, HR Admin, Super Admin). The person sees their own rows. A lock checker without `hr:payroll` sees the month summary and the people check only. An API key with the attendance read grant can read the figures, never bank or PAN <!-- code: services/hr-payroll/payroll-self.ts, services/hr-payroll/payroll-month-views.ts, controllers/public-attendance.controller.ts --> | Database, **not encrypted**. No bank, PAN or pay figure. Encrypting them would break the identical re-export of a locked month <!-- code: services/hr-retention/subject-inventory.ts (plan 7 D14) --> |
| Audit rows about HR actions | `hr:view` holders on the Audit log page. Document rows also need `hr:documents:sensitive`. Nobody in HR sees the rows about their own probation, exit or retention. Admin sees none <!-- code: utils/hr-audit-visibility.ts --> | Database. They record what happened, by whom, from which IP. They never hold a full sensitive value. A few hold a masked value, or a probation note or reason; an erase removes those <!-- code: services/hr-retention/audit-scrub.ts --> |

**Blood group (decision for the owner and counsel).** Blood group is health data. Every `hr:view` holder can see it today, with no extra step. Decide whether to restrict it, collect it only where needed, or drop it. TimeSphere does not decide this for you.

## 3. Who sees what

The roles below have these HR permissions by default: HR has `hr:view`, `hr:manage`, `hr:payroll` and `hr:documents:sensitive`. HR Admin and Super Admin also have `hr:approve`, `hr:sensitive:view` and `hr:config`. Admin, Manager, Team lead and Employee have none. <!-- code: prisma/migrations/20261214100000_hrms_roles/migration.sql -->

| Role | What it sees |
|---|---|
| Employee | Their own profile (masked, with their own reveal), their own documents, their own policy acceptances, their own exit, their own tasks, and their own locked payroll days. Not their probation reviews, the exit interview, HR's requests about their probation, exit or retention, or retention rows. The owner decides whether to share reviews sooner |
| Manager and team lead | Their current reports' probation reviews (they write them) and their reports' exits, without reasons. No HR profile, document or payroll figure <!-- code: services/hr-probation/review.service.ts, services/hr-offboarding/exit-views.ts --> |
| Checklist task assignee outside HR | The subject's name and avatar, and their own task. Not the run's other tasks, the template or the anchor date <!-- code: services/hr-checklists/run-views.ts (plan 4a D15) --> |
| HR | Directory, profiles (masked), documents including medical ones, checklists, probation, exits, pre-joiners, payroll and its files. Cannot reveal sensitive values, approve HR requests, or change HR settings |
| HR Admin | Everything HR sees, plus reveals, approving requests and payroll locks, retention and erasure, HR settings, the privacy notice, and the data access log |
| Admin (workspace) | **No HR records**, reviews or HR audit rows. Admin keeps the probation confirm and extend actions it had before People (HR). With HR payroll on, Admin also loses the payroll pages <!-- code: services/hr-probation/probation-access.ts (mayManageProbation), services/hr-payroll/payroll-access.ts --> |
| Super Admin | As HR Admin. Also the fallback approver when no one else can approve, if that setting is on |
| An HR person about themselves | **Sees their own exit only as an employee does. Never their own probation reviews, retention case, HR requests about their exit or probation, or the matching audit rows.** The route answers as if the record does not exist <!-- code: services/hr-offboarding/exit-access.ts (hrExitAudience), services/hr-probation/review.service.ts, utils/hr-audit-visibility.ts (hrOwnSubjectRows) --> |

## 4. Duty by duty

References are given so counsel can find the duty. Every reference in this table is to be confirmed with counsel. This table is not a finding that a duty is met.

| Duty | DPDP Act 2023 (confirm with counsel) | GDPR (confirm with counsel) | What TimeSphere does | What the organisation must do |
|---|---|---|---|---|
| Notice | The notice and consent provisions | Articles 12 to 14 | Holds one HR privacy notice per workspace. It is versioned. Every active person is asked to accept each new version. A starter draft is offered to the editor and never published by itself <!-- code: services/hr-policy-library/privacy-notice.service.ts --> | Write the notice, publish it, and keep it true |
| Lawful ground | Legitimate uses for employment | Article 6 | Nothing. It does not record a ground | Decide and record the ground per purpose |
| Purpose and minimisation | Limits on what is collected | Article 5 | Stores Aadhaar last 4 only. Holds no salary data unless the Salary and tax trial is switched on. Documents have types and retention periods <!-- code: packages/shared/src/hrms-profile.ts --> | Collect only what you need. Decide on blood group |
| Accuracy and correction | Right to correction | Articles 5 and 16 | My HR profile and change requests. A change to a sensitive field needs a second person to approve <!-- code: services/hr-change/ --> | Answer correction requests and train HR |
| Security safeguards | Reasonable safeguards | Article 32 | Field encryption with its own key ring. Encrypted document files. Masked values in views, lists, logs and emails. Audited, rate-limited reveals. Maker-checker approvals. The data access log (section 8) <!-- code: utils/hr-crypto.ts, controllers/hr-profile.controller.ts --> | Set and back up `HR_DATA_KEYS` and `STORAGE_HR_DIR`. Manage who holds HR roles. Review the log |
| Breach | Notify the Board and the people affected | Articles 33 and 34 | Keeps the audit log and the data access log. **It notifies no regulator and no person** | Write a breach procedure. Decide who notifies whom and by when |
| Retention and erasure | Erase when no longer needed | Articles 5 and 17 | A daily retention queue for HR Admin review, a dry-run preview, legal holds, and an erase with crypto-shredded documents (sections 5 and 6) <!-- code: services/hr-retention/ --> | Confirm every retention period. Review the queue. Place holds for legal reasons |
| Right of access | Right to information | Article 15 | "Download my data" (JSON and PDF, always masked). HR's edition adds probation reviews and exit interviews. Every download is audited (section 7) <!-- code: services/hr-export/export.service.ts --> | Receive requests, verify identity, answer on time |
| Grievance redressal and DPO | Grievance officer | Articles 37 to 39 | **Nothing.** The app has no field for it | Name the officer or DPO and publish how to reach them |
| Nominee | Right to nominate | No direct equivalent | Nothing | Run your own process |
| Children | Verifiable parental consent | Article 8 | Nothing | Counsel to confirm for interns or anyone under 18 |
| Cross-border transfer | Government restrictions | Chapter V | Ask AI has no tool that reads HR records, documents or payroll. Its audit tool hides most HR rows. Some HR audit rows (for example, that a profile was updated or a change was approved) can still reach it for HR users. They hold no full value. Mail goes through your SMTP provider <!-- code: utils/hr-audit-visibility.ts (askAiAuditExclusion), apps/api/tests/unit/hr-documents-ai-boundary.test.ts --> | Check where the server, backups, SMTP and AI providers run |
| Records of processing, impact assessment | Significant data fiduciary duties | Articles 30 and 35 | Nothing | Keep the records and run the assessment |
| Special categories | Sensitive data handling | Article 9 | Medical documents are hidden without a separate key and never reach Ask AI. Blood group is **not** restricted (section 2) | Decide on blood group and medical documents |

## 5. Retention: the defaults nobody has verified

These numbers are starting points. **None has been checked with counsel.** Each one is "confirm with counsel".

| What | Default | Where it is set |
|---|---|---|
| HR records after the exit date | 8 years | "HR record retention" in HR settings (`hrRecordRetentionYears`) <!-- code: prisma/schema.prisma (HrmsSettings), services/hr-retention/retention-rules.ts --> |
| Each document type, after exit | 8 years | On each document type (`retentionYearsAfterExit`). The screen says to confirm it with counsel |
| Candidates who never join | 180 days | After a withdrawal, or after the planned join date <!-- code: services/hr-retention/retention-rules.ts (hrPreJoinerRetentionDay) --> |
| Payroll snapshots | Never removed. Kept as wage records | Confirm the statutory period with counsel. Nothing in TimeSphere removes them <!-- code: services/hr-retention/subject-inventory.ts --> |
| Data access log rows | 7 years | "Keep data access log rows for this many years" in HR settings (`accessLogRetentionYears`, 1 to 50). A daily job deletes only the log's own rows that are older, and records that it did <!-- code: workers/hr-access-log-retention.worker.ts, services/hr-access-report/access-log-retention.ts --> |
| Other audit rows | **No period.** TimeSphere never deletes them on a schedule | An erase removes their free text (section 6). Decide a period with counsel |

## 6. What an erase removes and what it keeps

**It removes:**

- the HR profile (including blood group, addresses and contacts), and the date of birth and gender on the account;
- the documents, by crypto-shred (the key for each file is destroyed, so the bytes cannot be read, in backups too);
- the exit reason and the exit interview;
- probation review texts, ratings and recommendations;
- free text in checklists;
- the details of HR requests about the person;
- the candidate record (renamed "Former candidate", contact details removed);
- the IP address on policy acceptances;
- free text in audit rows. <!-- code: services/hr-retention/anonymiser.ts, services/hr-retention/audit-scrub.ts -->

**It keeps:**

- the user account stub (name, work email, employee code). **Users > Delete** removes it;
- the exit's type, status and dates;
- payroll snapshots, as wage records;
- audit rows, with their free text removed;
- policy acceptances, with the IP address removed. <!-- code: services/hr-retention/subject-inventory.ts -->

**Rules:**

- A former employee's erase is a request that a second person with `hr:approve` must approve (HR Admin by default). A candidate's erase has no second person. It needs both `hr:config` and `hr:approve`, a preview, and the typed word "ERASE". <!-- code: services/hr-retention/retention-erase.handler.ts, services/hr-retention/anonymiser.ts -->
- Nothing is erased while a legal hold is in force, while the person is active, or while an exit, a checklist or an HR request about them is still open.
- Former employees with no exit date are counted in the queue but not reviewed.
- An erased person cannot be reactivated. An erased candidate is read-only. <!-- code: services/hr-erased.ts -->

## 7. Access requests and exports

- **Self export** ("Download my data"). Any signed-in person, even with People (HR) switched off. Always masked. It leaves out probation reviews, the exit interview, checklist notes and HR's notes on requests. <!-- code: services/hr-export/export.service.ts -->
- **HR's edition.** Needs `hr:view` and `hr:manage`, and is never about yourself. Use it to answer a request for reviews or the exit interview. HR should read it before handing it over. It is also always masked.
- **Every download of either edition is audited** (`hr.data_exported`), and shows in the data access log.
- **Phones that sign in with fingerprint or face.** The person's own edition lists them: name, added, last used, removed. HR's edition says only that they are not in it. No fingerprint or face ever reaches the server, only the phone's public key. <!-- code: services/device-keys/subject-record.ts -->
- **Payroll days.** Both editions carry the person's own rows from every payroll snapshot held, including older versions and re-opened months. The person also sees their current locked months on My HR profile ("My payroll days"). Never live figures, never another person's row. <!-- code: services/hr-payroll/payroll-self.ts -->
- **No candidate self-export.** A candidate has no account. HR answers a candidate's request with "Download candidate data" on the candidate's page (masked, audited). <!-- code: controllers/hr-pre-joiners.controller.ts -->
- **Payroll files** need `hr:payroll`. Every download is audited with a fingerprint of the file. The full and final inputs file holds days and dates only, no amounts. <!-- code: services/hr-payroll/payroll-render.ts, services/hr-payroll/payroll-fnf.ts -->
- **Bank and PAN.** The payroll file is the only file that can carry a full bank account number or PAN. All three must hold: the HR setting "Include bank details in the payroll export" is on (it is off by default), the person downloading holds `hr:sensitive:view`, and they ask for it. At most 10 such files an hour per person. Each one is audited and flagged, and every other approver gets an in-app notice. The numbers are decrypted only while the file is built. They are never stored in a snapshot, a log or an audit row. <!-- code: services/hr-payroll/payroll-render.ts (exportPayrollCsv), controllers/hr-payroll-export.controller.ts -->

## 8. The data access log

<!-- code: services/hr-access-report/ -->

People > Data access log. Only `hr:config` and `hr:view` holders together can open it (HR Admin and Super Admin). HR cannot. It lists who revealed, opened or downloaded people's personal data, and when.

**It shows:** reveals of profile fields and of values in HR requests, opened HR documents, opened records (a person's HR page, a candidate's detail, an exit's detail; at most one row per viewer and record each hour, and never your own), "Download my data" files, data-transfer exports, payroll files (files with bank and PAN are flagged), full and final inputs files, and every visit to and download of the log itself. Each row has the time, who, what, whose data, a detail (such as a field name or a month), the IP address, and the device (browser and system) where one was recorded. It never shows a value.

**How to use it:** filter by dates (up to a year), by who, by whose data, and by kind. People's own use of their own data (such as Download my data) is hidden unless you switch them on. Download it as CSV (at most 10,000 rows, 10 downloads an hour, each download recorded in the log). Use it for a periodic review.

**It does not show:** ordinary page views; lists such as the directory; policy views; retention previews; and views of payroll changes. Nobody sees rows about their own data here or on the Audit log page: other HR Admins, if there are any, see them. If you are the only HR Admin, add a second one to review rows about you. Download my data still lists them for the person, except opens of the person's own exit, which stay hidden there too. <!-- code: services/hr-access-report/access-report.service.ts, controllers/audit.controller.ts -->

**How long rows are kept:** the HR setting "Keep data access log rows for this many years" (default 7, section 5).

## 9. Deactivation of leavers

When an exit has been accepted, the person is deactivated by a job that runs every hour (at :30), on the first run after their last working day has ended at midnight in their own time zone (or the server's time zone if they have not set one). Their sessions, reset links and other access are revoked straight after. This happens **even if offboarding was switched off after the exit was accepted**. <!-- code: services/hr-offboarding/exit-deactivation.ts, workers/hr-exit.worker.ts -->

- Only an accepted exit counts. A last working day typed into Users > Edit or a CSV import deactivates nobody.
- The workspace's only active Super Admin is never deactivated this way. HR is told once, and the job checks again on every run.

## 10. Known limits

**Payroll**

- **Ghost employee.** HR converts a candidate into an employee without a second person. The control is the payroll lock: one person sends the month for approval, a different person with `hr:approve` approves it, and the approval screen lists every new joiner and leaver to check. <!-- code: services/hr-payroll/payroll-lock-flow.ts -->
- **Lock checker's own row.** The checker's own row is in the month they lock, like everyone's, and the review highlights it. If the checker's own figures changed since the month's last lock, they cannot approve the re-lock (someone else must). A first lock has no earlier lock to compare with. <!-- code: services/hr-payroll/payroll-lock-flow.ts -->
- **Vendor export profiles** (Keka, greytHR, Zoho, RazorpayX) are starting points. Check each against your provider's import template before the first upload. <!-- code: services/hr-payroll/provider-profiles.ts -->
- **Nobody left to approve a re-open.** Nobody whose own figures changed after the lock may approve a re-open. If that leaves no approver, a super admin can approve when "Let a super admin approve" is on in HR settings; otherwise HR is told when they ask, and must give the approver role to someone else. The approval checks the full list of changes again at the moment it applies. <!-- code: services/hr-change/hr-change.service.ts, services/hr-payroll/payroll-reopen.handler.ts -->
- **Re-open notices** follow the HR request notice settings, not the payroll ones.
- **Two internal limits:** a month locked while HR payroll was off keeps an unused lock-request mark, and the cache behind "My payroll days" is limited by count, not size.

**Access and logs**

- **Shared limits.** The limits on exports, reveals, downloads and the log's own download are counted in the database, so they hold across replicas. If the count cannot be checked, those downloads are refused ("Try again in a moment"); uploads and ordinary HR changes go ahead. <!-- code: middleware/hr-shared-rate-limit.ts -->
- **Opened records** are logged at most once an hour per viewer and record. Lists (the directory, queues) are not logged.
- **The only HR Admin.** Rows about your own data are hidden from you. If no other HR Admin exists, nobody sees them in the app until you add one.
- **Other audit rows have no retention period** (section 5).
- **The acceptance IP** is stored on the acknowledgement (no screen shows it) and also sits in the Audit log row, which `hr:view` holders can read.
- **Another person's pending document purge** can be inferred by an HR user without the medical documents key (a 409 answer).

**Documents and policies**

- **Policy acceptance** needs the file to have been sent to the person (the download records it). It proves the file reached them, not that they read it. Acceptances made before this check existed stay valid.
- **Document expiry reminders** that fail to send are tried again on the next two daily runs, then given up. A failed HR digest is not sent again.
- **The expiring list** shows at most 500 documents (the daily check now looks at all of them).
- **The storage meter** counts medical files, which some viewers cannot see. It is one total for the workspace, so it shows only that some file is stored.

**Probation and exits**

- **Probation:** shortening an end date onto a submitted interim review makes it count as the final. Changing the default probation length applies only to people who start probation afterwards; everyone already on probation keeps their end date. After an extension, confirming needs the final review, or an HR approver's override with a reason (recorded).
- **Former employees with no exit date** are listed under "Needs an exit date" on Retention so HR can set one.
- **Exports:** there is no candidate self-export. HR can download a candidate's data for them (masked, audited, shown in the data access log as "Candidate copy").
- **Deactivation** uses the person's own time zone. Someone who has not set one is judged on the server's time zone (section 9).

**Weather on Home** (off until a super admin switches it on; each person can switch it off for themselves)

- **Position.** The person's browser or phone asks them whether the app may know where they are. With a yes, the position is rounded to about
  1 km on the device and sent to your server, which asks the **Norwegian Meteorological Institute** (`api.met.no`) for the forecast of the point of a
  grid of about 11 km nearest to it. No name goes with it, only your contact: `WEATHER_CONTACT`, or the address of your server. It sees your server's
  internet address, never the person's, and keeps its access logs in Norway (<https://docs.api.met.no/doc/TermsOfService>). A server with the key of a paid
  plan asks **Open-Meteo** instead, which keeps server logs that can contain coordinates for up to 90 days (<https://open-meteo.com/en/terms>).
- **Without a position** (refused, or none) your server sends the person's **internet address** to **GeoJS** to learn a rough city. Business use is allowed. GeoJS says it
  keeps no access logs. Switch this off with `WEATHER_IP_LOOKUP=false`. Behind a VPN or a mobile network the city can be wrong.
- Neither a position nor the looked-up place is stored, no colleague or administrator sees it, and it has nothing to do with punches. In a remote
  area with one person, 1 km can still say who is there. The city's name is looked up on your own server in a list from GeoNames.
  <!-- code: services/weather/ -->

**Hosting**

- **Single-writer HR volume.** In the Helm chart the HR storage volume can be mounted by one node at a time. More than one API replica needs shared storage, or one replica.

## 11. The owner's checklist

Before you switch People (HR) on for real people:

1. Set and back up `HR_DATA_KEYS` and `STORAGE_HR_DIR`. Without the keys, encrypted values and documents cannot be read.
2. Write and publish the HR privacy notice.
3. Confirm each retention period with counsel, including payroll snapshots and audit rows.
4. Name a grievance officer or DPO.
5. Decide whether to restrict blood group.
6. Decide whether employees see their own probation reviews.
7. Set a review cadence for the data access log.
8. Write a breach procedure.
9. Check where your providers (server, backups, SMTP, AI) process data.
10. Check your payroll vendor's expected columns, and decide whether bank details may go in the payroll file.

## 12. Private chat of Buddy Chat (a trial)

Private chat lets two people write so that their devices seal the text. **It has had no independent outside review and runs only as a trial on a test server**
([DEPLOYMENT.md](DEPLOYMENT.md#trying-private-chat-on-a-test-server)). It is off unless a trial is set up there and a super admin switches it on.

### What is stored, and where

| Where | What |
|---|---|
| On the person's devices | the text of private messages, also of those that still wait to be sent, the keys that open them, what the person compared, and who they write to (as numbers that are not sealed) |
| On the server | who set it up, their devices (name, public keys, when last open) and the sealed half of each storage key; who writes with whom, when, from which device; a commitment to each text; sealed copies waiting for a device, deleted when it confirms them or after 30 days; changes of devices |
| Not on the server | the text, what a message replies to, which message was deleted, whether it was read, and any private key |

The server also sees the network address of every request, the rough length of a message and that somebody blocked somebody. A message that somebody **reports** is the exception: the
reporter's device sends its text, and up to five earlier ones they tick. It is stored sealed like other reports, shown to the reviewers, marked as proven or not, and
deleted a year after the decision (kept while either of the two people is on legal hold).

### Keeping, legal hold, export and erasing

- **Keeping time.** The workspace's time for Buddy Chat applies. The server marks its records and forgets the marks 90 days later; each device deletes its own messages
  when Private chat opens there. A device that stays closed cannot be made to delete.
- **Legal hold** on either of two people keeps the server's record that something was sent. **It does not keep any text**, and waiting copies still end after 30 days.
  Investigations and search cannot reach private chats. **If you must keep records of all chats, leave Private chat off.**
- **Export.** A person's own export lists their devices and the times they sent something, at most the newest 10,000, without names. A time can also stand for something
  without text, such as a deletion. The export HR prepares holds none of it.
- **Erasing** removes the person's devices, keys, waiting copies and events. Their entries become marks without names for 90 days, so that other devices remove the
  messages. It is refused while a private chat of theirs is on hold. What others keep on their devices beyond that, or copied, cannot be recalled.
- **Leaving, password reset.** A person who leaves, or whose password or email address an administrator changes, loses their devices and waiting copies. The others keep
  what they have.
- **Backups** hold what the server stores above, not the text. A restore in the platform console deletes the old keys and waiting copies by itself; after any other restore, run `buddy:private-after-restore` ([DEPLOYMENT.md](DEPLOYMENT.md#after-a-restore)).

### What it does not protect

The people who use it are told this in the Help manual (*Private chat: what isn't protected*). Among other things: somebody who controls the server can deliver a changed
app that reads the messages; a device that is unlocked and signed in, a browser extension, or the other person can read them; and until two people compare their
security numbers, a server that cheats could read that chat. The browser's half of the storage key can be copied from the files of the browser profile, also after signing
out, until the device is removed or starts again. A message that was written and never sent stays sealed on that device until it is sent or discarded, also after the
workspace's retention days. In your own notice to staff, say the same and claim no more.

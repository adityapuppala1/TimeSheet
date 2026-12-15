# Privacy and compliance for People (HR)

This guide covers the People (HR) module only. It says what TimeSphere does with personal data, what your organisation must still do, and which defaults nobody has verified.

Some sentences carry a hidden code pointer, written as `<!-- code: path -->`. Your engineers can open it to check the claim. Paths are under `apps/api/src/` unless they say otherwise.

## 1. Who this is for and what it is not

This guide is for the workspace owner and their legal counsel.

- **It is not legal advice.** It says what the product does. It does not say that you comply with any law.
- **Your organisation is the data fiduciary** (India, DPDP Act 2023) **and the controller** (GDPR). Confirm with counsel.
- **For a hosted deployment**, whether the party that runs TimeSphere is a processor or something else is for counsel to decide.
- **HIPAA is not treated as applying.** The reasoning is that employment records an employer holds as an employer are generally outside its definition of health information. Confirm with counsel. Medical documents are still sensitive personal data.
- **Nothing here states a legal date.** For the DPDP Rules and when they apply, check the current status with counsel.

People (HR) is off until someone with HR settings access (HR Admin or Super Admin) switches it on. Each part works only if your plan includes it. <!-- code: services/hrms-settings.service.ts, controllers/hrms.controller.ts (PUT /settings, hr:config) -->

People (HR) holds no salary, pay component, payslip or tax figure. Payroll in TimeSphere is a hand-off of day counts to your payroll provider. The provider works out the pay. <!-- code: services/hr-payroll/payroll-render.ts -->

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
| Purpose and minimisation | Limits on what is collected | Article 5 | Stores Aadhaar last 4 only. Holds no salary data. Documents have types and retention periods <!-- code: packages/shared/src/hrms-profile.ts --> | Collect only what you need. Decide on blood group |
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
| Audit rows, including the data access log | **No period.** TimeSphere never deletes audit rows on a schedule | An erase removes their free text (section 6). Decide a period with counsel <!-- code: no auditLog delete exists in apps/api/src --> |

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
- **Payroll days.** Both editions carry the person's own rows from every payroll snapshot held, including older versions and re-opened months. The person also sees their current locked months on My HR profile ("My payroll days"). Never live figures, never another person's row. <!-- code: services/hr-payroll/payroll-self.ts -->
- **No candidate self-export.** A candidate has no account. HR has to answer a candidate's request by hand.
- **Payroll files** need `hr:payroll`. Every download is audited with a fingerprint of the file. The full and final inputs file holds days and dates only, no amounts. <!-- code: services/hr-payroll/payroll-render.ts, services/hr-payroll/payroll-fnf.ts -->
- **Bank and PAN.** The payroll file is the only file that can carry a full bank account number or PAN. All three must hold: the HR setting "Include bank details in the payroll export" is on (it is off by default), the person downloading holds `hr:sensitive:view`, and they ask for it. At most 10 such files an hour per person. Each one is audited and flagged, and every other approver gets an in-app notice. The numbers are decrypted only while the file is built. They are never stored in a snapshot, a log or an audit row. <!-- code: services/hr-payroll/payroll-render.ts (exportPayrollCsv), controllers/hr-payroll-export.controller.ts -->

## 8. The data access log

<!-- code: services/hr-access-report/ -->

People > Data access log. Only `hr:config` and `hr:view` holders together can open it (HR Admin and Super Admin). HR cannot. It lists who revealed, opened or downloaded people's personal data, and when.

**It shows:** reveals of profile fields and of values in HR requests, opened HR documents, "Download my data" files, data-transfer exports, payroll files (files with bank and PAN are flagged), full and final inputs files, and every visit to and download of the log itself. Each row has the time, who, what, whose data, a detail (such as a field name or a month), and the IP address where one was recorded (data-transfer exports have none). It never shows a value.

**How to use it:** filter by dates (up to a year), by who, by whose data, and by kind. People's own use of their own data (such as Download my data) is hidden unless you switch them on. Download it as CSV (at most 10,000 rows, 10 downloads an hour, each download recorded in the log). Use it for a periodic review.

**It does not show:** ordinary page views; policy views; retention previews; views of payroll changes; and reads of unmasked data that is not sensitive (the directory, the person page, the pre-joiner detail with personal email and phone, and the exit detail with the interview). It has no device or user agent. It follows the same visibility rules as the Audit log: an HR Admin never sees rows about their own exit, probation or retention.

## 9. Deactivation of leavers

When an exit has been accepted, the person is deactivated by a daily job that runs at 00:30 server time, on the first run after their last working day. Their sessions, reset links and other access are revoked straight after. This happens **even if offboarding was switched off after the exit was accepted**. <!-- code: services/hr-offboarding/exit-deactivation.ts, workers/hr-exit.worker.ts -->

- Only an accepted exit counts. A last working day typed into Users > Edit or a CSV import deactivates nobody.
- The workspace's only active Super Admin is never deactivated this way. HR is told, and the job checks again each day.

## 10. Known limits

**Payroll**

- **Ghost employee.** HR converts a candidate into an employee without a second person. The control is the payroll lock: one person sends the month for approval, a different person with `hr:approve` approves it, and the approval screen lists every new joiner and leaver to check. <!-- code: services/hr-payroll/payroll-lock-flow.ts -->
- **Lock checker's own row.** The checker's own row is in the month they lock, like everyone's. The figures come from attendance and leave, which have their own approvals.
- **Vendor export profiles** (Keka, greytHR, Zoho, RazorpayX) are starting points. Check each against your provider's import template before the first upload. <!-- code: services/hr-payroll/provider-profiles.ts -->
- **A re-open can get stuck.** Nobody whose own figures changed after the lock may approve a re-open. If that is true of every approver, the request waits until someone new gets the role, expires, or is cancelled. <!-- code: services/hr-payroll/payroll-reopen.handler.ts -->
- **The re-open's list of changed people** is fixed when the request is made. People whose figures change later are judged on that list.
- **Re-open notices** follow the HR request notice settings, not the payroll ones.
- **Two internal limits:** a month locked while HR payroll was off keeps an unused lock-request mark, and the cache behind "My payroll days" is limited by count, not size.

**Access and logs**

- **Per-replica limiters.** The limits on exports, reveals and the log's download count per server process, not across replicas.
- **No device or user agent** in the data access log.
- **An HR Admin sees log rows about their own data**, except rows about their own probation, exit and retention requests (those stay hidden from them). So an HR Admin can see that another admin downloaded the HR copy of their record. Decide with counsel whether that is acceptable for your organisation.
- **Unaudited unmasked reads** (section 8).
- **No audit retention period** (section 5).
- **The acceptance IP** is stored on the acknowledgement (no screen shows it) and also sits in the Audit log row, which `hr:view` holders can read.
- **Another person's pending document purge** can be inferred by an HR user without the medical documents key (a 409 answer).

**Documents and policies**

- **Policy acceptance** does not prove the file was opened. The click is the person's statement.
- **Document expiry reminders** are claimed before sending, so a failed one is not sent again.
- **The daily document expiry check** looks at most 5,000 documents a run, and the expiring list shows at most 500.
- **Concurrent uploads** for different people can pass the storage quota. The storage meter counts medical files, which some viewers cannot see.

**Probation and exits**

- **Probation:** shortening an end date onto a submitted interim review makes it count as the final. Changing the default probation length moves every default end date.
- **Exports:** there is no candidate self-export.
- **Deactivation** runs on the server's time zone (section 9).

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

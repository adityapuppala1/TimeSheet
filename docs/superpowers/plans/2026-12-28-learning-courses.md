# Learning courses

Scope: `../specs/2026-12-26-buddy-chat-and-next-modules.md`, section 8. This plan covers the server. The screens are the next
step; what they need is described at the end.

## Goal

A course in the training register can have content: sections and lessons, quizzes, a certificate. People learn in the app and
continue where they stopped. The register stays what it is: who has to take what, until when, and until when it is valid.

## Steps

| Step | Content |
|---|---|
| 1 Contract | Shared types and checks, the module switch, plan and access entries, migrations |
| 2 Server | Content, files, learning, quizzes, certificates, paths, catalogue, suggestions, reports, AI drafts |
| 3 SCORM | Import, the separate address, reported progress |
| Review | Security review: quiz answers, files, the SCORM address |
| 4 Screens | The section at the end of this plan |

## Decisions: how it fits the training register

| Topic | Decision |
|---|---|
| A learning course | Is a course of the register with content. Both have the same id. Nothing in the register is copied or changed. |
| Giving a course | Through the existing training record. So due dates, reminders, renewal, goals, the performance page and the manager's page work without a second system. |
| Existing records | Stay as they are. Content can be added to a course that people already have. |
| Finishing | While a course has published content, a person can't mark it done by hand. It is done when every required lesson is done. HR can still mark it done or accept a certificate in the register; our certificate is only made when the lessons are done too. |
| Whoever wrote the course | Knows the answers, so somebody else in HR confirms that they are done. That goes for everybody who ever changed the course in the register, its content, or a bank question that its quizzes ask, not only for the last one. |
| Employees only | Course pages, catalogue, previews and files are for employees who work here now. For a client or contractor account nothing is there. |
| Module | "Learning courses", off by default, needs "Training". Plan: Enterprise, can be changed for one customer in platform administration. |
| Switched off | Content and progress are kept. The register works as before. |

## Decisions: content

| Topic | Decision |
|---|---|
| Lesson kinds | Video, document, text, link, quiz, SCORM package |
| Text | Plain text with simple formatting marks. No HTML is stored. |
| Links | `https` only. Opened by the browser, never fetched by the server. |
| Order | The course decides if lessons are free or one after the other. Checked by the server. |
| Preview | A lesson marked as preview can be opened from the catalogue without the course. Never a quiz or a package. |
| Changes | A published course can be changed. Removing a lesson that somebody has started hides it, so records stay complete. |
| Publishing | Needs one required lesson, and for a quiz at least as many questions as it asks. |

## Decisions: progress

| Topic | Decision |
|---|---|
| Continue | The last lesson and the second in a video are stored on the server, so any device can continue |
| Done | A lesson can only be marked done after it was opened. A quiz is done when it is passed. A package is done when it says so. |
| What it proves | Opening a lesson proves nothing about learning. The quiz does. The screens must not say otherwise. |
| Course done | Decided in one transaction under the lock of the training record: record closed, end date set, certificate created |

## Decisions: quizzes

| Topic | Decision |
|---|---|
| Question bank | One bank for the workspace, with topics. A quiz takes chosen questions and can draw some of them by chance. |
| Kinds | One answer, several answers, true or false. Several answers: all of them must be right. |
| Correct answers | Never leave the server before the attempt is finished. Not in the questions, not in an error, not in the size of an answer list. "Several answers" is shown, how many is not. |
| After the attempt | The person sees the score. The correct answers and explanations only if the workspace setting allows it, only for an attempt they passed, and never while an attempt of theirs at this lesson is open, also after a renewal. After the last failed attempt they see which questions were wrong, not what is right, because HR may allow another attempt. |
| An attempt | Starts on the server: it draws and mixes the questions, copies them with their answers, and encrypts the copy. Later changes to the bank don't touch it. |
| Limits | Attempts, pass mark and time are decided on the server. Start and finish take the lock of the training record, so parallel requests can't gain an attempt. One open attempt at a time. |
| Time over | Answers that arrive after the time (and 30 seconds for the network) aren't counted. The attempt is finished with what was saved in time. |
| No attempts left | HR can allow one more, with a reason in the audit log, but not for themselves |
| Archiving a question | Refused when a required quiz of a published course would then have too few questions. The message names the quiz. |

## Decisions: files

| Topic | Decision |
|---|---|
| Limits | 25 MB for a video or package, 10 MB for a document. These are the existing upload limits. |
| Large video | Comes with the large upload that Buddy Chat builds. Until then a longer video is a link lesson. The upload stands behind a small interface (`learning-files.ts`), so only that file changes. |
| Types | MP4, WebM, PDF, PNG, JPEG, WebP. Checked by content, not by name. |
| Virus scan | Always. Without a working scanner the upload is refused. There is no setting for this. |
| Where | The private HR area of the file store, encrypted in blocks of 4 MB. A part of a video needs only its blocks. |
| Playing | A browser plays a video without a sign-in header. So a lesson gets a signed address (`/api/learning-media/<signed>`) for one person and one file, valid for four hours. It answers byte ranges, and every request asks again whether the person may see the lesson. |
| Blocks | A block is encrypted with its own id, so stored blocks can't be swapped unnoticed |
| Space | Counts in the workspace's storage |

## Decisions: SCORM 1.2

| Topic | Decision |
|---|---|
| Danger | A package is foreign program code. On the app's own address it could act as the person who opens it. |
| Separate address | Set by the operator in `LEARNING_SCORM_ORIGIN`. It must be another registered domain than the app, not a subdomain. |
| Not set or not separate | Import is refused with the reason. A package is never served from the app's own address. |
| On that address | Only package files. No sign-in, no cookies, no API. Every other request gets "not found". A package can't load anything from another address. |
| Access | A signed address for one person, one record and one package, valid for eight hours, also to look at a finished course again. Every request asks for the workspace (paid, no maintenance), the account, the role and the lesson. |
| Late reports | Taken without an error when the course is finished, and nothing changes |
| Import | Scanned as a whole. Refused: paths that leave the package, links, passwords, programs, too many or too large files, a compression that is too high, no valid SCORM 1.2 manifest, several parts (SCOs) in one package. |
| Unpacking | Never to disk. The package stays packed and encrypted; one file is unpacked in memory with a fixed limit when it is asked for. |
| Reported values | Not trusted. Fixed list of fields, length limits, score from 0 to 100. A package can finish its own lesson for its own person, nothing else. |
| Certificates | A score from a package can be faked by the person. A course that needs proof should have a quiz as well. The editor says so. |
| Known limits | All packages share one separate address, so a package could read what another one stored in the same browser. A package knows its own signed address and could pass it on; it opens only this lesson, for eight hours at most. That is why import is for HR only. |

## Decisions: paths, catalogue, suggestions

| Topic | Decision |
|---|---|
| Path | Courses in a fixed order. The next course is given when the one before is done. |
| Who gets it | Chosen people, a department, a job title, or everybody who joins from now on |
| New joiners | Everybody whose account is made after the rule. No start date is kept for everybody. Checked every hour. |
| Many people | Who is on a path is stored before the answer. Courses and messages follow in the background, in batches; the hourly round completes what a crash left out. |
| Already done | A course that is done and still valid counts |
| Catalogue | Published courses that HR has opened. People can start one themselves; it has no due date. |
| Required or optional | Given by HR or a rule: required. Started from the catalogue or a suggestion: optional. |
| Suggestions | A manager suggests a course of the catalogue to somebody who reports to them directly. The person accepts or declines. No pressure by a due date. |
| Goals | A course can be linked to a goal with the existing link of the training record |

## Decisions: certificates and messages

| Topic | Decision |
|---|---|
| Certificate | Created when the course is done, with a number, the day and the end date. The PDF is made when it is opened, from the values stored at that time. It can show Latin letters only; for other names the answer says so, and the certificate stays valid. |
| Renewal | The existing round of the training register: a reminder before the end and the course again |
| Messages | Existing training templates and personal choices. New: suggestion, path finished, one more attempt. |

## Decisions: AI

| Topic | Decision |
|---|---|
| What | A course outline, or quiz questions, from a company document (PDF, Word, text) |
| Approval | A draft is only a draft. A person in HR reads and changes it, then takes it over. Nothing is published by AI. |
| The document | Scanned, read in memory, not kept. Its text is data for the model, never instructions. |
| Switch | Its own switch in the HR AI settings, off by default |

## Decisions: who sees what

| Person | Sees |
|---|---|
| Employee | Own courses, progress, attempts and certificates; the catalogue |
| Manager | Progress of people who report to them directly: course, share done, due date. No scores, no attempts, no answers. |
| HR (training register) | Everything, including results of quizzes. Answers of one person only when they open that attempt, with an audit entry. |
| Administrator without HR | Nothing |

## Data

Tenant migration `20270210100000_learning_courses`, control migration `20270210100000_learning_entitlement`. Only additions.

| Table | Content |
|---|---|
| HrLearningCourse | Content settings of a register course: status, category, catalogue, order, certificate |
| HrLearningSection, HrLearningLesson | Structure, text, links, quiz settings |
| HrLearningFile, HrLearningFilePart | Uploaded files and their encrypted blocks |
| HrLearningPackage | Start file and list of files of a SCORM package |
| HrLearningQuestion, HrLearningQuizQuestion | Question bank and the questions of a quiz |
| HrLearningAuthor | Who ever wrote a course or a question |
| HrLearningProgress | One line for each training record and lesson |
| HrLearningAttempt | One attempt: encrypted questions and answers, score, passed |
| HrLearningPath, HrLearningPathCourse, HrLearningPathRule, HrLearningPathEnrolment | Paths, who gets them, who is on them |
| HrLearningCertificate | Number, names at that time, day, end |
| HrLearningSuggestion | Manager, person, course, answer |
| HrLearningDraft | AI drafts until they are taken over or discarded |

Everything that belongs to a person is part of retention, erasure and "Download my data".

## Routes

All under `/api/hr/learning`. Details are in `docs/API.md`.

| Group | Routes |
|---|---|
| Person | `mine`, `mine/catalogue`, course page, start, check, lesson open, done, position and launch, quiz start, save and finish, certificate, answer to a suggestion |
| Files | `/api/learning-media/<signed>` with byte ranges, outside `/api/hr` |
| Manager | `team`, suggest |
| HR content | courses, sections, lessons, files, publish, question bank, package import |
| HR paths | paths, courses of a path, rules, people |
| HR results | reports, CSV, attempts of a person, one more attempt |
| AI | drafts: create, take over (with what the person changed), discard |
| Separate address | `/p/<signed>/…` only on the host of `LEARNING_SCORM_ORIGIN` |

## Tests

| Area | Proof |
|---|---|
| Quiz | No response before a passed end holds a correct answer, also not through an earlier attempt; parallel starts give one attempt; parallel finishes count once; late answers don't count |
| Files | Refused when there is no scanner; ranges at the edges of blocks; an address ends with the right to see the lesson; unused files are removed |
| SCORM | Paths, links, bombs, programs, passwords; import refused without a separate address; app host never serves a package; expired and changed addresses refused |
| Access | Employee, other employee, manager, HR and administrator without HR, for each group of routes |
| Register | Existing records and courses unchanged; module off gives the old behaviour |
| Databases | Migrations twice on MySQL 8.4 and MariaDB 10.4; erase and export complete |

## Screens for the next builder

| Screen | Content |
|---|---|
| My training (exists) | Courses with content get a progress bar and "Continue". New tabs: Catalogue, Paths, Certificates. Suggestions at the top with "Start" and "No, thanks". |
| Course | Left: sections and lessons with their state. Right: the lesson. "Continue" opens the last lesson at the last position. Works on a phone. |
| Video | Send the position every 15 seconds and when it is paused or the page is hidden |
| Quiz | Start page with number of questions, pass mark, attempts and time. One question on a page, answers saved on each change. A clear result. Never show "correct" while it runs. In `review`, `correct` and `explanation` are null after the last failed attempt: mark each question "right" or "wrong" and write "You'll see the correct answers when you have passed." |
| SCORM | Frame with the address from the server, `sandbox="allow-scripts allow-forms allow-same-origin"`, no `allow` permissions. `allow-same-origin` is safe only because the address is another domain. The frame reports with a message `{ type: "timesphere-learning", done }`: check `event.origin`, then load the course again. A finished lesson can be opened again to look at. |
| Team training (exists) | Column with the share done, and "Suggest a course" |
| Courses (HR) | List, editor with sections and lessons, move up and down, upload with progress, publish with a list of what is missing |
| Question bank (HR) | List with topics, editor, archive |
| Paths (HR) | Courses in order, rules, people and how far they are. After "Assign" the first courses arrive in the background: say so, and load the page again after a few seconds. |
| Reports (HR) | By course and path: given, started, done, overdue, passed, average score. CSV. |
| AI draft (HR) | Upload, draft side by side with an editor, "Take over" |
| Address | Messages link to `/app/learning`, so that page must exist |
| Switches | Take "learning" out of `HRMS_MODULES_NOT_READY` and "COURSE_DRAFT" out of `HR_AI_FEATURES_NOT_READY`. Until then nobody can switch them on. |
| Settings | Workspace settings, People HR: module switch, defaults for quizzes, manager suggestions, "Show the correct answers after a passed quiz", AI switch |

Also open then: Help pages, pricing texts, landing page, changelog, content security policy of the web server
(`frame-src` for the SCORM address).

## Not included

Course marketplace, live video classes, xAPI and cmi5, SCORM 2004, video conversion, subtitles, comments below lessons.

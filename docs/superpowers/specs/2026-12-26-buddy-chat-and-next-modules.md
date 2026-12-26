# Buddy Chat, payroll, learning, benefits and mobile: research and plan

Date: 2026-12-26. **Status: APPROVED by the owner on 2026-12-26 with all six recommendations. Not built yet.**

Building starts only after the current HRMS work is finished and released, and the mockups are approved.

The technical design is in `2026-12-26-buddy-chat-architecture.md`. Where the two differ, that file is right.

## 1. Summary

| Module | Recommendation |
|---|---|
| Buddy Chat | Build first. Team and Enterprise plans, off until switched on. Encrypted in storage and in transit, with searchable messages. A separate end-to-end encrypted "Private chat" comes later. |
| Mobile, step 1 | Make the web app installable, with push notifications. Chat needs this. |
| Learning courses | Extend the training register with lessons, videos, quizzes and certificates. |
| Benefits | Plans, enrolment, family members and insurer files. No insurance sales. |
| Salary and tax | Build an Indian payroll engine, checked by a payroll professional, and run it beside the current provider for two months first. |
| Mobile, step 2 | Android and iPhone store apps for employee tasks, reusing the web code. |

This changes two earlier decisions: "no tax, PF, ESI or payslip calculation" (`2026-12-25-ats-hrms-design.md`, section
7) and "no native mobile app" (`ROADMAP.md`).

Section 10 lists the six decisions, all approved as recommended.

## 2. What the app already has

| Needed | Today |
|---|---|
| File storage, virus scan, storage limits | Built. Uploads are limited to 25 MB per file. |
| Encryption of sensitive text | Built for HR data, with keys that can be replaced |
| Rich text and mentions | Built (TipTap) |
| Notifications, email templates, retention, legal hold, erasure | Built |
| Plan, workspace and role controls | Built (Roles & access, Modules by plan) |
| Instant delivery to the browser | **Missing.** The app deliberately has no live connection; pages ask the server again on a timer. |
| Push notifications, installable app | **Missing** |
| Pay records, pay reviews, monthly lock, payroll export | Built. Nothing is calculated. |
| Training register, sessions, rules, certificates | Built. No course content. |

"Chat" already means other things in the app: Ask AI, and the "Chat integrations" settings tab for outside chat tools.
The new module is always called **Buddy Chat** on screen and `buddy-*` in code.

## 3. Buddy Chat: what people get

### 3.1 Features

| Area | First release | Later release |
|---|---|---|
| Messages | Text, emoji, mentions, replies, threads, reactions, edit, delete, forward, drafts | Scheduled messages, polls, voice notes |
| Rich text | Bold, italic, lists, quotes, links, code, checklists | Tables |
| Media | Images with a full-screen viewer, video playback, documents, several files at once, drag and drop, paste | Video conversion for formats some browsers cannot play |
| People | Add buddy, accept or decline, block, favourites, online status | Profile card with shift and time zone |
| Groups | Name, picture, description, owners, members, leave, mute, archive | Project groups that follow project membership |
| Finding things | Search by words, person, group, date, file type and "has link" | Saved searches |
| Library | Every image, video, document, link and pinned message in a chat, in one panel | A workspace library across your chats |
| Expression | Emoji picker, animated reactions, a TimeSphere sticker set | Workspace's own emoji |
| Reading state | Unread counts, "new messages" line, read receipts, typing indicator | Remind me about this message |

"Library" is read here as the shared files, media and links of a chat. Correct this if you meant something else.

**Left out:** voice and video calls, chat with people outside the workspace, and GIF services. GIF services would send
employees' searches to another company.

### 3.2 What makes it better than a separate chat app

Slack and Zoho Cliq do not know a company's TimeSphere data. Buddy Chat can:

- Turn a message into a ticket, with a link back to the message.
- Show a card when someone pastes a TimeSphere link. Each reader sees only what they may open.
- Show "On leave until Monday" or "Shift ended" beside a name, without giving the leave type.
- Hold back notifications outside a person's working hours, unless they choose otherwise.
- Create a group for a project, a department or a set of new joiners in one step.

### 3.3 Screens

```
+----------+---------------------+--------------------------------------+------------------+
| App menu | Buddy Chat  [+ New] | Launch team            [search] [...] | Details          |
|          | [Search chats     ] | 12 members, 4 online                 | Members          |
|          | Favourites          |--------------------------------------| Library          |
|          |  Asha            2  |          -- New messages --          |  Images  Videos  |
|          | Groups              | Asha  10:42                          |  Files   Links   |
|          |  Launch team     5  | Final banner is ready                | Pinned           |
|          | Direct              | [ image ]  [ image ]                 | Notifications    |
|          |  Ravi   On leave    |  (thumbs up 3)  2 replies            |                  |
|          | Requests         1  |--------------------------------------|                  |
|          |                     | [+] Write a message...  [emoji][Send]|                  |
+----------+---------------------+--------------------------------------+------------------+
```

- **Large screens:** three panes. The details pane can be closed.
- **Tablets:** two panes. Details slide over the chat.
- **Phones:** one pane at a time, with the message box fixed above the keyboard.
- **Anywhere in the app:** an unread badge in the top bar opens a small chat window, so nobody has to leave a ticket to
  answer.
- **Consistency:** the same cards, tables, dialogs, buttons, colours, dark mode and empty states as the rest of the app.
- **Motion:** a sent message rises into place, reactions pop, typing dots pulse and the image viewer grows from the
  picture. All of it is short, and switched off for people who ask for less motion.
- **Accessibility:** full keyboard use, screen reader announcements for new messages, 44px touch targets and picture
  descriptions.

### 3.4 Main workflows

1. **Add a buddy:** search a colleague, send a request, they accept, the chat opens. The administrator chooses whether a
   request is needed at all.
2. **Create a group:** pick people, name it, add a picture, choose who may post and who may add members.
3. **Send a file:** drop it in, see the progress, add a caption, send. Others see it only after the virus scan passes.
4. **Find something:** search, filter, and jump to the message in its place in the chat.
5. **Report a message:** choose a reason. The chosen reviewers see the message and a few before it, and nothing else.
6. **Leave the company:** access ends with the account. The person's name stays on their messages until the retention
   period or an approved erasure removes them.

## 4. Buddy Chat: security and encryption

### 4.1 The choice

Full end-to-end encryption means the server can never read a message. It also means the server cannot search, scan
files, show previews, summarise, or produce records for an investigation.

Large products make the same trade. Microsoft Teams offers end-to-end encryption for calls and some meetings, not for
chat, and turns off recording and transcription when it is on. Slack offers customer-controlled keys rather than
end-to-end encryption.

| Option | Good | Bad |
|---|---|---|
| **A. Encrypted by the server, with separate keys for each chat** | Search, scanning, retention, reports, AI and new devices all work | Someone with full control of the server and its keys could read messages |
| **B. End-to-end for everything** | The server cannot read messages | No server search, scan, AI or investigation records. Losing every device loses the history. |
| **C. A for everything, plus a separate Private chat with B** | Each chat uses the right level, and the screen says which | More to build and explain |

**Recommended: C, with A first and Private chat as its own later phase.** The screen must never call option A
"end-to-end".

Private chat waits for two reasons. The TypeScript library for the open group-encryption standard (MLS) advises an
independent security review before serious use. And in any browser app the server delivers the code, so the promise is
weaker than in an installed app. It would start with one-to-one chats and be off by default.

### 4.2 Protection in the first release

- Every message and file is encrypted in storage. Each chat has its own key, protected by the workspace's master key.
- Membership is checked on the server for every message, file, search and live update. Removing someone cuts their live
  connection.
- File links work only for signed-in members of that chat.
- Files are checked by content, not name, and scanned before others see them. Location data is removed from photos.
- **Administrators cannot read chats, and neither can the platform team through the app.**
- An investigation needs a reason, two approvers, named chats and dates. Every view is logged. This is off by default.
- Push notifications say "New message from Asha" without the text, unless the person chooses to show it.
- Sending is rate limited, and web link previews are off by default.
- Logs and audit entries never contain message text.

### 4.3 Searching encrypted messages

Normal database search needs readable text. Instead, each word is stored as a scrambled code that only the server's key
can produce, separately for each chat. Search scrambles the typed word and looks for the match.

This finds whole words and word beginnings. It does not correct spelling. Someone with a copy of the database could see
that a code repeats in a chat, but not the word. Speed and storage must be measured in a small trial before the rest is
built, including with Indian languages.

## 5. Buddy Chat: how it is built

### 5.1 Live delivery

| Option | Verdict |
|---|---|
| Ask the server every few seconds | Matches today's design, but feels slow and loads the server |
| **Live stream to the browser (SSE), normal requests for sending** | **Recommended.** Works through the existing web server and sign-in, and reconnects simply |
| WebSocket | More capable, but adds a second connection type to secure. Only needed for calls. |

- The database is always the source of truth. Messages are numbered within each chat, so a browser that reconnects asks
  for everything after the last number it has.
- With one API server nothing new is installed. With several, they need a way to tell each other about new messages.
  They check the database about once a second, and Redis can be added as an option for large installations.
- All tabs of one browser share one connection. Otherwise about six open tabs could block the app.
- If the live connection fails, chat falls back to checking every few seconds and says so.
- The web server settings need a longer timeout and no buffering for this one address, in Docker and Helm.

### 5.2 Files and video

- Large files upload in parts and continue after a lost connection. The limit is 100 MB per
  file, which the workspace administrator can change. Every file is scanned before anyone else sees it.
- Files are encrypted in blocks, so a video can be played from any point without loading all of it.
- Videos play as uploaded, which covers common MP4 and WebM files. Some iPhone recordings may not play in every browser;
  those show a download button. Automatic conversion is a later option because it needs extra software and processing.
- Chat files count towards the workspace storage limit, with their own maximum.

### 5.3 Data

All new tables. No existing table is changed except the plan and settings records.

| Table | Holds |
|---|---|
| `BuddyChat`, `BuddyChatMember` | The chat, its key, members, roles, mute, last read message |
| `BuddyMessage`, `BuddyReaction` | Encrypted message, number in the chat, reply and thread links, edits, reactions |
| `BuddyFile`, `BuddyLink` | Encrypted files, small pictures, scan state, links for the library |
| `BuddySearchWord` | Scrambled words for search |
| `BuddyContact` | Buddy requests, buddies, blocks |
| `BuddySaved`, `BuddyDraft` | Saved messages and drafts |
| `BuddyReport`, `BuddyReview` | Reported messages and approved investigations |
| `BuddyChatSettings` | The workspace's choices |

### 5.4 Who controls what

A person can use Buddy Chat only when the plan, the workspace switch and their role all allow it.

| Where | Controls |
|---|---|
| **Platform admin** | Buddy Chat by plan (Team and Enterprise; Starter never), groups, file sharing, Private chat, AI help, maximum file size and storage, exceptions for one workspace |
| **Workspace settings, new "Buddy Chat" tab** | See the next table |
| **Roles & access tab** | Buddy Chat, creating groups, sending files, using AI help, for each role |

| Section of the new tab | Choices |
|---|---|
| General | On or off; who may use it (people tagged as employees, or every active account) |
| People and groups | Message anyone, or buddies only; who may create groups; largest group size |
| Messages | Time allowed to edit or delete; read receipts; online status; polls |
| Files and links | Allowed types, sizes, video, link previews, blocked sites |
| Privacy and records | How long to keep messages and files; Private chat; investigations and their approvers |
| Safety | Who reviews reports; blocked words; sending limits |
| Notifications | Quiet hours, push text, email about missed mentions |
| AI help | Each AI feature separately |
| Usage | Active people, messages and storage, as totals only |

When a plan or switch is turned off, sending stops and people can still read their history. Nothing is deleted.

### 5.5 AI help

All off by default, used only when a person asks, and only on chats that person can read:

- Summarise what I missed, with a link to each source message
- Improve or shorten my draft
- Translate a message
- Draft a ticket from a discussion

AI never reads Private chats, never watches for mood or behaviour, never reports on people, and never sends a message.

### 5.6 Keeping the working app safe

- Everything is new and behind a switch that is off. With it off, no live connection opens and no menu item appears.
- Existing notifications stay as they are.
- Each phase runs the full tests, plus tests that try to read other people's chats.
- A load test (proposed: 500 people connected, 50 messages a second) must pass before release, with ticket and timesheet
  pages no slower than before.

## 6. Mobile

| Option | Verdict |
|---|---|
| **Installable web app** | **Step 1.** Works on Android, iPhone and desktop, with push notifications. On iPhone, people must add it to the Home Screen first. |
| **Store apps that reuse the web code (Capacitor)** | **Step 2.** Adds app stores, fingerprint or face unlock, camera and dependable push |
| React Native | Better native feel, but every screen is written twice |

- The store app covers employee tasks: chat, attendance, leave, timesheets, approvals, payslips, tasks and policies.
  Administration stays on the web.
- **Risk:** Apple rejects apps that are only a repackaged website. The app needs its own navigation, offline viewing,
  biometric unlock and camera use from the start.
- Apple also requires reporting and blocking for apps with user content. Buddy Chat has both.
- You would need paid Apple and Google developer accounts. iPhone builds need a Mac or a cloud build service.

## 7. Salary and tax (India)

### 7.1 Approach

| Option | Verdict |
|---|---|
| Keep exporting to a payroll provider | Safest, and it stays available |
| Connect to a provider's calculation service | Less to build, but adds cost and sends pay data outside |
| **Build our own engine** | **Recommended if you want payroll as a selling point.** It is the largest and riskiest module here. |

### 7.2 What it does

- **Set-up:** salary structures, company registrations, work states, pay calendar
- **Monthly run:** locked attendance and leave feed in; earnings, unpaid days, arrears, bonuses, expenses and recoveries
- **Deductions:** PF, ESI, professional tax, labour welfare fund, income tax under both tax regimes, loans
- **Employee side:** payslips, tax declaration, proof upload, comparison of both tax regimes
- **Outputs:** PF and ESI files, tax statement data, annual certificate data, bank payment file, accounting journal
- **Exit:** final settlement, gratuity, leave encashment

**Controls:** one person prepares and another approves. An approved month cannot be edited; corrections go into the next
month. A check lists everyone whose pay changed unusually, with the reason.

**Not included:** moving money, filing returns for the customer, tax advice, and AI in any calculation.

### 7.3 Rules change often

These were found in research. Most come from payroll websites, so each must be confirmed in the official text before use.

| Rule | Finding | Source type |
|---|---|---|
| Final wages | Due within two working days of leaving | Labour Ministry |
| Gratuity, fixed-term staff | Eligible after one year | Labour Ministry |
| Labour Codes | In force from 21 November 2025; central rules from 8 May 2026; many states still in draft in August 2026 | Law and payroll sites |
| Wage definition | Excluded items above 50% of total pay are added back to wages | Law and payroll sites |
| PF wage ceiling | Reported to have gone from 15,000 to 25,000 rupees on 17 September 2026, in the middle of a month | Payroll sites |
| ESI wage ceiling | Reported unchanged at 21,000 rupees | Payroll sites |
| Income tax | New Act from 1 April 2026; salary forms reported as 130 and 138 in place of 16 and 24Q | Tax sites |

So rates are never written into the program. Each is a dated entry with its official source, approved before use, and a
month can contain two rates.

**Also check in the app today:** offers and pay records warn when basic pay is under 50%. The rule seems to add the
excess back to wages rather than require 50% basic pay, so the wording of that warning should be reviewed.

### 7.4 Conditions before real use

1. A chartered accountant or payroll specialist approves the rules and a set of worked examples.
2. Two months run beside the customer's current provider, with every difference explained.
3. Start with a few states. Unsupported states are refused, never estimated.

## 8. Learning courses

Extends the training register; existing records stay.

- **Courses:** sections and lessons made of video, documents, text and links, with a preview
- **Progress:** continue where you stopped, on any device
- **Quizzes:** question bank, pass mark, limited attempts, random order
- **Paths:** several courses in order, by job, department or for new joiners
- **Certificates:** created automatically, with an expiry date and renewal reminder
- **Discovery:** catalogue, search, required and optional courses, manager suggestions, links to goals
- **Import:** SCORM 1.2 packages, the format sources describe as the safest for compatibility. Packages contain program
  code, so they must run in an isolated address with no access to the app.
- **AI:** drafts lesson outlines and quiz questions from a company document; a person approves them

Not included: a course marketplace, live video classes, and newer formats (xAPI, cmi5) until a customer needs them.

## 9. Benefits

- **Plans:** health, accident and life cover, retirement savings, allowances and wellness, with documents and costs
- **Eligibility:** by grade, department, location, employment type and length of service
- **Enrolment:** a yearly window, new joiner window and life events such as marriage or a birth
- **Family and nominees:** encrypted, visible only to the person and benefits staff
- **Employee page:** what I have, what it costs, who is covered, insurance card, how to claim
- **Insurer files:** monthly list of people added, changed and removed
- **Payroll link:** approved deductions and allowances go into the monthly run or the existing export

Not included: selling or advising on insurance, processing claims, and storing medical details. A direct connection to
an insurer or broker can use the existing connections framework once a customer names one.

## 10. Decisions, approved 2026-12-26

| # | Decision | Approved |
|---|---|---|
| 1 | Encryption | Option C: encrypted and searchable chat first, end-to-end Private chat later |
| 2 | Who can use Buddy Chat, and must they be buddies first? | People tagged as employees; anyone can message anyone; the administrator can require buddies |
| 3 | How long to keep messages | One year, changeable from 30 days to forever |
| 4 | Investigations | Available but off, with two approvers and a full log |
| 5 | Salary and tax | Build it, after you name a payroll professional and the first states. Otherwise keep the export. |
| 6 | Mobile | Installable app first, then store apps with Capacitor |

## 11. Order and time

Before any of this: finish the current HRMS checks and release them, so that this work starts from a saved version.

Times are my building and testing time. They are rough, based on phase 3 of the HRMS programme, which took 2 h 32 min.

| Phase | Contents | Estimate |
|---|---|---|
| 0 | Mockups of all Buddy Chat screens and the settings tab, for approval | 1 to 2 h |
| 1 | Trial of live delivery and encrypted search, then the foundation: keys, plan, settings, access | 3 to 4 h |
| 2 | One-to-one chat, buddies, groups, rich text, emoji, reactions, unread, live updates | 3 to 5 h |
| 3 | Images, video, documents, viewer, library, search | 3 to 5 h |
| 4 | Threads, reports, investigations, retention, erasure, TimeSphere cards and tickets, AI help | 3 to 5 h |
| 5 | Installable app, push, security review, load test | 2 to 4 h |
| 6 | Learning courses | 3 to 5 h |
| 7 | Benefits | 2 to 4 h |
| 8 | Salary and tax, in three parts: set-up and calculation, tax and declarations, outputs and exits | 9 to 14 h |
| 9 | Store apps | 4 to 6 h |
| 10 | Private end-to-end chat | 3 to 5 h |

Total: about 36 to 59 hours, given in stages with a status after each.

**Waiting time outside my control:** the payroll professional's review, two months of side-by-side payroll, app store
accounts and reviews, and the independent security review for Private chat.

Every phase includes Help pages, email templates where needed, tests, phone layouts and dark mode.

## 12. Main risks

| Risk | Answer |
|---|---|
| Someone reads a chat they should not | One membership check used everywhere, tests that try to break it, security review |
| Losing the encryption key loses all messages | Key backup check before Buddy Chat can be switched on, as for HR data |
| Chat slows the rest of the app | Load test, limits, and one switch to turn it off |
| Chat fills the storage | Separate maximum, early warnings, retention |
| Wrong pay or tax | Section 7.4 conditions |
| Apple refuses the app | Real phone features from the start; the installable web app keeps working |
| Privacy law | Most duties under India's data protection rules apply from about May 2027. Chat and benefits go into the privacy notice, retention and "Download my data". |

## 13. Sources

Chat and encryption: [Teams end-to-end encryption](https://learn.microsoft.com/en-us/microsoftteams/teams-end-to-end-encryption),
[Slack key management](https://slack.com/enterprise-key-management),
[Slack search](https://slack.com/help/articles/202528808-Search-in-Slack),
[ts-mls](https://cdn.jsdelivr.net/npm/ts-mls@1.6.2/README.md),
[MLS standard](https://rfc-editor.org/rfc/rfc9420),
[encrypted messaging and records](https://www.consilio.com/blog/encrypted-ephemeral-messaging-the-ediscovery-risk-youre-underestimating),
[SSE compared](https://websocket.org/comparisons/sse/)

Mobile: [Apple review guidelines](https://developer.apple.com/app-store/review/guidelines/),
[Web Push on iPhone](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados),
[PWA, Capacitor and native](https://ourcodeworld.com/articles/read/3646/pwa-vs-capacitor-vs-native-2026)

Payroll: [Code on Wages](https://www.labour.gov.in/static/uploads/2025/06/c328da14bbb15fc4ad571dc33e7a4ab3.pdf),
[Labour Codes FAQ](https://www.labour.gov.in/static/uploads/2026/11/da640b1558a315e81e22ce5ac12f463f.pdf),
[central rules](https://accessfinancial.com/india-labour-codes-central-rules-2026/),
[50% wage rule](https://ksandk.com/labour-employment/50-wage-rule-labour-codes-salary-pf-gratuity/),
[PF ceiling](https://www.corplawupdates.in/updates/epfo-wage-ceiling-rs-25000-cabinet-approval-2026),
[salary tax](https://www.fundraksha.com/payroll/tds-on-salary),
[professional tax](https://www.greythr.com/wiki/acts/professional-tax-india/)

Learning, benefits and privacy: [course formats](https://www.learnsignal.com/blog/scorm-xapi-cmi5-elearning-standards-buyers-guide/),
[benefits integrations](https://www.pazcare.com/solutions/enterprise),
[data protection rules](https://www.india-briefing.com/news/dpdp-rules-2025-india-data-protection-law-compliance-40769.html/)

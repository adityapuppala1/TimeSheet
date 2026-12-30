# Buddy Chat: investigations, cards and AI help

Design: `../specs/2026-12-26-buddy-chat-and-next-modules.md` (3.2, 4.2, 5.4, 5.5, decision 4 of section 10) and
`../specs/2026-12-26-buddy-chat-architecture.md`, which wins where the two differ. Before this:
`2026-12-27-buddy-chat-messaging.md`, `2026-12-27-buddy-chat-search-reports.md` and `2026-12-27-buddy-chat-files.md`, whose decisions
stay valid.

This is a plan. Nothing in it is built. Decisions marked **(mine)** were made while writing the plan, each with its reason; the others
come from the design, the approved mockups or the code. Names of files, functions and tables were read in the code, except where the
text says "new".

## Goal

| Part | Result |
|---|---|
| A. Investigations | A controlled way to read named chats for a serious complaint or a legal request. Two approvers, an end date, a log of every view. Off by default. |
| B. Cards and tickets | A TimeSphere link in a chat becomes a card that shows each viewer only what that viewer may open. A message can become a ticket. |
| C. AI help | Four helpers that run only when a person asks, only on a chat that person can read, and never send anything. Off by default. |

Each part is built, reviewed and merged by itself. No part needs another one, except that "Suggested from the discussion" in the ticket
form (C) uses the form of B.

## Not in this step

- Private chat, project groups and polls.
- Export or download of an investigation, search inside it, reading live, and a printed report.
- Any way for the platform team to read chats, or to start or approve an investigation.
- AI on files, pictures or their names; AI on reports, investigations or Private chats; AI that watches, scores or reports on people.
- A Buddy Chat tool for Ask AI, the agents or MCP.
- Cards for HR, pay, leave, timesheet, hiring or report pages, and previews of outside web pages.

## Where the Private chat boundary sits

All three parts ask the same question first, and it is an allow-list, not a block-list.

| Topic | Decision |
|---|---|
| The rule | New `SERVER_READABLE_KINDS = ["DIRECT", "GROUP"]` and `serverMayRead(chat)` in `services/buddy/access.ts`. An unknown `BuddyChat.kind` is refused. **(mine: a new kind is then closed until somebody opens it on purpose)** |
| Who asks it | The investigation door (A), the source reader of AI help (C), "Make a ticket" with AI (C), and the job that fills the search table |
| Second wall | A Private chat will have no key on the server, so there is nothing to open. `accessOf` already gives no access where `wrappedKey` is null. |
| Cards (B) | A Private chat may show cards only if the browser asks for them; the server never finds links in message text. That works the same for both kinds. |
| Settings text | "Investigations and AI help never cover Private chats." Normal chats are never called end-to-end encrypted. |
| Test | A chat row of kind `PRIVATE`, once with and once without a key, is refused by A, C and the search job |

---

# Part A. Investigations

## A1. What the design fixes

- A reason, two approvers, named chats and dates. Every view is logged. Off by default (4.2, decision 4).
- Administrators cannot read chats in any other way. Neither can the platform team through the app.
- Mockups: tabs Reports and Investigations on "Buddy Chat safety"; button "New request"; the columns Request, Chats and dates, Approvals,
  State; "access ends after 14 days"; a "Viewing log"; the switch and "Approvers" in Settings, "Privacy and records".
- The settings `investigationsEnabled` and `investigationApproverIds` (at least two when on, at most 20) exist, and are locked by
  `BUDDY_NOT_READY` and `BUDDY_PLAN_LATER`.

## A2. Decisions: who does what

| Topic | Decision |
|---|---|
| Who may ask | An active super admin, or a chosen approver, with an Employee account. **(mine: the mockup shows an HR partner asking; the approver list is the only existing way to name such a person)** |
| Who may approve | People in `investigationApproverIds` who are active and have an Employee account. Being a super admin is not enough. |
| Two people | Two different approvers, neither of them the person who asked. An approver who asks needs two others. |
| Who reads | Only the person who asked. Approving does not let anybody read. **(mine: fewest readers; the mockup's log shows the requester reading)** |
| Agents, clients, vendors, system accounts | Never, in any role (same test as `reports/reviewers.ts`) |
| A person involved | Nobody who is or was a member of a named chat, or who is named in the request, may ask, approve, read, or see that the request exists. This includes super admins. |
| Is asking about yourself refused? | Yes: "You can't ask for a chat you take part in." This tells the asker nothing new. |
| An approver who is involved | Does not see the request and is not told. The asker is **not** told that an approver dropped out, because that would show who is in a group. Settings and the form say: "Choose at least four approvers. People who take part in a chat can't decide about it, and they don't see the request." Fewer than two left: the request lapses. |
| Refusing | One refusal by an approver closes the request, with a reason **(mine: a second approver must not be able to outvote a refusal silently; the asker can ask again, which everybody sees)** |
| Stopping early | The asker, any approver who can see it, or any super admin who is not involved. At once. |

### Approvers who are chosen for the purpose

One super admin could put two willing people on the list and then ask. This is the weakest point of the feature, so:

| Topic | Decision |
|---|---|
| A record | New table `BuddyInvestigationApprover`: who is an approver, since when, chosen by whom. `writeSettings` keeps it in step with the setting in the same transaction. |
| Waiting time | An approver counts three full days after being chosen, and never for a request made before that. Leaving the list ends it at once. **(mine: long enough for the others to notice, short enough for real use)** |
| Others are told | A change of the list, and switching investigations on or off, sends a notice to all super admins and to all old and new approvers |
| Shown | An approval shows "Approver since 3 Oct, chosen by ..." to everybody who can see the request |
| Sign-in reset by somebody else | An approver with `User.signInResetByOtherAt` set after they became an approver, or an asker with it set after they asked, cannot approve or read. The person has to be chosen again, or ask again. **(mine: otherwise an administrator could reset a password and approve as that person; the same idea as `hr-private-cases/committee.ts`)** |
| What remains | An administrator who controls three real accounts for three days can still misuse this. It cannot be stopped by software in a workspace that one person controls. It leaves notices and a log that cannot be edited in the app. The manual says so. |

## A3. Decisions: the request and its limits

| Topic | Decision |
|---|---|
| Content | A title or reference (up to 120 characters), a reason (20 to 2,000 characters), 1 to 5 chats, first and last day, and how many days of access (1 to 14, 14 at first) |
| Dates | At most 92 days, all in the past. The last day ends at the time of the request if it is today: messages written later are never covered. **(mine: an investigation looks at what happened, it does not listen in)** |
| Naming a direct chat | By its two people, one of whom may have left |
| Naming a group | By its exact name and one person who is or was in it. The server decrypts only that person's group names to compare them. **(mine: see conflict 1; a list of all groups would show every group to every super admin)** |
| Not found, or two groups with that name | Nothing is said when asking. After the second approval the chat's line says "No chat was found" or "More than one group has this name", and nothing opens. A request never works as a way to test who talks to whom. |
| No chats | The person who asked must name them. "All chats of a person" is not possible. |
| Requests a person can make | 5 a day (`limits.ts`), each visible to the approvers |
| Changing it | There is no route to change a request. More chats, other dates or more days need a new request with two new approvals. |
| Waiting | A request that is not decided within 14 days lapses |
| Access | Begins with the second approval and ends after the chosen days, by the clock of the database (`UTC_TIMESTAMP(3)`), not of the app server. It is asked in the same query that writes the log. |
| States | `WAITING`, `APPROVED`, `REFUSED`, `STOPPED`, `LAPSED`. "Closed" is not stored for the end of access: it is worked out from `accessEndsAt`, so a job that did not run cannot leave access open. |

### Seal of the scope

Rows can be changed by mistake, by new code or in the database. So the approved scope is also sealed:

- The request gets its own key, wrapped by the workspace key, as reports do (`sealReportKey`; new functions with their own label in
  `utils/buddy-crypto.ts`, so that a report key never opens an investigation).
- Reason, title, group names and notes are sealed with it. So is a canonical record of the scope: request id, asker, chat ids, first and
  last moment, days of access.
- Each approval seals the hash of that record with the approver's id. An approval is sent with the hash the approver was shown; a
  different one gives 409 "This request looks different now. Open it again."
- Every opening opens the sealed scope and both approvals and compares them with the rows. A difference: nothing is shown, a `SCOPE_WRONG`
  entry is written and the super admins are told.

## A4. Decisions: reading

| Topic | Decision |
|---|---|
| A second door | New folder `services/buddy/investigations/` with its own type `InvestigationAccess`. It is never a `BuddyAccess`, so it cannot be given to sending, searching, live updates, AI or cards. The comment at the top of `access.ts` ("There is no other way in") must name this one exception. |
| What is shown | Messages of the named chats inside the dates: sender, time, the newest text, replies, reactions, and the list of people who were in the chat during those dates |
| Edited and deleted messages | "Edited" with the newest text; "Deleted" without text. The content is gone on the server too, and no older text is kept. |
| Files | Shown by name and size with the message. Opening one is a separate view with its own entry, through `openPiece` of the files work, as `reports/files.ts` does it. Only files that passed the check, and only until the message or file was deleted. |
| Pages | 50 messages. No jump to outside the dates; a reply to an older message shows "Outside the dates". |
| Log first | One short transaction asks for state, end, scope, people and switches, writes the entry, and ends. Only then are texts read and sent. If the entry cannot be written, nothing is shown. |
| After reading | The end of access is asked again just before the answer is sent |
| Never | No live stream, no read marks, no "typing", no unread counts, no search, no AI, no copy-all, no export. The page sends `Cache-Control: no-store`, and the web app keeps it out of its stores and clears it when the page closes. |
| Copying | A person who may read can copy text or take a picture of the screen. The page says "What you open is logged", and the plan does not claim more. |

## A5. Decisions: keeping what is being looked at

| Topic | Decision |
|---|---|
| Hold | From the second approval until access ends, the named chats count as held: nobody edits or deletes, the nightly job deletes nothing, and nobody in them can be erased. `isHeld` in `hold.ts` gets a second condition; everything that asks it follows. |
| Not from the request | One person alone must not be able to freeze chats. If messages may disappear before the approvals, HR retention's existing "Put on hold" is the tool; the form says so to people who may use it. |
| Nobody is told | As for a legal hold today: the refusal text for editing stays the same, so a member cannot tell the two apart |
| Text for HR | `HR_RETENTION_BLOCKER_TEXT.CHAT_HELD` says "because of somebody else's record". It becomes "This person took part in a chat that is on hold. Try again when the hold has ended." |

## A6. Decisions: who learns of it

| Topic | Decision |
|---|---|
| Everybody | While the switch is on, Buddy Chat's notice (the "Who can read this" line in the chat's details, and the help page) says: "In a serious case, named chats can be read for an investigation. Two people must approve, and every view is logged." Being told in general is not optional. |
| The people in the chat | Not told individually, during or after. **(mine, needs the owner: question 1)** |
| The asker, the approvers and super admins who are not involved | See the request, the approvals, the state and the full viewing log. This is the outcome that the design shows. |
| Closing note | The asker writes one when the work is done ("What was found and what happens next", up to 2,000 characters, sealed). It cannot be changed. A reminder is sent once, on the day access ends. |
| Involved people | 404 for the request, not in any list or number. This also covers super admins. |
| Totals | The list never says "some requests are hidden from you" **(mine: that sentence would warn the person concerned)** |

## A7. Data model

Tenant migration `20270320100000_buddy_chat_investigations`, additive only.

| Table | Columns |
|---|---|
| `BuddyInvestigation` | `id` (uuid), `askedById`, `state`, `wrappedKey`, `detailsEnc` (title, reason), `scopeEnc`, `scopeHash`, `fromAt`, `toAt`, `days`, `createdAt`, `lapsesAt`, `approvedAt?`, `accessEndsAt?`, `endedAt?`, `endedById?`, `closingEnc?`, `remindedAt?` |
| `BuddyInvestigationChat` | `investigationId`, `position`, `chatId?` (null: not found), `result` (`FOUND`, `NONE`, `SEVERAL`), `namedEnc` (as it was named). Unique by position; index on `chatId`. |
| `BuddyInvestigationPerson` | `investigationId`, `userId`: the people named in the request, for the "involved" question. Unique together; index on `userId`. |
| `BuddyInvestigationApproval` | `investigationId`, `approverId`, `decision` (`APPROVED`, `REFUSED`), `sealEnc`, `noteEnc?`, `at`. **Unique (`investigationId`, `approverId`)**: the database itself refuses the same person twice. |
| `BuddyInvestigationEvent` | `id` bigint, `investigationId`, `what` (`ASKED`, `APPROVED`, `REFUSED`, `OPENED_CHAT`, `OPENED_FILE`, `STOPPED`, `CLOSED`, `SCOPE_WRONG`), `byId`, `position?`, `fromSeq?`, `toSeq?`, `messages?`, `fileId?`, `at`. Only ever added to. |
| `BuddyInvestigationApprover` | `userId` (key), `since`, `chosenById` |

- All `...Enc` columns and `wrappedKey` go into `TENANT_CLIENT_OMIT` (`config/prisma.ts`).
- Moments are `DateTime(3)`, ids and states are plain columns, texts are `Blob`. No JSON columns, no functional indexes and no `CHECK`
  that MariaDB 10.4 and MySQL 8.4 treat differently.
- `chatId` has no foreign key: the record outlives the chat. The rows below a request have one to it.
- Control migration `20270320110000_buddy_investigations_entitlement`: `PlanTierLimit.buddyInvestigationsEnabled`, off at first; set
  on for Enterprise only. Seed and migration must give the same result for a new and for an old installation.

**Locks.** In the order of `tx.ts`: chats by rising id, their members, users, then the investigation row, its approvals and events. No
`BuddyEvent` is written: nothing about an investigation goes through the live stream. The second approval holds the investigation row
`FOR UPDATE`, asks all rules about both approvers again, sets the end, and is one transaction.

## A8. Endpoints

New router `controllers/buddy-investigations.controller.ts`, under `/api/buddy/investigations`. All need the module, the switch and
the plan, except the two marked *. Everything an uninvolved outsider or an involved person asks for gives the same 404.

| Route | Who | What |
|---|---|---|
| `GET /access` * | Any Buddy Chat user | `{ mayAsk, mayApprove, waiting }` for the page's tab, nothing else |
| `GET /` * | Asker (own), approvers, super admins; not involved | The list |
| `POST /` | Super admin or approver | Ask. 201 with the id. |
| `GET /:id` * | As the list | Request, approvals, state and log. Never a message. |
| `POST /:id/approval` | A counting approver, not the asker, not involved | `{ decision, scopeHash, note? }` |
| `POST /:id/stop` | Asker, approver, super admin; not involved | Ends it now |
| `POST /:id/closing` | Asker, after approval | The closing note, once |
| `POST /:id/chats/:position/messages` | Asker, while access runs | One page: `{ before? }`. POST, so that proxies and browsers never keep it or repeat it by themselves. |
| `POST /:id/files/:fileId/open` | Asker, while access runs | One file of a message in scope |

*After switching off (or a smaller plan) the records stay readable to the same people, as reports do; nobody can ask, approve or open
a chat. Switching on again does not extend `accessEndsAt`.

Read-only workspaces (`readOnly` of the caller) can look at records and stop, not ask, approve or open.

## A9. Screens

| Screen | From the mockup | Added (mine) |
|---|---|---|
| Safety page, tab Investigations | Tabs, note, table, viewing log | The tab shows only if `GET /access` allows it |
| New request | "Asks for a reason, the chats and the dates" | A sheet with the fields of A3. Chats: "Two people" or "A group" (name and one person). Last step repeats the request in words before "Send for approval". |
| One request | Row of the table | Reason, scope, the approvals with "Approver since", log, "Approve" and "Refuse" for approvers, "Stop now", closing note |
| Reading page | None | `/app/chat/safety/investigations/:id`, a plain list with date lines, a banner "Logged. Access ends 14 Oct, 10:12." No composer, no toolbar. A page opens only by a press, never by scrolling, because each one is an entry in the log. |
| Settings, "Privacy and records" | Switch, approvers | "Four or more are better", "counts from 7 Oct" beside a new approver |
| Platform admin | Plan row Investigations: Starter not available, Team off, Enterprise on | Out of `BUDDY_PLAN_LATER` |

The reading page and the request sheet have no approved picture. Draw both first and show them to the owner with the build.

## A10. Notices and audit

- New category `buddy.investigation` in `notify.service.ts`, for: waiting for you, decided, stopped, ends today, list of approvers
  changed. Email uses the switch `emailBuddyChatAlert`. The text is always neutral: "An investigation request waits for you", with no
  title, chat, person or reason. Add the template to `mail-templates.ts`, `template-store.service.ts`, `PRIVATE_MAIL_TEMPLATES` and the
  web's `lib/email-template-categories.ts`.
- The investigation's own event list is the log. There is no route, setting or job that changes or removes an entry.
- The general audit log gets `buddy.investigation_asked`, `_decided`, `_stopped` and `_ended` with **the request id only**. It must not
  name a person in the scope. A super admin who is involved can read the general audit log, so the rows must not show that a request
  exists: they are written when access has ended, with that later time. **(mine: the audit page has no filter for Buddy rows today;
  hiding rows from one person there would be a second visibility rule to keep right)**
- `buddy.settings_updated` stays as it is and already names the changed setting.
- Counts, codes and ids only in server logs. Add the new path words to `BUDDY_WORDS` in `utils/log-redact.ts`.

---

# Part B. Cards and tickets

## B1. Decisions: cards

| Topic | Decision |
|---|---|
| What the message holds | The link as typed. The server never puts a title, key or status into a message, notice, email, report, search table, live event or log. |
| Who finds the links | The viewer's browser, in text it already shows. Same origin only, exact paths, valid ids; at most 3 cards a message. **(mine: the server then needs no link table, and an unread chat causes no work)** |
| First kinds | Ticket `/app/tickets?open=<id>`, project, sprint. A fixed registry with one small resolver for each kind. |
| Never | HR, pay, leave, timesheets, hiring, reports, admin pages. A link to them stays a plain link. |
| Whose permission | The viewer's, at the moment of asking: module switched on and allowed, permission (`tickets:view`), and the existing scope rule (`ticketProjectScope`). The sender's id is not even a parameter. |
| One answer for "no" | Missing, deleted, not yours, module off: the same `{ state: "NONE" }` in the same shape. The card then shows only the link and "You can't open this item, or it no longer exists." |
| Shown | Ticket: key, title, status, assignee's name, due date. Project: name and key. Sprint: name, state and dates, only for people who can open the project. |
| Freshness | Asked when the message comes into view, in groups of up to 20; kept 60 seconds in memory, by person and item; asked again when the window comes back |
| Caches | `Cache-Control: no-store`. Nothing in `localStorage`, a service worker, `shared-read.ts` or a server cache. The query key holds the person's id, and signing out clears it (`session-ended-clears-cache.test.ts` gets this key). |
| When you lose access | The next answer is `NONE` and the card goes empty. At most 60 seconds later on an open screen. |
| Notices, search, exports | Show the text of the message: the link, no title. Search finds a ticket's title only if somebody typed it. |
| Investigations and reports | Links stay plain links: the reader is not given cards there |

Reuse `entityWhere` from `ai-chat-entity-tools.ts` with care: it asks for the module and the scope, but **not** for the permission
`tickets:view`. The resolver asks for the permission itself. `GET /api/tickets/:id` cannot be used: it answers 403 for a ticket that
exists and 404 for one that does not.

## B2. Decisions: "Make a ticket"

| Topic | Decision |
|---|---|
| Who sees the button | People who may create tickets, on messages of a chat they are an active member of |
| Creating | The ordinary `POST /api/tickets`. Project membership, face check, rules, notifications and plan limits stay as they are. No second way to create a ticket. |
| Form | The mockup's sheet: title, project, assign to, description, "Post a link to the ticket in the chat". It opens with the text of that one message as description. It is a new small sheet; `CreateTicketDialog` stays inside `Tickets.tsx`. |
| Warning | Under the description: "People who can open this project will read this text." The person can change it first. Sender names are not added. **(mine: the text leaves the chat here, and only this person can judge that)** |
| Link back | The description ends with "From a chat" and `/app/chat/<chatId>?message=<seq>`. The address parameter `message` is new. It opens for members of the chat; everybody else gets the normal "not found". |
| The group's name | Not on the ticket, in its activity or in its audit row (conflict 2) |
| Link in the chat | An ordinary message, sent by the person through the ordinary route after the ticket exists. If it fails, the ticket stays and the sheet offers "Try again". |
| Ticket source | Stays `MANUAL`. `TicketSource.CHAT` means Slack, Teams and similar here and must not be reused. |

## B3. Data model, endpoints, switches

- **No migration.** Nothing new is stored.
- `POST /api/buddy/cards` with `{ items: [{ kind, id }] }`, 1 to 20. Any Buddy Chat user (`buddyReader`). 60 a minute for each person.
  Answers in the order of the question. The items are not tied to a chat: the answer depends only on the viewer, so a chat id would add
  nothing except one more thing to get wrong.
- A switch "Show cards for TimeSphere links" (`linkCards`) in Settings, "Messages", off by default, because new features are off by
  default. It covers the cards; "Make a ticket" follows it too. It is stored in the versioned settings row, so no column is needed.
- Plan: part of `buddy.chat`, no column of its own **(mine: the mockup's plan table has no row for it)**.

## B4. Screens

`TicketCard` in the bubble as drawn (key and status tag, title, "Asha Rao, due Friday"); a card without access is one grey line. "Make a
ticket" in the hover bar and in the More menu; on a phone only in the menu. The card has a fixed height while it loads, so the
message list does not jump.

---

# Part C. AI help

## C1. What the design fixes

All off by default. Only when a person asks, only on chats that person can read. Four helpers: summarise what I missed with a link for
each point, improve or shorten my draft, translate a message, draft a ticket. Never Private chats, never mood or behaviour, never reports
on people, never sends a message. The settings `aiCatchUp`, `aiImproveText`, `aiTranslate` and `aiDraftTicket` exist and are locked.
**The design names no use of files, so AI gets no file, no file text and no file name.**

## C2. Decisions: the existing AI layer

| Topic | Decision |
|---|---|
| Where the call sits | One new exported function `askBuddyHelp` in `services/ai.service.ts`, as `askHrHiring` is: `preflight` and `callChat` are private to that file and stay so. It takes finished text and returns text; it knows nothing about chats. |
| Order of the questions | Chat gate, chat access, module `buddy.ai`, own switch, own limit, then `preflight` (master switch, plan ceiling, budget, provider). The `402` and "switched off" answers are those of today. |
| Provider | With `hrData: true`: if the workspace chose a provider for HR data, chats go only there. **(mine: people write about illness, pay and leave in chats)** The settings text says so. |
| Usage | `logAIUsage` with `buddy_catch_up`, `buddy_improve_text`, `buddy_translate`, `buddy_draft_ticket`: model, tokens, cost, person, success. No chat id and no message number. **(mine: usage is read by administrators and must not show who talks where)** |
| Capture | All four in `CONTENT_CAPTURE_DENYLIST`, and `logAIUsage` gets no prompt, answer or prompt hash. Two walls: one alone is not enough. |
| Prompts | Written in code, not in the editable prompt store **(mine: an edited prompt could turn "summarise" into "judge the people")** |
| Registry | Four entries in `ai-capability.registry.ts`: a new area `chat`, a new switch source `buddy`, `maxLevel: "SUGGEST"`, `actsOnUntrustedInput: true`, `tools: []`. `ai-capability-controls.service.ts` reads and writes the switch through `writeSettings`. |
| Ask AI, agents, MCP | No Buddy tool. A test looks for imports of `services/buddy/` outside the allowed files. |

## C3. Decisions: what is sent

| Topic | Decision |
|---|---|
| Source | New `services/buddy/ai/source.ts`: `buddyWriter`, `openChat`, active member, `serverMayRead`, then `openFor`. It uses `visibleSeqs`, so a new member's older messages stay closed. |
| Left out | Deleted messages, system lines, messages of people the asker blocked, file names, reactions |
| Summary | From the message number where the "New messages" line stands, one chat at a time; at most the newest 300 messages or 40,000 characters. "Only the newest 300 messages were used" when that cut something. Fewer than 5 messages: no call, "You can read these faster". |
| Ticket draft | The chosen message, its thread, and up to 20 messages before it within two hours. The form shows "From 3 messages, 10:31 to 10:46" as drawn. |
| Draft, translate | Only that text. No chat, no names, no earlier messages. |
| Names | "Person 1", "Person 2". The server puts the names back. |
| Removed before sending | Emails, long numbers, tax and bank codes, and secrets (`redactSecrets`, `redactHrSupportText`), as numbered marks that the server puts back in the answer. A mark that the model invents is dropped. |
| Limits | 20 requests an hour and 100 a day for each person (`limits.ts`), one at a time; `maxTokens` for each helper |

## C4. Decisions: the answer

| Topic | Decision |
|---|---|
| Form | Strict JSON, checked with zod, plain text only. No HTML, links or pictures from the model are shown as such. |
| Summary | Up to 8 points, each with 1 to 3 message numbers. A number that was not sent is dropped; a point without a number is dropped. The browser makes the link from the number. |
| What it may say | What was decided, asked and planned. The prompt forbids mood, performance and comparing people. A summary cannot be asked for one person. |
| Ticket draft | Title and description only. Project, assignee, priority and dates are never taken from the model. |
| Improve | Three choices: shorter, clearer, more polite. The text goes into the composer; "Undo" brings the old one back. The person presses Send. |
| Translate | Below the message, "Translated by AI", "Show less". The language is chosen once and kept in the browser. |
| Where it lives | Only in the asker's open page. Not stored, not in the outbox, not in the live stream, not in `shared-read.ts` (which gives one answer to several askers), `no-store`. |
| Access again | After the model answers, `openChat` is asked again. Lost access, a removed message or a switch that went off: the answer is dropped (404 or 409). The cost stays counted. |
| Marked | "AI can be wrong. Open the messages to check." |

## C5. Data model, endpoints, screens

**No migration.** The plan column `buddyAiEnabled` and the catalogue entry `buddy.ai` exist.

| Route | Who |
|---|---|
| `POST /api/buddy/ai/catch-up` `{ chatId, afterSeq }` | Active member |
| `POST /api/buddy/ai/improve` `{ text, how }` | Buddy Chat user who may send |
| `POST /api/buddy/ai/translate` `{ chatId, seq, language }` | Active member who sees that message |
| `POST /api/buddy/ai/ticket-draft` `{ chatId, seq }` | Active member who may create tickets |

Translate and draft name a message, not a text: the server reads what the person may read, and the route cannot be used as a free
translator.

Screens by mockup: four switches in Settings, "AI help"; the button in the composer; "Suggested from the discussion" in the ticket sheet.
Without a picture **(mine)**: "Summarise what I missed" sits on the "New messages" line, and its answer in a panel at the side (a
sheet on a phone); "Translate" sits in the More menu. Buttons show only when the helper is on for this person (`can.useAi`
becomes one answer for each helper).

---

# Threats and what stops them

| Threat | Stopped by | Deliberate break that a test must notice |
|---|---|---|
| An asker approves their own request | Rule in the locked approval, and asked again at the second one | Remove the rule |
| The same approver counts twice, or two approvals arrive together | Unique key; row lock; two *different* people counted | Drop the unique key; remove `FOR UPDATE` |
| An approver takes part in the chat, or did earlier | Members and former members are asked at approval and the asker's at every opening | Ask only current members |
| Approvers chosen for the purpose | Three days, notices, "chosen by" | Set the waiting time to 0 |
| An administrator resets an approver's sign-in | `signInResetByOtherAt` | Ignore the column |
| Scope made wider after approval, by code or in the database | No route; sealed scope; hash in each approval | Change `toAt`, `chatId` and `days` in the database, one at a time |
| Access after the end, or a wrong clock | End asked in the database in the same transaction as the log entry | Move `accessEndsAt`; use the server's clock |
| Reading without a trace | Entry first, then text | Let the entry fail: no text may come |
| The person concerned finds out | Same 404, no numbers, neutral notices, late audit rows, same refusal text | Take the "involved" filter out of the list, the numbers and the notices |
| A request used to test whether a chat exists | No answer before two approvals | Return "not found" early |
| Investigation access used elsewhere | A type of its own; list of files that may import the folder | Import it in search |
| Private chat read | `serverMayRead`; no key | Add `PRIVATE` to the list |
| A card shows what the viewer may not open | Viewer's permission, module and scope; one "no" | Resolve with the sender; leave out `tickets:view`; answer 403 |
| Titles leak through notices, search, caches or a shared computer | Titles are never stored; key by person; cleared at sign-out | Put the title in the message; remove the person from the key |
| A link made to look like ours | Same origin, exact path, valid id | Accept any host |
| Orders to the AI inside a message | Messages are data in JSON, fixed instructions, no tools, checked form, only known message numbers, plain text, nothing is applied by itself | Test messages with orders, false numbers, HTML and links; a fake model that obeys them |
| The AI's answer reaches a non-member | Only to the asker; not stored or shared; access asked again after the call | Remove the person while the fake model answers; remove the second question |
| Chat text in AI logs | Denylist and nothing passed | Take one feature off the list: no text may be stored even then |
| AI cost run up | Limit for each person, one at a time, budget | Set the limit very high |

Prompt injection cannot be excluded: a message can still make a summary wrong. It cannot reach other data, act, or show the answer to
somebody else. The links to the messages are there so that people can check.

# Retention, erasure and "Download my data"

| Topic | Decision |
|---|---|
| Investigation record | Kept three years after it ended, then deleted by the nightly job, also while Buddy Chat is off (as reports). Not while anybody in it is on legal hold. It never holds a message, so nothing outlives the chat's own retention. **(mine: longer than a report's one year, because a legal claim takes longer)** |
| Lapsed and refused requests | One year |
| Erasing a person who was read | Blocked while access runs (`CHAT_HELD`). Later: their id is replaced, `namedEnc` of their direct chats is emptied, and `BuddyInvestigationPerson` rows go. The seal is not needed any more, since access has ended. |
| Erasing an asker or approver | The id becomes nameless, their notes are emptied; decision and time stay |
| Where | `eraseBuddyTx` and `buddyEraseItems` in `subject-record.ts`; the `buddy_chat` category in `hr-retention/anonymiser.ts`, `retention-rules.ts` and `subject-inventory.ts` |
| Download my data, asker and approver | Own requests with their own reason and closing note; own decisions with date. No names of people read, no chats. |
| Download my data, a person who was read | The file says nothing, not even that something exists. HR's edition contains a line "Named in N ended investigations" for HR to answer a request by hand, and only for ended ones. **(mine: a sentence in a self-service file would warn somebody during an investigation)** |
| Cards, AI | Nothing stored, so nothing to keep, export or erase. A ticket made from a message is a ticket and follows ticket rules; erasing a chat does not remove it, and the form's warning says that the text goes into the project. |
| AI usage rows | As for the other features: person, feature, cost |
| Help and privacy text | Name the AI provider as a receiver of chosen chat text, and the investigation rule |

# Tests

General: integration tests on MySQL 8.4 and MariaDB 10.4, one at a time under the shared lock; real Prisma against real databases; a fake
model, never a real one; no real mail. For each row of the threat table: make the break, see the test fail, take the break back, and note
it in the result.

| Part | New tests |
|---|---|
| A | `buddy-investigations.integration.test.ts` (rules of asking, approving, involvement, end, stop, plan and switch off, read-only), `buddy-investigation-reading.integration.test.ts` (scope edges to the millisecond, deleted and edited, files, log first, tampered rows), `buddy-investigation-races.integration.test.ts` (two approvals, approval against leaving the list, opening against stopping, opening against the nightly job), plus erase and export cases in `buddy-privacy.integration.test.ts` and hold cases in `buddy-safeguards.integration.test.ts` |
| B | `buddy-cards.integration.test.ts`: a table of viewer against item (own project, other project, no permission, module off, client, deleted, random id); all "no" answers are equal byte by byte. Web: links, 60 seconds, sign-out, empty card, "Make a ticket" keeps the ticket if the message fails. |
| C | `buddy-ai.integration.test.ts` with the fake model: exact text that was sent, what was left out, switches, budget, limit, access lost during the call, no row holds text. `buddy-ai-injection.test.ts`. The `ai-autonomy.test.ts` list grows by four. |
| All | `buddy-surfaces.test.ts` (new migration, plan column, sealed columns, path words), `access-pinned-routes.ts` (every new route), an import test for `investigations/` and `ai/`, and a phone and keyboard check of each new screen |

`buddy-surfaces.test.ts` expects every plan column of Buddy Chat in the migration `20270111100000`. It has to learn the second one.

# Work split

**Before anything:** the unmerged files work changes most of the shared files below. Build all three parts on the branch after files is
merged. Building earlier would mean solving the same conflicts twice.

| Part | New files | Existing files, small additions |
|---|---|---|
| A server | `services/buddy/investigations/{ask,decide,read,people,scope,log,upkeep,tell}.ts`, `controllers/buddy-investigations.controller.ts`, shared `buddy-investigations.ts`, two migrations | **`schema.prisma`**, control `schema.prisma`, **`config/prisma.ts`**, **`utils/buddy-crypto.ts`**, **`utils/log-redact.ts`**, `buddy/access.ts`, `buddy/hold.ts`, **`buddy/limits.ts`**, **`buddy/retention.ts`**, **`buddy/settings.ts`**, **`buddy/subject-record.ts`**, **`hr-retention/anonymiser.ts`**, **`hr-retention/retention-rules.ts`**, `subject-inventory.ts`, `hr-export/export.service.ts`, `notify.service.ts`, `mail-templates.ts`, `template-store.service.ts`, `private-mail.ts`, `plan-limits.service.ts`, `plan-access.service.ts`, `utils/feature-overrides.ts`, `app.ts`, shared **`buddy-chat.ts`**, **`index.ts`**, `plan-access.ts`, `access-catalogue.ts`, `hrms-offboarding.ts` |
| A screens | `components/buddy/investigations/*`, the reading page | **`BuddySafety.tsx`** (one tab; move Reports into its own file only if needed), **`BuddyChatSettingsCard.tsx`**, **`buddy-chat-api.ts`**, **`PlanModules.tsx`**, `PlanTiers.tsx`, **`platform-admin-api.ts`**, `email-template-categories.ts`, **`DetailsPanel.tsx`** |
| B server | `services/buddy/cards/{registry,resolve}.ts`, `controllers/buddy-cards.controller.ts`, shared `buddy-cards.ts` | `app.ts`, **`buddy/limits.ts`**, **`utils/log-redact.ts`**, shared **`buddy-chat.ts`** (switch), **`index.ts`** |
| B screens | `components/buddy/cards/*`, `MakeTicketSheet.tsx`, `lib/buddy/item-links.ts` | **`MessageRow.tsx`**, **`MessageToolbar.tsx`**, **`Conversation.tsx`**, **`BuddyChat.tsx`** and **`engine.ts`** (parameter `message`), **`buddy-chat-api.ts`**, **`BuddyChatSettingsCard.tsx`** |
| C server | `services/buddy/ai/{source,ask,prompts,answer,marks}.ts`, `controllers/buddy-ai.controller.ts`, shared `buddy-ai.ts` | `ai.service.ts` (one function, denylist), `ai-capability.registry.ts`, `ai-capability-controls.service.ts`, `buddy/gate.ts`, **`buddy/limits.ts`**, **`utils/log-redact.ts`**, shared **`buddy-chat.ts`** |
| C screens | `components/buddy/ai/*` | **`Composer.tsx`**, **`Timeline.tsx`**, **`MessageToolbar.tsx`**, **`BuddyChatSettingsCard.tsx`**, `MakeTicketSheet.tsx`, **`buddy-chat-api.ts`**, the AI page's list of areas |

**Bold: also changed by the unmerged files work, so it conflicts if built before that merge.** Files work also changes
`buddy-chats.controller.ts`, `chats.ts`, `message-write.ts`, `message-view.ts` and `reports/*`; this plan keeps out of them on purpose by
using routers and folders of its own. All parts also touch `docs/API.md`, `tests/unit/buddy-surfaces.test.ts` (both in files work) and
`tests/helpers/access-pinned-routes.ts`. Between A, B and C, the shared places are `buddy-chat.ts`, `limits.ts`, `log-redact.ts`,
`app.ts`, the settings card and, for B and C, the message toolbar.

# Build order

| Step | Content | Check |
|---|---|---|
| 0 | Files work merged, its migrations applied; pictures for the request sheet, the reading page and the summary panel | Owner sees the pictures |
| 1 | `serverMayRead` and its test | With step 2 |
| 2 | B server, then B screens | One review with attention to permissions; live check |
| 3 | C server, then C screens | Security review of source, logging and injection; live check with a fake model |
| 4 | A server: tables and settings, asking and deciding, reading, hold and upkeep, export and erase | Security review of the whole part; both databases |
| 5 | A screens and platform plan | Screens review; live check with four test accounts |
| 6 | Take the switches out of `BUDDY_NOT_READY` and `BUDDY_PLAN_LATER`, each with its own part and only after its review; manual, API reference, upgrade notes | `ship-feature` list |

B comes first because it is the smallest and stores nothing. A comes last because it is the only part with tables and the one with the
most to lose. If the owner needs investigations first, A can be built directly after step 1.

# Where the design and the code differ

| # | Difference | This plan |
|---|---|---|
| 1 | The mockup lists chats by name ("Sales floor"), but no route shows other people's chats and group names are encrypted | Name the group and one person in it |
| 2 | The mockup's ticket activity says "Created from Buddy Chat - Launch team". That shows the group's name to people outside it. | "From a chat" and a link that only members can open |
| 3 | `access.ts` says there is no other way into a chat, for anybody | One named exception with its own type and an import test |
| 4 | The architecture names one table for approved investigations (`BuddyReview`) | Six small tables; two approvals and an unchangeable log need rows of their own |
| 5 | `assertPeople` accepts any active person as an approver, also one without an Employee account | Approvers are checked as reviewers are (`assertReviewer`) |
| 6 | The plan has no column for investigations, though the mockup's plan table shows one | Control migration |
| 7 | `entityWhere` does not ask for `tickets:view` | The card asks for it |
| 8 | No address opens a chat at a message | New parameter `message` |

# Done when

- With everything off, nothing of the three parts can be seen or called, and no existing test changed its meaning.
- An investigation runs from request to closing note with four test accounts, and every break in the threat table was seen to fail.
- Two people with different permissions see different cards for the same message, and the one without access learns nothing.
- Each AI helper works with a fake model, and no database row or log line holds chat text.
- Migrations ran on a copy with data on MySQL 8.4 and MariaDB 10.4, and a new installation gives the same plan columns.

# Questions for the owner

1. **Should people be told after their chat was read in an investigation?** The plan tells everybody in general and nobody
   individually. Some countries' privacy laws ask for more. If yes: a notice when the closing note is written, which the approvers can
   put off with a reason. It can be added later without changing the tables.
2. **Is a file for a lawyer or authority needed in the first version?** The plan has none, because a downloaded file cannot be logged,
   ended or taken back. If yes, it should need its own two approvals.

# Decided after the pictures (2026-12-28)

Pictures: `.superpowers/tracker/buddy-chat-mocks/investigations-and-ai.html` and `inv-*.png`.

- "Approve" opens a confirmation that repeats the chats, the dates and the days of access. One press must not open other people's messages.
- The server adds sender and time to each message number of a summary, from the messages it read itself; never from the model.
- A chat with unread messages opens at the "New messages" line. On a phone the summary button sits below that line.
- The first page of an investigation also needs a press, because it is an entry in the log.
- The two owner questions keep their defaults (nobody is told individually, no export file) until the owner says otherwise.

# Buddy Chat phase 3: search, reports and notifications

Design: `../specs/2026-12-26-buddy-chat-and-next-modules.md` and `../specs/2026-12-26-buddy-chat-architecture.md` (section 6
for search). Before this: `2026-12-27-buddy-chat-messaging.md`, whose Decisions stay valid.

## Goal

The last parts text chat needs before real use: finding a message, reporting a message, and being told about a message
while the app shows another page. File sharing is the phase after this.

## Steps

| Step | Content |
|---|---|
| 3a Server | Search index and search, reports, notifications inside the app, email about missed mentions |
| Review | Security review |
| 3b Screens | Search panel, "Report" on a message, "Buddy Chat safety" page, notification choices |
| Review | Screens review, then a live check |
| Load test | All targets of the architecture file, section 11, with search included |

## Decisions: search

| Topic | Decision |
|---|---|
| Index | As measured and chosen in the architecture file: words and beginnings from two written characters, 1,024 messages a row, filled by a background job |
| Who fills it | One server at a time for each chat. A job that stops continues from `indexedSeq`. Edited text is indexed again. |
| What is searched | The chats a person is in, and of a chat they left the part they may still read. The access rule of phase 2 decides for every hit. |
| Checking hits | Every hit is decrypted and compared before it is shown. Deleted and changed words never appear. |
| Not indexed yet | The search reads the newest messages itself, up to a fixed number, and says when the result may be incomplete |
| Several words | All words must be in the message |
| Filters | One chat or all, person, dates, "has a link". File filters come with files. |
| Result | Newest first, in pages, with the found words marked. Choosing one opens the chat at that message. |
| Limits | 60 searches a minute for a person, and a fixed amount of work for each search |
| Privacy | Search words are never logged, stored or counted by word |
| Removal | Retention, erasure and deletion remove a message's positions, or make the row useless by the hit check until the next clean-up |

## Decisions: reports

| Topic | Decision |
|---|---|
| Reporting | Anybody who can see a message can report it, with a reason and an optional note. Nobody in the chat is told. One open report for a person and message. |
| Reasons | Rude or offensive, harassment, threat, sharing private information, spam, something else |
| What is kept | An encrypted copy of the message and up to five messages before it, as they were at that moment. Only messages the reporter could see are copied. |
| Own key | Reports have a key of their own under the workspace key, so that they don't open the chat |
| Who sees reports | Every active super admin with an Employee account (owner decision 2026-12-27), plus any extra people chosen as reviewers in the settings. They see the reported message and the few before it, never the rest of the chat. External accounts never review. |
| Conflict | A reviewer never sees or decides a report about their own message or one they made. If no other reviewer is left, super admins are told to choose one, without details. |
| Reporter's name | Hidden. A reviewer can ask for it with a reason, and this is recorded. |
| Log | Every opening of a report is recorded with person and time |
| Decisions | Remove the message, nothing wrong, pass to HR as a private case. A note is required for the first and the last. |
| Remove | Works also in a chat on legal hold: the text disappears for everybody in the chat, and the copy in the report stays as the record |
| Pass to HR | Creates a case in the existing private cases, if HR uses them. Otherwise the button is not shown. |
| Told afterwards | The reporter learns that it was looked at, not what was decided |
| No reviewer available | The list of extra reviewers may stay empty. Buddy Chat can't be switched on without at least one active reviewer (super admins count). A workspace that already has it on gets an alert. |
| Keeping | Reports are deleted one year after the decision, unless on legal hold |
| Alert | "A report is waiting" for reviewers at once, and again after two days |

## Decisions: notifications

| Topic | Decision |
|---|---|
| Inside the app | The badge, and a short notice for a direct message or a mention while another page is open. The name only, unless the person chose to show the text and the workspace allows it. |
| Not told | Muted chats, blocked people, chats already open on the screen |
| Outside working hours | Held back when the workspace chose so. The badge still counts. A person can choose otherwise. |
| Email | Only if the workspace switched it on: one email after a mention stays unread for an hour, at most one every four hours, without message text |
| Phone and desktop push | Its own later step, together with the installable app |

## Decided while building the server (2026-12-27)

**Search**
- `POST`, so that the words are in no address and no log. One letter is looked for as a whole word only; from two letters on also as a beginning.
- One request reads up to 6,000 messages from the tables, and up to 3,000 that are not in them yet, in up to 500 chats. What does not fit goes to the next page, or
  makes the answer `incomplete`. An edited text whose new words are not in the tables yet does so too. 3 searches at once in a workspace, 8 on a server.
- In groups the messages of blocked people are left out of the results (the chat shows them folded). In a direct chat they are found.
- Filling: a turn of 60 seconds on the chat's row by the database's clock, 128 messages at a time, the mark moves after the rows. It rests as long as it works. Old codes of
  edited and deleted messages go at night; until then the hit check makes them useless. On legal hold they stay until the hold ends.
- The nightly deletion takes the same turn, so that a filler can't put words of a deleted message back.
- Measured on a laptop with MySQL 8.4: 399,360 messages in 150 chats, 3.3 million rows in the search table, invented words in three scripts. 480 searches of 12 kinds: half
  under 104 ms, 95% under 182 ms, the longest 503 ms (a filter nothing matches). Eight people at the same moment: 95% under 477 ms. Filling: 321 messages a second without
  rests, 146 as the worker does it. Opening the chat of 100,000 messages with nothing read, new threads included: 95% under 60 ms.

**Reports**
- Only the reported person is named. The others are numbered, because one of them can be the reporter. In a chat of two the reporter is always the other person, so the
  page must say so next to "Ask for the name".
- A super admin is whoever holds the role, also while working in another of their roles, as for the alerts. An External super admin sees how many reports wait and nothing else. Plan and switch don't matter for reviewing. Reporting works for everybody who can read the message, also after leaving
  and while Buddy Chat is off. 20 reports a day for a person.
- A super admin who is the only reviewer and has a conflict sees "Add another reviewer". From that they can guess that a report exists that they may not decide. It can't
  be avoided when nobody else could act; the sentence gives no details.
- `REMOVE` copies the text as it was removed, when it was edited after the report.
- `PASS_TO_HR` marks the report for ten minutes, raises the case as the reviewer, without the reporter's name, and then decides. A server that stops exactly in between leaves
  the report open, and there can be a second case.
- Kept: open reports until they are decided. Decided ones for a year; in a chat on legal hold for as long as the hold. The nightly run does it, only where Buddy Chat is on.
- Erasing a person: reports about their messages go; their messages in other reports are emptied; reports they made stay without their name and note. An erase is
  refused while a chat of theirs is held for somebody else, as before, so a held report stays.
- The person's export has the reports they made, not that somebody reported them. HR answers that, as for private cases.
- The alerts `REVIEWERS` and `REPORTS` have no switch. Reports have their own log and make no entry in the audit log.
- The rule about a reviewer also stops the last one from being taken away while Buddy Chat is on.

**Notices**
- The live event says only `notify`; the browser then asks for the notice, and the server decides. Nothing older than ten minutes.
- Working hours: shift or roster of the day, else the workspace's day, with an hour before and after. Days off, holidays and full days of leave are outside.
- The email holds only a number. It counts mentions from an hour to a week old and is claimed before it is sent, so a crash leaves one out instead of sending two.
- Mentions written before this version are not counted.

**Threads**
- Opening a chat answers `newThreads`: up to 20 threads with unread replies, looked for in the newest 5,000 messages. Somebody who left a group can't mark anything as read, so
  theirs stay listed.

## Changed after the security review (2026-12-27)

What stands here replaces the points above it contradicts.

**Search**
- Whether a page has a next one follows only from messages the person can read as they are now: a full page has a cursor when one more hit was really found, or when the work of
  the request is used up and there is another readable message to look at. A message that was deleted, edited or closed to the person counts for nothing, not even for the
  limit of work. What is left is a difference in time of one key lookup, far below what a network adds.
- One request also ends after 8 MB of stored text, and lets other requests through every 8 milliseconds.
- Old codes of a deleted, edited or removed message go right after the change, in the background, when the chat's turn is free within three seconds. Otherwise, and on legal
  hold, the night does it.

**Reports**
- `PASS_TO_HR` makes the case and the decision in one transaction: the committee's row, then the report, then the case. A fault or a server that stops leaves neither, so there
  is never a second case. The mark of ten minutes (`passingTo`) and `BUDDY_REPORT_BUSY` are not used any more.
- Whoever reported the message and sits on the HR committee never gets that case and can't be let in later. The case holds this for the server only; no screen says it.
  When nobody else could read the case, the reviewer gets the same answer as when HR takes no such cases.
- Whoever reported a message sees and decides no report of it, also not one that somebody else made.
- The alerts `REVIEWERS` and `REPORTS`, their emails, the dashboard and `reports/waiting` are worked out for each super admin. Nobody learns of a report that concerns them,
  except when it concerns every super admin and no reviewer could decide it. These two alerts have no "solved" message, and their emails are in no list of sent emails. An alert
  of the same kind is sent once in 24 hours, to those who may know of it then.
- Notices to reviewers are tried again only for those who could not be told.
- Decided reports go after their year, and old words leave the search table, also while Buddy Chat is off or not in the plan. Legal holds count as always. The reminder after two
  days goes on as well. Everything else rests, old messages included.
- The plan of an erase shows how many open reports go with the chats. A new one, or a decision, changes the plan, so HR looks again.
- Accounts the app made for itself never review.
- Accepted: a reviewer can guess from fewer earlier copies when somebody joined; removing a message in a chat of two lets its author guess who reported it (the page warns).

**Notices and threads**
- The email about missed mentions goes from person to person: 500 at a time, at most 2,000 people and 500 emails a run, and the next run goes on where the last one ended. Each server
  remembers that for itself. Measured with 2,000 people, 39,200 memberships, 500,000 messages and 49,500 mentions: 175 to 300 ms a run on MySQL 8.4 and 200 to 900 ms on MariaDB 10.4,
  and no longer in a larger workspace. Before, one question went over the whole workspace every minute: 520 to 730 and 320 to 1,350 ms.
- Finding where a page begins in 3,500 chats of a person: 65 to 94 ms on MySQL and 60 to 80 on MariaDB, by the primary key. Both databases read an index over all messages
  before (300 and 735 ms).
- Somebody who left a group gets no `newThreads` for it.

## Done when

- A search finds words in English, Hindi, Tamil and Malayalam, also by their beginning, and never a message the person may not read
- 95% of searches take less than half a second over 150 chats and 400,000 messages
- Repeated, interrupted and simultaneous index runs give the same result
- Tests prove who may and may not open a report, including super admins, the reporter and the person reported
- No search word, message or reporter's name appears in logs, audit entries or emails
- Everything passes on MySQL 8.4 and MariaDB, and the screens match the mockups at 320 to 1440, light and dark

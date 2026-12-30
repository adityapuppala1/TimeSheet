# Buddy Chat: technical architecture

Date: 2026-12-26. Companion to `2026-12-26-buddy-chat-and-next-modules.md` (approved 2026-12-26). Not built yet.

## 1. How large chat systems work, and what we take from them

| System | What it does | What we take |
|---|---|---|
| Slack | Sending goes through the normal web API. Separate servers push the message to everyone connected. Presence is shared only for people visible on screen. | The same split between sending and delivering, and the same presence rule |
| Discord | Stores messages by channel and time. Very busy channels became slow "hot spots". | Order by chat, and never let one busy chat trigger repeated identical queries |
| Mattermost | Runs on ordinary app servers and a relational database. Published designs go from 200 to 200,000 connected people, adding database copies and app servers in steps. | Stay on MariaDB, and grow in the same steps |

Slack and Discord needed special databases at millions of users. TimeSphere gives each customer a separate database, so
each one only holds that customer's messages. Adding a new kind of database now would bring cost without benefit.

## 2. The path of a message

```
Sender's browser                API server                       MariaDB            Other browsers
      | shows it at once            |                                |                      |
      |-- send (own message id) --->| member? limits? blocked?       |                      |
      |                             |-- number, encrypt, save ------>|                      |
      |<-- saved, number 1042 ------|                                |                      |
      |                             |-- "chat 7 has 1042" to all API servers                |
      |                             |-- to connected members only ------------------------->|
      |                             |-- push notice, if nobody is connected (background)    |
```

| Rule | Why |
|---|---|
| Save first, deliver second | A crash can delay a message but never lose one that was confirmed |
| The browser creates an id for each message | Sending again after a lost connection never makes a duplicate |
| Each chat has its own running number | Everyone sees the same order, whatever their clock says |
| Live delivery is only a hint; the database is the truth | A missed hint is repaired by asking for everything after the last number seen |
| Edits, deletions and reactions also get a change number | A browser that was offline catches up on those too |

## 3. Groups with many people

- **One copy of each message**, not one per member. A message to 500 people is one row.
- **Unread counts** come from the latest number minus the last number a member read. There is one small record per
  member and chat.
- **Read receipts** show names in groups up to 50 people. Above that, only the sender sees a count.
- **Typing and online status** are never stored. They are sent only to people who have that chat open, at most once every
  few seconds. Typing is off in groups over 50.
- **Busy chats:** people opening the same recent messages share one database read, after each person's access is checked.
- **Group size:** 200 by default, up to 1,000. Larger groups should use Announcements, which already exists.
- **@everyone** is limited to group owners by default.

## 4. Live connection

- Server-Sent Events for delivery and normal requests for sending, as approved.
- One connection per browser, shared by its tabs. Sign-in is rechecked while it is open, and it closes at once when
  someone is removed, signed out or switched off.
- A heartbeat every 25 seconds stops proxies from closing it.
- After an outage, browsers reconnect at random moments over about 30 seconds, so they do not all return together.
- With several API servers, each needs to hear about new messages. The first version checks a small events table about
  once a second. Redis is optional for larger installations. Losing Redis slows delivery but loses nothing.
- **Event numbers can become visible out of order.** A number is given when the row is written, but other servers see the
  row only when its transaction commits. Event 11 can therefore appear before event 10, and "everything after 11" would
  lose event 10. So each check asks again for the last 15 seconds before the newest event it has seen, and drops the
  events it has already told. The event is written as the last step of its transaction, which may take 10 seconds at
  most, and gets its time from the database. A device that reconnects asks by the chat's change number and does not rely
  on this table.

**Measured on 2026-12-27**, on one laptop with no web server in front: 500 connections over two API processes, 1,000
messages at 50 a second, about 75 people in each chat. All 74,992 deliveries arrived, none twice. The same server
delivered in 7 ms (95%), the other server through the events table in 958 ms (95%). Each process used under 90 MB. The
load test before release must repeat this with encryption, access checks and the web server.

## 5. Files up to 100 MB

**The limit:** 100 MB per file by default for every file type. The workspace administrator can lower it, or raise it up
to the maximum the platform administrator sets for the plan. This replaces the 25 MB and 200 MB limits in the plan.
Other uploads in TimeSphere keep their 25 MB limit.

### 5.1 The path of a file

```
Choose file -> check type, size, storage left -> upload in 8 MB parts, each encrypted on arrival
   -> "Checking for viruses" (only the sender sees it)
        clean      -> small picture made, visible to the chat
        infected   -> key destroyed, parts deleted, sender told, administrators notified
        not sure   -> refused, never shown
        no scanner -> waits and is checked later; text messages keep working
```

- Uploads continue from the last finished part after a lost connection.
- A file is never held in memory as a whole. Today's scan reads the whole file into memory, so it needs a streaming
  version.
- The parts that were scanned are the ones that are kept. Nothing is copied between checking and showing, so the file
  cannot be swapped.
- Unfinished uploads are deleted after 24 hours.

### 5.2 Virus and malware rules

| Rule | Detail |
|---|---|
| Every file is scanned, with no "off" setting | File sharing cannot be switched on until the scanner passes a test |
| Only allowed file types | The real content is checked as well as the name. Programs, scripts, HTML and SVG are always refused. |
| Password-protected archives and documents | Refused, because nobody can look inside |
| Documents with macros | Refused by default; the administrator can allow them |
| Archives too large or too deep to check | Refused |
| Pictures | Rebuilt from their pixels, which removes hidden content and location data |
| Later discoveries | Recent files are scanned again when virus definitions update; an infected one is withdrawn |
| Old virus definitions | Administrators are warned after three days |

**A trap found in research.** ClamAV, the scanner TimeSphere uses, answers "OK" by default for files it did not fully
check. Its manual says files over its size limit "won't be scanned", and that alerts for exceeded limits and for
encrypted files are off by default. Its limit is also exactly 100 MB. So:

- We ship a ClamAV configuration with those alerts on and limits above our maximum.
- A built-in test sends harmless sample files: a standard test virus, an encrypted archive and a file at the size limit.
  File sharing stays off until all three are handled correctly. The test repeats every day.

**This affects the app today.** Scanning for ticket and timesheet files is off by default, and with ClamAV's default
settings a password-protected ZIP passes as clean. The same configuration and test should cover those uploads too.

No scanner finds every new threat. The type rules, picture rebuilding and forced downloads are there for that reason.

### 5.3 Scanning load

Scanning runs in the background with a limited number of files at a time, a waiting line per workspace so that one
workspace cannot block others, and a time limit per file. ClamAV should run as its own container, because it needs
memory of its own.

## 6. Storage and search

**Message key:** chat, then number. The database keeps a chat's messages next to each other, so opening a chat or
scrolling back reads one small stretch however old the chat is.

**Size estimate** for 1,000 people sending 50 messages each working day:

| Item | One year |
|---|---|
| Messages | 12.5 million rows, about 12 GB at 1 KB each |
| Search, whole words only (12 per message) | 150 million rows |
| Search, with word beginnings (about 4 times more) | 600 million rows |

**Search is the expensive part.** Word beginnings as first planned may be too heavy, so phase 1 measures three designs
with 12 million generated messages:

1. Whole words only
2. Whole words and beginnings, grouped so that one row covers many messages
3. No index: decrypt and check recent messages, newest first

The cheapest design that answers in under half a second is used. If beginnings do not pass, search finds whole words
and the search box says so.

**Measured on 2026-12-27.** 400,000 generated messages in 150 chats (one with 100,000), a third of the words in
Devanagari or Tamil, MariaDB 10.4 with 256 MB of memory, on a developer laptop. Yearly figures are scaled up, not
measured.

| Design | Search all 150 chats (95%) | One year, 1,000 people |
|---|---|---|
| 1. Whole words only | 58 ms | 146 million rows, 5.8 GB |
| 2. Words and beginnings, 256 messages a row | 99 ms | 214 million rows, 9.8 GB |
| **2. Words and beginnings, 1,024 messages a row** | **26 ms** | **105 million rows, 5.5 GB** |
| 3. No index | 205 ms for 5,000 messages, 6.8 s for 100,000 | none |

**Chosen: words and beginnings, 1,024 messages a row.** How it works:

- One row per chat, scrambled word and block of 1,024 messages. It holds a list of message positions, 2 bytes each.
- A background job adds new messages in batches, by appending. It managed about 1,190 messages a second; the target load
  is 50. A position that is there twice does no harm to the search, so a job that restarts can repeat its last batch.
- A full block is 2,048 bytes and the column holds 8,192. Repeated batches and edited messages add positions again, so the
  job merges them without duplicates and writes the whole value. It may append only while the result fits the column.
- Messages not indexed yet are read and decrypted by the search itself. The job must stay close behind: 19,000 such
  messages took 1.2 seconds.
- Every hit is decrypted and checked before it is shown. Edited and deleted words therefore never appear.
- Word beginnings start at two written characters, so a vowel sign is never cut from its letter.

**Old data:** the retention period deletes in small batches at night.

## 7. Encryption keys

```
Server master key (outside the database) -> workspace key -> chat key -> each message and file part
```

- Encryption is tied to the workspace, chat and message, so a stored message cannot be moved to another place unnoticed.
- The master key can be replaced without rewriting every message.
- Destroying a chat's key makes its remaining contents unreadable, including in later backups.
- Buddy Chat uses its own master key, separate from the HR key.
- Accepted: a report of a message has the ids of the reporter and of the author in plain text (`BuddyReport.reporterId`, `authorId`), because the rules ask by them. What was said, the reason and the notes are encrypted.

## 8. Growth steps

| Connected people | Setup | Change |
|---|---|---|
| Up to about 500 | One API server, MariaDB, ClamAV | None |
| Up to about 5,000 | Two or more API servers, shared file storage | Settings only |
| Up to about 20,000 | Redis, a separate chat server process, a database copy for reading | Settings and hosting |
| Beyond | Large customers on their own database server | Hosting |

These are design targets, not measurements. The load test before release must prove the first two rows. The chat code is
kept separate from the start, so running it as its own process later needs no redesign.

## 9. Limits that protect the system

| Limit | Default |
|---|---|
| Messages per person | 30 a minute |
| Message length | 8,000 characters |
| Files per message | 10 |
| Uploads at once per person | 3 |
| New groups per person | 10 a day |
| Chat storage | A share of the workspace limit, with a warning at 80% |

## 10. When something fails

| Failure | What people see | What happens |
|---|---|---|
| Internet lost | "You're offline. Messages will be sent when you're back." | Unsent messages stay on the device in order |
| API server restarts | A short "Reconnecting" line | Another server takes over; missed messages are fetched |
| Redis down | Delivery up to a second slower | Falls back to the events table |
| Scanner down | "Waiting to be checked" on files | Files wait; administrators are told |
| Storage full | "There is no room for files" | Text still works |
| Database down | The app's normal service page | Nothing is confirmed as sent |

## 11. Targets to pass before release

| Measure | Target |
|---|---|
| Message reaches others, one server | Under 300 ms for 95% |
| Message reaches others, several servers without Redis | Under 1.5 seconds for 95% |
| Opening a chat | Under 300 ms for 95% |
| Search | Under 500 ms for 95% |
| Load | 500 people connected and 50 messages a second, with other pages no slower |
| Reconnect | 500 people back within 60 seconds after a restart, with no lost or doubled messages |
| Access | Tests for reading, searching, downloading and live updates as a non-member all refused |

## 12. Sources

[Slack real-time messaging](https://slack.engineering/real-time-messaging/),
[Discord message storage](https://discord.com/blog/how-discord-stores-trillions-of-messages),
[Mattermost scaling](https://docs.mattermost.com/deployment-guide/scale/scaling-for-enterprise),
[chat architecture](https://getstream.io/blog/chat-application-architecture/),
[ClamAV settings](https://manpages.debian.org/unstable/clamav-daemon/clamd.conf.5.en.html),
[OWASP file uploads](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html),
[paging in MySQL](https://raw.org/software/databases/efficient-pagination-in-mysql/)

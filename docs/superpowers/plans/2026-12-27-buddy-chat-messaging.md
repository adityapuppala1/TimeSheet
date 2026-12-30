# Buddy Chat phase 2: messaging

Design: `../specs/2026-12-26-buddy-chat-and-next-modules.md` and `../specs/2026-12-26-buddy-chat-architecture.md` (that file
wins where they differ). Phase 1: `2026-12-27-buddy-chat-foundation.md`.

## Goal

People can chat one to one and in groups, with rich text, emoji, reactions, replies, threads, unread counts and live
updates. The module stays off by default. With it off, the app looks and behaves as before and opens no live connection.

## Steps

| Step | Content |
|---|---|
| 2a Server: chats | Chats, members, messages, reactions, read marks, drafts, buddies and blocks, access rules, sending limits |
| 2b Server: live | Live stream, delivery between servers, typing, online status, retention, erasure and export, proxy settings |
| Review | One security review of 2a and 2b together |
| 2c Screens | Chat page, buddies page, new chat and group, details panel, small chat window, menu item and badge |
| Review | One review of the screens, then a live check on the isolated stack |
| 2d Dashboard | "Usage and health" for super admins, and alerts. See the section below. |

## Decisions

| Topic | Decision |
|---|---|
| Access | One function answers "which messages of this chat may this person read or write": from `fromSeq` to `toSeq`. Every route and the stream use it. A chat that is not yours answers 404, the same as one that does not exist. |
| Super admins | No special access to chats, groups or member lists. No route lists other people's chats. |
| Order of a send | One transaction: lock the chat row, check membership and rules again, give the number, encrypt, save, update the chat, write the event last. At most 10 seconds. |
| Sending twice | The same `clientId` from the same sender returns the first message, also when two requests arrive together |
| Message text | A small allow-list of HTML: paragraphs, line breaks, bold, italic, strike, lists, checklists, quotes, links, code and mentions. Cleaned on the server when saved, and again on screen. 8,000 visible characters, and the stored form must fit its column. |
| Mentions | Stored by user id. Only people in the chat can be mentioned. `@everyone` is for group owners and admins. |
| Edit and delete | Own messages only, within the workspace's time limit. Deleting removes the text at once. A group owner or admin can delete any message in the group; the screen says who removed it. |
| Reactions | One of a known emoji list, up to 20 different ones per message |
| Replies and threads | A reply quotes a message the reader can see, otherwise it says "Earlier message". A thread hangs on one message, one level deep. |
| Groups | Owner, admin, member. A group always has an owner: the last owner chooses the next one before leaving. New members see messages from when they joined, unless the person adding them shares the history. "Who can send" is everyone, or owners and admins. |
| Who may use it | Only accounts tagged Employee (owner, 2026-12-27). External and system accounts and AI teammates never can. The earlier "every active account" choice is removed. |
| Plan limits | Defaults for Team and Enterprise: 200 and 1,000 people a group, 100 and 250 MB a file, 10 and 100 GB storage (owner, 2026-12-27). Platform admin can change them by plan and for one workspace. |
| Who may be added | Only accounts that may use Buddy Chat. The plan's and the workspace's group size both hold, checked under the chat's lock. |
| Blocks | A block stops direct messages both ways and is never told to the other person. In shared groups the messages stay, folded away for the person who blocked. Accepted (security review, 2026-12-27): somebody who tries hard can work it out, for example by comparing what happens on a direct message with what the person does elsewhere. Hiding it completely would mean pretending that messages arrive. The app never says it, and shows nothing before somebody tries to write. |
| Opening a direct chat | Told only to the person who opened it. The other one hears of it with the first message. |
| Buddies only | When the workspace requires buddies, a direct chat needs an accepted request before the first message |
| Switched off, or out of the plan | People who already have chats can still read them. Nothing can be sent or changed, and no live connection opens. A refused role or account closes everything. |
| Someone leaves the company | A deactivated account loses access and its live connection at once. The name stays on its messages. |
| Unread | Newest number minus last read number, without own messages. Muted chats do not count in the badge. |
| Live stream | `GET /api/buddy/stream`, read with `fetch` so the normal sign-in header is used. A token in the address is never accepted. |
| What the stream carries | Ids and numbers only, never text. The browser then asks for the changes. |
| Sign-in while connected | Session, account, role, plan and switch are checked again at least every 60 seconds, and at once on sign-out, deactivation and removal on the same server |
| Someone leaves a group | They keep the messages up to then, as they were then. What was edited or reacted to afterwards is left out, decided by the chat's change number (`toChangeSeq`), never by comparing times. Later deletions are shown. |
| Owners | An owner counts only while they can use Buddy Chat: active, an Employee, and with at least one role that may. |
| Live workspaces per server | At most 25, half of the database clients the app keeps. One more gets 503 and falls back to asking now and then. |
| Many senders in one chat | They wait in memory, up to 100 in a chat and 8 seconds, so that a busy chat holds one database connection and not all of them. After that `BUDDY_BUSY`. |
| Limits | Messages a minute from the settings, 30 edits, 60 reactions and 300 requests for changes a minute, 10 new groups a day, 3 streams per person. Catching up after a lost connection must not use up the general request limit of the app. |
| Typing and online | Kept in memory only and sent through the stream. Never stored. Not shown in groups above 50 people, or when the setting is off. |
| Retention | A nightly job deletes old messages in small batches, with their reactions, saves and search entries. A legal hold stops it for that person's chats. |
| Legal hold | A chat is held while anybody who is or was in it is on hold. Then nobody edits or deletes messages in it ("This message can't be changed at the moment."; the hold itself is not mentioned, and not shown in advance), and nobody who was in it can be erased: HR sees the reason and tries again when the hold has ended. Sending, reacting and reading go on. |
| Logs | No message text, group name, draft or buddy note in logs, errors or audit entries. The access log has no chat, message or person ids of Buddy Chat, and the request telemetry does not record who made its requests. |

## Usage and health dashboard, with alerts (step 2d)

Asked for by the owner on 2026-12-27. A section at the top of the "Buddy Chat" tab in Workspace settings, for super admins.

| Part | Shows |
|---|---|
| Status | One line: working, needs attention or not working, with each open problem, since when, and what to do |
| Use | Active people today, in 7 and in 30 days, and their share of the people who may use it; messages a day; direct and group chats; groups with no messages for 30 days |
| Health | Live connections now, delivery time, failed sends, reconnects, the nightly clean-up's last result, whether the keys open |
| Storage | Space used by chat data against the plan's share |
| Range | 7, 30 or 90 full days up to yesterday, compared with as many before. Today is shown by itself, because it is not over |

**Privacy:** totals only. No names, no group titles, no ranking of people, no "who talks to whom", no mood or productivity
measures, nothing about message content. A figure that stands for fewer than 5 people is shown as "fewer than 5".

What that means for each figure (after the review of 2026-12-27):

- What people *did* is measured by who can have done it, not by who was active: four who only read hide nobody who wrote alone. Messages and
  failed sends of a day show when at least 5 people wrote that day, reconnects when at least 5 were connected at the same moment. Whose the failed
  sends and reconnects were is not stored.
- Groups, direct chats and live connections show when at least 5 people are in them. How many of them there are may be small.
- Storage shows in whole megabytes, rounded up. Otherwise two days subtracted would tell how much one person wrote.
- **"7 active this week, 9 this month" stays as it is.** Each number stands for at least 5 people. Their difference says that two were here earlier in the
  month and not this week: not who, nor anything they did. The only ways to hide it would be to say "fewer than 5" of 7 people, which is false, or "not
  known", which is false too. The rule is therefore: numbers of people may be subtracted, numbers of what people did may never lead to fewer than 5.

**How it is counted:** a small table with one row a day and per measure, kept for 13 months, filled in the background. The
dashboard never counts the message table while somebody waits. A number that is not known shows as "not known", never as 0.

**Alerts** go to super admins as in-app notifications, and by email where the workspace's email rules allow that category.

| Alert | When |
|---|---|
| Keys do not open the chats | At once |
| Messages fail to save | More than 5 failures and over 5% of sends in 5 minutes |
| Live updates are slow or stopped | Over 10 seconds for 5 minutes |
| Nightly clean-up failed | Two nights in a row |
| Storage | 80%, and 100% |
| Unusual sending | Somebody reaches the sending limit in 10 or more minutes of an hour. The alert gives the number of people, not the names. |

One alert for each problem, repeated at most once a day while it lasts, and one message when it is solved. A problem that is solved and comes back is
the same kind of problem: it is told again a day after the last message at the earliest, and shows on the dashboard until then. "Solved" is said only of a
problem that was told, once. Quiet minutes do not solve "live updates are slow", only deliveries that are fast again do. Nights that failed before
Buddy Chat was switched off are not counted afterwards. Each alert has a
switch, on by default, and the storage percentage can be changed. Later phases add their own: scanner down, a virus found,
old virus definitions, and a report waiting for review.

If the database is down, no alert can be made from inside the app; the platform's own monitoring covers that.

## Not in this phase

Files, stickers, search and its index, library, pinned and saved messages, forwarding, reports, notifications outside the
app, link cards, AI help, "Make a ticket", leave and shift state. A control for these does not appear on screen until it
works. Nobody may switch the module on for real use before reports and search exist.

## Done when

- Tests prove that a non-member, a former member, a blocked person, another workspace and a super admin cannot read,
  write or receive anything they should not
- Two people sending at the same moment get different numbers; repeating a send never makes a second message
- An event that becomes visible late still arrives, once
- Removing someone cuts their live connection
- Text in the database is unreadable, and moved or changed text is refused
- Migrations are additive and pass on MySQL 8.4 and MariaDB
- The screens match the mockups at 320, 768, 1024 and 1440 pixels, light and dark, with keyboard and screen reader
- With the module off, no request beyond the status check is made
- Each alert is proven by causing its problem in a test: it is sent once, not repeated, and closed when solved
- The dashboard's answers hold no names, ids or titles, and only a super admin gets them

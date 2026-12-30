# Installable web app with push notifications

Step 1 of mobile. The store apps (Capacitor) come last and reuse the sending side.

## Goal

A person can put TimeSphere on the home screen of a phone or computer, and be told about news while it is closed. Nothing personal is stored
by the service worker, nothing private passes through the push services, and nobody gets a push that is meant for somebody else.

## Decisions

| Question | Decision | Why |
| --- | --- | --- |
| Name of the installed app | The workspace's display name, else its own name (multi-workspace installs), else "TimeSphere" | It is what the sidebar says. Somebody with two workspaces must tell two icons apart |
| Manifest | Made by the API per hostname: `GET /api/app/manifest.webmanifest`, public like the logo | One web build serves every workspace |
| Icons | A static set made from `favicon.svg` by `npm run icons -w apps/web`. With a workspace logo: the logo on a white square, made by `GET /api/app/icon/:kind` | Always square, maskable and Apple sizes, also for a wide logo |
| Shortcuts | My work, Timesheet, Inbox | Fixed: the manifest is public, so it must not say which modules a workspace has on |
| Service worker | `/sw.js`, without a library. It answers page loads only, network first, and shows `/offline.html` when the network fails | The app's files are cached by the browser with hashed names already. A worker that keeps no app code can never keep old code |
| Updates | It takes over at once and never reloads a page. The present "TimeSphere was updated" bar stays the only way to a new version | It holds no app code, so taking over changes nothing on an open page |
| Kill switch | `SERVICE_WORKER_ENABLED=false` on the API. The page and the worker itself ask `GET /api/app/config`, and the worker removes its cache and itself | Works without a new web build |
| Encryption and VAPID | Own code on `node:crypto` (RFC 8291, 8188, 8292), checked with the RFCs' own vectors | `web-push` is not installed |
| Keys | One key pair per server install: `WEB_PUSH_PRIVATE_KEY`. The public key is worked out from it | Two variables could disagree |
| Second channel | `PushDevice.channel` and one `PushChannel` interface. Only `WEB` exists | Capacitor adds a value and a sender, nothing else |
| Queue | In the memory of the server that wrote the notification or message; one retry, decided anew. A line for each push service, where workspaces take turns, and a rest for a service that does not answer | Exactly one server sends, so nothing is doubled. What a restart loses is still in the bell and the chat list |
| Quiet hours | The person chooses: hold outside working hours (default) or send. A chat follows the Buddy Chat choices as well | The same working hours the chat uses (`notices/hours.ts`) |
| Which chat messages | Exactly those for which Buddy Chat shows a short notice: direct messages and mentions | One set of rules (`getNotice`): muted, blocked, read, left, quiet |

## Data

Migration `20270301100000_web_push`, three new tables in each workspace:

- `PushSettings`: one row, `enabled`, off by default.
- `PushPersonChoice`: per person: which areas, names yes or no (no), outside working hours hold or send (hold).
- `PushDevice`: person, session, sealed address and keys, hash of the address (unique), hash of the server key, name such as "Chrome on
  Android 14", id of the browser (as in the session, indexed), created, last sent, failing since, last failed. No foreign keys, as in
  the neighbours: one without a living session gets nothing, and is deleted at night.

## What a push says

| | Title | Text | Opens |
| --- | --- | --- | --- |
| Tickets and projects | Name of the app | There is news about your work. | `/app/open/<id of the notification>` |
| Time, leave and approvals | Name of the app | There is news about your time or a request. | same |
| Everything else, all of HR | Name of the app | You have a new notification. | same |
| Chat | Name of the app | You have a new message. If the person allows names: "New message from Asha" or "Asha mentioned you" | `/app/chat/<id>` |

Never a title or text written elsewhere in the app, a ticket number, group name, message, amount, reason or the name of a candidate or
report. `/app/open/<id>` finds the real page after sign-in, from the person's own notification. Every payload has the same length.

## Threats

| Threat | Answer |
| --- | --- |
| A push after sign-out, a password change, or for a closed account | A device belongs to a session. It is asked again when sending: session alive, account active, role still has the module. Sign-out and a password change delete the devices; the browser also ends its own subscription |
| Shared browser | A sign-in ends the devices of other people in the same browser. The address is unique, so a new person takes it over. The worker compares the device in the payload with the one it knows, and shows a neutral text otherwise |
| Server is made to call inside addresses | https, no port or sign-in part, host on a list of four push services (Google, Mozilla, Microsoft, Apple). No redirects, 10 seconds, the answer is not read |
| Stolen database | Address and keys are sealed with `ENCRYPTION_KEY` |
| Flood | 10 devices for each person, 20 changes in 10 minutes, 20 pushes in 5 minutes for each device. The oldest device gives way |
| Browser closed on a shared computer | A sign-in without "Remember me" can't switch them on, and its devices get nothing |
| Password known to somebody else | Nothing to a password session that still has to choose a new password or set up required two-factor |
| Dead addresses | 404 and 410 delete at once. Failing for 14 days, and again within the last 3: deleted at night |
| The push service learns a pattern | Encrypted, one length, a topic that differs for each device. It still sees when and how often |
| Opens a foreign page | The worker opens only paths of this app below `/app/` |
| Keys in a log | Only error codes and the push service's name are logged |

## Tests

First: RFC vectors; the address list; what a payload can say, for every category; who gets one (session, account, choices, quiet hours, read,
muted); sign-out and password change; the worker's rules in a fake worker scope. Then the routes, export, erasure, migration on MySQL 8.4 and
MariaDB 10.4, the real browser against a fake push service.

## Not in this step

Store apps and their push channel, reading or writing offline, a badge count on the icon, answering from a notification, rich pushes. Real
push services and an iPhone can't be tried from here and need a trial before the switch is offered to customers.

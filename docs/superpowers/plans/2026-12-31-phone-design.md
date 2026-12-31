# The phone design: version 3, with a Classic look

> **Audience:** the owner, who approves it, and whoever builds it · **Type:** plan

**State.** Approved on 2026-12-31. Steps 1 to 6 are built, and so is step 7 except the try on a real phone. The design is off in every workspace. Next: the owner tries it on a real phone and decides about turning it on. It follows the approved choice of 2026-12-31: the design of mock-up version 3, and a
switch that gives it the look of version 1. The mock-ups are kept outside git, in `.superpowers/tracker/mobile-app-v3-kept/` and `mobile-app-v1-kept/`.

## Goal

On a phone, TimeSphere looks and moves like version 3: professional, quick with one hand, the working day first. Each person can switch
between two looks. Both looks have the same screens and the same features. The desktop pages stay as they are.

## Decisions

| Question | Decision | Why |
| --- | --- | --- |
| Where it is built | In the web app (`apps/web`), for narrow screens | The phone apps already open the workspace's web app. So one piece of work reaches the Android app, the iPhone app, the installed web app and the phone's browser, and a design change needs no new version in the stores |
| From which width | Below 1024 px, where the bottom menu is shown today. From 640 px (tablet, open fold) list and detail stand side by side | No third layout to look after |
| One set of screens | Version 3's layout and movement. A look changes only values: colours, fonts, corner radius, shadows, icon weight | A new feature then appears in both looks without extra work. Two layouts would mean building and testing every screen twice |
| The names | "Professional" (version 3, the default) and "Classic" (version 1's look) | |
| Where the look is saved | One more key, `look`, in the person's saved appearance, beside mode, colour and density | That field is JSON already, so the database does not change. It follows the person to every device |
| Light and dark | Both looks have both | |
| The person's own colour (accent) | Works in Professional. Classic has its own colours, and the setting says so | Navy and yellow with a third colour would not be readable everywhere |
| Workspace setting | An admin sets the look new people start with, and may fix one look for everybody | A company may want one appearance |
| While it is being built | A workspace switch "New phone design", off. Today's phone pages stay until it is on | Nothing changes for anybody before the owner says so. The switch and the old phone menu go when the new design is accepted |
| Rights, modules, plans | Not touched. The new menus use the same checks as the sidebar (`isVisible`, `pageAllowed`) | A new menu must never show what the old one hides |

## The two looks

| | Professional | Classic |
| --- | --- | --- |
| Main colour | Deep teal `#0a6b78`, header `#06323a` | Navy `#14203a`, header sky blue to evening colours |
| Highlight | Amber `#ffb224`, only for "now" | Sun yellow `#ffc233` |
| Headings, text | Red Hat Display, Red Hat Text | Gabarito, Figtree |
| Icons | Thin lines | Same icons, heavier |
| Home header | The day bar, with real daylight | The same day bar, drawn as the sun's path |

Fonts are served by the workspace itself, never by another company. Only the chosen look's fonts are loaded.

Not taken from version 1: its own order of screens. That is the price of one set of screens.

## Menus

Five places at the bottom, by role. Search, the inbox and "Create" are at hand on each of them, and "All pages" lists everything the person may open.

| Role | Menu |
| --- | --- |
| Employee | Home, Time, Work, Chat, Me |
| Manager | Home, Team, Work, Chat, Me |
| HR | Home, People, Requests, Chat, Me |
| Admin | Home, Admin, People, Chat, Me |

When a module is off or not allowed (chat, attendance, tickets), the next allowed page takes its place.

## Steps

Each step ends with pictures of the real screens in both looks, and with a check that the desktop pages have not changed.

1. **Foundation.** The `look` setting (shared list, server check, Profile, workspace setting), the values of both looks in light and dark, fonts, the "New phone design" switch, and both looks in the contrast check.
2. **Frame.** Top bar, bottom menu by role, "Create", all pages and search, sheets that rise from the bottom, messages with Undo, page movement, pull to refresh, side by side on tablets. From here every page of the app stands in the new frame and has the new buttons, fields, cards, lists and tables, also those that were not drawn.
3. **Every day.** Sign-in and its steps, Home for each role, inbox, punch in, attendance, corrections, time log, weekly timesheet, leave.
4. **Work and chat.** My work, board, ticket, new ticket, sprint, change request, Ask AI, chat and conversation. Private chat gets the new look only: its rules and its words stay.
5. **Me and team.** Pay, tax, expenses, documents, goals, learning, benefits, equipment, Ask HR, policies, surveys, settings, approvals, workload.
6. **HR and admin.** People, records, organisation, joiners, hiring, requests, payroll, leavers, reports, users, roles, modules, projects, security, audit log, AI use.
7. **Finish.** Empty, loading, offline and error screens everywhere, the start page of the phone apps in the same design, Help, a new Android test build, a try on a real phone, and a last review. Then the owner decides about turning it on.

Step 3 is the point to judge the design on a real phone before the other steps are built.

Found in step 1 and solved in step 2: pages that were too wide with text at 130%. In the frame no page is too wide from 320 to 851 px, at
100% or 130% text.

Left by step 2 for the steps after it:

- Tablets have the rail at the left and side panels, but list and detail stand side by side only once a page has had its own step.
- Some small controls that belong to one page (the tools of the text editor, the "This week" chips, the buttons of the team heat map) are
  still smaller than 44 px. Each is solved with its page, in steps 3 to 6.
- Firefox is checked in step 7, and a real iPhone when there is one: the Safari engine was only tried on Windows.

Left by step 3, because the app has no such feature or no such data today. Each would be a new feature with its own yes:

- Time: sending a whole week at once or taking it back, describing a day by voice, a time line that is dragged.
- Punch and attendance: a map, the office network or working from home on the punch screen; the time of the door log; the name of the person who
  decides a correction.
- Leave: who in the team is away on the calendar, and naming somebody who covers.
- Home: a status picker, the day's agenda, breaks, and the state of the servers.
- Inbox: the chips "Mentions" and "Approvals", and its own settings.
- Before sign-in: welcome, permission and language screens, an invitation by scan, and signing in with a face. The app has no passkeys.
- In the old dashboard, which Home opens as "figures", the squares of the heat map are 32 px wide and 44 px high.

Left by steps 4 to 6, for the same reason (no such feature or no such data today; each would need its own yes):

- My work, board, ticket: the chips "Assigned", "Watching" and "Done", the sprint block, faces and step counts on cards, a timer in the
  ticket's head, a voice note.
- Sprint, change request, Ask AI: "ahead of plan", "Remind", and the microphone.
- Chat: calls, video, local time, and how many of the team are at work.
- Team and approvals: country, place and local time of a person, the current task, moving a booking to somebody by a finger. The foot of an
  approval says "Reject", as everywhere in the app: a rejected timesheet can't be sent in again. Approvals have no Undo and no swipe.
- Pay and expenses: "Last pay" on Me and the breakdown in the salary list are left out on purpose, because every look at a salary is recorded.
  There is no six-month chart, no money total on Expenses, no scan, and no fields for merchant or guests.
- Goals, learning, HR help: course pictures, "For your role", "In short" on a policy, likes and thanks.
- People: counts on the chips, who is online, the history of a record, a page for a department by city, "Remind" and "Send welcome message",
  the average answer time of requests.
- Payroll and reports: a money total and a trend for the payroll month (the month holds only days).
- Hiring: a count for each stage on the job cards; ratings, résumé and messages as rows on the candidate page.
- Users, roles, projects: devices, two-step state, several invitations at once, access requests, time used and "at risk" on a project.
- Security, AI use, audit log: a security score, a spend limit, category chips, and an export of the audit log.

## What the mock-ups show and this plan does not build

Some drawn things are new features or need the phone itself, not design. Each needs its own yes.

| Drawn | What it needs |
| --- | --- |
| Lock screen, home screen widgets, quick controls, watch | Native code for each system. For iPhone also a Mac and an Apple account |
| Notifications in the store apps | Google's and Apple's push services, with accounts. The installed web app has notifications already |
| Vibration | Works in Android browsers. iPhones do not offer it to web pages |
| Face or fingerprint sign-in inside the store apps | To be tried in step 3. If the phone's web view refuses it, native code |
| Other languages | The app is in English today. Translating it is a project of its own |
| Scanning receipts, work badge, focus timer, world clock | New features. In step 3 to 5 each is checked against what the app has; what is missing is left out and listed for the owner |

## Checks

- **Each step:** type checks, lint, unit tests, and browser tests of its screens at 320, 360, 402, 440, 673 and 851 px, upright and sideways, in both looks, light and dark, with normal and large text: nothing too wide, touch areas of at least 44 px, readable contrast, everything usable by keyboard and screen reader, and calm when the phone asks for less motion.
- **The same screens for the same rights:** a test compares the new menus with the sidebar for each role and switched-off module.
- **Desktop unchanged:** pictures before and after at 1280 px.
- **Speed:** the first load on a phone may not get slower than today. Measured before step 1 and after each step.
- **Browsers:** Chromium and WebKit on each step, Firefox at the end.
- **Real phones:** Android from step 3. **An iPhone app can't be built or tried without a Mac;** until then only the web app in an iPhone's browser.

## Risks

| Risk | Answer |
| --- | --- |
| Shared parts are used by the desktop too | New values apply only below 1024 px and with the switch on. The desktop pictures catch a slip |
| Pages of 1,000 lines and more get a second layout inside | The layout is split out first, the data and the actions stay in one place |
| Work in progress reaches people | The switch is off, and nothing goes to `main` before the owner says so |

/**
 * The in-app help: every article, in one place, for BOTH of its consumers.
 *
 * WHY THIS LIVES IN `packages/shared` and not in the web app: the Help page renders these articles
 * and Ask AI answers "how do I…" questions from them, and those are different processes — the page
 * is a browser bundle, the assistant is the API. Two copies of "how to raise a change" would
 * disagree within a month, which is the exact failure this repo has now fixed three times
 * (connectors, proposal target types, the pitch exports). One module, two importers, and a search
 * function they share — so what the page shows and what the assistant says are the same words
 * filtered by the same role predicate.
 *
 * THE RULES FOR WRITING AN ARTICLE, because docs rot in a specific way here:
 *  - Every claim maps to shipped UI. `where` is a real navigation path; `steps` are the real
 *    clicks. The marketing pages' rule applies doubly to documentation — a doc that describes a
 *    button that isn't there costs more trust than no doc.
 *  - `roles` is the VIEWER gate, absent meaning everyone. It drives the Help page's filter and the
 *    assistant's, through the same helper, so neither can show an employee a super-admin SOP.
 *  - `needs` names a part of the product that a workspace may not have. Without it the article is hidden from everyone, on
 *    both surfaces. Leave it off the article that says how to switch that part on: its `roles` are the people who can.
 *  - `screenshot` names a file in `apps/web/public/product/` — the twelve real captures. No
 *    screenshot is invented for an article that lacks one; a test asserts every named file exists.
 *  - Keywords carry the words people actually type ("raise", "SOP", "FAQ"), not taxonomy.
 */

import type { RoleName } from "./index.js";

/** A part of the product that not every workspace has. The page and the server each say which of these the person has. */
export type HelpModule = "buddy";

export interface HelpArticle {
  /** Stable anchor — the Help page's deep link and the assistant's reference. */
  id: string;
  category: HelpCategory;
  title: string;
  /** Who this is FOR. Absent = every role. Also the visibility gate on both surfaces. */
  roles?: RoleName[];
  /** Shown only to people who have this part of the product. Absent = no such condition. */
  needs?: HelpModule;
  /** The navigation path, as a person would read it. */
  where: string;
  /** When somebody should reach for this. One or two sentences. */
  when: string;
  /** The actual clicks, in order. */
  steps: string[];
  /** Anything worth knowing that is not a step — limits, gotchas, what happens next. */
  notes?: string;
  /** A file in apps/web/public/product/. Only real captures. */
  screenshot?: string;
  keywords: string[];
}

export const HELP_CATEGORIES = [
  "Getting started",
  "Timesheets",
  "Tickets",
  "Change management",
  "Buddy Chat",
  "Dashboards & reports",
  "People & roles",
  "People (HR)",
  "AI",
  "Workspace settings",
  "Platform & operations"
] as const;
export type HelpCategory = (typeof HELP_CATEGORIES)[number];

const ADMIN: RoleName[] = ["ADMIN", "SUPER_ADMIN"];
const APPROVERS: RoleName[] = ["MANAGER", "TEAM_LEAD", "ADMIN", "SUPER_ADMIN"];
const SA: RoleName[] = ["SUPER_ADMIN"];
/** Said on every article about salary, until a payroll professional has checked the calculation. */
const SALARY_TRIAL = "TimeSphere's salary calculation is not checked by a payroll professional. Use it for trials only.";
/** Articles about the Attendance & Leave settings, which an HR Admin runs too. */
const ATTENDANCE_SETTINGS: RoleName[] = ["ADMIN", "HR_ADMIN", "SUPER_ADMIN"];

export const HELP_ARTICLES: HelpArticle[] = [
  /* ── Getting started ─────────────────────────────────────────────────────────────────────── */
  {
    id: "sign-in",
    category: "Getting started",
    title: "Signing in",
    where: "The sign-in page at /login",
    when: "Every session. The page shows only the methods your workspace has switched on.",
    steps: [
      "Pick a method: Continue with Google / Microsoft / single sign-on if your admin enabled them, or the Password tab.",
      "If your workspace uses a directory (LDAP / Active Directory), switch to the Directory tab and use your directory credentials.",
      "Press the round fingerprint sensor (or Enter) to sign in — it scans while your credentials are checked, turns green on success and red on failure.",
      "Wrong workspace? Use “Not your workspace? Find yours” at the bottom — every workspace has its own address.",
      "Only know your email address? Open Find your workspace, type it, and enter the six-digit code sent to that address. You will get a list of every workspace that address can sign in to, with a link to each.",
      "Remember me is off by default. Unticked, your session ends when you close the browser; tick it on your own device to stay signed in for up to 30 days.",
      "Forgot your password? Use Forgot password: the link works once, for 30 minutes, and at most three are sent to one address an hour. A workspace that signs in through SSO only doesn't offer it — use your company's sign-in button.",
      "Five wrong passwords lock the account for 5 minutes; each further wrong one locks it for 15, then 60 minutes. Resetting your password lifts the lock straight away.",
      "If an administrator set your password, you'll be asked to choose your own before anything else opens. You get an email whenever your password changes.",
      "If single sign-on fails, the sign-in page says why — cancelled, expired, your account isn't active, no free seat, or your administrator hasn't allowed new accounts from your address."
    ],
    notes:
      "Already signed in? Opening /login sends you straight into the app. To sign in as somebody else on a shared machine, sign out first from the profile menu. The fingerprint is the submit button, not a biometric check. Your workspace address is part of who you are signing in as: the same email address can belong to two different workspaces with different names, roles and passwords, so the page always shows which workspace you are about to enter. If your company address has no workspace name in front of it, you will be taken to Find your workspace instead of a sign-in form — there is no one workspace that address belongs to.",
    keywords: ["login", "log in", "sso", "google", "microsoft", "ldap", "directory", "password", "fingerprint", "workspace", "find workspace", "wrong workspace", "which workspace", "verification code", "two accounts", "same email", "remember me", "forgot password", "reset password", "locked", "lockout", "too many attempts", "change password"]
  },
  {
    id: "profile-and-appearance",
    category: "Getting started",
    title: "Your profile, avatar and theme",
    where: "Profile menu (top-right avatar) → Profile; theme toggle in the top bar",
    when: "First day, and whenever your details change.",
    steps: [
      "Open the profile menu (your avatar, top right) and choose Profile. If your workspace has People (HR), these settings are on the Account tab.",
      "Upload a profile photo — images are re-encoded, and scanned first when your admin has malware scanning on.",
      "Add your phone number so approvers can reach you about urgent items.",
      "Until you choose a theme, the app follows your device's light/dark setting, including changes while the app is open. Toggle light/dark with the sun/moon button in the top bar or Toggle theme in the command palette to save an explicit choice for this browser. The top-bar button uses a sweep animation unless reduced motion is enabled.",
      "Under Profile → Appearance, pick System, Light or Dark, and one of seven accent colours. The choice saves to your profile the moment you click it — no Save button — so every device you sign in on matches, and a saved profile choice wins over whatever this browser remembered from before.",
      "Every accent meets WCAG AA contrast in both themes; that was measured, not assumed (npm run check:contrast re-measures it), and the default Teal is the app's own primary.",
      "Density: Comfortable (the default) or Compact, which tightens the type scale while every button and field keeps its 44px target. It saves to your profile like the theme and accent."
    ],
    keywords: ["profile", "avatar", "photo", "phone", "theme", "dark mode", "light mode", "appearance", "accent", "colour", "color", "system theme", "palette", "density", "compact"]
  },
  {
    id: "keyboard-shortcuts",
    category: "Getting started",
    title: "Keyboard shortcuts",
    where: "Anywhere in the app. Press ? to see the full list for your role.",
    when: "When you would rather not reach for the mouse: opening the palette, logging time, raising a ticket, or jumping between pages.",
    steps: [
      "Press Ctrl K (⌘ K on a Mac) to open the command palette from anywhere, even while typing in a field. Search pages, records and actions together; a full question can be handed directly to Ask AI.",
      "Press ? to open the shortcuts dialog. It lists only the shortcuts your role can use.",
      "Press N to go and log time, or C to create a ticket (the dialog opens on arrival).",
      "Press G then another letter to jump: G H home, G L log timesheet, G T tickets, G W my work, G I inbox, G P your profile.",
      "In the Inbox: J and K move between items, E marks the selected item done (or undoes it), S snoozes it until later today. These four work only on the Inbox page."
    ],
    notes:
      "Single keys and sequences are ignored while you are typing in a field, an editor or an open dialog, so a letter is always just a letter there. The browser keeps Ctrl N, Ctrl T and Ctrl W for itself, which is why none of the app's shortcuts use them.",
    keywords: ["keyboard", "shortcut", "shortcuts", "hotkey", "palette", "command", "ctrl k", "cmd k", "g t", "?", "inbox", "triage", "j k"]
  },
  {
    id: "contextual-ai-copilot",
    category: "Getting started",
    title: "The contextual AI copilot",
    where: "The sparkle button at the lower-right of every app page",
    when: "When you want an answer about the work on the screen without leaving your current workflow.",
    steps: [
      "Press the sparkle button. The suggested questions adapt to the page you are viewing.",
      "Choose a suggestion or ask in plain language; press Enter to send, or Shift Enter for a new line.",
      "Read the answer in the side panel while the current page remains in place.",
      "With a ticket open, an \"Asking about: This ticket\" chip sits above the box, so \"this\" and \"here\" mean that ticket. The same works for the sprint selected on Sprints, a project whose dialog is open on Projects, and a person you opened on Users, Team or Attendance → Team (\"This sprint\", \"This project\", \"This person\"). Remove it with its × to ask without it.",
      "Choose Open full Ask AI history when you need previous answers, charts, feedback or the complete capability list."
    ],
    notes: "The copilot uses the same permission-filtered tools as Ask AI. It can only read data your role may already see.",
    keywords: ["copilot", "contextual", "assistant", "sparkle", "side panel", "ask ai", "suggestions"]
  },
  {
    id: "notifications",
    category: "Getting started",
    title: "The notification bell",
    where: "Top bar → the bell",
    when: "Anything addressed to you lands here: approvals waiting, mentions, escalations, release announcements.",
    steps: [
      "Click the bell to open the panel; unread items are marked.",
      "Click a notification to jump to the thing it is about.",
      "Release announcements appear here once per upgrade — What's new in the profile menu keeps the full history.",
      "In the Inbox (sidebar → Inbox), notices that say the same thing about the same place are shown as one row with a ×N beside it, so a run of a hundred alerts cannot bury everything else. Nothing is lost: marking that row done marks all of them, the count beside the tab still counts every notice, and opening the row lists each different message it stands for."
    ],
    keywords: ["notifications", "bell", "alerts", "unread", "mentions", "inbox", "duplicate", "repeated", "grouped"]
  },
  {
    id: "install-app",
    category: "Getting started",
    title: "Put the app on your phone or computer",
    where: "Profile → App and notifications",
    when: "You want to open it from your home screen or desktop, in its own window, instead of looking for the browser tab.",
    steps: [
      "On Android, or on a computer with Chrome or Edge: open the menu under your picture and choose Install the app.",
      "On an iPhone or iPad: open the app in Safari, tap Share, then Add to Home Screen.",
      "Open it from the new icon and sign in once."
    ],
    notes: "It is the same app and is always up to date. It needs a connection: without one it says that you are offline, and nothing of your data is kept on the device. To remove it, delete the icon as with any other app; sign out first if the device is not yours.",
    keywords: ["install", "app", "phone", "mobile", "android", "iphone", "ipad", "home screen", "desktop", "offline", "pwa"]
  },
  {
    id: "phone-design",
    category: "Getting started",
    title: "Find your way in the new phone design",
    where: "Any page, on a phone or tablet",
    when: "Your workspace has switched on the new phone design and you want to know where things are, or change how it looks.",
    steps: [
      "Move between the main places with the menu at the bottom. On a tablet, or with the phone on its side, it stands at the left.",
      "Press Me for everything about you: time, leave, pay, documents and settings.",
      "Press the magnifier at the top to search for a page, a person or a ticket.",
      "Press + to start something new: the choices fly out of the button, such as a punch, a time entry or a leave request.",
      "Pull a page down to load it again.",
      "To change the look, open Profile → Account → Look and theme and choose Professional or Classic, and light or dark."
    ],
    notes: "Both looks have the same pages and buttons. If you can't choose a look, your administrator has set one for everybody. Without a connection the app pauses, keeps what you typed and goes on by itself. Computers keep the design they have. At the bottom of Me you see which version of the app and of the workspace you use, and if the app is older than the workspace: copy it when you report a problem.",
    keywords: ["app version", "build", "latest version", "phone", "tablet", "mobile", "new design", "look", "professional", "classic", "theme", "menu", "navigation", "dark mode", "offline"]
  },
  {
    id: "phone-design-setup",
    category: "Workspace settings",
    title: "Switch on the new phone design",
    roles: SA,
    where: "Workspace settings → Branding → Phone design",
    when: "People should get the new design on their phones and tablets.",
    steps: [
      "Switch on New phone design. Everybody gets it the next time they open the app.",
      "Choose the look people start with: Professional or Classic.",
      "Switch on Same look for everybody if people should not choose their own."
    ],
    notes: "It changes screens narrower than 1024 pixels only; computers stay as they are. Switch it off again at any time: nothing is lost, and everybody is back in the old design the next time they open the app.",
    keywords: ["phone design", "mobile", "look", "professional", "classic", "branding", "switch on", "tablet"]
  },
  {
    id: "phone-weather",
    category: "Getting started",
    title: "See the weather on Home",
    where: "Home, on a computer, phone or tablet",
    when: "Your workspace shows the weather and you want it where you are, or not at all.",
    steps: [
      "Open Home. When your browser or phone asks whether the app may know your location, allow it.",
      "You see the city, the weather and the position it is for. Press the weather for more: what it feels like, humidity, wind, rain, UV under a clear sky, sunrise and sunset, the next hours, and whose forecast it is.",
      "If you refused before, press Use my location, and allow the location for this site in your browser's or phone's settings.",
      "To switch the weather off, open Profile → Account → Look and theme and choose Off under Weather."
    ],
    notes: "The app asks for your position when Home opens and again when you come back after half an hour. Your device rounds it to about 1 kilometre before it sends it. Your server asks a weather service about the area around it (about 11 kilometres), without your name, and does not store it or use it for attendance. Without a position your server looks up a rough city from your internet address at GeoJS and marks it approx.; that can be another city. City names come from GeoNames and are looked up on your own server. A line tells you when rain is expected as your shift ends, and about storms and great heat. The choice is kept on this phone or computer.",
    keywords: ["weather", "rain", "temperature", "location", "forecast", "phone", "home", "privacy", "credit", "met norway", "open-meteo"]
  },
  {
    id: "phone-weather-setup",
    category: "Workspace settings",
    title: "Switch on the weather on Home",
    roles: SA,
    where: "Workspace settings → Branding → Weather on Home",
    when: "People should see the weather where they are at the top of Home, on phones and computers, and when it rains as their shift ends.",
    steps: ["Switch on Weather on Home."],
    notes: "Each person sees the weather where they are, never that of the office. Your server asks the Norwegian Meteorological Institute, whose forecast covers the whole world and is free for business use, about the area around their device (about 11 kilometres) without a name. Without a position, their internet address goes to GeoJS for a rough city. Nothing has to be set up; whoever runs the server should put a contact address into WEATHER_CONTACT. With a paid plan at Open-Meteo, put its key into WEATHER_API_KEY and that service is asked instead.",
    keywords: ["weather", "phone design", "location", "met norway", "open-meteo", "switch on", "branding"]
  },
  {
    id: "menu-daily-pages",
    category: "Getting started",
    title: "The menu: daily pages, All pages and pins",
    where: "The menu on the left, or the menu button on a small screen",
    when: "To find a page, or to keep one close.",
    steps: [
      "The menu shows up to eight pages that suit your role, and the page you are on.",
      "Choose All pages to see everything you can open, and type in Find a page.",
      "Use the pin beside a page to keep it in the menu, under Pinned. Use it again to remove it.",
      "Choose Show the full menu for every section and the project list. Show the short menu goes back."
    ],
    notes: "Pins and your menu choice are kept in this browser only. Ctrl+K (⌘K on a Mac) also finds pages. In the phone design, All pages has the same daily pages on top.",
    keywords: ["menu", "sidebar", "navigation", "find a page", "pin", "pinned", "all pages", "full menu", "missing page"]
  },
  {
    id: "phone-widget",
    category: "Getting started",
    title: "See your day on your phone's home screen",
    where: "Android app: Profile → Home-screen widget",
    when: "You want to see your shift, your punch and your leave without opening the app.",
    steps: [
      "In the Android app, open Profile and choose Home-screen widget.",
      "Switch on Show my day on the home screen, then tap Add the widget. If your phone doesn't ask, hold an empty place on the home screen, choose Widgets, then TimeSphere.",
      "The button opens the app where you punch. It does not punch for you. If you are signed out, you sign in first."
    ],
    notes: "It shows today's shift or Day off, when you punched in or out, and the days left of up to three kinds of leave. Hold it to change its size; a small one shows less. Everybody who sees your home screen can read it. It never shows your name, your workspace's address or the reason for a day off. As of is when the app last updated it: if you punch somewhere else, open the app. It is cleared when the day is over, when you sign out and when you switch it off. With several workspaces it shows the one you opened last. It is not available on iPhone yet.",
    keywords: ["widget", "home screen", "android", "punch", "shift", "leave balance", "phone"]
  },
  {
    id: "device-notifications",
    category: "Getting started",
    title: "Get notifications on your phone or computer",
    where: "Profile → App and notifications",
    when: "You want to know about messages, approvals and tickets while the app is closed.",
    steps: [
      "On the device that should get them, sign in with Remember me ticked, switch on Show notifications here and allow them when the browser asks. On an iPhone, put the app on the home screen first.",
      "Under What they are about, switch off what you don't need.",
      "Choose what happens outside your working hours. As it comes, you get none then, and they are not sent later: the bell and the chat list have everything.",
      "If you approve requests, switch on Decide from notifications to see who asks for what and approve with one press. To reject, open the request.",
      "Press Send a test beside the device, and look at another window: nothing is shown while you are using the app.",
      "To stop them on a device you no longer have, press Remove beside it in the list."
    ],
    notes: "A notification says only that there is something, never a message, a salary or the reason for a leave, unless Decide from notifications is on. Anyone who holds your phone can then read it and press the button, even when it is locked. A request with something to look at first, such as a colleague who is off on the same day, has no button. Each button works once, for a day, and ends when you sign out or the request changes. Show who wrote in chat adds the sender's name, which others can read on a locked screen. Signing out or changing your password ends them on that device. Without Remember me they can't be switched on: that sign-in ends with the browser, and the next person at the device would get them. Some servers end a sign-in that is not used for a while, such as 8 hours; notifications then stop that long after you last used the app, and start again when you sign in. Show notifications here says how long it is for you. Company news and celebrations covers announcements, surveys, training, policies, holidays, new colleagues and birthdays; those name their kind, such as A survey for you, or say that there is a notification, and never the title. Nothing arrives if your administrator has not switched them on.",
    keywords: ["push", "notifications", "phone", "device", "mobile", "alerts", "lock screen", "working hours", "quiet", "chat", "remove device", "approve", "decide", "lock screen button"]
  },
  {
    id: "device-notifications-setup",
    category: "Workspace settings",
    title: "Allow notifications on devices",
    roles: ["SUPER_ADMIN"],
    where: "Workspace settings → Email channels → Notifications on devices",
    when: "People should be able to get notifications on their phones and computers.",
    steps: [
      "Check the card. If it says that the server is not set up, whoever runs the server adds the key it names.",
      "Switch on Allow notifications on devices.",
      "Allow deciding from notifications is on: approvers may choose it for themselves. Switch it off to forbid it; every button already sent stops working.",
      "Tell people to switch them on for each device, in their profile."
    ],
    notes: "They travel through the services of Google, Apple, Mozilla or Microsoft, encrypted, and name no content, except for an approver who chose to decide from notifications. Switching this off stops all of them at once; people's devices stay on their lists for when you switch it on again. Which company news is told at all is set in the Company news card below it.",
    keywords: ["push", "notifications", "devices", "phone", "vapid", "key", "switch on", "mobile"]
  },

  {
    id: "company-news",
    category: "Workspace settings",
    title: "Choose which company news people are told",
    roles: ["SUPER_ADMIN"],
    where: "Workspace settings → Email channels → Company news",
    when: "You want birthdays, new colleagues, holidays and closing surveys to reach people, or some of them not.",
    steps: [
      "Open the Company news card. Everything is on at first.",
      "Switch off what your company does not want. Each switch counts from the next round, within 15 minutes.",
      "For birthdays and work anniversaries, Celebrations must be on under People (HR), Welcome moments on Home.",
      "For the new colleague notice, enter joining dates and managers on People, Edit."
    ],
    notes: "People are told in the morning of their own time zone, in the bell and on devices they switched on, never by email. A team is somebody's manager, the people with the same manager, and the people who report to them. Nobody is told twice. Whoever chose not to be shown in Celebrations is not named and gets no greeting. Each person can switch Company news and celebrations off for their devices in their profile; the bell still has it.",
    keywords: ["birthday", "anniversary", "new colleague", "holiday tomorrow", "survey closes", "company news", "notifications", "switch off"]
  },

  /* ── Timesheets ──────────────────────────────────────────────────────────────────────────── */
  {
    id: "log-time",
    category: "Timesheets",
    title: "Logging a timesheet entry",
    where: "Sidebar → Log timesheet",
    when: "Daily, for the work you actually did — entries feed approvals, utilisation and the client-facing record.",
    steps: [
      "Pick the project, then module and submodule — the pickers only offer what you are assigned to.",
      "Set the date, start time and hours. You can log for today and back as far as your workspace allows (7 days unless your admin changed it) — older days are greyed out in the calendar — and not for a future day. Overlapping another of your entries is flagged before you save.",
      "Describe the task. “Refine with AI” tightens grammar and clarity only — it will not add facts or change numbers, because an approver signs this text.",
      "Attach evidence if useful (files are scanned first when scanning is on), then save. The entry starts as a draft.",
      "Submit it to start the review clock — your manager sees it instantly."
    ],
    notes: "A daily-cap warning appears when your own hours for that day (rejected ones aside) pass 12 — it is a warning on this form, not a rule. “Today” is your own calendar day, from your profile's time zone, and the back-date limit counts back from it: with the default 7 days, on a Tuesday the earliest day you can log is last Tuesday. A super admin sets the window — a number of days, today only, or no limit — under Workspace Settings → Ticketing → Timesheet back-dating. The limit applies when you create an entry, when you move one to another date, and when you submit a draft — a draft left until it is older than the window can no longer be submitted, so submit or delete it in time. Correcting the hours or project of an entry that is already saved does not move its date and is still allowed. The dashboard's “No entry for today yet” banner is the shortcut back here.",
    screenshot: "timesheet.png",
    keywords: ["log", "time", "timesheet", "entry", "hours", "submit", "draft", "task", "attachment"]
  },
  {
    id: "draft-my-week",
    category: "Timesheets",
    title: "Draft my week from your ticket work",
    where: "Log timesheet → Draft my week (the panel above the entry form)",
    when: "At the end of a day or week, when your hours went into tickets and you'd rather check a draft than rebuild the week from memory.",
    steps: [
      "Open Log timesheet and choose This week or Last week in the Draft my week panel.",
      "Press Find this week's work. You get suggested entries, grouped by day, built from the tickets you updated or commented on.",
      "Each row shows the ticket, project and module, the activity type, the time slot and how much activity it came from. A \"module guessed\" tag means the ticket had no module and the project's first one was used.",
      "Untick anything that isn't right, then press Add as drafts.",
      "Open History to adjust any draft and submit it — nothing is submitted for you."
    ],
    notes:
      "Suggestions only fill the time still free on each weekday up to today: your daily capacity (weekly capacity ÷ 5, otherwise 8 hours) minus what you have already logged, split by how active each ticket was, in quarter hours and never under half an hour. A ticket already on a timesheet for that day is not suggested again, and deleted tickets never are. If a row can't be added (an overlap, a project you are no longer on), it stays ticked with the reason beside it.",
    keywords: ["draft my week", "suggest", "auto fill", "autofill", "prefill", "week", "from tickets", "ai timesheet", "draft"]
  },
  {
    id: "two-factor",
    category: "Getting started",
    title: "Two-factor sign-in",
    where: "Profile → Two-factor sign-in",
    when: "To protect your account with a code from your phone, or when your workspace requires it.",
    steps: [
      "Open Profile and press Set up two-factor.",
      "Scan the QR code with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Authy). Can't scan? Type the key shown beside it.",
      "Enter the 6-digit code the app shows and press Turn on two-factor.",
      "Save the ten recovery codes — copy or download them. Each one signs you in once if you lose your phone, and they are not shown again.",
      "From now on, after your password you'll be asked for the current code. Lost your phone? Choose Use a recovery code on that step."
    ],
    notes:
      "Two-factor applies to password sign-in; Google, Microsoft, SAML and directory sign-ins use your company's own checks. A code works once. Wrong codes count toward the same temporary lockout as wrong passwords. Running low on recovery codes? Make new ones from Profile (the old ones stop working). If your workspace requires two-factor, you'll be taken to setup at your next sign-in and can't turn it off; a super admin turns the requirement on under Workspace Settings → Single sign-on (Require two-factor sign-in), after setting it up on their own account.",
    keywords: ["two-factor", "2fa", "mfa", "authenticator", "totp", "one-time code", "verification code", "recovery code", "lost phone", "security"]
  },
  {
    id: "fingerprint-sign-in",
    category: "Getting started",
    title: "Sign in with fingerprint or face",
    where: "The TimeSphere phone app, and Profile → Fingerprint or face sign-in",
    when: "To open the phone app without typing your password each time.",
    steps: [
      "Set up a fingerprint or face in your phone's own settings, if you haven't yet.",
      "Open the TimeSphere app and sign in with your email and password. The app asks whether to use your fingerprint or face next time: choose Switch it on and answer your phone's question.",
      "Said Not now, or use two-factor? Open Profile → Fingerprint or face sign-in, enter your password (and a code from your authenticator app), and choose Switch it on for this phone.",
      "Next time, tap your account on the sign-in page and answer your phone's question. Your password always works as well: choose Use a password or another account if the form is not open.",
      "Do several people use this phone, or do you have several accounts? Each one switches it on once (this needs the newest app; an older one keeps only the last). The sign-in page then asks Who is signing in? and shows each account with its name and email. Edit takes an account off the phone.",
      "Lost the phone? Open Profile in any browser, remove it under Fingerprint or face sign-in, and end its session under Signed-in devices. Your administrator can do it for you by resetting your password."
    ],
    notes:
      "Only in the phone app, on Android 10 or newer, for people who sign in with a password. Your password is not saved, and your fingerprint or face never leaves the phone. The phone can't tell whose fingerprint it was: everyone whose fingerprint or face is saved in the phone's settings can open every account listed there. A phone holds up to five accounts of a workspace. It stops when you change your password or your two-factor sign-in, and when a fingerprint or face is added to the phone: sign in with your password once and switch it on again. You can have five phones, and get a mail when one is added or removed. If you close your phone's question twice, wait half a minute. A super admin can switch it off for everybody under Workspace Settings → Single sign-on.",
    keywords: ["fingerprint", "face id", "touch id", "biometric", "face unlock", "phone app", "sign in without password", "passwordless", "lost phone", "remember password"]
  },
  {
    id: "close-without-fix",
    category: "Tickets",
    title: "Closing a ticket without a fix",
    where: "Tickets → a ticket's status (the pill in the list, the ticket's status, or a drag to Closed on the board)",
    when: "When a ticket won't be fixed — a duplicate, out of scope, or works as designed.",
    steps: [
      "Change the ticket's status to Closed straight from Open, In progress or Reopened.",
      "Say why in the box that appears, for example \"Duplicate of WEB-12\" or \"Works as designed\".",
      "Press Close without a fix. The reason is added to the ticket as a comment."
    ],
    notes: "Keep it open cancels and nothing changes. A ticket that was resolved first closes without the question. An assigner or admin can reopen a closed ticket later.",
    keywords: ["won't fix", "wont fix", "close", "duplicate", "out of scope", "reject ticket", "closed"]
  },
  {
    id: "timesheet-statuses",
    category: "Timesheets",
    title: "What the timesheet statuses mean",
    where: "Sidebar → History (your entries), or the dashboard's This week card",
    when: "When you want to know where an entry is in the pipeline.",
    steps: [
      "DRAFT — not submitted yet. You can edit or delete it; approvers (and anyone who can view reports) can see it, and an approver can edit or submit it for you.",
      "PENDING — submitted, waiting on a decision. You can still edit it and your reviewer is told; changing the date, times, project or module restarts the review clock and removes the identity-verified badge. A submitted entry can't be deleted.",
      "APPROVED — locked into the record at the rate that applied on approval. An approver (never you) can Reopen it with a reason: it goes back to pending, the frozen rate is cleared, and you're told.",
      "REJECTED — comes back with the approver's note. You can't edit or resubmit it: log a fresh entry for that time (the rejected one no longer holds the slot)."
    ],
    keywords: ["status", "draft", "pending", "approved", "rejected", "resubmit", "history"]
  },
  {
    id: "attendance-punch-in",
    category: "Timesheets",
    title: "Punch in for the day",
    where: "The punch-in prompt when you open the app, or Sidebar → Attendance (shown once your workspace turns attendance on)",
    when: "When your workspace has attendance on and you want to mark the start of your working day, or you were asked to.",
    steps: [
      "Open the app on a working day. If you have not punched in, a prompt appears (a bottom sheet on a phone).",
      "If your workspace asks for location, accept the one-time consent and allow the browser to share it. If the browser cannot, your network address is used instead where the workspace allows it.",
      "If your workspace asks for face verification, follow the on-screen check. A weak enrolment links you to the pose wizard to improve it.",
      "Press Punch in. A ring scans while your location is found (with the accuracy it found), then closes into a tick; if your workspace has work sites it also says which site you were at. If something goes wrong the prompt says why (location blocked, took too long, or outside every work site) and Try again is one press away. The prompt does not return that day once you are in.",
      "Optional mode: you can dismiss the prompt, then the banner, and either stays away for the rest of the day. Mandatory mode: the app is locked to Profile and sign-out until you punch in."
    ],
    notes:
      "A punch recorded by a device, HRMS, API or CSV import counts too, and you then see a small notice instead of the prompt. Weekends and workspace holidays never ask. Punch-in time, source and (if collected) location are visible to your manager and the workspace's admins.",
    keywords: ["punch", "punch in", "attendance", "check in", "clock in", "location", "face", "mandatory", "banner"]
  },
  {
    id: "attendance-missed-day-reason",
    category: "Timesheets",
    title: "Give a reason for a missed day",
    where: "Sidebar → Timesheet → log time for a past working day",
    when: "When you add the first entry for a past working day that has no time logged and your workspace requires a reason.",
    steps: [
      "Pick the past date and fill the entry as usual.",
      "A reason field appears. Choose one of the listed reasons (for example Sick, Travel or Forgot).",
      "If the reason needs a note (Other always does), write it in the note box.",
      "Save or submit. The reason is recorded once for that day."
    ],
    notes:
      "There is no approval step. Weekends and workspace holidays never ask. The same rule applies to the API and the AI assistant, which answer with a clear field error naming the reason code.",
    keywords: ["missed day", "reason", "forgot", "sick", "past date", "backdate", "attendance"]
  },
  {
    id: "attendance-my-attendance",
    category: "Timesheets",
    title: "See my attendance and insights",
    where: "Sidebar → Attendance → My attendance",
    when: "When you want your recent punch-ins, day status and your own patterns.",
    steps: [
      "Open Sidebar → Attendance. My attendance is the first tab.",
      "Read the last 30 days: each day shows its status (present, weekend, holiday or absent) and your punch-in time.",
      "Scroll to the analytics for your own punch-in consistency and timesheet follow-through.",
      "Where your plan includes AI insights and your admin turned them on for individuals, suggestions appear beside the numbers; otherwise you get the rule-based tips."
    ],
    notes: "Only you see this view. Suggestions are built from aggregates, never raw coordinates, face data or anyone else's text.",
    screenshot: "attendance-my.png",
    keywords: ["my attendance", "history", "insights", "analytics", "punch history", "suggestions"]
  },
  {
    id: "attendance-team-activity",
    category: "People & roles",
    title: "Check team attendance and a person's timeline",
    roles: ["MANAGER", "TEAM_LEAD", "ADMIN", "SUPER_ADMIN"],
    where: "Sidebar → Attendance → Team",
    when: "When you want to know who has punched in today, who is missing a timesheet, or what one person did on a given day.",
    steps: [
      "Open Sidebar → Attendance → Team. Today lists everyone you can see with their day status.",
      "Filter by status or by source (web, API, webhook, MCP, CSV), or search by name.",
      "Open a person to see a profile with today's status, four weekly figures (attendance %, average in-time, hours and late days), a 7-day strip of punch-in to punch-out, and their activity grouped by day. Filter the activity by punches, sign-ins, timesheets, reminders or leave and reasons. On a phone it opens full screen.",
      "Open Leave calendar (Calendar on a phone) for the week or month: every person's day shows as present with hours, late, half day, absent, on leave (pending is dashed), holiday or weekend, with a legend and a team summary of attendance %, late arrivals, leave days and absent days. Attendance % is present working days over working days that are over, so weekends, holidays and approved leave never count against anyone.",
      "Switch to Insights for team aggregates and suggestions.",
      "On the Team board, the Late tile counts everyone in your scope who punched in after the expected start (only when an admin switched lateness on), not just the people on the current page. A suggestion you dismiss under Insights stays dismissed for that view and date range, on every device."
    ],
    notes:
      "Managers see their direct reports; admins and super admins see everyone. Insights for groups smaller than the workspace minimum are suppressed so no individual can be inferred.",
    screenshot: "attendance-team.png",
    keywords: ["team", "attendance", "who punched in", "absent", "timeline", "manager", "reminders", "insights"]
  },
  {
    id: "attendance-org-insights",
    category: "Dashboards & reports",
    title: "Read organisation-wide attendance insights",
    roles: ["ADMIN", "SUPER_ADMIN"],
    where: "Sidebar → Attendance → Organisation",
    when: "When you want punch-in and timesheet patterns across the whole workspace.",
    steps: [
      "Open Sidebar → Attendance → Organisation.",
      "Read the rates for the default window (the last 30 days).",
      "Open the suggestions panel: rule-based tips always show; AI suggestions appear when the plan includes them and organisation insights are switched on under Workspace Settings → AI → Capabilities & autonomy."
    ],
    notes:
      "Aggregates only: small groups are hidden, and no raw location or face data is exposed here. AI suggestions are cached for the frequency chosen in settings.",
    keywords: ["organisation", "organization", "org", "analytics", "attendance insights", "AI suggestions"]
  },
  {
    id: "attendance-setup",
    category: "Workspace settings",
    title: "Switch on and configure Attendance",
    roles: ATTENDANCE_SETTINGS,
    where: "Workspace Settings → Attendance & Leave",
    when: "When you want punch-in, holiday calendars and missed-day reasons for the workspace.",
    steps: [
      "Check your plan: attendance is on Team and above; integrations and AI insights are Enterprise (a platform administrator can also grant them per workspace). Without it the tab shows an upgrade note and the server refuses the calls.",
      "Open Workspace Settings → Attendance & Leave and switch Overview on (a super admin or an HR Admin makes the changes). AI insights, the weekly team summary, Sources & integrations and Import & export stay with a super admin.",
      "Punch-in: choose Off, Optional or Mandatory, and whether location and face verification are off, optional or required.",
      "Reminders: set the hour for the punch-in nudge. It goes to every active person, whatever their role, on a working day with no punch from any source. Choose which roles get the email in Workspace Settings → Email channels, on the Punch-in reminder row (every role is ticked by default).",
      "Working days & holidays: add a calendar (the first is the default), then its holidays; assign another calendar to people who follow a different one.",
      "Missed-day reasons: keep, edit or add reasons and mark which need a note. Deleting asks you to confirm. While the reason rule is on, at least one reason must stay enabled, and the rule cannot be switched on with none.",
      "Privacy & retention: set the location consent wording and how many days raw location evidence is kept.",
      "Roster (optional): switch on Use a weekly roster so managers plan the week for the people who report to them, choose the Shifts used by the roster, and set Allow shift swaps. It is off at first. Switching it off later removes published days from tomorrow on and ends waiting swaps."
    ],
    notes:
      "Everything defaults to off for existing workspaces. Working days come from the Planning settings. Leave types, balances and approvals are in the Leave sections and need the leave-management entitlement (Enterprise by default).",
    keywords: ["attendance", "settings", "enable", "holiday", "calendar", "reasons", "punch in mode", "plan", "tier", "retention", "roster", "shift swaps"]
  },
  {
    id: "roles-and-access",
    category: "Workspace settings",
    title: "Choose what each role can use (Roles & access)",
    roles: SA,
    where: "Workspace Settings → Roles & access",
    when: "When a role should not have a module, or part of one, at all: its menu entry, its pages and the actions behind them.",
    steps: [
      "Open Workspace Settings → Roles & access. Modules are the rows, grouped by area, and roles are the columns. On a phone, pick one role at a time.",
      "Open a module to see its parts. Use Search modules, the area chips or the state filter to find one.",
      "Press a cell to switch it off or back on for that role. If other modules depend on it, or it needs one that is off, you are asked first.",
      "Open a module's details to see what it needs, what stops without it, what it works with, and the pages and emails it covers.",
      "Press View as role to see what that role can use.",
      "Press Review and save. The check shows how many people notice, what stops, approvals still waiting and what the role can use after saving. Then press Save changes.",
      "To undo, open a role's name for Back to standard or Copy setup from, or press Standard for all, then save."
    ],
    notes:
      "This only takes away: a role never gets something it did not already have, and super admins always have everything. Nothing is deleted, and switching a module back on brings its records back. Cells also say when a module is not in your plan, is switched off for the whole workspace, or is not available to that role. A change applies within a few seconds and the other super admins are told. If somebody else saved while you were working, your changes are kept: press Load the latest, check and save again. A person who opens a page their role no longer has sees a notice that it is not available for their role.",
    keywords: ["roles", "access", "permissions", "module", "switch off", "hide menu", "not available for your role", "view as role", "restrict"]
  },
  {
    id: "attendance-sources",
    category: "Workspace settings",
    title: "Send attendance from devices, HRMS, API or CSV",
    roles: ADMIN,
    where: "Workspace Settings → Attendance & Leave → Sources & integrations",
    when: "When punches come from a biometric device, an HRMS or another system and should count the same as a web punch-in.",
    steps: [
      "Open Sources & integrations (needs the attendance-integrations entitlement, Enterprise by default).",
      "Add a source: name it, choose the person field it matches on (email, employee code or external id) and a priority.",
      "Copy the webhook URL and the secret shown once. Sign each request with HMAC and send an idempotency key; replayed or stale requests are rejected.",
      "Press Send test event to prove signing works. It is logged as a test and records no attendance.",
      "For scripts, issue a Public API key with the attendance:write or attendance:read grant and call POST /attendance/punches. MCP clients get the punch_in, get_my_attendance and list_holidays tools.",
      "For a one-off load, import a CSV: validate first, then commit.",
      "Check the delivery log for unmatched people and replay them after fixing the employee code."
    ],
    notes:
      "When two sources report the same day the higher priority wins and the other punch is kept for audit. Deleting a source stops it immediately; past records and the log stay. Reference: docs/API.md.",
    keywords: ["integration", "webhook", "biometric", "hrms", "api key", "csv import", "mcp", "source", "device", "hmac"]
  },
  {
    id: "leave-apply",
    category: "Timesheets",
    title: "Apply for leave and track your requests",
    where: "Sidebar → Attendance → Leave (shown once your workspace turns leave on)",
    when: "When you need time off, or want to see where a request stands or what your balance is.",
    steps: [
      "Open Sidebar → Attendance → Leave. Apply is the first view.",
      "Pick the leave type (for example Privilege, Casual or Sick). Your balance for it is shown.",
      "Choose the first and last day. For half a day, set the part of the day on the first or last date.",
      "Add a reason if you wish. If the type needs a supporting document beyond a number of days, attach it.",
      "Check the summary and submit. Your approver is named on the form.",
      "My requests lists every request with its state. Cancel one that is still open from there; Holidays shows your calendar."
    ],
    notes:
      "Your Profile shows your leave balance, who approves your leave and a link to your attendance history. On a day you are on leave or on a holiday the timesheet entry screen says so (for example \"You're on leave today (PL)\"), and on the Home dashboard's logging grid a leave or holiday cell links to your request or the holiday calendar. Ask AI can answer \"what's my leave balance?\" and \"is my leave approved?\"; it never repeats a reason. Approved leave and holidays reduce your expected hours and never ask for a missed-day reason. Leave sent in from an HRMS may arrive already approved or wait for a re-approve, depending on how your admin set the integration.",
    keywords: ["leave", "time off", "vacation", "sick", "casual", "balance", "half day", "holiday", "apply", "request"]
  },
  {
    id: "leave-approve",
    category: "Timesheets",
    title: "Approve leave requests",
    roles: ["MANAGER", "TEAM_LEAD", "ADMIN", "SUPER_ADMIN"],
    where: "Sidebar → Attendance → Team → Approvals",
    when: "When a person who reports to you has asked for leave.",
    steps: [
      "Open Sidebar → Attendance → Team. Approvals lists the requests waiting on you (on a wide screen it sits beside the board).",
      "Open a request to see the dates, type, balance and any document, then Approve or Reject. A rejection can carry a reason.",
      "To clear several, switch on bulk mode, tick the requests and approve them together after the confirmation.",
      "The Leave calendar tab shows who is away and when.",
      "The Attendance item in the sidebar shows a count of the requests waiting on you; it refreshes every couple of minutes."
    ],
    notes:
      "If a person has no manager, an admin approves; a super admin can override. Comp-off requests appear in their own list beside the leave inbox and are decided the same way. Going away? Set Approval cover so someone decides for you. A decision cannot be undone from this screen. Reasons are visible to approvers only. Ask AI's \"who's off this week?\" (and the MCP tool who_is_off) answers for your reports only, with names, types and dates, never a reason.",
    keywords: ["approve leave", "reject leave", "bulk approve", "leave calendar", "approvals", "manager", "team"]
  },
  {
    id: "leave-cancel-admin",
    category: "Timesheets",
    title: "Cancel someone's approved leave (admins)",
    roles: ADMIN,
    where: "Sidebar → Attendance → Team → Leave calendar → Cancel someone's approved leave",
    when: "When approved leave has to be withdrawn, for example a booking made in error, including leave that has already started.",
    steps: [
      "Open Sidebar → Attendance → Team and choose the Leave calendar tab.",
      "Under Cancel someone's approved leave, find the person and press Cancel leave….",
      "Write a reason saying why (5 to 500 characters). It is required: the person is told it and it is kept in the audit log. The confirm button stays off until the reason is long enough.",
      "Press Cancel leave. The days go back to the person's balance."
    ],
    notes:
      "Changed in 7.0.0: admins and super admins both see this card, and both need a comment to cancel someone else's leave (the API answers 422 LEAVE_CANCEL_COMMENT_REQUIRED without one). Since 9.1.0 the admin's reason follows the same 5 to 500 character rule as the super admin's. Cancelling your own leave needs no comment.",
    keywords: ["cancel leave", "withdraw leave", "revoke leave", "admin", "super admin", "comment", "credit reversal"]
  },
  {
    id: "attendance-revoke-super-admin",
    category: "Timesheets",
    title: "Revoke someone's attendance (super admins)",
    roles: ["SUPER_ADMIN"],
    where: "Sidebar → Attendance → Team → Who's in → a person",
    when: "When a punch or an approved attendance correction should not stand, for example a shared badge or a correction approved by mistake.",
    steps: [
      "Open Sidebar → Attendance → Team and click the person on Who's in.",
      "Under Revoke attendance (super admin), press the day you want to revoke.",
      "Write a reason of at least 5 characters. It is required: the person sees it and it is kept in the audit log.",
      "Press Revoke attendance."
    ],
    notes:
      "The punch is kept on record but no longer counts: the day shows as not punched, the person is told in-app with your reason, and they can punch in again (today) or ask for a correction (a past day). An approved correction for that day is revoked with it and stops counting against the monthly limit. The person's day history shows who revoked it, when and why. Only super admins see this; admins and managers do not. Super admins cancelling approved leave also give a reason of 5 to 500 characters, which the person sees in My requests.",
    keywords: ["revoke attendance", "void punch", "cancel attendance", "revoke correction", "regularization", "super admin", "reason", "punch again"]
  },
  {
    id: "attendance-revoke-correction-super-admin",
    category: "Timesheets",
    title: "Revoke an approved attendance correction (super admins)",
    roles: ["SUPER_ADMIN"],
    where: "Sidebar → Attendance → Team → Approvals → Approved corrections",
    when: "When an attendance correction was approved by mistake and should not stand.",
    steps: [
      "Open Sidebar → Attendance → Team. On a wide screen the Approvals rail is beside Who's in; on a phone choose the Approvals tab.",
      "Under Approved corrections, find the person and day and press Revoke correction….",
      "Write a reason of 5 to 500 characters. The Revoke correction button stays off until it is long enough.",
      "Press Revoke correction."
    ],
    notes:
      "The correction is cancelled and the punch it wrote is voided but kept on record. It stops counting against the monthly correction limit, the person is told in-app with your reason, and they can ask for a new correction for that day. The list covers corrections approved for the last 90 days. Each revoke is kept in the audit log. Only super admins see this card.",
    keywords: ["revoke correction", "undo correction", "regularization", "approved correction", "super admin", "reason"]
  },
  {
    id: "comp-off",
    category: "Timesheets",
    title: "Request comp-off for working a weekend or holiday",
    where: "Sidebar → Attendance → My attendance → Comp-off",
    when: "When you logged time on a weekend or a holiday and your workspace has comp-off switched on.",
    steps: [
      "Log the hours you worked on that day in your timesheet first: comp-off is judged on them.",
      "Open Sidebar → Attendance → My attendance. In the Comp-off card pick the day you worked, or tap the day on the calendar and press Request comp-off for this day.",
      "The card says what the day earns: half a day from 4 hours, a full day from 8 (your admin may set other thresholds), or why it does not qualify.",
      "Add a note for your approver if you like and press Request comp-off. Your approver is told.",
      "Once approved, the days are added to your Compensatory off (CO) balance; apply for leave of that type as usual. A pending request can be cancelled from the same card.",
      "You get an email, as well as the bell notice, when your request is approved or rejected. Under Balance history on My attendance the credit reads Comp-off credit, and an unused one that lapsed reads Comp-off expired."
    ],
    notes:
      "Only weekends and holidays in your own calendar count (an optional holiday only if you took it). One open request per day, up to 60 days after it. If your admin set an expiry, an unused credit lapses that many days after approval; whatever you have already taken is never taken back.",
    keywords: ["comp-off", "comp off", "compensatory off", "weekend work", "holiday work", "time in lieu", "toil", "CO"]
  },
  {
    id: "attendance-shifts",
    category: "Timesheets",
    title: "Set up shifts and rosters",
    roles: ["SUPER_ADMIN"],
    where: "Workspace Settings → Attendance & Leave → Shifts",
    when: "When some people do not work the workspace day, for example a night shift or a Sunday-to-Thursday week.",
    steps: [
      "Open Workspace Settings → Attendance & Leave and choose Shifts.",
      "Add a shift: a name, when it starts and ends, the break in minutes and its working days. A shift that ends before it starts runs past midnight.",
      "Under Who works which shift, pick the shift, then a person or a manager (their whole team), and the date it starts from. Press Assign.",
      "From that date the person's punch-in, lateness and the point a day counts as missed follow the shift. They see Your shift on My attendance."
    ],
    notes:
      "A night shift counts on the day it starts: punching in at 02:00 on a 22:00-06:00 shift belongs to the previous evening's shift, and the day is only marked missed after the shift has ended. A person's own assignment beats their team's; the newest start date wins. People without a shift keep the workspace day.",
    keywords: ["shift", "roster", "night shift", "rota", "working hours", "schedule", "lateness"]
  },
  {
    id: "attendance-corrections",
    category: "Timesheets",
    title: "Ask to correct a missed or wrong punch",
    roles: ["EMPLOYEE", "TEAM_LEAD", "MANAGER", "ADMIN", "SUPER_ADMIN"],
    where: "Attendance → My attendance → open a past day",
    when: "When you forgot to punch in or out, or the recorded time is wrong, and your workspace has turned corrections on.",
    steps: [
      "Open Attendance → My attendance and tap the day in the calendar.",
      "Press Request correction. Enter the punch-in time and, if you have it, the punch-out time.",
      "Write a short reason and press Send request. Your manager is told.",
      "Once approved, the day shows the corrected times. You can cancel a request while it is still waiting."
    ],
    notes:
      "Corrections are off unless an admin turns them on (Workspace Settings → Attendance & Leave → Corrections), with a limit on how many days back and how many a month. Only past days can be corrected. Your reason is seen only by you and the person who decides. Managers decide from the Attendance team view; an active approval delegate can decide on their behalf. The original punch is kept in the history. Deciders are emailed when a request arrives and you are emailed the decision, under the same Email channels switches as leave requests (Leave and attendance requests, Leave and attendance decisions); the reason is never in the email.",
    keywords: ["regularisation", "regularization", "correction", "missed punch", "forgot to punch", "punch out", "attendance correction", "fix attendance"]
  },
  {
    id: "attendance-work-sites",
    category: "Timesheets",
    title: "Set up work sites",
    roles: ["SUPER_ADMIN"],
    where: "Workspace Settings → Attendance & Leave → Work sites",
    when: "When you want punches to say where they happened (At Head office, Outside work sites) without anyone seeing a location.",
    steps: [
      "Open Workspace Settings → Attendance & Leave and choose Work sites.",
      "Add a site: a name, its latitude and longitude (or press Use my current location while you are there), and a radius in metres.",
      "Optionally choose what happens when someone punches in from the web outside every site: Label only, Allow and flag, or Block. This needs location turned on.",
      "Punches now show At <site> or Outside work sites, and the organisation breakdown can be grouped by Location label."
    ],
    notes:
      "Nobody, including managers, sees a coordinate: only the site label. A punch is matched to the nearest site whose circle contains it. Punches without a location, or with no sites defined, keep their usual label. Pausing a site stops new punches matching it; labels already recorded stay. The rule also covers punching in through an AI assistant (MCP), which cannot share a location: Block refuses it and Allow and flag records it flagged. Badge devices, the kiosk, the attendance API, webhooks and CSV imports are trusted integrations and are not held to the rule.",
    keywords: ["work site", "geofence", "office location", "location label", "site", "outside work sites", "radius"]
  },
  {
    id: "attendance-overtime",
    category: "Timesheets",
    title: "See and claim your overtime",
    roles: ["EMPLOYEE", "TEAM_LEAD", "MANAGER", "ADMIN", "SUPER_ADMIN"],
    where: "Attendance → My attendance → Overtime",
    when: "When your workspace counts overtime and you want to see it, or claim a week when claims need approval.",
    steps: [
      "Log your hours in your timesheet as usual: overtime is worked out from them.",
      "Open Attendance → My attendance. The Overtime card lists the last eight weeks: hours logged, hours expected, and the overtime.",
      "If your workspace asks for approval, press Claim beside a finished week. Your manager (or their active delegate) decides it from the Team view, and it counts in the Attendance badge.",
      "A claim can be cancelled while it is still waiting."
    ],
    notes:
      "Expected hours are your shift's on its working days, else the workspace day; nothing is expected on a weekend, a holiday or full-day leave, and half on a half day. A night shift counts on the day it starts. A day's overtime is what you logged above the expected day (beyond the daily threshold); a week's is the larger of its days' total and its excess over the expected week (beyond the weekly threshold), never both. Team and organisation views show only totals for groups at or above the smallest group size, never a ranking of people.",
    keywords: ["overtime", "OT", "extra hours", "claim overtime", "hours above", "payroll overtime"]
  },
  {
    id: "attendance-overtime-setup",
    category: "Timesheets",
    title: "Turn on overtime",
    roles: ["SUPER_ADMIN"],
    where: "Workspace Settings → Attendance & Leave → Overtime",
    when: "When payroll or managers need hours above the expected day and week.",
    steps: [
      "Open Workspace Settings → Attendance & Leave and choose Overtime.",
      "Switch on Count overtime and set the daily and weekly thresholds (0 counts any excess).",
      "Optionally switch on Overtime needs approval: people then claim each finished week and their approver decides.",
      "Save. The payroll export gains an overtime column: approved hours when approval is on, otherwise the computed hours. A week counts in the month its Monday falls in."
    ],
    notes:
      "Off by default and needs Attendance on. With it off, the payroll export and analytics are exactly as before.",
    keywords: ["overtime settings", "overtime threshold", "overtime approval", "payroll overtime"]
  },
  {
    id: "leave-policy-scopes",
    category: "Timesheets",
    title: "Limit leave types and holiday calendars by employment type or site",
    roles: ["SUPER_ADMIN"],
    where: "Workspace Settings → Attendance & Leave → Leave types / Working days & holidays; People → Edit",
    when: "When contractors, interns or a particular office get different leave or public holidays.",
    steps: [
      "On People, edit each person and set their Employment type and, if you use work sites, their Work site.",
      "Under Leave types, edit a type and tick who it applies to: employment types and/or work sites. Nothing ticked means everyone.",
      "Under Working days & holidays, tick the sites or employment types a calendar is for, and press Save scope.",
      "People now see, apply for and accrue only the leave types in their scope, and get their site's calendar unless they are assigned one of their own."
    ],
    notes:
      "Calendar order: a person's own calendar, then a scoped calendar that matches them (a site match first), then the default. Someone whose employment type is not set is outside a type-scoped policy. Existing balances are kept; an out-of-scope type simply stops accruing and is refused on apply.",
    keywords: ["employment type", "contractor leave", "intern leave", "part time", "location", "site holidays", "leave policy", "scope", "eligibility"]
  },
  {
    id: "leave-gender-eligibility",
    category: "Timesheets",
    title: "Give maternity leave to women and paternity leave to men",
    roles: ["SUPER_ADMIN", "ADMIN"],
    where: "People → Edit (Gender); Workspace Settings → Attendance & Leave → Leave types",
    when: "When a leave type applies to one gender only, such as maternity or paternity leave.",
    steps: [
      "On People, edit each person and set their Gender. You can also fill the Gender column in the user import (FEMALE, MALE or OTHER; F and M work too).",
      "Under Leave types, edit Maternity leave and choose Women only under Who can take it. Edit Paternity leave and choose Men only. Tick Granted per event on both so they never show as lapsing in the leave liability.",
      "Each person now sees, applies for and accrues only the types for their gender. Everyone else is refused with \"That leave type does not apply to you.\""
    ],
    notes:
      "Someone whose gender is not recorded cannot take a gender-restricted type, so record gender before you restrict a type. Gender is visible only to people who can manage users; it is never shown on team views. Leave already taken stays in the history.",
    keywords: ["maternity", "paternity", "gender", "female", "male", "women", "men", "parental leave", "eligibility", "who can take leave"]
  },
  {
    id: "leave-sandwich-rule",
    category: "Timesheets",
    title: "Count weekends and holidays inside a leave (sandwich rule)",
    roles: ["SUPER_ADMIN"],
    where: "Workspace Settings → Attendance & Leave → Leave types → Edit",
    when: "When your leave policy counts the weekend or holiday sandwiched between leave days.",
    steps: [
      "Open Leave types, edit the type and switch on Sandwich rule. Save.",
      "From then on a request of that type counts every weekend and holiday fully between its leave days: Friday to Monday costs 4 days, not 2.",
      "The Apply screen says how many enclosed days it counted."
    ],
    notes:
      "Off by default. Days at the start or end of a request are never counted (Saturday to Monday costs 1). A half day at either end still encloses the gap. Requests made before you switched it on keep their days; cancelling one gives back exactly what it took.",
    keywords: ["sandwich", "sandwich leave", "weekend in leave", "holiday in leave", "intervening holidays"]
  },
  {
    id: "attendance-kiosk-setup",
    category: "Timesheets",
    title: "Set up a punch-in kiosk (QR code)",
    roles: ["HR_ADMIN", "SUPER_ADMIN"],
    where: "Workspace Settings → Attendance & Leave → Kiosk / QR punch",
    when: "When people should punch in at the office door by scanning a code with their own phone.",
    steps: [
      "Open Workspace Settings → Attendance & Leave and choose Kiosk / QR punch.",
      "Switch on Let people punch in by scanning a kiosk's QR code, and save.",
      "Add a kiosk: give it a name and, optionally, the work site it stands at. Copy the device token shown: it is shown only once.",
      "On the kiosk device (a tablet or a screen), open /kiosk on your workspace's address and paste the token. It shows a QR code that changes every 30 seconds, and straight after each scan.",
      "Lost a device? Revoke it. Rotate gives a new token and stops the old one at once. When an HR Admin adds a kiosk or rotates its token, the super admins get a notice."
    ],
    notes:
      "Off by default and needs Attendance on. A kiosk punch counts as being at the kiosk's site, so the work-site rule never blocks or flags it; it records no location. When the face check is required for punch-in, people do it on their own phone after scanning, exactly as for a web punch. Codes are signed, last about a minute and work once, for one person: a photographed or forwarded code is refused; a code from one workspace never works in another.",
    keywords: ["kiosk", "QR code", "qr punch", "scan to punch in", "front door", "tablet punch", "device token"]
  },
  {
    id: "attendance-kiosk-punch",
    category: "Timesheets",
    title: "Punch in by scanning the kiosk",
    roles: ["EMPLOYEE", "TEAM_LEAD", "MANAGER", "ADMIN", "SUPER_ADMIN"],
    where: "The kiosk screen at your office → your phone's camera",
    when: "When your office has a punch-in kiosk.",
    steps: [
      "Point your phone's camera at the QR code on the kiosk and open the link.",
      "Sign in if asked, then press Punch in. If your workspace requires a face check, it runs on your phone first.",
      "You see Punched in and the time. Scanning again the same day just says you are already in."
    ],
    notes: "Use your own phone and your own account. The code changes every 30 seconds; if it has expired, scan again.",
    keywords: ["kiosk", "scan", "QR", "punch in at office", "qr code punch"]
  },
  {
    id: "celebrations",
    category: "Timesheets",
    title: "Birthdays and work anniversaries this week",
    roles: ["EMPLOYEE", "TEAM_LEAD", "MANAGER", "ADMIN", "SUPER_ADMIN"],
    where: "Dashboard; Attendance → Team → Leave calendar; Profile → Birthday and work anniversary",
    when: "When your workspace shows birthdays and work anniversaries, and you want to add yours or stay out of it.",
    steps: [
      "A super admin or an HR Admin switches it on under Workspace Settings → People (HR) → Welcome moments on Home. Admins set each person's join date on People → Edit.",
      "On your Profile, add your birthday under Birthday and work anniversary and press Save birthday.",
      "To stay out of it, switch off Show me in Celebrations and the This week strip. Nobody is then told about your day, and you get no greeting for it either.",
      "The Dashboard and the Team leave calendar show a This week strip with everyone in your workspace who has a day this week.",
      "On your own birthday or work anniversary, Home in the phone app greets you: candles, a card, your colleagues' wishes as balloons, or your name in the sky. It plays once that day; Play again shows it again, and Skip or Back ends it.",
      "On a holiday of your own holiday calendar, the phone Home greets you with a picture of that day, often with one thing to touch.",
      "Admins: under Welcome moments on Home, switch the own-day and holiday welcomes on or off, and preview, edit or switch off each holiday's design. Create with AI makes a draft that shows only after Use this design."
    ],
    notes:
      "Off by default. Only the day and month are shown, never the year or an age. Anniversaries show years of service from the first year. Only you and super admins can see your birth year.",
    keywords: ["birthday", "work anniversary", "celebrations", "join date", "this week", "opt out", "holiday greeting", "welcome moments", "Diwali"]
  },
  {
    id: "celebrations-page",
    category: "Timesheets",
    title: "The Celebrations page and sending wishes",
    roles: ["EMPLOYEE", "TEAM_LEAD", "MANAGER", "ADMIN", "SUPER_ADMIN"],
    where: "Sidebar → People → Celebrations (or See all on the This week strip)",
    when: "When you want to see whose birthday or work anniversary is today, this week or in the next 30 days, read their message, or send them a wish.",
    steps: [
      "Open Celebrations under People in the sidebar, or press See all on the Dashboard's This week strip.",
      "Today shows anyone celebrating today with their message. If nobody is, Next up says who is next and in how many days.",
      "This week shows a card per person. Press Message & send a wish to turn the card over and read the full message and the wishes.",
      "Type a wish of up to 280 characters and press Send wish. You can send one wish per celebration and delete your own with the bin button.",
      "Coming up lists the next 30 days, grouped by week. Use the All, Birthdays and Work anniversaries tabs to filter. Switch between Cards, Table and Calendar; on a busy calendar day a stack of avatars opens the full list of people, and a person there shows their job title and a Send wishes button."
    ],
    notes:
      "Everyone in the workspace sees everyone, whatever their role or team; people who opted out are not shown. Wishes are open during the week of the celebration and you cannot wish yourself. Cards show a profile card on hover. Each message is written once (by AI when Celebration messages is on under Workspace settings → AI → Capabilities & autonomy, labelled Written by AI, otherwise from hand-written templates) so everyone sees the same words; it never mentions an age. The person celebrating gets one notification in the bell, which counts all wishes, and on their devices at most one an hour, never an email, and can remove any wish on their own wall. Admins can delete any wish, and deletions are recorded in the audit log.",
    keywords: ["celebrations", "birthday", "work anniversary", "wishes", "wish", "coming up", "message", "next up"],
    screenshot: "celebrations.png"
  },
  {
    id: "people-search",
    category: "People & roles",
    title: "Find anyone in the company and see where they sit in the org chart",
    where: "Sidebar → My team (Org chart) → Search everyone in the company",
    when: "You need a colleague's work email, job title or manager, or want to see where they sit in the reporting lines.",
    steps: [
      "Open My team (called Org chart if you approve no one's work). Everyone signed in has the search box.",
      "Type at least 2 letters of a name, work email, job title or department. Up to 20 people are shown.",
      "Each result shows the person's photo, name, job title, department, work email and reporting line, from the top of the company down to them.",
      "Press View in org chart to open the chart at that person: their managers are expanded and their box is highlighted. Everyone signed in sees the whole company's org chart, showing only name, work email, photo, designation and role."
    ],
    notes: "Only work details are shown: never a personal email, phone number, HR record, pay or documents. Deactivated accounts, AI agents and system accounts are never listed. Searches are limited to 60 a minute per person.",
    keywords: ["people search", "find colleague", "directory", "work email", "org chart", "reporting line", "manager", "who is", "search everyone"]
  },
  {
    id: "profile-cards-and-people-csv",
    category: "People & roles",
    title: "Edit a person's profile, and import or export people as CSV",
    roles: ADMIN,
    where: "Sidebar → People (User Management) → a person's name; Export CSV and Import CSV above the table",
    when: "When you need to fill in or correct a person's details, or load or download many people at once.",
    steps: [
      "Open People and press a person's name. The profile dialog has sections for identity, work (job title, department, employee ID, manager, work site), contact (phone, GitHub username) and dates (join date; date of birth for super admins).",
      "Change what you need and press Save. The table and the person's other screens update as soon as the dialog closes. Inviting someone uses the same dialog.",
      "While People (HR) is on, the birthday is shown read-only here because it is part of the person's HR profile: press Open their HR profile and change it through an HR request.",
      "To download everyone, press Export CSV. The file carries every field above, so you can edit it and upload it again.",
      "To load people, press Import CSV and choose a file. Headers are matched loosely (Designation or Job title, Employee ID, DOB); a column the import does not know is ignored. Every row is checked on its own: one bad date does not block the other rows, and the result lists what was skipped and why."
    ],
    notes:
      "Department is a new field; the Team page can filter and group by it. Only a super admin can export or import a date of birth: for anyone else the column is left out and a value in an uploaded file is dropped with a warning on that row. A workspace-wide profile card (photo, name, job title, department) now appears on Celebrations and the Team map.",
    keywords: ["profile", "user management", "import users", "export users", "csv", "department", "employee id", "phone", "github", "bulk users", "job title", "profile card"]
  },
  {
    id: "attendance-team-filters",
    category: "People & roles",
    title: "Filter, sort and group the Team page",
    roles: APPROVERS,
    where: "Sidebar → Attendance → Team",
    when: "When the team is large and you want one department, manager or site, or want to find someone fast.",
    steps: [
      "Open Sidebar → Attendance → Team. Above the views is the filter bar: search by name, and pick one or more Departments, Managers and Locations (work sites).",
      "Sort by name, department, manager or site, and choose Group by to get a headed section for each.",
      "Large teams are paged; use the page controls under the list.",
      "The same filters apply to Who's in (cards, table and map), the Team calendar and Insights, so the figures always describe the people you are looking at.",
      "Export CSV honours the filters too."
    ],
    notes:
      "You only ever see the people you could already see: managers their direct reports, admins everyone. Insights for a filtered group smaller than the workspace minimum are hidden, so a filter cannot be used to single someone out.",
    keywords: ["filter", "team filter", "department", "group by", "sort", "location", "site", "manager filter", "paging", "large team"]
  },
  {
    id: "attendance-punch-map",
    category: "People & roles",
    title: "See where people punched in on the map",
    roles: APPROVERS,
    where: "Sidebar → Attendance → Team → Who's in → Map",
    when: "When you want to see whether punches came from the office or somewhere else.",
    steps: [
      "Open Sidebar → Attendance → Team and switch Who's in from Cards or Table to Map.",
      "Each work site is drawn as a circle of its allowed radius. Each person is a pin coloured inside, near or outside the site.",
      "Press a name in the side list to fly to its pin; press a pin for the person, job title, status and distance.",
      "Super admins can switch on a real street map under Workspace Settings → Attendance & Leave → Work sites → Show punch locations on a street map. It loads map images from OpenStreetMap (or the Tile URL you set)."
    ],
    notes:
      "By default the map is an offline drawing and the browser makes no outside request. Managers, leads and admins see status and one coarse distance from the site, never a coordinate. Only a super admin sees the real coordinates and the street map. Self-hosting: if your web server sets a Content-Security-Policy, add the tile host with the CSP_IMG_SRC setting (docs/DEPLOYMENT.md).",
    keywords: ["map", "punch location", "street map", "openstreetmap", "geofence", "radius", "where did they punch", "csp_img_src", "tiles"],
    screenshot: "attendance-map.png"
  },
  {
    id: "attendance-guards",
    category: "Timesheets",
    title: "Punch and leave warnings, and cancelling leave that starts today",
    where: "Punch-in prompt; Attendance → Leave → Apply; Attendance → Team → Insights",
    when: "When the app warns you about a punch on a leave day, a leave request over days you worked, or an unexplained day.",
    steps: [
      "Applying for leave over a day you already punched in shows a warning with the time you punched, so you can fix the dates before sending. Your approver sees a note too.",
      "Punching in on a day of approved leave asks what you want to do. If the leave starts today you can Cancel my leave there: give a reason of 5 to 500 characters and the days go back to your balance.",
      "The next working day after a day with no punch, no leave and no reason, you get a nudge to explain it. Managers see the list under Team → Insights, with a period of 7, 14, 30 or 90 days.",
      "Leaving early on a short day offers to make it a half day."
    ],
    notes:
      "You can cancel your own leave only when it starts today. Leave that started earlier can still only be cancelled by an admin, with a reason. Each guard is a setting under Workspace Settings → Attendance & Leave → Reminders; the unexplained-day nudge and the weekly unexplained-days digest for managers are on by default, the rest follow the module. Every cancel is audit-logged.",
    keywords: ["guard", "warning", "leave today", "cancel my leave", "punch on leave", "unexplained day", "nudge", "half day", "short day", "self cancel"]
  },
  {
    id: "attendance-team-insights",
    category: "Dashboards & reports",
    title: "Read Team Insights and the weekly summary",
    roles: APPROVERS,
    where: "Sidebar → Attendance → Team → Insights",
    when: "When you want a quick read on how the team is doing and who needs a conversation.",
    steps: [
      "Open Sidebar → Attendance → Team → Insights and choose the period.",
      "The top row shows the key figures. Needs attention lists people to look at; press Details to open the person.",
      "Read the trend chart, the breakdown by department, manager or site, and the patterns card. More detail holds the full tables.",
      "When Weekly team summary for managers is on, a summary of last week sits at the top, labelled as AI-written. Press Regenerate to refresh it."
    ],
    notes:
      "Absent figures for people on a shift now follow their shift and approved corrections, so they can differ from older reports. Groups smaller than the workspace minimum are hidden. The summary uses counts only and never sends names or absence scores to the AI model; it follows your AI budget and capability settings.",
    keywords: ["insights", "needs attention", "weekly summary", "ai summary", "trend", "unexplained", "absent", "team analytics", "regenerate"]
  },
  {
    id: "attendance-punch-out",
    category: "Timesheets",
    title: "Punch-out reminders and automatic punch-out",
    roles: SA,
    where: "Workspace Settings → Attendance & Leave → Punch-out",
    when: "When people forget to punch out and their hours come out wrong.",
    steps: [
      "Open Workspace Settings → Attendance & Leave → Punch-out.",
      "Switch on Remind people who are still punched in after their shift and set Minutes after the shift end. They get a bell notice, and an email if Punch-out reminder is on under Email channels.",
      "Switch on Close forgotten punch-outs automatically and set its Minutes after the shift end. The punch is closed at the shift end and flagged Auto-closed.",
      "A person can ask for a correction from the flagged day the next day, through the normal Corrections flow."
    ],
    notes:
      "Both switches are off by default. Auto-closed days show a badge in My attendance, Who's in and the person dialog so nobody mistakes them for a real punch-out. The sweep runs every ten minutes.",
    keywords: ["punch out", "forgot to punch out", "auto close", "auto punch out", "reminder", "auto-closed", "still punched in"]
  },
  {
    id: "attendance-work-hours",
    category: "Timesheets",
    title: "Worked hours, overtime and short days",
    roles: SA,
    where: "Workspace Settings → Attendance & Leave → Overtime and Shifts",
    when: "When you want hours worked from punches, with overtime and short days called out.",
    steps: [
      "Open Workspace Settings → Attendance & Leave → Overtime and switch on Show worked hours from punches.",
      "Set Overtime after (minutes over the expected day) and Short day after (minutes under the expected day). Tick Count work on a day off as overtime if you want it.",
      "Under Shifts, each shift has a Grace (min) before it counts as late. Edit a shift with its row, and give an assignment an Until date to end it.",
      "People see the figures in My attendance; managers see them in Who's in, the person dialog, Insights and the CSV."
    ],
    notes:
      "Off by default. One working-window rule now serves lateness, overtime and short days alike, so a person on a shift is judged against their shift everywhere. Weeks start on Monday.",
    keywords: ["worked hours", "overtime", "short day", "shift", "grace", "late", "working window", "hours from punches"]
  },
  {
    id: "attendance-late-marks",
    category: "Timesheets",
    title: "Late marks: propose and confirm a leave deduction",
    roles: SA,
    where: "Workspace Settings → Attendance & Leave → Late marks; Attendance → Team → Approvals",
    when: "When repeated late punch-ins should cost a part of a leave day, decided by a person and not automatically.",
    steps: [
      "Open Workspace Settings → Attendance & Leave → Late marks and switch on Propose a leave deduction for repeated late punch-ins.",
      "Set Late punch-ins per proposal (in one calendar month), Days proposed each time, Repeat within the month and Deduct from (a leave type).",
      "When someone reaches the number, a proposal appears in the Late marks card under Team → Approvals. A super admin presses Confirm, Waive or Keep as is, and can Reverse a confirmed one.",
      "A confirmed deduction is written to the leave ledger and the person is told."
    ],
    notes:
      "Off by default and never automatic: nothing touches a balance until a super admin confirms. Only super admins decide. People get an email when one more late punch-in would trigger a proposal (Email channels → One late punch-in from a deduction).",
    keywords: ["late mark", "late marks", "deduction", "half day", "late punch", "confirm", "waive", "reverse", "propose"]
  },
  {
    id: "payroll-ready-export",
    category: "Dashboards & reports",
    title: "Payroll-ready summary, daily register and month lock",
    roles: ADMIN,
    where: "Sidebar → Attendance → Organisation → Payroll export; Workspace Settings → Attendance & Leave → Payroll",
    when: "At month end, when you want the figures payroll needs and want the month to stay as exported.",
    steps: [
      "Open Sidebar → Attendance → Organisation → Payroll export and pick the month.",
      "Download the Summary (one row per person with totals and notes) or the Daily register (one row per person per day). The card shows whether the totals reconcile.",
      "Tick Count absent days as unpaid in the payroll export under Workspace Settings → Attendance & Leave → Payroll if you want absence treated as loss of pay.",
      "To freeze a finished month, switch on Lock payroll months, then press Lock on the card. Unlock needs a reason of 5 to 500 characters and the old snapshot is kept."
    ],
    notes:
      "While a month is locked, its export answers from the saved snapshot and changes to that month (leave, corrections, comp-off, overtime claims, timesheet edits, approvals and rejections, missed-day reasons) are refused with Payroll month locked. A half day of leave with a punch now counts 0.5 present. Lock and unlock are audit-logged and emailed to the admins who run payroll.",
    keywords: ["payroll", "register", "month lock", "lock month", "unlock", "summary", "daily register", "loss of pay", "snapshot", "locked month"]
  },
  {
    id: "attendance-absence-score",
    category: "Dashboards & reports",
    title: "Absence score (Bradford factor) and absence patterns",
    roles: APPROVERS,
    where: "Sidebar → Attendance → Team → Insights; settings under Attendance & Leave → Absence insights",
    when: "When you want to spot repeated short absences or a habit of absences next to weekends and holidays.",
    steps: [
      "A super admin or an HR Admin switches on Absence score (Bradford factor) under Workspace Settings → Attendance & Leave → Absence insights, and sets the three band names and thresholds (review, concern, serious).",
      "Choose whether Count unapproved absences and Let people see their own score.",
      "Switch on Absence pattern around weekends and holidays and set Look back (days), the share of absences (%) and the minimum number of such days.",
      "Managers and admins read scores and pattern flags under Team → Insights; both also feed Needs attention. Mark a leave type Counts toward absence score under Leave types."
    ],
    notes:
      "Off by default. The score is over a rolling 52 weeks. Managers see their direct reports, admins everyone; peers never see it, and a person sees their own only when you allow it. It is never sent to AI. The manager and admins get an email when someone newly crosses a band (once per band per 52 weeks).",
    keywords: ["bradford", "bradford factor", "absence score", "absence pattern", "monday friday", "short absences", "absenteeism"]
  },
  {
    id: "leave-coverage-warning",
    category: "Timesheets",
    title: "Coverage warning when too many people are off",
    roles: APPROVERS,
    where: "Attendance → Leave (when you open a request); Attendance → Team → Leave calendar",
    when: "When approving leave and you want to know whether the team will be short that day.",
    steps: [
      "A super admin or an HR Admin switches on Coverage warning for leave requests under Workspace Settings → Attendance & Leave → Absence insights.",
      "Choose Group people by, then Warn above a share of the group and/or Warn above a number of people, and the Smallest group to warn about.",
      "When you decide a request, a line says how many in the group are already off on those days. The Team calendar marks days over the threshold."
    ],
    notes:
      "A warning only: it never blocks an approval. It shows counts, not who else is off. Off by default.",
    keywords: ["coverage", "too many off", "team short", "leave overlap", "capacity", "warning", "approve leave"]
  },
  {
    id: "leave-liability",
    category: "Dashboards & reports",
    title: "Leave liability, carry-forward and lapse forecast",
    roles: APPROVERS,
    where: "Sidebar → Attendance → Team → Insights (managers and admins); My attendance (your own forecast)",
    when: "When you need the value of unused leave, or want to avoid people losing days at the year end.",
    steps: [
      "A super admin or an HR Admin switches on Leave liability and lapse forecast under Workspace Settings → Attendance & Leave → Leave settings, and sets the First reminder (and optionally a second) in days before the year end.",
      "Everyone sees their own forecast on their leave balance: by the year end, how many days carry forward and how many lapse.",
      "Managers see the leave liability section on Team → Insights for their direct reports; admins see everyone and can export CSV. Pick an As of date to look back or ahead.",
      "People get an email at each reminder when days would lapse; managers get one digest for their team and admins one summary of totals."
    ],
    notes:
      "Types marked Granted per event (maternity, paternity, bereavement) are left out: they are not a yearly allowance, so they never lapse, count as liability or trigger a reminder. Read-only: nothing here changes a balance. Leave accrual now counts from a person's join date (or account creation date when there is none), for leave years with nothing posted yet; existing balances are not changed. Off by default.",
    keywords: ["liability", "lapse", "carry forward", "forecast", "year end", "unused leave", "expire", "accrual", "join date"]
  },
  {
    id: "attendance-alerts-anomaly",
    category: "Workspace settings",
    title: "Attendance alert emails and anomaly alerts",
    roles: SA,
    where: "Workspace Settings → Email channels; Attendance & Leave → Absence insights",
    when: "When you want attendance alerts by email as well as in the bell, or want to be told about sudden changes.",
    steps: [
      "Open Workspace Settings → Email channels and find the attendance rows: Punch-out reminder, Punch-out closed automatically, Unexplained-day nudge, Weekly unexplained-days digest, the three late-mark rows, the two payroll rows, Absence score crossed a band, the three leave-lapse rows, Weekly team attendance summary and Attendance anomaly.",
      "Each row has its own role gating, as for other emails. Switch a row off to stop that email; the in-app notification stays.",
      "Switch on Anomaly alerts under Absence insights and set Distance from the usual place (km) and Punch-in time change (minutes). The person's manager and the admins are told when a punch is far from the usual place or the usual time changes sharply."
    ],
    notes:
      "The email toggles are on by default, but each only sends once its own feature is switched on, which stay off. The weekly unexplained-days digest was already on and now also goes to managers by email on Monday. These emails do not copy the super admin.",
    keywords: ["email", "alert", "notification", "anomaly", "digest", "attendance email", "weekly digest", "toggle"]
  },
  {
    id: "email-templates",
    category: "Workspace settings",
    title: "Email templates: find, edit and test an email",
    roles: SA,
    where: "Configuration → Email templates → Templates",
    when: "When you want to change the wording of an email the workspace sends, or check what a template says before it goes out.",
    steps: [
      "Templates are grouped by area: Account & access, Billing, Timesheets & approvals, Attendance, Leave, People & HR, Hiring & candidates, Onboarding & joining, Exits & probation, Pay & expenses, Tickets, Face verification, Digests & reports, and Workflows & changes. Click a group's heading to fold it away.",
      "Type in the search box to find a template by its name, description, variable or area. The list narrows as you type and the matching words are highlighted. Press / to jump to the search box and Esc to clear it.",
      "Click an area chip to show only that area. The number on each chip is how many templates it holds.",
      "Use the status filter to show only Customized, Using defaults, Disabled, Has sends, Never sent or Has failures templates. Use the sort menu to list by name, most sends or most failures instead of by area.",
      "Each card shows whether the template is customized, how many emails it has sent, how many failed, and the change since yesterday.",
      "Click a card to open the editor. Change the subject and body, check the preview, then save. Revert to defaults goes back to the shipped version.",
      "Once the template is saved, Send test mails it to your own address, or to the address you type above the button.",
      "The email of a scheduled dashboard is report.scheduled, under Digests & reports."
    ],
    notes:
      "Variables in {{double_braces}} are filled in when the email is sent, and test sends use sample values. Test sends go only to the address you give, are counted as tests and never as real deliveries. Send all templates as test (top right) mails every template to the one address you enter.",
    screenshot: "email-templates.png",
    keywords: ["email templates", "email", "template", "search", "filter", "category", "area", "customize", "edit email", "test email", "revert"]
  },
  {
    id: "email-analytics",
    category: "Workspace settings",
    title: "Email analytics: volume, failures and a day hour by hour",
    roles: SA,
    where: "Configuration → Email templates → Analytics",
    when: "When you want to know how many emails went out, which ones failed, or what was sent on a particular day.",
    steps: [
      "The cards at the top show emails logged, delivered, failed and sent today.",
      "Send volume & outcome charts every send by month, week or day. On Daily, click a day to open it hour by hour.",
      "In the day view, the chart shows sends per hour and the table lists each template with its sends, failures and a 24-hour strip. Click an hour on the chart or the strip to see only that hour. Use the arrows to move to the previous or next day.",
      "On Monthly or Weekly, click a bar to filter the per-template breakdown to that month or week.",
      "Delivery outcome shows the share delivered, in flight and failed. Today vs. yesterday compares each outcome, with today so far on the top bar and yesterday on the bottom bar.",
      "In the per-template breakdown, choose dates in the date picker to count only that period. Use the search, area, status and sort controls to narrow the table, and All time to clear the dates.",
      "Below that, failure reasons are grouped with the people affected, and delivery is broken down by recipient domain."
    ],
    notes:
      "The Today column in the breakdown is always today, whatever dates you choose. Rows marked shared are one log entry that covers two templates, so don't add those two rows together.",
    screenshot: "email-analytics-hourly.png",
    keywords: ["email analytics", "email", "delivery", "failed email", "bounce", "hourly", "per hour", "date range", "breakdown", "volume", "today vs yesterday"]
  },
  {
    id: "approval-cover",
    category: "Timesheets",
    title: "Let someone cover your leave approvals",
    roles: ["MANAGER", "TEAM_LEAD", "ADMIN", "SUPER_ADMIN"],
    where: "Sidebar → Attendance → Team → Approvals → Approval cover",
    when: "Before you go on leave, so requests from your team do not wait for you.",
    steps: [
      "Open Sidebar → Attendance → Team. Approval cover sits under the approvals inbox (on a phone, choose Approvals first).",
      "Choose who covers: a manager, team lead or admin. Admins can also pick whose approvals are covered.",
      "Set the From and To dates and press Set cover.",
      "While the dates cover today, that person sees the leave and comp-off requests waiting on you, gets the notifications and decides them on your behalf. You can still decide them too.",
      "Back early? Press End beside the cover."
    ],
    notes:
      "The audit log records every such decision as made on your behalf. Cover is one step only: if your cover is away too and hands their own approvals on, yours are not passed along. Covering for someone never lets you decide a request of your own, and you cannot hand approvals to yourself or set up a loop.",
    keywords: ["delegate", "delegation", "approval cover", "out of office", "away", "on behalf of", "covering manager"]
  },
  {
    id: "calendar-sync",
    category: "Timesheets",
    title: "See your leave and holidays in your own calendar",
    where: "Sidebar → Profile → Calendar sync",
    when: "When you want approved leave and holidays to show in Google, Outlook or Apple Calendar.",
    steps: [
      "Open your Profile and find Calendar sync (shown while Attendance or Leave is on).",
      "Press Create link and copy the URL straight away: it is shown only once.",
      "In your calendar app add a calendar From URL (Google: Other calendars → From URL; Outlook: Add calendar → Subscribe from web) and paste it.",
      "Managers, team leads and admins also get a team link with the approved leave of the people they can see, by name and leave type.",
      "Lost the link or shared it by mistake? Press Rotate link (the old one stops working) or Turn off."
    ],
    notes:
      "Anyone who has the link can read that calendar, so treat it like a password. It never contains a leave reason, note or document. Calendar apps refresh subscribed calendars on their own schedule, often every few hours.",
    keywords: ["ical", "ics", "calendar feed", "google calendar", "outlook", "apple calendar", "subscribe", "sync"]
  },
  {
    id: "payroll-export",
    category: "Dashboards & reports",
    title: "Export the monthly payroll report",
    roles: ADMIN,
    where: "Sidebar → Attendance → Organisation → Payroll export",
    when: "At month end, to hand attendance and leave to payroll.",
    steps: [
      "Open Sidebar → Attendance → Organisation and scroll to More detail → Payroll export.",
      "Pick the month (last month is preselected). The card previews the number of people, paid and unpaid leave days and logged hours.",
      "Press Download CSV. Each row is one person: working days, holidays, present, absent, leave days by type, paid leave, unpaid leave (LOP), comp-off taken and earned, and logged hours."
    ],
    notes:
      "A month whose leave year has ended or been closed by the year-end rollover is marked closed: treat that export as final. Integrations can fetch the same report from the public API (GET /attendance/payroll, with the attendance:read grant). Reference: docs/API.md. For the summary, the daily register and locking a month, see Payroll-ready summary, daily register and month lock.",
    keywords: ["payroll", "export", "csv", "lop", "loss of pay", "unpaid leave", "month end", "working days", "present", "absent"],
    screenshot: "payroll-export.png"
  },
  {
    id: "optional-holidays",
    category: "Timesheets",
    title: "Take an optional holiday",
    where: "Sidebar → Attendance → Leave → Holidays",
    when: "When your calendar has optional holidays (festivals you choose from) and you want one off.",
    steps: [
      "Open Sidebar → Attendance → Leave → Holidays and use the List view.",
      "The line above the list shows how many optional holidays you have taken this year and the limit, if there is one.",
      "Press Take this day on an optional holiday. It becomes a day off for you: your expected hours drop and no missed-day reason is asked.",
      "Changed your mind? Press Taken · Drop before the day."
    ],
    notes:
      "Since 7.0.0 an optional holiday counts only for people who opted in; everyone else works it as a normal day. When a choice is disabled the reason is shown beside it: the day has passed, or you have taken all the optional holidays your calendar allows this year.",
    keywords: ["optional holiday", "restricted holiday", "floating holiday", "opt in", "festival", "holiday limit"]
  },
  {
    id: "leave-setup",
    category: "Workspace settings",
    title: "Set up leave types, balances and holiday calendars",
    roles: ATTENDANCE_SETTINGS,
    where: "Workspace Settings → Attendance & Leave",
    when: "Before you switch leave on for the workspace.",
    steps: [
      "Confirm the plan includes leave management (Enterprise by default; a platform administrator can grant it per workspace).",
      "Add leave types such as PL, CL and SL, each with its yearly allowance, accrual (monthly or all at once), carry-forward, whether half days are allowed and when a document is required.",
      "Add holiday calendars and their holidays; assign a calendar to people who follow a different one.",
      "Mark a holiday Optional if people choose it, and set \"Optional holidays per person per year\" on the calendar (empty = no limit). An optional holiday is a day off only for the people who opt in on their Holidays screen.",
      "Choose who approves when there is no manager (any admin, or super admins only). Only a super admin changes this.",
      "If an HRMS sends leave in on the signed webhook, choose whether its approvals are trusted (recorded as approved) or re-approved here (queued for your approvers). Only a super admin changes this.",
      "Switch leave on. Balances start from the allowance and follow a ledger you can read.",
      "Optional: to offer comp-off, enable the Compensatory off (CO) leave type, then under Leave settings switch on Comp-off and set the hours for half and full days and an expiry if you want one."
    ],
    notes:
      "A super admin or an HR Admin makes these changes, but only a super admin can let requests of a leave type through without approval: a type an HR Admin adds always needs it. The same goes for approval of work from home and overtime. Nobody adjusts their own leave balance, except a super admin while there is no other super admin or HR Admin to ask. API keys can be granted leave:read and leave:write. Reference: docs/API.md.",
    keywords: ["leave types", "accrual", "carry forward", "balance", "ledger", "holiday calendar", "hrms", "leave settings", "PL", "CL", "SL"]
  },
  {
    id: "approve-timesheets",
    category: "Timesheets",
    title: "Approving or rejecting timesheets",
    roles: APPROVERS,
    where: "Sidebar → Approvals",
    when: "The queue opens on what is waiting for your decision.",
    steps: [
      "Open Approvals — it lists the entries you can decide, a page at a time, with the total awaiting you at the top. Your own entries are not listed, and nor are those of anyone above you in your reporting line: nobody approves their own hours or their manager's, admins included. Two exceptions keep everyone's hours decidable: someone with no manager can be decided by any other approver, and in a workspace with only one approver, that person decides their own (the audit log says so).",
      "Open an entry for the full detail: task text, attachments, the day's other entries.",
      "Approve, or reject with a note the person can act on. A bulk rejection emails every submitter, one by one. If someone else decided the entry a moment before you, you're told it was already decided.",
      "Approved by mistake? Open the entry and Reopen it with a reason — it returns to the queue and its author is told.",
      "Export one entry's full detail when you need it outside the app."
    ],
    notes: "Approval snapshots the billing rate — a rate change next quarter cannot rewrite what was approved today. Identity-verified approvals feed the attestation PDF.",
    keywords: ["approve", "reject", "approvals", "queue", "manager", "review", "pending", "timesheet", "timesheets"]
  },

  /* ── Tickets ─────────────────────────────────────────────────────────────────────────────── */
  {
    id: "raise-ticket",
    category: "Tickets",
    title: "Raising a ticket",
    where: "Sidebar → Tickets → New ticket",
    when: "Bugs, tasks and requests — anything that should be tracked, assigned and closed.",
    steps: [
      "Choose the project, a type and a priority; add a clear title and description (Refine with AI is available on both).",
      "If AI triage is enabled, a suggested priority/assignee appears — it is a suggestion you accept or ignore.",
      "Duplicate detection warns when an existing ticket looks like the same issue — check it before filing a twin.",
      "Attach screenshots or files (scanned first when scanning is on) and create."
    ],
    notes: "Tickets can also arrive without this form: email intake, Slack/Teams/Google Chat/Telegram, and public request forms all land as routed tickets when configured. An email reply to the confirmation (or with the ticket key like [WEB-12] in its subject) is added to that ticket as a comment instead of opening a new one, and automatic replies and bulk mail are ignored. A ticket that needs review can be triaged by the managers and team leads of its project; Mark reviewed (AI Activity Log), assigning it or moving it clears the flag. The CHANGE type isn't offered here — raise a change from Change Management.",
    screenshot: "tickets.png",
    keywords: ["ticket", "raise", "create", "bug", "task", "issue", "priority", "duplicate", "triage"]
  },
  {
    id: "tickets-workspace",
    category: "Tickets",
    title: "The tickets workspace: views, groups and the two-column ticket",
    where: "Tickets in the sidebar. The Views Bar (List · Board · Timeline · Calendar) sits under the page title; Group by and Columns are on the list.",
    when: "Whenever you read or shape a backlog — by status, by project, by sprint — and want the list to do the sorting for you.",
    steps: [
      "Switch views from the Views Bar under the title: List, Board, and — with planning on — Timeline and Calendar. Save view keeps the filters, grouping and columns you chose.",
      "Group by Status, Priority, Type, Project, Assignee or Sprint. Each group has a heading (status and priority groups carry their colour dot; project groups their mark) and an Add ticket row at the bottom that opens the dialog pre-filled to land in that group. Filters pre-fill the header's New ticket the same way.",
      "Change a status from the list: the status pill on a row (or phone card) is a menu of the other statuses. The server decides what is legal; a refusal shows its reason. A change's own ticket moves only from its change. Reopening a ticket restarts its SLA clock from now, and so does changing its priority.",
      "On a phone the list is cards rather than a table, twenty at a time — Show more at the bottom adds another twenty and tells you how many are left.",
      "Tick Columns to show or hide columns, including one per custom field and Sprint; a saved view remembers the set.",
      "Open a ticket: drag its sheet wider than 960px or press Maximize, and the fields sit beside Comments and Activity in two columns. Hide activity keeps the details in focus; the choice is remembered in this browser.",
      "In the Calendar view choose Month or Week. If you can plan, drag a chip onto another day: a scheduled item keeps its length, an unscheduled one becomes scheduled on that day.",
      "In a comment, type @ and pick a project member to mention them: they get an inbox item that opens the ticket. Only people on the project are offered.",
      "To make a comment an action item, pick a member under Assign to before posting. They get an inbox item and see it under Comments assigned to you on My work; anyone who can see the ticket can tick Resolve, and the person who assigned it hears.",
      "On the Linked tab, Related documents lets you attach a requirements document from the Studio; the document's page lists its related tickets, where you can also add one by key.",
      "Tickets you accept from a requirements document are related to it automatically — you only relate one by hand when it was not created that way.",
      "In the Requirements Studio, search by title or use Show (All, Created by me, Archived), the type filter and the sort; your Show, type and sort choices are remembered in this browser."
    ],
    notes:
      "Every project has a colour mark — chosen under Administration → Projects (Edit project), or derived from its id until someone chooses. Keyboard: arrows move between views, Enter toggles a group, a row opens on Enter, and the shortcuts dialog (press ?) lists the rest.",
    keywords: ["tickets", "views", "views bar", "board", "list", "group by", "grouping", "columns", "status", "calendar", "week", "drag", "two-column", "sheet", "add ticket", "project colour", "project color"]
  },
  {
    id: "work-ticket",
    category: "Tickets",
    title: "Working a ticket: statuses, comments, GitHub",
    where: "Tickets → open any ticket",
    when: "The ticket panel is the working surface — status, conversation and code in one place.",
    steps: [
      "Move status with Transition: OPEN → IN PROGRESS → IN REVIEW → RESOLVED → CLOSED. Reopening a closed ticket needs an admin or manager.",
      "Comment to keep the discussion on the record; watch a ticket to be notified of every change.",
      "Use the checklist for sub-steps, and link related tickets so the relationship survives.",
      "On the Dev tab, pick the GitHub repo/branch/PR — or create a branch named for the ticket — when your admin has connected GitHub."
    ],
    keywords: ["ticket", "status", "transition", "comment", "watcher", "checklist", "github", "branch", "pr", "reopen", "resolve", "close"]
  },
  {
    id: "verification-badges",
    category: "Tickets",
    title: "What the verification badge on a security finding means",
    where: "Tickets → open a ticket carrying findings → the Security tab",
    when: "You resolved a ticket with security findings on it and want to know whether the fix has actually been confirmed.",
    steps: [
      "Open the ticket and go to its Security tab. Each finding shows a badge for what a scanner has observed, which is separate from the status you set.",
      "“Awaiting proof” — you marked it fixed and no qualifying scan has run yet. It still counts as open until one does.",
      "“Verified fixed” — a later scan by the same tool, on the same repository and branch, no longer reports it. The box names the scan and the commit that proved it.",
      "“Reopened by scan” — that scan still reports it, so the fix did not hold. If auto-reopen is on for your workspace the ticket was reopened and the SLA clock restarted.",
      "“Unverified” — nothing has run in the grace window. Nothing has been proven either way, and no ticket was reopened because of it: this usually means the scan job itself stopped running."
    ],
    notes:
      "The footer under each finding shows when it was first seen, how many scans have reported it and the run it came from. A repeat scan raises that count rather than adding another copy of the same finding.",
    keywords: ["verified", "verification", "awaiting proof", "unverified", "reopened", "badge", "finding", "security", "fix", "proof", "scan"]
  },
  {
    id: "reopen-digest",
    category: "Tickets",
    title: "The “a fix did not hold” email, and why you got it",
    where: "Your inbox, and the ticket it links to under Tickets",
    when: "A scan found a security finding still present after the ticket claiming to fix it was resolved or closed.",
    steps: [
      "The mail names which scan, which commit, which findings survived and how long they have been open — enough to act without opening anything first.",
      "Follow the link to the ticket. If auto-reopen is on it is already back in progress with the SLA clock restarted; if it is off it is exactly where it was and somebody has to move it by hand.",
      "The ticket also carries a system comment with the same evidence, so the record survives the email.",
      "Not sure why you were included? It goes to whoever closed the ticket, its current assignee and everyone who logged time against it, copying the closer's manager and the routed module's owner."
    ],
    notes:
      "It is called “A fix did not hold” in Workspace settings → Email channels, where a super admin can mute it like any other message under the same category-by-role grid. Muting the mail does not switch off the verification itself, and the in-app bell still fires.",
    keywords: ["reopen", "reopened", "digest", "email", "regression", "fix", "did not hold", "security", "scan", "sla"]
  },

  /* ── Change management ───────────────────────────────────────────────────────────────────── */
  {
    id: "raise-change",
    category: "Change management",
    title: "Raising a change request",
    where: "Sidebar → Change Management → New change",
    when: "Any production-affecting work that needs assessment, approval and a scheduled window.",
    steps: [
      "Pick the type: Standard (routine, low-risk — still approved like any change), Normal, Emergency (urgent — the same approver, so say why it can't wait), or Major (Normal escalated — forces a backout plan and a post-implementation review).",
      "Fill the risk assessment COMPLETELY — every parameter. A half-filled form under-reports risk, so submission requires all of it.",
      "The score bands the change (Low/Medium/High); the band decides whether a backout plan is mandatory.",
      "Write the implementation, test and communication plans — Draft with AI can propose text you accept per section.",
      "Schedule it against the calendar; blackout windows are shown so you can dodge them. Scheduling or starting it inside a blackout or an overlapping window needs a written override reason. Then submit for approval.",
      "Once submitted, the plans, risk answers, window and type are locked — what the approver decides on can't move underneath them. To change them, Withdraw to draft (the round is recorded as withdrawn) and submit again. Moving the window or environment clears an old override reason — write a new one if it still collides."
    ],
    notes: "A change IS a ticket underneath — comments, attachments, watchers and audit come with it. Keys look like HICS-TS-20260819-0001.",
    screenshot: "changes.png",
    keywords: ["change", "raise", "cab", "risk", "assessment", "backout", "emergency", "standard", "major", "schedule", "blackout"]
  },
  {
    id: "approve-change",
    category: "Change management",
    title: "Approving a change",
    roles: APPROVERS,
    where: "Change Management → the change → Approvals",
    when: "Approval is the requester's manager, or a super admin. Nobody is asked to approve their own change — except that a super admin may approve any change, including one they raised.",
    steps: [
      "Open the change and review the risk band, the plans and the schedule.",
      "Approve, or reject with the objection written down — a rejection opens a NEW round rather than overwriting, so the objection survives the rework.",
      "Approving re-checks that the change still has everything submission requires; if not, reject it so the requester can complete it.",
      "After approval the runbook stays workable by the requester, the implementer and change managers: recording that step 4 failed is work that happens during implementation.",
      "A change manager can still edit an approved or scheduled change, but changing its plans, risk, window or type sends it back for approval as a new round."
    ],
    notes: "A change cannot move to Implementing while a predecessor is open — the refusal names the blocker.",
    keywords: ["change", "approve", "reject", "approval", "cab", "review", "implementing"]
  },

  /* ── Buddy Chat ──────────────────────────────────────────────────────────────────────────── */
  {
    id: "buddy-start-chat",
    category: "Buddy Chat",
    needs: "buddy",
    screenshot: "buddy-chat.png",
    title: "Start a chat or a group",
    where: "Sidebar → Buddy Chat",
    when: "You want to write to a colleague, or to several at once.",
    steps: [
      "Open Buddy Chat in the sidebar. The first time, read the rules and choose Accept and start chatting. The Buddy Chat window button in the top bar opens a small window over the page you are on.",
      "Choose New chat or group (the pencil; it reads New chat if you can't create groups).",
      "Under Find a colleague by name, type at least 2 letters and choose the person. For a group, choose several.",
      "For one person, choose Start chat.",
      "For a group of many people, choose A department, A project or New colleagues instead. Everybody in the list is chosen; take the tick from whom you don't want. Choose by name takes you back.",
      "For a group, type a Group name, choose Who can send messages and Who can add people, and choose Create group."
    ],
    notes: "A department, a project or New colleagues gives you the people of today: whoever comes later has to be added. You see only projects you can open, and New colleagues (joined in the last 30, 60 or 90 days) only if your role may see joining dates. Buddy Chat is for accounts of the type Employee. External accounts, system accounts and AI teammates can't use it. It shows only when your workspace has switched it on (Team and Enterprise plans) and your role has it. If the workspace allows Buddies only, send a buddy request and wait until it is accepted before you write.",
    keywords: ["buddy chat", "chat", "message", "direct message", "group", "new chat", "colleague", "start chat", "department", "project", "new joiners", "chat rules", "accept rules"]
  },
  {
    id: "buddy-buddies",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Add buddies, or block somebody",
    where: "Sidebar → Buddy Chat → Buddies and requests",
    when: "You want your usual colleagues at hand, or you don't want to hear from somebody.",
    steps: [
      "Open Buddy Chat and choose Buddies and requests at the top of the chat list.",
      "Under Find a colleague, type at least 2 letters of a name, then choose Send request.",
      "Under Requests to you, choose Accept or Decline. Under Requests you sent, Withdraw takes one back.",
      "Under My buddies, choose Message, Remove or Block.",
      "To undo a block, choose Unblock under Blocked."
    ],
    notes: "A blocked person can't write to you, and their messages in groups are folded away. They are not told. You can also use Block from the Details of a chat with one person. A decline is not announced. You can send 20 buddy requests a day.",
    keywords: ["buddies", "buddy request", "accept", "decline", "block", "unblock", "contacts"]
  },
  {
    id: "buddy-group",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Manage a group: people, roles, picture and leaving",
    where: "Sidebar → Buddy Chat → a group → Details",
    when: "Somebody joins or leaves the work, or the group needs a new name or owner.",
    steps: [
      "Open the group and choose Details (the i at the top).",
      "Owners and admins: Edit changes the name, description and who can send. Add people adds colleagues. Tick Let them read the earlier messages that you can see if they should.",
      "Owners: under Edit, Who can add people is Owners only, Owners and admins, or Everyone in the group. A group begins with Owners and admins.",
      "Owners: choose Picture, then Choose a picture (JPEG, PNG, WebP or GIF). The middle of it is shown as a square, once the virus scanner has checked it. Remove picture brings the letters of the name back.",
      "Open the menu beside a member to choose Make admin, Make owner, Make member or Remove from group. What you see depends on your role.",
      "To go, choose Leave group. If you are its only owner, choose the next owner first.",
      "An owner can choose Archive group when the work is over, and Reopen group later."
    ],
    notes: "Whoever leaves or is removed can still read what was written while they were in the group, and gets nothing new; they don't see the picture any more. Nobody can send in an archived group. The chat says who changed the picture or who can add people. If two owners choose a picture, the later one counts. Where and when a photo was taken is removed from it. You can't choose a picture while sending files is switched off for you or your workspace.",
    keywords: ["group", "group picture", "photo", "members", "add people", "admin", "owner", "leave group", "archive", "remove"]
  },
  {
    id: "buddy-write",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Write, format and mention",
    where: "Sidebar → Buddy Chat → a chat",
    when: "You are writing a message and want it to be clear, or to get somebody's attention.",
    steps: [
      "Type in the box under the chat. Press Enter to send and Shift+Enter for a new line, or choose Send.",
      "Choose Text style for Bold, Italic, Strike through, List, Numbered list, Checklist, Quote, Code and Link. Inside a list or code, Enter adds a line and Ctrl+Enter sends.",
      "Choose Emoji to add one, or Stickers to send a sticker.",
      "To mention somebody, type @ or choose Mention someone, then choose the name.",
      "In a group, owners and admins can also mention everyone."
    ],
    notes: "A message can have 8,000 characters and you can send 30 a minute, unless your workspace set another number. What you have typed is saved as a draft. Without a connection a message waits and is sent when you are back; if it shows Not sent, choose Try again or Discard. The ticks in a Checklist are set by its writer, by editing the message; others can't tick them. Your workspace may refuse some words or links to some sites.",
    keywords: ["format", "bold", "list", "checklist", "to do", "quote", "code", "link", "mention", "@", "everyone", "emoji", "draft", "send"]
  },
  {
    id: "buddy-stickers",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Send a sticker",
    where: "Sidebar → Buddy Chat → a chat → Stickers",
    when: "You want to say thanks, well done or good morning with a picture.",
    steps: [
      "Choose Stickers under the text box. It shows the 14 stickers of TimeSphere, each with its name.",
      "Choose one. It is sent at once, as a message of its own; what you have typed stays in the box.",
      "With the keyboard, move with the arrow keys and press Enter to send.",
      "To answer a message with a sticker, choose Reply on it first."
    ],
    notes: "A sticker can be deleted like any message, but not edited. Screen readers, search and notices use its name. If you don't see Stickers, your workspace has switched them off; those sent before stay.",
    keywords: ["sticker", "stickers", "thank you", "well done", "congratulations", "birthday", "picture", "emoji"]
  },
  {
    id: "buddy-status",
    category: "Buddy Chat",
    needs: "buddy",
    title: "See who is online, away or on leave",
    where: "Sidebar → Buddy Chat",
    when: "You want to know whether somebody is likely to answer now.",
    steps: [
      "Look at the small mark on a person's picture: a full green dot is Online, a ring is Away, a dash is On leave, a moon is Shift ended.",
      "Open the chat: the words are under the name, for example On leave until Monday. In a group, open Details to see them beside the members.",
      "To hide yours, choose Notifications and privacy above the chat list and switch on Hide my status."
    ],
    notes: "Away means that TimeSphere has been open for 10 minutes without use. On leave comes from approved full days of leave, and never says which kind or why; half days are not shown. Shift ended comes from the planned shift, not from when somebody really came or went. A night shift ends in the morning after it. No mark means that nothing is known. Who sees yours: Online and Away, your buddies, people in the same group, and in a chat of two once you have written in it. On leave and Shift ended, only your buddies and people in a chat or group where you have written. It can take up to 5 minutes until a change shows. Nothing about it is stored. Your workspace can switch it off.",
    keywords: ["online", "away", "on leave", "shift ended", "status", "presence", "green dot", "available", "hide status"]
  },
  {
    id: "buddy-hide-read",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Hide what you have read",
    where: "Sidebar → Buddy Chat → Notifications and privacy",
    when: "You don't want others to see when you have read their messages.",
    steps: [
      "Choose Notifications and privacy above the chat list.",
      "Under What others see of you, switch on Hide what I have read.",
      "Switch it off again whenever you like."
    ],
    notes: "It works both ways: while yours is hidden, you don't see what others have read either. Nobody is told that you hide it; a message that showed Read goes back to Sent. If you show it again, others see how far you have read, also from the time it was hidden. If your workspace has switched read receipts off, the choice is not there.",
    keywords: ["read receipt", "hide", "seen", "ticks", "privacy", "who has read"]
  },
  {
    id: "buddy-react-reply",
    category: "Buddy Chat",
    needs: "buddy",
    title: "React, reply and use threads",
    where: "Sidebar → Buddy Chat → a chat",
    when: "You want to answer one message without losing the rest of the talk.",
    steps: [
      "Point at a message, or tap it on a phone. Its actions appear; some are under More.",
      "Choose Add a reaction and pick an emoji. Choose the same reaction under the message to take yours back.",
      "Choose Reply to answer in the chat with the message quoted.",
      "Choose Reply in thread to keep the answers together, then write in the panel that opens. Close the thread when you are done."
    ],
    notes: "Who reacted lists the names. On your own message two ticks and Read show that it was read, unless the workspace switched that off or one of you hides it. In groups of up to 50 people, Who has read it lists the names.",
    keywords: ["react", "reaction", "emoji", "reply", "thread", "read receipt", "who has read"]
  },
  {
    id: "buddy-edit-delete",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Edit or delete a message",
    where: "Sidebar → Buddy Chat → a chat → a message",
    when: "You made a mistake, or wrote in the wrong chat.",
    steps: [
      "Point at your message, or tap it, and open More if needed.",
      "Choose Edit, change the text and choose Save changes.",
      "Or choose Delete, then Delete message."
    ],
    notes: "You have 1 hour for each, unless your workspace chose another time or never. An edited message is marked Edited. A deleted one loses its text and files for everybody, and others see that a message was deleted. Owners and admins of a group can also delete other people's messages, and the group sees who removed it. A copy made for a report stays as the record.",
    keywords: ["edit message", "delete message", "remove", "undo", "mistake", "unsend"]
  },
  {
    id: "buddy-search",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Search your chats",
    where: "Sidebar → Buddy Chat → Search messages",
    when: "You need something that was written earlier.",
    steps: [
      "Choose Search messages above the chat list, or Search in this chat at the top of a chat.",
      "Type the Words to find and press Enter.",
      "Narrow it down with Where, From, When, Has a file and Has a link.",
      "Choose a result to go to the message. Choose Search older messages if there is more to look through."
    ],
    notes: "All the words must be in the message; a word is also found by how it begins. You find only what you can read. Find a chat by name, above the list, filters the chats only.",
    keywords: ["search", "find message", "chat history", "filter", "old message"]
  },
  {
    id: "buddy-files",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Send pictures and files",
    where: "Sidebar → Buddy Chat → a chat → Add a file",
    when: "You want to share a picture, video, sound recording or document.",
    steps: [
      "Choose Add a file, or drop or paste the files into the chat.",
      "Wait while they upload and are checked. You can pause an upload, or remove a file.",
      "Add text if you like and choose Send.",
      "If a file is refused, read why. Choose Send the rest, or Delete."
    ],
    notes: "Every file is checked for viruses before anyone else can see it. Until then only you see the message, and it is sent when all its files are clean. If the virus scanner is away, the file waits. Programs, scripts, web pages and SVG files are always refused, and so are files locked with a password; macros and ZIP archives are refused unless your workspace allows them. Videos, sound recordings and HEIC photos can contain the place where they were recorded. The button shows only if your workspace, plan and role allow files.",
    keywords: ["file", "attach", "picture", "photo", "video", "document", "upload", "virus", "refused", "pdf"]
  },
  {
    id: "buddy-limits",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Limits for messages, files and groups",
    where: "Sidebar → Buddy Chat",
    when: "Something was refused as too large or too many.",
    steps: [
      "Messages: 8,000 characters each, and 30 a minute unless your workspace set another number.",
      "Files: 10 in a message and 3 uploading at once. The largest file is 100 MB unless your workspace set another size, never over 250 MB; a picture can be 30 MB at most.",
      "Files you have not sent: 30 files or 1 GB together. They are removed after a day. A paused upload can go on within an hour.",
      "Groups: 200 people unless your workspace chose another number within its plan. You can create 10 a day.",
      "Each day you can send 20 buddy requests and report 20 messages. A chat can have 100 pinned messages."
    ],
    notes: "Files in chats also count toward your workspace's file storage and the space your plan has for chat files. When that is full, ask an administrator.",
    keywords: ["limit", "too large", "maximum", "size", "too many", "storage", "group size"]
  },
  {
    id: "buddy-library",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Find shared files and links, pin and forward",
    where: "Sidebar → Buddy Chat → a chat → Library",
    when: "You want the picture, file or link somebody shared, or to keep a message at hand.",
    steps: [
      "Open a chat and choose Library: pictures, videos, files and links at the top.",
      "Use Media, Files, Links or Pinned. Show in chat takes you to the message.",
      "To keep a message for everyone in the chat, choose Pin on it; Unpin takes it off.",
      "To pass a message on, choose Forward on it, choose a chat and what to include, then choose Forward."
    ],
    notes: "Only people in the chat can open what is in its library. Forwarding files does not upload them again. A forwarded copy stays even if the original is deleted.",
    keywords: ["library", "media", "shared files", "links", "pinned", "pin", "forward", "download"]
  },
  {
    id: "buddy-mute",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Mute a chat and choose your notices",
    where: "Sidebar → Buddy Chat → Notifications and privacy",
    when: "A chat is busy, or you want fewer or more notices.",
    steps: [
      "To mute one chat, open it, choose Details and switch on Mute. Choose for how long: until you turn it off, an hour, a day or a week.",
      "Switch on Favourite there to keep the chat at the top of your list.",
      "For all chats, choose Notifications and privacy above the list.",
      "Switch Short notices and Show the message in a notice on or off, and choose what happens Outside my working hours.",
      "If your workspace offers it, switch Email about missed mentions on or off."
    ],
    notes: "The unread number counts either way. With no notices until work starts, a notice from the time in between is not shown later. The email is sent for a mention that stays unread for an hour and has no message text. For notices on your phone while the app is closed, use Profile → App and notifications.",
    keywords: ["mute", "quiet", "notifications", "favourite", "working hours", "email", "mentions"]
  },
  {
    id: "buddy-report",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Report a message",
    where: "Sidebar → Buddy Chat → a chat → a message → Report",
    when: "A message is rude, harassing, threatening, shares private information or is spam.",
    steps: [
      "Point at the message, or tap it, open More and choose Report.",
      "Choose a Reason and add a note if you like.",
      "Choose Send report. You get a notice when somebody has looked at it."
    ],
    notes: "Nobody in the chat is told. A reviewer sees that message and up to 5 before it, never the whole chat. Who reported it is hidden until a reviewer asks and says why, which is recorded. In a chat of two people a reviewer will know it was you. You can't report your own message. For a private chat, see Report a private message.",
    keywords: ["report", "abuse", "harassment", "spam", "threat", "complaint", "rude"]
  },
  {
    id: "buddy-privacy",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Who can read a chat, and how long it is kept",
    where: "Sidebar → Buddy Chat",
    when: "Before you write something you would not want others to see.",
    steps: [
      "This is about ordinary chats. Only the people in a chat can open it. No role, not even a super admin, opens a chat they are not in. The one exception is an investigation, where your workspace has switched that on: named chats can be read after two people approve, and every view is logged. Whoever left a group can still read what was written until then.",
      "If somebody reports a message, reviewers see it and up to 5 messages before it.",
      "Messages older than the workspace's setting are deleted each night: after 1 year unless your administrator chose 30 days, 90 days, 3 years or Forever.",
      "What others see of you, such as Online or Read, you can hide under Notifications and privacy.",
      "For a copy of what you wrote, use My HR profile → Download my data. The copy HR prepares holds no chat messages."
    ],
    notes: "Chats are encrypted on the server, and the server holds the key: whoever runs the server is trusted with it. Private chat is different and is a trial; it has articles of its own. AI help, when you use it, sends text to the AI model the screen names. Your company may have to keep some messages longer.",
    keywords: ["privacy", "who can read", "encrypted", "encryption", "retention", "kept", "deleted", "admin read"]
  },
  {
    id: "buddy-cards",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Share a ticket, project or sprint as a card",
    where: "Sidebar → Buddy Chat → a chat",
    when: "You want the others to see at a glance what you are talking about.",
    steps: [
      "Open the ticket or the sprint, or choose the project in the sidebar, and copy the address from your browser.",
      "Paste it into a message and send it.",
      "A small card appears under the message. Choose it to open the item."
    ],
    notes: "Needs Show cards for TimeSphere links in the Buddy Chat settings (off at first). Each person sees only what they may open; others see that they can't open it. A message shows at most 3 cards, and a link inside code shows none. The address must name just that item: with anything else after it, it stays a plain link.",
    keywords: ["card", "link", "ticket link", "project", "sprint", "preview", "share"]
  },
  {
    id: "buddy-ticket",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Make a ticket from a message",
    where: "Sidebar → Buddy Chat → a chat → a message → Make a ticket",
    when: "Something said in a chat needs to be tracked.",
    steps: [
      "Point at the message, or tap it, and choose Make a ticket.",
      "Enter a title, choose the project and the type, and Assign to somebody if you like.",
      "Read the description before you save: people who can open the project will read it.",
      "Leave Post a link to the ticket in the chat ticked to tell the others.",
      "Choose Create ticket."
    ],
    notes: "You see the button if Show cards for TimeSphere links is on and you may create tickets. The link back to the message opens only for people in the chat. Your workspace may ask for a face check first. If the server gives no clear answer, look in Tickets before you try again.",
    keywords: ["make a ticket", "ticket from chat", "message to ticket", "create", "track"]
  },
  {
    id: "buddy-ai-summary",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Summarise what you missed with AI",
    where: "Sidebar → Buddy Chat → a chat with unread messages",
    when: "You come back to a busy chat.",
    steps: [
      "Open the chat and find the New messages line.",
      "Read where the text goes, then choose Summarise what I missed.",
      "Choose a name and time under a point to go to that message."
    ],
    notes: "AI help is off until a super admin switches it on. AI can be wrong: open the messages to check. Only you see the summary and it is not saved. With only a few new messages the screen says you can read them faster. At most the newest 300 are used. All AI help in chats together: 20 requests an hour and 100 a day.",
    keywords: ["ai", "summary", "summarise", "missed", "catch up", "unread"]
  },
  {
    id: "buddy-ai-improve",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Improve your text with AI",
    where: "Sidebar → Buddy Chat → a chat → Improve my text with AI",
    when: "You want your message shorter, clearer or more polite before you send it.",
    steps: [
      "Write your message.",
      "Choose Improve my text with AI, read where the text goes, then choose Shorter, Clearer or More polite.",
      "Check the suggestion. Choose Undo to get your own words back, or send it."
    ],
    notes: "Off until a super admin switches it on. AI can be wrong. Bold text, lists and links become plain text. Nothing is sent until you send it. It counts toward 20 AI requests an hour and 100 a day.",
    keywords: ["ai", "improve", "rewrite", "shorter", "clearer", "polite", "wording"]
  },
  {
    id: "buddy-ai-translate",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Translate a message with AI",
    where: "Sidebar → Buddy Chat → a chat → a message → Translate",
    when: "A message is in a language you don't read well.",
    steps: [
      "Point at the message, or tap it, open More and choose Translate.",
      "Choose English, Hindi, Tamil, Telugu, Spanish or French.",
      "Read where the text goes, then choose Translate."
    ],
    notes: "Off until a super admin switches it on. Translated by AI, so it can be wrong. The message itself does not change. It counts toward 20 AI requests an hour and 100 a day.",
    keywords: ["ai", "translate", "translation", "language", "hindi", "tamil", "telugu", "spanish", "french"]
  },
  /* ── Buddy Chat: Private chat (a trial until the outside review) ─────────────────────────── */
  {
    id: "buddy-private-about",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Private chat: what it is (a trial, not reviewed)",
    where: "Sidebar → Buddy Chat → New private chat",
    when: "Before you use Private chat, or if you want to know what it can and can't do.",
    steps: [
      "Private chat is a trial. No independent outside team has reviewed it. Trial. Not reviewed. Don't write anything secret.",
      "It is there only if your workspace takes part in the trial and has switched it on. It is for two people, both with accounts of the type Employee.",
      "Private chat is built so that only your devices and the other person's devices can open these messages. TimeSphere's server passes them on, and gets the text only of a message that somebody reports.",
      "What works: writing text, replying, copying, deleting for both, and reporting a message. Links that start with https can be pressed.",
      "What doesn't work: groups, files, pictures, voice, stickers, search, AI help, drafts, editing, reactions, read marks, typing, pins, saving, forwarding, threads, mentions, link cards and Make a ticket.",
      "Read the article Private chat: what isn't protected before you rely on it."
    ],
    notes: "New devices start empty, and there is no backup and no recovery key. Blocked words and sites can't be applied to private messages. An ordinary chat is different: it never has a lock, and your workspace's rules decide who can read it.",
    keywords: ["private chat", "private", "trial", "not reviewed", "lock", "files", "groups", "search"]
  },
  {
    id: "buddy-private-setup",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Set up Private chat on a device",
    where: "Sidebar → Buddy Chat → New private chat",
    when: "The first time you use Private chat, or on a device you have not used it on.",
    steps: [
      "Sign in with Remember me ticked, on your own computer or phone, at an address that starts with https.",
      "Open Buddy Chat and choose New private chat, or the row Private chats.",
      "Read the four limits under What it can't do, then choose Set up on this device.",
      "Enter your password or a code from your authenticator app if asked. With single sign-on and no code, you must have signed in within the last 10 minutes.",
      "If you read that this browser may delete your messages when it closes, use another browser, or choose Set up anyway.",
      "To start a chat, choose New private chat, pick one colleague and choose Start chat. They must have set up Private chat too."
    ],
    notes: "Nothing is ever set up by itself. One browser or installed app is one device. Safari can delete a site's data if you don't visit for 7 days: the screen says how to add TimeSphere to your Home Screen, which on an iPhone is a device of its own. If you have Private chat on another device already, the new one asks to join: see Add or remove a Private chat device.",
    keywords: ["private chat", "set up", "setup", "remember me", "password", "https", "safari", "start"]
  },
  {
    id: "buddy-private-devices",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Add or remove a Private chat device",
    where: "Profile → Account → Private chat devices",
    when: "You have a new phone or computer, lost one, or got a notice about a device.",
    steps: [
      "To add one: on the new device, set up Private chat. It shows a number in two halves and waits.",
      "Open Private chat on your main device (the first one you set up) and compare the number. If both show the same, press They match on both.",
      "If they differ, press They don't match. The new device is not let in. If it was not yours, change your password and tell your administrator.",
      "To remove one: open your Profile, choose Account, then under Private chat devices choose Show my devices, Remove, and Remove device.",
      "If you lost your main device, the others keep working, but you can't add a new one until you choose Start again. Start again removes all your devices and the private messages on them, gives you a new security number, and warns everyone you write to."
    ],
    notes: "You can have 3 devices. A request to join ends after one day. A device not opened for 90 days is removed; the list warns from day 60. Removing a device stops new messages to it, but if somebody has it open and signed in, they can still read what is on it until then. Messages already read or copied can't be taken back. You also get an email when a device asks to join, when Private chat is started again as you, or when your last device is removed. It names no chat and no other person.",
    keywords: ["private chat", "device", "add", "remove", "lost phone", "main device", "join", "start again"]
  },
  {
    id: "buddy-private-numbers",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Compare security numbers, and what to do when they don't match",
    where: "Sidebar → Buddy Chat → a private chat → Compare",
    when: "You start a private chat, the screen says a number changed, or you want to be sure who reads you.",
    steps: [
      "Under the person's name, choose Compare, or open Details and choose Compare security numbers.",
      "Put the two screens side by side, or call them. You should both see the same number. Don't send it in a chat.",
      "If it is the same, press They match. Do it on each of your devices: each one remembers this for itself.",
      "If it is not the same, press They don't match. The chat is stopped on this device. Don't write anything there. Check with them in person, and tell your administrator.",
      "If you see Check before you write, their security number changed. They may have set up Private chat again, or somebody else may be using their account. Ask them, then choose Compare. Choose Go on without comparing only if you are sure; after you have compared once, you must compare again."
    ],
    notes: "Until you compare security numbers with a person, a server that cheats could read that chat. The number doesn't change when a device is added. If the server names a device that the person has not confirmed, your message is not sent. If you see that the server gave a security key for you that isn't yours, Private chat stops on this device and your messages stay: tell your administrator.",
    keywords: ["private chat", "security number", "compare", "don't match", "changed", "warning", "verify"]
  },
  {
    id: "buddy-private-write",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Write, reply and delete in a private chat",
    where: "Sidebar → Buddy Chat → a private chat",
    when: "You are writing to one colleague in Private chat, or a message did not go.",
    steps: [
      "Type in the box and press Enter or Send. A message can have 8,000 characters. Shift and Enter makes a new line.",
      "To answer one message, open More on it and choose Reply.",
      "To take back a message of yours, open More and choose Delete for both. It is deleted here and on their devices once they connect. They may have kept a copy.",
      "Sent is the only mark. You don't see whether it was read.",
      "If you read It isn't certain that this was sent, the server may or may not have it. Choose Try again: it can't arrive twice. Or choose Remove here, which only takes it off your screen; they may still get it.",
      "If you read This message couldn't be opened here, ask them to send it again."
    ],
    notes: "What you have typed but not sent is kept only while the page is open. Once you press Send, a message that has to wait is kept, locked, on this device, and is still there after a reload. A notice says who wrote, never the text. Normal limits apply: blocks, Buddies only and the number of messages a minute. If they have not opened a device for a long time, it may take no more messages until they open Private chat there.",
    keywords: ["private chat", "write", "reply", "delete for both", "not sent", "certain", "try again", "remove here"]
  },
  {
    id: "buddy-private-history",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Private messages that are missing or gone",
    where: "Sidebar → Buddy Chat → a private chat",
    when: "Old private messages are not there, or Private chat doesn't open.",
    steps: [
      "New devices start empty. Messages from before stay on your other devices; nothing copies them over.",
      "If an administrator resets your password, changes your email address or gives you your first HR role, your Private chat devices are removed and you can't open your private messages any more.",
      "If you clear the browser's data or cookies, the device is lost. Remove it and set it up again; the old messages do not come back.",
      "If it says Private chat is open in another tab, choose Use it here.",
      "If it says to sign in with Remember me, do that on your own computer.",
      "Signing out locks the messages on the device. They open again when you sign in there."
    ],
    notes: "Changing your own password or using Forgot password keeps your devices. So does removing your second sign-in step. A message that was not opened within 30 days is removed from the server. Your workspace's keeping time also deletes old private messages on your devices when you open Private chat there.",
    keywords: ["private chat", "history", "lost", "gone", "missing", "password reset", "clear browser", "cookies", "new device"]
  },
  {
    id: "buddy-private-report",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Report a private message",
    where: "Sidebar → Buddy Chat → a private chat → a message → Report",
    when: "A private message is rude, harassing, threatening, shares private information or is spam.",
    steps: [
      "Point at their message, or tap it, open More and choose Report.",
      "Tick up to five earlier messages if the reviewer should see them. None is ticked at first.",
      "Choose a Reason, add a note if you like, and choose Send report."
    ],
    notes: "Reviewers will be able to read this message. The rest of the chat stays private. Your own device sends the text you chose. Nobody in the chat is told, but there are two of you, so a reviewer will know you reported it. The reviewer sees whether it is proven that their device sent it, that your text can't be checked, or that the server has no trace of it. They can choose Nothing wrong, Dealt with elsewhere or Pass to HR as a case; they can't remove a private message. A report counts among your 20 a day.",
    keywords: ["private chat", "report", "abuse", "harassment", "reviewer", "proven", "threat"]
  },
  {
    id: "buddy-private-server",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Private chat: what the server can see",
    where: "Sidebar → Buddy Chat → a private chat → Details",
    when: "You want to know what your company or whoever runs the server can find out.",
    steps: [
      "Who set up Private chat, on how many devices, their names and when they were last open.",
      "Who writes with whom, when, how many messages, from which device, and their rough length.",
      "When a device fetched a message, and the network address of every request.",
      "That somebody's keys changed, and that somebody blocked somebody.",
      "Everything in a message that somebody reports. A reported message can be checked as yours, so you can't deny it.",
      "It does not get the text, what a message replies to, which message was deleted, or whether it was read. It can tell that something without text was sent, such as a deletion."
    ],
    notes: "Download my data lists your Private chat devices and the times you sent something, without names of other people. The text of your private messages is only on your devices.",
    keywords: ["private chat", "server", "see", "metadata", "who writes", "administrator", "data"]
  },
  {
    id: "buddy-private-risks",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Private chat: what isn't protected",
    where: "Sidebar → Buddy Chat → a private chat → Details",
    when: "Before you write something that must not reach anybody else.",
    steps: [
      "A server that delivers a changed app. In a browser, the server also delivers the app itself. Somebody who controls the server could deliver a changed app that reads your messages, from the moment your device loads it. Private chat protects against people who read the database or the backups, not against that.",
      "A device that is unlocked or taken. Anyone who can use your device while it is unlocked and signed in can read the messages on it.",
      "Something bad in your browser. A browser extension, or a fault or a bad package in the app, can read everything on this device, also while Private chat is closed.",
      "The other person's copies. They have the messages too, and can copy, photograph or pass them on. Delete for both can't take back a copy.",
      "Not comparing numbers. Until you compare security numbers with a person, a server that cheats could read that chat. Somebody who can change the database could deceive two people who never compared.",
      "Somebody who can sign in as you. They can start Private chat again as you. They get no old message and everybody you write to is warned, but whoever goes on without comparing is deceived. With single sign-on, or with your mailbox and Forgot password, the server can't tell them from you.",
      "Old data in the browser's files. The browser keeps some older and deleted data for a while. Somebody who has those files and also both halves of the key that locks them could open recorded messages. The browser's half can be copied from its files, also after you sign out, until you remove the device or start again. Removing a device destroys the server's half, except in old backups.",
      "Who you write to. It is kept on your device as numbers that are not sealed, without names, until you remove the device.",
      "Messages can go missing. A server that cheats, or somebody who can change the database, can stop or remove messages. A fault in the browser's storage can lose one here: ask for it again.",
      "A browser put back to an earlier state can't tell that it was. What you compared since can be forgotten, and a person you met since counts as new: compare again.",
      "Blocking. You are never told that somebody blocked you. But after an unblock, somebody who looks closely could guess that they had been blocked. Several colleagues together could also fill up a device of yours that stays closed, so that it takes no more messages until you open it, or after 30 days.",
      "No outside review. Nobody independent has checked the design or the code. A fault in the library that locks the messages affects you until the server is updated, and it gives no protection against future quantum computers. It has not been tried on a real phone or a real Safari.",
      "A device you write with could send hidden instructions to that library inside a message. Nothing it asks for is sent on, but it is not proven that such instructions can do no harm.",
      "Somebody who can watch the network can see that you use TimeSphere."
    ],
    notes: "Private chat is built to keep old messages from somebody with a stolen password or a removed device, and the text from people who read the database or the backups. It does not promise more than the lines above allow.",
    keywords: ["private chat", "risk", "not protected", "limits", "extension", "stolen device", "changed app", "backup"]
  },
  {
    id: "buddy-private-switch-on",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Switch Private chat on for a trial",
    roles: SA,
    where: "Workspace settings → Buddy Chat → Privacy and records",
    when: "Your workspace wants to try Private chat on a test server, before it has had an outside review.",
    steps: [
      "Check the limits of a trial: one workspace, at most 25 active employees, at most 90 days ahead, and only on a test server, never a live one. Private chat may be used for real only after an independent outside team has reviewed it.",
      "Ask whoever runs the server to set up the trial (the Deployment guide, Trying Private chat). It needs its own https address and no copy of real data.",
      "Check the plan: Private chat is in the Team and Enterprise plans.",
      "Open Workspace settings → Buddy Chat → Privacy and records, read what your workspace gives up, switch on Allow Private chat and choose Switch on.",
      "Choose Review and save, check the changes and choose Save changes.",
      "Tell the people who take part not to write anything secret."
    ],
    notes: "Roles & access can take Private chat away from a role. If the trial ends, is full or is switched off, people can still read what is on their devices but not send. Search, AI help, file checks, blocked words and sites, investigations, legal hold and the dashboard figures do not reach private messages.",
    keywords: ["private chat", "switch on", "trial", "administrator", "BUDDY_PRIVATE_TRIAL", "enable"]
  },
  {
    id: "buddy-private-records",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Private chat: keeping, legal hold, leavers and erasing",
    roles: SA,
    where: "Workspace settings → Buddy Chat → Privacy and records",
    when: "You must answer for records, a leaver, an erase request or a password reset.",
    steps: [
      "If you must keep records of all chats, leave Private chat off. The server does not have the text, so legal hold, investigations and search can't reach it.",
      "Legal hold on either of two people keeps only the server's record that something was sent, by whom and when. It does not keep the text on their devices.",
      "Your keeping time counts. The server deletes its records at night, and each device deletes its messages when Private chat opens there. Devices that stay closed can't be made to delete.",
      "When somebody leaves, their devices and waiting messages are removed. The other person keeps their copy and can't write to them any more.",
      "Erasing a person removes their devices, keys and waiting messages. For 90 days a mark without names stays, so that other devices remove their messages; they show Removed by the workspace. A legal hold refuses the erase.",
      "A password reset by an administrator, a changed email address or a first HR role removes the person's Private chat devices: they can't open their private messages any more. The reset screen says so first."
    ],
    notes: "Reports are the only way a private text reaches the server: reviewers see what the reporter sent in, kept like every other report. Download my data lists devices and times only; the copy HR prepares holds none.",
    keywords: ["private chat", "retention", "legal hold", "leaver", "erase", "password reset", "records", "investigation"]
  },

  {
    id: "buddy-review-reports",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Review reported messages",
    where: "Sidebar → Buddy Chat → Reported messages",
    when: "You are a reviewer and a report is waiting.",
    steps: [
      "Choose Reported messages (the shield above the chat list), or Open reported messages under Safety in the Buddy Chat settings.",
      "Under Waiting, choose a report, then Open this report. Read the message and what came before.",
      "If you need the reporter's name, choose Ask for the name, say why, and choose Show the name.",
      "Choose Nothing wrong. Or write a note and choose Dealt with elsewhere, Remove the message and then Remove for everybody, or Pass to HR as a case, which shows when HR takes private cases."
    ],
    notes: "Reviewers are the super admins and the people added under Extra reviewers, with Employee accounts. You never see a report about your own message, or about a message you reported. Every opening, name request and decision is recorded. A report that waits two days is told again. Decided reports are kept for a year. A report from a private chat holds only what the reporter sent in, says of each message whether it is proven, and can't remove the message. The time of a message that isn't proven is what the reporter gave.",
    keywords: ["review", "reviewer", "reported messages", "safety", "moderation", "remove message"]
  },
  {
    id: "buddy-setup",
    category: "Buddy Chat",
    title: "Switch Buddy Chat on",
    roles: SA,
    where: "Workspace settings → Buddy Chat → General",
    when: "Your workspace wants chat between colleagues.",
    steps: [
      "Check the plan: Buddy Chat is in the Team and Enterprise plans.",
      "Ask whoever runs the server to set BUDDY_DATA_KEYS, if the page says it has no Buddy Chat key.",
      "Open Workspace settings → Buddy Chat and, under General, switch on Buddy Chat.",
      "Choose Review and save, check the changes and choose Save changes."
    ],
    notes: "Only people tagged as Employee can use it. Somebody must be able to review reported messages: a super admin with an Employee account, or an extra reviewer. Switching it off later keeps the chats: people can still read them but not write. Roles & access can take Buddy Chat, groups, files or AI help away from a role.",
    keywords: ["switch on", "enable", "buddy chat", "setup", "BUDDY_DATA_KEYS", "administrator"]
  },
  {
    id: "buddy-settings",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Set the rules for Buddy Chat",
    roles: SA,
    where: "Workspace settings → Buddy Chat",
    when: "You decide who can message whom, what can be changed and what is refused.",
    steps: [
      "Open Workspace settings → Buddy Chat and choose Settings to go past the figures.",
      "People and groups: Who can message whom, Who can create groups and Largest group.",
      "Messages: how long people may Edit a message or Delete a message, Read receipts, Online status, Stickers, and Show cards for TimeSphere links.",
      "Safety: Extra reviewers, Blocked words and Messages per person each minute. Files and links: Blocked sites.",
      "Notifications: Outside working hours, Show message text in notifications and Email about missed mentions.",
      "Choose Review and save, check the changes and choose Save changes."
    ],
    notes: "Changes apply to everyone in the workspace. If somebody else saved while you were working, choose Load the latest and check again. A part marked as not available can't be switched on.",
    keywords: ["buddy chat settings", "rules", "blocked words", "edit window", "who can message", "reviewers"]
  },
  {
    id: "buddy-files-setup",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Allow files in Buddy Chat",
    roles: SA,
    where: "Workspace settings → Buddy Chat → Files and links",
    when: "People should be able to send pictures and documents.",
    steps: [
      "Ask whoever runs the server to set up the virus scanner. Files can't be switched on without it.",
      "Open Files and links and switch on File sharing.",
      "Choose the Largest file and which kinds are allowed: Pictures, Videos, Documents, ZIP archives, Documents with macros.",
      "Choose Review and save, then Save changes. The scanner is tested with harmless samples first."
    ],
    notes: "Every file is checked and this can't be switched off. If the scanner can't be reached, files wait; if it fails its test, no new files are taken. Virus scanner under File rules shows how it is doing.",
    keywords: ["file sharing", "virus scanner", "clamav", "attachments", "largest file", "archives", "macros"]
  },
  {
    id: "buddy-ai-setup",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Switch on AI help in chats",
    roles: SA,
    where: "Workspace settings → Buddy Chat → AI help",
    when: "You want people to be able to ask AI about chats they can read.",
    steps: [
      "Switch AI on for the workspace under Workspace settings → AI, with a provider.",
      "Open Workspace settings → Buddy Chat → AI help and read where the text goes.",
      "Switch on what you want: Summarise what I missed, Improve my text, Translate a message, Draft a ticket from a discussion. Ticket drafts also need Show cards for TimeSphere links.",
      "Choose Review and save, then Save changes."
    ],
    notes: "All four are off at first. AI runs only when a person presses a button, on text they can read, and never sends a message or creates a ticket. With a model outside your workspace the text leaves it; names of colleagues, email addresses and long numbers are replaced first where they are recognised. AI can be wrong. Your plan must include AI help.",
    keywords: ["ai help", "switch on", "summary", "translate", "ticket draft", "provider", "privacy"]
  },
  {
    id: "buddy-retention",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Choose how long chat messages are kept",
    roles: SA,
    where: "Workspace settings → Buddy Chat → Privacy and records",
    when: "Your company has a rule on how long messages may be kept.",
    steps: [
      "Open Privacy and records.",
      "Choose Keep messages for: 30 days, 90 days, 1 year, 3 years or Forever.",
      "Choose Review and save. For a shorter time, tick I understand that this can't be undone. Then choose Save changes."
    ],
    notes: "1 year is the choice at first. Older messages and their files are deleted each night and can't be brought back, not even by choosing a longer time again. Private messages also go from each person's devices the next time they open Private chat there. While Buddy Chat is switched off, old messages stay until it is on again. A chat that HR must keep is left alone. Decided reports are kept for a year.",
    keywords: ["retention", "keep messages", "delete old", "history", "days"]
  },
  {
    id: "buddy-dashboard",
    category: "Buddy Chat",
    needs: "buddy",
    title: "Check usage, health and alerts",
    roles: SA,
    where: "Workspace settings → Buddy Chat → Usage and health",
    when: "You want to know whether chat works, or you got a Buddy Chat alert.",
    steps: [
      "Open Workspace settings → Buddy Chat. Usage and health is at the top; choose 7, 30 or 90 days.",
      "Read the status and any open problem; each says What to do.",
      "Look at Use, Health, Storage and Files.",
      "Under Alerts in the settings below, choose what you are told and the Storage alert at percentage."
    ],
    notes: "Totals only: no names and no message content, and a figure for fewer than 5 people is not shown. Super admins are told in the app and by email when something is wrong, again after a day while it lasts, and when it is solved. The email can be switched off under Email channels.",
    keywords: ["dashboard", "usage", "health", "alerts", "storage", "virus scanner", "figures"]
  },

  /* ── Dashboards & reports ────────────────────────────────────────────────────────────────── */
  {
    id: "home-dashboard",
    category: "Dashboards & reports",
    title: "Reading your home dashboard",
    where: "Sidebar → Home",
    when: "Everyone opens to what's theirs: an engineer sees today's timeline and unlogged time, a manager sees the queue and SLA timers.",
    steps: [
      "The date filter at the top drives EVERY card — change it once and hours, tickets and comparisons all follow.",
      "Comparisons are like for like — “vs the same days last week” (or the same days some whole weeks earlier) — and the label says so. A figure that describes right now, such as pending approvals, has no comparison. A rise from nothing reads “new”.",
      "Your personal cards are only your own hours, counting submitted and approved time (drafts and rejected hours are not logged hours). The target meter counts the working days so far. “Project hours” is hours per project — not utilisation. Numbers use the Indian format, and a card that couldn't load shows a dash and Retry rather than zero.",
      "The day timeline shows one lane per person you are entitled to see; the setup checklist retires itself as you finish it. Required face enrollment appears first and cannot be dismissed while incomplete. Super admins also see workspace goals, AI teammates and workflow milestones when available; completed milestones remain in the progress total."
    ],
    screenshot: "dashboard.png",
    keywords: ["dashboard", "home", "date filter", "cards", "timeline", "week", "overview"]
  },
  {
    id: "daily-logging-status",
    category: "Dashboards & reports",
    title: "Seeing who has logged their time",
    where: "Sidebar → Home, the Daily logging status card just below the Day timeline",
    when: "You want to know, day by day, who has filled their timesheet and who hasn't — for yourself, your team, or the whole workspace.",
    steps: [
      "The card follows the date range at the top of the page, so it opens on this week and changes when you pick another range. The expand button opens a larger version that has its own copy of the same date picker.",
      "Each row is a person and each cell is a day. Green with a number means something was logged that day — the number is how many entries, and one entry is enough. Red means a working day has passed with nothing logged. Grey means a day off in your workspace's working week, or a day that hasn't happened yet.",
      "Hover, tap or tab to a cell to list that person's activities for the day: project, activity, time range and duration, with the number of entries and the total hours underneath.",
      "The last column reads days filled out of working days so far, hours logged out of planned hours (8 hours for each working day so far), and the percentage. It can pass 100% when someone works extra or on a day off.",
      "You only see the people you are entitled to: employees see themselves, managers see themselves and their direct reports, and admins see everyone.",
      "When Attendance or Leave is switched on for your workspace, the grid also shows days off. A blue cell with a plane and a code such as PL is a day of approved leave; a violet cell with a star is a holiday, and its popover names it. A small ½ marks a half day of leave, and a small A on a red cell means the person did not punch in that day. Leave and holiday days are not gaps: they are left out of the days-filled ratio, the people-with-gaps count and Plan hours (a half day plans 4 hours). If someone logged time on a day off, the cell is still green and the popover says it was a leave day or a holiday. The popover links on: a holiday to the holiday calendar, your own leave to your leave requests, and a report's leave to the team leave calendar (managers and admins only; nobody else's leave links anywhere, and no link ever shows a reason). The Day timeline labels a person's lane On leave, Holiday or Not punched in, and Reports → Attendance & leave totals it all per person, with a CSV export.",
      "Admins in a workspace with several managers also get a strip of team chips above the grid — people, hours against plan and how many have gaps. Click a chip, or use the manager picker in the expanded view, to narrow the grid to one team. Each team has a roll-up row showing how many of the team logged on each day; click it to collapse or expand the team. Large workspaces start with the teams collapsed, and Show more loads further people.",
      "The Monday weekly digest email carries the same grid for the week just finished — one cell per day, green for logged and red for a working day with nothing — with days filled, hours against plan and the percentage. Employees get their own week, managers get themselves and their team, and admins get everyone, with a by-team table and the people who missed the most days listed first (up to 40 rows). Hours in that grid include drafts and pending entries, so they can be higher than the approved hours elsewhere in the email. With Attendance or Leave on, the digest also states your expected hours for the week after holidays and approved leave, next to what you logged."
    ],
    keywords: ["logging status", "who has logged", "missing timesheet", "unfilled", "gaps", "manager", "team", "compliance", "daily", "planned hours", "home", "weekly digest", "monday email", "digest", "leave", "holiday", "absent", "punch in", "attendance"]
  },
  {
    id: "insights-reports",
    category: "Dashboards & reports",
    title: "Insights, exports and scheduled reports",
    roles: APPROVERS,
    where: "Sidebar → Insights; exports from the report screens",
    when: "Velocity, SLA compliance, cycle-time distribution and workload — computed from the same rows the approvals ran against.",
    steps: [
      "Open Insights and set the range; every chart follows it. Weeks start Monday in India's time; resolution and first response are medians, with how many tickets they cover; SLA breaches are counted from each ticket's due date; cost is shown per currency, never added across currencies.",
      "Export a 22-column CSV, a real Excel workbook or a PDF from the report screens. Each names every filter it was cut to (project, person, module, ticket, dates), the PDF follows the on-screen grouping, and if a report hits the row cap the screen and every export keep the same newest rows.",
      "Schedule a dashboard to email daily/weekly/monthly — recipients need no account, and the report is built with YOUR access (the same projects the live dashboard shows you). It pauses, with the reason shown, if you leave or lose report access, and it skips the addresses of colleagues who have left. You can always see, pause, resume and delete your own schedules; resuming needs report access.",
      "Charts name only people who are still active; a footnote says how many were left out. Downloads and scheduled emails still cover everybody, so a period you invoice or audit against stays complete.",
      "HR reports can be put on a dashboard too: in Dashboards choose Edit or New, then pick one whose name starts with HR. Everyone sees only the HR figures their own access allows, whoever shared the dashboard, and small groups stay hidden. HR figures are never emailed: a scheduled dashboard says so in their place."
    ],
    screenshot: "insights.png",
    keywords: [
      "insights", "report", "export", "csv", "excel", "schedule", "velocity", "sla", "analytics",
      "inactive", "deactivated", "leaver", "missing person", "hidden"
    ]
  },
  {
    id: "sprints",
    category: "Getting started",
    title: "Sprints and story points",
    where: "Sprints in the sidebar (under Plan), and the Sprint and Story points fields in a ticket's detail sheet. A super admin turns sprints on under Workspace Settings → Planning; they need the planning layer on too, and a plan that includes timelines (Team or Enterprise).",
    when: "Your team works in fixed iterations and wants to know, day by day, whether the iteration is on track.",
    steps: [
      "Pick a project and press New sprint: a name, an optional goal, and start and end dates (two weeks is usual). One sprint can be active per project at a time.",
      "Open a ticket and choose its sprint in the Sprint field; give it story points (whole or half numbers). Filter or group the Tickets list by sprint — a ticket created from a sprint-filtered or sprint-grouped list lands in that sprint, and the New ticket dialog offers a Sprint field.",
      "Press Start sprint when work begins and Complete sprint when it ends. Deleting a sprint un-plans its tickets — nothing is deleted.",
      "Read the burndown: remaining points per day against the ideal line. It is replayed from the ticket status history, so it is exact for the days that have happened and blank for the days that have not."
    ],
    notes:
      "If nobody has estimated, the chart reads open tickets instead of points and says so. A ticket can only join a sprint of its own project.",
    keywords: ["sprint", "sprints", "iteration", "story points", "points", "burndown", "velocity", "scrum", "agile"]
  },
  {
    id: "goals",
    category: "Dashboards & reports",
    title: "Goals that measure themselves",
    where: "Sidebar → Goals",
    when: "OKRs whose progress is computed from six wired sources — closed tickets, approved hours and friends — rather than typed in.",
    steps: [
      "Create a goal, pick what it targets (project, portfolio or tickets) and the measure.",
      "Progress updates itself as the underlying work moves; a goal with no wired source says so instead of pretending.",
      "Review the trend on the goal — the history is kept, not just the current number."
    ],
    screenshot: "goals.png",
    keywords: ["goals", "okr", "target", "progress", "objectives"]
  },

  /* ── People & roles ──────────────────────────────────────────────────────────────────────── */
  {
    id: "account-types",
    category: "People & roles",
    title: "Tag an account as Employee, External or System",
    roles: ADMIN,
    where: "Sidebar → User management → a person's name → Work → Account type",
    when: "Someone who isn't on your payroll needs an account (an auditor, a client, a contractor you don't pay through TimeSphere), or you wonder why an account is missing from attendance or payroll.",
    steps: [
      "Every account has a type. Employee is the normal one. Only employees count in attendance, leave, work from home, the roster, payroll, HR lists, headcount and reports.",
      "External is for people who sign in but aren't employees. They keep their role, tickets, projects and approvals, but can't punch in, ask for leave, use Buddy Chat, or claim comp-off, overtime or expenses. With the Employee role they also don't see what is only for your own people: the org chart, celebrations, blueprints, AI agents, workflows, and ticket, cost and security reports. Goals and requirements documents they see only for projects they are a member of.",
      "System is for accounts the app itself uses, such as Email Intake or GitHub Integration, and for AI identities. The app sets it; nobody can choose or change it.",
      "To change a type, a super admin opens the person, picks Employee or External under Account type and presses Save. Before you save, a notice lists what is open for them, such as leave requests, roster days, an exit, claims and equipment, and names every payroll month they drop out of.",
      "To make an External person an employee, also enter the date under Employed from. Leave, attendance and payroll count from that day, and it is saved as their join date.",
      "People who arrive through SCIM or single sign-on always start as Employee. Change the type afterwards if it is wrong. When you approve a request to join, a super admin can choose Employee or External right there.",
      "In User management, an External or System badge shows next to the name, and the account type filter lists one kind. In People > People directory, tick Show external and system accounts to see them too."
    ],
    notes:
      "A payroll month that is locked, or was locked before, keeps an External person who is in its saved figures. Every other open month leaves them out completely, days already worked included, so lock a month first if they should still be paid for it. The payroll export names the people it left out. Hours of External people still count in workspace, project and budget totals; reports by person leave them out and say so. Requests that were already waiting can still be decided or cancelled, and an exit already under way can still be finished. Every change is in the audit log. In a CSV, the Account type column is read for new people only, and only a super admin can add external ones.",
    keywords: ["account type", "external", "system account", "contractor", "auditor", "client", "not an employee", "exclude from payroll", "exclude from attendance", "email intake", "chat intake", "service account", "headcount"]
  },
  {
    id: "create-users",
    category: "People & roles",
    title: "Creating and managing users",
    roles: ADMIN,
    where: "Sidebar → User management (admin section)",
    when: "Adding people, changing roles, deactivating leavers.",
    steps: [
      "Add a user with name, email and role — they receive a one-time password and must choose their own the first time they sign in with it; nothing else opens until they do. A password you type yourself can't be a common one or built from their email address.",
      "Only a super admin can change, reset, sign out, deactivate or delete a super admin, or make anyone a super admin. Nobody can deactivate or delete their own account here. A super admin can take any role off their own account again except super admin. The workspace's last active super admin can't be removed.",
      "Reactivating someone takes a seat, just as adding them does — at your plan's limit, free a seat first. A manager must be an active person, and reporting lines can't go round in a loop. AI agent identities are not people: they aren't counted on charts, the team page or the org chart, and don't get timesheet reminders.",
      "Bulk-add via CSV upload when onboarding a team.",
      "Deactivate instead of delete: history is preserved, sign-in is blocked. Force-logout ends someone's sessions immediately, but they can sign in again. To keep somebody out, reset the password or make the account inactive.",
      "Resetting a password or changing an email address also ends every link to choose a password that was mailed before. If someone hasn't chosen their first password yet and you change their address, a new link goes to the new address.",
      "A deactivated person drops out of every on-screen per-person breakdown — the leaderboard, the workload heatmap, utilisation, and their old manager's team page — so charts describe the team you have. Their tickets, hours and audit trail are untouched, still counted in every total, and still in exports.",
      "With SCIM configured, your identity provider creates and deactivates accounts automatically, Microsoft Entra included — see the SSO article. People added any way can find their workspace by email straight away."
    ],
    keywords: ["user", "create", "invite", "deactivate", "reactivate", "csv", "bulk", "password", "force logout", "manage users", "seat", "super admin", "agent"]
  },
  {
    id: "roles",
    category: "People & roles",
    title: "Roles, permissions and switching role",
    where: "Profile menu → Switch role (when you hold more than one)",
    when: "Five roles — SUPER ADMIN, ADMIN, MANAGER, TEAM LEAD, EMPLOYEE — each a fixed permission set the pages enforce.",
    steps: [
      "Employees log time and raise tickets; team leads and managers also approve and see their people's work.",
      "Admins manage users, projects and most settings; the super admin holds workspace-wide settings, billing and AI controls.",
      "Hold more than one role? The profile menu gains Switch role — the app re-scopes instantly, no sign-out needed.",
      "Only a super admin can grant the super admin role. A super admin can give anyone any role, themselves included, for example to switch to it and check what that role sees; each role they give themselves, or take off again, is in the audit log. Holding two roles does not let you decide your own leave, attendance, hours or HR request. A super admin may do so only while nobody else could, and the audit log says so. For leave and attendance the queue then says Yours: nobody else can decide this, and the other admins and HR Admins get a notice. Change requests are different: a super admin may approve one they raised. Someone who holds it while switched into another role still counts as a super admin, and a workspace always keeps at least one active."
    ],
    keywords: ["roles", "permissions", "rbac", "switch role", "admin", "manager", "employee", "access"]
  },
  {
    id: "join-requests",
    category: "People & roles",
    title: "Approving people who ask to join",
    roles: ADMIN,
    where: "Sidebar → User management → Requests",
    when: "Someone at your company tried to sign up for TimeSphere and was offered a request to join this workspace instead of opening a second one.",
    steps: [
      "Super admins — or, in a workspace without one, its admins — get a bell notification and an email when a request arrives. Open User management → Requests — the tab shows how many are waiting.",
      "Each request shows the person's name, the address they proved they own, their message, when they asked and how long it has left.",
      "Approve: choose a role — Employee, unless you are a super admin and pick another. A super admin can also set the account type to External for someone who is not an employee. The line under the role says how many seats approving uses; at your plan's limit, free a seat or upgrade first.",
      "They are emailed a link to choose their own password. It works once and expires after 72 hours; after that, Forgot password on the sign-in page still works. In a workspace that signs in through SSO only, the email is a link to sign in with their company account instead.",
      "Decline: optionally leave a note. It is emailed to them with the decision.",
      "Decided requests — approved, declined and expired — stay listed below with who decided and when."
    ],
    notes:
      "Requests expire after 14 days unless the TimeSphere team set a different length, and are only taken while the workspace is active. Someone who already has an account is never given a second one: approving them links the existing account and uses no seat. Super admins can see which email domains send people here under Workspace settings → Single sign-on → Company domains; ask the TimeSphere team to change one.",
    keywords: ["join", "request", "approve", "domain", "decline"]
  },

  /* ── AI ──────────────────────────────────────────────────────────────────────────────────── */
  {
    id: "ask-ai",
    category: "AI",
    title: "Ask AI: your workspace, questioned",
    where: "Sidebar → Ask AI",
    when: "Questions about YOUR tickets, hours, changes, projects and people — it reads the workspace as you, with your permissions.",
    steps: [
      "Ask in plain language: “where did my hours go last week?”, “break my tickets down by status, with a chart”.",
      "Type / in the box to open the capability menu — everything your role allows, filter by typing, Enter to pick.",
      "“What can it do?” (top right) lists every capability and which ones your role locks.",
      "Rate answers with the thumbs — ratings feed the workspace's quality datasets.",
      "Expand Tool evidence to inspect the recorded calls. Scoped ticket searches include links to the ticket rows they returned; other arguments are audit context and may be truncated.",
      "Choose an answer style in the header: Default, Concise, Detailed or Checklist. It is saved to your profile, so it follows you to your phone and to any other browser you sign in from; choosing Default deletes it rather than storing it, on the server as well as here. It affects ordinary Ask AI answers, not report or workflow generation, and never changes permissions.",
      "The one thing it writes is a DRAFT timesheet entry, which you review and submit yourself.",
      "With leave on, ask \"who's off this week?\", \"who is on leave on Friday?\", \"what's my leave balance?\" or \"is my leave approved?\". Who's off is scoped like the Team view (your reports if you manage people, everyone for an admin, otherwise just you), and no answer ever contains a leave reason.",
      "With attendance on, ask \"how was my attendance this week?\" (this week means Monday to today; say \"last 7 days\" for a rolling week — the answer states the dates it used) — your days, first in, last out, hours and attendance % — or, if you manage people, \"who is absent today?\". Locations show only as a coarse label such as \"Location shared\" — never coordinates or an IP.",
      "Ask \"what is waiting for me to approve?\" for your timesheet queue, leave inbox, attendance corrections and overtime claims; \"how is my team doing?\" for your direct reports' status today, pending entries and hours this week.",
      "Ask \"when is the next holiday?\" for your own holiday calendar, and \"any unread notifications?\" for your bell (titles and dates only, never the message body).",
      "Planning questions follow the screens' own access: \"how is the current sprint going?\" (anyone who can see tickets, sprints on — goal, committed vs done, carry-over and the burndown), \"which projects are over budget?\" (the reports permission — the Portfolio page's budget, burn and forecast, never a rate or salary), \"who is overloaded next week?\" (resource managers — the Workload board) and \"how has this goal progressed?\" (goals on — its recorded check-ins).",
      "For charts, ask for a trend: \"tickets per month as a chart\", \"change requests raised vs closed by month\", \"my hours per month\", or (with the reports permission) \"hours by project this month as a chart\". Every figure in a chart comes from a lookup made for that question — a chart is never drawn from an earlier answer.",
      "Follow-ups work: after \"how many hours did Ravi log this week?\" you can ask \"what about last week?\", \"and for Asha?\" or \"show his tickets\". It remembers what your last few questions looked up (who, which project, which dates), never their numbers, so every figure is fetched again.",
      "If a name matches more than one person, project, ticket or sprint you can see, it asks which one and offers the choices as buttons. It only finds what your own list screens show you.",
      "Opened from the sparkle button on a ticket, the question carries an \"Asking about: This ticket\" chip, so \"is this blocked?\" means that ticket. A selected sprint, an open project or an opened person works the same way. Remove the chip with its × to ask without it. The page is checked against your access first; if you could not open it, it is ignored."
    ],
    notes: "It answers only about this product and workspace — no web search, no outside knowledge. Off-topic questions get a polite fixed refusal.",
    screenshot: "ask-ai.png",
    keywords: ["ask ai", "assistant", "chat", "question", "slash", "capabilities", "chart", "attendance", "approvals", "my team", "trend", "holidays", "notifications", "sprint", "budget", "workload", "goal", "follow-up", "context", "which one"]
  },
  {
    id: "ask-ai-document-search",
    category: "AI",
    title: "Ask AI document search",
    where: "Sidebar → Ask AI (switched on in Workspace settings → AI → Features → Ask AI document search)",
    when: "You want to know what was written about something: an earlier fix, a decision in a comment thread, or where the manual explains a screen.",
    steps: [
      "A super admin opens Workspace settings → AI, makes sure the AI master switch is on, and switches on Ask AI document search under Features. It is off by default.",
      "Ask in plain language, such as “has anyone hit the SSO redirect loop before?” or “what did we decide about the export format?”.",
      "The answer quotes short passages from ticket descriptions, ticket comments and this manual. The “Based on” line under the answer links to each ticket or article it used.",
      "You only get passages from tickets in projects you can already open. Help articles are available to everyone."
    ],
    notes: "Tickets and comments are indexed in the background, so a brand-new comment can take a few seconds (at most about 15 minutes) to become searchable. With an OpenAI-compatible AI provider configured, passages are also matched by meaning; otherwise they are matched by words. A super admin picks the embeddings model under Workspace settings → AI → Features → Document search embeddings model (text-embedding-3-small by default, or text-embedding-3-large or text-embedding-ada-002). Changing it re-embeds the index in the background; until that finishes, passages not yet re-embedded are matched by words.",
    keywords: ["ask ai", "document search", "embeddings model", "search comments", "search tickets", "knowledge", "rag", "passages", "quote", "past discussion"]
  },
  {
    id: "rich-ask-ai",
    category: "AI",
    title: "Rich Ask AI layouts (beta)",
    roles: ["SUPER_ADMIN"],
    where: "Workspace settings → AI → Features → Rich Ask AI layouts (beta)",
    when: "You want Ask AI answers as KPI tiles, charts, tables and buttons instead of plain markdown.",
    steps: [
      "Open Workspace settings → AI and make sure the AI master switch is on.",
      "Under Features, switch on Rich Ask AI layouts (beta). It is off by default and applies to the whole workspace.",
      "Ask a question that suits it, such as “show my week with a chart”. Ask AI, the page copilot, the report builder preview and the agent run trace now draw cards where the model supplies a layout.",
      "Buttons in an answer can open a page, or approve, reject or submit a timesheet or leave request. Every action that changes something opens a confirm dialog first, showing the record's details as the server reports them; rejecting also asks for a note. If the record cannot be loaded, the dialog will not let you confirm.",
      "Role and scope checks are the same as when you do it by hand: a button can never do more than you can.",
      "To go back, switch the setting off. Answers return to plain markdown straight away."
    ],
    notes: "It adds roughly 2,000 tokens to each Ask AI call. If a layout cannot be read, the answer shows as ordinary markdown. The layout library sends anonymous usage telemetry from the server unless you set OPENUI_TELEMETRY_DISABLED=1 in the API environment; we recommend setting it in production (it is already forwarded by docker-compose and the Helm chart).",
    keywords: ["openui", "rich", "layout", "cards", "charts", "buttons", "confirm", "beta", "ask ai", "telemetry"]
  },
  {
    id: "intelligence-center",
    category: "AI",
    title: "Your intelligence center",
    where: "Sidebar → Intelligence",
    when: "At the start of the day, or when you need one place to decide what deserves attention before opening individual screens.",
    steps: [
      "Choose Build report in the header, enter a date range and grouping, then Generate report. Reports use read-only tools and do not include earlier chat turns. Review the result and tools consulted before exporting it as Markdown.",
      "Read the attention stream: daily brief counts, open work, blockers and delivery risk are calculated from records you may already see.",
      "Choose Build a report, Draft missing time, Explain delivery risk or Design a workflow to open Ask AI with a reviewable prompt already prepared.",
      "Use Daily brief to jump to the source queue, or Recent AI context to continue an earlier question using current workspace data.",
      "Super admins also see AI readiness guidance for the master switch, enabled providers and measured provider-order recommendation."
    ],
    notes: "AI-assisted actions open as questions or drafts. The center never publishes, submits, approves or changes configuration automatically.",
    keywords: ["intelligence", "center", "daily brief", "risk", "report builder", "draft time", "workflow", "ai readiness", "memory"]
  },
  {
    id: "standup",
    category: "AI",
    title: "Write your stand-up",
    where: "Sidebar → My work → Your stand-up",
    when: "Before a stand-up or a weekly check-in, when you want a recap of your own work without writing it from memory.",
    steps: [
      "Pick a period: the last 24 hours, 3 days or 7 days.",
      "Press Write it. The recap uses only your tickets, your comments, your logged hours and the comments assigned to you.",
      "Press Regenerate after more work lands, and Copy to paste it into your team's channel.",
      "If the period held nothing, it says so rather than inventing something — try a longer one.",
      "Managing people? Pick a direct report beside the period to get their stand-up, written about them in the third person from work you can already see."
    ],
    notes: "It is a draft written in your voice, so read it before you send it. The card only appears when a super admin has AI status writing turned on and the workspace's AI budget still has room. You can only pick people whose work you may already read — your direct reports, or everyone if you are an admin — and their week is narrowed to the projects you can open.",
    keywords: ["standup", "stand-up", "summary", "recap", "my work", "ai", "daily"]
  },
  {
    id: "requirements-studio",
    category: "AI",
    title: "Requirements Studio: idea → PRD → tickets",
    where: "Sidebar → Requirements Studio",
    when: "Turning an idea, or a client's existing PRD/BRD document, into a structured spec and then the tickets and goals that build it.",
    steps: [
      "Start a document and answer the AI interview — or upload the PRD the client already wrote and review what it extracted.",
      "Edit any answer; the document is yours, the interview is scaffolding.",
      "Generate the requirements document, then create the proposed tickets and goals from it — each one a suggestion you accept individually."
    ],
    // `requirements.png`, NOT `studio.png` — the latter is a capture of Workflow Studio, a
    // different page reached from a different sidebar entry. Two products in this workspace are
    // called something Studio and the filenames do not disambiguate them, so the article that
    // describes Requirements Studio names the capture that shows it.
    screenshot: "requirements.png",
    keywords: ["requirements", "prd", "brd", "spec", "interview", "studio", "generate tickets"]
  },
  {
    id: "practice-update",
    category: "AI",
    title: "The weekly practice update",
    roles: SA,
    where: "Sidebar → Practice update (super admin)",
    when: "A leadership update nobody fills in: counted from the workspace, drafted around the figures, reviewed before it sends.",
    steps: [
      // Named because the page used to point at a switch that did not exist — the capability had no
      // control of any kind until a customer reported it. The manual now names the real one.
      "Switch \"Weekly practice update\" on under Workspace settings → AI → AI capabilities if you want the written sections drafted; without it the figures still go out, the prose is just yours to write.",
      "Generate the week — figures are counted, prose is drafted; the two are kept apart so a model outage still yields a complete update.",
      "Each initiative's \"This period\" cell names up to three things that actually happened — tickets closed and by whom, tickets raised, and what people logged — pulled from the records, not written by the model.",
      "Key Metrics is the ten-row headline block; every other measure is in the appendix at the end, after Decisions, so the sections asking something of the reader come first.",
      "Edit the written sections in the rich-text editor; Refine with AI keeps formatting.",
      "Your draft survives navigation and refreshes — only Regenerate or Discard clears it.",
      "Send. The exact HTML that went out is archived under History, with preview.",
      "Key Metrics comes in themed blocks — delivery and flow, severity, quality and testing, security, change and release, people and capacity, goals, and the practice's own AI usage. A block whose subsystem you have not connected is left out entirely rather than shown as a column of zeroes.",
      "A rate you have not given the workspace the data to compute reads as \"—\", never as 0%. \"Nothing had a due date\" and \"nothing was delivered on time\" are opposite sentences, and the update will not print the second when it means the first."
    ],
    screenshot: "practice-update.png",
    keywords: [
      "practice update", "weekly", "digest", "leadership", "report", "email",
      "metrics", "closure rate", "utilisation", "on time", "cycle time", "pass rate", "poc"
    ]
  },
  {
    id: "ai-teammates",
    category: "AI",
    title: "AI teammates and workflows",
    roles: ADMIN,
    where: "Sidebar → Agents, and Workflows",
    when: "Named assistants that compose capabilities the workspace already runs — scoped, budgeted, and off by default.",
    steps: [
      "Create a teammate, name it, and scope it to specific capabilities and projects.",
      "Super admins can open Workflows → New flow, enter a Requested outcome and choose Draft with AI. This uses the existing Ask AI setting and budget. Review the proposed sequence, then choose Use draft to load it into an empty editor. Nothing is saved or activated by generation.",
      "AI drafts start with a manual trigger and human approval. They can fill supported priority, source and sender-domain conditions. Choose the approver and complete remaining settings, then save. Switching on always opens a read-only replay first; review its samples and choose I reviewed the replay — switch on to activate. If replay fails, retry it; activation stays unavailable until replay loads. Drafting rejects unsupported steps and never selects people or projects on your behalf.",
      "Everything it proposes lands on the AI suggestions page as reviewable rows — accept or reject each individually; there is deliberately no apply-everything.",
      "Runs are priced on the same ledger as human work, against the same AI budget.",
      "Workspace settings → AI → Agent runs lists every run, grouped by the day it ran. Filter by status (Failed, Held for review, Stopped at a limit…) and by period to find one, then open it for its full step trace.",
      "In the Workflow Studio, \"What they have done\" filters the same way — pick a flow, a status, or both — and a run stopped by a condition is the flow working, not a failure."
    ],
    screenshot: "agents.png",
    keywords: ["agents", "teammates", "workflows", "automation", "propose", "suggestions"]
  },
  {
    id: "agents-office",
    category: "AI",
    title: "The Agents Office: watching your AI teammates work",
    where: "Sidebar → Agents, the 3D office at the top of the page",
    when: "To see at a glance which teammates are working, handing work on, meeting over the same item, or need a look — and to replay the last 24 hours.",
    steps: [
      "Open Agents. Each teammate is a person in the office; the ring under their feet and their name tag use the legend's colours: Working, On duty, Needs a look, Off.",
      "Drag to look around, use + and − to zoom, and the circular arrow to reset the view. Full screen hides the rest of the page; the eye icon hides the office entirely and the page remembers that.",
      "Click a person (or a line in the Activity panel) to follow them. A card shows what they are doing; Details opens their roster card. Super admins also get Power off / Power on there.",
      "What is real: who is working, failed and queued runs, hand-offs (a line between two people when one run's item is picked up by another teammate's run), and meetings (two runs overlapping on the same item). Hand-offs appear in the Activity panel as Run lines.",
      "What is illustrative: the task card's caption and progress bar carry a SIMULATED chip, and coffee breaks, chats and stand-ups are office life, labelled Idle in the Activity panel.",
      "Use the timeline at the bottom right to replay the last 24 hours: press play (choose a speed such as 5 min/s) or drag to a time. The Activity panel then reads Replay with the time shown; Live returns to now.",
      "On a device without hardware 3D graphics the office shows a flat panel of the same teammates instead; with reduced motion requested the camera snaps rather than glides. The roster below always holds the same information."
    ],
    screenshot: "agents-office.png",
    keywords: ["agents office", "office", "3d", "agents", "hand-off", "handoff", "meeting", "replay", "timeline", "activity", "queue"]
  },
  {
    id: "ai-settings",
    category: "AI",
    title: "AI settings: keys, budgets and quality",
    roles: SA,
    where: "Workspace settings → AI",
    when: "Every AI capability is off until you switch it on here, and every call runs on YOUR provider key under YOUR budget.",
    steps: [
      "The board at the top answers the tab's questions before you open anything: is AI on, which provider is first, is a local model running, what this period cost against the budget, how many capabilities are on, how many prompts are customised, how many datasets exist. Each tile opens its section.",
      "Add providers under Providers — Anthropic, or any OpenAI-compatible endpoint (OpenAI, Groq, Mistral, Ollama…), each with its own key and model.",
      "Order them: every call tries the top enabled provider and falls through on failure. Test fires a real tiny request.",
      "Set the monthly budget ceiling — enforced live, per call.",
      "HR data uses, at the end of Providers, can keep HR data with one provider. With one chosen, HR features never send HR data to another: if that provider does not answer, they stop and say so. One exception: what somebody types into Ask AI goes to the usual provider until HR data has been looked up in that conversation. From then on, and until they clear their Ask AI history, everything they ask goes to the chosen one. Same as the rest is the default.",
      "Flip each capability's own switch; nothing calls out until you do.",
      "The quality loop lives here too: captured interactions, golden datasets, prompt versions and eval runs."
    ],
    screenshot: "settings-ai.png",
    keywords: ["ai settings", "byok", "provider", "key", "budget", "ollama", "anthropic", "openai", "quality", "evals", "prompt", "hr data", "hr data uses"]
  },
  {
    id: "ai-native-model",
    category: "AI",
    title: "Run an AI model on your own server",
    roles: SA,
    where: "Workspace settings → AI → Run a model on this server",
    when: "No per-call cost, nothing sent to a vendor, and it works with no internet at all — paid for in memory and speed.",
    steps: [
      "Read \"Your system\" first. It shows the CPU, the RAM this process may actually use, free disk, and how it worked out whether it is on bare metal, in Docker or in Kubernetes. If it warns that the memory figures are the HOST's, set a memory limit on the container before trusting anything below it.",
      "Pick a model from the grid. Each card shows whether it fits — with the arithmetic on its face: weights, plus the KV cache at the chosen context, plus llama.cpp's own working set, against what is left after 1.5 GB is reserved for the database and the API — and its speed figure, estimated or measured. What it is good and weak at, and how the figure was reached, are one click away under the card. Models that will not fit are shown anyway, with the reason.",
      "Move the context steps and the KV precision and watch every model's memory line change. An 8-bit KV cache roughly halves what the context costs, and is the first thing to try when the model you want is one step away from fitting.",
      "Download it (the transfer runs on the server; verification is its own step), then Run it, then Measure it — the benchmark replaces the speed ESTIMATE with a real tokens/sec, a time-to-first-token, and the output-token ceiling this machine can meet inside the 90-second call limit.",
      "Press \"Make it the primary provider\". That adds a llama.cpp row at the TOP of the provider list, carrying the running context and the measured ceiling. Reorder, disable or delete it from the provider list like any other."
    ],
    keywords: ["local model", "llama.cpp", "gguf", "offline ai", "self hosted", "on premise", "cpu", "quantisation", "kv cache", "context window", "benchmark", "download model"]
  },

  /* ── Workspace settings ──────────────────────────────────────────────────────────────────── */
  {
    id: "settings-map",
    category: "Workspace settings",
    title: "Workspace settings: what lives where",
    roles: ["HR_ADMIN", "SUPER_ADMIN"],
    where: "Sidebar → Workspace settings",
    when: "The map, so you open the right tab first time.",
    steps: [
      "The long tabs (AI, Chat integrations, MCP server, Security & DevOps, Face verification, Change management, Ticketing, Single sign-on) open with a BOARD: one tile per area with its state and its one figure. Click a tile to open that section; the rest stay folded, and the tab remembers which you left open.",
      "Branding — name, logo, colours. Reminders & schedule — nudge times and working days.",
      "Email channels / Mail server / Email intake — what sends, how it sends (SMTP), what arrives (IMAP → tickets).",
      "Ticketing / Planning / Change management — types, workflows, rules, matrices.",
      "AI / Chat integrations / Security & DevOps / Face verification — capabilities, chat platforms, git + CI + malware scanning, identity checks.",
      "Single sign-on (with SCIM) / Billing / Public API / MCP server — identity, plan, machine access.",
      "Buddy Chat — usage and health, then the chat rules.",
      "Attendance & Leave / People (HR) — the two tabs an HR Admin can also open and change. An HR Admin sees no other tab.",
      "Maintenance / Storage & logs / BCC & forms — operations."
    ],
    keywords: ["settings", "workspace", "tabs", "where", "configure", "admin"]
  },
  {
    id: "sso-setup",
    category: "Workspace settings",
    title: "Single sign-on and SCIM",
    roles: SA,
    where: "Workspace settings → Single sign-on",
    when: "Connecting Google, Microsoft/Entra, any SAML IdP or LDAP — and letting the IdP create and close accounts (SCIM).",
    steps: [
      "The connection board shows all five at a glance: Live, Ready (saved but off), Half configured, or Not set up — the same board and folding sections every long settings tab now uses.",
      "Open a provider's card and enter YOUR OWN app registration — there is no shared client. The card shows the exact redirect URL, SAML ACS URL and entity ID to register, each with a copy button; the SAML metadata URL ends in /api/auth/sso/saml/metadata.",
      "Microsoft: enter your Directory (tenant) ID — new setups require it. An older setup without one accepts any Microsoft organization and personal accounts; its card lists the directories people actually sign in from and offers Restrict to my directory, showing exactly who that would shut out before you confirm.",
      "Accounts created on first sign-in: anyone your provider accepts gets an Employee account unless you switch that off or list the email domains allowed to (Use your company domains fills them in). For Google, an allowed domain other than gmail.com must also be the person's Google Workspace domain. Each new account is in the audit log and super admins get a bell notification.",
      "SAML: a signed response or a signed assertion both work (Entra and Google sign only the assertion by default). To roll a certificate over, paste both certificates into the field.",
      "Use Test connection, then prove it: “Require SSO only” stays locked until a real person has signed in that way — the only check that cannot lock everyone out. While it is on, the last provider anyone signed in through can't be switched off.",
      "SCIM lives on the same tab: generate the bearer token (shown once), give it and the base URL to your IdP. Your IdP can't deprovision the workspace's last active super admin — assign another super admin first."
    ],
    notes:
      "A Microsoft connection test can check the configuration but not the client secret, so it says “configuration looks valid” — a real sign-in proves the rest. If a sign-in fails, the person sees the reason on the sign-in page. LDAP refuses a search filter that matches two people for one address; narrow the filter.",
    keywords: ["sso", "saml", "oidc", "google", "microsoft", "entra", "ldap", "scim", "provisioning", "require sso", "tenant id", "directory id", "jit", "allowed domains", "certificate", "redirect uri", "acs"]
  },
  {
    id: "email-setup",
    category: "Workspace settings",
    title: "Email: sending, templates and intake",
    roles: SA,
    where: "Workspace settings → Mail server / Email channels / Email intake",
    when: "Outbound mail, every editable email template, and the mailbox that turns bug reports into tickets.",
    steps: [
      "Mail server: your SMTP credentials override the install defaults; the connection test sends a real message.",
      "Email channels & templates: per-template enable, preview, test-send, revert and delivery analytics.",
      "Email intake: an IMAP mailbox polled for inbound mail — each message becomes a routed ticket; routing rules decide the project.",
      "A reply to our confirmation (or with the ticket key, like [WEB-12], in its subject) is added to that ticket instead of opening a new one; a reply to a resolved ticket reopens it, and one to a closed ticket opens a linked follow-up. Auto-replies, bounces and bulk mail are skipped so they can't loop — the Mailbox connection card shows how many — while mail arriving through a Google Group or other mailing list is handled normally."
    ],
    keywords: ["email", "smtp", "imap", "templates", "intake", "mail", "delivery", "bounce"]
  },
  {
    id: "security-devops",
    category: "Workspace settings",
    title: "Security & DevOps: GitHub, CI and malware scanning",
    roles: SA,
    where: "Workspace settings → Security & DevOps",
    when: "Connecting code, ingesting scanner findings, and gating uploads.",
    steps: [
      "Git provider: bring your own GitHub OAuth App; tickets then get repo/branch/PR pickers.",
      "CI webhooks: GitHub Actions, GitLab, Jenkins and friends push test runs and security findings. A finding is routed by the file it names — see Route findings by file path below — so it lands on the module that owns the code rather than on whoever happens to be first in the list.",
      "Malware scanning (on the Ticketing tab): the switch scans EVERY upload before it is stored. It fails closed — with it on and the scanner down, uploads are refused — and a file nobody can look inside (one with a password, or an archive too large to check in full) is refused too. Test the scanner sends it harmless samples and says what to change; TimeSphere runs the same test before it switches scanning on."
    ],
    // The TAB, not the insights page. This article named `security.png` for a while, which is the
    // "Security & DevOps insights" screen — where findings are READ, not where any of the switches
    // above live — so a reader following the steps was looking at a picture of somewhere they were
    // not. `settings-security-devops.png` is a real capture of this tab, taken by
    // tests/e2e/screenshots.spec.ts alongside every other product shot so it is anonymised and
    // refreshed rather than going stale as a hand-cropped one-off.
    screenshot: "settings-security-devops.png",
    keywords: ["security", "devops", "github", "oauth", "ci", "webhook", "virus", "malware", "scan", "clamav", "findings"]
  },
  {
    id: "sonarqube-eslint",
    category: "Workspace settings",
    title: "Connecting SonarQube and ESLint",
    roles: SA,
    where: "Workspace settings → Security & DevOps → Security & CI ingestion",
    when: "You already run SonarQube or ESLint and want their results tracked, deduplicated, routed and verified like every other finding.",
    steps: [
      "Press Generate token (or Rotate token) on the Security & CI ingestion card and copy it. Every URL below is authenticated with `Authorization: Bearer <token>` — nothing else.",
      "Copy “SonarQube quality-gate webhook” and paste it into SonarQube under Administration → Configuration → Webhooks, adding the same Authorization header there. Sonar's payload is stored exactly as it sends it — there is nothing to translate.",
      "Copy “SonarQube issues webhook” and have your pipeline POST the response from Sonar's /api/issues/search to it, unmodified. A VULNERABILITY becomes a SAST finding; a BUG or CODE_SMELL becomes a code-quality one.",
      "Copy “ESLint findings webhook” and POST `eslint --format json` output to it. Send `rootPath` (your CI workspace directory) alongside it, or two runners will report the same file with different absolute paths and nothing will deduplicate.",
      "Optional: Workspace settings → Ticketing → “Block resolve on failing quality gate”, so a ticket cannot be resolved while the latest gate on its linked branch is failing."
    ],
    notes:
      "Quality and lint results are excluded from every security figure — the risk score, the by-severity chart and the weekly security digest — and that separation is enforced in code, so connecting a linter cannot make your security posture look like it collapsed overnight. They still deduplicate, route to modules and get verified by the next scan exactly as a vulnerability does. ESLint findings are never filed above MEDIUM severity.",
    keywords: ["sonarqube", "sonar", "eslint", "lint", "quality gate", "code smell", "ci", "webhook", "findings", "ingestion", "token"]
  },
  {
    id: "finding-routing",
    category: "Workspace settings",
    title: "Routing findings to the right project, module and submodule",
    roles: SA,
    where: "Workspace settings → Security & DevOps → Route findings by repository / by file path",
    when: "Auto-created security tickets are landing in the wrong project, or on the wrong person.",
    steps: [
      "“Route findings by repository”: add a repository pattern and the project its findings belong in. Rules are evaluated in order, lowest first, and the first match wins; anything unmatched falls back to the project set on the ingestion card.",
      "“Route findings by file path”: add a path pattern with the module — and optionally the submodule — that owns it. Same ordering, same first-match-wins rule. `*` stays inside one path segment, `**` crosses them, and a trailing `/` means that directory and everything under it.",
      "Set a default assignee for that module under Workspace settings → Email intake → “Module auto-assignment” — the same rule email intake already uses is what a matched finding's ticket is assigned through.",
      "Use “Test a path” below the rules: type a repository (e.g. `acme/web-app`) and a file path (e.g. `apps/api/src/services/billing-rate.service.ts`), press Test, and it runs the same resolver the ingestion does — showing the project, module and submodule it would pick and which rule decided it. It changes nothing.",
      "Use the Active switch on a row to take a rule out of the running without deleting it."
    ],
    notes:
      "Configure this after upgrading to 5.0.0. Before it, auto-created security tickets were assigned through whichever module on the fallback project happened to have an assignee rule — arbitrary, and now removed. Without path rules those tickets fall through to CODEOWNERS (where you have enabled it) or arrive unassigned. The repository rules also decide where a ticket auto-created from a failed CI run opens, matched against the repository named in that run's pull-request URL; such a ticket carries no module (a failed run names no file) and is never auto-assigned.",
    keywords: ["routing", "route", "findings", "repository", "module", "submodule", "path", "glob", "pattern", "assignee", "project", "test a path"]
  },
  {
    id: "verified-remediation",
    category: "Workspace settings",
    title: "Verified remediation: making a scan confirm a fix",
    roles: SA,
    where: "Workspace settings → Security & DevOps → Verified remediation",
    when: "You want “resolved” on a security ticket to mean a scanner agreed, not that somebody said so.",
    steps: [
      "Turn on “Require a scan to confirm a fix”. Findings on a ticket that is resolved or closed then become a claim awaiting proof, and keep counting as unresolved until a scan settles them.",
      "Set the “Grace window” — 7, 14, 30 or 60 days — for how long a claim waits for a qualifying scan before it is marked unverified. Fourteen days is the default.",
      "Decide separately whether to turn on “Reopen tickets on CI regression”. Verification on with auto-reopen off is a supported setup: you are told what happened and your tickets are left where they are.",
      "Check that the tool you rely on actually runs on that repository and branch — proof only counts from the same tool, the same repository and branch, and the same kind of finding.",
      "Watch the “Awaiting proof” tile on Security insights: findings sitting there are claimed fixes nobody has confirmed."
    ],
    notes:
      "A missing scan is never treated as a failure. If nothing qualifying runs inside the window the finding is marked unverified and the assignee is nudged in their bell — no ticket is reopened, because absence of proof is not proof that the fix failed.",
    keywords: ["verified", "verification", "remediation", "reopen", "regression", "proof", "grace window", "scan", "security", "fix", "auto-reopen"]
  },
  {
    id: "billing-plans",
    category: "Workspace settings",
    title: "Billing, plans and seat limits",
    roles: SA,
    where: "Workspace settings → Billing",
    when: "Your tier, seats and upgrades. Limits are enforced live on every request, not at renewal.",
    steps: [
      "The card shows your plan and seat usage; Starter is free to ten users.",
      "Upgrade to Team ($8/seat/month) or Enterprise through the buttons — payment is handled by Stripe Checkout the first time.",
      "Already subscribed? The buttons read “Switch to …” instead, and the change is applied to your existing subscription with proration rather than starting a second one.",
      "AI usage is never billed by us: you pay your model provider directly, under the budget you set on the AI tab."
    ],
    notes:
      "A tier change emails your workspace's super admins a receipt. A seat count changing on its own does not — that is not a plan change. If a trial ends or a renewal payment fails, the workspace pauses: everyone sees who can renew it, and a super admin can choose a plan, update the card or export timesheets straight from that page. Paying restores it — even after a suspension for non-payment.",
    keywords: ["billing", "plan", "tier", "seats", "upgrade", "stripe", "payment", "enterprise", "starter", "team", "lapsed", "paused", "grace", "suspended", "renew"]
  },
  {
    id: "billing-portal-invoices",
    category: "Workspace settings",
    title: "Changing your card, cancelling, and finding an invoice",
    roles: SA,
    where: "Workspace settings → Billing",
    when: "A card expired, finance wants a copy of last month's invoice, or you are cancelling.",
    steps: [
      "Press “Manage billing” at the top of the Plan & billing card. It hands you to Stripe's own customer portal, signed in as your workspace.",
      "In the portal: update the payment method, change the billing address and tax details, download past invoices, or cancel the subscription.",
      "Stripe's return link brings you back to Workspace settings when you are done.",
      "For a quick look without leaving the app, scroll to “Recent invoices” on the same card: the last twelve, each with a “View” link that opens Stripe's hosted invoice page in a new tab.",
      "The button only appears once your workspace has a Stripe customer — a Starter workspace that has never subscribed has nothing to manage. It stays available after a subscription ends, so you can still reach your invoice history."
    ],
    notes:
      "Invoices are rendered and stored by Stripe, not by us, so what your finance team downloads is the document of record. If you land back here from a checkout, the page shows a confirmation and refreshes twice — the second refresh covers the few seconds Stripe's webhook can lag behind the redirect.",
    keywords: ["invoice", "invoices", "receipt", "card", "payment method", "cancel", "cancellation", "portal", "stripe", "billing", "refund", "vat", "tax"]
  },

  /* ── Platform & operations ───────────────────────────────────────────────────────────────── */
  {
    id: "install-sop",
    category: "Platform & operations",
    title: "SOP: installing and updating TimeSphere",
    roles: SA,
    where: "The repository — README and the install/update scripts",
    when: "Standing up a new instance, or upgrading a running one.",
    steps: [
      "Prereqs: Node 24, MySQL 8+. One command: the installer script sets up dependencies, database, migrations and seed.",
      "Or containers: Docker Compose (overlays for an external DB and HTTPS) or the Helm chart with autoscaling for Kubernetes.",
      "Configure apps/api/.env — database URL, JWT secrets, SMTP defaults; optional STORAGE_ROOT moves uploads.",
      "Update: run the update script — it migrates the database, rebuilds, and verifies the server reports the new version before finishing.",
      "Every release ships its notes in the bundle: What's new works air-gapped, and the upgrade announcement lands in every bell."
    ],
    notes: "The same codebase runs single-org on-premise and multi-org SaaS — the tenant count is configuration, not a fork.",
    keywords: ["install", "installation", "setup", "sop", "update", "upgrade", "docker", "helm", "kubernetes", "env", "database", "migration", "deploy"]
  },
  {
    id: "platform-admin",
    category: "Platform & operations",
    title: "The platform admin console",
    roles: SA,
    where: "/platform-admin — its own sign-in, separate from the workspace",
    when: "Running the SaaS side: organizations, plan tiers, domains and cross-org analytics.",
    steps: [
      "Organizations: create, suspend and archive tenants — each gets a physically separate database.",
      "Plan tiers: choose the modules and parts of each plan, and edit seats, AI budget ceilings, allowed SSO providers and chat platforms.",
      "Domains: add a customer's custom domain and verify it by DNS TXT record.",
      "Analytics: aggregate numbers only — outbound mail health, adoption, never row-level tenant content."
    ],
    keywords: ["platform admin", "console", "organizations", "tenants", "plan tiers", "domains", "multi-tenant", "saas"]
  },
  {
    id: "platform-admin-modules",
    category: "Platform & operations",
    title: "Choose which modules a plan includes",
    roles: SA,
    where: "/platform-admin → Plan tiers → Modules by plan, and a workspace's page → Modules",
    when: "Leaving a module, or one part of it, out of a plan, or giving one workspace something different from its plan.",
    steps: [
      "Open Plan tiers. Under Modules by plan the plans are the columns and the modules are the rows. On a phone, pick one plan at a time. Open a module to see its parts.",
      "Press a cell to switch it. If something else needs it, or it needs something else, you are asked first. Nothing applies until you save.",
      "Press Review and save. It shows what stops, what comes back and how many workspaces on the plan are affected. Then save.",
      "To treat one workspace differently, open it from Organizations and find Modules. Each row follows the plan, or is on or off for this workspace. Giving more than the plan includes needs a tick, and every save asks for a reason.",
      "The change reaches the workspaces within a few seconds. In Workspace Settings → Roles & access they see Not in your plan, and the pages say so too."
    ],
    notes: "Nothing is deleted: switch a module on again and its data is back. Administration and the parts that are always on can't be left out. Changing a plan needs an owner, operations or billing account; changing one workspace needs an owner or operations account. The public price list leaves out what you take away from a plan.",
    keywords: ["modules", "sub-modules", "plan", "tier", "entitlements", "exception", "override", "not in your plan", "switch off", "feature"]
  },
  {
    id: "platform-admin-provision",
    category: "Platform & operations",
    title: "Bring a new customer workspace online",
    roles: SA,
    where: "/platform-admin → Organizations → New organization, then Provision",
    when: "A customer has signed a contract (self-serve trials provision themselves at /signup).",
    steps: [
      "New organization: name, slug and plan tier. This is only a registry row — nothing exists yet.",
      "Provision: enter the customer's first administrator — email, name and an initial password. This creates their physically separate database, migrates it and seeds that one super-admin account.",
      "The confirmation shows their sign-in address (https://<slug>.<your root domain>) and whether the welcome email carrying it was sent.",
      "Hand over the initial password out-of-band — it is never emailed. They are asked to replace it at first sign-in.",
      "Tell them to create a second super admin on day one (Admin → Users) — you cannot add one for them later."
    ],
    notes: "If the confirmation says the welcome email could not be sent, outbound mail is not configured yet — pass the link on yourself. Subdomains only resolve when ROOT_DOMAIN is set on the deployment; without it every address serves the default workspace.",
    keywords: ["provision", "new customer", "tenant", "workspace", "onboarding", "welcome email", "super admin", "sign-in url", "root domain"]
  },
  {
    id: "platform-admin-rescue",
    category: "Platform & operations",
    title: "Rescue a locked-out workspace administrator",
    roles: SA,
    where: "/platform-admin → Organizations → Rescue admin (on an active workspace)",
    when: "A customer's only administrator cannot sign in and Forgot password is no use — their outbound mail is broken, or the mailbox is what they lost.",
    steps: [
      "Confirm who is asking through a channel you trust — you are about to hand out access to their entire workspace.",
      "Rescue admin: enter the administrator's email. Only an existing super admin of that workspace can be reset from here; everyone else is reset by their own admins.",
      "Read the one-time password to them. It is shown once, stored only as a hash, and never emailed or logged.",
      "They sign in with it and are prompted to choose their own password. Every previous session of that account is already signed out.",
      "If the lockout is an SSO misconfiguration instead, use Restore password login — it turns password sign-in back on without touching anyone's password."
    ],
    notes: "The reset is written to the customer's own audit log, attributed to your platform-admin account, and every super admin of that workspace is emailed with your reason — they can see it happened. An account the customer deactivated can't be rescued; Restore password login is recorded in their audit log too.",
    keywords: ["locked out", "rescue", "reset password", "super admin", "forgot password", "sso lockout", "restore password login", "one-time password"]
  },
  {
    id: "platform-admin-own-password",
    category: "Platform & operations",
    title: "Change the platform admin password (and why the console nags you)",
    roles: SA,
    where: "/platform-admin → Change password (sidebar), or the amber banner across the top",
    when: "Immediately after a fresh install, and whenever an operator leaves.",
    steps: [
      "A new installation prints a generated password for the first sign-in, once. An account on a generated or temporary password must change it before any other console page opens. (Development installs use a known password, and an older install still on it keeps an amber banner.)",
      "Change password: enter the current one and a new one of at least 12 characters.",
      "In production, owners and operators must also set up a second factor (an authenticator app) before the console opens; turning it off later needs a current code.",
      "Every other console session is signed out at that moment; yours stays.",
      "The banner disappears as soon as the change is accepted."
    ],
    keywords: ["platform admin password", "seeded password", "bootstrap", "rotate", "change password", "banner", "hardening"]
  },
  {
    id: "platform-admin-retention",
    category: "Platform & operations",
    title: "The trial retention programme",
    roles: SA,
    where: "/platform-admin → Trial retention",
    when: "Running the commercial side of the SaaS: who is lapsing, what we say to them, and what happens to their data.",
    steps: [
      "The policy sets the sequence: a check-in on day 10 of the trial, 'your trial has ended' the day it ends, then reminders 30, 60, 80 and 90 days later. The last reminder is the final notice.",
      "After the retention window (90 days by default) the workspace and its database are deleted permanently — unless the customer converted to a paid plan, restored it themselves, or you put it on hold.",
      "Auto-delete after the window is a kill switch. Turn it off and the reminders still go while nothing is ever dropped automatically.",
      "Changing the policy needs a reason. A change that makes deletion sooner or more likely — a shorter window, a reminder or final notice moved closer to deletion, auto-delete switched on, or no snapshot directory — waits for a second owner's approval.",
      "The queue shows every workspace that ever started as a trial, its six-dot sequence (filled = sent, hollow = skipped as stale, pulsing = due on the next pass), the deletion date, and the reason a deletion is or is not going to happen.",
      "Dry run now shows what the daily 09:30 pass would do. A simulated date is always a dry run — it can never send or delete.",
      "Per workspace you can send any stage now, hold the deletion while a conversation is in progress, or delete under the policy immediately — which asks you to type the slug."
    ],
    notes: "A paying customer is never deleted by this programme, whatever the clock says: converting nulls the trial and the schedule stops. Every send, hold, restore and deletion is written to the control-plane audit trail under Settings.",
    keywords: ["retention", "trial", "lapsed", "churn", "delete", "90 days", "reminders", "we miss you", "hold", "dry run", "policy", "data deletion"]
  },
  {
    id: "platform-admin-emails",
    category: "Platform & operations",
    title: "Platform emails: edit, preview, test and track",
    roles: SA,
    where: "/platform-admin → Platform emails",
    when: "Changing what the platform says to customers, or working out why a message did not arrive.",
    steps: [
      "Templates: pick one, edit the subject and body, and watch the preview — it is rendered by the server with sample values, so it is exactly what a customer receives.",
      "Send test mails the template to any address with the sample values. It is filed as a test and never counted as a delivery.",
      "Revert puts a template back to the shipped version. A warning appears if your edited version stopped using a variable the shipped one uses.",
      "Analytics: sent against failed per day over 90 days, per-template totals, and the grouped reasons deliveries failed.",
      "Delivery log: every message, with the body as it went out, and a Resend button that sends that exact message again."
    ],
    notes: "These are the emails the DEPLOYMENT sends (retention, the signup code, the relay test), not the ones a workspace sends — those are in each workspace's own Settings → Email templates. Configure the relay under Platform → Settings → Mail server; without one, every platform email is recorded as skipped.",
    keywords: ["platform emails", "email templates", "preview", "test send", "resend", "delivery log", "email analytics", "smtp", "relay", "bounce"]
  },
  {
    id: "platform-admin-settings",
    category: "Platform & operations",
    title: "Platform settings: mail, admins, sessions and the audit trail",
    roles: SA,
    where: "/platform-admin → Settings",
    when: "Setting up the deployment, adding a colleague to the console, or answering \"who did that?\".",
    steps: [
      "Mail server: the SMTP account the platform sends from. Falls back to the SMTP_* variables in apps/api/.env when left empty. Send test proves the relay, the From address and the reply-to.",
      "Platform admins: add a colleague (they get a generated one-time password, shown once) or deactivate one. The last active admin cannot be deactivated, and you cannot deactivate yourself.",
      "My sessions: everywhere your own account is signed in, with an End session for each.",
      "Audit trail: every action taken on a tenant from outside it — provisioning, rescues, retention decisions, settings changes — plus what customers did through the retention emails."
    ],
    keywords: ["platform settings", "smtp", "mail server", "platform admins", "sessions", "audit trail", "control plane", "who did that"]
  },
  {
    id: "workspace-storage-limit",
    category: "Workspace settings",
    title: "File storage: how much your workspace uses, and what happens when it is full",
    roles: SA,
    where: "Workspace Settings → Storage & logs → Workspace storage",
    when: "Checking how close the workspace is to its plan's file storage, or working out why an upload was refused.",
    steps: [
      "Open Workspace Settings → Storage & logs. The Workspace storage card shows what is used against your plan's limit (Starter 1 GB, Team 25 GB, Enterprise 250 GB, unless your provider set another), split into attachments, HR documents, profile pictures, the logo and chat files.",
      "Everything counts together: ticket, timesheet and email attachments, HR documents and policies, profile pictures, the logo and files in Buddy Chat. Face verification images do not count. HR documents also keep their own, smaller HR document limit inside the total.",
      "Super admins get an in-app notification and an email when the workspace passes 80% and again at 95%, once per crossing.",
      "At 100% new uploads are refused with “This workspace has used all of its file storage”. Reading, downloading and deleting files keep working, and so do face punches and replacing the logo.",
      "A ticket that arrives by email is always created. An attachment that does not fit is left off it and the rest of the message is kept.",
      "Only files the workspace can still reach count. Deleting an attachment, a ticket or a timesheet entry gives its space back within a minute. Anything else leaves the total at the next count, which runs every six hours; press Recount now to count straight away."
    ],
    notes: "The figure is kept up to date as files are uploaded, so the page never has to scan the disk. Need more room? Delete files you no longer need, or ask your provider about a larger plan or a storage override.",
    screenshot: "settings-storage.png",
    keywords: ["storage", "storage limit", "disk space", "quota", "full", "upload refused", "storage_limit_reached", "attachments", "file size", "80%", "95%", "recount", "gb"]
  },
  {
    id: "buddy-investigations",
    category: "Workspace settings",
    needs: "buddy",
    title: "Investigations in Buddy Chat",
    roles: SA,
    where: "Workspace settings → Buddy Chat → Privacy and records, and Buddy Chat safety → Investigations",
    when: "For a serious complaint or a legal request, when named chats have to be read.",
    steps: [
      "Check that you have separate people. Two people are separate when neither made the other's account, made it active again, set its password or email address, or gave it its role or account type, and nobody else did that for both. It also counts through somebody in between.",
      "You need two separate super admins, and approvers who are separate from each other and from whoever asks. Whoever proposes an approver must be separate from the super admin who confirms, and from that approver.",
      "Sign in with your password for proposing, confirming, asking, approving, refusing and reading. Single sign-on doesn't count here.",
      "In Privacy and records, one super admin adds people under Investigation approvers and saves. They are only proposed. Choose at least four.",
      "Another super admin reads who proposed whom, who made their accounts and what was changed about signing in, then presses Confirm or Refuse.",
      "Switch Investigations on. An approver can decide three days after the confirmation, and only about requests made after that.",
      "To ask, open Buddy Chat safety → Investigations, press New request and name the chats, the dates and the reason.",
      "Two different approvers approve. Then the person who asked, and nobody else, can open the chats. Every page and file is logged.",
      "Afterwards, write the closing note."
    ],
    notes: "Private chats can't be part of a request: the server doesn't have their text. Taking an approver off works at once. A person who takes part in a chat can't decide about it. Access lasts 14 days at most. A workspace where one person made or promoted every other super admin after the update that brought investigations can't use them, and super admins whose accounts came from a directory or single sign-on after it don't help.",
    keywords: ["investigation", "investigations", "approver", "confirm approvers", "can't decide", "separate", "buddy chat", "read chats", "complaint", "legal request"]
  },
  {
    id: "buddy-investigations-cant-decide",
    category: "Workspace settings",
    needs: "buddy",
    title: "Investigations: when somebody can't decide",
    roles: SA,
    where: "Workspace settings → Buddy Chat → Privacy and records",
    when: "A screen says that somebody can't decide, or can't ask or confirm, because of their account.",
    steps: [
      "Read the sentence on the screen. It says what is wrong with the account.",
      "Password: another super admin resets it, or the person sets a new one with an emailed link. The link helps only if nobody involved changed the mail settings or their address.",
      "Email address: another super admin changes it.",
      "Role, account type, or an account made active again: another super admin takes it back and does it again.",
      "An account made by the wrong person can't be changed: another super admin proposes that approver, or you choose somebody else.",
      "Not certain who chose an approver: take them off the list and propose them again.",
      "Then wait three days. It works for requests made after that."
    ],
    notes: "After any change to how people sign in, whoever it affects waits three days. What was done before the update that brought investigations isn't counted, except a password that somebody else set.",
    keywords: ["investigation", "approver", "can't decide", "separate", "buddy chat", "reset password"]
  },
  {
    id: "platform-admin-storage-limits",
    category: "Platform & operations",
    title: "Workspace file storage limits",
    roles: SA,
    where: "/platform-admin → Organizations (Storage column), Plan tiers, and a workspace's Feature overrides",
    when: "Seeing which workspaces are close to their file storage, or giving one more room.",
    steps: [
      "The Organizations table has a Storage column: each workspace's counted use against its effective limit, amber from 80% and red when full. The CSV export carries both figures in bytes.",
      "The limit per plan is “File storage, all uploads (MB)” under Plan tiers → Entitlements by tier. Change it there for every workspace on that tier.",
      "To give one workspace a different limit, open it from Organizations and set storageLimitMb under Feature overrides. Trials use the limit of the tier they are trialling.",
      "A workspace that has never been counted shows “Not counted” until its first upload or the six-hourly count."
    ],
    notes: "There is no overage billing: a full workspace simply cannot upload until files are deleted or its limit is raised.",
    keywords: ["storage", "storage limit", "quota", "override", "plan limits", "organizations", "disk", "usage", "gb"]
  },
  {
    id: "platform-admin-backups",
    category: "Platform & operations",
    title: "Backups: what is kept, and how to restore one",
    roles: SA,
    where: "/platform-admin → Backups",
    when: "A workspace was deleted under the retention policy and the customer wants it back, or you need to hand somebody their data.",
    steps: [
      "A snapshot is taken automatically, immediately before the retention programme drops a workspace — only if a Snapshot directory is set under Trial retention → The policy.",
      "The page lists every snapshot with its size, its workspace and whether it can be restored. It also probes the host for mysqldump and mysql: if either is missing, that is why a directory is empty or a Restore is disabled.",
      "Download hands you the .sql file. Restore recreates the database, imports the dump, and reopens the workspace in its grace state with the deletion held — it never signs anyone in or takes a payment.",
      "A restore is refused if the workspace still has a database, and a snapshot only ever restores into the workspace it was taken from. Restores and deletions wait for a second owner and show as “Queued for approval” until then.",
      "The snapshot directory must sit inside the deployment's SNAPSHOT_ROOT, and only snapshot files are listed or downloadable.",
      "Delete removes a snapshot from disk. If its workspace is already gone, that is the last copy — there is no undo."
    ],
    notes: "These are retention snapshots, not platform backups: they only ever cover customers who lapsed and were deleted. Backing up live workspaces is your database's job — see docs/NEW_ORGANIZATION_SETUP.md § 7. After a restore, run npm run db:migrate:tenants if the platform has moved on since the dump was taken. Old keys and waiting messages of Private chat are deleted before the workspace reopens. If that fails, the approval says so, the workspace stays closed, and its reason under Organizations tells you what to run.",
    keywords: ["backup", "backups", "snapshot", "mysqldump", "restore", "recover", "deleted workspace", "download", "sql dump", "data recovery"]
  },
  {
    id: "platform-admin-scheduled-backups",
    category: "Platform & operations",
    title: "Scheduled backups: cadence, destinations and retention",
    roles: SA,
    where: "/platform-admin \u2192 Backups \u2192 Scheduled backups",
    when: "Setting up automatic backups for a customer, or working out why one did not run.",
    steps: [
      "What each plan allows is a CEILING, not a setting: Starter has no automatic backups, Team weekly with one destination, Enterprise daily with several plus test restores. A workspace picks its own cadence and the scheduler clamps it to the tier on every tick, so a downgrade takes effect without anyone editing a policy.",
      "Destinations: add an S3-compatible bucket (Amazon, R2, Backblaze, Wasabi, Spaces, MinIO), Azure Blob container, Google Drive folder, OneDrive/SharePoint folder, SFTP server or a local directory. Credentials are encrypted at rest and never sent back to the screen \u2014 leaving a field blank on an edit keeps what is stored.",
      "Press Test on a destination before relying on it. The result is recorded, never enforced: a bucket unreachable from your laptop can be perfectly reachable from the API host.",
      "Configure gives one workspace its schedule, its destination, its retention rules and who is alerted. Retention is Keep-newest-N, Keep-by-age, or Grandfather-Father-Son \u2014 GFS keeps ONE object per slot and tags it, rather than storing four copies.",
      "Dry run the pass shows what the 09:05 hourly scheduler would do right now, including any policy that has drifted above its tier.",
      "Back up now runs one immediately. Test restore (Enterprise) downloads a backup, checks its SHA-256 against what was written, imports it into a scratch database, counts the tables and drops it.",
      "Each backup also writes the workspace's files beside the dump, as <dump>.files.tar.gz: attachments, HR documents (still encrypted; the HR keys are never in it), profile pictures and the logo. Face images are never included. If the archive fails or is larger than BACKUP_FILES_MAX_MB, the run still succeeds with the database, its badge in Recent runs says “files failed” or “files too large”, and the failure alert reports it as PARTIAL. Test restore also unpacks the archive into a scratch folder and checks every file against its manifest.",
      "The Disk space card on the Backups page shows free space for the temp folder and each storage folder, one meter per disk: amber under 15% free and red under 5%. Building a files archive needs about its own size free in the temp folder."
    ],
    notes: "Nothing is ever deleted before a newer backup has succeeded, and the newest backup is never pruned however old it is. Set BACKUP_INCLUDE_FILES=false to write the database dump only, as before 8.1.0; restoring files by hand is in docs/DEPLOYMENT.md § Restoring a managed backup by hand. Alerts go through the PLATFORM relay rather than the workspace's own mail \u2014 the workspace's SMTP may be the thing that is broken. mysqldump and mysql must exist on the API host; the Backups page probes for them and says so.",
    keywords: ["scheduled backups", "s3", "azure", "google drive", "onedrive", "sftp", "retention", "gfs", "grandfather father son", "cadence", "daily", "weekly", "alerts", "slack", "test restore", "pitr", "destination", "files archive", "tar.gz", "hr documents", "attachments", "disk space", "free space", "too_large"]
  },
  {
    id: "platform-admin-maintenance",
    category: "Platform & operations",
    title: "Put every workspace into maintenance at once",
    roles: SA,
    where: "/platform-admin → Maintenance",
    when: "A database migration, a host move, or anything that takes the whole deployment down for a while.",
    steps: [
      "Arm a window: pick when it starts and ends, write what people will read, and choose the workspaces. Leaving every box clear reaches every workspace that can be signed into.",
      "This is not a separate lockout: it writes each workspace’s OWN maintenance setting, so customers get exactly what their own administrator’s window produces — everyone below super admin signed out, the maintenance page, and open tabs redirected within about fifteen seconds by the app’s heartbeat.",
      "Notify people in-app writes the notification everyone currently online already receives. Email each workspace’s super admins sends the notice from the PLATFORM relay, because a workspace going offline may take its own mail with it.",
      "Every workspace lists the live state read from each tenant database — in maintenance, scheduled, open, or unreachable with the reason.",
      "Lift on N clears the window everywhere it is armed, in one action. A single workspace can also be armed or lifted from its own row.",
      "Broadcast history records who armed what, over how many workspaces, and which ones did not take it. Open a row for the per-workspace outcome.",
      "While a platform window holds, the workspace's OWN maintenance controls are read-only: their administrators can see the schedule and who set it, but cannot move or cancel it. The server refuses the write as well as the screen, and it releases itself the moment you clear it."
    ],
    notes: "A workspace whose database is unreachable never stops the rest of the fleet — it is reported by name with its error instead of being counted as a success. Super admins are not locked out of their own workspace during a window, so a customer can still work while their people cannot. The read-only lock exists because a deployment-wide window any one tenant could switch off is not a window: the tenant that clears it takes a live database into the migration the window was protecting.",
    keywords: ["maintenance", "maintenance window", "downtime", "lockout", "outage", "broadcast", "fleet", "redirect", "heartbeat", "notify", "planned maintenance", "all organizations"]
  },
  {
    id: "platform-admin-monitoring",
    category: "Platform & operations",
    title: "Monitor one customer’s instance",
    roles: SA,
    where: "/platform-admin → Monitoring",
    when: "A customer reports it is slow, or you want to know which workspace is growing fastest.",
    steps: [
      "The fleet table reads every workspace database through its own connection string: size, tables, estimated rows, how long the probe took, and any alerts its numbers imply. Filter by Alerting, Maintenance or Unreachable.",
      "Inspect opens one workspace. Overview lists what needs attention — alerts are derived from the numbers on the page, and each one states the threshold it crossed.",
      "Database: schema size split into data and indexes, the largest tables, and the MySQL server’s own counters. Anything labelled server-wide belongs to the box, which other workspaces may share — do not read it as this customer’s fault.",
      "Server health, Service status, Past incidents and API performance are the SAME figures the customer sees in their own Maintenance tab, so a support call has one set of numbers rather than two.",
      "The window control (7 / 30 / 90 days) applies to the status page, its incidents and the API charts together.",
      "Schema: every table with its size, rows, fragmentation and index count, the widest composite indexes, and the statements running right now — as shapes, with every literal stripped before it left the API. Two operations live here: Refresh statistics (ANALYZE) is online and safe at any time; Reclaim space (OPTIMIZE) rebuilds a table and is refused unless that workspace is inside an ACTIVE maintenance window, because a rebuild blocks writes to it while it runs.",
      "Growth: hourly samples kept for a bit over a year — data and index size, rows, and how long the probe took — with a rate, a percentage change and a projection. Sample now takes a reading immediately, which is what to press on a fresh install where an empty chart looks exactly like a broken one."
    ],
    notes: "Row counts are InnoDB estimates, not exact counts — an exact count needs a full table scan, which is not worth doing to draw a chart. The fleet is read one workspace at a time on purpose: opening forty database connections at once is a self-inflicted outage on the server the whole platform runs on.",
    keywords: ["monitoring", "grafana", "database performance", "slow", "metrics", "alerts", "server health", "status page", "incidents", "api performance", "p95", "error rate", "buffer pool", "connections", "tenant health", "fragmentation", "optimize", "analyze", "growth", "capacity"]
  },
  {
    id: "platform-admin-advisor",
    category: "Platform & operations",
    title: "The AI advisor, and what it is allowed to do",
    roles: SA,
    where: "/platform-admin → Settings → AI advisor to set it up; → Monitoring → a workspace → Advisor to use it",
    when: "You have forty workspaces of numbers and want the reading rather than the readings.",
    steps: [
      "Set it up with the PLATFORM's own provider and key — never a workspace's. Borrowing a customer's would spend their money on somebody else's problem and route one tenant's operational detail through another tenant's vendor. A self-hosted OpenAI-compatible endpoint (Ollama, LM Studio) is a first-class choice if fleet metrics must not leave your network.",
      "The key is write-only: the console is told whether one is set, never what it is, and leaving the field blank on an edit keeps the stored one.",
      "Ask the advisor from a workspace's Advisor tab. It is never triggered on a timer — an advisor that runs on its own produces a queue nobody reads and a bill somebody pays. There is a daily ceiling, shown next to the number used today.",
      "What it is shown: sizes, counts, rates, growth, the thresholds already crossed, and statement SHAPES with every literal stripped. What it is never shown: a row, a column value, a person, an address, or anything a workspace's administrator typed.",
      "What it may propose: actions from a fixed list. Two of them run something — Refresh statistics and Reclaim space — and both go through the same guarded endpoint you would use by hand, including its refusal to rebuild a table outside a maintenance window. Anything else it invents is dropped rather than shown.",
      "Close every advisory: Acted on it, or Dismiss with a reason. The reason is required, and it is the point."
    ],
    notes: "Dismissals are kept alongside the ones that were right, because the value of an advisor is not the sentence it produced today but whether its sentences were right — which is only answerable if the wrong ones are still sitting next to them. A malformed or refusing answer produces no advice rather than an error: \"nothing worth flagging\" is a legitimate result.",
    keywords: ["ai advisor", "advisor", "suggestions", "recommendations", "guardrails", "human in the loop", "ollama", "byok", "platform ai", "dismiss", "findings"]
  },
  /* ── People (HR) ─────────────────────────────────────────────────────────────────────────── */
  // Written for the people who click, not the people who built it. Every article describes clicks and
  // rules, never data. Ask AI reads these same words; it has no HR data tools (spec 3.12).
  {
    id: "hr-my-profile",
    category: "People (HR)",
    title: "Keep your HR profile up to date",
    where: "My HR profile: profile menu (top-right avatar) → Profile",
    when: "If your workspace uses People (HR), this is your own HR record: contact details, emergency contact, address and the sensitive details HR needs.",
    steps: [
      "Open the profile menu and choose Profile. While your workspace has People (HR), My profile is laid out like the HR record: your photo, name, work email, role, department and time with the company at the top, then tabs: Personal, Contact, Bank & IDs, Documents, Policies, Team and Account.",
      "The card beside the tabs shows how much of your record is filled in and what is still missing. Under it, Checklists shows your own joining or exit checklist with a progress bar (how many of its steps are done) and its status; the steps themselves stay with HR. With no checklist it says No checklists yet. Your change requests and payroll days are listed below that.",
      "Team shows your manager and the people who report to you. Account holds your photo, phone, time zone, password, two-step sign-in, face verification, signed-in devices and appearance, as before.",
      "Edit an everyday detail such as an address or an emergency contact, then Save. It changes straight away.",
      "Sensitive details (bank account, PAN, legal name and similar) always show hidden, with only the last few characters visible. Click Show to see one. Each time you do, the app records that you looked, never the value.",
      "A locked detail shows its value with Request change. That sends it to HR through the change request described in \"Change your bank details, PAN or legal name\"; what you may edit directly is exactly what it was before.",
      "Documents lets you view and upload your own documents. Once one is on file, you ask HR to replace or remove it (see \"Upload your HR documents and ask for changes\"). Policies lists the policies waiting for you to read and accept.",
      "Use Download my data in the page header to get a copy of your record (see \"Download a copy of your HR data\")."
    ],
    notes: "Old links to My HR profile (in notifications and emails) open My profile on the same tab. Everyone has an HR record, so My profile needs no special permission. If People (HR) is switched off for your workspace you can still read your record and download it; you just cannot change it. Which parts of People (HR) your workspace has depends on its plan: Team plans include profiles, documents, policies and onboarding; Enterprise adds exits and the payroll hand-off.",
    keywords: ["hr profile", "my profile", "emergency contact", "address", "personal details", "people hr", "hrms", "employee record", "reveal", "masked"]
  },
  {
    id: "hr-sensitive-change",
    category: "People (HR)",
    title: "Change your bank details, PAN or legal name",
    where: "My HR profile → Personal (legal name, date of birth) or Bank & IDs (PAN, Aadhaar, UAN, bank) → the field → Add, or Request change when a value is already saved",
    when: "A sensitive detail is wrong or has changed and you need it updated.",
    steps: [
      "Open My HR profile → Bank & IDs and find the field you want to change.",
      "Click Request change (or Add, when the field is empty), enter the new value and add a short reason if asked, then send it.",
      "The request shows as Pending. You cannot approve your own request. A second person with HR approval rights checks it. You get a notice when it is approved or rejected.",
      "Once it is approved the new value replaces the old one. The request itself shows only hidden values, never the full number.",
      "To take a request back before it is decided, open it and choose Cancel."
    ],
    notes: "Why a second person: bank and ID changes are the usual way payroll fraud starts, so one person never changes them alone. You get a notice that a change was asked for, so you would know if someone else asked on your behalf. A bank change is also refused for 72 hours after your work email changes, with the message that bank changes are paused for a short time; wait it out and ask again. A new request on a field that already has one pending is refused until the first is decided. If no one else in the workspace can check requests, the request cannot be approved: ask your workspace admin to give someone the HR Admin role.",
    keywords: ["bank change", "bank details", "pan", "legal name", "change request", "maker checker", "second person", "approval", "cooling", "72 hours", "sensitive"]
  },
  {
    id: "hr-my-documents",
    category: "People (HR)",
    title: "Upload your HR documents and ask for changes",
    where: "My HR profile → Documents",
    when: "HR asked for a document (ID proof, certificate, signed form) you want to see which ones are checked, or one on file is out of date or wrong.",
    steps: [
      "Open My HR profile → Documents. Your documents are grouped by kind, each with its status. Not uploaded yet lists what you can still add.",
      "Choose Upload beside a type, pick the file and confirm. PDF, PNG, JPEG and WebP files up to 10 MB are accepted. Most types hold one document per person. Where a type takes several, such as certificates, give each one a short name so you can tell them apart.",
      "The status starts as Pending. Someone in HR, never you and never the person who uploaded it, checks it and marks it Verified or Rejected. You get a notice either way.",
      "Choose View to open a document in a side panel: PDFs show in the browser's PDF viewer and images inline. Download saves a copy.",
      "If HR did not accept a document, its card shows the reason. Choose Upload a new copy to send a better one.",
      "To change a document that is on file, such as a renewed passport, choose Ask to replace, add the new file and say why. To take one off your record, choose Ask to remove and say why. HR decides; the current document stays until then.",
      "To take a request back before HR decides, choose Cancel request on the document's card."
    ],
    notes: "You cannot replace or delete a document on file by yourself, and you only ever see the current version; HR can see every version and bring an earlier one back. One document can have one open request at a time. If HR says no, or the request is cancelled or runs out after 14 days, the new file you sent is destroyed and nothing changes. Images are compressed when stored (at most 2000 pixels on the long edge), and the viewer shows how much was saved, such as Compressed 3.4 MB → 556 KB; PDFs are stored as they are. Word files are not accepted: save them as PDF first. Files are stored encrypted and the original file name is never kept, so a name such as an ID number cannot leak. Medical documents are visible to HR only if your workspace allows it, and never to your manager. A type that needs no check shows as On file instead of Verified. Documents are part of the plans that include the documents module; if it is off you can still view and download what you already uploaded.",
    keywords: ["document", "upload", "verify", "verified", "rejected", "id proof", "certificate", "pending", "file", "expiry", "view", "preview", "new version", "replace", "remove", "ask to replace", "change request", "compress"]
  },
  {
    id: "hr-policies-ack",
    category: "People (HR)",
    title: "Read and accept company policies and the HR privacy notice",
    where: "My HR profile → Policies",
    when: "You were asked to accept a policy, or a new version of one, or the HR privacy notice.",
    steps: [
      "Open My HR profile → Policies. The privacy notice is first, then the company policies that apply to you.",
      "Choose Open the policy and read the file. Accept stays off until you have opened it.",
      "Tick the box, then choose Accept. The date and time are recorded against that version.",
      "When HR publishes a new version you are asked again; the earlier acceptance stays on record."
    ],
    notes: "Accepting is your own statement that you have read it. The app records that you opened the file and will not let you accept before that, but it cannot prove you read it. If a reload says Open the policy and read it before you accept it, open the file and try again. Which policies appear depends on your employment type and site. Policies you are not in scope for never show.",
    keywords: ["policy", "accept", "acknowledge", "privacy notice", "terms", "handbook", "new version", "acceptance"]
  },
  {
    id: "hr-my-tasks",
    category: "People (HR)",
    title: "Do the onboarding, exit or payroll tasks given to you",
    where: "My work → Checklist tasks",
    when: "You were assigned a task on a joining, exit or payroll checklist: for example IT setting up a laptop, or a manager signing off a handover.",
    steps: [
      "Open My work. The Checklist tasks card shows only when you have open tasks.",
      "Open a task to see what to do and by when.",
      "When it is finished, choose Mark done. Add a short note if the task asks for one.",
      "A task that needs a document stays blocked until that document is on file and verified. The task tells you why."
    ],
    notes: "You see only the tasks assigned to you, with no personal records attached beyond what the task needs. You also get an in-app notice when a task is assigned and a reminder when one is overdue.",
    keywords: ["task", "checklist", "onboarding task", "exit task", "assigned", "my work", "mark done", "overdue"]
  },
  {
    id: "hr-my-equipment",
    category: "People (HR)",
    title: "See the company equipment you have and confirm you received it",
    where: "My assets, under My space",
    when: "Equipment was issued to you, something about it is wrong, or you want to see what you have to return.",
    steps: [
      "Open My assets. Each item shows its model, asset number, type, serial number, the day it was issued, its condition and, for a loan, the day it is due back.",
      "For a new item, read the text under it and choose Confirm receipt.",
      "If it is not what you got, choose Something is not right, write what is wrong and choose Tell HR.",
      "Returned lists what you gave back. If you are leaving, the page also says by when to return everything."
    ],
    notes: "Once you have confirmed an item you cannot change the answer: tell HR if something is not right afterwards. A reminder to confirm is sent once, three days after the item was issued. Assets is a module of Team and Enterprise plans.",
    keywords: ["my assets", "equipment", "laptop", "phone", "confirm receipt", "return", "issued to me", "something is not right"]
  },
  {
    id: "hr-resign",
    category: "People (HR)",
    title: "Resign, and follow your notice period and last day",
    where: "My HR profile → Resignation card → Resign (the card is called Your exit once an exit exists)",
    when: "You want to resign, or you want to see the state of your notice period and last working day.",
    steps: [
      "Open My HR profile and find the Resignation card and choose Resign. Once an exit exists the card is called Your exit.",
      "Pick your proposed last working day. It defaults to the day your notice period ends. You may propose an earlier one, and you may add a reason.",
      "Send it. Your manager accepts first, then HR accepts and confirms the last day.",
      "The card shows the type, status and dates while it moves along. You can withdraw the resignation yourself while it is still Submitted.",
      "After the end of your last working day, in your own time zone, your account is switched off and you are signed out. This is checked every hour."
    ],
    notes: "A last day earlier than your notice period allows is not refused outright: HR needs a second person to approve a waiver of the notice, so it can take longer to be accepted. You never see HR's notes, the exit interview or whether you would be rehired. If HR started an exit for you, the card shows its type and dates once it is approved. Once your exit is accepted, the Before you leave card on My HR profile shows what is still open. Exits are part of Enterprise plans.",
    keywords: ["resign", "resignation", "notice period", "last working day", "last day", "exit", "withdraw", "leaving", "quit"]
  },
  {
    id: "hr-download-my-data",
    category: "People (HR)",
    title: "Download a copy of your HR data",
    where: "My HR profile → Download my data",
    when: "You want a copy of the HR information held about you.",
    steps: [
      "Open My HR profile and choose Download my data in the page header.",
      "Choose Download as JSON (for a program) or Download as PDF (for reading).",
      "The file downloads to your device. It can take a few seconds."
    ],
    notes: "The copy holds your account, HR profile, document list, policy acceptances, your own requests, your exit if there is one, probation status and payroll days, and the Buddy Chat messages you wrote. Sensitive values show hidden (last four characters) even here. The files themselves are not inside it: download those from Documents. You can download up to five times an hour. It works even when People (HR) is switched off.",
    keywords: ["download my data", "export", "my data", "copy of data", "subject access", "privacy", "dpdp", "gdpr", "json", "pdf"]
  },
  {
    id: "hr-my-payroll-days",
    category: "People (HR)",
    title: "See the days sent to payroll for you",
    where: "My HR profile → My payroll days",
    when: "You want to check the days your workspace sent to payroll for a past month.",
    steps: [
      "Open My HR profile and find My payroll days (it shows only when the payroll hand-off is on).",
      "Each locked month lists calendar, working, paid and loss-of-pay days, leave by type, half days, work-from-home days, late marks and overtime hours.",
      "If a figure looks wrong, ask your manager or HR to look at your attendance and leave for that month."
    ],
    notes: "TimeSphere sends days, not pay: it never calculates salary or shows a payslip. Only months that HR has locked appear, newest first. You never see another person's row, and bank details are never shown here.",
    keywords: ["payroll days", "payslip", "loss of pay", "lop", "paid days", "attendance days", "salary", "locked month"]
  },
  {
    id: "hr-probation-review",
    category: "People (HR)",
    title: "Review someone on probation",
    roles: ["MANAGER", "TEAM_LEAD", "HR", "HR_ADMIN", "ADMIN", "SUPER_ADMIN"],
    where: "My team → Probation reviews",
    when: "Someone on your team is on probation and a review is due.",
    steps: [
      "Open My team. The Probation reviews card lists reviews that are open or overdue.",
      "Open a review and give a rating from 1 to 5.",
      "Pick a recommendation: Confirm, Extend or End employment. Add what went well. If you recommend Extend or End employment, you must say what needs to improve.",
      "Submit. HR is told and decides what happens next."
    ],
    notes: "A review opens a week before it is due, and the last review falls on the day probation ends. Interim reviews that would land within a week of the end are folded into the final one. A review that is more than 30 days late drops off your card and stops reminding, but can still be written from the person's page. Once submitted a review cannot be edited or deleted. Your recommendation is advice: only HR confirms, extends or ends. You cannot review yourself. If a person has no manager, someone in HR writes it.",
    keywords: ["probation", "review", "confirm", "extend", "rating", "recommendation", "manager", "my team", "interim review", "final review"]
  },
  {
    id: "hr-team-resignations",
    category: "People (HR)",
    title: "Accept a resignation from your team",
    roles: ["MANAGER", "TEAM_LEAD", "HR", "HR_ADMIN", "ADMIN", "SUPER_ADMIN"],
    where: "My team → Resignations to accept",
    when: "Someone who reports to you has resigned and is waiting for your acceptance.",
    steps: [
      "Open My team. A Resignations to accept card shows each submitted resignation with the person's name, proposed last day and status.",
      "Choose Accept to record Accepted by the manager.",
      "HR then confirms the last working day. You do not set the date."
    ],
    notes: "You see the name, type, status and dates, never the reason or any HR notes. If you do not respond, HR can accept without you after they are warned, so a manager who is away never stalls an exit. You cannot accept your own resignation: someone else handles it.",
    keywords: ["resignation", "accept", "manager", "my team", "notice", "exit", "reports", "direct report"]
  },
  {
    id: "hr-directory",
    category: "People (HR)",
    title: "Find a person's HR record and reveal a masked field",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > People directory",
    when: "You need to look up someone's HR record, or see a sensitive value HR is allowed to see.",
    steps: [
      "Open People > People directory. Search by name, email or employee code. Tick a box to include deactivated people, or external and system accounts; without the second, only employees are listed.",
      "Open a person to see their profile, documents, policies, checklists and exit.",
      "Sensitive fields (bank account, PAN, legal name) are hidden. If you hold the permission to view sensitive data, a Show button appears; click it to see one value for a short time.",
      "Every Show is recorded: who looked, at whose data and when, never the value."
    ],
    notes: "Without the sensitive-view permission, the fields stay hidden and there is no Show button. Your own row opens My HR profile instead: nobody uses the People pages on their own record. Revealing is rate-limited, so a burst of Show clicks is slowed down. When People (HR) is switched off, you can still read the directory; changes are paused.",
    keywords: ["directory", "people", "find person", "reveal", "show", "masked", "hr record", "search", "employee code", "sensitive view"]
  },
  {
    id: "hr-approvals",
    category: "People (HR)",
    title: "Approve or reject HR requests (a second person checks every sensitive change)",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > HR approvals",
    when: "A request is waiting for your decision, or you want to ask for a change on someone's behalf.",
    steps: [
      "Open People > HR approvals. Requests are listed with their kind, the person and how long they have waited.",
      "Open one. Sensitive values show hidden. If you may reveal them and need to compare, use Show; it is recorded.",
      "Choose Approve or Reject. A rejection needs a reason that the requester can read.",
      "For a document change, the request shows the current file and, for a replacement, the new one. Choose View to compare them before you decide. Approving puts the new file in place or removes the document.",
      "To make a request yourself, use the person's page. Probation requests are made from the Probation view."
    ],
    notes: "The person who asked can never approve it, and neither can the person it is about. If nobody else can approve, only a super admin may, and only if the workspace allowed that fallback and no other approver exists. Approval is checked again at the moment it is applied: a request that no longer matches the record (for example the person's details changed since) is refused with a message to ask again. Requests about you, such as your own exit or probation, never appear in your inbox. A request expires after 14 days.",
    keywords: ["approve", "reject", "approvals", "request", "maker checker", "second person", "decision", "pending", "inbox", "expire"]
  },
  {
    id: "hr-documents-verify",
    category: "People (HR)",
    title: "Verify HR documents and follow expiry dates",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > HR documents",
    when: "People have uploaded documents that need checking, or you want to see what is about to expire.",
    steps: [
      "Open People > HR documents. The list shows each document's person, type and status.",
      "Choose View on a Pending document to open it, check it, then choose Verify or Don't accept in the same panel. A rejection needs a reason; the person is told.",
      "Use the Waiting to be checked and Expiring tabs; Expiring shows documents whose expiry date is coming up. Reminders go out by email without naming the document type or date.",
      "On a person's Documents tab, choose View to open a document in a side panel. The panel shows its status, how much the upload was compressed, and Download, New version and Delete.",
      "The panel's Version history lists every version with who uploaded it and when, its status, who checked it and the reason. Choose View to open an older one, or Restore to make it the current version again.",
      "Delete is in the ⋯ menu. A deleted document leaves the list but is kept: tick Show deleted and choose Restore from the ⋯ menu to bring it back. To remove it for good, choose Request purge.",
      "To set up what people must upload, see \"Edit checklist templates and document types\"."
    ],
    notes: "Only HR with HR manage access and super admins can delete documents, see version history and restore versions; employees can view, download and add their own documents, and ask for one on file to be replaced or removed; those requests are decided in People > HR approvals. Restricted and medical types keep their extra permission. You cannot check a document you uploaded or one about yourself, and a decision is final: after a rejection the person uploads a new copy. You can upload on someone's behalf from their own page, but not on your own record: use My HR profile for that. Medical documents need an extra permission. Files stay encrypted, and the original file name is never kept. The workspace has a storage quota; if an upload is refused for size, free space by purging deleted files or ask your admin.",
    keywords: ["verify document", "reject document", "expiry", "expiring", "document check", "upload for", "storage", "quota", "medical", "view document", "version history", "restore version", "delete document", "compression"]
  },
  {
    id: "hr-onboarding",
    category: "People (HR)",
    title: "Add a new joiner and turn them into an employee",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Onboarding",
    when: "Someone has been offered a job and you want to prepare their joining before they have an account.",
    steps: [
      "Open People > Onboarding and choose Add joiner and enter name, personal email, phone and planned join date. Status starts as Offered.",
      "Choose Mark offer accepted when they accept. This needs a free seat on your plan; if none is free the app tells you.",
      "Optionally start their joining checklist, and upload their documents from the joiner's page.",
      "When they join, choose Convert to employee. Enter their work email and join date, and pick a checklist template if you want one. If employee IDs are created automatically, the next one is shown; otherwise type the employee ID.",
      "The joiner becomes an employee and gets an email at their work address with a link to choose a password. Their joiner documents and checklist carry over.",
      "If they do not join, choose Withdraw."
    ],
    notes: "A joiner is not yet a user, so their personal contact details are personal data of someone outside the workspace. Only people with HR view access can see them. Converting happens once: a joiner already converted cannot be converted again. Starting this needs HR manage and view permissions. To answer a candidate who asks for their data, choose Download candidate data on the joiner's page (JSON or PDF; needs HR view and manage, and not for someone who has already joined). HR hands the file over: TimeSphere never sends it to the candidate, and each download is recorded in the data access log. If it says We couldn't check your allowance just now, try again in a moment. The onboarding module is part of Team and Enterprise plans.",
    keywords: ["pre-joiner", "joiner", "offer", "onboarding", "convert", "new hire", "employee code", "join date", "seat", "candidate"]
  },
  {
    id: "hr-joiner-page",
    category: "People (HR)",
    title: "Send a joiner their private joining page and follow it",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Onboarding > the joiner's page > Portal",
    when: "Someone has accepted and you want their details, documents and policy acceptances before the first day.",
    steps: [
      "Once: a super admin or an HR Admin switches on Joiner portal in Workspace Settings > People (HR) > Onboarding and letters. The same section sets how many days a link works, what is asked by employment type, the first week, office information and guides, and whether the link is sent by itself when an offer is accepted.",
      "Open the joiner, go to the Portal tab and choose Send the link. It goes to their personal email.",
      "Choose Send a new link to send it again. Leave Stop the links sent before ticked to end the earlier ones. End access stops every link at once; what they filled in is kept.",
      "Follow Steps, Details they gave and Files they sent. Bank and ID numbers are shown masked. Check and verify the files in HR documents.",
      "If something is wrong, choose Ask for something again, tick the parts, give a reason and choose Send back. Those parts are emptied; the reason is shown on their page, never in the email.",
      "Answer their questions with Send answer, here or in Questions from joiners on People > Onboarding.",
      "If they tell you they cannot join, a notice appears on this tab. Nothing is cancelled by it: withdraw them on the Overview tab if this is so."
    ],
    notes: "The joiner needs no login and takes no seat. On their page they see their steps (personal details, emergency contact, documents, bank details and policies, as asked), questions to HR, their first week and first day, and I cannot join. They cannot open the files they sent. If AI is on and you wrote guides or office information, they can also get an AI answer from those. A link is only for a joiner who has accepted, has a personal email and has not joined. Sending needs HR manage and view permissions. The onboarding module is part of Team and Enterprise plans.",
    keywords: ["joining page", "private link", "portal", "joiner", "send the link", "end access", "send back", "cannot join", "pre-boarding", "documents before joining"]
  },
  {
    id: "hr-joiner-to-employee",
    category: "People (HR)",
    title: "Take a joiner to their first day: conversion, detail approval and checklist steps",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Onboarding > the joiner's page, then People > HR approvals",
    when: "The joiner starts, and what they gave has to reach their account.",
    steps: [
      "Open the joiner and choose Convert to employee. Their joining page links stop working.",
      "Their documents, policy acceptances, joining plan, background check, letters, reserved equipment and joining checklist move to the new account.",
      "Parent's name, addresses, nationality, marital status, blood group and emergency contacts go to their profile without approval.",
      "Legal name, date of birth, bank and ID numbers wait for a second person: open People > HR approvals and approve or reject the request. A field that is on their profile already is not overwritten.",
      "Work through the joining checklist. A task with Open: leads to the part it is about, such as Issue equipment, Choose a buddy or Issue the appointment letter.",
      "Set the buddy, first week and 30, 60 and 90 day goals on the Plan tab, or on the employee's page with Edit plan. Their manager can also do this from My joiners."
    ],
    notes: "A checklist task with such a step is ticked by the system when the step is done, also when it was done before the checklist started or before conversion. A task you reopened by hand is not ticked again at the start or at conversion, but doing the step again can tick it. A task that needs a document is never ticked this way. Issue equipment is ticked when the person holds every type their designation gets; with no such list, mark it done yourself. Accepting policies after joining, in My HR profile, ticks the policies task once every policy asked of the person is accepted. If the details request is rejected, they enter those details again in My HR profile.",
    keywords: ["convert", "conversion", "first day", "approve details", "second person", "bank details", "checklist step", "ticked", "buddy", "first week", "goals", "joining plan"]
  },
  {
    id: "hr-joining-letters",
    category: "People (HR)",
    title: "Write and issue appointment and confirmation letters",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Onboarding > the joiner's page > Letters, or the employee's page under People > Directory",
    when: "You need an appointment letter for a joiner or employee, or a confirmation letter for an employee.",
    steps: [
      "Open the person and choose New letter.",
      "Choose the Kind of letter. Pick a Template and choose Use its text if you want its wording instead of what is in the box.",
      "Check the name, the dates, the skill category and the text. Values in {{double braces}} are filled in for you. Choose Save draft.",
      "Open the draft and read it. If it says which values are missing, choose Edit and fill them in.",
      "Choose Issue. The text and values are fixed from then on, and a PDF copy goes to the person's documents.",
      "To change an issued letter, choose Revise, edit the new version and issue it. Download PDF gives the file; Delete draft removes a draft."
    ],
    notes: "Writing needs HR manage and view permissions, and nobody can write or issue their own letter. A letter that holds pay needs the right to see pay, to read it as well as to save or issue it. A confirmation letter is only for an employee. A super admin or an HR Admin edits templates in Workspace Settings > People (HR) > Onboarding and letters; ask your counsel what an appointment letter must state.",
    keywords: ["appointment letter", "confirmation letter", "letter", "draft", "issue", "revise", "template", "pay in letter", "download pdf"]
  },
  {
    id: "hr-equipment",
    category: "People (HR)",
    title: "Keep the asset register: add, issue, take back and repair equipment",
    where: "People > Assets",
    when: "You are HR, or a keeper of equipment named in the HR settings, and equipment is bought, handed out, returned or broken.",
    steps: [
      "To add one, choose Add asset, then the type, make and model, serial number and condition. Leave Asset number empty to get the next one.",
      "To add many, choose Import, then Download sample. Fill one row per asset, with a work email or employee code as holder for what is already out. Choose Check the file, then Import. Nothing is added while there are errors.",
      "To hand one out, open it and choose Issue: pick the person, the day (today or up to 30 days back) and, for a loan, Due back. They are asked to confirm. For a joiner who has accepted, use Reserve.",
      "When it comes back, choose Take back with its condition. Tick Send it to repair instead of stock if it is broken.",
      "Use Send to repair, Put back in stock, Mark as lost or Retire as things change. Delete is only for an entry made by mistake that was never reserved or issued.",
      "Other lists > Not returned shows what people who left still hold. Open one and choose Remind, or take it back or mark it as lost."
    ],
    notes: "HR needs view permission to read and manage permission to change. Keepers are off until a super admin or an HR Admin switches them on in Workspace Settings > People (HR) > Assets; they run the register but see no purchase cost and cannot change types or settings. A reminder can be sent once a day; someone who left gets it at their personal email, if there is one. An import takes up to 500 rows. With the module switched off you can still release, take back, restock, mark as lost and retire. Assets is part of Team and Enterprise plans.",
    keywords: ["assets", "asset register", "equipment", "laptop", "add asset", "import", "issue", "take back", "return", "repair", "not returned", "keeper", "lost", "retire"]
  },
  {
    id: "hr-checklists",
    category: "People (HR)",
    title: "Run joining, exit and payroll checklists",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Checklists",
    when: "You want to see, start or follow a checklist for a person or a payroll month.",
    steps: [
      "Open People > Checklists. Runs are listed with progress and what is overdue.",
      "To start one for an employee, open the person and choose Start joining checklist, then Start checklist in the dialog and pick the template. Joiners start theirs from their own page. An exit checklist starts by itself when an exit is accepted, or from the exit page with Start a checklist, and a payroll checklist when a month is sent for lock.",
      "Open a run to see its tasks, each with an owner (HR, IT, Manager, Employee, Finance or Admin), due date and status.",
      "Mark tasks done on behalf of their owners if needed, or reopen one. When every task is done the run completes by itself.",
      "A task that needs a document stays blocked until it is verified; the task says so."
    ],
    notes: "The task owners are labels, not permissions: a task goes to the people the template names. Overdue tasks appear in a daily digest to HR. If a task is blocked because a document is missing, send the person to My HR profile → Documents. Only one open run per person for each kind is allowed. Notes on tasks are HR data: keep them to what the task needs.",
    keywords: ["checklist", "onboarding checklist", "exit checklist", "payroll checklist", "task", "run", "template", "overdue", "progress"]
  },
  {
    id: "hr-probation-hr",
    category: "People (HR)",
    title: "Confirm, extend or end someone's probation",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Probation (also linked from People > People directory)",
    when: "A probation review has come in, or a probation end date is close.",
    steps: [
      "Open People > Probation (it shows for HR when a super admin or an HR Admin has switched probation tracking on in Workspace Settings > People (HR) > Probation tracking) and read the manager's reviews. Reviews are advice; you decide.",
      "To confirm, choose Confirm probation. The person is told.",
      "To extend, choose Request extension and pick the new end date (it must be later than the current one and within a year of today). A second person with approval rights has to approve it, like any sensitive request.",
      "To end employment during probation, choose End employment. It becomes an exit of type Ended during probation, after a second person approves it.",
      "Once an extension is approved the end date and the final review move with it."
    ],
    notes: "You can confirm or request an extension without any review submitted; the app warns you but does not stop you. The exception: once an extension is approved and its new end has not passed, confirming needs the extended final review to be submitted. Otherwise you see \"This probation was extended, so the final review is needed before confirming\", and an HR approver can choose Confirm anyway with a reason (3 to 500 characters), which is recorded. An already confirmed person cannot be extended. A probation request about you never appears in your inbox, and you cannot make or approve one about yourself. Changing the workspace probation months later does not move existing people's end dates: the current end date is kept for everyone still on probation.",
    keywords: ["probation", "confirm", "extend", "terminate", "end probation", "extension", "hr", "end date", "probation review"]
  },
  {
    id: "hr-exits",
    category: "People (HR)",
    title: "Record and accept exits, waive notice, hold the exit interview, hand off full and final",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Exits",
    when: "Someone is leaving: they resigned, you are ending their contract, or you need to finish the paperwork.",
    steps: [
      "Open People > Exits. The tabs are Open, Left, Withdrawn, Clearance, Settlement and Numbers, with tiles for open exits, settlements due or overdue and late clearances. Open exits are listed with type, status, last day and notice.",
      "To record a resignation for someone, choose Record an exit, pick Resignation and enter the date their letter was handed in (up to 30 days back). You can pick any active person, including managers, admins and other HR people. Usually the person submits their own resignation from My HR profile.",
      "To accept one, open it and choose Accept, with the last working day. If their manager has not accepted yet, the app asks \"Accept without the manager?\" and you confirm.",
      "If the last day is earlier than the notice period allows, choose Ask for a notice waiver. A second person approves it.",
      "To change the last day later, choose Change last day on the exit. To end a contract or start a termination, choose Record an exit and pick the kind; both need a second person's approval.",
      "Choose Record interview for the exit interview (five fixed questions) and whether they are eligible for rehire. Only HR can see these.",
      "When the last day is near, choose Mark inputs handed off, then Ask for sign-off, for the full and final settlement. A second person signs off.",
      "Once the last working day is over in the person's own time zone (checked every hour, not at a fixed time), the account is deactivated and their sessions end."
    ],
    notes: "You cannot act on your own exit, and your own exit never appears in the list for you. The workspace's only active super admin cannot have an exit recorded: make someone else a super admin first. An exit that is no longer open is refused with \"already decided or withdrawn\". After acceptance you can rescind it before the last day: a resignation by any HR manager, an HR-started exit by an approver who did not ask for it. Rescinding clears the last day. Once a person's records are erased under retention, exit changes for them are refused. After acceptance, the exit page also has the Clearance, Letters, Final settlement and Position cards. Exits are part of Enterprise plans.",
    keywords: ["exit", "resignation", "termination", "notice period", "waiver", "last day", "exit interview", "full and final", "f&f", "rehire", "offboarding", "deactivate"]
  },
  {
    id: "hr-payroll",
    category: "People (HR)",
    title: "Send a payroll month for lock, export it to your provider, and re-open it",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Payroll",
    when: "A month is over and you need to send attendance and leave days to your payroll provider.",
    steps: [
      "Open People > Payroll and choose the month. A month that is not over everywhere shows Not over yet and cannot be sent.",
      "Review the figures. Resolve anything pending, or choose to send anyway with a note (up to 500 characters) for the checker.",
      "Choose Send for lock approval. The state becomes Waiting for lock approval.",
      "A second person with approval rights opens the month. They see who joined and who left in the month (their own row is highlighted if they are in it), then approve or send it back with a reason. You can cancel your own request.",
      "On approval the month becomes Locked, with a version number. The figures are saved and cannot change.",
      "Choose Export, pick your provider's format, and download the file. Bank and PAN columns appear only if the workspace allows them and you have permission; every such download is recorded and the other approvers are told. With Pay records, people who may see pay can also tick Include pay, if the pay settings allow it; it cannot go into a file of corrections.",
      "If a locked month must change, choose Ask to re-open on the locked month. A second person approves it, the month goes back to Open, and the next lock is a new version. Changes after a lock are shown as corrections, and the full and final inputs file covers leavers."
    ],
    notes: "This hand-off calculates no salary and produces no payslip: it sends days, and with Include pay the pay records as they were typed, which are not part of the locked month. You can never approve the lock you asked for, even as super admin. If you lock or re-open a month you are in yourself and your own figures changed since the last lock, someone else must approve. If no approver is left, the month shows No one can approve this: ask a super admin to turn on Let a super admin approve in Workspace Settings > People (HR) or give the approver role to someone else; with that setting on it shows Only a super admin can approve this (fallback). If the figures changed after you sent them, the approval is refused with \"figures changed\" and you send again. A request older than 14 days shows as Expired. The provider formats are starting points: check the first file against your provider. Payroll is part of Enterprise plans. Exports are recorded in the data access log.",
    keywords: ["payroll", "lock month", "re-open", "export", "provider", "payslip", "loss of pay", "f&f", "leavers", "bank", "pan", "hand-off", "two person"]
  },
  {
    id: "hr-policy-library",
    category: "People (HR)",
    title: "Publish a policy and see who still has to accept it",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Policy library",
    when: "You want to publish or update a company policy or the HR privacy notice and follow who has accepted.",
    steps: [
      "Open People > Policy library and choose New policy. Step 1: upload a PDF or Word (.docx) file, pick a starter template (leave, code of conduct, POSH, remote and hybrid work, IT and acceptable use, travel and expenses), or start blank.",
      "With a file, choose Draft with AI to have the workspace AI lay it out in the standard sections (purpose, scope, policy, procedure and approvals, responsibilities, exceptions, review and effective date), or Use my file as-is to publish the PDF unchanged (PDF only; a Word file must be drafted or saved as PDF first).",
      "Step 2: review and edit the title, description and every section. Sections your file did not cover are marked Not found in your file: write them or leave them empty. Starter templates are starting points to adapt, not legal advice.",
      "Step 3: choose who it applies to (employment types and sites; empty means everyone) and Save. Saving creates the policy and publishes the reviewed draft as its first version (as a PDF).",
      "Publish a version by uploading the file (PDF, PNG, JPEG or WebP, up to 10 MB). Everyone in scope is asked to accept it.",
      "For the privacy notice, edit the text and publish. Each new version asks everyone again.",
      "Open a policy to see who has accepted and who is still pending, by name.",
      "To stop asking, archive the policy. Past versions and acceptances stay on record."
    ],
    notes: "The AI never publishes: nothing is asked of anyone until you save. Your uploaded file is read for its text and not kept, unless you use it as-is. If AI is off or out of budget for your workspace, use the file as-is or start from a template or blank. Changing a title, description or scope does not make a new version; only publishing a file does. Counts follow today's people: a joiner, a site move or a leaver shows on the next read. Publishing needs the HR configure permission, and viewing the acceptances needs HR view; HR people without configure can read but not publish. Acceptance records hold the date and the IP address kept as evidence. The screen does not show the IP address, but the matching Audit log row does, to people with HR view. The policy library is part of the documents module.",
    keywords: ["policy", "publish", "acceptance", "privacy notice", "version", "scope", "archive", "pending", "acknowledge", "library", "template", "ai draft", "posh", "word", "upload"]
  },
  {
    id: "hr-settings",
    category: "People (HR)",
    title: "Switch on People (HR) and set notice, probation, retention and payroll rules",
    roles: ["HR_ADMIN", "SUPER_ADMIN"],
    where: "Workspace Settings > People (HR)",
    when: "You are setting up People (HR) for the first time or changing a workspace rule.",
    steps: [
      "A super admin or an HR Admin opens Workspace Settings > People (HR). The page is a set of sections: open the one you need.",
      "In Modules, switch on People (HR) first (only a super admin can switch People (HR), Payroll hand-off or HR help off again), then what your plan includes: HR documents, Onboarding, Offboarding, Payroll hand-off, Positions, Hiring, Performance, HR help, Expenses, Assets and Pay records. A module your plan does not include shows Not in your plan.",
      "In Exits and probation, set the notice period by employment type and the probation review days, then Save notice and probation. Clearance and the final settlement rule are in the same section. Whether probation is on and how many months it lasts is changed in the Probation tracking section.",
      "In Record retention, set how many years HR records are kept after someone leaves. In Approval and payroll policy, choose whether payroll exports may include bank and PAN. Only a super admin changes that and how long the data access log is kept.",
      "Choose whether a super admin may stand in as the second person when no one else can approve (only a super admin changes this).",
      "For hiring, choose whether every request must name a position, and who may submit a request that is over budget.",
      "The other sections hold the settings of each part, such as Numbering, Approval chains and Hiring. Exit encashment and birthdays and anniversaries are here too. AI in People is under Workspace Settings > AI > Capabilities & autonomy.",
      "Save. Changes apply to future requests, not to ones already pending."
    ],
    notes: "Plans: Team includes core, documents, onboarding, hiring, performance, HR help, assets and announcements; Enterprise adds positions, probation reviews (they need the HR policies plan feature), offboarding, payroll, expenses, pay records, surveys, training, outside services, and peer feedback, calibration and improvement plans. Switching a module off pauses changes; reads and Download my data keep working. The default retention period is a placeholder: confirm it with your counsel before relying on it. An exit's notice end is stored when it is submitted, so a later change does not move a pending exit. In the same way, changing the number of probation months only applies to people who start probation afterwards: everyone already on probation keeps the end date they had.",
    keywords: ["settings", "switch on", "enable", "modules", "notice period", "probation months", "retention", "payroll format", "bank in export", "hrms setup"]
  },
  {
    id: "my-approvals",
    category: "Timesheets",
    title: "See everything that waits for you in one place",
    where: "Waiting for me",
    when: "You have requests to approve, or something of your own to finish, and do not want to open each page.",
    steps: [
      "Open Waiting for me in the menu. Under To decide you see only the kinds of request you can decide; under To do are interview feedback, reviews and goals, and HR tasks. The number in the menu counts both.",
      "Use the tabs to show one kind. Each row says who asked, what for and how long it has waited.",
      "Choose Approve or Reject. A rejection needs a reason that the requester can read. Some requests open their own page first, such as ticket sign-offs and HR changes.",
      "To approve several at once, tick them, or choose Select all with nothing flagged, then Approve and confirm. You are told which were approved and which were not."
    ],
    notes: "The separate approval pages still work and show the same requests, so a decision in one place shows in the other. Requests with an overlap, over quota, short notice or a review mark are decided one at a time. If one kind cannot be loaded, the page says so and still lists the rest.",
    keywords: ["approvals", "inbox", "pending", "approve", "reject", "waiting", "decision", "timesheet", "leave", "comp-off", "overtime", "work from home"]
  },
  {
    id: "hr-organisation",
    category: "People (HR)",
    title: "Set up departments, designations and grades",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Organisation",
    when: "You want one agreed list of departments and job titles, with a head for each department.",
    steps: [
      "Open People > Organisation. Add your grades first, then designations, then departments.",
      "For a department, enter a name and a short code, and choose who heads it, its cost centre and the department it is part of, if any.",
      "The panel at the top lists department and job title text on people's records that matches nothing yet. Match each one to an existing entry, or create a new one from it.",
      "To undo a match, remove the spelling: on the Departments tab open the department, and on the Designations tab use the spelling under its name.",
      "Archive an entry you no longer use. Turn on Show archived to restore it."
    ],
    notes: "Matching never changes a person's record: it only tells TimeSphere that two spellings mean the same department or title. HR can see this page; changing it needs the HR configuration permission, which HR Admin has.",
    keywords: ["organisation", "department", "designation", "job title", "grade", "department head", "cost centre", "spelling", "alias", "unmatched", "archive"]
  },
  {
    id: "hr-positions",
    category: "People (HR)",
    title: "Keep a list of approved positions and who holds them",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Organisation > Positions",
    when: "You want to know which jobs the company has approved, which are vacant and for how long.",
    steps: [
      "Set up departments and designations first: a position needs both.",
      "Choose Add position, fill in the form and save. It is a draft: open it and choose Submit for approval. It opens once everyone in the approval chain has agreed.",
      "To enter positions that already exist, HR Admin chooses Record an existing position, or creates one for each person who has none. Neither needs approval.",
      "Open a position to assign or remove its holder. When the holder leaves the company, the position becomes vacant without any action.",
      "Freeze a vacant position to stop hiring for it, or close it for good.",
      "Choose Position chart to see who reports to whom by position, vacancies included."
    ],
    notes: "One person holds one position. A position with an open hiring request cannot be frozen or closed, and one that others report to cannot be closed. Positions are part of the Enterprise plan and are off until a super admin or an HR Admin switches them on in Workspace Settings > People (HR) > Modules.",
    keywords: ["position", "vacant", "vacancy", "holder", "freeze", "close", "position chart", "budgeted", "approved headcount", "org chart"]
  },
  {
    id: "hr-headcount-plan",
    category: "People (HR)",
    title: "Set the approved headcount for each department",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Organisation > Headcount plan",
    when: "You want hiring requests to show whether they fit the numbers the company agreed.",
    steps: [
      "Open People > Organisation and choose Headcount plan. Pick the year.",
      "Enter how many people each department may have in each quarter, and save. HR can read the plan; HR Admin changes it.",
      "Leave a quarter empty if it is not planned. Zero means nobody is approved for it."
    ],
    notes: "A request for a position is in budget when the position is marked Budgeted. A request without a position is in budget when the department's people, its openings already requested and the new openings fit the plan for the quarter of the hire-by date. A quarter with no plan counts as not in budget. In Workspace Settings > People (HR), a super admin or an HR Admin chooses who may submit a request that is over budget.",
    keywords: ["headcount", "plan", "budget", "quarter", "in budget", "over budget", "openings", "workforce plan"]
  },
  {
    id: "hr-hiring-requests",
    category: "People (HR)",
    title: "Ask for approval to hire someone",
    where: "Hiring > Requisitions",
    when: "People report to you, or you head a department, and you need a new or replacement person.",
    steps: [
      "Open Hiring > Requisitions and choose New hiring request.",
      "Pick the vacant position, or enter a title and department. Fill in the hire-by date, the reason, the experience and skills you need, and the hiring manager.",
      "Write the job description. If Draft with AI is shown, it writes a first version from the title, department, employment type, experience and skills. Read it and edit it before you use it.",
      "Who will approve shows each person who will be asked and whether the request is in budget. Save a draft, or choose Submit for approval.",
      "Approvers find it in Waiting for me. You are told when it is approved or rejected. A rejection always has a reason: edit the request and submit it again.",
      "Withdraw a request to change it while it waits. Cancel an approved request you no longer need."
    ],
    notes: "You see requests you raised, those where you are the hiring manager and those you were asked to approve. HR sees all of them. Nobody can approve a request they raised or submitted for someone else. If an approver does not answer in time or has left, the request goes to the fallback person. Hiring is part of the Team and Enterprise plans and is off until a super admin switches it on.",
    keywords: ["hire", "hiring", "requisition", "request", "recruit", "replacement", "job description", "ai draft", "opening", "vacancy", "approve hire"]
  },
  {
    id: "hr-jobs",
    category: "People (HR)",
    title: "Open a job and move candidates through it",
    roles: ["RECRUITER", "HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "Hiring > Jobs",
    when: "A hiring request is approved and you are ready to look for people.",
    steps: [
      "Open Hiring > Jobs and choose Open a job, then pick the approved request. Its title, skills and description are filled in.",
      "Check the text candidates will read, set the location, work mode and pipeline, and add questions if you need them. Choose who can see the job: the careers page, only people with the link, or only people in the company. Save, then choose Open job.",
      "Share link gives you an address to post elsewhere. Pick a source first, so you can see later where people came from.",
      "Candidates appear on the board in the order they applied. Drag a card, or use its Move to menu. The table shows everyone.",
      "Add candidate enters one person. To add many at once, use Import on the Candidates page with a CSV file: it shows problems row by row before anything is added.",
      "Put the job on hold to stop new applications for a while, or close it when you are done. Closing rejects nobody: it tells you how many people still need an answer."
    ],
    notes: "Waiting on us means a candidate has been in a stage longer than its reply days. Recruiters work on their own jobs, HR can see all jobs, and HR Admin can also change them. Team allows 5 open jobs at once, and jobs on hold count. Enterprise has no limit. A closed job cannot be opened again. An accepted offer adds the person as a joiner. If you move someone to Hired without an offer, add them in People > Onboarding yourself.",
    keywords: ["job", "vacancy", "recruiter", "candidate", "pipeline", "board", "stage", "share link", "import candidates", "close job", "on hold", "ats"]
  },
  {
    id: "hr-candidate-review",
    category: "People (HR)",
    title: "Review a candidate",
    where: "Hiring > Candidates",
    when: "You are the recruiter or the hiring manager for a job and someone has applied.",
    steps: [
      "Open Hiring > Jobs, choose the job, then choose the person's name.",
      "Read the résumé, their answers and the timeline. Notes are for the hiring team only and are never sent to the candidate.",
      "If Read the résumé is shown under Evidence for each requirement, it lists what the résumé says about each skill, with the page and line. Not found means ask in the interview, not reject.",
      "Move the person to the next stage. If somebody moved them first, you are told and nothing is changed.",
      "The recruiter can choose Reject, with a reason from the list. The reason and your note stay inside the company. Choose whether the candidate gets an email.",
      "Reopen brings back someone who was rejected or withdrew."
    ],
    notes: "Hiring managers see candidates for their own jobs only, without the email, phone and expected pay fields. The résumé file itself may still show them. AI never scores, ranks or rejects anyone. Names and colleges are removed before it reads a résumé, though this cannot remove every clue about who someone is.",
    keywords: ["candidate", "résumé", "resume", "cv", "applicant", "reject", "shortlist", "hiring manager", "evidence", "note", "interview"]
  },
  {
    id: "hr-bulk-resumes",
    category: "People (HR)",
    title: "Upload many résumés at once",
    where: "Hiring > Candidates > Upload résumés",
    when: "You have a folder or a zip of résumés for one job.",
    steps: [
      "Open Hiring > Candidates, or the job itself, and choose Upload résumés. Choose the job and confirm that these people know their details are being used here.",
      "Choose or drop up to 50 PDF or Word (.docx) files of up to 5 MB each, or one zip of up to 50 MB.",
      "You can use other pages while files are sent. Keep the tab open until everything is sent. After that you can close it: the files are still read.",
      "Check the list. Each row shows the name, email and phone that were found, and how. Choose Edit to correct a row, or Remove to leave a file out.",
      "Somebody who already applied for the job cannot be chosen. A row with the same email or the same file as an earlier one is marked and starts unticked.",
      "Say where they came from, then choose Add candidates. Nobody is a candidate before that."
    ],
    notes: "An upload you have not finished is listed on the Candidates page, and only you can see it. Files you never add are deleted after 7 days. Without AI, the name, email and phone are looked for in the text of the file. If nothing is found, the name comes from the file name and you type the rest. Files that are damaged, hold macros or are not PDF or Word are listed with the reason. A person needs an email address before they can be added.",
    keywords: ["bulk", "résumé", "resume", "cv", "upload", "zip", "many candidates", "import", "folder", "duplicate"]
  },
  {
    id: "hr-refer",
    category: "People (HR)",
    title: "Refer someone for a job",
    where: "Hiring > Refer someone",
    when: "You know someone who would suit an open job.",
    steps: [
      "Ask the person first. They need to agree to be referred.",
      "Open Refer someone, find the job and choose Refer someone.",
      "Add their résumé (PDF or Word, up to 5 MB), name and email, and say how you know them.",
      "Send the referral. They get an email saying you referred them.",
      "Come back to the page to see whether your referral is received, in progress, hired or closed."
    ],
    notes: "You do not see the stage or the reason for a decision, because those are private to the candidate and the hiring team. Refer someone appears only while a job is open to referrals.",
    keywords: ["refer", "referral", "friend", "recommend", "open jobs", "internal jobs"]
  },
  {
    id: "hr-careers-page",
    category: "People (HR)",
    title: "Set up hiring and the careers page",
    roles: ["HR_ADMIN", "SUPER_ADMIN"],
    where: "Workspace Settings > People (HR) > Hiring",
    when: "You are starting to hire in TimeSphere, or want to change stages, reasons or the public page.",
    steps: [
      "A super admin or an HR Admin opens Workspace Settings > People (HR) and then the Hiring section.",
      "Set the stages of each pipeline. Reply days decide when a candidate counts as waiting on us.",
      "Edit the reasons for not selecting someone, and add your own sources, such as an agency.",
      "Write the headline, the introduction, how you hire and the candidate privacy notice. Then switch the careers page on.",
      "Set how many days candidates are kept after a job closes, how long the talent pool is kept, and when someone may apply for the same job again.",
      "Save, then open the careers page link to see what candidates see."
    ],
    notes: "Have your legal adviser check the privacy notice: the text provided is only a starting point. The page needs no login. Uploads are limited in number and size, checked for viruses and stored encrypted. An open job keeps the stages it opened with. A stage, reason or source already in use can be renamed or archived, not removed. Give people the Recruiter role in Users.",
    keywords: ["careers page", "career site", "pipeline", "stages", "rejection reasons", "sources", "privacy notice", "talent pool", "recruiter role", "hiring settings"]
  },
  {
    id: "hr-candidate-privacy",
    category: "People (HR)",
    title: "Export, correct or erase a candidate's data",
    roles: ["HR_ADMIN", "SUPER_ADMIN"],
    where: "Hiring > Candidates",
    when: "A candidate asks for a copy of their data, a correction or deletion.",
    steps: [
      "Open Hiring > Candidates, search for the person and open their page.",
      "To correct something, choose Edit under Details.",
      "Under Privacy, choose Export data to download what is held about them.",
      "Choose Erase candidate to delete their files, personal details and notes for every job they applied for, and their rows in résumé uploads that are not finished. This cannot be undone."
    ],
    notes: "Candidates are also erased automatically, a set number of days after every job they applied for has closed. People who asked to hear about other jobs are kept longer. The counts stay, without anyone's details, so your hiring numbers still add up. In an unfinished résumé upload, a person is found by the email or phone read from their file. A file that has not been read yet, or shows neither, cannot be matched: it is deleted with its upload within 7 days, or remove it there yourself. If the same person appears twice with one phone number, check first, then use Merge.",
    keywords: ["erase candidate", "delete candidate", "dpdp", "privacy", "export", "retention", "right to erasure", "merge", "duplicate", "candidate data"]
  },
  {
    id: "hr-my-interviews",
    category: "People (HR)",
    title: "Interview somebody and give feedback",
    where: "My interviews",
    when: "Someone has put you on an interview, or you still owe feedback.",
    steps: [
      "Open My interviews. It shows Feedback to give and Coming up. Open an interview to see the round, the time, the call link or place, the guidance and the skills to rate.",
      "Choose View résumé to read it. Questions to ask has Suggest questions, if AI is switched on for it.",
      "Take notes in Your rough notes while you talk, and choose Save draft to keep them.",
      "Rate each skill from 1 to 5 and write one example under Evidence, or mark it Not covered. Add strengths, concerns and your recommendation. You can submit from the time the interview starts.",
      "Choose Submit feedback. It is then locked and your rough notes are deleted."
    ],
    notes: "Anyone can interview: you need no HR role. You see the name, headline, years of experience and résumé, not contact details or pay, though the résumé file itself may show contact details. The résumé closes once you submit. Only you see your draft and rough notes. You see other people's feedback only after you submit yours. After that, the people who can see the job read it, among them its recruiter, its hiring manager and HR. Feedback is due 24 hours after the interview ends unless your company changed that, and you get up to three daily reminders. To correct submitted feedback, ask HR Admin to reopen it. Tidy my notes, if shown, rewrites only your own notes; AI never sets a rating or a recommendation.",
    keywords: ["interview", "feedback", "scorecard", "rate candidate", "recommendation", "interviewer", "rough notes", "my interviews"]
  },
  {
    id: "hr-interview-setup",
    category: "People (HR)",
    title: "Set up an interview",
    roles: ["RECRUITER", "HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "Hiring > Candidates",
    when: "You are the recruiter of a job, or HR Admin, and a candidate is ready to be interviewed.",
    steps: [
      "To change the rounds of a job, open it under Hiring > Jobs and choose Interview plan. Name each round, say how it is held, how long it lasts and which skills to rate, then choose Save plan.",
      "Open the candidate's page and choose Schedule next to the round.",
      "Set the date and time, time zone, minutes, how it is held and the video call link or place. Choose up to 6 interviewers.",
      "Tick Email the candidate the invitation if they should get one, then choose Schedule interview. Interviewers always get their invitation.",
      "If somebody is already in another interview then, you are told. Choose another time, or choose Arrange anyway.",
      "Later you can use Change, Cancel interview or Did not take place. Remind nudges someone who owes feedback."
    ],
    notes: "Invitations carry a calendar file. The interviewers' email has the job and round, not the candidate's name. A round with an interview cannot be removed, and changing the plan does not touch interviews already arranged. An interview cannot be changed after somebody has submitted feedback. You do not see other people's feedback while you still owe your own. An upcoming interview must be cancelled before you reject the candidate, move them to Hired or send an offer. Interviews are part of hiring, on the Team and Enterprise plans.",
    keywords: ["schedule interview", "arrange interview", "interview plan", "rounds", "invitation", "calendar", "cancel interview", "reschedule", "no show", "interviewers"]
  },
  {
    id: "hr-interview-offer-settings",
    category: "People (HR)",
    title: "Set the starting rules for interviews and offers",
    roles: ["HR_ADMIN", "SUPER_ADMIN"],
    where: "Workspace Settings > People (HR) > Interviews and offers",
    when: "You want your own interview rounds, offer letter or approval rules.",
    steps: [
      "A super admin or an HR Admin opens Workspace Settings > People (HR) and then the Interviews and offers section.",
      "Set the default interview rounds. A pipeline can have its own rounds.",
      "Set the hours to give feedback, the days to accept an offer, the currency and the minimum basic pay.",
      "Choose whether offers need approval and whether approvers see the pay. Only a super admin changes these two.",
      "Edit the offer letter templates, or add one, and choose Save.",
      "For the approval steps of an offer, use Approval chains."
    ],
    notes: "You start with two rounds, Skills and Team and values; 24 hours for feedback; 7 days to accept; offers need approval; approvers do not see pay; minimum basic pay 50 percent, which only warns. A job takes a copy of the rounds when it is opened. Have your legal adviser check your offer letter. Offers cannot be made until HR encryption keys are set up.",
    keywords: ["offer letter template", "interview rounds", "offer approval", "feedback hours", "days to accept", "approvers see pay", "basic pay", "interview settings"]
  },
  {
    id: "hr-offers",
    category: "People (HR)",
    title: "Make and send a job offer",
    roles: ["RECRUITER", "HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "Hiring > Offers",
    when: "You want to offer a candidate the job, or follow an offer already made.",
    steps: [
      "Open the candidate's page and choose Prepare offer. Hiring managers choose Recommend an offer instead, and the recruiter is told.",
      "Fill in the designation, joining date, manager, site (if your company has sites), employment type, last day to accept, the name in the letter and the pay lines. Read Offer check and the letter preview, then choose Save draft.",
      "Open the offer and choose Submit. The terms, pay and letter are frozen. If offers need approval, approvers find it in Waiting for me.",
      "Once approved, choose Send offer. The candidate gets an email with a private link.",
      "The candidate reads the letter and accepts, by typing their full name and ticking I accept this offer, or declines. If they answer on paper or by phone, choose Record the answer.",
      "Use Extend expiry to give more time, Revise to change an offer that was approved or sent, or Withdraw to stop it."
    ],
    notes: "You need to be the job's recruiter, HR Admin, or HR with access to sensitive documents. Pay is seen only by the recruiter and HR with sensitive access; hiring managers do not see it, and approvers only if your company switched that on. Once an offer is sent, sending it again, extending or revising it stops the old link. A revised offer needs approval again if your company approves offers. When someone accepts, they are marked hired and added as a joiner in People > Onboarding (switch Onboarding on to work on it), and the accepted letter is filed with their documents. No seat is used yet. The letter takes Latin letters only. A warning in Offer check does not stop you. AI wording help works on the blank letter and never sees a name or an amount. Offers are part of the Team and Enterprise plans.",
    keywords: ["offer", "offer letter", "send offer", "approve offer", "salary", "pay", "accept offer", "decline", "withdraw offer", "extend offer", "revise offer"]
  },
  {
    id: "hr-post-job-check-sign",
    category: "People (HR)",
    title: "Note where a job is posted, record a background check, or get an offer signed",
    roles: ["RECRUITER", "HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "Hiring > a job, a candidate or an offer",
    when: "You use a job board, a company that does background checks, or a signature on paper or online.",
    steps: [
      "Job board: open the job and choose Postings. Copy the text and the link, post them on the board, then choose Record a posting and add the board, the day and the link.",
      "When the posting is offline again, choose Mark as taken down. The page tells you when the job changed after it was posted.",
      "Background check: open the candidate's page and find Background check. Choose Record a check, pick what is checked, and say when and how the person agreed. Without their agreement nothing can start.",
      "When the answer is there, choose Record the result, then Upload the report.",
      "Signature: open an offer that was sent and find Signature. Choose Record a letter sent by hand, and Upload the signed letter when it comes back.",
      "Read the signed letter, then choose Record the answer on the offer. A signed letter does not accept the offer by itself.",
      "If the person takes their consent back, choose Consent withdrawn on the check. The check stops, its result and report are deleted here, and a connected service is asked to delete them too. Only the dates stay.",
      "If a service is connected, a button with its name does the sending, and its answers appear in the same place. History shows every step."
    ],
    notes: "When you reject an application, or the person withdraws it, a check that is still going on stops by itself. A posting at a connected board comes down when the last day to apply has passed. People who apply on a connected board get one email with your privacy notice; if the board sent a file that could not be accepted, their page says Résumé missing. A check, its result and its report are seen only by HR with access to sensitive documents, never by the hiring team or a workspace admin. Signed letters are seen by whoever may see the pay of the offer. Files are stored encrypted, and each opening is on record. All of it is removed when the candidate's data is removed. A result never rejects anybody: the decision is yours. Outside services is part of the Enterprise plan and needs Hiring.",
    keywords: ["job board", "naukri", "linkedin", "post a job", "background check", "background verification", "BGV", "consent", "e-signature", "esign", "signed offer", "signed letter", "report"]
  },
  {
    id: "hr-connect-services",
    category: "People (HR)",
    title: "Connect a job board, background checks or e-signature",
    roles: ["HR_ADMIN", "SUPER_ADMIN"],
    where: "Workspace Settings > People (HR) > Outside services",
    when: "You want the application to send postings, checks or letters to a service, or to see whether a connection works.",
    steps: [
      "Switch on Hiring and then Outside services in Modules. Everything works by hand from then on.",
      "Open the Outside services section. Services that need an agreement first lists the vendors and what to ask them for.",
      "A super admin chooses Connect, picks the service, fills in its keys and chooses Connect and test.",
      "Copy the signing key: it is shown only once. Give it to the service together with the address for its messages.",
      "Use Test the connection at any time. Log shows what was sent and received, without names or results.",
      "New signing key replaces the key at once. Disconnect deletes the keys; what was still open there is then followed by hand.",
      "Still to delete at the service lists what a service has not confirmed as deleted or taken down. The application goes on asking for about a week. Then it tells you: find the item there by its reference, delete it, and choose Mark as done."
    ],
    notes: "People who apply on a job board are held back until the candidate privacy notice is written in the hiring settings. When you change the address of a service, type its key again. With a new key you may be asked whether it is the same account: items of another account can't be reached any more, so you follow and delete them by hand. No vendor is built in yet: each one needs your own account and its API papers first. Only a super admin can connect, change keys or disconnect; an HR Admin sees the state and the log. Keys are stored encrypted and are never shown again. On a test server a choice named Test connection (no real service) may appear. It makes everything up, so never use it for real candidates.",
    keywords: ["connector", "integration", "api key", "webhook", "signing key", "vendor", "naukri", "connect service", "test connection", "disconnect"]
  },
  {
    id: "hr-my-goals",
    category: "People (HR)",
    title: "Write and follow your goals",
    where: "My goals",
    when: "A review cycle that includes you has opened.",
    steps: [
      "Open My goals and choose Add goal. Say what the goal is, how it is measured, its weight in percent and its due date.",
      "You can link a goal to a company goal or to one of your projects under Supports.",
      "Make the weights add up to 100, with dates inside the cycle's period, then choose Send for approval.",
      "Your manager approves the goals or sends them back with a note. Until they decide, you can choose Take back.",
      "After approval, choose Check in on a goal to record progress and whether it is On track, At risk or Off track.",
      "To change approved goals, choose Propose a change, edit them, then choose Send change and say why. The approved goals stay until your manager agrees."
    ],
    notes: "You can have up to 12 goals. Your manager and HR Admin see the sheet once you send it; HR with view access can too. Check-ins are added, not edited, and stop once your manager review is submitted. If Draft a measure is shown, AI suggests the measure and leaves numbers it does not know for you to fill in. Performance is part of the Team and Enterprise plans.",
    keywords: ["goals", "goal sheet", "objectives", "okr", "targets", "weight", "check in", "propose change", "my goals"]
  },
  {
    id: "hr-my-review",
    category: "People (HR)",
    title: "Write your self review, give feedback and read your result",
    where: "My reviews",
    when: "Your self review is due, someone asked for your feedback, or your result is published.",
    steps: [
      "Open My reviews and choose Open beside the cycle. Rate each goal and competency, say what you achieved and add your comments.",
      "Choose Save draft as you go, then Submit self review.",
      "If a colleague's feedback is asked of you, open it, read who will see your answer, then choose Send feedback or Decline.",
      "When HR publishes the results, open your review to read your manager's ratings and comments.",
      "Choose I have read this, with a comment if you wish. It means you have read it, not that you agree."
    ],
    notes: "A step opens on its start date. A due date does not lock you out, except for anonymous peer feedback. Your manager sees your self review once you submit it, and you can write it until your manager review is submitted. You see nothing of the manager review before publishing, and never a promotion suggestion. HR Admin can reopen a self review, or take a published result back to correct it; you are told. Anonymous feedback never shows your name, but the manager knows who was asked.",
    keywords: ["self review", "appraisal", "performance review", "my rating", "result", "peer feedback", "360", "acknowledge", "i have read this"]
  },
  {
    id: "hr-team-reviews",
    category: "People (HR)",
    title: "Approve goals and review your team",
    where: "Team reviews",
    when: "You are the reviewer of someone in an open cycle.",
    steps: [
      "Open Team reviews. Use Show to find goals or reviews waiting for you.",
      "Open a person's goals, then choose Approve goals, or Send back and say what should change.",
      "If your plan has it and the cycle uses it, add up to 10 people under Ask someone for feedback and choose Ask for feedback. Anonymous feedback needs at least 3.",
      "Write the manager review: rate each goal and competency with a reason, then strengths, what to improve and development.",
      "Choose Save draft as you go, then Submit review."
    ],
    notes: "The manager review opens on its start date, once goals are approved (unless HR Admin left them out) and the self review is submitted or overdue. TimeSphere works out the score and rating; you do not type an overall rating. Tickets closed and approved hours are shown for context and do not change the score. The person sees your review only after HR publishes it. A promotion suggestion is seen by you and HR, never by the person. AI help, if on, drafts a comment or points out what your comments leave out. You check and submit; AI never gives a rating, and leave, health and complaints are never used. If HR returns your review, correct it and submit again.",
    keywords: ["review my team", "manager review", "approve goals", "team reviews", "rate employee", "appraisal", "ask for feedback", "send back goals"]
  },
  {
    id: "hr-review-cycles",
    category: "People (HR)",
    title: "Run a review cycle and calibration",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Performance",
    when: "You are starting goals and reviews for a period, or finishing one.",
    steps: [
      "Set rating scales, competencies and reminders in Workspace Settings > People (HR) > Performance (a super admin or an HR Admin), or keep the ones provided. A super admin or an HR Admin switches Performance on in Modules.",
      "Open People > Performance and choose New cycle. Check the dates, who is in it, and under More, peer feedback and calibration.",
      "Choose Check who is included. People with no manager are left out unless you name a reviewer. Then choose Open cycle.",
      "On the Progress tab, choose Remind for a step that is late, and hand over people whose reviewer changed or left (see Needs HR).",
      "If calibration is on, use the Calibration tab. A change to a final rating needs a reason and is logged. Then choose Finish calibration.",
      "Choose Publish results. Later, others who become ready can be published too. Choose Close cycle when you are done."
    ],
    notes: "HR Admin creates, opens, calibrates and publishes. HR can look, send reminders and export progress. After opening, only the name and dates can change. You cannot calibrate your own review. Nothing reaches a person until you publish. Closing marks unpublished people Not finished, and a closed cycle cannot be opened again. A leaver is never published. Rating spread hides groups too small to show without naming people. Performance is part of the Team and Enterprise plans; peer feedback and calibration are part of Enterprise only.",
    keywords: ["review cycle", "new cycle", "appraisal cycle", "calibration", "publish results", "hand over", "reminders", "rating scale", "competencies", "bell curve"]
  },
  {
    id: "hr-improvement-plans",
    category: "People (HR)",
    title: "Use an improvement plan",
    where: "My reviews, or People > Performance > Improvement plans",
    when: "Somebody needs clear targets, support and review dates, or you have been given a plan.",
    steps: [
      "The person's reviewer or HR Admin opens Improvement plans (from Team reviews or Performance) and chooses New plan, or chooses Start an improvement plan from a review, and writes why, the targets, the support and the dates. Choose Save draft.",
      "HR Admin chooses Start plan. Only then does the person see it.",
      "If the plan is yours, open My reviews, choose Open plan, read it and choose I have read this.",
      "The plan's manager or HR Admin chooses Add review note on the review dates.",
      "HR Admin can Extend the plan with a reason, and chooses Close plan with an outcome."
    ],
    notes: "I have read this means you have read it, not that you agree. Once started, the reason, targets and support stay as they were. The outcome is Targets met, Targets partly met, Targets not met or Stopped early. No outcome changes pay, probation or employment by itself. AI is not used on plans. Improvement plans are part of the Enterprise plan. A reviewer can draft a plan while the cycle is open, or within 180 days after the result is published.",
    keywords: ["improvement plan", "pip", "performance plan", "targets", "support", "review note", "extend plan", "close plan"]
  },
  {
    id: "hr-ask-help",
    category: "People (HR)",
    title: "Ask HR for help",
    where: "HR help",
    when: "You have a question about a policy, or need something from HR or another help team.",
    steps: [
      "Open HR help. If Ask a policy question is shown, type your question and choose Ask. An answer quotes a policy that applies to you; if none answers it, you are told to ask HR.",
      "To ask a person, choose Raise a request. Pick a category, write a subject and what you need, choose how urgent it is, add files if needed, and choose Send request.",
      "Open the request under My requests to read replies and answer them.",
      "When it is resolved, check it. Choose Reopen if something is still open, or Close request. You can also rate how it went."
    ],
    notes: "A request can be read by you and by the people who work on its category: its owner and helpers, whoever it is assigned to and HR Admin. If a category has no owner or helpers, HR can read it too. Your manager cannot unless they are one of these. Do not put private details in the subject, because lists and search show it. For harassment, discrimination or another serious concern, report it privately instead. The request's status is Received, In progress, Waiting for you, Resolved or Closed. If it waits for you for 14 days it is resolved, and a resolved one closes after 7 days. You can reopen a resolved request, or a closed one for 30 days after it closes. Your company can change these numbers. AI answers are off unless your company switched them on, and are only as good as the policy text. HR help is part of the Team and Enterprise plans.",
    keywords: ["hr help", "ask hr", "request", "helpdesk", "policy question", "payroll query", "letter request", "reopen", "urgent"]
  },
  {
    id: "hr-cases",
    category: "People (HR)",
    title: "Answer HR help requests",
    where: "People > HR cases",
    when: "You own or help with a category, a request is assigned to you, or you manage the helpdesk.",
    steps: [
      "Open HR cases. Use Show and Category to find yours, or search by code or subject.",
      "Open a request. Under Handling, choose who it is assigned to, its category and priority, and choose Save changes.",
      "Write a reply and choose Send. Tick Ask the employee and stop the clock until they answer when you need something from them.",
      "For colleagues only, tick Internal note: the employee never sees it, then choose Add note.",
      "If Draft a reply is shown, read and edit the draft before you send it.",
      "Say what was done and choose Resolve.",
      "A super admin or an HR Admin sets categories, owners, target times and waiting days in Workspace Settings > People (HR) > Helpdesk."
    ],
    notes: "You need no HR role to own a category. Nobody handles their own request: you see it as the employee does. Target times count working days only and pause while you wait for the employee; an urgent request gets half. A passed target is escalated once. Internal notes are never shown to the employee. Draft a reply is offered only where AI is switched on for replies and for that category, and AI never gets notes, files or private reports. Keep AI off for categories about pay, bank, health or ID.",
    keywords: ["hr cases", "helpdesk", "assign", "resolve", "internal note", "target time", "overdue", "categories", "owner", "draft a reply"]
  },
  {
    id: "hr-private-report",
    category: "People (HR)",
    title: "Report harassment or a serious concern privately",
    where: "HR help",
    when: "Something serious has happened to you or around you, such as harassment or discrimination, and you want only the committee to see it.",
    steps: [
      "Open HR help and choose Report a concern privately. The page shows who your committee is. Read who can see a report before you write.",
      "Choose what it is about. You can name the people in the company it is about, or describe them.",
      "Say when and what happened, add files if you wish, tick I have read who can see this, and choose Send report.",
      "Return through HR help, Open your private reports, to read messages and reply. You see whether it is Received, Being looked at or Closed.",
      "Committee members read it from Committee in the menu, choose Start looking at it, and close it with an outcome and a closing message."
    ],
    notes: "Only you and the committee members named on your report can read it in TimeSphere. Managers, HR and admins cannot, unless they are on the committee. If you choose a committee member from the list as a person it is about, that member is shut out of it. The text and files are encrypted, and the committee can see each time a member opens them. Emails and notices only say that you have an update. AI, search, reports and downloads never include it. No system can promise more than this. Someone who runs the server or the platform and holds both the database and the encryption keys, or someone who controls or takes over your sign-in or a member's (a company sign-in administrator could), could still reach a report. Your company's mail service can see that an update email was sent, but not what it is about. Reports are not anonymous: the committee sees who sent it. If that worries you, speak to a committee member in person or use the outside contact, if the form shows one. You can also turn to someone you trust. If someone else resets your password, changes your sign-in email or removes your two-step sign-in, your private pages are locked until a committee member has spoken with you; you can still send a new report. A kind of report is open only when at least two committee members handle it. You do not see committee notes. A closed report is erased after the period your company set, 8 years unless changed.",
    keywords: ["harassment", "sexual harassment", "posh", "grievance", "complaint", "discrimination", "bullying", "committee", "confidential", "report privately", "who can read"]
  },
  {
    id: "hr-private-committee",
    category: "People (HR)",
    title: "Name the committee that reads private reports",
    roles: ["HR_ADMIN", "SUPER_ADMIN"],
    where: "Workspace Settings > People (HR) > Private reports",
    when: "You are opening private reports, or someone joins or leaves the committee.",
    steps: [
      "A super admin or an HR Admin opens Workspace Settings > People (HR) and then the Private reports section.",
      "A super admin names the members: under Add a person, choose the person, what they handle and their role, then choose Add member. Add at least two for each kind.",
      "Under Who else to turn to, write an outside contact, such as the district's Local Committee or a phone number.",
      "Set the dates for reminders and how long closed reports are kept, then choose Save.",
      "To replace a member, add the new one first, then remove the old one."
    ],
    notes: "Setting up the committee does not let you read reports. Once the first two are set for a kind, you cannot add yourself or widen what you handle: another super admin must. A new member sees only later reports, unless a reader lets them into one. Removing a member ends their access, and every change is listed and told to the members. External members without an account are shown to employees and read nothing here. The dates are reminders, not legal advice: check them with your legal adviser. Only the 90 day inquiry date is set at the start.",
    keywords: ["committee", "posh committee", "internal committee", "presiding officer", "external member", "private reports settings", "inquiry date"]
  },
  {
    id: "hr-expense-claim",
    category: "People (HR)",
    title: "Claim an expense",
    where: "My expenses",
    when: "You spent your own money on work and want it paid back.",
    steps: [
      "Open My expenses and choose New claim. Give it a title, and a project if it belongs to one.",
      "To start from a receipt, choose Scan a receipt instead (on a phone also under +). Pick the claim if you have drafts, choose the category, then take a photo or choose the file. Check what was read, fill in what was left empty, and choose Add expense.",
      "Choose Add receipt. Pick the category, date, amount and currency, attach up to 3 files, and choose Add expense.",
      "If your company uses Read from receipt, choose Save draft first, then Read from receipt beside the expense. Check the shop, date, amount and currency it read, then choose Looks right, or Edit.",
      "For another currency, use the company rate shown or type the rate. Tick Bill this to the client if it should be billed.",
      "Read the checks and Who will approve, then choose Send for approval.",
      "Follow it on My expenses. Choose Withdraw to change a claim that is still waiting."
    ],
    notes: "Files can be PDF, PNG, JPEG or WebP, up to 10 MB each; an iPhone photo in HEIC format must be sent as JPEG. Your company sets the rules. At the start, a receipt is needed above 500, an expense older than 60 days needs a reason, and there are no limits. Going over a limit asks for a reason. Your manager approves first, then an HR approver, unless your company changed it. A claim that is sent back can be corrected and sent again. A sent claim is locked. Read from receipt is off unless your company switched it on, and is never used for receipts that can show health details. Expenses are part of the Enterprise plan.",
    keywords: ["expense", "claim", "reimbursement", "receipt", "travel", "mileage", "hotel", "exchange rate", "bill to client", "my expenses", "scan", "photo", "camera"]
  },
  {
    id: "hr-expense-pay",
    category: "People (HR)",
    title: "Approve and pay expense claims",
    where: "Waiting for me, or My expenses > Pay expenses",
    when: "A claim is waiting for your decision, or you pay approved claims.",
    steps: [
      "To approve, open Waiting for me, read the claim, its receipts and any reasons, then approve it, or reject it and say why.",
      "To pay, open My expenses and choose Pay expenses. Choose claims of one currency and choose Create batch. With Salary and tax on, you can pick With the salary of a month instead of By hand, in your bank.",
      "Choose Download CSV, and make the payments in your bank.",
      "Enter Paid on and the bank reference, then choose Mark as paid. Choose Cancel batch if the payment will not go ahead.",
      "To return an approved claim that is not in a batch, open it, say what to correct and choose Send back."
    ],
    notes: `Claims are paid by the finance people named in Workspace Settings > People (HR) > Expenses, who need no HR role; with nobody named, HR Admin pays. TimeSphere does not move money, and the CSV holds no bank details. A batch paid with salary takes only claims in rupees, has no file for the bank and counts as paid when that month's salary is recorded as paid. ${SALARY_TRIAL} Nobody can batch or mark paid their own claim, nor one they approved while another payer is there. A paid batch is final. The same settings page holds categories, limits, the receipt rule, the late rule and company exchange rates. Expenses are part of the Enterprise plan.`,
    keywords: ["approve expense", "pay expenses", "batch", "mark as paid", "finance", "csv", "send back", "expense settings"]
  },
  {
    id: "hr-numbering",
    category: "People (HR)",
    title: "Create employee IDs automatically",
    roles: ["HR_ADMIN", "SUPER_ADMIN"],
    where: "Workspace Settings > People (HR) > Numbering",
    when: "You want each new employee to get the next employee ID without anyone typing it.",
    steps: [
      "A super admin or an HR Admin opens Workspace Settings > People (HR) and then the Numbering section. Start with the Default series.",
      "Set the prefix, separator, joining year, department code and number of digits. The preview shows the next ID.",
      "Set the next number. If you already have employees, use the number after your highest one.",
      "Switch the series on and save. Convert to employee now shows the next ID and fills it in.",
      "To number interns or contractors differently, switch on the series for that employment type. The others keep using the Default series."
    ],
    notes: "An ID that is already in use is skipped, and two people converted at the same moment never get the same one. If numbering restarts each year, the joining date decides the year: someone converted in January who joined in December gets December's year. HR Admin can type a different ID when converting, and must give a reason. IDs people already have never change.",
    keywords: ["employee id", "employee code", "numbering", "series", "prefix", "next number", "restart yearly", "automatic", "intern", "contract"]
  },
  {
    id: "hr-approval-chains",
    category: "People (HR)",
    title: "Set who approves hiring requests, positions, offers and expenses",
    roles: ["HR_ADMIN", "SUPER_ADMIN"],
    where: "Workspace Settings > People (HR) > Approval chains",
    when: "You want to decide who approves a hiring request, a new position, an offer or an expense claim, and in which order.",
    steps: [
      "A super admin or an HR Admin opens Workspace Settings > People (HR), then the Approval chains section, and picks a kind of request.",
      "Add the steps in order: the reporting manager, the department head, an HR approver or a named person. Set when each step applies and after how many days it moves on.",
      "Choose who is asked if a step finds nobody, then save.",
      "Use the test beside the steps: pick a person to see who would be asked for them. The test sends nothing."
    ],
    notes: "Hiring requests, positions, offers and expense claims use their chains. A chain marked Not used yet is saved but no request goes through it yet. A change applies to new requests: one already waiting keeps the steps it started with. If a step is stuck, HR Admin can open the request and reassign it. Leave, timesheets and HR changes keep their own approval rules. The department head comes from People > Organisation.",
    keywords: ["approval chain", "workflow", "steps", "approver", "department head", "escalate", "fallback", "who approves", "reassign", "hiring request", "position"]
  },
  {
    id: "hr-ai-settings",
    category: "People (HR)",
    title: "Choose where AI may help in People",
    roles: ["HR_ADMIN", "SUPER_ADMIN"],
    where: "Workspace Settings > AI > Capabilities & autonomy",
    when: "You want AI to help in People, or want to be sure it is off.",
    steps: [
      "A super admin opens Workspace Settings > AI > Capabilities & autonomy and finds the People capabilities. Everything is off until it is switched on.",
      "Switch on what you want. Each kind of help has its own switch.",
      "For matching, open People > Organisation and choose Suggest more with AI. Check each one: nothing is matched until you accept it.",
      "For job descriptions, the hiring request form then shows Draft with AI. The person asking edits the text before submitting.",
      "For candidates there are three switches: fill a form from a résumé, show where a résumé supports each skill, and draft an update email. A person checks each result before it is used.",
      "For interviews and offers there are switches to suggest questions, tidy an interviewer's notes and improve offer letter wording.",
      "For joining there are switches to check a photo of a certificate and to answer new joiners' questions from your joining guides.",
      "For performance there are switches for goal wording, review comment drafts and what a review leaves out.",
      "For HR help and expenses there are switches for policy answers, reply drafts, category suggestions and filling a claim from a receipt.",
      "Handover notes drafts notes for a leaver's tickets and projects, and Themes in exit interviews groups what at least five interviews say.",
      "Dashboard briefing writes Today in brief on the HR dashboard, and Questions to reports answers a question about the figures on the open page."
    ],
    notes: "For matching, AI is sent only the department and job title text and your own lists, not who has them. For a job description it is sent the title, department name, employment type, experience and skills, never the reason for the role, a person or pay. For candidates it is never sent expected pay, notes or answers, and it never scores, ranks or rejects anyone. The careers page tells candidates where AI helps. Interview, offer, performance, help and expense AI only drafts or suggests. It never gives a rating or a decision, and never reads private reports, internal notes, case files or health receipts. Offer wording never sees a name or an amount. It never approves a request or changes a record. Handover notes are sent the titles, status and start of the description of the chosen tickets and project names, never the leaver's name, reason or last day. Exit themes are sent answers with names removed, never quote anyone and are not kept. The briefing and questions are sent figures, not names or records; questions are not offered on attrition, rating spread, HR cases or expenses. The switch works only if AI is set up and allowed for the workspace.",
    keywords: ["ai", "suggest", "department matching", "interview", "performance", "expenses", "hr help", "switch off ai", "privacy", "people ai", "job description", "résumé", "candidate"]
  },
  {
    id: "hr-templates",
    category: "People (HR)",
    title: "Edit checklist templates and document types",
    roles: ["HR_ADMIN", "SUPER_ADMIN"],
    where: "People > HR templates; People > Document types",
    when: "You want to change what a joining or exit checklist contains, or what documents people must upload.",
    steps: [
      "Open People > HR templates. Templates are listed by checklist kind.",
      "Choose a template and edit its tasks: title, owner (HR, IT, Manager, Employee, Finance or Admin), due offset and, if needed, a document type that must be verified first.",
      "Save. A new version is created; checklists already running keep the version they started with. Templates are never deleted.",
      "For document types, open People > Document types. Add a type, say whether it needs verification, whether it expires and how long it is kept after someone leaves."
    ],
    notes: "A task cannot require a medical document. Templates and document types are audited but need no second person. Document types and their tasks follow the documents and onboarding modules.",
    keywords: ["template", "checklist template", "document type", "task owner", "version", "retention years", "requires verification", "edit"]
  },
  {
    id: "hr-retention",
    category: "People (HR)",
    title: "Review records past retention: hold or erase them",
    roles: ["HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Retention",
    when: "Records of former employees have passed the keep-until date and need a decision.",
    steps: [
      "Open People > Retention. The queue lists former employees whose records are due, with what is due.",
      "Open a case. Check what would be erased: only the due categories, never anything still within retention.",
      "Choose Hold to keep it for now with a reason, or open the preview and Erase.",
      "An erase needs a second person with approval rights. After approval it runs and is final.",
      "Below the queue, Needs an exit date lists former employees with no last working day. Choose Set exit date, pick the day (not in the future, not before they joined) and save; the change is recorded and they then follow the normal clock."
    ],
    notes: "Erasing replaces personal details with anonymised placeholders and removes files; it cannot be undone. The clock starts at the person's exit day. People with no exit date are listed under Needs an exit date (up to 500 are shown) and are not reviewed until HR sets one. Other records follow the record retention period in Workspace Settings > People (HR) > Record retention; documents follow their own type's period. Confirm periods with your counsel. You never see a case about yourself.",
    keywords: ["retention", "erase", "delete", "anonymise", "hold", "former employee", "dpdp", "gdpr", "right to erasure", "records"]
  },
  {
    id: "hr-access-log",
    category: "People (HR)",
    title: "See who opened people's personal data",
    roles: ["HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Data access log",
    when: "You need to know who revealed, opened or downloaded someone's personal data, and when.",
    steps: [
      "Open People > Data access log. It lists the last 30 days, newest first.",
      "Use Dates, Who, Whose data and Kind to narrow it. Kind can be All kinds, Revealed fields, Opened records, Opened documents, Downloads and exports, Payroll files or This log. On a phone, these are under the Filters button.",
      "People looking at their own data are hidden by default; turn on Include people's own data to see them.",
      "Choose Load more for older rows.",
      "Choose Download CSV to save what the filters match (up to 10,000 rows, and ten downloads an hour; narrow the filters if it is more)."
    ],
    notes: "The log shows what was accessed, never the value. Each row shows the time, who, what, whose data, a detail such as a field name or document type, the device (for example Chrome on Windows) and the IP address, each shown as Not recorded when unknown. Opening a person's HR profile, a candidate or an exit record is logged as Opened a person's HR profile, Opened a candidate's details or Opened an exit record, once an hour for each person you open; the People list itself is not logged. Rows about your own personal data are hidden from you; other HR admins, if there are any, can see them. Payroll files that include bank and PAN carry a Bank and PAN mark. Only HR admins can read it, and every visit and download of the log is itself recorded in the log. Ask AI can never read it. Rows are deleted after the number of years set in Workspace Settings > People (HR) > Record retention under Keep data access log rows for this many years (default 7, from 1 to 50); other audit records are not affected. If a download or reveal says We couldn't check your allowance just now, wait a moment and try again.",
    keywords: ["access log", "audit", "who opened", "reveal", "export log", "pii", "personal data", "data access", "report", "csv"]
  },
  {
    id: "hr-roles-setup",
    category: "People (HR)",
    title: "Give someone the HR, HR Admin or Recruiter role, and what each can do",
    roles: ["SUPER_ADMIN"],
    where: "Users → edit a user → Role",
    when: "You are choosing who runs People (HR) in your workspace.",
    steps: [
      "Open Users and edit the person. Choose HR, HR Admin or Recruiter as their role (or add it as a held role).",
      "HR can view people and records, verify documents, manage onboarding, checklists, exits, probation and payroll, and read the policy library.",
      "HR Admin can do everything HR can, and also approve sensitive requests, edit templates, publish policies, review retention and read the data access log.",
      "Recruiter can open jobs from approved hiring requests and, for the jobs they run, work with candidates, arrange interviews and make offers. They see no employee records.",
      "Make sure at least two people hold an approval-capable role, so no change waits for someone who is away.",
      "Ask the HR Admin, or a super admin, to check Workspace Settings > People (HR) and Attendance & Leave afterwards and switch on what you want."
    ],
    notes: "HR, HR Admin and Recruiter people also keep everything an employee has. Managers see only their own team's probation reviews and resignations. Some work needs no HR role: interviewing, reviewing your own team, owning a help category, sitting on the private report committee (no role opens a private report) and paying expenses when named as a finance person. HR Admin also runs review cycles. HR Admin and super admins change HR and attendance settings. Only a super admin decides who may see pay, who sits on the committee, who pays claims, whether a super admin may stand in as approver, and what AI may do. A plain Admin role has no People (HR) access by default. Nobody can approve a change they asked for. If your workspace is small, a super admin can allow themselves to be the second person in Workspace Settings > People (HR) > Approval and payroll policy.",
    keywords: ["hr role", "hr admin", "recruiter", "assign role", "permissions", "who can", "approver", "second person", "roles", "set up"]
  },
  {
    id: "hr-leavers-clearance",
    category: "People (HR)",
    title: "Clear someone who is leaving: what each department signs",
    where: "Leavers (departments that sign); People > Exits > Clearance (HR)",
    when: "Someone is leaving and IT, Finance, Admin or their manager has to confirm that nothing is left open, or HR wants to see who is late.",
    steps: [
      "A super admin or an HR Admin switches it on once: Workspace Settings > People (HR) > Exits and probation > Clearance, Ask departments to clear a leaver. It is off at first. There you choose the areas (Manager, IT, Finance, Admin), the people for each, what each one checks and how many days before the last day they are asked. The manager's area always goes to the person's own manager.",
      "If you have something to sign, you are notified. Open Leavers in the Team section of the menu (Waiting for me also says how many leavers wait for you) and choose Open.",
      "Under Your part, look at each check, such as Work handed over, Equipment returned or Expenses settled. Choose Sign off. If something is still open, write a note and choose Sign off with a note.",
      "HR opens People > Exits > Clearance to see which areas are late, or the Clearance card on one exit, and can choose Remind (once a day for each area).",
      "HR can sign any area, with a note when the area has its own people, and signs an area that has nobody named. Reopen, with a reason, is for HR or whoever signed, until the settlement is signed off.",
      "For someone whose exit was accepted before clearance was on, choose Start clearance on the exit."
    ],
    notes: "Nobody signs their own clearance. Named people see a leaver only from the day they are asked, and they see their own part and whether the other areas have signed. Changing the clearance settings does not change exits already running. Open clearance does not stop the final settlement or the exit letters. Exits are part of Enterprise plans.",
    keywords: ["clearance", "no dues", "sign off", "leaver", "leavers", "it", "finance", "admin", "department", "exit", "remind", "reopen"]
  },
  {
    id: "hr-settlement-letters",
    category: "People (HR)",
    title: "Follow the final settlement date and issue exit letters",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Exits > Settlement",
    when: "Someone's last day is near or past and you have to settle on time and give them a relieving or experience letter.",
    steps: [
      "A super admin or an HR Admin sets the rule once in Workspace Settings > People (HR) > Exits and probation > Final settlement: how many days after the last working day it is due (2 working days at first), counted as working or calendar days, and how early to warn.",
      "Open People > Exits > Settlement to see what is due and overdue. HR and the people named for Finance are reminded as the date nears and after it passes.",
      "When the sign-off is done and the money is paid, open the exit and choose Set the paid day on the Final settlement card. This needs the payroll permission; the day is today or earlier and can be taken back.",
      "For letters, open the exit and choose Make on Relieving letter or Experience letter. Pick the Template and Letter date, then Save draft.",
      "From the last working day on, choose Issue letter, then Download PDF. A copy is filed under the person's Documents; if they can no longer sign in, pass the PDF on yourself.",
      "On the Position card, choose Start a replacement request if the job should be filled again."
    ],
    notes: "No amount is stored or worked out: your payroll provider does the sum. A draft letter can be made once the exit is accepted. Open clearance shows a warning and stops neither the settlement nor the letter. The letters do not print the reason for leaving, the exit type or rehire eligibility. Letters need the Onboarding module switched on. Exits are part of Enterprise plans.",
    keywords: ["full and final", "f&f", "settlement", "paid day", "due date", "overdue", "relieving letter", "experience letter", "exit letter", "replacement"]
  },
  {
    id: "hr-handover",
    category: "People (HR)",
    title: "Hand over a leaver's work",
    where: "My HR profile → Before you leave → Open your handover list; or Leavers → Handover list",
    when: "You are leaving, or someone in your team is, and their open tickets, projects, team members or approvals need a new owner.",
    steps: [
      "If you are leaving, open your handover list and suggest who takes over each item. Choose Save my plan.",
      "If you are the manager or HR, open the list from Leavers or the exit. Go through the tabs: Tickets, Projects, Team members, Approvals.",
      "Choose Use suggested or pick someone under Someone else. Use Add note to say where things stand.",
      "Choose Hand over on the selected items. Each new owner gets one notice.",
      "Work listed under Also named in is changed on its own page."
    ],
    notes: "Nothing moves until the manager or HR hands it over, not even on the last day; the leaver only suggests. A new owner must be active and not leaving, and for a ticket a member of its project. Adding a new project owner leaves the leaver on it. Moving team members needs the permission to manage users, and moving approvals the HR configuration permission. If AI handover notes are switched on, Draft notes writes a draft from the chosen tickets' titles, status and descriptions; edit and save each one.",
    keywords: ["handover", "hand over", "transfer work", "reassign", "tickets", "projects", "reports", "approvals", "new owner", "knowledge transfer"]
  },
  {
    id: "hr-when-you-leave",
    category: "People (HR)",
    title: "Before you leave: what is still open",
    where: "My HR profile → Before you leave",
    when: "Your exit has been accepted and you want to know what to finish before your last day.",
    steps: [
      "Open My HR profile. The Before you leave card shows your last working day and how many days are left.",
      "Return what is listed under To return.",
      "Under Expenses, send any claim not sent yet before your last day. After it, nobody can.",
      "Check Final settlement for the day it is due, or the day it was paid, and which departments have cleared you.",
      "If you still have open work, choose Open your handover list and suggest who takes over."
    ],
    notes: "The card shows once your exit is accepted. It does not show HR's notes or who signed a clearance. Your account is switched off after your last working day, so download anything you need first (My HR profile, Download my data). Exits are part of Enterprise plans.",
    keywords: ["leaving", "before you leave", "last day", "assets", "expenses", "settlement", "clearance", "my exit", "handover"]
  },
  {
    id: "hr-exit-numbers",
    category: "People (HR)",
    title: "See attrition, why people left and exit interview themes",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Exits > Numbers",
    when: "You want to know how many people leave, from where and why.",
    steps: [
      "Open People > Exits > Numbers. It covers twelve months; change the To month to look at an earlier period.",
      "Read the tiles Attrition, Resigned, Left within a year and Settled on time, then Why people left and Which department.",
      "Choose Download CSV to take the figures away. The download is recorded.",
      "If AI themes are switched on, choose Group the interviews to see what exit interviews have in common. It needs five interviews with written answers."
    ],
    notes: "Attrition is the number who left divided by the average headcount over the period. Small groups are combined, and with fewer than five leavers nothing is shown, so nobody can be picked out. The themes never quote anyone and are not kept.",
    keywords: ["attrition", "turnover", "leavers", "exit interview", "themes", "why people leave", "numbers", "csv"]
  },
  {
    id: "hr-pay-records",
    category: "People (HR)",
    title: "Keep pay records and change someone's pay",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Pay records",
    when: "You want the agreed yearly pay of each person on record, or someone's pay has to change.",
    steps: [
      "A super admin or an HR Admin switches on Pay records in Workspace Settings > People (HR) > Modules (Enterprise plans; off at first).",
      "In Workspace Settings > People (HR) > Pay records, set the Parts of pay, the currency and the least share of basic pay. Under Who can see pay, a super admin adds any HR staff by name.",
      "Open People > Pay records. The People tab shows who has no record, what is waiting for approval and changes to come. The list shows no amounts; choose Open.",
      "Choose Add pay or Change pay, give the From day, the Reason and the yearly amounts for each part, then Send for approval. For a new joiner you can start from the offer.",
      "A second person who may approve and may see pay accepts it. On its first day the person is told that their pay record was updated, without an amount.",
      "To correct a mistake, add a new record for the same day, or use Take out and say why it is wrong."
    ],
    notes: "HR Admin and Super Admin can see pay; HR staff see it only when added by name, and those added never approve. A plain Admin sees none. You cannot open or change your own record here; use My pay. The first day can be up to 366 days back or ahead, not before the joining date. Pay is stored encrypted and every opening is recorded. Pay records calculate no salary, tax, PF or ESI and make no payslips; the separate Salary and tax module does the monthly calculation where it is switched on.",
    keywords: ["pay", "salary", "compensation", "ctc", "pay record", "change pay", "raise", "revision", "encrypted", "who can see pay"]
  },
  {
    id: "hr-pay-reviews",
    category: "People (HR)",
    title: "Run a pay review and propose raises",
    roles: ["MANAGER", "TEAM_LEAD", "ADMIN", "HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Pay records > Pay reviews (HR); Team pay review (managers)",
    when: "Many people's pay changes at once, for example the yearly raise.",
    steps: [
      "HR: choose New pay review. Give a name, the From day, currency and, if you like, a review cycle for ratings, a yearly budget and departments. Choose Start the review.",
      "HR: to let managers propose, tick Managers propose for their own team, set Proposals until, and choose Ask the managers.",
      "Managers: open Team pay review in the Team section. For each person who reports to you, choose No change, Raise or Promotion and enter the percent or the new yearly figure.",
      "HR: to give many people the same percent, type it and choose Raise undecided by this %. It fills every undecided line of the review, on all pages of the list. Decide every line and clear any under Problems.",
      "Choose Send for approval. Over budget, say why. Someone who did not prepare the review, wrote none of its lines and is not in it approves.",
      "Pay records are written after approval, each taking effect on the From day. Use Export for a file, or Cancel review to stop.",
      "HR: to record pay already agreed elsewhere, choose Load pay from a file (CSV), Check the file, then Load. It is approved once for the whole file."
    ],
    notes: "Managers see only their direct reports, only once asked and until the closing day, with no budget or totals. This needs the pay setting that lets managers see their team's pay (off at first). Nobody reads the proposal about themselves, and someone who is in a review sees no totals for it. A review only raises pay; to lower one person's pay, change their record. A line is left out if the person has left or is leaving, or their pay changed meanwhile. A promotion sets the new designation on the first day; check the position and grade yourself. Pay records are part of Enterprise plans.",
    keywords: ["pay review", "appraisal", "raise", "increment", "salary revision", "budget", "propose", "team pay", "promotion", "load pay", "csv"]
  },
  {
    id: "hr-my-pay",
    category: "People (HR)",
    title: "See your own pay record",
    where: "My pay",
    when: "You want to see your agreed yearly pay and what it was before.",
    steps: [
      "Open My pay in My space. It appears once you have a pay record that has started.",
      "Your pay now shows the yearly total and its parts.",
      "Earlier shows the records before it."
    ],
    notes: `These are yearly gross amounts, as agreed. Your company works out monthly pay with its payroll provider, or with Salary and tax in TimeSphere if it switched that on; ask HR which. ${SALARY_TRIAL} A change shows from its first day. If your workspace does not show people their own pay, the page says Pay records are not shown here; ask HR. Pay records are part of Enterprise plans.`,
    keywords: ["my pay", "my salary", "ctc", "salary", "payslip", "pay history", "compensation"]
  },
  {
    id: "hr-my-salary",
    category: "People (HR)",
    title: "See how your monthly salary was worked out",
    where: "My salary",
    when: "You want to see the figures of a month your company has approved.",
    steps: [
      "Open My salary in My space. It appears once your company lets people see their own results and one of your months is approved.",
      "Choose Open beside a month.",
      "Read your pay, the deductions and what your employer pays on top.",
      "Open a line under How was this worked out? to see the steps and the rule behind it.",
      "Under Payslips on My salary, choose Download beside a month to get the PDF."
    ],
    notes: `${SALARY_TRIAL} Only you see it here, and only approved months; a trial never shows, so nothing appears here while runs are trials. A final settlement shows your last working day and its two payments, each with its amount, its last day and the day it was paid. The result page is not a payslip; the payslip is the PDF. A month that was corrected later says in which months, and its payslip stays as it was approved. If My salary is missing or a figure looks wrong, ask HR.`,
    keywords: ["my salary", "payslip", "download payslip", "pay slip", "net pay", "deductions", "salary result", "how was my salary worked out", "tax", "pf"]
  },
  {
    id: "hr-my-tax",
    category: "People (HR)",
    title: "Choose your tax regime and declare your claims",
    where: "My tax",
    when: "You want to choose a tax regime, or tell your company what you claim for income tax and what an earlier employer paid you.",
    steps: [
      "Open My tax in My space. It appears once your company has opened tax declarations. The page names the tax year and the last day for changes.",
      "Under Regime, pick one and choose Save choice. If you have not chosen, the new regime applies. Show the comparison puts both side by side with every step of the sum.",
      "Under Claims, choose Add a claim, pick what you claim, enter the amount for the whole tax year and choose Save claim.",
      "If another employer paid you in this tax year, choose Add an earlier employer, enter the figures from that employer's salary statement and choose Save employer.",
      "Beside each line, use Add a proof to upload a PDF or a picture. View, Download and Remove are beside each file.",
      "Use Change or Withdraw on a line. Changing a line that was already checked asks first: choose Save as a new line, then add the proof again. If you only lower a claim to what HR accepted, or less, it stays accepted and needs no new proof. House rent is checked again.",
      "An earlier employer that HR has checked counts until HR has decided about your change or your wish to take it out. It is shown under To be taken out or replaced, beside what should take its place. Choose Keep these figures to take the wish back."
    ],
    notes: "This is a trial: a payroll professional has not checked the rules or the figures, and the page says so. It is not advice and recommends no regime. A change counts from the next salary run; approved months don't change. A line that says it counts only once HR has accepted it does not count before that. A proof can show health or family details, so upload only what proves the amount. Opening this page and its files is recorded.",
    keywords: ["my tax", "tax regime", "old regime", "new regime", "declaration", "investment proof", "claim", "house rent", "previous employer", "tds"]
  },
  {
    id: "hr-salary-setup",
    category: "People (HR)",
    title: "Set up Salary and tax",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Salary set-up; Workspace Settings > People (HR) > Salary and tax",
    when: "Your company wants monthly salary for India worked out in TimeSphere, as a trial until a payroll professional has checked the rules.",
    steps: [
      "A super admin or an HR Admin switches on Salary and tax in Workspace Settings > People (HR) > Modules (Team and Enterprise plans; off at first). It needs Pay records and Payroll.",
      "A super admin opens Workspace Settings > People (HR) > Salary and tax and names who may prepare, approve, set up and see salary, check tax proofs and make files for upload. No role includes these and nobody names themselves.",
      "Open People > Salary set-up. It lists the steps: company rules, pay lines, work sites, registrations and people, and says what is still missing for the month.",
      "Enter each item with the month it is in force from, then choose Send for approval.",
      "Under company rules, Day of payment, set Paid in to The next month or The same month. With The next month, the salary of March is paid in April, in the next tax year: an approved legal rule must say which year its tax belongs to before February and March can be worked out.",
      "Under people, Paid earlier in this tax year takes what the company paid before TimeSphere worked it out. The tax year begins with April, or with the salary of March where the legal rule follows the day of payment.",
      "If you want the accounting journal, choose Enter the accounts under Accounts of the journal and give the account for each kind of amount.",
      "A second person who sets up salary reads each entry and chooses Approve chosen or Reject chosen.",
      "Ask whoever runs your installation to enter the legal rules; the set-up page shows them read only.",
      "To let people open their own approved months, a super admin switches on People can see their own results in the same settings. It is off at first."
    ],
    notes: `${SALARY_TRIAL} Nothing is edited after approval: enter a new dated entry instead. Your own facts are hidden from you. Show everybody's entries lists what is entered about people. The class of a pay line decides what counts as wages. Until a professional's approval is recorded, every screen says so and a run is a trial.`,
    keywords: ["salary setup", "payroll setup", "pf", "esi", "professional tax", "registration number", "pay line", "wage", "provident fund"]
  },
  {
    id: "hr-salary-run",
    category: "People (HR)",
    title: "Work out a month's salary",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Salary runs",
    when: "The month's attendance and leave are locked on the Payroll page and salary is to be worked out.",
    steps: [
      "Open People > Salary runs, choose the month and Start run.",
      "Choose Work out and wait. In the way lists what stops the run; fix it and choose Work out again.",
      "Open a person to see each amount and How was this worked out?",
      "Compare with last month, or load a file from your provider to compare, and write a note on each unusual figure. Explain each difference to the provider: an explanation holds for that amount only, and the page counts what has none and which rows were not compared.",
      "Choose Send for approval. Another person approves it or sends it back: see Approve a month's salary.",
      "After approval, pay through your bank and file with the authorities outside TimeSphere, then use Record payment to note that it was done. A date that puts the tax into another tax year than the run was worked out for is not recorded, and the reason shows beside the date."
    ],
    notes: `${SALARY_TRIAL} TimeSphere moves no money and files nothing. A trial run, made before a payroll professional has checked the rules, cannot be approved. Nobody approves a run they prepared, and nobody sees or changes their own result on these pages. Somebody who leaves without a final settlement is named under In the way: choose Begin the settlement, leave them out, or write a note saying why there is none. Somebody who is paid again after a final settlement, or whose settlement was recorded as paid by hand, needs a note as well: the line says which days or which day it has to answer for. If they really came back, enter the day they came back as their joining day. The page also shows who was left out of this month before, in a run that was thrown away or by a decision that was changed, and where a settlement used other attendance than the locked month.`,
    keywords: ["salary run", "payroll run", "calculate salary", "approve payroll", "net pay", "compare", "trial run", "tds", "income tax"]
  },
  {
    id: "hr-salary-approve",
    category: "People (HR)",
    title: "Approve a month's salary",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Salary runs",
    when: "A run was sent for approval and you did not prepare it.",
    steps: [
      "Open People > Salary runs and choose Open beside the month.",
      "Read the totals, who is left out and the unusual changes with their notes.",
      "To approve, choose Approve…, tick I have checked the totals and the changes, and choose Approve these figures.",
      "Or choose Send back and say what has to change."
    ],
    notes: `${SALARY_TRIAL} A trial can't be approved. You must be named under Salary and tax as somebody who approves, and nobody approves a run they prepared. Nor can you approve it if you closed or put off an approved bonus payment listed on it, or if an earlier run of the month that was thrown away left you out. An approved month is never edited.`,
    keywords: ["approve salary", "salary approval", "send back", "second person", "payroll"]
  },
  {
    id: "hr-salary-payslips",
    category: "People (HR)",
    title: "Give somebody their payslip",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Salary runs, an approved month",
    when: "Somebody needs a payslip and can't open their own, for example because they left.",
    steps: [
      "Open People > Salary runs and choose Open beside an approved month.",
      "Under People, choose Open beside the person. Opening it is recorded.",
      "Choose Download payslip.",
      "Give the file to the person. There is no open link for somebody who can't sign in."
    ],
    notes: `${SALARY_TRIAL} You must be named under Salary and tax as somebody who sees results. You can't download your own here: open My salary. The PDF is made from the approved figures each time and is not stored; each download is recorded.`,
    keywords: ["payslip", "pay slip", "download payslip", "left the company", "former employee", "salary slip"]
  },
  {
    id: "hr-salary-files",
    category: "People (HR)",
    title: "Make salary files and the accounting journal",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Salary files",
    when: "A month is approved and you pay through your bank, file with an authority or book it in your accounts.",
    steps: [
      "Open People > Salary files and choose Open beside the month.",
      "Choose Make file beside the file you need.",
      "Choose the layout: the list for checking, or a layout approved on the platform with its official description.",
      "Tick the whole number only if the file needs it, and say why. The reason is recorded and the other super admins are told.",
      "For a bank list, if the page names people whose account changed since the approval, ask each of them by phone or in person, write how you checked, and choose Confirm and make the file.",
      "If the page names people without a bank account, enter their account or pay them another way: the list can't pay them.",
      "Check the file, then upload it yourself.",
      "For the journal, the accounts must be entered and approved in Salary set-up first."
    ],
    notes: `${SALARY_TRIAL} TimeSphere pays nothing and files nothing, and no official layout is included: without an approved one every file is for checking only. A downloaded file can't be taken back. A bank list of a month recorded as paid needs a tick of its own, because uploading it again pays everybody twice. You must be named under Salary and tax as somebody who makes files for upload; this opens the files only, not the runs. The least provident fund charge is shown beside the files and is in none of them.`,
    keywords: ["salary file", "bank file", "bank list", "pf file", "ecr", "esi file", "professional tax", "tds", "journal", "accounting", "download"]
  },
  {
    id: "hr-salary-changes",
    category: "People (HR)",
    title: "Loans, recoveries, one-off payments and corrections",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Salary runs > Loans and payments; Corrections",
    when: "Money is lent, taken back or paid once, or an approved month turns out to be wrong.",
    steps: [
      "Open People > Salary runs > Loans and payments, pick the kind and add it: person, first month, name, amount and what it is based on.",
      "For a loan give the instalment and any yearly interest; for a recovery choose the ground.",
      "To stop one early, choose Close and say why.",
      "For an approved month that is wrong, open Corrections and work the month out again.",
      "Accept or reject each difference with a reason. An accepted one goes into the next run, which somebody else approves."
    ],
    notes: `${SALARY_TRIAL} An approved month is never edited. You cannot enter or decide anything about yourself. Who prepares salary enters these; the run's approval is the second check.`,
    keywords: ["salary advance", "loan", "recovery", "deduction", "bonus", "correction", "arrears", "one-off"]
  },
  {
    id: "hr-salary-settlement",
    category: "People (HR)",
    title: "Settle the final pay of somebody who leaves",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Salary runs > Final settlements; the page of the exit",
    when: "An exit is accepted and the last working day has come.",
    steps: [
      "In the set-up, enter Payment for unused leave with what a day is worked out on, and give the pay line Notice pay a class if notice is paid.",
      "Open People > Salary runs > Final settlements and choose Start settlement, or choose Start the final settlement on the page of the exit.",
      "Choose Enter decisions: why they leave, the check for breaks in service, gratuity held back, notice, unused leave and the amounts for the tax-free part, each with a reason. Choose Save decisions.",
      "Choose Work out. In the way lists what stops it.",
      "Choose Send for approval. Somebody who had no hand in it chooses Approve…, reads the amounts and the decisions, ticks I have checked the amounts and the decisions and chooses Approve these figures.",
      "Pay outside TimeSphere, then use Record payment for wages and for gratuity, each with its date and reference."
    ],
    notes: `${SALARY_TRIAL} There are two payments with two last days: wages and everything else, and gratuity. The program doesn't check for breaks in service and never suggests whether gratuity is held back. While a settlement is neither approved nor thrown away, the salary run of its month can't be sent. Nobody sees, prepares or approves their own. The page says where the locked month counts attendance differently, but nothing is corrected by itself, and corrections of a settlement are not proposed. After an earlier settlement has paid unused leave, no days are suggested and a person enters them, and a note says why leave is paid again. For somebody who came back, enter that day as their joining day before they leave again; the decisions then take at least what was already free of tax, which the form suggests. Once approved, Open result and payslip under Every line, and the payslip leads to the download; somebody who has left can't sign in, so whoever may view salary gives it to them.`,
    keywords: ["final settlement", "full and final", "f&f", "gratuity", "notice pay", "leave encashment", "leaving", "exit"]
  },
  {
    id: "hr-salary-bonus",
    category: "People (HR)",
    title: "Work out and approve the statutory bonus",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Salary runs > Statutory bonus",
    when: "All twelve months of an accounting year are approved and the bonus of the law is to be paid.",
    steps: [
      "In the set-up, give the pay line Statutory bonus the class Bonus required by law.",
      "Open People > Salary runs > Statutory bonus, choose the first month of the accounting year and Start year.",
      "Choose Enter decisions: the percent, minimum wages, whether a bonus paid during the year is taken off, who is treated differently and the salary run that pays it. Choose Save decisions.",
      "Choose Work out, and read who is due what. Choose Treat differently on a line to leave somebody out with a reason, then Work out again.",
      "If the page says Days worked not known, choose Decide the days worked. Enter each person's days, or use the days in attendance if they are right, and write how the days were found. Where attendance was switched off, choose Count the days for everybody instead and write why. Then Work out again.",
      "Choose Send for approval. Another person chooses Approve… and Approve these figures, or Send back.",
      "The usual salary run of the month you chose pays it."
    ],
    notes: `${SALARY_TRIAL} People decide the percent and who gets none, each with a reason; the program only adds up the wages of the twelve months. The bonus asks for a least number of days worked. A day that was paid but that attendance has no record of is not taken as a day off: nobody knows, so somebody has to decide it. The same goes for a month somebody was paid for without being in its locked attendance, and for recorded work on weekly offs and holidays. Where attendance settles the days, they can't be decided by a person. The decision for everybody covers only days from when attendance was switched off; a decision about one person comes first, and the approver sees the reason and how many people it covers. A payroll professional has to say what counts as a day worked, for example days without a punch, work on weekly offs and holidays, and paid leave. If everybody who prepares salary waits for a decision about their own days, a third person who prepares salary is needed. Whoever had a hand in it, or gets a bonus from it, can't approve it. At the approval everything is worked out again, and if anything changed it goes back. Somebody who has left is refused by the run that pays it: a payroll professional has to decide. If something is decided about you, you can't change the decisions or throw the bonus away. The decisions of a bonus that was thrown away stay on the page. Whoever closes an approved bonus payment or moves it to a later month can't approve the next salary run.`,
    keywords: ["bonus", "statutory bonus", "annual bonus", "bonus act", "accounting year"]
  },
  {
    id: "hr-salary-year",
    category: "People (HR)",
    title: "Get the figures for a year's salary certificate",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Salary runs > Year figures",
    when: "A tax year has ended, or somebody needs what was paid and taken so far.",
    steps: [
      "Open People > Salary runs > Year figures and choose the Tax year.",
      "Read The year … in short: how many people had less or more tax taken than is due, and whose year isn't final.",
      "Choose Open beside a person to see every month, the steps of the tax and why the year isn't final.",
      "Compare the figures with the certificate from the tax department before anybody gets it."
    ],
    notes: `${SALARY_TRIAL} This is data, not the certificate: the official one comes from the tax department. The tax due is worked out again with the rules approved now, so a rule put right later shows as a difference, and the page says when the rules have changed. A year with corrections not decided or not paid yet is not final. Nothing is taken or paid back from these pages, and your own figures are not shown here. Every opening is recorded.`,
    keywords: ["form 16", "salary certificate", "tds", "year end", "tax certificate", "annual figures"]
  },
  {
    id: "hr-tax-declarations",
    category: "People (HR)",
    title: "Check tax declarations and their proofs",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > Tax declarations",
    when: "People have declared claims or an earlier employer, and you are named under Check tax proofs.",
    steps: [
      "Open People > Tax declarations. Pick the Tax year, or type a name or employee ID and choose Search. Also show those with nothing waiting lists everybody who declared.",
      "A row marked Counts, not checked yet holds something that counts in the next salary and that nobody has checked. Choose Check.",
      "Open each file with View and compare it with the line.",
      "Choose Accept, Accept in part or Refuse. For a claim that needs a confirmed amount, choose Enter confirmed amount and name the payroll professional. A line without a proof can only be refused.",
      "Under To be taken out or replaced is an earlier employer the person wants to remove or change. For a removal, choose Accept taking it out or Refuse. For a change, decide about the new figures: accepting them, with a proof, replaces the old ones.",
      "To let one person change theirs after the last day, choose Open for somebody, pick the person and the day, and choose Open."
    ],
    notes: "This is a trial: a payroll professional has not checked the rules. You see what was declared and the proofs, not pay, and every opening is recorded. Nobody checks or opens their own declaration. If you accept something, you can't approve the salary run it counts in. The days for declarations are optional and are entered under People > Salary set-up, company rules, Tax declarations.",
    keywords: ["tax declarations", "check proofs", "tax proofs", "accept claim", "refuse claim", "investment declaration", "open for somebody"]
  },
  {
    id: "hr-news",
    category: "People (HR)",
    title: "Read the news from HR and confirm it",
    where: "Announcements, under My space (new ones also show on Home)",
    when: "HR published something for you, or asks you to confirm that you have read it.",
    steps: [
      "Open Announcements. New ones are marked New; those that wait for you say Please confirm.",
      "Choose the title to read it. Opening it counts as read.",
      "Choose a picture to see it large; swipe or use the arrows for the next one. A GIF can be paused, and a YouTube video loads only when you tap it. Choose a hashtag to see only what has it.",
      "If HR asks for it, choose I have read this."
    ],
    notes: "You see what is meant for you today: when you move to another department, site or role, you see the news for it. If HR changes a text that matters, it may ask you to confirm again. HR sees who has read and who has confirmed. The page shows only when announcements are part of the plan and switched on.",
    keywords: ["announcement", "news", "hr news", "confirm", "read", "home"]
  },
  {
    id: "hr-write-news",
    category: "People (HR)",
    title: "Write an announcement and see who has read it",
    where: "People > HR announcements",
    when: "You want to tell everybody, or some departments, sites or roles, something.",
    steps: [
      "Choose New announcement and write the title and the text. Under Who is it for? choose the people; the form says how many that is today.",
      "Under the text, add up to 6 with Photo or GIF, Video or YouTube, or drop files in and paste pictures. Describe each for people who can't see it, or mark it as decoration, and put them in order. Type @ to mention a colleague and # for a hashtag. Preview shows it as a reader will see it.",
      "Set Publish on to have it start later, and Hide after to have it end by itself.",
      "Switch on Ask people to confirm that they have read it for things that matter. Reminders go to those who have not.",
      "Save the draft, read it once more, then choose Publish.",
      "Open an announcement to see who has read and confirmed it. Remind now writes to those who have not; Withdraw takes it off the page and out of the notices."
    ],
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    notes: "Help with the wording offers another version from AI. It adds nothing new, and nothing changes until you choose Use this text; publishing is always yours. Only employees count: outside people and system accounts never get HR news. The email names the title and links to the page. Editing a published text shows the new one at once; Ask everybody to confirm again sends it out once more. A withdrawn announcement can't come back, and an email that is out can't be called back. Reminder days are under Workspace settings > People (HR) > Announcements. Pictures (GIF, PNG, JPG, WebP) up to 10 MB, videos (MP4, WebM) up to 100 MB. The place where it was taken is removed from a picture; a video can contain the place where it was filmed. A mentioned colleague is told once, in the app, if they can see the announcement.",
    keywords: ["announcement", "publish", "withdraw", "audience", "schedule", "reminder", "read count", "wording", "picture", "video", "gif", "youtube", "mention", "hashtag"]
  },
  {
    id: "hr-answer-survey",
    category: "People (HR)",
    title: "Answer a survey, and what anonymous means",
    where: "Surveys, under My space (open ones also show on Home)",
    when: "HR asks for your opinion.",
    steps: [
      "Open Surveys and choose Answer.",
      "Read the box above the first question. It says whether the survey is anonymous or HR sees your name.",
      "Answer the questions. Those with a star must be answered.",
      "Choose Send my answers. They can't be changed or read again afterwards."
    ],
    notes: "In an anonymous survey your answers are stored without your name, the time, an order or anything that joins them, and encrypted until the survey closes. Until then the app keeps that you have answered, so it stops reminding you; nobody can look that up in the app, and it is forgotten when the survey closes. HR reads the results only after that. A question with fewer than 5 answers shows nothing, and small departments are put together. HR does read what you write in your own words, so leave out details that only you would know. No system can promise more than this: somebody who has both an old copy of the database and the HR encryption key, or who runs the server, could still work out which answers are yours.",
    keywords: ["survey", "anonymous", "questions", "opinion", "feedback", "privacy"]
  },
  {
    id: "hr-run-survey",
    category: "People (HR)",
    title: "Run a survey and read the results",
    where: "People > HR surveys",
    when: "You want to ask people up to ten short questions.",
    steps: [
      "Choose New survey. Write the title and what you do with the answers.",
      "The introduction can have pictures, videos and YouTube links. Add up to 6 with Photo or GIF, Video or YouTube, or drop files in and paste pictures. Describe each for people who can't see it, or mark it as decoration, and put them in order. Type @ to mention a colleague and # for a hashtag. Preview shows it as a reader will see it.",
      "Choose whether it is Anonymous. People read that promise first, and it can't be changed once the survey is open.",
      "Add questions: a rating from 1 to 5, a choice, or own words. Choose who it is for, how to split the results and when it closes.",
      "Save the draft, then choose Publish. Remind now writes to everybody who has not answered, without telling you who that is.",
      "After it closes, open it to read the results. Find the themes asks AI to group the answers in own words."
    ],
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    notes: "An anonymous survey needs at least 5 people. While it is open you see how many have answered in steps of 5, and its results show only after it has closed: looking earlier would show who said what. For the same reason a closed survey never opens again; an open one can only stay open longer. Groups under 5 answers are put together, and a question with fewer than 5 answers shows nothing. Answers in own words stand in a new order each time. AI reads at least 5 of them, without names, and nothing it writes is kept. Answers are encrypted until the survey closes; somebody with an old copy of the database and the HR encryption key, or who runs the server, could still link them to people. Without the Anonymous switch you see names, and people are told so before they answer. Pictures (GIF, PNG, JPG, WebP) up to 10 MB, videos (MP4, WebM) up to 100 MB. The place where it was taken is removed from a picture; a video can contain the place where it was filmed.",
    keywords: ["survey", "anonymous", "results", "themes", "small groups", "rating", "reminder", "close", "picture", "video", "youtube", "mention", "hashtag"]
  },
  {
    id: "hr-my-training",
    category: "People (HR)",
    title: "Do your courses and add a certificate",
    where: "My training, under My space",
    when: "HR gave you a course, or a certificate of yours is about to end.",
    steps: [
      "Open My training. To do shows your courses with the day they are due.",
      "Choose Open the course to go to it, or choose a session with free seats.",
      "When you have done it, choose I have done it, or Add the certificate if the course needs one.",
      "HR checks a certificate. If it comes back, the course says why, and you add a new file.",
      "Under Helps with my goal you can link the course to a goal of your review."
    ],
    notes: "Certificates are PDF, PNG, JPEG or WebP files up to 10 MB and are stored encrypted. You and HR can open them; your manager sees only whether the course is done and when it ends. Before a certificate ends you get the course again. A reminder comes before the due date and once after it.",
    keywords: ["training", "course", "certificate", "session", "seat", "due", "expiry", "goal"]
  },
  {
    id: "hr-team-training",
    category: "People (HR)",
    title: "See how far your team is with its courses",
    where: "Team training, under Team",
    when: "You want to know who is late with a course or whose certificate ends soon.",
    steps: [
      "Open Team training. The tiles show how much is to do, overdue and ending.",
      "Late or ending lists what needs you; Everything lists all courses of the people who report to you."
    ],
    roles: ["MANAGER", "TEAM_LEAD", "ADMIN", "HR", "HR_ADMIN", "SUPER_ADMIN"],
    notes: "You see the course, the dates and the status, never the certificate or what HR wrote about it. You get a notice when somebody is late, unless HR has switched that off. On a review, Training in this period lists the courses of that person.",
    keywords: ["team training", "overdue", "certificate", "course", "manager"]
  },
  {
    id: "hr-training-register",
    category: "People (HR)",
    title: "Keep the training register",
    where: "People > Training register",
    when: "You set up courses, give them to people and check certificates.",
    steps: [
      "Choose New course: a title, who gives it, its web address, whether it needs a certificate and how long it stays valid.",
      "Open the course and choose Give this course. Give it to people with a due date, or to a department or job title, where newcomers get it too.",
      "Add a session for a date with a place and seats. People choose one themselves.",
      "Under Who has what, filter by course, status or department. Open a row to check a certificate, mark a course as done or take it back.",
      "Choose Export CSV for the rows you see."
    ],
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    notes: "The register holds no course content, only a title, a link and dates. You can't check your own certificate or mark your own course as done from the register. A course you took back from somebody is not given to them again by a rule. Cancelling a session tells everybody who had a seat. Archive stops a course for new people and keeps what is done. The export is recorded in the audit log. Reports has Training by course and by department. Reminder days are under Workspace settings > People (HR) > Training register.",
    keywords: ["training register", "course", "session", "seats", "assign", "certificate", "expiry", "csv", "export"]
  },
  {
    id: "hr-learn",
    category: "People (HR)",
    title: "Take a course in Learn",
    where: "Learn, under My space",
    when: "You were given a course with lessons, or you want to learn something yourself.",
    steps: [
      "Open Learn. My courses shows what is due, what you are in the middle of and what is done.",
      "Choose a course, then a lesson. A lesson can be a video, a document, text, a link, a quiz or a package. Choose Mark as done when you have been through one that does not finish itself.",
      "In a quiz, choose your answers and choose Finish the quiz. Your answers are saved as you go.",
      "When every required lesson is done the course is closed. Download the certificate from the course page or from Certificates.",
      "To take a course nobody gave you, open Catalogue and choose Start on it. It has no due date."
    ],
    notes: "Some courses wait for HR to confirm them after the last lesson. If a connection drops in a quiz, leave the page open: your answers are sent when it is back. When the time of a quiz is up, only what was saved counts. No attempts left: ask HR for one more. Packages need an address of their own; where none is set up, the lesson says so. Accounts marked External have no courses.",
    keywords: ["learn", "course", "lesson", "quiz", "certificate", "catalogue", "learning path", "scorm", "video"]
  },
  {
    id: "hr-learning-write",
    category: "People (HR)",
    title: "Write a course with lessons and quizzes",
    where: "People > Learning courses",
    when: "A course of the training register should be taken in the product.",
    steps: [
      "Add the course in the Training register first. Then open Learning courses and choose it.",
      "Add sections, then lessons in them. Upload a video, a document or a package, or write text or give a link.",
      "Every lesson can have up to 6 pictures, videos or YouTube links above it. A text lesson can also mention colleagues with @ and use # hashtags, which the catalogue can be filtered by.",
      "For a quiz, write questions under Questions and choose them in the quiz lesson. Set the percent to pass, the attempts and a time limit if you want one.",
      "Choose Publish. What is still missing is listed before you can.",
      "Under Paths, put courses in order and give the path to people, a department, a job title or every new joiner.",
      "Under Results, see who has done what. Open a course to see each person, allow one more attempt, or open the answers of an attempt."
    ],
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    notes: "Opening somebody's answers or certificate is recorded. Whoever has ever changed a course or one of its questions can't finish it for themselves: somebody else in HR confirms it. AI drafts (when switched on in the AI settings) write a first outline or questions from a document; read and change them before taking them over. Files: the video of a video lesson and a package up to 25 MB, document up to 10 MB, and the virus scanner must be on. Media above a lesson: pictures (GIF, PNG, JPG, WebP) up to 10 MB, videos (MP4, WebM) up to 100 MB. The place where it was taken is removed from a picture; a video can contain the place where it was filmed. The quiz defaults and whether correct answers are shown are under Workspace settings > People (HR) > Learning courses.",
    keywords: ["learning courses", "lesson editor", "publish", "question bank", "quiz", "path", "results", "scorm", "ai draft"]
  },
  {
    id: "hr-my-benefits",
    category: "People (HR)",
    title: "See and choose your benefits",
    where: "My benefits, under My space",
    when: "A yearly window is open, you have just joined, or something changed in your life.",
    steps: [
      "Open My benefits. Each card shows a plan you have, what you pay a month, what the company pays, who is covered and how to claim.",
      "Under My family, add the people a plan should cover.",
      "When you can choose, choose Choose. Pick a plan or say no, pick who it covers and name your nominees. Their shares must add up to exactly 100%.",
      "Look at the summary and choose Send to HR. You can take a choice back while it waits.",
      "After a marriage, a birth or another such change, choose Something changed to get a few days to choose again."
    ],
    notes: "Only you and the people who run benefits see your family and nominees. Do not send medical details here: the insurer deals with them. You can change nominees at any time. Saying no leaves you without that cover from the date shown, and a new choice can cancel one that was to start later: the summary says so before you send. A new name and birth date together for somebody who is covered count once HR agrees.",
    keywords: ["benefits", "insurance", "health cover", "family", "nominee", "life event", "card", "claim", "allowance"]
  },
  {
    id: "hr-run-benefits",
    category: "People (HR)",
    title: "Run benefits and make the insurer file",
    where: "People > Benefits",
    when: "You set up plans, decide on choices or send the insurer its monthly changes.",
    steps: [
      "Under Plans, choose New plan: its kind, who it can cover and who may choose it. Then add a cost from a day, and its documents.",
      "Under Yearly windows, choose New window: the days to choose and the day cover starts.",
      "Under Choices, open one that is waiting and approve it, or refuse it with a reason.",
      "Under Needs attention, handle people who left and new family details that wait for you.",
      "On an approved choice, save the member number and add the insurance card.",
      "Under Insurer files, pick the plan and month, preview, close the month and download the file."
    ],
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    notes: "Every opening of a person's choice, a preview and a download is recorded. A closed month never changes; a correction appears in the next file. Nothing is sent to the insurer: you download the file and send it. You can't decide your own choice. Approving does not correct payroll months that are locked; the choice names them. Days to choose and the currency are under Workspace settings > People (HR) > Benefits.",
    keywords: ["benefits", "plan", "cost", "yearly window", "approve", "insurer file", "member number", "enrolment"]
  },
  {
    id: "hr-dashboard",
    category: "People (HR)",
    title: "Read the HR dashboard",
    roles: ["HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "People > HR dashboard",
    when: "You want headcount, joiners, leavers, vacancies and what needs attention in one place.",
    steps: [
      "Open People > HR dashboard and choose This month, Quarter or Year.",
      "The tiles Headcount, Joiners, Leavers and Vacancies open their lists.",
      "Read Today in brief, then Needs attention, and open what needs you.",
      "HR people who manage records can choose Draft reminders or Remind, edit the text and Send. It goes in the app and by mail, once a day for each topic.",
      "Choose Export for a CSV of the figures.",
      "HR Admin and Super Admin also see Headcount trend, Attrition and Rating spread."
    ],
    notes: "A card for a module that is off shows Switched off. With the AI briefing on, Today in brief is marked AI summary and is written from the figures on the page only, with no names or records; otherwise it lists plain counts. A plain Admin has no HR dashboard. Personal cards also appear on My work, My team and the Hiring dashboard.",
    keywords: ["hr dashboard", "headcount", "joiners", "leavers", "vacancies", "needs attention", "reminders", "briefing", "insights"]
  },
  {
    id: "hr-reports",
    category: "People (HR)",
    title: "Run an HR report, download it or have it mailed on a schedule",
    roles: ["HR", "HR_ADMIN", "RECRUITER", "SUPER_ADMIN"],
    where: "People > Reports (recruiters: Hiring > Reports)",
    when: "You need figures on people, hiring, performance, HR cases, assets, expenses or leavers.",
    steps: [
      "Open Reports and pick one under All reports. You see only the reports you may open.",
      "Set the filters, such as period, department, site or employment type, and switch between chart and table.",
      "Choose Download CSV. The download is recorded in the data access log.",
      "To get it regularly, choose Send by mail: pick Daily, Weekly or Monthly, the time and Who gets it (only people who may open the report), then Schedule.",
      "Under Scheduled, Pause, Resume or Remove your schedules."
    ],
    notes: "Reports give counts, never names, and small groups are combined. Recruiters see hiring reports for their own jobs. The mail carries a link and no figures, and access is checked each time: someone who may no longer open the report gets nothing. A report with custom dates cannot be scheduled. You can have up to 20 scheduled reports, each with up to 20 readers.",
    keywords: ["hr report", "reports", "csv", "download", "scheduled mail", "send by mail", "schedule", "attrition", "time to fill", "funnel"]
  },
  {
    id: "roster-plan",
    category: "Timesheets",
    title: "Plan your team's roster",
    roles: ["MANAGER", "TEAM_LEAD", "ADMIN", "HR", "HR_ADMIN", "SUPER_ADMIN"],
    where: "Attendance > Roster > Team roster",
    when: "Your team works different shifts and you want to set who works when.",
    steps: [
      "A super admin or an HR Admin switches on Use a weekly roster in Workspace Settings → Attendance & Leave → Roster and picks the shifts it uses. It is off at first.",
      "Open Attendance > Roster > Team roster and choose the week (Monday to Sunday, up to 12 weeks ahead).",
      "For each person and day choose a shift, Day off or Usual, or use Fill the row or Copy last week.",
      "Use People needed to set how many you need on each shift and weekday.",
      "Read the warnings, such as too few people, someone on leave, a holiday, under 11 hours of rest or no day off. They never stop you.",
      "Choose Save draft, then Publish. Only people whose days change are told, in the app and by mail."
    ],
    notes: "You plan the people who report to you; HR people who manage records can plan any team, but never their own days. Only days from tomorrow on can change. Others do not see a draft. A published day counts before the usual shift for lateness, absence, overtime and the payroll export, while holidays and approved leave still win. People with no manager keep their usual shift.",
    keywords: ["roster", "shift plan", "weekly roster", "schedule", "rota", "publish", "day off", "people needed", "shifts"]
  },
  {
    id: "roster-my-swaps",
    category: "Timesheets",
    title: "See your roster and swap a shift",
    where: "Attendance > Roster > My roster",
    when: "You want to know which shifts you work, or to trade a day with a colleague.",
    steps: [
      "Open Attendance > Roster > My roster. My week shows whether the days are published or your usual shifts; Team this week shows your team mates' published days.",
      "To swap, choose Ask to swap on a published day ahead, pick a colleague who has a different shift, optionally a day to take back, add a note and Send request.",
      "Your colleague chooses Agree or Say no. Your manager or HR then approves it, or says why not, under Swap requests.",
      "You can withdraw a request while it is still waiting."
    ],
    notes: "The Roster tab shows when your workspace uses a roster. A swap ends if the day starts or the roster for it changes. You can have one waiting swap for a day. Swaps can be switched off for the workspace.",
    keywords: ["my roster", "my shift", "swap", "shift swap", "exchange shift", "roster", "which shift", "week"]
  }
];

/** True when this article is visible to the given role. Absent `roles` means everyone.
 *  HR, HR_ADMIN and RECRUITER also see every EMPLOYEE article: they carry the EMPLOYEE baseline (they log
 *  time and raise tickets like anyone else, spec S8). The names are inlined rather than taken
 *  from `HR_ROLES`: `index.ts` re-exports this file, so a VALUE import from it would be an ESM cycle. */
export function helpArticleVisible(article: HelpArticle, role: RoleName, modules: readonly HelpModule[] = []): boolean {
  if (article.needs && !modules.includes(article.needs)) return false;
  return (
    !article.roles ||
    article.roles.includes(role) ||
    ((role === "HR" || role === "HR_ADMIN" || role === "RECRUITER") && article.roles.includes("EMPLOYEE"))
  );
}

/** `modules` is what this person has; an article that needs anything else is left out. */
export function visibleHelpArticles(role: RoleName, modules: readonly HelpModule[] = []): HelpArticle[] {
  return HELP_ARTICLES.filter((a) => helpArticleVisible(a, role, modules));
}

/**
 * The one search both surfaces use. Deliberately boring: lower-cased substring scoring with the
 * title worth most, then keywords, then body text. No stemming, no fuzz — an FAQ search that
 * returns something surprising is worse than one that misses a typo, and every term here was
 * chosen to be typed exactly ("SCIM", "SOP", "approve").
 */
export function searchHelpArticles(query: string, role: RoleName, modules: readonly HelpModule[] = []): HelpArticle[] {
  const visible = visibleHelpArticles(role, modules);
  const q = query.trim().toLowerCase();
  if (!q) return visible;

  const terms = q.split(/\s+/).filter((t) => t.length > 1);
  const scored = visible
    .map((a) => {
      const title = a.title.toLowerCase();
      const body = `${a.when} ${a.where} ${a.steps.join(" ")} ${a.notes ?? ""}`.toLowerCase();
      let score = 0;
      for (const t of terms.length ? terms : [q]) {
        if (title.includes(t)) score += 5;
        if (a.keywords.some((k) => k.includes(t))) score += 3;
        if (a.category.toLowerCase().includes(t)) score += 2;
        if (body.includes(t)) score += 1;
      }
      return { a, score };
    })
    .filter((x) => x.score > 0);

  return scored.sort((x, y) => y.score - x.score).map((x) => x.a);
}

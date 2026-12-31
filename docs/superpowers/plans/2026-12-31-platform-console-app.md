# TimeSphere Console: a phone app for the platform team, and the next step for the TimeSphere app

Status: APPROVED by the owner 2026-12-31 (separate app, this order of work, step 0 first). Added by the owner the same day: saved passwords and sign-in by
fingerprint or face on Android and iPhone (step 0b). Mock-up: `.superpowers/tracker/console-app-mocks/index.html`.

## Decision
A separate app, from the same repository. It opens only the platform console (`/platform-admin`), never a workspace, and the TimeSphere app never opens the console.
Reasons: other people, another sign-in (already separate today), another risk (one tap can reach every customer), other alerts. A workspace super admin is a customer
and stays in the TimeSphere app.

## What there is today (read in the code)
- 19 console menu pages plus the page of one workspace. On a phone they are the computer version with a drawer; the phone design does not cover them.
- Five roles with five rights (`platformCapabilities`), checked on the server. Two-person approvals, 24 hours, never for your own request.
- Alerts by email and webhook. There is no "I'm on it", no duty list and no push message for platform admins.
- The Android app has one address per workspace and does not know the console.

## On the phone
| Do | Look only | Computer only |
|---|---|---|
| Overview (as Now), Alerts, Monitoring, Approvals, Organizations, Maintenance, Backups (start one), Sales leads | Revenue, Analytics, Signups, Trial retention (can hold a deletion), Feedback, Platform emails (can resend), Access (own devices) | Plan tiers, Legal rules, Company domains, Settings, templates, asking for a restore or deletion |

## Steps
0. **Workflow check of the TimeSphere app.** Twelve journeys, each through every role in it, on a real phone: first sign-in; punch day; week's timesheet to approval; leave to
   payslip; correction; expense to payment; ticket from report to closed; change with approvals; candidate to first day; review cycle; leaver; new workspace set up by its super admin.
   Written down per journey: taps, dead ends, waiting without a word, wrong wording. Fix what is found. (Found this way on 2026-12-31: a held punch asked for a second press.)
0b. **Saved passwords, fingerprint and face** (TimeSphere app first, the console app reuses it).
   - Today: the fingerprint on the sign-in page is a picture on the button. Nothing in the server, the database or the two apps can check a finger or a face.
   - The limit that decides the design: a passkey inside an app works only for web addresses that are built into the app and that name the app in a file on that address
     (`assetlinks.json`, `apple-app-site-association`). Our app opens the address of any customer, so passkeys alone cannot serve every workspace.
   - **In the app: a key of this phone.** After a normal sign-in the person can switch on "Sign in with fingerprint or face". The phone makes a key pair in its secure hardware
     (Android Keystore, Secure Enclave) that only opens with a strong finger or face check. The server keeps the public half, tied to person, workspace and device. To sign in, the
     server sends a one-time question, the phone signs it, the server checks it. The password is never stored and no finger or face data leaves the phone.
   - **In a browser: a passkey**, bound to the workspace's own address. A second kind of the same record.
   - Rules on the server: single-use question with a short life; bound to workspace and address; ends when the account is disabled, the password changes or the device is removed;
     never a way around SSO-only, LDAP or a required second factor; a list of devices with "Remove"; audit line for add, use, fail, remove; super admin can switch it off.
   - A new finger or face on the phone makes the key useless: sign in with the password once and switch it on again.
   - **Saved passwords:** the fields already carry the right names for password managers. To test in the Android app; on iPhone, saving from inside an app needs the associated address.
   - Opus builds the server part, Opus reviews. The iPhone part can be written but not built without a Mac.
1. **Console screens for the phone** in the web app: Now, Alert, Approvals, Workspaces, one workspace, Business, Me. Graphite and amber, light and dark, 320 to 1023 px. The desktop console
   does not change. The rights stay on the server; the phone hides what a role cannot do.
2. **Server:** "I'm on it" and duty list; push to platform admins through the existing push outbox with a channel of its own and no customer names on a locked phone unless allowed;
   a proof by fingerprint (passkey) that the SERVER checks for maintenance, suspend and the second yes. Opus review: sign-in, rights, two-person rule.
3. **The app:** a second Android flavour and iOS target: own id, icon and name, one fixed address, screenshots blocked, locked at every opening. Not listed in the stores.
4. **TimeSphere app:** answers from the notification; "Where is my request?"; say it, check it, send it; widget with the day bar; undo in place of a question; timesheets without a signal.

## Rules
The second yes never goes through on one tap: hold, then fingerprint. Everything held can also be tapped twice. A push message alone never carries out an action.
Every change on the phone writes the same audit line, with its reason, as on the computer.

## Open for the owner
Name of the app ("TimeSphere Console" is a working title). Who is on duty at night, and after how many minutes the next person is called (proposed: 10).

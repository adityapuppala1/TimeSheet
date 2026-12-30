# Phone apps

Step 2 of mobile, after the [installable web app](2026-12-28-installable-app.md). How to build, sign and publish: [mobile/README.md](../../../mobile/README.md).

**State.** Android: built and tried in an emulator (Android 16). iPhone: written, but **never built or run**, because that needs a Mac.
Single sign-on and push in the app: designed below, not built.

## Goal

One app for every customer. Each customer runs their own server, and the host name is the workspace. So the app asks for the address
once, and then shows that workspace's own web app at its own address. A new version of the web app needs no new version of the phone app.

## Decisions

| Question | Decision | Why |
| --- | --- | --- |
| Place | `mobile/`, with its own `package.json` and lock file | `apps/*` is an npm workspace: it would change the root lock file. CI and Docker leave the folder out |
| Capacitor | 8.7.2 | 9 needs Android platform 37, which was not approved for this machine. 8 is still maintained. Moving to 9: install platform 37, then `npx cap migrate` |
| Two screens, two web views | The start page runs in Capacitor's web view. A workspace runs in a plain web view of its own, **without** Capacitor | A page from a server then can't reach any plugin, whatever happens to that server |
| What a workspace page can reach | One channel that takes a finished file. Given to the chosen origin only, main page only | The web app makes downloads in the page (`blob:`), which a phone's web view can't save by itself |
| Addresses | https only. Plain http in a debug build only, and there only from this phone and private network addresses. No user name, no strange characters, no short forms of IP addresses | `mobile/rules/cases.json` holds the cases. Android and iPhone tests read the same file |
| Leaving the workspace | The origin (scheme, host, port) must be the same. Other web links open in the browser, `mailto:` and `tel:` in their apps, everything else nowhere | |
| Files | One at a time, at most 200 MB, at most half of the free space, at most 10 in a minute. "Cancel" and "Save" delete the app's copy. "Open" keeps it for an hour, because the other app may read it later. An iPhone's sheet does not say what was chosen, so there it also stays for the hour after saving | The largest file a workspace takes itself has 50 MB. A payslip must not lie about |
| Camera and location | Asked for each workspace, once. The answer is kept with its address, can be changed in the list, and goes with the workspace. An iPhone's web view asks by itself | The phone's own question is about the whole app: a yes for one workspace would hold for all |
| Three Android builds | `debug`, `forTesters` (a release with its own id, signed with a debug key) and `release` | Testers get the rules of a release, not those of a developer |
| "Remember me" | Not ticked: signed out after the person leaves the app: back out of it, closed in the list of open apps, or the phone turned off. "Change workspace", the home button, and Android ending the app for memory are not leaving. Ticked: stays signed in as in the browser | A web view would otherwise keep session cookies for ever. The app writes down which of its entries in the list of open apps belongs to the session, so another app that starts this one can't sign anybody out |
| Capacitor's cookie plugin | Off (`capacitor.config.json`) | It is always on otherwise. It changes the cookies of the whole app: one workspace's server could put cookies into another, and "Change workspace" signed everybody out |
| Web app inside the app | It knows the app by `TimeSphereApp/<version>` in the browser's name. It then offers no push switch and no "install", and links to the list of workspaces | Nothing is offered that can't work. The name gives no rights |

## Threats

| Threat | Answer |
| --- | --- |
| A wrong or hostile server | It gets a web view and nothing else: no plugin, no files of the phone, camera and location only after the person's yes for this workspace. The address is always one the person typed |
| One workspace's server reaches into another | Cookies are kept by the web view alone, which holds each to its own site. The check of an address sends and stores none; a download sends those of its own address and stores none |
| A page sends the person to another site inside the app, to steal a password | Checked for links, redirects and sent forms. The other site opens in the browser, where its address is visible. One way can't be stopped beforehand on Android: the server answers a sent form with "307, send it there instead". The web view asks nobody, so the request leaves; but that server had the data already. The page that comes back is never shown, can't open a window of its own, gets nothing from the app, and the app goes back to the workspace. A form for a new window is refused before anything is sent |
| A page fills the phone, or covers the screen with questions | The limits for files above. While the app asks about one file it takes no other. A question goes when its page does, and can't be answered in its first half second, so a tap meant for the page does not count |
| A page tries to crash the app | Messages that are not text, broken or endless JSON, and very long names, types and addresses are refused |
| Another app puts itself into this app's place, or over it | No shared task (`taskAffinity`). Touches through something drawn over the start page or over a permission question do nothing. The list of open apps shows no picture of the app (Android 13 and newer) |
| Somebody else reads the phone's log | What pages write to the console is not in it, except in a debug build |
| Somebody listens on the network | No plain http, no mixed content. A certificate the phone does not trust is refused, with no way round it. The exception for test servers exists only in the source folder of debug builds, and holds only for this phone and private network addresses |
| A copy or backup of the phone | Android: no backup and no transfer to a new phone. iPhone: the web data is marked as not for backup. Web view debugging is off in release builds |
| Other apps on the phone | Only the start screen can be opened from outside, and it takes no address. Files are lent one at a time, when the person chooses "Open", and deleted an hour later, at the next file or start. Removing a workspace deletes all files and photos at once |
| A build tool that was changed on the way | The Gradle download is checked against the sum gradle.org gives (`distributionSha256Sum`) |
| A file name made to deceive | Path parts, control characters and characters that turn the direction of text are removed |

## Not possible: links in mails open the app

Android and iPhones open a link in an app only if the host is written in the app's package **and** that host confirms the app. The hosts
of the customers are not known when the app is built. Links in mails open in the browser. An app built for one customer could do it.

## Single sign-on (needs a server change)

Google and others refuse sign-in inside a web view, so it must happen in the phone's browser. Today the end of the sign-in
(`finishSsoLogin`, `apps/api/src/controllers/sso.controller.ts`) sets the cookie in the browser that did it, or gives a one-time code to
`<workspace>/sso/handoff`. In both cases the browser is signed in and the app is not. Until this is built, the app says so and offers the browser.

1. The app makes a random secret of 32 bytes, keeps it in memory, and opens the system browser (Custom Tab, `ASWebAuthenticationSession`)
   at `/api/auth/sso/:provider/start?app=1&challenge=<SHA-256 of the secret>`.
2. The server carries the challenge in its signed state, through the provider and back. SAML carries it the same way.
3. At the end the server sets **no cookie**. It always writes a handoff row (as today: 60 seconds, once, hashed, bound to the workspace),
   with the challenge in it, and redirects to the fixed address `app.timesphere.mobile://sso?code=...`, never to one from the request.
4. The app opens it only while it waits for one. A small page of the workspace sends code and secret to `POST /api/auth/sso/app-handoff`.
   The server compares the hash, and sets the cookie in the app's web view.
5. The ordinary handoff refuses a code with a challenge, and the new one refuses a code without.

So another app that catches the address has a code without the secret. A code from somebody else's sign-in does not fit the secret of this
phone, so nobody can be signed in to a stranger's account. Second step, blocked accounts and workspace rules stay where they are, on the
server. Work: one column, one endpoint, two parameters, a small page, tests, a security review; then a new version of the app.

## Push (needs the owner's accounts)

Web push does not exist in these web views. Needed:

- **Google:** a Firebase project with the app `app.timesphere.mobile`; its `google-services.json` for the build, and a service account key
  for sending. **Apple:** the paid developer account, a push key (`.p8`) with its key id and team id, and the push capability on the app.
- **Who sends?** Each customer runs their own server, and these keys belong to the publisher of the app. They can't be given to customers.
  So either the owner runs a small relay that holds the keys and passes on a push without content, or each customer builds their own app.
  This is a decision for the owner, because a relay is a service to run and sees device addresses.
- **In the code:** a second value for `PushDevice.channel` and a sender beside `web-channel.ts`; the rules for who gets what stay. In the
  app: the push library, the question to the person, and a way for the workspace page to hand over the device's address. That is a second
  thing a remote page can reach, so it needs its own review. The privacy answers of the stores change too.

## Tried, and not tried

In the emulator (Android 16, 360 and 320 px wide), debug build, against a test server with a self-signed certificate: wrong addresses, password
and second step, "Remember me" ticked and not, the app killed while open, downloads opened and saved, a PDF inside a page, a photo and a chosen
picture sent to the server, camera and location questions, links and forms to other sites, back button, no connection, light and dark, two
workspaces and removing one. A release build refused the self-signed certificate.

After a security review, with a small fake server, in the debug and the tester build: a bad certificate of a real name refused also in debug; a
form sent on with 307 to another site (nothing of that site on the screen, no window of its own); a form to another site in a new window (nothing
sent); the camera and location questions for two workspaces, remembered, changed and forgotten; files after Cancel, Save, Open and removal; a file
without end, one of 300 MB, and 30 in a row; the console in the log; the app's place among the open apps.

After a second review, with two fake servers as two workspaces: cookies planted by the address check and by a download; the sign-in without "Remember
me" after "Change workspace", the home button, back, closing the app in the list, Android ending it, and another app starting it; messages made to
crash the app; files left behind, a file being saved and a photo being taken when Android ends the app; the location question when its page goes, and
a double tap on it. The tester build: start, address, page with a password field and a download. Its certificate came from a test authority put on the
emulator, and the emulator's web view was told to take that one key, because it wants certificates of public authorities to be in the public logs.

Not tried: a real phone; older Android versions (the app allows 7 and newer, but the web app needs a web view of version 111 or newer, and the
start page says so); a server with a public certificate and the production content policy; a stored upload (the test server had no virus scanner
and refused it after receiving it); the face check from start to end; another app drawing over this one; everything on iPhone. That web view debugging is off in a release build
was read in the code, not seen: the test phone switches it on for every app.

## Found on the way

- The supplied web server (`apps/web/nginx.conf.template`) used to forbid the location on its own pages, in every browser and in the app. That is
  corrected. A workspace whose own proxy still sends `Permissions-Policy: geolocation=()` gets no location.
- Removing a workspace signs out others on the same server name or a sister address (a.example.com and b.example.com) too, because the web view
  can delete cookies only for a whole site. The app says so before it removes one.
- A company's own certificate authority is not accepted, even if it is installed on the phone. Such a workspace needs a public certificate.

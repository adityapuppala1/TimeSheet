# Store texts (draft)

> **Audience:** the owner · **Type:** draft. Check every line before you publish it. You answer to Google and Apple for these answers.

## Name

TimeSphere

## Short description (80 characters at most) and Apple subtitle (30 at most)

- Google: `Your company's TimeSphere workspace: time, leave, projects and HR on your phone.`
- Apple: `Time, leave, projects and HR`

## Full description

TimeSphere brings your company's workspace to your phone.

You need a TimeSphere workspace: your company runs it on its own server and gives you an account. Enter the address of your workspace once, sign in, and you are there.

What you can do depends on what your company uses and on your role:

- Fill in your timesheet and punch in and out
- Ask for leave and see your balance
- Work on tickets and projects
- Open payslips and HR documents, and save them on your phone
- Take a photo of a receipt or a document and upload it
- Use more than one workspace
- See your shift, your punch and the leave you have left in a widget on your home screen (Android)

Your data stays between your phone and your company's server. The app has no advertising and no tracking.

Good to know: single sign-on and push notifications are not in the app yet. Sign in with your email and password.

## Details

| | |
| --- | --- |
| Category | Business |
| Price | Free, no purchases in the app |
| Age | Business app, no content of its own. Answer the questionnaires with "no", except where people can write to each other (chat, comments): "yes" |
| Privacy policy | **Owner:** a public address is needed |
| Support | **Owner:** a public address or mailbox is needed |
| For the reviewer | **Owner:** the address of a test workspace, an account without two-factor sign-in, and one line: "The app is the front end of a self-hosted system. Enter the address above on the first screen." |
| Pictures | **Owner:** take them from a test workspace with invented names |

## Privacy answers (draft)

What the code does:

- The app sends data to one place only: the workspace whose address the person entered. That server belongs to the person's company.
- The app has no analytics, no advertising, no crash reporting and no other service. The publisher receives nothing. The workspace's server may ask a weather service for a forecast; see Location below.
- On the phone it keeps the addresses of the workspaces and whether each may use the camera and the location (on an iPhone the web view keeps the latter). The web view keeps the sign-in and the web app's settings.
- Whoever signs in with a fingerprint or face has a key for that workspace in the phone's secure hardware, and beside it the **name** of the person, the number of the workspace and the number of the key. The app never sees the finger or the face.
- Whoever puts the Android widget on the home screen and switches it on has one more record on the phone: today's shift or "day off", the times of the punches, and up to three kinds of leave with the days left. No name, no address of the workspace, no reason for a day off. Everybody who sees the home screen can read it; it is not offered for the lock screen. The app deletes it when the day is over, at sign-out, when the workspace is removed or another one is opened, when the switch goes off, and when the widget is removed. The widget itself sends nothing and asks no server.
- Nothing of this is backed up. Android: backups are off for the whole app. iPhone: these folders are marked as not for backups, and the key can't leave the phone.
- The start page says the same to the person, under "Privacy" (`www/index.html`). Change both together.
- A downloaded file waits in the app's own folder until the person decides. "Cancel" and "Save" delete the app's copy. After "Open" it stays for about an hour, so that the other app can read it; it is deleted at the next download or start after that. On an iPhone it stays as long after saving, too. Removing a workspace deletes them all.
- A photo taken for an upload waits in the app's own folder: on Android until the person leaves the workspace; on an iPhone the web view decides, at the latest until a workspace is removed.
- Everything is sent encrypted.
- What the workspace itself holds, and for how long: [PRIVACY_AND_COMPLIANCE.md](../../docs/PRIVACY_AND_COMPLIANCE.md).

**Google, data safety.** Google counts data that leaves the phone as "collected", whoever receives it. So the careful answer is:

| Question | Draft answer |
| --- | --- |
| Does the app collect or share data? | Collects: yes. Shares: no |
| Personal info (name, email, employee data) | Yes. For the app's functions and account management |
| Financial info (payslips, bank account, if the company uses them) | Yes. App functions |
| Location, rough and exact | Yes, optional. Only when the person punches in or sets a work site, and for the weather on Home: where the workspace shows the weather, Home asks for the location when it opens, and it is used only with a yes. For the weather, the app sends a position rounded to about 1 km to the workspace's server, which asks a weather service (the Norwegian Meteorological Institute, or Open-Meteo on servers with a paid plan) about the area around it (about 11 km), without a name; without a position it passes the internet address to GeoJS for a rough city. **Owner:** check with your counsel whether that is "shared" |
| Photos, files and documents | Yes, optional. Those the person uploads |
| Messages (chat and comments) | Yes. App functions |
| Face check picture | Yes, optional, if the company switched it on. **Owner:** check with your counsel, it is biometric data |
| Health info (a doctor's note for sick leave, for example) | **Owner:** decide with your counsel |
| Encrypted on the way? | Yes |
| Can people ask for deletion? | Yes, from their company, which runs the server. **Owner:** Google wants a web address that explains this |

**Apple, app privacy.** The careful answer is the same as for Google: what goes to the workspace counts as collected. So the answer is **not** "Data not collected". Everything
below is linked to the person, not used for tracking, and for one purpose: App Functionality. `ios/App/App/PrivacyInfo.xcprivacy` says exactly this list. Change both together.

| In App Store Connect | What it is here | In the file (`NSPrivacyCollectedDataType...`) |
| --- | --- | --- |
| Name, Email Address | The account | `Name`, `EmailAddress` |
| Payment Info | Bank account for the salary, if the company uses it | `PaymentInfo` |
| Other Financial Info | Payslips, salary | `OtherFinancialInfo` |
| Precise Location, Coarse Location | Only when the person punches in or sets a work site, and for the weather: Home asks when it opens if the workspace shows the weather, and only a yes is used | `PreciseLocation`, `CoarseLocation` |
| Sensitive Info | The picture of the face check (biometric), if the company switched it on | `SensitiveInfo` |
| Emails or Text Messages | Chat | `EmailsOrTextMessages` |
| Photos or Videos | Photos the person uploads | `PhotosorVideos` |
| Other User Content | Files, documents and comments | `OtherUserContent` |
| Other Data Types | Employee data: working time, leave and the rest of the HR record | `OtherDataTypes` |

**Owner:** you confirm these answers; nobody else can. Decide in particular:

- Health (a doctor's note for sick leave): not in the list and not in the file. If your counsel says yes, add `Health` to both.
- Phone number, home address and user ID: part of the HR record, here under "Other Data Types". If you want to name them on their own, add `PhoneNumber`, `PhysicalAddress` and `UserID` to both.
- If customers only ever run their own servers and you receive nothing, your counsel may find a shorter answer right. Then shorten both.

**Permissions, and why**

| Permission | Why |
| --- | --- |
| Fingerprint or face | To sign in, if the person switches it on |
| Internet | To reach the workspace |
| Camera | A photo to upload, and the face check. Asked when first used, and for the face check by each workspace on its own |
| Location | Where somebody punches in, to set a work site, and for the weather on Home: Home asks when it opens if the workspace shows the weather (rounded to about 1 km). Each workspace asks on its own; the person can refuse |
| Photos, add only (iPhone) | To save a downloaded picture |

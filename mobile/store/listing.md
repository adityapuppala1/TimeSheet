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
- On the phone it keeps the addresses of the workspaces and whether each may use the camera and the location. The web view keeps the sign-in and the web app's settings. Nothing of this is backed up.
- A downloaded file waits in the app's own folder until the person decides. "Cancel" and "Save" delete the app's copy. After "Open" it stays for about an hour, so that the other app can read it; it is deleted at the next download or start after that. On an iPhone it stays as long after saving, too. Removing a workspace deletes them all.
- Everything is sent encrypted.
- What the workspace itself holds, and for how long: [PRIVACY_AND_COMPLIANCE.md](../../docs/PRIVACY_AND_COMPLIANCE.md).

**Google, data safety.** Google counts data that leaves the phone as "collected", whoever receives it. So the careful answer is:

| Question | Draft answer |
| --- | --- |
| Does the app collect or share data? | Collects: yes. Shares: no |
| Personal info (name, email, employee data) | Yes. For the app's functions and account management |
| Financial info (payslips, bank account, if the company uses them) | Yes. App functions |
| Location, rough and exact | Yes, optional. Only when the person punches in, sets a work site or asks for the weather where they are, and says yes. For the weather, the workspace's server passes a position rounded to about 11 km, without a name, to MET Norway. **Owner:** check with your counsel whether that is "shared" |
| Photos, files and documents | Yes, optional. Those the person uploads |
| Messages (chat and comments) | Yes. App functions |
| Face check picture | Yes, optional, if the company switched it on. **Owner:** check with your counsel, it is biometric data |
| Health info (a doctor's note for sick leave, for example) | **Owner:** decide with your counsel |
| Encrypted on the way? | Yes |
| Can people ask for deletion? | Yes, from their company, which runs the server. **Owner:** Google wants a web address that explains this |

**Apple, app privacy.** Apple asks what "you or your partners" collect. The publisher receives nothing, so "Data not collected" may be
right when customers run their own servers. It is **not** right if the owner also runs workspaces for customers. Then give the same list as
above, linked to the person, not used for tracking. **Owner:** decide this, and set `ios/App/App/PrivacyInfo.xcprivacy` to match.

**Permissions, and why**

| Permission | Why |
| --- | --- |
| Internet | To reach the workspace |
| Camera | A photo to upload, and the face check. Asked when first used, and for the face check by each workspace on its own |
| Location | Where somebody punches in, to set a work site, and for the weather on Home if the person chooses it (rounded to about 11 km). Asked when first used, by each workspace on its own |
| Photos, add only (iPhone) | To save a downloaded picture |

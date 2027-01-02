# TimeSphere phone apps

> **Audience:** whoever builds and publishes the apps · **Type:** how-to · Index: [docs/README.md](../docs/README.md)

One app for all workspaces. It asks for the address of a workspace and then shows that workspace's own web app. Why it is made this way,
what it protects against, and what is missing: [the plan](../docs/superpowers/plans/2026-12-29-phone-apps.md).

**State.** Android is built and was tried in an emulator, not yet on a real phone. **The iPhone app has never been built or run.** Nothing is published.

| Not in the app yet | What people do instead |
| --- | --- |
| Single sign-on | Sign in with email and password, or use the browser |
| Push notifications | Install the web app from the browser, which has them |
| The home-screen widget on an iPhone | Nothing. It needs a Mac to build; see "Home-screen widget" |
| Links in mails opening the app | They open in the browser. For servers the app does not know in advance this is not possible |
| Certificates of a company's own authority | The workspace needs a public certificate |

## What is where

| Folder | What |
| --- | --- |
| `www/` | The start page |
| `native/files.js` | Runs in a workspace's page and hands downloads to the app. Used by both apps |
| `rules/cases.json` | Which addresses are accepted, and what may open where. The tests of both apps read it |
| `rules/widget-cases.json` | What the widget may show and until when, and what is refused. The tests of both apps and of the web app read it |
| `capacitor.config.json` | Settings of the start page's web view. Leave `CapacitorCookies` disabled: it would mix the cookies of the workspaces. `npx cap sync` copies the file into both apps |
| `android/`, `ios/` | The two apps |
| `store/` | Texts for the stores, in draft |

**Version.** It is the one in `VERSION` at the top of the repository, for both apps. The stores also want a number that grows with each upload: 9.0.1 has 9000100, and the last two
digits are free for a second upload of the same version. Each part of the version and the build number go up to 99.

| | First upload of a version | The next one, up to 99 |
| --- | --- | --- |
| Android | nothing to do | `./gradlew bundleRelease -PbuildNumber=1` |
| iPhone | `npm run ios:version` | `npm run ios:version -- 1` |
| Both, on a build machine | | `MOBILE_BUILD_NUMBER=1` in the environment |

## What you must have

- A **Google Play** developer account and an **Apple** Developer Program membership. Both cost money and check who you are.
- **Your own signing key for Android**, kept outside this repository, with a copy in a safe place. Apple's certificates are made by Xcode.
- For an iPhone build: a Mac with Xcode 26 or newer, or a cloud service with Macs.
- A public page with your privacy policy, and a test workspace with a test account. Both stores ask for them.

The app id is `app.timesphere.mobile`. After the first upload to a store it can never change.

## Android

Needs Node 22, JDK 21, and the Android SDK with platform 36 and build-tools 36.0.0. Set `JAVA_HOME` and `ANDROID_HOME`.

```
cd mobile
npm ci
npx cap sync android
cd android
./gradlew testDebugUnitTest lintRelease
./gradlew assembleDebug                    # app/build/outputs/apk/debug/app-debug.apk
./gradlew assembleForTesters               # app/build/outputs/apk/forTesters/app-forTesters.apk
./gradlew bundleRelease assembleRelease    # unsigned, in app/build/outputs
cd ..
npm run check:store                        # see "Check before an upload"
```

| Build | For | Rules |
| --- | --- | --- |
| `debug` | The person who works on the app | Takes plain http and a certificate the phone does not trust, but only from `localhost`, `127.0.0.1` and private network addresses (10.x, 172.16-31.x, 192.168.x). A server with a real name needs a good certificate here too. Web view debugging is on, and what pages write to the console is in the phone's log |
| `forTesters` | Testers | The rules of a release. Its own id (`app.timesphere.mobile.tester`) and name, "TimeSphere (test)", so it can stand beside the app from the store. Signed with the debug key of the computer that built it: install an update from the same computer, or remove the app first |
| `release` | The stores | Unsigned until you sign it |

Never give a debug build to employees, and never put a tester build in a store.

**Sign.** Make the key once, in a folder outside the repository:

```
keytool -genkeypair -v -keystore <folder>/timesphere-upload.jks -alias upload -keyalg RSA -keysize 4096 -validity 10000
```

Then sign the bundle for each version. `jarsigner` asks for the password; don't write it in a script:

```
jarsigner -keystore <folder>/timesphere-upload.jks app/build/outputs/bundle/release/app-release.aab upload
```

For an APK that you give out yourself, use the SDK's `zipalign -P 16 4 in.apk out.apk`, then `apksigner sign --ks <folder>/timesphere-upload.jks out.apk`.

**Publish.** In the Play Console make the app, turn on Play App Signing, and upload the signed bundle to **internal testing** first. Fill in
the texts and the data safety form from [store/](store/listing.md). Try it on real phones, then ask for production. New personal accounts
must first run a closed test; the console says how long and with how many people.

## Home-screen widget

"My day" shows today's shift or "Day off", the punch, up to three leave balances, and a button that **opens** the app where the person punches in or out. It never punches by
itself, because a punch can need a face, a place or a reason.

| Question | Answer |
| --- | --- |
| Where does it get the day? | From the page of the workspace, while the app is open (`apps/web/src/lib/home-widget.ts` to `DayBridge.java`). It has no sign-in and asks no server, so a punch made elsewhere shows after the app was opened |
| Who switches it on? | Each person for this phone: Profile, **Home-screen widget**. Off at first |
| What is checked? | Only the workspace's own origin in its main frame is heard. `rules/DayRecord.java` checks every part and keeps nothing it does not know |
| When is the record deleted? | At sign-out (also when the server ended the sign-in: at the latest when the app is opened next), when the day is over in the person's own time zone, when another workspace is opened or this one is removed, when the switch goes off, and with the last widget |
| After midnight? | An alarm within ten minutes that does not wake the phone. A night shift is shown until the middle of the free time after it, as on the server |
| Two workspaces? | The one opened last |
| Little room, or large letters? | `DayWidget` adds up what fits: the button first, then the punch, the shift, the date and the leave. After the letter size of the phone was changed it is right again when the app was open once |

**iPhone: not there.** `DayRecord.swift` has the same rules and the same cases, never run (no Mac). Still to do there: a WidgetKit extension with its own id (`app.timesphere.mobile.widget`), an App Group in
the owner's Apple account for the app and the extension, the `timesphereWidget` message handler in `WorkspaceViewController.swift` (main frame, own origin, `Kept` must forget the record in the cases
above), one timeline entry for now and one at `endsAt`, and a link to the punch that starts like the icon. The web app shows its switch when it finds the bridge; `bridge()` in `home-widget.ts` must learn the iPhone's.

## iPhone (unbuilt and untested)

The project was made on Windows. Expect to correct small things at the first build. On a Mac:

1. `cd mobile && npm ci && npm run ios:version && npx cap sync ios`
2. `cd ios/App/WorkspaceRules && swift test`. This checks the address and navigation rules without a phone.
3. Open `mobile/ios/App/App.xcodeproj` in Xcode and let it load the packages. Under **Signing & Capabilities** choose your team.
4. Run it in a simulator, then on a real iPhone. Go through the list below.
5. **Product > Archive**, then **Distribute App > App Store Connect**. Try it with TestFlight before you send it for review.

Without a Mac, use a cloud service with macOS (for example GitHub Actions `macos` machines, Codemagic or Xcode Cloud) and the same steps. The archive step is:

```
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Release -destination "generic/platform=iOS" \
  -archivePath build/App.xcarchive -allowProvisioningUpdates archive
```

Keep the signing files in the service's secret store. Look especially at these, which could not be tried: downloads (`WorkspaceViewController.swift`,
and that nothing stays in the app's temporary folder after the sheet is closed), the cover in the list of open apps (`SceneDelegate.swift`), that a link outside opens after a tap and a page can't do it alone, the camera question for each workspace, dark mode, and whether removing a workspace also ends its sign-in. Apple may ask why this is an app and not a website
(guideline 4.2): name the camera, the files and the several workspaces, and give the reviewer a test account.

## Check before an upload

`npm run check:store` (in `mobile/`) needs no network and takes seconds. It reads the source, the last release build's manifest and, if they are there, the release and
tester APKs, and fails when it finds one of these:

- a release that can be debugged, allows unencrypted connections or backups, or takes a certificate the phone does not trust
- a part of the app open to other apps, other than the start screen and AndroidX's own `ProfileInstallReceiver` (only the phone's own tools may call that one)
- the right to exact alarms, or a `PendingIntent` that another app can change
- a target version below 36, or a version number that does not match `VERSION` in the Xcode project or a build
- a system function in the Swift code that Apple wants a reason for and that `PrivacyInfo.xcprivacy` does not name, or a kind of data there that `store/listing.md` does not have
- something that looks like a password, a key or a signing file

To look into an APK it needs `ANDROID_HOME`; without it, it says that it left that out. An APK from before a change of `VERSION` fails: build it again. It is no
replacement for the list below.

## Try before each release

A wrong address; sign-in with password and second step; close the app and open it again, with and without "Remember me"; "Change workspace" (hold the icon), which signs nobody out; upload a file and
a photo; download a PDF and an export, open, save and cancel them; a link to another website; the back button; flight mode and "Try again"; dark
mode; the widget (small, wide, large letters, dark, after midnight, after signing out) and its button with the app closed, open and signed out; the keyboard over a long form; a second workspace, and removing one; camera and location, which each workspace has to ask for again, and changing the answer under "Permissions" in the list; "Privacy" on the start page.

Also: the picture in the list of open apps shows no page of a workspace (try a phone with Android 12 or older too: there it depends on the phone), and a screenshot of a page still works; the picture is gone when you
come back; a mail address, a phone number and a link to another website open at once after a tap, and the payment page of the plan settings too, or after one question.

## Updating

- **Capacitor 9** needs Android platform 37: install it, run `npx cap migrate`, and go through the list above.
- Google asks every year for a newer target version (`android/variables.gradle`).
- **Gradle:** change `distributionUrl` and `distributionSha256Sum` together. The sum is at the address of the zip with `.sha256` after it.
- `npm run icons` makes the icons again from the web app's icon. It uses the packages of the repository's root (`npm ci` there first).

# Phone design: the polish round

Approved 2026-12-31. Builds on `2026-12-31-phone-design.md`; where the two differ, this one holds. Mock-ups (outside git):
`.superpowers/tracker/mobile-polish/ideas-src.html` (main reference: open `ideas.html`) and `src.html` (`samples.html`).

## Rules for every part

- Only inside the phone design: `usePhoneFrame()`, or CSS under `html[data-look]`. Desktop, and a phone with the design off, stay exactly as they are.
- Same rights, data and API calls as today. No new endpoint, migration or npm package, except those of part D.
- Movement: `transform` and `opacity` only, none under `prefers-reduced-motion`, nothing that plays by itself for more than 5 seconds, nothing the person has to wait for. Canvas scenes go through `lib/render-loop.ts`.
- Vibration only through `buzz()` in `lib/phone-motion.ts`.
- Whatever can be swiped, dragged or held can also be tapped, and works with a keyboard and a screen reader. Text contrast 4.5:1. Touch targets 44px. Fits 320 to 1023px.
- The look is called "Professional" and "Classic" in the app, as before.

## A. Home

1. Sky header, both looks, over the exact day bar; the sun stands above the "now" line, on the bar's own scale. Classic: hills and sun, colours by the hour. Professional: horizon and amber sun. No punch day: the sky without the bar.
2. Hold to punch in and out (0.6 s fill). A tap, Enter or a screen reader's press asks "Tap again to confirm". The punch itself goes through the gate and calls of today.
3. The person's face opens the "Look of the app" sheet; the change spreads from the finger. Hidden when the workspace has fixed the look.
4. "Next up": what the Home already loads, as one line in time order. No new request to the server.
5. Hours and week bars move when a figure changes, not when the page opens.
6. Festival skies (Diwali lanterns, Holi colours, a plain greeting for other holidays) from the person's own holiday calendar, if Home can read it with an existing call.

## B. Moving around

1. Sliding between pages: Android short slide and fade 250 ms, iPhone full slide 380 ms; back goes the other way; the bottom menu changes at once.
2. The iPhone menu bar gets smaller while scrolling down.
3. Pull down to refresh, with the small globe turning. Refetches what the page shows.
4. Swipe right to approve in the lists of waiting approvals. Only where approving is one tap today; declining always opens its form. Replaces "no swipe" in the first plan. Buttons stay.
5. A "Vibration" switch in the profile's look sheet, shown only where the phone can vibrate; `buzz()` after punch, save, send, approve, and on a form with errors.

## C. Objects, welcome and lists

1. The original dotted globe of the landing page, without its demo sites, as `components/phone/globe/PhoneGlobe`. Used in the welcome, on the phone sign-in page, and small in B3. The landing page does not change.
2. Eight 3D objects in CSS and SVG (`components/phone/objects`), tilting with the finger.
3. Pictures or objects on empty pages, through `components/ui/empty-state.tsx`.
4. Good news acted out once: leave approved, payslip ready, ticket closed, week sent, work anniversary.
5. Welcome: hills, the globe inside the 3D day ring, a greeting; at most once a day per person, one tap skips it. The very first time it also offers the two looks.
6. Phone cards for the lists still drawn as wide tables: `PerfCycle`, `PracticeUpdate`, the table in `Dashboard`, and the platform admin's `console-ui` table (below 640px; the console has no phone frame).
7. The globe also stands on the starting screen and the offline state. Small uses are a still picture; never two running globes on one page.

## D. Office weather

Off by default, a switch for each workspace. Our server asks MET Norway (free, licence allows business use, credit needed: "Data from MET Norway"). The
operator sets `WEATHER_CONTACT`; without it there is no weather. Nothing older than 6 hours is shown. The note says only what helps: rain when the shift ends,
heat, storm, at the place whose weather is shown.

Whose weather (changed by the owner on 2026-12-31; it was the office's only): the phone's place if the person chose that, else their work site, else the
office's position from the settings, else none.

- Home offers it as one small line, "Show the weather where you are". Only that tap opens the phone's question about the location. The look sheet and the
  profile have the choice "Weather for: Where I am / My office / Off". It is kept on the phone. Refused: the office, and no further question.
- Rough position only, asked while Home is open, at most once an hour. Rounded on the phone to about 11 km, sent in the body of a POST, rounded again on
  the server. Never in a database, a log, an audit entry or with a person's id; nothing to do with attendance.
- The office's position is rounded to about a kilometre. Six new places in an hour for each person.

## Light and fast

No new library. Globe, objects, welcome, weather and festival drawings load when needed, after the first paint of Home. A tap shows something within 100 ms at
4x CPU slowdown. Sizes and times are measured before and after.

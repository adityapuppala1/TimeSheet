# Welcome moments on the phone Home

Asked for by the owner on 2027-01-01. Two kinds: a person's own day (birthday, work anniversary) and the
public holidays of the workspace's own holiday calendar. Admins switch both on or off.

## Rules
- Phone design only. Plays once per day and device, can be skipped, then a still picture stays on Home.
- Holidays come ONLY from the holiday calendar that applies to the person (explicit > scoped > default,
  as the attendance module decides it). An optional holiday counts only for people who took it.
- Own day AND holiday on one day: the celebration first, then the holiday's wish. Home then rests on the
  celebration, with the holiday's wish as a line under it.
- Solemn days (Good Friday, Muharram, Martyrs' Day, a day of mourning) get a quiet picture and plain
  words: no confetti, no "Happy". No gods, no faces of holy or real people, no flags being altered or
  written on; objects only (lamps, kites, pots, flowers, stars, crescents, trees).
- AI never writes code, markup or pictures. It fills in a RECIPE from fixed lists; the server checks it
  and the app draws it. A new AI design is a DRAFT until an admin presses "Use this design".

## Contract: packages/shared/src/welcome-moments.ts (server agent writes it first)
- WELCOME_SCENES: night-lamps, morning-field, winter-night, city-midnight, courtyard, sea-dawn, garden,
  parade, moon-night, quiet-dawn (ids; the web agent draws each).
- WELCOME_MOTIFS: diya, rangoli, lantern, firework, kite, pongal-pot, sugarcane, colour-powder, pichkari,
  tree, star, snow, gift, bell, clock, year-number, tricolour-ribbon, spinning-wheel, crescent, mosque-lamp,
  marigold, mango-leaves, flower-carpet, boat, rakhi, flute-feather, butter-pot, modak, drum, bow,
  lotus, candle, olive-branch, book, gear, wheat, globe, balloon, confetti.
- WELCOME_MOTIONS: rise, fall, drift, glow, burst, spin, still.
- WELCOME_PALETTES: about 16 named ones, each five colours with the ink that reads on it.
- HolidayRecipe { scene, palette, motifs[1..3], motion, tone: festive|calm|solemn, greeting <= 60, line <= 120 }
  with one strict checker used by server and web. Solemn forces motion still/glow/drift and no confetti,
  firework, balloon. Text is plain: no markup, no links.
- BUILT_IN_HOLIDAYS: key, names and spellings (Diwali/Deepavali, Sankranti/Pongal/Makar Sankranti/Lohri/Bihu,
  Christmas, New Year, Republic Day, Independence Day, Gandhi Jayanti, Holi, Ugadi/Gudi Padwa, Ram Navami,
  Mahavir Jayanti, Good Friday, Easter, Ambedkar Jayanti, Vishu/Baisakhi/Tamil New Year, May Day, Buddha
  Purnima, Eid al-Fitr, Eid al-Adha/Bakrid, Muharram, Milad, Raksha Bandhan, Janmashtami, Ganesh Chaturthi,
  Onam, Bathukamma, Navratri, Dussehra/Ayudha Puja, Guru Nanak Jayanti, Maha Shivaratri, Karva Chauth is NOT
  one, Telangana Formation Day, Maharashtra Day, Kannada Rajyotsava, Labour Day, generic) and a recipe each.
  builtInFor(name) ignores case, punctuation, "holiday", years, and short spelling differences.
- {year} in a greeting becomes the year of the holiday: "Happy New Year 2027".

## Server
- Migration 20270421100000_welcome_moments (additive): AttendanceSettings ownDayWelcomeEnabled and
  holidayWelcomeEnabled, both default true (own day also needs celebrationsEnabled and no opt-out); table
  HolidayWelcome { id, key unique, title, enabled, source BUILT_IN|AI|ADMIN, liveRecipe Json?, draftRecipe
  Json?, updatedById, createdAt, updatedAt }.
- GET today's answer for a person: { own: [...], holiday: null | { key, name, date, recipe } } (extends the
  my-day endpoint; holiday part also without own day).
- Admin list (whoever manages the holiday calendar settings today): every holiday name of this and the next
  year in any calendar, with its design, source, enabled and "no design of its own yet".
- Admin: set enabled, edit words/palette/scene/motifs, put back the built-in, "Create with AI" for one
  holiday (optional wish in words, up to 200 characters), for all without a design (at most 20 a call, in a
  background job or one after another), use or throw away a draft. Audited like other settings.
- AI through the existing ai.service layer and the workspace's own provider key, as its own capability in the
  registry with its switch, budget, log and prompt version, structured output, holiday name treated as data.
  Any failure: a clear message, the built-in or the generic design stays.

## Web
- components/phone/home/welcome-moments/: the scenes, motifs and motions; also used for the preview.
- Settings > People (HR) > Birthdays and anniversaries becomes "Welcome moments on Home": two switches,
  the list of holidays as cards with a small still picture, preview in a phone frame (play again),
  edit sheet, Create with AI, draft compare (now / new), use or throw away. Same board style as other tabs.
- Festival.tsx's small decorations give way on a day with a holiday welcome; the eve keeps its line of text.

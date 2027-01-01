/**
 * Welcome moments on the phone Home: the designs of holidays. A design is a RECIPE, a choice from the fixed lists below plus
 * two short plain texts; the web draws it. Server and web use the same checker, so an unknown value never reaches the screen,
 * whoever wrote it (this file, an admin or AI). Objects only: no gods, no faces, no flags that are changed or written on.
 */

export const WELCOME_SCENES = ["night-lamps", "morning-field", "winter-night", "city-midnight", "courtyard", "sea-dawn", "garden", "parade", "moon-night", "quiet-dawn"] as const;
export type WelcomeScene = (typeof WELCOME_SCENES)[number];

export const WELCOME_MOTIFS = [
  "diya", "rangoli", "lantern", "firework", "kite", "pongal-pot", "sugarcane", "colour-powder", "pichkari", "tree", "star", "snow", "gift", "bell",
  "clock", "year-number", "tricolour-ribbon", "spinning-wheel", "crescent", "mosque-lamp", "marigold", "mango-leaves", "flower-carpet", "boat",
  "rakhi", "flute-feather", "butter-pot", "modak", "drum", "bow", "lotus", "candle", "olive-branch", "book", "gear", "wheat", "globe", "balloon", "confetti", "bel-leaves", "gudi", "hill-fort", "jasmine"
] as const;
export type WelcomeMotif = (typeof WELCOME_MOTIFS)[number];

export const WELCOME_MOTIONS = ["rise", "fall", "drift", "glow", "burst", "spin", "still"] as const;
export type WelcomeMotion = (typeof WELCOME_MOTIONS)[number];

export const WELCOME_TONES = ["festive", "calm", "solemn"] as const;
export type WelcomeTone = (typeof WELCOME_TONES)[number];

export interface WelcomePaletteDef {
  label: string;
  /** [background top, background bottom, accent, accent, accent]. */
  colours: readonly [string, string, string, string, string];
  /** Text colour: at least 4.5:1 on both background colours. */
  ink: string;
}

export const WELCOME_PALETTES = {
  "lamp-gold": { label: "Lamp gold", colours: ["#2A1238", "#5B1F3F", "#F5A524", "#FFD978", "#E4572E"], ink: "#FFF6E3" },
  "harvest-sun": { label: "Harvest sun", colours: ["#FFE9B0", "#FFC869", "#D9480F", "#5C8A1E", "#8A4B12"], ink: "#3D2106" },
  "pine-snow": { label: "Pine and snow", colours: ["#0D2B2A", "#14453D", "#D7263D", "#F4F7F5", "#E8B84A"], ink: "#F6FBF8" },
  "midnight-gold": { label: "Midnight gold", colours: ["#0B1030", "#232A63", "#F3C34B", "#8AB6FF", "#F06FA0"], ink: "#FFFFFF" },
  "tricolour-dawn": { label: "Saffron, white and green", colours: ["#FFF8EE", "#F1F7EC", "#FF8F1F", "#138808", "#1F3A93"], ink: "#1B2440" },
  "colour-play": { label: "Colour play", colours: ["#FFF3FA", "#E9F4FF", "#E6399B", "#19A7CE", "#F7B500"], ink: "#3A1242" },
  "mango-leaf": { label: "Mango leaf", colours: ["#F7FBE4", "#DDEFB4", "#4C8C2B", "#F29F05", "#C8352B"], ink: "#1F3510" },
  "crescent-teal": { label: "Crescent teal", colours: ["#062C36", "#0E4D57", "#F2CF7C", "#7FD1C4", "#FFFFFF"], ink: "#F2FFFC" },
  "marigold-red": { label: "Marigold and red", colours: ["#5A0F1C", "#8A1C25", "#FFA51F", "#FFD65A", "#F7EBD3"], ink: "#FFF4E0" },
  "peacock-blue": { label: "Peacock blue", colours: ["#082A4A", "#0B4A6F", "#1FB5A8", "#F2C14E", "#9AD1F5"], ink: "#F1FAFF" },
  "lotus-pink": { label: "Lotus pink", colours: ["#FFF1F3", "#FBDCE4", "#D6557F", "#7BA05B", "#E9B44C"], ink: "#4A1730" },
  "backwater-green": { label: "Backwater green", colours: ["#E9F8EF", "#BFE6D2", "#0E7C5A", "#F4B41A", "#E85D2A"], ink: "#0C3527" },
  "workshop-steel": { label: "Workshop steel", colours: ["#EEF2F6", "#D3DCE6", "#D1462F", "#2F5D8A", "#F0A202"], ink: "#1D2A38" },
  "spring-garden": { label: "Spring garden", colours: ["#F4FBEF", "#D9F0E3", "#F48FB1", "#F9C74F", "#57A773"], ink: "#1D3A2A" },
  "moon-silver": { label: "Moon silver", colours: ["#171C2C", "#2D3650", "#C9D3E6", "#8FA3C8", "#E9DDB8"], ink: "#F3F6FC" },
  "quiet-grey": { label: "Quiet grey", colours: ["#E9EBEE", "#D5D9DF", "#8C96A3", "#A9A08F", "#F7F7F5"], ink: "#2B3038" }
} as const satisfies Record<string, WelcomePaletteDef>;
export type WelcomePalette = keyof typeof WELCOME_PALETTES;
export const WELCOME_PALETTE_IDS = Object.keys(WELCOME_PALETTES) as WelcomePalette[];

export const WELCOME_TEXT_LIMITS = { greeting: 60, line: 120, motifs: 3, wish: 200 } as const;
/** All that a solemn day may show. A list of what is allowed, so a picture added later is refused until somebody thought of it. */
export const SOLEMN_SCENES: readonly WelcomeScene[] = ["quiet-dawn", "moon-night", "sea-dawn"];
export const SOLEMN_PALETTES: readonly WelcomePalette[] = ["quiet-grey", "moon-silver"];
export const SOLEMN_MOTIFS: readonly WelcomeMotif[] = ["candle", "olive-branch", "diya", "lotus", "jasmine", "book", "spinning-wheel"];
export const SOLEMN_MOTIONS: readonly WelcomeMotion[] = ["still", "glow", "drift"];

export interface HolidayRecipe {
  scene: WelcomeScene;
  palette: WelcomePalette;
  /** One to three different ones; the first is the big one. */
  motifs: WelcomeMotif[];
  motion: WelcomeMotion;
  tone: WelcomeTone;
  /** May hold "{year}", see recipeForDate. */
  greeting: string;
  line: string;
}

/* ------------------------------------------------------------------ *
 * The checker
 * ------------------------------------------------------------------ */

export type RecipeCheck = { ok: true; recipe: HolidayRecipe } | { ok: false; problems: string[] };

const RECIPE_KEYS = ["scene", "palette", "motifs", "motion", "tone", "greeting", "line"];
const MARKUP = /[<>{}[\]\\|`*_#~^]/;
const LINK = /:\/\/|\bwww\.|\bmailto:|@|[\p{L}\p{N}-]\.[a-z]{2,}/iu;
/** Control, invisible and direction characters, pictographs, flags and keycaps. Of the invisible ones only the joiners of Indian scripts (U+200C, U+200D) are allowed. */
const ODD = /[\p{Cc}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Regional_Indicator}\u20E3]|(?![\u200C\u200D])\p{Cf}|\p{Extended_Pictographic}/u;
/** How cheerful words start, in the languages a greeting here is mostly written in. */
const CHEERFUL = ["happy", "happi", "merry", "joyous", "joyful", "cheers", "congratulations", "celebrat", "party", "enjoy", "festiv", "mubarak", "shubh", "शुभ", "मुबारक", "శుభ", "ముబారక్", "ಶುಭ", "ಮುಬಾರಕ್"];
/** The joiners are taken out first, or "hap-py" with an invisible one inside would pass. */
const isCheerful = (text: string) => /[!\uFF01]/.test(text) || text.toLowerCase().replace(/\p{Cf}/gu, "").split(/[^\p{L}\p{M}]+/u).some((w) => CHEERFUL.some((stem) => w.startsWith(stem)));

/** The only days that may show the signs of Islam. */
const ISLAMIC_WORDS = new Set(["eid", "id", "idul", "ramadan", "ramzan", "bakrid", "bakri", "milad", "mawlid", "muharram", "moharram", "ashura", "hijri", "islamic", "muslim", "shab", "miraj", "barat", "prophet", "prophets"]);
const ISLAMIC_KEYS = ["ramadan", "eid-al-fitr", "eid-al-adha", "muharram", "islamic-new-year", "milad"];
const isIslamicDay = (name: string) => normaliseHolidayName(name).split(" ").some((w) => ISLAMIC_WORDS.has(w)) || ISLAMIC_KEYS.includes(builtInFor(name).key);

const isOneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === "string" && (list as readonly string[]).includes(v);

function textProblem(field: "greeting" | "line", v: unknown): string | null {
  const label = field === "greeting" ? "The greeting" : "The line";
  const max = WELCOME_TEXT_LIMITS[field];
  if (typeof v !== "string" || !v.trim()) return `${label} is missing.`;
  // A year takes four characters, not the six of its placeholder.
  const shown = v.trim().replaceAll("{year}", "2000");
  if (shown.length > max) return `${label} is longer than ${max} characters.`;
  if (!/\p{L}/u.test(shown)) return `${label} needs words.`;
  if (MARKUP.test(shown) || LINK.test(shown) || ODD.test(shown)) return `${label} must be plain words: no markup, links or symbols.`;
  return null;
}

function motifProblem(v: unknown): string | null {
  if (!Array.isArray(v) || v.length < 1 || v.length > WELCOME_TEXT_LIMITS.motifs) return "Choose one to three pictures.";
  if (!v.every((m) => isOneOf(WELCOME_MOTIFS, m))) return "Unknown picture.";
  return new Set(v).size === v.length ? null : "Choose each picture once.";
}

function solemnProblems(r: HolidayRecipe): string[] {
  const out: string[] = [];
  if (!SOLEMN_SCENES.includes(r.scene)) out.push("This scene is too bright for a solemn day.");
  if (!SOLEMN_PALETTES.includes(r.palette)) out.push("A solemn day has quiet colours: quiet grey or moon silver.");
  if (!r.motifs.every((m) => SOLEMN_MOTIFS.includes(m))) out.push("A solemn day shows quiet pictures only: a candle, a lamp, an olive branch, flowers, a book or a spinning wheel.");
  if (!SOLEMN_MOTIONS.includes(r.motion)) out.push("A solemn day only stays still, glows or drifts.");
  if (isCheerful(`${r.greeting} ${r.line}`)) out.push("A solemn day needs quiet words: no \"Happy\", no exclamation marks.");
  return out;
}

/**
 * The one check of a design. Strict: a missing, unknown or extra value refuses the whole design, nothing is repaired.
 * With the holiday's name, a day that is solemn by itself (isSolemnHoliday) is also refused any other tone.
 */
export function checkHolidayRecipe(input: unknown, holidayName?: string): RecipeCheck {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return { ok: false, problems: ["This is not a design."] };
  const r = input as Record<string, unknown>;
  const problems: string[] = [];
  const need = (fine: boolean, problem: string) => {
    if (!fine) problems.push(problem);
  };
  need(Object.keys(r).every((k) => RECIPE_KEYS.includes(k)), "The design has an unknown part.");
  need(isOneOf(WELCOME_SCENES, r.scene), "Unknown scene.");
  need(isOneOf(WELCOME_PALETTE_IDS, r.palette), "Unknown colours.");
  need(isOneOf(WELCOME_MOTIONS, r.motion), "Unknown movement.");
  need(isOneOf(WELCOME_TONES, r.tone), "Unknown tone.");
  for (const p of [motifProblem(r.motifs), textProblem("greeting", r.greeting), textProblem("line", r.line)]) if (p) problems.push(p);
  if (problems.length > 0) return { ok: false, problems };

  const ok = r as unknown as HolidayRecipe;
  const tidy = (s: string) => s.replace(/\s+/g, " ").trim();
  const recipe: HolidayRecipe = { scene: ok.scene, palette: ok.palette, motifs: [...ok.motifs], motion: ok.motion, tone: ok.tone, greeting: tidy(ok.greeting), line: tidy(ok.line) };
  if (recipe.tone === "solemn") problems.push(...solemnProblems(recipe));
  else if (holidayName !== undefined && isSolemnHoliday(holidayName)) problems.push("This is a solemn day: choose the solemn tone.");
  const islamicSigns = recipe.motifs.includes("mosque-lamp") || (recipe.motifs.includes("crescent") && recipe.motifs.includes("star"));
  if (islamicSigns && holidayName !== undefined && !isIslamicDay(holidayName)) problems.push("A crescent with a star, or a mosque lamp, belongs to Islamic holidays only.");
  return problems.length > 0 ? { ok: false, problems } : { ok: true, recipe };
}

/** The design as shown on a date ("YYYY-MM-DD"): "{year}" becomes the year of the holiday. */
export function recipeForDate(recipe: HolidayRecipe, date: string): HolidayRecipe {
  const fill = (s: string) => s.replaceAll("{year}", date.slice(0, 4));
  return { ...recipe, motifs: [...recipe.motifs], greeting: fill(recipe.greeting), line: fill(recipe.line) };
}

/* ------------------------------------------------------------------ *
 * The designs that come with the app
 * ------------------------------------------------------------------ */

export interface BuiltInHoliday {
  /** Stored as HolidayWelcome.key: never rename one. */
  key: string;
  label: string;
  /** Names and spellings, in any case and with any punctuation. */
  names: readonly string[];
  /** Names that count only when nothing else is said: "Ramzan" is Eid in an Indian calendar, "Ramzan Start" is not. */
  wholeNames?: readonly string[];
  /** Only the whole name counts, for all names: "Chinese New Year" is not New Year. */
  wholeNameOnly?: boolean;
  /** Words that make it another day: "Ganga Dussehra". Compared after fold(). */
  unless?: RegExp;
  recipe: HolidayRecipe;
}

const recipe = (tone: WelcomeTone, scene: WelcomeScene, palette: WelcomePalette, motifs: WelcomeMotif[], motion: WelcomeMotion, greeting: string, line: string): HolidayRecipe => ({ scene, palette, motifs, motion, tone, greeting, line });

/** For a holiday the app does not know: it may be a sad one, so calm and neutral. */
export const GENERIC_HOLIDAY: BuiltInHoliday = {
  key: "generic",
  label: "Any other holiday",
  names: [],
  recipe: recipe("calm", "garden", "spring-garden", ["marigold", "star"], "drift", "Wishing you a good day", "Take some time for yourself and the people close to you.")
};

export const BUILT_IN_HOLIDAYS: readonly BuiltInHoliday[] = [
  // January to March
  { key: "new-year", label: "New Year", names: ["New Year", "New Year's Day", "Happy New Year", "English New Year", "January 1st", "नव वर्ष", "नया साल", "नववर्ष", "నూతన సంవత్సరం", "ನೂತನ ವರ್ಷ", "ಹೊಸ ವರ್ಷ"], wholeNameOnly: true, recipe: recipe("festive", "city-midnight", "midnight-gold", ["year-number", "firework", "clock"], "burst", "Happy New Year {year}", "A fresh start and a whole year ahead. Glad to begin it with you.") },
  { key: "lohri", label: "Lohri", names: ["Lohri"], recipe: recipe("festive", "morning-field", "harvest-sun", ["wheat", "sugarcane", "drum"], "rise", "Happy Lohri", "Wishing you warmth, music and good company.") },
  { key: "sankranti", label: "Makar Sankranti", names: ["Sankranti", "Makar Sankranti", "Makara Sankranti", "Sankranthi", "Sankrathi", "Sankranthri", "Uttarayan", "Uttarayana", "मकर संक्रांति", "मकर संक्रांत", "संक्रांति", "మకర సంక్రాంతి", "సంక్రాంతి", "ಮಕರ ಸಂಕ್ರಾಂತಿ", "ಸಂಕ್ರಾಂತಿ"], unless: /\b(mahavis\w*|visuva|visuba|pana|mes\w*|mitun\w*|karka\w*|tula|raja)\b/, recipe: recipe("festive", "morning-field", "harvest-sun", ["kite", "sugarcane", "rangoli"], "rise", "Happy Sankranti", "May your day be as bright as a sky full of kites.") },
  { key: "pongal", label: "Pongal", names: ["Pongal", "Thai Pongal", "Mattu Pongal", "Kaanum Pongal", "Bhogi Pongal", "पोंगल", "పొంగల్", "ಪೊಂಗಲ್"], recipe: recipe("festive", "morning-field", "harvest-sun", ["pongal-pot", "sugarcane", "rangoli"], "rise", "Happy Pongal", "May the year overflow with good things, at home and at work.") },
  { key: "bihu", label: "Bihu", names: ["Bihu", "Magh Bihu", "Bhogali Bihu", "Bohag Bihu", "Rongali Bihu"], unless: /\b(kati|kongali)\b/, recipe: recipe("festive", "morning-field", "mango-leaf", ["drum", "wheat", "flower-carpet"], "drift", "Happy Bihu", "Wishing you music, good food and time with your family.") },
  { key: "republic-day", label: "Republic Day", names: ["Republic Day", "Gantantra Diwas", "गणतंत्र दिवस", "प्रजासत्ताक दिन", "గణతంత్ర దినోత్సవం", "ಗಣರಾಜ್ಯೋತ್ಸವ"], wholeNameOnly: true, recipe: recipe("festive", "parade", "tricolour-dawn", ["tricolour-ribbon", "marigold"], "drift", "Happy Republic Day", "Celebrating the Constitution and the people who live by it.") },
  { key: "vasant-panchami", label: "Vasant Panchami", names: ["Vasant Panchami", "Basant Panchami", "Sri Panchami", "Shree Panchami", "वसंत पंचमी", "बसंत पंचमी"], recipe: recipe("calm", "garden", "harvest-sun", ["marigold", "book"], "drift", "Happy Vasant Panchami", "Wishing you a season of learning and bright beginnings.") },
  // In the east with Vasant Panchami, in the south in October: a wish that fits both.
  { key: "saraswati-puja", label: "Saraswati Puja", names: ["Saraswati Puja", "Saraswathi Pooja", "Saraswati Pujan", "सरस्वती पूजा", "సరస్వతీ పూజ", "ಸರಸ್ವತಿ ಪೂಜೆ"], recipe: recipe("calm", "garden", "lotus-pink", ["book", "lotus", "marigold"], "drift", "Happy Saraswati Puja", "A day for books, music and everything we go on learning.") },
  { key: "maha-shivaratri", label: "Maha Shivaratri", names: ["Maha Shivaratri", "Mahashivratri", "Shivaratri", "Shivratri", "महाशिवरात्रि", "महाशिवरात्री", "महा शिवरात्रि", "మహా శివరాత్రి", "ಮಹಾ ಶಿವರಾತ್ರಿ"], recipe: recipe("calm", "moon-night", "moon-silver", ["bel-leaves", "diya"], "glow", "Happy Maha Shivaratri", "Wishing you a night of calm and a day of peace.") },
  { key: "holi", label: "Holi", names: ["Holi", "Dhulandi", "Dhuleti", "Dhulivandan", "Rangwali Holi", "Dol Jatra", "Dol Purnima", "Rang Panchami", "Holika Dahan", "Dol Yatra", "होली", "होळी", "धूलिवंदन", "హోలీ", "ಹೋಳಿ"], recipe: recipe("festive", "courtyard", "colour-play", ["colour-powder", "pichkari"], "burst", "Happy Holi", "Wishing you a day full of colour, laughter and friends.") },
  { key: "ugadi", label: "Ugadi", names: ["Ugadi", "Yugadi", "Telugu New Year", "Kannada New Year", "उगादि", "ఉగాది", "ಯುಗಾದಿ", "ಉಗಾದಿ"], recipe: recipe("festive", "courtyard", "mango-leaf", ["mango-leaves", "rangoli", "marigold"], "drift", "Happy Ugadi", "May the new year bring a good mix of every flavour.") },
  { key: "gudi-padwa", label: "Gudi Padwa", names: ["Gudi Padwa", "Gudhi Padwa", "Marathi New Year", "Gudi Padava", "गुड़ी पड़वा", "गुढीपाडवा", "गुढी पाडवा"], recipe: recipe("festive", "courtyard", "marigold-red", ["gudi", "rangoli"], "drift", "Happy Gudi Padwa", "Wishing you a bright beginning to the new year.") },
  { key: "ramadan", label: "Start of Ramadan", names: ["Start of Ramadan", "First day of Ramadan", "First day of Ramzan", "Ramadan begins", "Ramzan begins", "Start of Ramzan", "Ramzan Start"], recipe: recipe("calm", "moon-night", "crescent-teal", ["crescent", "mosque-lamp"], "glow", "Ramadan Mubarak", "Wishing you a month of peace and good company.") },
  { key: "eid-al-fitr", label: "Eid al-Fitr", names: ["Eid al-Fitr", "Eid ul-Fitr", "Id-ul-Fitr", "Idul Fitr", "Ramzan Id", "Ramzan Eid", "Ramadan Eid", "Eid Mubarak", "Eid Ramzan", "Id Ramzan", "Khutub e Ramzan", "Kutub e Ramzan", "Following day of Ramzan", "ईद उल फितर", "ईद उल फित्र", "रमजान ईद", "ईद मुबारक", "ఈద్ ఉల్ ఫితర్", "ರಂಜಾನ್ ಈದ್", "ಈದ್ ಉಲ್ ಫಿತರ್"], wholeNames: ["Ramzan", "Eid", "Id", "ईद", "रमजान", "రంజాన్", "ರಂಜಾನ್"], recipe: recipe("festive", "moon-night", "crescent-teal", ["crescent", "mosque-lamp", "star"], "glow", "Eid Mubarak", "Wishing you and your family peace, joy and good food together.") },
  // April to July
  { key: "ram-navami", label: "Ram Navami", names: ["Ram Navami", "Rama Navami", "Sri Rama Navami", "Shri Ram Navami", "Ramnavmi", "Ramanavami", "राम नवमी", "श्री राम नवमी", "శ్రీరామ నవమి", "ಶ್ರೀರಾಮ ನವಮಿ", "ರಾಮ ನವಮಿ"], recipe: recipe("calm", "courtyard", "marigold-red", ["bow", "marigold", "diya"], "glow", "Happy Ram Navami", "Wishing you and your family a day of peace and goodwill.") },
  { key: "mahavir-jayanti", label: "Mahavir Jayanti", names: ["Mahavir Jayanti", "Mahaveer Jayanthi", "Mahavir Janma Kalyanak"], recipe: recipe("calm", "garden", "lotus-pink", ["lotus", "diya"], "glow", "Happy Mahavir Jayanti", "Wishing you a day of kindness and calm.") },
  { key: "good-friday", label: "Good Friday", names: ["Good Friday", "Holy Friday", "गुड फ्राइडे", "गुड फ्रायडे", "గుడ్ ఫ్రైడే", "ಗುಡ್ ಫ್ರೈಡೇ", "ಗುಡ್ ಫ್ರೈಡೆ", "ಶುಭ ಶುಕ್ರವಾರ", "శుభ శుక్రవారం"], recipe: recipe("solemn", "quiet-dawn", "quiet-grey", ["candle", "olive-branch"], "still", "Good Friday", "Wishing you a quiet and peaceful day.") },
  { key: "holy-saturday", label: "Holy Saturday", names: ["Holy Saturday", "Easter Saturday"], recipe: recipe("solemn", "quiet-dawn", "moon-silver", ["candle", "olive-branch"], "glow", "Wishing you a peaceful Saturday", "A calm day to you and the people close to you.") },
  { key: "easter", label: "Easter", names: ["Easter", "Easter Sunday", "Easter Monday"], unless: /\b(saturday|friday|tursday|vednesday|vigil)\b/, recipe: recipe("festive", "garden", "spring-garden", ["bell", "flower-carpet", "candle"], "drift", "Happy Easter", "Wishing you a bright spring day with the people you love.") },
  { key: "ambedkar-jayanti", label: "Ambedkar Jayanti", names: ["Ambedkar Jayanti", "Dr Ambedkar Jayanti", "Dr B R Ambedkar Jayanti", "Babasaheb Ambedkar Jayanti", "Ambedkar Birthday", "Ambedkar's Birthday", "डॉ आंबेडकर जयंती", "अंबेडकर जयंती", "आंबेडकर जयंती"], recipe: recipe("calm", "quiet-dawn", "peacock-blue", ["book", "lotus"], "glow", "Remembering Dr Ambedkar today", "Honouring a life given to equality, learning and justice.") },
  { key: "baisakhi", label: "Baisakhi", names: ["Baisakhi", "Vaisakhi"], recipe: recipe("festive", "morning-field", "harvest-sun", ["wheat", "drum"], "rise", "Happy Baisakhi", "Wishing you a full harvest of good things this year.") },
  { key: "vishu", label: "Vishu", names: ["Vishu", "Malayalam New Year"], recipe: recipe("festive", "garden", "harvest-sun", ["marigold", "diya", "mango-leaves"], "glow", "Happy Vishu", "May the first thing you see today start a very good year.") },
  { key: "tamil-new-year", label: "Tamil New Year", names: ["Tamil New Year", "Tamil New Year's Day", "Puthandu", "Tamil Puthandu", "Varusha Pirappu"], recipe: recipe("festive", "courtyard", "mango-leaf", ["rangoli", "mango-leaves", "diya"], "glow", "Happy Tamil New Year", "Wishing you and your family health and good days ahead.") },
  { key: "bengali-new-year", label: "Bengali New Year", names: ["Bengali New Year", "Poila Boishakh", "Pohela Boishakh", "Nababarsha"], recipe: recipe("festive", "courtyard", "marigold-red", ["rangoli", "drum", "marigold"], "drift", "Shubho Noboborsho", "Happy Bengali New Year, with our best wishes for the days ahead.") },
  { key: "maharashtra-day", label: "Maharashtra Day", names: ["Maharashtra Day", "Maharashtra Din"], recipe: recipe("festive", "parade", "marigold-red", ["hill-fort", "drum"], "drift", "Happy Maharashtra Day", "Proud of the state, its people and their work.") },
  { key: "gujarat-day", label: "Gujarat Day", names: ["Gujarat Day", "Gujarat Foundation Day", "Gujarat Sthapana Diwas"], recipe: recipe("festive", "parade", "colour-play", ["kite", "marigold"], "drift", "Happy Gujarat Day", "Proud of the state, its people and their work.") },
  { key: "labour-day", label: "May Day, Labour Day", names: ["May Day", "Labour Day", "Labor Day", "Workers Day", "International Workers Day", "International Labour Day"], wholeNameOnly: true, recipe: recipe("calm", "parade", "workshop-steel", ["gear", "wheat"], "spin", "Happy Labour Day", "Thank you for the work you do, every day.") },
  { key: "buddha-purnima", label: "Buddha Purnima", names: ["Buddha Purnima", "Buddha Poornima", "Buddha Jayanti", "Vesak", "Wesak"], recipe: recipe("calm", "moon-night", "lotus-pink", ["lotus", "candle"], "glow", "Happy Buddha Purnima", "Wishing you a calm mind and a peaceful day.") },
  { key: "telangana-formation-day", label: "Telangana Formation Day", names: ["Telangana Formation Day", "Telangana Day", "Telangana State Formation Day"], recipe: recipe("festive", "parade", "lotus-pink", ["jasmine", "drum"], "drift", "Happy Telangana Formation Day", "Proud of the state, its people and their work.") },
  { key: "eid-al-adha", label: "Eid al-Adha", names: ["Eid al-Adha", "Eid ul-Adha", "Id-ul-Adha", "Eid al-Zuha", "Id-ul-Zuha", "Eid ul-Azha", "Bakrid", "Bakri Id", "Bakri Eid", "Bakra Eid", "Id-ul-Juha", "Eid ul-Juha", "Id-uz-Zuha", "Eid uz-Zuha", "Bakr Id", "Bakr Eid", "Bakra Id", "Idu'z Zuha", "बकरीद", "बकरी ईद", "ईद उल अजहा", "బక్రీద్", "ಬಕ್ರೀದ್"], recipe: recipe("festive", "moon-night", "peacock-blue", ["crescent", "mosque-lamp", "lantern"], "glow", "Eid Mubarak", "Wishing you and your family peace and a day of sharing.") },
  { key: "rath-yatra", label: "Rath Yatra", names: ["Rath Yatra", "Ratha Yatra", "Jagannath Rath Yatra"], recipe: recipe("festive", "courtyard", "marigold-red", ["drum", "marigold"], "drift", "Happy Rath Yatra", "Wishing you a joyful day with family and friends.") },
  { key: "muharram", label: "Muharram", names: ["Muharram", "Moharram", "Ashura", "Youm e Ashura", "Moharum", "मुहर्रम", "मोहर्रम", "मोहरम", "మొహర్రం", "మొహరం", "ముహర్రం", "ಮೊಹರಂ", "ಮೊಹರ್ರಂ", "ಮುಹರ್ರಂ"], recipe: recipe("solemn", "quiet-dawn", "moon-silver", ["candle"], "still", "Muharram", "With respect, and our wishes for a day of peace.") },
  { key: "islamic-new-year", label: "Islamic New Year", names: ["Islamic New Year", "Hijri New Year", "Muslim New Year"], recipe: recipe("calm", "moon-night", "crescent-teal", ["crescent", "star"], "glow", "Wishing you a peaceful new year", "Warm wishes to you and your family for the year ahead.") },
  // August to October
  { key: "independence-day", label: "Independence Day", names: ["Independence Day", "Swatantrata Diwas", "स्वतंत्रता दिवस", "स्वातंत्र्य दिन", "స్వాతంత్ర్య దినోత్సవం", "ಸ್ವಾತಂತ್ರ್ಯ ದಿನಾಚರಣೆ", "ಸ್ವಾತಂತ್ರ್ಯ ದಿನ"], wholeNameOnly: true, recipe: recipe("festive", "parade", "tricolour-dawn", ["tricolour-ribbon", "kite"], "rise", "Happy Independence Day", "With thanks to everyone who won our freedom.") },
  { key: "parsi-new-year", label: "Parsi New Year", names: ["Parsi New Year", "Navroz", "Nowruz", "Nauroz", "Nauraj"], recipe: recipe("festive", "garden", "spring-garden", ["flower-carpet", "candle"], "drift", "Navroz Mubarak", "Wishing you and your family a fresh and happy year.") },
  { key: "raksha-bandhan", label: "Raksha Bandhan", names: ["Raksha Bandhan", "Rakshabandhan", "Rakhi", "Rakhi Purnima", "रक्षाबंधन", "रक्षा बंधन", "राखी पौर्णिमा", "రక్షా బంధన్", "రాఖీ పౌర్ణమి", "ರಕ್ಷಾ ಬಂಧನ"], recipe: recipe("festive", "courtyard", "lotus-pink", ["rakhi", "gift"], "spin", "Happy Raksha Bandhan", "For brothers, sisters and everyone who looks after us.") },
  { key: "janmashtami", label: "Janmashtami", names: ["Janmashtami", "Krishna Janmashtami", "Sri Krishna Jayanthi", "Krishnashtami", "Gokulashtami", "Dahi Handi", "Krishna Ashtami", "Krishna Jayanti", "जन्माष्टमी", "कृष्ण जन्माष्टमी", "गोकुळाष्टमी", "శ్రీకృష్ణ జన్మాష్టమి", "కృష్ణాష్టమి", "ಕೃಷ್ಣ ಜನ್ಮಾಷ್ಟಮಿ"], recipe: recipe("festive", "night-lamps", "peacock-blue", ["flute-feather", "butter-pot"], "drift", "Happy Janmashtami", "Wishing you a day of music, sweets and good company.") },
  { key: "ganesh-chaturthi", label: "Ganesh Chaturthi", names: ["Ganesh Chaturthi", "Vinayaka Chaturthi", "Vinayaka Chavithi", "Vinayagar Chaturthi", "Ganesha Chaturthi", "Ganpati", "Ganesh Puja", "Varasiddhi Vinayaka Vrata", "Vinayaka Vrata", "गणेश चतुर्थी", "గణేష్ చతుర్థి", "వినాయక చవితి", "ಗಣೇಶ ಚತುರ್ಥಿ", "ವರಸಿದ್ಧಿ ವಿನಾಯಕ ವ್ರತ"], unless: /\b(visarjan\w*|imersion|nimajanam)\b/, recipe: recipe("festive", "courtyard", "marigold-red", ["modak", "marigold", "drum"], "drift", "Happy Ganesh Chaturthi", "Wishing you a good beginning to everything you start.") },
  { key: "vishwakarma-puja", label: "Vishwakarma Puja", names: ["Vishwakarma Puja", "Vishwakarma Jayanti", "Vishwakarma Day", "Biswakarma Puja", "विश्वकर्मा पूजा"], recipe: recipe("festive", "courtyard", "workshop-steel", ["gear", "marigold"], "spin", "Happy Vishwakarma Puja", "A day of thanks for good tools and skilled hands.") },
  { key: "milad", label: "Milad-un-Nabi", names: ["Milad", "Milad un-Nabi", "Eid-e-Milad", "Eid e Milad un Nabi", "Id-e-Milad", "Mawlid", "Prophet's Birthday", "Prophet Mohammad's Birthday", "Prophet Muhammad's Birthday", "Id Milad", "Eid Milad", "Eid-i-Milad", "Miladun Nabi", "Bara Wafat", "ईद ए मिलाद", "మిలాద్ ఉన్ నబీ", "ಈದ್ ಮಿಲಾದ್"], recipe: recipe("calm", "moon-night", "crescent-teal", ["mosque-lamp", "crescent"], "glow", "Milad-un-Nabi Mubarak", "Wishing you and your family a day of peace.") },
  { key: "onam", label: "Onam", names: ["Onam", "Thiruvonam", "First Onam", "Thiru Onam"], recipe: recipe("festive", "sea-dawn", "backwater-green", ["flower-carpet", "boat"], "drift", "Happy Onam", "Wishing you flowers at the door and a feast on the leaf.") },
  { key: "bathukamma", label: "Bathukamma", names: ["Bathukamma", "Batukamma", "Saddula Bathukamma"], recipe: recipe("festive", "garden", "lotus-pink", ["flower-carpet", "marigold", "lotus"], "spin", "Happy Bathukamma", "Wishing you a day of flowers, songs and togetherness.") },
  { key: "gandhi-jayanti", label: "Gandhi Jayanti", names: ["Gandhi Jayanti", "Mahatma Gandhi Jayanti", "Gandhi's Birthday", "Mahatma Gandhi's Birthday", "गांधी जयंती", "महात्मा गांधी जयंती", "గాంధీ జయంతి", "ಗಾಂಧಿ ಜಯಂತಿ"], recipe: recipe("calm", "quiet-dawn", "tricolour-dawn", ["spinning-wheel", "olive-branch"], "spin", "Remembering Gandhiji today", "A day for truth, kindness and simple living.") },
  { key: "navratri", label: "Navratri", names: ["Navratri", "Navaratri", "Navarathri", "Sharad Navratri", "Ghatasthapana", "Navratra", "Maha Navami", "Mahanavami", "Maharnavami", "नवरात्रि", "नवरात्री", "నవరాత్రి", "ನವರಾತ್ರಿ"], recipe: recipe("festive", "night-lamps", "colour-play", ["diya", "marigold", "drum"], "spin", "Happy Navratri", "Wishing you nine nights of music, colour and good company.") },
  { key: "durga-puja", label: "Durga Puja", names: ["Durga Puja", "Durga Ashtami", "Durgashtami", "Maha Ashtami", "Maha Saptami", "दुर्गा पूजा"], recipe: recipe("festive", "night-lamps", "marigold-red", ["drum", "lotus", "diya"], "glow", "Happy Durga Puja", "Wishing you happy days with family and friends.") },
  { key: "ayudha-puja", label: "Ayudha Puja", names: ["Ayudha Puja", "Ayudha Pooja", "ఆయుధ పూజ", "ಆಯುಧ ಪೂಜೆ"], recipe: recipe("festive", "courtyard", "marigold-red", ["gear", "marigold", "diya"], "glow", "Happy Ayudha Puja", "A day of thanks for the tools and the hands that use them.") },
  { key: "dussehra", label: "Dussehra", names: ["Dussehra", "Dasara", "Dasera", "Dussera", "Vijayadashami", "Vijaya Dashami", "Bijaya Dashami", "Bijoya Dashami", "दशहरा", "दसरा", "विजयादशमी", "విజయదశమి", "దసరా", "ವಿಜಯದಶಮಿ", "ದಸರಾ"], unless: /\bganga\b/, recipe: recipe("festive", "courtyard", "marigold-red", ["bow", "marigold", "diya"], "rise", "Happy Dussehra", "May good win, today and in everything you take on.") },
  // November and December
  { key: "kannada-rajyotsava", label: "Kannada Rajyotsava", names: ["Kannada Rajyotsava", "Karnataka Rajyotsava", "Karnataka Formation Day", "Karnataka Day"], recipe: recipe("festive", "parade", "marigold-red", ["marigold", "drum"], "drift", "Happy Kannada Rajyotsava", "Proud of the state, its language and its people.") },
  { key: "kerala-piravi", label: "Kerala Piravi", names: ["Kerala Piravi", "Kerala Day", "Kerala Formation Day"], recipe: recipe("festive", "sea-dawn", "backwater-green", ["boat", "flower-carpet"], "drift", "Happy Kerala Piravi", "Proud of the state, its people and their work.") },
  { key: "andhra-formation-day", label: "Andhra Pradesh Formation Day", names: ["Andhra Pradesh Formation Day", "Andhra Formation Day", "AP Formation Day"], recipe: recipe("festive", "parade", "mango-leaf", ["mango-leaves", "marigold"], "drift", "Happy Andhra Pradesh Formation Day", "Proud of the state, its people and their work.") },
  { key: "diwali", label: "Diwali", names: ["Diwali", "Deepavali", "Dipawali", "Divali", "Deepawali", "Naraka Chaturdashi", "Narak Chaturdashi", "Choti Diwali", "Naraka Chaturdhi", "दीपावली", "दिवाली", "दीवाली", "दिवाळी", "దీపావళి", "ದೀಪಾವಳಿ"], unless: /\bdeva?\b/, recipe: recipe("festive", "night-lamps", "lamp-gold", ["diya", "rangoli", "firework"], "glow", "Happy Diwali", "May your home be full of light, sweets and the people you love.") },
  // On Diwali in the west, two weeks earlier in the east.
  { key: "lakshmi-puja", label: "Lakshmi Puja", names: ["Lakshmi Puja", "Laxmi Pujan", "लक्ष्मी पूजन", "लक्ष्मी पूजा", "లక్ష్మీ పూజ", "ಲಕ್ಷ್ಮಿ ಪೂಜೆ"], unless: /\b(divali|dipavali)\b|दिवा|दीवा|दीपा|దీపా|ದೀಪಾ/, recipe: recipe("calm", "night-lamps", "lamp-gold", ["diya", "lotus", "rangoli"], "glow", "Warm wishes on Lakshmi Puja", "Wishing you and your family light and good fortune.") },
  { key: "govardhan-puja", label: "Govardhan Puja", names: ["Govardhan Puja", "Annakut", "Bali Pratipada", "Diwali Padwa", "Bali Padyami", "Balipadyami"], recipe: recipe("festive", "courtyard", "lamp-gold", ["diya", "marigold", "rangoli"], "glow", "Warm festive wishes", "Wishing you and your family a bright and happy day.") },
  { key: "bhai-dooj", label: "Bhai Dooj", names: ["Bhai Dooj", "Bhaidooj", "Bhai Duj", "Bhau Beej", "Bhaubeej"], recipe: recipe("festive", "night-lamps", "lotus-pink", ["diya", "gift"], "glow", "Happy Bhai Dooj", "For brothers, sisters and the bond between them.") },
  { key: "chhath-puja", label: "Chhath Puja", names: ["Chhath Puja", "Chhat Puja", "Chhath"], recipe: recipe("calm", "sea-dawn", "harvest-sun", ["diya", "sugarcane"], "glow", "Happy Chhath Puja", "Wishing you and your family health and bright mornings.") },
  { key: "guru-nanak-jayanti", label: "Guru Nanak Jayanti", names: ["Guru Nanak Jayanti", "Guru Nanak Birthday", "Guru Nanak Dev Ji Jayanti", "Gurpurab", "Guru Purab", "Guru Nanak Gurpurab", "Guru Nanak's Birthday"], unless: /\b(gobind|govind|teg|arjan|ram das|har(gobind|kris\w*|rai))\b/, recipe: recipe("calm", "night-lamps", "harvest-sun", ["candle", "lantern"], "glow", "Happy Gurpurab", "Wishing you a day of light, sharing and equality.") },
  { key: "guru-gobind-singh-jayanti", label: "Guru Gobind Singh Jayanti", names: ["Guru Gobind Singh Jayanti", "Guru Gobind Singh Birthday", "Guru Gobind Singh's Birthday", "Guru Gobind Singh Gurpurab"], recipe: recipe("calm", "night-lamps", "peacock-blue", ["candle", "lantern"], "glow", "Happy Gurpurab", "Wishing you a day of courage and kindness.") },
  { key: "christmas", label: "Christmas", names: ["Christmas", "Christmas Day", "Xmas", "X-mas", "क्रिसमस", "नाताळ", "ख्रिसमस", "క్రిస్మస్", "ಕ್ರಿಸ್ಮಸ್"], recipe: recipe("festive", "winter-night", "pine-snow", ["tree", "star", "gift"], "fall", "Merry Christmas", "Wishing you a warm day with the people you love.") },
  // Quiet days
  { key: "martyrs-day", label: "Martyrs' Day", names: ["Martyrs Day", "Martyr's Day", "Shaheed Diwas", "Shahid Diwas", "Sarvodaya Day", "Veer Bal Diwas", "शहीद दिवस", "हुतात्मा दिन", "అమరవీరుల దినోత్సవం", "ಹುತಾತ್ಮರ ದಿನ", "ಹುತಾತ್ಮರ ದಿನಾಚರಣೆ"], recipe: recipe("solemn", "quiet-dawn", "quiet-grey", ["candle", "olive-branch"], "still", "We remember them today", "With respect and gratitude for those who gave their lives.") },
  { key: "day-of-mourning", label: "Day of mourning", names: ["Day of Mourning", "State Mourning", "National Mourning", "Condolence Day", "Remembrance Day", "Memorial Day", "Mahaparinirvan Diwas", "All Souls Day", "राष्ट्रीय शोक", "राजकीय शोक", "महापरिनिर्वाण दिवस", "महापरिनिर्वाण दिन"], recipe: recipe("solemn", "quiet-dawn", "quiet-grey", ["candle"], "still", "A quiet day", "We pause today, with respect.") }
];

/* ------------------------------------------------------------------ *
 * Finding a holiday by its name
 * ------------------------------------------------------------------ */

const NOISE = new Set(["holiday", "holidays", "optional", "restricted", "public", "national", "gazetted", "bank", "festival", "india", "indian", "observed", "the", "of", "on", "rh", "gh"]);
/** Any word that starts like one of these makes a day solemn whatever else its name says. Compared after fold(). */
const SOLEMN_STEMS = [
  "mourning", "martyr", "condolence", "remembrance", "memorial", "funeral", "demise", "death", "bereave", "homage", "tragedy", "victims", "massacre", "souls",
  "punyatithi", "punya tithi", "vardhanti", "shaheed", "shahid", "shahadat", "balidan", "mahaparinirvan", "parinirvan", "smriti",
  "ashura", "muharram", "moharram", "moharum", "chehlum", "chelum", "chehallum", "arbaeen", "arbayeen", "arbain",
  "शोक", "शहीद", "शहादत", "हुतात्मा", "बलिदान", "पुण्यतिथि", "पुण्यतिथी", "पुण्य तिथि", "स्मृति", "महापरिनिर्वाण", "निधन", "श्रद्धांजलि", "मुहर्रम", "मोहर्रम", "मोहरम", "आशूरा", "चेहल्लुम", "चेहलुम",
  "సంతాప", "అమరవీర", "వర్ధంతి", "పుణ్యతిథి", "సంస్మరణ", "మహాపరినిర్వాణ", "మొహర్రం", "మొహరం", "ముహర్రం",
  "ಶೋಕ", "ಹುತಾತ್ಮ", "ಪುಣ್ಯತಿಥಿ", "ಪುಣ್ಯಸ್ಮರಣೆ", "ಸಂತಾಪ", "ಮಹಾಪರಿನಿರ್ವಾಣ", "ಮೊಹರಂ", "ಮೊಹರ್ರಂ", "ಮುಹರ್ರಂ"
];
const NAME_MAX = 200;

/** Lower case, no accents on Latin letters, no punctuation, no years. "Diwali (2027) Holiday!" gives "diwali". */
export function normaliseHolidayName(name: string): string {
  return String(name ?? "")
    .slice(0, NAME_MAX)
    .normalize("NFKD")
    .replace(/[\u0300-\u036F]/g, "")
    .normalize("NFC")
    .replace(/\p{Cf}/gu, "")
    .toLowerCase()
    .replace(/['’‘`]s\b/g, "s")
    .replace(/['’‘`]/g, "")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .split(" ")
    .filter((w) => w && !/^(19|20|21)\d\d$/.test(w) && !NOISE.has(w))
    .join(" ");
}

/** Spellings that differ only in how an Indian word is written in Latin letters become the same. */
function fold(words: string): string {
  return words
    .replace(/th/g, "t")
    .replace(/dh/g, "d")
    .replace(/sh/g, "s")
    .replace(/ee/g, "i")
    .replace(/oo|ou/g, "u")
    .replace(/ks/g, "x")
    .replace(/\u093C/g, "")
    .replace(/w/g, "v")
    .replace(/([a-z])\1+/g, "$1");
}

const SOLEMN = SOLEMN_STEMS.map((stem) => ` ${fold(stem)}`);

const compact = (folded: string) => folded.replaceAll(" ", "");

/** True when one letter was added, left out or changed. */
function oneLetterApart(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const restA = a.slice(i);
  const restB = b.slice(i);
  return restA.slice(1) === restB.slice(1) || restA === restB.slice(1) || restA.slice(1) === restB;
}

/** Short names must match letter for letter: one letter makes another word of them. */
const FUZZY_FROM = 8;

interface Spelling {
  holiday: BuiltInHoliday;
  whole: boolean;
  words: string;
  joined: string;
}

/** Longest first, so that "Eid e Milad" is found before "Eid". */
const SPELLINGS: readonly Spelling[] = BUILT_IN_HOLIDAYS.flatMap((holiday) => {
  const spell = (whole: boolean) => (n: string) => {
    const words = fold(normaliseHolidayName(n));
    return { holiday, whole, words, joined: compact(words) };
  };
  return [...holiday.names.map(spell(holiday.wholeNameOnly === true)), ...(holiday.wholeNames ?? []).map(spell(true))];
}).sort((a, b) => b.joined.length - a.joined.length);

/** Names of other days that hold the name of a known one, and are not that day. */
const NOT_THE_DAY = /\b(eve|before|after)\b/;

/** `part`: one of several names, where a name that needs to stand alone does not count, unless all names of the holiday do. */
function findExact(name: string, part = false): BuiltInHoliday | null {
  const joined = compact(fold(name));
  if (!joined) return null;
  const list = part ? SPELLINGS.filter((s) => !s.whole || s.holiday.wholeNameOnly) : SPELLINGS;
  const same = list.find((s) => s.joined === joined);
  if (same) return same.holiday;
  if (joined.length < FUZZY_FROM) return null;
  // The same first letter: "Food Friday" is not Good Friday.
  return list.find((s) => s.joined.length >= FUZZY_FROM && s.joined[0] === joined[0] && oneLetterApart(s.joined, joined))?.holiday ?? null;
}

function findInside(name: string): BuiltInHoliday | null {
  if (NOT_THE_DAY.test(name)) return null;
  const folded = fold(name);
  return SPELLINGS.find((s) => !s.whole && ` ${folded} `.includes(` ${s.words} `) && !s.holiday.unless?.test(folded))?.holiday ?? null;
}

/** "Ramzan month begins", "1st Ramadan", but not "Ramzan (1st Shawwal)", which is Eid. */
function startOfRamadan(name: string): BuiltInHoliday | null {
  const words = fold(name);
  const starts = /\bram(a?d|a?z)an\b/.test(words) && /\b(start\w*|begin\w*|comenc\w*|first|1st|month|fasting)\b/.test(words);
  return starts && !/\b(e?id|idul|fitr|sav\w*|end\w*|last)\b/.test(words) ? byKey("ramadan") : null;
}

const byKey = (key: string) => BUILT_IN_HOLIDAYS.find((h) => h.key === key) ?? GENERIC_HOLIDAY;

/** "Dussehra / Ayudha Puja", "Diwali (Deepavali)", "Pongal & Sankranti": each part is a name of its own. */
const partsOf = (name: string) => name.slice(0, NAME_MAX).split(/[/|,;:()[\]&+–—]|\s-\s|\band\b|\bor\b/i).map(normaliseHolidayName).filter(Boolean);

/**
 * The design that comes with the app for a holiday's name, GENERIC_HOLIDAY when the app does not know it. Ignores case,
 * punctuation, the word "holiday", years and small differences in spelling. A name that speaks of a solemn day wins over all.
 */
export function builtInFor(name: string): BuiltInHoliday {
  const text = String(name ?? "");
  const whole = normaliseHolidayName(text);
  if (!whole) return GENERIC_HOLIDAY;
  const folded = fold(whole);
  const found = [findExact(whole), ...partsOf(text).map((p) => findExact(p, true)), startOfRamadan(whole), findInside(whole)].filter((h): h is BuiltInHoliday => h !== null && !h.unless?.test(folded));
  const quiet = found.find((h) => h.recipe.tone === "solemn");
  if (quiet) return quiet;
  if (SOLEMN.some((stem) => ` ${folded}`.includes(stem))) return byKey("day-of-mourning");
  return found[0] ?? GENERIC_HOLIDAY;
}

export const isSolemnHoliday = (name: string): boolean => builtInFor(name).recipe.tone === "solemn";

/** A short number of a text, for keys only. */
function shortHash(text: string): string {
  let h = 0x811c9dc5;
  let g = 0x1b873593;
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0;
    h = Math.imul(h ^ c, 0x01000193) >>> 0;
    g = Math.imul(g + c, 0x85ebca6b) >>> 0;
    g = (g ^ (g >>> 13)) >>> 0;
  }
  return h.toString(36) + g.toString(36);
}

const SLUG_MAX = 60;

/**
 * What a holiday's design is stored under: the key of the built-in, or "x-…" from the name for any other. The same holiday of
 * next year, or written a little differently, has the same key. Lower-case letters, digits and hyphens, at most 80 characters.
 */
export function holidayKey(name: string): string {
  const known = builtInFor(name);
  const words = normaliseHolidayName(name);
  // Every unknown sad day would share one design with the others: it keeps its own.
  if (known.key !== GENERIC_HOLIDAY.key && (known.key !== "day-of-mourning" || findExact(words) === known)) return known.key;
  const slug = words.replace(/[^a-z0-9]/g, " ").split(" ").filter(Boolean).join("-");
  if (slug && slug === words.replaceAll(" ", "-") && slug.length <= SLUG_MAX) return `x-${slug}`;
  if (!words) return "x-holiday";
  return ["x", ...slug.slice(0, SLUG_MAX).split("-"), shortHash(words)].filter(Boolean).join("-");
}

/* ------------------------------------------------------------------ *
 * What the server answers
 * ------------------------------------------------------------------ */

/** Part of GET /attendance/celebrations/my-day: the holiday of the person's own calendar today, or null. */
export interface HolidayMoment {
  key: string;
  /** As written in the holiday calendar. */
  name: string;
  /** "YYYY-MM-DD" */
  date: string;
  /** "{year}" is already filled in. */
  recipe: HolidayRecipe;
}

export const HOLIDAY_WELCOME_SOURCES = ["BUILT_IN", "AI", "ADMIN"] as const;
export type HolidayWelcomeSource = (typeof HOLIDAY_WELCOME_SOURCES)[number];

/** One card of Settings, People (HR), Welcome moments on Home. */
export interface HolidayWelcomeCard {
  key: string;
  /** As written in the calendar, on the next date to come. */
  title: string;
  /** This and the next year, in any calendar. */
  dates: Array<{ date: string; optional: boolean; calendars: string[] }>;
  enabled: boolean;
  source: HolidayWelcomeSource;
  /** What Home shows now, "{year}" not filled in. */
  recipe: HolidayRecipe;
  /** The general design: "no design of its own yet". */
  generic: boolean;
  /** Made by AI and not in use until an admin accepts it. */
  draft: HolidayRecipe | null;
  /** AI is writing a draft now: ask again in a few seconds. */
  creating: boolean;
  /** Why the last try with AI brought no draft, in words for the admin. */
  problem: string | null;
  /** "Put back" leads to a design of the app for this holiday, not to the general one. */
  hasBuiltIn: boolean;
  solemn: boolean;
  /** Sent back with "Use this design", so that nobody accepts a draft they have not seen. */
  updatedAt: string | null;
}

/**
 * GET /attendance/admin/welcome-moments. The two switches are saved with PUT /attendance/admin/settings.
 * Each of these answers the changed card:
 *   PUT    /attendance/admin/welcome-moments/:key            { enabled?, recipe? }
 *   POST   /attendance/admin/welcome-moments/:key/built-in   put back the app's design
 *   POST   /attendance/admin/welcome-moments/:key/ai         { wish? } makes a draft; 409 while one is being made, 502 without a usable answer
 *   POST   /attendance/admin/welcome-moments/:key/draft/use  { updatedAt } of the card on screen; 409 when the draft changed since
 *   DELETE /attendance/admin/welcome-moments/:key/draft      throw the draft away
 * And POST /attendance/admin/welcome-moments/ai-missing answers 202 { started, left }: a draft for up to 20 holidays without a design
 * of their own, one after another in the background; the cards say "creating" meanwhile.
 */
export interface WelcomeMomentsAdmin {
  ownDayWelcomeEnabled: boolean;
  holidayWelcomeEnabled: boolean;
  /** Own days also need the Celebrations page. */
  celebrationsEnabled: boolean;
  /** Why AI cannot be asked now, or null. */
  aiOff: string | null;
  holidays: HolidayWelcomeCard[];
}

export const WELCOME_AI_AT_ONCE = 20;

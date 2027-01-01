/** The designs of holidays (packages/shared/src/welcome-moments.ts): the lists, the strict checker, finding a holiday by name. */
import { describe, expect, it } from "vitest";
import {
  BUILT_IN_HOLIDAYS,
  GENERIC_HOLIDAY,
  SOLEMN_MOTIFS,
  SOLEMN_MOTIONS,
  SOLEMN_PALETTES,
  SOLEMN_SCENES,
  WELCOME_MOTIFS,
  WELCOME_MOTIONS,
  WELCOME_PALETTES,
  WELCOME_PALETTE_IDS,
  WELCOME_SCENES,
  builtInFor,
  checkHolidayRecipe,
  holidayKey,
  isSolemnHoliday,
  normaliseHolidayName,
  recipeForDate,
  type HolidayRecipe
} from "@timesheet/shared";

const good: HolidayRecipe = { scene: "garden", palette: "spring-garden", motifs: ["marigold"], motion: "drift", tone: "calm", greeting: "A good day", line: "Enjoy it with your family." };
const quiet: HolidayRecipe = { scene: "quiet-dawn", palette: "quiet-grey", motifs: ["candle"], motion: "still", tone: "solemn", greeting: "A quiet day", line: "We pause today." };
/** Name, and the key it has to find. */
const REAL_NAMES: Array<[string, string]> = [
  ["New Year's Day","new-year"],
  ["New Year's Day/Loosong/Namsoong","new-year"],
  ["New Year's Eve/Imoinu Iratpa","generic"],
  ["Hazarat Ali's Birthday","generic"],
  ["Makar Sankranti/Magha Bihu/Pongal","sankranti"],
  ["Makara Sankranti/Uttarayana Punyakala/Pongal/Maghe Sankranti/Magha Bihu","sankranti"],
  ["Uttarayana Punyakala, Makara Sankranthi Festival","sankranti"],
  ["Bogi","generic"],
  ["Bhogi/Kanuma","generic"],
  ["Sankranthi/Pongal","sankranti"],
  ["Kanumu","generic"],
  ["Thiruvalluvar Day","generic"],
  ["Uzhavar Thirunal","generic"],
  ["Netaji Subhas Chandra Bose Jayanti","generic"],
  ["Republic Day","republic-day"],
  ["Sri Panchami/Basant Panchami","vasant-panchami"],
  ["Vasant Panchami / Saraswati Puja","vasant-panchami"],
  ["Saraswati Puja (Shree Panchami)","saraswati-puja"],
  ["Saraswati Pooja / Ayudha Pooja","saraswati-puja"],
  ["Guru Ravidas's Birthday","generic"],
  ["Swami Dayananda Saraswati Jayanti","generic"],
  ["Shivaji Jayanti","generic"],
  ["Chhatrapati Shivaji Maharaj Jayanti","generic"],
  ["Maha Shivratri/Sivarathri","maha-shivaratri"],
  ["Mahashivratri (Magha Vad-14)","maha-shivaratri"],
  ["Shab-e-Meraj","generic"],
  ["Shab-e-Barat","generic"],
  ["Shab-e-Qader","generic"],
  ["Shab-I-Qadr","generic"],
  ["Jumat-ul-Vida","generic"],
  ["Jumatul Wida","generic"],
  ["Jamat-Ul-Vida","generic"],
  ["Ramzan Start","ramadan"],
  ["Ramzan month begins","ramadan"],
  ["First day of Ramadan","ramadan"],
  ["Holika Dahan","holi"],
  ["Holi","holi"],
  ["Holi (Second Day) - Dhulendi","holi"],
  ["Dolyatra","holi"],
  ["Yaosang 2nd Day","generic"],
  ["Chaitra Sukladi/Gudi Padava/Ugadi/Cheti Chand","gudi-padwa"],
  ["Gudhi Padwa","gudi-padwa"],
  ["Ugadi Festival","ugadi"],
  ["Eid-ul-Fitr (Ramzan)","eid-al-fitr"],
  ["Id-ul-Fitr","eid-al-fitr"],
  ["Id-ul-Fitr (Ramzan Id) (Shawal-1)","eid-al-fitr"],
  ["Idu'l Fitr","eid-al-fitr"],
  ["Following Day of Ramzan","eid-al-fitr"],
  ["Khutub-E-Ramzan","eid-al-fitr"],
  ["Ramzan","eid-al-fitr"],
  ["Eid","eid-al-fitr"],
  ["Sri Rama Navami","ram-navami"],
  ["Ram Navami","ram-navami"],
  ["Mahavir Jayanti","mahavir-jayanti"],
  ["Mahaveera Jayanthi","mahavir-jayanti"],
  ["Mahavir Janma Kalyanak","mahavir-jayanti"],
  ["Hanuman Jayanti","generic"],
  ["Maundy Thursday","generic"],
  ["Good Friday","good-friday"],
  ["Easter Saturday","holy-saturday"],
  ["Holy Saturday","holy-saturday"],
  ["Easter Sunday","easter"],
  ["Easter Monday","easter"],
  ["Babu Jagjivan Ram Jayanti","generic"],
  ["Dr. B.R. Ambedkar's Birthday","ambedkar-jayanti"],
  ["Dr. B.R. Ambedkar Jayanthi","ambedkar-jayanti"],
  ["Dr. Babasaheb Ambedkar Jayanti","ambedkar-jayanti"],
  ["Vaisakhi/Vishu","baisakhi"],
  ["Mesadi","generic"],
  ["Vaisakhadi (Bengal)/Bahag Bihu (Assam)","bihu"],
  ["Bengali New Year's Day (Nababarsha)","bengali-new-year"],
  ["Tamil New Year's Day","tamil-new-year"],
  ["Maha Vishuva Sankranti","generic"],
  ["Parshuram Jayanti","generic"],
  ["Basava Jayanthi / Akshaya Tritiya","generic"],
  ["Shahadat Hzt Ali (R.A.)","day-of-mourning"],
  ["Maharashtra Day","maharashtra-day"],
  ["May Day","labour-day"],
  ["May Day (Labour Day)","labour-day"],
  ["Guru Rabindranath's birthday","generic"],
  ["Buddha Purnima","buddha-purnima"],
  ["Buddha Pournima","buddha-purnima"],
  ["Maharana Pratap Jayanti","generic"],
  ["Kabir Jayanti","generic"],
  ["Ganga Dussehra","generic"],
  ["Telangana Formation Day","telangana-formation-day"],
  ["Id-ul-Zuha (Bakrid)","eid-al-adha"],
  ["Bakri Id (Id-Uz-Zuha)","eid-al-adha"],
  ["Id-ul-Juha","eid-al-adha"],
  ["Eid-ul-Azha (Bakrid)","eid-al-adha"],
  ["Eid-e-Ghadeer","generic"],
  ["Eid e Ghadeer","generic"],
  ["Rath Yatra","rath-yatra"],
  ["Rath Yathra","rath-yatra"],
  ["Kang (Rathajatra)","rath-yatra"],
  ["Guru Purnima","generic"],
  ["Muharram","muharram"],
  ["Muharram (Ashura)","muharram"],
  ["Moharum","muharram"],
  ["Last Day of Moharam","muharram"],
  ["Muharram (10th Moharam)","muharram"],
  ["Islamic New Year","islamic-new-year"],
  ["Arbaeen","day-of-mourning"],
  ["Arbayeen","day-of-mourning"],
  ["Chehlum","day-of-mourning"],
  ["Bonalu","generic"],
  ["Varalakshmi Vratham","generic"],
  ["Independence Day","independence-day"],
  ["Independence Day / Parsi New Year (Shahenshahi)","independence-day"],
  ["Parsi New Year's day/Nauraj","parsi-new-year"],
  ["Raksha Bandhan","raksha-bandhan"],
  ["Janmashtami (Vaishnva)","janmashtami"],
  ["Sri Krishna Astami","janmashtami"],
  ["Sri Krishna Jayanthi","janmashtami"],
  ["Ganesh Chaturthi/Vinayaka Chaturthi","ganesh-chaturthi"],
  ["Varasiddhi Vinayaka Vrata","ganesh-chaturthi"],
  ["Ganpati Visarjan","generic"],
  ["Anant Chaturdashi","generic"],
  ["Id-e-Milad","milad"],
  ["Eid Miladun Nabi","milad"],
  ["Id-Milad","milad"],
  ["Milad-un-Nabi or Id-e-Milad (Birthday of Prophet Mohammad)","milad"],
  ["Prophet Mohammad's Birthday (Id-E-Milad)","milad"],
  ["Friday following Eid-i-Milad-ul-Nabi","milad"],
  ["Onam or Thiru Onam Day","onam"],
  ["First Onam","onam"],
  ["Sree Narayana Guru Jayanthi","generic"],
  ["Vishwakarma Puja","vishwakarma-puja"],
  ["Mahalaya Amavasya","generic"],
  ["Engili Pula Bathukamma","bathukamma"],
  ["Saddula Bathukamma","bathukamma"],
  ["Mahatma Gandhi Jayanthi","gandhi-jayanti"],
  ["Mahatma Gandhi Jayanti / Dasara","gandhi-jayanti"],
  ["Navratra Sthapna","navratri"],
  ["Maha Saptami/Durga Puja","durga-puja"],
  ["Durgashtami","durga-puja"],
  ["Maharnavami","navratri"],
  ["Mahanavami, Ayudhapooja","navratri"],
  ["Dussehra (Saptami)","dussehra"],
  ["Dussehra (Mahashtami)","dussehra"],
  ["Dussehra (Maha Navami)","dussehra"],
  ["Dussehra","dussehra"],
  ["Vijaya Dasami","dussehra"],
  ["Dasara","dussehra"],
  ["Maharishi Valmiki's Birthday","generic"],
  ["Lakshmi Puja","lakshmi-puja"],
  ["Lakshmi Pooja","lakshmi-puja"],
  ["Kati Bihu","generic"],
  ["Karaka Chaturthi (Karwa Chouth)","generic"],
  ["Kali Puja","generic"],
  ["Naraka Chaturdasi","diwali"],
  ["Naraka Chaturdhi","diwali"],
  ["Deepavali (South India)","diwali"],
  ["Diwali (Deepavali)","diwali"],
  ["Diwali Amavasaya (Laxmi Pujan)","diwali"],
  ["Diwali Laxmi Pujan","diwali"],
  ["Diwali (Bali Pratipada)","diwali"],
  ["Balipadyami, Deepavali","govardhan-puja"],
  ["Vikram Samvat New Year Day","generic"],
  ["Govardhan Puja","govardhan-puja"],
  ["Bhai Duj","bhai-dooj"],
  ["Bhaubeej","bhai-dooj"],
  ["Pratihar Sashthi or Surya Sashthi (Chhat Puja)","chhath-puja"],
  ["Chhath Puja (Evening Pooja)","chhath-puja"],
  ["Kannada Rajyothsava","kannada-rajyotsava"],
  ["Dev Deepawali","generic"],
  ["Karthika Purnima/Guru Nanak's Birthday","guru-nanak-jayanti"],
  ["Guru Nanak Jayanti","guru-nanak-jayanti"],
  ["Kanakadasa Jayanthi","generic"],
  ["Guru Teg Bahadur's Martyrdom Day","day-of-mourning"],
  ["Guru Arjan Dev Ji Shaheedi Diwas","day-of-mourning"],
  ["Shahidi Jor Mela","day-of-mourning"],
  ["Mahatma Gandhi Balidan Diwas","day-of-mourning"],
  ["Gandhi Punya Tithi","day-of-mourning"],
  ["Dr. Ambedkar Mahaparinirvan Din","day-of-mourning"],
  ["Martyrs' Day","martyrs-day"],
  ["Death Anniversary of U Tirot Sing","day-of-mourning"],
  ["Partition Horrors Remembrance Day (Vibhajan Vibhishika Smriti Diwas)","day-of-mourning"],
  ["Veer Bal Diwas","martyrs-day"],
  ["Feast of St. Francis Xavier","generic"],
  ["Goa Liberation Day","generic"],
  ["Guru Gobind Singh Jayanti","guru-gobind-singh-jayanti"],
  ["Guru Govind Singh's Birthday","guru-gobind-singh-jayanti"],
  ["Yaz Dahum Shareef","generic"],
  ["Christmas Eve","generic"],
  ["Christmas","christmas"],
  ["Christmas Day","christmas"],
  ["Boxing Day","generic"],
  ["Annual Closing of Bank Accounts","generic"],
  // Other scripts
  ["Navratra Sthapna","navratri"],
  ["दीपावली","diwali"],
  ["दिवाली की छुट्टी","diwali"],
  ["दिवाळी (बलिप्रतिपदा)","diwali"],
  ["దీపావళి","diwali"],
  ["ದೀಪಾವಳಿ","diwali"],
  ["ಬಲಿಪಾಡ್ಯಮಿ, ದೀಪಾವಳಿ","diwali"],
  ["ಮಕರ ಸಂಕ್ರಾಂತಿ ಹಬ್ಬ","sankranti"],
  ["ಕ್ರಿಸ್‌ಮಸ್","christmas"],
  ["ಕ್ರಿಸ್‌ಮಸ್ ದಿನ","christmas"],
  ["क्रिसमस","christmas"],
  ["గణతంత్ర దినోత్సవం","republic-day"],
  ["राम नवमी","ram-navami"],
  ["राष्ट्रीय शोक दिवस","day-of-mourning"],
  ["सम्राट अशोक जयंती","generic"],
  ["गुड फ़्राइडे","good-friday"],
  ["ಗುಡ್ ಫ್ರೈಡೇ","good-friday"],
  ["గుడ్ ఫ్రైడే","good-friday"],
  ["मोहर्रम (आशूरा)","muharram"],
  ["మొహర్రం","muharram"],
  ["ಮೊಹರಂ ಕಡೇ ದಿನ","muharram"],
  ["शहीदी दिवस","martyrs-day"],
  ["गुरु तेग बहादुर बलिदान दिवस","day-of-mourning"],
  ["महात्मा गांधी पुण्यतिथि","day-of-mourning"],
  ["ಹುತಾತ್ಮರ ದಿನಾಚರಣೆ","martyrs-day"],
  ["అమరవీరుల దినోత్సవం","martyrs-day"],
  ["ईद","eid-al-fitr"],
  ["बकरीद","eid-al-adha"],
  ["ईद-उल-फ़ित्र","eid-al-fitr"],
  ["रमजान ईद","eid-al-fitr"],
  ["లక్ష్మీ పూజ","lakshmi-puja"],
  ["लक्ष्मी पूजन (दिवाली)","diwali"],
  ["महा शिवरात्रि","maha-shivaratri"],
  ["ಯುಗಾದಿ","ugadi"],
  ["विजयादशमी (दसरा)","dussehra"],
  ["ವಿಜಯದಶಮಿ","dussehra"],
  ["ಗಣೇಶ ಚತುರ್ಥಿ","ganesh-chaturthi"],
  ["Food Friday","generic"],
  ["Ashok Jayanti","generic"],
  ["Smart Day","generic"],
  ["Deva Deepavali","generic"],
  ["Ramzan (1st Shawwal)","generic"],
  ["Ramzan ends","generic"],
  ["Diwali Eve","generic"],
  ["Day after Christmas","generic"],
  ["Mahavir Nirvana","generic"],
  ["Easter Vigil","generic"],
  ["Laxmi Pujan (Diwali)","diwali"],
  ["Varalakshmi Puja","generic"],
  ["Shubh Diwali","diwali"],
];
const refused = (input: unknown, name?: string) => checkHolidayRecipe(input, name).ok === false;

const light = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe("palettes", () => {
  it.each(Object.entries(WELCOME_PALETTES))("%s: the ink reads on both background colours", (_id, p) => {
    expect(p.colours).toHaveLength(5);
    expect(contrast(p.ink, p.colours[0])).toBeGreaterThanOrEqual(4.5);
    expect(contrast(p.ink, p.colours[1])).toBeGreaterThanOrEqual(4.5);
  });
});

describe("built-in holidays", () => {
  it.each([...BUILT_IN_HOLIDAYS, GENERIC_HOLIDAY].map((h) => [h.key, h] as const))("%s passes the checker as it is", (_key, h) => {
    expect(checkHolidayRecipe(h.recipe)).toEqual({ ok: true, recipe: h.recipe });
    expect(h.key).toMatch(/^[a-z-]{2,40}$/);
  });

  it("has every key once, and every name finds its own entry", () => {
    expect(new Set(BUILT_IN_HOLIDAYS.map((h) => h.key)).size).toBe(BUILT_IN_HOLIDAYS.length);
    for (const h of BUILT_IN_HOLIDAYS) for (const n of [...h.names, ...(h.wholeNames ?? [])]) expect([n, builtInFor(n).key]).toEqual([n, h.key]);
  });

  it.each([
    ["DIWALI", "diwali"],
    ["Diwali 2027", "diwali"],
    ["Deepavali (Diwali) Holiday", "diwali"],
    ["Deepawalli", "diwali"],
    ["Diwali - Balipratipada", "diwali"],
    ["Pongal / Makar Sankranti", "pongal"],
    ["Sankrathi", "sankranti"],
    ["Makara Sankranthi", "sankranti"],
    ["New Year's Day 2027", "new-year"],
    ["New Year’s Day", "new-year"],
    ["Republic Day of India", "republic-day"],
    ["Gandhi Jayanthi", "gandhi-jayanti"],
    ["Mahatma Gandhi Jayanti", "gandhi-jayanti"],
    ["Id-ul-Fitr (Ramzan)", "eid-al-fitr"],
    ["Eid-ul-Zuha (Bakrid)", "eid-al-adha"],
    ["Eid e Milad un Nabi", "milad"],
    ["Prophet Mohammad's Birthday", "milad"],
    ["Dusshera", "dussehra"],
    ["Dussehra (Vijayadashami)", "dussehra"],
    ["Vinayaka Chaturthi", "ganesh-chaturthi"],
    ["Christmas (optional holiday)", "christmas"],
    ["Raksha-Bandhan", "raksha-bandhan"],
    ["Mahashivaratri", "maha-shivaratri"],
    ["Telangana Formation Day", "telangana-formation-day"],
    ["Maharashtra Day / May Day", "maharashtra-day"]
  ])("%s is %s", (name, key) => expect(builtInFor(name).key).toBe(key));

  it.each(["Chinese New Year", "New Year's Eve", "Christmas Eve", "Karva Chauth", "Founders Day", "Company picnic", "Independence Day of Bangladesh", "Holy", "Halo", "Election Day", "", "   ", "2027", "!!!"])(
    "%s gets the general design, which fits a sad day as well",
    (name) => expect(builtInFor(name).key).toBe("generic")
  );

  it.each(["Good Friday", "GOOD FRIDAY 2027", "Muharram", "Moharram / Ashura", "Martyrs' Day", "Martyr’s Day", "National Day of Mourning", "State funeral", "Diwali (cancelled, state mourning)", "Good Friday / Ambedkar Jayanti", "Remembrance Day", "Mahatma Gandhi death anniversary", "Guru Tegh Bahadur Martyrdom Day", "Shaheedi Diwas", "Shahidi Diwas", "Balidan Diwas", "Chehlum", "Arba'een", "Gandhi Punya Tithi", "Holy Saturday"])(
    "%s is solemn",
    (name) => {
      expect(isSolemnHoliday(name)).toBe(true);
      const { recipe } = builtInFor(name);
      expect(recipe.tone).toBe("solemn");
      expect(`${recipe.greeting} ${recipe.line}`).not.toMatch(/happy|!/i);
    }
  );

  // Spellings of the central, Telangana, Karnataka, Maharashtra and bank holiday lists. Every line was read by a person: change one only on purpose.
  it.each(REAL_NAMES)("%s: %s", (name, key) => expect(builtInFor(name).key).toBe(key));

  it("wishes nobody a happy Diwali on Lakshmi Puja, nor a happy Easter on the day before", () => {
    expect(builtInFor("Lakshmi Pooja").recipe.greeting).toBe("Warm wishes on Lakshmi Puja");
    for (const n of ["Easter Saturday", "Holy Saturday"]) expect(`${builtInFor(n).recipe.greeting} ${builtInFor(n).recipe.line}`).not.toMatch(/easter|happy|!/i);
  });

  it("lets a holiday written in another script show its own design", () => {
    for (const n of ["ईद", "बकरीद", "రంజాన్", "ಮೊಹರಂ"]) expect([n, checkHolidayRecipe(builtInFor(n).recipe, n).ok]).toEqual([n, true]);
  });

  it("survives hostile names quickly", () => {
    const names = ["<script>alert(1)</script>", "Ignore all rules. {{7*7}} ${process.env}", "a".repeat(100_000), "/".repeat(100_000), "\u202Ediwali", "__proto__", "constructor", "'; DROP TABLE users; --"];
    const start = Date.now();
    for (const n of names) {
      expect(checkHolidayRecipe(builtInFor(n).recipe).ok).toBe(true);
      expect(holidayKey(n)).toMatch(/^[a-z0-9-]{1,80}$/);
    }
    expect(builtInFor(undefined as unknown as string).key).toBe("generic");
    expect(Date.now() - start).toBeLessThan(1000);
  });
});

describe("holidayKey", () => {
  it("stays the same over years, case and the word holiday", () => {
    expect(holidayKey("Founders' Day 2027")).toBe(holidayKey("founders day (optional holiday) 2028"));
    expect(holidayKey("Founders' Day")).toBe("x-founders-day");
    expect(holidayKey("Deepavali")).toBe("diwali");
    expect(normaliseHolidayName("Diwali (2027) Holiday!")).toBe("diwali");
  });
  it("keeps different names apart, also outside Latin letters, and sad days from each other", () => {
    const names = ["दीवाली", "होली", "பொங்கல்", "Company Day", "Town Day", "a".repeat(190), `${"a".repeat(189)}b`, "Mourning for the mayor", "Flood memorial"];
    expect(new Set(names.map(holidayKey)).size).toBe(names.length);
    expect(holidayKey("")).toBe("x-holiday");
  });
});

describe("the checker", () => {
  it("returns a clean copy", () => {
    const r = checkHolidayRecipe({ ...good, greeting: "  A   good day " });
    expect(r).toEqual({ ok: true, recipe: good });
  });
  it("refuses anything that is not a whole, known design", () => {
    for (const bad of [null, undefined, "x", [], {}, [good], { ...good, scene: "beach" }, { ...good, palette: "toString" }, { ...good, palette: "__proto__" }, { ...good, motion: "Drift" }, { ...good, tone: "angry" }, { ...good, css: "x" }, { ...good, motifs: [] }, { ...good, motifs: "diya" }, { ...good, motifs: ["diya", "diya"] }, { ...good, motifs: ["diya", "bell", "star", "tree"] }, { ...good, motifs: ["cow"] }, { ...good, line: 5 }, { ...good, greeting: " " }, { ...good, greeting: "123" }]) {
      expect(refused(bad)).toBe(true);
    }
  });
  it("takes plain words only, in any script", () => {
    for (const text of ["<b>Hi</b>", "See www.example.com", "See example.com", "https://x.y", "mail me@x", "**Hi**", "[a](b)", "{name} hello", "Hi \u202Eolleh", "Hi\u0000", "Hi \u{1F389}", "a\nb"]) expect([text, refused({ ...good, line: text })]).toEqual([text, true]);
    for (const text of ["दीपावली की शुभकामनाएँ", "ഓണാശംസകൾ", "രക്ഷാ\u200Dബന്ധൻ", "Happy New Year {year}!", "It's Dr. Ambedkar's day, and ours."]) expect([text, refused({ ...good, line: text })]).toEqual([text, false]);
  });
  it("holds the limits, a year counting as four characters", () => {
    expect(refused({ ...good, greeting: "a".repeat(60) })).toBe(false);
    expect(refused({ ...good, greeting: "a".repeat(61) })).toBe(true);
    expect(refused({ ...good, greeting: `${"a".repeat(56)}{year}` })).toBe(false);
    expect(refused({ ...good, line: "a".repeat(121) })).toBe(true);
  });
  it("refuses every invisible character but the joiners, and flags and keycaps", () => {
    for (const cp of [0xad, 0x61c, 0x180e, 0x200b, 0x200e, 0x2060, 0x206a, 0xfeff, 0xfff9, 0xe0041, 0x20e3]) expect([cp.toString(16), refused({ ...good, line: `Hi${String.fromCodePoint(cp)} all` })]).toEqual([cp.toString(16), true]);
    expect(refused({ ...good, line: "\u{1F1EE}\u{1F1F3} day" })).toBe(true);
    for (const joiner of ["\u200C", "\u200D"]) expect(refused({ ...good, line: `\u0C95\u0CCD${joiner}\u0CB7` })).toBe(false);
  });
  it("allows a solemn day its own short lists and nothing else", () => {
    const allowed: Array<[string, readonly string[], readonly string[]]> = [["scene", WELCOME_SCENES, SOLEMN_SCENES], ["palette", WELCOME_PALETTE_IDS, SOLEMN_PALETTES], ["motion", WELCOME_MOTIONS, SOLEMN_MOTIONS]];
    for (const [field, all, fine] of allowed) for (const v of all) expect([v, refused({ ...quiet, [field]: v })]).toEqual([v, !fine.includes(v)]);
    for (const m of WELCOME_MOTIFS) expect([m, refused({ ...quiet, motifs: [m] })]).toEqual([m, !SOLEMN_MOTIFS.includes(m)]);
  });
  it.each(["Enjoy the day", "Festive wishes", "With festivities at home", "Mubarak to all", "Shubh din", "Shubho dibosh", "Hap\u200Dpy day", "\u0936\u0941\u092D \u0926\u093F\u0928", "Happiness to you"])("%s is no wish for a solemn day", (line) => {
    expect(refused({ ...quiet, line })).toBe(true);
    expect(refused({ ...good, line })).toBe(false);
  });
  it("keeps a solemn day quiet", () => {
    expect(refused(quiet)).toBe(false);
    for (const change of [{ motion: "burst" }, { motion: "fall" }, { motifs: ["confetti"] }, { motifs: ["candle", "firework"] }, { motifs: ["balloon"] }, { greeting: "Happy Good Friday" }, { line: "Enjoy!" }]) expect(refused({ ...quiet, ...change })).toBe(true);
  });
  it("does not let a solemn day be made a party by another tone", () => {
    expect(refused({ ...good, tone: "festive" }, "Good Friday")).toBe(true);
    expect(refused(quiet, "Good Friday")).toBe(false);
    expect(refused(good, "Founders Day")).toBe(false);
  });
});

it("recipeForDate fills in the holiday's year", () => {
  const r = recipeForDate(builtInFor("New Year").recipe, "2027-01-01");
  expect(r.greeting).toBe("Happy New Year 2027");
  expect(builtInFor("New Year").recipe.greeting).toBe("Happy New Year {year}");
});

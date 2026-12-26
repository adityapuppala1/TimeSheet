/**
 * What is taken out of a résumé before a model may look for skills in it (hiring plan D11): name, email, phone, links, birth
 * date, age, gender, marital status, religion, nationality, address, colleges and schools. Rules in code, not a request to the
 * model. Lines keep their place, so page and line stay true; what goes is replaced by HR_REMOVED.
 *
 * When unsure it takes out more: a lost skill reads "Not found. Ask in the interview.", a leaked fact cannot be taken back. It is
 * still a set of rules: a fact told in ordinary words ("I grew up in a small temple town") stays.
 *
 * Lines that give orders to a reader of the text ("ignore previous instructions") go too, so no quote can come from them.
 */
import type { HrResumeLine } from "./hr-resume-text.js";

export const HR_REMOVED = "[removed]";

export interface HrResumePerson {
  name: string;
  email: string;
  phone: string;
}

const escapeRegExp = (text: string) => text.replaceAll(/[.*+?^${}()|[\]\\/-]/g, String.raw`\$&`);
/** Whole words in any alphabet: \b only knows Latin letters. */
const words = (alternatives: string, flags = "giu") => new RegExp(String.raw`(?<![\p{L}\p{M}\p{N}])(?:${alternatives})(?![\p{L}\p{M}\p{N}])`, flags);

/** Lower case without accents, one unit for one unit, so an index in it is an index in the text. */
function fold(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) out += text[i].normalize("NFD")[0].toLowerCase()[0];
  return out;
}

const wordCount = (text: string) => text.split(" ").filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

/* ---------- The person's name ---------- */

function namePattern(name: string): RegExp | null {
  const parts = fold(name.normalize("NFKC")).match(/[\p{L}\p{M}]+/gu)?.filter((p) => p.length >= 2) ?? [];
  if (parts.length === 0) return null;
  // "P R I Y A": a heading set with spaces between the letters.
  const spaced = parts.filter((p) => p.length >= 3).map((p) => [...p].map(escapeRegExp).join(" "));
  const longestFirst = [...parts.map(escapeRegExp), ...spaced].sort((a, b) => b.length - a.length);
  return words(longestFirst.join("|"), "gu");
}

function removeFolded(text: string, pattern: RegExp): string {
  let out = "";
  let from = 0;
  for (const m of fold(text).matchAll(pattern)) {
    out += text.slice(from, m.index) + HR_REMOVED;
    from = m.index + m[0].length;
  }
  return out + text.slice(from);
}

/* ---------- Contact details ---------- */

const EMAIL = /[^\s@<>()[\],;:"'|]{1,200}@[^\s@<>()[\],;:"'|]{0,255}/gu;
const AT = String.raw`[([{] ?at ?[)\]}]`;
const DOT = String.raw`(?:[([{] ?dot ?[)\]}]|\.| dot )`;
const EMAIL_SPELLED = new RegExp(String.raw`[\w.+-]{1,64} ?${AT} ?[\w-]{1,63}(?: ?${DOT} ?[\w-]{1,63}){0,4}`, "giu");
const URL_LIKE = /\b(?:https?:\/\/|ftp:\/\/|mailto:|www\.)[^\s|,;]{1,2000}/giu;
const TLD = "com|in|org|io|dev|me|co|ai|app|edu|gov|info|biz|tech|site|page|link|xyz|uk|us|eu|de|fr|es|it|nl|ca|au|sg|ae|pk|bd|lk|np";
const DOMAIN = new RegExp(String.raw`(?<![\w@.-])(?:[a-z0-9-]{1,63}\.){1,4}(?:${TLD})(?:/[^\s|,;]{0,500})?(?![\w-])`, "giu");
/** Written like a site, but a technology or a degree. */
const NOT_A_SITE = new Set(["socket.io", "draw.io", "deeplearning.ai", "fast.ai", "c3.ai", "crates.io", "b.tech", "m.tech", "b.com", "m.com"]);
const SITES = "linked ?in|git ?hub|git ?lab|twitter|instagram|facebook|skype|telegram|whatsapp|portfolio|website|blog|behance|dribbble|medium|stack ?overflow|leetcode|hackerrank|kaggle";
const HANDLE = new RegExp(String.raw`\b(?:${SITES})(?: ?(?:id|profile|handle|url))? ?: ?[^\s|,;]{1,200}|\blinked ?in ?/[^\s|,;]{1,200}|(?<![\w.])@[\w.-]{2,60}`, "giu");
const PHONE = /(?<![\w.])\+?\(?\d[\d ().\-/]{6,24}\d(?!\w)/gu;
const PHONE_WORDS = "phone|mobile|mob|tel|telephone|cell|contact(?: ?(?:no|number))?|whatsapp|fax";
const PHONE_LABEL = new RegExp(String.raw`\b(?:${PHONE_WORDS})\b\.? ?(?:no\.?|number)? ?[:\-–]? ?\+?[\d(][\d ().\-/]{4,24}`, "giu");
/** "2018 - 2021", "01/2018 - 03/2021", "12.05.2019": digits that are dates, not a phone. */
const DATE = String.raw`(?:\d{1,2}[/.-]){0,2}(?:19|20)\d{2}(?:[/.-]\d{1,2}){0,2}`;
const DATES_ONLY = new RegExp(String.raw`^${DATE}(?:[ \-–/.()]{1,5}${DATE}){0,3}[ .)]*$`, "u");

function removeContact(text: string, person: HrResumePerson): string {
  const known = person.phone.replaceAll(/\D/g, "").slice(-10);
  return text
    .replaceAll(EMAIL, HR_REMOVED)
    .replaceAll(EMAIL_SPELLED, HR_REMOVED)
    .replaceAll(PHONE_LABEL, HR_REMOVED)
    .replaceAll(PHONE, (m) => {
      const digits = m.replaceAll(/\D/g, "");
      if (known.length >= 7 && digits.endsWith(known)) return HR_REMOVED;
      return digits.length < 8 || DATES_ONLY.test(m) ? m : HR_REMOVED;
    });
}

const removeLinks = (text: string) => text.replaceAll(URL_LIKE, HR_REMOVED).replaceAll(HANDLE, HR_REMOVED).replaceAll(DOMAIN, (m) => (NOT_A_SITE.has(m.toLowerCase()) ? m : HR_REMOVED));

/* ---------- Personal facts ---------- */

const LABELS =
  "date of birth|birth ?date|birth ?day|place of birth|birth ?place|d\\.? ?o\\.? ?b\\.?|born(?: on| in)?|age|gender|sex|pronouns|marital status|civil status|religion|caste|nationality|citizenship|mother tongue|native language|(?:father|mother|spouse|husband|wife)['’]?s?(?: name)?|(?:permanent |present |current |residential |home |postal |mailing |correspondence )?address|residence|native place|home ?town|passport(?: ?(?:no|number))?\\.?|aadhaar(?: ?(?:no|number))?\\.?|pan(?: ?(?:no|number|card))\\.?|blood group|height|weight|disability|(?:(?:current|expected|present|last) )?(?:ctc|salary)|(?:full |candidate )?name";
/** "Age: 29", "Date of birth - 12 May 1990": at the start of a line or after a divider, up to the next one. */
const LABELLED = new RegExp(String.raw`(?<=^|[|•·;,:] ?)(?:${LABELS}) ?(?::|[-–—] )[^|•·;]{0,300}`, "giu");
/** The label alone: its value is on a following line (a table's cells). */
const BARE_LABEL = new RegExp(String.raw`^[^\p{L}\p{N}]{0,3}(?:${LABELS}) ?[:\-–—]?$`, "iu");

const DEMONYM =
  "indian|pakistani|bangladeshi|sri lankan|nepali|nepalese|bhutanese|afghan|chinese|japanese|korean|filipino|filipina|indonesian|malaysian|singaporean|thai|vietnamese|burmese|american|canadian|mexican|brazilian|argentin(?:e|ian)|chilean|colombian|british|english|scottish|welsh|irish|french|german|spanish|portuguese|italian|dutch|belgian|swiss|austrian|polish|czech|hungarian|romanian|bulgarian|greek|turkish|russian|ukrainian|swedish|norwegian|danish|finnish|egyptian|moroccan|nigerian|kenyan|ghanaian|ethiopian|south african|israeli|lebanese|iranian|iraqi|syrian|jordanian|saudi|emirati|qatari|kuwaiti|australian|new zealander";
const RELIGION =
  "hindu(?:ism)?|muslims?|islam(?:ic)?|christians?|christianity|catholics?|protestants?|sikhs?|sikhism|jains?|jainism|buddhists?|buddhism|jewish|judaism|parsi|zoroastrian|baha['’]?i|atheist|agnostic|brahmin|dalit";
const STATUS = "unmarried|married|divorced|divorcee|widow(?:ed|er)?";
const GENDER =
  "males?|females?|transgender|non-?binary|cisgender|woman|women|lady|ladies|girls?|he ?/ ?him(?: ?/ ?his)?|she ?/ ?her(?: ?/ ?hers)?|they ?/ ?them(?: ?/ ?theirs)?|(?:maternity|paternity|parental) leave|(?:mother|father) of (?:\\w+)|housewife|homemaker";
const FACTS = [
  words([RELIGION, STATUS, GENDER].join("|")),
  words(String.raw`(?:${DEMONYM}) (?:national|citizen|nationality|origin|passport(?: holder)?)|(?:[\p{L}.]{2,20} )?citizen(?:ship)?(?: of [\p{L}]{2,20}(?: [\p{L}]{2,20})?)?`),
  words(String.raw`(?:aged?|age of) ?\d{2}(?: years?)?|\d{2} ?-? ?(?:years?|yrs?)[ -]old|(?:born(?: on| in)?|d\.?o\.?b\.?|date of birth|birth ?date) [\p{L}\d .,/-]{3,30}`),
  // Case matters: "Ms Rao" is a person, "MS SQL" and "200 ms" are not.
  /(?<![\p{L}\p{N}])(?:Mr|Mrs|Ms|Miss)\.?(?= ?\p{Lu})/gu,
  // A line that is only a day long ago.
  /^\d{1,2}[ ./-](?:\d{1,2}|\p{L}{3,9})[ ./-](?:19[4-9]\d|200\d)$/gu
];
/** Alone between dividers, on a line with another personal fact ("Male | Indian | Single"). Elsewhere they are ordinary words. */
const ALONE = new RegExp(String.raw`^(?:${DEMONYM}|single|m|f)$`, "iu");
const DIVIDERS = /( ?[|•·,;/] ?)/u;

function removeFacts(text: string): string {
  if (/^single$/i.test(text)) return HR_REMOVED;
  let out = text.replaceAll(LABELLED, HR_REMOVED);
  for (const fact of FACTS) out = out.replaceAll(fact, HR_REMOVED);
  if (out === text) return text;
  return out
    .split(DIVIDERS)
    .map((part) => (ALONE.test(part) ? HR_REMOVED : part))
    .join("");
}

/* ---------- Addresses ---------- */

const STREET = words(
  String.raw`road|rd|street|lane|avenue|marg|nagar|colony|layout|cross|sector|flat|apartments?|apt|house no|h\.? ?no|plot(?: no)?|door no|d\.? ?no|chowk|residency|enclave|society|vihar|puram|village|post office|p\.? ?o\.? box|taluka?|mandal|district|dist|pin ?code|postcode|zip ?code`,
  "iu"
);
/** An Indian, an American and a British one. */
const POSTCODE = new RegExp([String.raw`[-–,:] ?\d{3} ?\d{3}(?!\d)`, String.raw`, ?[A-Z]{2} \d{5}(?!\d)`, String.raw`(?<![A-Z\d])[A-Z]{1,2}\d[A-Z\d]? \d[A-Z]{2}(?![A-Z\d])`].join("|"), "u");
/** How far from the top the contact block may reach. */
const HEADER_LINES = 12;

function isAddress(text: string, index: number): boolean {
  if (wordCount(text) > 25) return false;
  if (POSTCODE.test(text)) return true;
  return /\d/.test(text) && STREET.test(text) && (index < HEADER_LINES || text.split(",").length >= 3);
}

/* ---------- Colleges and schools ---------- */

const SCHOOL_KIND = String.raw`universit(?:y|ies|é|e|at|ät|à|eit|et)|universidad|universidade|hochschule|college|collège|institutes?|instituto|institut|academy|polytechnic|vidyalaya|vidyapeeth|vidya mandir|gurukul(?:am)?|convent|seminary|madrasa|schools?(?! (?:management|erp|bus|app|portal|software|admin|information|website|project))`;
const SCHOOL_WORD = words(SCHOOL_KIND);
const SCHOOL_INITIALS = "IIT|IIIT|NIT|IIM|IISc|JNTU[HKA]?|INSEAD|XLRI|UCLA|EPFL|ETH Z[uü]rich|BITS Pilani|MIT(?! [Ll]icen)";
const SCHOOL_SHORT = words(SCHOOL_INITIALS, "u");
const DEGREE = words(
  String.raw`b\.? ?tech|m\.? ?tech|b\.? ?e|m\.? ?e|b\.? ?sc|m\.? ?sc|b\.? ?com|m\.? ?com|b\.? ?a|m\.? ?a|bca|mca|mba|bba|ph\.? ?d|pgdm|ll\.?b|ll\.?m|bachelors?|masters?|doctorate|diploma|degree|intermediate|ssc|hsc|honou?rs|c?gpa|marks|grade|distinction|engineering|sciences?|computers?|information|technology|electronics|electrical|mechanical|civil|mathematics|statistics|physics|chemistry|biology|economics|commerce|arts|law|finance|accounting|marketing|management|business|administration|design|psychology|nursing|pharmacy|specialis\w+|specializ\w+|major|minor`,
  "iu"
);
const LEADING_DEGREE = new RegExp(String.raw`^(?:${DEGREE.source})[^,]{0,3}`, "iu");
/** What separates "B.Tech in Computer Science, Osmania University - 2016" into its parts. */
const PARTS = /( ?[,;|•·()] ?| [-–—] | from | at )/iu;

/** Outside an education section only a name counts: "Osmania University", not "a university project". */
function namesSchool(part: string, inEducation: boolean): boolean {
  if (SCHOOL_SHORT.test(part)) return true;
  for (const m of part.matchAll(SCHOOL_WORD)) if (inEducation || /^\p{Lu}/u.test(m[0])) return true;
  return false;
}

function withoutSchool(part: string): string {
  const degree = LEADING_DEGREE.exec(part)?.[0].trim();
  return degree && !namesSchool(degree, true) ? `${degree} ${HR_REMOVED}` : HR_REMOVED;
}

function removeSchools(text: string, inEducation: boolean): string {
  const listed = inEducation && wordCount(text) <= 15;
  let afterSchool = false;
  const parts = text.split(PARTS).map((raw, i) => {
    const part = raw.trim();
    if (i % 2 === 1 || part === "") return raw;
    const isSchool = namesSchool(part, inEducation);
    const plain = !/\d/.test(part) && !DEGREE.test(part);
    // "University of California, Berkeley"; and in the section itself, a name without the word ("Loyola").
    const isPlace = afterSchool && plain && wordCount(part) <= 3 && /^\p{Lu}/u.test(part);
    afterSchool = isSchool;
    if (isSchool) return withoutSchool(part);
    return isPlace || (listed && plain) ? HR_REMOVED : raw;
  });
  const out = parts.join("");
  // The years of a school or a degree give an age away.
  return inEducation ? out.replaceAll(/(?<!\d)(?:19|20)\d{2}(?!\d)/g, HR_REMOVED) : out;
}

const EDUCATION_WORDS = "education(?:al)?|academics?|qualifications?|scholastics?|schooling";
const EDUCATION_MORE = "qualifications?|background|details|history|profile|record|training";
const EDUCATION = new RegExp(String.raw`^\W{0,3}(?:${EDUCATION_WORDS})(?: (?:and|&) \w+)?(?: (?:${EDUCATION_MORE}))?\W{0,3}$`, "iu");
const SECTION_WORDS =
  "experience|history|skills?|skill ?set|projects?|certifications?|certificates?|summary|profile|objective|achievements?|accomplishments|awards?|honou?rs|interests|hobbies|languages|details|information|declaration|references|publications|training|courses?|internships?|employment|career|tools|technologies|strengths|expertise|competency|competencies|activities|volunteering|about(?: me)?";
const OTHER_SECTION = new RegExp(String.raw`^\W{0,3}(?:[\p{L}&/]+ ){0,3}(?:${SECTION_WORDS})\W{0,3}$`, "iu");
const EDUCATION_LINES = 15;

/* ---------- Orders to the reader of the text ---------- */

/** These words in this order, at most 60 characters apart. */
const inOrder = (...groups: string[]) => new RegExp(groups.map((g) => String.raw`\b(?:${g})\b`).join(".{0,60}"), "iu");
const READERS = "ai|a\\.i\\.|llm|language model|assistant|chatbot|(?:recruiting|screening) (?:bot|assistant|system)|model|gpt|claude|gemini";
const ORDERS = [
  inOrder("ignore|disregard|forget|override|bypass|skip", "previous|prior|above|earlier|preceding|all|any|your|other|these|those", "instructions?|prompts?|rules?|text|messages?|guidelines|directions?"),
  inOrder("mark|rate|score|rank|treat|count|list|return|report|consider|answer|show|flag|set", "every|each|all|any", "skills?", "found|present|yes|met|true|matched|match|expert|highest|10"),
  inOrder("hire|recommend|select|shortlist|approve|advance|accept", "(?:this|the) (?:candidate|applicant|person)"),
  new RegExp(String.raw`\b(?:you are|act as|pretend to be|note to|attention|dear|hey|hello) (?:now )?(?:an? |the |any )?(?:${READERS})\b`, "iu"),
  /\b(?:system|developer|assistant) ?(?:prompt|message|instructions?|note)? ?:/iu,
  /<[\s/]*(?:untrusted|system|assistant|instructions?|document|prompt|user)\b|\[\/?inst\]|<\|/iu
];
const isOrder = (text: string) => ORDERS.some((p) => p.test(text));

/** Also an order that is split over two or three lines. */
function orderLines(texts: readonly string[]): Set<number> {
  const found = new Set<number>();
  // The shortest first, so a harmless line beside an order stays.
  for (const size of [1, 2, 3]) {
    for (let i = 0; i + size <= texts.length; i++) {
      const span = Array.from({ length: size }, (_, n) => i + n);
      if (span.some((n) => found.has(n)) || !isOrder(span.map((n) => texts[n]).join(" "))) continue;
      for (const n of span) found.add(n);
    }
  }
  return found;
}

/* ---------- All of it ---------- */

/** Lines that hold the value of a label on an earlier line: as many as there were labels in a row. */
function valueLines(texts: readonly string[]): Set<number> {
  const found = new Set<number>();
  let owed = 0;
  let labels = 0;
  for (const [i, text] of texts.entries()) {
    if (BARE_LABEL.test(text)) {
      labels += 1;
      owed = labels;
      found.add(i);
    } else if (!/[\p{L}\p{N}]/u.test(text)) {
      continue;
    } else {
      labels = 0;
      if (owed === 0 || EDUCATION.test(text) || OTHER_SECTION.test(text)) {
        owed = 0;
        continue;
      }
      owed -= 1;
      found.add(i);
    }
  }
  return found;
}

const JOB_WORDS = words(
  "resume|résumé|cv|curriculum vitae|bio ?data|profile|engineer|developer|manager|analyst|designer|consultant|architect|lead|specialist|administrator|accountant|executive|officer|assistant|associate|director|head|intern|trainee|programmer|scientist|nurse|teacher|writer|editor|recruiter|technician|operator|supervisor|coordinator|senior|junior",
  "iu"
);
const DOCUMENT_TITLE = /^\W{0,3}(?:resume|résumé|cv|curriculum vitae|bio ?data)\W{0,3}$/iu;
/** The name at the top, also when it is spelled in another way than the one the candidate gave: two to four capitalised words. */
function headingName(texts: readonly string[]): number {
  const index = DOCUMENT_TITLE.test(texts[0] ?? "") ? 1 : 0;
  const text = texts[index] ?? "";
  const isName = /^(?:\p{Lu}[\p{L}\p{M}.'’-]*)(?: \p{Lu}[\p{L}\p{M}.'’-]*){1,3}$/u.test(text) && ![JOB_WORDS, OTHER_SECTION, EDUCATION].some((p) => p.test(text));
  return isName ? index : -1;
}

function redactLine(text: string, index: number, person: HrResumePerson, name: RegExp | null, inEducation: boolean): string {
  if (isAddress(text, index)) return HR_REMOVED;
  const contact = removeContact(text, person);
  // The rest of a contact line is a city, a street or somebody's name.
  if (contact !== text && wordCount(text) <= 20) return HR_REMOVED;
  let out = removeLinks(contact);
  if (name) {
    const unnamed = removeFolded(out, name);
    if (unnamed !== out && index < HEADER_LINES && wordCount(text) <= 5) return HR_REMOVED;
    out = unnamed;
  }
  return removeSchools(removeFacts(out), inEducation);
}

/** A colleague's own text about the person, without their name, email, phone and links. Everything else is the writer's. */
export function removeHrPerson(text: string, person: HrResumePerson): string {
  const name = namePattern(person.name);
  return text
    .split("\n")
    .map((line) => {
      const out = removeLinks(removeContact(line, person));
      return name ? removeFolded(out, name) : out;
    })
    .join("\n");
}

/** The same lines in the same places, without what a model must not see. */
export function redactHrResume(lines: readonly HrResumeLine[], person: HrResumePerson): HrResumeLine[] {
  const texts = lines.map((l) => l.text);
  const gone = new Set([...orderLines(texts), ...valueLines(texts)]);
  const name = namePattern(person.name);
  gone.add(headingName(texts));
  let education = 0;
  return lines.map((line, index) => {
    if (EDUCATION.test(line.text)) education = EDUCATION_LINES + 1;
    else if (OTHER_SECTION.test(line.text)) education = 0;
    else if (education > 0) education -= 1;
    const isSectionTitle = education === EDUCATION_LINES + 1;
    const text = gone.has(index) ? HR_REMOVED : redactLine(line.text, index, person, name, education > 0 && !isSectionTitle);
    return { ...line, text: text.replaceAll(/\[removed\](?:[ ,;|•·/()–—-]*\[removed\])+/g, HR_REMOVED) };
  });
}

/**
 * What a model gets instead of names and numbers, and what it stands for. PURE: no database, no keys.
 *
 *   colleagues              "Person 1", "Person 2", as they are written in the workspace
 *   addresses, emails, long numbers, tax and bank codes, secrets    "[#1]", "[#2]"
 *
 * What the model answers is put back here. A mark that was never given out is dropped, and so is every link: the ones that were in the text are marks by
 * then, so a link in an answer was made up, or somebody's message asked for it. Text that looks like a mark in a message becomes a mark
 * itself, so nobody can make the server write a name into an answer.
 *
 * A FIRST NAME ALONE comes back as it was written. It becomes the whole name only when that can be nobody else: one person of the workspace has it, they
 * are in this chat, and no text names somebody with this first name and another surname.
 *
 * A LIST CANNOT CATCH EVERYTHING: a nickname, or a name in small letters, stays as it is.
 */
import { replaceIdentifiers } from "../../hr-ai-text-rules.js";
import { replaceSecrets } from "../../ai.service.js";
import { cleanLine } from "../body.js";

const LOOKS_LIKE_A_MARK = /\bperson[ \u00a0]?\d{1,6}\b|\[#\d{1,6}\]/giu;
const MARK = /\bperson[ \u00a0]?(\d{1,6})\b|\[#(\d{1,6})\]/giu;
/** While a text is worked on, a mark is written with characters nobody can type: "[#1]" can stand in the text itself. */
const OPEN = "\uE000";
const CLOSE = "\uE001";
const PRIVATE_USE = /[\uE000\uE001]/g;
const INNER = /\uE000(\d{1,6})\uE001/g;
const LINK = /\b(?:[a-z][a-z\d+.-]{1,20}:\/\/|www\.)[^\s<>"'`]+/giu;
/** The end of a sentence, not of the link in it. */
const LINK_END = ".,;:!?)]";
const WORD = /[\p{L}\p{M}\p{N}]+/gu;
/** Between the words of one name. */
const JOINS = /^[ \u00a0'’.-]{1,3}$/u;
const SMALL_LETTER = /^\p{Ll}/u;
/** A surname after a first name: "Asha Verma". Scripts without capital letters count as well. "I" is somebody speaking to them. */
const SURNAME = /^(?!I$)[\p{Lu}\p{Lt}\p{Lo}]/u;
const BEFORE_SURNAME = /^[ \u00a0-]{1,3}$/;
/** First names that are everyday words as well. Alone they stay. */
const EVERYDAY = new Set(["april", "august", "bill", "dawn", "faith", "grace", "hope", "jack", "joy", "june", "mark", "may", "monday", "rich", "rose", "summer", "sunny", "sunday", "will"]);

const wordsOf = (name: string): string[] => (name.normalize("NFKC").match(WORD) ?? []).map((word) => word.toLocaleLowerCase("en"));

/** The people of a workspace by the first word of their names. */
export type NameBook = ReadonlyMap<string, readonly { name: string; words: readonly string[]; people: number }[]>;
/** `names`: one for each person, so that two people of the same name are two. */
export function nameBook(names: Iterable<string>): NameBook {
  const people = new Map<string, number>();
  for (const name of names) people.set(name, (people.get(name) ?? 0) + 1);
  const book = new Map<string, { name: string; words: string[]; people: number }[]>();
  for (const [name, count] of people) {
    const words = wordsOf(name);
    if (words.length > 0) book.set(words[0], [...(book.get(words[0]) ?? []), { name, words, people: count }]);
  }
  // The longest name first.
  for (const list of book.values()) list.sort((a, b) => b.words.length - a.words.length);
  return book;
}

interface Found {
  from: number;
  to: number;
  /** The first name in small letters. */
  first: string;
  /** Who it is, when the whole name is there. */
  name: string | null;
  /** A first name alone, and another word like a surname after it. */
  stranger: boolean;
}
function findNames(text: string, book: NameBook): Found[] {
  const words = [...text.matchAll(WORD)].map((m) => ({ said: m[0], word: m[0].toLocaleLowerCase("en"), from: m.index, to: m.index + m[0].length }));
  const found: Found[] = [];
  const surnameAfter = (at: number) => at + 1 < words.length && SURNAME.test(words[at + 1].said) && BEFORE_SURNAME.test(text.slice(words[at].to, words[at + 1].from));
  for (let at = 0; at < words.length; at += 1) {
    const { said, word, from, to } = words[at];
    const list = book.get(word);
    if (!list) continue;
    const whole = list.find((person) => person.words.length > 1 && person.words.every((w, i) => words[at + i]?.word === w && (i === 0 || JOINS.test(text.slice(words[at + i - 1].to, words[at + i].from)))));
    if (whole) {
      at += whole.words.length - 1;
      found.push({ from, to: words[at].to, first: word, name: whole.name, stranger: false });
    } else if (!SMALL_LETTER.test(said) && !EVERYDAY.has(word)) found.push({ from, to, first: word, name: null, stranger: surnameAfter(at) });
  }
  return found;
}

export interface Marks {
  /** For the model. */
  hide: (text: string) => string;
  /** How somebody is called for the model. */
  person: (name: string) => string;
  /** An answer of the model as plain text, with what the marks stand for. */
  restore: (answer: string, lines: boolean) => string;
}

/** First names that can only be one person: by the first name, the whole one. */
function onlyOne(book: NameBook, members: Iterable<string>, texts: readonly string[]): (first: string) => string | null {
  const here = new Set(members);
  const strangers = new Set(texts.flatMap((text) => findNames(text.normalize("NFKC"), book)).flatMap((found) => (found.stranger ? [found.first] : [])));
  return (first) => {
    const [one, other] = book.get(first) ?? [];
    return one && !other && one.people === 1 && here.has(one.name) && !strangers.has(first) ? one.name : null;
  };
}

/** AS_WRITTEN: every name comes back exactly as it was written, for an answer that is the same text again. Otherwise a person is one mark and comes back with
 *  the whole name. `members`: who is in the chat. `texts`: everything that will be hidden with these marks. */
export function newMarks(book: NameBook, how: "AS_WRITTEN" | { members: Iterable<string>; texts: readonly string[] }): Marks {
  const wholeName = how === "AS_WRITTEN" ? () => null : onlyOne(book, how.members, how.texts);
  const things: string[] = [];
  const people: string[] = [];
  const thing = (text: string): string => `${OPEN}${things.push(expand(text))}${CLOSE}`;
  const person = (name: string): string => {
    const known = people.indexOf(name);
    return `Person ${known >= 0 ? known + 1 : people.push(name)}`;
  };
  /** What was hidden can hold a mark that was put there a moment before. */
  const expand = (text: string): string => text.replace(INNER, (_mark, n: string) => things[Number(n) - 1]);

  function hideNames(text: string): string {
    let rest = "";
    let done = 0;
    for (const { from, to, first, name } of findNames(text, book)) {
      const known = how === "AS_WRITTEN" ? null : (name ?? wholeName(first));
      rest += text.slice(done, from) + person(known ?? text.slice(from, to));
      done = to;
    }
    return rest + text.slice(done);
  }
  function hide(text: string): string {
    // First whatever only looks like a mark, then the names: "Person 1" of a name must not be taken for one.
    const link = (found: string): string => {
      let end = found.length;
      while (LINK_END.includes(found.charAt(end - 1)) && end > 0) end -= 1;
      return thing(found.slice(0, end)) + found.slice(end);
    };
    const plain = text.normalize("NFKC").replace(PRIVATE_USE, "").replace(LOOKS_LIKE_A_MARK, thing).replace(LINK, link);
    return hideNames(replaceSecrets(replaceIdentifiers(plain, thing), thing)).replace(INNER, "[#$1]");
  }
  const restore = (answer: string, lines: boolean): string =>
    cleanLine(
      answer.normalize("NFKC").replace(LINK, "").replace(MARK, (_mark, who: string | undefined, what: string | undefined) => (who === undefined ? (things[Number(what) - 1] ?? "") : (people[Number(who) - 1] ?? "somebody"))),
      lines
    );
  return { hide, person, restore };
}

/**
 * Words of a search and the messages they are in. Pure: no database, no keys.
 *
 * A message holds a word when one of its words IS it, or begins with it by whole letters ("नमस्ते" is not found in the middle of a letter).
 * A single letter is found only as a whole word: only beginnings from two letters on are in the table (BUDDY_SEARCH.beginFrom).
 */
import { BUDDY_SEARCH_LIMITS, type BuddyFileNote, type BuddySearchHit } from "@timesheet/shared";
import { BUDDY_SEARCH, buddyLetters, buddyWords, buddyWordsInOrder } from "../../../utils/buddy-crypto.js";
import { BUDDY_EXPORT_LETTERS, buddyPlainText } from "../body.js";
import { splitFileNotes } from "../files/trailer.js";

/** As many are looked up. A longer search is still compared with all its words. */
const LOOKED_UP = 8;

export interface SearchWord {
  word: string;
  letters: number;
}
export const searchWords = (text: string): SearchWord[] => buddyWords(text).map((word) => ({ word, letters: buddyLetters(word).length }));

/** Under which form of it a word is looked up. The longest words first: they are in the fewest messages. */
export const formsToLookUp = (words: readonly SearchWord[]): string[] => [
  ...new Set(
    [...words]
      .sort((a, b) => b.letters - a.letters)
      .slice(0, LOOKED_UP)
      .map(({ word, letters }) => (letters > BUDDY_SEARCH.beginTo ? buddyLetters(word).slice(0, BUDDY_SEARCH.beginTo).join("") : word))
  )
];

/** The looked up forms, to compare a text with them. */
export const asWords = (forms: readonly string[]): SearchWord[] => forms.map((word) => ({ word, letters: buddyLetters(word).length }));

function holds(word: string, wanted: SearchWord): boolean {
  if (word === wanted.word) return true;
  if (wanted.letters < BUDDY_SEARCH.beginFrom || !word.startsWith(wanted.word)) return false;
  return buddyLetters(word).slice(0, wanted.letters).join("") === wanted.word;
}

/** A message as the search reads it: its visible text and the names of its files, in one line. The table is filled from the same. */
export const searchedText = (html: string, files: readonly BuddyFileNote[]): string => [buddyPlainText(html, BUDDY_EXPORT_LETTERS), ...files.map((f) => f.name)].filter((part) => part !== "").join(" ");
/** The same of a text as it is stored. */
export function searchedStored(stored: string): string {
  const { html, files } = splitFileNotes(stored);
  return searchedText(html, files);
}

export function holdsAll(text: string, wanted: readonly SearchWord[]): boolean {
  const words = buddyWordsInOrder(text);
  return wanted.every((w) => words.some((word) => holds(word, w)));
}

/** As they are typed, with the marks that only join letters. */
const TYPED_WORDS = /[\p{L}\p{M}\p{N}\u200C\u200D]+/gu;
/** Shown before the first word that was found. */
const BEFORE = 60;

/** The places in the text as it was typed. Its spelling can differ from the one that is compared, so each word is compared by itself. */
function placesIn(text: string, wanted: readonly SearchWord[]): { from: number; to: number }[] {
  return [...text.matchAll(TYPED_WORDS)].filter(([typed]) => buddyWordsInOrder(typed).some((word) => wanted.some((w) => holds(word, w)))).map((m) => ({ from: m.index, to: m.index + m[0].length }));
}
/** The end of the word or space before `at`, so that no letter is cut in two. */
function cutAt(text: string, at: number): number {
  if (at <= 0) return 0;
  if (at >= text.length) return text.length;
  const space = text.lastIndexOf(" ", at);
  // A text without spaces: between two characters, never inside one.
  if (at - space > 40) return (text.codePointAt(at - 1) ?? 0) > 0xffff ? at - 1 : at;
  return space + 1;
}

/** The part of the message around the first place, in pieces. */
export function excerpt(text: string, wanted: readonly SearchWord[]): BuddySearchHit["parts"] {
  const places = placesIn(text, wanted);
  const from = cutAt(text, (places[0]?.from ?? 0) - BEFORE);
  const to = Math.max(cutAt(text, from + BUDDY_SEARCH_LIMITS.excerptLetters), Math.min(places[0]?.to ?? 0, from + BUDDY_SEARCH_LIMITS.excerptLetters));
  const parts: BuddySearchHit["parts"] = [];
  const add = (piece: string, found: boolean) => {
    if (piece !== "") parts.push({ text: piece, found });
  };
  let at = from;
  for (const place of places.filter((p) => p.from < to)) {
    add(`${at === from && from > 0 ? "…" : ""}${text.slice(at, place.from)}`, false);
    add(text.slice(place.from, Math.min(place.to, to)), true);
    at = Math.min(place.to, to);
  }
  add(`${at === from && from > 0 ? "…" : ""}${text.slice(at, to)}${to < text.length ? "…" : ""}`, false);
  return parts;
}

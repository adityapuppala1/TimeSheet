/** What a run leaves behind for the search: where it lies, which texts were written, and which secrets were seen. */
import { randomInt } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const EVIDENCE = resolve(import.meta.dirname, "../test-results/whole");
export const at = (...path: string[]) => join(EVIDENCE, ...path);

/**
 * PRIVATE   written in Private chat: may be found nowhere
 * REPORTED  the one message that was sent in with a report: sealed at the server, and in that request and the reviewer's answers
 * PLANT     put somewhere on purpose: has to be found there, or the search is blind
 */
export type Kind = "PRIVATE" | "REPORTED" | "PLANT";
export interface Mark {
  id: string;
  kind: Kind;
  mark: string;
}
export interface Secret {
  /** "seed": 32 random bytes that a page asked for. "half": the browser's half of the storage key. "derived": what HKDF made of both, the key of the library's store among it. */
  what: "seed" | "half" | "derived";
  hex: string;
  seat: string;
}
const lines = <T>(name: string): T[] =>
  existsSync(at(name))
    ? readFileSync(at(name), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as T)
    : [];
export const marks = () => lines<Mark>("marks.jsonl");
export const secrets = () => lines<Secret>("secrets.jsonl");
export const readLines = lines;
export const noteSecret = (secret: Secret) => appendFileSync(at("secrets.jsonl"), `${JSON.stringify(secret)}\n`);

const LETTERS = "abcdefghijklmnopqrstuvwxyz0123456789";
/** 24 small letters and digits that nothing else says. */
export function newMark(id: string, kind: Kind = "PRIVATE"): string {
  const mark = `zq${Array.from({ length: 22 }, () => LETTERS[randomInt(36)]).join("")}`;
  appendFileSync(at("marks.jsonl"), `${JSON.stringify({ id, kind, mark })}\n`);
  return mark;
}

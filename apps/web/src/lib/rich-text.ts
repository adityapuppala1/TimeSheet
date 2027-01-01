/**
 * The pure part of writing a text with mentions, hashtags and media (contract: packages/shared/src/hrms-media.ts).
 * The stored text holds `@[user id]`; the field shows "@Name", so an id is never on the screen.
 */
import { HR_FORMER_USER, HR_MEDIA_ACCEPT, HR_MEDIA_FILE_MAX_BYTES, hrMentionToken, hrTagKey, hrTextPieces, type HrMediaFileKind, type HrMediaView } from "@timesheet/shared";

/** What the field shows for each person, by id. No two the same. */
export type Labels = ReadonlyMap<string, string>;

/** With the person under a name nobody else has in this text: a second "Asha" is "Asha (2)". */
export function addLabel(labels: Labels, id: string, name: string): Map<string, string> {
  const next = new Map(labels);
  if (next.has(id)) return next;
  const taken = new Set(next.values());
  let label = name;
  let number = 1;
  while (taken.has(label)) label = `${name} (${++number})`;
  next.set(id, label);
  return next;
}
export function labelsOf(stored: string, people: readonly { id: string; name: string }[]): Map<string, string> {
  let labels = new Map<string, string>();
  for (const piece of hrTextPieces(stored)) {
    if (piece.kind !== "PERSON") continue;
    labels = addLabel(labels, piece.userId, people.find((p) => p.id === piece.userId)?.name ?? HR_FORMER_USER);
  }
  return labels;
}
export const toField = (stored: string, labels: Labels): string =>
  hrTextPieces(stored)
    .map((p) => (p.kind === "PERSON" ? `@${labels.get(p.userId) ?? HR_FORMER_USER}` : p.text))
    .join("");

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A name that was changed by hand is no mention any more: it stays as the words it is. */
export function toStored(field: string, labels: Labels): string {
  if (labels.size === 0) return field;
  // The longest first, so "Asha (2)" is not read as "Asha".
  const byLabel = new Map([...labels].map(([id, label]) => [label, id]));
  const names = [...byLabel.keys()].sort((a, b) => b.length - a.length).map(escape);
  const mention = new RegExp(`@(${names.join("|")})(?![\\p{L}\\p{M}\\p{N}_])`, "gu");
  return field.replace(mention, (_, label: string) => hrMentionToken(byLabel.get(label)!));
}
/** The ids the text names, as it is typed now. */
export const namedIn = (stored: string): string[] => [...new Set(hrTextPieces(stored).flatMap((p) => (p.kind === "PERSON" ? [p.userId] : [])))];

/* ---------- What is being typed at the caret ---------- */

export interface Typing {
  kind: "PERSON" | "TAG";
  query: string;
  /** Where the "@" or "#" stands. */
  from: number;
}
// A name can have one space in it while it is being looked for.
const PERSON_AT = /(?:^|[\s([{"'])@([\p{L}\p{M}\p{N}_.'-]*(?: [\p{L}\p{M}\p{N}_.'-]*)?)$/u;
const TAG_AT = /(?:^|[^\p{L}\p{M}\p{N}_&#/@])#([\p{L}\p{M}\p{N}_]*)$/u;

export function typingAt(field: string, caret: number, labels: Labels): Typing | null {
  const before = field.slice(0, caret);
  const tag = TAG_AT.exec(before);
  if (tag) return { kind: "TAG", query: tag[1]!, from: caret - tag[1]!.length - 1 };
  const person = PERSON_AT.exec(before);
  if (!person) return null;
  const query = person[1]!;
  // Behind a mention that is already there, the next words are not part of the search.
  if ([...labels.values()].some((label) => query.startsWith(`${label} `))) return null;
  return { kind: "PERSON", query, from: caret - query.length - 1 };
}
/** `word` with its "@" or "#", and one space after it, in the place of what was typed. */
export function putWord(field: string, from: number, caret: number, word: string): { value: string; caret: number } {
  const rest = field.slice(caret);
  const gap = rest.startsWith(" ") ? "" : " ";
  return { value: field.slice(0, from) + word + gap + rest, caret: from + word.length + 1 };
}
/** For the toolbar: the sign at the caret, with a space before it when it would stick to a word. */
export function putSign(field: string, start: number, end: number, sign: "@" | "#"): { value: string; caret: number } {
  const before = field.slice(0, start);
  const word = (before === "" || /\s$/.test(before) ? "" : " ") + sign;
  return { value: before + word + field.slice(end), caret: start + word.length };
}

/** Tags used before that go on from what is typed, most used first. */
export function tagSuggestions(used: readonly string[], query: string, max = 6): string[] {
  const count = new Map<string, number>();
  for (const tag of used) count.set(tag, (count.get(tag) ?? 0) + 1);
  const start = hrTagKey(query);
  return [...count]
    .filter(([tag]) => tag.startsWith(start) && tag !== start)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, max)
    .map(([tag]) => tag);
}

/* ---------- Files ---------- */

const MB = 1024 * 1024;
export const MEDIA_LIMITS_TEXT = `GIF, PNG, JPG or WebP up to ${HR_MEDIA_FILE_MAX_BYTES.IMAGE / MB} MB. MP4 or WebM video up to ${HR_MEDIA_FILE_MAX_BYTES.VIDEO / MB} MB.`;

/** Before anything is sent. The server decides again, by the content. */
export function checkMediaFile(file: { name: string; type: string; size: number }): { kind: HrMediaFileKind } | { problem: string } {
  const kind = (["IMAGE", "VIDEO"] as const).find((k) => HR_MEDIA_ACCEPT[k].includes(file.type));
  if (!kind) return { problem: `${file.name} can't be added. Use a GIF, PNG, JPG, WebP, MP4 or WebM file.` };
  const max = HR_MEDIA_FILE_MAX_BYTES[kind];
  if (file.size > max) return { problem: `${file.name} is too large: ${kind === "IMAGE" ? "a picture" : "a video"} can have ${max / MB} MB at most.` };
  if (file.size === 0) return { problem: `${file.name} is empty.` };
  return { kind };
}
export const moved = <T>(list: readonly T[], from: number, to: number): T[] => {
  if (from < 0 || to < 0 || from >= list.length || to >= list.length) return [...list];
  const next = [...list];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
};
/** The picture that stands for a text in a list: its first picture, if it has one. */
export function thumbOf(media: readonly HrMediaView[] | undefined): { url: string; alt: string } | null {
  for (const m of media ?? []) if (m.kind === "IMAGE") return { url: m.url, alt: m.alt };
  return null;
}
export const mediaName = (m: { alt: string; decorative: boolean }, fallback: string): string => (m.decorative ? "" : m.alt || fallback);

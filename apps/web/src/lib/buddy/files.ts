/** WHAT: the words and rules about files that need no React: what can be added, how a size reads, and what a message with files is called. */
import { BUDDY_FILE_LIMITS, BUDDY_FILE_PROBLEM_WORDS, BUDDY_FILE_TYPES, BUDDY_KIND_SETTING, buddyFileEnding, type BuddyFileKind, type BuddyFileNote, type BuddyFileProblem, type BuddyFileType } from "@timesheet/shared";

const MB = 1024 * 1024;

export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < MB) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 * MB) return `${(bytes / MB).toFixed(bytes < 10 * MB ? 1 : 0)} MB`;
  return `${(bytes / (1024 * MB)).toFixed(1)} GB`;
}

export const typeByName = (name: string): BuddyFileType | undefined => BUDDY_FILE_TYPES[buddyFileEnding(name)] as BuddyFileType | undefined;

/** What the screen can say before anything is sent. The server decides: it also knows which kinds the workspace takes. */
export function localProblem(name: string, bytes: number, maxFileMb: number): string | null {
  const type = typeByName(name);
  if (!type) return BUDDY_FILE_PROBLEM_WORDS.TYPE;
  if (bytes === 0) return "This file is empty.";
  const most = type.kind === "PICTURE" ? Math.min(maxFileMb, BUDDY_FILE_LIMITS.pictureMbMax) : maxFileMb;
  if (bytes > most * MB) return type.kind === "PICTURE" ? `A picture can have ${most} MB at most here.` : `A file can have ${most} MB at most here.`;
  return null;
}

export const LOCATION_WARNING = "Videos, sound recordings and HEIC photos can contain the place where they were recorded.";
/** Pictures are drawn anew by the server, which drops where they were taken. HEIC, video and sound are kept as they are. */
export function mayHoldPlace(name: string): boolean {
  const type = typeByName(name);
  return Boolean(type && (type.kind === "VIDEO" || type.kind === "AUDIO" || (type.kind === "PICTURE" && type.shown === null)));
}

/** The short label of a document tile, such as PDF or DOCX. */
export const badgeOf = (name: string) => (buddyFileEnding(name) || "file").slice(0, 4).toUpperCase();

const ONE: Partial<Record<BuddyFileKind, string>> = { PICTURE: "Photo", VIDEO: "Video" };
/** A message that is only files, in one line. */
export function fileWords(files: readonly BuddyFileNote[] | undefined): string {
  if (!files?.length) return "";
  if (files.length === 1) return ONE[files[0].kind] ?? files[0].name;
  if (files.every((f) => f.kind === "PICTURE")) return `${files.length} photos`;
  return `${files.length} files`;
}

/**
 * Sending and forwarding refuse without naming the file. Which of these `names` it is about, as far as a name can say; empty when it can't.
 */
export function refusedNames(problem: BuddyFileProblem, names: readonly string[]): number[] {
  const types = names.map(typeByName);
  const all = names.map((_, at) => at);
  if (problem === "MACROS") return all.filter((at) => types[at]?.macros);
  if (problem === "TYPE") return all.filter((at) => !types[at]);
  // KIND_OFF: only when they are all of one switch of the settings.
  const switches = new Set(types.map((type) => type && BUDDY_KIND_SETTING[type.kind]));
  return problem === "KIND_OFF" && switches.size === 1 ? all : [];
}

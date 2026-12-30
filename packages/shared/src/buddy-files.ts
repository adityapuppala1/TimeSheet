/**
 * WHAT: files in Buddy Chat (docs/superpowers/plans/2026-12-27-buddy-chat-files.md; server: services/buddy/files/; addresses: docs/API.md).
 *
 * THE WAY OF A FILE
 *   1. POST .../files            name and size. The space is reserved, and the answer says how large the parts are.
 *   2. PUT .../parts/:part       the bytes, in parts of BUDDY_FILE_LIMITS.partBytes; the last one is shorter. In any order, and again without harm.
 *   3. POST .../finish           from now on the server checks it.
 *   4. POST .../messages         with `files: [id, …]`. 201 when every file was checked already. Otherwise 202 with a `pending` entry: the message is
 *                                sent as soon as all its files are clean, and nobody but the sender knows of it until then.
 *
 * AFTER A LOST CONNECTION ask GET .../files/:id which parts are there, and go on with the others.
 *
 * NEVER SHOWN TO OTHERS: a file that was not checked, or was refused. There is no setting that turns the check off.
 */
import { z } from "zod";
import type { BuddyFigure } from "./buddy-dashboard.js";
import type { BuddyMessageView, BuddyPersonView } from "./buddy-messages.js";

const MB = 1024 * 1024;

export const BUDDY_FILE_LIMITS = {
  partBytes: 8 * MB,
  /** What the server can check. No plan and no setting goes above it. */
  checkedMbMax: 250,
  /** A picture is rebuilt, so it has to be opened as a whole. */
  pictureMbMax: 30,
  /** Width times height; of a moving picture all frames together. */
  picturePixelsMax: 25_000_000,
  /** Writing a WebP takes several times the memory of the other kinds. */
  webpPixelsMax: 12_000_000,
  nameMax: 200,
  /** Uploaded and not sent yet, for one person. */
  unsentMax: 30,
  /** The same files together, those that are being uploaded with their full size. */
  unsentMbMax: 1024,
  startsPerHour: 200,
  /** An upload that was not sent is deleted after this. */
  unsentHours: 24,
  /** One that is not finished and got no new part is deleted after this. */
  pausedMinutes: 60,
  libraryPage: 60,
  /** Pinned messages in one chat. */
  pinsMax: 100
} as const;

/* ---------- Kinds ---------- */

export const buddyFileKinds = ["PICTURE", "VIDEO", "AUDIO", "DOCUMENT", "ARCHIVE"] as const;
export type BuddyFileKind = (typeof buddyFileKinds)[number];
/** What the app shows itself. null: download only. */
export type BuddyFileShown = "PICTURE" | "VIDEO" | "AUDIO" | "PDF";

export interface BuddyFileType {
  kind: BuddyFileKind;
  /** The type a download is sent with, whatever the browser said when it was uploaded. */
  type: string;
  shown: BuddyFileShown | null;
  /** Only while the workspace allows macros. */
  macros?: true;
}
const WORD = "application/vnd.openxmlformats-officedocument.wordprocessingml";
const EXCEL = "application/vnd.openxmlformats-officedocument.spreadsheetml";
const SLIDES = "application/vnd.openxmlformats-officedocument.presentationml";
const ODF = "application/vnd.oasis.opendocument";
const doc = (type: string): BuddyFileType => ({ kind: "DOCUMENT", type, shown: null });
const macros = (type: string): BuddyFileType => ({ ...doc(type), macros: true });
const picture = (type: string): BuddyFileType => ({ kind: "PICTURE", type, shown: "PICTURE" });
const video = (type: string): BuddyFileType => ({ kind: "VIDEO", type, shown: "VIDEO" });
const audio = (type: string): BuddyFileType => ({ kind: "AUDIO", type, shown: "AUDIO" });

/** Every file that can be sent, by the end of its name. The content must be of the same kind; the server looks at it. */
export const BUDDY_FILE_TYPES: Readonly<Record<string, BuddyFileType>> = {
  jpg: picture("image/jpeg"),
  jpeg: picture("image/jpeg"),
  png: picture("image/png"),
  webp: picture("image/webp"),
  gif: picture("image/gif"),
  heic: { kind: "PICTURE", type: "image/heic", shown: null },
  heif: { kind: "PICTURE", type: "image/heif", shown: null },
  mp4: video("video/mp4"),
  m4v: video("video/mp4"),
  webm: video("video/webm"),
  mov: video("video/quicktime"),
  mp3: audio("audio/mpeg"),
  m4a: audio("audio/mp4"),
  aac: audio("audio/aac"),
  wav: audio("audio/wav"),
  ogg: audio("audio/ogg"),
  oga: audio("audio/ogg"),
  opus: audio("audio/ogg"),
  flac: audio("audio/flac"),
  weba: audio("audio/webm"),
  pdf: { kind: "DOCUMENT", type: "application/pdf", shown: "PDF" },
  docx: doc(`${WORD}.document`),
  dotx: doc(`${WORD}.template`),
  xlsx: doc(`${EXCEL}.sheet`),
  xltx: doc(`${EXCEL}.template`),
  pptx: doc(`${SLIDES}.presentation`),
  potx: doc(`${SLIDES}.template`),
  ppsx: doc(`${SLIDES}.slideshow`),
  docm: macros("application/vnd.ms-word.document.macroEnabled.12"),
  xlsm: macros("application/vnd.ms-excel.sheet.macroEnabled.12"),
  xlsb: macros("application/vnd.ms-excel.sheet.binary.macroEnabled.12"),
  pptm: macros("application/vnd.ms-powerpoint.presentation.macroEnabled.12"),
  doc: doc("application/msword"),
  xls: doc("application/vnd.ms-excel"),
  ppt: doc("application/vnd.ms-powerpoint"),
  odt: doc(`${ODF}.text`),
  ods: doc(`${ODF}.spreadsheet`),
  odp: doc(`${ODF}.presentation`),
  txt: doc("text/plain"),
  log: doc("text/plain"),
  md: doc("text/plain"),
  csv: doc("text/csv"),
  tsv: doc("text/tab-separated-values"),
  zip: { kind: "ARCHIVE", type: "application/zip", shown: null }
};
/** The end of a name, in small letters: "Report.PDF" gives "pdf". "" when it has none. */
export function buddyFileEnding(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot + 1).trim().toLowerCase();
}
/** Which switch of the settings allows a kind. Audio goes with video. */
export const BUDDY_KIND_SETTING = { PICTURE: "allowPictures", VIDEO: "allowVideos", AUDIO: "allowVideos", DOCUMENT: "allowDocuments", ARCHIVE: "allowArchives" } as const satisfies Record<BuddyFileKind, string>;

/* ---------- Why a file is refused ---------- */

export const buddyFileProblems = ["TYPE", "KIND_OFF", "NOT_AS_NAMED", "LOCKED", "MACROS", "PROGRAM_INSIDE", "TOO_MUCH", "ODD", "PICTURE", "INFECTED", "NOT_CHECKED"] as const;
export type BuddyFileProblem = (typeof buddyFileProblems)[number];
/** Shown as it is, after the file's name. */
export const BUDDY_FILE_PROBLEM_WORDS: Record<BuddyFileProblem, string> = {
  TYPE: "This kind of file can't be sent.",
  KIND_OFF: "This workspace doesn't allow this kind of file.",
  NOT_AS_NAMED: "The content doesn't match the end of the name.",
  LOCKED: "It is protected with a password, so it can't be checked. Remove the password and try again.",
  MACROS: "It contains macros, which this workspace doesn't allow.",
  PROGRAM_INSIDE: "It contains a program or a script.",
  TOO_MUCH: "It holds more than can be checked. Split it into smaller files.",
  ODD: "It is built in a way that can't be checked. Save or pack it again and try once more.",
  PICTURE: "This picture can't be opened, or it is too large.",
  INFECTED: "The virus scanner found something harmful in it.",
  NOT_CHECKED: "It could not be checked. Try again later."
};

/* ---------- Uploading ---------- */

const uuid = (message: string) => z.uuid(message);
/** POST /buddy/chats/:chatId/files */
export const buddyFileStartSchema = z.strictObject({
  name: z.string().trim().min(1, "The file has no name.").max(500, "The file's name is too long."),
  bytes: z.number().int().min(1, "This file is empty.").max(BUDDY_FILE_LIMITS.checkedMbMax * MB, `A file can have ${BUDDY_FILE_LIMITS.checkedMbMax} MB at most.`)
});
export type BuddyFileStartInput = z.input<typeof buddyFileStartSchema>;

/** The picture of a group: cut to a square, still, and drawn anew in these sizes. */
export const BUDDY_GROUP_PICTURE = { px: 512, previewPx: 160, endings: ["jpg", "jpeg", "png", "webp", "gif"] } as const;
export const BUDDY_GROUP_PICTURE_KIND = "Choose a JPEG, PNG, WebP or GIF picture.";
/** GET /buddy/chats/:chatId/picture: the one you are uploading, until it was checked and put up. */
export interface BuddyGroupPictureWaiting {
  upload: BuddyUpload | null;
}

/** UPLOADING → WAITING (to be checked) → CLEAN or REFUSED. */
export type BuddyUploadState = "UPLOADING" | "WAITING" | "CLEAN" | "REFUSED";
/** Your own file before it is sent. */
export interface BuddyUpload {
  id: string;
  chatId: number;
  /** As others will see it: cleaned, and cut when it was very long. */
  name: string;
  bytes: number;
  kind: BuddyFileKind;
  state: BuddyUploadState;
  /** Of a REFUSED one: BUDDY_FILE_PROBLEM_WORDS. */
  problem: BuddyFileProblem | null;
  partBytes: number;
  /** How many parts there are, counted from 1. */
  parts: number;
  /** The parts that are stored. Empty once it is finished. */
  stored: number[];
  /** The scanner can't be reached at the moment: it is checked later by itself. */
  scannerAway: boolean;
}

/* ---------- Files of a message ---------- */

export interface BuddyFileView {
  id: string;
  name: string;
  kind: BuddyFileKind;
  type: string;
  bytes: number;
  shown: BuddyFileShown | null;
  /** Of a picture. */
  width: number | null;
  height: number | null;
  /** GET .../files/:id/preview gives a small picture. */
  preview: boolean;
  /** Something harmful was found in it later, so nobody can open it any more. */
  withdrawn: boolean;
}

/** POST /buddy/chats/:chatId/files/:fileId/play, for video and audio, right before `src` is set: the answer brings a cookie that lets this browser load `url` in parts, for an
 *  hour. When the player reports an error, ask again and go on at the same time of the video. Other files are loaded with fetch and the usual header. */
export interface BuddyPlayAnswer {
  url: string;
  until: string;
}

/* ---------- Messages that wait for their files ---------- */

export type BuddyPendingState =
  /** Its files are being checked. */
  | "WAITING"
  /** A file was refused: see its `problem`. Send the rest, or delete it. */
  | "REFUSED"
  /** All files are clean, and the message can't be sent there any more: see `reason`. */
  | "FAILED";
/** Only its sender sees it. */
export interface BuddyPending {
  id: string;
  chatId: number;
  clientId: string;
  html: string;
  replyToSeq: number | null;
  threadSeq: number | null;
  state: BuddyPendingState;
  /** Of a FAILED one, as a sentence. */
  reason: string | null;
  at: string;
  files: BuddyUpload[];
}
/** GET /buddy/chats/:chatId/pending, the oldest first. */
export interface BuddyPendingList {
  pending: BuddyPending[];
}
/** 202 of POST .../messages. */
export interface BuddyPendingAnswer {
  pending: BuddyPending;
}
/** POST /buddy/chats/:chatId/messages/:seq/forward: this message, into the chat `toChatId`. `clientId` as with sending; the answer is that of sending.
 *  `fileIds`: only these files; without it, all of them. `withText`: the text as well. */
export const buddyForwardSchema = z.strictObject({
  clientId: uuid("The message has no valid id."),
  toChatId: z.number().int().min(1).max(2_147_483_647),
  withText: z.boolean().default(true),
  fileIds: z.array(uuid("Choose a file.")).min(1).max(10).optional()
});
export type BuddyForwardInput = z.input<typeof buddyForwardSchema>;

/* ---------- The library ---------- */

export const buddyLibraryKinds = ["MEDIA", "DOCUMENTS", "LINKS", "PINNED"] as const;
/** MEDIA: pictures and video. DOCUMENTS: everything else that is a file. PINNED: whole messages, all in one page. */
export type BuddyLibraryKind = (typeof buddyLibraryKinds)[number];
/** GET /buddy/chats/:chatId/library */
export const buddyLibraryQuery = z.object({
  kind: z.enum(buddyLibraryKinds, "Choose what to show."),
  cursor: z.string().max(40).optional(),
  limit: z.coerce.number().int().min(10).max(BUDDY_FILE_LIMITS.libraryPage).default(30)
});
/** PUT /buddy/chats/:chatId/messages/:seq/pin: everybody who may write in the chat. */
export const buddyPinSchema = z.strictObject({ on: z.boolean() });
/** The newest first. */
export interface BuddyLibraryPage {
  files: { file: BuddyFileView; seq: number; threadSeq: number | null; senderId: string | null; sentAt: string }[];
  links: { url: string; seq: number; threadSeq: number | null; senderId: string | null; sentAt: string }[];
  messages: BuddyMessageView[];
  people: BuddyPersonView[];
  /** null: nothing more. A page of links can be short, or empty, and still have one: each request looks at a fixed number of messages. */
  cursor: string | null;
}

/* ---------- For administrators ---------- */

/** OK, AWAY (can't be reached: files wait), FAILED (it answers and does not check what it must: no new files), UNKNOWN (not tried yet). */
export type BuddyScannerState = "OK" | "AWAY" | "FAILED" | "UNKNOWN";
export interface BuddyFilesHealth {
  scanner: BuddyScannerState;
  /** What to do about it. Only when it is not OK. */
  message: string | null;
  checkedAt: string | null;
  /** When the virus definitions were made. */
  definitionsAt: string | null;
  /** Files that wait to be checked, and since when the oldest one does. */
  waiting: BuddyFigure;
  oldestWaitingAt: string | null;
  sentToday: BuddyFigure;
  refusedToday: BuddyFigure;
  /** Of files, with those being uploaded, and the plan's maximum. */
  usedBytes: number;
  limitBytes: number;
}

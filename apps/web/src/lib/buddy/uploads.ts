/**
 * WHAT: files on their way up, before they are sent: parts, progress, pause, going on after a lost connection or a reload, cancel.
 *
 * AFTER A RELOAD the browser no longer has the file. The tab remembers only the server's number of each upload with its size and date
 * (sessionStorage: no name, no address, no token). A finished one comes back as it is; a half one goes on once the same file is chosen.
 */
import { BUDDY_FILE_LIMITS, BUDDY_FILE_PROBLEM_WORDS, BUDDY_LIMITS, type BuddyFileKind, type BuddyFileProblem, type BuddyFileType, type BuddyUpload } from "@timesheet/shared";
import { create } from "zustand";
import { buddyChatApi as api } from "../../services/buddy-chat-api";
import { canRetry, codeOf, retryAfterOf, sayError, statusOf } from "./errors";
import { localProblem, refusedNames, typeByName } from "./files";
import { newClientId } from "./outbox";
import { fitPicture } from "./picture";
import { runInBackground } from "../run-in-background";

/** "expired": paused too long, the server deleted what it had. */
export type UploadState = "queued" | "uploading" | "paused" | "waiting" | "checking" | "clean" | "refused" | "failed" | "need-file" | "expired";

/** docs/API.md "Files", step 2. */
export const EXPIRED_WORDS = "This upload was paused for too long and has to start again.";
export const SLOW_WORDS = "This connection is too slow to send the file. Try again on a faster one.";
/** A part that took too long is sent this often before giving up. */
const SLOW_TRIES = 3;
/** "Too many at once" is said after this many answers in a row. */
const BUSY_TRIES = 3;
export const BUSY_WORDS = "The server is still busy with this file. It goes on by itself.";

export interface UploadItem {
  key: string;
  chatId: number;
  /** 0: the chat itself. */
  threadSeq: number;
  id: string | null;
  name: string;
  bytes: number;
  kind: BuddyFileKind;
  state: UploadState;
  /** Bytes that reached the server. */
  sent: number;
  problem: string | null;
  scannerAway: boolean;
  /** A small picture of what was chosen; released when the item goes. */
  url: string | null;
  /** A picture that was made smaller before it was uploaded. */
  smaller?: boolean;
  /** Its message is on the way. */
  sending?: boolean;
}

export const useUploads = create<{ items: UploadItem[] }>(() => ({ items: [] }));
const get = () => useUploads.getState().items;

/** Kept beside the store: neither belongs in something that is drawn. */
const files = new Map<string, File>();
const aborts = new Map<string, AbortController>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const tries = new Map<string, number>();
/** What was chosen, for after a reload: a picture that was made smaller is not the file that is on disk. */
const chosenAs = new Map<string, { size: number; mod: number; smaller: boolean }>();
/** Pictures that were looked at already, with the largest size in MB that they were added under. */
const toFit = new Map<string, number>();
const WAITS = [1000, 2000, 4000, 8000, 15000];
let owner = "";

export const sameBox = (chatId: number, threadSeq: number) => (item: UploadItem) => item.chatId === chatId && item.threadSeq === threadSeq;
const find = (key: string) => get().find((i) => i.key === key);
const patch = (key: string, change: Partial<UploadItem>) => useUploads.setState((s) => ({ items: s.items.map((i) => (i.key === key ? { ...i, ...change } : i)) }));

/* ---------- What the tab remembers for a reload ---------- */

interface Kept {
  c: number;
  t: number;
  id: string;
  size: number;
  mod: number;
  /** The picture was made smaller: the server has another file than the one chosen. */
  s?: boolean;
  /** Every part is there. */
  d?: boolean;
}
const storageKey = () => `buddy-uploads:${owner}`;
function kept(): Kept[] {
  try {
    const list = JSON.parse(sessionStorage.getItem(storageKey()) ?? "[]") as Kept[];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
function keep(list: Kept[]) {
  try {
    if (list.length) sessionStorage.setItem(storageKey(), JSON.stringify(list));
    else sessionStorage.removeItem(storageKey());
  } catch {
    // Without storage an upload just doesn't outlive a reload.
  }
}
const unkeep = (ids: readonly (string | null)[]) => keep(kept().filter((k) => !ids.includes(k.id)));

export const startUploads = (meId: string) => {
  owner = meId;
};

/* ---------- One upload ---------- */

/** Not wanted any more. When this doesn't arrive, the server deletes it after a day anyway. */
const forget = (chatId: number, id: string) => runInBackground(api.dropFile(chatId, id).catch(() => undefined));

const ACTIVE: readonly UploadState[] = ["uploading"];
/** Holding one of the three places the server allows. A timer waiting to try again holds none. */
function pump() {
  let free = BUDDY_LIMITS.uploadsAtOnce - get().filter((i) => ACTIVE.includes(i.state)).length;
  for (const item of get()) {
    if (free <= 0) return;
    if (item.state !== "queued") continue;
    free -= 1;
    patch(item.key, { state: "uploading", problem: null });
    runInBackground(run(item.key));
  }
}

/** What the server says about a finished file. */
function fromServer(upload: BuddyUpload): Partial<UploadItem> {
  let state: UploadState = "checking";
  if (upload.state === "CLEAN") state = "clean";
  if (upload.state === "REFUSED") state = "refused";
  const problem = upload.state === "REFUSED" ? BUDDY_FILE_PROBLEM_WORDS[upload.problem ?? "NOT_CHECKED"] : null;
  return { state, problem, scannerAway: upload.scannerAway, sent: upload.bytes, name: upload.name };
}

const sizeOfPart = (upload: BuddyUpload, part: number, bytes: number) => (part === upload.parts ? bytes - (upload.parts - 1) * upload.partBytes : upload.partBytes);

async function begin(item: UploadItem, file: File): Promise<BuddyUpload> {
  if (item.id) return api.upload(item.chatId, item.id);
  const upload = await api.startFile(item.chatId, { name: item.name, bytes: item.bytes });
  // Given up while the server answered: it is not wanted.
  if (!find(item.key)) {
    forget(item.chatId, upload.id);
    return upload;
  }
  patch(item.key, { id: upload.id, name: upload.name });
  const chosen = chosenAs.get(item.key);
  keep([...kept(), { c: item.chatId, t: item.threadSeq, id: upload.id, size: chosen?.size ?? item.bytes, mod: file.lastModified, ...(chosen?.smaller ? { s: true } : {}) }]);
  return upload;
}

/** A picture above the server's limit is made smaller first. false: it can't go up, or is not wanted any more. */
async function prepare(key: string, file: File, mine: () => boolean): Promise<boolean> {
  const maxFileMb = toFit.get(key);
  if (maxFileMb === undefined) return true;
  const item = find(key)!;
  const next = await fitPicture(file, Math.min(maxFileMb, BUDDY_FILE_LIMITS.pictureMbMax) * 1024 * 1024).catch(() => file);
  if (!mine()) return false;
  const problem = next ? localProblem(next.name, next.size, maxFileMb) : BUDDY_FILE_PROBLEM_WORDS.PICTURE;
  if (!next || problem) {
    files.delete(key);
    toFit.delete(key);
    patch(key, { state: "refused", problem });
    return false;
  }
  toFit.delete(key);
  if (next !== file) {
    files.set(key, next);
    chosenAs.set(key, { size: item.bytes, mod: file.lastModified, smaller: true });
    patch(key, { name: next.name, bytes: next.size, smaller: true });
  }
  return true;
}

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });

const AGAIN = ["BUDDY_TOO_MANY", "BUDDY_FILE_PART_SLOW"];
/** How long to wait before the part goes up again; null: this error is for the person. Counts what it was asked about. */
function waitForPart(error: unknown, count: { slow: number; busy: number }): number | null {
  if (!AGAIN.includes(codeOf(error) ?? "")) return null;
  count[codeOf(error) === "BUDDY_FILE_PART_SLOW" ? "slow" : "busy"] += 1;
  if (count.slow >= SLOW_TRIES) return null;
  return (retryAfterOf(error) ?? (count.slow ? 1 : 5)) * 1000;
}
/** One part. "Too many at once" and "took too long" are answered by sending it again; `busy` when the first of them goes on for long. */
export async function sendPart(send: () => Promise<void>, signal: AbortSignal, busy: () => void): Promise<void> {
  const count = { slow: 0, busy: 0 };
  for (;;) {
    try {
      return await send();
    } catch (error) {
      const wait = waitForPart(error, count);
      if (signal.aborted || wait === null) throw error;
      if (count.busy === BUSY_TRIES) busy();
      await pause(wait, signal);
      if (signal.aborted) throw error;
    }
  }
}

async function run(key: string): Promise<void> {
  if (!find(key) || !files.has(key)) return;
  const abort = new AbortController();
  aborts.set(key, abort);
  // Paused, removed, or started again since: this run has nothing more to say.
  const mine = () => aborts.get(key) === abort && !abort.signal.aborted;
  try {
    if (!(await prepare(key, files.get(key)!, mine))) return;
    const item = find(key)!;
    const file = files.get(key)!;
    const upload = await begin(item, file);
    if (!mine()) return;
    if (upload.state !== "UPLOADING") {
      arrived(upload.id);
      patch(key, fromServer(upload));
      return;
    }
    const stored = new Set(upload.stored);
    let done = [...stored].reduce((sum, part) => sum + sizeOfPart(upload, part, item.bytes), 0);
    patch(key, { sent: done });
    for (let part = 1; part <= upload.parts; part++) {
      if (stored.has(part)) continue;
      const from = (part - 1) * upload.partBytes;
      const size = sizeOfPart(upload, part, item.bytes);
      await sendPart(() => api.putPart(item.chatId, upload.id, part, file.slice(from, from + size), abort.signal, (sent) => mine() && patch(key, { sent: done + Math.min(sent, size) })), abort.signal, () => mine() && patch(key, { problem: BUSY_WORDS }));
      if (!mine()) return;
      tries.delete(key);
      done += size;
      patch(key, { sent: done, problem: null });
    }
    const finished = await api.finishFile(item.chatId, upload.id);
    if (!mine()) return;
    arrived(upload.id);
    patch(key, fromServer(finished));
  } catch (error) {
    if (mine()) failed(key, error);
  } finally {
    if (aborts.get(key) === abort) aborts.delete(key);
    pump();
  }
}

const arrived = (id: string) => keep(kept().map((k) => (k.id === id ? { ...k, d: true } : k)));

function failed(key: string, error: unknown) {
  if (codeOf(error) === "BUDDY_FILE_NOT_FOUND") {
    unkeep([find(key)!.id]);
    patch(key, { state: "expired", id: null, sent: 0, problem: EXPIRED_WORDS });
  } else if (codeOf(error) === "BUDDY_FILE_PART_SLOW") {
    patch(key, { state: "failed", problem: SLOW_WORDS });
  } else if (codeOf(error) === "BUDDY_FILE_INCOMPLETE" || codeOf(error) === "BUDDY_UPLOADS_BUSY" || canRetry(error)) {
    const n = tries.get(key) ?? 0;
    tries.set(key, n + 1);
    const seconds = retryAfterOf(error);
    patch(key, { state: "waiting", problem: statusOf(error) === undefined ? "Waiting for the connection." : sayError(error) });
    timers.set(key, setTimeout(() => goOn(key), seconds ? seconds * 1000 : WAITS[Math.min(n, WAITS.length - 1)]));
  } else {
    patch(key, { state: "failed", problem: sayError(error, "The file was not uploaded.") });
  }
}

function halt(key: string) {
  aborts.get(key)?.abort();
  aborts.delete(key);
  clearTimeout(timers.get(key));
  timers.delete(key);
}

function goOn(key: string) {
  const item = find(key);
  if (!item || !files.has(key) || !["waiting", "paused", "failed", "expired"].includes(item.state)) return;
  clearTimeout(timers.get(key));
  timers.delete(key);
  patch(key, { state: "queued", problem: null });
  pump();
}

export const resumeUpload = goOn;
/** Is the file itself still here, or did a reload take it? */
export const hasFile = (key: string) => files.has(key);
export function pauseUpload(key: string) {
  halt(key);
  patch(key, { state: "paused", problem: null });
  pump();
}
/** The connection is back: don't sit out the wait. */
export const flushUploads = () => get().filter((i) => i.state === "waiting").forEach((i) => goOn(i.key));

/* ---------- Adding and removing ---------- */

function forgetItem(item: UploadItem) {
  halt(item.key);
  files.delete(item.key);
  tries.delete(item.key);
  chosenAs.delete(item.key);
  toFit.delete(item.key);
  if (item.url) URL.revokeObjectURL(item.url);
}

/** Takes the item out and, when the server has something of it, deletes that too. */
export function removeUpload(key: string) {
  const item = find(key);
  if (!item) return;
  forgetItem(item);
  useUploads.setState((s) => ({ items: s.items.filter((i) => i.key !== key) }));
  if (item.id) {
    unkeep([item.id]);
    forget(item.chatId, item.id);
  }
  pump();
}

/** They are part of a message now. */
export function takeUploads(keys: readonly string[]) {
  const taken = get().filter((i) => keys.includes(i.key));
  taken.forEach(forgetItem);
  unkeep(taken.map((i) => i.id));
  useUploads.setState((s) => ({ items: s.items.filter((i) => !keys.includes(i.key)) }));
  pump();
}

const preview = (file: File, shown: string | null | undefined) => (shown === "PICTURE" && typeof URL.createObjectURL === "function" ? URL.createObjectURL(file) : null);

/** An item without its file that this is the file of: an upload that a reload stopped, or one that was deleted meanwhile. */
function waitsFor(box: readonly UploadItem[], file: File, remembered: readonly Kept[]): UploadItem | undefined {
  return box.find((i) => {
    if (files.has(i.key)) return false;
    if (i.state === "expired") return chosenAs.get(i.key)?.size === file.size && chosenAs.get(i.key)?.mod === file.lastModified;
    const was = remembered.find((k) => k.id === i.id);
    return i.state === "need-file" && was?.size === file.size && was.mod === file.lastModified;
  });
}

const isDrawn = (type: BuddyFileType | undefined) => type?.kind === "PICTURE" && type.shown === "PICTURE";

/** Takes the file for an item that had none. */
function takeUpAgain(item: UploadItem, file: File, maxFileMb: number, was: Kept | undefined) {
  const type = typeByName(file.name);
  files.set(item.key, file);
  const change: Partial<UploadItem> = { state: "queued", problem: null, url: preview(file, type?.shown) };
  // What the server has of a picture that was made smaller does not fit the file on disk: from the start.
  if (item.state === "expired" || was?.s) {
    if (item.id) {
      unkeep([item.id]);
      forget(item.chatId, item.id);
    }
    if (isDrawn(type)) toFit.set(item.key, maxFileMb);
    Object.assign(change, { id: null, sent: 0, name: file.name.slice(0, 500), bytes: file.size, smaller: false });
  }
  patch(item.key, change);
}

/** A file that was just chosen, with what is kept beside the store for it. */
function newItem(chatId: number, threadSeq: number, file: File, maxFileMb: number): UploadItem {
  const type = typeByName(file.name);
  // A picture that is too large can fit once it is made smaller: its size is judged after that.
  const drawn = isDrawn(type) && file.size > 0;
  const problem = drawn ? null : localProblem(file.name, file.size, maxFileMb);
  const item: UploadItem = { key: newClientId(), chatId, threadSeq, id: null, name: file.name.slice(0, 500), bytes: file.size, kind: type?.kind ?? "DOCUMENT", state: problem ? "refused" : "queued", sent: 0, problem, scannerAway: false, url: problem ? null : preview(file, type?.shown) };
  if (!problem) {
    files.set(item.key, file);
    chosenAs.set(item.key, { size: file.size, mod: file.lastModified, smaller: false });
    if (drawn) toFit.set(item.key, maxFileMb);
  }
  return item;
}

/** Adds what was chosen, dropped or pasted. Returns a sentence when not all of it fits. */
export function addFiles(chatId: number, threadSeq: number, chosen: readonly File[], maxFileMb: number): string | null {
  const box = get().filter(sameBox(chatId, threadSeq));
  const remembered = kept();
  const added: UploadItem[] = [];
  let count = box.length;
  let over = false;
  for (const file of chosen) {
    const waiting = waitsFor(get().filter(sameBox(chatId, threadSeq)), file, remembered);
    if (waiting) {
      takeUpAgain(waiting, file, maxFileMb, remembered.find((k) => k.id === waiting.id));
      continue;
    }
    if (count >= BUDDY_LIMITS.filesPerMessage) {
      over = true;
      continue;
    }
    count += 1;
    added.push(newItem(chatId, threadSeq, file, maxFileMb));
  }
  if (added.length) useUploads.setState((s) => ({ items: [...s.items, ...added] }));
  pump();
  return over ? `A message can have ${BUDDY_LIMITS.filesPerMessage} files. The others were not added.` : null;
}

/** While their message is on the way they can't be sent a second time. */
export const holdUploads = (keys: readonly string[], sending: boolean) => keys.forEach((key) => patch(key, { sending }));

/** The server would not send them: the sentence goes to the files it is about. */
export function refuseUploads(keys: readonly string[], problem: BuddyFileProblem) {
  const list = get().filter((i) => keys.includes(i.key));
  for (const at of refusedNames(problem, list.map((i) => i.name))) patch(list[at].key, { state: "refused", problem: BUDDY_FILE_PROBLEM_WORDS[problem] });
}

/* ---------- Coming back ---------- */

const restoring = new Set<string>();
/** What the tab remembered is not on the server any more. */
function goneSince(chatId: number, threadSeq: number, k: Kept, error: unknown) {
  unkeep([k.id]);
  // It was on its way when it was deleted: say so. The tab kept no name.
  if (codeOf(error) !== "BUDDY_FILE_NOT_FOUND" || k.d) return;
  const key = newClientId();
  chosenAs.set(key, { size: k.size, mod: k.mod, smaller: Boolean(k.s) });
  useUploads.setState((s) => ({ items: [...s.items, { key, chatId, threadSeq, id: null, name: "A file you were uploading", bytes: k.size, kind: "DOCUMENT", state: "expired", sent: 0, problem: EXPIRED_WORDS, scannerAway: false, url: null }] }));
}
/** What this tab had uploaded and not sent, before a reload. `inMessages`: files of messages that wait already. */
export async function restoreUploads(chatId: number, threadSeq: number) {
  const known = new Set(get().map((i) => i.id));
  for (const k of kept().filter((k) => k.c === chatId && k.t === threadSeq && !known.has(k.id))) {
    if (restoring.has(k.id)) continue;
    restoring.add(k.id);
    try {
      const upload = await api.upload(chatId, k.id);
      if (get().some((i) => i.id === k.id) || !kept().some((now) => now.id === k.id)) continue;
      const base: UploadItem = { key: newClientId(), chatId, threadSeq, id: k.id, name: upload.name, bytes: upload.bytes, kind: upload.kind, state: "need-file", sent: 0, problem: null, scannerAway: false, url: null };
      const sent = Math.min(upload.bytes, upload.stored.length * upload.partBytes);
      const item = upload.state === "UPLOADING" ? { ...base, sent } : { ...base, ...fromServer(upload) };
      useUploads.setState((s) => ({ items: [...s.items, item] }));
    } catch (error) {
      if (statusOf(error) === 404) goneSince(chatId, threadSeq, k, error);
    } finally {
      restoring.delete(k.id);
    }
  }
}

/** Asks again about the files of this chat that are being checked. */
export async function refreshUploads(chatId: number) {
  for (const item of get().filter((i) => i.chatId === chatId && i.state === "checking")) {
    try {
      const upload = await api.upload(chatId, item.id!);
      if (find(item.key)?.state === "checking") patch(item.key, fromServer(upload));
    } catch (error) {
      if (statusOf(error) !== 404 || !find(item.key)) continue;
      // Trying again starts from the beginning.
      unkeep([item.id]);
      patch(item.key, { state: "failed", id: null, sent: 0, problem: "This file is not there any more. Try again, or remove it." });
    }
  }
}

export const uploadsGoing = () => get().some((i) => i.state === "uploading" || i.state === "queued" || i.state === "waiting");

/** `signedOut`: forget what the tab remembered too. */
export function clearUploads(signedOut: boolean) {
  get().forEach(forgetItem);
  useUploads.setState({ items: [] });
  restoring.clear();
  if (signedOut && owner) keep([]);
}

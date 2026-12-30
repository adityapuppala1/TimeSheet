/**
 * WHAT: the pictures of groups: loading them with the sign-in header, kept while the app is open, and putting up a new one. Another picture
 * has another number, so one that is here never has to be asked for again. Everything goes when somebody signs out (engine.ts, stop).
 */
import { BUDDY_FILE_LIMITS, BUDDY_FILE_PROBLEM_WORDS, BUDDY_GROUP_PICTURE, BUDDY_GROUP_PICTURE_KIND, buddyFileEnding } from "@timesheet/shared";
import { useEffect, useReducer } from "react";
import { buddyChatApi as api } from "../../services/buddy-chat-api";
import { runInBackground } from "../run-in-background";
import { statusOf } from "./errors";
import { localProblem } from "./files";
import { fitPicture } from "./picture";
import { sendPart } from "./uploads";

const KEPT = 200;
/** An address of this page only; null: this picture is not there any more, so the initials stay. */
const loaded = new Map<string, string | null>();
const loading = new Map<string, Promise<void>>();
let turn = 0;

const letGo = (url: string | null | undefined) => url && URL.revokeObjectURL(url);
export function clearGroupPictures(): void {
  turn += 1;
  loaded.forEach(letGo);
  loaded.clear();
  loading.clear();
}

async function load(key: string, chatId: number, pictureId: string, large: boolean): Promise<void> {
  const mine = turn;
  try {
    const blob = await (large ? api.pictureContent : api.picturePreview)(chatId, pictureId);
    if (mine !== turn) return;
    loaded.set(key, URL.createObjectURL(blob));
    const [oldest] = loaded.keys();
    if (loaded.size <= KEPT) return;
    letGo(loaded.get(oldest));
    loaded.delete(oldest);
  } catch (error) {
    // Anything else is tried again when the group is shown the next time.
    if (mine === turn && statusOf(error) === 404) loaded.set(key, null);
  } finally {
    if (mine === turn) loading.delete(key);
  }
}

/** The address for an <img>, or null while there is none: then the initials are shown. */
export function useGroupPicture(chatId: number, pictureId: string | null | undefined, large = false): string | null {
  const [, drawAgain] = useReducer((n: number) => n + 1, 0);
  const size = large ? "large" : "small";
  const key = pictureId ? `${chatId}/${pictureId}/${size}` : null;
  useEffect(() => {
    if (key === null || !pictureId || loaded.has(key)) return;
    let shown = true;
    const wait = loading.get(key) ?? load(key, chatId, pictureId, large);
    if (!loaded.has(key)) loading.set(key, wait);
    runInBackground(wait.then(() => shown && drawAgain()));
    return () => {
      shown = false;
    };
  }, [key, chatId, pictureId, large]);
  return key === null ? null : (loaded.get(key) ?? null);
}

export const PICTURE_ACCEPT = BUDDY_GROUP_PICTURE.endings.map((ending) => `.${ending}`).join(",");

/** Uploads what was chosen; the server checks it and puts it up. Throws an Error with a sentence, or the server's refusal. `progress`: from 0 to 1. */
export async function uploadGroupPicture(chatId: number, file: File, maxFileMb: number, progress: (part: number) => void, signal: AbortSignal): Promise<void> {
  if (!(BUDDY_GROUP_PICTURE.endings as readonly string[]).includes(buddyFileEnding(file.name))) throw new Error(BUDDY_GROUP_PICTURE_KIND);
  const fits = await fitPicture(file, Math.min(maxFileMb, BUDDY_FILE_LIMITS.pictureMbMax) * 1024 * 1024).catch(() => file);
  const problem = fits ? localProblem(fits.name, fits.size, maxFileMb) : BUDDY_FILE_PROBLEM_WORDS.PICTURE;
  if (!fits || problem) throw new Error(problem ?? BUDDY_FILE_PROBLEM_WORDS.PICTURE);
  signal.throwIfAborted();
  const { id, parts, partBytes } = await api.startPicture(chatId, { name: fits.name, bytes: fits.size });
  for (let part = 1; part <= parts; part++) {
    const from = (part - 1) * partBytes;
    await sendPart(() => api.putPart(chatId, id, part, fits.slice(from, from + partBytes), signal, (sent) => progress(Math.min(1, (from + sent) / fits.size))), signal, () => undefined);
  }
  await api.finishFile(chatId, id);
}

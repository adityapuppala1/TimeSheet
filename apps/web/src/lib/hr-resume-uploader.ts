/**
 * Sends résumés one after the other, outside any page: moving around the app does not stop it, closing the tab does (the
 * browser asks first). Once the server has a file it goes on reading it by itself.
 */
import { useSyncExternalStore } from "react";
import { HR_RESUME_BATCH_MAX, HR_RESUME_ZIP_MAX_BYTES, type HrResumeBatchItem, hrCandidateUpdateSchema } from "@timesheet/shared";
import { hrResumeBatchesApi } from "../services/hr-resume-batches-api";
import { useAuthStore } from "../store/auth";
import { resumeProblem } from "./hr-hiring";
import { serverMessage } from "./payroll";
import { runInBackground } from "./run-in-background";

/** The server takes two uploads at a time from one person. */
const AT_ONCE = 2;
/** A busy server is asked again for about ten minutes. */
const MAX_WAITS = 60;
const DEFAULT_WAIT_SECONDS = 5;
const MAX_WAIT_SECONDS = 60;

export interface ResumeSending {
  key: number;
  batchId: string;
  name: string;
  zip: boolean;
  state: "WAITING" | "SENDING" | "FAILED";
  problem: string | null;
  /** The server refused what is in the file: sending it again gives the same answer. */
  refused: boolean;
}
interface Entry extends ResumeSending {
  file: File;
}

let entries: Entry[] = [];
let nextKey = 1;
let owner: string | undefined;
/** Files handed over per upload, for the progress bar. Goes back to zero when the last one is through. */
const sentOf = new Map<string, number>();
const listeners = new Set<() => void>();

const isActive = (e: Entry) => e.state !== "FAILED";
const warnOnLeave = (event: BeforeUnloadEvent) => event.preventDefault();

function publish(next: Entry[]): void {
  entries = next;
  if (entries.some(isActive)) window.addEventListener("beforeunload", warnOnLeave);
  else window.removeEventListener("beforeunload", warnOnLeave);
  listeners.forEach((tell) => tell());
}
const patch = (key: number, change: Partial<Entry>) => publish(entries.map((e) => (e.key === key ? { ...e, ...change } : e)));

const pause = (seconds: number) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));

interface HttpError {
  response?: { status?: number; headers?: Record<string, unknown>; data?: { code?: unknown } };
}
/** Seconds to wait when the server is only busy; null when asking again would not help. */
export function resumeWaitSeconds(error: unknown): number | null {
  const response = (error as HttpError | null)?.response;
  const busy = response?.status === 429 || response?.status === 503 || response?.data?.code === "HR_RESUME_BATCH_WORKING";
  if (!busy) return null;
  const asked = Number(response?.headers?.["retry-after"]);
  return Number.isFinite(asked) && asked > 0 ? Math.min(asked, MAX_WAIT_SECONDS) : DEFAULT_WAIT_SECONDS;
}

/** Too large, or not a file it takes: another file is needed, not another try. */
export const isRefusedForGood = (error: unknown): boolean => [413, 415, 422].includes((error as HttpError | null)?.response?.status ?? 0);

async function sendOne(entry: Entry): Promise<void> {
  const send = entry.zip ? hrResumeBatchesApi.sendZip : hrResumeBatchesApi.sendResume;
  for (let waits = 0; ; waits++) {
    try {
      await send(entry.batchId, entry.file);
      return;
    } catch (error) {
      const seconds = resumeWaitSeconds(error);
      if (seconds === null || waits >= MAX_WAITS) throw error;
      await pause(seconds);
      // Taken away meanwhile: the upload was removed, or somebody else signed in.
      if (!entries.some((e) => e.key === entry.key)) return;
    }
  }
}

async function run(entry: Entry): Promise<void> {
  patch(entry.key, { state: "SENDING" });
  try {
    await sendOne(entry);
    if (entries.some((e) => e.key === entry.key)) sentOf.set(entry.batchId, (sentOf.get(entry.batchId) ?? 0) + 1);
    publish(entries.filter((e) => e.key !== entry.key));
  } catch (error) {
    patch(entry.key, { state: "FAILED", refused: isRefusedForGood(error), problem: serverMessage(error, "This file could not be sent. Check your connection and try again.") });
  }
  if (!entries.some((e) => e.batchId === entry.batchId && isActive(e))) sentOf.delete(entry.batchId);
  pump();
}

function pump(): void {
  const free = AT_ONCE - entries.filter((e) => e.state === "SENDING").length;
  for (const entry of entries.filter((e) => e.state === "WAITING").slice(0, Math.max(0, free))) runInBackground(run(entry));
}

/** Files chosen by one person are never sent as another. */
function forgetOthers(): void {
  const me = useAuthStore.getState().user?.id;
  if (me === owner) return;
  owner = me;
  sentOf.clear();
  if (entries.length > 0) publish([]);
}
useAuthStore.subscribe(forgetOthers);

export function sendResumes(batchId: string, files: readonly File[], zip: boolean): void {
  forgetOthers();
  const added = files.map((file): Entry => ({ key: nextKey++, batchId, file, name: file.name, zip, state: "WAITING", problem: null, refused: false }));
  publish([...entries, ...added]);
  pump();
}
export function sendAgain(key: number): void {
  patch(key, { state: "WAITING", problem: null });
  pump();
}
export const dismissSending = (key: number) => publish(entries.filter((e) => e.key !== key));
export function forgetSending(batchId: string): void {
  sentOf.delete(batchId);
  publish(entries.filter((e) => e.batchId !== batchId));
}

const subscribe = (tell: () => void) => {
  listeners.add(tell);
  return () => {
    listeners.delete(tell);
  };
};
const snapshot = () => entries;

export interface SendingState {
  active: ResumeSending[];
  failed: ResumeSending[];
  /** Files of this round that the server has. */
  sent: number;
}
export function useResumeSending(batchId: string): SendingState {
  const mine = useSyncExternalStore(subscribe, snapshot).filter((e) => e.batchId === batchId);
  return { active: mine.filter(isActive), failed: mine.filter((e) => !isActive(e)), sent: sentOf.get(batchId) ?? 0 };
}

/* ---------- Choosing files ---------- */

export interface PickedResumes {
  files: File[];
  zip: boolean;
  problems: string[];
}
const isZip = (file: File) => /\.zip$/i.test(file.name);
const nothing = (problem: string): PickedResumes => ({ files: [], zip: false, problems: [problem] });

function pickZip(files: readonly File[]): PickedResumes {
  if (files.length > 1) return nothing("Choose one zip file, or the files themselves. Not both.");
  const [zip] = files;
  if (zip.size === 0) return nothing("That zip file is empty.");
  if (zip.size > HR_RESUME_ZIP_MAX_BYTES) return nothing("A zip file can be at most 50 MB.");
  return { files: [zip], zip: true, problems: [] };
}

/** What may be sent of what was chosen, and why the rest is left out. The server checks the content itself. */
export function pickResumes(files: readonly File[], room: number): PickedResumes {
  if (files.length === 0) return { files: [], zip: false, problems: [] };
  if (room <= 0) return nothing(`An upload takes up to ${HR_RESUME_BATCH_MAX} files. Finish this one, then start another.`);
  if (files.some(isZip)) return pickZip(files);
  const problems: string[] = [];
  const good: File[] = [];
  for (const file of files) {
    const problem = resumeProblem(file);
    if (problem) problems.push(`${file.name}: ${problem}`);
    else good.push(file);
  }
  if (good.length > room) problems.push(`Only the first ${room} of ${good.length} files were taken. An upload takes up to ${HR_RESUME_BATCH_MAX}.`);
  return { files: good.slice(0, room), zip: false, problems };
}

/* ---------- Reviewing ---------- */

/** What a person must still be given before they can be added, or null. */
export function rowNeeds(item: HrResumeBatchItem): string | null {
  const parsed = hrCandidateUpdateSchema.safeParse(item.details);
  if (parsed.success) return null;
  const missing = [item.details?.name ? "" : "a name", item.details?.email ? "" : "an email address"].filter(Boolean);
  return missing.length > 0 ? `Needs ${missing.join(" and ")}` : "Needs a check";
}
export const canAddRow = (item: HrResumeBatchItem) => item.state === "READY" && rowNeeds(item) === null && !item.alreadyApplied;
/** Repeats start unticked: adding both is a choice. */
export const startsTicked = (item: HrResumeBatchItem) => canAddRow(item) && item.sameAs === null;

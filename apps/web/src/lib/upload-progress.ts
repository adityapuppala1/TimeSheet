/**
 * How far each chosen file has got on its way to the server.
 *
 * WHY HERE AND NOT IN EVERY UPLOAD CALL: about 25 service functions send files. `trackUploads` sits on the HTTP
 * client and sees every multipart request, so a new upload gets a progress bar without anyone remembering to ask.
 * The uploader (components/ui/file-dropzone.tsx) names a file when it is chosen; only named files are followed.
 *
 * A file is known by its size and extension, not by its name: some services rename a file on purpose before sending
 * it (a disk name such as "PAN_ABCDE1234F.pdf" must not leave the browser), and that makes a new File object.
 */
import type { AxiosInstance } from "axios";
import { useCallback, useSyncExternalStore } from "react";

export type UploadStage = "ready" | "sending" | "processing" | "done" | "failed";
export interface UploadState {
  stage: UploadStage;
  /** Whole percent of this file's bytes that have left the browser. */
  percent: number;
}

const READY: UploadState = { stage: "ready", percent: 0 };
const states = new Map<string, UploadState>();
const listeners = new Set<() => void>();

const keyOf = (file: File) => `${file.size}.${file.name.slice(file.name.lastIndexOf(".") + 1).toLowerCase()}`;

function set(key: string, next: UploadState): void {
  const now = states.get(key);
  if (!now || (now.stage === next.stage && now.percent === next.percent)) return;
  states.set(key, next);
  for (const listener of listeners) listener();
}

/** Follow this file from now on, from the start: called when it is chosen, before any request can begin. */
export function followUpload(file: File): void {
  states.set(keyOf(file), READY);
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export function useUploadState(file: File): UploadState {
  const key = keyOf(file);
  return useSyncExternalStore(subscribe, useCallback(() => states.get(key) ?? READY, [key]));
}

/**
 * How much of each file is sent, in percent. The files of one request go one after another, so the request's own
 * progress is shared out in order. `sent` and `total` count the form's other fields too, hence the scaling.
 */
export function shareOut(sizes: readonly number[], sent: number, total: number): number[] {
  const all = sizes.reduce((a, b) => a + b, 0);
  let left = total > 0 ? (Math.min(sent, total) / total) * all : 0;
  return sizes.map((size) => {
    const part = Math.min(size, Math.max(0, left));
    left -= size;
    return size > 0 ? Math.floor((part / size) * 100) : 100;
  });
}

/** Requests that only read a file (to fill a form, say). Their end does not mean the file was saved, or refused. */
const readOnly = new WeakSet<FormData>();
export function onlyReads(form: FormData): FormData {
  readOnly.add(form);
  return form;
}

const filesOf = (data: unknown): File[] => (data instanceof FormData ? [...data.values()].filter((v): v is File => v instanceof File) : []);

function finish(data: unknown, stage: "done" | "failed"): void {
  const files = filesOf(data);
  if (files.length === 0) return;
  const end = readOnly.has(data as FormData) ? READY : { stage, percent: stage === "done" ? 100 : 0 };
  for (const file of files) set(keyOf(file), end);
}

export function trackUploads<T extends AxiosInstance>(client: T): T {
  client.interceptors.request.use((config) => {
    const files = filesOf(config.data);
    if (files.length === 0) return config;
    for (const file of files) set(keyOf(file), { stage: "sending", percent: 0 });
    config.onUploadProgress = ({ loaded, total }) => {
      if (!total) return;
      shareOut(files.map((f) => f.size), loaded, total).forEach((percent, i) =>
        // All sent is not yet saved: the server still has to check and store it.
        set(keyOf(files[i]), percent >= 100 ? { stage: "processing", percent: 100 } : { stage: "sending", percent })
      );
    };
    return config;
  });
  client.interceptors.response.use(
    (response) => {
      finish(response.config?.data, "done");
      return response;
    },
    (error: unknown) => {
      finish((error as { config?: { data?: unknown } } | null)?.config?.data, "failed");
      return Promise.reject(error);
    }
  );
  return client;
}

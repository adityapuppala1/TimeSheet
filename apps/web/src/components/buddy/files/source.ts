/**
 * WHAT: where the bytes of a file come from (a chat, or a reported message), and the one way a file is shown or saved: fetched with the
 * sign-in header into a blob, never by an address that would open it on its own.
 */
import { useEffect, useMemo, useState, type RefObject } from "react";
import type { BuddyFileView } from "@timesheet/shared";
import { codeOf, sayError } from "../../../lib/buddy/errors";
import { readBlobRefusal, saveBlob } from "../../../lib/download";
import { buddyChatApi as api } from "../../../services/buddy-chat-api";
import { toast } from "../../ui/toaster";

export interface FileSource {
  preview: (id: string, signal?: AbortSignal) => Promise<Blob>;
  content: (id: string, signal?: AbortSignal) => Promise<Blob>;
  download: (id: string, signal?: AbortSignal) => Promise<Blob>;
  /** Video and sound, where they can be played while they load. */
  play?: (id: string) => Promise<{ url: string }>;
}

export const chatSource = (chatId: number): FileSource => ({
  preview: (id, signal) => api.filePreview(chatId, id, signal),
  content: (id, signal) => api.fileContent(chatId, id, signal),
  download: (id, signal) => api.fileDownload(chatId, id, signal),
  play: (id) => api.play(chatId, id)
});

export const reportSource = (reportId: string): FileSource => {
  const content = (id: string, signal?: AbortSignal) => api.reportFile(reportId, id, "content", signal);
  return { preview: (id, signal) => api.reportFile(reportId, id, "preview", signal), content, download: content };
};

export const useChatSource = (chatId: number) => useMemo(() => chatSource(chatId), [chatId]);

/** True once the box has come near the screen. Without the observer (old browsers, tests) at once. */
export function useSeen(box: RefObject<Element | null>): boolean {
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (seen || !box.current) return;
    const observer = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setSeen(true), { rootMargin: "300px" });
    observer.observe(box.current);
    return () => observer.disconnect();
  }, [box, seen]);
  return seen;
}

/** The bytes as an address of this page only, released when it is no longer shown. `key`: what is loaded, or null for nothing. */
export function useBlobUrl(key: string | null, load: (signal: AbortSignal) => Promise<Blob>) {
  const [state, setState] = useState<{ key: string | null; url: string | null; problem: string | null }>({ key: null, url: null, problem: null });
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    if (key === null) return;
    const abort = new AbortController();
    let url: string | null = null;
    load(abort.signal).then(
      (blob) => {
        if (abort.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setState({ key, url, problem: null });
      },
      async (error: unknown) => {
        const refusal = await readBlobRefusal(error);
        // A file that is being checked again: the server's sentence, so that the person knows to try later.
        const problem = codeOf(refusal) === "BUDDY_FILES_UNAVAILABLE" ? sayError(refusal) : "";
        if (!abort.signal.aborted) setState({ key, url: null, problem });
      }
    );
    return () => {
      abort.abort();
      if (url) URL.revokeObjectURL(url);
    };
    // `key` says what is loaded; `load` is made anew on every draw.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, turn]);
  const mine = state.key === key;
  const retry = () => {
    // The old answer goes: "Loading…" until the new one is here.
    setState({ key: null, url: null, problem: null });
    setTurn((n) => n + 1);
  };
  /** `problem`: null when all is well; "" without a sentence of the server. */
  return { url: mine ? state.url : null, problem: mine ? state.problem : null, retry };
}

export async function saveFile(source: FileSource, file: Pick<BuddyFileView, "id" | "name">): Promise<void> {
  try {
    saveBlob(await source.download(file.id), file.name);
  } catch (error) {
    toast.error(sayError(await readBlobRefusal(error), "The file could not be downloaded. Try again."));
  }
}

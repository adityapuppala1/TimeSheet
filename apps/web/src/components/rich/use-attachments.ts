/** The pictures, videos and links of a text while it is written: uploads one after another, each with its progress, and none lost when one fails. */
import { useEffect, useRef, useState } from "react";
import { HR_MEDIA_MAX, hrMediaInputOf, hrYoutubeLink, parseHrYoutubeLink, type HrMediaInput, type HrMediaView } from "@timesheet/shared";
import { checkMediaFile, moved } from "../../lib/rich-text";
import { serverMessage } from "../../lib/payroll";
import { runInBackground } from "../../lib/run-in-background";
import { hrMediaApi, type HrMediaArea } from "../../services/hr-media-api";

export interface Attachment {
  key: string;
  /** For the list and the announcements to a screen reader. */
  name: string;
  status: "ready" | "sending" | "failed";
  percent: number;
  problem?: string;
  /** What a reader would get. null until it has arrived. */
  view: HrMediaView | null;
  alt: string;
  decorative: boolean;
  file?: File;
}

let made = 0;
const newKey = () => `media-${++made}`;
const known = (view: HrMediaView, i: number): Attachment => ({ key: newKey(), name: view.alt || `Item ${i + 1}`, status: "ready", percent: 100, view, alt: view.alt, decorative: view.decorative });
const readyView = (a: Attachment): HrMediaView => ({ ...a.view!, alt: a.alt.trim(), decorative: a.decorative });

export function useAttachments(area: HrMediaArea, initial: readonly HrMediaView[] | undefined) {
  const [items, setItems] = useState<Attachment[]>(() => (initial ?? []).map(known));
  const [refused, setRefused] = useState<string[]>([]);
  const [said, setSaid] = useState("");
  const now = useRef(items);
  now.current = items;
  const running = useRef(new Map<string, AbortController>());
  const queue = useRef<Promise<void>>(Promise.resolve());
  const patch = (key: string, change: Partial<Attachment>) => setItems((list) => list.map((a) => (a.key === key ? { ...a, ...change } : a)));
  useEffect(() => {
    const open = running.current;
    return () => open.forEach((c) => c.abort());
  }, []);

  const send = (key: string, file: File) => {
    const control = new AbortController();
    running.current.set(key, control);
    queue.current = queue.current.then(async () => {
      if (control.signal.aborted) return;
      try {
        const upload = await hrMediaApi.upload(area, file, control.signal, (percent) => patch(key, { percent }));
        patch(key, { status: "ready", percent: 100, view: { ...upload, alt: "", decorative: false } });
        setSaid(`${file.name} is uploaded.`);
      } catch (error) {
        if (control.signal.aborted) return;
        patch(key, { status: "failed", problem: serverMessage(error, "It could not be uploaded. Try again.") });
        setSaid(`${file.name} could not be uploaded.`);
      } finally {
        running.current.delete(key);
      }
    });
    runInBackground(queue.current);
  };

  const add = (files: readonly File[]) => {
    const problems: string[] = [];
    const taken: Attachment[] = [];
    let room = HR_MEDIA_MAX - now.current.length;
    for (const file of files) {
      const checked = checkMediaFile(file);
      if ("problem" in checked) problems.push(checked.problem);
      else if (room <= 0) problems.push(`${file.name} was not added: ${HR_MEDIA_MAX} is the most.`);
      else {
        room--;
        taken.push({ key: newKey(), name: file.name, status: "sending", percent: 0, view: null, alt: "", decorative: false, file });
      }
    }
    setRefused(problems);
    if (taken.length === 0) return;
    now.current = [...now.current, ...taken];
    setItems(now.current);
    for (const a of taken) send(a.key, a.file!);
  };
  /** null: added. Otherwise why not. */
  const addYoutube = (link: string): string | null => {
    const video = parseHrYoutubeLink(link);
    if (!video) return "Paste the link of one YouTube video.";
    if (now.current.length >= HR_MEDIA_MAX) return `${HR_MEDIA_MAX} is the most.`;
    const view: HrMediaView = { kind: "YOUTUBE", link: hrYoutubeLink(video), ...video, alt: "", decorative: false };
    now.current = [...now.current, { key: newKey(), name: "YouTube video", status: "ready", percent: 100, view, alt: "", decorative: false }];
    setItems(now.current);
    setSaid("The YouTube video is added.");
    return null;
  };
  const remove = (key: string) => {
    running.current.get(key)?.abort();
    now.current = now.current.filter((a) => a.key !== key);
    setItems(now.current);
    setSaid("Removed.");
  };
  const move = (from: number, to: number) => {
    setItems((list) => moved(list, from, to));
    setSaid(`Moved to place ${to + 1}.`);
  };
  const retry = (key: string) => {
    const found = now.current.find((a) => a.key === key);
    if (!found?.file) return;
    patch(key, { status: "sending", percent: 0, problem: undefined });
    send(key, found.file);
  };
  const ready = items.filter((a) => a.status === "ready");
  const sending = items.some((a) => a.status === "sending");
  const failed = items.some((a) => a.status === "failed");
  /** For a save. Left out when there never was any, so the server changes nothing. */
  const value = (): HrMediaInput[] | undefined => (items.length === 0 && !initial?.length ? undefined : ready.map((a) => hrMediaInputOf(readyView(a))));
  /** Why a save has to wait, or null. */
  const blocked = (): string | null => {
    if (sending) return "Wait until the upload has finished.";
    return failed ? "One file was not uploaded. Try it again or remove it." : null;
  };
  return { items, refused, said, sending, views: ready.map(readyView), add, addYoutube, remove, move, retry, update: patch, value, blocked };
}
export type Attachments = ReturnType<typeof useAttachments>;

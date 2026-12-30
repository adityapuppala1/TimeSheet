/**
 * WHAT: the files chosen for a message and not sent yet, each with how far it is, and the drop area over a chat. A file starts to upload
 * the moment it is added; "Send" needs every part to be there, not the check to be done.
 */
import { CircleAlert, Clock, Pause, Play, RotateCcw, ShieldCheck, Upload, X } from "lucide-react";
import { useRef, useState, type DragEvent, type ReactNode } from "react";
import { badgeOf, LOCATION_WARNING, mayHoldPlace, sizeText } from "../../../lib/buddy/files";
import { useBuddy } from "../../../lib/buddy/store";
import { addFiles, hasFile, pauseUpload, removeUpload, resumeUpload, sameBox, useUploads, type UploadItem } from "../../../lib/buddy/uploads";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { Progress } from "../../ui/progress";
import { toast } from "../../ui/toaster";
import { IconButton } from "../parts";

/** The files of one message box. */
export function useBox(chatId: number, threadSeq: number) {
  const items = useUploads((s) => s.items);
  return items.filter(sameBox(chatId, threadSeq));
}

export function useAdd(chatId: number, threadSeq: number) {
  const maxFileMb = useBuddy((s) => s.status?.limits?.maxFileMb ?? 0);
  return (files: ArrayLike<File> | null | undefined) => {
    const problem = files?.length ? addFiles(chatId, threadSeq, Array.from(files), maxFileMb) : null;
    if (problem) toast.error(problem);
  };
}

const percent = (item: UploadItem) => (item.bytes ? Math.min(100, Math.floor((item.sent / item.bytes) * 100)) : 0);
function stateWords(item: UploadItem): string {
  switch (item.state) {
    case "queued": return "Waiting for its turn";
    case "uploading": return item.problem ? `Uploading, ${percent(item)}%. ${item.problem}` : `Uploading, ${percent(item)}%`;
    case "paused": return `Paused at ${percent(item)}%. Continue within an hour, or it starts again.`;
    case "waiting": return item.problem ?? "Waiting for the connection.";
    case "checking": return item.scannerAway ? "Waiting to be checked. The check takes longer than usual." : "Waiting to be checked";
    case "clean": return "Checked";
    case "need-file": return `Stopped at ${percent(item)}%. Choose the same file again to go on. Continue within an hour, or it starts again.`;
    default: return item.problem ?? "This file can't be sent.";
  }
}
const BAD = ["refused", "failed", "expired"];
const UNFINISHED = ["queued", "uploading", "paused", "waiting"];
const STATE_ICONS = { refused: CircleAlert, failed: CircleAlert, expired: CircleAlert, clean: ShieldCheck, checking: Clock } as const;

function Actions({ item, choose }: Readonly<{ item: UploadItem; choose: () => void }>) {
  // Its message is on the way: nothing to do with it any more.
  if (item.sending) return null;
  return (
    <>
      {(item.state === "uploading" || item.state === "queued" || item.state === "waiting") && <IconButton icon={Pause} label={`Pause ${item.name}`} onClick={() => pauseUpload(item.key)} />}
      {item.state === "paused" && <IconButton icon={Play} label={`Go on uploading ${item.name}`} onClick={() => resumeUpload(item.key)} />}
      {item.state === "failed" && <IconButton icon={RotateCcw} label={`Try ${item.name} again`} onClick={() => resumeUpload(item.key)} />}
      {item.state === "expired" && hasFile(item.key) && <Button variant="outline" className="shrink-0" onClick={() => resumeUpload(item.key)}>Start again</Button>}
      {(item.state === "need-file" || (item.state === "expired" && !hasFile(item.key))) && <Button variant="outline" className="shrink-0" onClick={choose}>Choose file</Button>}
      <IconButton icon={X} label={`${UNFINISHED.includes(item.state) ? "Cancel" : "Remove"} ${item.name}`} onClick={() => removeUpload(item.key)} />
    </>
  );
}

function Tile({ item, choose }: Readonly<{ item: UploadItem; choose: () => void }>) {
  const bad = BAD.includes(item.state);
  const Icon = STATE_ICONS[item.state as keyof typeof STATE_ICONS];
  return (
    <li className={cn("flex min-w-0 items-center gap-2 rounded-lg border border-border bg-card py-1 pl-2", bad && "border-destructive/60 bg-destructive/5")} data-upload={item.state}>
      {item.url && !bad ? (
        <img src={item.url} alt="" className="h-10 w-10 shrink-0 rounded-md object-cover" />
      ) : (
        <span aria-hidden="true" className="grid h-10 w-10 shrink-0 place-items-center rounded-md bg-muted text-[11px] font-extrabold text-muted-foreground">{badgeOf(item.name)}</span>
      )}
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold" title={item.name}>{item.name}</p>
        <p className={cn("text-xs text-muted-foreground", bad && "font-medium text-destructive-ink")}>
          {Icon && <Icon className="mr-1 inline h-3.5 w-3.5 align-[-2px]" aria-hidden="true" />}
          {sizeText(item.bytes)} · {item.smaller && "Made smaller to fit · "}
          {stateWords(item)}
        </p>
        {UNFINISHED.includes(item.state) && <Progress value={percent(item)} aria-label={`Upload of ${item.name}`} className="mt-1 h-1.5" />}
      </div>
      <Actions item={item} choose={choose} />
    </li>
  );
}

export function AttachTray({ items, choose }: Readonly<{ items: UploadItem[]; choose: () => void }>) {
  if (!items.length) return null;
  const done = items.filter((i) => i.state === "checking" || i.state === "clean").length;
  const bad = items.filter((i) => BAD.includes(i.state)).length;
  return (
    <div className="border-b border-border p-2">
      <ul aria-label="Files to send" className="grid max-h-[min(200px,calc(var(--chat-h,100dvh)*0.28))] min-w-0 gap-1.5 overflow-y-auto">
        {items.map((item) => <Tile key={item.key} item={item} choose={choose} />)}
      </ul>
      {items.some((i) => mayHoldPlace(i.name)) && <p className="mt-1.5 text-xs text-muted-foreground" data-location-note>{LOCATION_WARNING}</p>}
      {/* Said once when it changes, not at every percent. */}
      <p className="sr-only" role="status">{[`${done} of ${items.length} files uploaded`, bad ? `${bad} can't be sent` : ""].filter(Boolean).join(", ")}</p>
    </div>
  );
}

const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes("Files");

/** Dropping files anywhere on a chat or a thread adds them to its message box. */
export function DropZone({ chatId, threadSeq = 0, on, className, children }: Readonly<{ chatId: number; threadSeq?: number; on: boolean; className?: string; children: ReactNode }>) {
  const add = useAdd(chatId, threadSeq);
  const [over, setOver] = useState(false);
  // Entering a child leaves the parent: count, don't believe one "leave".
  const depth = useRef(0);
  const end = () => {
    depth.current = 0;
    setOver(false);
  };
  return (
    <div
      className={cn("relative", className)}
      onDragEnter={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        depth.current += 1;
        setOver(on);
      }}
      onDragLeave={(e) => {
        if (hasFiles(e) && (depth.current -= 1) <= 0) end();
      }}
      onDragOver={(e) => {
        if (!hasFiles(e)) return;
        // Also where nothing can be added: otherwise the browser would open the file and leave the page.
        e.preventDefault();
        e.dataTransfer.dropEffect = on ? "copy" : "none";
      }}
      onDropCapture={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        e.stopPropagation();
        end();
        if (on) add(e.dataTransfer.files);
      }}
    >
      {children}
      {over && (
        <div className="pointer-events-none absolute inset-2 z-30 grid place-items-center rounded-xl border-2 border-dashed border-primary bg-card/95 p-4 text-center" data-drop-hint>
          <p className="flex items-center gap-2 font-semibold">
            <Upload className="h-5 w-5" aria-hidden="true" /> Drop files to add them
          </p>
        </div>
      )}
    </div>
  );
}

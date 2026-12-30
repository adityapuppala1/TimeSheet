/**
 * WHAT: the files of one message, or of one page of the library: pictures and video as tiles with reserved space (a picture loads when
 * it comes into view), sound with a player, everything else as a tile that downloads it, and PDF that opens in the app's own viewer.
 */
import { Download, FileX2, Play } from "lucide-react";
import { useRef, useState } from "react";
import type { BuddyFileView } from "@timesheet/shared";
import { badgeOf, sizeText } from "../../../lib/buddy/files";
import { runInBackground } from "../../../lib/run-in-background";
import { cn } from "../../../lib/utils";
import { DocumentViewer, type ViewableDocument } from "../../ui/document-viewer";
import { IconButton } from "../parts";
import { FileViewer, type ViewerItem } from "./FileViewer";
import { AudioPlayer } from "./MediaPlayers";
import { saveFile, useBlobUrl, useSeen, type FileSource } from "./source";

export const isMedia = (file: BuddyFileView) => !file.withdrawn && (file.shown === "PICTURE" || file.shown === "VIDEO");

export function MediaTile({ file, source, label, onOpen, className }: Readonly<{ file: BuddyFileView; source: FileSource; label: string; onOpen: () => void; className?: string }>) {
  const box = useRef<HTMLButtonElement>(null);
  const seen = useSeen(box);
  const video = file.kind === "VIDEO";
  // A video without a first picture stays a plain tile: the whole video is never loaded for one.
  let piece: "preview" | "content" | null = video ? null : "content";
  if (file.preview) piece = "preview";
  const picture = useBlobUrl(seen && piece ? `${piece}:${file.id}` : null, (signal) => source[piece!](file.id, signal));
  return (
    <button
      ref={box}
      type="button"
      onClick={() => {
        if (picture.problem !== null) picture.retry();
        onOpen();
      }} aria-label={label} className={cn("focus-ring relative block aspect-[4/3] w-full overflow-hidden rounded-[10px] bg-muted", video ? "cursor-pointer" : "cursor-zoom-in", className)}>
      {picture.url && <img src={picture.url} alt="" className="h-full w-full object-cover" />}
      {!picture.url && (!video || picture.problem !== null) && (
        <span className="absolute inset-0 grid place-items-center p-2 text-center text-xs text-muted-foreground">{picture.problem === null ? "Loading…" : picture.problem || "The picture could not be loaded"}</span>
      )}
      {video && (
        <span className="absolute inset-0 grid place-items-center">
          <span className="grid h-[52px] w-[52px] place-items-center rounded-full bg-slate-950/70 text-white">
            <Play className="h-6 w-6" aria-hidden="true" />
          </span>
          <span className="absolute bottom-1.5 right-1.5 max-w-[90%] truncate rounded bg-slate-950/80 px-1.5 text-xs text-white">{sizeText(file.bytes)}</span>
        </span>
      )}
    </button>
  );
}

export function DocTile({ file, source, note }: Readonly<{ file: BuddyFileView; source: FileSource; note?: string }>) {
  const [viewing, setViewing] = useState<ViewableDocument | null>(null);
  const [saving, setSaving] = useState(false);
  if (file.withdrawn) {
    return (
      <div className="flex min-w-0 items-center gap-2.5 text-sm text-muted-foreground" data-withdrawn>
        <FileX2 className="h-5 w-5 shrink-0" aria-hidden="true" />
        <span>This file is no longer available.</span>
      </div>
    );
  }
  const pdf = file.shown === "PDF";
  const download = () => {
    setSaving(true);
    runInBackground(saveFile(source, file).finally(() => setSaving(false)));
  };
  const words = (
    <>
      <span aria-hidden="true" className={cn("grid h-10 w-10 shrink-0 place-items-center rounded-[9px] text-[11px] font-extrabold", pdf ? "bg-destructive/10 text-destructive-ink" : "bg-muted text-muted-foreground")}>{badgeOf(file.name)}</span>
      <span className="min-w-0 flex-1">
        <span className="block wrap-anywhere text-sm font-semibold">{file.name}</span>
        <span className="block text-xs text-muted-foreground">{[sizeText(file.bytes), note].filter(Boolean).join(", ")}</span>
      </span>
    </>
  );
  return (
    <div className="flex min-w-[min(290px,60vw)] max-w-full items-center gap-2" data-file={file.id}>
      {pdf ? (
        <button type="button" aria-label={`Open ${file.name}, ${sizeText(file.bytes)}`} onClick={() => setViewing({ name: file.name, load: () => source.content(file.id) })} className="focus-ring flex min-h-[44px] min-w-0 flex-1 items-center gap-2.5 rounded-lg text-left hover:bg-muted">
          {words}
        </button>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-2.5">{words}</div>
      )}
      <IconButton icon={Download} label={saving ? `Downloading ${file.name}` : `Download ${file.name}`} disabled={saving} onClick={download} />
      {pdf && <DocumentViewer document={viewing} onClose={() => setViewing(null)} />}
    </div>
  );
}

export function MessageFiles({ files, source, by, at, onForward }: Readonly<{ files: BuddyFileView[]; source: FileSource; by: string; at: string; onForward?: () => void }>) {
  const [viewing, setViewing] = useState<number | null>(null);
  const media = files.filter(isMedia);
  const rest = files.filter((f) => !isMedia(f));
  const items: ViewerItem[] = media.map((file) => ({ file, by, at, onForward }));
  return (
    <div className="grid min-w-0 gap-2" data-message-files>
      {media.length > 0 && (
        <div className={cn("grid gap-1", media.length === 1 ? "w-[min(300px,62vw)] grid-cols-1" : "w-[min(344px,62vw)] grid-cols-2")}>
          {media.map((file, i) => (
            <MediaTile key={file.id} file={file} source={source} label={`${file.kind === "VIDEO" ? "Play video" : "Open picture"}: ${file.name}`} onOpen={() => setViewing(i)} />
          ))}
        </div>
      )}
      {rest.map((file) => (file.shown === "AUDIO" && !file.withdrawn ? <AudioPlayer key={file.id} file={file} source={source} /> : <DocTile key={file.id} file={file} source={source} />))}
      {viewing !== null && <FileViewer items={items} start={viewing} source={source} onClose={() => setViewing(null)} />}
    </div>
  );
}

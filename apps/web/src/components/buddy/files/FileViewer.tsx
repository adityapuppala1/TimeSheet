/**
 * WHAT: pictures and video full screen. Arrows move, plus and minus zoom a picture, Escape closes and the focus goes back to where it
 * was. Zoomed, the arrows scroll the picture instead.
 */
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { ChevronLeft, ChevronRight, Download, Forward, X, ZoomIn, ZoomOut, type LucideIcon } from "lucide-react";
import { forwardRef, useState, type ButtonHTMLAttributes, type KeyboardEvent } from "react";
import type { BuddyFileView } from "@timesheet/shared";
import { dayLabel } from "../../../lib/buddy/format";
import { runInBackground } from "../../../lib/run-in-background";
import { useReturnFocus } from "../../../lib/use-return-focus";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { VideoPlayer } from "./MediaPlayers";
import { saveFile, useBlobUrl, type FileSource } from "./source";

export interface ViewerItem {
  file: BuddyFileView;
  by: string;
  at: string;
  /** Forwarding the message it is in. */
  onForward?: () => void;
}

const DarkButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { icon: LucideIcon; label: string }>(({ icon: Icon, label, className, ...props }, ref) => (
  <button ref={ref} type="button" aria-label={label} title={label} className={cn("focus-ring grid h-[44px] w-[44px] shrink-0 place-items-center rounded-lg text-white hover:bg-white/15 disabled:opacity-40", className)} {...props}>
    <Icon className="h-5 w-5" aria-hidden="true" />
  </button>
));
DarkButton.displayName = "DarkButton";

function Picture({ file, source, zoomed }: Readonly<{ file: BuddyFileView; source: FileSource; zoomed: boolean }>) {
  const picture = useBlobUrl(file.id, (signal) => source.content(file.id, signal));
  if (picture.problem !== null) {
    return (
      <div role="alert" className="grid justify-items-center gap-2 text-center">
        <p>{picture.problem || "The picture could not be loaded."}</p>
        <Button variant="secondary" onClick={picture.retry}>Try again</Button>
      </div>
    );
  }
  if (!picture.url) return <p role="status">Loading the picture…</p>;
  return (
    // Focusable when zoomed, so the keyboard can scroll it.
    <div className="grid h-full w-full min-h-0 min-w-0 grid-rows-[minmax(0,1fr)] overflow-auto" tabIndex={zoomed ? 0 : -1}>
      <img src={picture.url} alt={file.name} className={cn("m-auto rounded-lg", zoomed ? "w-[200%] max-w-none" : "max-h-full min-h-0 max-w-full object-contain")} />
    </div>
  );
}

function Thumb({ item, source, current, label, onPick }: Readonly<{ item: ViewerItem; source: FileSource; current: boolean; label: string; onPick: () => void }>) {
  const small = useBlobUrl(item.file.preview ? item.file.id : null, (signal) => source.preview(item.file.id, signal));
  return (
    <button type="button" aria-label={label} aria-current={current || undefined} onClick={onPick} className={cn("focus-ring h-[48px] w-[64px] shrink-0 overflow-hidden rounded-lg border-2 bg-white/10", current ? "border-white" : "border-transparent")}>
      {small.url && <img src={small.url} alt="" className="h-full w-full object-cover" />}
    </button>
  );
}

export function FileViewer({ items, start, source, onClose }: Readonly<{ items: ViewerItem[]; start: number; source: FileSource; onClose: () => void }>) {
  const [index, setIndex] = useState(start);
  const [zoomed, setZoomed] = useState(false);
  const returnFocus = useReturnFocus(undefined);
  const item = items[Math.min(index, items.length - 1)];
  if (!item) return null;
  const video = item.file.kind === "VIDEO";
  const many = items.length > 1;
  const move = (by: number) => {
    setZoomed(false);
    setIndex((now) => (now + by + items.length) % items.length);
  };
  const keys = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement;
    // A player uses the arrows itself.
    if (target.tagName === "VIDEO") return;
    if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && many && !zoomed) {
      event.preventDefault();
      move(event.key === "ArrowLeft" ? -1 : 1);
    } else if (!video && (event.key === "+" || event.key === "=")) setZoomed(true);
    else if (!video && event.key === "-") setZoomed(false);
  };
  return (
    <DialogPrimitive.Root open onOpenChange={(open) => !open && onClose()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-slate-950" />
        <DialogPrimitive.Content
          data-buddy-layer
          data-viewer
          aria-describedby={undefined}
          onCloseAutoFocus={returnFocus}
          onKeyDown={keys}
          className="fixed inset-0 z-50 grid grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)_auto] bg-slate-950 text-white motion-safe:animate-in motion-safe:fade-in-0"
        >
          <header className="flex min-w-0 items-center gap-1 px-2 py-2 sm:px-3">
            <div className="min-w-0 flex-1 px-1">
              <DialogPrimitive.Title className="truncate text-base font-bold">{item.file.name}</DialogPrimitive.Title>
              <p className="truncate text-sm text-white/75">{item.by}, {dayLabel(item.at)}</p>
            </div>
            {!video && <DarkButton icon={zoomed ? ZoomOut : ZoomIn} label={zoomed ? "Zoom out" : "Zoom in"} onClick={() => setZoomed(!zoomed)} />}
            <DarkButton icon={Download} label="Download" onClick={() => runInBackground(saveFile(source, item.file))} />
            {item.onForward && (
              <DarkButton
                icon={Forward}
                label="Forward"
                onClick={() => {
                  onClose();
                  item.onForward!();
                }}
              />
            )}
            <DialogPrimitive.Close asChild>
              <DarkButton icon={X} label="Close" />
            </DialogPrimitive.Close>
          </header>
          <div className={cn("grid min-h-0 grid-rows-[minmax(0,1fr)] items-center gap-1 px-1 sm:px-2", many ? "grid-cols-[auto_minmax(0,1fr)_auto]" : "grid-cols-[minmax(0,1fr)]")}>
            {many && <DarkButton icon={ChevronLeft} label="Previous" onClick={() => move(-1)} />}
            <div className="grid h-full min-h-0 min-w-0 grid-rows-[minmax(0,1fr)] place-items-center">
              {video ? <VideoPlayer key={item.file.id} file={item.file} source={source} /> : <Picture key={item.file.id} file={item.file} source={source} zoomed={zoomed} />}
            </div>
            {many && <DarkButton icon={ChevronRight} label="Next" onClick={() => move(1)} />}
          </div>
          <footer className="grid justify-items-center gap-1 px-3 pb-3 pt-2">
            {many && (
              <>
                <p className="text-sm text-white/75" role="status">{index + 1} of {items.length}</p>
                <div className="hidden max-w-full gap-1.5 overflow-x-auto p-1 sm:flex">
                  {items.map((other, i) => (
                    <Thumb key={other.file.id} item={other} source={source} current={i === index} label={`Show ${i + 1} of ${items.length}`} onPick={() => { setZoomed(false); setIndex(i); }} />
                  ))}
                </div>
              </>
            )}
          </footer>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/** One item at a time over the whole screen: arrows, swipe, Escape, and zoom for a picture. */
import * as Dialog from "@radix-ui/react-dialog";
import { ChevronLeft, ChevronRight, X, ZoomIn, ZoomOut } from "lucide-react";
import { useRef, useState } from "react";
import type { HrMediaView } from "@timesheet/shared";
import { mediaName } from "../../lib/rich-text";
import { fileUrl } from "../../services/api";
import { Picture, Video, YoutubeTile } from "./MediaParts";

const ROUND = "focus-ring grid h-12 w-12 shrink-0 place-items-center rounded-full bg-white/15 text-white hover:bg-white/25 disabled:opacity-35";
const SWIPE = 50;

export function MediaViewer({ media, start, onClose }: Readonly<{ media: readonly HrMediaView[]; start: number; onClose: () => void }>) {
  const [at, setAt] = useState(start);
  const [zoomed, setZoomed] = useState(false);
  const from = useRef<number | null>(null);
  const item = media[at]!;
  const many = media.length > 1;
  const go = (step: number) => {
    setZoomed(false);
    setAt((now) => (now + step + media.length) % media.length);
  };
  const keys = (key: string) => {
    if (many && key === "ArrowLeft") go(-1);
    if (many && key === "ArrowRight") go(1);
  };
  const swiped = (x: number) => {
    const moved = from.current === null ? 0 : x - from.current;
    from.current = null;
    if (many && !zoomed && Math.abs(moved) > SWIPE) go(moved > 0 ? -1 : 1);
  };
  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[60] bg-black" />
        <Dialog.Content aria-describedby={undefined} className="fixed inset-0 z-[61] flex flex-col bg-black text-white outline-none [padding:env(safe-area-inset-top)_0_env(safe-area-inset-bottom)]" onKeyDown={(e) => keys(e.key)}>
          <div className="flex items-center justify-between gap-2 p-2">
            <Dialog.Title className="pl-2 text-sm font-medium" aria-live="polite">{`${at + 1} of ${media.length}`}</Dialog.Title>
            <div className="flex gap-2">
              {item.kind === "IMAGE" && (
                <button type="button" className={ROUND} aria-label={zoomed ? "Zoom out" : "Zoom in"} aria-pressed={zoomed} onClick={() => setZoomed(!zoomed)}>
                  {zoomed ? <ZoomOut className="h-5 w-5" aria-hidden="true" /> : <ZoomIn className="h-5 w-5" aria-hidden="true" />}
                </button>
              )}
              <Dialog.Close className={ROUND} aria-label="Close"><X className="h-5 w-5" aria-hidden="true" /></Dialog.Close>
            </div>
          </div>
          <div className={`relative min-h-0 flex-1 ${zoomed ? "overflow-auto" : "touch-pan-y overflow-hidden"}`} onPointerDown={(e) => { from.current = e.clientX; }} onPointerUp={(e) => swiped(e.clientX)}>
            <Stage key={at} item={item} zoomed={zoomed} onZoom={() => setZoomed(!zoomed)} />
          </div>
          <div className="flex min-w-0 items-center gap-3 p-3">
            {many && <button type="button" className={ROUND} aria-label="Previous" onClick={() => go(-1)}><ChevronLeft className="h-5 w-5" aria-hidden="true" /></button>}
            <p className="max-h-24 min-w-0 flex-1 overflow-y-auto break-words text-center text-sm text-neutral-200">{item.decorative ? "" : item.alt}</p>
            {many && <button type="button" className={ROUND} aria-label="Next" onClick={() => go(1)}><ChevronRight className="h-5 w-5" aria-hidden="true" /></button>}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Stage({ item, zoomed, onZoom }: Readonly<{ item: HrMediaView; zoomed: boolean; onZoom: () => void }>) {
  if (item.kind === "VIDEO") return <Video item={item} />;
  if (item.kind === "YOUTUBE") return <div className="absolute inset-0 m-auto aspect-video max-h-full w-full max-w-4xl"><YoutubeTile item={item} /></div>;
  // Zoomed, the picture is larger than the screen and is moved by scrolling.
  if (zoomed) return <img src={fileUrl(item.url)} alt={mediaName(item, "Picture")} className="w-[250%] max-w-none cursor-zoom-out" onDoubleClick={onZoom} />;
  return (
    <div className="absolute inset-0" onDoubleClick={onZoom}>
      <Picture item={item} fit="contain" />
    </div>
  );
}

/** One picture, GIF, video or YouTube link as a reader gets it. Each fills the box it is given, so nothing jumps when it arrives. */
import { ImageOff, Pause, Play, SquarePlay } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { hrYoutubeEmbedUrl, type HrMediaFileView, type HrMediaYoutubeView } from "@timesheet/shared";
import { mediaName } from "../../lib/rich-text";
import { usePrefersReducedMotion } from "../../lib/use-motion";
import { fileUrl } from "../../services/api";

export function Broken({ what }: Readonly<{ what: string }>) {
  return (
    <div className="absolute inset-0 grid place-items-center gap-1 bg-muted p-3 text-center text-sm text-muted-foreground">
      <span className="grid justify-items-center gap-1">
        <ImageOff className="h-5 w-5" aria-hidden="true" />
        {`This ${what} can't be shown right now.`}
      </span>
    </div>
  );
}

const OVER = "focus-ring absolute z-10 grid h-12 w-12 place-items-center rounded-full bg-black/65 text-white";

/** A GIF plays, can be stopped, and rests from the start for somebody who asked for less motion. */
export function Picture({ item, fit }: Readonly<{ item: HrMediaFileView; fit: "cover" | "contain" }>) {
  const gif = item.mime === "image/gif";
  const reduced = usePrefersReducedMotion();
  const [paused, setPaused] = useState<boolean | null>(null);
  const [state, setState] = useState<"loading" | "shown" | "broken">("loading");
  const img = useRef<HTMLImageElement>(null);
  const still = useRef<HTMLCanvasElement>(null);
  const rests = gif && (paused ?? reduced);
  // A canvas gets the first frame of a GIF: that is the picture it rests on.
  useEffect(() => {
    const from = img.current;
    const to = still.current;
    if (!rests || state !== "shown" || !from || !to) return;
    to.width = from.naturalWidth;
    to.height = from.naturalHeight;
    to.getContext("2d")?.drawImage(from, 0, 0);
  }, [rests, state]);
  if (state === "broken") return <Broken what="picture" />;
  const box = `absolute inset-0 h-full w-full ${fit === "cover" ? "object-cover" : "object-contain"}`;
  const name = mediaName(item, "Picture");
  return (
    <>
      <img ref={img} src={fileUrl(item.url)} alt={rests ? "" : name} loading="lazy" decoding="async" className={`${box} ${rests ? "invisible" : ""}`} onLoad={() => setState("shown")} onError={() => setState("broken")} />
      {rests && <canvas ref={still} role={name ? "img" : undefined} aria-label={name || undefined} aria-hidden={name ? undefined : true} className={box} />}
      {gif && (
        <button type="button" className={`${OVER} bottom-2 left-2`} aria-label={rests ? "Play animation" : "Pause animation"} onClick={() => setPaused(!rests)}>
          {rests ? <Play className="h-5 w-5" aria-hidden="true" /> : <Pause className="h-5 w-5" aria-hidden="true" />}
        </button>
      )}
    </>
  );
}

/** Never starts by itself. "#t=0.1" has the browser draw a first picture instead of a black box. */
export function Video({ item }: Readonly<{ item: HrMediaFileView }>) {
  const [broken, setBroken] = useState(false);
  if (broken) return <Broken what="video" />;
  return (
    // biome-ignore lint: HR uploads have no captions; the description names the video.
    <video className="absolute inset-0 h-full w-full bg-black object-contain" controls playsInline preload="metadata" src={`${fileUrl(item.url)}#t=0.1`} aria-label={item.alt || "Video"} onError={() => setBroken(true)} />
  );
}

/** Nothing is asked of YouTube until it is tapped. */
export function YoutubeTile({ item }: Readonly<{ item: HrMediaYoutubeView }>) {
  const [loaded, setLoaded] = useState(false);
  const title = item.alt || "YouTube video";
  if (loaded) {
    return <iframe className="absolute inset-0 h-full w-full border-0" src={hrYoutubeEmbedUrl(item)} title={title} referrerPolicy="strict-origin-when-cross-origin" sandbox="allow-scripts allow-same-origin allow-presentation" allow="autoplay; encrypted-media; fullscreen" allowFullScreen />;
  }
  return (
    <button type="button" className="focus-ring absolute inset-0 grid h-full w-full place-items-center bg-neutral-900 p-2 text-center text-white" aria-label={`Play ${title}. This loads YouTube.`} onClick={() => setLoaded(true)}>
      <span className="grid justify-items-center gap-1.5">
        <span className="grid h-12 w-12 place-items-center rounded-full bg-red-700"><Play className="h-5 w-5 translate-x-px" aria-hidden="true" /></span>
        <span className="line-clamp-2 break-words text-sm font-medium">{title}</span>
        <span className="flex items-center gap-1 text-xs text-neutral-300"><SquarePlay className="h-3.5 w-3.5" aria-hidden="true" />This loads YouTube</span>
      </span>
    </button>
  );
}

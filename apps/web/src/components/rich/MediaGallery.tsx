/** The media of a text: one large, two side by side, three to six as a grid. A tap opens the viewer. */
import { Maximize2, Play, SquarePlay } from "lucide-react";
import { useState } from "react";
import type { HrMediaView } from "@timesheet/shared";
import { fileUrl } from "../../services/api";
import { Picture, Video, YoutubeTile } from "./MediaParts";
import { MediaViewer } from "./MediaViewer";

/** The one picture of a single item keeps its own shape, between upright and very wide. */
function shapeOf(m: HrMediaView): number {
  if (m.kind === "YOUTUBE" || !m.width || !m.height) return 16 / 9;
  return Math.min(2.2, Math.max(0.8, m.width / m.height));
}
const KIND_WORDS = { IMAGE: "picture", VIDEO: "video", YOUTUBE: "YouTube video" } as const;
const openName = (m: HrMediaView, at: number, of: number): string => {
  const about = m.alt && !m.decorative ? `: ${m.alt}` : "";
  return `Open ${KIND_WORDS[m.kind]} ${at + 1} of ${of}${about}`;
};

const columnsOf = (count: number, players: boolean): string => {
  if (count === 1) return "grid-cols-1";
  return players ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-2";
};

export function MediaGallery({ media }: Readonly<{ media: readonly HrMediaView[] | undefined }>) {
  const [viewing, setViewing] = useState<number | null>(null);
  if (!media || media.length === 0) return null;
  const grid = media.length > 2;
  const odd = media.length % 2 === 1;
  // Two players beside each other are too small to use on a phone: there they stand one under the other.
  const players = media.length === 2 && media.some((m) => m.kind !== "IMAGE");
  const columns = columnsOf(media.length, players);
  const ratio = (i: number): number => {
    if (media.length === 1) return shapeOf(media[0]!);
    if (grid && odd && i === 0) return 16 / 9;
    return players ? 16 / 9 : 4 / 3;
  };
  return (
    <>
      <ul className={`grid w-full min-w-0 gap-1.5 ${columns}`} aria-label="Pictures and videos">
        {media.map((m, i) => (
          <li key={i} className={`relative w-full min-w-0 overflow-hidden rounded-xl border border-border bg-muted ${grid && odd && i === 0 ? "col-span-2" : ""}`} style={{ aspectRatio: ratio(i), maxHeight: media.length === 1 ? "32rem" : undefined }}>
            {grid ? <Tile item={m} /> : <Inline item={m} />}
            {(grid || m.kind === "IMAGE") && (
              <button
                type="button"
                className={`focus-ring absolute rounded-xl ${grid ? "inset-0" : "right-2 top-2 grid h-12 w-12 place-items-center !rounded-full bg-black/65 text-white"}`}
                aria-label={openName(m, i, media.length)}
                onClick={() => setViewing(i)}
              >
                {!grid && <Maximize2 className="h-5 w-5" aria-hidden="true" />}
              </button>
            )}
          </li>
        ))}
      </ul>
      {viewing !== null && <MediaViewer media={media} start={viewing} onClose={() => setViewing(null)} />}
    </>
  );
}

function Inline({ item }: Readonly<{ item: HrMediaView }>) {
  if (item.kind === "YOUTUBE") return <YoutubeTile item={item} />;
  return item.kind === "IMAGE" ? <Picture item={item} fit="cover" /> : <Video item={item} />;
}

const BADGE = "pointer-events-none absolute inset-0 m-auto grid h-12 w-12 place-items-center rounded-full text-white";
/** In the grid a video is a still with a play sign: it plays in the viewer. */
function Tile({ item }: Readonly<{ item: HrMediaView }>) {
  // The pause button of a GIF stays above the button that opens the viewer.
  if (item.kind === "IMAGE") return <Picture item={item} fit="cover" />;
  if (item.kind === "VIDEO") {
    return (
      <>
        <video className="absolute inset-0 h-full w-full bg-black object-cover" muted playsInline preload="metadata" src={`${fileUrl(item.url)}#t=0.1`} aria-hidden="true" tabIndex={-1} />
        <span className={`${BADGE} bg-black/65`}><Play className="h-5 w-5 translate-x-px" aria-hidden="true" /></span>
      </>
    );
  }
  return (
    <div className="absolute inset-0 grid place-items-center bg-neutral-900 p-2 text-white">
      <span className="grid justify-items-center gap-1 text-center">
        <span className="grid h-11 w-11 place-items-center rounded-full bg-red-700"><Play className="h-5 w-5 translate-x-px" aria-hidden="true" /></span>
        <span className="flex items-center gap-1 text-xs text-neutral-300"><SquarePlay className="h-3.5 w-3.5" aria-hidden="true" />YouTube</span>
      </span>
    </div>
  );
}

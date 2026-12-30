/**
 * WHAT: Buddy Chat's own stickers, drawn for TimeSphere: flat shapes in the colours of the theme, so that they follow the workspace's accent and look right on
 * light and dark. One picture for each entry of BUDDY_STICKERS; TypeScript refuses a missing one. No pictures or fonts from elsewhere.
 */
import type { ReactNode } from "react";
import { buddyStickerName, type BuddyStickerId } from "@timesheet/shared";

const ACCENT = "hsl(var(--primary))";
const GREEN = "hsl(var(--success))";
const YELLOW = "hsl(var(--warning))";
const BLUE = "hsl(var(--info))";
const RED = "hsl(var(--destructive))";
const GREY = "hsl(var(--muted-foreground))";
/** On the shapes, which are neither very light nor very dark in any theme. */
const DARK = "#1e293b";
const WHITE = "#ffffff";

const EYES = { open: "M-8-3v2M8-3v2", closed: "M-12-3q4 4 8 0M4-3q4 4 8 0" };
const MOUTH = { happy: "M-6 5q6 7 12 0", sad: "M-5 9q5-6 10 0" };
function Face({ x, y, size = 1, eyes = "open", mouth = "happy", colour = DARK }: Readonly<{ x: number; y: number; size?: number; eyes?: keyof typeof EYES; mouth?: keyof typeof MOUTH; colour?: string }>) {
  return <path d={`${EYES[eyes]}${MOUTH[mouth]}`} transform={`translate(${x} ${y}) scale(${size})`} fill="none" stroke={colour} strokeWidth="4" strokeLinecap="round" />;
}
const Lines = ({ d, colour, width = 5 }: Readonly<{ d: string; colour: string; width?: number }>) => <path d={d} fill="none" stroke={colour} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" />;
/** A leaf of the clover, and its other three. */
const LEAF = "M48 45C33 39 28 28 34 21c5-5 12-3 14 4 2-7 9-9 14-4 6 7 1 18-14 24Z";

const PICTURES: Record<BuddyStickerId, ReactNode> = {
  "thank-you": (
    <>
      <path d="M48 84C20 64 10 50 10 35a19 19 0 0 1 38-6 19 19 0 0 1 38 6c0 15-10 29-38 49Z" fill={RED} />
      <Face x={48} y={44} colour={WHITE} />
    </>
  ),
  "well-done": (
    <>
      <path d="M48 15l10 21 24 3-18 16 5 24-21-12-21 12 5-24-18-16 24-3Z" fill={YELLOW} stroke={YELLOW} strokeWidth="9" strokeLinejoin="round" />
      <Face x={48} y={49} />
      <Lines d="M14 14v8M10 18h8M82 12v8M78 16h8" colour={ACCENT} width={4} />
    </>
  ),
  yes: (
    <>
      <path d="M28 14h40a18 18 0 0 1 18 18v18a18 18 0 0 1-18 18H50L30 84V68h-2a18 18 0 0 1-18-18V32a18 18 0 0 1 18-18Z" fill={GREEN} />
      <Lines d="M31 42l12 12 23-25" colour={WHITE} width={9} />
    </>
  ),
  "great-idea": (
    <>
      <path d="M48 16a26 26 0 0 0-14 48c3 2 4 4 4 7h20c0-3 1-5 4-7a26 26 0 0 0-14-48Z" fill={YELLOW} />
      <Lines d="M40 78h16M43 86h10" colour={GREY} width={6} />
      <Face x={48} y={42} />
      <Lines d="M48 3v4M12 41H8M88 41h-4M20 14l3 3M76 14l-3 3" colour={YELLOW} />
    </>
  ),
  "high-five": (
    <>
      <path d="M30 32v20M41 20v30M52 20v30M63 29v24" fill="none" stroke={BLUE} strokeWidth="9" strokeLinecap="round" />
      <path d="M74 54L60 68" fill="none" stroke={BLUE} strokeWidth="11" strokeLinecap="round" />
      <rect x="25.5" y="44" width="42" height="42" rx="17" fill={BLUE} />
      <Face x={46} y={64} size={0.85} />
      <Lines d="M14 30l-6-4M12 44H5M80 30l6-4M83 44h7" colour={ACCENT} />
    </>
  ),
  "good-luck": (
    <>
      <Lines d="M50 52c3 16 10 26 20 34" colour={GREEN} width={6} />
      {[0, 90, 180, 270].map((turn) => (
        <path key={turn} d={LEAF} transform={`rotate(${turn} 48 46)`} fill={GREEN} />
      ))}
      <Face x={48} y={45} size={0.8} colour={WHITE} />
    </>
  ),
  congratulations: (
    <>
      <path d="M12 82l18-44 28 28Z" fill={ACCENT} stroke={ACCENT} strokeWidth="6" strokeLinejoin="round" />
      <Lines d="M24 54l18 18" colour={WHITE} width={6} />
      <Lines d="M44 34c-2-8 4-12 0-20M60 50c8-10 16 2 26-6" colour={YELLOW} />
      <Lines d="M54 40l14-14" colour={RED} />
      <circle cx="60" cy="16" r="4.5" fill={GREEN} />
      <circle cx="82" cy="22" r="4.5" fill={BLUE} />
      <circle cx="78" cy="62" r="4.5" fill={RED} />
      <circle cx="30" cy="22" r="4" fill={BLUE} />
    </>
  ),
  "happy-birthday": (
    <>
      <rect x="45" y="22" width="7" height="20" rx="2" fill={BLUE} />
      <path d="M48.500 5c5 6 6 8 6 11a6 6 0 0 1-12 0c0-3 1-5 6-11Z" fill={RED} />
      <path d="M18 50a10 10 0 0 1 10-10h40a10 10 0 0 1 10 10v32H18Z" fill={ACCENT} />
      <path d="M18 50a10 10 0 0 1 10-10h40a10 10 0 0 1 10 10v4a6 6 0 0 1-12 0 6 6 0 0 1-12 0 6 6 0 0 1-12 0 6 6 0 0 1-12 0 6 6 0 0 1-12 0Z" fill={YELLOW} />
      <Face x={48} y={70} size={0.85} colour={WHITE} />
      <Lines d="M11 85h74" colour={GREY} width={6} />
    </>
  ),
  "good-morning": (
    <>
      <path d="M20 62a28 28 0 0 1 56 0Z" fill={YELLOW} />
      <Face x={48} y={50} />
      <Lines d="M48 17v7M18 30l5 5M78 30l-5 5M6 53h6M84 53h6" colour={YELLOW} />
      <Lines d="M10 71h76M24 83h48" colour={BLUE} width={7} />
    </>
  ),
  "good-night": (
    <>
      <path d="M54 12a37 37 0 1 0 31 52A34 34 0 0 1 54 12Z" fill={BLUE} />
      <Face x={34} y={54} size={0.8} eyes="closed" />
      <path d="M72 14l3 8 8 3-8 3-3 8-3-8-8-3 8-3ZM82 42l2 5 5 2-5 2-2 5-2-5-5-2 5-2Z" fill={YELLOW} />
    </>
  ),
  "coffee-break": (
    <>
      <Lines d="M66 50h6a9 9 0 0 1 0 19h-6" colour={ACCENT} width={7} />
      <path d="M18 40h50v28a16 16 0 0 1-16 16H34a16 16 0 0 1-16-16Z" fill={ACCENT} />
      <Face x={43} y={60} colour={WHITE} />
      <Lines d="M33 30c-5-6 5-9 0-16M50 30c-5-6 5-9 0-16" colour={GREY} />
    </>
  ),
  "on-my-way": (
    <>
      <path d="M12 66V54c0-5 3-8 8-9l8-2 9-15c2-3 5-5 9-5h13c4 0 7 2 9 5l8 15 6 1c5 1 8 5 8 10v12a4 4 0 0 1-4 4H16a4 4 0 0 1-4-4Z" fill={BLUE} />
      <path d="M36 43l7-11c1-2 2-2 4-2h2v13ZM55 30h4c2 0 3 0 4 2l6 11H55Z" fill={WHITE} />
      <circle cx="32" cy="70" r="10" fill={DARK} />
      <circle cx="70" cy="70" r="10" fill={DARK} />
      <circle cx="32" cy="70" r="4" fill={WHITE} />
      <circle cx="70" cy="70" r="4" fill={WHITE} />
      <Lines d="M4 34h16M8 24h16" colour={YELLOW} />
      <Lines d="M10 86h76" colour={GREY} width={4} />
    </>
  ),
  "all-done": (
    <>
      <rect x="18" y="16" width="60" height="70" rx="11" fill={ACCENT} />
      <rect x="26" y="26" width="44" height="52" rx="5" fill={WHITE} />
      <rect x="35" y="9" width="26" height="14" rx="6" fill={YELLOW} />
      <Lines d="M32 40l4 4 6-8M32 54l4 4 6-8M32 68l4 4 6-8" colour="#15803d" width={4.5} />
      <Lines d="M50 41h13M50 55h13M50 69h13" colour="#94a3b8" />
    </>
  ),
  sorry: (
    <>
      <path d="M26 62a17 17 0 0 1-1-34 24 24 0 0 1 45-3 19 19 0 0 1 0 37Z" fill={BLUE} />
      <Face x={48} y={41} mouth="sad" />
      <Lines d="M34 72l-4 9M50 74l-4 10M66 72l-4 9" colour={ACCENT} width={6} />
    </>
  )
};

/** `named`: read aloud by its name. Without it the text beside it says what it is. */
export function StickerPicture({ id, named = false, className }: Readonly<{ id: BuddyStickerId; named?: boolean; className?: string }>) {
  return (
    <svg viewBox="0 0 96 96" className={className} data-sticker={id} {...(named ? { role: "img", "aria-label": `Sticker: ${buddyStickerName(id)}` } : { "aria-hidden": true })}>
      {PICTURES[id]}
    </svg>
  );
}

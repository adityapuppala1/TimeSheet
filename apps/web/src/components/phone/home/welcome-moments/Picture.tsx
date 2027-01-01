/**
 * One design drawn: the scene, the main motif large in the middle and the others where they belong. Nothing here carries words
 * but the year; screen readers are given none of it.
 */
import { WELCOME_PALETTES, type HolidayRecipe } from "@timesheet/shared";
import { useId, type CSSProperties } from "react";
import type { ArtProps, Motif, Tone } from "./kit";
import { useParts, type Parts } from "./parts";
import "./welcome-moments.css";

export function toneOf(recipe: HolidayRecipe): Tone {
  const { colours, ink } = WELCOME_PALETTES[recipe.palette];
  return { sky: colours[0], far: colours[1], pop: colours[2], warm: colours[3], near: colours[4], ink };
}

/** Where the small ones stand: the first of a kind on the left, the next on the right. */
const SPOTS: Readonly<Record<Motif["place"], ReadonlyArray<readonly [number, number, number]>>> = {
  top: [[42, 56, 0.9], [318, 56, 0.9]],
  sky: [[46, 78, 0.85], [314, 78, 0.85]],
  ground: [[50, 262, 0.92], [310, 262, 0.92]]
};

/** The flat things lie in front of the main drawing, in the middle. */
const FRONT = new Set(["rangoli", "flower-carpet"]);

/** Main drawings with a bunting of their own. */
const OWN_FLAGS = new Set(["hill-fort", "jasmine"]);

function Sides({ parts, art }: Readonly<{ parts: Parts; art: ArtProps }>) {
  const [main, ...rest] = parts.motifs;
  const taken = new Set<string>(main.motif.absorbs);
  const used = { top: 0, sky: 0, ground: 0 };
  return (
    <>
      {rest
        .filter(({ id }) => !taken.has(id))
        .map(({ id, motif }) => {
          const { Icon, place, wide } = motif;
          if (wide) return <Icon key={id} {...art} />;
          if (FRONT.has(id))
            return (
              <g key={id} transform="translate(180 268) scale(1.1)">
                <Icon {...art} />
              </g>
            );
          const [x, y, s] = SPOTS[place][used[place]++ % 2];
          return (
            <g key={id} transform={`translate(${x} ${y}) scale(${s})`}>
              <Icon {...art} />
            </g>
          );
        })}
    </>
  );
}

function Main({ motif, art }: Readonly<{ motif: Motif; art: ArtProps }>) {
  if (motif.Hero) return <motif.Hero {...art} />;
  const y = motif.place === "ground" ? 138 : 140;
  return (
    <g transform={`translate(180 ${y}) scale(2.1)`}>
      <motif.Icon {...art} />
    </g>
  );
}

export interface PictureProps {
  recipe: HolidayRecipe;
  year: number;
  /** How far the thing to touch has got. */
  step: number;
  classic: boolean;
  /** Moving parts run; without it the picture is the one they end in. */
  live: boolean;
  onTouch?: () => void;
  /** Where the drawing stands when there is more height than it needs: at the foot of a card, in the middle of a screen. */
  middle?: boolean;
  className?: string;
}

export default function Picture({ recipe, year, step, classic, live, onTouch, middle, className }: Readonly<PictureProps>) {
  const parts = useParts(recipe);
  const sky = useId();
  const tone = toneOf(recipe);
  const quiet = recipe.tone === "solemn";
  const also = new Set<string>(recipe.motifs.slice(1));
  const touch = parts?.motifs[0].motif.touch;
  const art: ArtProps = { tone, step: Math.min(step, touch?.steps ?? 0), year, quiet, also, national: recipe.palette === "tricolour-dawn" };
  // The small ones have nothing to touch: their lamps are lit.
  const beside: ArtProps = { ...art, step: 1 };
  return (
    // The button beside the picture does what a touch on it does, so the picture itself is not in the tab order.
    <svg
      className={`wm-picture ${className ?? ""}`}
      viewBox="0 0 360 320"
      preserveAspectRatio={middle ? "xMidYMid meet" : "xMidYMax meet"}
      aria-hidden="true"
      focusable="false"
      data-live={(live && recipe.motion !== "still") || undefined}
      data-motion={recipe.motion}
      data-drawn={parts ? "" : undefined}
      onClick={onTouch}
      style={{ color: tone.ink } as CSSProperties}
    >
      <defs>
        <linearGradient id={sky} x1="0" y1="0" x2="0" y2="250" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor={tone.sky} />
          <stop offset="1" stopColor={tone.far} />
        </linearGradient>
      </defs>
      <path d="M-700-900H1060V1400H-700z" fill={`url(#${sky})`} />
      {parts && (
        <g className="wm-art">
          <parts.Scene tone={tone} classic={classic} quiet={quiet} ownFlags={OWN_FLAGS.has(recipe.motifs[0])} />
          <g className="wm-main">
            <Main motif={parts.motifs[0].motif} art={art} />
          </g>
          <Sides parts={parts} art={beside} />
        </g>
      )}
    </svg>
  );
}

/**
 * WHAT: the welcome of a public holiday, drawn from its design (packages/shared/src/welcome-moments.ts). `HolidayMoment` is the
 * whole moment, with the one thing to touch; with `still` it is the quiet picture that rests on Home. `HolidayStill` is the
 * picture alone, for the cards of the settings. A design the checker refuses is drawn as the general one: only known values
 * ever reach the screen, and the words are written as text.
 */
import { checkHolidayRecipe, GENERIC_HOLIDAY, PHONE_LOOKS, type HolidayRecipe } from "@timesheet/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { usePrefersReducedMotion } from "../../../../lib/use-motion";
import Picture, { toneOf } from "./Picture";
import { useParts } from "./parts";

export function safeRecipe(input: unknown, year: number): HolidayRecipe {
  const check = checkHolidayRecipe(input);
  const recipe = check.ok ? check.recipe : GENERIC_HOLIDAY.recipe;
  const fill = (s: string) => s.replaceAll("{year}", String(year));
  return { ...recipe, greeting: fill(recipe.greeting), line: fill(recipe.line) };
}

const isClassic = () => document.documentElement.dataset.look === PHONE_LOOKS[1];

export interface HolidayStillProps {
  recipe: unknown;
  year: number;
  className?: string;
}

export function HolidayStill({ recipe, year, className }: Readonly<HolidayStillProps>) {
  const safe = safeRecipe(recipe, year);
  return <Picture recipe={safe} year={year} step={99} classic={isClassic()} live={false} className={className} />;
}

export interface HolidayMomentProps {
  recipe: unknown;
  /** The holiday as the calendar writes it. */
  name: string;
  year: number;
  still: boolean;
  onDone?: () => void;
}

/** How long the moment waits for a touch, and how long it stays once nothing is left to do. */
export const WAITS_MS = 9000;
export const STAYS_MS = 4500;

/** How far the thing to touch has got, and what to call the touch while some of it is left. */
function useTouch(recipe: HolidayRecipe, still: boolean) {
  const main = useParts(recipe)?.motifs[0].motif;
  const touch = recipe.tone === "solemn" ? undefined : main?.touch;
  const [taken, setTaken] = useState(0);
  const steps = touch?.steps ?? 0;
  const step = still ? steps : Math.min(taken, steps);
  const label = !still && touch && step < steps ? touch.label : null;
  return { step, steps, label, ready: Boolean(main), take: () => setTaken((n) => n + 1) };
}

function useEnds(ms: number | null, done: (() => void) | undefined, restart: number) {
  const latest = useRef(done);
  latest.current = done;
  useEffect(() => {
    if (ms === null) return;
    const timer = window.setTimeout(() => latest.current?.(), ms);
    return () => window.clearTimeout(timer);
  }, [ms, restart]);
}

export function HolidayMoment({ recipe, name, year, still, onDone }: Readonly<HolidayMomentProps>) {
  const safe = useMemo(() => safeRecipe(recipe, year), [recipe, year]);
  const reduced = usePrefersReducedMotion();
  const calm = still || reduced;
  const { step, steps, label, ready, take } = useTouch(safe, calm);
  const ink = toneOf(safe).ink;
  const waits = label ? WAITS_MS : STAYS_MS;
  useEnds(still || !ready ? null : waits, onDone, step);
  return (
    <div className="wm" data-still={still || undefined} data-tone={safe.tone} style={{ color: ink, background: toneOf(safe).sky }}>
      <p className="sr-only" role="status">
        {`${name}. ${safe.greeting}. ${safe.line}`}
      </p>
      <div className="wm-words" aria-hidden="true">
        <p className="wm-greeting">{safe.greeting}</p>
        <p className="wm-line">{safe.line}</p>
      </div>
      <div className="wm-stage">
        <Picture recipe={safe} year={year} step={step} classic={isClassic()} live={!calm} onTouch={label ? take : undefined} middle={!still} />
      </div>
      {!still && (
        <div className="wm-foot">
          {label ? (
            <button type="button" className="wm-button focus-ring" onClick={take}>
              {label}
              {steps > 1 && <span aria-hidden="true">{` ${step}/${steps}`}</span>}
            </button>
          ) : (
            onDone && (
              <button type="button" className="wm-button focus-ring" onClick={onDone}>
                Go to Home
              </button>
            )
          )}
        </div>
      )}
    </div>
  );
}

export default HolidayMoment;

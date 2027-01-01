/**
 * WHAT: a holiday on the phone Home. Alone, its scene plays once over the screen and then rests in place of the sun's band.
 * On the person's own day it plays after the celebration, and stays as a line under it. The scene itself is welcome-moments'.
 */
import type { MyDayHoliday } from "@timesheet/shared";
import { RotateCcw } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { holidayWords, readSeen, seenKey, writeSeen } from "../../../../lib/my-day";
import { usePrefersReducedMotion } from "../../../../lib/use-motion";
import { Cover, otherLayer, useEndsAfter, useFirstOpening, useOverlay } from "./Overlay";
import "./my-day.css";

const HolidayMoment = lazy(() => import("../welcome-moments"));

/** Longer than a scene with all its touches: it ends by itself even if the scene cannot be loaded. */
const LONGEST_MS = 45_000;
const COVER = "#14203a";
const nothing = () => {};

const greetingOf = (h: MyDayHoliday) => holidayWords((h.recipe as { greeting?: string } | null)?.greeting || h.name, h.date);

export const HolidayLine = ({ holiday }: Readonly<{ holiday: MyDayHoliday }>) => <p className="md-line md-holiday">{greetingOf(holiday)}</p>;

function Scene({ holiday, still, onDone }: Readonly<{ holiday: MyDayHoliday; still: boolean; onDone: () => void }>) {
  return (
    <Suspense fallback={null}>
      <HolidayMoment recipe={holiday.recipe} name={holiday.name} year={Number(holiday.date.slice(0, 4))} still={still} onDone={onDone} />
    </Suspense>
  );
}

function HolidayCover({ holiday, close }: Readonly<{ holiday: MyDayHoliday; close: () => void }>) {
  // The same function through the scene's life: a new one would start its clock again.
  const latest = useRef(close);
  latest.current = close;
  const done = useCallback(() => latest.current(), []);
  useEndsAfter(LONGEST_MS, done);
  return (
    <Cover title={greetingOf(holiday)} colour={COVER} close={done}>
      <div className="md-holiday-room">
        <Scene holiday={holiday} still={false} onDone={done} />
      </div>
    </Cover>
  );
}

/** The holiday's place in the queue: it plays once `ready`, which is after what comes before it. */
function useHolidayMoment(holiday: MyDayHoliday | null, userId: string, ready: boolean, waitMs: number) {
  const still = usePrefersReducedMotion();
  const key = holiday ? seenKey(userId, `HOLIDAY-${holiday.key}`, holiday.date) : "";
  const [fresh, setFresh] = useState(() => Boolean(key) && readSeen(key) === "new");
  const [due, setDue] = useState(false);
  const { open, show, close } = useOverlay(key);
  useEffect(() => {
    if (!ready) return;
    const timer = window.setTimeout(() => setDue(true), waitMs);
    return () => window.clearTimeout(timer);
  }, [ready, waitMs]);
  useFirstOpening(fresh && due && !still && !open, show);
  const wasOpen = useRef(false);
  useEffect(() => {
    // Seen once it is closed by the person or by its end; one that another dialog pushed away comes again.
    if (wasOpen.current && !open && !otherLayer()) {
      writeSeen(key, "done");
      setFresh(false);
    }
    wasOpen.current = open;
  }, [open, key]);
  const cover = holiday && open ? <HolidayCover holiday={holiday} close={close} /> : null;
  return { cover, show, still };
}

/** On the person's own day: only the moment; the line is the caller's. */
export function useHolidayAfter(holiday: MyDayHoliday | null, userId: string, ready: boolean, waitMs: number): ReactNode {
  return useHolidayMoment(holiday, userId, ready, waitMs).cover;
}

export default function HolidayStage({ holiday, userId }: Readonly<{ holiday: MyDayHoliday; userId: string }>) {
  const { cover, show, still } = useHolidayMoment(holiday, userId, true, 0);
  return (
    <div className="md" data-design="holiday">
      <Scene holiday={holiday} still onDone={nothing} />
      {!still && (
        <div className="md-actions">
          <button type="button" className="md-chip focus-ring" onClick={show}>
            <RotateCcw aria-hidden="true" />
            Play again
          </button>
        </div>
      )}
      {cover}
    </div>
  );
}

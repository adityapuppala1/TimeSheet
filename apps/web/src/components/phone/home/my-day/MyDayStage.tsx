/**
 * WHAT: the person's day on the phone Home, in place of the sun's band: the drawing their design gives, the words under it,
 * and the wishes. The full moment plays at the first opening of the day on this device; after that it stands still, with
 * "Play again". With reduced motion nothing moves and nothing covers the screen.
 * WHO renders this: use-my-day.tsx, only on such a day.
 */
import type { MyDayHoliday, MyDayOccasion } from "@timesheet/shared";
import { RotateCcw } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Link } from "react-router";
import { bigWords, lightLabel, myDayHeading, paletteOf, readSeen, seenKey, underWords, writeSeen, yearsInWords, type Seen } from "../../../../lib/my-day";
import { usePrefersReducedMotion } from "../../../../lib/use-motion";
import { CeleBurst } from "../../self/CeleBurst";
import { Bloom, Bunting, Cake, Globe, Medal } from "./art";
import { HolidayLine, useHolidayAfter } from "./HolidayStage";
import { MyDayOverlay, otherLayer, useAfterCover, useFirstOpening, useOverlay } from "./Overlay";
import { allWishesPath, Balloons, Faces, SHOWN_WISHES, useMyWishes, WishesButton } from "./wishes";
import "./my-day.css";

interface Props {
  occasion: MyDayOccasion;
  date: string;
  userId: string;
  name: string;
  /** The second occasion of the day, and how to show it. */
  other?: MyDayOccasion;
  onOther: () => void;
  /** Today is a holiday too: its moment comes after the celebration, and its greeting stays as a line. */
  holiday: MyDayHoliday | null;
}

/** How long after one moment the other occasion of the day takes its place. */
const NEXT_MS = 3500;

interface SceneProps extends Props {
  moving: boolean;
  blown: boolean;
  replay: () => void;
}

function Candles({ occasion, blown, moving }: Readonly<SceneProps>) {
  return (
    <>
      <Bunting variation={occasion.variation} />
      {occasion.kind === "BIRTHDAY" ? <Cake variation={occasion.variation} out={blown} /> : <Medal variation={occasion.variation} years={occasion.years} lit={blown} />}
      {blown && moving && <Burst occasion={occasion} />}
    </>
  );
}

function Pinned({ occasion, date, userId, replay }: Readonly<SceneProps>) {
  const wishes = useMyWishes(occasion, userId, date);
  return (
    <button type="button" className="md-mini focus-ring" aria-label="Open your card again" onClick={replay}>
      <Bloom kind={occasion.kind} variation={occasion.variation} years={occasion.years} />
      <b>{occasion.kind === "BIRTHDAY" ? "Happy birthday!" : `${yearsInWords(occasion)}!`}</b>
      <Faces wishes={wishes} />
    </button>
  );
}

/** A long name is written smaller rather than broken. */
function longness(words: string): string | undefined {
  if (words.length > 16) return "more";
  return words.length > 9 ? "some" : undefined;
}

function Written({ occasion, name }: Readonly<SceneProps>) {
  const { small, big } = bigWords(occasion, name);
  return (
    <div className="md-written">
      <p aria-hidden="true" data-long={longness(big)}>
        <small>{small}</small>
        {big}
      </p>
      <Globe />
    </div>
  );
}

/** One fall of confetti (gold stars for an anniversary) over the head of Home. */
const Burst = ({ occasion }: Readonly<{ occasion: MyDayOccasion }>) => (
  <span className="md-burst">
    <CeleBurst kind={occasion.kind} originY={230} />
  </span>
);

function Scene(props: Readonly<SceneProps>) {
  const { occasion, date, userId, moving } = props;
  if (occasion.design === "candles") return <Candles {...props} />;
  if (occasion.design === "balloons") {
    return (
      <>
        <Balloons occasion={occasion} date={date} userId={userId} rise={moving} />
        {moving && <Burst occasion={occasion} />}
      </>
    );
  }
  return (
    <>
      {occasion.design === "card" ? <Pinned {...props} /> : <Written {...props} />}
      {moving && <Burst occasion={occasion} />}
    </>
  );
}

const COVERS: ReadonlySet<MyDayOccasion["design"]> = new Set(["card", "sky"]);

export default function MyDayStage(props: Readonly<Props>) {
  const { occasion, date, userId, name, other, onOther } = props;
  const key = seenKey(userId, occasion.kind, date);
  const still = usePrefersReducedMotion();
  const covers = COVERS.has(occasion.design);
  const [seen, setSeen] = useState<Seen>(() => readSeen(key));
  /** Counts "Play again"; the scene is drawn anew each time. */
  const [run, setRun] = useState(0);
  /** The movement of the scene is on: at the first opening, and again on "Play again". */
  const [moving, setMoving] = useState(() => seen === "new" && !covers);
  const { open, show, close } = useOverlay(key);
  const wasOpen = useRef(open);
  const mark = (next: Exclude<Seen, "new">) => {
    writeSeen(key, next);
    setSeen(next);
  };

  useFirstOpening(covers && !still && seen === "new" && !open, show);
  // Inline drawings: at the first opening the app's daily welcome may lie over them.
  const [firstOpening] = useState(() => seen === "new" && !covers);
  useAfterCover(firstOpening && !still, () => setRun((n) => n + 1));

  useEffect(() => {
    // A drawing that stays on Home is seen once it is on the screen.
    if (!covers && seen === "new") writeSeen(key, "shown");
  }, [covers, seen, key]);

  useEffect(() => {
    if (open === wasOpen.current) return;
    wasOpen.current = open;
    if (open) writeSeen(key, "shown");
    else if (!otherLayer()) {
      // (Closed by another dialog, it comes again.) Home appears: the drawing lands and the confetti falls once.
      mark("done");
      setRun((n) => n + 1);
      setMoving(true);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // Two occasions on one day: one after the other, then either by its button.
  const finished = seen === "done" || (occasion.design === "balloons" && seen !== "new");
  const nextWaits = Boolean(other) && finished && moving && !still;
  const onOtherRef = useRef(onOther);
  onOtherRef.current = onOther;
  useEffect(() => {
    if (!nextWaits || !other || readSeen(seenKey(userId, other.kind, date)) !== "new") return;
    const timer = window.setTimeout(() => onOtherRef.current(), NEXT_MS);
    return () => window.clearTimeout(timer);
  }, [nextWaits, other, userId, date]);

  // The holiday comes when the person's own day has had its moment: nothing of it is still to come.
  const otherWaits = Boolean(other) && readSeen(seenKey(userId, other?.kind ?? "", date)) === "new";
  const ownPlayed = finished || (seen === "shown" && !moving);
  const holidayCover = useHolidayAfter(props.holiday, userId, ownPlayed && !otherWaits && !open, moving && !still ? NEXT_MS : 0);

  const replay = () => {
    if (covers && !still) {
      show();
      return;
    }
    writeSeen(key, "shown");
    setSeen("shown");
    setRun((n) => n + 1);
    setMoving(true);
  };
  const blow = () => {
    mark("done");
    setMoving(true);
  };
  const blown = occasion.design === "candles" && seen === "done";
  const toBlow = occasion.design === "candles" && !blown;
  const animate = moving && !still;

  return (
    <div className="md" data-design={occasion.design} data-kind={occasion.kind} data-moving={animate || undefined} style={{ "--md-a": paletteOf(occasion.variation).party[0] } as CSSProperties}>
      <p className="sr-only" role="status">
        {`${myDayHeading(occasion, name)}. ${occasion.line}`}
      </p>
      <div className="md-scene" key={run}>
        <Scene {...props} moving={animate} blown={blown} replay={replay} />
      </div>
      {toBlow ? (
        <button type="button" className="md-blow focus-ring" onClick={blow}>
          {lightLabel(occasion)}
        </button>
      ) : (
        <p className="md-line">{underWords(occasion, blown)}</p>
      )}
      {props.holiday && <HolidayLine holiday={props.holiday} />}
      <div className="md-actions">
        {occasion.design !== "balloons" && <WishesButton occasion={occasion} date={date} userId={userId} />}
        {!toBlow && !still && (
          <button type="button" className="md-chip focus-ring" onClick={replay}>
            <RotateCcw aria-hidden="true" />
            Play again
          </button>
        )}
        {other && (
          <button type="button" className="md-chip focus-ring" onClick={onOther}>
            {other.kind === "BIRTHDAY" ? "Your birthday too" : "Your work anniversary too"}
          </button>
        )}
        {occasion.design === "balloons" && occasion.wishCount > SHOWN_WISHES && (
          <Link className="md-chip focus-ring" to={allWishesPath(occasion, date)}>
            See all
          </Link>
        )}
      </div>
      {holidayCover}
      {open && <MyDayOverlay occasion={occasion} date={date} userId={userId} name={name} close={close} />}
    </div>
  );
}

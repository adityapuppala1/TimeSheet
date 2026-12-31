/** WHAT: the "Look of the app" sheet of the phone Home. The chosen look spreads from the finger. */
import { PHONE_LOOKS, PHONE_LOOK_LABELS, type PhoneLook } from "@timesheet/shared";
import { useRef } from "react";
import { flushSync } from "react-dom";
import { calm } from "../../../lib/phone-motion";
import { runInBackground } from "../../../lib/run-in-background";
import { centreOf } from "../../../lib/theme";
import { useSaveAppearance } from "../../../lib/use-appearance-save";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../../ui/sheet";
import { WeatherChoice } from "../weather";
import "./look-sheet.css";

type Point = { x: number; y: number };
type ViewTransitionDocument = Document & { startViewTransition?: (change: () => void) => { ready: Promise<void>; finished: Promise<void> } };

/** The same circle as the change of theme (lib/theme.ts). Without the browser's own support, or with less movement, it switches at once. */
function spreadFrom(at: Point | undefined, change: () => void): void {
  const doc = document as ViewTransitionDocument;
  if (!doc.startViewTransition || !at || calm()) {
    change();
    return;
  }
  const root = document.documentElement;
  root.classList.add("theme-switching");
  const turn = doc.startViewTransition(() => flushSync(change));
  const done = () => root.classList.remove("theme-switching");
  runInBackground(turn.finished.then(done, done));
  const radius = Math.hypot(Math.max(at.x, window.innerWidth - at.x), Math.max(at.y, window.innerHeight - at.y));
  runInBackground(turn.ready
    .then(() => {
      root.animate({ clipPath: [`circle(0px at ${at.x}px ${at.y}px)`, `circle(${radius}px at ${at.x}px ${at.y}px)`] }, { duration: 620, easing: "linear", pseudoElement: "::view-transition-new(root)" });
    })
    .catch(() => undefined));
}

/** Each look as a small screen in its own colours, whatever look and theme the page is in now. */
function Picture({ look }: Readonly<{ look: PhoneLook }>) {
  const classic = look === "classic";
  return (
    <svg viewBox="0 0 120 96" aria-hidden="true">
      <path fill={classic ? "#fff" : "#f1f4f6"} d="M0 0h120v96H0z" />
      <path fill={classic ? "#ffc79d" : "#06323a"} d="M0 0h120v56H0z" />
      {classic ? (
        <>
          <path d="M0 40c30-14 60 6 120-10v26H0z" fill="#ee8a72" />
          <circle cx="36" cy="18" r="8" fill="#ffd75e" />
          <rect x="20" y="38" width="80" height="13" rx="6.5" fill="#14203a" />
          <rect x="12" y="66" width="70" height="6" rx="3" fill="#c9d0dc" />
          <rect x="12" y="79" width="50" height="6" rx="3" fill="#c9d5d8" />
        </>
      ) : (
        <>
          <path d="M12 27h96" stroke="#2c5a62" strokeWidth="7" />
          <path d="M40 18v18" stroke="#ffb224" strokeWidth="2.5" />
          <rect x="12" y="38" width="96" height="12" rx="3" fill="#fff" />
          <rect x="12" y="66" width="96" height="20" rx="3" fill="#fff" />
          <rect x="18" y="73" width="50" height="6" rx="3" fill="#c9d5d8" />
        </>
      )}
    </svg>
  );
}

export default function LookSheet({ look, open, onOpenChange }: Readonly<{ look: PhoneLook; open: boolean; onOpenChange: (open: boolean) => void }>) {
  const { chooseLook } = useSaveAppearance();
  /** Where the finger was, or the middle of the choice a key stands on. */
  const from = useRef<Point | undefined>(undefined);
  const choose = (next: PhoneLook) => spreadFrom(from.current, () => chooseLook(next));
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" className="mx-auto max-w-lg overflow-y-auto">
        <SheetHeader className="text-left">
          <SheetTitle>Look of the app</SheetTitle>
          <SheetDescription>Same pages, same rights. Change it as often as you like.</SheetDescription>
        </SheetHeader>
        <fieldset className="b-looks">
          <legend className="sr-only">Look</legend>
          {PHONE_LOOKS.map((choice) => (
            <label
              key={choice}
              onPointerDown={(e) => (from.current = { x: e.clientX, y: e.clientY })}
              onKeyDown={(e) => (from.current = centreOf(e.currentTarget))}
            >
              <input type="radio" name="look-of-the-app" className="sr-only" checked={look === choice} onChange={() => choose(choice)} />
              <Picture look={choice} />
              {PHONE_LOOK_LABELS[choice]}
            </label>
          ))}
        </fieldset>
        <WeatherChoice />
      </SheetContent>
    </Sheet>
  );
}

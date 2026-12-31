/** WHAT: the "Theme" sheet: light, dark or as the phone, and the look of the app. Opened from the face on Home and from Me. What is chosen spreads from the finger. */
import { PHONE_LOOKS, PHONE_LOOK_LABELS, type PhoneLook } from "@timesheet/shared";
import { Monitor, Moon, Sun, type LucideIcon } from "lucide-react";
import { useRef, type KeyboardEvent, type PointerEvent, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { calm } from "../../../lib/phone-motion";
import { runInBackground } from "../../../lib/run-in-background";
import { centreOf, currentMode, subscribeTheme, type ThemeMode } from "../../../lib/theme";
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

const MODES: { value: ThemeMode; label: string; icon: LucideIcon }[] = [
  { value: "system", label: "Same as phone", icon: Monitor },
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon }
];

/** `fixed`: the workspace has chosen the look for everybody. Light and dark stay the person's own. */
export default function LookSheet({ look, fixed = false, open, onOpenChange }: Readonly<{ look: PhoneLook; fixed?: boolean; open: boolean; onOpenChange: (open: boolean) => void }>) {
  const { chooseLook, chooseMode } = useSaveAppearance();
  /** Where the finger was, or the middle of the choice a key stands on. */
  const from = useRef<Point | undefined>(undefined);
  const mode = useSyncExternalStore(subscribeTheme, currentMode, () => "system" as ThemeMode);
  const aim = {
    onPointerDown: (e: PointerEvent<HTMLElement>) => { from.current = { x: e.clientX, y: e.clientY }; },
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => { from.current = centreOf(e.currentTarget); }
  };
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" className="mx-auto max-w-lg overflow-y-auto">
        <SheetHeader className="text-left">
          <SheetTitle>Theme</SheetTitle>
          <SheetDescription>Kept with your account. Change it as often as you like.</SheetDescription>
        </SheetHeader>
        <fieldset className="b-modes">
          <legend>Light or dark</legend>
          {MODES.map(({ value, label, icon: Icon }) => (
            <label key={value} {...aim}>
              <input type="radio" name="theme-of-the-app" className="sr-only" checked={mode === value} onChange={() => spreadFrom(from.current, () => chooseMode(value))} />
              <Icon aria-hidden="true" />
              {label}
            </label>
          ))}
        </fieldset>
        {fixed ? <p className="mt-4 text-sm text-muted-foreground">Your workspace has chosen the look for everybody.</p> : (
        <fieldset className="b-looks">
          <legend>Look</legend>
          {PHONE_LOOKS.map((choice) => (
            <label key={choice} {...aim}>
              <input type="radio" name="look-of-the-app" className="sr-only" checked={look === choice} onChange={() => spreadFrom(from.current, () => chooseLook(choice))} />
              <Picture look={choice} />
              {PHONE_LOOK_LABELS[choice]}
            </label>
          ))}
        </fieldset>
        )}
        <WeatherChoice />
      </SheetContent>
    </Sheet>
  );
}

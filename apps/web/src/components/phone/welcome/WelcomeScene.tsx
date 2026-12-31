/**
 * WHAT: what the welcome shows: hills, the globe inside the day ring, the greeting and, the very first time, the two looks. Fetched only
 * when PhoneWelcome finds that it is due.
 */
import * as Dialog from "@radix-ui/react-dialog";
import { phoneLookOf, type AuthUser } from "@timesheet/shared";
import { useEffect, useRef, type CSSProperties, type MouseEvent, type PointerEvent } from "react";
import { calm } from "../../../lib/phone-motion";
import { useSaveAppearance } from "../../../lib/use-appearance-save";
import { useAuthStore } from "../../../store/auth";
import { LookPicker } from "../../settings/LookPicker";
import { PhoneGlobe } from "../globe/PhoneGlobe";
import { greetingFor } from "./welcome";
import "./welcome.css";

/** The two looks, saved the way Profile saves them. */
function Looks() {
  const user = useAuthStore((s) => s.user);
  const look = phoneLookOf(user?.phoneDesign, user?.appearance?.look);
  const { chooseLook } = useSaveAppearance();
  if (!look) return null;
  return (
    <div className="pw-looks" data-keep="">
      <LookPicker label="Choose your look" value={look} onChange={chooseLook} />
      <p>You can change it any time in your profile.</p>
    </div>
  );
}

/** Each hill: how high it starts, how its line bends, and how far it moves with the finger. */
const HILLS = [
  { colour: "var(--h1)", d: "M-40 372c90-64 150 20 230-6s130-46 202-14v420H-40z", far: 8 },
  { colour: "var(--h2)", d: "M-40 434c104-52 150 28 230-10s130-40 202-17v420H-40z", far: 16 },
  { colour: "var(--h3)", d: "M-40 496c118-40 150 36 230-14s130-34 202-20v420H-40z", far: 24 },
  { colour: "var(--h4)", d: "M-40 558c132-28 150 44 230-18s130-28 202-23v420H-40z", far: 32 }
];

/** The sky, then each hill on a layer of its own: they rise and follow the finger without being painted again. */
function Landscape() {
  return (
    <div aria-hidden="true">
      <div className="pw-sky" />
      {HILLS.map((h) => (
        <svg key={h.d} className="pw-hill" viewBox="0 0 352 710" preserveAspectRatio="none" style={{ "--far": h.far } as CSSProperties}>
          <path d={h.d} style={{ fill: h.colour }} />
        </svg>
      ))}
    </div>
  );
}

const LAYERS = [0, 5, 10];

function Ring({ half }: Readonly<{ half: "far" | "near" }>) {
  return (
    <div className="pw-ring" data-half={half} aria-hidden="true">
      <span>
        {LAYERS.map((z) => <i key={z} style={{ transform: `translateZ(${z}px)` }} />)}
      </span>
    </div>
  );
}

function lean(event: PointerEvent<HTMLElement>) {
  if (calm()) return;
  const box = event.currentTarget.getBoundingClientRect();
  event.currentTarget.style.setProperty("--k", String((event.clientX - box.left) / box.width - 0.5));
}

function Scene({ user, now, offerLooks, enter, onClose }: Readonly<Omit<WelcomeProps, "onShown">>) {
  const pressed = useRef({ x: 0, y: 0 });
  // The globe reads its colours once: a look chosen here draws it anew.
  const look = phoneLookOf(user.phoneDesign, useAuthStore((s) => s.user)?.appearance?.look);
  // A tap closes; a drag over the globe or the hills does not.
  const tap = (event: MouseEvent) => {
    const moved = Math.hypot(event.clientX - pressed.current.x, event.clientY - pressed.current.y);
    if ((event.target as Element).closest("[data-keep]") || (event.detail > 0 && moved > 8)) return;
    onClose();
  };
  const day = `${Math.round(((now.getHours() * 60 + now.getMinutes()) / 1440) * 97)}%`;
  return (
    <div
      className="pw-page"
      style={{ "--day": day } as CSSProperties}
      onPointerDown={(e) => {
        pressed.current = { x: e.clientX, y: e.clientY };
      }}
      onClick={tap}
    >
      <Landscape />
      <div className="pw-stage">
        <Ring half="far" />
        <PhoneGlobe key={look} size={160} after={enter === "open" ? 1800 : 400} className="pw-globe" />
        <Ring half="near" />
      </div>
      <div className="pw-words">
        <Dialog.Title>{`${greetingFor(now.getHours())}, ${user.name.split(" ")[0]}`}</Dialog.Title>
        <Dialog.Description>{now.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}</Dialog.Description>
        {offerLooks && <Looks />}
        <button type="button" className="pw-go" data-first="">{now.getHours() < 12 ? "Start my day" : "Continue"}</button>
      </div>
    </div>
  );
}

export interface WelcomeProps {
  user: AuthUser;
  now: Date;
  offerLooks: boolean;
  /** `open`: everything rises into place. `fade`: the page was busy, so the finished picture fades in. */
  enter: "open" | "fade";
  onShown: () => void;
  onClose: () => void;
}

export default function WelcomeScene({ user, now, offerLooks, enter, onShown, onClose }: Readonly<WelcomeProps>) {
  // What had the focus before, to give it back.
  const from = useRef(document.activeElement as HTMLElement | null);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when it is on the screen
  useEffect(() => onShown(), []);
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Content
          className="pw"
          data-enter={enter}
          onPointerMove={lean}
          onOpenAutoFocus={(e) => {
            // To the button that leads on, not to the globe.
            e.preventDefault();
            (e.currentTarget as HTMLElement).querySelector<HTMLElement>("[data-first]")?.focus();
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            from.current?.focus?.();
          }}
        >
          <Scene user={user} now={now} offerLooks={offerLooks} enter={enter} onClose={onClose} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

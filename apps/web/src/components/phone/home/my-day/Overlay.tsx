/**
 * What fills the screen first: the envelope with the card, the fireworks, or a holiday's scene. Skip, Escape and the phone's Back
 * close them, and they end by themselves. The place in the history they stand on is what Back takes away.
 */
import type { MyDayOccasion } from "@timesheet/shared";
import * as Dialog from "@radix-ui/react-dialog";
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import { cardWords, detailOf, myDayHeading, paletteOf, skyWord } from "../../../../lib/my-day";
import { usePunchInGate } from "../../../../lib/punch-in-gate";
import { runInBackground } from "../../../../lib/run-in-background";
import { CeleBurst } from "../../self/CeleBurst";
import { Bloom, Skyline } from "./art";
import Fireworks from "./Fireworks";
import { Faces, useMyWishes } from "./wishes";

/** Any dialog that is not ours, nor part of what ours draws. */
export const otherLayer = () => [...document.querySelectorAll("[role=dialog], [role=alertdialog]")].some((el) => !el.closest(".md-over"));
/** Home has to be uncovered this long: the daily welcome of the app comes a moment after its other gates. */
const QUIET_TICKS = 4;
const TICK_MS = 400;
const ENVELOPE_WAITS_MS = 3500;
const CARD_STAYS_MS = 5000;
const SKY_MS = 6000;

/** Whether the overlay is on, and how to put it up and take it down. */
export function useOverlay(key: string) {
  const location = useLocation();
  const navigate = useNavigate();
  const state = location.state as { myDay?: string } | null;
  const open = state?.myDay === key;
  const show = useCallback(() => runInBackground(Promise.resolve(navigate(location, { state: { ...state, myDay: key } }))), [navigate, location, state, key]);
  const close = useCallback(() => runInBackground(Promise.resolve(navigate(-1))), [navigate]);
  return { open, show, close };
}

/**
 * Puts the overlay up when its turn has come: the punch-in question, the app's daily welcome and any other dialog come
 * first, and a link that asked for something on Home is left alone.
 */
export function useFirstOpening(wanted: boolean, show: () => void): void {
  const held = usePunchInGate((s) => s.holdsOthers);
  const { search, hash } = useLocation();
  const latest = useRef(show);
  latest.current = show;
  const plain = !search && !hash;
  useEffect(() => {
    if (!wanted || held || !plain) return;
    let quiet = 0;
    const timer = window.setInterval(() => {
      quiet = document.hidden || otherLayer() ? 0 : quiet + 1;
      if (quiet < QUIET_TICKS) return;
      window.clearInterval(timer);
      latest.current();
    }, TICK_MS);
    return () => window.clearInterval(timer);
  }, [wanted, held, plain]);
}

/** A drawing that moved while something covered it moves again once it can be seen. */
export function useAfterCover(active: boolean, again: () => void): void {
  const latest = useRef(again);
  latest.current = again;
  useEffect(() => {
    if (!active) return;
    let covered = otherLayer();
    const watch = new MutationObserver(() => {
      const now = otherLayer();
      if (covered && !now) {
        watch.disconnect();
        latest.current();
      }
      covered = covered || now;
    });
    watch.observe(document.body, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, [active]);
}

/** Anything else that opens over Home comes first. */
function useStepAside(close: () => void) {
  useEffect(() => {
    const watch = new MutationObserver(() => {
      if (otherLayer()) {
        watch.disconnect();
        close();
      }
    });
    watch.observe(document.body, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, [close]);
}

interface Props {
  occasion: MyDayOccasion;
  date: string;
  userId: string;
  name: string;
  close: () => void;
}

export function useEndsAfter(ms: number | null, close: () => void) {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (ms === null) return;
    const timer = window.setTimeout(() => latest.current(), ms);
    return () => window.clearTimeout(timer);
  }, [ms]);
}

function Envelope({ occasion, date, userId, name, close }: Readonly<Props>) {
  const [opened, setOpened] = useState(false);
  const wishes = useMyWishes(occasion, userId, date);
  useEffect(() => {
    const timer = window.setTimeout(() => setOpened(true), ENVELOPE_WAITS_MS);
    return () => window.clearTimeout(timer);
  }, []);
  useEndsAfter(opened ? CARD_STAYS_MS : null, close);
  return (
    <div className="md-envelope-room" data-detail={detailOf(occasion.variation)}>
      <button type="button" className="md-envelope focus-ring" data-opened={opened || undefined} aria-label={opened ? "Your card" : "Open your card"} onClick={() => (opened ? close() : setOpened(true))}>
        <svg viewBox="0 0 250 166" aria-hidden="true">
          <rect width="250" height="166" rx="12" fill="#ffd9c9" />
        </svg>
        <span className="md-gcard">
          <Bloom kind={occasion.kind} variation={occasion.variation} years={occasion.years} />
          <b>{myDayHeading(occasion, name)}!</b>
          <span className="md-gcard-note">{cardWords(occasion.note, name)}</span>
          <Faces wishes={wishes} />
        </span>
        <svg className="md-envelope-front" viewBox="0 0 250 166" aria-hidden="true">
          <path d="M0 12v142a12 12 0 0 0 12 12h226a12 12 0 0 0 12-12V12L125 104z" fill="#fff3ea" />
          <path className="md-flap" d="M8 0h234a8 8 0 0 1 6 12L125 106 2 12A8 8 0 0 1 8 0z" fill="#ffe3d3" stroke="#f3c4ae" />
        </svg>
      </button>
      <p className="md-hint">{opened ? "Tap the card to go to Home" : "Tap to open"}</p>
      {opened && (
        <span className="md-over-burst">
          <CeleBurst kind={occasion.kind} originY={260} />
        </span>
      )}
    </div>
  );
}

function NightSky({ occasion, name, close }: Readonly<Props>) {
  const { word, fallback } = skyWord(occasion, name);
  const { party } = paletteOf(occasion.variation);
  const colours = useRef(occasion.kind === "BIRTHDAY" ? [...party, "#fff3b8"] : ["#ffd84d", "#f6c945", "#fff3b8", "#e0a100", "#9fd8ff"]).current;
  useEndsAfter(SKY_MS, close);
  return (
    <div className="md-night" onClick={close} role="presentation">
      <Skyline />
      <Fireworks word={word} fallback={fallback} colours={colours} />
      <p className="md-told">
        <b>{myDayHeading(occasion, name)}!</b>
        <span>{occasion.line}</span>
      </p>
    </div>
  );
}

/** The frame of anything that covers Home: Skip, Escape and focus. */
export function Cover({ title, colour, close, children }: Readonly<{ title: string; colour: string; close: () => void; children: ReactNode }>) {
  useStepAside(close);
  return (
    <Dialog.Root open onOpenChange={(open) => !open && close()}>
      <Dialog.Portal>
        <Dialog.Content className="md-over" aria-describedby={undefined} style={{ "--md-cover": colour } as CSSProperties}>
          <Dialog.Title className="sr-only">{title}</Dialog.Title>
          <button type="button" className="md-skip focus-ring" onClick={close}>
            Skip
          </button>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function MyDayOverlay(props: Readonly<Props>) {
  const { occasion, name, close } = props;
  return (
    <Cover title={myDayHeading(occasion, name)} colour={paletteOf(occasion.variation).cover} close={close}>
      {occasion.design === "card" ? <Envelope {...props} /> : <NightSky {...props} />}
    </Cover>
  );
}

/**
 * WHAT: the room for the chat on screen: below the top bar, and above the phone's bottom bar or its keyboard. When the keyboard
 * leaves too little under the top bar, the chat takes all that is left of the screen, so that the message box stays above the keyboard.
 */
import { useEffect, useState, type CSSProperties, type RefObject } from "react";

/** The page height that is kept even when the window is lower: then the page scrolls. */
const LEAST = 320;
/** With the keyboard up, less than this under the top bar is too little for a message and the message box. */
const TIGHT = 360;
/** Lower than this, the chat's own header makes way too. */
const SHORT = 260;

export interface Screen {
  innerHeight: number;
  viewport: { height: number; offsetTop: number; scale: number } | null;
  /** Where the box starts on the page, and the height of the phone's bottom bar. */
  top: number;
  nav: number;
  /** The message box has the focus on a touch screen: some browsers make the window lower and say nothing of a keyboard. */
  typing: boolean;
}
/** `top`: the box lies over the page, from there. */
export interface Room {
  height: number;
  top: number | null;
}

export function roomFor({ innerHeight, viewport, top, nav, typing }: Screen): Room {
  // Zooming in makes the visual viewport smaller as well; that is not a keyboard.
  const visible = viewport ? viewport.height * viewport.scale : innerHeight;
  const offset = viewport && viewport.scale === 1 ? viewport.offsetTop : 0;
  const keyboard = innerHeight - visible > 120;
  const left = keyboard ? visible + offset - top : innerHeight - top - nav;
  if ((keyboard && left < TIGHT) || (typing && left < LEAST)) return { height: Math.floor(visible), top: Math.floor(offset) };
  return { height: Math.max(keyboard ? 0 : LEAST, Math.floor(left)), top: null };
}

/** `over`: the box lies over the page anyway, so nothing under the top bar is free. */
function measure(box: HTMLElement, over: boolean): Room {
  const v = window.visualViewport;
  const typing = Boolean(window.matchMedia?.("(pointer: coarse)").matches && box.contains(document.activeElement) && document.activeElement?.matches(".tiptap, input, textarea"));
  // Its place on the page is that of its parent: the box itself may be lying over the page just now.
  const parent = box.parentElement ?? box;
  return roomFor({
    innerHeight: window.innerHeight,
    viewport: v ? { height: v.height, offsetTop: v.offsetTop, scale: v.scale } : null,
    top: over ? Number.MAX_SAFE_INTEGER : parent.getBoundingClientRect().top + Number.parseFloat(getComputedStyle(parent).paddingTop || "0") + window.scrollY,
    nav: document.querySelector<HTMLElement>("[data-mobile-nav]")?.offsetHeight ?? 0,
    typing
  });
}

/** A banner that comes or goes above the box moves it, and the window says nothing of that. */
function watchAround(box: HTMLElement | null, update: () => void): () => void {
  const main = box?.closest("main");
  if (!main || typeof ResizeObserver === "undefined") return () => {};
  const observer = new ResizeObserver(update);
  [main, ...main.children].forEach((el) => observer.observe(el));
  return () => observer.disconnect();
}

/** `again`: changes when what stands above the box does, without the window changing. */
function useRoom(ref: RefObject<HTMLElement | null>, over = false, again = false): Room | null {
  const [room, setRoom] = useState<Room | null>(null);
  useEffect(() => {
    const update = () => {
      if (!ref.current) return;
      const next = measure(ref.current, over);
      setRoom((now) => (now?.height === next.height && now.top === next.top ? now : next));
    };
    update();
    // The page settles, and a keyboard takes a moment.
    const later = [setTimeout(update, 100), setTimeout(update, 400)];
    const soon = () => setTimeout(update, 50);
    const viewport = window.visualViewport;
    window.addEventListener("resize", update);
    document.addEventListener("focusin", soon);
    document.addEventListener("focusout", soon);
    viewport?.addEventListener("resize", update);
    viewport?.addEventListener("scroll", update);
    const stopWatching = watchAround(ref.current, update);
    return () => {
      stopWatching();
      later.forEach(clearTimeout);
      window.removeEventListener("resize", update);
      document.removeEventListener("focusin", soon);
      document.removeEventListener("focusout", soon);
      viewport?.removeEventListener("resize", update);
      viewport?.removeEventListener("scroll", update);
    };
  }, [ref, over, again]);
  return room;
}

type Box = { style: CSSProperties | undefined; "data-short": true | undefined };
const boxOf = (room: Room, zIndex: number): Box => ({
  style: { height: room.height, ...(room.top !== null ? { position: "fixed", top: room.top, bottom: "auto", left: 0, right: 0, zIndex } : {}), ["--chat-h" as string]: `${room.height}px` },
  "data-short": room.height < SHORT || undefined
});

/** For the chat page: spread it on the box. */
export function useFillHeight(ref: RefObject<HTMLElement | null>, again = false): Box {
  const room = useRoom(ref, false, again);
  return room ? boxOf(room, 40) : { style: undefined, "data-short": undefined };
}

/** For the small window, which fills a phone's screen: its height matters only while the keyboard is up. */
export function useAboveKeyboard(ref: RefObject<HTMLElement | null>, phone: boolean): Box {
  const room = useRoom(ref, true);
  return phone && room && room.top !== null ? boxOf(room, 50) : { style: undefined, "data-short": undefined };
}

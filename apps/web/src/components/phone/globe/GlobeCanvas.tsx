/**
 * The landing page's dotted earth without its demo sites: the land, the daylight of right now and the hour line, drawn by the same code
 * (marketing/landing/globe-earth.ts). It turns slowly for a few seconds and rests, pauses off screen, and turns by dragging or with the
 * arrow keys. Colours come from the theme where it stands.
 */
import { useEffect, useRef } from "react";
import { calm } from "../../../lib/phone-motion";
import { createRenderLoop, type RenderLoopHandle } from "../../../lib/render-loop";
import { drawEarth, earthColours, markDaylight, newDaylight, projectPoint, vec, type EarthView } from "../../marketing/landing/globe-earth";
import type { GlobePlace, PhoneGlobeProps } from "./PhoneGlobe";

/** Nothing plays by itself for longer. */
export const TURNS_FOR_MS = 5000;
/** The dots have one size, so a small globe is drawn at this width and shown smaller. */
const DRAWN = 120;
const RADIANS_PER_MS = 0.00013;
const KEYS: Readonly<Record<string, readonly [number, number]>> = { ArrowLeft: [-0.2, 0], ArrowRight: [0.2, 0], ArrowUp: [0, -0.12], ArrowDown: [0, 0.12] };

const tilt = (pitch: number) => Math.max(-0.6, Math.min(0.9, pitch));

function mark(ctx: CanvasRenderingContext2D, view: EarthView, places: readonly GlobePlace[], fill: string, edge: string) {
  for (const place of places) {
    const [x, y, depth] = projectPoint(vec(place.lat, place.lon), view);
    if (depth <= 0) continue;
    ctx.beginPath();
    ctx.arc(x, y, 4.5, 0, 7);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = edge;
    ctx.lineWidth = 2;
    ctx.stroke();
  }
}

interface Scene {
  size: number;
  still: boolean;
  decorative: boolean;
  places: readonly GlobePlace[];
  after: number;
}

function start(canvas: HTMLCanvasElement, { size, still, decorative, places, after }: Scene): () => void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return () => {};
  const colour = earthColours(canvas);
  const lit = newDaylight();
  const width = Math.max(size, DRAWN);
  const scale = (Math.min(window.devicePixelRatio || 1, 2) * size) / width;
  canvas.width = canvas.height = Math.round(width * scale);
  // This device's own time zone faces the person at the start.
  let yaw = ((new Date().getTimezoneOffset() / 60) * 15 * Math.PI) / 180;
  let pitch = 0.32;
  let held: { x: number; y: number } | null = null;
  let touched = false;
  let litAt = 0;
  let born = 0;
  let last = 0;
  let waits = 0;

  const draw = () => {
    const now = performance.now();
    if (!litAt || now - litAt > 60_000) {
      litAt = now || 1;
      markDaylight(lit);
    }
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    const view = { width, radius: width * 0.48, yaw, pitch };
    drawEarth(ctx, view, colour, lit);
    mark(ctx, view, places, colour.primary, colour.sphereDark);
  };

  draw();
  if (still) return () => {};

  let loop: RenderLoopHandle | null = null;
  const play = () => {
    born = last = performance.now();
    loop = createRenderLoop({
      host: canvas,
      fps: 24,
      render: () => {
        const now = performance.now();
        const turning = !touched && now - born < TURNS_FOR_MS;
        if (turning) yaw += RADIANS_PER_MS * Math.min(now - last, 80);
        last = now;
        draw();
        return turning;
      }
    });
  };
  if (!calm()) {
    if (after) waits = window.setTimeout(play, after);
    else play();
  }
  const stop = () => {
    window.clearTimeout(waits);
    loop?.stop();
  };
  const turn = (dx: number, dy: number) => {
    touched = true;
    yaw += dx;
    pitch = tilt(pitch + dy);
    if (loop) loop.wake();
    else draw();
  };
  const down = (e: PointerEvent) => {
    held = { x: e.clientX, y: e.clientY };
    canvas.setPointerCapture?.(e.pointerId);
  };
  const move = (e: PointerEvent) => {
    if (!held) return;
    turn((e.clientX - held.x) * 0.008, (e.clientY - held.y) * 0.004);
    held = { x: e.clientX, y: e.clientY };
  };
  const up = () => {
    held = null;
  };
  const key = (e: KeyboardEvent) => {
    const by = KEYS[e.key];
    if (!by) return;
    e.preventDefault();
    turn(by[0], by[1]);
  };
  if (decorative) return stop;
  canvas.addEventListener("pointerdown", down);
  canvas.addEventListener("pointermove", move);
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointercancel", up);
  canvas.addEventListener("keydown", key);
  return () => {
    stop();
    canvas.removeEventListener("pointerdown", down);
    canvas.removeEventListener("pointermove", move);
    canvas.removeEventListener("pointerup", up);
    canvas.removeEventListener("pointercancel", up);
    canvas.removeEventListener("keydown", key);
  };
}

const NOWHERE: GlobePlace[] = [];

function labelOf(places: readonly GlobePlace[]): string {
  const marked = places.length ? ` Marked: ${places.map((p) => p.name).join(", ")}.` : "";
  return `Globe showing where it is daylight now.${marked} Drag it or use the arrow keys to turn it.`;
}

export default function GlobeCanvas({ size = 200, still = false, decorative = false, places = NOWHERE, after = 0 }: Readonly<PhoneGlobeProps>) {
  const ref = useRef<HTMLCanvasElement>(null);
  // A page may make its list anew on every render; only its content matters.
  const listed = JSON.stringify(places);
  useEffect(() => (ref.current ? start(ref.current, { size, still, decorative, after, places: JSON.parse(listed) as GlobePlace[] }) : undefined), [size, still, decorative, listed, after]);
  const quiet = still || decorative;
  return (
    <canvas
      ref={ref}
      className="focus-ring block rounded-full"
      style={{ width: size, height: size, touchAction: "pan-y" }}
      role={quiet ? undefined : "img"}
      aria-label={quiet ? undefined : labelOf(places)}
      aria-hidden={quiet || undefined}
      tabIndex={quiet ? undefined : 0}
    />
  );
}

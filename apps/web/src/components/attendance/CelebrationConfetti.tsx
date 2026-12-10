/**
 * V28 Celebrations page: one burst of confetti over today's hero, once, then nothing.
 *
 * Follows the render-loop policy (lib/render-loop.ts): 30fps budget, paused off screen and in a
 * background tab, and a REST STATE — render() returns false the moment the last piece has fallen,
 * and the loop is stopped, so an idle page draws nothing. Not rendered at all under
 * prefers-reduced-motion (the caller checks). Colours are the theme tokens, read once.
 *
 * The physics is a pure function of elapsed time (confettiFrame), so a test can check that the
 * burst ends and stays ended without a canvas.
 */
import { useEffect, useRef } from "react";
import { createRenderLoop } from "../../lib/render-loop";

export interface ConfettiPiece {
  x: number;
  y: number;
  vx: number;
  vy: number;
  spin: number;
  size: number;
  color: string;
}

export const CONFETTI_MS = 2600;
const GRAVITY = 0.0009; // px per ms²

/** Pure: a burst from the top centre, spread across the width. */
export function makeConfetti(width: number, colors: string[], count = 80, random: () => number = Math.random): ConfettiPiece[] {
  return Array.from({ length: count }, () => ({
    x: width / 2 + (random() - 0.5) * width * 0.3,
    y: -10,
    vx: (random() - 0.5) * 0.6,
    vy: 0.1 + random() * 0.35,
    spin: random() * Math.PI * 2,
    size: 5 + random() * 5,
    color: colors[Math.floor(random() * colors.length)] ?? "#888"
  }));
}

/** Pure: where each piece is `t` ms in, and whether anything is still visible. */
export function confettiFrame(pieces: ConfettiPiece[], t: number, height: number): { positions: Array<{ x: number; y: number; angle: number }>; done: boolean } {
  const positions = pieces.map((p) => ({ x: p.x + p.vx * t, y: p.y + p.vy * t + 0.5 * GRAVITY * t * t, angle: p.spin + t * 0.006 }));
  const done = t >= CONFETTI_MS || positions.every((p) => p.y > height + 20);
  return { positions, done };
}

function themeColors(): string[] {
  const css = getComputedStyle(document.documentElement);
  return ["--primary", "--accent", "--info", "--success", "--warning"]
    .map((name) => css.getPropertyValue(name).trim())
    .filter(Boolean)
    .map((hsl) => `hsl(${hsl})`);
}

export function CelebrationConfetti() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const { width, height } = canvas.getBoundingClientRect();
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.scale(dpr, dpr);
    const pieces = makeConfetti(width, themeColors());
    const started = performance.now();
    let finished = false;
    const loop = createRenderLoop({
      host: canvas,
      fps: 30,
      render: () => {
        if (finished) return false;
        const { positions, done } = confettiFrame(pieces, performance.now() - started, height);
        ctx.clearRect(0, 0, width, height);
        if (done) {
          finished = true;
          return false; // rest state: nothing more is ever drawn
        }
        positions.forEach((p, i) => {
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.angle);
          ctx.fillStyle = pieces[i].color;
          ctx.fillRect(-pieces[i].size / 2, -pieces[i].size / 4, pieces[i].size, pieces[i].size / 2);
          ctx.restore();
        });
        return true;
      }
    });
    const stopAt = window.setTimeout(() => loop.stop(), CONFETTI_MS + 500);
    return () => {
      window.clearTimeout(stopAt);
      loop.stop();
    };
  }, []);

  return <canvas ref={ref} aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full" />;
}

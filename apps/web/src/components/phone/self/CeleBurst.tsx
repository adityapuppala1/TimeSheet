/**
 * One fall of confetti over a celebration card, then nothing: paper and streamers for a birthday, gold
 * stars out of the medal for an anniversary. Follows lib/render-loop.ts like attendance/CelebrationConfetti.
 * Replayed by mounting it again (a new key). The caller leaves it out under reduced motion.
 */
import { useEffect, useRef } from "react";
import { BURST_MS, burstFrame, makeBurst, type BurstKind, type BurstPiece } from "../../../lib/celebration-phone";
import { createRenderLoop } from "../../../lib/render-loop";

function starPath(ctx: CanvasRenderingContext2D, outer: number, inner: number, points: number) {
  ctx.beginPath();
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 ? inner : outer;
    const a = (i * Math.PI) / points - Math.PI / 2;
    ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  ctx.closePath();
  ctx.fill();
}

const DRAW: Record<BurstPiece["shape"], (ctx: CanvasRenderingContext2D, size: number) => void> = {
  paper: (ctx, s) => ctx.fillRect(-s / 2, -s / 4, s, s / 2),
  dot: (ctx, s) => {
    ctx.beginPath();
    ctx.arc(0, 0, s / 3.4, 0, Math.PI * 2);
    ctx.fill();
  },
  streamer: (ctx, s) => {
    ctx.beginPath();
    ctx.moveTo(-s, 0);
    ctx.bezierCurveTo(-s / 2, -s, s / 2, s, s, 0);
    ctx.lineWidth = 2.5;
    ctx.stroke();
  },
  star: (ctx, s) => starPath(ctx, s * 0.75, s * 0.32, 5),
  spark: (ctx, s) => starPath(ctx, s * 0.85, s * 0.18, 4)
};

export function CeleBurst({ kind, originY }: Readonly<{ kind: BurstKind; originY: number }>) {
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
    const pieces = makeBurst(kind, width, originY);
    const started = performance.now();
    const loop = createRenderLoop({
      host: canvas,
      fps: 30,
      render: () => {
        const { positions, alpha, done } = burstFrame(kind, pieces, performance.now() - started, height);
        ctx.clearRect(0, 0, width, height);
        if (done) return false; // rest state
        ctx.globalAlpha = alpha;
        positions.forEach((p, i) => {
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.angle);
          ctx.fillStyle = ctx.strokeStyle = pieces[i].color;
          DRAW[pieces[i].shape](ctx, pieces[i].size);
          ctx.restore();
        });
        return true;
      }
    });
    // The loop waits while off screen, so the end also wipes whatever it drew last.
    const end = () => {
      loop.stop();
      ctx.clearRect(0, 0, width, height);
    };
    const stopAt = window.setTimeout(end, BURST_MS + 500);
    return () => {
      window.clearTimeout(stopAt);
      end();
    };
  }, [kind, originY]);

  return <canvas ref={ref} aria-hidden="true" className="cele-burst" />;
}

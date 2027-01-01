/** Three rockets go up and their sparks gather into a word. Drawn on lib/render-loop.ts, which rests when the show is over. */
import { useEffect, useRef } from "react";
import { createRenderLoop } from "../../../../lib/render-loop";

const SHOW_MS = 5200;
const SMALLEST = 34;

interface Spark {
  from: number;
  /** Where it flies to first, and where it belongs in the word. */
  burst: readonly [number, number];
  to: readonly [number, number];
  colour: string;
  size: number;
}

/** The points of `word` drawn as large as fits, or none when it cannot be drawn readably. */
function pointsOf(word: string, width: number, height: number): Array<[number, number]> {
  const sheet = document.createElement("canvas");
  sheet.width = width;
  sheet.height = height;
  const ctx = sheet.getContext("2d", { willReadFrequently: true });
  if (!ctx) return [];
  const family = getComputedStyle(document.documentElement).getPropertyValue("--look-heading").trim();
  const faces = family ? `${family}, sans-serif` : "sans-serif";
  const font = (px: number) => `800 ${px}px ${faces}`;
  let size = 130;
  ctx.font = font(size);
  while (size > SMALLEST && ctx.measureText(word).width > width - 40) {
    size -= 4;
    ctx.font = font(size);
  }
  if (ctx.measureText(word).width > width - 24) return [];
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(word, width / 2, height / 2);
  const { data } = ctx.getImageData(0, 0, width, height);
  const step = Math.max(3, Math.round(size / 26));
  const points: Array<[number, number]> = [];
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) if (data[(y * width + x) * 4 + 3] > 128) points.push([x, y]);
  }
  return points;
}

/** A scatter that looks random and needs no generator. */
const scatter = (n: number) => Math.abs(Math.sin(n * 12.9898) * 43758.5453) % 1;

const ease = (k: number) => 1 - (1 - Math.min(1, Math.max(0, k))) ** 3;
const blend = (a: number, b: number, k: number) => a + (b - a) * k;

export default function Fireworks({ word, fallback, colours }: Readonly<{ word: string; fallback: string; colours: readonly string[] }>) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const { width, height } = canvas.getBoundingClientRect();
    const w = Math.round(width);
    const h = Math.round(height);
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.scale(dpr, dpr);
    const tall = 200;
    const found = pointsOf(word, w, tall);
    const points = found.length > 20 ? found : pointsOf(fallback, w, tall);
    const top = h * 0.36 - tall / 2;
    const rockets = [[w * 0.24, h * 0.3], [w * 0.76, h * 0.26], [w * 0.5, h * 0.2]] as const;
    const sparks: Spark[] = points.map(([x, y], i) => {
      const from = i % 3;
      const angle = scatter(i + 1) * Math.PI * 2;
      const reach = 30 + scatter(i + 2) * 90;
      return { from, burst: [rockets[from][0] + Math.cos(angle) * reach, rockets[from][1] + Math.sin(angle) * reach], to: [x, y + top], colour: colours[i % colours.length], size: 1.6 + scatter(i + 3) * 1.1 };
    });
    const dot = (x: number, y: number, r: number, colour: string) => {
      ctx.fillStyle = colour;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    };
    const started = performance.now();
    const draw = (t: number) => {
      ctx.clearRect(0, 0, w, h);
      rockets.forEach(([x, y], i) => {
        const k = (t - i * 250) / 650;
        if (k > 0 && k < 1) dot(x, blend(h, y, ease(k)), 3, "#fff3b8");
      });
      sparks.forEach((s, i) => {
        const since = t - s.from * 250 - 650;
        if (since < 0) return;
        const out = ease(since / 500);
        const home = ease((since - 450) / 900);
        const x = blend(blend(rockets[s.from][0], s.burst[0], out), s.to[0], home);
        const y = blend(blend(rockets[s.from][1], s.burst[1], out), s.to[1], home);
        dot(x, y, s.size + (home === 1 ? Math.sin(t / 90 + i) * 0.5 : 0), s.colour);
      });
    };
    const loop = createRenderLoop({
      host: canvas,
      render: () => {
        const t = performance.now() - started;
        draw(Math.min(t, SHOW_MS));
        return t < SHOW_MS;
      }
    });
    return loop.stop;
  }, [word, fallback, colours]);
  return <canvas ref={ref} aria-hidden="true" className="md-fireworks" />;
}

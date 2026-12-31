/**
 * The bare earth: the sphere, the hour lines and the land, without any site. The hero globe (globe-engine.ts) adds its demo sites on top;
 * the phone app's globe (components/phone/globe) draws exactly this. Nothing here is data about anybody.
 */
const D = Math.PI / 180;

/**
 * A rough land mask in 10-degree latitude bands, as [west, east] longitude ranges. It is a
 * placeholder for a real map dataset: good enough to read as continents at this dot density.
 */
const LAND: Record<string, Array<[number, number]>> = {
  "80": [[-95, -65], [-55, -20], [55, 105]],
  "70": [[-165, -145], [-130, -65], [-55, -22], [10, 180]],
  "60": [[-165, -140], [-135, -96], [-78, -62], [-50, -42], [5, 165]],
  "50": [[-130, -55], [-10, 145], [155, 162]],
  "40": [[-125, -72], [-10, 142]],
  "30": [[-118, -78], [-10, 122]],
  "20": [[-108, -95], [-17, 40], [42, 58], [70, 88], [92, 122]],
  "10": [[-92, -83], [-75, -60], [-15, 48], [75, 80], [98, 108], [120, 126]],
  "0": [[-80, -50], [10, 42], [98, 118], [120, 140]],
  "-10": [[-78, -36], [13, 40], [125, 150]],
  "-20": [[-72, -40], [14, 36], [44, 50], [115, 148]],
  "-30": [[-72, -50], [16, 31], [115, 152]],
  "-40": [[-73, -62], [142, 148], [172, 178]],
  "-50": [[-75, -68]],
  "-70": [[0, 160]],
  "-80": [[-180, 180]]
};

export type Vec = [number, number, number];

export const vec = (lat: number, lon: number): Vec => [Math.cos(lat * D) * Math.sin(lon * D), Math.sin(lat * D), Math.cos(lat * D) * Math.cos(lon * D)];
const isLand = (lat: number, lon: number) => (LAND[String(Math.round(lat / 10) * 10)] ?? []).some(([w, e]) => lon >= w && lon <= e);

/** The land dots, built once at module scope - they never change. */
const LAND_POINTS: Vec[] = (() => {
  const points: Vec[] = [];
  for (let lat = -84; lat <= 84; lat += 3) {
    const step = 3 / Math.max(Math.cos(lat * D), 0.25);
    for (let lon = -180; lon < 180; lon += step) if (isLand(lat, lon)) points.push(vec(lat, lon));
  }
  return points;
})();

/** Where the globe stands in its canvas, in CSS pixels, and how it is turned. */
export interface EarthView {
  width: number;
  radius: number;
  yaw: number;
  pitch: number;
}

export type EarthColours = ReturnType<typeof earthColours>;

/** The theme tokens as the canvas sees them. */
export function earthColours(canvas: HTMLElement) {
  const style = getComputedStyle(canvas);
  const triple = (name: string) => style.getPropertyValue(name).trim();
  const tone = (name: string, alpha = 1) => `hsl(${triple(name)} / ${alpha})`;
  return {
    tone,
    primary: tone("--primary"),
    ink: tone("--foreground"),
    dim: tone("--muted-foreground"),
    sphereLight: tone("--card"),
    sphereDark: tone("--background"),
    rim: tone("--foreground", 0.14),
    grid: tone("--foreground", 0.055),
    nowLine: tone("--primary", 0.75),
    arc: tone("--foreground", 0.12),
    arcOn: tone("--primary", 0.6),
    pulse: tone("--primary", 0.95),
    label: triple("--foreground")
  };
}

/** Rotate by yaw then pitch, and map to canvas pixels. The third value is depth (>0 faces us). */
export function projectPoint(v: Vec, { width, radius, yaw, pitch }: EarthView): [number, number, number] {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cx = Math.cos(pitch);
  const sx = Math.sin(pitch);
  const x = v[0] * cy + v[2] * sy;
  const z = -v[0] * sy + v[2] * cy;
  const y = v[1] * cx - z * sx;
  const z2 = v[1] * sx + z * cx;
  return [width / 2 + x * radius, width / 2 - y * radius, z2];
}

/** Strokes the visible part of a parametric curve (t in 0..1). */
export function strokeCurve(ctx: CanvasRenderingContext2D, view: EarthView, at: (t: number) => Vec, steps: number, stroke: string, lineWidth: number) {
  ctx.beginPath();
  let pen = false;
  for (let i = 0; i <= steps; i++) {
    const p = projectPoint(at(i / steps), view);
    if (p[2] > 0) {
      if (pen) ctx.lineTo(p[0], p[1]);
      else ctx.moveTo(p[0], p[1]);
      pen = true;
    } else pen = false;
  }
  ctx.strokeStyle = stroke;
  ctx.lineWidth = lineWidth;
  ctx.stroke();
}

/** A mark per land dot: day or night from the sun's position right now. */
export const newDaylight = () => new Uint8Array(LAND_POINTS.length);

export function markDaylight(lit: Uint8Array) {
  const d = new Date();
  const dayOfYear = (Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(d.getUTCFullYear(), 0, 0)) / 864e5;
  const declination = -23.44 * Math.cos((2 * Math.PI * (dayOfYear + 10)) / 365);
  const sunLon = -(d.getUTCHours() + d.getUTCMinutes() / 60 - 12) * 15;
  const sun = vec(declination, sunLon);
  LAND_POINTS.forEach((v, k) => {
    lit[k] = v[0] * sun[0] + v[1] * sun[1] + v[2] * sun[2] > -0.05 ? 1 : 0;
  });
}

/** Clears the canvas and draws the sphere, the 24 hour lines (the bright one is the current UTC hour) and the land. */
export function drawEarth(ctx: CanvasRenderingContext2D, view: EarthView, colour: EarthColours, lit: Uint8Array) {
  const { width, radius } = view;
  ctx.clearRect(0, 0, width, width);

  const sphere = ctx.createRadialGradient(width / 2 - radius * 0.3, width / 2 - radius * 0.35, radius * 0.1, width / 2, width / 2, radius);
  sphere.addColorStop(0, colour.sphereLight);
  sphere.addColorStop(1, colour.sphereDark);
  ctx.beginPath();
  ctx.arc(width / 2, width / 2, radius, 0, 7);
  ctx.fillStyle = sphere;
  ctx.fill();
  ctx.strokeStyle = colour.rim;
  ctx.lineWidth = 1;
  ctx.stroke();

  const clock = new Date();
  const nowLon = -(clock.getUTCHours() + clock.getUTCMinutes() / 60 - 12) * 15;
  for (let h = 0; h < 24; h++) {
    const lon = h * 15 - 180;
    strokeCurve(ctx, view, (t) => vec(-90 + t * 180, lon), 40, colour.grid, 1);
  }
  for (let lat = -60; lat <= 60; lat += 30) strokeCurve(ctx, view, (t) => vec(lat, -180 + t * 360), 90, colour.grid, 1);
  strokeCurve(ctx, view, (t) => vec(-90 + t * 180, nowLon), 40, colour.nowLine, 1.6);

  LAND_POINTS.forEach((v, k) => {
    const p = projectPoint(v, view);
    if (p[2] <= 0) return;
    ctx.fillStyle = lit[k] ? colour.ink : colour.dim;
    ctx.globalAlpha = lit[k] ? 0.3 + 0.65 * p[2] : 0.26 + 0.45 * p[2];
    ctx.fillRect(p[0] - 1, p[1] - 1, 2, 2);
  });
  ctx.globalAlpha = 1;
}

/**
 * The hero globe, as a framework-free 2D-canvas scene. `HeroGlobe.tsx` owns the DOM around it
 * (chips, tooltip element, floating cards); this file owns what is drawn and how it responds.
 *
 * WHAT IS DRAWN: a sphere of dots (a rough land mask, brighter where it is daytime right now),
 * hour-line meridians with the current UTC hour highlighted, great-circle arcs between demo sites
 * with a travelling pulse, a ripple and node per site, and small activity labels that rise from a
 * site. Drag rotates it with inertia; hovering or tapping a site lights its routes and shows a
 * tooltip; `focus(i)` turns the globe to face a site.
 *
 * THE FRAME POLICY is `lib/render-loop.ts`, not a private requestAnimationFrame loop: paused off
 * screen and in a background tab, capped at `FPS`. The slow idle auto-rotation, the arc pulses and
 * the ripples mean this scene has no genuine rest state, so the cap is deliberately low (24fps,
 * where the policy's default is 30) - the motion is slow and reads fine at that rate. Under
 * `prefers-reduced-motion` NO loop is created at all: one static frame is drawn, and redrawn only in
 * response to a pointer or a resize.
 *
 * COLOURS come from the theme tokens (`--primary`, `--foreground`, `--muted-foreground`, `--card`,
 * `--background`), read ONCE from the canvas's computed style so the scoped `.landing-dark`
 * surface's values are what the canvas sees. No hex lives here.
 *
 * DATA. Every site, head count and time below is DEMO DATA. The names are major cities chosen only
 * to spread nodes around the sphere; nothing here describes a customer.
 */
import { createRenderLoop, type RenderLoopHandle } from "../../../lib/render-loop";

/** Frame ceiling. Lower than the policy default because this scene cannot rest. */
const FPS = 24;
const D = Math.PI / 180;

export interface DemoSite {
  name: string;
  lat: number;
  lon: number;
  /** Demo: people shown as clocked in. */
  clockedIn: number;
  /** Hours offset from UTC, for the tooltip's local time. */
  tz: number;
  /** Demo: people at the site. */
  total: number;
}

export const DEMO_SITES: DemoSite[] = [
  { name: "Singapore", lat: 1.3, lon: 103.8, clockedIn: 14, tz: 8, total: 16 },
  { name: "Hyderabad", lat: 17.4, lon: 78.5, clockedIn: 22, tz: 5.5, total: 25 },
  { name: "Dubai", lat: 25.2, lon: 55.3, clockedIn: 6, tz: 4, total: 8 },
  { name: "London", lat: 51.5, lon: -0.1, clockedIn: 9, tz: 0, total: 12 },
  { name: "New York", lat: 40.7, lon: -74, clockedIn: 11, tz: -5, total: 14 },
  { name: "Sydney", lat: -33.9, lon: 151.2, clockedIn: 5, tz: 11, total: 6 }
];

/** Which demo sites are joined by an arc. */
const ARCS: Array<[number, number]> = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 4],
  [0, 5]
];

/** Activity labels that rise from a site. Each names something the product records. */
const EVENTS = ["+1 clocked in", "week approved", "leave approved", "ticket closed"];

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

type Vec = [number, number, number];

const vec = (lat: number, lon: number): Vec => [Math.cos(lat * D) * Math.sin(lon * D), Math.sin(lat * D), Math.cos(lat * D) * Math.cos(lon * D)];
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

const SITE_VECTORS = DEMO_SITES.map((site) => vec(site.lat, site.lon));

export interface TooltipTargets {
  root: HTMLElement;
  name: HTMLElement;
  detail: HTMLElement;
  bar: HTMLElement;
}

export interface GlobeOptions {
  canvas: HTMLCanvasElement;
  tooltip: TooltipTargets;
  reduced: boolean;
  /** Told whenever the selected site changes (-1 for none), so the chips can mirror it. */
  onSelect: (index: number) => void;
}

export interface GlobeHandle {
  focus: (index: number) => void;
  setHover: (index: number) => void;
  destroy: () => void;
}

/** A site's projected position this frame, or null while it is on the far side. */
type Projected = [number, number, number] | null;

export function createGlobe({ canvas, tooltip, reduced, onSelect }: GlobeOptions): GlobeHandle | null {
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  // --- theme tokens, resolved once -----------------------------------------------------------
  const style = getComputedStyle(canvas);
  const triple = (name: string) => style.getPropertyValue(name).trim();
  const tone = (name: string, alpha = 1) => `hsl(${triple(name)} / ${alpha})`;
  const colour = {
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

  // --- state -------------------------------------------------------------------------------
  let width = 0;
  let radius = 0;
  let dpr = 1;
  let yaw = -1.5;
  let pitch = 0.32;
  let velocity = 0;
  let drag: { x: number; y: number } | null = null;
  let moved = 0;
  let hover = -1;
  let selected = -1;
  let target: { yaw: number; pitch: number } | null = null;
  let litAt = 0;
  let lastBurst = 0;
  let burstCount = 0;
  let bursts: Array<{ site: number; t: number; text: string }> = [];
  let lastNow = performance.now();
  const startedAt = performance.now();
  const positions: Projected[] = DEMO_SITES.map(() => null);
  const emphasis = DEMO_SITES.map(() => 0);
  const lit = new Uint8Array(LAND_POINTS.length);
  let tipKey = "";

  /** Marks each land dot as day or night from the sun's position right now. */
  function relight(now: number) {
    litAt = now || 1;
    const d = new Date();
    const dayOfYear = (Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(d.getUTCFullYear(), 0, 0)) / 864e5;
    const declination = -23.44 * Math.cos((2 * Math.PI * (dayOfYear + 10)) / 365);
    const sunLon = -(d.getUTCHours() + d.getUTCMinutes() / 60 - 12) * 15;
    const sun = vec(declination, sunLon);
    LAND_POINTS.forEach((v, k) => {
      lit[k] = v[0] * sun[0] + v[1] * sun[1] + v[2] * sun[2] > -0.05 ? 1 : 0;
    });
  }

  function size() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = canvas.clientWidth;
    canvas.width = canvas.height = Math.round(width * dpr);
    radius = width * 0.4;
  }

  /** Rotate by yaw then pitch, and map to canvas pixels. The third value is depth (>0 faces us). */
  function project(v: Vec): [number, number, number] {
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
  function curve(at: (t: number) => Vec, steps: number, stroke: string, lineWidth: number) {
    if (!ctx) return;
    ctx.beginPath();
    let pen = false;
    for (let i = 0; i <= steps; i++) {
      const p = project(at(i / steps));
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

  function hitTest(mx: number, my: number): number {
    let found = -1;
    let best = 24;
    positions.forEach((p, i) => {
      if (p && p[2] > 0) {
        const dist = Math.hypot(p[0] - mx, p[1] - my);
        if (dist < best) {
          best = dist;
          found = i;
        }
      }
    });
    return found;
  }

  function draw(now: number) {
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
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

    // Meridians are the 24 hour lines; the bright one is the current UTC hour.
    const clock = new Date();
    const nowLon = -(clock.getUTCHours() + clock.getUTCMinutes() / 60 - 12) * 15;
    for (let h = 0; h < 24; h++) {
      const lon = h * 15 - 180;
      curve((t) => vec(-90 + t * 180, lon), 40, colour.grid, 1);
    }
    for (let lat = -60; lat <= 60; lat += 30) curve((t) => vec(lat, -180 + t * 360), 90, colour.grid, 1);
    curve((t) => vec(-90 + t * 180, nowLon), 40, colour.nowLine, 1.6);

    if (!litAt || now - litAt > 60000) relight(now);
    const active = hover >= 0 ? hover : selected;

    LAND_POINTS.forEach((v, k) => {
      const p = project(v);
      if (p[2] <= 0) return;
      ctx.fillStyle = lit[k] ? colour.ink : colour.dim;
      ctx.globalAlpha = lit[k] ? 0.3 + 0.65 * p[2] : 0.26 + 0.45 * p[2];
      ctx.fillRect(p[0] - 1, p[1] - 1, 2, 2);
    });
    ctx.globalAlpha = 1;

    const seconds = (now - startedAt) / 1000;
    ARCS.forEach(([a, b], k) => {
      const A = SITE_VECTORS[a];
      const B = SITE_VECTORS[b];
      const omega = Math.acos(Math.max(-1, Math.min(1, A[0] * B[0] + A[1] * B[1] + A[2] * B[2])));
      const so = Math.sin(omega);
      const along = (t: number): Vec => {
        const s1 = Math.sin((1 - t) * omega) / so;
        const s2 = Math.sin(t * omega) / so;
        const lift = 1 + 0.16 * Math.sin(Math.PI * t);
        return [(A[0] * s1 + B[0] * s2) * lift, (A[1] * s1 + B[1] * s2) * lift, (A[2] * s1 + B[2] * s2) * lift];
      };
      const lighted = active >= 0 && (a === active || b === active);
      curve(along, 40, lighted ? colour.arcOn : colour.arc, lighted ? 1.7 : 1);
      // The travelling pulse: a short bright segment sliding along the arc. Static under reduced motion.
      const head = reduced ? 1 : (seconds / 2.6 + k * 0.23) % 1.5;
      const from = Math.max(0, head - 0.35);
      const to = Math.min(1, head);
      if (to > from) curve((t) => along(from + (to - from) * t), 20, colour.pulse, 1.8);
    });

    DEMO_SITES.forEach((_, i) => {
      const p = project(SITE_VECTORS[i]);
      positions[i] = p;
      if (p[2] <= 0) return;
      const phase = reduced ? 0 : (seconds * 0.7 + i * 0.37) % 1;
      ctx.beginPath();
      ctx.arc(p[0], p[1], 5 + phase * 14, 0, 7);
      ctx.strokeStyle = tone("--primary", 0.6 * (1 - phase));
      ctx.lineWidth = 1.5;
      ctx.stroke();

      emphasis[i] += ((i === active ? 1 : 0) - emphasis[i]) * (reduced ? 1 : 0.16);
      const k = emphasis[i];
      if (k > 0.02) {
        ctx.beginPath();
        ctx.arc(p[0], p[1], 9 + 7 * k, 0, 7);
        ctx.fillStyle = tone("--primary", 0.16 * k);
        ctx.fill();
        ctx.strokeStyle = tone("--foreground", 0.75 * k);
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(p[0], p[1], 4.5 + 3 * k, 0, 7);
      ctx.fillStyle = k > 0.5 ? colour.ink : colour.primary;
      ctx.fill();
      ctx.strokeStyle = colour.sphereDark;
      ctx.lineWidth = 2;
      ctx.stroke();
    });

    if (!reduced) {
      if (now - lastBurst > 2200) {
        lastBurst = now;
        const visible = DEMO_SITES.map((_, i) => i).filter((i) => i !== active && positions[i] && (positions[i] as [number, number, number])[2] > 0.15);
        // Cycled, not random: the labels are decoration, and a fixed rotation is reproducible.
        if (visible.length) bursts.push({ site: visible[burstCount % visible.length], t: now, text: EVENTS[burstCount % EVENTS.length] });
        burstCount++;
      }
      ctx.font = '500 11px "JetBrains Mono", ui-monospace, monospace';
      ctx.textAlign = "center";
      bursts = bursts.filter((b) => now - b.t < 1800);
      bursts.forEach((b) => {
        const q = positions[b.site];
        const u = (now - b.t) / 1800;
        if (!q || q[2] <= 0 || b.site === active) return;
        ctx.fillStyle = `hsl(${colour.label} / ${(1 - u) * 0.95})`;
        ctx.fillText(b.text, q[0], q[1] - 16 - u * 26);
      });
    }

    drawTooltip(active);
  }

  /** Writes the tooltip for the active site (or hides it). Touches the DOM only when the text changes. */
  function drawTooltip(active: number) {
    const p = active >= 0 ? positions[active] : null;
    if (active < 0 || !p || p[2] <= 0) {
      tooltip.root.style.opacity = "0";
      return;
    }
    const site = DEMO_SITES[active];
    const local = new Date(Date.now() + site.tz * 36e5);
    const hh = `${String(local.getUTCHours()).padStart(2, "0")}:${String(local.getUTCMinutes()).padStart(2, "0")}`;
    const key = `${active}${hh}`;
    if (key !== tipKey) {
      tipKey = key;
      tooltip.name.textContent = site.name;
      tooltip.detail.textContent = `${site.clockedIn} of ${site.total} clocked in (demo) · ${hh} local`;
      tooltip.bar.style.transform = `scaleX(${site.clockedIn / site.total})`;
    }
    tooltip.root.style.left = `${p[0]}px`;
    tooltip.root.style.top = `${p[1]}px`;
    tooltip.root.style.opacity = "1";
  }

  /** One step of motion; returns nothing because this scene never rests (see the file header). */
  function frame(): boolean {
    const now = performance.now();
    // Scale per-frame constants by elapsed time, so the speed is the same at 24fps as at 60.
    const f = Math.min((now - lastNow) / (1000 / 60), 4);
    lastNow = now;
    if (target) {
      const ease = 1 - Math.pow(1 - 0.08, f);
      yaw += (target.yaw - yaw) * ease;
      pitch += (target.pitch - pitch) * ease;
      if (Math.abs(target.yaw - yaw) < 0.002) target = null;
    } else if (!drag) {
      if (Math.abs(velocity) > 0.0004) {
        yaw += velocity * f;
        velocity *= Math.pow(0.95, f);
      } else if (hover < 0 && selected < 0) yaw += 0.0022 * f;
    }
    draw(now);
    return true;
  }

  // --- interaction ---------------------------------------------------------------------------
  let loop: RenderLoopHandle | null = null;
  const redraw = () => {
    if (reduced) draw(performance.now());
    else loop?.wake();
  };

  function select(index: number) {
    selected = index;
    onSelect(index);
  }

  function focus(index: number) {
    select(index);
    const site = DEMO_SITES[index];
    let delta = (-site.lon * D - yaw) % (2 * Math.PI);
    if (delta > Math.PI) delta -= 2 * Math.PI;
    if (delta < -Math.PI) delta += 2 * Math.PI;
    target = { yaw: yaw + delta, pitch: Math.max(-0.5, Math.min(0.8, site.lat * D * 0.7)) };
    velocity = 0;
    if (reduced) {
      yaw = target.yaw;
      pitch = target.pitch;
      target = null;
    }
    redraw();
  }

  const onDown = (e: PointerEvent) => {
    drag = { x: e.clientX, y: e.clientY };
    moved = 0;
    velocity = 0;
    target = null;
    canvas.setPointerCapture(e.pointerId);
  };
  const onMove = (e: PointerEvent) => {
    const box = canvas.getBoundingClientRect();
    if (drag) {
      moved += Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y);
      velocity = (e.clientX - drag.x) * 0.006;
      yaw += velocity;
      pitch = Math.max(-0.6, Math.min(0.9, pitch + (e.clientY - drag.y) * 0.004));
      drag = { x: e.clientX, y: e.clientY };
      hover = -1;
    } else {
      hover = hitTest(e.clientX - box.left, e.clientY - box.top);
      canvas.style.cursor = hover >= 0 ? "pointer" : "";
    }
    redraw();
  };
  const onUp = (e: PointerEvent) => {
    if (drag && moved < 6) {
      velocity = 0;
      const box = canvas.getBoundingClientRect();
      const hitIndex = hitTest(e.clientX - box.left, e.clientY - box.top);
      if (hitIndex >= 0) focus(hitIndex);
      else select(-1);
    }
    drag = null;
    redraw();
  };
  const onLeave = () => {
    hover = -1;
    drag = null;
    redraw();
  };

  canvas.addEventListener("pointerdown", onDown);
  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("pointerup", onUp);
  canvas.addEventListener("pointerleave", onLeave);

  const resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
    size();
    redraw();
  });
  resizeObserver?.observe(canvas);

  size();
  if (reduced) draw(performance.now());
  else loop = createRenderLoop({ host: canvas, render: frame, fps: FPS, rootMargin: "80px" });

  return {
    focus,
    setHover: (index) => {
      hover = index;
      redraw();
    },
    destroy: () => {
      loop?.stop();
      resizeObserver?.disconnect();
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointerleave", onLeave);
    }
  };
}

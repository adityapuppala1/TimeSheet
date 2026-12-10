/**
 * The maths behind Attendance → Team → Map's offline schematic, as pure functions (unit-tested in
 * tests/unit/punch-map.test.ts). No map library and no network: a local equirectangular projection
 * around the sites' centroid, metres east (x) and north (y), which is accurate to well under 1% over
 * the few kilometres a work site spans.
 *
 * Viewers without coordinates (everyone but super admins) get a distance and no direction, so a pin
 * is drawn at its TRUE distance from its site's centre on a stable made-up bearing (hashAngle): the
 * radius is honest, the direction is decoration, and the map says so.
 */
import type { PunchMapPerson, PunchMapSite, PunchMapStatus } from "../services/attendance-api";

const EARTH_RADIUS_M = 6_371_008.8;
const RAD = Math.PI / 180;

export interface XY {
  x: number;
  y: number;
}

export interface LatLng {
  lat: number;
  lng: number;
}

/** Metres east/north of `origin`. Wraps the antimeridian. */
export function project(origin: LatLng, p: LatLng): XY {
  let dLng = p.lng - origin.lng;
  if (dLng > 180) dLng -= 360;
  if (dLng < -180) dLng += 360;
  return { x: dLng * RAD * EARTH_RADIUS_M * Math.cos(origin.lat * RAD), y: (p.lat - origin.lat) * RAD * EARTH_RADIUS_M };
}

/** The centroid of the sites (or 0,0 without any). Longitudes are averaged around the first one. */
export function centroid(sites: readonly PunchMapSite[]): LatLng {
  if (sites.length === 0) return { lat: 0, lng: 0 };
  const base = sites[0].longitude;
  let lat = 0;
  let dLng = 0;
  for (const s of sites) {
    lat += s.latitude;
    let d = s.longitude - base;
    if (d > 180) d -= 360;
    if (d < -180) d += 360;
    dLng += d;
  }
  return { lat: lat / sites.length, lng: base + dLng / sites.length };
}

/** A stable angle in [0, 2π) for an id: the same person lands in the same place every load. */
export function hashAngle(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.codePointAt(i) ?? 0;
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) / 4294967296) * Math.PI * 2;
}

export interface PlacedSite extends PunchMapSite {
  xy: XY;
}

export interface PlacedPerson {
  person: PunchMapPerson;
  xy: XY;
  /** False when the direction is made up (no coordinates for this viewer). */
  trueBearing: boolean;
}

/** Where each site and each locatable person sits, in metres around the sites' centroid. */
export function placeAll(sites: readonly PunchMapSite[], people: readonly PunchMapPerson[]): { origin: LatLng; sites: PlacedSite[]; people: PlacedPerson[] } {
  const origin = centroid(sites);
  const placedSites = sites.map((s) => ({ ...s, xy: project(origin, { lat: s.latitude, lng: s.longitude }) }));
  const byId = new Map(placedSites.map((s) => [s.id, s]));
  const placed: PlacedPerson[] = [];
  for (const person of people) {
    if (person.position) {
      placed.push({ person, xy: project(origin, person.position), trueBearing: true });
      continue;
    }
    const site = person.site ? byId.get(person.site.id) : undefined;
    if (!site || person.distanceM == null) continue;
    const a = hashAngle(person.user.id);
    placed.push({ person, xy: { x: site.xy.x + Math.sin(a) * person.distanceM, y: site.xy.y + Math.cos(a) * person.distanceM }, trueBearing: false });
  }
  return { origin, sites: placedSites, people: placed };
}

export interface Bounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/** Smallest half-extent the auto-fit shows, so one small site does not fill the screen edge to edge. */
export const MIN_HALF_EXTENT_M = 150;
/** A person further than this many site-extents from the sites is an outlier: clamped, not fitted. */
export const OUTLIER_FACTOR = 3;

/**
 * What the auto-fit frames: every site circle, plus every person within OUTLIER_FACTOR times the
 * sites' own half-extent (at least MIN_HALF_EXTENT_M) of their centre. People further out stay off
 * the frame and are drawn clamped to its edge with their distance, so one punch from another city
 * does not shrink the office to a dot.
 */
export function fitBounds(sites: readonly PlacedSite[], people: readonly PlacedPerson[]): Bounds {
  const b: Bounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  const add = (x: number, y: number, r = 0) => {
    b.minX = Math.min(b.minX, x - r);
    b.maxX = Math.max(b.maxX, x + r);
    b.minY = Math.min(b.minY, y - r);
    b.maxY = Math.max(b.maxY, y + r);
  };
  for (const s of sites) add(s.xy.x, s.xy.y, s.radiusM);
  if (sites.length === 0) for (const p of people) add(p.xy.x, p.xy.y);
  if (!Number.isFinite(b.minX)) return { minX: -MIN_HALF_EXTENT_M, maxX: MIN_HALF_EXTENT_M, minY: -MIN_HALF_EXTENT_M, maxY: MIN_HALF_EXTENT_M };
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  const half = Math.max(MIN_HALF_EXTENT_M, (b.maxX - b.minX) / 2, (b.maxY - b.minY) / 2);
  const reach = half * OUTLIER_FACTOR;
  for (const p of people) if (Math.hypot(p.xy.x - cx, p.xy.y - cy) <= reach) add(p.xy.x, p.xy.y, 25);
  return padSquare(b, MIN_HALF_EXTENT_M);
}

/** Bounds grown to at least `minHalf` each way around their centre. */
function padSquare(b: Bounds, minHalf: number): Bounds {
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  const hx = Math.max(minHalf, (b.maxX - b.minX) / 2);
  const hy = Math.max(minHalf, (b.maxY - b.minY) / 2);
  return { minX: cx - hx, maxX: cx + hx, minY: cy - hy, maxY: cy + hy };
}

export interface View {
  /** Centre, in metres. */
  cx: number;
  cy: number;
  /** Pixels per metre. */
  scale: number;
}

/** The view that shows `b` inside a w×h viewport with `pad` pixels to spare on every side. */
export function fitView(b: Bounds, w: number, h: number, pad = 32): View {
  const spanX = Math.max(1, b.maxX - b.minX);
  const spanY = Math.max(1, b.maxY - b.minY);
  const scale = Math.min(Math.max(1, w - 2 * pad) / spanX, Math.max(1, h - 2 * pad) / spanY);
  return { cx: (b.minX + b.maxX) / 2, cy: (b.minY + b.maxY) / 2, scale };
}

/** Metres → screen pixels (y grows downwards on screen, northwards in metres). */
export function toScreen(p: XY, v: View, w: number, h: number): XY {
  return { x: w / 2 + (p.x - v.cx) * v.scale, y: h / 2 - (p.y - v.cy) * v.scale };
}

/** Screen pixels → metres. */
export function toMetres(p: XY, v: View, w: number, h: number): XY {
  return { x: v.cx + (p.x - w / 2) / v.scale, y: v.cy - (p.y - h / 2) / v.scale };
}

/** Zoom by `factor` keeping the metre under screen point `at` where it is. */
export function zoomAt(v: View, factor: number, at: XY, w: number, h: number, limits = { min: 0.0005, max: 20 }): View {
  const scale = Math.min(limits.max, Math.max(limits.min, v.scale * factor));
  const before = toMetres(at, v, w, h);
  const next = { ...v, scale };
  const after = toMetres(at, next, w, h);
  return { cx: next.cx + before.x - after.x, cy: next.cy + before.y - after.y, scale };
}

/**
 * A screen point kept inside the viewport inset by `inset`: unchanged when it is already inside,
 * otherwise moved toward the centre along the same ray until it touches the inset edge.
 */
export function clampToRect(p: XY, w: number, h: number, inset: number): { xy: XY; clamped: boolean } {
  const cx = w / 2;
  const cy = h / 2;
  const hx = Math.max(1, w / 2 - inset);
  const hy = Math.max(1, h / 2 - inset);
  const dx = p.x - cx;
  const dy = p.y - cy;
  const t = Math.max(Math.abs(dx) / hx, Math.abs(dy) / hy);
  if (t <= 1) return { xy: p, clamped: false };
  return { xy: { x: cx + dx / t, y: cy + dy / t }, clamped: true };
}

/** A scale bar about `targetPx` wide whose length is a round 1, 2 or 5 × 10ⁿ metres. */
export function scaleBar(pxPerMetre: number, targetPx = 100): { metres: number; px: number; label: string } {
  const raw = targetPx / pxPerMetre;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * pow).filter((m) => m <= raw).pop() ?? pow;
  return { metres: step, px: step * pxPerMetre, label: distanceText(step) };
}

/** "45 m", "1.2 km", "12 km". */
export function distanceText(m: number): string {
  if (m < 1000) return `${Math.round(m)} m`;
  const km = m / 1000;
  return `${km < 10 ? km.toFixed(1).replace(/\.0$/, "") : Math.round(km)} km`;
}

/** The one line a card and the list say about where someone punched in. */
export function placeText(p: Pick<PunchMapPerson, "status" | "site" | "distanceM" | "outsideByM">): string {
  const site = p.site?.name ?? "the site";
  switch (p.status) {
    case "INSIDE":
      return `Inside ${site}, ${distanceText(p.distanceM ?? 0)} from centre`;
    case "NEAR":
      return `${distanceText(p.outsideByM ?? 0)} outside ${site}, near the edge`;
    case "OUTSIDE":
      return `${distanceText(p.outsideByM ?? 0)} outside ${site}`;
    case "NO_SITE":
      return "Location shared, no work site set up";
    default:
      return "No location for this punch";
  }
}

export const STATUS_ORDER: readonly PunchMapStatus[] = ["INSIDE", "NEAR", "OUTSIDE", "NO_LOCATION"];

/** Furthest first; people without a distance at the end, by name. */
export function byDistanceDesc(a: PunchMapPerson, b: PunchMapPerson): number {
  if (a.distanceM == null && b.distanceM == null) return a.user.name.localeCompare(b.user.name);
  if (a.distanceM == null) return 1;
  if (b.distanceM == null) return -1;
  return b.distanceM - a.distanceM || a.user.name.localeCompare(b.user.name);
}

/* ------------------------- street map, locate-me and fan-out ------------------------- */

/** Great-circle distance in metres. */
export function haversineM(a: LatLng, b: LatLng): number {
  const dLat = (b.lat - a.lat) * RAD;
  const dLng = (b.lng - a.lng) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export interface SiteRelation {
  site: PunchMapSite;
  /** From the site's centre. */
  distanceM: number;
  /** 0 when inside the ring. */
  outsideByM: number;
  inside: boolean;
}

/**
 * The site nearest (by ring edge, not centre) to a point and where the point stands against it. Used
 * for the viewer's own "My location": computed in the browser, nothing about it is sent anywhere.
 */
export function nearestSite(p: LatLng, sites: readonly PunchMapSite[]): SiteRelation | null {
  let best: SiteRelation | null = null;
  for (const site of sites) {
    const distanceM = haversineM(p, { lat: site.latitude, lng: site.longitude });
    const outsideByM = Math.max(0, distanceM - site.radiusM);
    if (!best || outsideByM < best.outsideByM || (outsideByM === best.outsideByM && distanceM < best.distanceM)) {
      best = { site, distanceM, outsideByM, inside: distanceM <= site.radiusM };
    }
  }
  return best;
}

/** "You are inside Head Office, 80 m from centre" / "You are 320 m outside Head Office". */
export function relationText(r: SiteRelation): string {
  return r.inside ? `You are inside ${r.site.name}, ${distanceText(r.distanceM)} from centre` : `You are ${distanceText(r.outsideByM)} outside ${r.site.name}`;
}

/** The point on a site's ring nearest to `p` (the ring's own point when p is the centre). */
export function ringEdgePoint(site: Pick<PunchMapSite, "latitude" | "longitude" | "radiusM">, p: LatLng): LatLng {
  const centre = { lat: site.latitude, lng: site.longitude };
  const v = project(centre, p);
  const len = Math.hypot(v.x, v.y);
  const ux = len === 0 ? 0 : v.x / len;
  const uy = len === 0 ? 1 : v.y / len;
  const east = ux * site.radiusM;
  const north = uy * site.radiusM;
  return {
    lat: centre.lat + (north / EARTH_RADIUS_M) / RAD,
    lng: centre.lng + (east / (EARTH_RADIUS_M * Math.cos(centre.lat * RAD))) / RAD
  };
}

export interface FanItem {
  id: string;
  x: number;
  y: number;
}

/**
 * Spiderfy without a library: pins closer than `gap` px to each other are spread on a circle around
 * their group's centre. Returns the pixel offset for every item that moves (items alone are absent).
 * Deterministic: groups form in id order, so a pin does not jump between renders.
 */
export function fanOut(items: readonly FanItem[], gap = 30): Map<string, XY> {
  const sorted = [...items].sort((a, b) => a.id.localeCompare(b.id));
  const groups: FanItem[][] = [];
  for (const it of sorted) {
    let g = groups.findIndex((members) => members.some((m) => Math.hypot(m.x - it.x, m.y - it.y) < gap));
    if (g === -1) {
      g = groups.length;
      groups.push([]);
    }
    groups[g].push(it);
  }
  const out = new Map<string, XY>();
  for (const members of groups) {
    if (members.length < 2) continue;
    const cx = members.reduce((s, m) => s + m.x, 0) / members.length;
    const cy = members.reduce((s, m) => s + m.y, 0) / members.length;
    const radius = Math.max(gap * 0.9, (gap * members.length) / (2 * Math.PI));
    members.forEach((m, i) => {
      const a = (i / members.length) * Math.PI * 2 - Math.PI / 2;
      out.set(m.id, { x: cx + Math.cos(a) * radius - m.x, y: cy + Math.sin(a) * radius - m.y });
    });
  }
  return out;
}

/** Bounds (metres) holding a point with its accuracy circle and a site with its radius. */
export function boundsAround(points: ReadonlyArray<{ xy: XY; r: number }>): Bounds {
  const b: Bounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  for (const { xy, r } of points) {
    b.minX = Math.min(b.minX, xy.x - r);
    b.maxX = Math.max(b.maxX, xy.x + r);
    b.minY = Math.min(b.minY, xy.y - r);
    b.maxY = Math.max(b.maxY, xy.y + r);
  }
  return padSquare(b, 40);
}

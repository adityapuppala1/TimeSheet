/**
 * Attendance → Team → Map: where each visible person punched in on one day, relative to the work
 * sites (AttendanceSite circles).
 *
 * WHO SEES WHOM: exactly Team Activity's rule — assertTeamScope + peopleWhere from
 * attendance-team.service.ts, so the map can never show a person the Team list would not.
 *
 * WHO SEES WHAT (location is sensitive personal data). Before this view no route returned a punch
 * coordinate to anyone: the team list carries a coarse label ("At Head office", "Location shared").
 * So the map does not widen that for managers:
 *   - Everyone who may open Team (SUPER_ADMIN, ADMIN, MANAGER, TEAM_LEAD): a STATUS (inside / near
 *     the edge / outside / no location), the reference site's name, a COARSE distance from its
 *     centre (coarseDistance: 50 m steps, 500 m past 1 km) and the device's reported accuracy. No
 *     coordinate and no direction — a distance plus a bearing from a known site centre IS a
 *     coordinate — and no second distance: the home site's only when it is the reference site, since
 *     two distances from two known centres intersect at the punch.
 *   - SUPER_ADMIN only: the raw lat/lng as well (true position on the schematic, and the opt-in
 *     street map), with distances to 5 m. Super admins already own location capture and retention
 *     settings; nobody else gets coordinates from any route.
 * Coordinates are read from AttendanceRecord as they already are (and are gone once the retention
 * worker nulls them: NO_LOCATION). Nothing here stores, logs or audits a coordinate.
 *
 * STATUS (classifyPunch, pure and unit-tested):
 *   - INSIDE: the point is within some enabled site's radius (boundary counts). Reference = the
 *     nearest containing site.
 *   - Otherwise the reference is the site whose EDGE is nearest (distance − radius), and
 *     NEAR when that overshoot ≤ max(NEAR_MARGIN_M, accuracy capped at NEAR_ACCURACY_CAP_M) — the
 *     fix's own error circle (or a small fixed margin) reaches the fence, i.e. "inside if you ignore
 *     the accuracy". A phone claiming ±2 km must not count as near everything, hence the cap.
 *   - OUTSIDE: further than that.
 *   - NO_LOCATION: the punch carried no coordinate (or retention cleared it), or there is no punch.
 *   - NO_SITE: a location exists but no site is enabled, so there is nothing to measure against.
 */
import type { AttendanceSourceKind } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { assertTeamScope, peopleWhere } from "./attendance-team.service.js";
import { haversineM } from "./attendance-site.service.js";
import { getAttendanceSettings } from "./attendance-settings.service.js";
import { withTeamFilters, type TeamFilters } from "./attendance-team-filters.service.js";
import { DEFAULT_ATTRIBUTION, DEFAULT_TILE_URL, tileUrlProblem } from "../utils/tile-url.js";

export const NEAR_MARGIN_M = 50;
export const NEAR_ACCURACY_CAP_M = 500;
const DISTANCE_STEP_M = 5;

export type PunchMapStatus = "INSIDE" | "NEAR" | "OUTSIDE" | "NO_LOCATION" | "NO_SITE";

export interface MapSite {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  radiusM: number;
}

export interface Classification {
  status: PunchMapStatus;
  site: MapSite | null;
  /** Exact metres from the reference site's centre; null without a location or a site. */
  distanceM: number | null;
}

/** Where a fix sits relative to the enabled sites. Pure. */
export function classifyPunch(point: { lat: number; lng: number } | null, accuracyM: number | null, sites: readonly MapSite[]): Classification {
  if (!point) return { status: "NO_LOCATION", site: null, distanceM: null };
  if (sites.length === 0) return { status: "NO_SITE", site: null, distanceM: null };
  let inside: { site: MapSite; d: number } | null = null;
  let edge: { site: MapSite; d: number; over: number } | null = null;
  for (const site of sites) {
    const d = haversineM(point, { lat: site.latitude, lng: site.longitude });
    if (d <= site.radiusM && (!inside || d < inside.d)) inside = { site, d };
    const over = d - site.radiusM;
    if (!edge || over < edge.over) edge = { site, d, over };
  }
  if (inside) return { status: "INSIDE", site: inside.site, distanceM: inside.d };
  const ref = edge!;
  const margin = Math.max(NEAR_MARGIN_M, Math.min(Math.max(0, accuracyM ?? 0), NEAR_ACCURACY_CAP_M));
  return { status: ref.over <= margin ? "NEAR" : "OUTSIDE", site: ref.site, distanceM: ref.d };
}

/** Distances leave the server rounded: enough to say "320 m outside", no finer. Pure. */
export function roundDistance(m: number): number {
  return Math.round(m / DISTANCE_STEP_M) * DISTANCE_STEP_M;
}

/**
 * The distance a viewer WITHOUT coordinates receives: nearest 50 m under 1 km, nearest 500 m beyond.
 *
 * WHY: the sites' centres are in the same response, so every exact distance is a circle around a known
 * point, and two of them (the reference site and the home site) intersect at the punch, to within a
 * few metres. A manager needs "about 300 m outside Head office", not a fix. Pure.
 */
export function coarseDistance(m: number): number {
  return m < 1000 ? Math.round(m / 50) * 50 : Math.round(m / 500) * 500;
}

/** Only super admins receive coordinates (see the header). Pure. */
export function mayReadCoordinates(role: string): boolean {
  return role === "SUPER_ADMIN";
}

/* ------------------------------------ the read ------------------------------------ */

const SOURCE_LABELS: Record<AttendanceSourceKind, string> = {
  WEB: "Web",
  API: "API",
  WEBHOOK: "Integration",
  MCP: "AI assistant",
  CSV: "Import",
  REGULARIZATION: "Correction",
  KIOSK: "Kiosk"
};

export interface TeamMapQuery {
  date: string;
  search?: string;
  source?: AttendanceSourceKind;
  managerId?: string | null;
  userId?: string;
  /** Department / manager / site: ANDed onto the scope, so the map shows what the list shows. */
  filters?: TeamFilters | null;
}

export interface TeamMapPerson {
  /** `jobTitle` is User.designation: display-only, like the Team list and the org chart show it. */
  user: { id: string; name: string; avatarUrl: string | null; jobTitle: string | null };
  punch: { punchInAt: string; source: AttendanceSourceKind; sourceLabel: string } | null;
  status: PunchMapStatus;
  site: { id: string; name: string } | null;
  distanceM: number | null;
  /** How far past the site's radius (0 when inside). */
  outsideByM: number | null;
  accuracyM: number | null;
  homeSite: { id: string; name: string; distanceM: number | null } | null;
  /** SUPER_ADMIN only; absent for everyone else. */
  position?: { lat: number; lng: number };
}

interface MapRecord {
  punchInAt: Date;
  source: AttendanceSourceKind;
  lat: unknown;
  lng: unknown;
  accuracyM: number | null;
  sourceRef: { name: string } | null;
}

type Distances = { distanceM: number | null; outsideByM: number | null };

/** A coordinate viewer's distances: rounded to 5 m. */
function exactDistances({ site, distanceM }: Classification): Distances {
  if (!site || distanceM == null) return { distanceM: null, outsideByM: null };
  return { distanceM: roundDistance(distanceM), outsideByM: roundDistance(Math.max(0, distanceM - site.radiusM)) };
}

/**
 * Everyone else's: coarse, and consistent with the status so the schematic never draws an INSIDE
 * person outside the circle. The overshoot is bucketed (at least one 50 m step when outside) and the
 * distance derived from it, so the exact distance cannot be recovered as `outsideByM + radius`.
 */
function coarseDistances({ site, distanceM, status }: Classification): Distances {
  if (!site || distanceM == null) return { distanceM: null, outsideByM: null };
  if (status === "INSIDE") return { distanceM: Math.min(coarseDistance(distanceM), site.radiusM), outsideByM: 0 };
  const outsideByM = Math.max(50, coarseDistance(distanceM - site.radiusM));
  return { distanceM: site.radiusM + outsideByM, outsideByM };
}

/**
 * The home site's distance. A coordinate viewer gets it exactly; anyone else only when the home site
 * IS the reference site (the same coarse number), never a second circle around a second known centre.
 */
function homeDistance(point: { lat: number; lng: number } | null, home: MapSite, c: Classification, coarse: Distances, withCoordinates: boolean): number | null {
  if (!point) return null;
  if (withCoordinates) return roundDistance(haversineM(point, { lat: home.latitude, lng: home.longitude }));
  return home.id === c.site?.id ? coarse.distanceM : null;
}

/** One person's map row. Coordinates and exact distances only when `withCoordinates`. Pure. */
export function toMapRow(
  p: { id: string; name: string; avatarUrl: string | null; siteId: string | null; designation?: string | null },
  r: MapRecord | undefined,
  sites: readonly MapSite[],
  withCoordinates: boolean
): TeamMapPerson {
  const point = r && r.lat != null && r.lng != null ? { lat: Number(r.lat), lng: Number(r.lng) } : null;
  const c = classifyPunch(point, r?.accuracyM ?? null, sites);
  const home = p.siteId ? sites.find((s) => s.id === p.siteId) : undefined;
  const distances = withCoordinates ? exactDistances(c) : coarseDistances(c);
  const row: TeamMapPerson = {
    user: { id: p.id, name: p.name, avatarUrl: p.avatarUrl, jobTitle: p.designation?.trim() || null },
    punch: r ? { punchInAt: r.punchInAt.toISOString(), source: r.source, sourceLabel: r.sourceRef?.name ?? SOURCE_LABELS[r.source] } : null,
    status: c.status,
    site: c.site ? { id: c.site.id, name: c.site.name } : null,
    distanceM: distances.distanceM,
    outsideByM: distances.outsideByM,
    accuracyM: point ? (r?.accuracyM ?? null) : null,
    homeSite: home ? { id: home.id, name: home.name, distanceM: homeDistance(point, home, c, distances, withCoordinates) } : null
  };
  if (withCoordinates && point) row.position = point;
  return row;
}

/** The street map for this viewer: only when switched on AND they receive coordinates. Pure. */
export function streetMapFor(
  settings: { streetMapEnabled?: boolean | null; streetMapTileUrl?: string | null; streetMapAttribution?: string | null },
  withCoordinates: boolean
): { tileUrl: string; attribution: string } | null {
  if (!settings.streetMapEnabled || !withCoordinates) return null;
  const stored = settings.streetMapTileUrl;
  // A stored template that no longer validates is never served; OSM is.
  const tileUrl = stored && !tileUrlProblem(stored) ? stored : DEFAULT_TILE_URL;
  return { tileUrl, attribution: settings.streetMapAttribution?.trim() || DEFAULT_ATTRIBUTION };
}

export async function getTeamMap(actor: { id: string; role: string }, query: TeamMapQuery) {
  const scope = assertTeamScope(actor.role);
  const base = peopleWhere(scope, actor.id, query.managerId);
  const term = query.search?.trim();
  if (term) base.OR = [{ name: { contains: term } }, { email: { contains: term } }];
  if (query.userId) base.id = query.userId;
  const where = withTeamFilters(base, query.filters);
  const withCoordinates = mayReadCoordinates(actor.role);

  const [people, siteRows, settings] = await Promise.all([
    prisma.user.findMany({ where, select: { id: true, name: true, avatarUrl: true, siteId: true, designation: true }, orderBy: { name: "asc" }, take: 5000 }),
    prisma.attendanceSite.findMany({ where: { enabled: true }, select: { id: true, name: true, latitude: true, longitude: true, radiusM: true }, orderBy: { name: "asc" } }),
    getAttendanceSettings()
  ]);
  const sites: MapSite[] = siteRows.map((s) => ({ id: s.id, name: s.name, latitude: Number(s.latitude), longitude: Number(s.longitude), radiusM: s.radiusM }));
  const ids = people.map((p) => p.id);
  const records = ids.length
    ? await prisma.attendanceRecord.findMany({
        where: { userId: { in: ids }, workDate: new Date(`${query.date}T00:00:00Z`), voidedAt: null, ...(query.source ? { source: query.source } : {}) },
        select: { userId: true, punchInAt: true, source: true, lat: true, lng: true, accuracyM: true, sourceRef: { select: { name: true } } }
      })
    : [];
  const recordBy = new Map(records.map((r) => [r.userId, r]));

  // With a source filter, only people who punched through that source are on the map.
  const shown = query.source ? people.filter((p) => recordBy.has(p.id)) : people;
  const rows = shown.map((p) => toMapRow(p, recordBy.get(p.id), sites, withCoordinates));
  const summary = { INSIDE: 0, NEAR: 0, OUTSIDE: 0, NO_LOCATION: 0, NO_SITE: 0 } satisfies Record<PunchMapStatus, number>;
  for (const row of rows) summary[row.status] += 1;
  return { date: query.date, coordinates: withCoordinates, sites, summary, streetMap: streetMapFor(settings, withCoordinates), people: rows };
}

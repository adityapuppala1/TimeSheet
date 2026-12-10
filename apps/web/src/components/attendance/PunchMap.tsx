/**
 * Attendance → Team → Map: one component, two renderers.
 *
 *   - "schematic" (the default, and the only one unless a super admin opts in): an SVG plot with no
 *     external request at all. Sites are circles to scale with soft range rings, people are pins at
 *     their true distance (and, for viewers with coordinates, true bearing) from the site, with a
 *     scale bar, a north arrow, wheel/drag/buttons zoom and pan, and far outliers clamped to the edge
 *     with their distance. Maths in lib/punch-map.ts.
 *   - "street": Leaflet over map tiles (PunchStreetMap, lazy-loaded so the library and its CSS are only
 *     fetched when it is used). Offered only when the server sends `streetMap`, which it does only to
 *     viewers who receive coordinates and only when the setting is on.
 *
 * Status is never colour alone: every pin carries a glyph (✓ ! × ?) and every card and row says it.
 */
import { AlertTriangle, Check, Crosshair, HelpCircle, Loader2, LocateFixed, Minus, Plus, X } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { clockText } from "../../lib/attendance-status";
import { boundsAround, clampToRect, distanceText, fanOut, fitBounds, fitView, nearestSite, placeAll, placeText, project, relationText, scaleBar, toScreen, zoomAt, type View, type XY } from "../../lib/punch-map";
import { useMyLocation, type MyLocation } from "../../lib/use-my-location";
import { cn } from "../../lib/utils";
import type { PunchMapPerson, PunchMapSite, PunchMapStatus, TeamMapResponse } from "../../services/attendance-api";
import { Skeleton } from "../ui/skeleton";
import { PersonAvatar } from "./attendance-ui";

const PunchStreetMap = lazy(() => import("./PunchStreetMap"));

export const MAP_STATUS: Record<PunchMapStatus, { label: string; glyph: string; icon: typeof Check; dot: string; text: string; bar: string; hex: string }> = {
  INSIDE: { label: "Inside", glyph: "✓", icon: Check, dot: "fill-emerald-500 dark:fill-emerald-400", text: "text-emerald-700 dark:text-emerald-300", bar: "bg-emerald-500", hex: "#10b981" },
  NEAR: { label: "Near edge", glyph: "!", icon: AlertTriangle, dot: "fill-amber-500 dark:fill-amber-400", text: "text-amber-700 dark:text-amber-300", bar: "bg-amber-500", hex: "#f59e0b" },
  OUTSIDE: { label: "Outside", glyph: "×", icon: X, dot: "fill-red-500 dark:fill-red-400", text: "text-red-700 dark:text-red-300", bar: "bg-red-500", hex: "#ef4444" },
  NO_LOCATION: { label: "No location", glyph: "?", icon: HelpCircle, dot: "fill-slate-400", text: "text-muted-foreground", bar: "bg-slate-400", hex: "#94a3b8" },
  NO_SITE: { label: "No site", glyph: "?", icon: HelpCircle, dot: "fill-slate-400", text: "text-muted-foreground", bar: "bg-slate-400", hex: "#94a3b8" }
};

export type MapRenderer = "schematic" | "street";

export interface PunchMapProps {
  data: TeamMapResponse;
  people: PunchMapPerson[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  renderer?: MapRenderer;
  /** Only these sites are framed and drawn; all when empty. */
  siteIds?: string[];
  height?: number;
  compact?: boolean;
  /** "View person" on the card. */
  onOpenPerson?: (id: string) => void;
  /** An explicit request to zoom to one person (a click on their name in the list). `nonce` makes repeats count. */
  focus?: { id: string; nonce: number } | null;
}

export function PunchMap(props: Readonly<PunchMapProps>) {
  const { data, renderer = "schematic", height = 460 } = props;
  if (renderer === "street" && data.streetMap) {
    return (
      <Suspense fallback={<Skeleton className="w-full rounded-xl" style={{ height }} />}>
        <PunchStreetMap {...props} streetMap={data.streetMap} height={height} />
      </Suspense>
    );
  }
  return <PunchSchematic {...props} height={height} />;
}

/* ------------------------------------ the card ------------------------------------ */

export function PunchCard({ person, onClose, onOpen, className, style }: Readonly<{ person: PunchMapPerson; onClose?: () => void; onOpen?: () => void; className?: string; style?: CSSProperties }>) {
  const meta = MAP_STATUS[person.status];
  return (
    <div role="dialog" aria-label={`${person.user.name}'s punch`} style={style} className={cn("w-64 rounded-xl border border-border bg-popover p-3 text-popover-foreground shadow-lg", className)}>
      <div className="flex items-start gap-2.5">
        <PersonAvatar name={person.user.name} avatarUrl={person.user.avatarUrl} className="h-9 w-9" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{person.user.name}</p>
          {person.user.jobTitle && (
            <p className="truncate text-xs text-muted-foreground" title={person.user.jobTitle}>
              {person.user.jobTitle}
            </p>
          )}
          <p className="text-xs text-muted-foreground">{person.punch ? `In at ${clockText(person.punch.punchInAt)} · ${person.punch.sourceLabel}` : "No punch"}</p>
        </div>
        {onClose && (
          <button type="button" onClick={onClose} aria-label="Close" className="focus-ring -m-1 rounded p-1 text-muted-foreground hover:text-foreground">
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </div>
      <p className={cn("mt-2 flex items-center gap-1.5 text-xs font-medium", meta.text)}>
        <meta.icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{placeText(person)}</span>
      </p>
      <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
        {person.accuracyM != null && (
          <>
            <dt>GPS accuracy</dt>
            <dd>±{distanceText(person.accuracyM)}</dd>
          </>
        )}
        {person.homeSite && person.homeSite.id !== person.site?.id && (
          <>
            <dt>Home site</dt>
            <dd className="truncate">{person.homeSite.name}{person.homeSite.distanceM != null ? `, ${distanceText(person.homeSite.distanceM)} away` : ""}</dd>
          </>
        )}
      </dl>
      {onOpen && (
        <button type="button" onClick={onOpen} className="focus-ring mt-2 text-xs font-medium text-primary hover:underline">
          View person
        </button>
      )}
    </div>
  );
}

/* ---------------------------------- the schematic ---------------------------------- */

function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

const EDGE_INSET = 22;

function PunchSchematic({ data, people, selectedId, onSelect, siteIds, height = 460, compact, onOpenPerson, focus }: Readonly<PunchMapProps>) {
  const [box, width] = useSize<HTMLDivElement>();
  const w = Math.max(1, width);
  const h = height;
  const shownSites = useMemo(() => (siteIds?.length ? data.sites.filter((s) => siteIds.includes(s.id)) : data.sites), [data.sites, siteIds]);
  const placed = useMemo(() => placeAll(data.sites, people), [data.sites, people]);
  const framedSites = useMemo(() => placed.sites.filter((s) => shownSites.some((x) => x.id === s.id)), [placed.sites, shownSites]);
  const framedPeople = useMemo(
    () => (siteIds?.length ? placed.people.filter((p) => p.person.site && siteIds.includes(p.person.site.id)) : placed.people),
    [placed.people, siteIds]
  );
  const fitted = useMemo(() => fitView(fitBounds(framedSites, framedPeople), w, h, compact ? 16 : 36), [framedSites, framedPeople, w, h, compact]);
  const [view, setView] = useState<View | null>(null);
  // A new frame (other sites, other day, resized box) resets any zoom and pan.
  useEffect(() => setView(null), [fitted]);
  const v = view ?? fitted;

  // Selecting a pin never moves the view (panning to a far outlier would lose the sites); only an
  // explicit click on a name in the list (`focus`) zooms to the person.
  const focusNonce = focus?.nonce;
  useEffect(() => {
    if (!focus) return;
    const target = placed.people.find((p) => p.person.user.id === focus.id);
    if (!target) return;
    setView({ cx: target.xy.x, cy: target.xy.y, scale: Math.min(20, Math.max(fitted.scale * 2.5, 0.05)) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusNonce]);

  const { loc, locate, clear } = useMyLocation();
  const me = useMemo(() => {
    if (loc.status !== "ok") return null;
    const xy = project(placed.origin, { lat: loc.lat, lng: loc.lng });
    const rel = nearestSite({ lat: loc.lat, lng: loc.lng }, data.sites);
    return { xy, accuracyM: loc.accuracyM, rel };
  }, [loc, placed.origin, data.sites]);
  useEffect(() => {
    if (!me) return;
    const pts = [{ xy: me.xy, r: Math.max(me.accuracyM, 10) }];
    const site = me.rel && placed.sites.find((s) => s.id === me.rel!.site.id);
    if (site) pts.push({ xy: site.xy, r: site.radiusM });
    setView(fitView(boundsAround(pts), w, h, 48));
    // Zoom once per fix, not on every resize.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me]);
  const drag = useRef<{ x: number; y: number; view: View; moved: boolean } | null>(null);
  const onPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (compact) return;
    drag.current = { x: e.clientX, y: e.clientY, view: v, moved: false };
  };
  const onPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    if (!d.moved) e.currentTarget.setPointerCapture(e.pointerId);
    d.moved = true;
    setView({ ...d.view, cx: d.view.cx - dx / d.view.scale, cy: d.view.cy + dy / d.view.scale });
  };
  const onPointerUp = () => {
    drag.current = null;
  };

  const svgRef = useRef<SVGSVGElement>(null);
  const vRef = useRef(v);
  vRef.current = v;
  // Wheel zoom needs a non-passive listener to stop the page scrolling under the map.
  useEffect(() => {
    const el = svgRef.current;
    if (!el || compact) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      setView(zoomAt(vRef.current, e.deltaY < 0 ? 1.2 : 1 / 1.2, { x: e.clientX - r.left, y: e.clientY - r.top }, r.width, r.height));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [compact]);
  const zoomBy = useCallback((f: number) => setView(zoomAt(vRef.current, f, { x: w / 2, y: h / 2 }, w, h)), [w, h]);

  const bar = scaleBar(v.scale, compact ? 60 : 100);
  const selected = selectedId ? placed.people.find((p) => p.person.user.id === selectedId) : undefined;
  const anyFakeBearing = placed.people.some((p) => !p.trueBearing);
  const basePins = placed.people.map((p) => {
    const raw = toScreen(p.xy, v, w, h);
    const { xy, clamped } = clampToRect(raw, w, h, EDGE_INSET);
    return { ...p, screen: xy, clamped };
  });
  // Overlapping pins fan out around their group's centre (no clustering library).
  const fan = compact ? new Map<string, XY>() : fanOut(basePins.map((p) => ({ id: p.person.user.id, x: p.screen.x, y: p.screen.y })), 26);
  const pins = basePins.map((p) => {
    const o = fan.get(p.person.user.id);
    return { ...p, anchor: p.screen, screen: o ? { x: p.screen.x + o.x, y: p.screen.y + o.y } : p.screen, fanned: Boolean(o) };
  });
  // The selected pin draws last, on top.
  pins.sort((a, b) => Number(a.person.user.id === selectedId) - Number(b.person.user.id === selectedId));
  const selectedPin = pins.find((p) => p.person.user.id === selectedId);

  return (
    <div ref={box} className="punch-map relative w-full min-w-0 overflow-hidden rounded-xl border border-border" style={{ height }}>
      {width > 0 && (
        <svg
          ref={svgRef}
          width={w}
          height={h}
          role="img"
          aria-label={`Map of ${pins.length} punch locations around ${shownSites.length} work site${shownSites.length === 1 ? "" : "s"}`}
          className={cn("block touch-none select-none", !compact && "cursor-grab active:cursor-grabbing")}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerLeave={onPointerUp}
          onClick={(e) => {
            if (e.target === e.currentTarget) onSelect(null);
          }}
        >
          <defs>
            <pattern id="pm-grid" width="24" height="24" patternUnits="userSpaceOnUse">
              <path d="M 24 0 L 0 0 0 24" className="fill-none stroke-foreground/[0.05]" strokeWidth="1" />
            </pattern>
            <radialGradient id="pm-site" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#10b981" stopOpacity={0.24} />
              <stop offset="100%" stopColor="#10b981" stopOpacity={0.1} />
            </radialGradient>
          </defs>
          <rect width={w} height={h} className="fill-muted/40" />
          <rect width={w} height={h} fill="url(#pm-grid)" pointerEvents="none" />

          {placed.sites.map((s) => {
            const c = toScreen(s.xy, v, w, h);
            const r = Math.max(3, s.radiusM * v.scale);
            const dim = shownSites.length < data.sites.length && !shownSites.some((x) => x.id === s.id);
            return (
              <g key={s.id} opacity={dim ? 0.35 : 1} pointerEvents="none">
                {[3, 2].map((k) => (
                  <circle key={k} cx={c.x} cy={c.y} r={r * k} className="fill-none stroke-primary/15" strokeDasharray="2 5" />
                ))}
                <circle cx={c.x} cy={c.y} r={r} fill="url(#pm-site)" className="stroke-emerald-600 dark:stroke-emerald-400" strokeWidth={2} />
                <circle cx={c.x} cy={c.y} r={2.5} className="fill-primary" />
                {!compact && (
                  <text x={c.x} y={c.y - r - 6} textAnchor="middle" className="fill-foreground text-[11px] font-semibold [paint-order:stroke] [stroke:hsl(var(--background))] [stroke-width:3px]">
                    {s.name} · {distanceText(s.radiusM)}
                  </text>
                )}
              </g>
            );
          })}

          {/* Outside pins: a line to the nearest point of their site's ring, the gap labelled when selected. */}
          {pins.map(({ person, screen, clamped, anchor }) => {
            const site = person.site && placed.sites.find((s) => s.id === person.site!.id);
            if (!site || clamped || (person.status !== "OUTSIDE" && person.status !== "NEAR") || person.outsideByM == null) return null;
            const c = toScreen(site.xy, v, w, h);
            const len = Math.hypot(anchor.x - c.x, anchor.y - c.y);
            if (len < 1) return null;
            const r = site.radiusM * v.scale;
            const edge = { x: c.x + ((anchor.x - c.x) / len) * r, y: c.y + ((anchor.y - c.y) / len) * r };
            const sel = person.user.id === selectedId;
            return (
              <g key={`gap-${person.user.id}`} pointerEvents="none">
                <line x1={edge.x} y1={edge.y} x2={anchor.x} y2={anchor.y} stroke={MAP_STATUS[person.status].hex} strokeWidth={sel ? 2.5 : 1.5} strokeDasharray="4 3" opacity={sel ? 1 : 0.55} />
                {sel && (
                  <text x={(edge.x + anchor.x) / 2} y={(edge.y + anchor.y) / 2 - 6} textAnchor="middle" className="fill-foreground text-[10px] font-bold [paint-order:stroke] [stroke:hsl(var(--background))] [stroke-width:3px]">
                    {distanceText(person.outsideByM)} outside
                  </text>
                )}
              </g>
            );
          })}

          {pins.map(({ person, screen, clamped, trueBearing, anchor, fanned }) => {
            const meta = MAP_STATUS[person.status];
            const isSel = person.user.id === selectedId;
            const r = compact ? 8 : 10;
            const who = person.user.jobTitle ? person.user.name + " (" + person.user.jobTitle + ")" : person.user.name;
            return (
              <g
                key={person.user.id}
                transform={`translate(${screen.x} ${screen.y})`}
                role="button"
                tabIndex={compact ? -1 : 0}
                aria-label={`${person.user.name}: ${placeText(person)}`}
                className="cursor-pointer outline-none [&:focus-visible>circle.pm-ring]:stroke-ring"
                onClick={(e) => {
                  e.stopPropagation();
                  onSelect(isSel ? null : person.user.id);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelect(isSel ? null : person.user.id);
                  }
                }}
              >
                {fanned && <line x1={anchor.x - screen.x} y1={anchor.y - screen.y} x2={0} y2={0} className="stroke-foreground/40" strokeWidth={1} pointerEvents="none" />}
                <title>{`${who}: ${placeText(person)}`}</title>
                {isSel && <circle r={r + 4} className="punch-pulse fill-none" stroke={meta.hex} strokeWidth={2} />}
                <circle r={r + 2} className="pm-ring fill-background stroke-transparent" strokeWidth={2} />
                <circle r={r} className={meta.dot} strokeDasharray={trueBearing ? undefined : "3 2"} />
                <text textAnchor="middle" dy="0.35em" className="pointer-events-none fill-white text-[11px] font-black">
                  {meta.glyph}
                </text>
                {clamped && !compact && person.distanceM != null && (
                  <text y={r + 13} textAnchor="middle" className="pointer-events-none fill-foreground text-[10px] font-semibold [paint-order:stroke] [stroke:hsl(var(--background))] [stroke-width:3px]">
                    {distanceText(person.distanceM)} →
                  </text>
                )}
              </g>
            );
          })}

          {me && (() => {
            const c = toScreen(me.xy, v, w, h);
            return (
              <g transform={`translate(${c.x} ${c.y})`} pointerEvents="none" aria-label="Your location">
                <circle r={Math.max(6, me.accuracyM * v.scale)} fill="#2563eb" fillOpacity={0.15} stroke="#2563eb" strokeOpacity={0.4} />
                <circle r={7} fill="#2563eb" stroke="#ffffff" strokeWidth={2.5} />
              </g>
            );
          })()}

          {/* North arrow */}
          <g transform={`translate(${w - (compact ? 18 : 28)} ${compact ? 20 : 30})`} pointerEvents="none" aria-hidden="true">
            <circle r={compact ? 11 : 15} className="fill-background/90 stroke-border" />
            <path d={compact ? "M0 -7 L4 4 L0 2 L-4 4 Z" : "M0 -10 L5 6 L0 3 L-5 6 Z"} className="fill-foreground" />
            {!compact && (
              <text y={-19} textAnchor="middle" className="fill-muted-foreground text-[9px] font-bold">
                N
              </text>
            )}
          </g>

          {/* Scale bar */}
          <g transform={`translate(12 ${h - 14})`} pointerEvents="none" aria-hidden="true">
            <rect x={-4} y={-16} width={bar.px + 8} height={22} rx={4} className="fill-background/85" />
            <path d={`M0 -4 V0 H${bar.px} V-4`} className="fill-none stroke-foreground" strokeWidth={1.5} />
            <text x={bar.px / 2} y={-6} textAnchor="middle" className="fill-foreground text-[10px] font-semibold">
              {bar.label}
            </text>
          </g>
        </svg>
      )}

      {!compact && (
        <div className="absolute right-2 top-14 grid gap-1">
          <MapButton label="Zoom in" onClick={() => zoomBy(1.4)}><Plus className="h-4 w-4" aria-hidden="true" /></MapButton>
          <MapButton label="Zoom out" onClick={() => zoomBy(1 / 1.4)}><Minus className="h-4 w-4" aria-hidden="true" /></MapButton>
          <MapButton label="Fit everyone" onClick={() => setView(null)}><Crosshair className="h-4 w-4" aria-hidden="true" /></MapButton>
          <LocateButton loc={loc} onLocate={locate} />
        </div>
      )}
      {!compact && view && (
        <button type="button" onClick={() => setView(null)} className="focus-ring absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full border border-border bg-background/95 px-3 py-1 text-xs font-medium shadow-sm hover:bg-muted">
          Back to sites
        </button>
      )}
      {!compact && <LocationChip loc={loc} sites={data.sites} onClear={clear} className="absolute bottom-12 left-2" />}

      {!compact && anyFakeBearing && (
        <p className="pointer-events-none absolute left-2 top-2 max-w-[70%] rounded-md bg-background/85 px-2 py-1 text-[11px] text-muted-foreground">
          Distances are true; direction is not shown to protect privacy (dashed pins).
        </p>
      )}

      {!compact && selected && selectedPin && (
        <PunchCard
          person={selected.person}
          onClose={() => onSelect(null)}
          onOpen={onOpenPerson ? () => onOpenPerson(selected.person.user.id) : undefined}
          className="absolute z-10"
          style={cardPosition(selectedPin.screen, w, h)}
        />
      )}
    </div>
  );
}

/** Next to the pin, flipped to stay inside the box. */
function cardPosition(p: XY, w: number, h: number): CSSProperties {
  const left = p.x + 16 + 256 > w ? Math.max(8, p.x - 16 - 256) : p.x + 16;
  const top = Math.max(8, Math.min(p.y - 40, h - 170));
  return { left, top };
}

export function LocateButton({ loc, onLocate }: Readonly<{ loc: MyLocation; onLocate: () => void }>) {
  const busy = loc.status === "locating";
  return (
    <MapButton label="My location" onClick={onLocate}>
      {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <LocateFixed className={cn("h-4 w-4", loc.status === "ok" && "text-blue-600")} aria-hidden="true" />}
    </MapButton>
  );
}

/** What the viewer's own position means against the sites, or why it could not be found. Browser-only. */
export function LocationChip({ loc, sites, onClear, className }: Readonly<{ loc: MyLocation; sites: readonly PunchMapSite[]; onClear: () => void; className?: string }>) {
  if (loc.status === "idle" || loc.status === "locating") return null;
  const rel = loc.status === "ok" ? nearestSite({ lat: loc.lat, lng: loc.lng }, sites) : null;
  const ok = loc.status === "ok";
  let text: ReactNode = loc.status === "error" ? loc.message : null;
  if (ok && rel) text = <span className={rel.inside ? "font-medium text-emerald-700 dark:text-emerald-300" : "font-medium"}>{relationText(rel)}</span>;
  else if (ok) text = "Position found, but there are no work sites to compare with.";
  return (
    <div role="status" className={cn("z-[1000] flex max-w-[75%] items-start gap-2 rounded-lg border border-border bg-background/95 px-2.5 py-1.5 text-xs shadow-sm", className)}>
      <span className={cn("min-w-0", !ok && "text-red-700 dark:text-red-300")}>
        {text}
        {ok && <span className="block text-[10px] text-muted-foreground">±{distanceText(loc.accuracyM)} · stays in this browser, never sent or saved</span>}
      </span>
      <button type="button" onClick={onClear} aria-label="Clear my location" className="focus-ring -m-0.5 shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground">
        <X className="h-3 w-3" aria-hidden="true" />
      </button>
    </div>
  );
}

export function MapButton({ label, onClick, children }: Readonly<{ label: string; onClick: () => void; children: ReactNode }>) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} className="focus-ring grid h-8 w-8 place-items-center rounded-md border border-border bg-background/95 text-foreground shadow-sm hover:bg-muted">
      {children}
    </button>
  );
}

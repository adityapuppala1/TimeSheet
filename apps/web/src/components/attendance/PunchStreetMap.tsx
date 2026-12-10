/**
 * The opt-in street-map renderer for Attendance → Team → Map. Lazy-loaded by PunchMap.tsx, so Leaflet
 * and its stylesheet are only fetched when a super admin has switched the street map on AND opens it.
 *
 * Tiles load from the configured template (OpenStreetMap by default) — the only external requests
 * the map ever makes, and only from here. The web server's CSP must allow that host as img-src
 * (CSP_IMG_SRC, apps/web/nginx.conf.template). No marker images: pins are vector circles, so nothing
 * else is fetched. The attribution Leaflet renders as HTML is escaped first.
 */
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { Crosshair, Maximize2, Minimize2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { distanceText, fanOut, haversineM, nearestSite, placeText, ringEdgePoint } from "../../lib/punch-map";
import { useMyLocation } from "../../lib/use-my-location";
import { cn } from "../../lib/utils";
import { fileUrl } from "../../services/api";
import type { PunchMapPerson } from "../../services/attendance-api";
import { initialsFor } from "../../lib/identity-colors";
import { LocateButton, LocationChip, MAP_STATUS, MapButton, PunchCard, type PunchMapProps } from "./PunchMap";

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The OSM licence asks for a link to its copyright page; any other attribution is shown as given. */
export function attributionHtml(text: string, tileUrl: string): string {
  const safe = escapeHtml(text);
  return tileUrl.includes("openstreetmap.org") ? `<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">${safe}</a>` : safe;
}

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** The avatar pin: photo or initials inside a status-coloured ring, with the status glyph as a badge. */
function pinIcon(p: PunchMapPerson, compact: boolean | undefined): L.DivIcon {
  const meta = MAP_STATUS[p.status];
  const size = compact ? 28 : 40;
  const src = fileUrl(p.user.avatarUrl);
  const initials = `<span class="pm-initials">${escapeHtml(initialsFor(p.user.name))}</span>`;
  const photo = `<img src="${escapeHtml(src ?? "")}" alt="" draggable="false" />`;
  const face = src ? photo : initials;
  return L.divIcon({
    className: "pm-pin-wrap",
    html: `<div class="pm-pin" style="--pm-ring:${meta.hex};width:${size}px;height:${size}px">${face}<span class="pm-badge" style="background:${meta.hex}">${meta.glyph}</span></div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2]
  });
}

export default function PunchStreetMap({
  data,
  people,
  selectedId,
  onSelect,
  siteIds,
  height,
  compact,
  onOpenPerson,
  focus,
  streetMap
}: Readonly<PunchMapProps & { streetMap: { tileUrl: string; attribution: string } }>) {
  const wrap = useRef<HTMLDivElement>(null);
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const overlay = useRef<L.LayerGroup | null>(null);
  const markers = useRef(new Map<string, L.Marker>());
  const truePos = useRef(new Map<string, L.LatLng>());
  const gapLines = useRef(new Map<string, L.Polyline>());
  const fitBoundsRef = useRef<L.LatLngBounds | null>(null);
  const popup = useRef<L.Popup | null>(null);
  const quiet = useRef(false);
  const [popupEl] = useState(() => document.createElement("div"));
  const [full, setFull] = useState(false);
  const [ready, setReady] = useState(0);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const selectedRef = useRef(selectedId);
  selectedRef.current = selectedId;
  const { loc, locate, clear } = useMyLocation();

  useEffect(() => {
    if (!el.current) return;
    const m = L.map(el.current, { zoomControl: !compact, attributionControl: true, scrollWheelZoom: !compact, dragging: !compact, zoomSnap: 0.5 });
    L.tileLayer(streetMap.tileUrl, { maxZoom: 19, attribution: attributionHtml(streetMap.attribution, streetMap.tileUrl), subdomains: "abc" }).addTo(m);
    layer.current = L.layerGroup().addTo(m);
    overlay.current = L.layerGroup().addTo(m);
    const p = L.popup({ closeButton: false, className: "pm-popup", minWidth: 256, maxWidth: 260, offset: [0, -22], autoPanPadding: [24, 24] }).setContent(popupEl);
    popup.current = p;
    m.on("click", () => onSelectRef.current(null));
    m.on("popupclose", (e) => {
      if (e.popup === p && !quiet.current) onSelectRef.current(null);
    });
    map.current = m;
    setReady((n) => n + 1);
    return () => {
      m.remove();
      map.current = null;
      popup.current = null;
    };
  }, [streetMap.tileUrl, streetMap.attribution, compact, popupEl]);

  // Draw sites and people. Pins fan out when they overlap on screen, and again after every zoom.
  // eslint-disable-next-line sonarjs/cognitive-complexity -- one imperative Leaflet draw pass; splitting it would only scatter the shared refs
  useEffect(() => {
    const m = map.current;
    const g = layer.current;
    if (!m || !g) return;
    g.clearLayers();
    markers.current.clear();
    truePos.current.clear();
    gapLines.current.clear();
    const bounds = L.latLngBounds([]);
    drawSites(g, bounds, data.sites, siteIds, compact);
    const located = people.filter((p) => p.position);
    // Far outliers (another city) stay on the map but are not framed, or the sites shrink to a dot.
    const centre = bounds.isValid() ? bounds.getCenter() : null;
    const half = centre ? haversineM({ lat: centre.lat, lng: centre.lng }, { lat: bounds.getNorth(), lng: bounds.getEast() }) : 0;
    const reach = Math.max(600, half * 3);
    for (const p of located) {
      const ll = L.latLng(p.position!.lat, p.position!.lng);
      truePos.current.set(p.user.id, ll);
      const site = p.site && data.sites.find((s) => s.id === p.site!.id);
      if (site && !compact && (p.status === "OUTSIDE" || p.status === "NEAR")) {
        const edge = ringEdgePoint(site, p.position!);
        const line = L.polyline([[edge.lat, edge.lng], ll], { color: MAP_STATUS[p.status].hex, weight: 2, opacity: 0.6, dashArray: "5 5", interactive: false }).addTo(g);
        gapLines.current.set(p.user.id, line);
      }
      const marker = L.marker(ll, { icon: pinIcon(p, compact), title: "", alt: `${p.user.name}: ${placeText(p)}`, keyboard: !compact, riseOnHover: true });
      const away = p.distanceM == null ? "" : " · " + distanceText(p.distanceM) + " from centre";
      const title = p.user.jobTitle ? '<br><span style="font-weight:400;opacity:0.8">' + escapeHtml(p.user.jobTitle) + "</span>" : "";
      marker.bindTooltip("<strong>" + escapeHtml(p.user.name) + "</strong>" + title + "<br>" + MAP_STATUS[p.status].label + away, { direction: "top", offset: [0, compact ? -12 : -20], className: "punch-map-tip" });
      marker.on("click", (e) => {
        L.DomEvent.stopPropagation(e);
        onSelectRef.current(p.user.id);
      });
      marker.addTo(g);
      markers.current.set(p.user.id, marker);
      const framed = !siteIds?.length || (p.site != null && siteIds.includes(p.site.id));
      if (framed && (!centre || haversineM({ lat: centre.lat, lng: centre.lng }, p.position!) <= reach)) bounds.extend(ll);
    }
    const spread = () => {
      overlay.current?.clearLayers();
      if (compact) return;
      const items = located.map((p) => {
        const pt = m.latLngToLayerPoint(truePos.current.get(p.user.id)!);
        return { id: p.user.id, x: pt.x, y: pt.y };
      });
      const offsets = fanOut(items, 34);
      for (const it of items) {
        const o = offsets.get(it.id);
        const marker = markers.current.get(it.id);
        const real = truePos.current.get(it.id);
        if (!marker || !real) continue;
        if (!o) {
          marker.setLatLng(real);
          continue;
        }
        marker.setLatLng(m.layerPointToLatLng([it.x + o.x, it.y + o.y]));
        L.polyline([real, marker.getLatLng()], { color: "#64748b", weight: 1, opacity: 0.7, interactive: false }).addTo(overlay.current!);
        L.circleMarker(real, { radius: 2.5, color: "#64748b", weight: 1, fillOpacity: 1, interactive: false }).addTo(overlay.current!);
      }
    };
    fitBoundsRef.current = bounds.isValid() ? bounds : null;
    if (bounds.isValid()) m.fitBounds(bounds, { padding: [48, 48], maxZoom: 17, animate: false });
    else m.setView([0, 0], 2);
    const spreadAndFollow = () => {
      spread();
      const sel = selectedRef.current ? markers.current.get(selectedRef.current) : undefined;
      if (sel && popup.current && m.hasLayer(popup.current)) popup.current.setLatLng(sel.getLatLng());
    };
    spreadAndFollow();
    m.on("moveend", spreadAndFollow);
    return () => {
      m.off("moveend", spreadAndFollow);
    };
  }, [data.sites, people, siteIds, compact, ready]);

  // The selected pin: highlighted and pulsing, its distance line labelled, its popup open.
  // eslint-disable-next-line sonarjs/cognitive-complexity -- one imperative Leaflet sync of the selection
  useEffect(() => {
    const m = map.current;
    for (const [id, marker] of markers.current) marker.getElement()?.classList.toggle("pm-selected", id === selectedId);
    for (const [id, line] of gapLines.current) {
      const sel = id === selectedId;
      line.setStyle({ weight: sel ? 3 : 2, opacity: sel ? 1 : 0.6 });
      line.unbindTooltip();
      const p = sel ? people.find((x) => x.user.id === id) : undefined;
      if (p?.outsideByM != null) line.bindTooltip(`${distanceText(p.outsideByM)} outside`, { permanent: true, direction: "center", className: "punch-map-tip" });
    }
    const marker = selectedId ? markers.current.get(selectedId) : undefined;
    if (!m || compact) return;
    if (marker && popup.current) {
      marker.setZIndexOffset(1000);
      popup.current.setLatLng(marker.getLatLng());
      if (!m.hasLayer(popup.current)) popup.current.openOn(m);
      else popup.current.update();
    } else if (popup.current && m.hasLayer(popup.current)) {
      quiet.current = true;
      m.closePopup(popup.current);
      quiet.current = false;
    }
    return () => {
      marker?.setZIndexOffset(0);
    };
  }, [selectedId, people, compact, ready]);

  // A click on a name in the list zooms to that person (flies, or jumps under reduced motion).
  const focusNonce = focus?.nonce;
  useEffect(() => {
    const m = map.current;
    const ll = focus ? truePos.current.get(focus.id) : undefined;
    if (!m || !ll || compact) return;
    const target = markers.current.get(focus!.id)?.getLatLng() ?? ll;
    const zoom = Math.max(m.getZoom(), 17);
    if (reducedMotion()) m.setView(target, zoom, { animate: false });
    else m.flyTo(target, zoom, { duration: 0.9 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusNonce]);

  // The viewer's own position: a blue dot, the accuracy circle, and a line to the nearest ring if outside.
  useEffect(() => {
    const m = map.current;
    const o = overlay.current;
    if (!m || !o || loc.status !== "ok") return;
    const here = L.latLng(loc.lat, loc.lng);
    const group = L.layerGroup().addTo(m);
    L.circle(here, { radius: loc.accuracyM, color: "#2563eb", weight: 1, opacity: 0.5, fillOpacity: 0.12, interactive: false }).addTo(group);
    L.circleMarker(here, { radius: 8, color: "#ffffff", weight: 3, fillColor: "#2563eb", fillOpacity: 1, interactive: false }).bindTooltip("You are here", { direction: "top" }).addTo(group);
    const rel = nearestSite({ lat: loc.lat, lng: loc.lng }, data.sites);
    const extent = L.latLngBounds([here]).extend(here.toBounds(Math.max(loc.accuracyM, 30) * 2));
    if (rel) {
      extent.extend(L.latLng(rel.site.latitude, rel.site.longitude).toBounds(rel.site.radiusM * 2));
      if (!rel.inside) {
        const edge = ringEdgePoint(rel.site, { lat: loc.lat, lng: loc.lng });
        L.polyline([[edge.lat, edge.lng], here], { color: "#2563eb", weight: 2, dashArray: "5 5", interactive: false }).addTo(group);
      }
    }
    m.fitBounds(extent, { padding: [56, 56], maxZoom: 18, animate: !reducedMotion() });
    return () => {
      group.remove();
    };
  }, [loc, data.sites, ready]);

  // Fullscreen is a CSS overlay (no Fullscreen API prompt); Escape leaves it.
  useEffect(() => {
    map.current?.invalidateSize();
    if (!full) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setFull(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [full]);

  const selected: PunchMapPerson | undefined = useMemo(() => (selectedId ? people.find((p) => p.user.id === selectedId) : undefined), [people, selectedId]);
  const fit = () => {
    const b = fitBoundsRef.current;
    if (b && map.current) map.current.fitBounds(b, { padding: [48, 48], maxZoom: 17, animate: !reducedMotion() });
  };
  return (
    <div ref={wrap} className={cn("relative isolate w-full min-w-0 overflow-hidden border-border", full ? "fixed inset-0 z-50 rounded-none bg-background" : "rounded-xl border")} style={full ? undefined : { height }}>
      <div ref={el} className="h-full w-full" aria-label="Street map of punch locations" role="region" />
      {!compact && (
        <div className="absolute right-2 top-2 z-[1000] grid gap-1">
          <MapButton label="Fit everyone" onClick={fit}><Crosshair className="h-4 w-4" aria-hidden="true" /></MapButton>
          <LocateButton loc={loc} onLocate={locate} />
          <MapButton label={full ? "Exit full screen" : "Full screen"} onClick={() => setFull((f) => !f)}>
            {full ? <Minimize2 className="h-4 w-4" aria-hidden="true" /> : <Maximize2 className="h-4 w-4" aria-hidden="true" />}
          </MapButton>
        </div>
      )}
      {!compact && <LocationChip loc={loc} sites={data.sites} onClear={clear} className="absolute bottom-7 left-2" />}
      {!compact && selected && createPortal(<PunchCard person={selected} onClose={() => onSelect(null)} onOpen={onOpenPerson ? () => onOpenPerson(selected.user.id) : undefined} className="w-[256px] border-0 shadow-none" />, popupEl)}
    </div>
  );
}

function drawSites(g: L.LayerGroup, bounds: L.LatLngBounds, sites: PunchMapProps["data"]["sites"], siteIds: string[] | undefined, compact: boolean | undefined) {
  for (const s of sites) {
    const dim = Boolean(siteIds?.length) && !siteIds!.includes(s.id);
        L.circle([s.latitude, s.longitude], { radius: s.radiusM, color: "#059669", weight: 3, opacity: dim ? 0.3 : 0.9, fillColor: "#10b981", fillOpacity: dim ? 0.05 : 0.18, interactive: false })
      .bindTooltip(`${escapeHtml(s.name)} · ${distanceText(s.radiusM)}`, { permanent: !compact, direction: "top", className: "punch-map-tip" })
      .addTo(g);
    if (!dim) bounds.extend(L.latLng(s.latitude, s.longitude).toBounds(s.radiusM * 2));
  }
}


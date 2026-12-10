import { describe, expect, it } from "vitest";
import {
  byDistanceDesc,
  centroid,
  clampToRect,
  boundsAround,
  distanceText,
  fanOut,
  haversineM,
  nearestSite,
  relationText,
  ringEdgePoint,
  fitBounds,
  fitView,
  hashAngle,
  MIN_HALF_EXTENT_M,
  placeAll,
  placeText,
  project,
  scaleBar,
  toMetres,
  toScreen,
  zoomAt
} from "../../src/lib/punch-map";
import { tileUrlProblem } from "../../src/lib/tile-url";
import type { PunchMapPerson, PunchMapSite } from "../../src/services/attendance-api";

const HQ: PunchMapSite = { id: "hq", name: "HQ", latitude: 12.9758, longitude: 77.605, radiusM: 150 };
const STUDIO: PunchMapSite = { id: "st", name: "Studio", latitude: 12.9352, longitude: 77.6245, radiusM: 100 };

function person(id: string, over: Partial<PunchMapPerson> = {}): PunchMapPerson {
  return { user: { id, name: id, avatarUrl: null }, punch: null, status: "INSIDE", site: { id: "hq", name: "HQ" }, distanceM: 10, outsideByM: 0, accuracyM: 10, homeSite: null, ...over };
}

describe("project", () => {
  it("is zero at the origin and ~111 km per degree north", () => {
    expect(project({ lat: 10, lng: 20 }, { lat: 10, lng: 20 })).toEqual({ x: 0, y: 0 });
    expect(project({ lat: 0, lng: 0 }, { lat: 1, lng: 0 }).y).toBeCloseTo(111_195, -1);
  });
  it("shrinks east-west metres with latitude and wraps the antimeridian", () => {
    expect(project({ lat: 60, lng: 0 }, { lat: 60, lng: 1 }).x).toBeCloseTo(111_195 / 2, -1);
    expect(project({ lat: 0, lng: 179.999 }, { lat: 0, lng: -179.999 }).x).toBeGreaterThan(0);
    expect(project({ lat: 0, lng: 179.999 }, { lat: 0, lng: -179.999 }).x).toBeLessThan(300);
  });
});

describe("centroid and placement", () => {
  it("averages the sites", () => {
    const c = centroid([HQ, STUDIO]);
    expect(c.lat).toBeCloseTo((HQ.latitude + STUDIO.latitude) / 2, 6);
  });
  it("places a coordinate-less person at their true distance from the site, on a stable bearing", () => {
    const { sites, people } = placeAll([HQ], [person("a", { distanceM: 320 })]);
    const d = Math.hypot(people[0].xy.x - sites[0].xy.x, people[0].xy.y - sites[0].xy.y);
    expect(d).toBeCloseTo(320, 6);
    expect(people[0].trueBearing).toBe(false);
    expect(hashAngle("a")).toBe(hashAngle("a"));
    expect(hashAngle("a")).not.toBe(hashAngle("b"));
  });
  it("uses the real position when the viewer has it, and skips people with no location", () => {
    const { people } = placeAll([HQ], [person("a", { position: { lat: HQ.latitude, lng: HQ.longitude } }), person("b", { status: "NO_LOCATION", site: null, distanceM: null })]);
    expect(people).toHaveLength(1);
    expect(people[0].trueBearing).toBe(true);
  });
});

describe("auto-fit", () => {
  it("frames all sites with their radii, at least the minimum extent", () => {
    const placed = placeAll([HQ, STUDIO], []);
    const b = fitBounds(placed.sites, []);
    for (const s of placed.sites) {
      expect(b.minX).toBeLessThanOrEqual(s.xy.x - s.radiusM);
      expect(b.maxY).toBeGreaterThanOrEqual(s.xy.y + s.radiusM);
    }
    const one = fitBounds(placeAll([HQ], []).sites, []);
    expect(one.maxX - one.minX).toBeGreaterThanOrEqual(2 * MIN_HALF_EXTENT_M);
  });
  it("leaves a far outlier out of the frame", () => {
    const placed = placeAll([HQ], [person("near", { distanceM: 300 }), person("far", { distanceM: 38_000, status: "OUTSIDE" })]);
    const b = fitBounds(placed.sites, placed.people);
    const far = placed.people.find((p) => p.person.user.id === "far")!;
    expect(Math.max(Math.abs(far.xy.x), Math.abs(far.xy.y))).toBeGreaterThan(b.maxX);
    const near = placed.people.find((p) => p.person.user.id === "near")!;
    expect(near.xy.x).toBeGreaterThanOrEqual(b.minX);
    expect(near.xy.x).toBeLessThanOrEqual(b.maxX);
  });
  it("fitView puts the bounds inside the padded box and round-trips screen ↔ metres", () => {
    const v = fitView({ minX: -500, maxX: 500, minY: -250, maxY: 250 }, 800, 400, 20);
    expect(v.scale).toBeCloseTo(Math.min(760 / 1000, 360 / 500), 9);
    const s = toScreen({ x: 123, y: -45 }, v, 800, 400);
    const m = toMetres(s, v, 800, 400);
    expect(m.x).toBeCloseTo(123, 9);
    expect(m.y).toBeCloseTo(-45, 9);
    expect(toScreen({ x: 0, y: 100 }, v, 800, 400).y).toBeLessThan(200); // north is up
  });
  it("zoomAt keeps the point under the cursor fixed", () => {
    const v = { cx: 0, cy: 0, scale: 1 };
    const at = { x: 600, y: 100 };
    const before = toMetres(at, v, 800, 400);
    const after = toMetres(at, zoomAt(v, 2, at, 800, 400), 800, 400);
    expect(after.x).toBeCloseTo(before.x, 9);
    expect(after.y).toBeCloseTo(before.y, 9);
  });
});

describe("clampToRect", () => {
  it("leaves inside points alone and pulls outside ones onto the edge along their ray", () => {
    expect(clampToRect({ x: 100, y: 100 }, 400, 200, 10)).toEqual({ xy: { x: 100, y: 100 }, clamped: false });
    const c = clampToRect({ x: 5_200, y: 100 }, 400, 200, 10);
    expect(c.clamped).toBe(true);
    expect(c.xy.x).toBeCloseTo(390, 6);
    expect(c.xy.y).toBeCloseTo(100, 6);
  });
});

describe("scale bar and words", () => {
  it("picks a round 1-2-5 length near the target width", () => {
    const b = scaleBar(0.5, 100); // 200 m fits in 100 px
    expect(b.metres).toBe(200);
    expect(b.px).toBe(100);
    expect(scaleBar(0.01, 100).label).toBe("10 km");
  });
  it("formats distances", () => {
    expect(distanceText(45)).toBe("45 m");
    expect(distanceText(1_200)).toBe("1.2 km");
    expect(distanceText(2_000)).toBe("2 km");
    expect(distanceText(38_000)).toBe("38 km");
  });
  it("says where someone was", () => {
    expect(placeText({ status: "OUTSIDE", site: { id: "hq", name: "Head Office" }, distanceM: 470, outsideByM: 320 })).toBe("320 m outside Head Office");
    expect(placeText({ status: "INSIDE", site: { id: "hq", name: "Head Office" }, distanceM: 45, outsideByM: 0 })).toBe("Inside Head Office, 45 m from centre");
    expect(placeText({ status: "NO_LOCATION", site: null, distanceM: null, outsideByM: null })).toBe("No location for this punch");
  });
  it("sorts furthest first, no-distance last", () => {
    const list = [person("a", { distanceM: 10 }), person("b", { distanceM: null }), person("c", { distanceM: 900 })].sort(byDistanceDesc);
    expect(list.map((p) => p.user.id)).toEqual(["c", "a", "b"]);
  });
});

describe("tileUrlProblem (web mirror)", () => {
  it("accepts OSM and refuses http, credentials and missing placeholders", () => {
    expect(tileUrlProblem("https://tile.openstreetmap.org/{z}/{x}/{y}.png")).toBeNull();
    // eslint-disable-next-line sonarjs/no-clear-text-protocols -- the test proves an http:// template is REFUSED
    expect(tileUrlProblem("http://tile.openstreetmap.org/{z}/{x}/{y}.png")).toMatch(/https/);
    expect(tileUrlProblem("https://a:b@t.example.com/{z}/{x}/{y}.png")).toMatch(/user name/);
    expect(tileUrlProblem("https://t.example.com/{z}/{y}.png")).toMatch(/\{x\}/);
  });
});

describe("locate-me and fan-out maths", () => {
  it("haversine matches the planar projection over a site's span", () => {
    const a = { lat: HQ.latitude, lng: HQ.longitude };
    const b = { lat: HQ.latitude + 0.001, lng: HQ.longitude };
    expect(haversineM(a, b)).toBeGreaterThan(110);
    expect(haversineM(a, b)).toBeLessThan(112);
    expect(haversineM(a, a)).toBe(0);
  });

  it("nearestSite picks by ring edge and reports inside/outside", () => {
    const inside = nearestSite({ lat: HQ.latitude + 0.0005, lng: HQ.longitude }, [STUDIO, HQ]);
    expect(inside?.site.id).toBe("hq");
    expect(inside?.inside).toBe(true);
    expect(inside?.outsideByM).toBe(0);
    const out = nearestSite({ lat: HQ.latitude + 0.003, lng: HQ.longitude }, [HQ, STUDIO]);
    expect(out?.site.id).toBe("hq");
    expect(out?.inside).toBe(false);
    expect(out!.outsideByM).toBeCloseTo(out!.distanceM - 150, 5);
    expect(nearestSite({ lat: 0, lng: 0 }, [])).toBeNull();
  });

  it("relationText says it plainly", () => {
    expect(relationText(nearestSite({ lat: HQ.latitude, lng: HQ.longitude }, [HQ])!)).toBe("You are inside HQ, 0 m from centre");
    expect(relationText(nearestSite({ lat: HQ.latitude + 0.003, lng: HQ.longitude }, [HQ])!)).toMatch(/^You are \d+ m outside HQ$/);
  });

  it("ringEdgePoint lies on the ring, toward the point", () => {
    const edge = ringEdgePoint(HQ, { lat: HQ.latitude + 0.01, lng: HQ.longitude + 0.01 });
    expect(haversineM({ lat: HQ.latitude, lng: HQ.longitude }, edge)).toBeCloseTo(150, 0);
    expect(edge.lat).toBeGreaterThan(HQ.latitude);
    expect(edge.lng).toBeGreaterThan(HQ.longitude);
    expect(ringEdgePoint(HQ, { lat: HQ.latitude, lng: HQ.longitude }).lat).toBeGreaterThan(HQ.latitude);
  });

  it("fanOut leaves loners alone and spreads overlapping pins apart", () => {
    const out = fanOut([
      { id: "a", x: 100, y: 100 },
      { id: "b", x: 102, y: 101 },
      { id: "c", x: 99, y: 100 },
      { id: "far", x: 400, y: 400 }
    ]);
    expect(out.has("far")).toBe(false);
    const pos = ["a", "b", "c"].map((id) => {
      const o = out.get(id)!;
      const base = { a: [100, 100], b: [102, 101], c: [99, 100] }[id]!;
      return { x: base[0] + o.x, y: base[1] + o.y };
    });
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) expect(Math.hypot(pos[i].x - pos[j].x, pos[i].y - pos[j].y)).toBeGreaterThan(20);
  });

  it("fanOut is deterministic regardless of input order", () => {
    const items = [
      { id: "b", x: 10, y: 10 },
      { id: "a", x: 11, y: 10 }
    ];
    expect([...fanOut(items)]).toEqual([...fanOut([...items].reverse())]);
  });

  it("boundsAround holds every point with its radius and never collapses", () => {
    const b = boundsAround([{ xy: { x: 0, y: 0 }, r: 10 }, { xy: { x: 500, y: 0 }, r: 150 }]);
    expect(b.maxX).toBeGreaterThanOrEqual(650);
    expect(b.minX).toBeLessThanOrEqual(-10);
    const tiny = boundsAround([{ xy: { x: 0, y: 0 }, r: 1 }]);
    expect(tiny.maxX - tiny.minX).toBeGreaterThanOrEqual(80);
  });
});

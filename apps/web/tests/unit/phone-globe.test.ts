// @vitest-environment jsdom
/** The phone design's globe draws the land and no demo site of the landing page, and turns by itself for five seconds at the most. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { TURNS_FOR_MS } from "../../src/components/phone/globe/GlobeCanvas";
import { drawEarth, markDaylight, newDaylight } from "../../src/components/marketing/landing/globe-earth";
import { DEMO_SITES } from "../../src/components/marketing/landing/globe-engine";

const source = (name: string) => readFileSync(resolve(__dirname, "../../src/components/phone/globe", name), "utf8");

describe("the phone globe", () => {
  it("has no demo cities, head counts or labels", () => {
    const written: string[] = [];
    const ctx = new Proxy({}, {
      get: (_t, key) => (key === "createRadialGradient" ? () => ({ addColorStop() {} }) : (...args: unknown[]) => written.push(`${String(key)} ${args.join(" ")}`)),
      set: () => true
    }) as unknown as CanvasRenderingContext2D;
    const lit = newDaylight();
    markDaylight(lit);
    drawEarth(ctx, { width: 200, radius: 96, yaw: 0, pitch: 0.32 }, { tone: () => "", primary: "", ink: "", dim: "", sphereLight: "", sphereDark: "", rim: "", grid: "", nowLine: "", arc: "", arcOn: "", pulse: "", label: "" }, lit);
    expect(written.some((w) => w.startsWith("fillText"))).toBe(false);
    expect(written.filter((w) => w.startsWith("fillRect")).length).toBeGreaterThan(200);
    // By day and by night.
    expect(new Set(lit)).toEqual(new Set([0, 1]));
    for (const site of DEMO_SITES) expect(source("GlobeCanvas.tsx") + source("PhoneGlobe.tsx")).not.toContain(site.name);
    expect(source("GlobeCanvas.tsx")).not.toContain("globe-engine");
  });

  it("does not play for longer than five seconds", () => {
    expect(TURNS_FOR_MS).toBeLessThanOrEqual(5000);
  });

  it("is loaded on its own", () => {
    expect(source("PhoneGlobe.tsx")).toContain('import("./GlobeCanvas")');
    expect(source("PhoneGlobe.tsx")).not.toMatch(/from "\.\/GlobeCanvas"|globe-earth/);
  });
});

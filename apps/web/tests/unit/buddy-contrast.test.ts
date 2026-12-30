/** Links, mentions, the "New messages" line and initials in Buddy Chat reach 4.5:1 with every accent, in both themes. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ACCENT_PALETTES } from "@timesheet/shared";

const css = readFileSync(join(__dirname, "../../src/index.css"), "utf8");
type Rgb = number[];
const rgb = (hsl: string): Rgb => {
  const [h, s, l] = hsl.replace(/%/g, "").trim().split(/\s+/).map(Number);
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  return [0, 8, 4].map((n) => {
    const k = (n + h / 30) % 12;
    return l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  });
};
const mix = (a: Rgb, b: Rgb, share: number) => a.map((x, i) => x * share + b[i] * (1 - share));
const light = (c: Rgb) => c.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a: Rgb, b: Rgb) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);
/** The first value of a token is the light one, the second the dark one. */
const token = (name: string, dark: boolean) => rgb([...css.matchAll(new RegExp(`^\\s*--${name}:\\s*([\\d.]+ [\\d.]+% [\\d.]+%)`, "gm"))][dark ? 1 : 0][1]);
const share = Number(/--buddy-ink: color-mix\(in srgb, hsl\(var\(--primary\)\) (\d+)%/.exec(css)?.[1] ?? 100) / 100;

describe("--buddy-ink", () => {
  for (const [name, accent] of Object.entries(ACCENT_PALETTES)) {
    for (const theme of ["light", "dark"] as const) {
      it(`${name}, ${theme}`, () => {
        const dark = theme === "dark";
        const primary = rgb(accent[theme].primary);
        const ink = mix(primary, token("foreground", dark), share);
        const page = token("background", dark);
        const card = token("card", dark);
        const own = mix(primary, page, 0.1);
        const mentioned = mix(token("warning", dark), page, 0.1);
        // The page, another's bubble, your own, one that mentions you; and the tint behind a mention or initials on top of each.
        const plain = [page, card, own, mentioned];
        for (const under of [...plain, ...plain.map((p) => mix(primary, p, 0.1)), mix(primary, mix(primary, card, 0.1), 0.1)]) expect(contrast(ink, under)).toBeGreaterThanOrEqual(4.5);
      });
    }
  }
});

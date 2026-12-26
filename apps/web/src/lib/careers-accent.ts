/**
 * The careers page's own colour ("#rrggbb"). The button and tile are filled with it as given, with text that reads on
 * it; links use it darkened or lightened until they read (4.5:1) on the light or dark page.
 */
import type { CSSProperties } from "react";

/** The app's teal (--primary in the light theme), where a colour input needs a value. */
export const DEFAULT_ACCENT = "#0e7f8b";
/** The least forgiving surface of each theme: the light page, and the dark card. */
export const LIGHT_SURFACE = "#f8fafb";
export const DARK_SURFACE = "#161a26";
const MIN_CONTRAST = 4.5;

type Rgb = [number, number, number];
const rgb = (hex: string): Rgb => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)) as Rgb;
const hex = (value: Rgb) => `#${value.map((c) => Math.round(c).toString(16).padStart(2, "0")).join("")}`;

function luminance(colour: string): number {
  const [r, g, b] = rgb(colour).map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/** White or dark text on a fill of this colour. Black is the last resort for the few mid tones neither passes on. */
export function textOn(fill: string): string {
  return ["#ffffff", "#0b1220"].find((text) => contrast(text, fill) >= MIN_CONTRAST) ?? "#000000";
}

/** The colour itself when it reads on the surface; else the nearest step towards black or white that does. */
export function readableOn(colour: string, surface: string): string {
  const towards = luminance(surface) > 0.5 ? 0 : 255;
  for (let step = 0; step < 20; step++) {
    const mixed = hex(rgb(colour).map((c) => c + (towards - c) * (step / 20)) as Rgb);
    if (contrast(mixed, surface) >= MIN_CONTRAST) return mixed;
  }
  return hex([towards, towards, towards]);
}

/** Text in the accent, or the app's primary where there is none. */
export const ACCENT_TEXT_CLASS = "text-[var(--accent-link,var(--color-primary))] dark:text-[var(--accent-link-dark,var(--color-primary))]";
/** Repoints the app's primary fill and focus ring at the accent, for everything inside. */
const ACCENT_SCOPE_CLASS = "[--color-primary:var(--accent-fill)] [--color-primary-foreground:var(--accent-on)] [--color-ring:var(--accent-link)] dark:[--color-ring:var(--accent-link-dark)]";

/** Spread onto the element that should take the colour. null, "" or anything else that is not a colour: nothing. */
export function accentScope(accent: string | null | undefined): { className: string; style?: CSSProperties } {
  if (!accent || !/^#[0-9a-fA-F]{6}$/.test(accent)) return { className: "" };
  const style = { "--accent-fill": accent, "--accent-on": textOn(accent), "--accent-link": readableOn(accent, LIGHT_SURFACE), "--accent-link-dark": readableOn(accent, DARK_SURFACE) };
  return { className: ACCENT_SCOPE_CLASS, style: style as CSSProperties };
}

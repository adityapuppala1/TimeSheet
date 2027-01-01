/**
 * The sky of the phone Home as plain figures: its colours by the hour, where the sun stands and which festival a holiday is.
 * No React, so the contrast of the text is measured over the whole day (tests/unit/phone-home-sky.test.ts).
 */
import type { PhoneLook } from "@timesheet/shared";

/** Four colours from the top of the sky to the nearest hill. All text of the head may stand on any of them. */
export type SkyColours = readonly [string, string, string, string];

export interface Sky {
  colours: SkyColours;
  ink: string;
  soft: string;
  work: string;
  now: string;
  /** A light sky takes dark ink. */
  light: boolean;
  night: boolean;
}

type Key = readonly [hour: number, colours: SkyColours];

/*
 * Day and evening are apart on purpose: a blend of a light and a dark sky would carry neither dark nor white text. Colours that stand
 * opposite each other are never blended either, that goes through grey or green: between peach and blue the sky is a pale haze, over golden hills.
 */
const PEACH: SkyColours = ["#ffe2bd", "#ffc79d", "#f29b7c", "#e596a8"];
const CREAM: SkyColours = ["#fff0cf", "#ffe6b8", "#fbcf7e", "#dccb78"];
const HAZE: SkyColours = ["#eaf5fa", "#e6f2f6", "#c5da90", "#93cc92"];
const NOON: SkyColours = ["#b9e3ff", "#bce2ff", "#8fd6a8", "#6cc4a0"];
const CLASSIC_DAY: readonly Key[] = [
  [6, ["#ffd9b0", "#ffb48f", "#ee8a72", "#e18ba0"]],
  [10, PEACH],
  [10.75, CREAM],
  [11.25, HAZE],
  [12, NOON],
  [15, NOON],
  [15.75, HAZE],
  [16.25, CREAM],
  [17, ["#ffdcae", "#ffbd8c", "#f08c66", "#e18ba0"]],
  [18, ["#ffc08f", "#ffa184", "#e98a7c", "#d88aae"]]
];
const CLASSIC_EVENING: readonly Key[] = [
  [18, ["#6a2f63", "#5c2a60", "#452457", "#2f1d4a"]],
  [20, ["#1b2a52", "#263562", "#1f2b52", "#131c38"]]
];
const CLASSIC_DARK: readonly Key[] = [
  [6, ["#1a3866", "#24365f", "#342a5e", "#261c48"]],
  [13, ["#1a4a70", "#1d4466", "#1c3a66", "#152850"]],
  [18, ["#3d2552", "#34204c", "#2a1a4a", "#1a1238"]],
  [20, ["#132041", "#172449", "#121b3c", "#0c1328"]]
];
const PROFESSIONAL: readonly Key[] = [
  [7, ["#0b3f49", "#0a3740", "#083039", "#06282f"]],
  [13, ["#0d5662", "#0a454f", "#08383f", "#062c33"]],
  [18, ["#0a3e4a", "#083440", "#062b33", "#052329"]],
  [20, ["#062a31", "#05242a", "#041d22", "#03171b"]]
];

const channels = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));

function mix(a: string, b: string, k: number): string {
  const to = channels(b);
  return `#${channels(a).map((x, i) => Math.round(x + (to[i]! - x) * k).toString(16).padStart(2, "0")).join("")}`;
}

function between(keys: readonly Key[], hour: number): SkyColours {
  const found = keys.findIndex(([at]) => at >= hour);
  const i = found === -1 ? keys.length - 1 : Math.max(1, found);
  const [from, a] = keys[i - 1]!;
  const [to, b] = keys[i]!;
  const k = Math.min(1, Math.max(0, (hour - from) / (to - from)));
  return [0, 1, 2, 3].map((j) => mix(a[j]!, b[j]!, k)) as unknown as SkyColours;
}

/** The light part of the day in the Classic look. */
const isDay = (hour: number) => hour >= 6 && hour < 18;

export function skyAt(look: PhoneLook, dark: boolean, hour: number): Sky {
  const night = hour < 6 || hour >= 19;
  if (look === "professional") {
    return { colours: between(PROFESSIONAL, hour), ink: "#ffffff", soft: "#b4d2d7", work: "#3fb8c5", now: "#ffb224", light: false, night };
  }
  if (!dark && isDay(hour)) {
    return { colours: between(CLASSIC_DAY, hour), ink: "#14203a", soft: "#1d2846", work: "#1f4f96", now: "#14203a", light: true, night };
  }
  let keys = dark ? CLASSIC_DARK : CLASSIC_EVENING;
  // Before the morning the sky is that of the night.
  const at = hour < 6 ? 20 : hour;
  if (!dark && hour < 6) keys = CLASSIC_EVENING;
  return { colours: between(keys, at), ink: "#ffffff", soft: "#e1ebfa", work: "#8cc4ff", now: "#ffc233", light: false, night };
}

/**
 * Where the sun stands. `x` is the place of "now" on the day bar, in percent, so the sun is above it; without a bar it follows the clock
 * from six to seven in the evening. `y` is its height in the band, 0 at the top.
 */
export function sunAt(barPercent: number | null, hour: number): { x: number; y: number } {
  const x = Math.min(100, Math.max(0, barPercent ?? ((hour - 6) / 13) * 100));
  return { x, y: 1 - Math.sin(Math.PI * (0.1 + 0.8 * (x / 100))) };
}

/**
 * The place of the sun by day, or the moon by night, on its own arc: 0 at the left end, 100 at the right. The day runs from six to seven in
 * the evening, the night from there to six.
 */
export function arcPlace(hour: number): { x: number; moon: boolean } {
  const moon = hour < 6 || hour >= 19;
  const x = moon ? ((hour - 19 + 24) % 24) / 11 : (hour - 6) / 13;
  return { x: x * 100, moon };
}

export type Festival = "diwali" | "holi" | "holiday";

export function festivalOf(name: string): Festival {
  if (/diwali|deepavali|deepawali|divali/i.test(name)) return "diwali";
  if (/\bholi\b/i.test(name)) return "holi";
  return "holiday";
}

export interface HolidayDay {
  date: string;
  name: string;
  isOptional?: boolean;
  optedIn?: boolean;
}

export interface Greeting {
  festival: Festival;
  text: string;
}

/**
 * The greeting of the head: today's holiday, else tomorrow's. `todayName` is what the punch day says of today; `list` is the person's own
 * calendar, where an optional day counts only when they took it.
 */
export function holidayGreeting(todayName: string | null, list: readonly HolidayDay[], today: string, tomorrow: string): Greeting | null {
  const mine = list.filter((h) => !h.isOptional || h.optedIn);
  const now = todayName ?? mine.find((h) => h.date === today)?.name;
  const name = now ?? mine.find((h) => h.date === tomorrow)?.name;
  if (!name) return null;
  const festival = festivalOf(name);
  const when = now ? "" : " Tomorrow is the holiday.";
  if (festival === "diwali") return { festival, text: `Happy Diwali.${when}` };
  if (festival === "holi") return { festival, text: `Happy Holi.${when}` };
  return { festival, text: now ? `Enjoy your holiday: ${name}.` : `Tomorrow is a holiday: ${name}.` };
}

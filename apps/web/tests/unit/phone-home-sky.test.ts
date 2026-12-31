import { describe, expect, it } from "vitest";
import { inTimeOrder, instantOf, type NextItem } from "../../src/components/phone/home/next-up";
import { festivalOf, holidayGreeting, skyAt, sunAt } from "../../src/components/phone/home/sky";

const rgb = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
const luminance = (c: number[]) => {
  const [r, g, b] = c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: number[], b: number[]) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};
/** White laid over a colour, as under the status word. */
const veiled = (c: number[], alpha: number) => c.map((v) => v + (255 - v) * alpha);

describe("text on the sky", () => {
  for (const look of ["classic", "professional"] as const) {
    for (const dark of [false, true]) {
      it(`keeps 4.5:1 through the day, ${look}${dark ? ", dark mode" : ""}`, () => {
        for (let hour = 0; hour < 24; hour += 0.25) {
          const sky = skyAt(look, dark, hour);
          for (const colour of sky.colours) {
            const ground = rgb(colour);
            for (const ink of [sky.ink, sky.soft]) expect(contrast(rgb(ink), ground), `${ink} on ${colour} at ${hour}`).toBeGreaterThanOrEqual(4.5);
            expect(contrast(rgb(sky.ink), veiled(ground, sky.light ? 0.45 : 0.12)), `status on ${colour} at ${hour}`).toBeGreaterThanOrEqual(4.5);
          }
        }
      });
    }
  }
  it("keeps the words of the punch button readable while it fills", () => {
    expect(contrast(rgb("#ffffff"), rgb("#14203a"))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(rgb("#ffffff"), rgb("#2552bd"))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(rgb("#0d2328"), rgb("#ffc233"))).toBeGreaterThanOrEqual(4.5);
  });
});

/** Every channel above 200: near white. */
const pale = (hex: string) => [1, 3, 5].every((i) => Number.parseInt(hex.slice(i, i + 2), 16) > 200);

/** How much colour a hex has: the chroma of OKLCH. Grey is 0. */
const chroma = (hex: string) => {
  const [r, g, b] = rgb(hex).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return Math.hypot(1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s);
};

describe("colour of the sky", () => {
  it("is never muddy, at every quarter hour", () => {
    for (const look of ["classic", "professional"] as const) {
      for (const dark of [false, true]) {
        for (let hour = 0; hour < 24; hour += 0.25) {
          const sky = skyAt(look, dark, hour);
          // A pale sky needs more to read as a colour; a night one is close to black.
          const floor = sky.light ? 0.05 : 0.025;
          // A pale haze is clean without much colour; anything darker needs it, or it looks like mud.
          for (const colour of sky.colours.filter((c) => !pale(c))) expect(chroma(colour), `${look} ${dark ? "dark " : ""}${colour} at ${hour}`).toBeGreaterThanOrEqual(floor);
        }
      }
    }
  });
});

describe("the sun", () => {
  it("stands where the bar says now is, and follows the clock without a bar", () => {
    expect(sunAt(40, 9).x).toBe(40);
    expect(sunAt(null, 12.5).x).toBeCloseTo(50);
    expect(sunAt(null, 3).x).toBe(0);
    expect(sunAt(50, 12).y).toBeLessThan(sunAt(5, 12).y);
  });
});

describe("festivals", () => {
  it("matches names loosely", () => {
    expect(festivalOf("Deepavali")).toBe("diwali");
    expect(festivalOf("Diwali (Lakshmi Puja)")).toBe("diwali");
    expect(festivalOf("Holi")).toBe("holi");
    expect(festivalOf("Founders' Holiday")).toBe("holiday");
  });
  it("greets today's holiday, else tomorrow's, and an optional one only when taken", () => {
    const list = [{ date: "2027-01-15", name: "Holi" }];
    expect(holidayGreeting(null, list, "2027-01-14", "2027-01-15")?.text).toBe("Happy Holi. Tomorrow is the holiday.");
    expect(holidayGreeting("Republic Day", list, "2027-01-14", "2027-01-15")?.text).toBe("Enjoy your holiday: Republic Day.");
    expect(holidayGreeting(null, [{ date: "2027-01-14", name: "Holi", isOptional: true }], "2027-01-14", "2027-01-15")).toBeNull();
    expect(holidayGreeting(null, [{ date: "2027-01-17", name: "Holi" }], "2027-01-14", "2027-01-15")).toBeNull();
  });
});

describe("next up", () => {
  const item = (key: string, at: number): NextItem => ({ key, at, title: key, text: "", to: "/app" });
  it("puts the coming week in time order, four at most", () => {
    const now = instantOf("2027-01-14T09:00:00");
    const days = (n: number) => now + n * 86_400_000;
    const got = inTimeOrder([item("late", days(3)), item("past", days(-1)), item("far", days(8)), item("soon", days(0.1)), item("b", days(1)), item("c", days(2)), item("d", days(4))], now);
    expect(got.map((i) => i.key)).toEqual(["soon", "b", "c", "late"]);
  });
  it("counts a plain date as its end", () => {
    expect(instantOf("2027-01-14")).toBeGreaterThan(instantOf("2027-01-14T18:00:00"));
  });
});

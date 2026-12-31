// @vitest-environment jsdom
/** The weather on the phone Home: whose position is asked for and when, what leaves the phone, the words, and that words stay readable on every cloud. */
import { readdirSync, readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { askPhone, chooseWeather, forgetPlace, mayOffer, quietPlace } from "../../src/components/phone/weather/place";
import { CLOUDS } from "../../src/components/phone/weather/scene-ink";
import { noteText, stillNow, weatherLabel } from "../../src/components/phone/weather/words";
import { skyAt } from "../../src/components/phone/home/sky";
import { officeOf } from "../../src/pages/settings/WeatherCard";
import { useAuthStore } from "../../src/store/auth";
import type { AuthUser } from "@timesheet/shared";

type Found = (position: { coords: { latitude: number; longitude: number } }) => void;
type Failed = (error: { code: number }) => void;
const asked = vi.fn<(found: Found, failed: Failed, options: PositionOptions) => void>();
let permission = "granted";
const ME = "user-1";

function agent(value: string) {
  Object.defineProperty(navigator, "userAgent", { value, configurable: true });
}
const signedIn = (id: string | null) => useAuthStore.setState({ user: id ? ({ id } as AuthUser) : null });
beforeEach(() => {
  localStorage.clear();
  signedIn(ME);
  forgetPlace();
  asked.mockReset();
  asked.mockImplementation((found) => found({ coords: { latitude: 17.448378, longitude: 78.391523 } }));
  permission = "granted";
  agent("Mozilla/5.0 (Linux; Android 15)");
  delete (window as { timeSphereLocation?: boolean }).timeSphereLocation;
  Object.defineProperty(window, "isSecureContext", { value: true, configurable: true });
  Object.defineProperty(navigator, "geolocation", { value: { getCurrentPosition: asked }, configurable: true });
  Object.defineProperty(navigator, "permissions", { value: { query: async () => ({ state: permission }) }, configurable: true });
  vi.useRealTimers();
});

describe("the phone's position", () => {
  it("is asked for roughly, rounded to about 11 km, and written nowhere", async () => {
    expect(await askPhone(ME)).toBe("found");
    chooseWeather(ME, "here");
    expect(asked.mock.calls[0]![2]).toEqual({ enableHighAccuracy: false, maximumAge: 3_600_000, timeout: 6_000 });
    expect(asked).toHaveBeenCalledTimes(1);
    expect(await quietPlace(ME)).toEqual({ latitude: 17.4, longitude: 78.4 });
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toMatch(/17\.|78\./);
  });

  it("is asked for once an hour at most", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await quietPlace(ME);
    vi.setSystemTime(Date.now() + 59 * 60_000);
    await quietPlace(ME);
    expect(asked).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 2 * 60_000);
    await quietPlace(ME);
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it("never opens the phone's question by itself: that takes a tap", async () => {
    permission = "prompt";
    expect(await quietPlace(ME)).toBe("tap");
    permission = "denied";
    expect(await quietPlace(ME)).toBe("tap");
    // The Android app: its web view has no usable answer, so only the app's own word counts.
    permission = "granted";
    agent("Mozilla/5.0 (Linux; Android 15) TimeSphereApp/1.0");
    expect(await quietPlace(ME)).toBe("tap");
    expect(asked).not.toHaveBeenCalled();
    (window as { timeSphereLocation?: boolean }).timeSphereLocation = true;
    expect(await quietPlace(ME)).toEqual({ latitude: 17.4, longitude: 78.4 });
  });

  it("is not asked for while the app is in the background, and one person's is not another's", async () => {
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    expect(await quietPlace(ME)).toBeNull();
    expect(asked).not.toHaveBeenCalled();
    Object.defineProperty(document, "hidden", { value: false, configurable: true });
    await quietPlace(ME);
    signedIn("user-2");
    await quietPlace("user-2");
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it("is forgotten when the person signs out, also when the phone answers after that", async () => {
    await quietPlace(ME);
    signedIn(null);
    signedIn(ME);
    await quietPlace(ME);
    expect(asked).toHaveBeenCalledTimes(2);
    const waiting: Found[] = [];
    asked.mockImplementation((found) => { waiting.push(found); });
    const answer = askPhone(ME);
    signedIn(null);
    waiting[0]!({ coords: { latitude: 17.448378, longitude: 78.391523 } });
    await answer;
    signedIn(ME);
    asked.mockImplementation((_found, failed) => failed({ code: 3 }));
    expect(await quietPlace(ME)).toBeNull();
  });

  it("refused and not found are told apart, and neither is tried again within the hour", async () => {
    asked.mockImplementation((_found, failed) => failed({ code: 1 }));
    expect(await askPhone(ME)).toBe("refused");
    asked.mockImplementation((_found, failed) => failed({ code: 3 }));
    expect(await askPhone(ME)).toBe("failed");
    expect(await quietPlace(ME)).toBeNull();
    // Refused: once. Not found: the rough place, then the satellites.
    expect(asked).toHaveBeenCalledTimes(3);
  });

  it("a phone without a rough place is asked for the exact one, which is rounded all the same", async () => {
    asked.mockImplementation((found, failed, how) => (how.enableHighAccuracy ? found({ coords: { latitude: 17.448378, longitude: 78.391523 } }) : failed({ code: 3 })));
    expect(await askPhone(ME)).toBe("found");
    expect(await quietPlace(ME)).toEqual({ latitude: 17.4, longitude: 78.4 });
  });

  it("is offered on one day, and not after a choice", () => {
    expect(mayOffer({}, "2026-12-31")).toBe(true);
    expect(mayOffer({ offered: "2026-12-31" }, "2026-12-31")).toBe(true);
    expect(mayOffer({ offered: "2026-12-30" }, "2026-12-31")).toBe(false);
    expect(mayOffer({ choice: "office" }, "2026-12-31")).toBe(false);
  });

  it("has nothing to do with the punch", () => {
    const folder = "src/components/phone/weather";
    for (const file of readdirSync(folder)) expect(readFileSync(`${folder}/${file}`, "utf8"), file).not.toMatch(/from ".*(?:PunchIn|attendance|use-my-location)/);
  });
});

describe("words", () => {
  const now = Date.parse("2026-07-01T09:10:00Z");
  it("speak the person's own clock", () => {
    const rain = { kind: "RAIN_AT_END", at: "2026-07-01T12:30:00Z" } as const;
    expect(noteText(rain, "Asia/Kolkata", now)).toMatch(/^Rain expected at 0?6:00\s?PM, when you finish\.$|^Rain expected at 18:00, when you finish\.$/i);
    expect(noteText(rain, "Nowhere/Atall", now)).toContain("when you finish");
    expect(noteText(rain, "Asia/Kolkata", now + 5 * 3_600_000)).toBe("");
    expect(noteText({ kind: "STORM", at: "2026-07-01T09:00:00Z" }, null, now)).toBe("Storm. Stay inside if you can.");
  });
  it("say the weather to a screen reader, and stop when it is old", () => {
    const weather = { code: "rain", temperature: -2, night: false, at: "2026-07-01T09:00:00Z" } as const;
    expect(weatherLabel(weather, false)).toBe("Weather at your office: rain, -2 degrees");
    expect([stillNow(weather, now), stillNow(weather, now + 2 * 3_600_000)]).toEqual([true, false]);
  });
});

it("the settings take both numbers or none", () => {
  expect(officeOf({ latitude: " ", longitude: "" })).toBeNull();
  expect(officeOf({ latitude: "17.4", longitude: "-78" })).toEqual({ latitude: 17.4, longitude: -78 });
  for (const wrong of [["17", ""], ["91", "0"], ["x", "1"], ["0", "181"]]) expect(officeOf({ latitude: wrong[0]!, longitude: wrong[1]! })).toBeUndefined();
});

describe("contrast", () => {
  const rgb = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  const light = (c: number[]) => c.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0);
  const ratio = (a: number[], b: number[]) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);
  const over = (top: number[], alpha: number, under: number[]) => under.map((v, i) => top[i]! * alpha + v * (1 - alpha));

  it("words stay readable on every cloud, at every hour, in both looks and themes", () => {
    let worst = 99;
    for (const look of ["professional", "classic"] as const)
      for (const dark of [false, true])
        for (let hour = 0; hour < 24; hour += 0.5) {
          const sky = skyAt(look, dark, hour);
          const inks = CLOUDS[look === "classic" && sky.light ? "light" : look];
          for (const { fill, opacity } of [inks.dry, inks.wet])
            // Two clouds can lie over each other.
            for (const under of sky.colours.slice(0, 2)) for (const word of [sky.ink, sky.soft]) worst = Math.min(worst, ratio(rgb(word), over(rgb(fill), opacity, over(rgb(fill), opacity, rgb(under)))));
        }
    expect(worst).toBeGreaterThanOrEqual(4.5);
  });
});

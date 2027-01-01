// @vitest-environment jsdom
/** The weather on the phone Home: whose position is asked for and when, what leaves the phone, the words, and that words stay readable on every cloud. */
import { readdirSync, readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { askPosition, forgetPlace, PLACE_MS, readKept, whereNow } from "../../src/components/phone/weather/place";
import { CLOUDS } from "../../src/components/phone/weather/scene-ink";
import { bannerFacts, clockIn, coordinatesText, detailsTitle, lineFacts, placeName, rainFact, sunFacts, todayText, windFact } from "../../src/components/phone/weather/readings";
import { strengthOf } from "../../src/components/phone/weather/WeatherScene";
import { noteText, stillNow, weatherLabel } from "../../src/components/phone/weather/words";
import { skyAt } from "../../src/components/phone/home/sky";
import { useAuthStore } from "../../src/store/auth";
import type { AuthUser } from "@timesheet/shared";

type Found = (position: { coords: { latitude: number; longitude: number; accuracy?: number } }) => void;
type Failed = (error: { code: number }) => void;
const asked = vi.fn<(found: Found, failed: Failed, options: PositionOptions) => void>();
let permission = "granted";
const ME = "user-1";
const HERE = { place: { latitude: 17.45, longitude: 78.39 }, accuracyM: 30 };
const coords = { latitude: 17.448378, longitude: 78.391523, accuracy: 30.4 };
const where = (id = ME) => whereNow(id);

function agent(value: string) {
  Object.defineProperty(navigator, "userAgent", { value, configurable: true });
}
const signedIn = (id: string | null) => useAuthStore.setState({ user: id ? ({ id } as AuthUser) : null });
beforeEach(() => {
  localStorage.clear();
  signedIn(ME);
  forgetPlace();
  asked.mockReset();
  asked.mockImplementation((found) => found({ coords }));
  permission = "granted";
  agent("Mozilla/5.0 (Linux; Android 15)");
  delete (window as { timeSphereLocation?: boolean }).timeSphereLocation;
  Object.defineProperty(window, "isSecureContext", { value: true, configurable: true });
  Object.defineProperty(navigator, "geolocation", { value: { getCurrentPosition: asked }, configurable: true });
  Object.defineProperty(navigator, "permissions", { value: { query: async () => ({ state: permission }) }, configurable: true });
  vi.useRealTimers();
});

describe("the position", () => {
  it("is asked for by Home itself, roughly, rounded to about 1 km, and written nowhere", async () => {
    permission = "prompt";
    expect(await where()).toEqual(HERE);
    expect(asked.mock.calls[0]![2]).toEqual({ enableHighAccuracy: false, maximumAge: 600_000, timeout: 8_000 });
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toMatch(/17\.|78\./);
  });

  it("is asked for again after half an hour", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await where();
    vi.setSystemTime(Date.now() + PLACE_MS - 60_000);
    await where();
    expect(asked).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 2 * 60_000);
    await where();
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it("is not asked about again after a no, until the person allows it or asks", async () => {
    asked.mockImplementation((_found, failed) => failed({ code: 1 }));
    permission = "prompt";
    expect(await where()).toBe("refused");
    forgetPlace();
    expect(await where()).toBe("refused");
    expect(asked).toHaveBeenCalledTimes(1);
    expect(readKept(localStorage.getItem(`timesheet:weather:${ME}`)!).refused).toBe(true);
    asked.mockImplementation((found) => found({ coords }));
    permission = "granted";
    expect(await where()).toEqual(HERE);
    expect(readKept(localStorage.getItem(`timesheet:weather:${ME}`)!).refused).toBe(false);
  });

  it("in the Android app only the app's own word says that no question will come", async () => {
    asked.mockImplementation((_found, failed) => failed({ code: 1 }));
    agent("Mozilla/5.0 (Linux; Android 15) TimeSphereApp/1.0");
    await where();
    forgetPlace();
    await where();
    expect(asked).toHaveBeenCalledTimes(1);
    (window as { timeSphereLocation?: boolean }).timeSphereLocation = true;
    await where();
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it("waits for the answer to the open question, however long it takes", async () => {
    vi.useFakeTimers();
    const waiting: Found[] = [];
    asked.mockImplementation((found) => { waiting.push(found); });
    let answered: unknown = "not yet";
    const answer = where().then((found) => (answered = found));
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(answered).toBe("not yet");
    waiting[0]!({ coords });
    expect(await answer).toEqual(HERE);
  });

  it("that was not found is looked for again after a minute", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    asked.mockImplementation((_found, failed) => failed({ code: 3 }));
    await where();
    await where();
    expect(asked).toHaveBeenCalledTimes(2);
    vi.setSystemTime(Date.now() + 61_000);
    await where();
    expect(asked).toHaveBeenCalledTimes(4);
  });

  it("is not asked for while the app is in the background, and one person's is not another's", async () => {
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    expect(await where()).toBeNull();
    expect(asked).not.toHaveBeenCalled();
    Object.defineProperty(document, "hidden", { value: false, configurable: true });
    await where();
    signedIn("user-2");
    await where("user-2");
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it("is forgotten when the person signs out, also when the answer comes after that", async () => {
    const waiting: Found[] = [];
    asked.mockImplementation((found) => { waiting.push(found); });
    const answer = askPosition(ME);
    await vi.waitFor(() => expect(waiting).toHaveLength(1));
    signedIn(null);
    waiting[0]!({ coords });
    expect(await answer).toBeNull();
    signedIn(ME);
    asked.mockImplementation((_found, failed) => failed({ code: 3 }));
    expect(await where()).toBeNull();
  });

  it("a phone without a rough place is asked for the exact one, which is rounded all the same", async () => {
    asked.mockImplementation((found, failed, how) => (how.enableHighAccuracy ? found({ coords }) : failed({ code: 3 })));
    expect(await where()).toEqual(HERE);
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it("has nothing to do with the punch", () => {
    const folder = "src/components/phone/weather";
    for (const file of readdirSync(folder)) expect(readFileSync(`${folder}/${file}`, "utf8"), file).not.toMatch(/from ".*(?:PunchIn|attendance|use-my-location)/);
  });
});

describe("words", () => {
  const now = Date.parse("2026-07-01T09:10:00Z");
  it("say the end of the shift on the shift's clock", () => {
    const rain = { kind: "RAIN_AT_END", at: "2026-07-01T12:30:00Z" } as const;
    expect(noteText(rain, "Asia/Kolkata", now)).toMatch(/^Rain expected at 0?6:00\s?PM, when you finish\.$|^Rain expected at 18:00, when you finish\.$/i);
    expect(noteText(rain, "Nowhere/Atall", now)).toContain("when you finish");
    expect(noteText(rain, "Asia/Kolkata", now + 5 * 3_600_000)).toBe("");
    expect(noteText({ kind: "STORM", at: "2026-07-01T09:00:00Z" }, null, now)).toBe("Storm. Stay inside if you can.");
  });
  it("say the weather to a screen reader, and stop when it is old", () => {
    const weather = { source: "met", code: "rain", temperature: -2, night: false, at: "2026-07-01T09:00:00Z", coordinates: { latitude: 17.39, longitude: 78.49 }, approx: false } as const;
    expect(weatherLabel(weather)).toBe("Weather where you are: rain, -2 degrees");
    expect(weatherLabel({ ...weather, approx: true })).toBe("Weather where you are: rain, -2 degrees, approximate place");
    expect([stillNow(weather, now), stillNow(weather, now + 2 * 3_600_000)]).toEqual([true, false]);
  });
});

describe("the figures beside the weather", () => {
  const now = Date.parse("2026-07-01T09:10:00Z");
  const bare = { source: "met", code: "cloud", temperature: 23, night: false, at: "2026-07-01T09:00:00Z", coordinates: { latitude: 17.39, longitude: 78.49 }, approx: false } as const;
  const full = {
    ...bare,
    place: { city: "Hyderabad", region: "Telangana", country: "IN" },
    feelsLike: 24,
    humidity: 64,
    wind: { speed: 3.9, from: 338 },
    rain: { hour: 0.4, six: 12.34 },
    uv: 6,
    sunrise: "2026-07-02T00:16:00Z",
    sunset: "2026-07-01T13:24:00Z"
  };

  it("are said only when the forecast has them", () => {
    expect([bannerFacts(bare, now), lineFacts(bare)]).toEqual([[], []]);
    expect(bannerFacts(full, now).map((f) => f.key)).toEqual(["humidity", "wind", "rain", "sunset", "uv"]);
    expect(lineFacts(full).map((f) => f.value)).toEqual(["24°", "64%", "14 km/h N"]);
    // No UV to speak of at night.
    expect(bannerFacts({ ...full, night: true, uv: 0 }, now).map((f) => f.key)).not.toContain("uv");
  });
  it("say when high and low are only those of the rest of the day", () => {
    expect([todayText({ high: 31, low: 15 }), todayText({ high: 31, low: 15, rest: true })]).toEqual(["Today: high 31°, low 15°", "Rest of today: high 31°, low 15°"]);
  });
  it("turn the wind into km/h, and rain into millimetres", () => {
    expect(windFact(full)).toMatchObject({ value: "14 km/h N", more: "From the north" });
    expect(windFact({ ...bare, wind: { speed: 0.1 } })!.value).toBe("Calm");
    expect(rainFact(full)).toMatchObject({ label: "Rain, next hour", value: "0.4 mm", more: "12 mm in 6 hours" });
    expect(rainFact({ ...full, rain: { hour: 0, chance: 40 } })!.more).toBe("40% chance");
    expect(rainFact({ ...full, code: "snow" })!.label).toBe("Snow, next hour");
    expect([strengthOf("rain", 0.2), strengthOf("rain", undefined), strengthOf("rain", 5), strengthOf("storm", 0)]).toEqual(["light", "medium", "heavy", "heavy"]);
  });
  it("show whichever of sunrise and sunset comes next, on the clock of where the person is", () => {
    expect(sunFacts(full, now)[0]).toMatchObject({ key: "sunset", value: clockIn(full.sunset) });
    expect(sunFacts(full, Date.parse("2026-07-01T20:00:00Z")).map((f) => f.key)).toEqual(["sunrise"]);
  });
  it("stand an answer without coordinates or place, as an older server gives", () => {
    const old = { code: "rain", temperature: 19, night: false, at: "2026-07-01T09:00:00Z" } as unknown as Parameters<typeof coordinatesText>[0];
    expect([coordinatesText(old), placeName(old), detailsTitle(old)]).toEqual(["", "Where you are", "Weather where you are"]);
    expect([bannerFacts(old, now), lineFacts(old), weatherLabel(old)]).toEqual([[], [], "Weather where you are: rain, 19 degrees"]);
  });
  it("name the place with its region and coordinates, never an office", () => {
    expect([placeName(full), placeName(bare)]).toEqual(["Hyderabad, Telangana", "Where you are"]);
    expect([detailsTitle(full), detailsTitle(bare)]).toEqual(["Weather in Hyderabad", "Weather where you are"]);
    expect(coordinatesText(full)).toBe("17.39° N, 78.49° E");
    expect(coordinatesText({ ...full, coordinates: { latitude: -33.87, longitude: -70.5 }, approx: true })).toBe("33.87° S, 70.50° W · approx.");
    expect(weatherLabel(full)).toBe("Weather where you are in Hyderabad: cloudy, 23 degrees");
  });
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

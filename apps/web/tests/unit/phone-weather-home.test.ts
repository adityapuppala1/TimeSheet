// @vitest-environment jsdom
/** What Home gets: the weather where the person is, a rough place when the position is refused or fails, never an office, and nothing that is switched off. */
import type { AuthUser, LocalWeather } from "@timesheet/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement as h, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { focusManager } from "@tanstack/react-query";
import { retryMs } from "../../src/components/phone/weather/use-local-weather";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { forgetPlace } from "../../src/components/phone/weather/place";
import { useLocalWeather, WeatherChip, WeatherChoice, WeatherLocation, type HomeWeather } from "../../src/components/phone/weather";
import WeatherDetails from "../../src/components/phone/weather/WeatherDetails";
import { weatherApi } from "../../src/services/weather-api";
import { useAuthStore } from "../../src/store/auth";

const weather = (temperature: number, approx = false): LocalWeather => ({ code: "rain", temperature, night: false, at: new Date().toISOString(), coordinates: { latitude: 17.45, longitude: 78.39 }, approx, source: "met" });
const real = { ...weatherApi };
const rough = vi.fn<typeof weatherApi.rough>();
const at = vi.fn<typeof weatherApi.at>();
let answer: "yes" | 1 | 3 = "yes";
let seen: HomeWeather;
let root: Root;
let client: QueryClient;

function Probe() {
  seen = useLocalWeather();
  return h(Fragment, null, h(WeatherChip, { weather: seen.weather, label: seen.label, onOpen: () => {} }), h(WeatherLocation, { home: seen }));
}
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 30)); });
async function home(user: Partial<AuthUser> = {}) {
  useAuthStore.setState({ user: { id: "u1", phoneDesign: { enabled: true, look: "classic", fixed: false }, weather: true, ...user } as AuthUser });
  document.body.innerHTML = "<main></main>";
  root = createRoot(document.querySelector("main")!);
  client = new QueryClient();
  await act(async () => root.render(h(QueryClientProvider, { client }, h(Probe))));
  await settle();
}
const press = async (name: string) => {
  const button = [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").includes(name))!;
  await act(async () => button.click());
  await settle();
};
const chip = () => document.querySelector(".wx-chip")?.getAttribute("aria-label")?.replace(". Weather details", "");

beforeEach(() => {
  Object.assign(weatherApi, { rough, at });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  forgetPlace();
  answer = "yes";
  rough.mockReset().mockResolvedValue(weather(10, true));
  at.mockReset().mockResolvedValue(weather(30));
  window.matchMedia = ((query: string) => ({ matches: query.includes("max-width"), media: query, addEventListener() {}, removeEventListener() {} })) as never;
  Object.defineProperty(window, "isSecureContext", { value: true, configurable: true });
  Object.defineProperty(navigator, "permissions", { value: { query: async () => ({ state: "prompt" }) }, configurable: true });
  const getCurrentPosition = (found: PositionCallback, failed: PositionErrorCallback) =>
    answer === "yes" ? found({ coords: { latitude: 17.448, longitude: 78.391, accuracy: 20 } } as GeolocationPosition) : failed({ code: answer } as GeolocationPositionError);
  Object.defineProperty(navigator, "geolocation", { value: { getCurrentPosition: vi.fn(getCurrentPosition) }, configurable: true });
});
afterEach(() => act(async () => root.unmount()));

const HERE = "Weather where you are: rain, 30 degrees";
const ROUGH = "Weather where you are: rain, 10 degrees, approximate place";

it("asks for the position by itself, and shows the weather there", async () => {
  await home();
  expect(at).toHaveBeenCalledWith({ latitude: 17.45, longitude: 78.39 });
  expect([chip(), rough.mock.calls.length, seen.accuracyM, seen.locateMe]).toEqual([HERE, 0, 20, null]);
  // Not in the names of the kept answers either, which tools can show.
  expect(JSON.stringify(client.getQueryCache().getAll().map((q) => q.queryKey))).not.toMatch(/17\.|78\./);
});

it("refused: a rough place and one button, and no further question on the next visit", async () => {
  answer = 1;
  await home();
  expect([chip(), at.mock.calls.length]).toEqual([ROUGH, 0]);
  expect(document.body.textContent).toContain("Use my location");
  await act(async () => root.unmount());
  forgetPlace();
  await home();
  expect(navigator.geolocation.getCurrentPosition).toHaveBeenCalledTimes(1);
  answer = "yes";
  await press("Use my location");
  expect(chip()).toBe(HERE);
  expect(document.body.textContent).not.toContain("Use my location");
});

it("a position, and no weather for it: none, never the rough place of another city. Tried again after a minute, then slower", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  at.mockReset().mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("429")).mockResolvedValue(weather(30));
  useAuthStore.setState({ user: { id: "u1", weather: true } as AuthUser });
  document.body.innerHTML = "<main></main>";
  root = createRoot(document.querySelector("main")!);
  client = new QueryClient();
  await act(async () => root.render(h(QueryClientProvider, { client }, h(Probe))));
  await pass(100);
  expect([chip(), at.mock.calls.length]).toEqual([undefined, 1]);
  await pass(60_000);
  expect([chip(), at.mock.calls.length]).toEqual([undefined, 2]);
  await pass(60_000);
  expect(at.mock.calls.length).toBe(2);
  await pass(60_000);
  expect([chip(), rough.mock.calls.length]).toEqual([HERE, 0]);
  expect([retryMs(1), retryMs(2), retryMs(20)]).toEqual([60_000, 120_000, 1_800_000]);
  vi.useRealTimers();
});

it("reads nothing while the tab is hidden, and does when it comes into view", async () => {
  Object.defineProperty(document, "hidden", { value: true, configurable: true });
  await home();
  expect([at.mock.calls.length, rough.mock.calls.length]).toEqual([0, 0]);
  Object.defineProperty(document, "hidden", { value: false, configurable: true });
  await act(async () => { focusManager.setFocused(false); focusManager.setFocused(true); });
  await settle();
  expect(chip()).toBe(HERE);
  focusManager.setFocused(undefined);
});

it("an approximate place without a no is read again when Home comes back, and offers the button", async () => {
  answer = 3;
  await home();
  expect([chip(), document.body.textContent?.includes("Use my location")]).toEqual([ROUGH, true]);
  expect(document.body.textContent).toContain("approximate, from your internet address");
  await act(async () => { focusManager.setFocused(false); focusManager.setFocused(true); });
  await settle();
  expect(rough).toHaveBeenCalledTimes(2);
  focusManager.setFocused(undefined);
});

it("asks no rough place while the browser's question is open", async () => {
  vi.mocked(navigator.geolocation.getCurrentPosition).mockImplementation(() => {});
  await home();
  expect([rough.mock.calls.length, at.mock.calls.length]).toEqual([0, 0]);
});

it("choosing Where I am again reads the weather anew", async () => {
  await home();
  await act(async () => root.render(h(QueryClientProvider, { client }, h(Probe), h(WeatherChoice))));
  const pick = (value: string) => act(async () => document.querySelector<HTMLInputElement>(`input[value="${value}"]`)!.click());
  await pick("off");
  await settle();
  at.mockClear();
  await pick("here");
  await settle();
  expect(at).toHaveBeenCalled();
  expect(chip()).toBe(HERE);
});

it("no position found: the rough place", async () => {
  answer = 3;
  await home();
  expect([chip(), at.mock.calls.length]).toEqual([ROUGH, 0]);
});

it.each([
  ["met", "Norwegian Meteorological Institute", "https://www.met.no/en/free-meteorological-data"],
  ["open-meteo", "Open-Meteo.com", "https://open-meteo.com/"]
] as const)("the details say whose forecast it is (%s), and Home does not", async (source, name, url) => {
  at.mockResolvedValue({ ...weather(30), source, place: { city: "Hyderabad", country: "IN" } });
  await home();
  expect(document.body.textContent).not.toMatch(/Norwegian|MET Norway|Open-Meteo/);
  await act(async () => root.render(h(QueryClientProvider, { client }, h(WeatherDetails, { home: seen, weather: seen.weather!, open: true, onOpenChange: () => {} }))));
  await settle();
  const credits = document.querySelector(".wxd-credits")!;
  expect(credits.textContent).toContain(`Forecast data: ${name} (CC BY 4.0), calculated for your location`);
  expect([...credits.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual([url, "https://creativecommons.org/licenses/by/4.0/", "https://www.geonames.org"]);
  // A forecast is not measured.
  expect(document.body.textContent).toContain("Forecast for ");
  expect(document.body.textContent).not.toContain("Measured");
});

it("says why while the question is open", async () => {
  vi.mocked(navigator.geolocation.getCurrentPosition).mockImplementation(() => {});
  await home();
  expect([seen.asking, document.querySelector(".wx-why")?.textContent?.includes("a weather service")]).toEqual([true, true]);
});

it("draws nothing, and does not break, on an older server's answer without coordinates", async () => {
  const { api } = await import("../../src/services/api");
  const old = { code: "rain", temperature: 19, night: false, at: new Date().toISOString() };
  vi.spyOn(api, "post").mockResolvedValue({ status: 200, data: old });
  Object.assign(weatherApi, real);
  await home();
  expect([seen.weather, chip()]).toEqual([null, undefined]);
  vi.restoreAllMocks();
});

it("asks for nothing where the workspace or the person has it off", async () => {
  await home({ weather: false });
  await act(async () => root.unmount());
  localStorage.setItem("timesheet:weather:u1", '{"choice":"off"}');
  await home();
  expect([rough.mock.calls.length, at.mock.calls.length, seen.weather, seen.asking]).toEqual([0, 0, null, false]);
  expect(navigator.geolocation.getCurrentPosition).not.toHaveBeenCalled();
});

it("a failing server leaves Home without weather, and without a retry", async () => {
  at.mockRejectedValue(new Error("500"));
  rough.mockRejectedValue(new Error("500"));
  await home();
  expect([seen.weather, at.mock.calls.length, rough.mock.calls.length]).toEqual([null, 1, 0]);
});

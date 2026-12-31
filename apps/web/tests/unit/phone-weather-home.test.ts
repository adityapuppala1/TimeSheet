// @vitest-environment jsdom
/** What Home gets: the phone's place after a tap, the office when that is refused or fails, and nothing that is switched off is asked for. */
import type { AuthUser, OfficeWeather } from "@timesheet/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement as h, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { forgetPlace } from "../../src/components/phone/weather/place";
import { useOfficeWeather, WeatherChip, WeatherOffer, type HomeWeather } from "../../src/components/phone/weather";
import { weatherApi } from "../../src/services/weather-api";
import { useAuthStore } from "../../src/store/auth";

const weather = (temperature: number): OfficeWeather => ({ code: "rain", temperature, night: false, at: new Date().toISOString() });
const office = vi.fn<typeof weatherApi.office>();
const at = vi.fn<typeof weatherApi.at>();
let answer: "yes" | 1 | 3 = "yes";
let seen: HomeWeather;
let root: Root;
let client: QueryClient;

function Probe() {
  seen = useOfficeWeather();
  return h(Fragment, null, h(WeatherChip, { weather: seen.weather, label: seen.label }), h(WeatherOffer, { offer: seen.offer }));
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
const chip = () => document.querySelector("[role=img]")?.getAttribute("aria-label");

beforeEach(() => {
  Object.assign(weatherApi, { office, at });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  forgetPlace();
  answer = "yes";
  office.mockReset().mockResolvedValue(weather(10));
  at.mockReset().mockResolvedValue(weather(30));
  window.matchMedia = ((query: string) => ({ matches: query.includes("max-width"), media: query, addEventListener() {}, removeEventListener() {} })) as never;
  Object.defineProperty(window, "isSecureContext", { value: true, configurable: true });
  Object.defineProperty(navigator, "permissions", { value: { query: async () => ({ state: "prompt" }) }, configurable: true });
  const getCurrentPosition = (found: PositionCallback, failed: PositionErrorCallback) =>
    answer === "yes" ? found({ coords: { latitude: 17.448, longitude: 78.391 } } as GeolocationPosition) : failed({ code: answer } as GeolocationPositionError);
  Object.defineProperty(navigator, "geolocation", { value: { getCurrentPosition: vi.fn(getCurrentPosition) }, configurable: true });
});
afterEach(() => act(async () => root.unmount()));

it("shows the office's weather and offers the other. The tap changes it, and the offer is gone", async () => {
  await home();
  expect(chip()).toBe("Weather at your office: rain, 10 degrees");
  expect(navigator.geolocation.getCurrentPosition).not.toHaveBeenCalled();
  await press("Show the weather where you are");
  expect(at).toHaveBeenCalledWith({ latitude: 17.4, longitude: 78.4 });
  expect(chip()).toBe("Weather where you are: rain, 30 degrees");
  expect(seen.offer).toBeNull();
  // Not in the names of the kept answers either, which tools can show.
  expect(JSON.stringify(client.getQueryCache().getAll().map((q) => [q.queryKey, q.state.data]))).not.toMatch(/17\.4|78\.4/);
});

it("refused: the office, and no further question on the next day or visit", async () => {
  answer = 1;
  await home();
  await press("Show the weather where you are");
  expect(chip()).toContain("at your office");
  expect([seen.offer, at.mock.calls.length]).toEqual([null, 0]);
  await act(async () => root.unmount());
  await home();
  expect(seen.offer).toBeNull();
  expect(navigator.geolocation.getCurrentPosition).toHaveBeenCalledTimes(1);
});

it("not found, or no answer for the phone's place: the office", async () => {
  answer = 3;
  await home();
  await press("Show the weather where you are");
  expect(chip()).toContain("at your office");
  answer = "yes";
  at.mockRejectedValue(new Error("429"));
  forgetPlace();
  localStorage.clear();
  await act(async () => root.unmount());
  await home();
  await press("Show the weather where you are");
  expect(chip()).toContain("at your office");
});

it("the cross keeps the office for good", async () => {
  await home();
  await press("No, thanks");
  expect([seen.offer, chip()]).toEqual([null, "Weather at your office: rain, 10 degrees"]);
  expect(navigator.geolocation.getCurrentPosition).not.toHaveBeenCalled();
});

it("the cross while the phone still asks is the last word, also when the answer is yes", async () => {
  await home();
  const waiting: PositionCallback[] = [];
  vi.mocked(navigator.geolocation.getCurrentPosition).mockImplementation((found) => { waiting.push(found); });
  await press("Show the weather where you are");
  await press("No, thanks");
  await act(async () => waiting[0]!({ coords: { latitude: 17.448, longitude: 78.391 } } as GeolocationPosition));
  await settle();
  expect([seen.offer, chip()]).toEqual([null, "Weather at your office: rain, 10 degrees"]);
  expect(at).not.toHaveBeenCalled();
});

it("asks for nothing where the workspace, the design or the person has it off", async () => {
  await home({ weather: false });
  await act(async () => root.unmount());
  await home({ phoneDesign: { enabled: false, look: "classic", fixed: false } });
  await act(async () => root.unmount());
  localStorage.setItem("timesheet:weather:u1", '{"choice":"off"}');
  await home();
  expect([office.mock.calls.length, at.mock.calls.length, seen.weather, seen.offer]).toEqual([0, 0, null, null]);
});

it("a failing server leaves Home without weather, and without a retry", async () => {
  office.mockRejectedValue(new Error("500"));
  await home();
  expect([seen.weather, office.mock.calls.length]).toEqual([null, 1]);
});

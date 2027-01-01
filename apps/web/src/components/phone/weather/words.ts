/** The weather in words. The chip shows only a picture and a figure, so these are what a screen reader says. */
import type { LocalWeather, WeatherCode, WeatherNote } from "@timesheet/shared";
import { clockIn } from "./readings";

const WORDS: Readonly<Record<WeatherCode, string>> = { clear: "clear", cloud: "cloudy", rain: "rain", fog: "fog", heat: "very hot", snow: "snow", storm: "storm" };

/** "Rain", "Very hot": the word beside the figure. */
export const weatherWord = (code: WeatherCode): string => WORDS[code].charAt(0).toUpperCase() + WORDS[code].slice(1);

/** Figures stand for two hours at most: after that it is no longer "now". */
export const stillNow = (weather: LocalWeather, now: number): boolean => now - Date.parse(weather.at) < 2 * 3_600_000;

export function weatherLabel({ code, temperature, place, approx }: LocalWeather): string {
  const city = place ? ` in ${place.city}` : "";
  const roughly = approx ? ", approximate place" : "";
  return `Weather where you are${city}: ${WORDS[code]}, ${temperature} degrees${roughly}`;
}

export function noteText(note: WeatherNote, timeZone: string | null | undefined, now: number): string {
  // The end of the shift on the shift's clock; the weather's own times on the clock of where the person is.
  const shift = note.kind === "RAIN_AT_END" || note.kind === "SNOW_AT_END";
  const at = clockIn(note.at, shift ? timeZone : undefined);
  const ahead = Date.parse(note.at) > now;
  switch (note.kind) {
    case "RAIN_AT_END":
      return ahead ? `Rain expected at ${at}, when you finish.` : "";
    case "SNOW_AT_END":
      return ahead ? `Snow expected at ${at}, when you finish.` : "";
    case "HEAT":
      return ahead ? `Very hot until ${at}. Drink water.` : "";
    case "STORM":
      return ahead ? `Storm expected from ${at}.` : "Storm. Stay inside if you can.";
  }
}

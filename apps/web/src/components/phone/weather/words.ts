/** The weather in words. The chip shows only a picture and a figure, so these are what a screen reader says. */
import type { OfficeWeather, WeatherCode, WeatherNote } from "@timesheet/shared";

const WORDS: Readonly<Record<WeatherCode, string>> = { clear: "clear", cloud: "cloudy", rain: "rain", fog: "fog", heat: "very hot", snow: "snow", storm: "storm" };

/** An hour of the forecast stands for two hours at most: after that it is no longer "now". */
export const stillNow = (weather: OfficeWeather, now: number): boolean => now - Date.parse(weather.at) < 2 * 3_600_000;

export const weatherLabel = ({ code, temperature }: OfficeWeather, here: boolean): string => `Weather ${here ? "where you are" : "at your office"}: ${WORDS[code]}, ${temperature} degrees`;

/** The person's own clock, as on the rest of Home. */
function timeIn(iso: string, timeZone: string | null | undefined): string {
  const time = (zone?: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", timeZone: zone });
  try {
    return time(timeZone ?? undefined);
  } catch {
    return time();
  }
}

export function noteText(note: WeatherNote, timeZone: string | null | undefined, now: number): string {
  const at = timeIn(note.at, timeZone);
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

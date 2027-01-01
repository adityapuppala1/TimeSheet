/** WHAT: the small parts around the weather of Home: the chip, the line, the question about the location, and the choice. */
import type { LocalWeather } from "@timesheet/shared";
import { Cloud, CloudFog, CloudRain, CloudRainWind, LocateFixed, MapPin, Moon, Snowflake, Sun, ThermometerSun, type LucideIcon } from "lucide-react";
import { useId, useState } from "react";
import { usePhoneFrame } from "../../../lib/phone-look";
import { runInBackground } from "../../../lib/run-in-background";
import { useAuthStore } from "../../../store/auth";
import { toast } from "../../ui/toaster";
import { askPosition, canLocate, chooseWeather, useWeatherChoice, WEATHER_CHOICES, type WeatherChoice as Choice } from "./place";
import { useQueryClient } from "@tanstack/react-query";
import { coordinatesText, lineFacts, placeName } from "./readings";
import { weatherKey, type HomeWeather } from "./use-local-weather";
import "./weather.css";

const ICONS: Readonly<Record<LocalWeather["code"], LucideIcon>> = { clear: Sun, cloud: Cloud, rain: CloudRain, fog: CloudFog, heat: ThermometerSun, snow: Snowflake, storm: CloudRainWind };

export function WeatherIcon({ weather }: Readonly<{ weather: Pick<LocalWeather, "code" | "night"> }>) {
  const Icon = weather.code === "clear" && weather.night ? Moon : ICONS[weather.code];
  return <Icon aria-hidden="true" />;
}

/** Icon, degrees and the city, in the colour of the words around it. Opens the details. */
export function WeatherChip({ weather, label, onOpen }: Readonly<Pick<HomeWeather, "weather" | "label"> & { onOpen: () => void }>) {
  if (!weather) return null;
  return (
    <button type="button" className="wx-chip focus-ring" aria-label={`${label}. Weather details`} aria-haspopup="dialog" onClick={onOpen}>
      <span className="wx-chip-now">
        <WeatherIcon weather={weather} />
        {weather.temperature}°
      </span>
      {weather.place && <span className="wx-chip-city">{weather.place.city}</span>}
    </button>
  );
}

/** Where, and under it feels like, humidity and wind, on small lines. Opens the details. */
export function WeatherLine({ weather, onOpen }: Readonly<Pick<HomeWeather, "weather"> & { onOpen: () => void }>) {
  if (!weather) return null;
  const facts = lineFacts(weather);
  return (
    <button type="button" className="wx-line focus-ring" aria-haspopup="dialog" onClick={onOpen}>
      <span className="wx-line-pill">
        <span className="wx-line-place">
          <MapPin aria-hidden="true" />
          {placeName(weather)}
        </span>
        {weather.coordinates && <span className="wx-line-at">{coordinatesText(weather)}</span>}
        {facts.length > 0 && (
          <span className="wx-line-facts">
            {facts.map(({ key, label, value, icon: Icon }) => (
              <span key={key}>
                {key === "feels" ? null : <Icon aria-hidden="true" />}
                <span className={key === "feels" ? undefined : "sr-only"}>{label} </span>
                {value}
              </span>
            ))}
          </span>
        )}
      </span>
      <span className="sr-only">. Weather details</span>
    </button>
  );
}

/** How to take back a "no", in the words of where the person is. */
const allowWords = (frame: boolean) =>
  frame ? "Allow location for TimeSphere in your phone's or browser's settings, then press it again." : "Allow location for this site in your browser (the icon beside the address), then press it again.";

/** Under the head of Home: why the browser or phone asks, or, after a "no", the button that asks again. */
export function WeatherLocation({ home }: Readonly<{ home: HomeWeather }>) {
  const [busy, setBusy] = useState(false);
  const frame = usePhoneFrame();
  const { asking, blocked, locateMe } = home;
  if (asking) {
    return (
      <p className="wx-why" role="status">
        <LocateFixed aria-hidden="true" />
        TimeSphere asks where you are to show the weather there. Your position, rounded to about 1 km, goes to your company's server. It asks a weather service about the area around it, without your name.
      </p>
    );
  }
  if (!locateMe) return null;
  const again = () => {
    if (busy) return;
    setBusy(true);
    runInBackground(
      locateMe()
        .then((found) => {
          if (found === "refused") toast.info(`Your location is not shared yet. ${allowWords(frame)}`);
          if (found === "none") toast.info("Your device did not give a position. Try again in a moment.");
        })
        .finally(() => setBusy(false))
    );
  };
  return (
    <div className="wx-offer">
      <button type="button" className="focus-ring" aria-disabled={busy} onClick={again}>
        <LocateFixed aria-hidden="true" />
        <span className="grid min-w-0">
          {busy ? "Asking…" : "Use my location"}
          <span className="text-xs font-normal text-muted-foreground">{blocked ? allowWords(frame) : "The place shown is approximate, from your internet address."}</span>
        </span>
      </button>
    </div>
  );
}

const CHOICE_WORDS: Readonly<Record<Choice, string>> = { here: "Where I am", off: "Off" };

/** "Weather" in the look sheet of Home and in the profile, on a computer too. Draws nothing where the workspace has no weather. */
export function WeatherChoice() {
  const frame = usePhoneFrame();
  const user = useAuthStore((s) => s.user);
  const userId = user?.id ?? "";
  const { choice = "here" } = useWeatherChoice(userId);
  const id = useId();
  const client = useQueryClient();
  if (user?.weather !== true) return null;
  const choose = (next: Choice) => {
    chooseWeather(userId, next);
    if (next !== "here") return;
    // The tap is a good moment for the question, also after an earlier "no". Then Home reads anew.
    const asked = canLocate() ? askPosition(userId) : Promise.resolve(null);
    runInBackground(asked.then(() => client.invalidateQueries({ queryKey: weatherKey(userId) })));
  };
  return (
    <fieldset className="mt-3 grid min-w-0 gap-2" aria-describedby={`${id}-help`}>
      <legend className="mb-2 text-sm font-medium">Weather</legend>
      <div className="wx-choice">
        {WEATHER_CHOICES.map((one) => (
          <label key={one}>
            <input type="radio" name={`${id}-weather`} value={one} checked={choice === one} onChange={() => choose(one)} />
            <span>{CHOICE_WORDS[one]}</span>
          </label>
        ))}
      </div>
      <p id={`${id}-help`} className="text-xs text-muted-foreground">
        Your {frame ? "phone" : "browser"} rounds your position to about 1 km before it sends it to your company's server, which asks a weather service about the area around it, without your name. The weather details say which one. Without a position, a rough city is looked up from your internet address at GeoJS. TimeSphere stores neither and never uses them for attendance. If you refuse the location here, the app may not have it for punching in either, until you allow it again. This choice is kept {frame ? "on this phone" : "in this browser"}.
      </p>
    </fieldset>
  );
}

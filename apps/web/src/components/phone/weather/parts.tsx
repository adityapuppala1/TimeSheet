/** WHAT: the small parts around the weather of the phone Home: the chip, the note, the offer, the choice and the credit. */
import { WEATHER_CREDIT, type OfficeWeather } from "@timesheet/shared";
import { Cloud, CloudFog, CloudRain, CloudRainWind, LocateFixed, Moon, Snowflake, Sun, ThermometerSun, X, type LucideIcon } from "lucide-react";
import { useId, useState } from "react";
import { usePhoneFrame } from "../../../lib/phone-look";
import { runInBackground } from "../../../lib/run-in-background";
import { cn } from "../../../lib/utils";
import { useAuthStore } from "../../../store/auth";
import { toast } from "../../ui/toaster";
import { askPhone, canLocate, chooseWeather, useWeatherChoice, WEATHER_CHOICES, type Asked, type WeatherChoice as Choice } from "./place";
import type { HomeWeather } from "./use-office-weather";
import "./weather.css";

const ICONS: Readonly<Record<OfficeWeather["code"], LucideIcon>> = { clear: Sun, cloud: Cloud, rain: CloudRain, fog: CloudFog, heat: ThermometerSun, snow: Snowflake, storm: CloudRainWind };

/** Icon and degrees, in the colour of the words around it. */
export function WeatherChip({ weather, label }: Readonly<Pick<HomeWeather, "weather" | "label">>) {
  if (!weather) return null;
  const Icon = weather.code === "clear" && weather.night ? Moon : ICONS[weather.code];
  return (
    <span className="wx-chip" role="img" aria-label={label}>
      <Icon aria-hidden="true" />
      {weather.temperature}°
    </span>
  );
}

const AFTER: Readonly<Record<Asked, string | null>> = {
  found: null,
  refused: "You see the weather at your office. Your phone does not share your location with this app.",
  failed: "Your phone did not find where you are. You see the weather at your office for now."
};
const say = (asked: Asked) => {
  if (AFTER[asked]) toast.info(AFTER[asked]);
};

/** One small line under the head of Home. Only its tap opens the phone's question about the location. */
export function WeatherOffer({ offer }: Readonly<Pick<HomeWeather, "offer">>) {
  const [busy, setBusy] = useState(false);
  if (!offer) return null;
  const accept = () => {
    if (busy) return;
    setBusy(true);
    runInBackground(offer.accept().then(say).finally(() => setBusy(false)));
  };
  return (
    <div className="wx-offer">
      <button type="button" className="focus-ring" aria-disabled={busy} onClick={accept}>
        <LocateFixed aria-hidden="true" />
        <span className="grid min-w-0">
          {busy ? "Asking your phone…" : "Show the weather where you are"}
          <span className="text-xs font-normal text-muted-foreground">Your rough area goes to the Norwegian weather institute, without your name.</span>
        </span>
      </button>
      <button type="button" className="focus-ring" aria-label="No, thanks" onClick={offer.dismiss}>
        <X aria-hidden="true" />
      </button>
    </div>
  );
}

/** The licence of the data wants this wherever the weather is shown. */
export function WeatherCredit({ className }: Readonly<{ className?: string }>) {
  return (
    <a className={cn("wx-credit focus-ring", className)} href={WEATHER_CREDIT.url} target="_blank" rel="noreferrer">
      {WEATHER_CREDIT.text}
    </a>
  );
}

const CHOICE_WORDS: Readonly<Record<Choice, string>> = { here: "Where I am", office: "My office", off: "Off" };

/** "Weather for" in the look sheet of Home and in the profile. Draws nothing where the workspace has no weather. */
export function WeatherChoice() {
  const frame = usePhoneFrame();
  const user = useAuthStore((s) => s.user);
  const userId = user?.id ?? "";
  const { choice = "office" } = useWeatherChoice(userId);
  const [busy, setBusy] = useState(false);
  const id = useId();
  if (!frame || user?.weather !== true) return null;
  const choose = (next: Choice) => {
    if (busy) return;
    if (next !== "here") {
      chooseWeather(userId, next);
      return;
    }
    setBusy(true);
    runInBackground(
      askPhone(userId)
        .then((asked) => {
          chooseWeather(userId, asked === "refused" ? "office" : "here");
          say(asked);
        })
        .finally(() => setBusy(false))
    );
  };
  return (
    <fieldset className="mt-3 grid min-w-0 gap-2" aria-describedby={`${id}-help`} aria-busy={busy}>
      <legend className="mb-2 text-sm font-medium">Weather for</legend>
      <div className="wx-choice">
        {WEATHER_CHOICES.filter((one) => one !== "here" || canLocate()).map((one) => (
          <label key={one}>
            <input type="radio" name={`${id}-weather`} value={one} checked={choice === one} onChange={() => choose(one)} />
            <span>{busy && one === "here" ? "Asking…" : CHOICE_WORDS[one]}</span>
          </label>
        ))}
      </div>
      <p id={`${id}-help`} className="text-xs text-muted-foreground">
        For “Where I am” your phone rounds your position to about 11 km before it sends it. It goes to the Norwegian weather institute without your name. TimeSphere does not store it or use it for attendance. If you refuse the location here, the app may not have it for punching in either, until you allow it again. This choice is kept on this phone.
      </p>
      <WeatherCredit />
    </fieldset>
  );
}

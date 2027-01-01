/**
 * WHAT: everything the forecast says, in a sheet on a phone and in a dialog on a computer: the sky of that weather, drawn and moving for a
 * moment from each opening, the figures, the next hours and whom the data belongs to.
 * WHO renders this: use-weather-details.tsx, from the chip and the line of the phone Home and from the banner of the dashboard.
 */
import { CITY_CREDIT, WEATHER_CREDITS, WEATHER_LICENCE, type LocalWeather, type WeatherHour } from "@timesheet/shared";
import { usePhoneFrame } from "../../../lib/phone-look";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../../ui/dialog";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../../ui/sheet";
import { WeatherIcon } from "./parts";
import { clockIn, coordinatesText, detailFacts, detailsTitle, placeName, todayText } from "./readings";
import type { HomeWeather } from "./use-local-weather";
import { WeatherSky } from "./WeatherSky";
import { weatherWord } from "./words";
import "./weather-details.css";

interface Props {
  home: HomeWeather;
  weather: LocalWeather;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Sun, moon or stars behind, the weather in front. White words stand on every one of these skies (weather-details.css). */
function Stage({ weather }: Readonly<{ weather: LocalWeather }>) {
  const bright = weather.code === "clear" || weather.code === "cloud" || weather.code === "heat";
  return (
    <div className="wxd-stage" data-code={weather.code} data-night={weather.night ? "" : undefined}>
      <div className="wxd-art" aria-hidden="true">
        {weather.night && bright && <span className="wxd-stars" />}
        {bright && <span className="wxd-sun" />}
        <WeatherSky weather={weather} look="professional" light={false} />
      </div>
      <div className="wxd-now">
        <p className="wxd-figure">
          <WeatherIcon weather={weather} />
          <span>{weather.temperature}°</span>
        </p>
        <p className="wxd-word">{weatherWord(weather.code)}</p>
        {weather.today && <p className="wxd-rest">{todayText(weather.today)}</p>}
      </div>
    </div>
  );
}

function Hours({ hours }: Readonly<{ hours: readonly WeatherHour[] }>) {
  const now = Date.now();
  const ahead = hours.filter((hour) => Date.parse(hour.at) > now);
  if (ahead.length === 0) return null;
  return (
    <section aria-label="Next hours">
      <h3 className="wxd-head">Next hours</h3>
      {/* A row that scrolls has to be reachable with keys. */}
      <ul className="wxd-hours focus-ring" tabIndex={0}>
        {ahead.map((hour) => (
          <li key={hour.at}>
            <span>{clockIn(hour.at)}</span>
            <WeatherIcon weather={hour} />
            <span className="sr-only">{weatherWord(hour.code)}</span>
            <b>{hour.temperature}°</b>
          </li>
        ))}
      </ul>
    </section>
  );
}

const within = (metres: number) => (metres < 1_000 ? `${metres} m` : `${Math.round(metres / 1_000)} km`);

/** Where the figures are of, how sure that is, and of when. */
function Where({ home, weather }: Readonly<Pick<Props, "home" | "weather">>) {
  let accuracy = "";
  if (weather.approx) accuracy = weather.accuracyKm ? `from your internet address, within about ${weather.accuracyKm} km` : "from your internet address";
  else if (home.accuracyM !== null) accuracy = `your device is sure to about ${within(home.accuracyM)}`;
  return (
    <p className="wxd-where">
      <b>{placeName(weather)}</b>
      {weather.coordinates && <span>{coordinatesText(weather)}</span>}
      <span>{[`Forecast for ${clockIn(weather.at)}`, accuracy].filter(Boolean).join(", ")}.</span>
    </p>
  );
}

/** Both licences ask for it: whose figures, the licence, and that they were worked on. In words that nobody can read as a place. */
function Credits({ weather }: Readonly<Pick<Props, "weather">>) {
  const { text, url } = WEATHER_CREDITS[weather.source];
  return (
    <div className="wxd-credits">
      <p>
        {"Forecast data: "}
        <a className="focus-ring" href={url} target="_blank" rel="noreferrer">{text}</a>
        {" ("}
        <a className="focus-ring" href={WEATHER_LICENCE.url} target="_blank" rel="noreferrer">{WEATHER_LICENCE.text}</a>
        ), calculated for your location
      </p>
      {weather.place && (
        <p>
          <a className="focus-ring" href={CITY_CREDIT.url} target="_blank" rel="noreferrer">{CITY_CREDIT.text}</a>
        </p>
      )}
    </div>
  );
}

function Body({ home, weather }: Readonly<Pick<Props, "home" | "weather">>) {
  const facts = detailFacts(weather, Date.now());
  return (
    <div className="wxd">
      <Stage weather={weather} />
      <Where home={home} weather={weather} />
      {home.note && <p className="wxd-note">{home.note}</p>}
      {facts.length > 0 && (
        <dl className="wxd-facts">
          {facts.map(({ key, label, value, more, icon: Icon }) => (
            <div key={key}>
              <dt>
                <Icon aria-hidden="true" />
                {label}
              </dt>
              <dd>
                <b>{value}</b>
                {more && <span>{more}</span>}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {weather.hours && <Hours hours={weather.hours} />}
      <Credits weather={weather} />
    </div>
  );
}

export default function WeatherDetails({ home, weather, open, onOpenChange }: Readonly<Props>) {
  const frame = usePhoneFrame();
  const title = detailsTitle(weather);
  const about = weather.approx ? "An approximate place: your device did not give its position." : "Where you are now.";
  if (frame) {
    return (
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent side="bottom" className="mx-auto max-h-[92dvh] max-w-lg overflow-y-auto overflow-x-hidden">
          <SheetHeader className="pr-8 text-left">
            <SheetTitle>{title}</SheetTitle>
            <SheetDescription>{about}</SheetDescription>
          </SheetHeader>
          <Body home={home} weather={weather} />
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader className="pr-8">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{about}</DialogDescription>
        </DialogHeader>
        <Body home={home} weather={weather} />
      </DialogContent>
    </Dialog>
  );
}

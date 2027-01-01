/**
 * WHAT: the head of the dashboard on a computer: the sky of the hour with the sun or moon on its arc, the greeting, the weather, and the
 * page's own controls. The sky, the greeting, the festivals and the weather are those of the phone Home (components/phone).
 * WHO renders this: pages/Dashboard.tsx, outside the phone frame.
 *
 * Without weather the sky is complete. The weather moves for under five seconds, then rests, as on the phone; with less movement asked for
 * nothing moves.
 */
import type { LocalWeather } from "@timesheet/shared";
import { MapPin } from "lucide-react";
import { lazy, Suspense, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { currentTheme, subscribeTheme } from "../../lib/theme";
import { fileUrl } from "../../services/api";
import { useAuthStore } from "../../store/auth";
import { initialsFor } from "../AccountMenu";
import { useMyToday } from "../PunchIn";
import { greeting, hasPunchDay, saysHoliday, todayOnClockOf } from "../phone/home/logic";
import { useHolidays } from "../phone/home/reads";
import { arcPlace, skyAt, sunAt, type Festival, type Sky } from "../phone/home/sky";
import { useNow } from "../phone/home/use-now";
import { bannerFacts, coordinatesText, placeName, todayText, useLocalWeather, useWeatherDetails, WeatherIcon, WeatherLocation, WeatherSetupLink, WeatherSky, weatherWord, type HomeWeather } from "../phone/weather";
import { Avatar, AvatarFallback, AvatarImage } from "../ui/avatar";
import "./day-header.css";

const Decorations = lazy(() => import("../phone/home/Festival"));

const ARC = (hour: number) => Array.from({ length: 21 }, (_, i) => `${i ? "L" : "M"}${i * 5} ${sunAt(i * 5, hour).y * 100}`).join(" ");

function Heavens({ hour, festival }: Readonly<{ hour: number; festival?: Festival }>) {
  const { x, moon } = arcPlace(hour);
  const y = sunAt(x, hour).y;
  return (
    <div className="dh-heavens" aria-hidden="true">
      <svg className="dh-arc" viewBox="0 0 100 100" preserveAspectRatio="none">
        <path d={ARC(hour)} />
      </svg>
      <span className="dh-sun" data-moon={moon ? "" : undefined} style={{ left: `${x}%`, top: `${y * 100}%` }} />
      {festival && festival !== "holiday" && (
        <Suspense fallback={null}>
          <Decorations festival={festival} />
        </Suspense>
      )}
    </div>
  );
}

function Hills({ sky }: Readonly<{ sky: Sky }>) {
  return (
    <svg className="dh-hills" viewBox="0 0 1200 80" preserveAspectRatio="none" aria-hidden="true">
      <path fill={sky.colours[2]} d="M0 42c150-40 260-8 390 2s250-40 420-30 270 36 390 6v60H0z" />
      <path fill={sky.colours[3]} d="M0 66c190-30 330 2 520 2s300-30 450-22 170 16 230 10v24H0z" />
    </svg>
  );
}

function Weather({ home, onOpen }: Readonly<{ home: HomeWeather; onOpen: () => void }>) {
  const { weather, note } = home;
  return (
    <div className="dh-weather">
      {weather && <Reading home={home} weather={weather} onOpen={onOpen} />}
      {note && <p className="dh-note">{note}</p>}
      <WeatherSetupLink weather={weather} />
    </div>
  );
}

/** Where, the sky and the degrees, what it feels like and how warm and cold the rest of the day gets. */
function Reading({ home, weather, onOpen }: Readonly<{ home: HomeWeather; weather: LocalWeather; onOpen: () => void }>) {
  const { feelsLike, today } = weather;
  return (
    <button type="button" className="dh-reading focus-ring" aria-haspopup="dialog" onClick={onOpen}>
      <span className="sr-only">{home.label}. </span>
      <span className="dh-place">
        <MapPin aria-hidden="true" />
        <span className="dh-city">{placeName(weather)}</span>
      </span>
      {weather.coordinates && <span className="dh-at">{coordinatesText(weather)}</span>}
      <span className="dh-now" aria-hidden="true">
        <WeatherIcon weather={weather} />
        <span className="dh-degrees">{weather.temperature}°</span>
        <span className="dh-word">{weatherWord(weather.code)}</span>
      </span>
      {(feelsLike !== undefined || today) && (
        <span className="dh-feels">
          {feelsLike !== undefined && <span>{`Feels like ${feelsLike}°`}</span>}
          {today && (
            <span>
              <span className="sr-only">{todayText(today)}</span>
              <span aria-hidden="true">{`${today.rest ? "Rest of day " : ""}${today.high}° / ${today.low}°`}</span>
            </span>
          )}
        </span>
      )}
      <span className="sr-only">. Weather details</span>
    </button>
  );
}

/** One quiet line of figures, and the button to the rest. */
function Facts({ weather, onOpen }: Readonly<{ weather: LocalWeather; onOpen: () => void }>) {
  const facts = bannerFacts(weather, Date.now());
  if (facts.length === 0) return null;
  return (
    <div className="dh-facts-room">
      <button type="button" className="dh-facts focus-ring" aria-haspopup="dialog" onClick={onOpen}>
        {facts.map(({ key, label, value, icon: Icon }) => (
          <span key={key} className="dh-fact" data-fact={key}>
            <Icon aria-hidden="true" />
            <span className="dh-value">{value}</span>
            <span className="dh-label">{label}</span>
          </span>
        ))}
        <span className="sr-only">. Weather details</span>
      </button>
    </div>
  );
}

export function DayHeader({ role, actions }: Readonly<{ role?: string; actions: ReactNode }>) {
  const user = useAuthStore((s) => s.user);
  const theme = useSyncExternalStore(subscribeTheme, currentTheme, () => "light" as const);
  // Where the person is now: greeting, date and sky follow the device's clock. Shift and punch keep their own zone.
  const clock = useNow();
  const hour = clock.getHours() + clock.getMinutes() / 60;
  // The Classic sky: it has a morning, a day, an evening and a night of its own.
  const sky = skyAt("classic", theme === "dark", hour);
  const today = useMyToday();
  const data = hasPunchDay(today.data) ? todayOnClockOf(today.data, user?.timezone) : null;
  const { greeting: festive } = useHolidays(data, clock);
  const home = useLocalWeather();
  const more = useWeatherDetails(home);
  const photo = fileUrl(user?.avatarUrl);
  const vars = { "--hero-ink": sky.ink, "--hero-soft": sky.soft, "--dh-top": sky.colours[0], "--dh-low": sky.colours[1] } as CSSProperties;
  return (
    <div className="grid min-w-0 gap-2">
      <header className="dh" data-light={sky.light ? "" : undefined} style={vars}>
        <Hills sky={sky} />
        {/* A sky with lanterns or colours has no weather. */}
        {(!festive || festive.festival === "holiday") && (
          <div className="dh-sky-weather" aria-hidden="true">
            <WeatherSky weather={home.weather} look="classic" light={sky.light} />
          </div>
        )}
        <div className="dh-who">
          <Avatar className="dh-face" aria-hidden="true">
            {photo ? <AvatarImage src={photo} alt="" /> : null}
            <AvatarFallback>{initialsFor(user?.name)}</AvatarFallback>
          </Avatar>
          <div className="min-w-0">
            <h1>{greeting(clock, user?.name)}</h1>
            <p className="dh-date">{clock.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}</p>
            {role && <h2>{role}</h2>}
            {festive && !(festive.festival === "holiday" && saysHoliday(data)) && <p className="dh-greeting">{festive.text}</p>}
          </div>
        </div>
        <Heavens hour={hour} festival={festive?.festival} />
        <Weather home={home} onOpen={more.open} />
        <div className="dh-foot">
          {home.weather && <Facts weather={home.weather} onOpen={more.open} />}
          <div className="dh-actions">{actions}</div>
        </div>
      </header>
      <WeatherLocation home={home} />
      {more.details}
    </div>
  );
}

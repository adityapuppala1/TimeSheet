/**
 * The weather for Home (the phone's, and the header of the dashboard): where the person is now, as their device says, else roughly where
 * their internet address is. Never their office.
 *
 * It never holds Home up: `weather` is null until there is one, and stays null when anything fails. Use it on Home only, because the
 * position is asked for only while Home is open.
 */
import type { LocalWeather } from "@timesheet/shared";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { weatherApi } from "../../../services/weather-api";
import { useAuthStore } from "../../../store/auth";
import { askPosition, canLocate, PLACE_MS, useWeatherChoice, usePrompting, whereNow } from "./place";
import { noteText, stillNow, weatherLabel } from "./words";

const MINUTE = 60_000;

interface Read {
  weather: LocalWeather | null;
  /** The person's device does not give its position, because they or it said no. */
  blocked: boolean;
  accuracyM: number | null;
  /** Times in a row that no weather came. */
  misses: number;
}

export const weatherKey = (userId: string) => ["local-weather", userId];

/** One minute after a miss, then twice as long each time, up to half an hour. */
export const retryMs = (misses: number) => Math.min(PLACE_MS, MINUTE * 2 ** Math.max(0, misses - 1));

/** How long an answer is not read again. An approximate one of somebody who has not said no is never fresh. */
function freshMs(read: Read | undefined): number {
  if (!read?.weather) return read?.misses ? retryMs(read.misses) : 0;
  return read.weather.approx && !read.blocked ? 0 : PLACE_MS;
}

function againMs(read: Read | undefined): number | false {
  if (read?.weather) return PLACE_MS;
  return read?.misses ? retryMs(read.misses) : false;
}

async function readWeather(client: QueryClient, userId: string): Promise<Read> {
  const before = client.getQueryData<Read>(weatherKey(userId));
  // Nothing is read while nobody looks. It is read when the page comes into view.
  if (document.hidden) return before ?? { weather: null, blocked: false, accuracyM: null, misses: 0 };
  const found = await whereNow(userId);
  const blocked = found === "refused";
  const spot = found && found !== "refused" ? found : null;
  // With a position there is no second try with a rough one: that can be another city.
  const weather = await (spot ? weatherApi.at(spot.place) : weatherApi.rough()).catch(() => null);
  return { weather, blocked, accuracyM: spot?.accuracyM ?? null, misses: weather ? 0 : (before?.misses ?? 0) + 1 };
}

export interface HomeWeather {
  /** null: draw nothing. */
  weather: LocalWeather | null;
  /** For a screen reader, on the chip. */
  label: string;
  /** One line that helps, or null. */
  note: string | null;
  /** The browser's or phone's question is open: say why it asks. */
  asking: boolean;
  /** The person or the browser said no. */
  blocked: boolean;
  /** Not null after a "no" or with an approximate place: what the button does. Call it from the tap itself. */
  locateMe: (() => Promise<"found" | "refused" | "none">) | null;
  /** Of the device's position, in metres. */
  accuracyM: number | null;
}

export function useLocalWeather(): HomeWeather {
  const user = useAuthStore((s) => s.user);
  const userId = user?.id ?? "";
  const kept = useWeatherChoice(userId);
  const prompting = usePrompting();
  const client = useQueryClient();
  const on = Boolean(userId) && user?.weather === true && kept.choice !== "off";
  // Without the place: a key is seen in many tools.
  const key = weatherKey(userId);
  const query = useQuery({
    queryKey: key,
    queryFn: () => readWeather(client, userId),
    enabled: on,
    retry: false,
    // Again when Home is opened again, or comes back into view, once it is no longer fresh.
    staleTime: (q) => freshMs(q.state.data),
    refetchOnMount: true,
    refetchOnWindowFocus: true,
    refetchInterval: (q) => againMs(q.state.data),
    refetchIntervalInBackground: false
  });

  const now = Date.now();
  const weather = on && query.data?.weather && stillNow(query.data.weather, now) ? query.data.weather : null;
  const locateMe = async () => {
    const found = await askPosition(userId);
    await client.invalidateQueries({ queryKey: key });
    if (found === "refused") return "refused";
    return found ? "found" : "none";
  };
  const blocked = on && (kept.refused === true || query.data?.blocked === true);
  return {
    weather,
    label: weather ? weatherLabel(weather) : "",
    note: weather?.note ? noteText(weather.note, user?.timezone, now) || null : null,
    asking: on && prompting,
    blocked,
    locateMe: on && canLocate() && (blocked || weather?.approx === true) ? locateMe : null,
    accuracyM: query.data?.accuracyM ?? null
  };
}

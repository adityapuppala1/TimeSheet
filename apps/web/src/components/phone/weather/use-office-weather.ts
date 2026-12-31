/**
 * The weather for the phone Home: where the person is, if they chose that and the phone tells, else at their office, else none.
 *
 * It never holds Home up: `weather` is null until there is one, and stays null when anything fails. Use it on Home only, because the phone's
 * position may be asked for only while Home is open.
 */
import type { OfficeWeather } from "@timesheet/shared";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { localDateKey } from "../../../lib/local-day";
import { usePhoneFrame } from "../../../lib/phone-look";
import { runInBackground } from "../../../lib/run-in-background";
import { weatherApi } from "../../../services/weather-api";
import { useAuthStore } from "../../../store/auth";
import { askPhone, chooseWeather, mayOffer, offered, quietPlace, useWeatherChoice, type Asked } from "./place";
import { noteText, stillNow, weatherLabel } from "./words";

const MINUTE = 60_000;

interface Read {
  weather: OfficeWeather | null;
  here: boolean;
  /** The person wants it where they are, and the phone asks them again. */
  tap: boolean;
}

async function readWeather(userId: string, wantsHere: boolean): Promise<Read> {
  const place = wantsHere ? await quietPlace(userId) : null;
  if (place && place !== "tap") {
    const weather = await weatherApi.at(place).catch(() => null);
    if (weather) return { weather, here: true, tap: false };
  }
  return { weather: await weatherApi.office(), here: false, tap: place === "tap" };
}

export interface HomeWeather {
  /** null: draw nothing. */
  weather: OfficeWeather | null;
  /** For a screen reader, on the chip. */
  label: string;
  /** One line that helps, or null. */
  note: string | null;
  /** null: offer nothing. `accept` opens the phone's question, so call it from the tap itself. */
  offer: { accept: () => Promise<Asked>; dismiss: () => void } | null;
}

export function useOfficeWeather(): HomeWeather {
  const user = useAuthStore((s) => s.user);
  const userId = user?.id ?? "";
  const frame = usePhoneFrame();
  const kept = useWeatherChoice(userId);
  const on = frame && Boolean(userId) && user?.weather === true && kept.choice !== "off";
  const here = kept.choice === "here";
  const query = useQuery({
    // Without the place: a key is seen in many tools.
    queryKey: ["phone-weather", userId, here],
    queryFn: () => readWeather(userId, here),
    enabled: on,
    retry: false,
    staleTime: (q) => (q.state.data?.weather ? 30 * MINUTE : 5 * MINUTE),
    refetchInterval: 30 * MINUTE,
    refetchIntervalInBackground: false
  });
  const [today] = useState(() => localDateKey(new Date()));
  const offers = on && (mayOffer(kept, today) || query.data?.tap === true);
  useEffect(() => {
    if (offers) offered(userId);
  }, [offers, userId]);

  const now = Date.now();
  const weather = on && query.data?.weather && stillNow(query.data.weather, now) ? query.data.weather : null;
  const declined = useRef(false);
  const accept = async () => {
    declined.current = false;
    const asked = await askPhone(userId);
    // "No, thanks" while the phone was still asking is the later word.
    chooseWeather(userId, asked === "refused" || declined.current ? "office" : "here");
    if (here) runInBackground(query.refetch());
    return asked;
  };
  return {
    weather,
    label: weather ? weatherLabel(weather, query.data?.here === true) : "",
    note: weather?.note ? noteText(weather.note, user?.timezone, now) || null : null,
    offer: offers ? { accept, dismiss: () => { declined.current = true; chooseWeather(userId, "office"); } } : null
  };
}

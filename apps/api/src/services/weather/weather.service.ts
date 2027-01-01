/**
 * The weather for one person, where they are now: at the position their device sent, else at a rough one from their internet address. Never
 * at their office or their home.
 *
 * A position is used for this one answer. It is rounded before anything else happens to it and is never written anywhere: not in the
 * database, not in a log, not in the audit log. It has nothing to do with attendance and never meets a punch.
 */
import { PHONE_PLACE_DECIMALS, roundPlace, type LocalWeather, type WeatherNote, type WeatherPlace } from "@timesheet/shared";
import { serverTimezone } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { AppError } from "../../middleware/error.js";
import { cityNear } from "./city.js";
import { shiftEndUtc } from "../attendance-day-status.js";
import { getMyToday } from "../attendance-punch.service.js";
import { forecastFor, wouldAsk } from "./forecast-memory.js";
import { endNote, heatNote, stormNote, weatherNow, wetAhead, whole, type Forecast, type ForecastHour } from "./forecast.js";
import { roughPlaceOf, type ViaHeaders } from "./ip-place.js";
import { readingsNow, type LocalClock } from "./readings.js";
import { weatherIsOn } from "./settings.js";

const HOUR = 3_600_000;
/** A position is about a kilometre wide, so somebody on a train passes several. */
export const NEW_PLACES_AN_HOUR = 12;
/** How often each person made this server ask for a new place. Times only: which places they were is not kept. */
const newPlaces = new Map<string, number[]>();

/** Nobody can use this server to walk over the map with the weather service. */
function countNewPlace(userId: string, now: number): () => void {
  const key = `${requireTenantContext().orgId}:${userId}`;
  if (newPlaces.size > 5_000) for (const [other, times] of newPlaces) if (now - times.at(-1)! >= HOUR) newPlaces.delete(other);
  const times = (newPlaces.get(key) ?? []).filter((at) => now - at < HOUR);
  if (times.length >= NEW_PLACES_AN_HOUR) throw new AppError(429, "Too many places. Try again in an hour.", { code: "WEATHER_TOO_MANY_PLACES" });
  newPlaces.set(key, [...times, now]);
  // For when no question to the service came of it after all.
  return () => newPlaces.set(key, (newPlaces.get(key) ?? []).slice(0, -1));
}

/** undefined: the phone sent none. The message never repeats what came. */
export function phonePlaceOf(body: unknown): WeatherPlace | undefined {
  if (body === undefined || body === null) return undefined;
  const refuse = () => new AppError(422, "Send latitude and longitude, or nothing.", { code: "WEATHER_BAD_PLACE" });
  if (typeof body !== "object" || Array.isArray(body)) throw refuse();
  const { latitude, longitude, ...more } = body as Record<string, unknown>;
  if (Object.keys(more).length > 0) throw refuse();
  if (latitude === undefined && longitude === undefined) return undefined;
  const place = roundPlace(latitude, longitude, PHONE_PLACE_DECIMALS);
  if (!place) throw refuse();
  return place;
}

/** When today's shift ends. null: not known, not at work today, or gone already. */
async function shiftEndOf(userId: string, now: Date): Promise<number | null> {
  const [today, person] = await Promise.all([getMyToday(userId, now), prisma.user.findUnique({ where: { id: userId }, select: { timezone: true } })]);
  const { shift, dateKey, record } = today;
  if (!today.enabled || !today.isWorkingDay || !shift || !dateKey) return null;
  // Part of the day off moves the end, and nobody says where to.
  if (today.leaveToday || record?.punchOutAt) return null;
  return shiftEndUtc(dateKey, shift, person?.timezone, serverTimezone).getTime();
}

async function noteFor(userId: string, hours: readonly ForecastHour[], now: Date): Promise<WeatherNote | null> {
  const at = now.getTime();
  const storm = stormNote(hours, at);
  if (storm) return storm;
  // A note is an extra: without it the weather is still right.
  const end = wetAhead(hours, at) ? await shiftEndOf(userId, now).catch(() => null) : null;
  return endNote(hours, at, end) ?? heatNote(hours, at);
}

/** The forecast for a position a device sent. It counts as a new place only when a question to the service starts. */
async function forecastOfDevice(userId: string, place: WeatherPlace): Promise<Forecast | null> {
  const giveBack = wouldAsk(place) ? countNewPlace(userId, Date.now()) : null;
  let started = false;
  const forecast = await forecastFor(place, () => (started = true));
  if (!started) giveBack?.();
  return forecast;
}

/** The clock in the person's profile, which their own device set. Only the Norwegian forecast needs it: it does not know the clock of a place. */
async function clockOf(userId: string, { longitude }: WeatherPlace): Promise<LocalClock> {
  const person = await prisma.user.findUnique({ where: { id: userId }, select: { timezone: true } });
  return { timeZone: person?.timezone?.trim() || serverTimezone, longitude };
}

/** null: nothing to show. `body`: what the device sent. `address`: the request's internet address, as the proxy setting gives it. */
export async function weatherFor(userId: string, body: unknown, address: string | undefined, headers: ViaHeaders = {}): Promise<LocalWeather | null> {
  const sent = phonePlaceOf(body);
  if (!(await weatherIsOn())) return null;
  const now = new Date();
  const rough = sent ? null : await roughPlaceOf(address, headers);
  const place = sent ?? rough?.place;
  let forecast: Forecast | null = null;
  if (sent) forecast = await forecastOfDevice(userId, sent);
  else if (place) forecast = await forecastFor(place);
  const moment = forecast ? weatherNow(forecast, now.getTime()) : null;
  if (!place || !forecast || !moment) return null;
  const note = await noteFor(userId, forecast.hours, now);
  const clock = forecast.days.length > 0 ? undefined : await clockOf(userId, place);
  const city = rough ? rough.city : await cityNear(place);
  return {
    source: forecast.source,
    code: moment.code,
    temperature: whole(moment.temperature),
    night: moment.night,
    at: new Date(moment.at).toISOString(),
    coordinates: place,
    approx: rough !== null,
    ...(rough?.accuracyKm ? { accuracyKm: rough.accuracyKm } : {}),
    ...readingsNow(forecast, moment, now.getTime(), clock),
    ...(city ? { place: city } : {}),
    ...(note ? { note } : {})
  };
}

/** For tests. */
export const forgetNewPlaces = () => newPlaces.clear();

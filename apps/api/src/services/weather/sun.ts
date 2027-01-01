/**
 * Sunrise, sunset and whether the sun is down, worked out on this server: the Norwegian Meteorological Institute's forecast has none of it.
 * The approximate solar coordinates of the Astronomical Almanac (U.S. Naval Observatory): right to about a minute away from the poles. Pure.
 */
import type { WeatherPlace } from "@timesheet/shared";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Noon of 1 January 2000, UTC. */
const EPOCH = Date.UTC(2000, 0, 1, 12);
/** The sun's upper edge on the horizon, with the bending of its light. */
const HORIZON = Math.sin(rad(-0.833));

function rad(degrees: number): number {
  return (degrees * Math.PI) / 180;
}
const deg = (radians: number) => (radians * 180) / Math.PI;
/** Into -180 to 180. */
const turned = (degrees: number) => ((((degrees + 180) % 360) + 360) % 360) - 180;

/** The sun's declination in radians, and how far it is past its highest point there, in degrees. */
function sunAt(longitude: number, at: number): { declination: number; past: number } {
  const days = (at - EPOCH) / DAY;
  const anomaly = rad(357.529 + 0.98560028 * days);
  const ecliptic = rad(280.459 + 0.98564736 * days + 1.915 * Math.sin(anomaly) + 0.02 * Math.sin(2 * anomaly));
  const tilt = rad(23.439 - 0.00000036 * days);
  const ascension = deg(Math.atan2(Math.cos(tilt) * Math.sin(ecliptic), Math.cos(ecliptic)));
  const sidereal = 15 * (18.697374558 + 24.06570982441908 * days);
  return { declination: Math.asin(Math.sin(tilt) * Math.sin(ecliptic)), past: turned(sidereal + longitude - ascension) };
}

export function isNight({ latitude, longitude }: WeatherPlace, at: number): boolean {
  const { declination, past } = sunAt(longitude, at);
  const height = Math.sin(rad(latitude)) * Math.sin(declination) + Math.cos(rad(latitude)) * Math.cos(declination) * Math.cos(rad(past));
  return height < HORIZON;
}

/** The sunrise (-1) or sunset (1) beside the noon near `noon`. null: the sun does neither that day. */
function eventBy({ latitude, longitude }: WeatherPlace, noon: number, side: -1 | 1): number | null {
  let at = noon;
  // The sun moves on a little meanwhile: three rounds are right to a second.
  for (let round = 0; round < 3; round += 1) {
    const { declination, past } = sunAt(longitude, at);
    const cosine = (HORIZON - Math.sin(rad(latitude)) * Math.sin(declination)) / (Math.cos(rad(latitude)) * Math.cos(declination));
    if (Math.abs(cosine) > 1) return null;
    at += ((side * deg(Math.acos(cosine)) - past) / 15) * HOUR;
  }
  return Math.round(at);
}

/** From the day before `from` to three days after it, in order. */
export function sunTimes(place: WeatherPlace, from: number): { sunrises: number[]; sunsets: number[] } {
  const noons = [-1, 0, 1, 2, 3].map((day) => {
    const about = from + day * DAY;
    return about - (sunAt(place.longitude, about).past / 15) * HOUR;
  });
  const all = (side: -1 | 1) => noons.flatMap((noon) => eventBy(place, noon, side) ?? []);
  return { sunrises: all(-1), sunsets: all(1) };
}

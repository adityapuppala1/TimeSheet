/**
 * The name of the city a rounded position lies in, from a list on this server (city-list.ts, GeoNames). Nothing is asked of anybody else,
 * and nothing is kept or logged about the position.
 *
 * The position is only right to some kilometres, so the nearest dot is not the answer: a city reaches as far as it is big, and the one whose
 * reach the position lies deepest in wins, unless a city many times its size reaches there too. A suburb of Hyderabad says Hyderabad, a
 * town of its own keeps its name.
 */
import type { WeatherCity, WeatherPlace } from "@timesheet/shared";

interface City {
  city: string;
  country: string;
  region?: string;
  latitude: number;
  longitude: number;
  people: number;
  /** Kilometres. */
  reach: number;
}

/** No city this near: no name. */
const FARTHEST_KM = 50;
const DEGREE_KM = 111.2;
const LEAST_REACH_KM = 5;
/** So many times as big, and a place within the reach is part of it. */
const SWALLOWS = 10;

const rad = (degrees: number) => (degrees * Math.PI) / 180;
/** Flat, which is near enough within 50 km. */
function kmBetween(a: WeatherPlace, b: WeatherPlace): number {
  const across = ((b.longitude - a.longitude + 540) % 360) - 180;
  return DEGREE_KM * Math.hypot(b.latitude - a.latitude, across * Math.cos(rad((a.latitude + b.latitude) / 2)));
}

/** One square of one degree. */
const cellOf = (latitude: number, longitude: number) => (Math.floor(latitude) + 90) * 360 + ((Math.floor(longitude) + 540) % 360);

function gridOf(list: string, regionList: string): Map<number, City[]> {
  const regions = new Map(regionList.split("\n").map((line) => line.split("|") as [string, string]));
  const grid = new Map<number, City[]>();
  for (const line of list.split("\n")) {
    const [city, country, latitude, longitude, thousands, code] = line.split("|");
    if (!city || !country) continue;
    const people = Number(thousands) * 1_000;
    const one = { city, country, region: regions.get(`${country}.${code}`), latitude: Number(latitude), longitude: Number(longitude), people, reach: Math.max(LEAST_REACH_KM, Math.sqrt(people) / 150) };
    const key = cellOf(one.latitude, one.longitude);
    const cell = grid.get(key);
    if (cell) cell.push(one);
    else grid.set(key, [one]);
  }
  return grid;
}

/** Read on first use: a server without weather never holds it. */
let grid: Promise<Map<number, City[]>> | null = null;
const theGrid = () => (grid ??= import("./city-list.js").then(({ CITY_LIST, REGION_LIST }) => gridOf(CITY_LIST, REGION_LIST)));

function around(cells: Map<number, City[]>, { latitude, longitude }: WeatherPlace): City[] {
  // Degrees of longitude grow narrow towards the poles.
  const wide = Math.min(180, Math.ceil(FARTHEST_KM / (DEGREE_KM * Math.max(0.01, Math.cos(rad(latitude))))));
  const found: City[] = [];
  for (let north = -1; north <= 1; north++) for (let east = -wide; east <= wide; east++) found.push(...(cells.get(cellOf(latitude + north, longitude + east)) ?? []));
  return found;
}

/** undefined: no city near enough. */
export async function cityNear(place: WeatherPlace): Promise<WeatherCity | undefined> {
  const near = around(await theGrid(), place)
    .map((one) => ({ one, km: kmBetween(place, one) }))
    .filter(({ km }) => km <= FARTHEST_KM)
    .sort((a, b) => a.km / a.one.reach - b.km / b.one.reach);
  const first = near[0]?.one;
  if (!first) return undefined;
  const over = near.filter(({ one, km }) => km <= one.reach && one.people >= SWALLOWS * first.people).sort((a, b) => b.one.people - a.one.people)[0];
  const { city, country, region } = over?.one ?? first;
  return region && region !== city ? { city, region, country } : { city, country };
}

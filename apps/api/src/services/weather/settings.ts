/** The workspace's switch for the weather on the phone Home, and where its office is. */
import { OFFICE_PLACE_DECIMALS, roundPlace, weatherSettingsSchema, type WeatherPlace, type WeatherSettings, type WeatherSettingsView } from "@timesheet/shared";
import { env } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { AppError } from "../../middleware/error.js";
import { ShortCache } from "../../utils/short-cache.js";
import { isUniqueViolation } from "../../utils/unique-index.js";
import { audit } from "../audit.service.js";

const ID = "global";
const kept = new ShortCache<WeatherSettings>();

/** What the operator of the server has to do first. null: nothing. */
export const weatherServerProblem = (): string | null =>
  env.WEATHER_CONTACT.trim() ? null : "The server has no contact for the weather service yet. Whoever runs the server sets WEATHER_CONTACT to an email address or website of your company, and starts it again.";

/** A column of the database, as a rounded position. */
export function placeOf(latitude: unknown, longitude: unknown): WeatherPlace | null {
  return latitude === null || longitude === null ? null : roundPlace(Number(latitude), Number(longitude), OFFICE_PLACE_DECIMALS);
}

async function read(): Promise<WeatherSettings> {
  const row = await prisma.weatherSettings.findUnique({ where: { id: ID }, select: { enabled: true, latitude: true, longitude: true } });
  return { enabled: row?.enabled === true, office: row ? placeOf(row.latitude, row.longitude) : null };
}

/** Another copy of the server follows a change within seconds. */
export const weatherSettings = (): Promise<WeatherSettings> => kept.get(requireTenantContext().orgId, read);

/** The server may ask, and the workspace wants it. */
export const weatherIsOn = async (): Promise<boolean> => weatherServerProblem() === null && (await weatherSettings()).enabled;

export async function viewWeatherSettings(): Promise<WeatherSettingsView> {
  const [settings, sites] = await Promise.all([
    read(),
    prisma.attendanceSite.findMany({ where: { enabled: true }, orderBy: { name: "asc" }, take: 200, select: { id: true, name: true, latitude: true, longitude: true } })
  ]);
  const problem = weatherServerProblem();
  return {
    ...settings,
    server: { ready: problem === null, problem },
    sites: sites.flatMap(({ id, name, latitude, longitude }) => {
      const place = placeOf(latitude, longitude);
      return place ? [{ id, name, ...place }] : [];
    })
  };
}

export async function saveWeatherSettings(actor: { id: string; ip?: string }, body: unknown): Promise<WeatherSettingsView> {
  const { enabled, office } = weatherSettingsSchema.parse(body);
  const problem = weatherServerProblem();
  // Switching off always works.
  if (enabled && problem !== null) throw new AppError(409, problem, { code: "WEATHER_NO_CONTACT" });
  const place = office ? roundPlace(office.latitude, office.longitude, OFFICE_PLACE_DECIMALS) : null;
  const row = { enabled, latitude: place?.latitude ?? null, longitude: place?.longitude ?? null, updatedById: actor.id };
  const save = () => prisma.weatherSettings.upsert({ where: { id: ID }, create: { id: ID, ...row }, update: row, select: { id: true } });
  // Two at once on a new workspace: the second one finds the row of the first.
  await save().catch((error: unknown) => (isUniqueViolation(error) ? save() : Promise.reject(error)));
  kept.forget(requireTenantContext().orgId);
  await audit(actor.id, "workspace.weather_updated", "WeatherSettings", ID, { enabled, officeSet: place !== null }, { ipAddress: actor.ip });
  return viewWeatherSettings();
}

/** For tests. */
export const forgetWeatherSettings = () => kept.reset();

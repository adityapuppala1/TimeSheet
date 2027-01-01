/** The workspace's switch for the weather on Home. */
import { weatherSettingsSchema, type WeatherSettings } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { ShortCache } from "../../utils/short-cache.js";
import { isUniqueViolation } from "../../utils/unique-index.js";
import { audit } from "../audit.service.js";

const ID = "global";
const kept = new ShortCache<WeatherSettings>();

async function read(): Promise<WeatherSettings> {
  const row = await prisma.weatherSettings.findUnique({ where: { id: ID }, select: { enabled: true } });
  return { enabled: row?.enabled === true };
}

/** Another copy of the server follows a change within seconds. */
export const weatherSettings = (): Promise<WeatherSettings> => kept.get(requireTenantContext().orgId, read);

export const weatherIsOn = async (): Promise<boolean> => (await weatherSettings()).enabled;

export const viewWeatherSettings = (): Promise<WeatherSettings> => read();

export async function saveWeatherSettings(actor: { id: string; ip?: string }, body: unknown): Promise<WeatherSettings> {
  const { enabled } = weatherSettingsSchema.parse(body);
  // The office's position of an earlier version is no longer used, and goes.
  const row = { enabled, latitude: null, longitude: null, updatedById: actor.id };
  const save = () => prisma.weatherSettings.upsert({ where: { id: ID }, create: { id: ID, ...row }, update: row, select: { id: true } });
  // Two at once on a new workspace: the second one finds the row of the first.
  await save().catch((error: unknown) => (isUniqueViolation(error) ? save() : Promise.reject(error)));
  kept.forget(requireTenantContext().orgId);
  await audit(actor.id, "workspace.weather_updated", "WeatherSettings", ID, { enabled }, { ipAddress: actor.ip });
  return viewWeatherSettings();
}

/** For tests. */
export const forgetWeatherSettings = () => kept.reset();

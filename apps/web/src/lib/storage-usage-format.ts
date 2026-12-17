/**
 * How a workspace's storage use is worded against its limit, for Settings and the platform console.
 * Rounding must never make a workspace look full: below the limit, neither the used figure nor the
 * percentage may read the same as at the limit.
 */
import { formatStorageBytes } from "@timesheet/shared";

const UNITS = ["B", "KB", "MB", "GB", "TB"];

export function formatStorageUsed(usedBytes: number, limitBytes: number): string {
  const used = formatStorageBytes(usedBytes);
  if (limitBytes <= 0 || usedBytes >= limitBytes) return used;
  const limit = formatStorageBytes(limitBytes);
  if (used !== limit && !used.startsWith("1024 ")) return used;
  // Rounded up into the limit: show two decimals of the limit's unit, rounded down.
  const unit = UNITS.indexOf(limit.split(" ")[1]);
  return `${(Math.floor((usedBytes / 1024 ** unit) * 100) / 100).toString()} ${UNITS[unit]}`;
}

export function storagePercent(usedBytes: number, limitBytes: number): number {
  if (limitBytes <= 0 || usedBytes >= limitBytes) return 100;
  return Math.min(99, Math.round((usedBytes / limitBytes) * 100));
}

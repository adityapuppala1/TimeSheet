/**
 * WHAT: free and total bytes for every volume the API writes files to (storage phase A) — the temp
 * directory where backup dumps and files archives are built, and each storage tree. Read by the
 * platform console's backups view (`GET /api/platform-admin/backups/disk`), which draws one meter per
 * volume: amber under 15% free, red under 5%.
 *
 * ONE ROW PER VOLUME, NOT PER DIRECTORY. On a typical install every tree is on one disk, and six
 * meters saying the same thing would hide the one that differs. Directories are grouped by the
 * device id `stat` reports; each volume lists the trees that live on it.
 *
 * A TREE THAT DOES NOT EXIST YET (the face tree on an install that never enrolled anyone) is measured
 * at its nearest existing ancestor, which is where it would be created.
 *
 * Read-only: nothing here writes, creates or probes for writability.
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { avatarsDir, brandingDir, buddyFilesDir, documentReadDirs, faceDir, hrDocumentsDir, storageRoot } from "../config/storage-paths.js";

export type DiskLevel = "ok" | "warning" | "critical";

/** Below these fractions of free space the console turns amber, then red. */
export const DISK_WARNING_FREE = 0.15;
export const DISK_CRITICAL_FREE = 0.05;

export function diskLevel(freeBytes: number, totalBytes: number): DiskLevel {
  // Written so NaN lands here too (NaN <= 0 is false, hence the explicit check).
  if (Number.isNaN(totalBytes) || totalBytes <= 0) return "ok";
  const free = freeBytes / totalBytes;
  if (free < DISK_CRITICAL_FREE) return "critical";
  return free < DISK_WARNING_FREE ? "warning" : "ok";
}

export interface VolumeEntry {
  label: string;
  path: string;
}

export interface VolumeReading {
  freeBytes: number;
  totalBytes: number;
  /** 0–100, one decimal. */
  freePercent: number;
  level: DiskLevel;
  paths: VolumeEntry[];
}

export interface VolumesReport {
  volumes: VolumeReading[];
  unreadable: Array<VolumeEntry & { error: string }>;
  thresholds: { warningFreePercent: number; criticalFreePercent: number };
}

interface VolumeIo {
  stat(p: string): Promise<{ dev: number | bigint }>;
  statfs(p: string): Promise<{ bsize: number | bigint; blocks: number | bigint; bavail: number | bigint }>;
}

const realIo: VolumeIo = { stat: (p) => fs.stat(p), statfs: (p) => fs.statfs(p) };

/** The temp dir and every storage tree, labelled for the console. */
export function defaultVolumeEntries(): VolumeEntry[] {
  const docs = documentReadDirs();
  return [
    { label: "Temp (backups are built here)", path: os.tmpdir() },
    { label: "Storage root", path: storageRoot() },
    ...docs.map((dir, index) => ({ label: index === 0 ? "Documents" : "Documents (legacy)", path: dir })),
    { label: "Avatars", path: avatarsDir() },
    { label: "Branding", path: brandingDir() },
    { label: "Face images", path: faceDir() },
    { label: "HR documents", path: hrDocumentsDir() },
    { label: "Chat files", path: buddyFilesDir() }
  ];
}

/** The path itself if it exists, else its nearest existing ancestor, with that path's device id. */
async function existingAncestor(io: VolumeIo, target: string): Promise<{ at: string; dev: string }> {
  let current = target;
  for (;;) {
    try {
      const stat = await io.stat(current);
      return { at: current, dev: String(stat.dev) };
    } catch (error) {
      const parent = path.dirname(current);
      if (parent === current) throw error;
      current = parent;
    }
  }
}

export async function readStorageVolumes(entries: VolumeEntry[] = defaultVolumeEntries(), io: VolumeIo = realIo): Promise<VolumesReport> {
  const byDevice = new Map<string, VolumeReading>();
  const unreadable: VolumesReport["unreadable"] = [];

  for (const entry of entries) {
    try {
      const { at, dev } = await existingAncestor(io, entry.path);
      const known = byDevice.get(dev);
      if (known) {
        known.paths.push(entry);
        continue;
      }
      const fsStat = await io.statfs(at);
      const totalBytes = Number(fsStat.blocks) * Number(fsStat.bsize);
      // `bavail`, not `bfree`: what the API's own (unprivileged) user can still write.
      const freeBytes = Number(fsStat.bavail) * Number(fsStat.bsize);
      byDevice.set(dev, {
        freeBytes,
        totalBytes,
        freePercent: totalBytes > 0 ? Math.round((freeBytes / totalBytes) * 1000) / 10 : 0,
        level: diskLevel(freeBytes, totalBytes),
        paths: [entry]
      });
    } catch (error) {
      unreadable.push({ ...entry, error: (error as Error).message.slice(0, 200) });
    }
  }

  return {
    volumes: [...byDevice.values()],
    unreadable,
    thresholds: { warningFreePercent: DISK_WARNING_FREE * 100, criticalFreePercent: DISK_CRITICAL_FREE * 100 }
  };
}

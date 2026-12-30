/**
 * Storage phase A, the console's two small decisions about it: how a run's files archive is badged
 * in Backups → Recent runs, and how a volume's free space is drawn. Pure, so they are tested without
 * rendering the page.
 *
 * The amber/red thresholds are the SERVER's (`level`, from services/storage-volumes.service.ts). The
 * console draws that verdict and never computes a second one, so the two cannot disagree.
 */
import type { BackupRunFiles, DiskLevel, StorageVolume } from "../services/platform-admin-api";

export interface FilesBadge {
  label: string;
  variant: "success" | "warning" | "destructive" | "muted" | "info";
  title: string;
}

function formatMb(bytes: number | undefined): string {
  return `${((bytes ?? 0) / 1_048_576).toFixed(1)} MB`;
}

const completeBadge = (count: number, missing: number, base: string): FilesBadge =>
  missing > 0
    ? { label: `files · ${count}`, variant: "warning", title: `${base}. ${missing} file${missing === 1 ? "" : "s"} named by a row ${missing === 1 ? "was" : "were"} missing on disk.` }
    : { label: `files · ${count}`, variant: "success", title: base };

export function filesBadgeOf(files: BackupRunFiles | null): FilesBadge | null {
  if (!files) return null;
  switch (files.status) {
    case "SUCCEEDED": {
      const missing = files.missing ?? 0;
      const checksum = files.checksum ? ` · sha256 ${files.checksum}` : "";
      const base = `${files.count ?? 0} files, ${formatMb(files.bytes)}${checksum}`;
      if (files.pruned) return { label: `files · ${files.count ?? 0} (pruned)`, variant: "muted", title: `${base}. Removed by retention with its dump.` };
      if (files.note) return { label: `files · ${files.count ?? 0} (not all)`, variant: "warning", title: `${base}. ${files.note}` };
      return completeBadge(files.count ?? 0, missing, base);
    }
    case "FAILED":
      return { label: "files failed", variant: "destructive", title: `The database was backed up; the files were not. ${files.reason ?? ""}`.trim() };
    case "TOO_LARGE":
      return { label: "files too large", variant: "destructive", title: `The database was backed up; the files were not. ${files.reason ?? ""}`.trim() };
    case "RUNNING":
      return { label: "files…", variant: "info", title: "The files archive is being written, or the run stopped while writing it." };
    default:
      return { label: "no files", variant: "muted", title: files.reason ?? "Files were not included in this backup." };
  }
}

export interface VolumeMeter {
  usedPercent: number;
  tone: DiskLevel;
  barClass: string;
}

const BAR_CLASS: Record<DiskLevel, string> = {
  ok: "bg-success",
  warning: "bg-warning",
  critical: "bg-destructive"
};

export function volumeMeterOf(volume: StorageVolume): VolumeMeter {
  const used = Math.min(100, Math.max(0, Math.round((100 - volume.freePercent) * 10) / 10));
  return { usedPercent: used, tone: volume.level, barClass: BAR_CLASS[volume.level] ?? BAR_CLASS.ok };
}

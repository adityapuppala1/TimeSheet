/**
 * Storage phase A in the console: what the backups view says about a run's files archive, and how a
 * volume's free space is drawn. The thresholds themselves are the server's (`level`); these pin that
 * the console shows that verdict rather than computing a second one.
 */
import { describe, expect, it } from "vitest";
import { filesBadgeOf, volumeMeterOf } from "../../src/lib/backup-files";

describe("filesBadgeOf", () => {
  it("is nothing for a run from before files were backed up", () => {
    expect(filesBadgeOf(null)).toBeNull();
  });

  it("names a stored archive by its file count, and says when rows named missing files", () => {
    expect(filesBadgeOf({ status: "SUCCEEDED", count: 12, bytes: 2048, missing: 0 })).toMatchObject({ label: "files · 12", variant: "success" });
    expect(filesBadgeOf({ status: "SUCCEEDED", count: 12, bytes: 2048, missing: 2 })).toMatchObject({ label: "files · 12", variant: "warning" });
    expect(filesBadgeOf({ status: "SUCCEEDED", count: 12, bytes: 2048, missing: 2 })?.title).toMatch(/2 .*missing/);
  });

  it("is a destructive badge carrying the reason when the archive failed or was over the cap — the dump itself still succeeded", () => {
    expect(filesBadgeOf({ status: "FAILED", reason: "EACCES" })).toMatchObject({ label: "files failed", variant: "destructive", title: expect.stringContaining("EACCES") });
    expect(filesBadgeOf({ status: "TOO_LARGE", reason: "over the cap" })).toMatchObject({ label: "files too large", variant: "destructive" });
  });

  it("says files were off rather than failed when the server skips them", () => {
    expect(filesBadgeOf({ status: "SKIPPED", reason: "BACKUP_INCLUDE_FILES is off" })).toMatchObject({ label: "no files", variant: "muted" });
  });

  it("warns when something was left out", () => {
    expect(filesBadgeOf({ status: "SUCCEEDED", count: 3, bytes: 1, missing: 0, note: "Files of Buddy Chat were left out." })).toMatchObject({ label: "files · 3 (not all)", variant: "warning", title: expect.stringContaining("Files of Buddy Chat were left out.") });
  });

  it("marks a pruned archive", () => {
    expect(filesBadgeOf({ status: "SUCCEEDED", count: 3, bytes: 1, missing: 0, pruned: true })).toMatchObject({ label: "files · 3 (pruned)", variant: "muted" });
  });
});

describe("volumeMeterOf", () => {
  const volume = (freePercent: number, level: "ok" | "warning" | "critical") => ({ freeBytes: freePercent, totalBytes: 100, freePercent, level, paths: [] });

  it("fills by space USED and colours by the server's level", () => {
    expect(volumeMeterOf(volume(40, "ok"))).toMatchObject({ usedPercent: 60, tone: "ok" });
    expect(volumeMeterOf(volume(10, "warning"))).toMatchObject({ usedPercent: 90, tone: "warning" });
    expect(volumeMeterOf(volume(2, "critical"))).toMatchObject({ usedPercent: 98, tone: "critical" });
  });

  it("uses an amber bar for warning and a red one for critical", () => {
    expect(volumeMeterOf(volume(10, "warning")).barClass).toContain("warning");
    expect(volumeMeterOf(volume(2, "critical")).barClass).toContain("destructive");
  });

  it("clamps nonsense rather than drawing past the track", () => {
    expect(volumeMeterOf(volume(-5, "critical")).usedPercent).toBe(100);
    expect(volumeMeterOf(volume(150, "ok")).usedPercent).toBe(0);
  });
});

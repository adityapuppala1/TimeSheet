/**
 * Storage phase A: nothing warned an operator that the disk was filling. The platform console now
 * reads free/total bytes for the temp dir (where archives are built) and each storage tree, one row
 * per VOLUME rather than per directory, with amber under 15% free and red under 5%.
 */
import os from "node:os";
import { describe, expect, it } from "vitest";
import { diskLevel, readStorageVolumes } from "../../src/services/storage-volumes.service.js";

describe("diskLevel", () => {
  it("is amber under 15% free and red under 5%", () => {
    expect(diskLevel(15, 100)).toBe("ok");
    expect(diskLevel(14.9, 100)).toBe("warning");
    expect(diskLevel(5, 100)).toBe("warning");
    expect(diskLevel(4.9, 100)).toBe("critical");
    expect(diskLevel(0, 100)).toBe("critical");
  });

  it("does not invent a warning for a volume that reports no size", () => {
    expect(diskLevel(0, 0)).toBe("ok");
  });
});

describe("readStorageVolumes", () => {
  const io = {
    // Two directories on device 1, one on device 2; "/missing/child" does not exist yet.
    stat: async (p: string) => {
      const dev: Record<string, number> = { "/tmp": 1, "/data/uploads": 1, "/data/hr": 2, "/missing": 2 };
      if (!(p in dev)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      return { dev: dev[p] };
    },
    statfs: async (p: string) => (p === "/data/hr" || p === "/missing" ? { bsize: 1, blocks: 100, bavail: 4 } : { bsize: 1, blocks: 1000, bavail: 500 })
  };

  it("de-duplicates by volume and keeps every label on the volume it belongs to", async () => {
    const result = await readStorageVolumes(
      [
        { label: "Temp", path: "/tmp" },
        { label: "Documents", path: "/data/uploads" },
        { label: "HR documents", path: "/data/hr" },
        { label: "Face images", path: "/missing/child" }
      ],
      io
    );
    expect(result.volumes).toHaveLength(2);
    const [first, second] = result.volumes;
    expect(first).toMatchObject({ freeBytes: 500, totalBytes: 1000, level: "ok" });
    expect(first.paths.map((p) => p.label)).toEqual(["Temp", "Documents"]);
    expect(second).toMatchObject({ freeBytes: 4, totalBytes: 100, level: "critical" });
    // A directory that does not exist yet is measured where it would be created.
    expect(second.paths.map((p) => p.label)).toEqual(["HR documents", "Face images"]);
  });

  it("reports a path it cannot read instead of failing the whole reading", async () => {
    const result = await readStorageVolumes([{ label: "Temp", path: "/tmp" }], {
      stat: io.stat,
      statfs: async () => {
        throw new Error("EIO");
      }
    });
    expect(result.volumes).toEqual([]);
    expect(result.unreadable).toEqual([{ label: "Temp", path: "/tmp", error: "EIO" }]);
  });

  it("reads the real temp directory", async () => {
    const result = await readStorageVolumes([{ label: "Temp", path: os.tmpdir() }]);
    expect(result.volumes).toHaveLength(1);
    expect(result.volumes[0].totalBytes).toBeGreaterThan(0);
  });
});

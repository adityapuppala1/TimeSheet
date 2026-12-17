import { describe, expect, it } from "vitest";
import { formatStorageUsed, storagePercent } from "../../src/lib/storage-usage-format";

const MB = 1024 * 1024;

describe("storage usage wording", () => {
  it.each([
    [1.98 * MB, 2 * MB, "1.98 MB"],
    [2 * MB - 1, 2 * MB, "1.99 MB"],
    [1024 * MB - 1, 1024 * MB, "0.99 GB"],
    [1.5 * MB, 2 * MB, "1.5 MB"],
    [2 * MB, 2 * MB, "2 MB"],
    [3 * MB, 2 * MB, "3 MB"]
  ])("%d of %d reads %s", (used, limit, expected) => {
    expect(formatStorageUsed(used, limit)).toBe(expected);
  });

  it.each([
    [2 * MB - 1, 2 * MB, 99],
    [0.996 * MB, MB, 99],
    [MB, 2 * MB, 50],
    [2 * MB, 2 * MB, 100],
    [0, 0, 100]
  ])("%d of %d is %i%%", (used, limit, expected) => {
    expect(storagePercent(used, limit)).toBe(expected);
  });
});

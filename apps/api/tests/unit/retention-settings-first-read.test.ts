import { beforeEach, describe, expect, it, vi } from "vitest";

/** On a new installation the console overview reads the settings twice at once, and both try to create the row. */
const table = vi.hoisted(() => ({ findUnique: vi.fn(), create: vi.fn() }));
vi.mock("../../src/config/control-prisma.js", () => ({ controlPrisma: { platformRetentionSettings: table } }));

import { getRetentionSettings } from "../../src/services/retention.service.js";

const row = { enabled: true, feedbackDay: 10, reminderDays: [30], retentionDays: 90, autoDeleteEnabled: false, snapshotDir: null, updatedAt: new Date(0) };

describe("the first read of the retention settings", () => {
  beforeEach(() => vi.resetAllMocks());

  it("uses the row another read has just created", async () => {
    table.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(row);
    table.create.mockRejectedValueOnce(new Error("Unique constraint failed"));
    await expect(getRetentionSettings()).resolves.toMatchObject({ retentionDays: 90, reminderDays: [30] });
  });

  it("still reports a real failure", async () => {
    table.findUnique.mockResolvedValue(null);
    table.create.mockRejectedValueOnce(new Error("database is down"));
    await expect(getRetentionSettings()).rejects.toThrow("database is down");
  });
});

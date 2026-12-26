/** The sign-in answer lists what the workspace has switched off, so nobody sees a menu entry that only refuses them. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { accessEntry } from "@timesheet/shared";

const on = { ai: true, attendance: true };
vi.mock("../../src/services/ai.service.js", () => ({ getGlobalAISettings: async () => ({ aiEnabled: on.ai }) }));
vi.mock("../../src/services/attendance-settings.service.js", () => ({
  getAttendanceSettings: async () => ({ attendanceEnabled: on.attendance, leaveEnabled: true, wfhEnabled: true, rosterEnabled: true, overtimeEnabled: true, lateMarkEnabled: true, regularizationEnabled: true, kioskEnabled: true, celebrationsEnabled: true, probationEnabled: true })
}));
vi.mock("../../src/services/change.service.js", () => ({ getChangeSettings: async () => ({ enableChangeManagement: true }) }));
vi.mock("../../src/services/face.service.js", () => ({ getFaceSettings: async () => ({ enabled: true }) }));
vi.mock("../../src/services/hrms-settings.service.js", () => ({ getHrmsStatus: async () => ({ enabled: new Proxy({}, { get: () => true }) }) }));
vi.mock("../../src/services/planning.service.js", () => ({ getEffectivePlanning: async () => ({ effective: {} }) }));
const { readClosedModules } = await import("../../src/services/workspace-switches.service.js");

describe("what a workspace has switched off", () => {
  beforeEach(() => Object.assign(on, { ai: true, attendance: true }));

  it("is nothing while every switch is on", async () => {
    expect(await readClosedModules()).toEqual([]);
  });

  it("names the AI parts when AI is off, and nothing that works without it", async () => {
    on.ai = false;
    const closed = await readClosedModules();
    expect(closed.sort()).toEqual(["ai.agents", "ai.ask", "ai.helpers"]);
    expect(closed.every((key) => accessEntry(key)?.switches.includes("ai"))).toBe(true);
  });

  it("never closes a settings page: that is where it is switched on again", async () => {
    on.attendance = false;
    const closed = await readClosedModules();
    expect(closed.length).toBeGreaterThan(0);
    expect(closed.filter((key) => key.endsWith(".setup"))).toEqual([]);
  });
});

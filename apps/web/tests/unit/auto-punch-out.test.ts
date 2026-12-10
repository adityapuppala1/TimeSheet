/**
 * The auto-closed punch-out (7.x) on the web: the shared wording (lib/auto-punch-out.ts), the cell and
 * CSV that carry the marker (attendance-rollup.ts, attendance-export.ts) and the Punch-out settings
 * group's model (attendance-settings-model.ts).
 */
import { describe, expect, it } from "vitest";
import { autoClosedSummary, csvDayLabel, dayParam, punchOutLine } from "../../src/lib/auto-punch-out";
import { cellFor, type Cell, type PersonRollup } from "../../src/lib/attendance-rollup";
import { teamAttendanceCsv } from "../../src/lib/attendance-export";
import {
  AUTO_PUNCH_OUT_MINUTES,
  diffSettings,
  minutesText,
  PUNCH_OUT_REMINDER_MINUTES,
  punchOutSettingsProblem,
  settingsSections,
  settingsSummary,
  valueText
} from "../../src/lib/attendance-settings-model";
import type { AttendanceSettings } from "../../src/services/attendance-api";

const clock = (iso: string) => iso.slice(11, 16);
const duration = (m: number) => `${Math.floor(m / 60)}h ${m % 60}m`;

describe("auto-closed wording", () => {
  it("names the punch-out, its duration and the marker", () => {
    expect(punchOutLine(null, false, { clock })).toBe("Not recorded");
    expect(punchOutLine("2026-12-09T18:00:00Z", false, { clock })).toBe("18:00");
    expect(punchOutLine("2026-12-09T18:00:00Z", true, { clock })).toBe("18:00 (auto-closed)");
    expect(punchOutLine("2026-12-09T18:00:00Z", true, { clock, duration }, "2026-12-09T09:30:00Z")).toBe("18:00 · 8h 30m (auto-closed)");
  });

  it("marks a CSV day only when it was auto-closed", () => {
    expect(csvDayLabel("Present", true)).toBe("Present (auto-closed)");
    expect(csvDayLabel("Present", false)).toBe("Present");
    expect(csvDayLabel("Present", undefined)).toBe("Present");
  });

  it("summarises the manager's count, and says nothing for none", () => {
    expect(autoClosedSummary(0)).toBeNull();
    expect(autoClosedSummary(undefined)).toBeNull();
    expect(autoClosedSummary(1)).toMatch(/^1 punch-out was/);
    expect(autoClosedSummary(3)).toMatch(/^3 punch-outs were/);
  });

  it("reads ?day= only as a real calendar day", () => {
    expect(dayParam("?day=2026-12-09")).toBe("2026-12-09");
    expect(dayParam("?correct=2026-12-09")).toBeNull();
    expect(dayParam("?day=2026-02-30")).toBeNull();
    expect(dayParam("?day=<script>")).toBeNull();
  });
});

describe("the cell and the CSV carry the marker", () => {
  it("cellFor keeps autoClosed from the day grid", () => {
    const day = { status: "PRESENT" as const, punchInAt: "2026-12-09T09:00:00Z", punchOutAt: "2026-12-09T18:00:00Z", autoClosed: true };
    const cell = cellFor({ date: "2026-12-09", today: "2026-12-10", day, pendingLeave: false, lateness: null });
    expect(cell).toMatchObject({ kind: "PRESENT", autoClosed: true, hours: 9 });
    expect(cellFor({ date: "2026-12-09", today: "2026-12-10", day: { ...day, autoClosed: undefined }, pendingLeave: false, lateness: null }).autoClosed).toBe(false);
  });

  it("the team CSV marks the auto-closed day", () => {
    const base: Cell = { kind: "PRESENT", hours: 9, punchInAt: null, punchOutAt: null, autoClosed: false, leaveCode: null, holidayName: null };
    const csv = teamAttendanceCsv(
      ["2026-12-08", "2026-12-09"],
      [{ id: "a", name: "Ann" }],
      new Map([["a", [base, { ...base, autoClosed: true }]]]),
      new Map([["a", { pct: 100, present: 2, late: 0, absent: 0, leaveDays: 0, hours: 18, elapsed: 2 } as PersonRollup]])
    );
    expect(csv.split("\r\n")[1]).toMatch(/,Present,Present \(auto-closed\)$/);
  });
});

describe("Punch-out settings", () => {
  const s = (over: Partial<AttendanceSettings>) =>
    ({ punchOutReminderEnabled: true, punchOutReminderAfterMinutes: 30, autoPunchOutEnabled: true, autoPunchOutAfterMinutes: 240, ...over }) as AttendanceSettings;

  it("mirrors the server's bounds", () => {
    expect(PUNCH_OUT_REMINDER_MINUTES).toEqual({ min: 0, max: 720 });
    expect(AUTO_PUNCH_OUT_MINUTES).toEqual({ min: 30, max: 1440 });
  });

  it("refuses an auto-close at or before the reminder, only when both are on", () => {
    expect(punchOutSettingsProblem(s({}))).toBeNull();
    expect(punchOutSettingsProblem(s({ autoPunchOutAfterMinutes: 30 }))).toMatch(/after the punch-out reminder/);
    expect(punchOutSettingsProblem(s({ autoPunchOutAfterMinutes: 30, punchOutReminderEnabled: false }))).toBeNull();
    expect(punchOutSettingsProblem(s({ autoPunchOutAfterMinutes: 30, autoPunchOutEnabled: false }))).toBeNull();
  });

  it("reads minutes as people say them", () => {
    expect(minutesText(0)).toBe("0 min");
    expect(minutesText(30)).toBe("30 min");
    expect(minutesText(240)).toBe("4 h");
    expect(minutesText(90)).toBe("1 h 30 min");
    expect(valueText("autoPunchOutAfterMinutes", 240)).toBe("4 h");
    expect(valueText("punchOutReminderEnabled", true)).toBe("on");
  });

  it("is a nav section, and a staged change reads in words", () => {
    expect(settingsSections(false)).toContainEqual({ id: "punch-out", label: "Punch-out", group: "Attendance" });
    const changes = diffSettings(s({ autoPunchOutEnabled: false }), { autoPunchOutEnabled: true, autoPunchOutAfterMinutes: 300 });
    expect(changes).toEqual([
      { key: "autoPunchOutEnabled", label: "Automatic punch-out", from: "off", to: "on" },
      { key: "autoPunchOutAfterMinutes", label: "Automatic punch-out: after shift end", from: "4 h", to: "5 h" }
    ]);
  });

  it("the summary mentions the automatic close only when it is on", () => {
    const on = { attendanceEnabled: true, punchInMode: "OFF", punchInReminderEnabled: false, punchInReminderHour: 11 } as unknown as AttendanceSettings;
    expect(settingsSummary({ ...on, autoPunchOutEnabled: false, autoPunchOutAfterMinutes: 240 })).not.toMatch(/punch-out/);
    expect(settingsSummary({ ...on, autoPunchOutEnabled: true, autoPunchOutAfterMinutes: 240 })).toMatch(/closes at the shift end after 4 h/);
  });
});

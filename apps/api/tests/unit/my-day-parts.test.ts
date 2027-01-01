/** GET /attendance/celebrations/my-day: which stored dates count today, and two parts that do not take each other down. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ celebrations: vi.fn(async () => true), holiday: vi.fn(), me: vi.fn() }));
vi.mock("../../src/config/prisma.js", () => ({ prisma: { user: { findFirst: fake.me } } }));
vi.mock("../../src/services/attendance-settings.service.js", () => ({ getAttendanceSettings: async () => ({ ownDayWelcomeEnabled: true }) }));
vi.mock("../../src/services/celebrations.service.js", () => ({ isCelebrationsOn: fake.celebrations, visibleWhere: () => ({}), celebrationsInRange: () => [] }));
vi.mock("../../src/services/welcome-moments/designs.js", () => ({ holidayMomentFor: fake.holiday }));
const { datesCelebratedOn, getMyDay } = await import("../../src/services/my-day.service.js");

const keys = (today: string) => datesCelebratedOn(today).map((d) => d.toISOString().slice(0, 10));
const me = { id: "u1", role: "EMPLOYEE" };
const holiday = { key: "holi", name: "Holi" };

describe("datesCelebratedOn", () => {
  it("is this day and month of every year so far", () => {
    const days = keys("2027-03-10");
    expect(days).toHaveLength(128);
    expect([days[0], days.at(-1)]).toEqual(["1900-03-10", "2027-03-10"]);
    expect(days.every((d) => d.endsWith("-03-10"))).toBe(true);
  });
  it("counts 29 February on the 28th of a common year, and only on the 29th of a leap year", () => {
    expect(keys("2027-02-28")).toEqual(expect.arrayContaining(["1992-02-28", "1992-02-29", "2000-02-29"]));
    expect(keys("2028-02-28").filter((d) => d.endsWith("29"))).toEqual([]);
    const leap = keys("2028-02-29");
    expect(leap).toContain("1992-02-29");
    expect(leap.every((d) => d.endsWith("-02-29"))).toBe(true);
    expect(leap).toHaveLength(32);
  });
});

describe("the two parts", () => {
  let error: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    fake.me.mockReset().mockResolvedValue(null);
    fake.holiday.mockReset().mockResolvedValue(holiday);
  });
  afterEach(() => {
    fake.celebrations.mockReset().mockResolvedValue(true);
  });

  it("a broken own day leaves the holiday, and the other way round, each logged", async () => {
    fake.me.mockRejectedValue(new Error("somebody's private text"));
    expect(await getMyDay(me)).toMatchObject({ own: [], holiday });
    fake.me.mockResolvedValue(null);
    fake.holiday.mockRejectedValue(new Error("down"));
    expect(await getMyDay(me)).toMatchObject({ own: [], holiday: null });
    expect(error.mock.calls.map(([line]: unknown[]) => String(line).slice(0, 18))).toEqual(["[my-day] own day c", "[my-day] holiday c"]);
    expect(JSON.stringify(error.mock.calls)).not.toContain("private");
  });
  it("without Celebrations nothing about the own day is even read", async () => {
    expect(await getMyDay({ ...me, deniedModules: ["celebrations"] })).toMatchObject({ own: [], holiday });
    expect(fake.celebrations).not.toHaveBeenCalled();
    expect(fake.me).not.toHaveBeenCalled();
  });
});

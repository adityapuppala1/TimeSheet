/** Company news without a database: when it is morning, who is a team, the words, the last chance, and that one part or workspace that fails stops no other. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { COMPANY_NEWS_WORDS, companyNewsKinds, type CompanyNewsKind } from "@timesheet/shared";

const parts = vi.hoisted(() => ({ tellOwnDays: vi.fn(), tellTeamDays: vi.fn(), tellNewColleagues: vi.fn(), tellHolidays: vi.fn() }));
const closing = vi.hoisted(() => ({ tellClosingSurveys: vi.fn(), tellClosingAnnouncements: vi.fn() }));
const world = vi.hoisted(() => ({ switches: {} as Record<string, boolean>, users: [] as object[], start: 600 as number | null }));
vi.mock("../../src/services/company-news/morning.js", async (original) => ({ ...(await original<object>()), ...parts }));
vi.mock("../../src/services/company-news/closing.js", async (original) => ({ ...(await original<object>()), ...closing }));
vi.mock("../../src/services/push/settings.js", () => ({ companyNewsSwitches: async () => world.switches }));
vi.mock("../../src/services/attendance-settings.service.js", () => ({ getAttendanceSettings: async () => ({ expectedStartMinute: world.start }) }));
vi.mock("../../src/config/prisma.js", () => ({ prisma: { user: { findMany: async () => world.users }, companyNewsSent: { deleteMany: async () => ({ count: 0 }) } } }));

import { isLastChance } from "../../src/services/company-news/closing.js";
import { greeting, namesOf } from "../../src/services/company-news/morning.js";
import { isMorning, morningHour, teamsOf, type NewsPerson } from "../../src/services/company-news/people.js";
import { runCompanyNews } from "../../src/services/company-news/round.js";

const every = [...Object.values(parts), ...Object.values(closing)];
const person = (id: string, managerId: string | null = null): NewsPerson => ({ id, name: id, managerId, holidayCalendarId: null, timezone: "UTC", joined: null, day: "2027-03-05", hour: 10 });
const user = (id: string, over: object = {}) => ({ id, name: id, managerId: null, timezone: "UTC", joinDate: null, holidayCalendarId: null, ...over });
const NOON = new Date("2027-03-05T12:00:00Z");

beforeEach(() => {
  for (const part of every) part.mockReset().mockResolvedValue(1);
  Object.assign(world, { switches: Object.fromEntries(companyNewsKinds.map((k) => [k, true])), users: [user("a")], start: 600 });
});

it("the morning begins with the working day, but never at night or in the afternoon", () => {
  expect([0, 400, 540, 570, 600, 660, 1320, null].map(morningHour)).toEqual([7, 7, 9, 10, 10, 11, 11, 10]);
  expect([6, 9, 10, 17, 18, 23].map((hour) => isMorning({ hour }, 10))).toEqual([false, false, true, true, false, false]);
});

it("a team is the manager, whoever has the same one, and the reports: each in the other's, and nobody in their own", () => {
  const people = [person("boss"), person("lead", "boss"), person("other", "boss"), person("a", "lead"), person("b", "lead"), person("lost", "gone"), person("alone")];
  const team = teamsOf(people);
  const ids = (of: string) => team(people.find((p) => p.id === of)!).map((p) => p.id).sort();
  expect(Object.fromEntries(people.map((p) => [p.id, ids(p.id)]))).toEqual({ boss: ["lead", "other"], lead: ["a", "b", "boss", "other"], other: ["boss", "lead"], a: ["b", "lead"], b: ["a", "lead"], lost: [], alone: [] });
  for (const p of people) for (const q of team(p)) expect(team(q)).toContain(p);
});

it("names three and counts the others", () => {
  expect([["A"], ["A", "B"], ["A", "B", "C"], ["A", "B", "C", "D", "E"]].map(namesOf)).toEqual(["A", "A and B", "A, B and C", "A, B, C and 2 more"]);
});

it("greets with the kinds of the day, and says the years at work but never a word about age", () => {
  const birthday = { kind: "BIRTHDAY" as const, years: null as never };
  expect(greeting("Asha Rao", [birthday])).toEqual({ title: "Happy birthday, Asha!", body: "Have a lovely day. Wishes from your colleagues are on the Celebrations page." });
  expect(greeting("Asha Rao", [{ kind: "ANNIVERSARY", years: 1 }])).toMatchObject({ title: "Happy work anniversary, Asha!", body: expect.stringContaining("here for 1 year.") });
  // Should the page ever carry the years of a birthday, they still are not said.
  expect(JSON.stringify(greeting("Asha Rao", [{ kind: "BIRTHDAY", years: 36 }]))).not.toMatch(/\d/);
});

describe("the last chance", () => {
  const rule = { everyDays: 3, times: 2 };
  const at = (over: object) => isLastChance({ lastWord: new Date("2027-03-01T00:00:00Z"), sent: 2, closes: new Date("2027-03-06T00:00:00Z"), now: NOON, ...over }, rule);
  it.each([
    ["no regular reminder is left", {}, true],
    ["the next one comes before it closes", { sent: 1 }, false],
    ["the next one would come after it closed", { sent: 1, lastWord: new Date("2027-03-04T00:00:00Z") }, true],
    ["the next one is due in the last half hour and can come too late", { sent: 1, lastWord: new Date("2027-03-02T23:30:00Z") }, true],
    ["they heard of it an hour ago", { lastWord: new Date("2027-03-05T11:00:00Z") }, false]
  ])("%s", (_why, over, expected) => expect(at(over)).toBe(expected));
});

describe("a round", () => {
  it("one part that fails stops no other, and the log has no names", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    parts.tellOwnDays.mockRejectedValue(new Error("Asha Rao"));
    expect(await runCompanyNews(NOON)).toBe(5);
    expect(errors).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(errors.mock.calls)).not.toContain("Asha");
  });
  it.each(companyNewsKinds)("switched off: %s", async (kind) => {
    world.switches[kind] = false;
    await runCompanyNews(NOON);
    const off: Partial<Record<CompanyNewsKind, unknown[]>> = { newsOwnDay: [parts.tellOwnDays], newsTeamDay: [parts.tellTeamDays], newsColleague: [parts.tellNewColleagues], newsHoliday: [parts.tellHolidays], newsClosing: Object.values(closing), newsWishes: [] };
    for (const part of every) expect(part).toHaveBeenCalledTimes(off[kind]!.includes(part) ? 0 : 1);
  });
  it("does nothing while it is morning for nobody, and leaves out who has not started", async () => {
    world.users = [user("a", { timezone: "Asia/Tokyo" }), user("b", { joinDate: new Date("2027-03-06T00:00:00Z") })];
    expect(await runCompanyNews(NOON)).toBe(0);
    for (const part of every) expect(part).not.toHaveBeenCalled();
  });
  it("gives each person their own day, and an unknown time zone is no error", async () => {
    world.users = [user("a", { timezone: "Pacific/Auckland" }), user("b", { timezone: "Nowhere/Land" }), user("c")];
    await runCompanyNews(new Date("2027-03-04T22:30:00Z"));
    const { people } = parts.tellOwnDays.mock.calls[0]![0] as { people: NewsPerson[] };
    expect(people.find((p) => p.id === "a")).toMatchObject({ day: "2027-03-05", hour: 11 });
    expect(people.find((p) => p.id === "c")).toMatchObject({ day: "2027-03-04", hour: 22 });
    expect(people).toHaveLength(3);
  });
});

it("there are words for every switch", () => {
  for (const kind of companyNewsKinds) expect(COMPANY_NEWS_WORDS[kind].title.length * COMPANY_NEWS_WORDS[kind].help.length).toBeGreaterThan(0);
});

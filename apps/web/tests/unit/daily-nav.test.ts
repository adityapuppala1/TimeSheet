/** The short menu: never more than eight daily pages, never beyond what the sidebar offers, pins and the current page kept. */
import { roles } from "@timesheet/shared";
import { beforeAll, describe, expect, it } from "vitest";
import { DAILY_LIMIT, DAILY_PAGES, dailyPages, findPages, pageAt, pagesBeside, parsePins, shortMenu, togglePin } from "../../src/lib/daily-nav";

let all: { to: string }[];
// Loading the sidebar pulls in most of the app, which can pass the test time limit on a busy machine.
beforeAll(async () => {
  all = (await import("../../src/components/Sidebar")).nav;
}, 60_000);

const to = (items: { to: string }[]) => items.map((item) => item.to);
const without = (...gone: string[]) => all.filter((item) => !gone.includes(item.to));

describe("daily pages", () => {
  it("are pages of the sidebar, each once, Home first, eight at most, for every role", () => {
    for (const role of roles) {
      const wanted = DAILY_PAGES[role];
      expect(new Set(wanted).size, role).toBe(wanted.length);
      for (const path of wanted) expect(to(all), `${role}: ${path}`).toContain(path);
      const daily = dailyPages(role, all);
      expect(daily, role).toHaveLength(DAILY_LIMIT);
      expect(daily[0].to).toBe("/app");
    }
  });

  it("never include a page the person may not open, and the next one takes its place", () => {
    const first = to(dailyPages("EMPLOYEE", all));
    const next = to(dailyPages("EMPLOYEE", without("/app/attendance")));
    expect(next).not.toContain("/app/attendance");
    expect(next).toHaveLength(DAILY_LIMIT);
    expect(next.filter((path) => !first.includes(path))).toEqual([DAILY_PAGES.EMPLOYEE[DAILY_LIMIT]]);
  });

  it("are fewer when little is open, and an employee's for a role nobody knows", () => {
    expect(to(dailyPages("HR", [{ to: "/app" }]))).toEqual(["/app"]);
    expect(dailyPages("SOMETHING_NEW", all)).toEqual(dailyPages("EMPLOYEE", all));
  });

  it("keep what the browser tests click: Tickets and History for the demo roles, Workspace settings for a super admin", () => {
    expect(to(dailyPages("MANAGER", all))).toContain("/app/tickets");
    expect(to(dailyPages("EMPLOYEE", all))).toEqual(expect.arrayContaining(["/app/tickets", "/app/history"]));
    expect(to(dailyPages("SUPER_ADMIN", all))).toEqual(expect.arrayContaining(["/app/tickets", "/app/settings"]));
  });
});

describe("the short menu", () => {
  it("puts pins after the daily pages, once, and only those that may be opened", () => {
    const menu = shortMenu("EMPLOYEE", without("/app/goals"), ["/app/my-tax", "/app", "/app/goals", "/app/my-tax", "/app/gone"], "/app");
    expect(to(menu.pinned)).toEqual(["/app/my-tax"]);
    expect(menu.here).toBeNull();
  });

  it("shows the page somebody is on, also from a page below it", () => {
    const here = (path: string, pins: string[] = []) => shortMenu("EMPLOYEE", all, pins, path).here?.to ?? null;
    expect(here("/app/my-tax")).toBe("/app/my-tax");
    expect(here("/app/people/exits/4")).toBe("/app/people/exits");
    expect(here("/app/team/reviews/2")).toBe("/app/team/reviews");
    expect(here("/app/my-tax", ["/app/my-tax"])).toBeNull();
    expect(here("/app/timesheet/")).toBeNull();
    expect(here("/app/profile")).toBeNull();
  });

  it("knows Home only by its own address", () => {
    expect(pageAt("/app/profile", all)).toBeNull();
    expect(pageAt("/app", all)?.to).toBe("/app");
  });
});

it("pins are switched on and off, and rubbish in the browser counts as none", () => {
  expect(togglePin(["/a"], "/b")).toEqual(["/a", "/b"]);
  expect(togglePin(["/a", "/b"], "/a")).toEqual(["/b"]);
  expect([parsePins(null), parsePins("{"), parsePins('{"a":1}'), parsePins('["/a",3]')]).toEqual([[], [], [], ["/a"]]);
});

it("search finds by name or group, and what search already has is not added twice", () => {
  const items = [{ to: "/a", name: "Leave Team" }, { to: "/b", name: "Jobs Hiring" }, { to: "/a", name: "Leave again" }];
  expect(to(findPages(items, " hir ", (i) => i.name))).toEqual(["/b"]);
  expect(findPages(items, "", (i) => i.name)).toHaveLength(3);
  expect(to(pagesBeside(["/b"], items))).toEqual(["/a"]);
});

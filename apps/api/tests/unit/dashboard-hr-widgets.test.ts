/** HR reports as tiles of a custom dashboard: each viewer gets their own, small groups stay hidden, and a mail holds none. */
import { permissions } from "@timesheet/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ agent: false, off: false, opened: [] as string[], fail: false, asked: [] as unknown[] }));
vi.mock("../../src/config/prisma.js", () => ({ prisma: { user: { count: async (args: { where: unknown }) => (state.asked.push(args.where), state.agent ? 0 : 1) }, ticket: { count: async () => 3 } } }));
vi.mock("../../src/services/hr-insights/reports/access.js", () => ({
  reportGrants: (viewer: { permissions: string[] }) => async (key: string) => {
    if (viewer.permissions.includes(permissions.HR_VIEW)) return { ownOnly: false, moduleOff: state.off && key === "ASSETS" };
    return viewer.permissions.includes(permissions.HR_HIRING) && ["HIRING_FUNNEL", "SOURCES", "TIME_TO_FILL"].includes(key) ? { ownOnly: true, moduleOff: false } : null;
  }
}));
vi.mock("../../src/services/hr-insights/reports/reports.service.js", () => ({
  openHrReport: vi.fn(async (viewer: { id: string }, key: string) => {
    if (state.fail) throw Object.assign(new Error("Unknown value 'Asha Rao'"), { code: "P2010" });
    state.opened.push(`${viewer.id}:${key}`);
    return { key, notes: ["SMALL_GROUPS"], summary: [], rows: Array.from({ length: 90 }, () => ({ kind: "ROW", cells: ["x", 1], link: null })) };
  })
}));

const { catalogueFor, resolveDashboard, WIDGET_TYPES } = await import("../../src/services/dashboard.service.js");
const { HR_ORG_PERSON_WHERE } = await import("../../src/services/hr-organisation/org-shared.js");
const { HR_TILE_NOT_ALLOWED, HR_TILE_NOT_MAILED } = await import("../../src/services/dashboard-hr-widgets.js");

const viewer = (id: string, keys: string[], deniedModules: string[] = []) => ({ id, role: "EMPLOYEE", permissions: keys, deniedModules });
const HR = viewer("hr", [permissions.HR_VIEW]);
const RECRUITER = viewer("rec", [permissions.HR_HIRING]);
const STAFF = viewer("staff", []);
const SHARED = [
  { id: "a", type: "HR_HEADCOUNT" as const },
  { id: "b", type: "HR_HIRING_FUNNEL" as const },
  { id: "c", type: "OPEN_ITEMS" as const }
];
const show = (who: ReturnType<typeof viewer> | null, widgets: Parameters<typeof resolveDashboard>[0]["widgets"] = SHARED) =>
  resolveDashboard({ widgets, projectIds: ["p1"], viewerId: who?.id ?? "owner", deniedModules: who?.deniedModules, hrViewer: who });

beforeEach(() => {
  Object.assign(state, { agent: false, off: false, opened: [], fail: false });
});

describe("a shared dashboard", () => {
  it("is built as the person who looks", async () => {
    expect((await show(HR)).map((w) => Boolean(w.report))).toEqual([true, true, false]);
    const recruiter = await show(RECRUITER);
    expect(recruiter[0]).toMatchObject({ unavailable: HR_TILE_NOT_ALLOWED });
    expect(recruiter[0].report).toBeUndefined();
    expect(recruiter[1].report?.key).toBe("HIRING_FUNNEL");
    const staff = await show(STAFF);
    expect(staff.slice(0, 2).map((w) => w.unavailable)).toEqual([HR_TILE_NOT_ALLOWED, HR_TILE_NOT_ALLOWED]);
    expect(staff[2].value).toBe(3);
    expect(state.opened).toEqual(["hr:HEADCOUNT", "hr:HIRING_FUNNEL", "rec:HIRING_FUNNEL"]);
  });

  it("shows HR figures to somebody without projects, and keeps the notes on hidden groups", async () => {
    const [tile] = await resolveDashboard({ widgets: [{ id: "a", type: "HR_RATINGS" }], projectIds: [], viewerId: "hr", hrViewer: HR });
    expect(tile.report?.notes).toEqual(["SMALL_GROUPS"]);
    expect(tile.report?.rows).toHaveLength(60);
    expect(tile.title).toBe("HR: Rating spread");
  });

  it("follows Roles & access, and shows an agent account nothing", async () => {
    expect((await show(viewer("hr", [permissions.HR_VIEW], ["hr_insights.reports"])))[0].unavailable).toBe(HR_TILE_NOT_ALLOWED);
    state.agent = true;
    state.asked = [];
    expect((await show(HR))[0].unavailable).toBe(HR_TILE_NOT_ALLOWED);
    expect(state.opened).toEqual([]);
    // Whom the report pages let in: active people, no agent and no system account.
    expect(state.asked).toEqual([{ ...HR_ORG_PERSON_WHERE, id: "hr" }]);
    expect(HR_ORG_PERSON_WHERE).toMatchObject({ isAgent: false, status: "ACTIVE", deletedAt: null, NOT: { email: { endsWith: expect.any(String) } } });
  });

  it("logs a code, never the text of a failed query", async () => {
    state.fail = true;
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await show(HR))[0].unavailable).toBe("Couldn't load");
    expect(JSON.stringify(log.mock.calls)).not.toContain("Asha");
    log.mockRestore();
  });
});

it("a dashboard sent by mail holds no HR figure, whoever set it up", async () => {
  const mailed = await show(null);
  expect(mailed.slice(0, 2).map((w) => w.unavailable)).toEqual([HR_TILE_NOT_MAILED, HR_TILE_NOT_MAILED]);
  expect(state.opened).toEqual([]);
});

describe("the list of tiles", () => {
  const hrTypes = async (who: ReturnType<typeof viewer>) => (await catalogueFor(who)).map((w) => w.type).filter((t) => t.startsWith("HR_"));
  it("offers only the HR reports the person may open, of modules that are on", async () => {
    expect(await hrTypes(STAFF)).toEqual([]);
    expect(await hrTypes(RECRUITER)).toEqual(["HR_HIRING_FUNNEL", "HR_TIME_TO_FILL", "HR_SOURCES"]);
    state.off = true;
    expect(await hrTypes(HR)).toHaveLength(WIDGET_TYPES.filter((t) => t.startsWith("HR_")).length - 1);
  });
});

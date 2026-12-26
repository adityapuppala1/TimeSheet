/**
 * Programme phase 5 D22 to D30, D33: who reads and works on the asset register, what a keeper never sees, what an import refuses, the
 * employee's own page, and what erasing leaves. In-memory workspace, no email. Races on real rows are in
 * tests/integration/hr-joining.integration.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HR_ASSET_ACTION_FROM, HR_ASSET_ACTIONS_WHEN_OFF, HR_DEFAULT_ASSET_SETTINGS, hrAssetActions, hrAssetStatuses } from "@timesheet/shared";
import { as, code, ctx, gate, leave, refused, run, setUpHiringWorld, user } from "../helpers/hr-hiring-world.js";

vi.mock("../../src/services/hrms-settings.service.js", async () => (await import("../helpers/hr-hiring-world.js")).hrmsSettingsMock());
const mail = vi.hoisted(() => ({ transactional: vi.fn(), inApp: vi.fn(), notice: vi.fn() }));
vi.mock("../../src/services/notify.service.js", () => ({ dispatchTransactional: mail.transactional, dispatchInAppToMany: mail.inApp, dispatchNotification: mail.notice }));
vi.mock("../../src/services/hr-hiring/company.js", () => ({ hrCompanyName: async () => "Acme" }));

const access = await import("../../src/services/hr-assets/access.js");
const keeping = await import("../../src/services/hr-assets/keepers.js");
const reminders = await import("../../src/services/hr-assets/reminders.js");
const register = await import("../../src/services/hr-assets/register.js");
const moves = await import("../../src/services/hr-assets/moves.js");
const views = await import("../../src/services/hr-assets/views.js");
const settings = await import("../../src/services/hr-assets/settings.js");
const record = await import("../../src/services/hr-assets/subject-record.js");

const LAPTOP = "t-laptop";
const HEADSET = "t-headset";
const TODAY = "2026-12-25";
const ASSET = { code: "", typeId: LAPTOP, model: "Book 14", serial: "", purchasedOn: null, warrantyEndsOn: null, condition: "GOOD", siteId: null, note: "" };
const without = (from: object, ...keys: string[]) => Object.fromEntries(Object.entries(from).filter(([k]) => !keys.includes(k)));
let serial = 0;
const add = (over: object = {}, who = "hana") => run(() => register.createHrAsset(as(who), { ...ASSET, serial: `SN-${++serial}`, ...over }));
const issue = (id: string, userId: string, who = "hana", over: object = {}) => run(() => moves.issueHrAsset(as(who), id, { seen: row(id).version, userId, issuedOn: TODAY, condition: "GOOD", dueBackOn: null, note: "", ...over }));
const row = (id: string) => ctx.world.hrAsset.find((a) => a.id === id)!;
const get = (id: string, who = "hana") => run(() => views.getHrAsset(as(who), id));
const list = (who = "hana", query: object = {}) => run(() => views.listHrAssets(as(who), query));
const keepers = (keeperIds: string[], keepersEnabled = true) => run(() => settings.saveHrAssetSettings(as("hana"), { ...HR_DEFAULT_ASSET_SETTINGS, version: ctx.world.hrAssetSettings[0]?.version ?? 0, keeperIds, keepersEnabled }));
/** ADMIN holds every key except hr:*. */
const admin = () => ({ ...as("omar"), role: "ADMIN", permissions: ["users:manage", "audit:view", "settings:manage"] });
const NOT_FOUND = [404, "HR_ASSET_NOT_FOUND"];

beforeEach(() => {
  setUpHiringWorld();
  gate.assets = true;
  for (const mock of Object.values(mail)) mock.mockReset().mockResolvedValue({ ok: true });
  ctx.world.hrAssetType.push({ id: LAPTOP, name: "Laptop", prefix: "AST", needsSerial: true, archivedAt: null }, { id: HEADSET, name: "Headset", prefix: "AST", needsSerial: false, archivedAt: null });
});

describe("who", () => {
  it("HR reads and works; an administrator, a manager and an unknown id get one and the same 404", async () => {
    const { id } = await add();
    for (const viewer of [admin(), as("omar"), as("ravi")]) {
      expect(await refused(() => views.getHrAsset(viewer, id))).toEqual(await refused(() => views.getHrAsset(viewer, "nobody")));
      expect(await code(() => views.listHrAssets(viewer, {}))).toEqual(NOT_FOUND);
      expect(await code(() => views.exportHrAssets(viewer, {}))).toEqual(NOT_FOUND);
      expect(await code(() => register.createHrAsset(viewer, ASSET))).toEqual(NOT_FOUND);
      expect(await code(() => moves.moveHrAsset(viewer, "retire", id, { seen: 1, condition: null, note: "" }))).toEqual(NOT_FOUND);
    }
    expect((await get(id, "hal")).code).toBe("AST-00001");
  });

  it("a reader of HR without hr:manage changes nothing, and is offered nothing", async () => {
    const { id } = await add();
    const reader = { ...as("hal"), permissions: ["hr:view"] };
    const view = await run(() => views.getHrAsset(reader, id));
    expect(Object.values({ ...view.can, seeCost: false }).some(Boolean)).toBe(false);
    expect(await code(() => register.updateHrAsset(reader, id, {}))).toEqual([403, "HR_ASSET_FORBIDDEN"]);
    // The right is the key, not the name of the role.
    expect(await code(() => views.getHrAsset({ ...as("omar"), role: "HR" } as never, id))).toEqual(NOT_FOUND);
  });

  it("named keepers have no access until the setting is on, and lose it with the setting or their place on the list", async () => {
    const { id } = await add();
    await keepers(["omar"], false);
    expect(await code(() => views.getHrAsset(as("omar"), id))).toEqual(NOT_FOUND);
    expect(await run(() => keeping.isHrAssetKeeper(as("omar")))).toBe(false);
    await keepers(["omar"]);
    expect((await get(id, "omar")).id).toBe(id);
    expect(await run(() => keeping.isHrAssetKeeper(as("omar")))).toBe(true);
    expect(ctx.world.auditLog.at(-1)).toMatchObject({ action: "hr.asset_settings_updated", metadata: { changed: expect.arrayContaining(["keepersEnabled"]), keeperIds: ["omar"] } });
    await keepers([]);
    expect(await code(() => views.listHrAssets(as("omar"), {}))).toEqual(NOT_FOUND);
  });

  it("a settings save that says nothing of the switch leaves it as it is", async () => {
    await keepers(["omar"]);
    await run(() => settings.saveHrAssetSettings(as("hana"), { ...HR_DEFAULT_ASSET_SETTINGS, keepersEnabled: undefined, version: 1, keeperIds: ["omar"], warrantyDays: 90 }));
    expect(ctx.world.hrAssetSettings[0]).toMatchObject({ keepersEnabled: true, warrantyDays: 90 });
  });
});

describe("a keeper", () => {
  beforeEach(() => keepers(["omar"]));

  it("runs the register, with the sites to filter by, but does not see, enter or import a cost", async () => {
    ctx.world.attendanceSite.push({ id: "s-1", name: "Pune" });
    const { id } = await add({ cost: 91_000 });
    const all = await list("omar");
    expect(all).toMatchObject({ sites: [{ id: "s-1", name: "Pune" }], can: { add: true, import: true, configure: false, seeCost: false } });
    expect(all.items[0].can).toMatchObject({ issue: true, retire: true, return: false });
    const view = await get(id, "omar");
    expect([view.cost, view.can.seeCost, view.can.edit]).toEqual([null, false, true]);
    expect(await run(() => views.exportHrAssets(as("omar"), {}))).not.toMatch(/91000|cost/i);
    expect(await run(() => views.exportHrAssets(as("hana"), {}))).toMatch(/91000/);
    expect(await code(() => register.createHrAsset(as("omar"), { ...ASSET, serial: "S", cost: 5 }))).toEqual([403, "HR_ASSET_COST"]);
    const imported = await run(() => register.importHrAssets(as("omar"), { dryRun: true, rows: [{ ...CSV, cost: "5" }] }));
    expect(imported.errors).toEqual([{ row: 1, message: "You cannot import the purchase cost. Leave that column empty." }]);
  });

  it("does not wipe the cost by saving a form that hides it", async () => {
    const { id } = await add({ cost: 91_000 });
    const fields = without(ASSET, "code");
    for (const cost of [undefined, null]) await run(() => register.updateHrAsset(as("omar"), id, { ...fields, serial: "S-9", note: `n-${cost}`, seen: row(id).version, ...(cost === undefined ? {} : { cost }) }));
    expect(row(id)).toMatchObject({ cost: 91_000, version: 3 });
  });

  it("does not learn that somebody is leaving, and has nothing on a joiner's or a person's page but equipment", async () => {
    Object.assign(user("asha"), { lastWorkingDate: new Date("2027-01-10T00:00:00Z") });
    ctx.world.hrExit.push({ id: "x-1", userId: "asha", status: "ACCEPTED", lastWorkingDate: new Date("2027-01-10T00:00:00Z"), createdAt: new Date() });
    const { id } = await add();
    await issue(id, "asha");
    expect((await run(() => views.getHrPersonAssets(as("omar"), "asha"))).returnBy).toBeNull();
    expect((await run(() => views.getHrPersonAssets(as("hana"), "asha"))).returnBy).toBe("2027-01-10");
    expect(JSON.stringify(await get(id, "omar"))).not.toMatch(/2027-01-10|10 January/);
  });
});

describe("one person's equipment", () => {
  it("is for the register's readers and for their manager, who may do nothing with it", async () => {
    const { id } = await add();
    await issue(id, "asha");
    const seen = await run(() => views.getHrPersonAssets(as("ravi"), "asha"));
    expect(seen).toMatchObject({ holding: [{ id }], can: { issue: false, return: false } });
    expect(Object.values(seen.holding[0].can).some(Boolean)).toBe(false);
    for (const viewer of [as("omar"), as("mira"), admin()]) expect(await code(() => views.getHrPersonAssets(viewer, "asha"))).toEqual(NOT_FOUND);
    // An agent account holds nothing, and is the unknown id.
    expect(await code(() => views.getHrPersonAssets(as("hana"), "bot"))).toEqual(NOT_FOUND);
  });

  it("the person sees their own without its cost, and answers only for their own", async () => {
    const { id } = await add({ cost: 91_000 });
    await issue(id, "asha");
    const mine = await run(() => views.getMyHrAssets(as("asha")));
    expect(mine.items).toMatchObject([{ code: "AST-00001", confirm: { state: "WAITING" } }]);
    expect(JSON.stringify(mine)).not.toMatch(/91000/);
    const [{ issueId }] = mine.items;
    expect(await code(() => moves.confirmHrAsset(as("omar"), issueId, { ok: true, note: "" }))).toEqual(NOT_FOUND);
    expect(await code(() => moves.confirmHrAsset(as("hana"), issueId, { ok: true, note: "" }))).toEqual(NOT_FOUND);
    // With the module off too: they have it, so they may say so.
    gate.assets = false;
    await run(() => moves.confirmHrAsset(as("asha"), issueId, { ok: false, note: "MARKER the screen is broken" }));
    expect((await get(id)).issue?.confirm).toMatchObject({ state: "PROBLEM", note: "MARKER the screen is broken" });
    await run(() => moves.confirmHrAsset(as("asha"), issueId, { ok: true, note: "" }));
    expect(await code(() => moves.confirmHrAsset(as("asha"), issueId, { ok: false, note: "x" }))).toEqual([409, "HR_ASSET_STATE"]);
    expect(JSON.stringify(ctx.world.auditLog)).not.toMatch(/MARKER|91000/);
  });
});

describe("the moves", () => {
  it("follow the contract's table, from every status", () => {
    const all = { viewer: as("hana"), settings: {} as never, work: true, configure: true, seeCost: true, keeper: false, on: true };
    for (const status of hrAssetStatuses)
      for (const action of hrAssetActions) {
        const possible = HR_ASSET_ACTION_FROM[action].includes(status);
        expect(access.hrAssetCan(all, status)[action], `${action} from ${status}`).toBe(possible);
        expect(access.hrAssetCan({ ...all, on: false }, status)[action], `${action} from ${status}, off`).toBe(possible && HR_ASSET_ACTIONS_WHEN_OFF.includes(action));
        expect(access.hrAssetCan({ ...all, work: false }, status)[action]).toBe(false);
      }
  });

  it("a version that is not the present one, or a status that does not allow it, changes nothing", async () => {
    const { id } = await add();
    expect(await code(() => moves.issueHrAsset(as("hana"), id, { seen: 7, userId: "asha", issuedOn: TODAY, condition: "GOOD", dueBackOn: null, note: "" }))).toEqual([409, "HR_ASSET_CHANGED"]);
    expect(await code(() => moves.returnHrAsset(as("hana"), id, { seen: 1, returnedOn: TODAY, condition: "GOOD", note: "", toRepair: false }))).toEqual([409, "HR_ASSET_STATE"]);
    expect([row(id).status, ctx.world.hrAssetIssue.length]).toEqual(["IN_STOCK", 0]);
  });

  it("only to an active person: not to somebody who left, an agent account, or a joiner who has not accepted", async () => {
    const { id } = await add();
    leave("omar");
    leave("mira", new Date("2026-12-01T00:00:00Z"));
    for (const userId of ["omar", "mira", "bot", "nobody"]) expect((await refused(() => moves.issueHrAsset(as("hana"), id, { seen: 1, userId, issuedOn: TODAY, condition: "GOOD", dueBackOn: null, note: "" })))[0], userId).toBe(422);
    ctx.world.hrPreJoiner.push({ id: "pj-1", name: "Priya", status: "OFFERED", erasedAt: null, plannedJoinDate: new Date("2027-01-11T00:00:00Z"), userId: null });
    const reserve = () => moves.reserveHrAsset(as("hana"), id, { seen: 1, userId: null, preJoinerId: "pj-1" });
    expect((await refused(reserve))[0]).toBe(422);
    ctx.world.hrPreJoiner[0].status = "ACCEPTED";
    expect((await run(reserve)).holder).toMatchObject({ preJoinerId: "pj-1", person: null, detail: "Joins 11 January" });
  });

  it("with the module off, equipment comes back but nothing new goes out", async () => {
    const { id } = await add();
    await issue(id, "asha");
    gate.assets = false;
    expect(await code(() => register.createHrAsset(as("hana"), ASSET))).toEqual([403, "HRMS_MODULE_OFF"]);
    await run(() => moves.returnHrAsset(as("hana"), id, { seen: row(id).version, returnedOn: TODAY, condition: "FAIR", note: "", toRepair: false }));
    expect(await code(() => moves.issueHrAsset(as("hana"), id, { seen: row(id).version, userId: "asha", issuedOn: TODAY, condition: "GOOD", dueBackOn: null, note: "" }))).toEqual([403, "HRMS_MODULE_OFF"]);
    expect((await list()).items).toHaveLength(1);
  });

  it("one that was with somebody is retired, not deleted", async () => {
    const { id } = await add();
    await issue(id, "asha");
    await run(() => moves.returnHrAsset(as("hana"), id, { seen: row(id).version, returnedOn: TODAY, condition: "GOOD", note: "", toRepair: false }));
    expect((await get(id)).can.remove).toBe(false);
    expect(await code(() => register.removeHrAsset(as("hana"), id, { seen: row(id).version }))).toEqual([409, "HR_ASSET_STATE"]);
  });
});

const CSV = { code: "", type: "Laptop", model: "Book 14", serial: "IMP-1", condition: "", purchasedOn: "", cost: "", warrantyEndsOn: "", site: "", holder: "" };
describe("the reminder to confirm", () => {
  it("is one message for each person, awaited, counts the people it reached, and is not sent twice", async () => {
    for (const who of ["asha", "asha", "omar", "tara"]) await issue((await add()).id, who);
    leave("tara");
    for (const i of ctx.world.hrAssetIssue) i.createdAt = new Date("2026-12-20T06:00:00Z");
    for (const mock of Object.values(mail)) mock.mockClear();
    let arrived = 0;
    mail.notice.mockImplementation(async ({ userId }: { userId: string }) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      if (userId === "omar") throw new Error("mail is down");
      arrived += 1;
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await run(() => reminders.remindHrAssetConfirmations(new Date()))).toBe(1);
    expect(arrived).toBe(1);
    expect(mail.notice.mock.calls.map(([n]) => n.userId).sort()).toEqual(["asha", "omar"]);
    expect(mail.notice.mock.calls.find(([n]) => n.userId === "asha")![0].body).toContain("the 2 items issued to you");
    expect(await run(() => reminders.remindHrAssetConfirmations(new Date()))).toBe(0);
    expect(mail.notice).toHaveBeenCalledTimes(2);
  });
});

describe("an import", () => {
  const send = (rows: object[], dryRun = false) => run(() => register.importHrAssets(as("hana"), { dryRun, rows: rows.map((r) => ({ ...CSV, ...r })) }));

  it("adds nothing when one row is wrong, and says which", async () => {
    const { errors, added } = await send([{}, { type: "Boat" }, { serial: "imp-1" }, { serial: "" }, { serial: "A", holder: "nobody@test" }, { serial: "B", purchasedOn: "31/12/2026" }, { serial: "C", cost: "9,100" }]);
    expect([added, errors.map((e) => e.row)]).toEqual([0, [2, 3, 4, 5, 6, 7]]);
    expect(ctx.world.hrAsset).toHaveLength(0);
  });

  it("a dry run writes nothing; the real one numbers past labels the company typed itself", async () => {
    const rows = [{ code: "ast-00001" }, { serial: "IMP-2" }];
    expect(await send(rows, true)).toEqual({ added: 2, issued: 0, errors: [] });
    expect(ctx.world.hrAsset).toHaveLength(0);
    await send(rows);
    expect(ctx.world.hrAsset.map((a) => a.code).sort()).toEqual(["AST-00001", "AST-00002"]);
  });
});

it("a cell that a spreadsheet would run as a formula stays text", async () => {
  await add({ model: "=HYPERLINK(1)" });
  expect(await run(() => views.exportHrAssets(as("hana"), {}))).not.toMatch(/(^|,)"?=HYPERLINK/m);
});

describe("erasing and exporting a person (D33)", () => {
  it("texts go, days and conditions stay, and the next holder's notes are not touched", async () => {
    const { id } = await add();
    await issue(id, "asha", "hana", { note: "MARKER for asha" });
    vi.setSystemTime(new Date("2026-12-26T06:00:00Z"));
    await run(() => moves.returnHrAsset(as("hana"), id, { seen: row(id).version, returnedOn: "2026-12-26", condition: "FAIR", note: "MARKER back from asha", toRepair: false }));
    vi.setSystemTime(new Date("2026-12-27T06:00:00Z"));
    await issue(id, "omar", "hana", { note: "for omar", issuedOn: "2026-12-27" });
    const theirs = await run(() => record.assetsForExport("asha"));
    expect(theirs).toMatchObject([{ code: "AST-00001", note: "MARKER for asha", returnedOn: "2026-12-26" }]);
    expect(Object.keys(theirs[0])).not.toContain("cost");
    const items = await run(() => record.assetEraseItems(ctx.client as never, "asha"));
    await run(() => record.eraseAssetsTx(ctx.client as never, items));
    const kept = JSON.stringify([ctx.world.hrAssetIssue, ctx.world.hrAssetEvent]);
    expect(kept).not.toContain("MARKER");
    expect(kept).toContain("for omar");
    expect(ctx.world.hrAssetIssue.find((i) => i.userId === "asha")).toMatchObject({ conditionIn: "FAIR", ended: "RETURNED" });
    expect(await run(() => record.assetEraseItems(ctx.client as never, "asha"))).toEqual([]);
  });
});

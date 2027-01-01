/**
 * Many openings at the same moment, with looks, stops and the minute's job in between (services/buddy/investigations/). Nothing of it may look like damage: "changed outside the
 * app" ends the access for good and tells the super admins. And what somebody really changed must still be found in the middle of it. No mail can leave: nodemailer is a fake here.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** `between`: once, after the request was read and before its log is. `slowMs`: up to so long passes there each time, as with a database that is busy or far away.
 *  `sayDamaged`: the first look at the log is wrong, once. */
const steps = vi.hoisted(() => ({ between: null as null | (() => Promise<unknown>), slowMs: 0, sayDamaged: false }));
vi.mock("../../src/utils/run-in-background.js", () => import("../helpers/background.js"));
vi.hoisted(() => Object.assign(process.env, { SMTP_HOST: "mail.invalid", SMTP_PORT: "1", SMTP_USER: "nobody@example.test", SMTP_PASS: "none" }));
vi.mock("nodemailer", () => {
  const createTransport = () => ({ verify: async () => true, close: () => undefined, sendMail: async () => ({ messageId: "fake", response: "250 fake" }) });
  return { default: { createTransport }, createTransport };
});
vi.mock("../../src/services/buddy/investigations/log.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/buddy/investigations/log.js")>();
  const between = async () => {
    const work = steps.between;
    steps.between = null;
    await work?.();
    if (steps.slowMs > 0) await new Promise((r) => setTimeout(r, Math.random() * steps.slowMs));
  };
  return {
    ...real,
    readLog: async (...all: Parameters<typeof real.readLog>) => (await between(), real.readLog(...all)),
    checkLog: async (...all: Parameters<typeof real.checkLog>) => {
      await between();
      const checked = await real.checkLog(...all);
      const wrong = steps.sayDamaged;
      steps.sayDamaged = false;
      return wrong ? { ...checked, whole: false } : checked;
    }
  };
});

import { buddyInvestigationLimits } from "../../src/controllers/buddy-investigations.controller.js";
import { keepInvestigations } from "../../src/services/buddy/investigations/upkeep.js";
import { closeWorld, direct, freshChats, ids, inOrg, openWorld, ORG, sent, tenant } from "../helpers/buddy-world.js";
import { approved, callBy, closeInvestigations, extra, freshInvestigations, logOf, notices, openInvestigations, page, read, row, see, settled } from "../helpers/investigation-world.js";

beforeAll(async () => {
  await openWorld();
  await openInvestigations();
}, 120_000);
beforeEach(async () => {
  Object.assign(steps, { between: null, slowMs: 0, sayDamaged: false });
  await freshChats();
  await freshInvestigations();
  await sent("ana", await direct("ana", "ben"), "One");
});
afterAll(async () => {
  await closeInvestigations();
  await closeWorld();
});

const moreAllowed = async () => {
  await tenant.hrRateLimitCounter.deleteMany({});
  for (const id of [ids.sup, extra.adm]) {
    buddyInvestigationLimits.look.resetKey(`buddy-investigation:${ORG}:${id}`);
    buddyInvestigationLimits.open.resetKey(`buddy-investigation-open:${ORG}:${id}`);
  }
};
const alarms = async () => (await notices("adm")).filter((n) => /changed outside the app/.test(n.title)).length;
/** At the same moment, but not in step. */
const soon = async <T>(work: () => Promise<T>): Promise<T> => {
  await new Promise((r) => setTimeout(r, Math.random() * 60));
  return work();
};
const numbers = async (id: string) => (await tenant.buddyInvestigationEvent.findMany({ where: { investigationId: id }, orderBy: { no: "asc" }, select: { no: true } })).map((e) => e.no);
const upTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
const openings = async (id: string) => (await logOf(id)).filter((what) => what === "OPENED_CHAT").length;

describe("something else is written between reading the request and reading its log", () => {
  it("an opening goes on, and ends nothing", async () => {
    const id = await approved();
    steps.between = () => page(id);
    expect((await read("sup", id)).status).toBe(200);
    expect(await logOf(id)).toEqual(["ASKED", "APPROVED", "APPROVED", "OPENED_CHAT", "OPENED_CHAT"]);
    expect(await alarms()).toBe(0);
    await page(id);
  });
  it("a look at the request says nothing of damage", async () => {
    const id = await approved();
    steps.between = () => page(id);
    expect(await see("sup", id)).toMatchObject({ logDamaged: false, open: true, logMissing: [] });
  });
  it("damage is written down only after a second look with the request locked", async () => {
    const id = await approved();
    steps.sayDamaged = true;
    await page(id);
    expect([steps.sayDamaged, await alarms(), (await see("sup", id)).logDamaged]).toEqual([false, 0, false]);
  });
});

it("forty times ten openings at once, with looks, the list, the minute's job and stops: no false alarm, each opening logged once, no number missing", async () => {
  const [TIMES, EACH] = [40, 10];
  const wrong: string[] = [];
  steps.slowMs = 20;
  let id = "";
  let answered = 0;
  for (let turn = 1; turn <= TIMES; turn += 1) {
    await moreAllowed();
    if (turn % 5 === 1) {
      await tenant.buddyInvestigation.deleteMany({});
      id = await approved();
      answered = 0;
    }
    const stops = turn % 5 === 0;
    const looks = (["sup", "adm", "sup", "adm"] as const).map((who) => soon(() => see(who, id)));
    const [pages, views, list] = await Promise.all([
      Promise.all(Array.from({ length: EACH }, () => soon(() => read("sup", id)))),
      Promise.all(looks),
      soon(async () => callBy("sup", "get")),
      soon(() => inOrg(() => keepInvestigations())),
      stops ? soon(() => callBy("adm", "post", `/${id}/stop`, {}).expect(200)) : null
    ]);
    answered += pages.filter((p) => p.status === 200).length;
    const logged = await openings(id);
    for (const p of pages) if (p.status !== 200 && !(stops && p.body.code === "BUDDY_INVESTIGATION_ENDED")) wrong.push(`${turn}: ${p.status} ${p.body.code}`);
    for (const v of views) if (v.logDamaged || v.logMissing.length > 0) wrong.push(`${turn}: a look says damaged`);
    if (list.status !== 200 || (!stops && !list.body.requests[0].open)) wrong.push(`${turn}: the list says ended`);
    if (!stops && logged !== answered) wrong.push(`${turn}: ${answered} opened, ${logged} logged`);
    const entries = await numbers(id);
    if (entries.join() !== upTo((await row(id)).entries).join()) wrong.push(`${turn}: numbers ${entries.join()}`);
    if ((await see("adm", id)).logDamaged) {
      wrong.push(`${turn}: damaged for good`);
      await tenant.buddyInvestigation.deleteMany({});
      id = await approved();
      answered = 0;
    } else if (stops) {
      // Whoever was stopped after the entry gets no answer, but it stands in the log. Nothing is opened without one, or after the stop.
      if (logged < answered || logged > EACH * 5) wrong.push(`${turn}: ${answered} opened, ${logged} logged`);
      if ((await logOf(id)).at(-1) !== "STOPPED") wrong.push(`${turn}: opened after the stop`);
    }
  }
  steps.slowMs = 0;
  await settled();
  expect({ wrong, alarms: await alarms() }).toEqual({ wrong: [], alarms: 0 });
}, 600_000);

it("what is really changed in the middle of it is found, ends the access and is told once", async () => {
  for (const tamper of [
    async (id: string) => tenant.buddyInvestigationEvent.deleteMany({ where: { investigationId: id, no: 4 } }),
    async (id: string) => tenant.buddyInvestigationEvent.updateMany({ where: { investigationId: id, no: 4 }, data: { messages: 0 } }),
    async (id: string) => tenant.buddyInvestigation.update({ where: { id }, data: { days: 9 }, select: { id: true } })
  ]) {
    await moreAllowed();
    await tenant.buddyInvestigation.deleteMany({});
    await tenant.notification.deleteMany({ where: { category: "buddy.investigation" } });
    const id = await approved();
    await page(id);
    await page(id);
    const [pages] = await Promise.all([Promise.all(Array.from({ length: 10 }, () => soon(() => read("sup", id)))), soon(() => tamper(id)), see("adm", id)]);
    for (const p of pages) expect([200, 409]).toContain(p.status);
    for (let n = 0; n < 2; n += 1) expect((await read("sup", id)).body.code).toBe("BUDDY_INVESTIGATION_SCOPE_WRONG");
    expect((await see("adm", id)).open).toBe(false);
    await settled();
    expect(await alarms()).toBe(1);
  }
}, 120_000);

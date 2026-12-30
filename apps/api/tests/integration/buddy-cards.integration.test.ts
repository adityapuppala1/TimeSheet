/**
 * Cards for TimeSphere links, POST /api/buddy/cards: what each kind of viewer gets for each kind of item. The rule is the VIEWER's, at the moment
 * of asking, and every "no" is the same answer byte for byte: missing, deleted, somebody else's, no permission and module off.
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BUDDY_CARD_LIMITS, permissions, type BuddyCard, type BuddyCardItem } from "@timesheet/shared";
import { controlPrisma } from "../../src/config/control-prisma.js";
import { clearModuleRulesFor } from "../../src/services/module-access.service.js";
import { rolesKept } from "../../src/middleware/auth.js";
import { appClient, call, callAs, closeWorld, denyRole, direct, events, freshChats, ids, messages, openWorld, ORG, putInPlan, sent, setAccount, setStatus, settings, tenant, type Who } from "../helpers/buddy-world.js";

const CODE = `C${Date.now().toString(36).slice(-6).toUpperCase()}`;
const NONE = '{"state":"NONE"}';
/** Ana is in the project Asha, Ben in Birch. Nobody but the super admin sees both. */
const item = {} as Record<"anaTicket" | "benTicket" | "anaProject" | "benProject" | "anaSprint" | "benSprint" | "gone" | "never", BuddyCardItem>;
let projectIds: string[] = [];

const cards = (who: Who, items: object[]) => call(who, "post", "/cards", { items });
const answer = async (who: Who, ...items: BuddyCardItem[]): Promise<BuddyCard[]> => (await cards(who, items).expect(200)).body.cards;
/** The role rules of the workspace, as the Roles and access screen saves them. */
async function deny(rules: Record<string, string[]>) {
  await tenant.globalNotificationSettings.updateMany({ data: { roleModuleDenies: rules } });
  clearModuleRulesFor(ORG);
}
async function sprints(on: boolean) {
  const value = { enablePlanning: on, enableSprints: on };
  await tenant.globalPlanningSettings.upsert({ where: { id: "global" }, create: { id: "global", ...value }, update: value });
  clearModuleRulesFor(ORG);
}

async function makeProject(name: string, member: Who) {
  const code = `${CODE}${name[0]}`;
  const project = await tenant.project.create({ data: { name: `${name} project`, code, assignments: { create: { userId: ids[member] } } }, select: { id: true } });
  projectIds.push(project.id);
  const sprint = await tenant.sprint.create({ data: { projectId: project.id, name: `${name} sprint`, startDate: new Date("2026-12-01"), endDate: new Date("2026-12-14"), status: "ACTIVE" }, select: { id: true } });
  const ticket = (n: number, title: string) => tenant.ticket.create({ data: { key: `${code}-${n}`, title, projectId: project.id, reporterId: ids[member], assigneeId: ids[member], status: "IN_PROGRESS", dueAt: new Date("2026-12-31T10:00:00.000Z") }, select: { id: true } });
  return { project: project.id, sprint: sprint.id, ticket: (await ticket(1, `${name} secret title`)).id, gone: (await ticket(2, `${name} deleted`)).id };
}

beforeAll(async () => {
  await openWorld();
  const [ana, ben] = [await makeProject("Asha", "ana"), await makeProject("Birch", "ben")];
  item.anaTicket = { kind: "ticket", id: ana.ticket };
  item.benTicket = { kind: "ticket", id: ben.ticket };
  item.anaProject = { kind: "project", id: ana.project };
  item.benProject = { kind: "project", id: ben.project };
  item.anaSprint = { kind: "sprint", id: ana.sprint };
  item.benSprint = { kind: "sprint", id: ben.sprint };
  item.gone = { kind: "ticket", id: ana.gone };
  item.never = { kind: "ticket", id: randomUUID() };
  await tenant.ticket.delete({ where: { id: ana.gone } });
});
beforeEach(async () => {
  await freshChats();
  await controlPrisma.planTierLimit.update({ where: { tier: "TEAM" }, data: { ganttEnabled: true } });
  await deny({});
  await sprints(true);
  await settings({ linkCards: true });
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  await sprints(false);
  await controlPrisma.planTierLimit.update({ where: { tier: "TEAM" }, data: { ganttEnabled: false } });
  await tenant.ticket.deleteMany({ where: { projectId: { in: projectIds } } });
  await tenant.sprint.deleteMany({ where: { projectId: { in: projectIds } } });
  await tenant.project.deleteMany({ where: { id: { in: projectIds } } });
  projectIds = [];
  await closeWorld();
});

const anaTicket = { state: "OPEN", kind: "ticket", key: `${CODE}A-1`, title: "Asha secret title", status: "IN_PROGRESS", assignee: "Ana Example", dueAt: "2026-12-31T10:00:00.000Z" };
const anaProject = { state: "OPEN", kind: "project", name: "Asha project", key: `${CODE}A` };
const anaSprint = { state: "OPEN", kind: "sprint", name: "Asha sprint", status: "ACTIVE", startDate: "2026-12-01", endDate: "2026-12-14" };

describe("what a card shows", () => {
  it("each viewer sees the items of their own projects, whoever sent the link, in the order asked", async () => {
    const all = [item.benTicket, item.anaSprint, item.anaTicket, item.never, item.anaProject, item.benSprint, item.benProject];
    expect(await answer("ana", ...all)).toEqual([{ state: "NONE" }, anaSprint, anaTicket, { state: "NONE" }, anaProject, { state: "NONE" }, { state: "NONE" }]);
    expect((await answer("ben", ...all)).map((c) => c.state)).toEqual(["OPEN", "NONE", "NONE", "NONE", "NONE", "OPEN", "OPEN"]);
    expect((await answer("sup", ...all)).map((c) => c.state)).toEqual(["OPEN", "OPEN", "OPEN", "NONE", "OPEN", "OPEN", "OPEN"]);
    expect((await answer("cara", ...all)).map((c) => c.state)).toEqual(all.map(() => "NONE"));
  });
  it("the same item asked twice has two answers, and nothing is said about an id that belongs to another kind", async () => {
    expect(await answer("ana", item.anaTicket, item.anaTicket)).toEqual([anaTicket, anaTicket]);
    expect(await answer("ana", { kind: "project", id: item.anaTicket.id }, { kind: "ticket", id: item.anaProject.id })).toEqual([{ state: "NONE" }, { state: "NONE" }]);
  });
  it("asks again every time: a person taken out of the project sees nothing the next time", async () => {
    expect(await answer("ana", item.anaTicket)).toEqual([anaTicket]);
    const mine = { userId_projectId: { userId: ids.ana, projectId: item.anaProject.id } };
    await tenant.userProjectAssignment.delete({ where: mine });
    expect(await answer("ana", item.anaTicket, item.anaProject, item.anaSprint)).toEqual([{ state: "NONE" }, { state: "NONE" }, { state: "NONE" }]);
    await tenant.userProjectAssignment.create({ data: mine.userId_projectId });
    expect(await answer("ana", item.anaTicket)).toEqual([anaTicket]);
  });
});

describe('every "no" is the same', () => {
  /** Everything a caller can see of the answer, without the time of day. */
  const seen = async (who: Who, one: BuddyCardItem) => {
    const client = await appClient();
    const reads = [vi.spyOn(client.ticket, "findMany"), vi.spyOn(client.project, "findMany"), vi.spyOn(client.sprint, "findMany")];
    const res = await cards(who, [one]);
    const asked = reads.reduce((n, spy) => n + spy.mock.calls.length, 0);
    vi.restoreAllMocks();
    const headers = { ...res.headers };
    delete headers.date;
    return { status: res.status, bytes: res.text, headers, asked };
  };
  it("missing, deleted, not yours, module off, no permission: status, headers, bytes and queries", async () => {
    const answers: Record<string, Awaited<ReturnType<typeof seen>>> = {
      "never was": await seen("ana", item.never),
      deleted: await seen("ana", item.gone),
      "other project": await seen("ana", item.benTicket),
      "in no project": await seen("cara", item.anaTicket),
      "other project itself": await seen("ana", item.benProject),
      "other sprint": await seen("ana", item.benSprint)
    };
    await deny({ "tickets.items": ["EMPLOYEE"], "planning.sprints": ["EMPLOYEE"] });
    for (const [name, one] of Object.entries({ ticket: item.anaTicket, project: item.anaProject, sprint: item.anaSprint, "random id": item.never })) answers[`module off, ${name}`] = await seen("ana", one);
    await deny({});
    await withoutPermission(async () => {
      for (const [name, one] of Object.entries({ ticket: item.anaTicket, project: item.anaProject, sprint: item.anaSprint, "random id": item.never })) answers[`no permission, ${name}`] = await seen("ana", one);
    });
    const first = answers["never was"];
    expect(first).toMatchObject({ status: 200, bytes: `{"cards":[${NONE}]}`, asked: 1 });
    expect(first.headers["cache-control"]).toMatch(/no-store/);
    for (const [name, one] of Object.entries(answers)) expect(one, name).toEqual(first);
  });
  it("in one request the answers keep their places and the bytes, whatever the mixture", async () => {
    const res = await cards("ana", [item.gone, item.benTicket, item.never, item.benSprint, item.benProject]).expect(200);
    expect(res.text).toBe(`{"cards":[${Array(5).fill(NONE).join(",")}]}`);
  });
  it("the module Sprints switched off for the workspace closes sprints alone", async () => {
    await sprints(false);
    expect(await answer("ana", item.anaSprint, item.anaTicket)).toEqual([{ state: "NONE" }, anaTicket]);
  });
});

/** The role EMPLOYEE without `tickets:view`, as a workspace that customised its roles has it. */
async function withoutPermission(work: () => Promise<void>) {
  const { id: permissionId } = await tenant.permission.findUniqueOrThrow({ where: { key: permissions.TICKETS_VIEW } });
  const { id: roleId } = await tenant.role.findFirstOrThrow({ where: { name: "EMPLOYEE" } });
  await tenant.rolePermission.delete({ where: { roleId_permissionId: { roleId, permissionId } } });
  rolesKept.clear();
  try {
    await work();
  } finally {
    await tenant.rolePermission.create({ data: { roleId, permissionId } });
    rolesKept.clear();
  }
}

describe("who may ask at all", () => {
  const refused = async (who: Who, status: number, code: string) => {
    const res = await cards(who, [item.anaTicket]).expect(status);
    expect(res.text).toContain(code);
    expect(res.text).not.toContain("secret");
  };
  it("nobody while the switch is off, and the status says so", async () => {
    expect((await call("ana", "get", "/status").expect(200)).body.can.linkCards).toBe(true);
    await settings({ linkCards: false });
    expect((await call("ana", "get", "/status").expect(200)).body.can.linkCards).toBe(false);
    await refused("ana", 403, "BUDDY_CARDS_OFF");
    // The same for a body that is not right: the switch is asked first.
    expect((await cards("ana", []).expect(403)).text).toContain("BUDDY_CARDS_OFF");
  });
  it("an External account, a person without Buddy Chat, a stopped account and a stranger get nothing", async () => {
    await setAccount("ana", "EXTERNAL");
    expect((await cards("ana", [item.anaTicket])).status).toBe(403);
    await setAccount("ana", "EMPLOYEE");
    await denyRole("EMPLOYEE");
    expect((await cards("ana", [item.anaTicket])).status).toBe(403);
    await denyRole(null);
    await putInPlan(false);
    const outOfPlan = await cards("zed", [item.anaTicket]);
    expect(outOfPlan.status).toBe(403);
    await putInPlan(true);
    await setStatus("ana", "INACTIVE");
    expect((await cards("ana", [item.anaTicket])).status).toBe(401);
    expect((await callAs(randomUUID(), "post", "/cards", { items: [item.anaTicket] })).status).toBe(401);
  });
  it("more than 20 items, none, other kinds, other fields and wrong ids are refused", async () => {
    const wrong: object[] = [
      {},
      { items: [] },
      { items: Array(BUDDY_CARD_LIMITS.perRequest + 1).fill(item.never) },
      { items: [{ kind: "timesheet", id: randomUUID() }] },
      { items: [{ kind: "ticket", id: "1" }] },
      { items: [{ kind: "ticket", id: item.anaTicket.id.toUpperCase() }] },
      { items: [{ kind: "ticket", id: { contains: "" } }] },
      { items: [{ ...item.benTicket, senderId: ids.ben }] },
      { items: [item.benTicket], userId: ids.ben }
    ];
    for (const body of wrong) expect((await call("ana", "post", "/cards", body)).status, JSON.stringify(body).slice(0, 80)).toBe(422);
    await cards("ana", Array(BUDDY_CARD_LIMITS.perRequest).fill(item.never)).expect(200);
  });
  // eslint-disable-next-line sonarjs/assertions-in-tests -- the assertions are supertest's .expect(status)
  it(`${BUDDY_CARD_LIMITS.perMinute} requests a minute, counted for each person`, async () => {
    for (let i = 0; i < BUDDY_CARD_LIMITS.perMinute; i += 1) await cards("ana", [item.never]).expect(200);
    await cards("ana", [item.never]).expect(429);
    await cards("ben", [item.never]).expect(200);
  });
});

describe("nothing of an item goes anywhere else", () => {
  it("a message with a link is kept as typed, and no title, key or status is in the chat, its events, the log or the audit", async () => {
    const said: unknown[][] = [];
    for (const name of ["log", "info", "warn", "error"] as const) vi.spyOn(console, name).mockImplementation((...args) => void said.push(args));
    const chatId = await direct("ana", "ben");
    const audits = await tenant.auditLog.count();
    const link = `https://example.test/app/tickets?open=${item.anaTicket.id}`;
    const message = await sent("ana", chatId, `see ${link}`);
    await answer("ana", item.anaTicket);
    await answer("ben", item.anaTicket);
    expect(await tenant.auditLog.count()).toBe(audits);
    const everything = JSON.stringify([message, await messages("ben", chatId), await events(chatId), (await call("ben", "get", "/chats").expect(200)).body, said]);
    expect(everything).toContain(item.anaTicket.id);
    for (const word of ["Asha secret", `${CODE}A-1`, "IN_PROGRESS"]) expect(everything).not.toContain(word);
  });
});

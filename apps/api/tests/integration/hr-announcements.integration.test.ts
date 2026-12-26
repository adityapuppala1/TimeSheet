/**
 * Announcements against REAL MySQL/MariaDB: the throwaway `<db>_test` tenant database. Invented people only. What only a real database
 * can prove: who is told, once; that somebody who moves sees what is right for them; the counts; reminders; asking again; and the erase.
 */
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import type { HrAnnouncementInput } from "@timesheet/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mysqlAdapter } from "../../src/utils/prisma-adapter.js";
import { setAsideAccounts } from "../helpers/set-aside-accounts.js";
import { runInTenant } from "../helpers/tenant-context.js";

/** The dev box sends REAL email: nothing here may reach a mailer. */
const sent = vi.hoisted(() => ({ list: [] as Array<{ userId: string; title: string; body: string; link: string; email?: unknown }> }));
/** `before`: what happens just before a message goes out; it may throw. */
const hook = vi.hoisted(() => ({ before: null as null | ((n: { userId: string; title: string }) => Promise<void>) }));
vi.mock("../../src/services/notify.service.js", () => ({ dispatchNotification: async (n: (typeof sent.list)[number]) => { await hook.before?.(n); sent.list.push(n); } }));
vi.mock("../../src/services/hr-organisation/ai-features.js", () => ({ hrAnnouncementWordingOn: async () => false }));
/** Publishing tells people in the background; `run` waits for it here, so nothing races. */
const later = vi.hoisted(() => ({ list: [] as Promise<unknown>[] }));
vi.mock("../../src/utils/run-in-background.js", () => ({ runInBackground: (p: Promise<unknown>) => { later.list.push(p.catch(() => undefined)); } }));

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const write = await import("../../src/services/hr-announcements/write.js");
const views = await import("../../src/services/hr-announcements/views.js");
const mine = await import("../../src/services/hr-announcements/mine.js");
const { runHrAnnouncements, tellAnnouncement } = await import("../../src/services/hr-announcements/sending.js");
const subject = await import("../../src/services/hr-announcements/subject-record.js");
const { saveHrModuleSettings } = await import("../../src/services/hr-module-settings.js");

const RUN = Date.now().toString(36);
const ORG = randomUUID();
const DAY = 86_400_000;
let tenant: PrismaClient;
let putBack: () => Promise<void> = async () => undefined;
const who = { hr: "", ana: "", ben: "", cara: "", auditor: "", bot: "" };
type Who = keyof typeof who;
const as = (key: Who) => ({ id: who[key], permissions: key === "hr" ? ["hr:view", "hr:manage"] : [], ip: "127.0.0.1" });
const run = async <T>(fn: () => Promise<T>) => {
  const answer = await runInTenant(tenant, fn, ORG, "hr-announcements-integration");
  await Promise.all(later.list.splice(0));
  return answer;
};
const refusal = async (p: Promise<unknown>) => p.then(() => "allowed", (e: { code?: string }) => e.code);
const input = (over: Partial<HrAnnouncementInput> = {}): HrAnnouncementInput => ({ title: "Office closed on Friday", body: "The office is closed.", audience: { kind: "ALL", ids: [] }, needsConfirm: false, sendEmail: true, publishAt: null, expiresAt: null, ...over });
const publish = async (over: Partial<HrAnnouncementInput> = {}) => {
  const draft = await run(() => write.createHrAnnouncement(as("hr"), input(over)));
  const live = await run(() => write.publishHrAnnouncement(as("hr"), draft.id, { version: draft.version }));
  await run(() => tellAnnouncement(live.id));
  return live;
};
const toldTo = (title: string) => sent.list.filter((n) => n.title.includes(title)).map((n) => (Object.keys(who) as Who[]).find((k) => who[k] === n.userId)).sort();
const titlesOf = async (key: Who) => (await run(() => mine.getMyHrAnnouncements(who[key]))).items.map((i) => i.title);

const dep = { sales: `dep-sales-${RUN}`, field: `dep-field-${RUN}`, support: `dep-support-${RUN}` };

beforeAll(async () => {
  expect(new URL(process.env.DATABASE_URL ?? "").pathname).toMatch(/_test$/);
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  const roles = new Map((await tenant.role.findMany({ select: { id: true, name: true } })).map((r) => [r.name as string, r.id]));
  // The seeded accounts are employees too; only the invented ones count here.
  putBack = await setAsideAccounts(tenant);
  const place: Record<Who, { department?: string; role?: string; accountType?: "EXTERNAL" | "SYSTEM"; isAgent?: boolean }> = {
    hr: { role: "HR" }, ana: { department: `Sales ${RUN}` }, ben: { department: `Field ${RUN}`, role: "MANAGER" }, cara: { department: `Support ${RUN}` },
    auditor: { department: `Sales ${RUN}`, accountType: "EXTERNAL" }, bot: { accountType: "SYSTEM", isAgent: true }
  };
  for (const key of Object.keys(who) as Who[]) {
    const { role = "EMPLOYEE", ...rest } = place[key];
    who[key] = (await tenant.user.create({ data: { name: `News ${key} Test`, email: `hr-news-${key}-${RUN}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE", roleId: roles.get(role)!, ...rest }, select: { id: true } })).id;
  }
  for (const [id, name, parentId] of [[dep.sales, "Sales", null], [dep.field, "Field", dep.sales], [dep.support, "Support", null]] as const) {
    await tenant.hrDepartment.create({ data: { id, name: `${name} ${RUN}`, code: `${name.slice(0, 2)}${RUN.slice(-5)}`.toUpperCase(), parentId, createdById: who.hr } });
    await tenant.hrOrgText.create({ data: { kind: "DEPARTMENT", text: `${name} ${RUN}`, textKey: `${name} ${RUN}`.toLowerCase(), targetId: id, isName: true, createdById: who.hr } });
  }
});
beforeEach(async () => {
  hook.before = null;
  sent.list.length = 0;
  await tenant.hrAnnouncementReceipt.deleteMany({});
  await tenant.hrAnnouncement.deleteMany({});
});
afterAll(async () => {
  await tenant.hrAnnouncementReceipt.deleteMany({});
  await tenant.hrAnnouncement.deleteMany({});
  await tenant.hrModuleSettings.deleteMany({});
  await tenant.hrOrgText.deleteMany({ where: { createdById: who.hr } });
  await tenant.hrDepartment.deleteMany({ where: { createdById: who.hr } });
  await tenant.auditLog.deleteMany({ where: { actorId: { in: Object.values(who) } } });
  await tenant.user.deleteMany({ where: { id: { in: Object.values(who) } } });
  await putBack();
  await tenant.$disconnect();
});

describe("who gets it", () => {
  it("reaches every employee once, and neither an external account nor an AI teammate", async () => {
    const live = await publish();
    await run(() => tellAnnouncement(live.id));
    expect(toldTo("Office closed")).toEqual(["ana", "ben", "cara", "hr"]);
    expect(await titlesOf("auditor")).toEqual([]);
    expect(await refusal(run(() => mine.readHrAnnouncement(who.auditor, live.id)))).toBe("HR_ANNOUNCEMENT_NOT_FOUND");
  });

  it("includes the departments below, and follows somebody who moves", async () => {
    const live = await publish({ title: "Sales news", audience: { kind: "DEPARTMENT", ids: [dep.sales] } });
    expect(toldTo("Sales news")).toEqual(["ana", "ben"]);
    expect(await titlesOf("cara")).toEqual([]);
    await tenant.user.update({ where: { id: who.cara }, data: { department: `Field ${RUN}` } });
    await tenant.user.update({ where: { id: who.ana }, data: { department: `Support ${RUN}` } });
    expect(await titlesOf("cara")).toEqual(["Sales news"]);
    expect(await titlesOf("ana")).toEqual([]);
    expect(await refusal(run(() => mine.readHrAnnouncement(who.ana, live.id)))).toBe("HR_ANNOUNCEMENT_NOT_FOUND");
    await run(() => runHrAnnouncements());
    expect(toldTo("Sales news")).toEqual(["ana", "ben", "cara"]);
    expect((await run(() => views.getHrAnnouncement(as("hr"), live.id))).counts).toMatchObject({ people: 2 });
    await tenant.user.update({ where: { id: who.cara }, data: { department: `Support ${RUN}` } });
    await tenant.user.update({ where: { id: who.ana }, data: { department: `Sales ${RUN}` } });
  });

  it("goes by role, and sends no email when HR leaves it out", async () => {
    await publish({ title: "For managers", audience: { kind: "ROLE", ids: ["MANAGER"] }, sendEmail: false });
    expect(toldTo("For managers")).toEqual(["ben"]);
    expect(sent.list[0].email).toBeUndefined();
  });

  it("refuses a department that does not exist", async () => {
    expect(await refusal(run(() => write.createHrAnnouncement(as("hr"), input({ audience: { kind: "DEPARTMENT", ids: ["nowhere"] } }))))).toBe("HR_AUDIENCE_INVALID");
  });
});

describe("time", () => {
  it("waits for its start, ends at its end, and is gone when it is withdrawn", async () => {
    const at = new Date(Date.now() + DAY).toISOString();
    const later = await publish({ title: "Later", publishAt: at, expiresAt: new Date(Date.now() + 2 * DAY).toISOString() });
    expect(later.state).toBe("SCHEDULED");
    expect(sent.list).toEqual([]);
    expect(await titlesOf("ana")).toEqual([]);
    await run(() => runHrAnnouncements(new Date(Date.now() + 1.5 * DAY)));
    expect(toldTo("Later")).toEqual(["ana", "ben", "cara", "hr"]);
    await run(() => runHrAnnouncements(new Date(Date.now() + 3 * DAY)));
    expect(sent.list).toHaveLength(4);

    const now = await publish({ title: "Wrong one" });
    expect(await titlesOf("ana")).toEqual(["Wrong one"]);
    await run(() => write.withdrawHrAnnouncement(as("hr"), now.id, { version: now.version }));
    expect(await titlesOf("ana")).toEqual([]);
  });

  it("deletes a draft only, and tells the second of two people who change it at once", async () => {
    const draft = await run(() => write.createHrAnnouncement(as("hr"), input()));
    const save = (title: string) => run(() => write.saveHrAnnouncement(as("hr"), draft.id, { version: draft.version, announcement: input({ title }), askAgain: false }));
    const both = await Promise.all([refusal(save("One")), refusal(save("Two"))]);
    expect(both.sort()).toEqual(["HR_ANNOUNCEMENT_CHANGED", "allowed"]);
    const { version } = await run(() => views.getHrAnnouncement(as("hr"), draft.id));
    const live = await run(() => write.publishHrAnnouncement(as("hr"), draft.id, { version }));
    expect(await refusal(run(() => write.removeHrAnnouncement(as("hr"), draft.id, { version: live.version })))).toBe("HR_ANNOUNCEMENT_STATE");
  });
});

describe("while it is going out", () => {
  const bells = async (id: string) => (await tenant.notification.findMany({ where: { link: `/app/announcements?open=${id}` } })).map((n) => (Object.keys(who) as Who[]).find((k) => who[k] === n.userId)).sort();
  /** The real notice writes the bell; here the test does, then something happens. */
  const ring = (id: string, then: () => Promise<unknown>) => async (n: { userId: string; title: string }) => {
    await tenant.notification.create({ data: { userId: n.userId, title: n.title, body: "", category: "hr.announcement", link: `/app/announcements?open=${id}` } });
    await then();
  };
  const readyToTell = async (over: Partial<HrAnnouncementInput>) => {
    const live = await publish(over);
    await tenant.hrAnnouncementReceipt.deleteMany({});
    sent.list.length = 0;
    return live;
  };

  it("stops when it is withdrawn, and leaves nobody's bell with it", async () => {
    const live = await readyToTell({ title: "Taken back" });
    hook.before = ring(live.id, async () => {
      hook.before = null;
      await write.withdrawHrAnnouncement(as("hr"), live.id, { version: live.version });
      await Promise.all(later.list.splice(0));
      // The notice that was on its way when it was withdrawn.
      await tenant.notification.create({ data: { userId: who.ben, title: "News", body: "", category: "hr.announcement", link: `/app/announcements?open=${live.id}` } });
    });
    await run(() => tellAnnouncement(live.id));
    expect(sent.list).toHaveLength(1);
    expect(await bells(live.id)).toEqual([]);
  });

  it("tells nobody new after it was narrowed, and takes it from those it is no longer for", async () => {
    const live = await readyToTell({ title: "Narrowed" });
    hook.before = ring(live.id, async () => undefined);
    await run(() => tellAnnouncement(live.id));
    expect(await bells(live.id)).toEqual(["ana", "ben", "cara", "hr"]);
    hook.before = null;
    await run(() => write.saveHrAnnouncement(as("hr"), live.id, { version: live.version, announcement: input({ title: "Narrowed", audience: { kind: "DEPARTMENT", ids: [dep.support] } }), askAgain: false }));
    expect(await bells(live.id)).toEqual(["cara"]);
    await tenant.notification.deleteMany({ where: { category: "hr.announcement" } });
  });

  it("gives the claim back when a message fails twice, and sends it in the next round", async () => {
    const live = await readyToTell({ title: "Bumpy" });
    hook.before = async (n) => {
      if (n.userId === who.cara) throw new Error("away");
    };
    await run(() => tellAnnouncement(live.id));
    expect(toldTo("Bumpy")).toEqual(["ana", "ben", "hr"]);
    hook.before = null;
    await run(() => runHrAnnouncements());
    expect(toldTo("Bumpy")).toEqual(["ana", "ben", "cara", "hr"]);
  });

  it("does not try again what already stands in the bell", async () => {
    const live = await readyToTell({ title: "Mail away", audience: { kind: "ROLE", ids: ["MANAGER"] } });
    hook.before = ring(live.id, async () => { throw new Error("the mail is away"); });
    await run(() => tellAnnouncement(live.id));
    await run(() => runHrAnnouncements());
    expect(await bells(live.id)).toEqual(["ben"]);
    await tenant.notification.deleteMany({ where: { category: "hr.announcement" } });
  });
});

describe("reading and confirming", () => {
  it("counts who has read and confirmed, reminds the others within the limit, and asks again after a change", async () => {
    await run(() => saveHrModuleSettings(as("hr"), "announcements", { version: 0, remindAfterDays: 2, remindTimes: 1, emailByDefault: true }));
    const live = await publish({ title: "New rules", needsConfirm: true });
    await run(() => mine.readHrAnnouncement(who.ana, live.id));
    expect(await refusal(run(() => mine.confirmHrAnnouncement(who.ana, live.id, { round: 2 })))).toBe("HR_ANNOUNCEMENT_CHANGED");
    const after = await run(() => mine.confirmHrAnnouncement(who.ana, live.id, { round: 1 }));
    expect(after).toMatchObject({ unread: 0, toConfirm: 0 });
    await run(() => mine.readHrAnnouncement(who.ben, live.id));
    expect((await run(() => views.getHrAnnouncement(as("hr"), live.id))).counts).toEqual({ people: 4, read: 2, confirmed: 1 });
    const waiting = await run(() => views.getHrAnnouncementPeople(as("hr"), live.id, { show: "NOT_CONFIRMED" }));
    expect(waiting.items.map((p) => p.id).sort()).toEqual([who.ben, who.cara, who.hr].sort());

    sent.list.length = 0;
    await run(() => runHrAnnouncements(new Date(Date.now() + DAY)));
    expect(sent.list).toEqual([]);
    await run(() => runHrAnnouncements(new Date(Date.now() + 2.5 * DAY)));
    expect(toldTo("New rules")).toEqual(["ben", "cara", "hr"]);
    await run(() => runHrAnnouncements(new Date(Date.now() + 9 * DAY)));
    expect(sent.list).toHaveLength(3);

    sent.list.length = 0;
    const { version } = await run(() => views.getHrAnnouncement(as("hr"), live.id));
    await run(() => write.saveHrAnnouncement(as("hr"), live.id, { version, announcement: input({ title: "New rules", needsConfirm: true, body: "Changed." }), askAgain: true }));
    await run(() => tellAnnouncement(live.id));
    expect(sent.list).toHaveLength(4);
    expect(sent.list.find((n) => n.userId === who.ana)?.title).toBe("Changed: New rules");
    const [again] = (await run(() => mine.getMyHrAnnouncements(who.ana))).items;
    expect(again).toMatchObject({ round: 2, read: false, confirmedAt: null, changedSince: true });
  });

  it("writes no text and no title into the audit", async () => {
    await publish({ title: "Invented secret title" });
    const rows = await tenant.auditLog.findMany({ where: { entity: "HrAnnouncement" } });
    expect(rows.map((r) => r.action)).toEqual(expect.arrayContaining(["hr.announcement_created", "hr.announcement_published"]));
    expect(JSON.stringify(rows)).not.toContain("Invented secret");
  });
});

it("stands in the person's own export, and goes with them", async () => {
  const live = await publish({ title: "Kept until erased" });
  await run(() => mine.readHrAnnouncement(who.ana, live.id));
  expect(await run(() => subject.announcementsForExport(who.ana))).toEqual([expect.objectContaining({ title: "Kept until erased", readAt: expect.any(String), confirmedAt: null })]);
  await run(async () => tenant.$transaction(async (tx) => subject.eraseAnnouncementsTx(tx, await subject.announcementEraseItems(tx, who.ana))));
  expect(await tenant.hrAnnouncementReceipt.count({ where: { userId: who.ana } })).toBe(0);
  expect(await tenant.hrAnnouncementReceipt.count({ where: { userId: who.ben } })).toBe(1);
});

/**
 * The Inbox's two load-bearing behaviours, driven through the REAL router.
 *
 * 1. OWNERSHIP IS THE AUTHORISATION. A notification is addressed to a person, and there is no
 *    permission that grants access to somebody else's queue — so every write must be filtered on
 *    the owner rather than looked up by id and then checked. `updateMany` with `{ id, userId }` is
 *    what makes a guessed id update zero rows instead of another user's inbox, and that is exactly
 *    the kind of thing a later refactor "simplifies" into `update({ where: { id } })`.
 * 2. A SNOOZE MUST COME BACK BY ITSELF. Hidden from the queue until its time passes, then present
 *    again with nobody re-filing it. A snooze that has to be remembered is a delete.
 *
 * The brief's arithmetic is tested separately in inbox-brief.test.ts, against mocked counts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";

const actor = { id: "u-1", name: "Emp", email: "e@x.io", role: "EMPLOYEE", permissions: [] as string[] };

const updateMany = vi.fn().mockResolvedValue({ count: 1 });
const findMany = vi.fn().mockResolvedValue([]);
const count = vi.fn().mockResolvedValue(0);
const stepFindMany = vi.fn().mockResolvedValue([]);

vi.mock("../../src/middleware/auth.js", async () => {
  const actual = await vi.importActual<typeof import("../../src/middleware/auth.js")>("../../src/middleware/auth.js");
  return {
    ...actual,
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      req.user = { ...actor, permissions: [...actor.permissions] } as never;
      next();
    }
  };
});

vi.mock("../../src/services/my-work.service.js", () => ({ computeMyWork: vi.fn().mockResolvedValue({ overdue: [], today: [], blocked: [] }) }));
vi.mock("../../src/services/user-clock.service.js", () => ({ userClock: vi.fn().mockResolvedValue({ today: new Date("2027-01-02T00:00:00Z") }) }));

vi.mock("../../src/config/prisma.js", () => ({
  prisma: {
    notification: { findMany, count, updateMany },
    // Reached only by the brief, which has its own test file.
    timesheet: { count: vi.fn().mockResolvedValue(0) },
    approvalStep: { count: vi.fn().mockResolvedValue(0), findMany: stepFindMany },
    projectRiskSnapshot: { findMany: vi.fn().mockResolvedValue([]) },
    ticket: { findMany: vi.fn().mockResolvedValue([]) }
  }
}));

const { inboxRouter } = await import("../../src/controllers/inbox.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");

function app() {
  const a = express();
  a.use(express.json());
  a.use("/inbox", inboxRouter);
  a.use(errorHandler);
  return a;
}

beforeEach(() => {
  vi.clearAllMocks();
  updateMany.mockResolvedValue({ count: 1 });
  findMany.mockResolvedValue([]);
  count.mockResolvedValue(0);
});

describe("ownership is the authorisation", () => {
  it("scopes every write to the caller, so a guessed id matches nothing", async () => {
    await request(app()).patch("/inbox/someone-elses-id").send({ handled: true });
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ["someone-elses-id"] }, userId: "u-1" } })
    );
  });

  it("scopes a WHOLE ENTRY's write to the caller too", async () => {
    // The queue collapses repeats of one notice into a single entry, so a single "mark done" now
    // carries every row behind it. The ids come from the client, which is only safe because the
    // owner filter is still there — this is the test that says so.
    await request(app())
      .patch("/inbox/mine")
      .send({ handled: true, ids: ["mine", "also-mine", "someone-elses"] });
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ["mine", "also-mine", "someone-elses"] }, userId: "u-1" } })
    );
  });

  it("refuses an unbounded list of ids rather than building an unbounded query", () => {
    // 500 is the cap; the request is rejected at validation rather than reaching Prisma.
    return request(app())
      .patch("/inbox/mine")
      .send({ handled: true, ids: Array.from({ length: 501 }, (_, i) => `n${i}`) })
      .expect(422);
  });

  it("404s rather than silently succeeding when the row is not the caller's", async () => {
    updateMany.mockResolvedValue({ count: 0 });
    const res = await request(app()).patch("/inbox/not-mine").send({ handled: true });
    expect(res.status).toBe(404);
  });

  it("scopes the list to the caller", async () => {
    await request(app()).get("/inbox");
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ userId: "u-1" }) }));
  });

  it("scopes handle-all to the caller and never deletes", async () => {
    await request(app()).post("/inbox/handle-all");
    const call = updateMany.mock.calls[0][0];
    expect(call.where.userId).toBe("u-1");
    expect(call.data.handledAt).toBeInstanceOf(Date);
    // The row is the record that somebody was told. Clearing an inbox must not destroy it.
    expect(call.data).not.toHaveProperty("delete");
  });
});

describe("the queue's filters", () => {
  it("hides a still-snoozed row from the to-do list, and includes one whose time has passed", async () => {
    await request(app()).get("/inbox?filter=unhandled");
    const where = findMany.mock.calls[0][0].where;
    expect(where.handledAt).toBeNull();
    // Either never snoozed, or snoozed to a moment that has already arrived — the second half is
    // what makes a snooze return on its own.
    expect(where.OR).toEqual([{ snoozedUntil: null }, { snoozedUntil: { lte: expect.any(Date) } }]);
  });

  it("shows only future snoozes under 'snoozed'", async () => {
    await request(app()).get("/inbox?filter=snoozed");
    const where = findMany.mock.calls[0][0].where;
    expect(where.snoozedUntil).toEqual({ gt: expect.any(Date) });
    expect(where.handledAt).toBeNull();
  });

  it("falls back to the to-do list for an unknown filter rather than erroring", async () => {
    const res = await request(app()).get("/inbox?filter=nonsense");
    expect(res.status).toBe(200);
    expect(findMany.mock.calls[0][0].where.handledAt).toBeNull();
  });
});

describe("snoozing", () => {
  it("marks a snoozed row read, because the bell must stop insisting about deferred work", async () => {
    const until = new Date(Date.now() + 3600_000).toISOString();
    await request(app()).patch("/inbox/n-1").send({ snoozeUntil: until });
    const data = updateMany.mock.calls[0][0].data;
    expect(data.snoozedUntil).toEqual(new Date(until));
    expect(data.readAt).toBeInstanceOf(Date);
  });

  it("clamps an absurd snooze to a year rather than accepting a disguised delete", async () => {
    const tenYears = new Date(Date.now() + 3650 * 86_400_000).toISOString();
    await request(app()).patch("/inbox/n-1").send({ snoozeUntil: tenYears });
    const stored = updateMany.mock.calls[0][0].data.snoozedUntil as Date;
    expect(stored.getTime()).toBeLessThan(Date.now() + 366 * 86_400_000);
  });

  it("un-snoozes on null without touching handled state", async () => {
    await request(app()).patch("/inbox/n-1").send({ snoozeUntil: null });
    const data = updateMany.mock.calls[0][0].data;
    expect(data.snoozedUntil).toBeNull();
    expect(data).not.toHaveProperty("handledAt");
  });
});

describe("handled and read are different statements", () => {
  it("marking read does not mark handled", async () => {
    await request(app()).patch("/inbox/n-1").send({ read: true });
    const data = updateMany.mock.calls[0][0].data;
    expect(data.readAt).toBeInstanceOf(Date);
    expect(data).not.toHaveProperty("handledAt");
  });

  it("marking an unread row done also marks it read, as Clear all does", async () => {
    // Done on an unread row set handledAt and left readAt null, so the brief went on counting it as
    // an unread notification after the bell (which hides handled rows) had stopped showing it.
    await request(app()).patch("/inbox/n-1").send({ handled: true });
    const data = updateMany.mock.calls[0][0].data;
    expect(data.handledAt).toBeInstanceOf(Date);
    expect(data.readAt).toBeInstanceOf(Date);
  });

  it("reopening clears handledAt without marking it unread", async () => {
    await request(app()).patch("/inbox/n-1").send({ handled: false });
    const data = updateMany.mock.calls[0][0].data;
    expect(data.handledAt).toBeNull();
    expect(data).not.toHaveProperty("readAt");
  });

  it("rejects unknown fields rather than ignoring them", async () => {
    // 422, this app's convention for a well-formed request whose contents fail validation — the
    // `.strict()` on the schema is what turns a typo'd field into a refusal instead of a no-op.
    const res = await request(app()).patch("/inbox/n-1").send({ handled: true, deleteIt: true });
    expect(res.status).toBe(422);
    expect(updateMany).not.toHaveBeenCalled();
  });
});

describe("the bell and the inbox agree about one table", () => {
  it("hides handled and still-snoozed rows from the bell, using the inbox's own predicate", async () => {
    // The bug this pins: before it, snoozing an item in the Inbox left it sitting in the bell, which
    // defeats the snooze — two surfaces disagreeing about one table. Nothing is lost; a hidden row is
    // still under Snoozed or Done in the Inbox.
    const { notificationRouter } = await import("../../src/controllers/notification.controller.js");
    const bell = express();
    bell.use(express.json());
    bell.use("/notifications", notificationRouter);
    bell.use(errorHandler);

    findMany.mockResolvedValue([]);
    await request(bell).get("/notifications");

    const where = findMany.mock.calls.at(-1)![0].where;
    expect(where.userId).toBe("u-1");
    expect(where.handledAt).toBeNull();
    expect(where.OR).toEqual([{ snoozedUntil: null }, { snoozedUntil: { lte: expect.any(Date) } }]);
  });
});

describe("the sign-offs waiting on the caller", () => {
  const step = (id: string, approverId: string, order = 0) => ({ id, order, approverId, guestEmail: null, decision: "PENDING" });
  const row = (id: string, steps: ReturnType<typeof step>[], mine = id) => ({
    id: mine,
    request: {
      ticketId: `t-${id}`,
      isSequential: true,
      createdAt: new Date("2027-01-01T00:00:00Z"),
      requestedBy: { name: "Ravi", avatarUrl: null },
      ticket: { key: `OPS-${id}`, title: "Ship it", project: { name: "Ops" } },
      steps
    }
  });
  // The store honours the owner filter, as the database does.
  const stored = (rows: ReturnType<typeof row>[]) =>
    stepFindMany.mockImplementation((args: { where: { approverId: string } }) => Promise.resolve(rows.filter((r) => r.request.steps.find((s) => s.id === r.id)?.approverId === args.where.approverId)));

  beforeEach(() => {
    actor.permissions = ["tickets:view"];
  });

  it("lists the caller's own, with what the row shows, and never another person's", async () => {
    stored([row("1", [step("1", "u-1")]), row("2", [step("2", "u-2")])]);
    const res = await request(app()).get("/inbox/sign-offs");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ total: 1, items: [{ id: "1", ticketId: "t-1", key: "OPS-1", title: "Ship it", project: "Ops", askedBy: { name: "Ravi", avatarUrl: null }, since: "2027-01-01T00:00:00.000Z" }] });
    expect(stepFindMany.mock.calls[0][0].where).toEqual({ approverId: "u-1", decision: "PENDING", request: { status: "PENDING", ticket: { deletedAt: null } } });
  });

  it("has the total of the brief's count, past the limit of 50 too, and leaves out a step whose turn has not come", async () => {
    const mine = Array.from({ length: 53 }, (_, i) => row(`m${i}`, [step(`m${i}`, "u-1")]));
    stored([...mine, row("later", [step("first", "u-2", 0), step("later", "u-1", 1)])]);
    const list = await request(app()).get("/inbox/sign-offs");
    const brief = await request(app()).get("/inbox/brief");
    expect(list.body.items).toHaveLength(50);
    expect(list.body.total).toBe(53);
    expect(brief.body.sections.find((s: { key: string }) => s.key === "deliverableApprovals").count).toBe(53);
  });

  it("is refused without tickets:view", async () => {
    actor.permissions = [];
    expect((await request(app()).get("/inbox/sign-offs")).status).toBe(403);
    expect(stepFindMany).not.toHaveBeenCalled();
  });
});

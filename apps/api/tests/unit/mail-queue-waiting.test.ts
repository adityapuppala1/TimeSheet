/**
 * A mail can wait longer in the pool than the queue waits for a process that died: the mail server takes only so many a minute. The queue must leave it alone then, in whatever
 * process it waits, and must still take the mail of a process that is gone.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { runInTenant } from "../helpers/tenant-context.js";

const smtp = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ verify: () => Promise.resolve(true), sendMail: smtp.send, close: () => undefined }) } }));

const { sendMail } = await import("../../src/services/mail.service.js");
const { drainMailQueue } = await import("../../src/workers/mail-queue.worker.js");

const MINUTE = 60_000;
type Row = Record<string, unknown> & { id: string };
type Where = Record<string, unknown>;
/** The few kinds of question that are asked of this table. */
function fits(row: Row, where: Where): boolean {
  return Object.entries(where).every(([key, wanted]) => {
    if (key === "OR") return (wanted as Where[]).some((one) => fits(row, one));
    const is = row[key] ?? null;
    if (wanted instanceof Date) return is instanceof Date && is.getTime() === wanted.getTime();
    if (wanted === null || typeof wanted !== "object") return is === wanted;
    const { lt, lte } = wanted as { lt?: Date; lte?: Date };
    return is instanceof Date && (lt ? is < lt : is <= lte!);
  });
}
let rows: Row[] = [];
let run = 0;
const client = {
  globalMailSettings: { findUnique: async () => ({ id: "global", host: "smtp.acme.test", port: 587, secure: false, user: "u", password: null, fromAddress: "support@acme.test" }) },
  globalNotificationSettings: { findUnique: async () => null },
  user: { findMany: async () => [] },
  emailLog: {
    create: async ({ data }: { data: object }) => {
      const row = { id: `log-${rows.length + 1}`, attempts: 0, nextAttemptAt: null, createdAt: new Date(), ...data };
      rows.push(row);
      return { ...row };
    },
    findMany: async ({ where }: { where: Where }) => rows.filter((r) => fits(r, where)).map((r) => ({ ...r })),
    update: async ({ where, data }: { where: Where; data: object }) => Object.assign(rows.find((r) => fits(r, where))!, data),
    updateMany: async ({ where, data }: { where: Where; data: object }) => {
      const found = rows.filter((r) => fits(r, where));
      for (const row of found) Object.assign(row, data);
      return { count: found.length };
    },
    deleteMany: async ({ where }: { where: Where }) => {
      rows = rows.filter((r) => !fits(r, where));
    }
  }
} as unknown as PrismaClient;
const inOrg = <T,>(work: () => Promise<T>) => runInTenant(client, work, `org-waiting-${run}`);
const send = (over: object = {}) => inOrg(() => sendMail({ to: "priya@mail.test", subject: "S", html: "<p>Hi</p>", template: "welcome", skipBcc: true, ...over }));
const sentOnce = { messageId: "<m@acme.test>", response: "250 OK" };
/** The mail server takes nothing until `go`. */
function waiting() {
  let go = (): void => undefined;
  smtp.send.mockImplementationOnce(() => new Promise((r) => (go = () => r(sentOnce))));
  return () => go();
}

beforeEach(() => {
  rows = [];
  run += 1;
  smtp.send.mockReset().mockResolvedValue(sentOnce);
  vi.useFakeTimers({ now: new Date("2027-01-01T10:00:00Z") });
  for (const level of ["info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("a mail that waits twenty minutes for its turn is sent once", async () => {
  const go = waiting();
  const sending = send();
  for (let minute = 0; minute < 20; minute += 1) {
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(await inOrg(() => drainMailQueue())).toMatchObject({ attempted: 0 });
  }
  expect(smtp.send).toHaveBeenCalledTimes(1);
  go();
  expect((await sending).status).toBe("SENT");
  expect(rows).toMatchObject([{ status: "SENT", attempts: 1, nextAttemptAt: null }]);
  // Nothing goes on telling that it waits.
  expect(vi.getTimerCount()).toBe(0);
});

it("one with a link in it, whose text is never stored, is not given up while it waits", async () => {
  const go = waiting();
  const sending = send({ sensitive: true });
  await vi.advanceTimersByTimeAsync(10 * MINUTE);
  await inOrg(() => drainMailQueue());
  expect(rows[0].status).toBe("QUEUED");
  go();
  expect((await sending).status).toBe("SENT");
});

it("a retry that waits is not taken a second time either, and a deferral keeps its own time", async () => {
  smtp.send.mockRejectedValueOnce(Object.assign(new Error("451 slow down"), { responseCode: 451 }));
  const { nextAttemptAt } = await send();
  expect(rows[0].nextAttemptAt).toEqual(nextAttemptAt);
  await vi.advanceTimersByTimeAsync(5 * MINUTE);
  const go = waiting();
  const first = inOrg(() => drainMailQueue());
  for (let minute = 0; minute < 12; minute += 1) {
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(await inOrg(() => drainMailQueue())).toMatchObject({ attempted: 0 });
  }
  go();
  expect(await first).toMatchObject({ attempted: 1, sent: 1 });
  expect(smtp.send).toHaveBeenCalledTimes(2);
});

it("two processes that look at the same moment: one takes it", async () => {
  rows.push({ id: "log-1", to: "priya@mail.test", subject: "S", template: "welcome", status: "QUEUED", attempts: 1, metadata: {}, payload: { html: "x" }, nextAttemptAt: new Date(Date.now() - 1), createdAt: new Date() });
  const [a, b] = await inOrg(() => Promise.all([drainMailQueue(), drainMailQueue()]));
  expect(a.sent + b.sent).toBe(1);
  expect(smtp.send).toHaveBeenCalledTimes(1);
});

it("the mail of a process that died is taken: after some minutes, and also one written before rows said who has them", async () => {
  const lost = { to: "priya@mail.test", subject: "S", template: "welcome", status: "QUEUED", attempts: 0, metadata: {}, payload: { html: "x" }, createdAt: new Date() };
  rows.push({ ...lost, id: "new", nextAttemptAt: new Date(Date.now() + 5 * MINUTE) }, { ...lost, id: "old", nextAttemptAt: null });
  await vi.advanceTimersByTimeAsync(4 * MINUTE);
  expect(await inOrg(() => drainMailQueue())).toMatchObject({ attempted: 0 });
  await vi.advanceTimersByTimeAsync(2 * MINUTE);
  expect(await inOrg(() => drainMailQueue())).toMatchObject({ attempted: 2, sent: 2 });
});

it("a mail that went out is not sent again because the database was away for a moment", async () => {
  const log = (client as unknown as { emailLog: { update: (a: unknown) => Promise<unknown> } }).emailLog;
  vi.spyOn(log, "update").mockRejectedValueOnce(new Error("gone")).mockRejectedValueOnce(new Error("gone"));
  const sending = send();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(await sending).toMatchObject({ ok: true, status: "SENT" });
  await vi.advanceTimersByTimeAsync(10 * MINUTE);
  expect(await inOrg(() => drainMailQueue())).toMatchObject({ attempted: 0 });
  expect(rows[0].status).toBe("SENT");
  expect(smtp.send).toHaveBeenCalledTimes(1);
});

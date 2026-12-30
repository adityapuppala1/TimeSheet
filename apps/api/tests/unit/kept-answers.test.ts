/** Answers kept for a moment outside of a request: an old one must never come back after a change, and none stays for longer than it counts. */
import { BUDDY_DEFAULT_SETTINGS } from "@timesheet/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  org: vi.fn(),
  policy: vi.fn(),
  queries: [] as { sql: string; values: unknown[] }[],
  rows: [] as unknown[],
  stored: vi.fn()
}));
vi.mock("../../src/config/control-prisma.js", () => ({ controlPrisma: { organization: { findUnique: db.org }, orgAuthMethod: { findUnique: db.policy } } }));
vi.mock("../../src/config/prisma.js", () => ({
  prisma: {
    buddyWorkspaceKey: { findFirst: async () => null },
    $queryRaw: async (strings: TemplateStringsArray, ...parts: unknown[]) => {
      const { Prisma } = await import("@prisma/client");
      const query = Prisma.sql(strings, ...parts);
      db.queries.push({ sql: query.sql, values: query.values });
      return db.rows;
    }
  }
}));
vi.mock("../../src/services/buddy/settings.js", async (original) => ({ ...(await original<object>()), readBuddyStored: db.stored, getBuddyPlan: async () => ({ chat: true, groups: true }) }));

const { getOrgStatus, forgetOrgStatus, __resetOrgStatusCacheForTests } = await import("../../src/services/org-status.service.js");
const { workspaceRequiresMfaCached, forgetMfaPolicy } = await import("../../src/services/mfa.service.js");
const { usualWorkspaceKey, workspaceKeyChecksKept, forgetWorkspaceKeyCheck } = await import("../../src/services/buddy/workspace-key.js");
const { countUnread, UNREAD_CHATS_MOST } = await import("../../src/services/buddy/unread.js");
const { getBuddyStatus } = await import("../../src/services/buddy/gate.js");
const { tenantContext } = await import("../../src/config/tenant-context.js");
type Caller = Parameters<typeof countUnread>[0];

function later<T>() {
  let answer!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (answer = resolve));
  return { promise, answer };
}

beforeEach(() => {
  __resetOrgStatusCacheForTests();
  db.queries.length = 0;
  db.rows = [];
  db.org.mockReset();
  db.policy.mockReset();
  db.stored.mockReset();
});

describe("whether a workspace has paid", () => {
  it("is read once in ten seconds", async () => {
    db.org.mockResolvedValue({ status: "GRACE" });
    expect([await getOrgStatus("o"), await getOrgStatus("o")]).toEqual(["GRACE", "GRACE"]);
    expect(db.org).toHaveBeenCalledTimes(1);
  });
  it("a payment is not undone by a read that began before it", async () => {
    const slow = later<{ status: string }>();
    db.org.mockReturnValueOnce(slow.promise).mockResolvedValue({ status: "ACTIVE" });
    const before = getOrgStatus("o");
    forgetOrgStatus("o");
    slow.answer({ status: "GRACE" });
    await before;
    expect(await getOrgStatus("o")).toBe("ACTIVE");
  });
  it("can't be read: this request goes on, and the next one asks again", async () => {
    db.org.mockRejectedValueOnce(new Error("away")).mockResolvedValue({ status: "GRACE" });
    expect(await getOrgStatus("o")).toBe("ACTIVE");
    expect(await getOrgStatus("o")).toBe("GRACE");
  });
});

it("two-factor is required: a read that began before the change can't put the old answer back", async () => {
  const slow = later<{ requireMfa: boolean }>();
  db.policy.mockReturnValueOnce(slow.promise).mockResolvedValue({ requireMfa: true });
  const before = workspaceRequiresMfaCached("o");
  forgetMfaPolicy("o");
  slow.answer({ requireMfa: false });
  await before;
  expect(await workspaceRequiresMfaCached("o")).toBe(true);
  expect(await workspaceRequiresMfaCached("o")).toBe(true);
  expect(db.policy).toHaveBeenCalledTimes(2);
});

it("whether a workspace's key opens: after its minute nothing of it is left in memory", async () => {
  const [now, before] = [Date.now(), workspaceKeyChecksKept()];
  for (let i = 0; i < 20; i++) await usualWorkspaceKey(`key-${i}`, now + i);
  expect(workspaceKeyChecksKept()).toBe(before + 20);
  await usualWorkspaceKey("one more", now + 60_010);
  // key-11 to key-19 still count then.
  expect(workspaceKeyChecksKept()).toBe(before + 10);
  for (let i = 0; i < 20; i++) forgetWorkspaceKeyCheck(`key-${i}`);
});

it("Buddy Chat is switched off: whoever asks after that is refused, also while an older read is on its way", async () => {
  const slow = later<object>();
  db.stored.mockReturnValueOnce(slow.promise).mockResolvedValue({ settings: { ...BUDDY_DEFAULT_SETTINGS, enabled: false }, version: 0 });
  const asked = () => tenantContext.run({ orgId: "o-gate", orgSlug: "o", client: {} as never }, () => getBuddyStatus({ id: "u", role: "EMPLOYEE", accountType: "EMPLOYEE" }));
  const first = asked();
  await new Promise((resolve) => setImmediate(resolve));
  const second = asked();
  await new Promise((resolve) => setImmediate(resolve));
  slow.answer({ settings: { ...BUDDY_DEFAULT_SETTINGS, enabled: true }, version: 1 });
  expect((await second).reason).toBe("OFF");
  expect((await first).reason).not.toBe("OFF");
});

describe("what is unread, counted for many people at once", () => {
  const caller = (id: string) => ({ id, orgId: "o-unread", readOnly: false }) as Caller;
  const chats = (n: number, from = 1) => Array.from({ length: n }, (_, i) => ({ chatId: from + i, after: 0 }));
  const parts = (sql: string) => sql.split("UNION ALL").length / 2;
  it("is at most so many chats in one query, whoever asks", async () => {
    await Promise.all(Array.from({ length: 10 }, (_, i) => countUnread(caller(`u${i}`), chats(90))));
    expect(db.queries.map(({ sql }) => parts(sql))).toEqual([200, 200, 200, 200, 200]);
    expect(UNREAD_CHATS_MOST).toBe(200);
  });
  it("has few different texts, however many chats", async () => {
    for (let n = 1; n <= 200; n++) await countUnread(caller("ana"), chats(n));
    expect(new Set(db.queries.map(({ sql }) => sql)).size).toBe(8);
    db.queries.length = 0;
    await Promise.all([countUnread(caller("ana"), chats(2)), countUnread(caller("ben"), chats(1))]);
    await countUnread(caller("ana"), chats(4));
    expect(new Set(db.queries.map(({ sql }) => sql)).size).toBe(1);
  });
  it("gives each their own, and nobody what only fills the query up", async () => {
    db.rows = [
      { place: 0, mentions: 0, chatId: 7, n: 3n },
      { place: 0, mentions: 1, chatId: 7, n: 1n },
      { place: 1, mentions: 0, chatId: 7, n: 5n },
      { place: -1, mentions: 0, chatId: 0, n: 9n }
    ];
    const [ana, ben] = await Promise.all([countUnread(caller("ana"), chats(1, 7)), countUnread(caller("ben"), chats(2, 7))]);
    expect([...ana]).toEqual([[7, { unread: 3, mentions: 1 }]]);
    expect([...ben]).toEqual([[7, { unread: 5, mentions: 0 }], [8, { unread: 0, mentions: 0 }]]);
    expect(db.queries).toHaveLength(1);
    expect(parts(db.queries[0].sql)).toBe(5);
  });
});

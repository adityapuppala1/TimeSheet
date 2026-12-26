/**
 * V28 Celebrations page (services/celebrations-page.service.ts, celebration-messages.ts, the range
 * in celebrations.service.ts): the 30-day window and its edges, the stored note (written once, a
 * lease against duplicates, templates when AI is off or fails, never an age), and the wishes wall's
 * server-side rules — scope, opt-out, self, the week window, one per author, delete/moderation,
 * and one in-app notification per occasion.
 *
 * The user table is an in-memory list with a small evaluator for the Prisma `where` shapes the
 * service builds, so the scope tests run the REAL visibility filter rather than asserting its JSON.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

/** Enough of Prisma's where semantics for visibleWhere / COUNTED_PEOPLE / the occasion lookup. */
function matches(row: Row, where: unknown): boolean {
  if (!where || typeof where !== "object") return true;
  return Object.entries(where as Record<string, unknown>).every(([key, cond]) => {
    if (key === "AND") return (cond as unknown[]).every((w) => matches(row, w));
    if (key === "OR") return (cond as unknown[]).some((w) => matches(row, w));
    const value = row[key] ?? null;
    if (cond !== null && typeof cond === "object" && !(cond instanceof Date)) {
      const c = cond as { not?: unknown; in?: unknown[] };
      if ("not" in c) return c.not === null ? value !== null : value !== c.not;
      if ("in" in c) return c.in!.includes(value);
      return true;
    }
    return value === cond;
  });
}

const d = (k: string) => new Date(`${k}T00:00:00Z`);
const base = { status: "ACTIVE", deletedAt: null, isAgent: false, accountType: "EMPLOYEE", celebrationsOptOut: false, avatarUrl: null, dateOfBirth: null, joinDate: null, managerId: null };
let users: Row[] = [];
let wishes: Array<{ id: string; celebrantId: string; kind: string; date: Date; authorId: string; body: string; createdAt: Date }> = [];
let messages: Array<{ id: string; userId: string; kind: string; date: Date; short: string | null; special: string | null; source: string | null; model: string | null; lockedUntil: Date | null }> = [];
let notifications: Array<{ id: string; userId: string; category: string; link: string; title: string; body: string; readAt?: Date | null; handledAt?: Date | null }> = [];
type NoteWhere = { userId?: string; category?: string; link?: string; id?: { in: string[] } };
const noteMatches = (n: (typeof notifications)[number], w: NoteWhere) =>
  w.id ? w.id.in.includes(n.id) : n.userId === w.userId && n.category === w.category && n.link === w.link;
let seq = 0;
const uniqueErr = () => Object.assign(new Error("Unique constraint failed"), { code: "P2002" });

const prismaMock = {
  user: {
    findMany: vi.fn(async (a: { where: unknown }) => users.filter((u) => matches(u, a.where))),
    findFirst: vi.fn(async (a: { where: unknown }) => users.find((u) => matches(u, a.where)) ?? null),
    findUnique: vi.fn(async () => null)
  },
  celebrationMessage: {
    findMany: vi.fn(async () => messages.map((m) => ({ ...m }))),
    findUnique: vi.fn(async (a: { where: { id: string } }) => messages.find((m) => m.id === a.where.id) ?? null),
    create: vi.fn(async (a: { data: { userId: string; kind: string; date: Date; lockedUntil: Date } }) => {
      if (messages.some((m) => m.userId === a.data.userId && m.kind === a.data.kind && m.date.getTime() === a.data.date.getTime())) throw uniqueErr();
      const row = { id: `m${++seq}`, short: null, special: null, source: null, model: null, ...a.data };
      messages.push(row);
      return { id: row.id };
    }),
    update: vi.fn(async (a: { where: { id: string }; data: Row }) => Object.assign(messages.find((m) => m.id === a.where.id)!, a.data)),
    // Two shapes: the lease takeover (short null AND lease expired) and writeNote (short null only).
    // Honours exactly the filters it is given, so dropping `short: null` from the service shows up.
    updateMany: vi.fn(async (a: { where: { id: string; short?: null; OR?: Array<{ lockedUntil?: { lt: Date } }> }; data: Row }) => {
      const now = a.where.OR?.[1].lockedUntil!.lt;
      const shortOk = (m: { short: string | null }) => !("short" in a.where) || m.short === null;
      const row = messages.find((m) => m.id === a.where.id && shortOk(m) && (!now || !m.lockedUntil || m.lockedUntil < now));
      if (!row) return { count: 0 };
      Object.assign(row, a.data);
      return { count: 1 };
    })
  },
  celebrationWish: {
    groupBy: vi.fn(async () => {
      const g = new Map<string, { celebrantId: string; kind: string; date: Date; _count: { _all: number } }>();
      for (const w of wishes) {
        const k = `${w.celebrantId}|${w.kind}|${w.date.toISOString()}`;
        const cur = g.get(k) ?? { celebrantId: w.celebrantId, kind: w.kind, date: w.date, _count: { _all: 0 } };
        cur._count._all += 1;
        g.set(k, cur);
      }
      return [...g.values()];
    }),
    findMany: vi.fn(async (a: { where: { authorId?: string; celebrantId?: string; kind?: string; date?: Date } }) =>
      wishes
        .filter((w) => (a.where.authorId ? w.authorId === a.where.authorId : w.celebrantId === a.where.celebrantId && w.kind === a.where.kind && w.date.getTime() === a.where.date!.getTime()))
        .map((w) => ({ ...w, author: { id: w.authorId, name: String(users.find((u) => u.id === w.authorId)?.name), avatarUrl: null } }))
    ),
    findUnique: vi.fn(async (a: { where: { id: string } }) => wishes.find((w) => w.id === a.where.id) ?? null),
    create: vi.fn(async (a: { data: { celebrantId: string; kind: string; date: Date; authorId: string; body: string } }) => {
      if (wishes.some((w) => w.celebrantId === a.data.celebrantId && w.kind === a.data.kind && w.date.getTime() === a.data.date.getTime() && w.authorId === a.data.authorId)) throw uniqueErr();
      const row = { id: `w${++seq}`, createdAt: new Date(), ...a.data };
      wishes.push(row);
      return { id: row.id };
    }),
    delete: vi.fn(async (a: { where: { id: string } }) => {
      wishes = wishes.filter((w) => w.id !== a.where.id);
    }),
    count: vi.fn(async (a: { where: { celebrantId: string; kind: string; date: Date } }) => wishes.filter((w) => w.celebrantId === a.where.celebrantId && w.kind === a.where.kind && w.date.getTime() === a.where.date.getTime()).length)
  },
  notification: {
    // Rows are kept in creation order, so "oldest first" is array order.
    findFirst: vi.fn(async (a: { where: NoteWhere }) => notifications.find((n) => noteMatches(n, a.where)) ?? null),
    findMany: vi.fn(async (a: { where: NoteWhere }) => notifications.filter((n) => noteMatches(n, a.where))),
    update: vi.fn(async (a: { where: { id: string }; data: Row }) => Object.assign(notifications.find((n) => n.id === a.where.id)!, a.data)),
    deleteMany: vi.fn(async (a: { where: NoteWhere }) => {
      notifications = notifications.filter((n) => !noteMatches(n, a.where));
    })
  }
};

const auditFn = vi.fn(async (..._a: unknown[]) => undefined);
const dispatch = vi.fn(async (a: { userId: string; category: string; title: string; body: string; link: string; email?: unknown }) => {
  notifications.push({ id: `n${++seq}`, userId: a.userId, category: a.category, link: a.link, title: a.title, body: a.body });
});
const generate = vi.fn(async (_a: Record<string, unknown>) => ({ text: "SHORT: Happy birthday, Asha!\nMESSAGE: Wishing you a lovely day, Asha. Thank you for everything.", model: "test-model" }));
let aiEnabled = false;
let messagesEnabled = true;
let on = true;

vi.mock("../../src/config/prisma.js", () => ({ prisma: prismaMock }));
vi.mock("../../src/services/audit.service.js", () => ({ audit: (...a: unknown[]) => auditFn(...a) }));
vi.mock("../../src/services/leave-capacity.service.js", () => ({ attendanceOrLeaveOn: async () => on }));
vi.mock("../../src/services/attendance-settings.service.js", () => ({ getAttendanceSettings: async () => ({ celebrationsEnabled: on }) }));
vi.mock("../../src/services/notify.service.js", () => ({ dispatchNotification: (a: never) => dispatch(a) }));
vi.mock("../../src/services/ai.service.js", () => ({
  generateCelebrationMessage: (a: Record<string, unknown>) => generate(a),
  getGlobalAISettings: async () => ({ aiEnabled, celebrationMessagesEnabled: messagesEnabled })
}));

const svc = await import("../../src/services/celebrations.service.js");
const page = await import("../../src/services/celebrations-page.service.js");
const words = await import("../../src/services/celebration-messages.js");

// Wednesday 9 December 2026, midday UTC: the same calendar day in any server time zone in use.
const NOW = new Date("2026-12-09T12:00:00Z");
const admin = { id: "adm", role: "ADMIN" };
const mgr = { id: "mgr", role: "MANAGER" };
const emp = { id: "emp", role: "EMPLOYEE" };

beforeEach(() => {
  on = true;
  aiEnabled = false;
  messagesEnabled = true;
  seq = 0;
  wishes = [];
  messages = [];
  notifications = [];
  users = [
    { ...base, id: "adm", name: "Ada Admin" },
    { ...base, id: "mgr", name: "Mo Manager" },
    { ...base, id: "emp", name: "Asha Rao", managerId: "mgr", dateOfBirth: d("1990-12-09") }, // birthday today
    { ...base, id: "ben", name: "Ben Lee", managerId: "mgr", joinDate: d("2021-12-11") }, // 5 years on Friday
    { ...base, id: "cal", name: "Cal Out", managerId: "mgr", dateOfBirth: d("1988-12-10"), celebrationsOptOut: true },
    { ...base, id: "dee", name: "Dee Gone", status: "INACTIVE", dateOfBirth: d("1995-12-10") }, // deactivated
    { ...base, id: "del", name: "Del Deleted", deletedAt: new Date("2026-01-01T00:00:00Z"), dateOfBirth: d("1995-12-10") },
    { ...base, id: "bot", name: "Bot Agent", isAgent: true, dateOfBirth: d("1995-12-10") }, // an AI teammate
    { ...base, id: "eve", name: "Eve Later", managerId: "other", dateOfBirth: d("1992-01-05") } // another team, next year
  ];
  vi.clearAllMocks();
});

describe("the upcoming range", () => {
  it("is this week (from Monday) through today + 30 days", () => {
    expect(svc.rangeFor("2026-12-09", "upcoming")).toEqual({ from: "2026-12-07", to: "2027-01-08", weekFrom: "2026-12-07", weekTo: "2026-12-13" });
    expect(svc.rangeFor("2026-12-09", "week")).toMatchObject({ from: "2026-12-07", to: "2026-12-13" });
  });

  it("wraps the year: a January birthday and anniversary are found in December, years counted in the new year", () => {
    const { from, to } = svc.rangeFor("2026-12-20", "upcoming");
    const items = svc.celebrationsInRange([{ id: "x", name: "X", dateOfBirth: d("1996-01-03"), joinDate: d("2020-01-15") }], from, to);
    expect(items).toEqual([
      expect.objectContaining({ kind: "BIRTHDAY", date: "2027-01-03", monthDay: "01-03" }),
      expect.objectContaining({ kind: "ANNIVERSARY", date: "2027-01-15", years: 7 })
    ]);
  });

  it("puts a 29 February birthday on 28 February in a common year, and on the 29th in a leap year", () => {
    const leapling = [{ id: "y", name: "Y", dateOfBirth: d("2000-02-29") }];
    const common = svc.rangeFor("2027-02-10", "upcoming");
    expect(svc.celebrationsInRange(leapling, common.from, common.to).map((i) => i.date)).toEqual(["2027-02-28"]);
    const leap = svc.rangeFor("2028-02-10", "upcoming");
    expect(svc.celebrationsInRange(leapling, leap.from, leap.to).map((i) => i.date)).toEqual(["2028-02-29"]);
  });

  it("sorts each occasion into today, this week or coming up", () => {
    expect(svc.sectionFor("2026-12-09", "2026-12-09", "2026-12-13")).toBe("TODAY");
    expect(svc.sectionFor("2026-12-07", "2026-12-09", "2026-12-13")).toBe("THIS_WEEK");
    expect(svc.sectionFor("2026-12-14", "2026-12-09", "2026-12-13")).toBe("COMING_UP");
  });
});

describe("getCelebrationsPage", () => {
  it("is off without a query when the setting is off", async () => {
    on = false;
    expect(await page.getCelebrationsPage(admin, NOW)).toEqual({ enabled: false, items: [] });
    expect(prismaMock.user.findMany).not.toHaveBeenCalled();
  });

  it("everyone sees all counted, non-opted-out people across 30 days, whatever their role or team, with no year anywhere", async () => {
    for (const actor of [emp, mgr, admin, { id: "ben", role: "TEAM_LEAD" }]) {
      const res = await page.getCelebrationsPage(actor, NOW);
      expect(res.enabled).toBe(true);
      expect(res.items.map((i) => `${i.userId}:${i.section}`), actor.id).toEqual(["emp:TODAY", "ben:THIS_WEEK", "eve:COMING_UP"]);
      expect(res.items.find((i) => i.userId === "ben")).toMatchObject({ kind: "ANNIVERSARY", years: 5 });
      const json = JSON.stringify(res);
      expect(json).not.toMatch(/1990|1992|dateOfBirth/);
      // Opted out, deactivated, deleted and agent accounts are never shown.
      for (const hidden of ["Cal Out", "Dee Gone", "Del Deleted", "Bot Agent"]) expect(json).not.toContain(hidden);
    }
  });

  it("an employee can wish a colleague but not themselves", async () => {
    const res = await page.getCelebrationsPage(emp, NOW);
    expect(res.items.find((i) => i.userId === "emp")).toMatchObject({ isMe: true, canWish: false });
    expect(res.items.find((i) => i.userId === "ben")).toMatchObject({ isMe: false, canWish: true });
  });

  it("with AI off, stores a template once and shows it in the same response; a second load reuses it", async () => {
    const first = await page.getCelebrationsPage(mgr, NOW);
    const today = first.items.find((i) => i.section === "TODAY")!;
    expect(today.message).toMatchObject({ source: "TEMPLATE" });
    expect(today.message!.short).toContain("Asha");
    expect(today.messagePending).toBe(false);
    expect(generate).not.toHaveBeenCalled();
    // Only today and this week get a note; later weeks do not.
    expect(first.items.find((i) => i.section === "COMING_UP")!.message).toBeNull();
    expect(messages).toHaveLength(2);
    const again = await page.getCelebrationsPage(mgr, NOW);
    expect(again.items.find((i) => i.userId === "emp")!.message!.short).toBe(today.message!.short);
    expect(prismaMock.celebrationMessage.create).toHaveBeenCalledTimes(2);
  });

  it("with AI on, writes after the response, from a first name, occasion and tone only", async () => {
    aiEnabled = true;
    const res = await page.getCelebrationsPage(mgr, NOW);
    expect(res.items.find((i) => i.userId === "emp")).toMatchObject({ message: null, messagePending: true });
    await page.settleCelebrationWrites();
    expect(generate).toHaveBeenCalledTimes(2);
    const args = generate.mock.calls.map((c) => c[0]);
    expect(args[0]).toMatchObject({ firstName: "Asha", occasion: "birthday", kind: "BIRTHDAY" });
    expect(args[1]).toMatchObject({ firstName: "Ben", occasion: "work anniversary: 5 years with the company", years: 5 });
    expect(JSON.stringify(args)).not.toMatch(/1990|12-09|dateOfBirth|Rao/);
    expect(messages.find((m) => m.userId === "emp")).toMatchObject({ source: "AI", model: "test-model", lockedUntil: null });
  });

  it("with AI on but AI messages switched off, uses the templates and calls no model", async () => {
    aiEnabled = true;
    messagesEnabled = false;
    const res = await page.getCelebrationsPage(mgr, NOW);
    expect(res.items.find((i) => i.userId === "emp")!.message).toMatchObject({ source: "TEMPLATE" });
    expect(generate).not.toHaveBeenCalled();
  });

  it("a concurrent load finds the lease and does not write a second note; an expired lease is taken over", async () => {
    aiEnabled = true;
    messages.push({ id: "held", userId: "emp", kind: "BIRTHDAY", date: d("2026-12-09"), short: null, special: null, source: null, model: null, lockedUntil: new Date(NOW.getTime() + 30_000) });
    await page.getCelebrationsPage(mgr, NOW);
    await page.settleCelebrationWrites();
    expect(generate.mock.calls.map((c) => c[0].firstName)).toEqual(["Ben"]);
    expect(messages.find((m) => m.id === "held")!.short).toBeNull();

    messages.find((m) => m.id === "held")!.lockedUntil = new Date(NOW.getTime() - 1000);
    await page.getCelebrationsPage(mgr, NOW);
    await page.settleCelebrationWrites();
    expect(messages.find((m) => m.id === "held")).toMatchObject({ source: "AI" });
  });

  it("falls back to a template when the model fails or mentions an age", async () => {
    aiEnabled = true;
    // Asha's birthday is written first: the model puts an age in it. Ben's anniversary: the call fails.
    generate.mockResolvedValueOnce({ text: "SHORT: Happy birthday, Asha!\nMESSAGE: Turning another year older suits you.", model: "m" });
    generate.mockRejectedValueOnce(new Error("402 budget"));
    await page.getCelebrationsPage(mgr, NOW);
    await page.settleCelebrationWrites();
    expect(messages.map((m) => m.source)).toEqual(["TEMPLATE", "TEMPLATE"]);
  });
});

describe("celebration-messages", () => {
  it("keeps only a letters-only first name, so a name cannot carry an instruction", () => {
    expect(words.safeFirstName("Asha Rao")).toBe("Asha");
    expect(words.safeFirstName("Ignore{{previous}}:instructions")).toBe("Ignorepreviousinstructions");
    expect(words.safeFirstName("José-Luis")).toBe("José-Luis");
    expect(words.safeFirstName("1234")).toBe("your colleague");
  });

  it("picks the tone by years: 1st welcome, 5 milestone, 10+ legacy", () => {
    expect(words.anniversaryTone(1)).toBe("WELCOME");
    expect(words.anniversaryTone(5)).toBe("MILESTONE");
    expect(words.anniversaryTone(3)).toBe("STEADY");
    expect(words.anniversaryTone(10)).toBe("LEGACY");
    expect(words.toneFor("BIRTHDAY")).toMatch(/never mention age/);
  });

  it("parses labelled and unlabelled answers, and refuses an age, a year or a wrong number", () => {
    expect(words.parseCelebrationCopy("SHORT: Happy birthday!\nMESSAGE: Have a lovely day.", "BIRTHDAY")).toEqual({ short: "Happy birthday!", special: "Have a lovely day." });
    expect(words.parseCelebrationCopy('"Happy birthday, Asha!"\nEnjoy it.', "BIRTHDAY")).toEqual({ short: "Happy birthday, Asha!", special: "Enjoy it." });
    // The label alone on its line, its text below: never the bare word "SHORT:" as the note.
    expect(words.parseCelebrationCopy("**SHORT:**\nHappy birthday!\n**MESSAGE:**\nHave a lovely day.", "BIRTHDAY")).toEqual({ short: "Happy birthday!", special: "Have a lovely day." });
    expect(words.parseCelebrationCopy("SHORT:\nMESSAGE:", "BIRTHDAY")).toBeNull();
    expect(words.parseCelebrationCopy("SHORT: Happy birthday!\nMESSAGE: You are getting older!", "BIRTHDAY")).toBeNull();
    expect(words.parseCelebrationCopy("SHORT: Happy 30th!\nMESSAGE: Great.", "BIRTHDAY")).toBeNull();
    expect(words.parseCelebrationCopy("SHORT: 5 years!\nMESSAGE: Since 2021, wow.", "ANNIVERSARY", 5)).toBeNull();
    expect(words.parseCelebrationCopy("SHORT: 6 years!\nMESSAGE: Thank you.", "ANNIVERSARY", 5)).toBeNull();
    expect(words.parseCelebrationCopy("SHORT: 5 years!\nMESSAGE: Thank you.", "ANNIVERSARY", 5)).not.toBeNull();
  });

  it("every hand-written template passes the same rules as the model", () => {
    for (const t of words.allTemplateCopies("Asha")) expect(words.acceptable(t.copy, t.kind, t.years), JSON.stringify(t)).toBe(true);
    expect(words.templateCopy("ANNIVERSARY", "Ben", 12, () => 0).short).toContain("12 years");
  });
});

describe("the wishes wall", () => {
  const occasion = { userId: "emp", kind: "BIRTHDAY" as const, date: "2026-12-09" };

  it("a manager posts one wish; the person gets ONE in-app notification whose count updates", async () => {
    await page.postWish(mgr, { ...occasion, body: "  Happy birthday, Asha!  " }, NOW);
    expect(wishes[0]).toMatchObject({ celebrantId: "emp", authorId: "mgr", body: "Happy birthday, Asha!" });
    await page.postWish(admin, { ...occasion, body: "Have a great day" }, NOW);
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({ userId: "emp", category: "celebration.wishes", body: "2 colleagues have sent you wishes. Open Celebrations to read them." });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0][0].email).toBeUndefined();
    expect(JSON.stringify(auditFn.mock.calls)).not.toContain("Happy birthday");
  });

  it("one per author per occasion (409), 1 to 280 characters, control characters dropped", async () => {
    await page.postWish(mgr, { ...occasion, body: "Hi" }, NOW);
    await expect(page.postWish(mgr, { ...occasion, body: "Again" }, NOW)).rejects.toMatchObject({ statusCode: 409 });
    await expect(page.postWish(admin, { ...occasion, body: " \u0007 " }, NOW)).rejects.toMatchObject({ statusCode: 422 });
    await expect(page.postWish(admin, { ...occasion, body: "x".repeat(281) }, NOW)).rejects.toMatchObject({ statusCode: 422 });
    // 280 emoji are 560 UTF-16 units and still 280 characters.
    await expect(page.postWish(admin, { ...occasion, body: "🎉".repeat(280) }, NOW)).resolves.toHaveProperty("id");
    expect(page.cleanWish("a‮b\n\n\n\nc")).toBe("ab\n\nc");
  });

  it("refuses yourself, opted-out, deactivated, deleted, agent and unknown people, and days that are not the occasion", async () => {
    await expect(page.postWish(emp, { ...occasion, body: "me" }, NOW)).rejects.toMatchObject({ statusCode: 403 });
    // IDOR: an id is not enough. Each of these is the same 404, for every role, admins included.
    for (const actor of [emp, mgr, admin]) {
      for (const userId of ["cal", "dee", "del", "bot", "nobody"]) {
        await expect(page.postWish(actor, { userId, kind: "BIRTHDAY", date: "2026-12-10", body: "hi" }, NOW), `${actor.id}->${userId}`).rejects.toMatchObject({ statusCode: 404 });
        await expect(page.listWishes(actor, { userId, kind: "BIRTHDAY", date: "2026-12-10" }, NOW)).rejects.toMatchObject({ statusCode: 404 });
      }
    }
    // Wrong day, wrong kind.
    await expect(page.postWish(mgr, { ...occasion, date: "2026-12-08", body: "hi" }, NOW)).rejects.toMatchObject({ statusCode: 404 });
    await expect(page.postWish(mgr, { userId: "ben", kind: "BIRTHDAY", date: "2026-12-11", body: "hi" }, NOW)).rejects.toMatchObject({ statusCode: 404 });
    expect(wishes).toHaveLength(0);
    // Open to everyone: an employee wishes a colleague, a colleague on another team wishes them.
    await expect(page.postWish(emp, { userId: "ben", kind: "ANNIVERSARY", date: "2026-12-11", body: "Congrats!" }, NOW)).resolves.toHaveProperty("id");
    await expect(page.postWish({ id: "eve", role: "EMPLOYEE" }, { ...occasion, body: "Happy birthday" }, NOW)).resolves.toHaveProperty("id");
  });

  it("is open only during the week of the occasion", async () => {
    await expect(page.postWish(mgr, { userId: "eve", kind: "BIRTHDAY", date: "2027-01-05", body: "early" }, NOW)).rejects.toMatchObject({ statusCode: 422 });
    await expect(page.postWish(mgr, { userId: "ben", kind: "ANNIVERSARY", date: "2026-12-11", body: "congrats" }, NOW)).resolves.toHaveProperty("id");
  });

  it("the person reads their own wall; delete is the author's, the celebrant's or an admin's (moderation), audited", async () => {
    const { id } = await page.postWish(mgr, { ...occasion, body: "Hi Asha" }, NOW);
    const wall = await page.listWishes(emp, occasion, NOW);
    expect(wall.wishes).toEqual([expect.objectContaining({ id, body: "Hi Asha", mine: false, canDelete: true })]);
    expect(wall.canWish).toBe(false);

    // Everyone can see the person now, so someone else's wish is 403 for any non-admin bystander.
    users.push({ ...base, id: "out", name: "Out Sider", managerId: "zzz" });
    await expect(page.deleteWish({ id: "out", role: "EMPLOYEE" }, id)).rejects.toMatchObject({ statusCode: 403 });
    await expect(page.deleteWish({ id: "out", role: "MANAGER" }, id)).rejects.toMatchObject({ statusCode: 403 });

    await page.deleteWish(admin, id);
    expect(wishes).toHaveLength(0);
    expect(auditFn).toHaveBeenLastCalledWith("adm", "celebration.wish_moderated", "CelebrationWish", id, expect.objectContaining({ moderated: true, authorId: "mgr" }));
    // The digest goes with the last wish.
    expect(notifications).toHaveLength(0);

    const again = await page.postWish(mgr, { ...occasion, body: "Hi again" }, NOW);
    await page.deleteWish(mgr, again.id);
    expect(auditFn).toHaveBeenLastCalledWith("mgr", "celebration.wish_deleted", "CelebrationWish", again.id, expect.objectContaining({ moderated: false }));
  });

  it("a missing wish is 404 for anyone", async () => {
    await expect(page.deleteWish(admin, "nope")).rejects.toMatchObject({ statusCode: 404 });
  });

  it("is switched off with the setting, except that deleting still works", async () => {
    const { id } = await page.postWish(mgr, { ...occasion, body: "Hi" }, NOW);
    on = false;
    await expect(page.listWishes(mgr, occasion, NOW)).rejects.toMatchObject({ statusCode: 404 });
    await expect(page.postWish(admin, { ...occasion, body: "Hi" }, NOW)).rejects.toMatchObject({ statusCode: 404 });
    await expect(page.deleteWish(mgr, id)).resolves.toEqual({ ok: true });
  });
});

describe("security review follow-ups", () => {
  const occasion = { userId: "emp", kind: "BIRTHDAY" as const, date: "2026-12-09" };

  it("the lease outlasts a model call that falls through providers, and the first writer wins", async () => {
    expect(page.LEASE_MS).toBeGreaterThanOrEqual(5 * 60_000);
    messages.push({ id: "won", userId: "emp", kind: "BIRTHDAY", date: d("2026-12-09"), short: "First words", special: "First words, longer.", source: "AI", model: "m", lockedUntil: null });
    // A writer whose lease expired and was taken over finishes late: it must not overwrite.
    await page.writeNote("won", { userId: "emp", name: "Asha Rao", avatarUrl: null, kind: "BIRTHDAY", monthDay: "12-09", date: "2026-12-09" }, "mgr", false);
    expect(messages[0]).toMatchObject({ short: "First words", source: "AI" });
  });

  it("two first wishes at once leave ONE notification (the oldest), and a new wish marks it unread again", async () => {
    // The race: the second writer's lookup happens before the first writer's row exists.
    prismaMock.notification.findFirst.mockImplementationOnce(async () => null);
    notifications.push({ id: "n-first", userId: "emp", category: "celebration.wishes", link: "/app/celebrations?occasion=birthday-2026-12-09", title: "t", body: "b" });
    await page.postWish(mgr, { ...occasion, body: "Hi" }, NOW);
    expect(notifications.map((n) => n.id)).toEqual(["n-first"]);

    notifications[0].readAt = new Date();
    notifications[0].handledAt = new Date();
    await page.postWish(admin, { ...occasion, body: "Hello" }, NOW);
    expect(notifications[0]).toMatchObject({ readAt: null, handledAt: null, body: "2 colleagues have sent you wishes. Open Celebrations to read them." });

    // A delete only corrects the count; it does not resurface the row.
    notifications[0].readAt = new Date();
    await page.deleteWish(admin, wishes[1].id);
    expect(notifications[0].readAt).toBeInstanceOf(Date);
    expect(notifications[0].body).toContain("1 colleague has");
  });

  it("strips every control, format and separator character, keeping newlines", () => {
    const ch = (...cps: number[]) => String.fromCodePoint(...cps);
    // BEL, tab, soft hyphen (Cf), zero-width space, word joiner, RTL override, line and paragraph separators.
    const dirty = `a${ch(0x07)}b${ch(0x09)}c${ch(0xad)}d${ch(0x200b)}e${ch(0x2060)}f${ch(0x202e)}g${ch(0x2028)}h${ch(0x2029)}i${ch(0xfeff)}\nj`;
    expect(page.cleanWish(dirty)).toBe("abcdefghi\nj");
    expect(page.cleanWish(`  ${ch(0x200b)}  `)).toBe("");
  });

  it("the person celebrating may remove any wish on their own wall, audited as such", async () => {
    const { id } = await page.postWish(mgr, { ...occasion, body: "Hi Asha" }, NOW);
    const wall = await page.listWishes(emp, occasion, NOW);
    expect(wall.wishes[0]).toMatchObject({ mine: false, canDelete: true });
    await page.deleteWish(emp, id);
    expect(wishes).toHaveLength(0);
    expect(auditFn).toHaveBeenLastCalledWith("emp", "celebration.wish_removed_by_celebrant", "CelebrationWish", id, expect.objectContaining({ moderated: false, authorId: "mgr" }));
    // Still nobody else's: a colleague who can see Asha but wrote nothing cannot remove a wish on her wall.
    const again = await page.postWish(admin, { ...occasion, body: "Hello" }, NOW);
    await expect(page.deleteWish({ id: "mgr", role: "MANAGER" }, again.id)).rejects.toMatchObject({ statusCode: 403 });
  });
});

describe("the calendar month (getCelebrationsMonthPage)", () => {
  it("returns every counted, non-opted-out person for the month, with the page's item shape and no year or age", async () => {
    const res = await page.getCelebrationsMonthPage(emp, "2026-12", NOW);
    expect(res).toMatchObject({ enabled: true, from: "2026-12-01", to: "2026-12-31", today: "2026-12-09" });
    expect(res.items.map((i) => `${i.userId}:${i.kind}:${i.date}`)).toEqual(["emp:BIRTHDAY:2026-12-09", "ben:ANNIVERSARY:2026-12-11"]);
    const keys = Object.keys(res.items[0]).sort();
    const pageKeys = Object.keys((await page.getCelebrationsPage(emp, NOW)).items[0]).sort();
    expect(keys).toEqual(pageKeys);
    expect(JSON.stringify(res)).not.toMatch(/1990|1988|1995|dateOfBirth|joinDate/);
    // The opted-out, deactivated, deleted and agent people are not there.
    expect(res.items.map((i) => i.userId)).not.toEqual(expect.arrayContaining(["cal"]));
    expect(res.items.some((i) => ["cal", "dee", "del", "bot"].includes(i.userId))).toBe(false);
  });

  it("uses the same query as the page: same visibility, opt-out filter and field list", async () => {
    await page.getCelebrationsPage(emp, NOW);
    const pageArgs = prismaMock.user.findMany.mock.calls[0][0] as { where: unknown; select: Record<string, boolean> };
    prismaMock.user.findMany.mockClear();
    await page.getCelebrationsMonthPage(emp, "2026-12", NOW);
    const monthArgs = prismaMock.user.findMany.mock.calls[0][0] as { where: unknown; select: Record<string, boolean> };
    expect(monthArgs).toEqual(pageArgs);
    expect(Object.keys(monthArgs.select).sort()).toEqual(["avatarUrl", "celebrationsOptOut", "dateOfBirth", "department", "designation", "githubUsername", "id", "joinDate", "name"]);
  });

  it("never writes or generates a note, and only this week's occasions can be wished", async () => {
    const res = await page.getCelebrationsMonthPage(emp, "2026-12", NOW);
    expect(prismaMock.celebrationMessage.create).not.toHaveBeenCalled();
    expect(prismaMock.celebrationMessage.updateMany).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
    expect(res.items.every((i) => i.message === null && !i.messagePending)).toBe(true);
    expect(res.items.find((i) => i.userId === "emp")).toMatchObject({ isMe: true, canWish: false });
    expect(res.items.find((i) => i.userId === "ben")).toMatchObject({ section: "THIS_WEEK", canWish: true });
    // A month further on: coming up, no wishing. Last month: closed too.
    const next = await page.getCelebrationsMonthPage(mgr, "2027-01", NOW);
    expect(next.items.map((i) => `${i.userId}:${i.date}:${i.section}:${i.canWish}`)).toEqual(["eve:2027-01-05:COMING_UP:false"]);
  });

  it("covers month boundaries, December to January, and 29 February", async () => {
    users = [
      { ...base, id: "a", name: "First", dateOfBirth: d("1990-03-01") },
      { ...base, id: "b", name: "Last", dateOfBirth: d("1990-03-31") },
      { ...base, id: "c", name: "Prev", dateOfBirth: d("1990-02-28") },
      { ...base, id: "e", name: "NewYear", dateOfBirth: d("1990-01-01"), joinDate: d("2020-12-31") },
      { ...base, id: "f", name: "Leapling", dateOfBirth: d("2000-02-29") }
    ];
    const mar = await page.getCelebrationsMonthPage(emp, "2027-03", NOW);
    expect(mar.items.map((i) => i.date)).toEqual(["2027-03-01", "2027-03-31"]);
    const feb = await page.getCelebrationsMonthPage(emp, "2027-02", NOW);
    expect(feb.items.map((i) => `${i.userId}:${i.date}`)).toEqual(["f:2027-02-28", "c:2027-02-28"]);
    const dec = await page.getCelebrationsMonthPage(emp, "2026-12", NOW);
    expect(dec.items).toEqual([expect.objectContaining({ userId: "e", kind: "ANNIVERSARY", date: "2026-12-31", years: 6 })]);
    const jan = await page.getCelebrationsMonthPage(emp, "2027-01", NOW);
    expect(jan.items).toEqual([expect.objectContaining({ userId: "e", kind: "BIRTHDAY", date: "2027-01-01" })]);
    // A leap February keeps the 29th.
    const leap = await page.getCelebrationsMonthPage(emp, "2028-02", new Date("2028-02-10T12:00:00Z"));
    expect(leap.items.map((i) => `${i.userId}:${i.date}`)).toEqual(["c:2028-02-28", "f:2028-02-29"]);
  });

  it("shows an anniversary only from the first year", async () => {
    users = [{ ...base, id: "n", name: "New", joinDate: d("2026-12-20") }, { ...base, id: "o", name: "Old", joinDate: d("2025-12-20") }];
    const res = await page.getCelebrationsMonthPage(emp, "2026-12", NOW);
    expect(res.items.map((i) => `${i.userId}:${i.years}`)).toEqual(["o:1"]);
  });

  it("is off, without a people query, when the setting is off", async () => {
    on = false;
    expect(await page.getCelebrationsMonthPage(emp, "2026-12", NOW)).toEqual({ enabled: false, items: [] });
    expect(prismaMock.user.findMany).not.toHaveBeenCalled();
  });

  it("rejects an invalid month and one outside 12 months either way", async () => {
    for (const bad of ["2026-13", "2026-00", "2026-1", "26-12", "2026-12-01", "", "abc"]) {
      await expect(page.getCelebrationsMonthPage(emp, bad, NOW), bad).rejects.toMatchObject({ statusCode: 422 });
      expect(svc.calendarMonth.safeParse(bad).success).toBe(false);
    }
    await expect(page.getCelebrationsMonthPage(emp, "2028-01", NOW)).rejects.toMatchObject({ statusCode: 422 });
    await expect(page.getCelebrationsMonthPage(emp, "2025-11", NOW)).rejects.toMatchObject({ statusCode: 422 });
    await expect(page.getCelebrationsMonthPage(emp, "2027-12", NOW)).resolves.toMatchObject({ enabled: true });
    await expect(page.getCelebrationsMonthPage(emp, "2025-12", NOW)).resolves.toMatchObject({ enabled: true });
    expect(svc.monthInWindow("2027-12", "2026-12-09")).toBe(true);
    expect(svc.monthInWindow("2028-01", "2026-12-09")).toBe(false);
    expect(svc.monthRange("2028-02")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
  });
});

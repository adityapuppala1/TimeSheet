/** Work that arrives on its own (mail, chat): it stops while a switch or the plan says so, and nothing from that time becomes a ticket. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { leftOutOfPlan } from "../helpers/open-modules.js";

type Mail = { uid: number; at: Date | undefined; seen: boolean };
type Settings = { imapHost: string | null; imapUser: string; imapPassword: string; imapPort: number; imapSecure: boolean; pollIntervalMinutes: number; lastPolledAt: Date | null; lastPollError: string | null };

const m = vi.hoisted(() => ({
  ticks: [] as (() => Promise<void>)[],
  ai: { aiEnabled: true, emailIngestionEnabled: true, chatIngestionEnabled: true },
  settings: {} as unknown,
  box: [] as unknown[],
  audits: [] as { action: string; metadata: unknown }[],
  connects: 0,
  auditFails: false,
  taken: [] as number[],
  slow: 0,
  integration: vi.fn(async (): Promise<unknown> => null),
  chatUpdate: vi.fn(async () => undefined),
  planFails: false
}));
const settings = () => m.settings as Settings;
const box = () => m.box as Mail[];

vi.mock("node-cron", () => ({ default: { schedule: (_when: string, run: () => Promise<void>) => void m.ticks.push(run) } }));
vi.mock("../../src/workers/run-for-every-org.js", () => ({ runForEveryOrg: (_label: string, work: () => Promise<void>) => work() }));
vi.mock("../../src/services/job-claim.service.js", async (actual) => ({ ...(await actual<object>()), runOncePerTick: (_name: string, _tick: string, work: () => Promise<void>) => work() }));
vi.mock("../../src/services/module-access.service.js", async (actual) => {
  const open = (await import("../helpers/open-modules.js")).openModules(await actual<object>()) as { isSubModuleAllowed: (key: string) => Promise<boolean> };
  return {
    ...open,
    isSubModuleAllowed: async (key: string) => {
      if (m.planFails) throw new Error("the plan can't be read");
      return open.isSubModuleAllowed(key);
    }
  };
});
vi.mock("../../src/services/ai.service.js", async (actual) => ({ ...(await actual<object>()), getGlobalAISettings: async () => m.ai }));
vi.mock("../../src/utils/encryption.js", async (actual) => ({ ...(await actual<object>()), decryptSecret: () => "secret" }));
vi.mock("mailparser", () => ({ simpleParser: async () => ({ headers: new Map(), attachments: [] }) }));
vi.mock("imapflow", () => ({
  ImapFlow: class {
    connect = async () => void (m.connects += 1);
    getMailboxLock = async () => ({ release: () => undefined });
    logout = async () => undefined;
    close = () => undefined;
    search = async ({ since }: { since?: Date }) => box().filter((x) => !x.seen && (!since || !x.at || x.at >= since)).map((x) => x.uid);
    async *fetch(uids: number[]) {
      for (const mail of box()) if (uids.includes(mail.uid)) yield { uid: mail.uid, internalDate: mail.at };
    }
    // The pipeline itself is tested elsewhere; which mail reaches it is what matters here.
    fetchOne = async (uid: number) => {
      m.taken.push(uid);
      if (m.slow) vi.setSystemTime(Date.now() + m.slow);
      return null;
    };
    messageFlagsAdd = async (uid: number) => void (box().find((x) => x.uid === uid)!.seen = true);
  }
}));
vi.mock("../../src/config/prisma.js", () => ({
  prisma: {
    chatIntegration: { findUnique: m.integration, update: m.chatUpdate },
    emailIntakeSettings: { findUnique: async () => m.settings, upsert: async () => m.settings, create: async () => m.settings, update: async ({ data }: { data: object }) => Object.assign(m.settings as object, data) },
    auditLog: {
      create: async ({ data }: { data: { action: string; metadata: unknown } }) => {
        if (m.auditFails) throw new Error("no room");
        m.audits.push(data);
      },
      findFirst: async ({ where }: { where: { action: string } }) => m.audits.filter((a) => a.action === where.action).at(-1) ?? null
    }
  }
}));

const { startInboundEmailWorker } = await import("../../src/workers/inbound-email.worker.js");
const { startChatTelegramWorker } = await import("../../src/workers/chat-telegram.worker.js");
const { processInboundChatMessage } = await import("../../src/services/chat-intake.service.js");
startInboundEmailWorker();
startChatTelegramWorker();
const [pollMail, pollTelegram] = m.ticks;

const NOW = new Date("2026-12-20T09:00:00Z");
const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);
const goTo = (n: number) => vi.setSystemTime(minutes(n));
const arrives = (uid: number, at: Date | undefined = new Date()) => void box().push({ uid, at, seen: false });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  goTo(0);
  leftOutOfPlan.clear();
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  Object.assign(m, { box: [], audits: [], connects: 0, taken: [], slow: 0, auditFails: false, planFails: false, ai: { aiEnabled: true, emailIngestionEnabled: true, chatIngestionEnabled: true } });
  m.settings = { imapHost: "imap.example.com", imapUser: "help", imapPassword: "x", imapPort: 993, imapSecure: true, pollIntervalMinutes: 5, lastPolledAt: null, lastPollError: null } satisfies Settings;
});

describe("mail that becomes tickets", () => {
  it("is all taken in the ordinary way, also what waited while the server was down for days", async () => {
    arrives(1, minutes(-10_000));
    await pollMail();
    arrives(2, minutes(3));
    goTo(9_000);
    await pollMail();
    expect(m.taken).toEqual([1, 2]);
  });

  it.each([
    ["the plan", () => leftOutOfPlan.add("tickets.items"), () => leftOutOfPlan.clear()],
    ["the switch", () => (m.ai.emailIngestionEnabled = false), () => (m.ai.emailIngestionEnabled = true)]
  ])("stays unread while %s says no, and only what arrives after that becomes a ticket", async (_what, close, open) => {
    await pollMail();
    close();
    m.connects = 0;
    for (let n = 1; n <= 120; n += 1) {
      goTo(n);
      if (n % 10 === 0) arrives(n);
      await pollMail();
    }
    expect([m.connects, m.taken.length, box().filter((x) => x.seen).length]).toEqual([0, 0, 0]);
    open();
    goTo(126);
    arrives(500);
    arrives(501, undefined);
    await pollMail();
    expect(m.taken).toEqual([500, 501]);
    // It is remembered: the old mail is still unread and still not taken.
    goTo(140);
    arrives(502);
    await pollMail();
    goTo(5_000);
    await pollMail();
    expect(m.taken).toEqual([500, 501, 502]);
    expect(box().filter((x) => !x.seen)).toHaveLength(12);
    expect(settings().lastPollError).toBeNull();
  });

  it("takes nothing until the moment it came back is written down", async () => {
    leftOutOfPlan.add("tickets.items");
    await pollMail();
    arrives(1, minutes(-5));
    leftOutOfPlan.clear();
    goTo(10);
    m.auditFails = true;
    await pollMail();
    expect(m.taken).toEqual([]);
    m.auditFails = false;
    goTo(11);
    await pollMail();
    expect(m.taken).toEqual([]);
    expect(m.audits).toHaveLength(1);
  });

  it("changes nothing when the plan can't be read", async () => {
    m.planFails = true;
    await pollMail();
    expect(settings()).toMatchObject({ lastPolledAt: null, lastPollError: null });
  });

  it("comes in portions, the oldest first, with the rest in the next minute and nothing lost", async () => {
    for (let uid = 1; uid <= 60; uid += 1) arrives(uid);
    await pollMail();
    expect(m.taken).toHaveLength(25);
    goTo(1);
    await pollMail();
    goTo(2);
    await pollMail();
    expect(m.taken).toEqual(Array.from({ length: 60 }, (_, i) => i + 1));
    goTo(3);
    arrives(99);
    await pollMail();
    expect(m.taken).toHaveLength(60); // back to the interval
  });

  it("gives the others their turn when each message takes long", async () => {
    for (let uid = 1; uid <= 10; uid += 1) arrives(uid);
    m.slow = 25_000;
    await pollMail();
    expect(m.taken).toEqual([1, 2, 3]);
  });
});

describe("chat that becomes tickets", () => {
  const chat = () => processInboundChatMessage({ platform: "SLACK", externalUserName: "Ada", text: "The page is down" } as never);

  it("is looked at while the plan has tickets, and left alone once it has not", async () => {
    expect(await chat()).toEqual({ created: false, reason: "NOT_CONFIGURED" });
    m.integration.mockClear();
    leftOutOfPlan.add("tickets.items");
    expect(await chat()).toEqual({ created: false, reason: "CHAT_INTAKE_DISABLED" });
    expect(m.integration).not.toHaveBeenCalled();
  });

  it("stays with Telegram when the plan can't be read", async () => {
    m.integration.mockResolvedValue({ id: "t", platform: "TELEGRAM", isEnabled: true, encryptedBotToken: "x", telegramUpdateOffset: 7 });
    const fetched = vi.fn(async () => ({ json: async () => ({ ok: true, result: [{ update_id: 9, message: { chat: { id: 1 }, text: "Down" } }] }) }));
    vi.stubGlobal("fetch", fetched);
    m.planFails = true;
    await pollTelegram();
    expect(fetched).not.toHaveBeenCalled();
    expect(m.chatUpdate).not.toHaveBeenCalled();
    m.planFails = false;
    leftOutOfPlan.add("tickets.items");
    await pollTelegram();
    expect(m.chatUpdate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ telegramUpdateOffset: 10 }) }));
    vi.unstubAllGlobals();
  });
});

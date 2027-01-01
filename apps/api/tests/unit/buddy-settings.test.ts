/** Buddy Chat for one workspace (services/buddy/settings.ts): who may use it, and what a save does and refuses. */
import { BUDDY_ALERT_SETTING_KEYS, BUDDY_AI_SETTINGS, BUDDY_DEFAULT_SETTINGS, BUDDY_NOT_READY, BUDDY_SETTING_KEYS, NO_BUDDY_AI, type BuddySettingKey, type BuddySettings } from "@timesheet/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";

type Row = Record<string, unknown>;
const TEAM = { buddyChatEnabled: true, buddyGroupsEnabled: true, buddyFilesEnabled: true, buddyAiEnabled: true, buddyMaxGroupSize: 200, buddyMaxFileMb: 100, buddyStorageMb: 10240 };
const db = {
  row: null as null | { version: number; value: unknown; updatedAt: Date },
  users: [] as Row[],
  key: null as null | Row,
  audits: [] as unknown[][],
  locks: 0,
  settingsReads: 0,
  userReads: 0,
  keyReads: 0,
  keyBroken: false,
  aiEnabled: true,
  /** A chat this person has. */
  chat: null as null | { chatId: number },
  beforeLock: null as null | (() => void)
};
const plan = { value: { ...TEAM } as Row, denies: [] as string[], asked: 0, broken: false };
const server = { keys: true, wrong: false };

const prisma = {
  buddyChatSettings: {
    findUnique: async () => {
      db.settingsReads += 1;
      return db.row;
    },
    create: async ({ data }: { data: Row }) => {
      if (db.row) throw Object.assign(new Error("duplicate"), { code: "P2002" });
      db.row = { ...data, updatedAt: new Date("2027-01-11T10:00:00Z") } as never;
    },
    update: async ({ data }: { data: Row }) => {
      db.row = { ...db.row, ...data } as never;
    }
  },
  globalAISettings: { findUnique: async () => (db.aiEnabled === null ? null : { aiEnabled: db.aiEnabled }) },
  buddyChatMember: { findFirst: async () => db.chat },
  // Everybody here accepted the rules (buddy-rules.integration.test.ts has those who did not).
  buddyRulesAccepted: { findUnique: async () => ({ version: 1 }) },
  buddyWorkspaceKey: {
    findFirst: async () => {
      db.keyReads += 1;
      if (db.keyBroken) throw new Error("database down");
      return db.key;
    },
    create: async ({ data }: { data: Row }) => {
      db.key = data;
    }
  },
  user: {
    findUnique: async ({ where }: { where: Row }) => {
      db.userReads += 1;
      return db.users.find((u) => u.id === where.id) ?? null;
    },
    findMany: async ({ where }: { where: { id?: { in: string[] }; accountType?: string; OR?: { id?: { in: string[] } }[]; AND?: [{ id: { in: string[] } }, ...Row[]] } }) => {
      // Who reviews reports: super admins and the chosen ones.
      if (where.OR) return db.users.filter((u) => u.accountType === where.accountType && u.status === "ACTIVE" && !u.deletedAt && !u.isAgent && (u.superAdmin === true || where.OR!.some((o) => o.id?.in.includes(String(u.id)))));
      const ids = where.id?.in ?? where.AND![0].id.in;
      return db.users.filter((u) => ids.some((id) => id.toLowerCase() === String(u.id).toLowerCase()) && ((!where.AND) || (u.status === "ACTIVE" && !u.deletedAt && !u.isAgent)));
    }
  },
  // Approvers of investigations are confirmed apart from the settings (services/buddy/investigations/proposals.ts). Nobody is, here.
  buddyInvestigationApprover: { findMany: async () => [] },
  buddyInvestigationProposal: { findUnique: async () => null },
  // Switching on or off pauses open alerts (services/buddy/dashboard/state.ts).
  buddyAlert: { updateMany: async () => ({ count: 0 }) },
  buddyDashboardState: { updateMany: async () => ({ count: 0 }) },
  $queryRaw: async () => {
    db.locks += 1;
    db.beforeLock?.();
    return [];
  },
  $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(prisma)
};
vi.mock("../../src/config/prisma.js", () => ({ prisma }));
vi.mock("../../src/config/tenant-context.js", () => ({ requireTenantContext: () => ({ orgId: "org-1" }), tenantContext: { getStore: () => undefined } }));
vi.mock("../../src/services/plan-limits.service.js", () => ({
  getPlanningEntitlements: async () => {
    plan.asked += 1;
    if (plan.broken) throw new Error("control plane down");
    return plan.value;
  },
  getSubModuleDenies: async () => plan.denies
}));
const planLeavesOut = vi.fn(() => false);
let roleDenies: Record<string, string[]> = {};
/** The virus scanner, asked before files are switched on. `asked`: with which size in MB. */
const scanner = vi.hoisted(() => ({ ready: true, asked: [] as number[] }));
vi.mock("../../src/services/buddy/files/scanner.js", () => ({
  assertScannerReady: async (mb: number) => {
    scanner.asked.push(mb);
    if (!scanner.ready) throw Object.assign(new Error("The virus scanner can't be reached."), { statusCode: 409, code: "BUDDY_SCANNER_NOT_READY" });
  }
}));
vi.mock("../../src/services/module-access.service.js", () => ({ hasModule: (user: { deniedModules?: string[] }, key: string) => !user.deniedModules?.includes(key), planLeavesOut, getModuleRules: async () => ({ denies: roleDenies }) }));
vi.mock("../../src/services/audit.service.js", () => ({ auditTx: async (_tx: unknown, ...args: unknown[]) => void db.audits.push(args) }));
vi.mock("../../src/utils/buddy-crypto.js", async (original) => {
  const real = await original<typeof import("../../src/utils/buddy-crypto.js")>();
  // `wrong`: the stored key does not open here.
  const open: typeof real.openWorkspaceKey = (stored, ref, ring) => real.openWorkspaceKey(stored, server.wrong ? { ...ref, orgId: "another" } : ref, ring);
  return { ...real, buddyKeysConfigured: () => server.keys, openWorkspaceKey: open };
});

const { forgetWorkspaceKeyCheck } = await import("../../src/services/buddy/workspace-key.js");
const crypto = await import("../../src/utils/buddy-crypto.js");
const { buddyReader, buddyWriter, getBuddyStatus, plans } = await import("../../src/services/buddy/gate.js");
const { notifyControlWrite } = await import("../../src/config/control-change-hook.js");
const { getBuddySettings, readBuddySwitches, saveBuddySettings } = await import("../../src/services/buddy/settings.js");

const store = (over: Partial<BuddySettings>, version = 1) => {
  db.row = { version, value: { ...BUDDY_DEFAULT_SETTINGS, ...over }, updatedAt: new Date("2027-01-11T09:00:00Z") };
  // Whoever has it on was given a key when it was switched on.
  if (over.enabled) db.key ??= { version: 1, wrappedKey: crypto.sealWorkspaceKey(crypto.BuddyKey.random(), { orgId: "org-1", version: 1 }) };
};
const save = (over: Partial<BuddySettings>, version = db.row?.version ?? 0) =>
  saveBuddySettings({ id: "sa", ip: "10.0.0.1" }, { version, settings: { ...((db.row?.value as BuddySettings) ?? BUDDY_DEFAULT_SETTINGS), ...over } });
const codeOf = async (p: Promise<unknown>) => p.then(() => "allowed", (e: { code?: string }) => e.code);
const ana = { id: "ana", role: "EMPLOYEE" };

beforeEach(() => {
  Object.assign(db, { row: null, key: null, audits: [], locks: 0, settingsReads: 0, userReads: 0, keyReads: 0, keyBroken: false, aiEnabled: true, chat: null, beforeLock: null });
  roleDenies = {};
  forgetWorkspaceKeyCheck("org-1");
  // The plan is kept for five seconds. Each test begins without one.
  plans.reset();
  const person = { accountType: "EMPLOYEE", isAgent: false, status: "ACTIVE", deletedAt: null };
  db.users = [
    { ...person, id: "ana", name: "Ana Test" },
    { ...person, id: "ben", name: "Ben Test" },
    { ...person, id: "gone", name: "Gone Test", status: "INACTIVE" },
    { ...person, id: "client", name: "Client Test", accountType: "EXTERNAL" },
    { ...person, id: "intake", name: "Intake", accountType: "SYSTEM" },
    { ...person, id: "bot", name: "Bot", isAgent: true }
  ];
  Object.assign(plan, { value: { ...TEAM }, denies: [], asked: 0, broken: false });
  Object.assign(server, { keys: true, wrong: false });
  planLeavesOut.mockReturnValue(false);
});

describe("may this person use it", () => {
  it("costs one read, and writes nothing, while it was never switched on", async () => {
    plan.broken = true;
    expect(await getBuddyStatus(ana)).toEqual({ available: false, readOnly: false, reason: "OFF", can: { createGroups: false, sendFiles: false, useAi: NO_BUDDY_AI, linkCards: false, stickers: false }, limits: null });
    expect([db.settingsReads, db.userReads, plan.asked, db.row, db.key]).toEqual([1, 0, 0, null, null]);
  });
  it("says yes when the switch, the role, the account and the plan all agree", async () => {
    store({ enabled: true });
    expect(await getBuddyStatus(ana)).toEqual({ available: true, readOnly: false, reason: null, can: { createGroups: true, sendFiles: false, useAi: NO_BUDDY_AI, linkCards: false, stickers: true }, limits: { maxGroupSize: 200, maxFileMb: 100, messageMaxChars: 8000 } });
    expect(await buddyWriter(ana)).toMatchObject({ id: "ana", orgId: "org-1", readOnly: false, mayCreateGroups: true, settings: { enabled: true } });
  });
  it.each([
    ["the switch", "OFF", 403, () => store({ enabled: false })],
    ["the role", "ROLE", 403, () => undefined],
    ["the account", "ACCOUNT", 403, () => Object.assign(db.users[0], { accountType: "EXTERNAL" })],
    ["the server", "SERVER", 503, () => Object.assign(server, { keys: false })],
    ["the plan", "NOT_IN_PLAN", 403, () => Object.assign(plan.value, { buddyChatEnabled: false })]
  ] as const)("%s alone closes it", async (_, reason, statusCode, close) => {
    store({ enabled: true });
    close();
    const user = reason === "ROLE" ? { ...ana, deniedModules: ["buddy.chat"] } : ana;
    expect(await getBuddyStatus(user)).toMatchObject({ available: false, reason, limits: null });
    await expect(buddyWriter(user)).rejects.toMatchObject({ statusCode, code: `BUDDY_${reason}` });
  });
  it("switched off or out of the plan, people with chats can still read, and nobody can write", async () => {
    for (const close of [() => store({ enabled: false }), () => void (store({ enabled: true }), (plan.value.buddyChatEnabled = false))]) {
      close();
      db.chat = null;
      expect((await getBuddyStatus(ana)).readOnly).toBe(false);
      await expect(buddyReader(ana)).rejects.toMatchObject({ statusCode: 403 });
      db.key ??= { version: 1, wrappedKey: crypto.sealWorkspaceKey(crypto.BuddyKey.random(), { orgId: "org-1", version: 1 }) };
      db.chat = { chatId: 1 };
      expect(await getBuddyStatus(ana)).toMatchObject({ available: false, readOnly: true, limits: null, can: { createGroups: false } });
      expect(await buddyReader(ana)).toMatchObject({ readOnly: true, mayCreateGroups: false });
      await expect(buddyWriter(ana)).rejects.toMatchObject({ statusCode: 403 });
      // What the plan leaves out hides that the role was refused as well: the role is asked by itself.
      roleDenies = { "buddy.chat": ["EMPLOYEE"] };
      await expect(buddyReader(ana)).rejects.toMatchObject({ statusCode: 403 });
      roleDenies = {};
      db.users[0].accountType = "EXTERNAL";
      await expect(buddyReader(ana)).rejects.toMatchObject({ statusCode: 403 });
      db.users[0].accountType = "EMPLOYEE";
    }
  });
  it("is the server's fault when it holds other keys, or when the workspace's key is gone", async () => {
    store({ enabled: true });
    server.wrong = true;
    expect(await getBuddyStatus(ana)).toMatchObject({ available: false, reason: "SERVER", limits: null });
    await expect(buddyWriter(ana)).rejects.toMatchObject({ statusCode: 503, code: "BUDDY_SERVER", message: expect.stringContaining("put the earlier BUDDY_DATA_KEYS back") });
    server.wrong = false;
    db.key = null;
    forgetWorkspaceKeyCheck("org-1");
    expect((await getBuddyStatus(ana)).reason).toBe("SERVER");
  });
  it("tries the key once a minute, not on every request, and keeps no answer when the database fails", async () => {
    store({ enabled: true });
    db.keyBroken = true;
    await expect(getBuddyStatus(ana)).rejects.toThrow("database down");
    Object.assign(db, { keyBroken: false, keyReads: 0 });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      for (let i = 0; i < 5; i += 1) expect((await getBuddyStatus(ana)).available).toBe(true);
      expect(db.keyReads).toBe(1);
      server.wrong = true;
      vi.setSystemTime(Date.now() + 61_000);
      expect((await getBuddyStatus(ana)).reason).toBe("SERVER");
      expect(db.keyReads).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });
  it("switching on after the keys were put right is not held up by an earlier no", async () => {
    store({ enabled: true });
    server.wrong = true;
    expect((await getBuddyStatus(ana)).reason).toBe("SERVER");
    server.wrong = false;
    await save({ enabled: false });
    await save({ enabled: true, reportReviewerIds: ["ben"] });
    expect((await getBuddyStatus(ana)).available).toBe(true);
  });
  it("a part the plan leaves out by name closes it too, and is called the plan, not the role", async () => {
    store({ enabled: true });
    plan.denies = ["buddy.chat"];
    expect((await getBuddyStatus(ana)).reason).toBe("NOT_IN_PLAN");
    planLeavesOut.mockReturnValue(true);
    expect((await getBuddyStatus({ ...ana, deniedModules: ["buddy.chat"] })).reason).toBe("NOT_IN_PLAN");
  });
  it("is for employees only, also in a workspace that once let every account in", async () => {
    for (const audience of [undefined, "EMPLOYEES", "EVERYONE"]) {
      store({ enabled: true, ...({ audience } as object) });
      const answers = await Promise.all(["ana", "client", "intake", "bot"].map((id) => getBuddyStatus({ id, role: "EMPLOYEE" })));
      expect(answers.map((a) => a.reason), audience).toEqual([null, "ACCOUNT", "ACCOUNT", "ACCOUNT"]);
    }
  });
  it("creating groups follows the plan, the role choice and the workspace's rule", async () => {
    const may = async (user: Parameters<typeof getBuddyStatus>[0]) => (await getBuddyStatus(user)).can.createGroups;
    store({ enabled: true, groupCreators: "MANAGERS" });
    expect([await may(ana), await may({ ...ana, role: "MANAGER" }), await may({ ...ana, role: "MANAGER", deniedModules: ["buddy.groups"] })]).toEqual([false, true, false]);
    store({ enabled: true, groupCreators: "ADMINS" });
    expect([await may({ ...ana, role: "MANAGER" }), await may({ ...ana, role: "ADMIN" })]).toEqual([false, true]);
    plan.value.buddyGroupsEnabled = false;
    notifyControlWrite();
    expect(await may({ ...ana, role: "ADMIN" })).toBe(false);
  });
  it("asks for the plan once in five seconds, for everything else each time, and a change here counts at once", async () => {
    store({ enabled: true });
    for (let i = 0; i < 3; i++) expect((await getBuddyStatus(ana)).available).toBe(true);
    expect([plan.asked, db.settingsReads, db.userReads]).toEqual([1, 3, 3]);
    plan.value.buddyChatEnabled = false;
    notifyControlWrite();
    expect((await getBuddyStatus(ana)).reason).toBe("NOT_IN_PLAN");
    plan.value.buddyChatEnabled = true;
    store({ enabled: false });
    expect((await getBuddyStatus(ana)).reason).toBe("OFF");
  });
  it("takes the kind of account from the sign-in of the same request, where that has read it", async () => {
    store({ enabled: true });
    expect((await getBuddyStatus({ ...ana, accountType: "EMPLOYEE" })).available).toBe(true);
    expect((await getBuddyStatus({ ...ana, accountType: "EXTERNAL" })).reason).toBe("ACCOUNT");
    expect((await getBuddyStatus({ ...ana, accountType: "EMPLOYEE", isAgent: true })).reason).toBe("ACCOUNT");
    expect(db.userReads).toBe(0);
  });
  it.each(BUDDY_AI_SETTINGS)("%s opens its own helper only, and only while AI itself, the plan and the role allow it", async (key) => {
    store({ enabled: true, [key]: true });
    const open = async (user: object = ana) => Object.values((await getBuddyStatus(user as typeof ana)).can.useAi).filter(Boolean).length;
    expect(await open()).toBe(1);
    expect(await open({ ...ana, deniedModules: ["buddy.ai"] })).toBe(0);
    for (const off of [false, null]) {
      db.aiEnabled = off as never;
      expect(await open()).toBe(0);
    }
    db.aiEnabled = true;
    plan.value.buddyAiEnabled = false;
    plans.reset();
    expect(await open()).toBe(0);
  });
  it("never shows a limit above the plan's, or a stored switch that is not built yet", async () => {
    store({ enabled: true, maxGroupSize: 900, maxFileMb: 500, filesEnabled: true, aiCatchUp: true, polls: true });
    expect(await getBuddyStatus(ana)).toMatchObject({ can: { sendFiles: true, useAi: { ...NO_BUDDY_AI, catchUp: true } }, limits: { maxGroupSize: 200, maxFileMb: 100 } });
    expect(await readBuddySwitches()).toEqual({ buddyChat: true, buddyFiles: true, buddyAi: true, buddyInvestigations: false, buddyPrivate: false });
  });
  it("is closed when the plan can't be read", async () => {
    store({ enabled: true });
    plan.broken = true;
    await expect(getBuddyStatus(ana)).rejects.toThrow("control plane down");
  });
});

describe("reading the settings", () => {
  it("shows the approved defaults before the first save, and stores nothing", async () => {
    const view = await getBuddySettings();
    expect(view).toMatchObject({ version: 0, updatedAt: null, settings: BUDDY_DEFAULT_SETTINGS, people: [], unreadable: [] });
    expect(view.settings).toMatchObject({ enabled: false, whoCanMessage: "ANYONE", retentionDays: 365, maxGroupSize: 200, maxFileMb: 100, investigationsEnabled: false });
    expect(db.row).toBeNull();
  });
  it("locks what is not built yet, each with a sentence", async () => {
    const { locks } = await getBuddySettings();
    const later = Object.keys(locks).filter((key) => locks[key as BuddySettingKey]!.by === "LATER");
    expect(later.sort()).toEqual(Object.keys(BUDDY_NOT_READY).sort());
    // Built, but not in the Team plan.
    expect(Object.keys(locks).filter((key) => !later.includes(key))).toEqual(["investigationsEnabled"]);
    expect(locks.investigationsEnabled!.by).toBe("PLAN");
    for (const key of ["polls", "linkPreviews", "projectGroups", "privateChats"] as const) expect(locks[key]!.reason).toMatch(/not available yet/);
  });
  it("locks AI help while the plan has none, and leaves it open otherwise", async () => {
    expect((await getBuddySettings()).locks.aiTranslate).toBeUndefined();
    plan.value.buddyAiEnabled = false;
    plans.reset();
    expect((await getBuddySettings()).locks.aiTranslate).toEqual({ by: "PLAN", reason: "AI help in chats is not in your plan." });
  });
  it("locks the switch without keys, and without the plan", async () => {
    server.keys = false;
    expect((await getBuddySettings()).locks.enabled).toMatchObject({ by: "SERVER" });
    server.keys = true;
    plan.value.buddyChatEnabled = false;
    const view = await getBuddySettings();
    expect(view.locks.enabled).toEqual({ by: "PLAN", reason: "Buddy Chat is not in your plan." });
    expect(view.plan).toEqual({ chat: false, groups: false, files: false, ai: false, investigations: false, private: false, maxGroupSize: 0, maxFileMb: 0, storageMb: 0 });
  });
  it("one unreadable value costs that setting only, and a broken switch reads as off", async () => {
    store({ enabled: true, messagesPerMinute: 60 });
    Object.assign(db.row!.value as Row, { retentionDays: 7, enabled: "yes", madeUp: 1 });
    const view = await getBuddySettings();
    expect([...view.unreadable].sort()).toEqual(["enabled", "retentionDays"]);
    expect(view.settings).toMatchObject({ enabled: false, retentionDays: 365, messagesPerMinute: 60 });
    expect(view.settings).not.toHaveProperty("madeUp");
    db.row!.value = "garbage";
    expect((await getBuddySettings()).settings).toEqual(BUDDY_DEFAULT_SETTINGS);
  });
  it("a row stored with the earlier choice of accounts loads and saves without a word about it", async () => {
    store({ enabled: true, ...({ audience: "EVERYONE" } as object) }, 3);
    const view = await getBuddySettings();
    expect(view.unreadable).toEqual([]);
    expect(view.settings).not.toHaveProperty("audience");
    expect((await saveBuddySettings({ id: "sa" }, { version: 3, settings: view.settings })).version).toBe(3);
    expect((await saveBuddySettings({ id: "sa" }, { version: 3, settings: { ...view.settings, stickers: false } })).unreadable).toEqual([]);
    expect(db.row!.value).not.toHaveProperty("audience");
    expect(db.audits).toHaveLength(1);
  });
  it("names the chosen people, also somebody who left", async () => {
    store({ reportReviewerIds: ["ana", "gone", "erased"] });
    expect((await getBuddySettings()).people).toEqual([
      { id: "ana", name: "Ana Test", active: true },
      { id: "gone", name: "Gone Test", active: false },
      { id: "erased", name: "Former user", active: false }
    ]);
  });
});

describe("saving", () => {
  it("switches on: makes the workspace key first, stores the form, and records names only", async () => {
    const view = await save({ enabled: true, blockedWords: ["secretproject"], reportReviewerIds: ["ben"] });
    expect(view).toMatchObject({ version: 1, settings: { enabled: true, blockedWords: ["secretproject"] } });
    expect(db.key).toMatchObject({ version: 1, wrappedKey: expect.stringMatching(/^v1:/) });
    // The settings, and the approvers of investigations.
    expect(db.locks).toBe(2);
    const metadata = { version: 1, changed: ["enabled", "reportReviewerIds", "blockedWords"], switchedOn: true };
    expect(db.audits).toEqual([["sa", "buddy.settings_updated", "BuddyChatSettings", "global", metadata, { ipAddress: "10.0.0.1" }]]);
    for (const hidden of ["secretproject", "ben", String(db.key!.wrappedKey)]) expect(JSON.stringify(db.audits)).not.toContain(hidden);
  });
  it("keeps the same key when it is switched off and on again", async () => {
    await save({ enabled: true, reportReviewerIds: ["ben"] });
    const first = db.key!.wrappedKey;
    await save({ enabled: false });
    await save({ enabled: true });
    expect(db.key!.wrappedKey).toBe(first);
  });
  it("is not switched on without somebody active who reviews reports", async () => {
    const refused = { statusCode: 422, code: "BUDDY_REVIEWER_NEEDED", details: { setting: "reportReviewerIds" } };
    await expect(save({ enabled: true })).rejects.toMatchObject(refused);
    expect(db.row).toBeNull();
    // Chosen while it was off, and gone or an outside account since then.
    for (const id of ["gone", "client", "erased"]) {
      store({ reportReviewerIds: [id] }, 2);
      await expect(save({ enabled: true }), id).rejects.toMatchObject(refused);
    }
    store({ reportReviewerIds: ["gone", "ben"] }, 2);
    expect(await codeOf(save({ enabled: true }))).toBe("allowed");
  });
  it("a super admin is a reviewer without being chosen, unless with an outside or inactive account", async () => {
    const boss = { id: "boss", name: "Boss Test", superAdmin: true, accountType: "EMPLOYEE", isAgent: false, status: "ACTIVE", deletedAt: null };
    for (const wrong of [{ accountType: "EXTERNAL" }, { status: "INACTIVE" }]) {
      db.users = [{ ...boss, ...wrong }];
      expect(await codeOf(save({ enabled: true }))).toBe("BUDDY_REVIEWER_NEEDED");
    }
    db.users = [boss];
    expect(await codeOf(save({ enabled: true }))).toBe("allowed");
    expect(await codeOf(save({ reportReviewerIds: [] }))).toBe("allowed");
  });
  it("the last reviewer is not taken away while it is on; a workspace that has none already saves everything else", async () => {
    store({ enabled: true, reportReviewerIds: ["ben"] }, 2);
    await expect(save({ reportReviewerIds: [] })).rejects.toMatchObject({ code: "BUDDY_REVIEWER_NEEDED" });
    expect(await codeOf(save({ reportReviewerIds: ["ana"] }))).toBe("allowed");
    for (const reportReviewerIds of [[], ["gone"]]) {
      store({ enabled: true, reportReviewerIds }, 2);
      expect((await getBuddySettings()).unreadable).toEqual([]);
      expect(await codeOf(save({ stickers: false }))).toBe("allowed");
    }
  });
  it("writes nothing when nothing changed", async () => {
    store({ enabled: true }, 4);
    expect((await save({})).version).toBe(4);
    expect(db.audits).toEqual([]);
  });
  it.each(Object.keys(BUDDY_NOT_READY) as BuddySettingKey[])("refuses to switch on %s, which is not built yet", async (key) => {
    await expect(save({ [key]: true })).rejects.toMatchObject({ statusCode: 409, code: "BUDDY_NOT_READY", details: { setting: key } });
    expect(db.row).toBeNull();
  });
  it("asks the virus scanner before files are switched on, or made larger, and saves nothing when it is not ready", async () => {
    scanner.asked.length = 0;
    await save({ enabled: true, reportReviewerIds: ["ben"], filesEnabled: true, maxFileMb: 40 });
    expect(scanner.asked).toEqual([40]);
    await save({ enabled: true, reportReviewerIds: ["ben"], filesEnabled: true, maxFileMb: 30 });
    expect(scanner.asked).toEqual([40]);
    await save({ enabled: true, reportReviewerIds: ["ben"], filesEnabled: true, maxFileMb: 60 });
    expect(scanner.asked).toEqual([40, 60]);
    scanner.ready = false;
    const { version } = db.row!;
    await expect(save({ enabled: true, reportReviewerIds: ["ben"], filesEnabled: true, maxFileMb: 80 })).rejects.toMatchObject({ code: "BUDDY_SCANNER_NOT_READY" });
    expect(db.row!.version).toBe(version);
    // Switching off never waits for it.
    await save({ enabled: true, reportReviewerIds: ["ben"], filesEnabled: false, maxFileMb: 80 });
    await expect(save({ enabled: true, reportReviewerIds: ["ben"], filesEnabled: true, maxFileMb: 80 })).rejects.toMatchObject({ code: "BUDDY_SCANNER_NOT_READY" });
    scanner.ready = true;
  });
  it("refuses to switch on without the plan, without keys, or with the wrong keys", async () => {
    plan.value.buddyChatEnabled = false;
    await expect(save({ enabled: true })).rejects.toMatchObject({ statusCode: 403, code: "BUDDY_NOT_IN_PLAN" });
    plan.value.buddyChatEnabled = true;
    server.keys = false;
    await expect(save({ enabled: true })).rejects.toMatchObject({ statusCode: 409, code: "BUDDY_KEYS_MISSING" });
    server.keys = true;
    await save({ enabled: true, reportReviewerIds: ["ben"] });
    await save({ enabled: false });
    server.wrong = true;
    await expect(save({ enabled: true })).rejects.toMatchObject({ statusCode: 409, code: "BUDDY_KEYS_WRONG" });
    expect((db.row!.value as BuddySettings).enabled).toBe(false);
  });
  it("switching off never waits for the plan, the keys or a reviewer who left", async () => {
    store({ enabled: true, reportReviewerIds: ["gone"], maxGroupSize: 900 });
    server.keys = false;
    plan.broken = true;
    // It is saved. Only the view that is sent back shows the plan, and that read fails here.
    await expect(save({ enabled: false })).rejects.toThrow("control plane down");
    expect((db.row!.value as BuddySettings).enabled).toBe(false);
    expect(plan.asked).toBe(1);
  });
  it("does not switch on when the plan can't be read", async () => {
    plan.broken = true;
    await expect(save({ enabled: true })).rejects.toThrow("control plane down");
    expect(db.row).toBeNull();
  });
  it("refuses a number above the plan's, but keeps one that was stored before", async () => {
    await expect(save({ maxGroupSize: 300 })).rejects.toMatchObject({ statusCode: 422, code: "BUDDY_ABOVE_PLAN", details: { setting: "maxGroupSize", max: 200 } });
    await expect(save({ maxFileMb: 101 })).rejects.toMatchObject({ code: "BUDDY_ABOVE_PLAN" });
    store({ maxGroupSize: 900 });
    expect(await codeOf(save({ stickers: false }))).toBe("allowed");
    expect(await codeOf(save({ maxGroupSize: 500 }))).toBe("allowed");
  });
  it("names only active people of this workspace, spelt exactly", async () => {
    for (const id of ["gone", "bot", "nobody", "ANA"]) await expect(save({ reportReviewerIds: [id] }), id).rejects.toMatchObject({ statusCode: 422, code: "BUDDY_PERSON_INVALID" });
    expect(await codeOf(save({ reportReviewerIds: ["ana"] }))).toBe("allowed");
  });
  it("answers 409 to the second of two saves", async () => {
    store({}, 3);
    await expect(save({ stickers: false }, 2)).rejects.toMatchObject({ statusCode: 409, code: "BUDDY_SETTINGS_CHANGED" });
    // Somebody saves between the first read and the lock.
    db.beforeLock = () => store({ stickers: false }, 4);
    await expect(save({ readReceipts: false }, 3)).rejects.toMatchObject({ code: "BUDDY_SETTINGS_CHANGED" });
    expect((db.row!.value as BuddySettings).readReceipts).toBe(true);
    expect(db.audits).toEqual([]);
  });
  it("two first saves at once: one wins, the other is told", async () => {
    vi.spyOn(prisma.buddyChatSettings, "create").mockRejectedValueOnce(Object.assign(new Error("duplicate"), { code: "P2002" }));
    await expect(save({ stickers: false })).rejects.toMatchObject({ code: "BUDDY_SETTINGS_CHANGED" });
  });
  it("lost to another transaction is 409, not a fault", async () => {
    vi.spyOn(prisma, "$transaction").mockRejectedValueOnce(Object.assign(new Error("deadlock"), { code: "P2034" }));
    await expect(save({ stickers: false })).rejects.toMatchObject({ statusCode: 409, code: "BUDDY_SETTINGS_BUSY" });
  });
  it("a save puts an unreadable value right", async () => {
    store({}, 2);
    (db.row!.value as Row).retentionDays = 7;
    await saveBuddySettings({ id: "sa" }, { version: 2, settings: { ...BUDDY_DEFAULT_SETTINGS } });
    expect((db.row!.value as BuddySettings).retentionDays).toBe(365);
  });
  it.each([
    ["a missing setting", { settings: { enabled: false } }],
    ["an unknown setting", { settings: { ...BUDDY_DEFAULT_SETTINGS, allowAdminsToRead: true } }],
    ["a group above 1,000", { settings: { ...BUDDY_DEFAULT_SETTINGS, maxGroupSize: 1001 } }],
    ["another time to keep messages", { settings: { ...BUDDY_DEFAULT_SETTINGS, retentionDays: 7 } }],
    ["the same approver twice", { settings: { ...BUDDY_DEFAULT_SETTINGS, investigationApproverIds: ["ana", "ana"] } }],
    ["a site with a page", { settings: { ...BUDDY_DEFAULT_SETTINGS, blockedSites: ["https://example.com/x"] } }],
    ["no version", { settings: BUDDY_DEFAULT_SETTINGS, version: undefined }]
  ])("refuses %s", async (_, body) => {
    await expect(saveBuddySettings({ id: "sa" }, { version: 0, ...body })).rejects.toBeInstanceOf(ZodError);
    expect(db.row).toBeNull();
  });
});

it("every setting has a default, and what is not built yet starts off", () => {
  expect(Object.keys(BUDDY_DEFAULT_SETTINGS).sort()).toEqual([...BUDDY_SETTING_KEYS, ...BUDDY_ALERT_SETTING_KEYS].sort());
  for (const key of Object.keys(BUDDY_NOT_READY) as BuddySettingKey[]) expect(BUDDY_DEFAULT_SETTINGS[key], key).toBe(false);
});

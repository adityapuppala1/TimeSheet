/**
 * Storage phase B (docs/superpowers/specs/2026-12-17-storage-phase-b-design.md): the per-workspace meter,
 * holds against the plan's storage limit, the walk that recounts it, and the 80% / 95% warnings.
 *
 * The control row is an in-memory fake that honours the conditional `updateMany` the service relies on
 * (that one UPDATE ... WHERE is what makes parallel holds safe; the real-database proof is
 * tests/integration/storage-quota.integration.test.ts). The walk itself is phase A's collector, mocked here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatStorageBytes, storageMeterTone, storageWarningLevel } from "@timesheet/shared";
import { runInTenant } from "../helpers/tenant-context.js";

const MB = 1024 * 1024;
const ORG = "0b7c1f7e-5a51-4c39-9a51-6f1f2b7d9c11";

type Row = {
  organizationId: string;
  usedBytes: number;
  scannedBytes: number;
  breakdown: unknown;
  scannedAt: Date | null;
  warnedLevel: number;
};

type NumberWhere = number | { lt?: number; lte?: number; gt?: number };

const state = vi.hoisted(() => ({ row: null as Row | null, limitMb: 1, admins: ["sa-1", "sa-2"], buddyBytes: 0n }));

/** `scannedAt` in a where clause: an exact match, null included (MySQL `IS NULL`). Absent = any. */
function sameScan(row: Row, where: { scannedAt?: Date | null }): boolean {
  if (!("scannedAt" in where)) return true;
  return (row.scannedAt?.getTime() ?? null) === (where.scannedAt?.getTime() ?? null);
}

function matches(value: number, where: NumberWhere | undefined): boolean {
  if (where === undefined) return true;
  if (typeof where === "number") return value === where;
  if (where.lt !== undefined && value >= where.lt) return false;
  if (where.lte !== undefined && value > where.lte) return false;
  if (where.gt !== undefined && value <= where.gt) return false;
  return true;
}

function apply(row: Row, data: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(data)) {
    const current = row[key as keyof Row] as number;
    if (value && typeof value === "object" && "increment" in value) (row as Record<string, unknown>)[key] = current + (value as { increment: number }).increment;
    else if (value && typeof value === "object" && "decrement" in value) (row as Record<string, unknown>)[key] = current - (value as { decrement: number }).decrement;
    else (row as Record<string, unknown>)[key] = value;
  }
}

const control = vi.hoisted(() => ({
  orgStorageUsage: {
    findUnique: vi.fn(),
    createMany: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn()
  }
}));
vi.mock("../../src/config/control-prisma.js", () => ({ controlPrisma: control }));

const getPlanningQuota = vi.hoisted(() => vi.fn());
vi.mock("../../src/services/plan-limits.service.js", () => ({
  getPlanningQuota,
  effectiveTier: (org: { planTier: string; trialTier: string | null; trialEndsAt: Date | null }) =>
    org.trialTier && org.trialEndsAt && org.trialEndsAt.getTime() > Date.now() ? org.trialTier : org.planTier
}));

// The bell and the email are both mocked: the dev .env has live SMTP, and nothing here may send mail.
const dispatchInAppToMany = vi.hoisted(() => vi.fn());
const dispatchTransactional = vi.hoisted(() => vi.fn());
vi.mock("../../src/services/notify.service.js", () => ({ dispatchInAppToMany, dispatchTransactional }));
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn(() => Promise.reject(new Error("no mail in this test"))) }));

const collectWorkspaceFiles = vi.hoisted(() => vi.fn());
const readCountedFileRefs = vi.hoisted(() => vi.fn());
vi.mock("../../src/services/backup-files.service.js", () => ({
  collectWorkspaceFiles,
  readCountedFileRefs,
  defaultStorageTrees: () => ({ documents: ["/d"], avatars: "/a", branding: "/b", hr: "/h", face: "/f", staging: "/s" })
}));

/** `$queryRaw`: what Buddy Chat's files take, by their rows. */
const tenantClient = { $queryRaw: async () => [{ held: state.buddyBytes }], user: { findMany: vi.fn(async () => state.admins.map((id) => ({ id, email: `${id}@acme.test` }))) } };

const svc = await import("../../src/services/storage-quota.service.js");

const inOrg = <T>(fn: () => Promise<T>) => runInTenant(tenantClient as never, fn, ORG, "acme");

function files(entries: Array<[string, number]>) {
  return { files: entries.map(([archivePath, bytes]) => ({ archivePath, absolutePath: `/x/${archivePath}`, bytes })), missing: [], skipped: [] };
}

beforeEach(() => {
  state.row = {
    organizationId: ORG,
    usedBytes: 0,
    scannedBytes: 0,
    breakdown: { attachments: 0, hrDocuments: 0, avatars: 0, logo: 0 },
    scannedAt: new Date(),
    warnedLevel: 0
  };
  state.limitMb = 1;
  state.admins = ["sa-1", "sa-2"];
  getPlanningQuota.mockReset().mockImplementation(async () => state.limitMb);
  dispatchInAppToMany.mockReset().mockResolvedValue(2);
  dispatchTransactional.mockReset().mockResolvedValue({ ok: true, status: "SENT" });
  collectWorkspaceFiles.mockReset().mockResolvedValue(files([]));
  readCountedFileRefs.mockReset().mockResolvedValue({ documents: [], avatarUrls: [], logoFile: null, orgDocumentNames: new Set<string>() });
  control.orgStorageUsage.findUnique.mockReset().mockImplementation(async () => (state.row ? { ...state.row } : null));
  control.orgStorageUsage.createMany.mockReset().mockImplementation(async ({ data }: { data: Array<{ organizationId: string }> }) => {
    if (state.row) return { count: 0 };
    state.row = { organizationId: data[0].organizationId, usedBytes: 0, scannedBytes: 0, breakdown: null, scannedAt: null, warnedLevel: 0 };
    return { count: 1 };
  });
  control.orgStorageUsage.update.mockReset().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
    if (!state.row) throw new Error("no row");
    apply(state.row, data);
    return { ...state.row };
  });
  control.orgStorageUsage.updateMany
    .mockReset()
    .mockImplementation(async ({ where, data }: { where: { usedBytes?: NumberWhere; warnedLevel?: NumberWhere; scannedAt?: Date | null }; data: Record<string, unknown> }) => {
      const row = state.row;
      if (!row || !matches(row.usedBytes, where.usedBytes) || !matches(row.warnedLevel, where.warnedLevel) || !sameScan(row, where)) return { count: 0 };
      apply(row, data);
      return { count: 1 };
    });
});

describe("the shared helpers", () => {
  it("names the highest warning reached, and none without a limit", () => {
    expect(storageWarningLevel(79, 100)).toBe(0);
    expect(storageWarningLevel(80, 100)).toBe(80);
    expect(storageWarningLevel(96, 100)).toBe(95);
    expect(storageWarningLevel(150, 100)).toBe(95);
    expect(storageWarningLevel(10, 0)).toBe(0);
  });

  it("paints amber from 80% and red when full or when there is no storage at all", () => {
    expect(storageMeterTone(10, 100)).toBe("ok");
    expect(storageMeterTone(85, 100)).toBe("warning");
    expect(storageMeterTone(100, 100)).toBe("danger");
    expect(storageMeterTone(0, 0)).toBe("danger");
  });

  it("formats bytes in binary units", () => {
    expect(formatStorageBytes(512)).toBe("512 B");
    expect(formatStorageBytes(1536)).toBe("1.5 KB");
    expect(formatStorageBytes(25 * 1024 * MB)).toBe("25 GB");
  });
});

describe("breakdownOf", () => {
  it("sorts every counted file into its tree", () => {
    const breakdown = svc.breakdownOf(
      files([
        [`documents/${ORG}/a.pdf`, 100],
        ["documents-legacy/old.txt", 5],
        [`hr/${ORG}/x.bin`, 40],
        ["avatars/u1/avatar.png", 7],
        ["branding/logo.png", 3]
      ])
    );
    expect(breakdown).toEqual({ attachments: 105, hrDocuments: 40, avatars: 7, logo: 3, buddyFiles: 0 });
  });
});

describe("files of Buddy Chat in the figures", () => {
  it("are shown in whole megabytes, and the sums with them; without any, every byte is shown", async () => {
    const shown = async (buddyFiles: number) => {
      Object.assign(state.row!, { usedBytes: 700 + buddyFiles, scannedBytes: 700, breakdown: { attachments: 700, hrDocuments: 0, avatars: 0, logo: 0, buddyFiles }, scannedAt: new Date() });
      const { usedBytes, sinceCountBytes, breakdown } = await inOrg(() => svc.getWorkspaceStorageUsage());
      return [usedBytes, sinceCountBytes, breakdown.attachments, breakdown.buddyFiles];
    };
    expect(await shown(0)).toEqual([700, 0, 700, 0]);
    expect(await shown(123)).toEqual([MB, MB, 700, MB]);
    expect(await shown(5 * MB + 1)).toEqual([6 * MB, 6 * MB, 700, 6 * MB]);
  });
});

describe("holdWorkspaceStorage", () => {
  it("holds bytes that fit and refuses the first byte past the limit with STORAGE_LIMIT_REACHED", async () => {
    state.row!.usedBytes = MB - 10;
    state.row!.scannedBytes = MB - 10;
    await inOrg(() => svc.holdWorkspaceStorage(10));
    expect(state.row!.usedBytes).toBe(MB);
    await expect(inOrg(() => svc.holdWorkspaceStorage(1))).rejects.toMatchObject({ statusCode: 409, code: "STORAGE_LIMIT_REACHED" });
    expect(state.row!.usedBytes).toBe(MB);
  });

  it("refuses a hold that would cross the limit, and holds nothing for it", async () => {
    state.row!.usedBytes = MB - 5;
    await expect(inOrg(() => svc.holdWorkspaceStorage(6))).rejects.toMatchObject({ code: "STORAGE_LIMIT_REACHED" });
    expect(state.row!.usedBytes).toBe(MB - 5);
  });

  it("refuses everything when the plan allows no storage", async () => {
    state.limitMb = 0;
    await expect(inOrg(() => svc.holdWorkspaceStorage(1))).rejects.toMatchObject({ code: "STORAGE_LIMIT_REACHED" });
  });

  it("gives the bytes back on release (once), and settles to the stored size", async () => {
    const hold = await inOrg(() => svc.holdWorkspaceStorage(1000));
    await hold.settle(400);
    expect(state.row!.usedBytes).toBe(400);
    const second = await inOrg(() => svc.holdWorkspaceStorage(300));
    await second.release();
    await second.release();
    expect(state.row!.usedBytes).toBe(400);
  });

  it("counts a workspace that has never been measured before its first hold, once", async () => {
    state.row = null;
    collectWorkspaceFiles.mockResolvedValue(files([[`documents/${ORG}/a.pdf`, 300]]));
    await inOrg(() => svc.holdWorkspaceStorage(100));
    expect(collectWorkspaceFiles).toHaveBeenCalledTimes(1);
    expect(state.row!.scannedBytes).toBe(300);
    expect(state.row!.usedBytes).toBe(400);
    await inOrg(() => svc.holdWorkspaceStorage(100));
    expect(collectWorkspaceFiles).toHaveBeenCalledTimes(1);
  });

  it("starts a background recount when the last count is older than six hours", async () => {
    state.row!.scannedAt = new Date(Date.now() - svc.STORAGE_RECOUNT_AFTER_MS - 1000);
    await inOrg(() => svc.holdWorkspaceStorage(1));
    await vi.waitFor(() => expect(collectWorkspaceFiles).toHaveBeenCalledTimes(1));
  });
});

describe("recordWorkspaceStorage (the logo: counted, never refused)", () => {
  it("adds bytes even past the limit and never throws", async () => {
    state.row!.usedBytes = 2 * MB;
    await inOrg(() => svc.recordWorkspaceStorage(500));
    expect(state.row!.usedBytes).toBe(2 * MB + 500);
    control.orgStorageUsage.updateMany.mockRejectedValueOnce(new Error("control down"));
    await expect(inOrg(() => svc.recordWorkspaceStorage(1))).resolves.toBeUndefined();
  });
});

describe("recountWorkspaceStorage", () => {
  it("replaces the counted total and keeps bytes accepted while the walk ran", async () => {
    state.row!.usedBytes = 900; // 900 accepted since an older count that said 0
    collectWorkspaceFiles.mockImplementation(async () => {
      state.row!.usedBytes += 50; // an upload accepted mid-walk
      return files([
        [`documents/${ORG}/a.pdf`, 700],
        [`hr/${ORG}/b.bin`, 100]
      ]);
    });
    const usage = await inOrg(() => svc.recountWorkspaceStorage());
    expect(state.row!.scannedBytes).toBe(800);
    expect(state.row!.usedBytes).toBe(850);
    expect(usage).toMatchObject({ usedBytes: 850, limitBytes: MB, sinceCountBytes: 50, breakdown: { attachments: 700, hrDocuments: 100, avatars: 0, logo: 0, buddyFiles: 0 } });
  });

  it("runs one walk at a time per workspace", async () => {
    let finish: () => void = () => undefined;
    collectWorkspaceFiles.mockImplementation(() => new Promise((resolve) => (finish = () => resolve(files([])))));
    const a = inOrg(() => svc.recountWorkspaceStorage());
    const b = inOrg(() => svc.recountWorkspaceStorage());
    await vi.waitFor(() => expect(collectWorkspaceFiles).toHaveBeenCalledTimes(1));
    finish();
    await Promise.all([a, b]);
    expect(collectWorkspaceFiles).toHaveBeenCalledTimes(1);
  });

  it("counts only what live rows name: it hands the collector the workspace's counted references", async () => {
    const refs = { documents: [], avatarUrls: [], logoFile: null, orgDocumentNames: new Set(["kept.pdf"]) };
    readCountedFileRefs.mockResolvedValue(refs);
    await inOrg(() => svc.recountWorkspaceStorage());
    expect(readCountedFileRefs).toHaveBeenCalledWith(tenantClient, ORG);
    expect(collectWorkspaceFiles).toHaveBeenCalledWith(ORG, refs, expect.anything());
  });
});

/*
 * The walks Map is per process. Two API replicas can each start a walk of the same workspace; both read
 * usedBytes U, both find total T, and two relative writes would leave 2T - U. The final write is therefore
 * conditional on scannedAt being what the walk read at its start, and a walk that lost is thrown away.
 */
describe("two replicas recounting the same workspace at once", () => {
  /** What the other replica's walk writes while ours is still collecting. */
  function otherReplicaFinishesDuringOurWalk(total: number) {
    collectWorkspaceFiles.mockImplementation(async () => {
      state.row!.usedBytes = total;
      state.row!.scannedBytes = total;
      state.row!.scannedAt = new Date(Date.now() + 1000);
      return files([[`documents/${ORG}/a.pdf`, total]]);
    });
  }

  it("keeps the first walk's total and discards the second, instead of counting the files twice", async () => {
    state.row!.scannedAt = new Date(Date.now() - svc.STORAGE_RECOUNT_AFTER_MS - 1000);
    otherReplicaFinishesDuringOurWalk(800);
    const usage = await inOrg(() => svc.recountWorkspaceStorage());
    expect(state.row!.usedBytes).toBe(800);
    expect(state.row!.scannedBytes).toBe(800);
    expect(usage.usedBytes).toBe(800);
  });

  it("does the same on the very first count, when both walks read a row that had never been counted", async () => {
    state.row = null;
    otherReplicaFinishesDuringOurWalk(300);
    await inOrg(() => svc.recountWorkspaceStorage());
    expect(state.row!.usedBytes).toBe(300);
    expect(state.row!.scannedBytes).toBe(300);
  });

  it("still writes when nobody else counted in between", async () => {
    state.row = null;
    collectWorkspaceFiles.mockResolvedValue(files([[`documents/${ORG}/a.pdf`, 300]]));
    await inOrg(() => svc.recountWorkspaceStorage());
    expect(state.row).toMatchObject({ usedBytes: 300, scannedBytes: 300 });
    expect(state.row!.scannedAt).toBeInstanceOf(Date);
  });
});

/** Fakes only the timers the recount scheduler uses, so promises and vi.waitFor keep working once restored. */
const fakeTimers = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

async function runScheduledRecount(): Promise<void> {
  await vi.advanceTimersByTimeAsync(svc.STORAGE_DELETE_RECOUNT_DELAY_MS);
  vi.useRealTimers();
}

describe("holdWorkspaceStorage fails open on anything but a full workspace", () => {
  const noHold = async (hold: { settle(n: number): Promise<void>; release(): Promise<void> }) => {
    const before = state.row!.usedBytes;
    await hold.settle(500);
    await hold.release();
    expect(state.row!.usedBytes).toBe(before);
  };

  // Every fail-open schedules a recount: fake timers keep those from firing into a later test.
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    fakeTimers();
  });
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.mocked(console.warn).mockRestore();
  });

  it("allows the upload when the meter cannot be read, logs it, and counts again in the background", async () => {
    control.orgStorageUsage.findUnique.mockRejectedValueOnce(new Error("control down"));
    const hold = await inOrg(() => svc.holdWorkspaceStorage(100));
    await noHold(hold);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("control down"));
    expect(collectWorkspaceFiles).not.toHaveBeenCalled();
    await runScheduledRecount();
    await vi.waitFor(() => expect(collectWorkspaceFiles).toHaveBeenCalledTimes(1));
  });

  it("allows the upload when the plan's limit cannot be read", async () => {
    getPlanningQuota.mockRejectedValueOnce(new Error("tenant lookup failed"));
    await expect(inOrg(() => svc.holdWorkspaceStorage(100))).resolves.toBeDefined();
    expect(state.row!.usedBytes).toBe(0);
  });

  it("allows the upload when the hold's own UPDATE fails", async () => {
    control.orgStorageUsage.updateMany.mockRejectedValueOnce(new Error("deadlock"));
    await expect(inOrg(() => svc.holdWorkspaceStorage(100))).resolves.toBeDefined();
  });

  it("still refuses a full workspace", async () => {
    state.row!.usedBytes = MB;
    await expect(inOrg(() => svc.holdWorkspaceStorage(1))).rejects.toMatchObject({ code: "STORAGE_LIMIT_REACHED" });
  });

  it("does not retry the first full count inside every request once it has failed", async () => {
    state.row = null;
    collectWorkspaceFiles.mockRejectedValueOnce(new Error("disk unreadable"));
    await expect(inOrg(() => svc.holdWorkspaceStorage(100))).resolves.toBeDefined();
    expect(collectWorkspaceFiles).toHaveBeenCalledTimes(1);
    await expect(inOrg(() => svc.holdWorkspaceStorage(100))).resolves.toBeDefined();
    expect(collectWorkspaceFiles).toHaveBeenCalledTimes(1);
    // The background recount (one, however many requests asked for it) measures the workspace.
    collectWorkspaceFiles.mockResolvedValue(files([[`documents/${ORG}/a.pdf`, 300]]));
    await runScheduledRecount();
    await vi.waitFor(() => expect(state.row!.scannedAt).toBeInstanceOf(Date));
    expect(collectWorkspaceFiles).toHaveBeenCalledTimes(2);
    await inOrg(() => svc.holdWorkspaceStorage(100));
    expect(state.row!.usedBytes).toBe(400);
  });
});

describe("a delete gives the space back promptly", () => {
  beforeEach(() => fakeTimers());
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("recounts once, shortly after a burst of deletes, and the freed bytes leave the total", async () => {
    state.row!.usedBytes = 900;
    state.row!.scannedBytes = 900;
    collectWorkspaceFiles.mockResolvedValue(files([[`documents/${ORG}/kept.pdf`, 100]]));
    await inOrg(async () => {
      svc.scheduleWorkspaceRecount();
      svc.scheduleWorkspaceRecount();
    });
    expect(collectWorkspaceFiles).not.toHaveBeenCalled();
    await runScheduledRecount();
    await vi.waitFor(() => expect(state.row!.usedBytes).toBe(100));
    expect(collectWorkspaceFiles).toHaveBeenCalledTimes(1);
  });

  it("does nothing outside a workspace", () => {
    expect(() => svc.scheduleWorkspaceRecount()).not.toThrow();
  });
});

describe("warnings", () => {
  it("warns the super admins once when 80% is crossed, again at 95%, never twice for one crossing", async () => {
    state.row!.usedBytes = Math.floor(0.79 * MB);
    await inOrg(() => svc.holdWorkspaceStorage(0.02 * MB));
    expect(dispatchInAppToMany).toHaveBeenCalledTimes(1);
    expect(dispatchInAppToMany.mock.calls[0][0]).toMatchObject({ userIds: ["sa-1", "sa-2"], category: "storage.warning" });
    expect(dispatchInAppToMany.mock.calls[0][0].title).toMatch(/80%/);
    await inOrg(() => svc.holdWorkspaceStorage(10));
    expect(dispatchInAppToMany).toHaveBeenCalledTimes(1);
    await inOrg(() => svc.holdWorkspaceStorage(0.15 * MB));
    expect(dispatchInAppToMany).toHaveBeenCalledTimes(2);
    expect(dispatchInAppToMany.mock.calls[1][0].title).toMatch(/95%/);
  });

  it("also emails the super admins, once per crossing, through the storage.warning template and never to the audit BCC", async () => {
    state.row!.usedBytes = Math.floor(0.79 * MB);
    await inOrg(() => svc.holdWorkspaceStorage(0.02 * MB));
    await inOrg(() => svc.holdWorkspaceStorage(10));
    await vi.waitFor(() => expect(dispatchTransactional).toHaveBeenCalledTimes(1));
    const mail = dispatchTransactional.mock.calls[0][0];
    expect(mail).toMatchObject({ to: "sa-1@acme.test,sa-2@acme.test", templateKey: "storage.warning", skipBcc: true, vars: { level: 80 } });
    expect(mail.vars.used).toMatch(/KB|MB/);
    expect(mail.vars.limit).toBe("1 MB");
    expect(mail.fallback.subject).toBe("File storage is 80% full");
    expect(mail.fallback.html).toContain("/app/settings?tab=storage");
    await inOrg(() => svc.holdWorkspaceStorage(0.15 * MB));
    await vi.waitFor(() => expect(dispatchTransactional).toHaveBeenCalledTimes(2));
    expect(dispatchTransactional.mock.calls[1][0].vars.level).toBe(95);
  });

  it("sends the email even when the in-app notice cannot be written, and sends nothing when there is no super admin", async () => {
    dispatchInAppToMany.mockRejectedValue(new Error("tenant down"));
    state.row!.usedBytes = Math.floor(0.85 * MB);
    await inOrg(() => svc.evaluateStorageWarnings(MB, false));
    await vi.waitFor(() => expect(dispatchTransactional).toHaveBeenCalledTimes(1));
    state.admins = [];
    state.row!.usedBytes = Math.floor(0.96 * MB);
    await inOrg(() => svc.evaluateStorageWarnings(MB, false));
    expect(dispatchTransactional).toHaveBeenCalledTimes(1);
  });

  it("sends one warning when two uploads race over the line", async () => {
    state.row!.usedBytes = Math.floor(0.85 * MB);
    await Promise.all([inOrg(() => svc.evaluateStorageWarnings(MB, false)), inOrg(() => svc.evaluateStorageWarnings(MB, false))]);
    expect(dispatchInAppToMany).toHaveBeenCalledTimes(1);
  });

  it("re-arms after a recount finds usage lower, so the next crossing warns again", async () => {
    state.row!.usedBytes = Math.floor(0.9 * MB);
    await inOrg(() => svc.evaluateStorageWarnings(MB, false));
    expect(state.row!.warnedLevel).toBe(80);
    collectWorkspaceFiles.mockResolvedValue(files([[`documents/${ORG}/a.pdf`, 0.1 * MB]]));
    state.row!.usedBytes = 0;
    await inOrg(() => svc.recountWorkspaceStorage());
    expect(state.row!.warnedLevel).toBe(0);
    await inOrg(() => svc.holdWorkspaceStorage(0.75 * MB));
    expect(dispatchInAppToMany).toHaveBeenCalledTimes(2);
  });

  it("never fails an upload because a warning could not be written or mailed", async () => {
    dispatchInAppToMany.mockRejectedValue(new Error("tenant down"));
    dispatchTransactional.mockRejectedValue(new Error("smtp down"));
    state.row!.usedBytes = Math.floor(0.79 * MB);
    await expect(inOrg(() => svc.holdWorkspaceStorage(0.02 * MB))).resolves.toBeDefined();
  });
});

describe("storageSummaryFor (the console's column)", () => {
  const tiers = { STARTER: 1024, TEAM: 25600, ENTERPRISE: 256000 };

  it("reads the limit from the effective tier, trial and override included", () => {
    const usage = { organizationId: ORG, usedBytes: 5 * MB, scannedAt: new Date("2026-12-17T00:00:00Z") };
    const base = { id: ORG, planTier: "STARTER" as const, trialTier: null, trialEndsAt: null, featureOverrides: null };
    expect(svc.storageSummaryFor(base, usage, tiers)).toEqual({ usedBytes: 5 * MB, limitBytes: 1024 * MB, countedAt: "2026-12-17T00:00:00.000Z" });
    const trial = { ...base, trialTier: "TEAM" as const, trialEndsAt: new Date(Date.now() + 86_400_000) };
    expect(svc.storageSummaryFor(trial, usage, tiers).limitBytes).toBe(25600 * MB);
    expect(svc.storageSummaryFor({ ...base, featureOverrides: { storageLimitMb: 10 } }, usage, tiers).limitBytes).toBe(10 * MB);
    expect(svc.storageSummaryFor(base, undefined, tiers)).toEqual({ usedBytes: null, limitBytes: 1024 * MB, countedAt: null });
  });
});

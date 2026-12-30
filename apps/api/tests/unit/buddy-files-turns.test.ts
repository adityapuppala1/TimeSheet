/** Who comes when in the work on files of Buddy Chat: pictures one at a time on a server, the quick part of every minute before files that are checked again, and those in turns
 *  and for a limited time. Everything around it is a fake. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const row = { draws: 0 };
const waiting = vi.fn(async (): Promise<unknown> => null);
vi.mock("../../src/config/prisma.js", () => ({
  prisma: {
    $executeRaw: vi.fn(async (words: TemplateStringsArray) => {
      row.draws = words.join("?").includes("draws = 0") ? 0 : row.draws + 1;
      return 1;
    }),
    buddyFile: { findUnique: vi.fn(async () => ({ ...row })), findFirst: waiting }
  }
}));
const drawAnew = vi.fn();
vi.mock("../../src/services/buddy/files/picture.js", async (original) => ({ ...(await original<object>()), drawAnew }));
const rescanNext = vi.fn();
vi.mock("../../src/services/buddy/files/rescan.js", () => ({ rescanNext, finishWithdrawing: vi.fn(), withdraw: vi.fn() }));
let inside = "";
vi.mock("../../src/services/buddy/live/workspace.js", () => ({
  lookUpWorkspace: vi.fn(async (orgId: string) => (orgId === "gone" ? null : { orgId })),
  inWorkspace: vi.fn(async ({ orgId }: { orgId: string }, work: () => Promise<unknown>) => {
    inside = orgId;
    return work();
  })
}));
vi.mock("../../src/services/buddy/workspace-key.js", () => ({ usualWorkspaceKey: vi.fn(async () => ({})), getWorkspaceKey: vi.fn() }));
const orgs = vi.fn(() => ["a", "b"]);
vi.mock("../../src/services/buddy/switched-on.js", () => ({ switchedOn: orgs }));
vi.mock("../../src/services/buddy/settings.js", () => ({ readBuddyStored: vi.fn(async () => ({ settings: { enabled: true, filesEnabled: true, maxFileMb: 100 } })), getBuddyPlan: vi.fn(async () => ({ files: true, maxFileMb: 100 })) }));
const checkScanner = vi.fn(async () => ({ scanner: "OK" }));
vi.mock("../../src/services/buddy/files/scanner.js", () => ({ checkScanner, closeDoubted: vi.fn(async () => undefined) }));
vi.mock("../../src/services/buddy/files/group-picture.js", () => ({ putUp: vi.fn(async () => undefined), putUpReady: vi.fn(async () => undefined), dropReplaced: vi.fn(async () => undefined), dropOfEmptyGroups: vi.fn(async () => undefined) }));
vi.mock("../../src/services/buddy/files/send.js", () => ({ sendReady: vi.fn(async () => undefined), trySend: vi.fn() }));
vi.mock("../../src/services/buddy/files/clean.js", () => ({ dropPaused: vi.fn(async () => undefined) }));
vi.mock("../../src/services/buddy/files/store.js", () => ({ dropTemps: vi.fn(async () => undefined), removeStored: vi.fn() }));
vi.mock("../../src/services/buddy/files/rows.js", () => ({ sweepReleased: vi.fn(async () => false), FILE_SELECT: {}, fileNotFound: vi.fn() }));

const { draw } = await import("../../src/services/buddy/files/check.js");
const { mindAll, rescanAll, rescansFinished } = await import("../../src/services/buddy/files/run.js");

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
beforeEach(() => {
  row.draws = 0;
  waiting.mockResolvedValue(null);
  orgs.mockReturnValue(["a", "b"]);
  checkScanner.mockResolvedValue({ scanner: "OK" });
});

describe("a picture", () => {
  const source = { bytes: 1, at: async () => Buffer.alloc(1), all: async function* () { yield Buffer.alloc(1); } };
  const one = (orgId: string) => draw(orgId, { row: { id: orgId }, leaseId: "l", tries: 1 } as never, source as never, "PNG");

  it("is drawn alone on this server, also when they are of different workspaces", async () => {
    let [now, most] = [0, 0];
    drawAnew.mockImplementation(async () => {
      now += 1;
      most = Math.max(most, now);
      await pause(20);
      now -= 1;
      return {};
    });
    await Promise.all(["a", "b", "c", "a"].map(one));
    expect([drawAnew.mock.calls.length, most]).toEqual([4, 1]);
  });
  it("that took the server with it twice is refused without being opened", async () => {
    drawAnew.mockClear();
    drawAnew.mockResolvedValue({});
    // Written down before it begins, and taken back when it ended in any way.
    await one("a");
    expect(row.draws).toBe(0);
    drawAnew.mockImplementationOnce(async () => {
      expect(row.draws).toBe(2);
      throw new Error("broken");
    });
    row.draws = 1;
    await expect(one("a")).rejects.toThrow("broken");
    expect(row.draws).toBe(0);
    drawAnew.mockClear();
    row.draws = 2;
    await expect(one("a")).rejects.toMatchObject({ problem: "PICTURE" });
    expect(drawAnew).not.toHaveBeenCalled();
  });
});

describe("files that are checked again", () => {
  it("are taken from each workspace in turn, and one that fails does not end it", async () => {
    const left: Record<string, number> = { a: 5, b: 2, d: 1 };
    const seen: string[] = [];
    rescanNext.mockImplementation(async ({ orgId }: { orgId: string }) => {
      if (orgId === "c") throw new Error("broken");
      if (left[orgId] === 0) return false;
      left[orgId] -= 1;
      seen.push(orgId);
      return true;
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await rescanAll(["a", "b", "gone", "c", "d"], 5_000);
    expect(seen.join("")).toBe("abdabaaa");
  });
  it("have a limited time for all workspaces together, and the next run goes on where this one stopped", async () => {
    const seen: string[] = [];
    rescanNext.mockImplementation(async ({ orgId }: { orgId: string }) => {
      seen.push(orgId);
      await pause(60);
      return true;
    });
    const began = Date.now();
    await rescanAll(["a", "b", "c"], 150);
    expect(Date.now() - began).toBeLessThan(600);
    const [last] = seen.splice(0).slice(-1);
    await rescanAll(["a", "b", "c"], 50);
    expect(seen[0]).toBe({ a: "b", b: "c", c: "a" }[last]);
  });
  it("wait behind new files, except those in doubt", async () => {
    rescanNext.mockReset().mockResolvedValue(false);
    waiting.mockResolvedValue({ id: "f" });
    await rescanAll(["a"], 100);
    expect(rescanNext.mock.calls[0][1]).toBe(true);
    waiting.mockResolvedValue(null);
    await rescanAll(["a"], 100);
    expect(rescanNext.mock.calls[1][1]).toBe(false);
  });
  it("never keep the quick part waiting: that is done for every workspace first, and in the next minute again", async () => {
    let finish = () => undefined as void;
    checkScanner.mockClear();
    rescanNext.mockReset().mockImplementation(async () => {
      expect(checkScanner.mock.calls.length).toBeGreaterThanOrEqual(2);
      await new Promise<void>((resolve) => (finish = resolve));
      return false;
    });
    await mindAll();
    await vi.waitFor(() => expect(rescanNext).toHaveBeenCalledTimes(1));
    await mindAll();
    expect([checkScanner.mock.calls.length, rescanNext.mock.calls.length]).toEqual([4, 1]);
    finish();
    await vi.waitFor(() => expect(rescanNext).toHaveBeenCalledTimes(2));
    finish();
    await rescansFinished();
    // Not where the scanner is not trusted.
    checkScanner.mockResolvedValue({ scanner: "FAILED" });
    await mindAll();
    await rescansFinished();
    expect(rescanNext).toHaveBeenCalledTimes(2);
    expect(inside).not.toBe("");
  });
});

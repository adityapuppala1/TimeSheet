/**
 * A workspace restored through the platform console (services/platform-backup.service.ts#restoreSnapshot) with Private chat in it: the public keys and waiting copies of the snapshot are gone
 * before anybody can get in, and when that fails the workspace stays closed and the operator reads what to do.
 *
 * The one thing made up is the program `mysql`: what would go to its input is run here over the driver, on the same server.
 */
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { PrismaClient } from "@prisma/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { controlPrisma } from "../../src/config/control-prisma.js";
import { env } from "../../src/config/env.js";
import { resolveActiveOrgBySlug } from "../../src/middleware/tenant.js";
import { mysqlAdapter, runSql } from "../../src/utils/prisma-adapter.js";
import { tenant } from "../helpers/buddy-world.js";
import { claim, closePrivateWorld, freshPrivate, openChat, openPrivateWorld, sendTo, setUp, signIn } from "../helpers/private-world.js";

const seen = vi.hoisted(() => ({ whileClearing: [] as Promise<unknown>[] }));
vi.mock("../../src/services/buddy/private/after-restore.js", async (original) => {
  const real = await original<typeof import("../../src/services/buddy/private/after-restore.js")>();
  return {
    ...real,
    clearAfterRestore: async (until: Date) => {
      const { controlPrisma: control } = await import("../../src/config/control-prisma.js");
      seen.whileClearing.push(control.organization.findUniqueOrThrow({ where: { slug: "restored-private" }, select: { status: true } }));
      await seen.whileClearing.at(-1);
      return real.clearAfterRestore(until);
    }
  };
});
const RESTORE = "mysql-of-this-test";
vi.mock("node:child_process", async (original) => {
  const real = await original<typeof import("node:child_process")>();
  return {
    ...real,
    spawn: (file: string, args: string[], options: object) => {
      if (file !== "mysql-of-this-test") return real.spawn(file, args, options);
      const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stderr: new PassThrough(), kill: () => true });
      const parts: Buffer[] = [];
      child.stdin.on("data", (part: Buffer) => parts.push(part));
      child.stdin.on("end", () => {
        const url = new URL(process.env.DATABASE_URL ?? "");
        url.pathname = `/${args.at(-1)}`;
        runSql(url.toString(), Buffer.concat(parts).toString().split(";\n").filter((one) => one.trim() !== "")).then(
          () => child.emit("close", 0),
          (error: Error) => {
            child.stderr.end(error.message);
            child.emit("close", 1);
          }
        );
      });
      return child;
    }
  };
});
const { restoreSnapshot } = await import("../../src/services/platform-backup.service.js");

const API = path.resolve(import.meta.dirname, "..", "..");
const SLUG = "restored-private";
const FILE = `${SLUG}-2027-01-02T03-04-05-000Z.sql`;
const DATABASE = "tenant_restored_private";
const url = new URL(process.env.DATABASE_URL ?? "");
const SOURCE = url.pathname.slice(1);
url.pathname = `/${DATABASE}`;
const RESTORED = url.toString();
const before = { path: process.env.MYSQL_PATH, root: env.SNAPSHOT_ROOT, base: env.TENANT_DB_PROVISION_BASE_URL };
let folder: string;
let orgId: string;

const forget = async () => {
  await controlPrisma.organization.deleteMany({ where: { slug: SLUG } });
  await runSql(RESTORED, [`DROP DATABASE IF EXISTS \`${DATABASE}\``], { database: false });
};
beforeAll(async () => {
  await openPrivateWorld();
  folder = await mkdtemp(path.join(tmpdir(), "ts-restore-"));
  process.env.MYSQL_PATH = RESTORE;
  env.SNAPSHOT_ROOT = folder;
  env.TENANT_DB_PROVISION_BASE_URL = RESTORED;
  await controlPrisma.platformRetentionSettings.upsert({ where: { id: "global" }, create: { id: "global", snapshotDir: folder, reminderDays: [] }, update: { snapshotDir: folder } });
}, 120_000);
beforeEach(async () => {
  await freshPrivate();
  await forget();
  seen.whileClearing.length = 0;
  orgId = (await controlPrisma.organization.create({ data: { name: "Restored", slug: SLUG, status: "ARCHIVED", planTier: "TEAM", retentionDeletedAt: new Date() } })).id;
});
afterEach(forget);
afterAll(async () => {
  await controlPrisma.platformRetentionSettings.update({ where: { id: "global" }, data: { snapshotDir: null } });
  if (before.path === undefined) delete process.env.MYSQL_PATH;
  else process.env.MYSQL_PATH = before.path;
  env.SNAPSHOT_ROOT = before.root;
  env.TENANT_DB_PROVISION_BASE_URL = before.base;
  await rm(folder, { recursive: true, force: true });
  await closePrivateWorld();
});

/** A dump of these tables as they are now. */
const snapshot = async (tables: readonly string[], more: string[] = []) => {
  const lines = tables.flatMap((name) => [`CREATE TABLE \`${name}\` LIKE \`${SOURCE}\`.\`${name}\``, `INSERT INTO \`${name}\` SELECT * FROM \`${SOURCE}\`.\`${name}\``]);
  await writeFile(path.join(folder, FILE), `${[...lines, ...more].join(";\n")};\n`);
};
const PRIVATE = ["BuddyPrivatePerson", "BuddyPrivateDevice", "BuddyPrivateKey", "BuddyPrivateChat", "BuddyPrivateMessage", "BuddyPrivateItem", "BuddyPrivateEvent"] as const;
const asText = (value: unknown) => JSON.stringify(value, (_, one: unknown) => (typeof one === "bigint" ? String(one) : one));
const rowsOf = async (db: PrismaClient) => {
  const rows: Record<string, string[]> = {};
  for (const name of PRIVATE) rows[name] = ((await db.$queryRawUnsafe(`SELECT * FROM \`${name}\``)) as unknown[]).map(asText).sort();
  return rows;
};
async function inRestored<T>(work: (db: PrismaClient) => Promise<T>): Promise<T> {
  const db = new PrismaClient({ adapter: mysqlAdapter(RESTORED) });
  try {
    return await work(db);
  } finally {
    await db.$disconnect();
  }
}
/** ana and ben, one key given out, two copies waiting. */
async function world() {
  const [ana, ben] = [await setUp(await signIn("ana")), await setUp(await signIn("ben"))];
  const chatId = await openChat(ana, "ben");
  await claim(ana, ben.device).expect(200);
  await sendTo(ana, chatId, [ben]);
  await sendTo(ana, chatId, [ben]);
}
const restore = () => restoreSnapshot(FILE, orgId, SLUG, "ops@timesphere.app");
const org = () => controlPrisma.organization.findUniqueOrThrow({ where: { id: orgId } });
const command = () =>
  new Promise<number | null>((resolve) => {
    spawn(process.execPath, ["--import", "tsx", "scripts/buddy-private-after-restore.ts", `--workspace=${SLUG}`, "--apply"], { cwd: API, env: process.env, stdio: "ignore" }).on("close", resolve);
  });

describe("a workspace restored through the platform console", () => {
  it("has no key and no waiting copy of the day of the snapshot, before anybody can get in, and everything else", async () => {
    await world();
    // One is dated later than now, as a clock or a time zone running ahead does it.
    const last = await tenant.buddyPrivateItem.findFirstOrThrow({ orderBy: { id: "desc" }, select: { id: true } });
    await tenant.buddyPrivateItem.update({ where: { id: last.id }, data: { createdAt: new Date(Date.now() + 14 * 3_600_000) }, select: { id: true } });
    await snapshot(PRIVATE);
    const source = await rowsOf(tenant);
    const result = await restore();
    // Five one-time keys and two fallback keys: one of the six was given out.
    expect(result).toMatchObject({ restored: true, status: "GRACE", privateChat: { keys: 7, copies: 2 } });
    expect(await Promise.all(seen.whileClearing)).toEqual([{ status: "ARCHIVED" }]);

    const after = await inRestored(rowsOf);
    expect(after.BuddyPrivateItem).toEqual([]);
    // The name of the one that was given out stays, so that it can't come back.
    expect(after.BuddyPrivateKey).toEqual(source.BuddyPrivateKey.filter((row) => (JSON.parse(row) as { value: string }).value === ""));
    expect(after.BuddyPrivateKey).toHaveLength(1);
    for (const name of PRIVATE.filter((one) => !["BuddyPrivateKey", "BuddyPrivateItem", "BuddyPrivateEvent"].includes(one))) expect(after[name], name).toEqual(source[name]);
    // It is written down, so that a message lost with the backup can still be reported.
    const [told, others] = [true, false].map((yes) => after.BuddyPrivateEvent.filter((row) => row.includes('"RESTORED"') === yes));
    expect(others).toEqual(source.BuddyPrivateEvent);
    expect(told).toHaveLength(1);
    const { userId, at } = JSON.parse(told[0]) as { userId: string; at: string };
    expect(userId).toBe("");
    expect(Math.abs(Date.now() - Date.parse(at))).toBeLessThan(120_000);
    // Another workspace on the same server loses nothing.
    expect(await rowsOf(tenant)).toEqual(source);
  }, 120_000);

  it("stays closed when that fails, says what to do, and doing it is enough", async () => {
    await world();
    await snapshot(PRIVATE, ["CREATE TRIGGER no_deleting BEFORE DELETE ON `BuddyPrivateItem` FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'The disk is full'"]);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const words = `npm run buddy:private-after-restore -w apps/api -- --workspace=${SLUG} --apply`;
    await expect(restore()).rejects.toMatchObject({ statusCode: 502, code: "PRIVATE_CHAT_CLEANUP_FAILED", message: expect.stringContaining(words) });
    expect(error.mock.calls.flat().join(" ")).toContain(words);
    error.mockRestore();
    expect(await org()).toMatchObject({ status: "ARCHIVED", retentionDeletedAt: null, retentionHold: true, suspendedReason: expect.stringContaining(words) });
    await expect(resolveActiveOrgBySlug(SLUG)).rejects.toThrow();
    // Never a second restore over it.
    await expect(restore()).rejects.toMatchObject({ statusCode: 409 });

    await runSql(RESTORED, ["DROP TRIGGER no_deleting"]);
    expect(await command()).toBe(0);
    const after = await inRestored(rowsOf);
    expect([after.BuddyPrivateKey.length, after.BuddyPrivateItem.length]).toEqual([1, 0]);
  }, 120_000);

  it("from before there was Private chat is restored as before", async () => {
    await snapshot(["Role"]);
    expect(await restore()).toMatchObject({ status: "GRACE", privateChat: { keys: 0, copies: 0 } });
    expect(seen.whileClearing).toEqual([]);
    expect((await org()).suspendedReason).toBe(`Restored from snapshot ${FILE}.`);
  }, 60_000);
});

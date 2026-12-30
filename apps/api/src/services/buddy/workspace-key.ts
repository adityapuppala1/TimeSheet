/**
 * The workspace's own Buddy Chat key: made when Buddy Chat is first switched on, kept wrapped by the server's master key, and never
 * replaced here (every chat key hangs on it). `buddy:rekey` moves it onto a new master key.
 */
import type { Prisma } from "@prisma/client";
import type { BuddyKeysState } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { BuddyKey, buddyKeysConfigured, buddyWrapVersion, getBuddyKeyRing, openWorkspaceKey, rewrapWorkspaceKey, sealWorkspaceKey, type BuddyKeyRing, type BuddyWorkspaceKeyInUse } from "../../utils/buddy-crypto.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { isUniqueViolation } from "../../utils/unique-index.js";
import { together } from "./shared-read.js";

const FIRST_VERSION = 1;
/** Named here: the client leaves the key out of every other read (TENANT_CLIENT_OMIT). */
const WITH_KEY = { version: true, wrappedKey: true } as const;
const newest = (db: Prisma.TransactionClient) => db.buddyWorkspaceKey.findFirst({ orderBy: { version: "desc" }, select: WITH_KEY });

/** 409 BUDDY_KEY_NOT_MADE while Buddy Chat was never switched on. */
export async function getWorkspaceKey(orgId: string, ring: BuddyKeyRing = getBuddyKeyRing()): Promise<BuddyWorkspaceKeyInUse> {
  const row = await newest(prisma);
  if (!row) throw new AppError(409, "Buddy Chat was never switched on for this workspace.", { code: "BUDDY_KEY_NOT_MADE" });
  return { version: row.version, key: openWorkspaceKey(row.wrappedKey, { orgId, version: row.version }, ring) };
}

/** Makes the key when there is none, and proves that this server can open it. Of two at once, the first one stored counts. */
export async function ensureWorkspaceKey(orgId: string, ring: BuddyKeyRing = getBuddyKeyRing()): Promise<BuddyWorkspaceKeyInUse> {
  if (!(await newest(prisma))) {
    const wrappedKey = sealWorkspaceKey(BuddyKey.random(), { orgId, version: FIRST_VERSION }, ring);
    await prisma.buddyWorkspaceKey.create({ data: { version: FIRST_VERSION, wrappedKey }, select: { version: true } }).catch((error: unknown) => {
      if (!isUniqueViolation(error)) throw error;
    });
  }
  return getWorkspaceKey(orgId, ring);
}

/** The codes that mean: this server has keys, but not the ones this workspace's key was made with. */
const WRONG_KEYS = ["BUDDY_DECRYPT_FAILED", "BUDDY_CIPHER_MALFORMED", "BUDDY_KEY_VERSION_UNKNOWN"];
export const isWrongKeys = (error: unknown): boolean => WRONG_KEYS.includes(errorCodeOf(error));

const CHECK_KEPT_MS = 60_000;
const checks = new Map<string, { key: BuddyWorkspaceKeyInUse | null; until: number }>();

/** For a save that has just opened the key, and for tests. */
export const forgetWorkspaceKeyCheck = (orgId: string): boolean => checks.delete(orgId);
/** Tests only. */
export const workspaceKeyChecksKept = (): number => checks.size;

/**
 * The workspace's key as every request uses it, or null: this server can't open it. Kept for a minute: the server's keys change only with
 * a restart, and `buddy:rekey` changes how the stored one is wrapped, not the key. A missing row counts as no: Buddy Chat is on, so
 * there was one. A database that does not answer is an error, not a no, and is not kept.
 */
export async function usualWorkspaceKey(orgId: string, now = Date.now()): Promise<BuddyWorkspaceKeyInUse | null> {
  const known = checks.get(orgId);
  if (known && known.until > now) return known.key;
  let key: BuddyWorkspaceKeyInUse | null = null;
  try {
    key = await together(`key:${orgId}`, () => getWorkspaceKey(orgId));
  } catch (error) {
    if (!isWrongKeys(error) && errorCodeOf(error) !== "BUDDY_KEY_NOT_MADE") throw error;
  }
  // No key stays in memory after its minute, however many workspaces came by.
  for (const [id, { until }] of checks) if (until <= now) checks.delete(id);
  checks.set(orgId, { key, until: now + CHECK_KEPT_MS });
  return key;
}
export const workspaceKeyOpens = async (orgId: string, now = Date.now()): Promise<boolean> => (await usualWorkspaceKey(orgId, now)) !== null;

/** The same for super admins and for the alerts, in one word. It asks nothing about a person. A database that does not answer is an error. */
export async function workspaceKeysState(orgId: string, now = Date.now()): Promise<BuddyKeysState> {
  if (!buddyKeysConfigured()) return "MISSING";
  if (await workspaceKeyOpens(orgId, now)) return "OPEN";
  return (await prisma.buddyWorkspaceKey.count()) > 0 ? "WRONG" : "NOT_MADE";
}

export interface BuddyRekeyReport {
  /** Keys per master version before the run. A key in a form this server can't read stops the run instead. */
  before: Record<number, number>;
  /** On an older master version, or raced by another run. */
  pending: number;
  moved: number;
  /** Every key was opened, so this server has the right master keys for this workspace. */
  opened: number;
}

/** Moves every workspace key onto the active master key. A key that does not open stops the run before anything is written. */
export async function rekeyWorkspaceKeys(orgId: string, options: { apply: boolean }, ring: BuddyKeyRing = getBuddyKeyRing()): Promise<BuddyRekeyReport> {
  const rows = await prisma.buddyWorkspaceKey.findMany({ orderBy: { version: "asc" }, select: WITH_KEY });
  const report: BuddyRekeyReport = { before: {}, pending: 0, moved: 0, opened: 0 };
  const moves = rows.map((row) => {
    // Refuses a key it can't read or open, so from here on it has a version.
    const next = rewrapWorkspaceKey(row.wrappedKey, { orgId, version: row.version }, ring);
    const master = buddyWrapVersion(row.wrappedKey) as number;
    report.before[master] = (report.before[master] ?? 0) + 1;
    report.opened += 1;
    return { row, next };
  });
  for (const { row, next } of moves.filter((m) => m.next !== m.row.wrappedKey)) {
    // Only over the text that was read, so two runs can't write over each other.
    const { count } = options.apply ? await prisma.buddyWorkspaceKey.updateMany({ where: { version: row.version, wrappedKey: row.wrappedKey }, data: { wrappedKey: next } }) : { count: 0 };
    if (count === 1) report.moved += 1;
    else report.pending += 1;
  }
  return report;
}

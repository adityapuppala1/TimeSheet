/**
 * Two tabs refreshing at the same moment must not sign the person out (security audit #17).
 *
 * THE SEQUENCE, as the auditor's probe drove it against the real `refresh()`:
 *   1. tab A presents S0 and rotates it: the row now holds S1, with S0 as the previous secret;
 *   2. tab B presents S0 inside the 30-second grace window — the same cookie, sent a moment later;
 *   3. the old code handed B a FRESH secret S2 and wrote it over S1. If the browser's cookie jar
 *      then ended on A's Set-Cookie (S1) — responses can land in either order, on different pods —
 *      the next refresh presented S1, matched neither the current nor the previous hash, and the
 *      whole session was revoked as a theft.
 *
 * THE FIX: a grace-window replay is given an ACCESS token only. No new secret is minted, nothing is
 * written, and the route sets no cookie — so whatever the jar holds (S1, from A) stays valid.
 */
import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { runInTenant } from "../helpers/tenant-context.js";

vi.mock("../../src/config/control-prisma.js", () => ({ controlPrisma: { orgAuthMethod: { findUnique: vi.fn().mockResolvedValue(null) } } }));
vi.mock("../../src/services/maintenance.service.js", () => ({ isMaintenanceActive: vi.fn().mockResolvedValue(false) }));

const { env } = await import("../../src/config/env.js");
const { refresh } = await import("../../src/services/auth.service.js");
const { signRefreshToken, hashToken, opaqueToken } = await import("../../src/utils/security.js");

const USER = "33333333-3333-4333-8333-333333333333";
const SID = "44444444-4444-4444-8444-444444444444";

/** A session row that really rotates: `update` writes into it, `findUnique` reads it back. */
async function liveSession() {
  const s0 = opaqueToken();
  const row: Record<string, unknown> = {
    id: SID,
    userId: USER,
    refreshHash: await hashToken(s0),
    previousRefreshHash: null,
    refreshRotatedAt: null,
    revokedAt: null,
    createdAt: new Date(),
    lastSeenAt: new Date(),
    expiresAt: new Date(Date.now() + 864e5)
  };
  const client = {
    session: {
      findUnique: vi.fn(async () => ({ ...row })),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => Object.assign(row, data)),
      // The rotation, only while the row is as it was read.
      updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        if (Object.entries(where).some(([key, value]) => row[key] !== value)) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      })
    },
    user: { findUnique: vi.fn(async () => ({ status: "ACTIVE", deletedAt: null })) }
  } as unknown as PrismaClient & { session: Record<"findUnique" | "update" | "updateMany", ReturnType<typeof vi.fn>> };
  return { s0, row, client };
}

const cookie = (secret: string) => `${signRefreshToken(USER, SID, 1, "org-1")}.${secret}`;
const secretOf = (refreshToken: string) => refreshToken.slice(refreshToken.lastIndexOf(".") + 1);

describe("a refresh replayed inside the grace window", () => {
  it("tab A rotates S0 -> S1, tab B replays S0: B gets an access token, and A's S1 keeps working", async () => {
    const { s0, row, client } = await liveSession();
    const inTenant = <T>(fn: () => Promise<T>) => runInTenant(client, fn, "org-1");

    const a = await inTenant(() => refresh(cookie(s0)));
    const s1 = secretOf(a.refreshToken!);
    const writes = () => client.session.update.mock.calls.length + client.session.updateMany.mock.calls.length;
    const writesAfterA = writes();

    const b = await inTenant(() => refresh(cookie(s0)));
    expect(b.accessToken).toEqual(expect.any(String));
    // No new secret for B, so there is nothing for its response to overwrite the jar with…
    expect(b.refreshToken).toBeNull();
    // …and nothing was written over S1.
    expect(writes()).toBe(writesAfterA);

    // The jar ends on A's Set-Cookie. That is now just the current secret.
    const next = await inTenant(() => refresh(cookie(s1)));
    expect(next.refreshToken).toEqual(expect.any(String));
    expect(row.revokedAt).toBeNull();
  });

  it("two tabs at the very same moment: one rotates, the other gets an access token, and nobody is signed out", async () => {
    const { s0, row, client } = await liveSession();
    const inTenant = <T>(fn: () => Promise<T>) => runInTenant(client, fn, "org-1");
    const both = await Promise.all([inTenant(() => refresh(cookie(s0))), inTenant(() => refresh(cookie(s0)))]);
    expect(both.map((b) => b.refreshToken === null).sort()).toEqual([false, true]);
    const next = await inTenant(() => refresh(cookie(secretOf(both.find((b) => b.refreshToken)!.refreshToken!))));
    expect(next.accessToken).toEqual(expect.any(String));
    expect(row.revokedAt).toBeNull();
  });

  it("a refresh begun before this browser signed in again does not put its own secret over the new one", async () => {
    const { s0, row, client } = await liveSession();
    const replaced = await hashToken(opaqueToken());
    client.session.updateMany.mockImplementationOnce(async () => {
      Object.assign(row, { refreshHash: replaced, previousRefreshHash: null, refreshRotatedAt: null });
      return { count: 0 };
    });
    await expect(runInTenant(client, () => refresh(cookie(s0)), "org-1")).rejects.toMatchObject({ statusCode: 401 });
    expect(row).toMatchObject({ refreshHash: replaced, revokedAt: null });
  });

  /** The same browser signed in again `ago` milliseconds ago, in a row from yesterday: a new secret, and `expiresAt` counted from then. */
  async function signedInAgain(ago: number, rememberMe: boolean | null = null) {
    const { s0, row, client } = await liveSession();
    const s1 = opaqueToken();
    const at = Date.now() - ago;
    Object.assign(row, { refreshHash: await hashToken(s1), createdAt: new Date(at - 864e5), expiresAt: new Date(at + (rememberMe ? 30 : env.REFRESH_TOKEN_TTL_DAYS) * 864e5), rememberMe });
    return { s0, s1, row, inTenant: <T>(fn: () => Promise<T>) => runInTenant(client, fn, "org-1") };
  }
  it.each([null, true])("the old secret just after a new sign-in of the same browser: 401, never accepted, and the session goes on (remember me: %s)", async (rememberMe) => {
    const { s0, s1, row, inTenant } = await signedInAgain(5_000, rememberMe);
    await expect(inTenant(() => refresh(cookie(s0)))).rejects.toMatchObject({ statusCode: 401 });
    // A refresh with the new one in between changes nothing about that.
    await inTenant(() => refresh(cookie(s1)));
    await expect(inTenant(() => refresh(cookie(s0)))).rejects.toMatchObject({ statusCode: 401 });
    expect(row.revokedAt).toBeNull();
  });
  it("31 seconds after it, the old secret is theft again", async () => {
    const { s0, row, inTenant } = await signedInAgain(31_000);
    await expect(inTenant(() => refresh(cookie(s0)))).rejects.toMatchObject({ statusCode: 401 });
    expect(row.revokedAt).toBeInstanceOf(Date);
  });
  it("in the first seconds of a row that was not used again, a wrong secret is theft", async () => {
    const { row, client } = await liveSession();
    row.expiresAt = new Date((row.createdAt as Date).getTime() + env.REFRESH_TOKEN_TTL_DAYS * 864e5);
    await expect(runInTenant(client, () => refresh(cookie(opaqueToken())), "org-1")).rejects.toMatchObject({ statusCode: 401 });
    expect(row.revokedAt).toBeInstanceOf(Date);
  });

  it("still treats a replay outside the window as theft and revokes the session", async () => {
    const { s0, row, client } = await liveSession();
    const inTenant = <T>(fn: () => Promise<T>) => runInTenant(client, fn, "org-1");
    await inTenant(() => refresh(cookie(s0)));
    row.refreshRotatedAt = new Date(Date.now() - 60_000);

    await expect(inTenant(() => refresh(cookie(s0)))).rejects.toMatchObject({ statusCode: 401 });
    expect(row.revokedAt).toBeInstanceOf(Date);
  });
});

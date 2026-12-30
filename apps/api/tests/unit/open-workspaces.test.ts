/** middleware/tenant.ts keeps the workspaces that are open for five seconds, and never a refusal. */
import type { Request, Response } from "express";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { findOrg } = vi.hoisted(() => {
  // Not what this computer's .env says: with it, a name under localhost is looked up as a customer's own domain first.
  process.env.ROOT_DOMAIN = "";
  return { findOrg: vi.fn() };
});
vi.mock("../../src/config/control-prisma.js", () => ({ controlPrisma: { organization: { findUnique: findOrg } } }));
vi.mock("../../src/config/prisma.js", () => ({ getTenantClient: async (_id: string, dsn: string) => ({ dsn }) }));

const { notifyControlWrite } = await import("../../src/config/control-change-hook.js");
const { requireTenantContext } = await import("../../src/config/tenant-context.js");
const { openWorkspaces, resolveTenant } = await import("../../src/middleware/tenant.js");
const { encryptSecret } = await import("../../src/utils/encryption.js");
const { signAccessToken } = await import("../../src/utils/security.js");

let rows: Record<string, { status: string; dsn: string }>;
/** One request: which workspace and which database it gets. */
async function come(slug: string, headers: object = {}): Promise<string> {
  let seen = "";
  const next = vi.fn((error?: unknown) => {
    if (!error) seen = `${requireTenantContext().orgId} ${(requireTenantContext().client as unknown as { dsn: string }).dsn}`;
  });
  await resolveTenant({ headers: { host: `${slug}.localhost`, ...headers }, get: () => undefined } as unknown as Request, {} as Response, next);
  const [error] = next.mock.calls[0];
  if (error) throw error as Error;
  return seen;
}

beforeEach(() => {
  openWorkspaces.reset();
  rows = { acme: { status: "ACTIVE", dsn: "db-1" }, globex: { status: "ACTIVE", dsn: "db-2" } };
  findOrg.mockReset().mockImplementation(async ({ where }: { where: { slug: string } }) => {
    const row = rows[where.slug];
    return row ? { id: `id-${where.slug}`, slug: where.slug, status: row.status, database: { encryptedDsn: encryptSecret(row.dsn) } } : null;
  });
});
afterEach(() => {
  vi.useRealTimers();
});

it("an open workspace is looked up once, and each gets its own database", async () => {
  expect([await come("acme"), await come("globex"), await come("acme"), await come("globex")]).toEqual(["id-acme db-1", "id-globex db-2", "id-acme db-1", "id-globex db-2"]);
  expect(findOrg).toHaveBeenCalledTimes(2);
});
it("a change made on this server counts at once, also before it is committed", async () => {
  await come("acme");
  notifyControlWrite();
  // Another request in between still finds it open. That must not be kept.
  await come("acme");
  rows.acme.status = "SUSPENDED";
  await expect(come("acme")).rejects.toMatchObject({ statusCode: 404 });
});
it("a change made on another server counts after five seconds", async () => {
  vi.useFakeTimers();
  await come("acme");
  rows.acme.status = "SUSPENDED";
  vi.advanceTimersByTime(5_000);
  await expect(come("acme")).rejects.toMatchObject({ statusCode: 404 });
});
it("a refusal is worked out for each one who asks, and never kept", async () => {
  rows.acme.status = "SUSPENDED";
  const member = { authorization: `Bearer ${signAccessToken("11111111-1111-4111-8111-111111111111", "session-1", "id-acme")}` };
  const [stranger, insider] = await Promise.allSettled([come("acme"), come("acme", member)]);
  expect((stranger as PromiseRejectedResult).reason).toMatchObject({ statusCode: 404, message: "Unknown workspace." });
  expect((insider as PromiseRejectedResult).reason).not.toMatchObject({ message: "Unknown workspace." });
  rows.acme.status = "ACTIVE";
  expect(await come("acme")).toBe("id-acme db-1");
});
it("a control plane that does not answer opens nothing, and is asked again", async () => {
  findOrg.mockRejectedValueOnce(new Error("away"));
  await expect(come("acme")).rejects.toThrow("away");
  expect(await come("acme")).toBe("id-acme db-1");
});
it("names that are tried out fill nothing", async () => {
  for (const slug of ["a1", "a2", "a3"]) await expect(come(slug)).rejects.toMatchObject({ statusCode: 404 });
  expect(openWorkspaces.size).toBe(0);
});

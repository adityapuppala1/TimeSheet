/** middleware/auth.ts keeps what a ROLE may do for five seconds. Everything about the person is read on every request. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Request, Response } from "express";
import type { PrismaClient } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeTenantClient } from "../helpers/fake-prisma-client.js";
import { runInTenant } from "../helpers/tenant-context.js";

vi.mock("../../src/services/module-access.service.js", async (original) => (await import("../helpers/open-modules.js")).openModules(await original()));
vi.mock("../../src/config/control-prisma.js", () => ({ controlPrisma: { orgAuthMethod: { findUnique: async () => null } } }));
vi.mock("../../src/services/maintenance.service.js", () => ({ isMaintenanceActive: async () => false }));
vi.mock("../../src/services/org-status.service.js", () => ({ getOrgStatus: async () => "ACTIVE" }));

const { requireAuth, rolesKept } = await import("../../src/middleware/auth.js");
const { signAccessToken } = await import("../../src/utils/security.js");

const [USER, SID] = ["33333333-3333-4333-8333-333333333333", "44444444-4444-4444-8444-444444444444"];
type Fake = Record<string, { findUnique: ReturnType<typeof vi.fn> }>;
let client: Fake;
const role = (name: string, ...keys: string[]) => ({ name, permissions: keys.map((key) => ({ permission: { key } })) });
const person = (over: object = {}) => client.user.findUnique.mockResolvedValue({ id: USER, name: "Ada", email: "ada@example.com", status: "ACTIVE", deletedAt: null, roleId: "role-1", accountType: "EMPLOYEE", isAgent: false, mustChangePassword: false, mfaEnabled: true, ...over });

/** One request, as the person requireAuth makes of it. */
async function signIn(org = "org-1", as: Fake = client) {
  const req = { method: "GET", originalUrl: "/api/tickets", baseUrl: "/api", path: "/tickets", headers: { authorization: `Bearer ${signAccessToken(USER, SID, org)}` } } as unknown as Request;
  await runInTenant(as as unknown as PrismaClient, async () => requireAuth(req, {} as Response, () => undefined), org);
  return req.user!;
}
const newClient = (): Fake => ({ ...(createFakeTenantClient() as unknown as Fake), role: { findUnique: vi.fn().mockResolvedValue(role("EMPLOYEE", "tickets.read")) } });

beforeEach(() => {
  rolesKept.reset();
  client = newClient();
  client.session.findUnique.mockResolvedValue({ revokedAt: null, authMethod: "PASSWORD" });
  (client.session as unknown as { update: ReturnType<typeof vi.fn> }).update.mockResolvedValue({});
  person();
});

describe("what a role may do", () => {
  it("is read once for many requests, the person each time", async () => {
    for (let i = 0; i < 3; i++) expect(await signIn()).toMatchObject({ role: "EMPLOYEE", permissions: ["tickets.read"], accountType: "EMPLOYEE" });
    expect(client.role.findUnique).toHaveBeenCalledTimes(1);
    expect(client.user.findUnique).toHaveBeenCalledTimes(3);
    expect(client.session.findUnique).toHaveBeenCalledTimes(3);
  });
  it("is never another workspace's, even when the role has the same id there", async () => {
    await signIn();
    const other = newClient();
    other.session = client.session;
    other.user = client.user;
    other.role.findUnique.mockResolvedValue(role("EMPLOYEE", "tickets.delete"));
    expect((await signIn("org-2", other)).permissions).toEqual(["tickets.delete"]);
    expect((await signIn()).permissions).toEqual(["tickets.read"]);
  });
  it("that could not be read is a fault for this request only", async () => {
    client.role.findUnique.mockRejectedValueOnce(new Error("away"));
    await expect(signIn()).rejects.toThrow("away");
    expect(await signIn()).toMatchObject({ role: "EMPLOYEE" });
  });
  it("lets nobody in when the role is gone", async () => {
    client.role.findUnique.mockResolvedValue(null);
    await expect(signIn()).rejects.toMatchObject({ statusCode: 401 });
    expect(rolesKept.size).toBe(0);
  });
});

describe("with the next request already", () => {
  beforeEach(async () => {
    await signIn();
  });
  it("another role counts", async () => {
    person({ roleId: "role-2" });
    client.role.findUnique.mockResolvedValue(role("EXTERNAL"));
    expect(await signIn()).toMatchObject({ role: "EXTERNAL", permissions: [] });
  });
  it("another kind of account counts", async () => {
    person({ accountType: "EXTERNAL" });
    expect((await signIn()).accountType).toBe("EXTERNAL");
  });
  it.each([
    ["switched off", { status: "INACTIVE" }],
    ["deleted", { deletedAt: new Date() }]
  ])("an account that was %s is out", async (_what, over) => {
    person(over);
    await expect(signIn()).rejects.toMatchObject({ statusCode: 401 });
  });
  it("a session that was ended is out, whatever else is true of the account", async () => {
    client.session.findUnique.mockResolvedValue({ revokedAt: new Date(), authMethod: "PASSWORD" });
    await expect(signIn()).rejects.toMatchObject({ statusCode: 401 });
  });
  it("a password that has to be changed stops the rest", async () => {
    person({ mustChangePassword: true });
    await expect(signIn()).rejects.toMatchObject({ statusCode: 403, code: "PASSWORD_CHANGE_REQUIRED" });
  });
});

it("no code of the running app changes what a role is called or may do", () => {
  const src = join(import.meta.dirname, "../../src");
  const calls = /\b(?:role|permission|rolePermission)\.(?:create|update|upsert|delete)(?:Many)?\(/;
  const statements = /(?:UPDATE|INTO|FROM)\s+[`\\]*(?:Role|Permission|RolePermission)\b/;
  const found = readdirSync(src, { recursive: true, encoding: "utf8" }).filter((file) => {
    if (!file.endsWith(".ts") || file.includes("generated")) return false;
    const code = readFileSync(join(src, file), "utf8");
    return calls.test(code) || statements.test(code);
  });
  // Whoever adds one: call rolesKept.clear() where it writes, and put the file here.
  expect(found).toEqual([]);
});

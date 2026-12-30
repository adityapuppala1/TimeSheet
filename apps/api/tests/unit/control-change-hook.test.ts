/** Writes to the control plane clear what is kept of it on this server (config/control-prisma.ts, config/control-change-hook.ts). */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

type Hook = { $allOperations: (call: { operation: string; args: unknown; query: (args: unknown) => Promise<unknown> }) => Promise<unknown> };
const { extended } = vi.hoisted(() => ({ extended: vi.fn() }));
vi.mock("../../src/generated/control-client/index.js", () => ({
  PrismaClient: class {
    $extends = extended.mockReturnValue({});
  }
}));

const { onControlChange } = await import("../../src/config/control-change-hook.js");
await import("../../src/config/control-prisma.js");
const { query: hooks } = extended.mock.calls[0][0] as { query: Record<string, Hook> };

const SRC = join(import.meta.dirname, "../../src");
const sources = readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".ts") && !file.includes("generated"))
  .map((file) => ({ file, code: readFileSync(join(SRC, file), "utf8") }));

describe("the hook", () => {
  it("covers what a request is let in by: the workspace, its database, its domains and the plans", () => {
    expect(Object.keys(hooks).sort()).toEqual(["orgDatabase", "orgDomain", "organization", "planTierLimit"]);
  });
  it.each(["create", "createMany", "update", "updateMany", "upsert", "delete", "deleteMany", "something new"])("tells of %s before it and again after it, also when it fails", async (operation) => {
    const told: string[] = [];
    onControlChange(() => told.push("told"));
    await hooks.organization.$allOperations({ operation, args: {}, query: async () => told.push("written") });
    expect(told).toEqual(["told", "written", "told"]);
    await expect(hooks.organization.$allOperations({ operation, args: {}, query: () => Promise.reject(new Error("away")) })).rejects.toThrow("away");
    expect(told).toHaveLength(5);
  });
  it.each(["findUnique", "findFirst", "findMany", "count", "aggregate", "groupBy", "findUniqueOrThrow", "findFirstOrThrow"])("says nothing of %s", async (operation) => {
    const told = vi.fn();
    onControlChange(told);
    expect(await hooks.organization.$allOperations({ operation, args: {}, query: async () => "row" })).toBe("row");
    expect(told).not.toHaveBeenCalled();
  });
});

describe("no way around it", () => {
  it("nobody changes these tables with a statement of their own", () => {
    const statement = /(?:UPDATE|INTO|DELETE\s+FROM|TABLE)\s+[`\\]*(?:Organization|OrgDatabase|OrgDomain|PlanTierLimit)\b(?!\.)/i;
    expect(sources.filter(({ code }) => statement.test(code)).map(({ file }) => file)).toEqual([]);
  });
  it("nobody else opens a client to it, but four services that connect to the database SERVER: to create, drop and measure databases", () => {
    const own = sources.filter(({ code }) => /generated\/control-client/.test(code) && /new\s+(?:PrismaClient|ControlPrismaClient)\b/.test(code)).map(({ file }) => file.replaceAll("\\", "/"));
    expect(own.sort()).toEqual(["config/control-prisma.ts", "services/backup.service.ts", "services/platform-backup.service.ts", "services/retention.service.ts", "services/tenant-db-metrics.service.ts"]);
  });
});

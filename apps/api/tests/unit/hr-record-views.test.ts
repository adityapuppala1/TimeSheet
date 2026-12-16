/**
 * HRMS known-gap fix A2: opening a person's HR profile, a candidate's details or an exit record writes ONE "opened" row per
 * viewer, record and hour (services/hr-access-report/record-views.ts). Pinned: the three actions and their id-only metadata;
 * the hour's de-duplication (per viewer, per record, per area, across "replicas" through the shared counter) and a new row
 * after the hour; no row for a person opening their own record; a failed write gives the claim back and fails the request;
 * an unreachable counter still writes the row. The route wiring is pinned by hr-record-views-routes in this file's last
 * block (source scan). Invented ids only.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { accessLogWorld } from "../helpers/access-log-world.js";

const world = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("../../src/config/prisma.js", () => ({
  prisma: new Proxy({}, { get: (_t, key) => (world.client as Record<string | symbol, unknown>)[key] })
}));

const w = accessLogWorld();
world.client = w.client;

const { recordHrRecordView, hrRecordViewKey } = await import("../../src/services/hr-access-report/record-views.js");
const { setHrRateLimitCounterBackend, hrMemoryCounterBackend } = await import("../../src/services/hr-rate-limit-counter.js");
const { tenantContext } = await import("../../src/config/tenant-context.js");

const HR = { id: "hr-1", ip: "198.51.100.4" };
const T0 = new Date("2026-12-16T09:00:00.000Z");
const later = (ms: number) => new Date(T0.getTime() + ms);
const inOrg = <T>(orgId: string, fn: () => Promise<T>) => tenantContext.run({ orgId, orgSlug: orgId, client: {} as never }, fn);

beforeEach(() => {
  w.reset();
  setHrRateLimitCounterBackend("memory");
});
afterEach(() => setHrRateLimitCounterBackend("memory"));

describe("what is written", () => {
  it("one id-only row per area, with the viewer's IP", async () => {
    await recordHrRecordView(HR, { area: "profile", subjectUserId: "asha" }, T0);
    await recordHrRecordView(HR, { area: "pre_joiner", preJoinerId: "pj-1" }, T0);
    await recordHrRecordView(HR, { area: "exit", exitId: "exit-1", subjectUserId: "ravi", interview: true }, T0);
    expect(w.state.audit.map((r) => [r.action, r.entity, r.entityId, r.metadata, r.actorId, r.ipAddress])).toEqual([
      ["hr.profile_viewed", "EmployeeProfile", "asha", { subjectUserId: "asha" }, "hr-1", "198.51.100.4"],
      ["hr.pre_joiner_viewed", "HrPreJoiner", "pj-1", { preJoinerId: "pj-1" }, "hr-1", "198.51.100.4"],
      ["hr.exit_viewed", "HrExit", "exit-1", { exitId: "exit-1", subjectUserId: "ravi", interview: true }, "hr-1", "198.51.100.4"]
    ]);
  });

  it("no row when a person opens their own record (ids compare case-insensitively)", async () => {
    await recordHrRecordView({ id: "ASHA" }, { area: "profile", subjectUserId: "asha" }, T0);
    await recordHrRecordView({ id: "asha" }, { area: "exit", exitId: "exit-a", subjectUserId: "asha", interview: false }, T0);
    expect(w.state.audit).toEqual([]);
  });
});

describe("one row per viewer, record and hour", () => {
  it("de-duplicates inside the hour, and writes again once the hour has passed", async () => {
    for (const at of [0, 1000, 30 * 60_000, 60 * 60_000 - 1]) await recordHrRecordView(HR, { area: "profile", subjectUserId: "asha" }, later(at));
    expect(w.state.audit).toHaveLength(1);
    await recordHrRecordView(HR, { area: "profile", subjectUserId: "asha" }, later(60 * 60_000));
    expect(w.state.audit).toHaveLength(2);
  });

  it("another viewer, another record, another area or another workspace is its own row", async () => {
    await recordHrRecordView(HR, { area: "profile", subjectUserId: "asha" }, T0);
    await recordHrRecordView({ id: "hr-2" }, { area: "profile", subjectUserId: "asha" }, T0);
    await recordHrRecordView(HR, { area: "profile", subjectUserId: "ravi" }, T0);
    await recordHrRecordView(HR, { area: "exit", exitId: "asha", subjectUserId: "asha", interview: false }, T0);
    await inOrg("org-2", () => recordHrRecordView(HR, { area: "profile", subjectUserId: "asha" }, T0));
    expect(w.state.audit).toHaveLength(5);
    await expect(inOrg("org-2", async () => hrRecordViewKey("HR-1", { area: "profile", subjectUserId: "ASHA" }))).resolves.toBe("hr-view:org-2:profile:hr-1:asha");
  });
});

describe("failures", () => {
  it("a failed write fails the open and gives the claim back, so the next open records it", async () => {
    const create = w.client.auditLog.create;
    w.client.auditLog.create = async () => {
      throw new Error("db down");
    };
    await expect(recordHrRecordView(HR, { area: "profile", subjectUserId: "asha" }, T0)).rejects.toThrow("db down");
    w.client.auditLog.create = create;
    await recordHrRecordView(HR, { area: "profile", subjectUserId: "asha" }, later(1000));
    expect(w.state.audit).toHaveLength(1);
  });

  it("a failed write leaves no dedupe marker even when the counter could not be reset: the next open writes the row", async () => {
    setHrRateLimitCounterBackend({
      ...hrMemoryCounterBackend,
      reset: async () => {
        throw Object.assign(new Error("x"), { code: "ECONNREFUSED" });
      }
    });
    const create = w.client.auditLog.create;
    w.client.auditLog.create = async () => {
      throw new Error("db down");
    };
    await expect(recordHrRecordView(HR, { area: "profile", subjectUserId: "asha" }, T0)).rejects.toThrow("db down");
    w.client.auditLog.create = create;
    await recordHrRecordView(HR, { area: "profile", subjectUserId: "asha" }, later(1000));
    expect(w.state.audit).toHaveLength(1);
    // And once written, the hour's de-duplication holds.
    await recordHrRecordView(HR, { area: "profile", subjectUserId: "asha" }, later(2000));
    expect(w.state.audit).toHaveLength(1);
  });

  it("an unreachable counter still writes the row (a duplicate beats a missing one), with a warning and no ids", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    setHrRateLimitCounterBackend({
      ...hrMemoryCounterBackend,
      increment: async () => {
        throw Object.assign(new Error("x"), { code: "ECONNREFUSED" });
      }
    });
    await recordHrRecordView(HR, { area: "profile", subjectUserId: "asha" }, T0);
    await recordHrRecordView(HR, { area: "profile", subjectUserId: "asha" }, T0);
    expect(w.state.audit).toHaveLength(2);
    expect(warn.mock.calls.map((c) => String(c[0])).join("\n")).not.toMatch(/asha|hr-1/);
  });
});

describe("the routes record the open from the LOADED row, after the read and before the answer", () => {
  const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../src/controllers");
  const read = (f: string) => readFileSync(path.join(SRC, f), "utf8");

  it("the person page, the candidate's details and the exit record each await recordHrRecordView with the view's own ids", () => {
    expect(read("hr-profile.controller.ts")).toMatch(/const view = await getHrProfileView\(actorOf\(req\), personOf\(req\), "hr"\);\s*await recordHrRecordView\(actorOf\(req\), \{ area: "profile", subjectUserId: view\.userId \}\);\s*res\.json\(view\);/);
    expect(read("hr-pre-joiners.controller.ts")).toMatch(/const view = await getHrPreJoiner\(hrActorOf\(req\), preJoinerIdOf\(req\)\);\s*await recordHrRecordView\(hrActorOf\(req\), \{ area: "pre_joiner", preJoinerId: view\.id \}\);\s*res\.json\(view\);/);
    expect(read("hr-exits.controller.ts")).toMatch(
      /const view = await getHrExit\(hrActorOf\(req\), exitOf\(req\)\);\s*await recordHrRecordView\(hrActorOf\(req\), \{ area: "exit", exitId: view\.id, subjectUserId: view\.subject\.id, interview: view\.interview !== null \}\);\s*res\.json\(view\);/
    );
  });
});

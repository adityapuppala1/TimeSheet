/**
 * HRMS known-gap fix A5: the data access log's keep period (services/hr-access-report/access-log-retention.ts) against the
 * in-memory AuditLog that EVALUATES its where (tests/helpers/access-log-world.ts). Pinned: only the access log's own actions
 * older than the cutoff go, NEVER another audit row (an old login, an old hr.settings_updated, an old hr.probation_* row);
 * the keep period comes from the settings (default 7 when unsaved or out of range); a dry run counts and deletes nothing; a
 * run that deleted rows leaves one system hr.access_log_pruned row (and a run that deleted none leaves none); the cutoff is
 * the same instant N calendar years back. The worker's per-org run also sweeps expired limiter counters. Invented data.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { accessLogWorld } from "../helpers/access-log-world.js";

const world = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("../../src/config/prisma.js", () => ({
  prisma: new Proxy({}, { get: (_t, key) => (world.client as Record<string | symbol, unknown>)[key] })
}));

const w = accessLogWorld();
world.client = w.client;

const { pruneHrAccessLog, hrAccessLogCutoff } = await import("../../src/services/hr-access-report/access-log-retention.js");
const { HR_ACCESS_LOG_ACTIONS } = await import("../../src/utils/hr-audit-visibility.js");
const { runHrAccessLogRetentionForOrg } = await import("../../src/workers/hr-access-log-retention.worker.js");
const { hrRateLimitCounter, setHrRateLimitCounterBackend } = await import("../../src/services/hr-rate-limit-counter.js");
const { tenantContext } = await import("../../src/config/tenant-context.js");

const NOW = new Date("2026-12-16T03:25:00.000Z");
const yearsAgo = (years: number, plusMs = 0) => new Date(Date.UTC(2026 - years, 11, 16, 3, 25) + plusMs);

beforeEach(() => {
  w.reset();
  setHrRateLimitCounterBackend("memory");
});

function seed() {
  // Expired access log rows (one of each kind, a millisecond past 7 years).
  for (const action of ["hr.profile_revealed", "hr.document_viewed", "hr.payroll_sensitive_exported", "hr.exit_viewed", "hr.access_log_viewed"]) {
    w.add({ action, id: `old-${action}`, createdAt: yearsAgo(7, -1), metadata: { subjectUserId: "asha" } });
  }
  // Exactly at the cutoff: kept (strictly older goes).
  w.add({ action: "hr.profile_revealed", id: "at-cutoff", createdAt: yearsAgo(7) });
  // Recent access rows: kept.
  w.add({ action: "hr.profile_viewed", id: "recent", createdAt: yearsAgo(1) });
  // Ancient rows that are NOT access log rows: never touched.
  for (const action of ["login", "hr.settings_updated", "hr.probation_confirmed", "hr.policy_viewed", "hr.retention_previewed", "user.updated"]) {
    w.add({ action, id: `keep-${action}`, createdAt: yearsAgo(20) });
  }
}

describe("pruneHrAccessLog", () => {
  it("deletes only the access log's own actions older than the keep period (default 7 years), and notes it once", async () => {
    seed();
    const result = await pruneHrAccessLog(NOW);
    expect(result).toMatchObject({ years: 7, rows: 5, dryRun: false });
    expect(result.cutoff).toEqual(yearsAgo(7));
    const ids = w.state.audit.map((r) => r.id);
    for (const action of ["login", "hr.settings_updated", "hr.probation_confirmed", "hr.policy_viewed", "hr.retention_previewed", "user.updated"]) expect(ids).toContain(`keep-${action}`);
    expect(ids).toContain("at-cutoff");
    expect(ids).toContain("recent");
    expect(ids.filter((id) => id.startsWith("old-"))).toEqual([]);
    // Every delete was scoped to the allowlist AND the cutoff.
    for (const where of w.state.reads) expect(JSON.stringify(where)).toContain(JSON.stringify({ action: { in: [...HR_ACCESS_LOG_ACTIONS] } }));
    const note = w.state.audit.filter((r) => r.action === "hr.access_log_pruned");
    expect(note).toHaveLength(1);
    expect(note[0]).toMatchObject({ actorId: null, actorType: "SYSTEM", actorLabel: "hr-access-log-retention", entity: "HrAccessLog", metadata: { rows: 5, to: "2019-12-16" } });
    // A second run has nothing to do and writes no note.
    expect((await pruneHrAccessLog(NOW)).rows).toBe(0);
    expect(w.state.audit.filter((r) => r.action === "hr.access_log_pruned")).toHaveLength(1);
  });

  it("the batch select carries no ORDER BY (every expired row goes, so a sort over the expired set buys nothing)", async () => {
    seed();
    const spy = vi.spyOn(w.client.auditLog, "findMany");
    await pruneHrAccessLog(NOW);
    expect(spy).toHaveBeenCalled();
    for (const [args] of spy.mock.calls) expect(args).not.toHaveProperty("orderBy");
    spy.mockRestore();
  });

  it("a dry run counts the same rows and deletes nothing", async () => {
    seed();
    const before = w.state.audit.length;
    expect(await pruneHrAccessLog(NOW, { dryRun: true })).toMatchObject({ rows: 5, dryRun: true });
    expect(w.state.audit).toHaveLength(before);
  });

  it("follows the setting; an unreadable value is the default", async () => {
    seed();
    w.state.settings = { accessLogRetentionYears: 1 };
    expect(await pruneHrAccessLog(NOW, { dryRun: true })).toMatchObject({ years: 1, rows: 6 });
    for (const bad of [0, 99, "3", null]) {
      w.state.settings = { accessLogRetentionYears: bad };
      expect((await pruneHrAccessLog(NOW, { dryRun: true })).years, String(bad)).toBe(7);
    }
  });
});

describe("the cutoff", () => {
  it("is the same instant N calendar years back; 29 February falls back to 28 February", () => {
    expect(hrAccessLogCutoff(new Date("2026-12-16T03:25:00.000Z"), 7).toISOString()).toBe("2019-12-16T03:25:00.000Z");
    expect(hrAccessLogCutoff(new Date("2028-02-29T10:00:00.000Z"), 1).toISOString()).toBe("2027-02-28T10:00:00.000Z");
  });
});

describe("the worker's per-org run", () => {
  it("prunes the log and sweeps expired limiter counters, logging counts only", async () => {
    seed();
    const counter = hrRateLimitCounter();
    await counter.increment("hr-reveal:org-1:u-1", 60_000, new Date(NOW.getTime() - 120_000));
    await counter.increment("hr-reveal:org-1:u-2", 60_000, NOW);
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const result = await tenantContext.run({ orgId: "org-1", orgSlug: "acme", client: {} as never }, () => runHrAccessLogRetentionForOrg(NOW));
    expect(result).toEqual({ pruned: 5, counters: 1 });
    expect(await counter.get("hr-reveal:org-1:u-2", NOW)).not.toBeNull();
    expect(info.mock.calls.map((c) => String(c[0])).join("\n")).toBe("[hr-access-log-retention] acme: removed 5 access log row(s) past the keep period, 1 expired limiter counter(s).");
  });
});

/**
 * HRMS known-gap fix A3: every HR limiter counts through the shared store (services/hr-rate-limit-counter.ts), so the
 * allowance is per workspace and person across replicas. Pinned here (the SQL itself is pinned on real MySQL/MariaDB by
 * tests/integration/hr-rate-limit-counter.integration.test.ts):
 *   - the counter's window semantics (opens at the first hit, like the in-memory store it replaced), decrement, sweep;
 *   - a SOURCE SCAN: no HR controller or middleware builds an express-rate-limit instance of its own any more;
 *   - every HR limiter is wired to the shared store with its own bucket, and fails CLOSED (503 HR_RATE_LIMIT_UNAVAILABLE)
 *     for reveals, file opens and exports, OPEN (through, uncounted, a warning without the key) for the rest;
 *   - two app instances (two "replicas") over one counter share one allowance.
 * Invented ids only.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { errorHandler } from "../../src/middleware/error.js";
import { HR_RATE_LIMIT_UNAVAILABLE_CODE, HR_RATE_LIMIT_UNAVAILABLE_MESSAGE, HrSharedRateLimitStore, hrSharedRateLimit } from "../../src/middleware/hr-shared-rate-limit.js";
import {
  HR_RATE_LIMIT_KEY_MAX,
  hrCounterStoredKey,
  hrMemoryCounterBackend,
  hrRateLimitCounter,
  setHrRateLimitCounterBackend,
  type HrCounterBackend
} from "../../src/services/hr-rate-limit-counter.js";
import {
  hrChecklistTaskRateLimit,
  hrDocumentDownloadRateLimit,
  hrDocumentUploadRateLimit,
  hrPreJoinerConvertRateLimit
} from "../../src/middleware/hr-document-rate-limit.js";
import { hrRevealRateLimit } from "../../src/middleware/hr-reveal-rate-limit.js";
import { hrAccessLogExportRateLimit } from "../../src/controllers/hr-access-report.controller.js";
import { hrExportRateLimit } from "../../src/controllers/hr-export.controller.js";
import { hrMyPayrollRateLimit } from "../../src/controllers/hr-my-payroll.controller.js";
import { hrPayrollBankExportRateLimit, hrPayrollExportRateLimit } from "../../src/controllers/hr-payroll-export.controller.js";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../src");

let seq = 0;
const freshUser = () => {
  seq += 1;
  return `5e1c2b3a-2222-4333-8444-${String(seq).padStart(12, "0")}`;
};

afterEach(() => setHrRateLimitCounterBackend("memory"));

describe("the counter's window", () => {
  it("opens at the first hit, counts inside it, and starts again once it has ended", async () => {
    setHrRateLimitCounterBackend("memory");
    const c = hrRateLimitCounter();
    expect(c.kind).toBe("memory");
    const t0 = new Date("2026-12-16T10:00:30.000Z");
    expect(await c.increment("k", 60_000, t0)).toEqual({ hits: 1, resetAt: new Date("2026-12-16T10:01:30.000Z") });
    expect((await c.increment("k", 60_000, new Date(t0.getTime() + 59_999))).hits).toBe(2);
    await c.decrement("k", new Date(t0.getTime() + 59_999));
    expect((await c.get("k", new Date(t0.getTime() + 59_999)))?.hits).toBe(1);
    // The window ended: the next hit is the first of a new one.
    expect(await c.increment("k", 60_000, new Date(t0.getTime() + 60_000))).toEqual({ hits: 1, resetAt: new Date("2026-12-16T10:02:30.000Z") });
    expect(await c.sweepExpired(new Date(t0.getTime() + 10 * 60_000), 100)).toBe(1);
    expect(await c.get("k", new Date(t0.getTime() + 10 * 60_000))).toBeNull();
  });

  it("a window is forgotten by whoever opened it, and never the newer one of somebody else", async () => {
    const counter = hrRateLimitCounter();
    const at = (seconds: number) => new Date(Date.UTC(2030, 0, 1, 0, 0, seconds));
    const old = await counter.increment("owner", 10_000, at(0));
    const newer = await counter.increment("owner", 10_000, at(11));
    await counter.resetWindow("owner", old.resetAt);
    expect((await counter.get("owner", at(12)))?.hits).toBe(1);
    await counter.resetWindow("owner", newer.resetAt);
    expect(await counter.get("owner", at(12))).toBeNull();
  });
  it("stores a key longer than the column as its sha256, and never a key that does not fit", () => {
    expect(hrCounterStoredKey("hr-reveal:org:user")).toBe("hr-reveal:org:user");
    const long = `hr-reveal:${"o".repeat(200)}:user`;
    expect(hrCounterStoredKey(long)).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(hrCounterStoredKey(long).length).toBeLessThanOrEqual(HR_RATE_LIMIT_KEY_MAX);
  });
});

describe("no HR route keeps a per-process limiter", () => {
  it("only middleware/hr-shared-rate-limit.ts imports express-rate-limit among the HR controllers and middleware", () => {
    const files = [
      ...readdirSync(path.join(SRC, "controllers")).filter((f) => /^hr(ms)?[-.]/.test(f)).map((f) => `controllers/${f}`),
      ...readdirSync(path.join(SRC, "middleware")).filter((f) => /^hr-/.test(f)).map((f) => `middleware/${f}`)
    ];
    expect(files.length).toBeGreaterThan(15);
    // The address helper alone counts nothing: the careers page keys the shared counter with it.
    const helper = 'import { ipKeyGenerator } from "express-rate-limit";';
    const offenders = files.filter((f) => f !== "middleware/hr-shared-rate-limit.ts" && /from "express-rate-limit"|\brateLimit\(/.test(readFileSync(path.join(SRC, f), "utf8").replace(helper, "")));
    expect(offenders).toEqual([]);
  });
});

const failing: HrCounterBackend = {
  ...hrMemoryCounterBackend,
  kind: "db",
  increment: async () => {
    throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
  }
};

function appWith(limiter: express.RequestHandler, userId: string) {
  const a = express();
  a.use((req, _res, next) => {
    req.user = { id: userId, role: "HR_ADMIN", permissions: [] } as never;
    next();
  });
  a.get("/x", limiter, (_req, res) => res.json({ ok: true }));
  a.use(errorHandler);
  return a;
}

const CLOSED: Record<string, express.RequestHandler> = {
  reveal: hrRevealRateLimit,
  documentDownload: hrDocumentDownloadRateLimit,
  accessLogExport: hrAccessLogExportRateLimit,
  export: hrExportRateLimit,
  payrollExport: hrPayrollExportRateLimit
};
const OPEN: Record<string, express.RequestHandler> = {
  documentUpload: hrDocumentUploadRateLimit,
  hrWrites: hrChecklistTaskRateLimit,
  preJoinerConvert: hrPreJoinerConvertRateLimit,
  myPayroll: hrMyPayrollRateLimit
};

describe("when the shared counter fails", () => {
  it("reveals, file opens and every export fail CLOSED: 503 with fixed words, and nothing is served", async () => {
    setHrRateLimitCounterBackend(failing);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const [name, limiter] of Object.entries(CLOSED)) {
      const res = await request(appWith(limiter, freshUser())).get("/x");
      expect(res.status, name).toBe(503);
      expect(res.body, name).toEqual({ message: HR_RATE_LIMIT_UNAVAILABLE_MESSAGE, code: HR_RATE_LIMIT_UNAVAILABLE_CODE });
    }
    // The warning names the bucket and the error code, never a key (a key carries a user id).
    const lines = warn.mock.calls.map((c) => String(c[0]));
    expect(lines.length).toBeGreaterThanOrEqual(Object.keys(CLOSED).length);
    for (const line of lines) {
      expect(line).toMatch(/fail closed/);
      expect(line).toContain("ECONNREFUSED");
      expect(line).not.toMatch(/5e1c2b3a/);
    }
  });

  it("the bank and PAN payroll export fails closed too (its own bucket, only for bank=1)", async () => {
    setHrRateLimitCounterBackend(failing);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const a = express();
    a.use((req, _res, next) => {
      req.user = { id: freshUser(), role: "HR_ADMIN", permissions: [] } as never;
      next();
    });
    a.get("/x", hrPayrollBankExportRateLimit, (_req, res) => res.json({ ok: true }));
    a.use(errorHandler);
    expect((await request(a).get("/x?bank=1")).status).toBe(503);
    // Not a bank file: this limiter is skipped, so its store is never asked.
    expect((await request(a).get("/x")).status).toBe(200);
  });

  it("uploads, HR writes, conversions and My payroll days fail OPEN: through, uncounted, with a warning", async () => {
    setHrRateLimitCounterBackend(failing);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const [name, limiter] of Object.entries(OPEN)) {
      const res = await request(appWith(limiter, freshUser())).get("/x");
      expect(res.status, name).toBe(200);
    }
    const lines = warn.mock.calls.map((c) => String(c[0]));
    expect(lines.filter((l) => /fail open/.test(l)).length).toBeGreaterThanOrEqual(Object.keys(OPEN).length);
    for (const line of lines) expect(line).not.toMatch(/5e1c2b3a/);
  });

  it("a library warning (a misconfiguration the library spots) is logged as what it is, never as 'fail open', in either mode", async () => {
    // A counter that answers 0 hits: the library's ERR_ERL_INVALID_HITS (its logger.error), and limit 0: WRN_ERL_MAX_ZERO
    // (its logger.warn). Neither is the shared counter failing.
    setHrRateLimitCounterBackend({ ...hrMemoryCounterBackend, increment: async (_k, windowMs, now) => ({ hits: 0, resetAt: new Date(now.getTime() + windowMs) }) });
    for (const failMode of ["closed", "open"] as const) {
      for (const [limit, code] of [
        [5, "ERR_ERL_INVALID_HITS"],
        [0, "WRN_ERL_MAX_ZERO"]
      ] as const) {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const limiter = hrSharedRateLimit({ bucket: `hr-test-validate-${failMode}-${limit}`, windowMs: 60_000, limit, failMode, handler: (_req, res) => res.status(429).end() });
        await request(appWith(limiter, freshUser())).get("/x");
        const lines = warn.mock.calls.map((c) => String(c[0]));
        expect(lines.some((l) => l.includes(code)), `${failMode} ${code}`).toBe(true);
        for (const line of lines) {
          expect(line, `${failMode} ${code}`).not.toMatch(/fail open|fail closed|uncounted/);
          expect(line).not.toMatch(/5e1c2b3a/);
        }
        warn.mockRestore();
      }
    }
  });
});

describe("one allowance across replicas", () => {
  it("two separately built limiters (two API processes) over one counter share the same person's allowance", async () => {
    setHrRateLimitCounterBackend("memory");
    const make = () =>
      hrSharedRateLimit({
        bucket: "hr-test-shared",
        windowMs: 60_000,
        limit: 3,
        failMode: "closed",
        handler: (_req, res) => {
          res.status(429).json({ code: "LIMITED" });
        }
      });
    const user = freshUser();
    const replicaA = appWith(make(), user);
    const replicaB = appWith(make(), user);
    expect((await request(replicaA).get("/x")).status).toBe(200);
    expect((await request(replicaB).get("/x")).status).toBe(200);
    expect((await request(replicaA).get("/x")).status).toBe(200);
    expect((await request(replicaB).get("/x")).status).toBe(429);
    // Someone else is untouched.
    expect((await request(appWith(make(), freshUser())).get("/x")).status).toBe(200);
  });

  it("each store reports itself as shared (localKeys false) and carries its bucket and fail mode", () => {
    const store = new HrSharedRateLimitStore("hr-reveal", "closed");
    expect(store.localKeys).toBe(false);
    expect(store.bucket).toBe("hr-reveal");
    expect(store.failMode).toBe("closed");
  });
});

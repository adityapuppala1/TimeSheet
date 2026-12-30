/**
 * HRMS phase 2 (plan 2 Task 4, D8; spec 6 S1): the work-email swap guard in the user PATCH.
 *
 * The fraud: change someone's work email to an address the attacker reads, then change their bank
 * account, so the "your bank details changed" notice goes to the attacker. The PATCH therefore:
 *   - refuses an email change while a sensitive HR request about the person is waiting
 *     (409 HR_EMAIL_LOCKED), checked INSIDE its transaction, after its User lock, through `tx`;
 *   - records previousWorkEmail and workEmailChangedAt on EmployeeProfile for a real change;
 *   - treats the same address re-sent in another case as no change at all.
 * subjectNoticeAddresses (the 30-day old-address window) is pinned here too, and a source read pins
 * that the PATCH is the only path that changes an existing account's email.
 *
 * The routes run against the in-memory user directory (tests/helpers/fake-user-directory.ts),
 * extended with the two HR tables the guard touches and a statement log. Invented data only.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { runInTenant } from "../helpers/tenant-context.js";
import { createUserDirectoryFake, fakeUser } from "../helpers/fake-user-directory.js";

const actor = { id: "founder", role: "SUPER_ADMIN" };

vi.mock("../../src/services/sign-in-people.js", async (real) => ({ ...(await real<object>()), ...(await import("../helpers/sign-in-people.js")).noSignInRecord }));
vi.mock("../../src/middleware/auth.js", async () => {
  const actual = await vi.importActual<typeof import("../../src/middleware/auth.js")>("../../src/middleware/auth.js");
  return {
    ...actual,
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      req.user = { ...actor, name: "Actor", email: "actor@x.io", permissions: ["users:manage"] } as never;
      next();
    },
    requirePermission: () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next()
  };
});
vi.mock("../../src/services/audit.service.js", () => ({ audit: vi.fn().mockResolvedValue(undefined), auditTx: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/services/face.service.js", () => ({
  findCoveredUnenrolledUserIds: vi.fn().mockResolvedValue([]),
  notifyEnrollmentRequired: vi.fn().mockResolvedValue(0)
}));
vi.mock("../../src/services/notify.service.js", () => ({ dispatchTransactional: vi.fn().mockResolvedValue({ ok: true }) }));
vi.mock("../../src/services/maintenance.service.js", () => ({ getOnlineSeenByUser: vi.fn().mockResolvedValue(new Map()) }));
vi.mock("../../src/services/plan-limits.service.js", () => ({
  getEffectiveSeatLimit: vi.fn().mockResolvedValue(100),
  isPlanningCapabilityAllowed: vi.fn().mockResolvedValue(true)
}));
vi.mock("../../src/services/billing-sync.service.js", () => ({ syncSubscriptionSeats: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/services/workspace-directory.service.js", () => ({
  rememberWorkspaceMembership: vi.fn().mockResolvedValue(undefined),
  forgetWorkspaceMembership: vi.fn().mockResolvedValue(undefined),
  tenantBaseUrl: () => "https://acme.timesphere.test"
}));
const hrmsCore = vi.hoisted(() => ({ on: true, calls: 0 }));
vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/hrms-settings.service.js")>();
  return {
    ...real,
    isHrmsModuleOn: vi.fn(async () => {
      hrmsCore.calls += 1;
      return hrmsCore.on;
    })
  };
});

const { userRouter } = await import("../../src/controllers/user.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");
const { subjectNoticeAddresses } = await import("../../src/services/hr-profile/email-swap.js");

const DAY_MS = 24 * 60 * 60 * 1000;

type Pending = { subjectUserId: string; kind: string; status: string; expiresAt: Date };
type Profile = { userId: string; previousWorkEmail: string | null; workEmailChangedAt: Date | null };

let fake: ReturnType<typeof createUserDirectoryFake>;
let pending: Pending[];
let profiles: Map<string, Profile>;
/** "db:<model>.<op>" outside a transaction, "tx:<model>.<op>" inside one. */
let log: string[];
let dbClient: unknown;

/** Logs every model call (and $queryRaw, the row lock) with the client it went through. */
function logged(target: Record<string, any>, tag: "db" | "tx"): unknown {
  return new Proxy(target, {
    get(t, key: string) {
      const value = t[key];
      if (typeof value === "function") {
        return (...args: unknown[]) => {
          log.push(`${tag}:${key}`);
          return value(...args);
        };
      }
      if (value && typeof value === "object") {
        return new Proxy(value, {
          get(model, op: string) {
            const fn = model[op];
            if (typeof fn !== "function") return fn;
            return (...args: unknown[]) => {
              log.push(`${tag}:${key}.${op}`);
              return fn(...args);
            };
          }
        });
      }
      return value;
    }
  });
}

function extend(raw: Record<string, any>) {
  raw.hrChangeRequest = {
    findMany: vi.fn(async ({ where }: { where: { subjectUserId: string; status: string; expiresAt: { gt: Date } } }) =>
      pending
        .filter((r) => r.subjectUserId.toLowerCase() === where.subjectUserId.toLowerCase() && r.status === where.status && r.expiresAt > where.expiresAt.gt)
        .map((r) => ({ kind: r.kind }))
    )
  };
  raw.employeeProfile = {
    findUnique: vi.fn(async ({ where }: { where: { userId: string } }) => profiles.get(where.userId) ?? null),
    // The lazy forget of a swap past both windows (subjectNoticeAddresses).
    updateMany: vi.fn(async ({ where, data }: { where: { userId: string; workEmailChangedAt: { lte: Date } }; data: Partial<Profile> }) => {
      const row = profiles.get(where.userId);
      if (!row?.workEmailChangedAt || row.workEmailChangedAt > where.workEmailChangedAt.lte) return { count: 0 };
      Object.assign(row, data);
      return { count: 1 };
    }),
    upsert: vi.fn(async ({ where, create, update }: { where: { userId: string }; create: Profile; update: Partial<Profile> }) => {
      const row = profiles.get(where.userId);
      profiles.set(where.userId, row ? { ...row, ...update } : { previousWorkEmail: null, workEmailChangedAt: null, ...create });
      return { userId: where.userId };
    })
  };
  const tx = logged(raw, "tx");
  raw.$transaction = vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(tx));
}

function app() {
  const server = express();
  server.use(express.json());
  server.use((req, res, next) => runInTenant(dbClient as never, async () => next(), "org-1").catch(next));
  server.use("/api/users", userRouter);
  server.use(errorHandler);
  return request(server);
}

beforeEach(() => {
  hrmsCore.on = true;
  hrmsCore.calls = 0;
  pending = [];
  profiles = new Map();
  log = [];
  fake = createUserDirectoryFake([fakeUser({ id: "founder", roleName: "SUPER_ADMIN", userRoleNames: [] }), fakeUser({ id: "asha", email: "asha@x.io" })]);
  extend(fake.raw as unknown as Record<string, any>);
  dbClient = logged(fake.raw as unknown as Record<string, any>, "db");
});

describe("the user PATCH: the work-email guard (S1)", () => {
  it("an email change is refused with HR_EMAIL_LOCKED while a sensitive request about the person is pending, and nothing is written (Review Focus 2)", async () => {
    pending.push({ subjectUserId: "asha", kind: "PROFILE_SENSITIVE", status: "PENDING", expiresAt: new Date(Date.now() + DAY_MS) });
    const res = await app().patch("/api/users/asha").send({ email: "asha.new@x.io", name: "Asha Renamed" });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("HR_EMAIL_LOCKED");
    expect(res.body.message).toBe("This person has an HR change waiting for approval. Decide or cancel it before changing their work email.");
    expect(fake.byId("asha")).toMatchObject({ email: "asha@x.io", name: "asha" });
    expect(fake.raw.user.update).not.toHaveBeenCalled();
    expect(profiles.size).toBe(0);
  });

  it("an expired or decided request does not lock the email", async () => {
    pending.push({ subjectUserId: "asha", kind: "PROFILE_SENSITIVE", status: "PENDING", expiresAt: new Date(Date.now() - 1000) });
    pending.push({ subjectUserId: "asha", kind: "PROFILE_SENSITIVE", status: "APPROVED", expiresAt: new Date(Date.now() + DAY_MS) });
    const res = await app().patch("/api/users/asha").send({ email: "asha.new@x.io" });
    expect(res.status).toBe(200);
  });

  it("an email change with no pending request records previousWorkEmail and workEmailChangedAt", async () => {
    const before = Date.now();
    const res = await app().patch("/api/users/asha").send({ email: "asha.new@x.io" });
    expect(res.status).toBe(200);
    expect(fake.byId("asha")!.email).toBe("asha.new@x.io");
    const row = profiles.get("asha")!;
    expect(row.previousWorkEmail).toBe("asha@x.io");
    expect(row.workEmailChangedAt!.getTime()).toBeGreaterThanOrEqual(before);
    expect(row.workEmailChangedAt!.getTime()).toBeLessThanOrEqual(Date.now());
  });

  it("a PATCH that re-sends the same email (any case) records nothing and is not refused", async () => {
    pending.push({ subjectUserId: "asha", kind: "PROFILE_SENSITIVE", status: "PENDING", expiresAt: new Date(Date.now() + DAY_MS) });
    const res = await app().patch("/api/users/asha").send({ email: "ASHA@x.io", designation: "Engineer" });
    expect(res.status).toBe(200);
    expect(profiles.size).toBe(0);
    expect(log.some((l) => l.includes("hrChangeRequest"))).toBe(false);
    expect(log.some((l) => l.includes("employeeProfile"))).toBe(false);
  });

  it("the check runs inside the PATCH transaction after the User lock, through tx", async () => {
    const res = await app().patch("/api/users/asha").send({ email: "asha.new@x.io" });
    expect(res.status).toBe(200);
    const at = (entry: string) => log.indexOf(entry);
    expect(at("tx:$queryRaw")).toBeGreaterThan(-1);
    expect(at("tx:$queryRaw")).toBeLessThan(at("tx:hrChangeRequest.findMany"));
    expect(at("tx:hrChangeRequest.findMany")).toBeLessThan(at("tx:employeeProfile.upsert"));
    expect(at("tx:employeeProfile.upsert")).toBeLessThan(at("tx:user.update"));
    // Never outside the transaction: a read there could miss a request committed after it.
    expect(log.filter((l) => l.startsWith("db:hrChangeRequest") || l.startsWith("db:employeeProfile"))).toEqual([]);
  });

  it("the PATCH transaction runs at READ COMMITTED (HR_TX_OPTIONS), so the guard's read never depends on read order", async () => {
    const raw = fake.raw as unknown as { $transaction: ReturnType<typeof vi.fn> };
    await app().patch("/api/users/asha").send({ email: "asha.new@x.io" }).expect(200);
    expect(raw.$transaction.mock.calls.at(-1)?.[1]).toEqual({ isolationLevel: "ReadCommitted" });
  });

  it("a new manager is locked WITH the subject, in the order of the ids (D12); no manager, the subject alone", async () => {
    const lockedIds = () => {
      const calls = raw.$queryRaw.mock.calls as [TemplateStringsArray, ...unknown[]][];
      const found = calls.map(([strings, ...values]) => {
        expect(strings.join("?")).toMatch(/FOR UPDATE/);
        return values[0];
      });
      raw.$queryRaw.mockClear();
      return found;
    };
    // A UUID (the route validates managerId as one), which sorts BEFORE "asha": the order is the ids', not the call's.
    const boss = "00000000-0000-4000-8000-000000000001";
    fake = createUserDirectoryFake([
      fakeUser({ id: "founder", roleName: "SUPER_ADMIN", userRoleNames: [] }),
      fakeUser({ id: "asha", email: "asha@x.io" }),
      fakeUser({ id: boss, roleName: "MANAGER", email: "boss@x.io" })
    ]);
    extend(fake.raw as unknown as Record<string, any>);
    dbClient = logged(fake.raw as unknown as Record<string, any>, "db");
    const raw = fake.raw as unknown as { $queryRaw: ReturnType<typeof vi.fn> };
    await app().patch("/api/users/asha").send({ managerId: boss }).expect(200);
    expect(lockedIds()).toEqual([boss, "asha"]);
    await app().patch("/api/users/asha").send({ managerId: null }).expect(200);
    expect(lockedIds()).toEqual(["asha"]);
    await app().patch("/api/users/asha").send({ name: "Asha R" }).expect(200);
    expect(lockedIds()).toEqual(["asha"]);
  });

  it("a PATCH transaction lost to lock contention is 409 USER_BUSY, never a 500", async () => {
    (fake.raw as unknown as Record<string, any>).$transaction = vi.fn(async () => {
      throw Object.assign(new Error("Transaction failed due to a write conflict or a deadlock"), { code: "P2034" });
    });
    const res = await app().patch("/api/users/asha").send({ email: "asha.new@x.io" });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("USER_BUSY");
  });

  it("never asks whether People (HR) is on for an email change: the guard holds whatever the switch", async () => {
    hrmsCore.on = false;
    pending.push({ subjectUserId: "asha", kind: "PROFILE_SENSITIVE", status: "PENDING", expiresAt: new Date(Date.now() + DAY_MS) });
    const res = await app().patch("/api/users/asha").send({ email: "asha.new@x.io" });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("HR_EMAIL_LOCKED");
    expect(hrmsCore.calls).toBe(0);
  });
});

describe("subjectNoticeAddresses", () => {
  const now = new Date("2026-12-14T10:00:00Z");
  const addresses = () => runInTenant(dbClient as never, () => subjectNoticeAddresses("asha", now));

  it("subjectNoticeAddresses: both addresses within 30 days of a change, only the current one after, never a duplicate", async () => {
    expect(await addresses()).toEqual(["asha@x.io"]);
    profiles.set("asha", { userId: "asha", previousWorkEmail: "asha.old@x.io", workEmailChangedAt: new Date(now.getTime() - 29 * DAY_MS) });
    expect(await addresses()).toEqual(["asha@x.io", "asha.old@x.io"]);
    profiles.set("asha", { userId: "asha", previousWorkEmail: "asha.old@x.io", workEmailChangedAt: new Date(now.getTime() - 30 * DAY_MS) });
    expect(await addresses()).toEqual(["asha@x.io"]);
    profiles.set("asha", { userId: "asha", previousWorkEmail: "ASHA@X.IO", workEmailChangedAt: new Date(now.getTime() - DAY_MS) });
    expect(await addresses()).toEqual(["asha@x.io"]);
    expect(await runInTenant(dbClient as never, () => subjectNoticeAddresses("nobody", now))).toEqual([]);
  });

  it("skips the previous address while another live account holds it, and forgets a swap past both windows", async () => {
    fake.users.push(fakeUser({ id: "bea", email: "asha.old@x.io" }));
    profiles.set("asha", { userId: "asha", previousWorkEmail: "asha.old@x.io", workEmailChangedAt: new Date(now.getTime() - DAY_MS) });
    expect(await addresses()).toEqual(["asha@x.io"]);
    expect(profiles.get("asha")?.previousWorkEmail).toBe("asha.old@x.io");
    profiles.set("asha", { userId: "asha", previousWorkEmail: "asha.old@x.io", workEmailChangedAt: new Date(now.getTime() - 30 * DAY_MS) });
    expect(await addresses()).toEqual(["asha@x.io"]);
    expect(profiles.get("asha")).toEqual({ userId: "asha", previousWorkEmail: null, workEmailChangedAt: null });
  });

  it("A -> X -> Y inside the window still notifies A", async () => {
    await app().patch("/api/users/asha").send({ email: "x@x.io" }).expect(200);
    await app().patch("/api/users/asha").send({ email: "y@x.io" }).expect(200);
    expect(await runInTenant(dbClient as never, () => subjectNoticeAddresses("asha", new Date()))).toEqual(["y@x.io", "asha@x.io"]);
  });
});

describe("one writer of User.email", () => {
  const SRC = fileURLToPath(new URL("../../src", import.meta.url));
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) return name === "generated" ? [] : files(full);
      return full.endsWith(".ts") ? [full] : [];
    });

  it("the user PATCH is the only writer of User.email for an existing account", () => {
    const writers: string[] = [];
    for (const file of files(SRC)) {
      const src = readFileSync(file, "utf8");
      // Every update of a User row whose data names `email` literally.
      for (const m of src.matchAll(/\.user\.(update|updateMany|upsert)\(\{[\s\S]*?\}\)/g)) {
        const call = m[0];
        const data = call.slice(call.indexOf("data"));
        if (/\bemail\s*[:,}]/.test(data)) writers.push(`${file.slice(SRC.length)}: ${call.slice(0, 80)}`);
      }
      // A data object built field by field.
      if (/\bdata\.email\s*=/.test(src)) writers.push(`${file.slice(SRC.length)}: data.email =`);
      // Raw SQL.
      if (/UPDATE\s+`?User`?\s+SET[^;]*\bemail\b/i.test(src)) writers.push(`${file.slice(SRC.length)}: raw UPDATE`);
    }
    expect(writers.map((w) => w.replace(/\\/g, "/"))).toEqual(["/controllers/user.controller.ts: data.email ="]);

    // The PATCH's data goes through the guard: plainPatchFields sets it, the transaction checks it.
    const user = readFileSync(join(SRC, "controllers/user.controller.ts"), "utf8");
    const patch = user.slice(user.indexOf('userRouter.patch("/:id"'));
    expect(patch.indexOf("lockActor(tx")).toBeGreaterThan(-1);
    expect(patch.indexOf("guardWorkEmailChange(tx")).toBeGreaterThan(patch.indexOf("lockActor(tx"));
    expect(patch.indexOf("guardWorkEmailChange(tx")).toBeLessThan(patch.indexOf(".update({ where: { id: targetId }, data"));

    // SCIM changes status only (its create makes a NEW account, which has no previous address).
    const scim = readFileSync(join(SRC, "controllers/scim.controller.ts"), "utf8");
    for (const m of scim.matchAll(/prisma\.user\.update\(\{[\s\S]*?\}\)/g)) {
      expect(m[0]).toMatch(/data: \{ status/);
    }
  });
});

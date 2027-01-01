/** middleware/request-limits.ts as app.ts mounts it: real requests to the real app. An office is one address with many people. */
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createFakeTenantClient } from "../helpers/fake-prisma-client.js";

const EACH = vi.hoisted(() => {
  process.env.RATE_LIMIT_PER_MINUTE = "250";
  process.env.TRUST_PROXY_HOPS = "1";
  return 250;
});
vi.mock("../../src/middleware/tenant.js", async (original) => {
  const { tenantContext } = await import("../../src/config/tenant-context.js");
  const client = createFakeTenantClient();
  return { ...(await original<object>()), resolveTenant: (_req: Request, _res: Response, next: NextFunction) => tenantContext.run({ orgId: "org-1", orgSlug: "one", client: client as never }, () => next()) };
});

const { app } = await import("../../src/app.js");
const { env } = await import("../../src/config/env.js");
const { signAccessToken, signRefreshToken } = await import("../../src/utils/security.js");
const { FACE_CHECKS_PER_ADDRESS, FACE_CHECKS_PER_PERSON, faceLimits } = await import("../../src/middleware/request-limits.js");

let server: Server;
let base = "";
beforeAll(async () => {
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  await new Promise<void>((resolve) => (server = app.listen(0, "127.0.0.1", resolve)));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((resolve) => server.close(resolve)));

let last = 0;
/** Another building every time, so no test uses up what another one has. */
const address = () => `10.9.${Math.floor(++last / 250)}.${(last % 250) + 1}`;
const token = (person: string = randomUUID(), org: string | undefined = "org-1") => signAccessToken(person, randomUUID(), org);

interface Ask {
  from: string;
  bearer?: string;
  method?: string;
}
async function ask(path: string, { from, bearer, method = "GET" }: Ask): Promise<boolean> {
  const answer = await fetch(base + path, { method, headers: { "x-forwarded-for": from, ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...(method === "POST" ? { "content-type": "application/json" } : {}) }, ...(method === "POST" ? { body: "{}" } : {}) });
  await answer.arrayBuffer();
  return answer.status !== 429;
}
/** How many of so many requests are let through. */
async function letThrough(times: number, path: string, how: (n: number) => Ask): Promise<number> {
  let good = 0;
  for (let n = 0; n < times; n += 50) good += (await Promise.all(Array.from({ length: Math.min(50, times - n) }, (_, i) => ask(path, how(n + i))))).filter(Boolean).length;
  return good;
}

describe("a signed-in person", () => {
  it("has an allowance of their own, however many work behind the same address", async () => {
    const [from, ana] = [address(), token()];
    expect(await letThrough(EACH + 20, "/api/tickets", () => ({ from, bearer: ana }))).toBe(EACH);
    expect(await letThrough(500, "/api/tickets", () => ({ from, bearer: token() }))).toBe(500);
    expect(await ask("/api/tickets", { from })).toBe(true);
  });
  it("has one allowance, not one for each session, address or way to write the path", async () => {
    const person = randomUUID();
    expect(await letThrough(EACH + 20, "/api/tickets", () => ({ from: address(), bearer: token(person) }))).toBe(EACH);
    expect(await ask("/API/tickets/", { from: address(), bearer: token(person) })).toBe(false);
  });
  it("is another one in another workspace", async () => {
    const [from, person] = [address(), randomUUID()];
    await letThrough(EACH, "/api/tickets", () => ({ from, bearer: token(person) }));
    expect(await ask("/api/tickets", { from, bearer: token(person, "org-2") })).toBe(true);
  });
  it.each(["/api/auth/me", "/api/auth/heartbeat", "/api/auth/onboarding-status"])("counts as such for %s, which every tab asks", async (path) => {
    const from = address();
    expect(await letThrough(EACH + 50, path, () => ({ from, bearer: token() }))).toBe(EACH + 50);
  });
});

describe("a token that names nobody for certain counts by address", () => {
  const { JWT_ACCESS_SECRET } = env;
  const good = { issuer: "timesphere-api", audience: "timesphere-app", algorithm: "HS256", expiresIn: 600 } as const;
  const claims = () => ({ sub: randomUUID(), org: "org-1", sid: "s" });
  it("(the same token with nothing wrong does not)", async () => {
    const from = address();
    expect(await letThrough(EACH + 20, "/api/tickets", () => ({ from, bearer: jwt.sign(claims(), JWT_ACCESS_SECRET, good) }))).toBe(EACH + 20);
  });
  it.each<[string, () => string]>([
    // eslint-disable-next-line sonarjs/hardcoded-secret-signatures -- a made-up key the server must not accept
    ["signed with another key", () => jwt.sign(claims(), "somebody-elses-secret-somebody-elses", good)],
    ["run out", () => jwt.sign(claims(), JWT_ACCESS_SECRET, { ...good, expiresIn: -1 })],
    ["another issuer", () => jwt.sign(claims(), JWT_ACCESS_SECRET, { ...good, issuer: "x" })],
    ["another audience", () => jwt.sign(claims(), JWT_ACCESS_SECRET, { ...good, audience: "x" })],
    ["another algorithm", () => jwt.sign(claims(), JWT_ACCESS_SECRET, { ...good, algorithm: "HS512" })],
    // eslint-disable-next-line sonarjs/insecure-jwt-token, sonarjs/hardcoded-secret-signatures -- an unsigned token the server must not accept
    ["no algorithm", () => jwt.sign(claims(), "", { ...good, algorithm: "none" })],
    ["no workspace", () => signAccessToken(randomUUID(), "s")],
    ["a refresh token", () => signRefreshToken(randomUUID(), "s", 1, "org-1")],
    ["no token at all", () => randomUUID()]
  ])("%s", async (_what, make) => {
    const from = address();
    expect(await letThrough(EACH + 20, "/api/tickets", () => ({ from, bearer: make() }))).toBe(EACH);
  });
});

describe("guessing does not get easier: another valid token with every try gives no more tries", () => {
  it.each<[string, number]>([
    ["/api/auth/login", 20],
    ["/API/Auth/Login/", 20],
    ["/api/auth/login/mfa", 20],
    ["/api/auth/login/ldap", 20],
    ["/api/auth/reset-password", 20],
    ["/api/auth/workspaces/verify", 20],
    ["/api/platform-admin/auth/login", 20],
    ["/api/platform-admin/auth/login/totp", 10],
    ["/api/auth/forgot-password", 10],
    ["/api/auth/workspaces/start", 60],
    ["/api/signup/start", 5],
    ["/api/signup/verify", 30],
    ["/api/contact", 5],
    ["/api/public/x", 30],
    ["/api/shared/approvals/x", 15],
    ["/api/shared/attestations/x", 30],
    ["/api/auth/refresh", EACH],
    ["/API/Auth/Refresh/", EACH],
    ["/api/auth/logout", EACH],
    ["/api/auth/me/x", EACH],
    ["/api/auth/sso/handoff", EACH],
    ["/api/auth/change-password", EACH],
    ["/api/auth/mfa/confirm", EACH],
    ["/api/auth/mfa/disable", EACH],
    ["/api/auth/mfa/recovery-codes", EACH],
    ["/api/platform-admin/auth/refresh", EACH],
    ["/api/platform-admin/organizations", EACH]
  ])("%s: %i for an address", async (path, most) => {
    const from = address();
    expect(await letThrough(EACH + 20, path, () => ({ from, bearer: token(), method: "POST" }))).toBe(most);
  });
  it("and all of them together use up one allowance of the address, which the people behind it do not", async () => {
    const from = address();
    await letThrough(300, "/api/tickets", () => ({ from, bearer: token() }));
    expect(await letThrough(EACH + 20, "/api/auth/refresh", () => ({ from, bearer: token(), method: "POST" }))).toBe(EACH);
    expect(await ask("/api/auth/logout", { from, bearer: token(), method: "POST" })).toBe(false);
    expect(await ask("/api/auth/mfa/confirm", { from, bearer: token(), method: "POST" })).toBe(false);
  });
});

describe("the pictures and videos of an announcement, which a browser asks for without a token", () => {
  const file = (area = "announcements", side = "mine/") => `/api/hr/${area}/${side}media/${randomUUID()}`;
  it("leave an office what it needs to sign in and stay signed in", async () => {
    const other = address();
    for (const [area, side] of [["announcements", "mine/"], ["surveys", "mine/"], ["learning", "mine/"], ["announcements", ""]] as const) expect(await letThrough(EACH + 50, file(area, side), () => ({ from: other }))).toBe(EACH + 50);
    expect(await letThrough(EACH + 20, "/api/auth/refresh", () => ({ from: other, method: "POST" }))).toBe(EACH);
  });
  it.each<[string, string, string]>([
    ["an upload", "POST", "/api/hr/announcements/media"],
    ["another method", "DELETE", "/api/hr/announcements/mine/media/abc"],
    ["what lies below a file", "GET", "/api/hr/announcements/mine/media/abc/x"],
    ["another area", "GET", "/api/hr/people/media/abc"],
    ["the list", "GET", "/api/hr/announcements/mine"],
    ["a way around it", "GET", "/api/hr/announcements/mine/media/..%2f..%2fx"],
    ["another beginning", "GET", "/api/auth/api/hr/announcements/media/abc"]
  ])("but not %s", async (_what, method, path) => {
    const from = address();
    expect(await letThrough(EACH + 20, path, () => ({ from, method }))).toBe(EACH);
  });
  it("have the ceiling of the address", async () => {
    const from = address();
    expect(await letThrough(EACH * 10 + 50, file(), () => ({ from }))).toBe(EACH * 10);
  }, 60_000);
});

describe("one address", () => {
  it("is never unlimited, and what an open chat asks has a ceiling apart from the rest", async () => {
    const from = address();
    expect(await letThrough(EACH * 10 + 100, "/api/tickets", () => ({ from, bearer: token() }))).toBe(EACH * 10);
    expect(await ask("/api/auth/login", { from, method: "POST" })).toBe(false);
    expect(await letThrough(EACH * 10 + 100, "/api/buddy/catch-up", () => ({ from, bearer: token(), method: "POST" }))).toBe(EACH * 10);
  }, 60_000);
});

describe("the limits of single pages", () => {
  it.each([
    ["/api/attendance/punch-in", 120],
    ["/api/maintenance/status", 240],
    ["/api/face/status", 60]
  ])("%s: %i for each person, and for the address without one", async (path, most) => {
    const [from, ana] = [address(), token()];
    expect(await letThrough(most + 5, path, () => ({ from, bearer: ana }))).toBe(most);
    expect(await letThrough(most + 5, path, () => ({ from, bearer: token() }))).toBe(most + 5);
    expect(await letThrough(most + 5, path, () => ({ from }))).toBe(most);
  });
});

describe("face checks", () => {
  const check = (from: string, bearer?: string) => ({ from, bearer, method: "POST" });
  it("are few for one person, and what is refused there does not use up the address", async () => {
    const [from, ana] = [address(), token()];
    expect(await letThrough(40, "/api/face/verify", () => check(from, ana))).toBe(FACE_CHECKS_PER_PERSON);
    expect(await ask("/api/face/enroll", check(from, ana))).toBe(false);
    expect(await ask("/api/face/status", { from, bearer: ana })).toBe(true);
    expect(await letThrough(FACE_CHECKS_PER_ADDRESS, "/api/face/verify", () => check(from, token()))).toBe(FACE_CHECKS_PER_ADDRESS - FACE_CHECKS_PER_PERSON);
  });
  it("of an address are limited, and nobody without a sign-in can use them up", async () => {
    const from = address();
    await letThrough(100, "/api/face/verify", () => check(from));
    expect(await letThrough(FACE_CHECKS_PER_ADDRESS + 20, "/api/face/verify", () => check(from, token()))).toBe(FACE_CHECKS_PER_ADDRESS);
    expect(await ask("/API/Face/Verify/", check(from, token()))).toBe(false);
    expect(await letThrough(100, "/api/face/status", () => ({ from, bearer: token() }))).toBe(100);
  });
  it("let 500 people behind one address clock in within 15 minutes, half of them with a second try", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const from = address();
    const pass = async (bearer: string) => {
      const req = { method: "POST", baseUrl: "/api/face", path: "/verify", ip: from, headers: { authorization: `Bearer ${bearer}` }, app: { get: () => 1 } } as unknown as Request;
      for (const limit of faceLimits) {
        const refused = await new Promise<unknown>((resolve) => void limit(req, { headersSent: false, setHeader: () => undefined, on: () => undefined } as unknown as Response, resolve));
        if (refused) return false;
      }
      return true;
    };
    try {
      let good = 0;
      for (let n = 0; n < 750; n++) {
        if (await pass(token())) good += 1;
        vi.advanceTimersByTime((15 * 60_000) / 750);
      }
      expect(good).toBe(750);
    } finally {
      vi.useRealTimers();
    }
  });
});

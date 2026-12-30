/**
 * What reaches the log on a 500: the request line must not carry a calendar feed token (the
 * token IS the credential for the .ics URL) or any query-string value (an OIDC code, a state, a
 * one-time link).
 */
import express from "express";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppError, errorHandler } from "../../src/middleware/error.js";
import { hrRouteErrors } from "../../src/middleware/hr-route-errors.js";
import { leftOutOfAccessLog, redactUrlForLog } from "../../src/utils/log-redact.js";

const TOKEN = "a".repeat(64);

afterEach(() => vi.restoreAllMocks());

describe("errorHandler logs a redacted URL", () => {
  it("never writes the feed token or query values", async () => {
    const logged: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
    const app = express();
    app.get("/api/calendar/feed/:file", () => {
      throw new Error("boom");
    });
    app.use(errorHandler);
    const res = await request(app).get(`/api/calendar/feed/${TOKEN}.ics?code=secret-code&state=s1`);
    expect(res.status).toBe(500);
    expect(logged.join("\n")).toContain("/api/calendar/feed/[redacted]");
    expect(logged.join("\n")).not.toContain(TOKEN);
    expect(logged.join("\n")).not.toContain("secret-code");
  });
});

describe("redactUrlForLog", () => {
  it("keeps the path and the query keys, drops the values and feed tokens", () => {
    expect(redactUrlForLog(`/api/calendar/feed/${TOKEN}-team.ics`)).toBe("/api/calendar/feed/[redacted]-team.ics");
    expect(redactUrlForLog("/api/auth/sso/callback?code=abc&state=xyz")).toBe("/api/auth/sso/callback?code=[redacted]&state=[redacted]");
    expect(redactUrlForLog("/api/projects")).toBe("/api/projects");
  });
});

describe("requests without an access log line", () => {
  it("leaves out private reports and feedback requests, and nothing else", () => {
    for (const path of ["/api/hr/performance/peer-requests/r-1/submit", "/api/hr/performance/peer-requests", "/API/HR/Private-Cases?x=1", "/api/hr//private-cases", "/api/hr/private-cases/r-1/files"]) expect(leftOutOfAccessLog(path), path).toBe(true);
    for (const path of ["/api/hr/performance/entries/e-1", "/api/hr/cases/c-1", "/api/projects?next=1", "/api/hr/private-cases-help"]) expect(leftOutOfAccessLog(path), path).toBe(false);
  });
});

describe("a failure on a route without an access log line", () => {
  it("is logged by its code: not the route, the method, the message or the stack", async () => {
    const logged: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => void logged.push(args.map((a) => (a instanceof Error ? a.stack : String(a))).join(" ")));
    const app = express();
    app.post("/api/hr/private-cases", () => {
      throw new Error("raisePrivateReport failed");
    });
    app.get("/api/hr/private-cases/:id", () => {
      throw new AppError(503, "This cannot be opened right now.", { code: "HR_PRIVATE_BUSY" });
    });
    app.use(hrRouteErrors("hr-help"), errorHandler);
    await request(app).post("/api/hr/private-cases").expect(500);
    await request(app).get("/api/hr/private-cases/r-1").expect(503);
    expect(logged).toEqual(["[hr-help] a request failed: Error", "[error] a request failed: HR_INTERNAL", "[error] a request failed: HR_PRIVATE_BUSY"]);
  });
});

describe("anonymous feedback requests (programme phase 6 D13)", () => {
  it("the log does not say which request was opened, answered or declined", () => {
    for (const path of ["/api/hr/performance/peer-requests/r-1", "/api/hr/performance/peer-requests/r-1/submit", "/API/HR/Performance/Peer-Requests/r-1/decline"]) {
      expect(redactUrlForLog(path)).toMatch(/peer-requests\/\[redacted\]$/i);
    }
    expect(redactUrlForLog("/api/hr/performance/entries/e-1")).toBe("/api/hr/performance/entries/e-1");
  });
});

describe("Buddy Chat", () => {
  it("the log does not say which chat, message or person a request was about", () => {
    const person = "9d1c2b3a-1111-4222-8333-000000000001";
    for (const [path, expected] of [
      [`/api/buddy/chats/123/members/${person}`, "/api/buddy/chats/:id/members/:id"],
      ["/API//buddy///Chats/123/messages/45/thread?after=3", "/API/buddy/Chats/:id/messages/:id/thread?after=[redacted]"],
      [`/api/buddy/contacts/${person}`, "/api/buddy/contacts/:id"],
      ["/api/buddy/contacts/seed-user-asha/", "/api/buddy/contacts/:id/"],
      ["/api/buddy/asha", "/api/buddy/:id"],
      ["/api/buddy/unread", "/api/buddy/unread"],
      ["/api/buddy/cards", "/api/buddy/cards"],
      [`/api/buddy/investigations/${person}/chats/2/messages`, "/api/buddy/investigations/:id/chats/:id/messages"],
      [`/api/buddy/investigations/${person}/files/${person}/open`, "/api/buddy/investigations/:id/files/:id/open"],
      ["/api/buddy", "/api/buddy"],
      ["/api/tickets/123", "/api/tickets/123"]
    ]) expect(redactUrlForLog(path)).toBe(expected);
  });
});

describe("request telemetry's route pattern", () => {
  it("never keeps a feed token when Express had no route pattern", async () => {
    const { routePattern } = await import("../../src/middleware/request-telemetry.js");
    const pattern = routePattern({ originalUrl: `/api/calendar/feed/${TOKEN}.ics?x=1` } as never);
    expect(pattern).not.toContain(TOKEN);
  });
});

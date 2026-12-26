/**
 * Part F item 7, what needs no database: signed messages (forged, old, changed on the way), which addresses may be called, when a call is
 * made again, the test service that is never offered by accident, what a person must say before a check, and the two migrations.
 * What needs one: hr-connectors.integration.test.ts.
 */
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { hrCheckStartSchema, hrPostingStartSchema, HR_SERVICE_ERRORS, hrServiceKinds, HR_SERVICE_VENDOR_QUESTIONS, PLAN_TIER_LIMITS } from "@timesheet/shared";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { isRerunnable } from "../../scripts/lib/migration-recovery.js";

const seen = vi.hoisted(() => ({ org: "", messages: [] as Array<{ kind: string; raw: string }>, fail: null as unknown }));
vi.mock("../../src/config/with-org-tenant.js", async () => {
  const { AppError } = await vi.importActual<typeof import("../../src/middleware/error.js")>("../../src/middleware/error.js");
  return {
    withOrgTenant: async (slug: string, fn: () => Promise<unknown>, _req?: unknown, options?: { workingOnly?: boolean }) => {
      if (slug === "in-grace" && options?.workingOnly) throw new AppError(404, "Unknown workspace.");
      if (slug === "gone") throw new AppError(404, "Unknown workspace.");
      if (slug === "suspended") throw new AppError(403, "This workspace has been suspended.");
      seen.org = slug;
      return fn();
    }
  };
});
vi.mock("../../src/services/hr-connectors/incoming.js", () => ({
  takeHrServiceMessage: async (kind: string, { raw }: { raw: Buffer }) => {
    if (seen.fail) throw seen.fail;
    seen.messages.push({ kind, raw: raw.toString("utf8") });
    return null;
  }
}));

const { env, workspaceNamesOf } = await import("../../src/config/env.js");
const { AppError } = await import("../../src/middleware/error.js");
const { hrServiceLink, HR_SERVICE_MESSAGE_WINDOW_MS, HrServiceFailure, isHrExternalId, signHrServiceMessage, verifyHrServiceMessage } = await import("../../src/services/hr-connectors/provider.js");
const { callHrService, checkedLookup } = await import("../../src/services/hr-connectors/outbound.js");
const { hrServiceProvider, hrServiceProviders, HR_SERVICE_VENDORS } = await import("../../src/services/hr-connectors/registry.js");
const { hrTestProvider } = await import("../../src/services/hr-connectors/test-provider.js");
const { verdictOf } = await import("../../src/services/hr-connectors/outbox.js");
const { isSignedAcceptedLetter } = await import("../../src/services/hr-connectors/files.js");
const { tenantContext } = await import("../../src/config/tenant-context.js");
const { hrPostingText } = await import("../../src/services/hr-connectors/requests.js");
const { hrServicesPublicRouter } = await import("../../src/controllers/hr-services-public.controller.js");

const set = (over: Partial<typeof env>) => Object.assign(env as object, over);
const before = { NODE_ENV: env.NODE_ENV, HR_TEST_CONNECTIONS: env.HR_TEST_CONNECTIONS };
beforeEach(() => {
  set(before);
  Object.assign(seen, { org: "", messages: [], fail: null });
});

describe("a message of a service", () => {
  const secret = "invented-signing-key";
  const now = new Date("2027-01-10T10:00:00Z");
  const body = JSON.stringify({ externalId: "EXT-1" });
  const message = (over: { ts?: number; id?: string; key?: string; raw?: string; signed?: string } = {}) => {
    const ts = String(over.ts ?? Math.floor(now.getTime() / 1000));
    const id = over.id ?? "delivery-0001";
    const signature = `v1=${signHrServiceMessage(over.key ?? secret, ts, id, Buffer.from(over.signed ?? body))}`;
    return { headers: { "x-service-timestamp": ts, "x-service-id": id, "x-service-signature": signature }, raw: Buffer.from(over.raw ?? body), secret, now };
  };

  it("is taken with the right signature over the very bytes", () => {
    expect(verifyHrServiceMessage(message())).toEqual({ deliveryId: "delivery-0001", externalId: "EXT-1" });
  });
  it("is refused when it was forged, changed, sent under another id or time, or is not signed", () => {
    expect(verifyHrServiceMessage(message({ key: "another-key" }))).toBeNull();
    expect(verifyHrServiceMessage(message({ raw: JSON.stringify({ externalId: "EXT-2" }) }))).toBeNull();
    expect(verifyHrServiceMessage(message({ raw: `${body} ` }))).toBeNull();
    const good = message();
    for (const headers of [{}, { ...good.headers, "x-service-id": "delivery-0002" }, { ...good.headers, "x-service-timestamp": "1700000000" }, { ...good.headers, "x-service-signature": "" }, { ...good.headers, "x-service-signature": good.headers["x-service-signature"].slice(3) }])
      expect(verifyHrServiceMessage({ ...good, headers })).toBeNull();
  });
  it("is refused when it is old, or from the future", () => {
    const at = now.getTime() / 1000;
    const edge = HR_SERVICE_MESSAGE_WINDOW_MS / 1000;
    expect(verifyHrServiceMessage(message({ ts: at - edge }))).not.toBeNull();
    expect(verifyHrServiceMessage(message({ ts: at - edge - 1 }))).toBeNull();
    expect(verifyHrServiceMessage(message({ ts: at + edge + 1 }))).toBeNull();
  });
  it("is refused when it is signed and says nothing usable", () => {
    for (const raw of ["", "not json", "null", "[]", "{}", JSON.stringify({ externalId: 7 }), JSON.stringify({ externalId: "a b" })]) expect(verifyHrServiceMessage(message({ raw, signed: raw })), raw).toBeNull();
  });
});

describe("the address messages arrive at", () => {
  const app = express().use("/api/hr-services", hrServicesPublicRouter);
  const send = (path: string, body = "{}") => request(app).post(`/api/hr-services/webhook/${path}`).set("Content-Type", "application/json").send(body);

  it("hands the bytes over as they came, whatever they claim to be", async () => {
    const odd = '{ "externalId" :  "é" }';
    expect((await send("acme/checks", odd)).body).toEqual({ received: true });
    expect((await request(app).post("/api/hr-services/webhook/acme/signatures").set("Content-Type", "text/plain").send("x")).status).toBe(200);
    expect(seen.messages).toEqual([{ kind: "BACKGROUND_CHECK", raw: odd }, { kind: "E_SIGNATURE", raw: "x" }]);
  });
  it("answers the same 404 for no such workspace, a suspended one, one that waits for its payment, no such part, and a refused message", async () => {
    seen.fail = new AppError(404, "This was not found.", { code: "HR_SERVICE_NOT_FOUND" });
    for (const path of ["gone/checks", "suspended/checks", "in-grace/checks", "acme/elsewhere", "acme/checks"]) {
      const res = await send(path);
      expect([res.status, res.body], path).toEqual([404, { message: "Not found." }]);
    }
  });
  it("refuses a large or packed message before it is read, and says nothing about a fault of ours", async () => {
    const large = await send("acme/checks", JSON.stringify({ externalId: "x".repeat(40_000) }));
    expect([large.status, large.body]).toEqual([413, { message: "This message is too large." }]);
    expect((await request(app).post("/api/hr-services/webhook/acme/checks").set("Content-Encoding", "gzip").send("x")).status).toBe(404);
    expect(seen.messages).toEqual([]);
    seen.fail = new Error("secret detail");
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fault = await send("acme/checks");
    expect([fault.status, fault.body]).toEqual([503, { message: "Send this again later." }]);
    expect(JSON.stringify(quiet.mock.calls)).not.toContain("secret detail");
    quiet.mockRestore();
  });
});

describe("a call to a service", () => {
  let server: Server;
  let base = "";
  let hits: string[] = [];
  beforeAll(async () => {
    server = createServer((req, res) => {
      hits.push(req.url!);
      const status = Number(req.url!.slice(1)) || 200;
      if (req.url === "/hang") return req.socket.destroy();
      res.writeHead(status, status === 302 ? { location: `${base}/200` } : {}).end("ok");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => { server.close(); });
  beforeEach(() => { hits = []; });
  const failure = async (url: string, method: "GET" | "POST" = "POST") => callHrService(url, { method }).then(() => null, (e: InstanceType<typeof HrServiceFailure>) => [e.code, e.sent, e.again]);

  it("is made in development, and tells apart what the service may have received", async () => {
    set({ NODE_ENV: "development" });
    expect((await callHrService(`${base}/200`, { method: "POST" })).toString()).toBe("ok");
    expect(await failure(`${base}/401`)).toEqual(["KEY_REFUSED", "NO", false]);
    expect(await failure(`${base}/422`)).toEqual(["REFUSED", "NO", false]);
    expect(await failure(`${base}/429`)).toEqual(["BUSY", "NO", true]);
    // Something in front of the service may say 503 although the service took the call.
    expect(await failure(`${base}/503`)).toEqual(["BUSY", "MAYBE", true]);
    expect(await failure(`${base}/500`)).toEqual(["NO_ANSWER", "MAYBE", true]);
    expect(await failure(`${base}/hang`)).toEqual(["NO_ANSWER", "MAYBE", true]);
    const gone = createServer();
    await new Promise<void>((resolve) => gone.listen(0, "127.0.0.1", resolve));
    const { port } = gone.address() as AddressInfo;
    await new Promise((resolve) => gone.close(resolve));
    expect(await failure(`http://127.0.0.1:${port}/`)).toEqual(["NO_ANSWER", "NO", true]);
  });
  it("does not follow a redirect, which after a POST may mean that it was done", async () => {
    set({ NODE_ENV: "development" });
    expect(await failure(`${base}/302`)).toEqual(["REFUSED", "MAYBE", false]);
    expect(await failure(`${base}/302`, "GET")).toEqual(["REFUSED", "NO", false]);
    expect(hits).toEqual(["/302", "/302"]);
  });
  it("sends the bytes it was given, and the address is checked again where the connection is made", async () => {
    set({ NODE_ENV: "development" });
    await callHrService(`${base.replace("127.0.0.1", "localhost")}/200`, { method: "POST", headers: { "x-a": "1" }, body: "é" });
    expect(hits).toEqual(["/200"]);
    const look = (all: boolean) => new Promise((resolve) => { checkedLookup("localhost", { all }, (error, address) => { resolve(error ? [(error as { code?: string }).code] : address); }); });
    expect(await look(true)).toEqual(expect.arrayContaining([expect.objectContaining({ address: expect.stringMatching(/^(127\.0\.0\.1|::1)$/) })]));
    expect(await look(false)).toMatch(/^(127\.0\.0\.1|::1)$/);
    // The name passed the first check, and answers with an inner address now.
    set({ NODE_ENV: "production" });
    expect(await look(true)).toEqual(["ADDRESS_BLOCKED"]);
  });
  it("never leaves a real server for an inner address, or without encryption", async () => {
    set({ NODE_ENV: "production" });
    for (const url of [`${base}/200`, "http://example.com/", "https://127.0.0.1/", "https://169.254.169.254/latest", "https://10.0.0.5/", "https://localhost/", "ftp://example.com/", "nothing"])
      expect(await failure(url), url).toEqual(["ADDRESS_BLOCKED", "NO", false]);
    expect(hits).toEqual([]);
  });
});

describe("a call that did not work", () => {
  const maybe = { sent: "MAYBE", again: true } as const;
  it("is made again only when it cannot do the work twice", () => {
    for (const action of ["PUBLISH", "REQUEST", "SEND"]) {
      expect(verdictOf({ action, attempts: 1 }, maybe, false), action).toBe("UNCLEAR");
      expect(verdictOf({ action, attempts: 1 }, maybe, true), action).toBe("AGAIN");
      expect(verdictOf({ action, attempts: 1 }, { sent: "NO", again: true }, false), action).toBe("AGAIN");
    }
    for (const action of ["UPDATE", "CLOSE", "CANCEL", "FETCH"]) expect(verdictOf({ action, attempts: 1 }, maybe, false), action).toBe("AGAIN");
  });
  it("ends after five tries, and at once when waiting cannot help", () => {
    expect(verdictOf({ action: "FETCH", attempts: 4 }, maybe, false)).toBe("AGAIN");
    expect(verdictOf({ action: "FETCH", attempts: 5 }, maybe, false)).toBe("OVER");
    expect(verdictOf({ action: "SEND", attempts: 1 }, { sent: "NO", again: false }, true)).toBe("OVER");
  });
  it("to take something back is made for days, also after a wrong key, and ends when nothing more can come of it", () => {
    for (const action of ["CLOSE", "CANCEL"]) {
      expect(verdictOf({ action, attempts: 10 }, maybe, false), action).toBe("AGAIN");
      expect(verdictOf({ action, attempts: 11 }, maybe, false), action).toBe("OVER");
      expect(verdictOf({ action, attempts: 3 }, { sent: "NO", again: false, code: "KEY_REFUSED" }, false), action).toBe("AGAIN");
      for (const code of ["REFUSED", "NOT_KNOWN", "DISCONNECTED"]) expect(verdictOf({ action, attempts: 1 }, { sent: "NO", again: false, code }, true), code).toBe("OVER");
    }
  });
});

const within = <T>(orgSlug: string, work: () => T): T => tenantContext.run({ orgId: "o", orgSlug, client: {} } as never, work);
describe("what a service answers", () => {
  it("is a link only when it is a whole web address, and is never cut", () => {
    expect(hrServiceLink("https://jobs.example.com/1?a=b")).toBe("https://jobs.example.com/1?a=b");
    // eslint-disable-next-line sonarjs/code-eval -- text that must be refused
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "jobs.example.com", "https://user:pass@example.com/", `https://example.com/${"x".repeat(1000)}`, "", null, 7]) expect(hrServiceLink(bad), String(bad).slice(0, 40)).toBeNull();
  });
  it("is an id only in the form a message may carry", () => {
    expect(isHrExternalId("EXT-1:a.b_c")).toBe(true);
    for (const bad of ["", "a b", "<b>", "x".repeat(192), null, 7]) expect(isHrExternalId(bad)).toBe(false);
  });
});

describe("a signed letter that is filed with the person", () => {
  const request = { kind: "E_SIGNATURE", status: "DONE", offerId: "o1", offerVersion: 2, provider: "MANUAL" };
  const offer = { id: "o1", status: "ACCEPTED", version: 2, letterFiledAt: new Date(), erasedAt: null };
  it("is the letter of the version they accepted, and not made up by the test connection", () => {
    expect(isSignedAcceptedLetter(request, offer)).toBe(true);
    for (const other of [{ offerVersion: 1 }, { offerVersion: null }, { provider: "TEST" }, { status: "OPEN" }, { kind: "BACKGROUND_CHECK" }, { offerId: "o2" }]) expect(isSignedAcceptedLetter({ ...request, ...other }, offer), JSON.stringify(other)).toBe(false);
    for (const other of [{ status: "SENT" }, { version: 3 }, { letterFiledAt: null }, { erasedAt: new Date() }]) expect(isSignedAcceptedLetter(request, { ...offer, ...other }), JSON.stringify(other)).toBe(false);
    expect(isSignedAcceptedLetter(request, null)).toBe(false);
  });
});

describe("the services on offer", () => {
  it("hold no test service unless the server says so, in every environment", () => {
    for (const NODE_ENV of ["development", "test", "production"] as const) {
      set({ NODE_ENV, HR_TEST_CONNECTIONS: [] });
      for (const kind of hrServiceKinds) {
        expect(within("demo", () => hrServiceProviders(kind)), `${NODE_ENV} ${kind}`).toEqual([]);
        expect(within("demo", () => hrServiceProvider(kind, "TEST"))).toBeNull();
      }
    }
  });
  it("offer the test service to the workspaces that are named, and to no other", () => {
    set({ HR_TEST_CONNECTIONS: ["demo"] });
    for (const kind of hrServiceKinds) {
      expect(within("demo", () => hrServiceProviders(kind).map((p) => [p.name, p.test]))).toEqual([["Test connection (no real service)", true]]);
      expect(within("acme", () => hrServiceProviders(kind))).toEqual([]);
      expect(hrServiceProviders(kind)).toEqual([]);
    }
  });
  it("read the names from the setting, where true names nobody", () => {
    for (const none of ["", "true", "false", "1", " , "]) expect(workspaceNamesOf(none)).toEqual([]);
    expect(workspaceNamesOf(" Demo, training ,true")).toEqual(["demo", "training"]);
  });
  it("name vendors with what to ask them, and claim no connection to any", () => {
    for (const kind of hrServiceKinds) {
      expect(HR_SERVICE_VENDORS[kind].length).toBeGreaterThan(1);
      expect(HR_SERVICE_VENDOR_QUESTIONS[kind].length).toBeGreaterThan(2);
    }
  });
  it("the test service gives a repeat the same id, and refuses a short key", async () => {
    const provider = hrTestProvider("JOB_BOARD");
    const values = { key: "invented-key", answer: "LATER" };
    const call = { action: "PUBLISH" as const, onceKey: "r1:PUBLISH", externalId: null, payload: null };
    expect(await provider.send(values, call)).toEqual(await provider.send(values, call));
    expect(await provider.send(values, { ...call, onceKey: "r2:PUBLISH" })).not.toEqual(await provider.send(values, call));
    await expect(provider.check({ ...values, key: "short" })).rejects.toMatchObject({ code: "KEY_REFUSED" });
  });
});

describe("what a person sends", () => {
  const check = { by: "SERVICE", checks: ["IDENTITY"], agreed: true, consentHow: "FORM", consentOn: "2027-01-04" };
  it("no check starts without the person's consent, how it was given and when", () => {
    expect(hrCheckStartSchema.safeParse(check).success).toBe(true);
    for (const missing of ["agreed", "consentHow", "consentOn"]) expect(hrCheckStartSchema.safeParse({ ...check, [missing]: undefined }).success, missing).toBe(false);
    expect(hrCheckStartSchema.safeParse({ ...check, agreed: false }).success).toBe(false);
    expect(hrCheckStartSchema.safeParse({ ...check, checks: [] }).success).toBe(false);
  });
  it("only a web address as the link of a posting", () => {
    const posting = { by: "HAND", title: "Campus board", openedOn: "2027-01-04", url: "" };
    expect(hrPostingStartSchema.safeParse(posting).success).toBe(true);
    // eslint-disable-next-line sonarjs/code-eval -- text that must be refused
    for (const url of ["javascript:alert(1)", "example.com", "data:text/html,x"]) expect(hrPostingStartSchema.safeParse({ ...posting, url }).success, url).toBe(false);
  });
  it("the text to post holds the job's words and where to apply, and nothing about money", () => {
    const text = hrPostingText({ code: "JOB-0001", title: "Tester", description: "You test things.", skills: ["SQL"], location: "Pune", workMode: "HYBRID", employmentType: "FULL_TIME", experienceMin: 2, experienceMax: null, lastDay: "2027-02-01", url: "https://acme.example.com/careers/tester" });
    for (const part of ["Tester", "Pune, Hybrid, Full time", "2 years or more", "Skills: SQL", "You test things.", "Apply by 2027-02-01.", "https://acme.example.com/careers/tester"]) expect(text).toContain(part);
  });
  it("every error has plain words", () => {
    for (const words of Object.values(HR_SERVICE_ERRORS)) expect(words).toMatch(/^[A-Z].*\.$/);
  });
});

describe("the migrations", () => {
  const url = (path: string) => new URL(`../../prisma/${path}`, import.meta.url);
  const read = (path: string) => readFileSync(url(path), "utf8").replace(/\r\n/g, "\n");
  const TENANT = "20270108100000_hr_outside_services";
  const CONTROL = "20270108100000_hr_outside_services_entitlement";
  const AFTER = "20270109100000_hr_outside_services_after_sending";
  const code = (path: string) => read(`${path}/migration.sql`).split("\n").filter((line) => !line.startsWith("--")).join("\n");
  const [tenant, control] = [code(`migrations/${TENANT}`), code(`control/migrations/${CONTROL}`)];

  it("leave outside services off for every workspace that exists", () => {
    expect(tenant).toMatch(/`connectorsEnabled` BOOLEAN NOT NULL DEFAULT false/);
    expect(read("schema.prisma").split("\nmodel HrmsSettings {\n")[1].split("\n}")[0]).toMatch(/^ +connectorsEnabled +Boolean +@default\(false\)/m);
  });
  it("add only what is missing, and take nothing away", () => {
    expect(isRerunnable(fileURLToPath(url("control/migrations")), CONTROL)).toBe(true);
    expect(tenant).not.toMatch(/CREATE TABLE (?!IF NOT EXISTS)/);
    expect(tenant.match(/ADD COLUMN/g)).toHaveLength(tenant.match(/IF\(@col = 0,/g)!.length);
    for (const sql of [tenant, control]) expect(sql).not.toMatch(/\b(DROP|DELETE FROM|MODIFY|TRUNCATE)\b/);
  });
  it("the columns for what happens after sending are only added, and write no notice for anybody who is there already", () => {
    const after = code(`migrations/${AFTER}`);
    for (const id of [TENANT, AFTER]) expect(isRerunnable(fileURLToPath(url("migrations")), id), id).toBe(true);
    expect(after.match(/ADD COLUMN/g)).toHaveLength(after.match(/IF\(@col = 0,/g)!.length);
    expect(after).toContain("`noticeDueAt` DATETIME(3) NULL");
    expect(after).not.toMatch(/\b(UPDATE|DROP|DELETE FROM|MODIFY|TRUNCATE)\b/);
  });
  it("sell them as PLAN_TIER_LIMITS says", () => {
    const update = control.split(";").map((s) => s.trim()).filter((s) => s.startsWith("UPDATE"));
    expect(update).toHaveLength(1);
    for (const tier of ["STARTER", "TEAM", "ENTERPRISE"] as const) expect(update[0].includes(`'${tier}'`), tier).toBe(PLAN_TIER_LIMITS[tier].hrmsConnectorsEnabled);
  });
});

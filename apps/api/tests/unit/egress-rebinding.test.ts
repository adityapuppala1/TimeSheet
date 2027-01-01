/**
 * DNS rebinding, with real sockets: a name that answers with a public address when it is checked and with this computer's own
 * address when the connection is made. Every feature that calls an address somebody typed is run against a real server here,
 * and that server must never hear of it.
 *
 * Only the two name lookups are stubbed: `dns/promises` is what the check before the call asks, `dns.lookup` is what the
 * connection asks (Node's own fetch as well, which is why these tests failed before utils/egress.ts had `egressFetch`).
 */
import { createServer, type IncomingMessage, type RequestListener, type Server } from "node:http";
import { createServer as createTlsServer } from "node:https";
import dns from "node:dns";
import dnsPromises from "node:dns/promises";
import type { AddressInfo } from "node:net";
import tls from "node:tls";
import { gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { IDP_A_CERT, IDP_A_KEY } from "../helpers/saml-idp.js";

const PUBLIC = "93.184.216.34";
const HOST = "rebind.example.com";

vi.mock("../../src/config/env.js", async (original) => {
  const real = await original<{ env: Record<string, unknown> }>();
  return { ...real, env: { ...real.env, NODE_ENV: "production", ALLOW_PRIVATE_NETWORK_EGRESS: false } };
});
const backupOrg = { id: "o", slug: "acme", name: "Acme", planTier: "ENTERPRISE", database: { databaseName: "not a name" }, backupPolicy: { alertOnFailure: true, encryptedAlertWebhook: "", destination: { id: "d", name: "S3" } } };
const alertRow = { id: "global", webhookUrl: "", encryptedWebhookSecret: null };
vi.mock("../../src/config/control-prisma.js", () => ({
  controlPrisma: {
    platformAlertSettings: { findUnique: vi.fn(async () => alertRow), update: vi.fn(async () => alertRow) },
    organization: { findUnique: async () => backupOrg },
    planTierLimit: { findUnique: async () => null },
    backupRun: { create: async () => ({ id: "r" }), update: async () => ({ id: "r" }) },
    orgBackupPolicy: { update: async () => ({}) }
  }
}));

const egress = await import("../../src/utils/egress.js");
const { attemptWebhookDelivery } = await import("../../src/services/webhook-dispatch.service.js");
const { sendChatReply } = await import("../../src/services/chat-outbound.service.js");
const { callOpenAICompatible, listAvailableOpenAICompatibleModels } = await import("../../src/services/ai.service.js");
const { deliverAlertWebhook } = await import("../../src/services/platform-alerts.service.js");
const { runBackup } = await import("../../src/services/backup.service.js");
const { encryptSecret } = await import("../../src/utils/encryption.js");
const { testSamlConnection } = await import("../../src/services/sso-validation.service.js");
const { defaultNativeStoreIo } = await import("../../src/services/native-model-store.service.js");

const servers: Server[] = [];
const heard: string[] = [];
async function serve(listener: RequestListener): Promise<number> {
  const server = createServer((req, res) => {
    heard.push(`${req.method} ${req.url}`);
    listener(req, res);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}
const bodyOf = async (req: IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString();
};

/** What the connection is told, whoever asks. */
function connectsTo(...addresses: string[]): void {
  vi.spyOn(dns, "lookup").mockImplementation(((_host: string, options: { all?: boolean }, done: (e: null, a: unknown, f?: number) => void) => {
    if (options.all) done(null, addresses.map((address) => ({ address, family: 4 })));
    else done(null, addresses[0], 4);
  }) as never);
}

beforeEach(() => {
  heard.length = 0;
  vi.spyOn(dnsPromises, "lookup").mockResolvedValue([{ address: PUBLIC, family: 4 }] as never);
  connectsTo("127.0.0.1");
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => servers.forEach((server) => server.close()));

describe("a name that is public when checked and private when connected to", () => {
  let port: number;
  beforeAll(async () => {
    port = await serve((_req, res) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: [{ id: "inner-secret" }], choices: [{ message: { content: "inner-secret" } }] })));
  });
  const url = () => `http://${HOST}:${port}/inner`;

  it("gets no webhook", async () => {
    expect(await attemptWebhookDelivery(url(), "s", "ticket.created", "{}")).toMatchObject({ ok: false, status: "failed" });
    expect(heard).toEqual([]);
  });

  it("gets no Google Chat message", async () => {
    await expect(sendChatReply({ googleChatWebhookUrl: url() } as never, { platform: "GOOGLE_CHAT" } as never, "hello")).rejects.toThrow();
    expect(heard).toEqual([]);
  });

  it("gets no question and no key of an AI provider", async () => {
    await expect(callOpenAICompatible({ baseUrl: url(), provider: "OPENAI_COMPATIBLE" }, "key", { model: "m", maxTokens: 5, prompt: "p" } as never)).rejects.toThrow();
    await expect(listAvailableOpenAICompatibleModels(url(), "key")).rejects.toThrow();
    expect(heard).toEqual([]);
  });

  it("gets no platform alert", async () => {
    alertRow.webhookUrl = url();
    expect(await deliverAlertWebhook({ a: 1 })).toMatchObject({ ok: false, status: "failed" });
    expect(heard).toEqual([]);
  });

  it("gets no alert of a failed backup", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    for (const address of [url(), `http://127.0.0.1:${port}/inner`]) {
      backupOrg.backupPolicy.encryptedAlertWebhook = encryptSecret(address);
      await runBackup("o", { kind: "MANUAL", actorLabel: "x" }).catch(() => undefined);
    }
    expect(heard).toEqual([]);
    expect(warned.mock.calls.flat().filter((line) => /alert webhook failed.*private or loopback/.test(String(line)))).toHaveLength(2);
  });

  it("gets no test of a sign-on address", async () => {
    expect(await testSamlConnection({ idpEntityId: "x", idpSsoUrl: url(), idpCertificate: IDP_A_CERT })).toMatchObject({ ok: false });
    expect(heard).toEqual([]);
  });

  it("gets no download of a model", async () => {
    await expect(defaultNativeStoreIo.fetch(url(), { headers: {}, signal: AbortSignal.timeout(5000), redirect: "manual" })).rejects.toThrow();
    expect(heard).toEqual([]);
  });

  it("is refused when only one of its addresses is private", async () => {
    connectsTo(PUBLIC, "127.0.0.1");
    await expect(egress.egressFetch(url())).rejects.toThrow(/private or loopback/);
    expect(heard).toEqual([]);
  });

  it("is refused by its number, which asks no lookup at all", async () => {
    await expect(egress.egressFetch(`http://127.0.0.1:${port}/inner`)).rejects.toThrow(/private or loopback/);
    await expect(egress.egressFetch(`http://[::ffff:127.0.0.1]:${port}/inner`)).rejects.toThrow(/private or loopback/);
    expect(heard).toEqual([]);
  });
});

/** The same call with a lookup that allows this computer: what an allowed address gets. */
describe("an allowed address", () => {
  const call = (url: string, init?: RequestInit) => egress.fetchThrough(dns.lookup as never)(url, init);

  it("gets method, headers and body, and its answer comes back", async () => {
    const port = await serve(async (req, res) => {
      const body = await bodyOf(req);
      res.writeHead(201, { "content-type": "application/json", "x-two": "b" }).end(JSON.stringify({ method: req.method, host: req.headers.host, type: req.headers["content-type"], mine: req.headers["x-mine"], body }));
    });
    const answer = await call(`http://${HOST}:${port}/x?y=1`, { method: "POST", headers: { "X-Mine": "1" }, body: new URLSearchParams({ a: "b c" }) });
    expect(answer).toBeInstanceOf(Response);
    expect([answer.status, answer.ok, answer.headers.get("x-two")]).toEqual([201, true, "b"]);
    expect(await answer.json()).toEqual({ method: "POST", host: `${HOST}:${port}`, type: "application/x-www-form-urlencoded;charset=UTF-8", mine: "1", body: "a=b+c" });
  });

  it("is not followed anywhere else", async () => {
    const port = await serve((_req, res) => res.writeHead(307, { location: "https://169.254.169.254/latest/meta-data/" }).end());
    const answer = await call(`http://${HOST}:${port}/`, { method: "POST", body: "{}" });
    expect([answer.status, answer.ok, answer.headers.get("location")]).toEqual([307, false, "https://169.254.169.254/latest/meta-data/"]);
    expect(heard).toEqual(["POST /"]);
  });

  it("may answer packed, or with nothing", async () => {
    const port = await serve((req, res) => (req.url === "/none" ? res.writeHead(204).end() : res.writeHead(200, { "content-encoding": "gzip" }).end(gzipSync("plain words"))));
    expect(await (await call(`http://${HOST}:${port}/`)).text()).toBe("plain words");
    expect((await call(`http://${HOST}:${port}/none`)).body).toBeNull();
  });

  it("is given up on when the caller's time is over, before and during the answer", async () => {
    const port = await serve((req, res) => {
      if (req.url === "/half") res.writeHead(200).write("half");
    });
    await expect(call(`http://${HOST}:${port}/`, { signal: AbortSignal.timeout(100) })).rejects.toThrow();
    const half = await call(`http://${HOST}:${port}/half`, { signal: AbortSignal.timeout(300) });
    await expect(half.text()).rejects.toThrow();
  });

  it("must show a certificate for the name that was asked for", async () => {
    // Trusted here, so that the name is the only thing wrong with it.
    const trust = tls as unknown as { getCACertificates(): string[]; setDefaultCACertificates(all: string[]): void };
    const before = trust.getCACertificates();
    trust.setDefaultCACertificates([IDP_A_CERT]);
    const server = createTlsServer({ key: IDP_A_KEY, cert: IDP_A_CERT }, (req, res) => {
      heard.push(`${req.method} ${req.url}`);
      res.end("ok");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      await expect(call(`https://${HOST}:${(server.address() as AddressInfo).port}/`)).rejects.toMatchObject({ code: "ERR_TLS_CERT_ALTNAME_INVALID" });
      expect(heard).toEqual([]);
    } finally {
      trust.setDefaultCACertificates(before);
      server.close();
    }
  });
});

/** Role test 2027-01, finding 3: no document and no stored file may end the server when it fails half way (utils/send-safely.ts). */
import express, { type RequestHandler } from "express";
import fs from "node:fs";
import path from "node:path";
import { PassThrough, Readable } from "node:stream";
import zlib from "node:zlib";
import request from "supertest";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ find: vi.fn() }));
vi.mock("../../src/config/prisma.js", () => ({ prisma: { workAttestation: { findUnique: m.find } } }));
vi.mock("../../src/services/audit.service.js", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("../../src/services/ticket.service.js", () => ({ getGlobalTicketSettings: async () => ({ enableAttestations: true }), assertTicketVisible: async () => undefined }));
vi.mock("../../src/middleware/auth.js", () => {
  const pass: RequestHandler = (_req, _res, next) => next();
  return { requireAuth: pass, requireSuperAdmin: pass, requirePermission: () => pass };
});

const { attestationRouter } = await import("../../src/controllers/attestation.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");
const { pdfTurn } = await import("../../src/utils/pdf-turn.js");
const { renderPdf, sendStream } = await import("../../src/utils/send-safely.js");

const uncaught: unknown[] = [];
const caught = (error: unknown) => { uncaught.push(error); };
beforeAll(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  process.on("uncaughtException", caught);
});
afterAll(() => {
  process.off("uncaughtException", caught);
  vi.restoreAllMocks();
});

const app = (handler?: RequestHandler) => {
  const one = express().disable("x-powered-by");
  if (handler) one.get("/file", handler);
  return one.use("/attestations", attestationRouter).use(errorHandler);
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
const whole = {
  attestation: { reference: "R-1", generatedAt: "", generatedBy: null, project: { code: "P", name: "Project", clientName: null }, period: { start: "2026-12-01", end: "2026-12-31" }, currency: "INR" },
  summary: { totalHours: 8, billableHours: 8, unratedHours: 0, totalAmount: 800, entryCount: 1, contributorCount: 1, identityVerifiedEntries: 0, approvedEntries: 1 },
  workItems: [], contributors: [], approvals: [], caveats: []
};
const row = (payload: unknown) => m.find.mockResolvedValue({ id: "a1", projectId: "p1", reference: "R-1", status: "ISSUED", payloadHash: "h".repeat(64), payload });

it.each([[{}], [null], [{ ...whole, summary: {} }], [{ ...whole, workItems: undefined }]])("an incomplete statement is a readable 422, and nothing ends the server (%#)", async (payload) => {
  row(payload);
  const res = await request(app()).get("/attestations/a1.pdf");
  await settle();
  expect(uncaught).toEqual([]);
  expect(res.status).toBe(422);
  expect(res.body).toMatchObject({ code: "ATTESTATION_INCOMPLETE", message: expect.stringContaining("issue a new one") });
  expect(res.headers["content-disposition"]).toBeUndefined();
});

it("a whole statement is still a PDF", async () => {
  row(whole);
  const res = await request(app()).get("/attestations/a1.pdf");
  expect(res.status).toBe(200);
  expect(res.headers["content-type"]).toBe("application/pdf");
  expect(Buffer.from(res.body).subarray(0, 5).toString()).toBe("%PDF-");
});

it("a drawing that fails half way is one plain 500 without the program's own words", async () => {
  const res = await request(app(async (_req, out) => { out.send(await renderPdf({}, (doc) => { doc.text("half"); (undefined as unknown as { x: () => void }).x(); })); })).get("/file");
  await settle();
  expect(uncaught).toEqual([]);
  expect(res.status).toBe(500);
  expect(res.body).toMatchObject({ code: "PDF_FAILED", message: expect.not.stringContaining("undefined") });
});

const sending = (source: () => Readable, gunzip = false) =>
  app(async (_req, res) => {
    res.setHeader("Content-Type", "application/sql").setHeader("Content-Length", "999").setHeader("Content-Disposition", "attachment");
    await sendStream(source(), res, { gunzip });
  });

it.each([
  ["a file that is gone", () => fs.createReadStream(path.join("no", "such", "file")), false],
  ["a file that is not packed as it says", () => Readable.from([Buffer.from("not gzip at all")]), true]
] as const)("%s is a readable 500", async (_name, source, gunzip) => {
  const res = await request(sending(source, gunzip)).get("/file");
  await settle();
  expect(uncaught).toEqual([]);
  expect(res.status).toBe(500);
  expect(res.body.code).toBe("FILE_UNREADABLE");
  expect(res.headers["content-disposition"]).toBeUndefined();
});

it("sends whole files, packed ones unpacked, and empty ones", async () => {
  const big = Buffer.alloc(300_000, 7);
  const get = async (source: () => Readable, gunzip = false) =>
    (await request(app((_req, res) => sendStream(source(), res.type("bin"), { gunzip }))).get("/file").buffer(true).parse((res, done) => {
      const parts: Buffer[] = [];
      res.on("data", (part: Buffer) => parts.push(part)).on("end", () => done(null, Buffer.concat(parts)));
    })).body as Buffer;
  expect((await get(() => Readable.from([big.subarray(0, 100_000), big.subarray(100_000)], { objectMode: false }))).equals(big)).toBe(true);
  expect((await get(() => Readable.from([zlib.gzipSync(big)]), true)).equals(big)).toBe(true);
  expect((await get(() => Readable.from([], { objectMode: false }))).length).toBe(0);
});

it("somebody who left already gets nothing opened for them, and is not logged as a broken file", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const source = new Readable({ read: () => undefined });
  await sendStream(source, { destroyed: true } as never);
  expect(source.destroyed).toBe(true);
  // Leaving while the first bytes are still awaited.
  const res = Object.assign(new PassThrough(), { removeHeader: vi.fn() });
  const slow = new Readable({ read: () => undefined });
  const sendingIt = sendStream(slow, res as never);
  res.destroy();
  await sendingIt;
  expect(slow.destroyed).toBe(true);
  expect(logged).not.toHaveBeenCalled();
});

it("draws three PDFs at a time; the others wait, and after a while are told so", async () => {
  let now = 0;
  let most = 0;
  const open: (() => void)[] = [];
  const draw = () => pdfTurn(() => new Promise<void>((done) => {
    now += 1;
    most = Math.max(most, now);
    open.push(() => { now -= 1; done(); });
  }), 60);
  const first = [draw(), draw(), draw()];
  const waits = draw();
  const late = expect(draw()).rejects.toMatchObject({ statusCode: 503, code: "PDF_BUSY" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(open).toHaveLength(3);
  open[0]();
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(open).toHaveLength(4);
  await late;
  open.slice(1).forEach((done) => done());
  await Promise.all([...first, waits]);
  expect(most).toBe(3);
  // A drawing that fails gives its place back.
  for (let i = 0; i < 5; i += 1) await expect(pdfTurn(() => Promise.reject(new Error("no")), 60)).rejects.toThrow("no");
});

/** A browser that does not read: a real connection, bounded memory (services/buddy/live/connection.ts). No database. */
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Response } from "express";
import { afterAll, beforeAll, expect, it } from "vitest";
import { Connection, MAX_WAITING_BYTES } from "../../src/services/buddy/live/connection.js";
import { buddyHealth } from "../../src/services/buddy/live/health.js";

let served: { connection: Connection; res: http.ServerResponse };
const server = http.createServer((_req, res) => {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  served = { res, connection: new Connection("org-slow", res as unknown as Response, { userId: "someone", sessionId: null, authorization: "", tokenEndsAt: null, presence: true }, Date.now()) };
  served.connection.tell({ kind: "contact" });
});
beforeAll(() => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve)));
afterAll(() => server.close());
const open = () => new Promise<http.IncomingMessage>((resolve, reject) => http.get({ port: (server.address() as AddressInfo).port, host: "127.0.0.1", agent: false }, resolve).on("error", reject));
const turn = () => new Promise((resolve) => setImmediate(resolve));

it("a reader that stops is cut off once 64 KB wait for it, and one that reads never is", async () => {
  // Nobody reads this answer: a stream begins paused.
  const slow = await open();
  slow.on("error", () => undefined);
  const { connection, res } = served;
  let most = 0;
  let told = 0;
  // Far more than the operating system holds for it.
  for (; connection.open && told < 2_000_000; told += 1) {
    connection.tell({ kind: "message", chatId: 1, seq: told });
    most = Math.max(most, res.writableLength);
    if (told % 500 === 0) await turn();
  }
  expect(connection.open).toBe(false);
  expect(res.destroyed).toBe(true);
  expect(most).toBeLessThan(MAX_WAITING_BYTES + 1_000);
  expect(buddyHealth("org-slow").minutes.at(-1)).toMatchObject({ slowClosed: 1 });
  // Nothing more is kept for it.
  connection.tell({ kind: "contact" });
  expect(res.writableLength).toBeLessThan(MAX_WAITING_BYTES + 1_000);
  slow.destroy();

  const quick = await open();
  let bytes = 0;
  quick.on("data", (part: Buffer) => (bytes += part.length));
  const reading = served.connection;
  for (let i = 0; i < 20_000; i += 1) {
    reading.tell({ kind: "message", chatId: 1, seq: i });
    if (i % 200 === 0) await new Promise((resolve) => setTimeout(resolve, 1));
  }
  expect(reading.open).toBe(true);
  reading.close("SERVER");
  await new Promise((resolve) => quick.on("close", resolve));
  expect(bytes).toBeGreaterThan(20_000 * 40);
});

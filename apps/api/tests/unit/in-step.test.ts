/** middleware/in-step.ts, through a router in a router as the app has it: requests that come in together go on in ONE moment, which is all
 *  that lets Prisma read for them in one query. */
import { AsyncLocalStorage } from "node:async_hooks";
import express, { Router, type RequestHandler } from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const workspace = new AsyncLocalStorage<string>();
let moments: string[][] = [];
/** Everybody who comes here before the next tick is in the same moment, the rule by which Prisma puts lookups together. */
let open: string[] | null = null;
const look: RequestHandler = (req, res) => {
  if (!open) {
    open = [];
    moments.push(open);
    process.nextTick(() => {
      open = null;
    });
  }
  open.push(`${workspace.getStore()} ${req.query.who}`);
  res.json({ workspace: workspace.getStore() });
};

async function appOf() {
  vi.resetModules();
  const { inStep } = await import("../../src/middleware/in-step.js");
  const other = Router().get("/elsewhere", look);
  const chats = Router().use(inStep).get("/chats", look);
  const buddy = Router().use(other).use(chats);
  return express()
    .use((req, _res, next) => workspace.run(String(req.query.org), next))
    .use("/api/buddy", buddy);
}
const ask = (app: express.Express, many: number, path = "chats") => Promise.all(Array.from({ length: many }, (_, i) => request(app).get(`/api/buddy/${path}?who=${i}&org=${i % 2 ? "one" : "two"}`).expect(200)));

beforeEach(() => {
  moments = [];
  // The clock stands still: how many requests came "in one second" must not depend on how busy this machine is.
  vi.spyOn(performance, "now").mockReturnValue(10_000);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("requests that come in together", () => {
  it("go on together while it is busy, each in its own workspace", async () => {
    const app = await appOf();
    await ask(app, 110);
    moments = [];
    const answers = await ask(app, 20);
    expect(answers.map((a) => a.body.workspace)).toEqual(Array.from({ length: 20 }, (_, i) => (i % 2 ? "one" : "two")));
    expect(moments.flat().sort()).toEqual(Array.from({ length: 20 }, (_, i) => `${i % 2 ? "one" : "two"} ${i}`).sort());
    // Connections are opened one by one, so not all of them make the same step, and a slow machine needs a few more. Without steps it is 20.
    expect(moments.length).toBeLessThanOrEqual(10);
  });
  it("go on at once, one by one, while it is quiet", async () => {
    const app = await appOf();
    await ask(app, 20);
    expect(moments).toHaveLength(20);
  });
  it("and never wait for any other address", async () => {
    const app = await appOf();
    await ask(app, 110);
    moments = [];
    await ask(app, 20, "elsewhere");
    expect(moments).toHaveLength(20);
  });
});

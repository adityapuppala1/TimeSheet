/**
 * A malformed request body is a CLIENT mistake, not a server fault. Before this was handled,
 * express.json()'s SyntaxError fell through errorHandler's generic branch and became a 500 whose
 * body echoed the parser's internal message ("Expected property name … at position 1") — a status
 * lie plus a small information leak, and a stack trace in the log on every hit. These tests pin
 * that body-parser failures map to their own 4xx with a stable, non-leaky message.
 */
import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { errorHandler } from "../../src/middleware/error.js";

function buildApp() {
  const app = express();
  app.use(express.json({ limit: "1kb" }));
  app.post("/echo", (req, res) => res.json(req.body));
  app.use(errorHandler);
  return app;
}

describe("errorHandler translates body-parser failures", () => {
  it("returns 400, not 500, for malformed JSON and does not echo the parser message", async () => {
    const res = await request(buildApp())
      .post("/echo")
      .set("Content-Type", "application/json")
      .send("{bad json");

    expect(res.status).toBe(400);
    expect(res.body.message).toBe("Malformed JSON in request body.");
    // The raw parser message must not leak through.
    expect(JSON.stringify(res.body)).not.toMatch(/position|Expected property/i);
  });

  it("returns 413 for an oversized body", async () => {
    const res = await request(buildApp())
      .post("/echo")
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ big: "x".repeat(4096) }));

    expect(res.status).toBe(413);
    expect(res.body.message).toBe("Request body is too large.");
  });
});

describe("errorHandler when no database connection became free in time", () => {
  it("says so with a 503, and nothing of the driver's own words", async () => {
    const app = express();
    app.get("/x", () => {
      throw Object.assign(new Error("failed to retrieve a connection from pool (active=5 limit=5)"), { cause: { originalCode: "45028" } });
    });
    app.use(errorHandler);
    const res = await request(app).get("/x");
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ message: "Many people are using the app right now. Try again in a moment.", code: "SERVER_BUSY" });
  });
});

describe("errorHandler and the words of the database client", () => {
  it("never sends them to the caller, whichever client they are from", async () => {
    const app = express();
    app.get("/x", () => {
      throw Object.assign(new Error("Invalid `tx.session.create()` invocation in C:\\app\\auth.service.ts:516 Column: userAgent"), { name: "PrismaClientKnownRequestError", code: "P2000" });
    });
    app.use(errorHandler);
    const res = await request(app).get("/x");
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: "Something went wrong on the server. Try again in a moment." });
  });
});

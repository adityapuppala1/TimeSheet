import { once } from "node:events";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { privateAnswers } from "../../src/middleware/private-answers.js";

const app = express();
app.disable("x-powered-by");
app.use("/api", privateAnswers);
app.get("/api/me", (_req, res) => res.json({ name: "Asha" }));
app.get("/api/strict", (_req, res) => res.setHeader("Cache-Control", "no-store").json({}));
const server = app.listen(0, "127.0.0.1");
const at = (path: string, headers: Record<string, string> = {}) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { headers });

beforeAll(async () => {
  if (!server.listening) await once(server, "listening");
});
afterAll(() => {
  server.close();
});

describe("answers of the API", () => {
  it("are never kept by a proxy on the way", async () => {
    expect((await at("/api/me")).headers.get("cache-control")).toBe("private, no-cache");
  });

  it("leave a stricter header of a route alone", async () => {
    expect((await at("/api/strict")).headers.get("cache-control")).toBe("no-store");
  });

  it("cover every route: the rule stands before the first router that answers with data", () => {
    const source = readFileSync(new URL("../../src/app.ts", import.meta.url), "utf8");
    const rule = source.indexOf('\napp.use("/api", privateAnswers)');
    expect(rule).toBeGreaterThan(-1);
    for (const first of ['app.use("/api/hr-services"', 'app.use("/api/auth/sso"', 'app.use("/api/platform-admin", platformAdminRouter)', 'app.use("/api", resolveTenant)']) {
      expect(source.indexOf(`\n${first}`), first).toBeGreaterThan(rule);
    }
  });
});

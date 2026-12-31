/** The setting of the phone design against the real table: who may change it, and what each person's session says afterwards. */
import type { PhoneDesign } from "@timesheet/shared";
import request from "supertest";
import { afterAll, beforeAll, expect, it } from "vitest";
import { authRouter } from "../../src/controllers/auth.controller.js";
import { brandingRouter } from "../../src/controllers/branding.controller.js";
import { errorHandler } from "../../src/middleware/error.js";
import { signAccessToken } from "../../src/utils/security.js";
import { app, closeWorld, ids, openWorld, ORG, tenant, type Who } from "../helpers/buddy-world.js";

app.use("/api/branding", brandingRouter);
app.use("/api/auth", authRouter);
app.use(errorHandler);

const DESIGN = "/api/branding/phone-design";
const sessions = new Map<Who, string>();
async function as(who: Who, method: "get" | "put" | "patch", path: string, body?: object) {
  if (!sessions.has(who)) {
    const { id } = await tenant.session.create({ data: { userId: ids[who], refreshHash: "none", expiresAt: new Date(Date.now() + 3_600_000), lastSeenAt: new Date() }, select: { id: true } });
    sessions.set(who, id);
  }
  const asked = request(app)[method](path).set("Authorization", `Bearer ${signAccessToken(ids[who], sessions.get(who)!, ORG)}`);
  return body ? asked.send(body) : asked;
}
const ON: PhoneDesign = { enabled: true, look: "classic", fixed: false };

beforeAll(openWorld, 180_000);
afterAll(closeWorld);

it("is off for everybody until somebody switches it on", async () => {
  expect((await as("sup", "get", DESIGN)).body).toEqual({ enabled: false, look: "professional", fixed: false });
  expect((await as("ana", "get", "/api/auth/me")).body).toMatchObject({ phoneDesign: { enabled: false } });
});

it("only a super admin reads or changes it", async () => {
  for (const method of ["get", "put"] as const) expect((await as("ana", method, DESIGN, method === "put" ? ON : undefined)).status).toBe(403);
  expect((await request(app).get(DESIGN)).status).toBe(401);
  expect(await tenant.phoneDesignSettings.count()).toBe(0);
});

it("refuses half a setting and a look that does not exist", async () => {
  for (const wrong of [{ enabled: true }, { ...ON, look: "playful" }, { ...ON, more: 1 }]) expect((await as("sup", "put", DESIGN, wrong)).status).toBeGreaterThanOrEqual(400);
  expect(await tenant.phoneDesignSettings.count()).toBe(0);
});

it("reaches everybody's session, and is written down", async () => {
  const saved = await as("sup", "put", DESIGN, ON);
  expect([saved.status, saved.body]).toEqual([200, ON]);
  expect((await as("ana", "get", "/api/auth/me")).body.phoneDesign).toEqual(ON);
  expect(await tenant.auditLog.count({ where: { action: "workspace.phone_design_updated", actorId: ids.sup } })).toBe(1);
});

it("tells a visitor which design the sign-in page has, and nothing about who set it", async () => {
  const asked = await request(app).get("/api/branding");
  expect(asked.status).toBe(200);
  expect(asked.body.phoneDesign).toEqual(ON);
  expect(Object.keys(asked.body).sort()).toEqual(["displayName", "hasLogo", "logoVersion", "phoneDesign", "workspaceName"]);
});

it("still answers with the logo and the name where the table is not there yet", async () => {
  await tenant.$executeRawUnsafe("RENAME TABLE PhoneDesignSettings TO PhoneDesignSettingsAway");
  try {
    const asked = await request(app).get("/api/branding");
    expect(asked.status).toBe(200);
    expect(asked.body).toMatchObject({ workspaceName: expect.any(String), phoneDesign: { enabled: false } });
  } finally {
    await tenant.$executeRawUnsafe("RENAME TABLE PhoneDesignSettingsAway TO PhoneDesignSettings");
  }
});

it("keeps a person's own look, and nobody else's changes", async () => {
  expect((await as("ana", "patch", "/api/auth/profile", { appearance: { mode: "dark", look: "professional" } })).body.appearance).toEqual({ mode: "dark", look: "professional" });
  expect((await as("ana", "get", "/api/auth/me")).body.appearance).toEqual({ mode: "dark", look: "professional" });
  expect((await as("sup", "get", "/api/auth/me")).body.appearance).toBeNull();
  expect((await as("ana", "patch", "/api/auth/profile", { appearance: { look: "playful" } })).status).toBeGreaterThanOrEqual(400);
});

it("a look this version does not know reads as the default", async () => {
  await tenant.phoneDesignSettings.update({ where: { id: "global" }, data: { look: "gone" } });
  expect((await as("sup", "get", DESIGN)).body.look).toBe("professional");
  expect((await request(app).get("/api/branding")).body.phoneDesign.look).toBe("professional");
});

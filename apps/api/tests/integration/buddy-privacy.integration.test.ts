/** Who talks to whom is nobody's business: what the request telemetry and the access log keep of Buddy Chat, with the real app of app.ts
 *  and both of them really mounted. Invented people only. */
import request from "supertest";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { signAccessToken } from "../../src/utils/security.js";
import { closeWorld, freshChats, group, ids, openWorld, ORG, sent, tenant } from "../helpers/buddy-world.js";

// Read when the app is loaded: a workspace is found by its host name, and every request is recorded.
vi.hoisted(() => Object.assign(process.env, { ROOT_DOMAIN: "buddy.test", API_TELEMETRY_ENABLED: "true", API_TELEMETRY_SAMPLE_RATE: "1" }));
const { app } = await import("../../src/app.js");
const { flushApiTelemetry } = await import("../../src/services/api-telemetry.service.js");

beforeAll(openWorld, 120_000);
beforeEach(freshChats);
afterAll(closeWorld);

it("neither says whose chat, which chat or which person a request was about", async () => {
  const chatId = await group("ana", ["ben"]);
  const { seq } = await sent("ana", chatId, "Between us");
  await tenant.apiRequestSample.deleteMany({});
  const lines: string[] = [];
  const log = vi.spyOn(console, "info").mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
  const ask = (method: "get" | "post" | "delete", path: string) =>
    request(app)[method](`/api${path}`).set({ Host: `${ORG}.buddy.test`, Authorization: `Bearer ${signAccessToken(ids.ana, undefined as unknown as string, ORG)}` });
  try {
    await ask("get", `/buddy/chats/${chatId}/messages`).expect(200);
    await ask("get", `/buddy/chats/${chatId}/messages/${seq}/reactions`).expect(200);
    await ask("post", `/buddy/contacts/${ids.ben}`).send({ action: "INVITE" }).expect(200);
    await ask("delete", `/buddy/chats/${chatId}/members/${ids.ben}`).expect(200);
    await ask("get", `//BUDDY//chats/${chatId}/nothing/${ids.ben}`);
    await ask("get", "/notifications");
  } finally {
    log.mockRestore();
  }
  await flushApiTelemetry();

  const rows = await tenant.apiRequestSample.findMany({ select: { apiPath: true, apiName: true, userId: true } });
  const ofBuddy = rows.filter((row) => /buddy/i.test(row.apiPath));
  expect(ofBuddy).toHaveLength(5);
  expect(ofBuddy.map((row) => row.userId)).toEqual([null, null, null, null, null]);
  expect(ofBuddy.map((row) => row.apiPath)).toContain("/api/buddy/chats/:chatId/messages");
  // Everything else is recorded as before.
  expect(rows.filter((row) => row.apiPath.startsWith("/api/notifications")).map((row) => row.userId)).toEqual([ids.ana]);

  const logged = lines.filter((line) => /buddy/i.test(line));
  expect(logged).toHaveLength(5);
  expect(logged[0]).toMatch(/^GET \/api\/buddy\/chats\/:id\/messages 200 /);
  for (const kept of [...ofBuddy.map((row) => row.apiName), ...logged]) {
    expect(kept).not.toContain(ids.ben);
    expect(kept).not.toMatch(new RegExp(`/${chatId}(?:/|\\s|$)`));
  }
});

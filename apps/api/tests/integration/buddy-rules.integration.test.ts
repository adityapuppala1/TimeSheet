/** The rules a person accepts before they write in Buddy Chat (services/buddy/rules.ts). */
import { BUDDY_RULES_VERSION } from "@timesheet/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buddyForExport, buddyEraseItems } from "../../src/services/buddy/subject-record.js";
import { acceptedBy, call, closeWorld, contact, direct, freshChats, ids, inOrg, openWorld, send, sent, tenant, text } from "../helpers/buddy-world.js";

beforeAll(openWorld, 60_000);
afterAll(closeWorld);
beforeEach(freshChats);

const forget = () => tenant.buddyRulesAccepted.deleteMany({ where: { userId: ids.ana } });
const accept = (version: unknown = BUDDY_RULES_VERSION) => call("ana", "put", "/rules", { version } as object);
const status = async () => (await call("ana", "get", "/status").expect(200)).body;

describe("before the rules are accepted", () => {
  it("nothing reaches other people, and the refusal says why", async () => {
    const chat = await direct("ana", "ben");
    const { seq } = await sent("ana", chat, "From before");
    await forget();
    expect((await status()).askRules).toBe(true);
    const refused = [
      send("ana", chat, "Hello"),
      call("ana", "patch", `/chats/${chat}/messages/${seq}`, { html: "<p>Other</p>" }),
      call("ana", "put", `/chats/${chat}/messages/${seq}/reactions`, {}),
      call("ana", "post", `/chats/${chat}/messages/${seq}/forward`, {}),
      call("ana", "post", `/chats/${chat}/files`, {}),
      call("ana", "post", `/chats/${chat}/picture`, {}),
      call("ana", "post", `/chats/${chat}/pending/1/rest`, {}),
      call("ana", "patch", `/chats/${chat}`, { name: "Other" }),
      call("ana", "put", `/chats/${chat}/messages/${seq}/pin`, { pinned: true }),
      call("ana", "post", `/chats/${chat}/members`, { userIds: [ids.ben] }),
      call("ana", "post", "/stream/typing", {}),
      call("ana", "post", "/groups", { name: "Lunch", userIds: [ids.ben] }),
      contact("ana", "ben", "INVITE", "Hi")
    ];
    for (const request of refused) expect((await request.expect(403)).body.code).toBe("BUDDY_RULES");
    expect(await tenant.buddyMessage.count()).toBe(1);
  });

  it("reading, reporting, blocking and deleting go on", async () => {
    const chat = await direct("ana", "ben");
    const own = await sent("ana", chat, "Mine");
    const theirs = await sent("ben", chat, "Theirs");
    await forget();
    await call("ana", "get", `/chats/${chat}/messages`).expect(200);
    expect((await call("ana", "post", `/chats/${chat}/messages/${theirs.seq}/report`, { reason: "OTHER", note: "Please look" })).body.code).not.toBe("BUDDY_RULES");
    await call("ana", "delete", `/chats/${chat}/messages/${own.seq}`).expect(200);
    await contact("ana", "ben", "BLOCK").expect(200);
  });
});

describe("accepting", () => {
  it("opens the chat once, for this version only, and keeps the first moment", async () => {
    const chat = await direct("ana", "ben");
    await forget();
    await accept(BUDDY_RULES_VERSION + 1).expect(422);
    await Promise.all([accept().expect(204), accept().expect(204), accept().expect(204)]);
    const first = await tenant.buddyRulesAccepted.findUniqueOrThrow({ where: { userId: ids.ana } });
    await accept().expect(204);
    expect(await tenant.buddyRulesAccepted.findUniqueOrThrow({ where: { userId: ids.ana } })).toEqual(first);
    expect((await status()).askRules).toBeUndefined();
    await send("ana", chat, "Hello").expect(201);
  });

  it("is asked again after an older version", async () => {
    const chat = await direct("ana", "ben");
    await tenant.buddyRulesAccepted.update({ where: { userId: ids.ana }, data: { version: BUDDY_RULES_VERSION - 1 } });
    expect((await status()).askRules).toBe(true);
    await send("ana", chat, "Hello").expect(403);
    await accept().expect(204);
    await call("ana", "post", `/chats/${chat}/messages`, text("Hello")).expect(201);
  });

  it("is part of a person's own record and of what is erased", async () => {
    await forget();
    expect(await inOrg(() => buddyEraseItems(tenant as never, ids.ana))).toEqual([]);
    await acceptedBy("ana");
    expect(await inOrg(() => buddyEraseItems(tenant as never, ids.ana))).not.toEqual([]);
    expect(JSON.stringify(await inOrg(() => buddyForExport("self", ids.ana)))).toContain("Rules accepted");
  });
});

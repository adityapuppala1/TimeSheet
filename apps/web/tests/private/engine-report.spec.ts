/** What leaves this device with a report: the message and what was ticked, as they were sealed, and only for whom it was opened. */
import { createHmac } from "node:crypto";
import { ASHA as ASHA_ID, BEN, expect, test, type Desk } from "./engine-help.ts";

type Body = { chatId: number; reason: string; message: { body: string; opening: string }; earlier: { body: string; opening: string }[] };
/** Plays the server's answer, and keeps what came. */
async function listen(desk: Desk): Promise<Body[]> {
  const came: Body[] = [];
  await desk.page.route("**/api/buddy/private/reports", async (route) => {
    came.push(route.request().postDataJSON());
    await route.fulfill({ status: 201, json: { messageId: "m", at: new Date().toISOString(), proof: "PROVEN" } });
  });
  return came;
}
type Chosen = { from: string; device: string; id: string };
const chosen = async (desk: Desk, text: string): Promise<Chosen> => (await desk.chat()).lines.find((one: any) => one.message?.text === text).message;
const told = (body: Body["message"]) => JSON.parse(body.body).text;

test("a report holds the message and the ticked ones exactly as they were sealed", async ({ pair }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  await ben.shows(["one"]);
  await ben.say("two");
  await asha.say("three");
  await asha.say("bad");
  await asha.say("after it");
  await ben.shows(["one", "two", "three", "bad", "after it"]);
  const came = await listen(ben);
  const bad = await chosen(ben, "bad");
  const seen = await ben.page.evaluate(async ([user, bad]) => {
    const held = window.door.reportable({ chatId: 1, userId: user }, bad);
    await held.send([held.earlier[2], held.earlier[0], { ...held.message, text: "made up" }], { reason: "THREAT" });
    return [held.message.text, held.earlier.map((one: any) => [one.text, one.from])];
  }, [ASHA_ID, bad] as const);
  expect(seen).toEqual(["bad", [["one", ASHA_ID], ["two", BEN], ["three", ASHA_ID]]]);
  expect(came).toHaveLength(1);
  // In their order in the chat, not in that of the ticks, and only messages of this chat.
  expect([Object.keys(came[0]).sort(), told(came[0].message), came[0].earlier.map(told)]).toEqual([["chatId", "earlier", "message", "reason"], "bad", ["one", "three"]]);
  // What the server stored when it was sent fits: this is what makes the proof.
  const stored = [...ben.site.api.messages.values()].map((one: any) => one.commitment.replace(/=+$/, ""));
  for (const one of [came[0].message, ...came[0].earlier]) expect(stored).toContain(createHmac("sha256", Buffer.from(one.opening, "base64")).update(one.body, "utf8").digest("base64").replace(/=+$/, ""));
});

test("not one's own, not one that was taken back, and not in another chat; one that was on the screen can still be sent", async ({ pair }) => {
  const [asha, ben] = await pair();
  await asha.say("bad");
  await ben.shows(["bad"]);
  await ben.say("mine");
  const came = await listen(ben);
  const [bad, mine] = [await chosen(ben, "bad"), await chosen(ben, "mine")];
  const has = (one: Chosen, chatId = 1, userId = ASHA_ID) => ben.page.evaluate(([one, chatId, userId]) => Boolean(window.door.reportable({ chatId, userId }, one)), [one, chatId, userId] as const);
  expect([await has(bad), await has(mine), await has(bad, 2), await has(bad, 1, "u3"), await has({ ...bad, id: "nothing" })]).toEqual([true, false, false, false, false]);
  await ben.page.evaluate(([user, bad]) => void Object.assign(window, { held: window.door.reportable({ chatId: 1, userId: user }, bad) }), [ASHA_ID, bad] as const);
  await asha.do("deleteForBoth", 1, (await asha.chat()).lines[0].message);
  await asha.sent();
  await ben.shows(["(deleted)", "mine"]);
  expect(await has(bad)).toBe(false);
  await ben.page.evaluate(() => (window as any).held.send([], { reason: "SPAM" }));
  expect(came.map((one) => told(one.message))).toEqual(["bad"]);
});

test("nothing goes out for somebody else who signed in, nor after signing out", async ({ pair }) => {
  const [asha, ben] = await pair();
  await asha.say("bad");
  await ben.shows(["bad"]);
  const came = await listen(ben);
  await ben.page.evaluate(([user, bad]) => void Object.assign(window, { held: window.door.reportable({ chatId: 1, userId: user }, bad) }), [ASHA_ID, await chosen(ben, "bad")] as const);
  const send = () => ben.page.evaluate(() => (window as any).held.send([], { reason: "SPAM" }).then(() => "sent", (error: unknown) => window.door.whyOf(error)));
  await ben.page.evaluate(() => window.signIn("u3", "browser-of-u2"));
  await ben.do("openPrivate");
  expect(await send()).toBe("CLOSED");
  await ben.page.evaluate(() => void window.signOut({ endSession: async () => undefined, clearLocal: () => undefined }));
  expect(await send()).toBe("CLOSED");
  expect(came).toEqual([]);
});

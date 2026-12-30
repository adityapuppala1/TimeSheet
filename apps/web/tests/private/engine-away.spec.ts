/** Being away for a moment: this browser offline, the other person between two identities, and two ways into a chat at once. */
import { ASHA, BEN, expect, test, type Desk } from "./engine-help.ts";

const online = (desk: Desk) => desk.page.evaluate(() => window.dispatchEvent(new Event("online")));
const left = (desk: Desk) => desk.asked("POST /chats/1/messages").length;

test("back online: the inbox is looked at now, without a word of the live connection, and rounds stay apart", async ({ pair }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  await ben.shows(["one"]);
  // Until its rounds are over. The next one would come after a minute.
  await ben.page.waitForTimeout(4000);
  await asha.say("two");
  await asha.say("three");
  const rounds = () => ben.asked(/^GET .inbox/).length;
  const before = rounds();
  await ben.page.waitForTimeout(1500);
  expect([await ben.lines(), rounds()]).toEqual([["one"], before]);
  for (let at = 0; at < 10; at++) await online(ben);
  await expect.poll(() => ben.lines(), { timeout: 15_000 }).toEqual(["one", "two", "three"]);
  await ben.page.waitForTimeout(3000);
  // The first one, one for all that came during it, and what is asked for right after a round.
  expect(rounds() - before).toBeLessThanOrEqual(4);
});

/** Ben has pressed "Start again", and his new device is not there yet. */
const between = (site: Desk["site"]) => site.api.end(BEN, site.api.devices.filter((one) => one.user === BEN), "STARTED_AGAIN");

test("the other person has no device for a moment: nothing leaves, and then the changed identity is said", async ({ pair, site, desk }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  await ben.shows(["one"]);
  const before = left(asha);
  between(site);
  await asha.do("sendText", 1, "two");
  await asha.page.waitForTimeout(3500);
  // More than one try, and it hasn't stopped.
  expect((await asha.chat()).outgoing).toMatchObject([{ text: "two", state: "SENDING", why: null, maybeSent: false }]);
  const again = await (await desk(BEN, "elsewhere")).setUp();
  expect(await asha.notSent()).toBe("IDENTITY_CHANGED");
  expect(left(asha)).toBe(before);
  expect(again.waiting).toEqual([]);
});

test("the other person comes back with the same identity: it goes by itself", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  await ben.shows(["one"]);
  let away = true;
  // As after a block, which looks like somebody without a device.
  site.api.malice.query = (answer, asker) => {
    if (away && asker === ASHA) answer.device_keys[`@${BEN}:w1`] = {};
  };
  await asha.do("sendText", 1, "two");
  await asha.page.waitForTimeout(3500);
  expect((await asha.chat()).outgoing[0].state).toBe("SENDING");
  away = false;
  await asha.sent();
  await ben.shows(["one", "two"]);
});

test("no device for long: it stops and says so, and once there is another identity it says that", async ({ pair, site, desk }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  await ben.shows(["one"]);
  const before = left(asha);
  between(site);
  await asha.do("sendText", 1, "two");
  expect(await asha.notSent()).toBe("NOBODY_TO_SEND_TO");
  const thief = await (await desk(BEN, "elsewhere")).setUp();
  // The chat is on the screen, so its person's keys are looked at.
  await asha.do("showChat", 1);
  const why = async () => (await asha.chat()).outgoing[0].why;
  expect(await why()).toBe("IDENTITY_CHANGED");
  await asha.reload();
  await expect.poll(why).toBe("IDENTITY_CHANGED");
  // Accepted: still stopped, and still for the reason that it was written to somebody else.
  await asha.do("goOn", 1, (await asha.do("securityNumberOf", 1)).key);
  await asha.page.waitForTimeout(2500);
  expect([await why(), left(asha)]).toEqual(["IDENTITY_CHANGED", before]);
  await asha.do("retry", 1);
  await asha.sent();
  await thief.shows(["(earlier)", "two"]);
});

test("'They match' and the live connection at the same moment: the chats are opened once", async ({ desk }) => {
  const asha = await (await desk(ASHA)).setUp();
  const phone = await (await desk(ASHA, "phone")).open();
  // eslint-disable-next-line sonarjs/no-hardcoded-passwords -- the made-up server's password for made-up people
  await phone.do("setUp", { name: "Phone", password: "right" });
  const id = phone.here.id;
  const [there, here] = [await phone.do("joining", id), await asha.do("joining", id)];
  await asha.do("joinMatches", here.compared);
  // Slow, so that both are on their way together.
  await phone.page.route("**/buddy/private/chats", async (route) => {
    await new Promise((done) => setTimeout(done, 1500));
    await route.continue();
  });
  const pressed = phone.do("joinMatches", there.compared);
  for (let at = 0; at < 12; at++) {
    await phone.event();
    await phone.page.waitForTimeout(150);
  }
  expect(await pressed).toBeUndefined();
  await expect.poll(phone.phase).toBe("OPEN");
  await phone.page.waitForTimeout(3000);
  expect(phone.asked("GET /chats")).toHaveLength(1);
});

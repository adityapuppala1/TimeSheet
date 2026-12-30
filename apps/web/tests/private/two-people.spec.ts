import { ASHA, BEN, expect, join, test } from "./help.ts";

test("two people, one with two devices: both ways, reload, offline, out of order", async ({ seat, site }) => {
  const asha = await seat(ASHA, "A1");
  const phone = await seat(ASHA, "A2", { identity: false });
  const ben = await seat(BEN, "B1");
  await join(asha, phone);

  await asha.send(BEN, "one: Grüße 👋");
  expect(await ben.receive()).toEqual(["one: Grüße 👋"]);
  expect(await phone.receive()).toEqual(["one: Grüße 👋"]);
  await ben.send(ASHA, "two");
  expect(await asha.receive()).toEqual(["one: Grüße 👋", "two"]);
  expect(await phone.receive()).toEqual(["one: Grüße 👋", "two"]);
  await phone.send(BEN, "three, from the phone");
  expect(await ben.receive()).toContain("three, from the phone");
  expect(await asha.receive()).toContain("three, from the phone");

  for (const one of [asha, phone, ben]) await one.open({ create: false }); // a reload: new page, same stores
  await ben.send(ASHA, "after the reload");
  await asha.send(BEN, "back");
  for (const one of [asha, phone]) expect(await one.receive()).toContain("after the reload");
  expect(await ben.receive()).toContain("back");

  await phone.page.goto("about:blank"); // offline
  for (let i = 0; i < 5; i++) await ben.send(ASHA, `offline ${i}`);
  await phone.open();
  expect(phone.inbox.length).toBe(5);
  phone.inbox.reverse();
  expect((await phone.receive()).filter((text) => text.startsWith("offline"))).toHaveLength(5);
  for (const one of [asha, phone, ben]) {
    expect(await one.get("problems")).toEqual([]);
    expect(await one.get("held")).toEqual([]);
  }

  // The server never got a word of it.
  const all = site.office.seen.join("\n");
  for (const word of ["Grüße", "three, from", "offline 1", "after the reload"]) expect(all).not.toContain(word);
});

test("a session that broke: an empty message of ours makes a new one", async ({ seat }) => {
  const asha = await seat(ASHA, "A1"), ben = await seat(BEN, "B1", { probe: true });
  await asha.send(BEN, "one");
  await ben.receive();
  const old = await ben.page.evaluate(async () => window.store.copy(await window.store.library()));
  await ben.send(ASHA, "two");
  await asha.receive();
  // Ben's browser goes back to an older copy of its store, two hours later: the ratchet no longer fits.
  await ben.do("close");
  await ben.page.evaluate(async (copy) => window.store.put(await window.store.library(), copy), old);
  await ben.page.addInitScript(() => { const real = Date.now; Date.now = () => real() + 2 * 3600_000; }); // the library repairs a session once an hour at most
  await ben.open();
  await asha.send(BEN, "lost");
  await ben.receive();
  expect(await ben.get("problems")).toEqual(["NOT_OPENED"]);
  await ben.send(ASHA, "", undefined, "SESSION");
  expect(await ben.get("refused")).toEqual([]); // the library offers no message of its own for this
  expect(ben.asked("/keys/claim")).toBeGreaterThan(0);
  await asha.receive();
  await asha.send(BEN, "works again");
  expect(await ben.receive()).toContain("works again");
  expect(await asha.get("problems")).toEqual([]);
});

test("a crash between opening and saving loses that one message here, and no other", async ({ seat }) => {
  const asha = await seat(ASHA, "A1"), ben = await seat(BEN, "B1");
  await asha.send(BEN, "zero");
  await ben.receive();
  for (const text of ["one", "two", "three"]) await asha.send(BEN, text);
  await ben.page.evaluate(() => {
    let count = 0;
    window.chat.beforeSaving = () => (++count === 2 ? new Promise(() => { (window as any).stuck = true; }) : Promise.resolve());
    void window.chat.receive();
  });
  await ben.page.waitForFunction(() => (window as any).stuck);
  await ben.open({ create: false }); // the tab died between the library's save and ours
  expect(await ben.texts()).toEqual(["one", "zero"]);
  expect(ben.inbox.length).toBe(2); // it was not confirmed, so it comes again
  expect(await ben.receive()).toEqual(["one", "three", "zero"]);
  expect(await ben.get("problems")).toEqual(["NOT_OPENED"]); // "This message couldn't be opened here. Ask for it again."
  expect(ben.inbox.length).toBe(0);
  await ben.send(ASHA, "answer");
  expect(await asha.receive()).toContain("answer");
});

test("a set-up that lost its answer sends the same identity again", async ({ seat, site }) => {
  const asha = await seat(ASHA, "A1", { identity: false, probe: true });
  site.office.malice.fail = "/keys/identity";
  await expect(asha.do("makeIdentity")).rejects.toThrow("HTTP_500");
  const first = JSON.parse(site.office.seen.findLast((body) => body.includes("master_key"))!).keys.master_key.keys;
  site.office.malice = {};
  await asha.open({ create: false });
  expect(await asha.get("stopped")).toBe(false); // the server doesn't know the keys yet, and says so
  expect(await asha.signingKeys()).toEqual([true, true, true]);
  await asha.do("makeIdentity");
  expect(site.office.person(ASHA).master!.keys).toEqual(first);
  await expect(asha.do("makeIdentity")).rejects.toThrow("ALREADY_SET_UP");
  const ben = await seat(BEN, "B1");
  await asha.send(BEN, "hello");
  expect(await ben.receive()).toEqual(["hello"]);
});

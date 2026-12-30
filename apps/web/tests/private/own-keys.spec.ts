/** One false answer about a person's own identity makes the library throw the private signing keys away for good. So it never gets one. */
import { ASHA, BEN, expect, fakeOf, join, test } from "./help.ts";

type Keys = { master: any; selfSigning: any; userSigning: any };
type Answer = Record<string, any>;
const NAME = `@${BEN}:w1`;
const put = (answer: Answer, keys: Partial<Keys>) => {
  if (keys.master) answer.master_keys[NAME] = keys.master;
  if (keys.selfSigning) answer.self_signing_keys[NAME] = keys.selfSigning;
  if (keys.userSigning) answer.user_signing_keys[NAME] = keys.userSigning;
};
const LIES: [string, (answer: Answer, fake: Keys) => void][] = [
  ["another identity", (answer, fake) => put(answer, fake)],
  ["another main key", (answer, { master }) => put(answer, { master })],
  ["another self-signing key", (answer, { selfSigning }) => put(answer, { selfSigning })],
  ["another user-signing key", (answer, { userSigning }) => put(answer, { userSigning })],
  ["no identity at all", (answer) => { for (const kind of ["master_keys", "self_signing_keys", "user_signing_keys"]) delete answer[kind][NAME]; }],
  ["no user-signing key", (answer) => { delete answer.user_signing_keys[NAME]; }],
  ["a second main key beside the right one", (answer, { master }) => { answer.master_keys[NAME] = { ...answer.master_keys[NAME], keys: { ...answer.master_keys[NAME].keys, ...master.keys } }; }],
  ["the right name on a false main key", (answer, { master }) => {
    const [name] = Object.keys(answer.master_keys[NAME].keys);
    answer.master_keys[NAME] = { ...master, keys: { [name]: Object.values(master.keys)[0] } };
  }],
  ["nothing about the person", (answer) => { for (const kind of Object.keys(answer)) delete answer[kind][NAME]; }]
];

test("nine kinds of false answers: each is dropped, Private chat stops, no key is lost, and an honest answer lets it go on", async ({ seat, attacker, site }) => {
  test.setTimeout(240_000);
  const ben = await seat(BEN, "B1", { probe: true });
  const { fake } = await fakeOf(BEN, site, attacker);
  site.office.person(BEN).devices.delete("FAKE");
  const asha = await seat(ASHA, "A1");
  await ben.send(ASHA, "before");
  for (const [name, lie] of LIES) {
    await test.step(name, async () => {
      site.office.malice.query = (answer, _asker, asked) => { if (asked.includes(NAME)) lie(answer, fake as Keys); };
      await expect(ben.do("refresh", ASHA)).rejects.toThrow("OWN_KEYS");
      expect(await ben.get("stopped")).toBe(true);
      const sent = ben.asked("/send");
      await expect(ben.send(ASHA, "x")).rejects.toThrow("OWN_KEYS");
      await expect(ben.page.evaluate((asha) => window.chat.olm.seal([{ person: asha, device: "A1" }], {}), ASHA)).rejects.toThrow("OWN_KEYS");
      expect(ben.asked("/send")).toBe(sent);
      expect(await ben.signingKeys()).toEqual([true, true, true]);
      await ben.open({ create: false }); // also after a reload
      await expect(ben.do("refresh")).rejects.toThrow("OWN_KEYS");
      site.office.malice = {};
      await ben.do("refresh");
      expect(await ben.get("stopped")).toBe(false);
      await ben.send(ASHA, `after: ${name}`);
      expect(await asha.receive()).toContain(`after: ${name}`);
      expect(await ben.signingKeys()).toEqual([true, true, true]);
    });
  }
  // The keys still work: they sign another device.
  const phone = await seat(BEN, "B2", { identity: false });
  await join(ben, phone);
});

test("a false key that nobody asked for is dropped as well, and a message that waits is kept", async ({ seat, attacker, site }) => {
  const ben = await seat(BEN, "B1", { probe: true });
  const { fake } = await fakeOf(BEN, site, attacker);
  const asha = await seat(ASHA, "A1");
  await asha.send(BEN, "waits", [{ person: BEN, device: "B1" }]);
  // The library's own questions name only new people: the answer about Asha brings a false Ben along.
  site.office.malice.query = (answer, _asker, asked) => { if (!asked.includes(NAME)) put(answer, fake as Keys); };
  await expect(ben.do("receive")).rejects.toThrow("OWN_KEYS");
  expect(ben.inbox.length).toBe(1);
  expect(await ben.signingKeys()).toEqual([true, true, true]);
  site.office.malice = {};
  expect(await ben.receive()).toEqual(["waits"]);
});

test("right keys with their signatures taken away: nothing is lost either", async ({ seat, site }) => {
  const ben = await seat(BEN, "B1", { probe: true });
  site.office.malice.query = (answer) => { for (const kind of ["master_keys", "self_signing_keys", "user_signing_keys"]) if (answer[kind][NAME]) answer[kind][NAME].signatures = {}; };
  await ben.do("refresh").catch(() => undefined);
  site.office.malice = {};
  await ben.do("refresh");
  expect(await ben.signingKeys()).toEqual([true, true, true]);
  const asha = await seat(ASHA, "A1");
  await ben.send(ASHA, "still here");
  expect(await asha.receive()).toEqual(["still here"]);
});

test("without the check, one false answer costs the keys: this is what the check is for", async ({ seat, attacker, site }) => {
  const ben = await seat(BEN, "B1", { probe: true });
  const { fake } = await fakeOf(BEN, site, attacker);
  await ben.page.evaluate(() => { window.chat.olm.checkOwnKeys = async () => {}; });
  site.office.malice.query = (answer) => put(answer, fake as Keys);
  await ben.do("refresh");
  site.office.malice = {};
  await ben.do("refresh");
  expect(await ben.signingKeys()).toEqual([false, false, false]);
});

import type { Json } from "./server/post-office.ts";
import { ASHA, BEN, expect, fakeOf, join, read, swap, test, to, type Seat } from "./help.ts";

const CEM = "u3";

test("first contact: a swapped identity is not noticed, only the security number shows it", async ({ seat, attacker, site }) => {
  const ben = await seat(BEN, "B1");
  const { page, fake } = await fakeOf(BEN, site, attacker);
  const asha = await seat(ASHA, "A1");
  swap(site, BEN, fake);
  await page.evaluate((asha) => window.raw.refresh(asha), ASHA);
  await asha.send(BEN, "a secret", [to(BEN, "FAKE")]); // no error, no warning
  expect(await asha.do("contact", BEN)).toMatchObject({ state: "SAME" });
  expect(await read(page)).toEqual(["a secret"]); // the attacker reads it
  await ben.do("refresh", ASHA);
  expect(await asha.do("securityNumber", BEN)).not.toBe(await ben.do("securityNumber", ASHA));
});

test("later: a swapped identity stops both ways, until the person decides", async ({ seat, attacker, site }) => {
  const ben = await seat(BEN, "B1");
  const { page, fake } = await fakeOf(BEN, site, attacker);
  const asha = await seat(ASHA, "A1");
  await asha.send(BEN, "to the real Ben", [to(BEN, "B1")]);
  const number = await asha.do("securityNumber", BEN);
  const { key: old } = await asha.do("contact", BEN);
  swap(site, BEN, fake);
  const before = asha.asked("/send");
  await expect(asha.send(BEN, "to whom?", [to(BEN, "FAKE")])).rejects.toThrow("IDENTITY_CHANGED");
  await expect(asha.send(BEN, "to whom?", [to(BEN, "B1"), to(BEN, "FAKE")])).rejects.toThrow("IDENTITY_CHANGED");
  expect(asha.asked("/send")).toBe(before);
  expect(await asha.do("contact", BEN)).toMatchObject({ state: "CHANGED", pin: { identityKey: old } });
  expect(await asha.do("securityNumber", BEN)).not.toBe(number);
  await page.evaluate(async (asha) => { await window.raw.refresh(asha); await window.raw.say(asha, "A1", { text: "I am the new Ben" }); }, ASHA);
  expect(await asha.receive()).toEqual(["to the real Ben"]);
  expect(await asha.get("held")).toEqual(["IDENTITY_CHANGED"]);
  await asha.open(); // still so after a reload
  const { key, state } = await asha.do("contact", BEN);
  expect(state).toBe("CHANGED");
  // "Go on without comparing", about the key that was on the screen and no other
  await expect(asha.do("accept", BEN, old)).rejects.toThrow("IDENTITY_CHANGED");
  await asha.do("accept", BEN, key);
  expect(await asha.receive()).toContain("I am the new Ben"); // it had waited, and was not used up
  await asha.send(BEN, "accepted", [to(BEN, "FAKE")]);
  expect(await read(page)).toContain("accepted");
  expect(await ben.receive()).toEqual(["to the real Ben"]);
});

test("a wrong identity for a while: when the server is honest again, everything goes on by itself", async ({ seat, attacker, site }) => {
  const ben = await seat(BEN, "B1");
  const { fake } = await fakeOf(BEN, site, attacker);
  const asha = await seat(ASHA, "A1");
  await asha.send(BEN, "one", [to(BEN, "B1")]);
  await ben.send(ASHA, "answer", [to(ASHA, "A1")]);
  swap(site, BEN, fake);
  await asha.receive();
  expect(await asha.get("held")).toEqual(["IDENTITY_CHANGED"]);
  site.office.malice = {};
  expect(await asha.receive()).toEqual(["answer", "one"]);
  await asha.send(BEN, "two", [to(BEN, "B1")]);
  expect(await ben.receive()).toEqual(["answer", "one", "two"]);
});

test("the pin alone stops it too, when the library sees nothing wrong", async ({ seat }) => {
  const asha = await seat(ASHA, "A1", { probe: true }), ben = await seat(BEN, "B1");
  await asha.send(BEN, "one");
  // The library's own two warnings are silent here. Only what we wrote down differs.
  await asha.page.evaluate((ben) => window.chat.olm.trust.change((row: Json) => ({ ...row, pins: [[ben, { identityKey: "another", since: "2026-01-01" }]] })), BEN);
  await expect(asha.send(BEN, "two")).rejects.toThrow("IDENTITY_CHANGED");
  await ben.send(ASHA, "answer");
  await asha.receive();
  expect(await asha.get("held")).toEqual(["IDENTITY_CHANGED"]);
});

test("after comparing, only comparing again helps; 'compared' never comes from the library", async ({ seat, attacker, site }) => {
  await seat(BEN, "B1");
  const { fake } = await fakeOf(BEN, site, attacker);
  const asha = await seat(ASHA, "A1", { probe: true });
  await asha.do("refresh", BEN);
  // A verification inside the library, as a hostile event might bring about: it changes nothing for us.
  await asha.page.evaluate(async (ben) => {
    const machine = window.inside(window.chat);
    const signed = await (await machine.getIdentity(window.uid(ben))).verify();
    await window.chat.post("/keys/signatures", JSON.parse(signed.body));
  }, BEN);
  await asha.do("refresh", BEN);
  expect(await asha.page.evaluate(async (ben) => (await window.inside(window.chat).getIdentity(window.uid(ben))).isVerified(), BEN)).toBe(true);
  expect((await asha.do("contact", BEN)).pin?.comparedAt).toBeUndefined();

  const { key } = await asha.do("contact", BEN);
  await asha.do("matches", BEN, key);
  expect((await asha.do("contact", BEN)).pin.comparedAt).toBeTruthy();
  swap(site, BEN, fake);
  await asha.do("refresh", BEN);
  const changed = await asha.do("contact", BEN);
  expect(changed.state).toBe("CHANGED");
  await expect(asha.do("accept", BEN, changed.key)).rejects.toThrow("MUST_COMPARE");
  await expect(asha.send(BEN, "x", [to(BEN, "FAKE")])).rejects.toThrow("IDENTITY_CHANGED");
  // And the library's own second warning, which it keeps after such a verification, still stops it when our pin says yes.
  await asha.do("matches", BEN, changed.key);
  await expect(asha.send(BEN, "x", [to(BEN, "FAKE")])).rejects.toThrow("IDENTITY_CHANGED");
});

test("they don't match: nothing goes in or out until numbers match", async ({ seat }) => {
  const asha = await seat(ASHA, "A1"), ben = await seat(BEN, "B1");
  await asha.send(BEN, "one");
  const { key } = await asha.do("contact", BEN);
  await asha.do("differs", BEN, key);
  await expect(asha.send(BEN, "two")).rejects.toThrow("NUMBERS_DIFFER");
  await ben.send(ASHA, "answer");
  expect(await asha.receive()).toEqual(["one"]);
  expect(await asha.get("held")).toEqual(["NUMBERS_DIFFER"]);
  await expect(asha.do("accept", BEN, key)).rejects.toThrow("MUST_COMPARE");
  await asha.open();
  expect((await asha.do("contact", BEN)).state).toBe("DIFFERS");
  await asha.do("matches", BEN, key);
  expect(await asha.receive()).toEqual(["answer", "one"]);
  await asha.send(BEN, "two");
});

test("a message that comes again is shown once, also after a reload", async ({ seat, site }) => {
  const asha = await seat(ASHA, "A1"), ben = await seat(BEN, "B1");
  await asha.send(BEN, "once");
  const [item] = structuredClone(ben.inbox);
  const again = () => site.office.put(BEN, "B1", item.from, item.copy, item.commitment);
  again();
  expect(await ben.receive()).toEqual(["once"]);
  expect(await ben.get("given")).toEqual(["OPEN", "SAVED"]); // by its receipt, and nobody is told that something was lost
  await ben.open();
  again();
  expect(await ben.receive()).toEqual(["once"]);
  expect(await ben.get("given")).toEqual(["SAVED"]);
  expect(await ben.get("problems")).toEqual([]);
  expect(ben.inbox.length).toBe(0);
  // The library alone would refuse it too.
  expect(await ben.page.evaluate(async ([from, copy]) => (await window.chat.olm.openCopy({ from, copy }, { oneTime: 50, fallbackUnused: true })).is, [ASHA, item.copy] as const)).toBe("LOST");
  await asha.send(BEN, "next"); // the session still works
  expect(await ben.receive()).toEqual(["next", "once"]);
});

test("a swapped sender is held and not used up: with the right name it opens", async ({ seat, site }) => {
  const asha = await seat(ASHA, "A1"), ben = await seat(BEN, "B1"), cem = await seat(CEM, "C1");
  await cem.send(BEN, "from Cem");
  await ben.receive();
  for (const words of ["a first message", "a later one"]) {
    await asha.send(BEN, words);
    const [item] = ben.inbox.splice(0);
    site.office.put(BEN, "B1", CEM, item.copy, item.commitment); // says that Cem sent it
    expect(await ben.receive()).not.toContain(words);
    expect(await ben.get("held")).toEqual(["UNCONFIRMED_DEVICE"]);
    ben.inbox.splice(0);
    // Also with the key on the outside changed to Cem's, so that it looks right from there.
    const { curve25519 } = await cem.get("keys");
    site.office.put(BEN, "B1", CEM, { ...item.copy, sender_key: curve25519 }, item.commitment);
    expect(await ben.receive()).not.toContain(words);
    site.office.put(CEM, "C1", ASHA, item.copy, item.commitment); // gives it to somebody else
    await cem.receive();
    expect(await cem.texts()).not.toContain(words);
    site.office.put(BEN, "B1", ASHA, item.copy, item.commitment);
    expect(await ben.receive()).toContain(words);
    await ben.send(ASHA, "answer");
    await asha.receive();
  }
});

test("withheld keys: the message is held, also behind others, and opens when they come", async ({ seat, site }) => {
  const asha = await seat(ASHA, "A1"), ben = await seat(BEN, "B1", { probe: true });
  const phone = await seat(BEN, "B2", { identity: false });
  await join(ben, phone);
  await phone.send(ASHA, "from the phone");
  await ben.send(ASHA, "from the laptop", ben.named(ASHA));
  site.office.malice.query = (answer) => { delete answer.device_keys[`@${BEN}:w1`]?.B2; };
  expect(await asha.receive()).toEqual(["from the laptop"]);
  expect(await asha.get("held")).toEqual(["UNCONFIRMED_DEVICE"]);
  site.office.malice.query = (answer, asker) => {
    if (asker === `@${BEN}:w1`) return;
    for (const kind of ["device_keys", "master_keys", "self_signing_keys"]) delete answer[kind][`@${BEN}:w1`];
  };
  await asha.receive();
  expect(asha.inbox.length).toBe(1);
  site.office.malice = {};
  expect(await asha.receive()).toEqual(["from the laptop", "from the phone"]);
  expect(await asha.get("problems")).toEqual([]);
});

test("a first contact whose keys never come: held, and pinned only when they do", async ({ seat, site }) => {
  const asha = await seat(ASHA, "A1"), ben = await seat(BEN, "B1");
  await ben.send(ASHA, "hello");
  site.office.malice.query = (answer, asker) => { if (asker === `@${ASHA}:w1`) for (const kind of ["device_keys", "master_keys", "self_signing_keys"]) delete answer[kind][`@${BEN}:w1`]; };
  await asha.receive();
  expect(await asha.get("held")).toEqual(["NO_KEYS"]);
  site.office.malice = {};
  expect(await asha.receive()).toEqual(["hello"]);
  expect((await asha.do("contact", BEN)).state).toBe("SAME");
});

test("the library alone uses such a message up: this is what the check before opening is for", async ({ seat }) => {
  const asha = await seat(ASHA, "A1", { probe: true }), ben = await seat(BEN, "B1");
  await ben.send(ASHA, "hello");
  const [item] = structuredClone(asha.inbox);
  const open = () => asha.page.evaluate(async ([ben, copy]) => (await window.chat.olm.give([{ type: "m.room.encrypted", sender: `@${ben}:w1`, content: copy }], { oneTime: 50, fallbackUnused: true }))[0].type === 0, [BEN, item.copy] as const);
  expect(await open()).toBe(false);
  await asha.do("refresh", BEN);
  expect(await open()).toBe(false);
});

test("an envelope that doesn't fit is refused, and a text that is not the one the server has the commitment of", async ({ seat, attacker, site }) => {
  const ben = await seat(BEN, "B1");
  const dora = await attacker("u4", "D1"); // a contact with a properly signed device: only our own comparison sees this
  await dora.evaluate(async (ben) => {
    await window.raw.refresh(ben);
    await window.raw.say(ben, "B1", { text: "from Dora" });
    for (const change of [{ from: "u1" }, { fromDevice: "D2" }, { to: "u1" }, { workspace: "w2" }]) await window.raw.say(ben, "B1", change);
    for (const change of [{ v: 2, text: undefined, words: "new" }, { kind: "PICTURE" }]) await window.raw.say(ben, "B1", change);
    for (const change of [{ extra: 1 }, { text: "x".repeat(8001) }, { n: 0 }, { id: "1" }, { prev: "x" }]) await window.raw.say(ben, "B1", change);
    await window.raw.say(ben, "B1", { text: "another text for this device" }, "A".repeat(43));
  }, BEN);
  expect(await ben.receive()).toEqual(["from Dora"]);
  expect(await ben.get("problems")).toEqual([...Array(4).fill("DOES_NOT_BELONG_HERE"), "NEWER", "NEWER", ...Array(5).fill("NOT_VALID"), "OTHER_TEXT"]);
  // The server puts it into the chat with somebody else.
  await dora.evaluate((ben) => window.raw.say(ben, "B1", { text: "in the wrong chat" }), BEN);
  site.office.device(BEN, "B1").inbox[0].other = ASHA;
  expect(await ben.receive()).toEqual(["from Dora"]);
  expect((await ben.get("problems")).at(-1)).toBe("DOES_NOT_BELONG_HERE");
});

/** Opens changed copies in the page itself, from `from` on, until one of them opens. */
const tamper = (ben: Seat, content: Json, from: number, browser: string) => ben.page.evaluate(async ([asha, content, from, browser]) => {
  const allBits = browser === "chromium";
  const { olm } = window.chat;
  const left = { oneTime: 50, fallbackUnused: true };
  const key = Object.keys(content.ciphertext)[0];
  const { body, type } = content.ciphertext[key];
  const bytes = Uint8Array.from(atob(body), (sign) => sign.charCodeAt(0));
  const open = (copy: any) => olm.openCopy({ from: asha, copy }, left);
  const steps = bytes.length * (allBits ? 8 : 1);
  for (let step = from; step < steps; step++) {
    const [at, bit] = allBits ? [step >> 3, step % 8] : [step, step % 8];
    // Keys, counters and the check at the end: every byte. The text between them is one long run of the same cipher.
    if (browser === "webkit" && at > 200 && at < bytes.length - 64 && at % 8) continue;
    const changed = bytes.slice();
    changed[at] ^= 1 << bit;
    const result = await open({ ...content, ciphertext: { [key]: { body: btoa(String.fromCharCode(...changed)).replace(/=+$/, ""), type } } });
    if (result.is === "OPEN") return { step, at, bit, text: JSON.parse(result.content.body).text, sender: result.sender, length: bytes.length };
  }
  const other = [await open({ ...content, ciphertext: { [key]: { body, type: 1 - type } } }), await open({ ...content, ciphertext: { [key]: { body: body.slice(0, -4), type } } })];
  const truth = await open(content);
  return { step: steps, other: other.map((one) => one.is), truth: truth.is === "OPEN" && JSON.parse(truth.content.body).text, length: bytes.length };
}, [ASHA, content, from, browser] as const);

test("every byte changed (every bit in Chromium, every eighth byte of the long text in WebKit), in a first message and in a later one: none opens with another text", async ({ seat, browserName }) => {
  test.setTimeout(1_200_000);
  const asha = await seat(ASHA, "A1"), ben = await seat(BEN, "B1", { probe: true });
  await ben.do("refresh", ASHA);
  for (const words of ["first", "later"]) {
    const same: string[] = [];
    await asha.send(BEN, words);
    const [item] = ben.inbox.splice(0);
    const kept = await ben.page.evaluate(async () => window.store.copy(await window.store.library()));
    for (let from = 0; ; ) {
      const result = await tamper(ben, item.copy, from, browserName);
      expect(result.length).toBeGreaterThan(200);
      if ("truth" in result) {
        expect(result.other).toEqual(["LOST", "LOST"]);
        expect(result.truth).toBe(words);
        break;
      }
      expect(result).toMatchObject({ text: words, sender: { person: ASHA, device: "A1" } });
      same.push(`${result.at}.${result.bit}`);
      from = result.step + 1;
      // A copy that opened has used the message up: back to the store as it was before.
      await ben.do("close");
      await ben.page.evaluate(async (copy) => window.store.put(await window.store.library(), copy), kept);
      await ben.open();
    }
    console.log(words, "- changed positions (byte.bit) that open with the SAME text:", same.join(" ") || "none");
    expect(same.length).toBeLessThan(40);
    await ben.send(ASHA, "answer"); // so that the next one is not a first message any more
    await asha.receive();
  }
});

test("how far out of order: the last of 60 first, then the others", async ({ seat }) => {
  test.setTimeout(240_000);
  const asha = await seat(ASHA, "A1"), ben = await seat(BEN, "B1");
  await asha.send(BEN, "start");
  await ben.receive();
  await ben.send(ASHA, "answer");
  await asha.receive();
  for (let i = 0; i < 60; i++) await asha.send(BEN, `m${String(i).padStart(2, "0")}`);
  ben.inbox.unshift(ben.inbox.pop()!);
  const got = (await ben.receive()).filter((text) => text.startsWith("m"));
  expect(got).toContain("m59");
  expect(got.length).toBe(41); // the library keeps the keys of 40 skipped messages, so the server has to deliver in order
  expect(got[0]).toBe("m19");
});

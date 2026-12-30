import { ASHA, BEN, expect, join, test, to } from "./help.ts";

test("a device that its owner has not signed gets nothing, and nobody else does; it can say nothing", async ({ seat, attacker, site }) => {
  const asha = await seat(ASHA, "A1", { probe: true });
  const ben = await seat(BEN, "B1");
  const evil = await attacker(BEN, "EVIL", { identity: false }); // the server puts it on Ben's list
  await expect(asha.send(BEN, "for Ben only")).rejects.toThrow("UNCONFIRMED_DEVICE");
  await expect(asha.send(BEN, "for Ben only", [to(BEN, "B1"), to(BEN, "NOT-THERE")])).rejects.toThrow("UNCONFIRMED_DEVICE");
  expect(asha.asked("/send")).toBe(0);
  expect(asha.asked("/keys/claim")).toBe(0);
  expect(await asha.do("devices", BEN)).toEqual(expect.arrayContaining([{ device: "B1", signed: true }, { device: "EVIL", signed: false }]));
  await asha.send(BEN, "for Ben only", [to(BEN, "B1")]);
  expect(await ben.receive()).toEqual(["for Ben only"]);
  // The library refuses by itself too, when our own look at the signature is left out.
  expect(await asha.page.evaluate(async (ben) => {
    const device = await window.inside(window.chat).getDevice(window.uid(ben), new window.lib.DeviceId("EVIL"));
    window.chat.olm.signedDevice = async () => device;
    return window.chat.olm.seal([{ person: ben, device: "EVIL" }], { text: "x" }).then(() => "sent", String);
  }, BEN)).toContain("NOT_SEALED");
  await asha.open();

  await evil.evaluate(async (asha) => { await window.raw.refresh(asha); await window.raw.say(asha, "A1"); }, ASHA);
  expect(await asha.receive()).toEqual(["for Ben only"]);
  expect(await asha.get("held")).toEqual(["UNCONFIRMED_DEVICE"]);
  // And the library again, without our check before it: its own setting refuses.
  const [item] = structuredClone(asha.inbox);
  expect(await asha.page.evaluate(async ([ben, copy]) => {
    const [result] = await window.chat.olm.give([{ type: "m.room.encrypted", sender: `@${ben}:w1`, content: copy }], { oneTime: 50, fallbackUnused: true });
    return window.lib.ToDeviceUnableToDecryptReason[result.utdInfo?.reason];
  }, [BEN, item.copy] as const)).toBe("UnverifiedSenderDevice");
  expect(site.office.device(BEN, "EVIL").inbox.length).toBe(0);
});

test("a person without an identity gets nothing, and a device that has not joined sends nothing", async ({ seat, site }) => {
  const asha = await seat(ASHA, "A1");
  const ben = await seat(BEN, "B1", { identity: false });
  await expect(asha.send(BEN, "hello")).rejects.toThrow("NO_KEYS");
  await expect(ben.send(ASHA, "hello")).rejects.toThrow("NOT_JOINED");
  await expect(asha.send(BEN, "hello", [to(ASHA, "A1")])).rejects.toThrow("NOBODY_TO_SEND_TO");
  expect(site.office.requests.filter((request) => request.path === "/send")).toEqual([]);
});

test("a waiting device can't sign another one, and joins only with the keys that were compared", async ({ seat }) => {
  const asha = await seat(ASHA, "A1");
  const phone = await seat(ASHA, "A2", { identity: false });
  await asha.do("refresh");
  await phone.do("refresh");
  const right = await phone.do("joining", "A2");
  await expect(phone.do("acceptIdentity", { ...right, identityKey: "x" })).rejects.toThrow("IDENTITY_CHANGED");
  await expect(phone.do("acceptIdentity", { ...right, keys: { ...right.keys, ed25519: "x" } })).rejects.toThrow("DEVICE_CHANGED");
  await expect(asha.do("approve", { ...right, identityKey: "x" })).rejects.toThrow("DEVICE_CHANGED");
  await expect(asha.do("approve", { ...right, keys: { ...right.keys, curve25519: "x" } })).rejects.toThrow("DEVICE_CHANGED");
  await join(asha, phone);
  await expect(phone.do("acceptIdentity", right)).rejects.toThrow("ALREADY_SET_UP");
  await seat(ASHA, "A3", { identity: false });
  await phone.do("refresh");
  await expect(phone.do("approve", await phone.do("joining", "A3"))).rejects.toThrow("NOT_MAIN"); // only the first device holds the signing keys
});

test("key requests and forwarding are off after every start, and nothing is written to the console", async ({ seat, attacker, site }) => {
  const asha = await seat(ASHA, "A1", { probe: true });
  const lines: string[] = [];
  asha.page.on("console", (line) => lines.push(line.text()));
  const off = () => asha.page.evaluate(() => [window.inside(window.chat).roomKeyRequestsEnabled, window.inside(window.chat).roomKeyForwardingEnabled]);
  const ben = await seat(BEN, "B1");
  await ben.send(ASHA, "hello");
  const broken = structuredClone(asha.inbox[0]);
  Object.values<any>(broken.copy.ciphertext)[0].body = "AAAA";
  site.office.put(ASHA, "A1", BEN, broken.copy);
  await asha.receive();
  expect(await asha.get("problems")).toEqual(["NOT_OPENED"]);
  await asha.send(BEN, "hello too");
  expect(await off()).toEqual([false, false]);
  await asha.open();
  expect(await off()).toEqual([false, false]);
  expect(lines).toEqual([]);
  // The library's own settings are the other way round, so olm.ts has to set them.
  const other = await attacker("u9", "X", { identity: false });
  expect(await other.evaluate(() => [window.raw.machine.roomKeyRequestsEnabled, window.raw.machine.roomKeyForwardingEnabled])).toEqual([true, true]);
});

test("what is not a sealed copy never reaches the library", async ({ seat, site }) => {
  const asha = await seat(ASHA, "A1", { probe: true });
  await seat(BEN, "B1");
  await asha.do("refresh", BEN);
  await asha.page.evaluate(() => {
    const { olm } = window.chat;
    const give = olm.give.bind(olm);
    (window as any).given = 0;
    olm.give = (events: unknown[], left: unknown) => { (window as any).given += events.length; return give(events, left); };
  });
  site.office.put(ASHA, "A1", BEN, { from_device: "B1", methods: ["m.sas.v1"], transaction_id: "t", timestamp: Date.now() });
  site.office.put(ASHA, "A1", ASHA, { action: "request", name: "m.cross_signing.master", requesting_device_id: "A2", request_id: "r" });
  site.office.put(ASHA, "A1", BEN, { algorithm: "m.megolm.v1.aes-sha2", sender_key: "x", ciphertext: {} });
  site.office.put(ASHA, "A1", BEN, null as any);
  await asha.receive();
  expect(await asha.get("problems")).toEqual(Array(4).fill("NOT_OURS"));
  expect(await asha.page.evaluate(() => (window as any).given)).toBe(0);
  expect(await asha.get("refused")).toEqual([]);
});

test("WAY A: an encrypted verification event from a signed device reaches the library, and nothing comes of it", async ({ seat, attacker, site }) => {
  const asha = await seat(ASHA, "A1", { probe: true });
  const ben = await attacker(BEN, "B1"); // a contact with a signed device, or a server that made one up
  await asha.do("refresh", BEN);
  await ben.evaluate(async (asha) => {
    await window.raw.refresh(asha);
    await window.raw.send(asha, "A1", "m.key.verification.request", { from_device: "B1", methods: ["m.sas.v1"], transaction_id: "t1", timestamp: Date.now() });
    await window.raw.send(asha, "A1", "m.key.verification.start", { from_device: "B1", method: "m.sas.v1", transaction_id: "t2", key_agreement_protocols: ["curve25519-hkdf-sha256"],
      hashes: ["sha256"], message_authentication_codes: ["hkdf-hmac-sha256.v2"], short_authentication_string: ["decimal", "emoji"] });
    await window.raw.send(asha, "A1", "m.key.verification.key", { transaction_id: "t2", key: "a".repeat(43) });
    await window.raw.send(asha, "A1", "m.key.verification.mac", { transaction_id: "t2", mac: {}, keys: "x" });
    await window.raw.send(asha, "A1", "m.key.verification.done", { transaction_id: "t2" });
  }, ASHA);
  await asha.receive();
  // Known, and accepted by the owner: the library opens a verification of its own.
  expect(await asha.page.evaluate((ben) => window.inside(window.chat).getVerificationRequests(window.uid(ben)).length, BEN)).toBe(1);
  // What olm.ts holds: nothing goes out, nothing is shown, nobody counts as compared.
  await asha.receive();
  expect(await asha.get("problems")).toEqual(Array(5).fill("NOT_OURS"));
  expect([...new Set(site.office.requests.filter((request) => request.who === `${ASHA}/A1`).map((request) => request.path))].sort())
    .toEqual(["/inbox", "/inbox/received", "/keys/identity", "/keys/query", "/keys/upload", "/share"]);
  expect(await asha.texts()).toEqual([]);
  expect((await asha.do("contact", BEN)).pin?.comparedAt).toBeUndefined();
});

test("WAY A: a signed device asks for the signing keys inside the encryption, and nothing leaves", async ({ seat, attacker, site }) => {
  const asha = await seat(ASHA, "A1", { probe: true });
  const second = await attacker(ASHA, "A2", { identity: false });
  await asha.do("refresh");
  await asha.do("approve", await asha.do("joining", "A2"));
  await second.evaluate(async (me) => { await window.raw.refresh(me); await window.raw.trustMyself(); await window.raw.refresh(me); }, ASHA);
  await asha.do("refresh");
  // An honest library sends this request in the clear. A changed app sends it encrypted, and nothing in front of the library can see it.
  const asking = await second.evaluate(askForSecrets, ASHA);
  expect(asking).toContain("m.cross_signing.master");
  expect(await second.evaluate(() => window.raw.signingKeys())).toEqual([false, false, false]);
  const box = site.office.device(ASHA, "A2").inbox;
  const [before, routes] = [box.length, site.office.requests.length];

  await asha.receive();
  expect(await asha.get("refused")).toEqual(expect.arrayContaining(["ToDevice"])); // the library wanted to answer
  const refused = (await asha.get("refused")).length;
  await asha.receive();
  expect((await asha.get("refused")).length).toBe(refused); // and doesn't offer it again
  expect(site.office.device(ASHA, "A2").inbox.length).toBe(before);
  const since = site.office.requests.slice(routes).map((request) => request.path);
  expect(since.filter((path) => !["/inbox", "/inbox/received", "/keys/query", "/keys/upload", "/keys/claim"].includes(path))).toEqual([]);
  await second.evaluate(() => window.raw.receive());
  expect(await second.evaluate(() => window.raw.signingKeys())).toEqual([false, false, false]);
});

test("the same without the wall: the second device ends up with the private signing keys", async ({ attacker }) => {
  const main = await attacker(ASHA, "A1");
  const second = await attacker(ASHA, "A2", { identity: false });
  await main.evaluate(async (me) => { await window.raw.refresh(me); await window.raw.trustDevice("A2"); await window.raw.refresh(me); }, ASHA);
  await second.evaluate(async (me) => { await window.raw.refresh(me); await window.raw.trustMyself(); await window.raw.refresh(me); }, ASHA);
  await second.evaluate(askForSecrets, ASHA);
  await main.evaluate(async () => { await window.raw.receive(); await window.raw.upkeep(); }); // sends whatever the library wants to send
  await second.evaluate(() => window.raw.receive());
  expect(await second.evaluate(() => window.raw.signingKeys())).toEqual([true, true, true]);
});

/** In the attacker's page: takes the library's own questions for the signing keys, and sends them encrypted. */
async function askForSecrets(me: string) {
  await window.raw.machine.requestMissingSecretsIfNeeded();
  const names: string[] = [];
  for (const request of await window.raw.machine.outgoingRequests()) {
    if (request.event_type === "m.secret.request") {
      const content = Object.values<any>(JSON.parse(request.body).messages[`@${me}:w1`])[0];
      names.push(content.name);
      await window.raw.send(me, "A1", "m.secret.request", content);
    }
    await window.raw.machine.markRequestAsSent(request.id, request.type, "{}");
  }
  return names;
}

test("once closed, nothing works any more, not even what was waiting", async ({ seat }) => {
  const asha = await seat(ASHA, "A1");
  await seat(BEN, "B1");
  await asha.send(BEN, "hello");
  const outcome = await asha.page.evaluate(async (ben) => {
    const { olm } = window.chat;
    const waiting = [olm.fetchKeys([ben]), olm.seal([{ person: ben, device: "B1" }], {}), olm.contact(ben)].map((one: Promise<unknown>) => one.then(() => "done", (error: Error) => error.message));
    window.chat.close();
    return Promise.all([...waiting, olm.upkeep().catch((error: Error) => error.message)]);
  }, BEN);
  expect(outcome).toEqual(Array(4).fill("CLOSED"));
  await asha.open({ create: false });
  await asha.send(BEN, "again");
});

/** What the first security review found (2026-12-30), each as a test. They failed before the fixes, but for "the longest text" and the known limits. */
import type { Json } from "./server/post-office.ts";
import { ASHA, BEN, expect, fakeOf, join, secondTab, swap, test, to, type Seat } from "./help.ts";

const LEFT = { oneTime: 50, fallbackUnused: true };
const message = (error: Error) => /\b(CLOSED|DAMAGED|NO_STORE|WRONG_SHARE|NUMBERS_DIFFER|OWN_KEYS|NOT_LOADED|NOT_JOINED)\b/.exec(error.message)?.[0] ?? error.message;
const outcome = (work: Promise<unknown>) => work.then(() => "done", message);

/* ---------- After the end ---------- */

test("closed in the middle of any work: no copy, no text, and one clear code", async ({ seat }) => {
  test.setTimeout(240_000);
  const asha = await seat(ASHA, "A1", { probe: true }), ben = await seat(BEN, "B1", { probe: true });
  await asha.send(BEN, "start");
  await ben.receive();
  await ben.send(ASHA, "answer");
  await asha.receive();
  const got: Record<string, unknown> = {};
  for (const method of ["getIdentity", "getDevice", "getMissingSessions", "encryptToDeviceEvent"]) {
    got[method] = await asha.page.evaluate(async ([ben, method]) => {
      const { olm } = window.chat;
      const owner = method === "encryptToDeviceEvent" ? window.lib.Device.prototype : window.lib.OlmMachine.prototype;
      const real = owner[method];
      owner[method] = function (...given: unknown[]) {
        const result = real.apply(this, given);
        owner[method] = real;
        olm.close();
        return result;
      };
      return olm.seal([{ person: ben, device: "B1" }], { text: "after signing out" }).then((copies: unknown[]) => `${copies.length} copies`, (error: Error) => error.message);
    }, [BEN, method] as const);
    await asha.open({ create: false, force: true });
  }
  expect(got).toEqual({ getIdentity: "CLOSED", getDevice: "CLOSED", getMissingSessions: "CLOSED", encryptToDeviceEvent: "CLOSED" });

  await asha.send(BEN, "secret");
  const end = await ben.page.evaluate(async () => {
    const owner = window.lib.OlmMachine.prototype;
    const real = owner.receiveSyncChanges;
    owner.receiveSyncChanges = function (...given: unknown[]) {
      const result = real.apply(this, given);
      owner.receiveSyncChanges = real;
      window.chat.olm.close();
      return result;
    };
    window.chat.given = [];
    return window.chat.receive().then(() => "done", (error: Error) => error.message);
  });
  expect([end, await ben.get("given")]).toEqual(["CLOSED", []]);
  expect(ben.inbox.length).toBe(1);
});

test("a frozen tab that wasn't told that it lost the lock gives nothing out", async ({ seat }) => {
  const asha = await seat(ASHA, "A1", { probe: true }), ben = await seat(BEN, "B1");
  await asha.send(BEN, "start");
  // As a tab that was frozen at that moment: nobody has told it yet that another one took the lock.
  await asha.page.addInitScript(() => {
    const { locks } = navigator;
    const request = locks.request.bind(locks) as (...given: unknown[]) => Promise<unknown>;
    locks.request = ((...given: unknown[]) => request(...given).catch(() => new Promise(() => undefined))) as typeof locks.request;
    Object.defineProperty(BroadcastChannel.prototype, "onmessage", { set() {} });
  });
  await asha.open({ create: false });
  await asha.do("refresh", BEN);
  await ben.send(ASHA, "waits");
  const [item] = structuredClone(asha.inbox);
  // The other tab takes over while the first one waits for the server, in the middle of its work.
  let taken = false;
  await asha.page.route("**/api/keys/query", async (route) => {
    if (!taken) {
      taken = true;
      const other = await secondTab(asha);
      await other.page.evaluate(async (settings) => { window.chat = await window.openChat(settings); }, { workspace: "w1", me: ASHA, device: "A1", create: false, force: true });
    }
    await route.continue();
  });
  const sealed = asha.page.evaluate(async (ben) => {
    const { olm } = window.chat;
    const [, copies] = await Promise.allSettled([olm.fetchKeys([ben]), olm.seal([{ person: ben, device: "B1" }], { text: "twice" })]);
    return copies.status === "fulfilled" ? "a copy" : copies.reason.message;
  }, BEN);
  expect(await sealed).toBe("CLOSED");
  expect(await asha.get("lost")).toBe(false); // it still doesn't know
  expect(await asha.page.evaluate(([from, copy]) => window.chat.olm.openCopy({ from, copy }, { oneTime: 50, fallbackUnused: true }).then((one: Json) => one.is, () => "nothing"), [BEN, item.copy] as const)).toBe("nothing");
});

/* ---------- Rounds ---------- */

test("two rounds at once: the second waits until the first has saved, and `done` may use the object", async ({ seat }) => {
  const asha = await seat(ASHA, "A1"), ben = await seat(BEN, "B1", { probe: true });
  await asha.send(BEN, "only once");
  await ben.page.evaluate((asha) => {
    const { chat } = window;
    const state = { ends: 0, let: () => {} };
    const gate = new Promise<void>((resolve) => { state.let = resolve; });
    chat.beforeSaving = async () => {
      await chat.olm.contact(asha);
      await chat.olm.fetchKeys([asha]);
      await gate;
    };
    const end = () => { state.ends++; };
    (window as any).rounds = { state, all: Promise.all([chat.receive().then(end), chat.receive().then(end)]) };
  }, ASHA);
  await ben.page.waitForTimeout(2500);
  expect(await ben.page.evaluate(() => (window as any).rounds.state.ends)).toBe(0);
  expect(ben.inbox.length).toBe(1); // nothing is confirmed before it is saved
  await ben.page.evaluate(() => { (window as any).rounds.state.let(); return (window as any).rounds.all; });
  expect(await ben.texts()).toEqual(["only once"]);
  expect(await ben.get("problems")).toEqual([]);
  expect(ben.inbox.length).toBe(0);
});

test("saved, but the server didn't hear it: the next round confirms it and says nothing", async ({ seat, site }) => {
  const asha = await seat(ASHA, "A1"), ben = await seat(BEN, "B1");
  await asha.send(BEN, "saved");
  site.office.malice.fail = "/inbox/received";
  await expect(ben.do("receive")).rejects.toThrow("HTTP_500");
  expect(ben.inbox.length).toBe(1);
  site.office.malice = {};
  await ben.open({ create: false });
  expect(await ben.receive()).toEqual(["saved"]);
  expect(await ben.get("problems")).toEqual([]);
  expect(ben.inbox.length).toBe(0);
});

/* ---------- What this device has written down ---------- */

test("rows taken out of our store: Private chat stops, and nobody becomes a stranger again", async ({ seat }) => {
  test.setTimeout(240_000);
  await seat(BEN, "B1");
  const asha = await seat(ASHA, "A1", { probe: true });
  await asha.send(BEN, "one", [to(BEN, "B1")]);
  const { key } = await asha.do("contact", BEN);
  await asha.do("differs", BEN, key);
  await asha.do("close");
  const [name, whole] = await asha.page.evaluate(async () => {
    const vault = (await window.store.names("-vault"))[0];
    (window as any).whole = await window.store.copy(vault);
    return [vault, Object.entries((window as any).whole).map(([kind, rows]) => [kind, (rows as unknown[]).length])] as const;
  });
  const cases = whole.filter(([kind]) => kind !== "secret").flatMap(([kind, count]) => [[kind, -1], ...Array.from({ length: count as number }, (_, at) => [kind, at])]) as [string, number][];
  expect(cases.length).toBeGreaterThan(5);
  for (const how of ["removed", "changed"])
    for (const [kind, at] of cases) {
      if (how === "changed" && at < 0) continue;
      await test.step(`${how}: ${kind} ${at < 0 ? "all" : at}`, async () => {
        const got = await asha.page.evaluate(async ([name, kind, at, how, ben]) => {
          const all = structuredClone((window as any).whole);
          if (at < 0) all[kind] = [];
          else if (how === "removed") all[kind].splice(at, 1);
          else all[kind][at][1].sealed[3] ^= 1;
          await window.store.put(name, all);
          const code = (error: Error) => error.message;
          const chat = await window.openChat({ workspace: "w1", me: "u1", device: "A1", create: false }).catch(code);
          if (typeof chat === "string") return chat;
          const own = (await chat.olm.ownKey().catch(code)) ? "" : "own keys gone, ";
          await chat.refresh(ben).catch(() => undefined);
          const sent = await chat.olm.seal([{ person: ben, device: "B1" }], {}).then(() => "SENT", code);
          chat.close();
          return own + sent;
        }, [name, kind, at, how, BEN] as const);
        expect(["DAMAGED", "WRONG_SHARE", "NUMBERS_DIFFER"]).toContain(got);
      });
    }
  // With everything back in its place, all is as it was, and the signing keys were never lost.
  await asha.page.evaluate((name) => window.store.put(name, (window as any).whole), name);
  await asha.open({ create: false });
  expect(await asha.signingKeys()).toEqual([true, true, true]);
  expect((await asha.do("contact", BEN)).state).toBe("DIFFERS");
  // Also while it is open.
  await asha.page.evaluate(async (name) => { const all = await window.store.copy(name); all.trust = []; await window.store.put(name, all); }, name);
  expect(await outcome(asha.send(BEN, "x", [to(BEN, "B1")]))).toBe("DAMAGED");
  expect(await outcome(asha.do("contact", BEN))).toBe("DAMAGED");
});

test("the library's store alone is gone: said, and the keys on the server stay", async ({ seat, site }) => {
  const asha = await seat(ASHA, "A1", { probe: true });
  const phone = await seat(ASHA, "A2", { identity: false, probe: true });
  await join(asha, phone);
  for (const one of [asha, phone]) {
    const before = JSON.stringify(site.office.device(ASHA, one.device).keys.keys);
    const asked = one.asked("/keys/upload");
    await one.do("close");
    await one.page.evaluate(async () => {
      for (const name of await window.store.names("-library")) await new Promise((resolve) => { const request = indexedDB.deleteDatabase(name); request.onsuccess = request.onerror = resolve; });
    });
    expect(await outcome(one.open({ create: false }))).toBe("NO_STORE");
    expect(await outcome(one.open({ create: false }))).toBe("NO_STORE"); // and again: the new store that the library made is not taken
    expect(one.asked("/keys/upload")).toBe(asked);
    expect(JSON.stringify(site.office.device(ASHA, one.device).keys.keys)).toBe(before);
  }
});

test("'They don't match' counts at once: while the server is silent, over a reload, and for a copy that is being sealed", async ({ seat }) => {
  const asha = await seat(ASHA, "A1", { probe: true });
  await seat(BEN, "B1");
  await asha.send(BEN, "one");
  const { key } = await asha.do("contact", BEN);
  await asha.page.route("**/api/keys/query", () => new Promise(() => undefined));
  const written = await asha.page.evaluate(async ([ben, key]) => {
    void window.chat.refresh(ben).catch(() => undefined);
    return Promise.race([window.chat.differs(ben, key).then(() => "written"), new Promise((resolve) => setTimeout(() => resolve("still waiting"), 4000))]);
  }, [BEN, key] as const);
  await asha.page.unroute("**/api/keys/query");
  expect(written).toBe("written");
  await asha.open({ create: false });
  expect((await asha.do("contact", BEN)).state).toBe("DIFFERS");
  expect(await outcome(asha.send(BEN, "two"))).toBe("NUMBERS_DIFFER");

  await asha.do("matches", BEN, key);
  const sealed = await asha.page.evaluate(async ([ben, key]) => {
    const owner = window.lib.Device.prototype;
    const real = owner.encryptToDeviceEvent;
    owner.encryptToDeviceEvent = async function (...given: unknown[]) {
      owner.encryptToDeviceEvent = real;
      const copy = await real.apply(this, given);
      await window.chat.differs(ben, key);
      return copy;
    };
    return window.chat.olm.seal([{ person: ben, device: "B1" }], {}).then(() => "a copy", (error: Error) => error.message);
  }, [BEN, key] as const);
  expect(sealed).toBe("NUMBERS_DIFFER");
});

/* ---------- What comes in ---------- */

test("only exactly a sealed copy reaches the library, however deep the rest is", async ({ seat }) => {
  test.setTimeout(240_000);
  const asha = await seat(ASHA, "A1"), ben = await seat(BEN, "B1", { probe: true });
  await asha.send(BEN, "a template");
  const [{ copy }] = ben.inbox.splice(0);
  expect(Object.keys(copy).sort()).toEqual(["algorithm", "ciphertext", "sender_key"]); // what we send is no more than that either
  const got = await ben.page.evaluate(async ([from, copy, left]) => {
    const { olm } = window.chat;
    let given = 0;
    const give = olm.give.bind(olm);
    olm.give = (events: unknown[], count: unknown) => { given += events.length; return give(events, count); };
    const [key] = Object.keys(copy.ciphertext);
    const text = JSON.stringify(copy);
    const one = (body: unknown, type: unknown) => ({ ...copy, ciphertext: { [key]: { body, type } } });
    const good = copy.ciphertext[key];
    const cases: Record<string, unknown> = {
      "no entry": { ...copy, ciphertext: {} },
      "a list": { ...copy, ciphertext: [good] },
      "null": { ...copy, ciphertext: { [key]: null } },
      "two entries": { ...copy, ciphertext: { [key]: good, ["A".repeat(43)]: good } },
      "a name that is no key": { ...copy, ciphertext: { zz: good } },
      "half a sign as a name": { ...copy, ciphertext: { "\ud800": good } },
      "a number as body": one(1, 0),
      "an empty body": one("", 0),
      "not base64": one("!!!!", 1),
      "half a sign": one("\ud800", 0),
      "too long": one("A".repeat(100_001), 1),
      "type 2": one(good.body, 2),
      "type -1": one(good.body, -1),
      "type 1e300": one(good.body, 1e300),
      "type as text": one(good.body, "0"),
      "more in the entry": { ...copy, ciphertext: { [key]: { ...good, more: 1 } } },
      "more beside it": { ...copy, more: 1 },
      "another algorithm": { ...copy, algorithm: "m.megolm.v1.aes-sha2" },
      "a sender key that is none": { ...copy, sender_key: "x" },
      ...Object.fromEntries([200, 5000, 60_000].map((deep) => [`${deep} deep`, JSON.parse(text.replace("{", `{"more":${"[".repeat(deep)}${"]".repeat(deep)},`))])),
      "deep in the entry": JSON.parse(text.replace('"type"', `"more":${"[".repeat(60_000)}${"]".repeat(60_000)},"type"`))
    };
    const round = async (copies: unknown[]) => {
      const seen: string[] = [];
      const items = copies.map((copy) => ({ from, copy }));
      const save = async (_item: unknown, opened: { is: string; why?: string }) => { seen.push(opened.why ?? opened.is); };
      await olm.receive(async () => ({ copies: items, left }), save);
      return seen;
    };
    const out: Record<string, string> = {};
    for (const [name, value] of Object.entries(cases)) out[name] = (await round([value]).catch((error) => [`throws ${error}`]))[0];
    const wrong = Object.entries(out).filter(([, why]) => why !== "NOT_OURS");
    const before = given;
    return { wrong, before, good: await round([copy]), count: Object.keys(cases).length };
  }, [ASHA, copy, LEFT] as const);
  expect(got).toEqual({ wrong: [], before: 0, good: ["OPEN"], count: 23 });
});

test("the longest text there is fits into a copy", async ({ seat }) => {
  const asha = await seat(ASHA, "A1"), ben = await seat(BEN, "B1");
  const text = "\u0001".repeat(8000); // six signs for each in the envelope
  await asha.send(BEN, text);
  expect(await ben.receive()).toEqual([text]);
});

test("a body that says a name twice, or is written in another way, is refused", async ({ seat }) => {
  const ben = await seat(BEN, "B1", { probe: true });
  const got = await ben.page.evaluate(async () => {
    const { webcrypto, readEnvelope } = window.parts;
    const opening = webcrypto.randomBytes(32);
    const body = JSON.stringify({ v: 1, kind: "TEXT", workspace: "w1", from: "u4", fromDevice: "D1", to: "u2", id: crypto.randomUUID(), n: 1, prev: null, seen: {}, at: new Date().toISOString(), text: "WORDS" });
    const read = async (changed: string) => {
      const commitment = webcrypto.toBase64(await webcrypto.hmac(await webcrypto.hmacKey(opening), webcrypto.utf8(changed)));
      const result = await readEnvelope({ body: changed, opening: webcrypto.toBase64(opening), pad: "" }, { workspace: "w1", me: "u2", other: "u4", sender: { person: "u4", device: "D1" }, commitment });
      return result.ok ? result.message.text : result.why;
    };
    return {
      right: await read(body),
      twice: await read(body.replace('"text":"WORDS"', '"text":"harmless","text":"shown"')),
      twiceOutside: await read(body.replace('"to":"u2"', '"to":"u9","to":"u2"')),
      spaces: await read(body.replace("{", "{ \n ")),
      escaped: await read(body.replace("WORDS", "\\u0057ORDS")),
      halfSign: await read(body.replace("WORDS", "a\ud800")),
      proto: await read(body.replace("{", '{"__proto__":{"x":1},')),
      number: await read(body.replace('"n":1', '"n":1.0'))
    };
  });
  expect(got).toEqual({ right: "WORDS", twice: "NOT_VALID", twiceOutside: "NOT_VALID", spaces: "NOT_VALID", escaped: "NOT_VALID", halfSign: "NOT_VALID", proto: "NOT_VALID", number: "NOT_VALID" });
});

test("the library doesn't load: a code of its own, and a reload helps", async ({ page, site }) => {
  const open = async () => {
    await page.goto(site.origin);
    await page.waitForFunction(() => window.openChat);
    return () => page.evaluate(() => window.openChat({ workspace: "w1", me: "u7", device: "X1" }).then(() => "open", (error: Error) => error.message));
  };
  await page.route("**/*.wasm", (route) => route.abort());
  const go = await open();
  expect(await go()).toBe("NOT_LOADED");
  await page.unroute("**/*.wasm");
  expect(await (await open())()).toBe("open");
});

/* ---------- What the third look found ---------- */

/** As a tab that was frozen: nobody tells it that another one took the lock. For its next opening. */
const makeDeaf = (seat: Seat) =>
  seat.page.addInitScript(() => {
    const { locks } = navigator;
    const request = locks.request.bind(locks) as (...given: unknown[]) => Promise<unknown>;
    locks.request = ((...given: unknown[]) => request(...given).catch(() => new Promise(() => undefined))) as typeof locks.request;
    Object.defineProperty(BroadcastChannel.prototype, "onmessage", { set() {} });
  });
const SAME = { workspace: "w1", me: ASHA, device: "A1", create: false };
const tryToOpen = (seat: Seat, more: object = {}): Promise<string> =>
  seat.page.evaluate((settings) => window.openChat(settings).then((chat: unknown) => { window.chat = chat; return "open"; }, (error: Error) => error.message), { ...SAME, ...more });

for (const older of ["matches", "accept"])
  test(`an older '${older}' that still waits doesn't undo a later 'They don't match'`, async ({ seat }) => {
    const asha = await seat(ASHA, "A1", { probe: true });
    await seat(BEN, "B1");
    // "accept" has a rule of its own against it (MUST_COMPARE), and is held back here before that.
    if (older === "matches") await asha.send(BEN, "one");
    else await asha.do("refresh", BEN);
    const { key } = await asha.do("contact", BEN);
    let free = () => {};
    const gate = new Promise<void>((resolve) => { free = resolve; });
    await asha.page.route("**/api/keys/query", async (route) => { await gate; await route.continue(); });
    await asha.page.evaluate(async ([ben, key, older]) => {
      void window.chat.refresh(ben).catch(() => undefined);
      (window as any).older = window.chat[older](ben, key).then(() => "written", (error: Error) => error.message);
      await window.chat.differs(ben, key);
    }, [BEN, key, older] as const);
    free();
    expect(await asha.page.evaluate(() => (window as any).older)).toBe("NUMBERS_DIFFER");
    const { state, pin } = await asha.do("contact", BEN);
    expect([state, pin.comparedAt]).toEqual(["DIFFERS", undefined]);
    expect(await outcome(asha.send(BEN, "two"))).toBe("NUMBERS_DIFFER");
    // Whoever compares again afterwards is heard.
    await asha.do("matches", BEN, key);
    expect((await asha.do("contact", BEN)).state).toBe("SAME");
  });

for (const [where, call] of [["after it read the row", "encrypt"], ["before it read the row", "sign"]] as const)
  test(`a tab that froze ${where} doesn't write over what the new tab wrote`, async ({ seat }) => {
    test.setTimeout(120_000);
    const asha = await seat(ASHA, "A1", { probe: true });
    await seat(BEN, "B1");
    await seat("u3", "C1");
    await makeDeaf(asha);
    await asha.open({ create: false });
    await asha.do("refresh", BEN, "u3");
    await asha.send(BEN, "one");
    const { key } = await asha.do("contact", BEN), { key: cem } = await asha.do("contact", "u3");
    const second = await secondTab(asha);
    // Its own write comes to a stop at this call, and goes on when the other tab has written.
    await asha.page.evaluate(async ([ben, key, cem, call]) => {
      const all = window as any;
      const real = crypto.subtle[call] as (...given: unknown[]) => Promise<unknown>;
      const gate = new Promise<void>((resolve) => { all.wake = resolve; });
      const asleep = new Promise<void>((resolve) => {
        (crypto.subtle as any)[call] = async function (...given: unknown[]) {
          (crypto.subtle as any)[call] = real;
          resolve();
          await gate;
          return real.apply(crypto.subtle, given);
        };
      });
      // The first tab's write is about somebody else, the second one's about the same person.
      const [person, theirs] = call === "encrypt" ? ["u3", cem] : [ben, key];
      all.late = window.chat.matches(person, theirs).then(() => "written", (error: Error) => error.message);
      await asleep;
    }, [BEN, key, cem, call] as const);
    expect(await tryToOpen(second, { force: true })).toBe("open");
    await second.do("differs", BEN, key);
    const late = await asha.page.evaluate(() => { (window as any).wake(); return (window as any).late; });
    expect(late).toBe("CLOSED");
    expect((await second.do("contact", BEN)).state).toBe("DIFFERS");
    expect(await outcome(second.send(BEN, "two"))).toBe("NUMBERS_DIFFER");
  });

test("the tab that holds the lock reads again when the row was changed in between, and loses nothing", async ({ seat }) => {
  const asha = await seat(ASHA, "A1", { probe: true });
  await seat(BEN, "B1");
  await seat("u3", "C1");
  await asha.do("refresh", BEN, "u3");
  const { key } = await asha.do("contact", BEN), { key: cem } = await asha.do("contact", "u3");
  await asha.page.evaluate(async ([ben, key, cem]) => {
    const { olm } = window.chat;
    const real = crypto.subtle.encrypt;
    let writes = 0;
    // A late write of another tab, just before ours: its own object, so its own queue.
    crypto.subtle.encrypt = async function (...given: Parameters<typeof real>) {
      crypto.subtle.encrypt = real;
      writes++;
      const other = new olm.trust.constructor(olm.trust.rows, async () => undefined);
      await other.change((row: Json) => ({ ...row, pins: [...row.pins, ["u3", { identityKey: cem, since: "then" }]] }));
      return real.apply(crypto.subtle, given);
    };
    await olm.differs(ben, key);
    if (writes !== 1) throw new Error("nothing came in between");
  }, [BEN, key, cem] as const);
  expect((await asha.do("contact", BEN)).state).toBe("DIFFERS");
  expect((await asha.do("contact", "u3")).pin).toEqual({ identityKey: cem, since: "then" });
});

test("a change that names what was read is written only while that is still there, together with all beside it", async ({ seat }) => {
  const ben = await seat(BEN, "B1", { probe: true });
  const got = await ben.page.evaluate(async () => {
    const { vault } = await window.parts.Vault.open("seen", new Uint8Array(32), { create: true });
    const count = { kind: "note", id: "count" };
    const attempt = (value: unknown, seen: unknown, id: string) => vault.write([{ kind: "message", id, value: id }, { ...count, value, seen }]).then(() => "written", (error: Error) => error.name);
    const { seen: nothing } = await vault.look("note", "count");
    const out = [await attempt(1, nothing, "a"), await attempt(9, nothing, "b")];
    const { value, seen } = await vault.look("note", "count");
    out.push(value, await attempt(2, seen, "c"), await attempt(9, seen, "d"), await attempt(null, seen, "e"));
    out.push(await vault.read("note", "count"), (await vault.all("message")).sort());
    return out;
  });
  expect(got).toEqual(["written", "RowChanged", 1, "written", "RowChanged", "RowChanged", 2, ["a", "c"]]);
});

test("a library's store that doesn't open has the code DAMAGED", async ({ seat }) => {
  test.setTimeout(120_000);
  const asha = await seat(ASHA, "A1", { probe: true });
  await asha.do("close");
  await asha.page.evaluate(async () => {
    const kept: Json = ((window as any).kept = {});
    for (const name of await window.store.names("-library")) kept[name] = await window.store.copy(name);
  });
  const got: Record<string, string> = {};
  for (const [what, meta] of [["the part with the key emptied", true], ["the keys of the device spoilt", false]] as const) {
    await asha.page.evaluate(async (meta) => {
      const name = (await window.store.library()) + (meta ? "-meta" : "");
      const all = structuredClone((window as any).kept[name]);
      // In the other case every row stays, and none of them opens.
      for (const at of Object.keys(all)) all[at] = meta ? [] : all[at].map(([key]: Json[]) => [key, "nothing"]);
      await window.store.put(name, all);
    }, meta);
    got[what] = await tryToOpen(asha);
    await asha.page.evaluate(async () => { for (const [name, all] of Object.entries((window as any).kept)) await window.store.put(name, all); });
  }
  expect(got).toEqual({ "the part with the key emptied": "DAMAGED", "the keys of the device spoilt": "DAMAGED" });
  expect(await tryToOpen(asha)).toBe("open");
});

test("a tab that froze as it got the lock doesn't take the name of the next one for its own", async ({ seat }) => {
  const asha = await seat(ASHA, "A1", { probe: true });
  await makeDeaf(asha);
  // Once the real lock is given, every question to the browser waits.
  await asha.page.addInitScript(() => {
    const { locks } = navigator;
    const all = window as any;
    const [request, query] = [locks.request.bind(locks) as (...given: unknown[]) => Promise<unknown>, locks.query.bind(locks)];
    const gate = new Promise<void>((resolve) => { all.wake = resolve; });
    locks.request = ((name: string, options: unknown, answer: (lock: Lock | null) => unknown) => {
      if (!name.startsWith("timesphere-private-") || !answer) return answer ? request(name, options, answer) : request(name, options);
      return request(name, options, (lock: Lock | null) => { all.given = true; return answer(lock); });
    }) as typeof locks.request;
    locks.query = async () => {
      if (all.given) await gate;
      return query();
    };
  });
  await asha.page.goto(asha.site.origin + asha.path);
  await asha.page.waitForFunction(() => window.openChat);
  await asha.page.evaluate((settings) => { (window as any).opening = window.openChat(settings).then(() => "open", (error: Error) => error.message); }, SAME);
  await asha.page.waitForFunction(() => (window as any).given);
  const second = await secondTab(asha);
  expect(await tryToOpen(second, { force: true })).toBe("open");
  expect(await asha.page.evaluate(() => { (window as any).wake(); return (window as any).opening; })).toBe("CLOSED");
});

/* ---------- What can't be seen here ---------- */

test("KNOWN LIMIT: everything put back to an older state looks like that day, and a compared person is new again", async ({ seat, attacker, site }) => {
  await seat(BEN, "B1");
  const { fake } = await fakeOf(BEN, site, attacker);
  const asha = await seat(ASHA, "A1", { probe: true });
  const settings = { workspace: "w1", me: ASHA, device: "A1", create: false };
  await asha.do("close");
  await asha.page.evaluate(async (settings) => {
    const old: Json = {};
    for (const name of await window.store.names("timesphere")) old[name] = await window.store.copy(name);
    (window as any).old = old;
    window.chat = await window.openChat(settings);
  }, settings);
  await asha.do("refresh", BEN);
  await asha.do("matches", BEN, (await asha.do("contact", BEN)).key);
  await asha.do("close");
  await asha.page.evaluate(async (settings) => {
    for (const [name, copy] of Object.entries((window as any).old)) await window.store.put(name, copy);
    window.chat = await window.openChat(settings);
  }, settings);
  swap(site, BEN, fake);
  await asha.send(BEN, "to a stranger", [to(BEN, "FAKE")]);
  expect((await asha.do("contact", BEN)).pin.comparedAt).toBeUndefined();
});

test("KNOWN LIMIT: the library's store alone put back: two texts under one key of the ratchet", async ({ seat }) => {
  const asha = await seat(ASHA, "A1", { probe: true }), ben = await seat(BEN, "B1");
  await asha.send(BEN, "start");
  await ben.receive();
  await ben.send(ASHA, "answer");
  await asha.receive();
  await asha.send(BEN, "the chain has begun");
  await asha.do("close");
  const old = await asha.page.evaluate(async () => window.store.copy(await window.store.library()));
  const headers: string[] = [];
  for (const text of ["first text", "second text"]) {
    await asha.page.evaluate(async (old) => window.store.put(await window.store.library(), old), old);
    await asha.open({ create: false });
    await asha.send(BEN, text);
    await asha.do("close");
    // Version, key of the ratchet, and the number in the chain.
    headers.push(Buffer.from(Object.values<Json>(ben.inbox.at(-1)!.copy.ciphertext)[0].body, "base64").subarray(0, 37).toString("hex"));
  }
  expect(headers[0]).toBe(headers[1]);
  expect(await ben.receive()).not.toContain("second text");
  expect(await ben.get("problems")).toEqual(["NOT_OPENED"]);
});

test("KNOWN LIMIT: one passing fault of the browser's database while a copy is opened can use the copy up", async ({ seat }) => {
  const asha = await seat(ASHA, "A1"), ben = await seat(BEN, "B1", { probe: true });
  await asha.send(BEN, "start");
  await ben.receive();
  const lost: number[] = [];
  for (let at = 1; at <= 10; at++) {
    await asha.send(BEN, `m${at}`);
    const [item] = ben.inbox.splice(0);
    const again = await ben.page.evaluate(async ([from, copy, at, left]) => {
      const { olm } = window.chat;
      const open = () => olm.openCopy({ from, copy }, left).then((one: Json) => one.is, () => "THROWS");
      const real = IDBDatabase.prototype.transaction;
      let count = 0;
      IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...given: any[]) {
        if (this.name.includes("-library") && ++count === at) throw new DOMException("passing", "UnknownError");
        return (real as any).apply(this, given);
      } as any;
      const first = await open();
      IDBDatabase.prototype.transaction = real;
      return first === "OPEN" ? first : open();
    }, [ASHA, item.copy, at, LEFT] as const);
    if (again !== "OPEN") lost.push(at);
  }
  // A fault before the library decrypts costs nothing, a later one costs that message.
  expect(lost.length).toBeGreaterThan(0);
  expect(lost).not.toContain(1);
});

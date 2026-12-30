import { ASHA, BEN, expect, test } from "./help.ts";

test("both stores open only with both halves, and hold no text; ours names nobody", async ({ seat, site }) => {
  const asha = await seat(ASHA, "A1");
  const ben = await seat(BEN, "B1", { probe: true });
  await asha.send(BEN, "FINDMENOT");
  await ben.receive();
  const keys = await ben.get("keys");
  await ben.do("close");
  const found = await ben.page.evaluate(async (keys) => {
    const text = async (part: string) => {
      let all = "";
      for (const name of await window.store.names(part)) all += JSON.stringify(await window.store.copy(name), (_, value) => (value instanceof Uint8Array || value instanceof ArrayBuffer ? new TextDecoder("latin1").decode(value) : value));
      return all;
    };
    const [library, vault] = [await text("-library"), await text("-vault")];
    const rows = Object.entries<[string, unknown][]>(await window.store.copy((await window.store.names("-vault"))[0]));
    const names = rows.filter(([kind]) => kind !== "secret").flatMap(([, kept]) => kept.map(([name]) => name));
    const hidden = names.length > 3 && names.every((name) => /^[A-Za-z0-9+/]{43}$/.test(name));
    const wrong = await window.lib.StoreHandle.openWithKey((await window.store.library()).split("::")[0], new Uint8Array(32).fill(7)).then(() => "opened", () => "refused");
    return { size: vault.length > 500, text: (library + vault).includes("FINDMENOT"), publicKey: (library + vault).includes(keys.ed25519), vault: /"(u1|A1)\\?"|@u1/.test(vault), library: library.includes("@u1:w1"), hidden, wrong };
  }, keys);
  // `library`: the ids of the people one writes with lie unsealed in the library's own store. Known, and said on the security panel.
  expect(found).toEqual({ size: true, text: false, publicKey: false, vault: false, library: true, hidden: true, wrong: "refused" });
  // A server that gives another share: nothing opens, and nothing is overwritten.
  const { share } = site.office.device(BEN, "B1");
  site.office.device(BEN, "B1").share = Buffer.alloc(32, 9).toString("base64");
  await expect(ben.open()).rejects.toThrow("WRONG_SHARE");
  site.office.device(BEN, "B1").share = Buffer.alloc(16, 9).toString("base64");
  await expect(ben.open()).rejects.toThrow("WRONG_SHARE");
  site.office.device(BEN, "B1").share = share;
  await ben.open({ create: false });
  expect(await ben.texts()).toEqual(["FINDMENOT"]);
});

test("a row that was changed, moved or put back under another name doesn't open", async ({ seat }) => {
  const ben = await seat(BEN, "B1", { probe: true });
  const outcome = await ben.page.evaluate(async () => {
    const { Vault } = window.parts;
    const { vault } = await Vault.open("bits", new Uint8Array(32).fill(1), { create: true });
    await vault.write([{ kind: "message", id: "a", value: { text: "one" } }, { kind: "message", id: "b", value: { text: "two" } }]);
    const name = (await window.store.names("bits-vault"))[0];
    const kept = await window.store.copy(name);
    const [[keyA, a], [keyB, b]] = kept.message as [string, { iv: Uint8Array; sealed: Uint8Array }][];
    const opened: string[] = [];
    const attempt = async (what: string, key: string, row: unknown, id: string) => {
      await window.store.put(name, { ...kept, message: [[key, row]] });
      if (await vault.read("message", id).then((value: unknown) => value !== undefined, () => false)) opened.push(what);
    };
    const idOf = async (key: string) => { await window.store.put(name, { ...kept, message: kept.message.filter(([one]: [string]) => one === key) }); return (await vault.read("message", "a").catch(() => undefined)) ? "a" : "b"; };
    const [idA, idB] = [await idOf(keyA), await idOf(keyB)];
    for (const part of ["iv", "sealed"] as const)
      for (let bit = 0; bit < a[part].length * 8; bit++) {
        const changed = a[part].slice();
        changed[bit >> 3] ^= 1 << (bit % 8);
        await attempt(`${part} ${bit}`, keyA, { ...a, [part]: changed }, idA);
      }
    await attempt("moved", keyA, b, idA);
    await window.store.put(name, { ...kept, message: [], event: [[keyA, a]] });
    if (await vault.all("event").then(() => true, () => false)) opened.push("another kind");
    await window.store.put(name, kept);
    const all = (await vault.all("message")).map((row: { text: string }) => row.text).sort();
    vault.close();
    return { opened, all, ids: [idA, idB].sort() };
  });
  expect(outcome).toEqual({ opened: [], all: ["one", "two"], ids: ["a", "b"] });
});

test("several changes are one: all of them, or none", async ({ seat }) => {
  const ben = await seat(BEN, "B1", { probe: true });
  const outcome = await ben.page.evaluate(async () => {
    const { Vault } = window.parts;
    const { vault } = await Vault.open("together", new Uint8Array(32), { create: true });
    await vault.write([{ kind: "message", id: "a", value: 1 }, { kind: "note", id: "count", value: 1 }]);
    const failed = await vault.write([{ kind: "message", id: "b", value: 2 }, { kind: "nowhere" as never, id: "x", value: 3 }]).then(() => "written", () => "failed");
    const after = [await vault.all("message"), await vault.read("note", "count"), await vault.read("message", "b")];
    await vault.write([{ kind: "message", id: "a", value: null }]);
    return { failed, after, removed: await vault.all("message") };
  });
  expect(outcome).toEqual({ failed: "failed", after: [[1], 1, undefined], removed: [] });
});

test("cleared browser data is said, never replaced by an empty store; 'Remove this device' leaves nothing", async ({ seat }) => {
  const ben = await seat(BEN, "B1", { probe: true });
  await ben.do("forget");
  expect(await ben.page.evaluate(() => window.store.names("timesphere-private"))).toEqual([]);
  await expect(ben.open({ create: false })).rejects.toThrow("NO_STORE");
  expect(await ben.page.evaluate(() => window.store.names("timesphere-private"))).toEqual([]);
});

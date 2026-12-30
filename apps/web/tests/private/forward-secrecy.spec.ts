import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as path } from "node:path";
import { ASHA, BEN, expect, Seat, test } from "./help.ts";

const copy = (seat: Seat) => seat.page.evaluate(async () => window.store.copy(await window.store.library()));
/** Puts a stolen copy in place, with the key of the store, and starts the library on it. */
async function play(seat: Seat, stolen: any) {
  await seat.do("close");
  await seat.page.evaluate(async (stolen) => window.store.put(await window.store.library(), stolen), stolen);
  await seat.open();
}
const opens = (seat: Seat, item: any) => seat.page.evaluate(async (item) => (await window.chat.olm.openCopy(item, { oneTime: 50, fallbackUnused: true })).is === "OPEN", item);
const take = (seat: Seat) => structuredClone(seat.inbox);

test("a store that was stolen after a message was opened doesn't open the recorded message", async ({ seat }) => {
  const asha = await seat(ASHA, "A1"), ben = await seat(BEN, "B1", { probe: true });
  await asha.send(BEN, "first");
  const [first] = take(ben);
  const beforeFirst = await copy(ben);
  await ben.receive();
  const afterFirst = await copy(ben);
  await ben.send(ASHA, "answer");
  await asha.receive();
  await asha.send(BEN, "later");
  const [later] = take(ben);
  const beforeLater = await copy(ben);
  await ben.receive();
  const afterLater = await copy(ben);
  // The method works only if a copy from before does open it.
  for (const [stolen, item, result] of [[beforeFirst, first, true], [beforeLater, later, true], [afterFirst, first, false], [afterLater, later, false], [afterLater, first, false]] as const) {
    await play(ben, stolen);
    await ben.do("refresh", ASHA);
    expect(await opens(ben, item)).toBe(result);
  }
});

test("a message that was left out keeps its key until it comes", async ({ seat }) => {
  const asha = await seat(ASHA, "A1"), ben = await seat(BEN, "B1", { probe: true });
  await asha.send(BEN, "start");
  await ben.receive();
  await ben.send(ASHA, "answer");
  await asha.receive();
  await asha.send(BEN, "held back");
  const [held] = ben.inbox.splice(0);
  for (let i = 0; i < 3; i++) {
    await asha.send(BEN, `a${i}`);
    await ben.receive();
    await ben.send(ASHA, `b${i}`);
    await asha.receive();
  }
  await play(ben, await copy(ben));
  expect(await opens(ben, held)).toBe(true); // the server can hold a message back and so keep its key alive
});

test("KNOWN LIMIT: a first message made with the fallback key can be opened again from a later copy of the store", async ({ seat, site }) => {
  const results: Record<string, boolean> = {};
  for (const [kind, sender, reader] of [["one-time", "u11", "u12"], ["fallback", "u13", "u14"]] as const) {
    const asha = await seat(sender, "A1"), ben = await seat(reader, "B1", { probe: true });
    await ben.receive(); // the library makes a fallback key only after the first answer that counts its keys
    if (kind === "fallback") site.office.device(reader, "B1").oneTime.clear(); // used up, or the server says so
    const claim = asha.page.waitForResponse((response) => response.url().endsWith("/keys/claim"));
    await asha.send(reader, "recorded");
    expect(JSON.stringify(await (await claim).json()).includes('"fallback":true')).toBe(kind === "fallback");
    const [item] = take(ben);
    await ben.receive();
    const stolen = await copy(ben);
    // Somebody with the store and its key is not bound to the library's bookkeeping: they leave out the session and the list of seen messages.
    await play(ben, { ...stolen, session: [], olm_hashes: [] });
    results[kind] = await opens(ben, item);
  }
  expect(results).toEqual({ "one-time": false, fallback: true });
});

test("KNOWN LIMIT: what the browser's files still hold after messages were opened", async ({ browserName, playwright, site, seat }) => {
  const profile = mkdtempSync(path(tmpdir(), "ts-private-"));
  const asha = await seat(ASHA, "A1");
  const context = await playwright[browserName].launchPersistentContext(profile);
  const ben = await new Seat(await context.newPage(), context, site, BEN, "B1", "/probe.html").open();
  await ben.do("makeIdentity");
  const states: string[] = [];
  const sessionNow = async () => String(((await copy(ben)).session[0][1] as any).ciphertext);
  for (let i = 0; i < 12; i++) {
    await asha.send(BEN, `find me not ${i}`);
    await ben.receive();
    states.push(await sessionNow());
    await ben.send(ASHA, `nor this answer ${i}`);
    await asha.receive();
  }
  states.push(await sessionNow());
  await context.close();
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? files(path(dir, entry.name)) : [path(dir, entry.name)]));
  const bytes = files(profile).filter((file) => statSync(file).size < 200e6).map((file) => { try { return readFileSync(file); } catch { return Buffer.alloc(0); } });
  // Pieces from several places, in case the browser packs its files.
  const there = (state: string) => [100, 300, 500, 700].some((at) => { const piece = state.slice(at, at + 24); return piece.length === 24 && bytes.some((all) => all.includes(piece) || all.includes(Buffer.from(piece, "utf16le"))); });
  rmSync(profile, { recursive: true, force: true });
  const found = states.map(there);
  console.log(`${browserName}: session state now in the files: ${found.at(-1)}; older states still there: ${found.slice(0, -1).filter(Boolean).length} of ${found.length - 1}`);
  // None of the texts, in any file.
  for (const word of ["find me not", "nor this answer"]) expect(bytes.some((all) => all.includes(word) || all.includes(Buffer.from(word, "utf16le")))).toBe(false);
  expect(new Set(states).size).toBe(states.length);
});

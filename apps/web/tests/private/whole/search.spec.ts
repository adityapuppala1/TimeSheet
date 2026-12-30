/**
 * Looks for everything that was written in Private chat, for the private keys and for both halves of the storage keys, in every place where they could have been left. run.mjs has filled
 * ../test-results/whole. Each test is one place. In each place something was planted, and it has to be found. With WHOLE_PROVE=1 a planted thing counts as a find, so every test here fails.
 */
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { expect, test } from "@playwright/test";
import { simpleParser } from "mailparser";
import { TURNS } from "./cast.ts";
import { at, marks, readLines, secrets } from "./evidence.ts";
import { privateKeysOf } from "./keys.ts";
import { byteNeedles, Finder, textNeedles, type Needle } from "./needles.ts";
import { sqliteCells, unpacked } from "./unpack.ts";

const { WHOLE_SEARCH, WHOLE_PROVE: PROVE } = process.env;
test.skip(!WHOLE_SEARCH, "needs what the story left: node tests/private/whole/run.mjs");
test.describe.configure({ timeout: 1_200_000 });

/** SHARE: the server's half. HALF: the browser's. BOTH: what HKDF makes of them. KEY: a private key. SEED: what private keys are drawn from. */
type What = "PRIVATE" | "REPORTED" | "PLANT" | "SHARE" | "HALF" | "BOTH" | "KEY" | "SEED";
interface Wire {
  n: number;
  side: "QUESTION" | "ANSWER";
  method: string;
  url: string;
  status?: number;
  headers: object;
  body: string;
}
const wire = readLines<Wire>("wire.jsonl").map((one) => ({ ...one, text: Buffer.from(one.body, "base64") }));
const SHARES = /^\/api\/buddy\/private\/(devices|devices\/here\/share|start-again)$/;
const REPORTS = /^\/api\/buddy\/(private\/)?reports(\/|\?|$)/;
/** What was found, by its name: where, and in which form. */
type Finds = Map<string, Set<string>>;

function everything() {
  const needles: Needle[] = [];
  const kinds = new Map<string, What>();
  const add = (what: What, id: string, made: Needle[]) => {
    kinds.set(id, what);
    needles.push(...made);
  };
  for (const { id, kind, mark } of marks()) add(kind, id, textNeedles(id, mark));
  const count = { SEED: 0, HALF: 0, BOTH: 0 };
  const WHAT = { seed: "SEED", half: "HALF", derived: "BOTH" } as const;
  const seen = new Set<string>();
  // A browser's half is random bytes first, and named a half afterwards: the better name counts.
  for (const { what, hex, seat } of secrets().toSorted((one, other) => Number(one.what === "seed") - Number(other.what === "seed"))) {
    if (seen.has(hex)) continue;
    seen.add(hex);
    const kind = WHAT[what];
    const id = `${kind} ${++count[kind]} of ${seat}`;
    add(seat === "plant" ? "PLANT" : kind, id, byteNeedles(id, Buffer.from(hex, "hex")));
  }
  const given = new Set<string>();
  for (const { side, url, text } of wire) if (side === "ANSWER" && SHARES.test(url)) for (const [, share] of text.toString().matchAll(/"share":"([^"]+)"/g)) given.add(share);
  for (const [n, share] of [...given].entries()) add("SHARE", `SHARE ${n + 1}`, byteNeedles(`SHARE ${n + 1}`, Buffer.from(share, "base64")));
  const publicKeys = new Set<string>();
  for (const { side, url, text } of wire) if (side === "QUESTION" && url.startsWith("/api/buddy/private/")) for (const [key] of text.toString().matchAll(/(?<=")[A-Za-z0-9+/]{43}(?=")/g)) publicKeys.add(key);
  // Worked out once: every failed test starts a new process.
  const cache = at("keys.json");
  if (!existsSync(cache)) {
    const found = privateKeysOf(publicKeys, secrets().filter((one) => one.what === "seed").map((one) => Buffer.from(one.hex, "hex")));
    writeFileSync(cache, JSON.stringify(found.map((one) => one.secret.toString("hex"))));
  }
  const keys = (JSON.parse(readFileSync(cache, "utf8")) as string[]).map((hex) => Buffer.from(hex, "hex"));
  for (const [n, secret] of keys.entries()) add("KEY", `KEY ${n + 1}`, byteNeedles(`KEY ${n + 1}`, secret));
  return { finder: new Finder(needles), kinds, shares: given.size, publicKeys: publicKeys.size, keys: keys.length, count };
}
let all: ReturnType<typeof everything>;
test.beforeAll(() => {
  test.setTimeout(600_000);
  all = everything();
});

class Look {
  readonly finds: Finds = new Map();
  bytes = 0;
  /** `inside`: also what is packed in there. */
  at(where: string, bytes: Buffer, { inside = true, name = "" } = {}) {
    this.bytes += bytes.length;
    for (const { id, form } of all.finder.find(bytes)) this.finds.set(id, (this.finds.get(id) ?? new Set()).add(`${where} (${form})`));
    if (inside) for (const part of unpacked(bytes, name)) this.at(`${where}, unpacked`, part, { inside: false });
  }
  /** Anything that looks like base64, once more, opened: a text may be packed twice. */
  twice(where: string, text: string) {
    for (const [one] of text.matchAll(/[A-Za-z0-9+/_-]{40,}/g)) this.at(`${where}, base64 opened`, Buffer.from(one, "base64"));
  }
  file(path: string) {
    const name = basename(path);
    const where = relative(at(), path).replaceAll("\\", "/");
    const { size } = statSync(path);
    // A dump writes a zero byte as \\0, so bytes of a column stand there in another form.
    if (name.endsWith(".sql")) this.at(`${where}, its bytes`, Buffer.from(readFileSync(path, "latin1").replace(/\\(.)/gs, (_all, one: string) => ({ 0: "\0", n: "\n", r: "\r", Z: "\x1a" })[one] ?? one), "latin1"), { name });
    if (size < 300e6) return this.at(where, readFileSync(path), { name });
    // In pieces, which overlap by more than the longest form.
    const [piece, overlap] = [Buffer.alloc(128e6), 4096];
    const file = openSync(path, "r");
    for (let from = 0; from < size; from += piece.length - overlap) this.at(where, piece.subarray(0, readSync(file, piece, 0, piece.length, from)));
    closeSync(file);
  }
  folder(path: string) {
    const files = readdirSync(path, { recursive: true, withFileTypes: true }).filter((one) => one.isFile());
    for (const { parentPath, name } of files) this.file(join(parentPath, name));
    return files.map(({ parentPath, name }) => join(parentPath, name));
  }
}
const words = (finds: Finds, ids: string[]) => ids.map((id) => `${id}: ${[...finds.get(id)!].slice(0, 6).join("; ")}`);
/** `may`: what this place is allowed to hold. `planted`: what has to be found here. */
function judge(look: Look, { may = [], planted }: { may?: What[]; planted: RegExp[] }) {
  const of = (what: What) => [...look.finds.keys()].filter((id) => all.kinds.get(id) === what);
  const table = (["PRIVATE", "REPORTED", "KEY", "SEED", "HALF", "SHARE", "BOTH", "PLANT"] as const).map((what) => `${what} ${of(what).length}`).join(", ");
  console.log(`${test.info().title}: ${(look.bytes / 1e6).toFixed(1)} MB; found: ${table}`);
  for (const what of may) for (const line of words(look.finds, of(what)).slice(0, 12)) console.log(`   allowed here: ${line}`);
  const wrong = [...look.finds.keys()].filter((id) => !may.includes(all.kinds.get(id)!) && (all.kinds.get(id) !== "PLANT" || PROVE));
  if (!PROVE) for (const plant of planted) expect([...look.finds.keys()].filter((id) => plant.test(id)), `the search is blind here: ${plant}`).not.toEqual([]);
  expect(words(look.finds, wrong)).toEqual([]);
}

test("the story left enough to look for @always", () => {
  const { shares, publicKeys, keys, count } = all;
  console.log(`${marks().length} marks; ${publicKeys} public keys on the wire, ${keys} of their private halves worked out; ${count.HALF} halves of the browsers, ${shares} of the server, ${count.BOTH} made of both, ${count.SEED} seeds`);
  // Each device has 50 one-time keys, a fallback key and its own two.
  expect(keys).toBeGreaterThan(200);
  expect(shares).toBeGreaterThan(5);
  expect(count.HALF).toBeGreaterThan(5);
  const held = JSON.parse(readFileSync(at("unsealed.json"), "utf8")).shares as { hex: string }[];
  // The sealed column holds what the browser got.
  expect(held.length).toBeGreaterThan(0);
  const look = new Look();
  look.at("the sealed column, opened", Buffer.from(held.map((one) => one.hex).join(" ")));
  expect([...look.finds.keys()].filter((id) => all.kinds.get(id) === "SHARE").length).toBe(held.length);
});

test("both databases, as a dump", () => {
  const look = new Look();
  look.file(at("dump.sql"));
  look.file(at("dump-hex.sql"));
  judge(look, { planted: [/a name/, /tenant, UTF-16/, /control, UTF-16/] });
});
test("every binary column, opened, and everything in base64", () => {
  const look = new Look();
  const dump = readFileSync(at("dump-hex.sql"), "latin1");
  let count = 0;
  for (const [, hex] of dump.matchAll(/0x([0-9A-F]{16,})/g)) {
    count++;
    look.at("a binary column", Buffer.from(hex, "hex"));
  }
  look.twice("a column", dump);
  expect(count, "binary columns that hold something").toBeGreaterThan(40);
  judge(look, { planted: [/tenant, gzip/, /control, gzip/] });
});
test("the files of the database: rows that were deleted, the log of changes", () => {
  const look = new Look();
  look.file(at("database-files.tar"));
  judge(look, { planted: [/a name/, /UTF-16/] });
});
test("every statement the database ever got", () => {
  const look = new Look();
  look.file(at("database-statements.log"));
  judge(look, { planted: [/a name/] });
});
test("what the server printed", () => {
  const look = new Look();
  for (const name of ["server.log", "database-output.log"]) look.file(at(name));
  judge(look, { planted: [/printed by the server/] });
});
test("what the server sealed itself, before it was sealed", () => {
  const look = new Look();
  const sealed = readLines<{ algorithm: string; text: string }>("server-sealed.jsonl");
  for (const { algorithm, text } of sealed) look.at(`sealed with ${algorithm}`, Buffer.from(text, "base64"));
  expect(sealed.some((one) => one.algorithm === "aes-128-gcm"), "push payloads are among them").toBe(true);
  // The half of the server and the reported message are what it seals.
  judge(look, { may: ["SHARE", "REPORTED"], planted: [/an ordinary chat message/, /HALF .* of plant/] });
});
test("the reports, opened: only the one that was sent in", () => {
  const look = new Look();
  const { reports } = JSON.parse(readFileSync(at("unsealed.json"), "utf8")) as { reports: { column: string; text: string | null }[] };
  for (const { column, text } of reports) look.at(column, Buffer.from(text ?? ""));
  if (PROVE) look.at("planted", Buffer.from(marks().find((one) => one.kind === "PLANT")!.mark));
  judge(look, { may: ["REPORTED"], planted: [] });
  if (!PROVE) expect([...look.finds.keys()]).toHaveLength(marks().filter((one) => one.kind === "REPORTED").length);
});
test("the files of the server", () => {
  const look = new Look();
  look.folder(at("storage"));
  judge(look, { planted: [/a file of the server/] });
});
test("push: what was sent, sealed and before", () => {
  const look = new Look();
  const files = look.folder(at("push"));
  expect(files.length).toBeGreaterThan(5);
  const payloads = readLines<{ algorithm: string; text: string }>("server-sealed.jsonl").filter((one) => one.algorithm === "aes-128-gcm").map((one) => Buffer.from(one.text, "base64"));
  for (const payload of payloads) look.at("a payload", payload);
  console.log("   kinds of payloads:", [...new Set(payloads.map((one) => one.toString().replace(/zq\w{22}/g, "…").replace(/[0-9a-f-]{36}|\d+/g, "#").slice(0, 160)))].slice(0, 12));
  judge(look, { planted: [/a name/] });
});
test("emails", async () => {
  const look = new Look();
  const subjects = new Set<string>();
  for (const path of look.folder(at("mail"))) {
    const mail = await simpleParser(readFileSync(path));
    subjects.add(mail.subject ?? "");
    look.at(`mail "${mail.subject}"`, Buffer.from([mail.subject, mail.html, mail.text].join("\n")));
  }
  console.log("   subjects:", [...subjects]);
  judge(look, { planted: [/an email/] });
});
test("a backup of the workspace, made by the product", () => {
  const look = new Look();
  const files = look.folder(at("backup"));
  expect(files.some((one) => one.endsWith(".sql")) && files.some((one) => one.endsWith(".tar.gz"))).toBe(true);
  judge(look, { planted: [/a name/, /tenant, UTF-16/] });
});
test("the wire: everything asked and answered", () => {
  const [rest, reports, shares] = [new Look(), new Look(), new Look()];
  for (const { n, side, method, url, headers, text } of wire) {
    let look = rest;
    if (REPORTS.test(url)) look = reports;
    else if (side === "ANSWER" && SHARES.test(url)) look = shares;
    const where = `${side.toLowerCase()} ${n} ${method} ${url.replace(/\d{2,}|[0-9a-f-]{36}/g, "#")}`;
    look.at(where, Buffer.concat([Buffer.from(`${url}\n${JSON.stringify(headers)}\n`), text]));
    look.twice(where, text.toString("latin1"));
  }
  judge(reports, { may: ["REPORTED", "SEED"], planted: [] });
  expect([...reports.finds.keys()].some((id) => all.kinds.get(id) === "REPORTED"), "the reported one is on the wire").toBe(true);
  judge(shares, { may: ["SHARE"], planted: [] });
  judge(rest, { planted: [/a name/, /an ordinary chat message/, /HALF .* of plant/] });
});
test("what the browsers asked for, everywhere, and what the pages wrote to the console", () => {
  const look = new Look();
  const hosts = new Set<string>();
  for (const { seat, url, body } of readLines<{ seat: string; url: string; body: string | null }>("asked.jsonl")) {
    if (!/^(data|blob):/.test(url)) hosts.add(new URL(url).hostname);
    // The report, and what was planted at the very end, stand here as well.
    if (REPORTS.test(new URL(url).pathname)) continue;
    look.at(`${seat} asked for ${url.slice(0, 80)}`, Buffer.concat([Buffer.from(`${url}\n`), Buffer.from(body ?? "", "base64")]));
  }
  look.file(at("console.jsonl"));
  if (!PROVE) expect([...hosts]).toEqual(["localhost"]);
  judge(look, { planted: [/history/] });
});
test("no connection of the server left this computer", () => {
  const planted = marks().find((one) => one.id.includes("printed by the server"))!.mark;
  const hosts = [...new Set(readLines<{ host: string }>("connections.jsonl").map((one) => one.host))];
  console.log("   tried, and stopped:", hosts.map((one) => one.replace(planted, "(planted)")));
  expect(hosts).toContain(`${planted}.invalid`);
  // Of the product itself: only the look for a newer version, which knows nothing of any chat.
  expect(hosts.filter((one) => PROVE || one !== `${planted}.invalid`).filter((one) => one !== "api.github.com")).toEqual([]);
});

/* ---------- The browsers' own files ---------- */

const STAGES = [["closed", "after closing"], ["signed-out", "after signing out"]] as const;
/** In a browser's files: `.sqlite` or not, a database says what it is. */
function browserFiles(folder: string, look: Look) {
  for (const path of look.folder(folder)) {
    const head = Buffer.alloc(16);
    const file = openSync(path, "r");
    readSync(file, head, 0, 16, 0);
    closeSync(file);
    if (head.toString("latin1", 0, 15) !== "SQLite format 3") continue;
    // Opened as a copy, with what was not yet written into it.
    const temporary = at("sqlite-copy");
    rmSync(temporary, { recursive: true, force: true });
    mkdirSync(temporary);
    for (const more of ["", "-wal"]) if (existsSync(path + more)) copyFileSync(path + more, join(temporary, `x${more}`));
    try {
      for (const cell of sqliteCells(join(temporary, "x"))) look.at(`${relative(at("files"), path).replaceAll("\\", "/")}, a cell`, cell, { inside: false });
    } catch (error) {
      console.log(`   not readable: ${path}: ${String(error)}`);
    }
  }
}
const folders = (browser: string, stage: string) => (existsSync(at("files")) ? readdirSync(at("files")) : []).filter((one) => one.endsWith(`.${browser}.${stage}`));
for (const browser of TURNS) {
  for (const [stage, name] of STAGES) {
    test(`the files of ${browser}, ${name}`, () => {
      const look = new Look();
      const mine = folders(browser, PROVE ? "planted" : stage);
      expect(mine.length).toBeGreaterThan(0);
      for (const one of mine) browserFiles(at("files", one), look);
      judge(look, { may: ["HALF"], planted: [] });
    });
  }
  test(`${browser}: what was put there on purpose is found, store by store @always`, () => {
    const look = new Look();
    for (const one of folders(browser, "planted")) browserFiles(at("files", one), look);
    const stores = marks().filter((one) => one.id.startsWith("plant: ") && one.id.includes(`, ${browser}, `));
    expect(stores.length).toBeGreaterThan(0);
    const missing = stores.filter((one) => !look.finds.has(one.id)).map((one) => one.id.split(", ").slice(2).join(", "));
    console.log(`   ${browser}: found ${stores.length - missing.length} of ${stores.length}; not found: ${[...new Set(missing)].join(" | ") || "none"}`);
    for (const [id, places] of look.finds) if (id.startsWith("plant: ") || id.endsWith("plant")) console.log(`     ${id.replace("plant: ", "")}: ${[...places][0]}`);
    for (const store of ["history", "localStorage", "IndexedDB, text", "IndexedDB, bytes", "Cache Storage"]) expect(missing).not.toContain(store);
  });
}
test("Ben's browser, closed and still signed in", () => {
  const look = new Look();
  const mine = readdirSync(at("files")).filter((one) => one.endsWith(PROVE ? ".planted" : ".left-signed-in"));
  expect(mine.length).toBeGreaterThan(0);
  for (const one of mine) browserFiles(at("files", one), look);
  judge(look, { may: ["HALF"], planted: [] });
});

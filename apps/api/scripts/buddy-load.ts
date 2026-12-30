/**
 * Load test of Buddy Chat, against servers that run on a workspace filled by buddy-load-seed.ts (never a real one: it refuses any other).
 * How to run it and what the numbers mean: docs/DEPLOYMENT.md, "Testing Buddy Chat under load".
 *
 *   npx tsx scripts/buddy-load.ts --urls http://localhost:4000 --rate 50 --seconds 60 --pages 10
 *
 * Every person holds a live connection and behaves as the web app does (apps/web/src/lib/buddy/engine.ts). Who has a chat open asks after
 * an event what changed in it, and who read it when the group is small. A window that is looked at also marks it as read, catches up at
 * most every 3 seconds, and then reads its chat again. Lost connections are opened again after the same waits, and a message without an
 * answer is sent again with the same id. So for the reconnect test just restart the server while this runs.
 *
 *   --people 500     connected                       --holding 0.5   share of them who have a chat open, in front or behind
 *                                                    --looking 0.3   share of them who look at it
 *   --rate 50        messages a second               --opens 5       chats opened a second
 *   --searches 0     searches a second               --pages 0       other pages a second (tickets, timesheets, projects, notices)
 *   --outsiders 2    forbidden requests a second     --one-address   everybody comes from one IP, as behind an office router
 *   --settle 5       seconds between connecting and measuring        --json      one line of numbers at the end
 */
/* eslint-disable sonarjs/pseudo-random -- it only chooses who does what in a test */
import { randomUUID } from "node:crypto";
import http from "node:http";
import { setTimeout as wait } from "node:timers/promises";
import { BUDDY_LIMITS, type BuddyCatchUp, type BuddyLiveEvent, type BuddyMessagesPage, type BuddyMessageAnswer } from "@timesheet/shared";
import { prisma } from "../src/config/prisma.js";
import { signAccessToken } from "../src/utils/security.js";
import { hasArg, inLoadWorkspace, LOAD_EMAIL, loadWord, numberArg, textArg } from "./lib/buddy-load-world.js";

const URLS = textArg("urls", "http://localhost:4000").split(",").map((url) => new URL(url));
const [PEOPLE, HOLDING, LOOKING, RATE, SECONDS, OPENS, SEARCHES, PAGES, OUTSIDERS, SETTLE] = [numberArg("people", 500), numberArg("holding", 0.5), numberArg("looking", 0.3), numberArg("rate", 50), numberArg("seconds", 60), numberArg("opens", 5), numberArg("searches", 0), numberArg("pages", 0), numberArg("outsiders", 2), numberArg("settle", 5)];
const ONE_ADDRESS = hasArg("one-address");
const SYNC_GAP_MS = 3_000;
const OTHER_PAGES = ["/api/tickets?projectId=:project", "/api/tickets/metrics?projectId=:project", "/api/timesheets", "/api/projects", "/api/notifications"];

const pick = <T>(from: readonly T[]): T => from[Math.floor(Math.random() * from.length)];

interface Chat {
  id: number;
  members: Set<string>;
  /** How much was written in it before: that much is written in it now, compared with the others. */
  weight: number;
}
interface Person {
  id: string;
  token: string;
  address: string;
  url: URL;
  chats: Chat[];
  project: string;
  holding: boolean;
  looking: boolean;
  /** The chat this window holds, and what of it has arrived. */
  held: { chat: Chat; changeSeq: number; got: Map<number, number>; pulling: boolean; again: boolean; read: number };
  line: http.IncomingMessage | null;
  syncedAt: number;
  syncing: boolean;
  /** Messages told of by an event since the last connection. */
  told: Set<string>;
}

/* ---------- Numbers ---------- */

const times: Record<string, number[]> = {};
const note = (what: string, ms: number) => {
  times[what] ??= [];
  times[what].push(ms);
};
const counts: Record<string, number> = {};
const count = (what: string) => (counts[what] = (counts[what] ?? 0) + 1);
const at = (sorted: number[], share: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0);
function summary(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return { n: sorted.length, median: at(sorted, 0.5), p95: at(sorted, 0.95), p99: at(sorted, 0.99), most: Math.round(sorted.at(-1) ?? 0) };
}

/* ---------- Requests ---------- */

const agents = new Map(URLS.map((url) => [url, new http.Agent({ keepAlive: true, maxSockets: 1_000 })]));
interface Answer {
  status: number;
  body: unknown;
  ms: number;
}
const headersOf = (who: Person) => ({ authorization: `Bearer ${who.token}`, "x-forwarded-for": who.address });

function ask(who: Person, method: string, path: string, body?: object): Promise<Answer> {
  const begun = performance.now();
  const data = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const call = http.request(new URL(path, who.url), { method, agent: agents.get(who.url), timeout: 30_000, headers: { ...headersOf(who), ...(data ? { "content-type": "application/json", "content-length": Buffer.byteLength(data) } : {}) } }, (res) => {
      const parts: Buffer[] = [];
      res.on("data", (part: Buffer) => parts.push(part));
      res.on("error", reject);
      res.on("end", () => {
        const text = Buffer.concat(parts).toString("utf8");
        const json = String(res.headers["content-type"]).includes("json") && text !== "";
        resolve({ status: res.statusCode ?? 0, body: json ? JSON.parse(text) : text, ms: performance.now() - begun });
      });
    });
    call.on("timeout", () => call.destroy(new Error("timeout")));
    call.on("error", reject);
    call.end(data);
  });
}
/** Measures it. null: refused or failed, which is counted. */
async function measured<T>(what: string, who: Person, method: string, path: string, body?: object): Promise<T | null> {
  try {
    const answer = await ask(who, method, path, body);
    if (answer.status < 300) {
      note(what, answer.ms);
      return answer.body as T;
    }
    count(`${what} ${answer.status}`);
  } catch {
    count(`${what} without an answer`);
  }
  return null;
}

/* ---------- What a window does ---------- */

const sentAt = new Map<string, number>();
const keyOf = (chatId: number, seq: number) => `${chatId}:${seq}`;
/** Events that came before the sender had the number of the message. */
const early = new Map<string, number[]>();
let measuring = false;

/** New texts are on the screen. */
function gotTexts(who: Person, list: readonly { seq: number }[], changeSeq: number): void {
  const now = performance.now();
  const { held } = who;
  for (const { seq } of list) {
    if (held.got.has(seq)) continue;
    held.got.set(seq, now);
    const from = sentAt.get(keyOf(held.chat.id, seq));
    if (from !== undefined && measuring) note("text on the screen", now - from);
  }
  held.changeSeq = Math.max(held.changeSeq, changeSeq);
}

async function pull(who: Person): Promise<void> {
  const { held } = who;
  if (held.pulling) {
    held.again = true;
    return;
  }
  held.pulling = true;
  do {
    held.again = false;
    const page = await measured<BuddyMessagesPage & { more: boolean }>("changes", who, "GET", `/api/buddy/chats/${held.chat.id}/changes?after=${held.changeSeq}`);
    if (page) gotTexts(who, page.messages, page.changeSeq);
    if (page?.more) held.again = true;
  } while (held.again);
  held.pulling = false;
  const newest = Math.max(0, ...held.got.keys());
  if (!who.looking || newest <= held.read) return;
  held.read = newest;
  await measured("mark as read", who, "PUT", `/api/buddy/chats/${held.chat.id}/read`, { seq: newest });
}

const lookAgain = (who: Person) => measured("read the open chat again", who, "GET", `/api/buddy/chats/${who.held.chat.id}`);

async function sync(who: Person): Promise<void> {
  who.syncedAt = Date.now();
  const { held } = who;
  const answer = await measured<BuddyCatchUp>("catch up", who, "POST", "/api/buddy/catch-up", { chats: who.holding ? [{ chatId: held.chat.id, changeSeq: held.changeSeq }] : [] });
  const chat = answer?.chats[0];
  if (chat) gotTexts(who, chat.messages, chat.changeSeq);
  if (chat?.more) await pull(who);
  if (answer && who.looking) void lookAgain(who);
}
function syncSoon(who: Person): void {
  if (who.syncing || !who.looking) return;
  who.syncing = true;
  void wait(Math.max(300, SYNC_GAP_MS - (Date.now() - who.syncedAt))).then(() => {
    who.syncing = false;
    return sync(who);
  });
}

function heard(who: Person, event: BuddyLiveEvent): void {
  const now = performance.now();
  if (!("chatId" in event)) return;
  if (!who.chats.some((c) => c.id === event.chatId)) count("LEAK: told of a chat they are not in");
  if (event.kind === "message") {
    const key = keyOf(event.chatId, event.seq);
    if (who.told.has(key)) count("told twice");
    who.told.add(key);
    const from = sentAt.get(key);
    if (from === undefined) early.set(key, [...(early.get(key) ?? []), now]);
    else if (measuring) note("message reaches others", now - from);
  }
  if (who.holding && event.chatId === who.held.chat.id) {
    if (event.kind === "message" || event.kind === "change") void pull(who);
    if (event.kind === "read") void lookAgain(who);
    if (event.kind === "receipt" && who.held.chat.members.size <= BUDDY_LIMITS.smallGroupPeople) void measured("who has read it", who, "GET", `/api/buddy/chats/${event.chatId}/reads`);
  }
  if (event.kind !== "receipt") syncSoon(who);
}

/** The people of the direct chats in the list: a window shows whether they are online. */
const colleaguesShown = (who: Person) => who.chats.filter((c) => c.members.size === 2).flatMap((c) => [...c.members]).filter((id) => id !== who.id).slice(0, 30);

/** Opens the live connection. When it ends, says why. */
function connect(who: Person, again: boolean, ready: () => void): Promise<"SERVER" | "LOST"> {
  return new Promise((resolve) => {
    let reason: "SERVER" | "LOST" = "LOST";
    const end = () => {
      who.line = null;
      resolve(reason);
    };
    const begun = performance.now();
    http.get(new URL(`/api/buddy/stream${again ? "?again=1" : ""}`, who.url), { agent: false, headers: headersOf(who) }, (res) => {
      if (res.statusCode !== 200) {
        count(`connect ${res.statusCode}`);
        res.resume();
        return end();
      }
      who.line = res;
      who.told.clear();
      let text = "";
      res.setEncoding("utf8");
      res.on("error", () => undefined);
      res.on("close", end);
      res.on("data", (part: string) => {
        text += part;
        for (let to = text.indexOf("\n\n"); to >= 0; to = text.indexOf("\n\n")) {
          const block = text.slice(0, to);
          text = text.slice(to + 2);
          if (!block.startsWith("data: ")) continue;
          const event = JSON.parse(block.slice(6)) as BuddyLiveEvent;
          if (event.kind === "bye") {
            count(`goodbye ${event.reason}`);
            reason = event.reason === "SERVER" ? "SERVER" : "LOST";
            res.destroy();
          } else if (event.kind === "ready") {
            note("connect", performance.now() - begun);
            ready();
            if (who.looking) void ask(who, "POST", "/api/buddy/stream/view", { streamId: event.streamId, chatIds: [who.held.chat.id], userIds: colleaguesShown(who) }).catch(() => undefined);
          } else heard(who, event);
        }
      });
    }).on("error", end);
  });
}

/** The waits of the web app (apps/web/src/lib/buddy/stream.ts). */
const BACKOFF = [1_000, 2_000, 5_000, 10_000, 30_000];
let running = true;
const lost: number[] = [];
const back: number[] = [];
const secondsFrom = (begun: readonly number[], end: number): number => Math.round((end - Math.min(...begun)) / 100) / 10;
async function stayConnected(who: Person, first: () => void): Promise<void> {
  let [fails, again] = [0, false];
  while (running) {
    const reason = await connect(who, again, () => {
      fails = 0;
      // Everybody asks for what they missed: also those who are not looking, so that nothing can be lost unseen.
      void sync(who).then(() => (again ? back.push(performance.now()) : first()));
    });
    if (!running) return;
    lost.push(performance.now());
    again = true;
    await wait(reason === "SERVER" ? 2_000 + Math.random() * 6_000 : BACKOFF[Math.min(fails, BACKOFF.length - 1)] * (1 + Math.random() / 2));
    fails += 1;
  }
}

/* ---------- What people do ---------- */

/** Every message somebody pressed "send" for. */
const pressed = new Map<string, number>();
async function send(who: Person, chat: Chat): Promise<void> {
  const clientId = randomUUID();
  const begun = performance.now();
  pressed.set(clientId, chat.id);
  for (let turn = 0; turn < 60; turn += 1) {
    const answer = await ask(who, "POST", `/api/buddy/chats/${chat.id}/messages`, { clientId, html: `<p>Load ${loadText()}</p>` }).catch(() => null);
    if (answer && answer.status < 300) {
      const { seq } = (answer.body as BuddyMessageAnswer).message;
      const key = keyOf(chat.id, seq);
      if (turn === 0) {
        sentAt.set(key, begun);
        if (measuring) {
          note("send", answer.ms);
          for (const arrived of early.get(key) ?? []) note("message reaches others", arrived - begun);
        }
      } else count("sent again after no answer");
      early.delete(key);
      return;
    }
    if (answer && answer.status < 500) {
      count(`send ${answer.status}`);
      // The web app waits as long as the server says; here it is given up.
      pressed.delete(clientId);
      return;
    }
    count(answer ? `send ${answer.status}` : "send without an answer");
    await wait(1_000 + Math.random() * 1_000);
  }
}
const loadText = () => Array.from({ length: 3 + Math.floor(Math.random() * 15) }, () => Math.random().toString(36).slice(2, 8)).join(" ");

/** Does something so many times a second, whether the earlier ones are answered or not. */
async function repeat(perSecond: number, until: () => boolean, act: () => Promise<unknown>): Promise<void> {
  if (perSecond === 0) return;
  const open = new Set<Promise<unknown>>();
  const begun = performance.now();
  let done = 0;
  while (until()) {
    done += 1;
    const work = act().finally(() => open.delete(work));
    open.add(work);
    await wait(Math.max(0, begun + (done * 1_000) / perSecond - performance.now()));
  }
  await Promise.all(open);
}

function weighted(chats: readonly Chat[]): Chat {
  let left = Math.random() * chats.reduce((sum, c) => sum + c.weight, 0);
  return chats.find((c) => (left -= c.weight) < 0) ?? chats[0];
}

/** What somebody who is not in a chat tries. Anything but a refusal is counted as a leak. */
async function outsider(who: Person, all: readonly Chat[], words: readonly string[]): Promise<void> {
  const chat = pick(all);
  if (chat.members.has(who.id)) return;
  const path = `/api/buddy/chats/${chat.id}`;
  const tries: [string, string, object?][] = [["GET", path], ["GET", `${path}/messages`], ["GET", `${path}/changes?after=0`], ["GET", `${path}/members`], ["GET", `${path}/messages/1/thread`], ["POST", `${path}/messages`, { clientId: randomUUID(), html: "<p>x</p>" }], ["PUT", `${path}/read`, { seq: 1 }], ["POST", "/api/buddy/search", { text: pick(words), chatId: chat.id }], ["POST", "/api/buddy/stream/typing", { chatId: chat.id }]];
  const [method, url, body] = pick(tries);
  const answer = await ask(who, method, url, body).catch(() => null);
  if (answer) count(answer.status === 404 || answer.status === 429 ? "outsider refused" : `LEAK: outsider got ${answer.status} for ${method} ${url.replaceAll(/\d+/g, "n")}`);
}

/* ---------- The run ---------- */

/** Measured over several requests, or between two people. */
const NOT_REQUESTS = new Set(["open a chat", "text on the screen", "message reaches others", "connect"]);

async function readPeople(orgId: string): Promise<{ people: Person[]; chats: Chat[] }> {
  const users = await prisma.user.findMany({ where: { email: { endsWith: LOAD_EMAIL } }, orderBy: { id: "asc" }, take: PEOPLE, select: { id: true, projectAssignments: { select: { projectId: true } } } });
  if (users.length < PEOPLE) throw new Error(`Only ${users.length} people here. Run buddy-load-seed.ts first.`);
  const here = new Set(users.map((u) => u.id));
  const chats = new Map<number, Chat>();
  for (const { chatId, userId, chat } of await prisma.buddyChatMember.findMany({ where: { leftAt: null }, select: { chatId: true, userId: true, chat: { select: { lastSeq: true } } } })) {
    const known = chats.get(chatId) ?? { id: chatId, members: new Set<string>(), weight: chat.lastSeq };
    chats.set(chatId, known);
    if (here.has(userId)) known.members.add(userId);
  }
  const all = [...chats.values()].filter((c) => c.members.size > 0);
  const people = users.map((user, i): Person => {
    const own = all.filter((c) => c.members.has(user.id));
    return {
      id: user.id,
      token: signAccessToken(user.id, user.id, orgId),
      // eslint-disable-next-line sonarjs/no-hardcoded-ip -- made-up private addresses the load test reports as its callers
      address: ONE_ADDRESS ? "10.1.0.1" : `10.1.${Math.floor(i / 250)}.${(i % 250) + 1}`,
      url: URLS[i % URLS.length],
      chats: own,
      project: user.projectAssignments[0]?.projectId ?? "",
      holding: i % 100 < HOLDING * 100,
      looking: i % 100 < Math.min(LOOKING, HOLDING) * 100,
      held: { chat: weighted(own), changeSeq: 0, got: new Map(), pulling: false, again: false, read: 0 },
      line: null,
      syncedAt: 0,
      syncing: false,
      told: new Set()
    };
  });
  return { people, chats: all };
}

/** Every message is stored once, and everybody who has a chat open has every new one of it, once. */
async function verify(people: readonly Person[], before: ReadonlyMap<number, number>): Promise<Record<string, number>> {
  const ids = [...pressed.keys()];
  const stored = new Map<string, number>();
  for (let from = 0; from < ids.length; from += 1_000) for (const row of await prisma.buddyMessage.findMany({ where: { clientId: { in: ids.slice(from, from + 1_000) } }, select: { clientId: true } })) stored.set(row.clientId, (stored.get(row.clientId) ?? 0) + 1);
  const now = new Map((await prisma.buddyChat.findMany({ select: { id: true, lastSeq: true } })).map((c) => [c.id, c.lastSeq]));
  let [expected, missing] = [0, 0];
  for (const { held } of people.filter((who) => who.holding)) {
    for (let seq = before.get(held.chat.id)! + 1; seq <= now.get(held.chat.id)!; seq += 1) {
      expected += 1;
      if (!held.got.has(seq)) missing += 1;
    }
  }
  return { pressed: ids.length, lost: ids.filter((id) => !stored.has(id)).length, doubled: ids.filter((id) => (stored.get(id) ?? 0) > 1).length, "texts expected on screens": expected, "texts missing on screens": missing };
}

async function main(orgId: string): Promise<void> {
  const { people, chats } = await readPeople(orgId);
  const before = new Map((await prisma.buddyChat.findMany({ select: { id: true, lastSeq: true, lastChangeSeq: true } })).map((c) => [c.id, c]));
  for (const { held } of people) held.changeSeq = before.get(held.chat.id)!.lastChangeSeq;
  // Words that are in the messages: the seed makes them the same way every time.
  const words = Array.from({ length: 1_500 }, (_, n) => loadWord(n));

  const connecting = performance.now();
  // Without messages there is nothing to be connected for: that run is the comparison for the other pages.
  const connected = RATE === 0 ? [] : people.map((who) => new Promise<void>((first) => void wait(Math.random() * 5_000).then(() => stayConnected(who, first))));
  const tooLong = wait(120_000, "late" as const, { ref: false });
  if ((await Promise.race([Promise.all(connected), tooLong])) === "late") {
    console.error(`Not everybody could connect within 2 minutes: ${JSON.stringify(counts)}`);
    process.exit(1);
  }
  if (connected.length > 0) console.log(`${connected.length} people connected and caught up after ${Math.round((performance.now() - connecting) / 1_000)} s.`);
  const average = chats.reduce((sum, c) => sum + c.weight * (c.members.size - 1), 0) / chats.reduce((sum, c) => sum + c.weight, 0);
  console.log(`A message has ${Math.round(average)} other people in its chat on average.`);
  let going = true;
  const all = [
    repeat(RATE, () => going, () => {
      // Mostly somebody writes who is looking at the chat.
      const chat = weighted(chats);
      const members = people.filter((who) => chat.members.has(who.id));
      const there = members.filter((who) => who.looking && who.held.chat === chat);
      return send(pick(there.length > 0 && Math.random() < 0.8 ? there : members), chat);
    }),
    repeat(RATE === 0 ? 0 : OPENS, () => going, () => {
      const who = pick(people);
      const path = `/api/buddy/chats/${weighted(who.chats).id}`;
      const begun = performance.now();
      return Promise.all([measured("(one chat)", who, "GET", path), measured("(its messages)", who, "GET", `${path}/messages`)]).then((both) => both.every(Boolean) && measuring && note("open a chat", performance.now() - begun));
    }),
    repeat(SEARCHES, () => going, () => measured("search", pick(people), "POST", "/api/buddy/search", { text: Math.random() < 0.5 ? pick(words) : `${pick(words)} ${pick(words.slice(0, 60))}` })),
    repeat(PAGES, () => going, () => {
      const who = pick(people);
      const path = pick(OTHER_PAGES);
      return measured("other pages", who, "GET", path.replace(":project", who.project)).then(() => undefined);
    }),
    repeat(RATE === 0 ? 0 : OUTSIDERS, () => going, () => outsider(pick(people), chats, words))
  ];
  await wait(SETTLE * 1_000);
  for (const list of Object.values(times)) list.length = 0;
  measuring = true;
  const lag = watchOwnDelay();
  await wait(SECONDS * 1_000);
  const answered = Object.entries(times).reduce((sum, [what, list]) => sum + (NOT_REQUESTS.has(what) ? 0 : list.length), 0);
  going = false;
  await Promise.all(all);
  // What is still on its way.
  await wait(4_000);
  measuring = false;
  if (lost.length > 0) for (const until = Date.now() + 90_000; back.length < lost.length && Date.now() < until; ) await wait(200);
  await Promise.all(connected.length > 0 ? people.map((who) => sync(who)) : []);
  const numbers = { "requests answered a second": Math.round(answered / SECONDS), times: Object.fromEntries(Object.entries(times).filter(([, list]) => list.length > 0).map(([what, list]) => [what, summary(list)])), counts, check: connected.length > 0 ? await verify(people, new Map([...before].map(([id, c]) => [id, c.lastSeq]))) : {}, ...(lost.length > 0 ? { reconnect: { lost: lost.length, back: back.length, "first back after s": secondsFrom(lost, Math.min(...back)), "last back after s": secondsFrom(lost, Math.max(...back)) } } : {}), "own delay of this script ms": lag() };
  running = false;
  for (const who of people) who.line?.destroy();
  if (hasArg("json")) return console.log(JSON.stringify(numbers));
  console.table(numbers.times);
  console.log(JSON.stringify({ ...numbers, times: undefined }, null, 2));
}

/** When this script itself is too busy, its numbers say nothing about the server. */
function watchOwnDelay(): () => ReturnType<typeof summary> {
  const late: number[] = [];
  let last = performance.now();
  const timer = setInterval(() => {
    late.push(Math.max(0, performance.now() - last - 20));
    last = performance.now();
  }, 20);
  return () => {
    clearInterval(timer);
    return summary(late);
  };
}

await inLoadWorkspace(main);
process.exit();

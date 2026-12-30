/** Real streams over a real connection, through the same compression as app.ts. */
import http from "node:http";
import type { AddressInfo } from "node:net";
import compression from "compression";
import express from "express";
import type { BuddyLiveEvent } from "@timesheet/shared";
import { signAccessToken } from "../../src/utils/security.js";
import { app, ids, ORG, tenant, type Who } from "./buddy-world.js";

const outer = express();
outer.use(compression(), app);
export const server = http.createServer(outer);
export const listen = () => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface TestStream {
  status: number;
  headers: http.IncomingHttpHeaders;
  /** Of a refusal. */
  body: string;
  /** Everything after `ready`, as "kind chat seq" with names instead of ids. */
  got: () => string[];
  events: BuddyLiveEvent[];
  raw: () => string;
  ended: () => boolean;
  /** Waits until this was told, or fails. */
  until: (line: string, ms?: number) => Promise<void>;
  end: (ms?: number) => Promise<void>;
  close: () => void;
  readyId: () => string;
}
const nameOf = (id: string) => Object.entries(ids).find(([, value]) => value === id)?.[0] ?? id;
function line(event: BuddyLiveEvent): string {
  if (event.kind === "online") return ["online", ...event.userIds.map(nameOf).sort()].join(" ");
  if (event.kind === "typing") return `typing ${event.chatId} ${nameOf(event.userId)}`;
  return Object.values(event).join(" ");
}
const opened = new Set<TestStream>();
export const closeAll = () => opened.forEach((s) => s.close());

export const tokenOf = (who: Who, sessionId?: string, org = ORG) => signAccessToken(ids[who], sessionId as string, org);
export async function session(who: Who): Promise<string> {
  const row = await tenant.session.create({ data: { userId: ids[who], refreshHash: `x-${Math.random()}`, expiresAt: new Date(Date.now() + 3_600_000) }, select: { id: true } });
  return row.id;
}

export async function openStream(who: Who, { token = tokenOf(who), query = "", header = true }: { token?: string; query?: string; header?: boolean } = {}): Promise<TestStream> {
  const { port } = server.address() as AddressInfo;
  let text = "";
  let over = false;
  const events: BuddyLiveEvent[] = [];
  const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
    http.get({ port, host: "127.0.0.1", path: `/api/buddy/stream${query}`, agent: false, headers: { "Accept-Encoding": "gzip", ...(header ? { Authorization: `Bearer ${token}` } : {}) } }, resolve).on("error", reject);
  });
  let used = 0;
  res.setEncoding("utf8");
  res.on("data", (part: string) => {
    text += part;
    for (let end = text.indexOf("\n\n", used); end >= 0; end = text.indexOf("\n\n", used)) {
      const block = text.slice(used, end);
      used = end + 2;
      if (block.startsWith("data: ")) events.push(JSON.parse(block.slice(6)) as BuddyLiveEvent);
    }
  });
  res.on("close", () => (over = true));
  res.on("error", () => (over = true));
  const poll = async (done: () => boolean, ms: number, what: () => string) => {
    for (const limit = Date.now() + ms; !done(); ) {
      if (Date.now() > limit) throw new Error(what());
      await wait(10);
    }
  };
  const got = () => events.filter((e) => e.kind !== "ready").map(line);
  const stream: TestStream = {
    status: res.statusCode ?? 0,
    headers: res.headers,
    body: "",
    got,
    events,
    raw: () => text,
    ended: () => over,
    until: (wanted, ms = 3_000) => poll(() => got().includes(wanted), ms, () => `"${wanted}" was not told. Got: ${JSON.stringify(got())}`),
    end: (ms = 3_000) => poll(() => over, ms, () => `still open. Got: ${JSON.stringify(got())}`),
    close: () => {
      opened.delete(stream);
      res.destroy();
    },
    readyId: () => (events[0] as { streamId: string }).streamId
  };
  if (stream.status === 200) {
    opened.add(stream);
    await poll(() => events.length > 0, 3_000, () => "no ready");
  } else {
    await stream.end();
    stream.body = text;
  }
  return stream;
}
/** Long enough for two turns of the once-a-second read. */
export const settle = () => wait(2_300);
export { wait };

/**
 * Sends pushes, on the server that wrote the notification or the message, right after it was written.
 *
 * IN THIS SERVER'S MEMORY, on purpose. The bell, the inbox and the chat list hold everything, a push only says "look": one lost in a restart is
 * worth less than a table that keeps who was told what and when. And as exactly one server wrote the row, no other one sends it as well.
 *
 * TWO STEPS. First, for one piece of news: which devices could it be for? Then each of these devices is a piece of work of its own, in the line of its push service
 * (lanes.ts), and only when its turn comes is it decided whether this person is told, and in which words (`decide`).
 *
 * TRIED TWICE at most, and the second time everything is decided anew: whatever the person read, muted, left, blocked, switched off or hid in between
 * counts. Two pushes for the same thing have the same tag and topic, so the second takes the place of the first and nobody sees both.
 */
import type { NotificationCategory } from "../notify.service.js";
import type { PushArea, PushChoices } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { appName } from "../app-name.js";
import { loadRequestUser } from "../principal.service.js";
import { buddyReader } from "../buddy/gate.js";
import { isAtWork } from "../buddy/notices/hours.js";
import { whomItConcerns, messageKey } from "../buddy/notices/mentions.js";
import { getNotice } from "../buddy/notices/notice.js";
import { privateNewsFrom } from "../buddy/private/notice.js";
import type { PushChannel, PushOutcome } from "./channel.js";
import { newsOfRequest } from "./approve.js";
import { openAddress } from "./devices.js";
import type { PushNews, PushRequest } from "./hook.js";
import { pushKeys } from "./keys.js";
import { Lane } from "./lanes.js";
import { pushChoicesOf, pushIsOn } from "./settings.js";
import { webChannel } from "./web-channel.js";
import { devicesNow, type PushDeviceRow } from "./who.js";
import { AREA_OF, chatWords, EVEN_OUTSIDE_HOURS, newMessageWords, noticeWords, payloadOf, topicOf, trialWords, type PushWords } from "./words.js";

const CHANNELS: Record<string, PushChannel> = { WEB: webChannel };

/** Whoever has the chat open reads the message within this time, and is not told. */
let lookFirstMs = 4_000;
/** How long a service that does not answer is left alone. */
let restMs = 30_000;
/** For tests. */
export function lookFirst(ms: number): void {
  lookFirstMs = ms;
}
export function restFor(ms: number): void {
  restMs = ms;
}
const TTL = { message: 4 * 3600, notice: 24 * 3600 } as const;
/** One that waited longer is not news. For a message getNotice says so itself. */
const MOST_AGE_MS = 60 * 60_000;

/* ---------- The lines ---------- */

/** First step: a few questions to the database for each piece of news. */
const NEWS = { atOnce: 4, forOne: 3, mostWaiting: 5_000 };
/** For each push service, in devices. */
const SERVICE = { atOnce: 8, forOne: 6, mostWaiting: 10_000 };
const newsLane = new Lane("news", NEWS);
const services = new Map<string, Lane>();
function laneOf(service: string): Lane {
  const lane = services.get(service) ?? new Lane(service, SERVICE, () => restMs);
  services.set(service, lane);
  return lane;
}
const workspace = (): string => requireTenantContext().orgId;

const timers = new Set<NodeJS.Timeout>();
function after(ms: number, work: () => void): void {
  const timer = setTimeout(() => {
    timers.delete(timer);
    work();
  }, ms);
  timer.unref();
  timers.add(timer);
}

/* ---------- One device ---------- */

const FEW_MS = 5 * 60_000;
const MOST_IN_FEW = 20;
const MOST_KNOWN = 5_000;
const lately = new Map<string, number[]>();
/** One device is not made to ring all day, whatever goes wrong elsewhere. */
function mayRing(deviceId: string, now: number): boolean {
  const times = (lately.get(deviceId) ?? []).filter((at) => now - at < FEW_MS);
  if (times.length >= MOST_IN_FEW) return false;
  lately.delete(deviceId);
  lately.set(deviceId, [...times, now]);
  if (lately.size > MOST_KNOWN) lately.delete(lately.keys().next().value!);
  return true;
}

const NOTED_EVERY_MS = 60_000;
async function noteSent(device: PushDeviceRow, now: Date): Promise<void> {
  if (device.failingSince === null && device.lastSentAt !== null && now.getTime() - device.lastSentAt.getTime() < NOTED_EVERY_MS) return;
  await prisma.pushDevice.updateMany({ where: { id: device.id }, data: { lastSentAt: now, failingSince: null, lastFailedAt: null } });
}

async function noteFailure(device: PushDeviceRow, now: Date): Promise<void> {
  await prisma.pushDevice.updateMany({ where: { id: device.id }, data: { failingSince: device.failingSince ?? now, lastFailedAt: now } });
}

/** null: it was sealed with a key this server no longer has, and is deleted. The browser subscribes again when the person switches it on. */
async function reach(device: PushDeviceRow): Promise<{ channel: PushChannel; address: unknown; service: string } | null> {
  const channel = CHANNELS[device.channel];
  if (!channel) return null;
  try {
    const address = openAddress(device.addressEnc);
    return { channel, address, service: channel.serviceOf(address) };
  } catch {
    await prisma.pushDevice.deleteMany({ where: { id: device.id } });
    return null;
  }
}

type Kind = keyof typeof TTL;
/** OFF: the workspace's switch. RESTS: the service did not answer lately. HELD: this device got too many. */
type Sent = PushOutcome | { result: "OFF" | "RESTS" | "HELD" };
/** The only way to a device. So what holds for every push is asked here, whoever sends it. `last`: nobody tries this one again. */
async function send(device: PushDeviceRow, words: PushWords, kind: Kind, last: boolean): Promise<Sent> {
  if (!(await pushIsOn())) return { result: "OFF" };
  const to = await reach(device);
  if (!to) return { result: "GONE" };
  const lane = laneOf(to.service);
  if (lane.rests) return { result: "RESTS" };
  const now = new Date();
  if (!mayRing(device.id, now.getTime())) return { result: "HELD" };
  const outcome = await to.channel.send({ address: to.address, payload: payloadOf(device.id, await appName(), words), topic: topicOf(device.id, words.tag), ttlSeconds: TTL[kind], urgent: kind === "message" });
  lane.heard(!(outcome.result === "LATER" && outcome.down));
  if (outcome.result === "SENT") await noteSent(device, now);
  else if (outcome.result === "GONE") await prisma.pushDevice.deleteMany({ where: { id: device.id } });
  else if (outcome.result === "FAILED" || last) await noteFailure(device, now);
  return outcome;
}

/** The push somebody sends to their own device to see that it works. At once, and once. */
export const sendTrial = async (device: PushDeviceRow): Promise<Sent["result"]> => (await send(device, trialWords(), "message", true)).result;

/* ---------- One push ---------- */

type About = { kind: "notice"; id: string; category: NotificationCategory; area: Exclude<PushArea, "chat">; request?: PushRequest; link?: string } | { kind: "message"; chatId: number; seq: number } | { kind: "private"; senderId: string };
/** Which of the person's choices it falls under. */
const areaOf = (about: About): PushArea => (about.kind === "notice" ? about.area : "chat");
interface Errand {
  about: About;
  userId: string;
  deviceId: string;
  service: string;
  since: number;
  again: boolean;
}

/** Outside their hours nobody is told, unless they want to be. */
const isHeld = async (userId: string, choices: PushChoices, now: Date): Promise<boolean> => choices.outsideHours === "HOLD" && !(await isAtWork(userId, now));

/** Exactly what Buddy Chat itself would show this person as a short notice (buddy/notices/notice.ts): they are in the chat, may read it, have not read it,
 *  and it is neither muted, blocked, deleted nor outside their hours. In Private chat: buddy/private/notice.ts. */
async function chatNews(about: Exclude<About, { kind: "notice" }>, { userId, sessionId }: PushDeviceRow, showNames: boolean): Promise<PushWords | null> {
  try {
    const user = await loadRequestUser(userId);
    if (!user) return null;
    if (about.kind === "private") {
      const sender = await privateNewsFrom({ ...user, sessionId }, about.senderId);
      return sender && newMessageWords(showNames ? sender.name : null);
    }
    const { notice } = await getNotice(await buddyReader(user), about.chatId, about.seq);
    return notice && chatWords(notice, showNames ? notice.sender.name : null);
  } catch {
    // Every refusal means the same here: they can't open it.
    return null;
  }
}

/** Everything that speaks against this push now, asked right before it is sent, each time it is tried. null: nobody is told. */
async function decide({ about, userId, deviceId }: Errand): Promise<{ device: PushDeviceRow; words: PushWords } | null> {
  const now = new Date();
  if (!(await pushIsOn())) return null;
  const [device] = await devicesNow({ deviceId }, now);
  if (!device || device.userId !== userId) return null;
  const choices = (await pushChoicesOf([userId])).get(userId)!;
  if (!choices[areaOf(about)]) return null;
  if ((about.kind !== "notice" || !EVEN_OUTSIDE_HOURS.has(about.category)) && (await isHeld(userId, choices, now))) return null;
  if (about.kind === "notice") {
    if ((await prisma.notification.count({ where: { id: about.id, userId, readAt: { not: null } } })) > 0) return null;
    return { device, words: (about.request && (await newsOfRequest(device, about.request, about.id, now))) ?? noticeWords(about.area, about.id, about) };
  }
  const words = await chatNews(about, device, choices.showNames);
  return words && { device, words };
}

function inLine(errand: Errand): void {
  laneOf(errand.service).add(workspace(), async () => {
    if (Date.now() - errand.since > MOST_AGE_MS) return;
    const push = await decide(errand);
    if (!push) return;
    const outcome = await send(push.device, push.words, errand.about.kind === "notice" ? "notice" : "message", errand.again);
    // It began to rest while this one was decided. It was not tried, so it waits like the others.
    if (outcome.result === "RESTS") inLine(errand);
    else if (outcome.result === "LATER" && !errand.again) after(outcome.afterMs, () => inLine({ ...errand, again: true }));
  });
}

/* ---------- News ---------- */

/** One errand for each device of these people that could want it. */
async function toDevices(about: ReadonlyMap<string, About>): Promise<void> {
  if (about.size === 0 || !(await pushIsOn())) return;
  const devices = await devicesNow({ userIds: [...about.keys()] });
  if (devices.length === 0) return;
  const chosen = await pushChoicesOf([...new Set(devices.map((d) => d.userId))]);
  const since = Date.now();
  for (const device of devices) {
    const what = about.get(device.userId)!;
    // Asked again when its turn comes. Here it only keeps the lines short.
    if (!chosen.get(device.userId)![areaOf(what)]) continue;
    const to = await reach(device);
    if (to) inLine({ about: what, userId: device.userId, deviceId: device.id, service: to.service, since, again: false });
  }
}

async function tellNotices({ category, notices }: Extract<PushNews, { kind: "notices" }>): Promise<void> {
  const area = AREA_OF[category];
  if (area === null || area === "chat") return;
  await toDevices(new Map(notices.map((n) => [n.userId, { kind: "notice", id: n.id, category, area, request: n.request, link: n.link }])));
}

async function tellMessage({ chatId, seq }: Extract<PushNews, { kind: "message" }>): Promise<void> {
  if (!(await pushIsOn())) return;
  const concerned = (await whomItConcerns([{ chatId, seq }])).get(messageKey(chatId, seq));
  if (!concerned) return;
  const members = await prisma.buddyChatMember.findMany({ where: { chatId, leftAt: null, ...(concerned.everybody ? {} : { userId: { in: [...concerned.people] } }) }, select: { userId: true } });
  await toDevices(new Map(members.filter((m) => m.userId !== concerned.senderId).map((m) => [m.userId, { kind: "message", chatId, seq }])));
}

const tellPrivateMessage = ({ userId, senderId }: Extract<PushNews, { kind: "private" }>): Promise<void> => toDevices(new Map([[userId, { kind: "private", senderId }]]));

/** The listener of hook.ts. */
export function sendNews(news: PushNews): void {
  if (!pushKeys()) return;
  if (news.kind === "message") after(lookFirstMs, () => newsLane.add(workspace(), () => tellMessage(news)));
  else if (news.kind === "private") after(lookFirstMs, () => newsLane.add(workspace(), () => tellPrivateMessage(news)));
  else if (AREA_OF[news.category] !== null && news.notices.length > 0) newsLane.add(workspace(), () => tellNotices(news));
}

const lanes = (): Lane[] => [newsLane, ...services.values()];
/** For tests: until nothing is left to do, also what was put off. */
export async function pushLineEmpty(): Promise<void> {
  while (timers.size > 0 || lanes().some((lane) => !lane.empty)) await new Promise((resolve) => setTimeout(resolve, 5));
}
export function forgetPushLine(): void {
  for (const timer of timers) clearTimeout(timer);
  timers.clear();
  for (const lane of lanes()) lane.clear();
  services.clear();
  lately.clear();
}

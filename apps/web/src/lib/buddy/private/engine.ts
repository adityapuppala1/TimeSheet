/**
 * WHAT: opening, setting up, joining and closing Private chat in this tab, and everything the screens may ask for (index.ts hands it on). There is at
 * most one `Session` at a time.
 *
 * THE END COMES AT ONCE. Signing out, another person signing in, another tab taking over, a removed device: `drop` closes the keys and the stores and
 * empties the store of the screens in the same step, before anything is asked or waited for. Whatever still runs finds that it is late (`alive`) and does nothing.
 *
 * ANOTHER PERSON CAN SIGN IN while the server answers. So whose requests, whose stores and whose session it is, is taken before the first wait and used to the end, and after every wait it is
 * asked whether it is still so.
 *
 * WHAT IS DELETED ON THE SERVER'S WORD: everything here, when it says that this very device is not among the person's devices any more. Then it has destroyed its half of the storage key, and
 * what is here can't be opened by anybody. And messages that the workspace removed, or that are older than it keeps them (session.ts).
 */
import { BUDDY_PRIVATE_CODES, BUDDY_PRIVATE_LIMITS, type BuddyPrivateChatView, type BuddyPrivateDeviceInput, type BuddyPrivateEvents, type BuddyPrivatePeople, type BuddyPrivateReported, type BuddyPrivateReportInput, type BuddyPrivateShare, type BuddyPrivateState } from "@timesheet/shared";
import { onSignOut } from "../../sign-out";
import { useAuthStore } from "../../../store/auth";
import { onPrivate } from "../engine";
import { privateRoutes, type PrivateRoutes } from "./api";
import { deviceNumber, securityNumber } from "./number";
import { forgetLibraryStore, Olm, type Contact, type Joining } from "./olm";
import { PrivateProblem } from "./problem";
import { Receiving, type Arrived } from "./receiving";
import { isOff, OTHER_PERSON, PrivateRefusal } from "./refusal";
import { DEVICE_NOTE, type DeviceNote, type KeptMessage, type SawRow } from "./rows";
import { Sending } from "./sending";
import { Session } from "./session";
import { emptyStore, usePrivate, type PrivatePhase, type PrivateStore, type PrivateWhy } from "./store";
import { takeTab, type Tab } from "./tab";
import { showState, showUnread } from "./unread";
import { storeName, Vault } from "./vault";
import { fromBase64 } from "./webcrypto";

interface Open {
  session: Session;
  sending: Sending;
  receiving: Receiving;
}

const set = (change: Partial<PrivateStore>) => usePrivate.setState(change);
const get = usePrivate.getState;

/** Changes with every end, so that whatever was asked for before it is dropped. */
let generation = 0;
const current = () => {
  const mine = generation;
  return () => mine === generation;
};
let now: Open | null = null;
/** Closes what is being opened at this moment, before there is a session: the lock, the keys, the stores. */
let closers: (() => void)[] = [];
let me: string | null = null;
/** The chat on the screen. */
let shown: number | null = null;
let listening: (() => void)[] = [];
const arrivals = new Set<(one: Arrived) => void>();

const quietly = (work: Promise<unknown>) => {
  work.catch(() => undefined);
};
/** What was thrown by work that nobody wants any more. */
class Late extends Error {}

/* ---------- The end ---------- */

/** At once. `phase`: what the screens show then. */
export function drop(phase: PrivatePhase = "CLOSED", more: Partial<PrivateStore> = {}) {
  generation += 1;
  const open = now;
  now = null;
  const closing = closers;
  closers = [];
  for (const close of closing) close();
  open?.session.end();
  open?.sending.end();
  open?.receiving.end();
  showUnread(null);
  usePrivate.setState({ ...emptyStore(), ...more, phase }, true);
}
/** The person is gone from this tab. */
function leave() {
  for (const stop of listening) stop();
  listening = [];
  me = null;
  shown = null;
  drop();
  showState(null);
}
onSignOut(leave);

function listen() {
  if (listening.length) return;
  // The live connection may take a minute to notice that it was cut off. So the inbox is looked at now: `Receiving` keeps the rounds apart.
  const online = () => {
    now?.sending.hurry();
    quietly(changed());
  };
  window.addEventListener("online", online);
  window.addEventListener("focus", readShown);
  listening = [
    onPrivate(() => quietly(changed())),
    useAuthStore.subscribe(({ user }) => {
      if (user?.id !== me) leave();
    }),
    () => {
      window.removeEventListener("online", online);
      window.removeEventListener("focus", readShown);
    }
  ];
}

/* ---------- Opening ---------- */

const routes = (): PrivateRoutes => {
  if (!me) throw new PrivateProblem("CLOSED");
  return privateRoutes(me);
};
const notHere = (): PrivatePhase | null => {
  if (!window.isSecureContext) return "NOT_SECURE";
  return typeof indexedDB === "undefined" || !crypto.subtle || !navigator.locks || typeof WebAssembly === "undefined" ? "NOT_SUPPORTED" : null;
};

/** Begins, or begins again after a fault. While it is open already, nothing happens. */
export function openPrivate(): Promise<void> {
  const { phase } = get();
  if (phase === "OPEN" || phase === "WAITING" || phase === "OPENING") return Promise.resolve();
  return begin(false);
}
/** "Use it here" */
export const useHere = () => begin(true);

async function begin(force: boolean): Promise<void> {
  const user = useAuthStore.getState().user?.id;
  if (!user) return;
  const cant = notHere();
  drop(cant ?? "OPENING");
  if (cant) return;
  me = user;
  listen();
  const alive = current();
  try {
    const state = await askState(alive, user);
    set({ server: state });
    showState(state);
    const here = hereOf(state);
    if (!state.remembered) drop("NOT_REMEMBERED", { server: state });
    else if (!here) await notADevice(alive, state);
    else await openHere(alive, state, here.id, force);
  } catch (error) {
    if (alive()) failed(error);
  }
}
const hereOf = (state: BuddyPrivateState) => state.devices.find((one) => one.id === state.hereId);

async function ask<T>(alive: () => boolean, work: Promise<T>): Promise<T> {
  const answer = await work;
  if (!alive()) throw new Late();
  return answer;
}
/** The same for what the screens wait for: they hear that it was closed. */
async function whileOpen<T>(alive: () => boolean, work: Promise<T>): Promise<T> {
  const answer = await work;
  if (!alive()) throw new PrivateProblem("CLOSED");
  return answer;
}
/** GET /state, which has to be about this person, and about the workspace of what is open. */
async function askState(alive: () => boolean, person: string, workspace?: string): Promise<BuddyPrivateState> {
  const state = await ask(alive, privateRoutes(person).state());
  if (state.me.id !== person || (workspace !== undefined && state.me.workspaceId !== workspace)) throw new PrivateRefusal(OTHER_PERSON);
  return state;
}
const stateOf = (alive: () => boolean, { me: person, workspace }: Session) => askState(alive, person, workspace);

/** What a fault means for the whole of Private chat. */
function failed(error: unknown) {
  const { server } = get();
  if (error instanceof Late) return;
  if (isOff(error)) {
    drop("OFF");
    showState(null);
    return;
  }
  const code: PrivateWhy | null = error instanceof PrivateProblem || error instanceof PrivateRefusal ? error.code : null;
  const phases: Partial<Record<string, PrivatePhase>> = {
    NO_STORE: "LOST",
    // Both halves are there and don't fit, or something was changed. Which of them, or only a passing fault, can't be told.
    WRONG_SHARE: "DAMAGED",
    DAMAGED: "DAMAGED",
    CLOSED: "OTHER_TAB",
    [BUDDY_PRIVATE_CODES.NOT_HERE]: "NOT_REMEMBERED"
  };
  // Without a code it was the browser's own database.
  drop(code === null ? "DAMAGED" : (phases[code] ?? "FAILED"), { problem: code ?? "DAMAGED", server });
}

/** This browser is none of the person's devices. */
async function notADevice(alive: () => boolean, state: BuddyPrivateState) {
  const name = nameOf(state);
  const device = await ask(alive, Vault.deviceOf(name));
  // What lies here is of a device that was removed while this browser was closed.
  const removed = device !== null && !state.devices.some((one) => one.id === device);
  if (removed || state.devices.length === 0) {
    const tab = await takeTab(name, { onLost: () => undefined });
    if (tab) await forget(name).finally(() => tab.release());
  }
  if (alive()) drop("SET_UP", { server: state, ended: removed ? "REMOVED" : null });
}

const nameOf = (state: BuddyPrivateState) => storeName(state.me.workspaceId, state.me.id);
const forget = (name: string) => Promise.all([Vault.forget(name), forgetLibraryStore(name)]);

/** The lock. What another tab does with it ends this session at once. */
async function lock(alive: () => boolean, name: string, force: boolean): Promise<Tab> {
  const mine = generation;
  const tab = await takeTab(name, {
    force,
    onLost: () => {
      if (generation === mine) drop("OTHER_TAB", { server: get().server });
    }
  });
  if (!tab) throw new PrivateProblem("CLOSED");
  if (alive()) {
    closers.push(() => tab.release());
    return tab;
  }
  tab.release();
  throw new Late();
}

async function openHere(alive: () => boolean, state: BuddyPrivateState, device: string, force: boolean) {
  const tab = await lock(alive, nameOf(state), force);
  await start(alive, state, tab, await privateRoutes(state.me.id).share().catch(releasing(tab)), { id: device });
}
const releasing = (tab: Tab) => (error: unknown) => {
  tab.release();
  throw error;
};

/** Opens both stores, or makes them with `make`, and goes on where it was. */
async function start(alive: () => boolean, state: BuddyPrivateState, tab: Tab, share: BuddyPrivateShare, device: { id: string; make?: DeviceNote }): Promise<void> {
  let vault: Vault | undefined;
  let session: Session | undefined;
  const { workspaceId: workspace, id: person } = state.me;
  const routes = privateRoutes(person);
  try {
    if (!alive()) throw new Late();
    if (share.deviceId !== device.id) throw new PrivateProblem("NO_STORE");
    const opened = await Vault.open(nameOf(state), fromBase64(share.share), { create: Boolean(device.make), device: device.id });
    vault = opened.vault;
    if (!alive()) throw new Late();
    closers.push(() => opened.vault.close());
    if (device.make) await ask(alive, vault.write([{ ...DEVICE_NOTE, value: device.make }]));
    const note = await ask(alive, vault.read<DeviceNote>(DEVICE_NOTE.kind, DEVICE_NOTE.id));
    // Of an earlier set-up that didn't come to its end, or of a device that was removed.
    if (note?.id !== device.id) throw new PrivateProblem("NO_STORE");
    const nameNow = (id: string) => now?.session.chatWith(id)?.person.name;
    const olm = await Olm.open({ workspace, me: person, device: device.id, storeName: nameOf(state), storeKey: opened.libraryKey, routes: routes.keys, vault, holdsTab: tab.held, nameOf: nameNow }).finally(() => opened.libraryKey.fill(0));
    const made = new Session({ workspace, me: person, device: device.id, olm, vault, routes, tab });
    session = made;
    if (!alive()) throw new Late();
    // It closes all of it.
    closers = [() => made.end()];
    await begun(session, alive, note);
  } catch (error) {
    if (session) session.end();
    else {
      vault?.close();
      tab.release();
    }
    if (now?.session === session) now = null;
    throw error;
  }
}

async function begun(session: Session, alive: () => boolean, note: DeviceNote) {
  await session.load();
  if (!alive()) throw new Late();
  const sending = new Sending(session, () => quietly(changed()));
  const receiving = new Receiving(session, sending, (one) => {
    if (one.chatId === shown) readShown();
    arrivals.forEach((listener) => listener(one));
  });
  now = { session, sending, receiving };
  closers = [];
  session.lost = () => {
    if (now?.session === session) drop("OTHER_TAB", { server: get().server });
  };
  const kept = await navigator.storage?.persisted?.().catch(() => null);
  if (!alive()) throw new Late();
  set({ kept: kept ?? null });
  // The first device makes the identity. This one says by its own note whether it was the first, and an answer that was lost is asked for again.
  if (!note.joining) {
    await session.olm.makeIdentity().catch((error: unknown) => {
      if (!(error instanceof PrivateProblem && ["ALREADY_SET_UP", "OWN_KEYS"].includes(error.code))) throw error;
    });
  }
  // A false key of one's own, or a server that is away: what is here can be read all the same.
  await session.olm.upkeep().catch(mayGoOn);
  if (!alive()) throw new Late();
  set({ stopped: session.olm.stopped });
  await enter(session, alive);
}
const mayGoOn = (error: unknown) => {
  if (error instanceof PrivateRefusal || (error instanceof PrivateProblem && error.code === "OWN_KEYS")) return;
  throw error;
};

/** The live connection and "They match" can both come here: one after the other, and the second one finds it done. */
function enter(session: Session, alive: () => boolean): Promise<void> {
  const mine = session.entering.then(() => (session.entered ? undefined : enterOnce(session, alive)));
  session.entering = mine.catch(() => undefined);
  return mine;
}
/** OPEN once both sides have said "They match", WAITING until then. */
async function enterOnce(session: Session, alive: () => boolean) {
  const [own, state] = [await ask(alive, session.olm.ownKey()), await stateOf(alive, session)];
  set({ server: state });
  const here = hereOf(state);
  if (!here || here.id !== session.device) return ended(state);
  if (!own || here.state !== "ACTIVE") {
    set({ phase: "WAITING", accepted: Boolean(own) });
    return;
  }
  await ask(alive, session.loadChats());
  await ask(alive, session.clearOld(state));
  session.entered = true;
  // First what was written and not sent: the chat is not shown without it.
  now?.sending.resume();
  set({ phase: "OPEN", accepted: false });
  session.show();
  now?.receiving.wake();
  quietly(lookAtAll(session));
}

/** All contacts at once: a changed key is said before anybody writes. */
async function lookAtAll(session: Session) {
  const people = session.chats.map((chat) => chat.person.id);
  // The person themselves is in every request.
  const atOnce = BUDDY_PRIVATE_LIMITS.libraryPeopleMax - 1;
  for (let at = 0; at < people.length; at += atOnce) {
    const some = people.slice(at, at + atOnce);
    try {
      await session.olm.fetchKeys(some);
      for (const person of some) await session.look(person);
    } finally {
      // Also when the answer had a false key of one's own in it.
      session.show();
    }
  }
}

/* ---------- Changes ---------- */

let asking = false;
let askAgain = false;
/** The live connection said that something changed, or the server refused this browser. */
async function changed(): Promise<void> {
  if (asking) {
    askAgain = true;
    return;
  }
  const { phase } = get();
  if (phase === "OPENING" || phase === "CLOSED" || !me) return;
  asking = true;
  const alive = current();
  try {
    if (phase === "OPEN") now?.receiving.wake();
    const state = await askState(alive, me, now?.session.workspace);
    set({ server: state });
    if (!now) return showState(state);
    const { session } = now;
    if (hereOf(state)?.id !== session.device) await ended(state);
    else if (get().phase === "WAITING") await enter(session, alive);
    // Nothing waits, so it was about somebody's keys. (Those of a sender are asked for with the message.)
    else if (shown !== null && !state.waiting) await lookAtShown();
  } catch (error) {
    if (alive() && isOff(error)) failed(error);
    // Anything else: the next event, or the next round, asks again.
  } finally {
    asking = false;
    if (askAgain) {
      askAgain = false;
      quietly(changed());
    }
  }
}

/** The server doesn't name this device for this browser any more. */
async function ended(state: BuddyPrivateState) {
  if (!now) return;
  const { device, workspace, me: person } = now.session;
  const waited = get().phase !== "OPEN";
  // Still one of the person's devices, but not in this browser: its sign-in is another one. Nothing here is touched.
  if (state.devices.some((one) => one.id === device)) {
    drop(state.remembered ? "SET_UP" : "NOT_REMEMBERED", { server: state });
    return;
  }
  drop("SET_UP", { server: state, ended: waited ? "REFUSED" : "REMOVED" });
  await forget(storeName(workspace, person));
}

/* ---------- Devices ---------- */

/** "Set up on this device", or asking to join when there is an identity. Throws a `PrivateRefusal`, for example when the password was wrong. */
export const setUp = (input: BuddyPrivateDeviceInput) => make(input, false);
/** "Start again". Everything there was is gone, on all devices. */
export const startAgain = (input: BuddyPrivateDeviceInput) => make(input, true);

async function make(input: BuddyPrivateDeviceInput, again: boolean) {
  const cant = notHere();
  if (cant) return drop(cant);
  const { server } = get();
  if (!server) throw new PrivateProblem("CLOSED");
  const mine = routes();
  const user = me;
  /** `server` is about this person. Whoever has signed in since has stores, keys and devices of their own. */
  const isSame = () => me === user && useAuthStore.getState().user?.id === user;
  const here = hereOf(server);
  // One that didn't come to its end: its keys may be lost, so another one takes its place.
  if (!again && here?.state === "WAITING") await mine.removeDevice(here.id);
  if (!isSame()) return;
  // The lock first: another tab may be in the middle of the same.
  if (!again) {
    const free = await takeTab(nameOf(server), { onLost: () => undefined });
    free?.release();
    if (!isSame()) return;
    if (!free) return drop("OTHER_TAB", { server });
  }
  const made = await (again ? mine.startAgain(input) : mine.addDevice(input));
  if (!isSame()) return;
  // The device is there now. What goes wrong from here on is gone on with by `openPrivate`.
  drop("OPENING", { server });
  const alive = current();
  keepStorage(alive);
  try {
    const tab = await lock(alive, nameOf(server), true);
    await forget(nameOf(server)).catch(releasing(tab));
    await start(alive, server, tab, made, { id: made.deviceId, make: { id: made.deviceId, joining: made.joining } });
  } catch (error) {
    if (alive()) failed(error);
  }
}
/** Asks the browser not to delete what is stored. Most answer on their own. Firefox asks the person, who may never answer: nothing waits for it. */
function keepStorage(alive: () => boolean) {
  quietly(
    Promise.resolve(navigator.storage?.persist?.()).then((kept) => {
      if (alive() && kept !== undefined) set({ kept });
    })
  );
}

/** Takes one of the person's devices away. This one: also everything that is stored here. The same for one that waits: "They don't match". */
export async function removeDevice(id: string): Promise<void> {
  const { server } = get();
  if (!server) throw new PrivateProblem("CLOSED");
  const person = server.me.id;
  let alive = current();
  await privateRoutes(person).removeDevice(id);
  // What lies here of it is found at the next opening (`notADevice`).
  if (!alive()) return;
  if (id === server.hereId) {
    const state = { ...server, hereId: null, devices: server.devices.filter((one) => one.id !== id) };
    drop("SET_UP", { server: state });
    alive = current();
    await forget(nameOf(server));
    if (!alive()) return;
  }
  const state = await whileOpen(alive, privateRoutes(person).state());
  if (state.me.id === person) set({ server: state });
}

export interface JoiningNumber {
  /** 60 digits in twelve groups of five. */
  number: string;
  /** What the number was made of. Hand it back to `joinMatches`. */
  compared: Joining;
}
/** What both sides show while `device` waits. On the new device it is `server.hereId`. null: its keys are not known yet, ask again. */
export async function joining(device: string): Promise<JoiningNumber | null> {
  const { session } = opened();
  const alive = current();
  await session.olm.fetchKeys([]);
  const compared = await session.olm.joining(device);
  return whileOpen(alive, Promise.resolve(compared && deviceNumber(session.workspace, session.me, compared).then((number) => ({ compared, number }))));
}
/** "They match", on the main device and on the new one. Both have to say it. */
export async function joinMatches(compared: Joining): Promise<void> {
  const { session } = opened();
  const alive = current();
  await session.olm.fetchKeys([]);
  if (compared.device === session.device) await session.olm.acceptIdentity(compared);
  else await session.olm.approveDevice(compared);
  await whileOpen(alive, Promise.resolve());
  if (get().phase === "WAITING") await enter(session, alive);
  else set({ server: await stateOf(alive, session) });
}
/** "They don't match", on either side: the new device is refused. */
export const joinDiffers = (compared: Joining) => removeDevice(compared.device);

/* ---------- People ---------- */

function opened(): Open {
  if (!now) throw new PrivateProblem("CLOSED");
  return now;
}
/** A chat as it stood on the screen: `view.id` and `view.person.id` of the same entry of `chats`. */
export interface ChatRef {
  chatId: number;
  userId: string;
}
function viewOf(chatId: number): BuddyPrivateChatView {
  const chat = opened().session.chats.find((one) => one.id === chatId);
  if (!chat) throw new PrivateProblem("WRONG_CHAT");
  return chat;
}
/** The person of this chat, who has to be the one that was on the screen. The list can have changed between a look at it and a press of the button. */
function personIn({ chatId, userId }: ChatRef): string {
  const { session } = opened();
  if (viewOf(chatId).person.id !== userId || session.unlisted.has(chatId)) throw new PrivateProblem("WRONG_CHAT", { person: userId });
  return userId;
}

/** For the picker. */
export const findPeople = async (q = ""): Promise<BuddyPrivatePeople> => whileOpen(current(), routes().people(q.trim()));
/** The chat with this person, made when there is none. Gives its number. */
export async function openChatWith(person: string): Promise<number> {
  const { session } = opened();
  const id = await session.openChat(person);
  session.show();
  return id;
}

/** The chat that is on the screen, or null. Its person's keys are asked for, and what is there counts as read. */
export async function showChat(chatId: number | null): Promise<void> {
  shown = chatId;
  if (chatId === null || get().phase !== "OPEN") return;
  await opened().session.markRead(viewOf(chatId).person.id);
  await lookAtShown();
}
/** Somebody is really looking at it. */
function readShown() {
  const person = now?.session.chats.find((chat) => chat.id === shown)?.person.id;
  if (person && document.visibilityState !== "hidden" && document.hasFocus()) quietly(now!.session.markRead(person));
}
async function lookAtShown() {
  if (shown === null) return;
  const { session } = opened();
  const { person } = viewOf(shown);
  await session.olm.fetchKeys([person.id]);
  await session.look(person.id);
  session.show();
}

export interface SecurityNumber {
  number: string;
  /** What it was made of. Hand it back with the person's answer. */
  key: string;
  contact: Contact;
}
/** null: the person has not set up Private chat. */
export async function securityNumberOf(chat: ChatRef): Promise<SecurityNumber | null> {
  const { session } = opened();
  const alive = current();
  const person = personIn(chat);
  await session.olm.fetchKeys([person]);
  const [contact, own] = [await session.look(person), await session.olm.ownKey()];
  session.show();
  if (!contact || !own) return null;
  const number = await whileOpen(
    alive,
    securityNumber(session.workspace, [
      { person: session.me, key: own },
      { person, key: contact.key }
    ])
  );
  return { number, key: contact.key, contact };
}

/** What waited for this decision can come in now. One's own that were stopped wait for `retry`. */
async function decided(session: Session, person: string) {
  await session.look(person);
  session.show();
  now?.receiving.wake();
}
/** "They match" */
export async function numbersMatch(chat: ChatRef, key: string): Promise<void> {
  const { session, sending } = opened();
  const person = personIn(chat);
  await session.olm.matches(person, key);
  sending.allow(person);
  await decided(session, person);
}
/** "They don't match": from this moment nothing goes in or out, and what waited to be sent is stopped. */
export async function numbersDiffer(chat: ChatRef, key: string): Promise<void> {
  const { session, sending } = opened();
  const person = personIn(chat);
  sending.halt(person);
  await session.olm.differs(person, key);
  await decided(session, person);
}
/** "Go on without comparing", about another key or another name (`nameBefore`). Refused with MUST_COMPARE when numbers were compared before. */
export async function goOn(chat: ChatRef, key: string): Promise<void> {
  const { session } = opened();
  const person = personIn(chat);
  await session.olm.accept(person, key);
  await decided(session, person);
}

export interface KeyChanges {
  /** The server's list: "Asha started Private chat again on 27 December." */
  server: BuddyPrivateEvents;
  /** What this device saw itself. A difference is worth showing. */
  here: SawRow | null;
}
/** Changes of keys of the other person of a chat, or of oneself with null. */
export async function keyChanges(chatId: number | null): Promise<KeyChanges> {
  const { session } = opened();
  const person = chatId === null ? session.me : viewOf(chatId).person.id;
  const [server, here] = await whileOpen(current(), Promise.all([session.routes.events(person), session.saw(person)]));
  return { server, here: here ?? null };
}

/* ---------- Messages ---------- */

function writing(chat: ChatRef) {
  const { sending } = opened();
  const person = personIn(chat);
  if (get().server?.mode === "STOPPED") throw new PrivateRefusal(BUDDY_PRIVATE_CODES.STOPPED);
  return { sending, person };
}
/** Gives the id under which it stands in `outgoing`. What becomes of it is shown there. `replyTo`: the id of a message of this chat. */
export function sendText(chat: ChatRef, text: string, replyTo?: string): string {
  const { sending, person } = writing(chat);
  return sending.text(chat.chatId, person, text, replyTo);
}
/** "Delete for both", of one of your own. */
export function deleteForBoth(chat: ChatRef, message: KeptMessage): string {
  const { sending, person } = writing(chat);
  return sending.remove(chat.chatId, person, message);
}
/** While `stopped`: asks for the person's own keys again. true: the answer is honest, and what waited comes in. One's own that were stopped wait for `retry`. */
export async function checkAgain(): Promise<boolean> {
  const { session, receiving } = opened();
  const alive = current();
  try {
    await session.olm.fetchKeys([]);
  } catch (error) {
    if (!(error instanceof PrivateProblem && error.code === "OWN_KEYS")) throw error;
  }
  await whileOpen(alive, Promise.resolve());
  session.show();
  if (session.olm.stopped) return false;
  receiving.wake();
  return true;
}
/** Everything in this chat that was "Not sent", to the identity that is on the screen now. */
export function retry(chat: ChatRef) {
  const { sending, person } = writing(chat);
  sending.retry(person);
}
/** Takes one of `outgoing` away for good, stopped or not. false: it is on its way at this very moment, or gone already. Look at `outgoing` again. */
export const discard = (id: string): Promise<boolean> => opened().sending.discard(id);

/** The message a reply is about, looked up on this device. null when it isn't here, or when two have this id: a sender may use one that is taken. */
export function repliedTo({ chatId, userId }: ChatRef, id: string): KeptMessage | null {
  const isHere = get().chats.some(({ view }) => view.id === chatId && view.person.id === userId);
  const found = isHere && now ? now.session.of(userId).filter((one) => one.id === id && one.n !== null) : [];
  return found.length === 1 ? found[0] : null;
}

/* ---------- Reports ---------- */

/** So many messages before the reported one are offered. The person ticks up to `BUDDY_PRIVATE_LIMITS.reportEarlier` of them. */
const EARLIER_OFFERED = 10;
/** A message that can be reported, as it lies on this device at this moment. */
export interface Reportable {
  message: KeptMessage;
  /** Oldest first. */
  earlier: KeptMessage[];
  /**
   * Sends the message and those of `earlier` that were ticked, exactly as they were sealed, and nothing else of the chat. The only way in which a text leaves this device readable. Only for
   * who asked: once Private chat was closed it is refused, so nothing goes out in another person's name.
   */
  send(ticked: readonly KeptMessage[], why: Pick<BuddyPrivateReportInput, "reason" | "note">): Promise<BuddyPrivateReported>;
}
/** Which message it is. The id alone doesn't say it: it was made by the sender's device, and another device of the same person may use it for another text. */
export type MessageRef = Pick<KeptMessage, "from" | "device" | "id">;
/** Of a message by the other person: the very one that was chosen on the screen. null when its text isn't here. */
export function reportable({ chatId, userId }: ChatRef, chosen: MessageRef): Reportable | null {
  const isHere = get().chats.some(({ view }) => view.id === chatId && view.person.id === userId);
  const texts = isHere && now ? now.session.of(userId).filter((one) => one.is === "TEXT" && one.sealed !== null).sort((a, b) => a.seq - b.seq) : [];
  const at = texts.findIndex((one) => one.id === chosen.id && one.device === chosen.device && one.from === chosen.from && one.from === userId);
  if (at < 0) return null;
  const [message, earlier] = [texts[at], texts.slice(Math.max(0, at - EARLIER_OFFERED), at)];
  const alive = current();
  return {
    message,
    earlier,
    async send(ticked, why) {
      if (!alive()) throw new PrivateProblem("CLOSED");
      const chosen = earlier.filter((one) => ticked.includes(one));
      return routes().report({ chatId, ...why, message: message.sealed!, earlier: chosen.map((one) => one.sealed!) });
    }
  };
}

/** A text came in. For the notice "New message from Asha", which never says the text. Gives back how to stop. */
export function onArrived(listener: (one: Arrived) => void): () => void {
  arrivals.add(listener);
  return () => {
    arrivals.delete(listener);
  };
}

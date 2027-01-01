/**
 * WHAT: everything Buddy Chat does with the server: loading, sending, the live connection and catching up. The screens read
 * lib/buddy/store.ts and call these. One per tab; `stop` forgets all of it, and late answers of an earlier person are thrown away.
 */
import type { BuddyChatView, BuddyLiveEvent, BuddyMessageAnswer, BuddyMessageView, BuddyMineInput, BuddyPending, BuddyPersonView, BuddyStatus } from "@timesheet/shared";
import { BUDDY_LIVE } from "@timesheet/shared";
import { buddyChatApi as api, type BuddySent } from "../../services/buddy-chat-api";
import { useBuddyShell } from "../buddy-shell";
import { chatsToCatchUp } from "./catch-up";
import { createDrafts } from "./drafts";
import { codeOf, sayError, statusOf, retryAfterOf } from "./errors";
import { nameOf, type People } from "./format";
import { applyChanges, mergeBySeq, trimWindow } from "./merge";
import { dismissNotices } from "./notice-toasts";
import { clearGroupPictures } from "./group-pictures";
import { checkHits, clearSearch, dropHits } from "./search";
import { createOutbox, newClientId, type OutboxItem, type FirstTry } from "./outbox";
import { shareStream, type SharedStream, type TabView } from "./share";
import { emptyState, useBuddy, type BuddyState, type ChatWindow, type Jump } from "./store";
import { runStream } from "./stream";
import { askDot } from "./private/unread";
import { tokenSubject } from "./token";
import { clearThreadDrafts } from "./thread-drafts";
import { clearUploads, flushUploads, refreshUploads, startUploads, uploadsGoing } from "./uploads";
import { afterReading } from "./unread";

const set = useBuddy.setState;
const get = useBuddy.getState;

/** Changes with every sign-out, so that an answer asked for before it is dropped. */
let generation = 0;
const current = () => {
  const mine = generation;
  return () => mine === generation;
};

const quietly = (work: Promise<unknown>) => {
  work.catch(() => undefined);
};

const samePerson = (a: BuddyPersonView | undefined, b: BuddyPersonView) => a?.name === b.name && a.avatarUrl === b.avatarUrl && a.designation === b.designation && a.active === b.active;

/** Every answer names people, nearly always the ones already known. Only a difference is stored: each message on screen is drawn from this. */
export function learn(people: readonly BuddyPersonView[]) {
  const held = get().people;
  const news = people.filter((p) => !samePerson(held[p.id], p));
  if (!news.length) return;
  const next: People = { ...held };
  for (const p of news) next[p.id] = p;
  set({ people: next });
}

const announce = (text: string) => set((s) => ({ announce: { n: s.announce.n + 1, text } }));

function patchWindow(chatId: number, change: (win: ChatWindow) => Partial<ChatWindow>) {
  set((s) => {
    const win = s.windows[chatId];
    return win ? { windows: { ...s.windows, [chatId]: { ...win, ...change(win) } } } : {};
  });
}

/* ---------- Sending ---------- */

/** The sign-in of this browser has become another person's. */
const otherPerson = () => {
  const subject = tokenSubject(api.token());
  return subject !== null && subject !== get().meId;
};
/** What one person wrote never goes out as another. */
function assertSamePerson() {
  if (!otherPerson()) return;
  stop();
  throw new Error("Another person signed in.");
}

/** Something this person asks for. After a 401 it is asked once more with the new token, but never as the next person of this browser. */
export async function asMe<T>(work: () => Promise<T>): Promise<T> {
  assertSamePerson();
  try {
    return await work();
  } catch (error) {
    if (statusOf(error) !== 401) throw error;
    // The new token belongs to whoever is signed in now: look again before using it.
    await api.renew();
    assertSamePerson();
    return work();
  }
}
function sendOne(item: Pick<OutboxItem, "clientId" | "chatId" | "html" | "sticker" | "replyToSeq" | "threadSeq" | "files">): Promise<BuddySent> {
  const body = { clientId: item.clientId, html: item.html, ...(item.sticker ? { sticker: item.sticker } : {}), ...(item.replyToSeq ? { replyToSeq: item.replyToSeq } : {}), ...(item.threadSeq ? { threadSeq: item.threadSeq } : {}), ...(item.files?.length ? { files: item.files.map((f) => f.id) } : {}) };
  return asMe(() => api.send(item.chatId, body));
}

const outbox = createOutbox<BuddySent>({
  send: sendOne,
  sent: (item, answer) => {
    took202(item.chatId, answer);
    scheduleSync();
  },
  changed: (items: OutboxItem[]) => set({ outbox: items })
});

/** One message that came back from a send, an edit, a delete or a reaction. */
function put(chatId: number, { message, people }: BuddyMessageAnswer) {
  learn(people);
  apply(chatId, [message]);
}

/** What sending answered: the message, or the one that waits for its files. */
function took202(chatId: number, answer: BuddySent) {
  if (!("pending" in answer)) return put(chatId, answer);
  const { pending } = answer;
  setPending(chatId, (list) => [...list.filter((p) => p.id !== pending.id), pending]);
  // It may have been checked and sent while the answer was on its way.
  quietly(loadPending(chatId));
}

function setPending(chatId: number, change: (list: BuddyPending[]) => BuddyPending[]) {
  set((s) => {
    const before = s.pending[chatId] ?? [];
    const next = change(before);
    return next.length || before.length ? { pending: { ...s.pending, [chatId]: next } } : {};
  });
}

/** Messages of yours that wait for their files to be checked. */
export async function loadPending(chatId: number) {
  const alive = current();
  const answer = await api.pending(chatId);
  if (alive()) setPending(chatId, () => answer.pending);
}

export async function sendRest(chatId: number, id: string) {
  const alive = current();
  const answer = await api.sendRest(chatId, id);
  if (!alive()) return;
  setPending(chatId, (list) => list.filter((p) => p.id !== id));
  took202(chatId, answer);
}
export async function dropPending(chatId: number, id: string) {
  const alive = current();
  await api.dropPending(chatId, id);
  if (alive()) setPending(chatId, (list) => list.filter((p) => p.id !== id));
}

/** A message that a sheet sends and waits for, past the outbox: the sheet says itself when it failed, and tries again with the same clientId. */
export async function post(item: { chatId: number; clientId: string; html: string; threadSeq?: number }) {
  const alive = current();
  const answer = await sendOne(item);
  if (!alive()) return;
  took202(item.chatId, answer);
  scheduleSync();
}

export async function forward(chatId: number, seq: number, body: { toChatId: number; withText: boolean; fileIds?: string[]; clientId: string }) {
  const alive = current();
  const answer = await api.forward(chatId, seq, body);
  if (!alive()) return;
  took202(body.toChatId, answer);
  scheduleSync();
}

export async function pin(chatId: number, seq: number, on: boolean) {
  const alive = current();
  const answer = await afterWait(() => api.pin(chatId, seq, on));
  if (alive()) put(chatId, answer);
}

/** Not your own, not looked at, and either found already or newer than what had been read when the chat was opened. */
function hasNewReply(thread: BuddyMessageView["thread"], seen: number, found: boolean, win: ChatWindow | undefined) {
  if (!thread || thread.lastMine || thread.lastSeq <= seen) return false;
  return found || Boolean(win?.openId && thread.lastSeq > win.openedReadSeq);
}

/**
 * Which threads hold a reply the reader has not looked at: newer than what they had read when the chat was opened, not their own,
 * and the thread not opened since. Once found it stays until the thread is opened.
 */
function noteThreads(chatId: number, messages: readonly BuddyMessageView[]) {
  const state = get();
  const win = state.windows[chatId];
  const news = { ...state.threadNews[chatId] };
  const seen = { ...state.threadSeen[chatId] };
  let changed = false;
  for (const { seq, thread } of messages.filter((m) => m.threadSeq === null)) {
    const open = state.thread?.chatId === chatId && state.thread.rootSeq === seq;
    const lastSeq = thread?.lastSeq ?? 0;
    if (open && lastSeq > (seen[seq] ?? 0)) {
      seen[seq] = lastSeq;
      changed = true;
    }
    const isNew = !open && hasNewReply(thread, seen[seq] ?? 0, news[seq] !== undefined, win);
    if ((isNew ? lastSeq : undefined) === news[seq]) continue;
    if (isNew) news[seq] = lastSeq;
    else delete news[seq];
    changed = true;
  }
  if (changed) set((s) => ({ threadNews: { ...s.threadNews, [chatId]: news }, threadSeen: { ...s.threadSeen, [chatId]: seen } }));
}

/** The threads with unread replies the server listed when it sent the chat: their first messages need not be loaded. */
function seedThreads(view: BuddyChatView) {
  const state = get();
  const news = { ...state.threadNews[view.id] };
  let changed = false;
  for (const { rootSeq, lastSeq } of view.newThreads ?? []) {
    const open = state.thread?.chatId === view.id && state.thread.rootSeq === rootSeq;
    if (open || lastSeq <= Math.max(state.threadSeen[view.id]?.[rootSeq] ?? 0, news[rootSeq] ?? 0)) continue;
    news[rootSeq] = lastSeq;
    changed = true;
  }
  const more = Boolean(view.newThreadsMore);
  if (changed || more !== Boolean(state.threadMore[view.id])) set((s) => ({ threadNews: { ...s.threadNews, [view.id]: news }, threadMore: { ...s.threadMore, [view.id]: more } }));
}

/** Its thread is being looked at now. */
function lookedAt(chatId: number, rootSeq: number) {
  const known = get().threadNews[chatId]?.[rootSeq] ?? get().windows[chatId]?.messages.find((m) => m.seq === rootSeq)?.thread?.lastSeq ?? 0;
  set((s) => {
    const news = { ...s.threadNews[chatId] };
    delete news[rootSeq];
    return { threadNews: { ...s.threadNews, [chatId]: news }, threadSeen: { ...s.threadSeen, [chatId]: { ...s.threadSeen[chatId], [rootSeq]: known } } };
  });
}

/* ---------- Texts that changed, also of messages that are not held ---------- */

/** Chats with a summary on screen, and up to which change their texts are known. */
const watched = new Map<number, { times: number; known: number }>();
export const TEXTS_MISSED = 0;

/** A summary was made of messages that need not be loaded here. While it is watched, `texts` has every edit and deletion in the chat. */
export function watchTexts(chatId: number) {
  const held = watched.get(chatId) ?? { times: 0, known: get().windows[chatId]?.changeSeq ?? 0 };
  held.times += 1;
  watched.set(chatId, held);
  return () => {
    held.times -= 1;
    if (held.times === 0 && watched.get(chatId) === held) watched.delete(chatId);
  };
}
/** A new summary begins: what was missed before it does not matter. */
export function textsKnownAgain(chatId: number) {
  set((s) => {
    const texts = { ...s.texts[chatId] };
    delete texts[TEXTS_MISSED];
    return { texts: { ...s.texts, [chatId]: texts } };
  });
}
function noteTexts(chatId: number, messages: readonly BuddyMessageView[]) {
  const held = get().texts[chatId] ?? {};
  const news = messages.map((m) => [m.seq, m.deleted ? Infinity : m.editChangeSeq] as const).filter(([seq, change]) => change > (held[seq] ?? 0));
  if (news.length) set((s) => ({ texts: { ...s.texts, [chatId]: { ...s.texts[chatId], ...Object.fromEntries(news) } } }));
}
/** The window was loaded anew, up to `to`: what changed since the one before it can be about messages that are in neither. */
async function noteSkipped(chatId: number, to: number) {
  const watch = watched.get(chatId);
  if (!watch || watch.known >= to) return;
  let from = watch.known;
  watch.known = to;
  const alive = current();
  try {
    for (let turns = 0; turns < 5; turns++) {
      const answer = await api.changes(chatId, from);
      if (!alive()) return;
      noteTexts(chatId, answer.messages);
      if (!answer.more || answer.changeSeq >= to) return;
      from = answer.changeSeq;
    }
  } catch {
    // Said below.
  }
  if (alive()) set((s) => ({ texts: { ...s.texts, [chatId]: { ...s.texts[chatId], [TEXTS_MISSED]: to } } }));
}

export function apply(chatId: number, messages: readonly BuddyMessageView[]) {
  noteTexts(chatId, messages);
  const state = get();
  const fromSeq = state.views[chatId]?.fromSeq ?? 0;
  const sent = messages.flatMap((m) => (m.clientId ? [m.clientId] : []));
  outbox.arrived(sent);
  if (state.pending[chatId]?.some((p) => sent.includes(p.clientId))) setPending(chatId, (list) => list.filter((p) => !sent.includes(p.clientId)));
  for (const side of ["older", "newer"] as const) paging.get(pageKey(chatId, side))?.push(...messages);
  patchWindow(chatId, (win) => applyChanges(win, messages, fromSeq));
  checkHits(chatId, messages);
  noteThreads(chatId, messages);
  set((s) => {
    const thread = s.thread;
    if (!thread || thread.chatId !== chatId) return {};
    const root = messages.find((m) => m.seq === thread.rootSeq);
    // With more pages to come, a later reply would leave a hole before it. Your own shows all the same.
    const replies = messages.filter((m) => m.threadSeq === thread.rootSeq && (!thread.more || m.seq <= thread.heldTo || m.senderId === s.meId || thread.messages.some((held) => held.seq === m.seq)));
    if (!root && !replies.length) return {};
    return { thread: { ...thread, root: root && (!thread.root || root.changeSeq >= thread.root.changeSeq) ? root : thread.root, messages: replies.length ? mergeBySeq(thread.messages, replies) : thread.messages } };
  });
}

export const send = (chatId: number, html: string, extra: Pick<OutboxItem, "sticker" | "replyToSeq" | "threadSeq" | "files"> = {}, watcher?: (outcome: FirstTry) => void) => outbox.add({ chatId, html, ...extra }, watcher);
export const retry = (clientId: string) => outbox.retry(clientId);
export function discard(clientId: string) {
  const item = outbox.items().find((i) => i.clientId === clientId);
  outbox.discard(clientId);
  // Uploads nobody will send any more take up room.
  for (const file of item?.files ?? []) quietly(api.dropFile(item!.chatId, file.id));
}
export const unsentCount = () => get().outbox.length;

const SHORT_WAIT_SECONDS = 15;
/** "Too many at once": wait as long as the server says, when that is short, and try once more. Only for changes safe to repeat. */
async function afterWait<T>(work: () => Promise<T>): Promise<T> {
  const alive = current();
  try {
    return await work();
  } catch (error) {
    const seconds = retryAfterOf(error);
    if (statusOf(error) !== 429 || !seconds || seconds > SHORT_WAIT_SECONDS) throw error;
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
    if (!alive()) throw error;
    return work();
  }
}

export async function edit(chatId: number, seq: number, html: string) {
  const alive = current();
  const answer = await afterWait(() => api.edit(chatId, seq, html));
  if (alive()) put(chatId, answer);
}
export async function remove(chatId: number, seq: number) {
  const alive = current();
  const answer = await api.remove(chatId, seq);
  if (alive()) put(chatId, answer);
  scheduleSync();
}
export async function react(chatId: number, seq: number, emoji: string, on: boolean) {
  const alive = current();
  const answer = await afterWait(() => api.react(chatId, seq, emoji, on));
  if (alive()) put(chatId, answer);
}

/* ---------- The list ---------- */

export async function loadList(more = false) {
  const alive = current();
  const cursor = more ? get().cursor : null;
  if (more && !cursor) return;
  if (!more && get().listState !== "ready") set({ listState: "loading" });
  try {
    const page = await api.chats(cursor ?? undefined);
    if (!alive()) return;
    learn(page.people);
    set((s) => ({
      list: more ? [...s.list, ...page.chats.filter((c) => !s.list.some((o) => o.id === c.id))] : page.chats,
      cursor: page.cursor,
      listState: "ready"
    }));
  } catch {
    if (alive() && get().listState !== "ready") set({ listState: "error" });
  }
}

export async function loadUnread() {
  const alive = current();
  const unread = await api.unread().catch(() => null);
  if (unread && alive()) useBuddyShell.setState({ unread: unread.messages, mentions: unread.mentions ?? 0, requests: unread.requests });
}

/** The first page over what is held, keeping the later pages. */
function newFirstPage(chats: BuddyState["list"], cursor: string | null) {
  set((s) => ({
    list: cursor === null ? chats : [...chats, ...s.list.filter((old) => !chats.some((c) => c.id === old.id) && !old.favourite)],
    cursor: cursor === null ? null : (s.cursor ?? cursor),
    listState: "ready"
  }));
}

/* ---------- One chat ---------- */

/** The draft of a chat as this device knows it, when that is newer than the server's answer. `asked`: the version when it was asked for. */
function keepDraft(view: BuddyChatView, asked: number): BuddyChatView {
  const held = get().views[view.id]?.draft ?? null;
  const unsaved = drafts.unsaved(view.id);
  if (unsaved !== undefined) return { ...view, draft: draftOf(unsaved, held), hasDraft: Boolean(unsaved) };
  if (get().views[view.id] && drafts.version(view.id) !== asked) return { ...view, draft: held, hasDraft: Boolean(held) };
  return view;
}

async function loadView(chatId: number): Promise<BuddyChatView> {
  const alive = current();
  const asked = drafts.version(chatId);
  const view = keepDraft(await api.chat(chatId), asked);
  if (!alive()) throw new Error("Signed out meanwhile.");
  learn(view.people);
  set((s) => ({ views: { ...s.views, [chatId]: view }, missing: { ...s.missing, [chatId]: false } }));
  seedThreads(view);
  return view;
}

export async function refreshView(chatId: number): Promise<BuddyChatView | null> {
  const alive = current();
  try {
    return await loadView(chatId);
  } catch (error) {
    if (alive() && statusOf(error) === 404) forget(chatId, true);
    return null;
  }
}

export function forget(chatId: number, missing = false) {
  dropHits((hit) => hit.chatId === chatId);
  set((s) => {
    const windows = { ...s.windows };
    const views = { ...s.views };
    const reads = { ...s.reads };
    delete windows[chatId];
    const pending = { ...s.pending };
    delete pending[chatId];
    delete views[chatId];
    delete reads[chatId];
    const threadNews = { ...s.threadNews };
    const threadSeen = { ...s.threadSeen };
    delete threadNews[chatId];
    delete threadSeen[chatId];
    return { windows, views, reads, pending, threadNews, threadSeen, thread: s.thread?.chatId === chatId ? null : s.thread, missing: { ...s.missing, [chatId]: missing } };
  });
}

const freshWindow = (): ChatWindow => ({ messages: [], olderMore: false, newerMore: false, loading: true, error: null, changeSeq: 0, openedReadSeq: 0, openedLastSeq: 0, openId: 0, coveredSeq: 0 });
/** How far a window that ends at the newest message reaches: over the replies in threads too, which are not in it. */
const reach = (known: number, messages: readonly BuddyMessageView[]) => Math.max(known, messages.at(-1)?.seq ?? 0);
const lastKnown = (chatId: number) => get().views[chatId]?.lastSeq ?? 0;

let opens = 0;
/** Another number for every load of a chat: only the newest one counts. */
const loads = new Map<number, number>();

/** `opening`: the chat as it is being opened. Where to open it is set together with its messages. */
async function loadWindow(chatId: number, params: { around?: number }, opening?: BuddyChatView) {
  const alive = current();
  const load = (loads.get(chatId) ?? 0) + 1;
  loads.set(chatId, load);
  const wanted = () => alive() && loads.get(chatId) === load;
  const known = lastKnown(chatId);
  set((s) => ({ windows: { ...s.windows, [chatId]: { ...(s.windows[chatId] ?? freshWindow()), loading: true, error: null } } }));
  try {
    const page = await api.messages(chatId, params);
    if (!wanted()) return;
    learn(page.people);
    if (!opening && params.around !== undefined && !page.messages.some((m) => m.seq === params.around) && get().windows[chatId]?.messages.length) {
      // On the way to a message that is not there: what is on screen stays.
      patchWindow(chatId, () => ({ loading: false }));
      quietly(pullChanges(chatId));
      return;
    }
    noteTexts(chatId, page.messages);
    quietly(noteSkipped(chatId, page.changeSeq));
    patchWindow(chatId, () => ({
      messages: page.messages,
      olderMore: page.olderMore,
      newerMore: page.newerMore,
      changeSeq: page.changeSeq,
      loading: false,
      coveredSeq: page.newerMore ? 0 : reach(known, page.messages),
      ...(opening ? { openedReadSeq: opening.lastReadSeq, openedLastSeq: reach(opening.lastSeq, page.messages), openId: ++opens } : {})
    }));
    outbox.arrived(page.messages.flatMap((m) => (m.clientId ? [m.clientId] : [])));
    checkHits(chatId, page.messages);
    noteThreads(chatId, page.messages);
    // What was said about while it loaded.
    quietly(pullChanges(chatId));
  } catch (error) {
    if (wanted()) patchWindow(chatId, () => ({ loading: false, error: sayError(error, "The messages could not be loaded.") }));
  }
}

/** With no live connection, what is held may be old: wait this long for the answer before showing it. */
const REOPEN_WAIT_MS = 2000;

/** A chat that is still held here: shown at once, at the first message not read yet. */
async function reopen(chatId: number) {
  const alive = current();
  const mark = () => patchWindow(chatId, (win) => ({ openedReadSeq: get().views[chatId]?.lastReadSeq ?? 0, openedLastSeq: win.coveredSeq, openId: ++opens }));
  const fresh = refreshView(chatId).then((view) => pullChanges(chatId).then(() => view));
  if (get().connection !== "live") await Promise.race([fresh, new Promise((resolve) => setTimeout(resolve, REOPEN_WAIT_MS))]);
  if (!alive()) return;
  mark();
  const view = await fresh;
  if (view?.readNames && alive()) await loadReads(chatId);
}

/** The message of this chat (not of a thread) somebody is on the way to. */
function wantedSeq(chatId: number): number | null {
  const jump = get().jump;
  return jump?.chatId === chatId && jump.threadSeq === null ? jump.seq : null;
}

/** Only where something was waiting. */
function askWaiting(chatId: number) {
  if (get().pending[chatId]?.length) quietly(loadPending(chatId));
}
/** What waits for the scanner, in case the word about it was missed. */
function syncFiles() {
  Object.keys(get().pending).forEach((chatId) => askWaiting(Number(chatId)));
  shown.chatIds.forEach((chatId) => quietly(refreshUploads(chatId)));
}
export async function openChat(chatId: number) {
  const held = get().windows[chatId];
  const wanted = wantedSeq(chatId);
  const holds = wanted === null || held?.messages.some((m) => m.seq === wanted);
  if (holds && held && get().views[chatId] && !held.loading && !held.error && !held.newerMore) {
    askWaiting(chatId);
    return reopen(chatId);
  }
  const alive = current();
  if (get().status?.available) quietly(loadPending(chatId));
  let view: BuddyChatView;
  try {
    view = await loadView(chatId);
  } catch (error) {
    if (!alive()) return;
    if (statusOf(error) === 404) forget(chatId, true);
    else set((s) => ({ windows: { ...s.windows, [chatId]: { ...(s.windows[chatId] ?? freshWindow()), loading: false, error: sayError(error, "The chat could not be loaded.") } } }));
    return;
  }
  // At the first unread message when there are many, otherwise the newest page holds it.
  const many = view.lastSeq - view.lastReadSeq > 40 && view.unread > 0;
  const around = wantedSeq(chatId) ?? (many ? view.lastReadSeq + 1 : null);
  await loadWindow(chatId, around === null ? {} : { around }, view);
  if (view.readNames && alive()) await loadReads(chatId);
}

export const jumpNewest = (chatId: number) => loadWindow(chatId, {});
/** Where the message is. When there is no such message, what is held stays as it is. */
export const jumpTo = async (chatId: number, seq: number) => {
  if (!get().windows[chatId]?.messages.some((m) => m.seq === seq)) await loadWindow(chatId, { around: seq });
};
/** After "could not be loaded". */
export const loadAgain = (chatId: number) => (get().windows[chatId]?.messages.length ? jumpNewest(chatId) : openChat(chatId));

type Side = "older" | "newer";
const pageKey = (chatId: number, side: Side) => `${generation}:${chatId}:${side}`;
/** Pages on their way, each with what changed meanwhile: the page may have been read before that. */
const paging = new Map<string, BuddyMessageView[]>();
const edgeOf = (win: ChatWindow, side: Side) => (side === "older" ? win.messages[0] : win.messages.at(-1))?.seq;

async function page(chatId: number, side: Side) {
  const win = get().windows[chatId];
  const key = pageKey(chatId, side);
  if (!win || win.loading || paging.has(key) || !(side === "older" ? win.olderMore : win.newerMore) || !win.messages.length) return;
  const edge = edgeOf(win, side)!;
  const known = lastKnown(chatId);
  const meanwhile: BuddyMessageView[] = [];
  paging.set(key, meanwhile);
  const alive = current();
  try {
    const answer = await api.messages(chatId, side === "older" ? { before: edge } : { after: edge });
    if (!alive()) return;
    learn(answer.people);
    noteTexts(chatId, answer.messages);
    const fromSeq = get().views[chatId]?.fromSeq ?? 0;
    patchWindow(chatId, (now) => joinPage(now, answer, { side, edge, known, meanwhile, fromSeq }));
    noteThreads(chatId, get().windows[chatId]?.messages ?? []);
  } catch (error) {
    if (alive()) announce(sayError(error, "The messages could not be loaded."));
  } finally {
    paging.delete(key);
  }
}
export const loadOlder = (chatId: number) => page(chatId, "older");
export const loadNewer = (chatId: number) => page(chatId, "newer");

/** A page asked for from `edge` put on to what is held. Loaded anew or cut at that end since, it would not join on: then nothing. */
function joinPage(now: ChatWindow, answer: { messages: BuddyMessageView[]; olderMore: boolean; newerMore: boolean }, ask: { side: Side; edge: number; known: number; meanwhile: BuddyMessageView[]; fromSeq: number }): Partial<ChatWindow> {
  if (edgeOf(now, ask.side) !== ask.edge) return {};
  const older = ask.side === "older";
  const messages = mergeBySeq(now.messages, answer.messages);
  const joined = trimWindow({ messages, olderMore: older ? answer.olderMore : now.olderMore, newerMore: older ? now.newerMore : answer.newerMore }, older ? "oldest" : "newest");
  const next = applyChanges(joined, ask.meanwhile, ask.fromSeq);
  if (next.newerMore) return { ...next, coveredSeq: 0 };
  return { ...next, coveredSeq: older ? now.coveredSeq : Math.max(now.coveredSeq, reach(ask.known, next.messages)) };
}

/** New and changed messages up to `changeSeq`, with nothing left out when `whole`. */
function takeChanges(chatId: number, messages: readonly BuddyMessageView[], changeSeq: number, known: number, whole: boolean) {
  noteArrivals(chatId, messages);
  apply(chatId, messages);
  const newest = messages.reduce((max, m) => Math.max(max, m.seq), known);
  const watch = watched.get(chatId);
  if (watch) watch.known = Math.max(watch.known, changeSeq);
  patchWindow(chatId, (win) => ({ changeSeq: Math.max(win.changeSeq, changeSeq), coveredSeq: whole && !win.newerMore ? Math.max(win.coveredSeq, newest) : win.coveredSeq }));
}

/** One request for changes. True when there is more to ask for. */
async function pullOnce(chatId: number, alive: () => boolean): Promise<boolean> {
  const win = get().windows[chatId];
  // While it loads there is nothing to add to; loadWindow asks again when it is done.
  if (!win || win.loading) return false;
  const known = lastKnown(chatId);
  const load = loads.get(chatId);
  const answer = await api.changes(chatId, win.changeSeq);
  if (!alive()) return false;
  learn(answer.people);
  // Loaded anew meanwhile: these belong to the window before, and the new one asks for itself.
  if (loads.get(chatId) !== load) return false;
  takeChanges(chatId, answer.messages, answer.changeSeq, known, !answer.more);
  return answer.more;
}

const pulling = new Map<number, boolean>();
/** What is new or different in a chat held here. One request at a time for each; asked again meanwhile, it goes once more. */
export async function pullChanges(chatId: number): Promise<void> {
  if (pulling.has(chatId)) {
    pulling.set(chatId, true);
    return;
  }
  pulling.set(chatId, false);
  const alive = current();
  try {
    for (let turns = 0; turns < 5; turns++) if (!(await pullOnce(chatId, alive))) return;
    // Too far behind: start again from the newest.
    await jumpNewest(chatId);
  } catch (error) {
    if (alive()) pullFailed(chatId, error);
  } finally {
    const again = pulling.get(chatId);
    if (alive()) pulling.delete(chatId);
    if (again && alive()) await pullChanges(chatId);
  }
}

const later = new Map<number, ReturnType<typeof setTimeout>>();
function pullLater(chatId: number, seconds = 10) {
  clearTimeout(later.get(chatId));
  later.set(chatId, setTimeout(() => quietly(pullChanges(chatId)), seconds * 1000));
}

/** Gone: forget the chat. Asking too often: ask again when the server says. Anything else waits for the next event. */
function pullFailed(chatId: number, error: unknown) {
  if (statusOf(error) === 404) forget(chatId, true);
  if (statusOf(error) === 429) pullLater(chatId, retryAfterOf(error));
}

/** Says new messages aloud, of the chat that is open. */
function noteArrivals(chatId: number, messages: readonly BuddyMessageView[]) {
  if (!shown.chatIds.includes(chatId)) return;
  const win = get().windows[chatId];
  const known = new Set(win?.messages.map((m) => m.seq));
  const newest = win?.messages.at(-1)?.seq ?? 0;
  const fresh = messages.filter((m) => m.kind === "TEXT" && m.senderId !== get().meId && m.seq > newest && !known.has(m.seq) && !m.deleted);
  if (fresh.length === 1) announce(`New message from ${nameOf(get().people, fresh[0].senderId)}`);
  else if (fresh.length > 1) announce(`${fresh.length} new messages`);
}

export async function loadReads(chatId: number) {
  const alive = current();
  const answer = await api.reads(chatId).catch(() => null);
  if (answer && alive()) set((s) => ({ reads: { ...s.reads, [chatId]: answer.reads } }));
}

const readSent = new Map<number, number>();
export async function markRead(chatId: number, seq: number) {
  const view = get().views[chatId];
  if (!view || view.left || !get().status?.available || seq <= Math.max(view.lastReadSeq, readSent.get(chatId) ?? 0)) return;
  readSent.set(chatId, seq);
  const shell = useBuddyShell.getState();
  if (seq >= view.lastSeq) {
    const next = afterReading(get().list, shell.unread, chatId);
    const chat = get().list.find((c) => c.id === chatId);
    if (chat?.mentions && !chat.muted) useBuddyShell.setState({ mentions: Math.max(0, shell.mentions - chat.mentions) });
    set((s) => ({ list: next.list, views: { ...s.views, [chatId]: { ...view, lastReadSeq: seq, unread: 0 } } }));
    useBuddyShell.setState({ unread: next.badge });
  } else {
    // There is more that has not arrived here: the next catch-up brings the number.
    set((s) => ({ views: { ...s.views, [chatId]: { ...view, lastReadSeq: seq } } }));
  }
  try {
    await api.read(chatId, seq);
  } catch {
    readSent.delete(chatId);
  }
}

const drafts = createDrafts((chatId, html) => {
  assertSamePerson();
  return api.draft(chatId, html);
});
const draftOf = (html: string, held: BuddyChatView["draft"]) => {
  if (!html) return null;
  return held?.html === html ? held : { html, updatedAt: new Date().toISOString() };
};

export async function saveDraft(chatId: number, html: string) {
  if (!get().meId) return;
  drafts.write(chatId, html);
  set((s) => {
    const view = s.views[chatId];
    return {
      views: view ? { ...s.views, [chatId]: { ...view, draft: draftOf(html, view.draft), hasDraft: Boolean(html) } } : s.views,
      list: s.list.map((c) => (c.id === chatId ? { ...c, hasDraft: Boolean(html) } : c))
    };
  });
  if (get().status?.available) await drafts.push(chatId);
}

export async function setMine(chatId: number, body: BuddyMineInput) {
  await api.mine(chatId, body);
  await refreshView(chatId);
  await loadList();
  await loadUnread();
}

/** After a change to a group: the new view, and the list. */
export function took(view: BuddyChatView) {
  learn(view.people);
  set((s) => ({ views: { ...s.views, [view.id]: keepDraft(view, drafts.version(view.id)) }, missing: { ...s.missing, [view.id]: false } }));
  quietly(pullChanges(view.id));
  quietly(loadList());
}

/* ---------- Threads ---------- */

/** Another number for every opening and closing: threads of two chats can have the same number, and one can be opened twice. */
let threadTurn = 0;

export async function openThread(chatId: number, rootSeq: number) {
  const alive = current();
  threadTurn += 1;
  set({ thread: { chatId, rootSeq, root: null, messages: [], more: false, heldTo: 0, error: null } });
  lookedAt(chatId, rootSeq);
  await loadThread(alive);
}
export async function loadThread(alive = current()) {
  const thread = get().thread;
  if (!thread) return;
  const turn = threadTurn;
  const wanted = () => alive() && turn === threadTurn;
  try {
    const answer = await api.thread(thread.chatId, thread.rootSeq, thread.heldTo);
    // A page that was asked for twice counts once.
    if (!wanted() || get().thread?.heldTo !== thread.heldTo) return;
    learn(answer.people);
    noteTexts(thread.chatId, [answer.root, ...answer.messages]);
    set((s) => (s.thread ? { thread: { ...s.thread, root: answer.root, messages: mergeBySeq(s.thread.messages, answer.messages), more: answer.more, heldTo: Math.max(s.thread.heldTo, answer.messages.at(-1)?.seq ?? 0), error: null } } : {}));
    noteThreads(thread.chatId, [answer.root]);
  } catch (error) {
    if (wanted()) set((s) => (s.thread ? { thread: { ...s.thread, error: sayError(error, "The thread could not be loaded.") } } : {}));
  }
}
export function closeThread() {
  threadTurn += 1;
  set({ thread: null });
}

/* ---------- Going to a message ---------- */

/** The chat or the thread on screen brings it into view, also when it is far back. */
export const goToMessage = (target: Jump) => set({ jump: { chatId: target.chatId, seq: target.seq, threadSeq: target.threadSeq } });
export const jumpDone = () => set({ jump: null });
/** Is this address where the message can be brought into view? */
export const isJumpPlace = ({ chatId, threadSeq }: Jump, path: string, query: string) =>
  path === `/app/chat/${chatId}` && (threadSeq === null || new URLSearchParams(query).get("thread") === String(threadSeq));

/* ---------- What is on screen ---------- */

const surfaces = new Map<string, { view: TabView; open: boolean }>();
let shown: TabView = { chatIds: [], userIds: [] };
let shared: SharedStream | null = null;

const tellView = () => shared?.setView({ ...shown, ...(idle && { idle }) });

/** The page and the small window each say what they show. `open`: these are the people of a chat that is open. They go before those of a list,
 *  should there be too many. */
export function setSurface(name: string, view: TabView | null, open = Boolean(view?.chatIds.length)) {
  if (view) surfaces.set(name, { view, open });
  else surfaces.delete(name);
  const all = [...surfaces.values()];
  const peopleOf = (some: typeof all) => some.flatMap((s) => s.view.userIds);
  const first = new Set(peopleOf(all.filter((s) => s.open)));
  const userIds = [...new Set([...first, ...peopleOf(all)])].slice(0, BUDDY_LIVE.viewPeopleMax);
  shown = { chatIds: [...new Set(all.flatMap((s) => s.view.chatIds))].slice(0, BUDDY_LIVE.viewChatsMax), userIds, open: Math.min(first.size, userIds.length) };
  tellView();
}

/* ---------- Away, on leave, shift ended ---------- */

let idle = false;
let usedAt = 0;
const USE = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;
function setIdle(next: boolean) {
  if (idle === next) return;
  idle = next;
  tellView();
}
function noteUse() {
  usedAt = Date.now();
  setIdle(false);
}

/** How long an answer about somebody holds, and how soon a failed question is asked again. With what the server keeps (services/buddy/status.ts)
 *  that is five minutes at most. */
const STANDING_MS = 4 * 60_000;
const STANDING_AGAIN_MS = 60_000;
/** Until when the last answer about each person holds. */
const standingUntil = new Map<string, number>();
/** Asks about the people on screen, once a second at most and only when something is due. */
async function askStanding() {
  if (!get().presence || get().connection !== "live" || !visible()) return;
  const now = Date.now();
  const ids = shown.userIds.filter((id) => (standingUntil.get(id) ?? 0) <= now);
  if (!ids.length) return;
  const holds = (ms: number) => ids.forEach((id) => standingUntil.set(id, now + ms));
  holds(STANDING_AGAIN_MS);
  const alive = current();
  // Without an answer nothing old is left standing either.
  const { people } = await api.peopleStatus(ids).catch(() => ({ people: null }));
  if (!alive()) return;
  if (people) holds(STANDING_MS);
  set((s) => ({ standing: Object.fromEntries([...Object.entries(s.standing).filter(([id]) => !ids.includes(id)), ...(people ?? []).map((p) => [p.userId, p] as const)]) }));
}
/** Somebody came or went: that can be because they hide their status now, so what is known of them is asked anew. */
function heardOnline(userIds: readonly string[], away: readonly string[] = []) {
  const before = get().online;
  const now = new Set(userIds);
  for (const id of [...before, ...now]) if (before.has(id) !== now.has(id)) standingUntil.delete(id);
  set({ online: now, away: new Set(away) });
}
/** Nothing is known without a live connection. */
const NOBODY_HERE = () => ({ online: new Set<string>(), away: new Set<string>(), standing: {} });

/** Whether this person shows what they have read has changed, and with it what they see of others: what is held is loaded anew. */
export function readsChanged() {
  set((s) => ({ reads: {}, windows: Object.fromEntries(Object.entries(s.windows).filter(([id]) => shown.chatIds.includes(Number(id)))) }));
  for (const chatId of shown.chatIds) {
    quietly(jumpNewest(chatId));
    quietly(refreshView(chatId).then((view) => (view?.readNames ? loadReads(chatId) : undefined)));
  }
}

/** This chat is on screen in this window, and the window is in use. */
export const isReading = (chatId: number) => shown.chatIds.includes(chatId) && document.visibilityState !== "hidden" && document.hasFocus();

const noticeListeners = new Set<(chatId: number, seq: number) => void>();
/** A direct message or a mention arrived: a short notice may be due. */
export function onNotify(listener: (chatId: number, seq: number) => void) {
  noticeListeners.add(listener);
  return () => {
    noticeListeners.delete(listener);
  };
}

const typingSaid = new Map<number, number>();
export function typing(chatId: number) {
  if (!get().presence || get().connection !== "live") return;
  const now = Date.now();
  if (now - (typingSaid.get(chatId) ?? 0) < BUDDY_LIVE.typingEverySeconds * 1000) return;
  typingSaid.set(chatId, now);
  quietly(api.typing(chatId));
}

/* ---------- Catching up and live events ---------- */

const SYNC_GAP_MS = 3000;
/** While there is no live connection, ask every 15 to 30 seconds: not all windows at the same moment. */
export const pollWaitMs = (random = Math.random) => 15_000 + Math.round(random() * 15_000);
let syncTimer: ReturnType<typeof setTimeout> | undefined;
let syncedAt = 0;

const visible = () => document.visibilityState !== "hidden";

export function scheduleSync(soon = false) {
  if (syncTimer || !get().meId) return;
  const wait = soon ? 0 : Math.max(300, SYNC_GAP_MS - (Date.now() - syncedAt));
  syncTimer = setTimeout(() => {
    syncTimer = undefined;
    // A hidden tab waits until it is looked at.
    if (visible()) quietly(sync());
  }, wait);
}

export async function sync() {
  const alive = current();
  syncedAt = Date.now();
  quietly(drafts.retry());
  syncFiles();
  const { ask, drop } = chatsToCatchUp(get().windows, shown.chatIds);
  if (drop.length) set((s) => ({ windows: Object.fromEntries(Object.entries(s.windows).filter(([id]) => !drop.includes(Number(id)))) }));
  const known = new Map(ask.map(({ chatId }) => [chatId, { last: lastKnown(chatId), load: loads.get(chatId) }]));
  const answer = await api.catchUp({ chats: ask });
  if (!alive()) return;
  learn([...answer.people, ...answer.list.people]);
  const changed = new Map(answer.chats.map((c) => [c.chatId, c]));
  for (const [chatId, { last, load }] of known) {
    if (answer.closed.includes(chatId) || loads.get(chatId) !== load) continue;
    const chat = changed.get(chatId);
    takeChanges(chatId, chat?.messages ?? [], chat?.changeSeq ?? 0, last, !chat?.more);
    if (chat?.more) quietly(pullChanges(chatId));
  }
  for (const chatId of answer.closed) {
    forget(chatId);
    if (shown.chatIds.includes(chatId)) quietly(openChat(chatId));
  }
  newFirstPage(answer.list.chats, answer.list.cursor);
  useBuddyShell.setState({ unread: answer.unread.messages, mentions: answer.unread.mentions ?? 0, requests: answer.unread.requests });
  // What changes without a new message: who may send, names, how far it is read.
  for (const chatId of shown.chatIds) {
    // One that could not be loaded gets another try, now that the server answers.
    if (get().windows[chatId]?.error) quietly(loadAgain(chatId));
    else if (get().views[chatId]) quietly(refreshView(chatId));
  }
}

const contactListeners = new Set<() => void>();
export function onContacts(listener: () => void) {
  contactListeners.add(listener);
  return () => {
    contactListeners.delete(listener);
  };
}

function refreshIfHeld(chatId: number) {
  if (get().views[chatId]) quietly(refreshView(chatId));
}

/** A new message: nobody is typing it any more, and it may be worth a notice. */
function arrived(chatId: number, seq: number, notify?: true) {
  if (notify) noticeListeners.forEach((listener) => listener(chatId, seq));
  set((s) => (s.typing[chatId] ? { typing: { ...s.typing, [chatId]: {} } } : {}));
}

/** Something of Private chat changed or waits (lib/buddy/private/, which is loaded only when somebody opens it). */
const privateListeners = new Set<() => void>();
export function onPrivate(listener: () => void) {
  privateListeners.add(listener);
  return () => {
    privateListeners.delete(listener);
  };
}
function heardPrivate() {
  privateListeners.forEach((listener) => listener());
  const { meId, status } = get();
  if (meId && status?.privatePossible) quietly(askDot(meId));
}

export function handleEvent(event: BuddyLiveEvent) {
  switch (event.kind) {
    case "ready":
      standingUntil.clear();
      set({ presence: event.presence, ...NOBODY_HERE() });
      // What was said while there was no connection.
      heardPrivate();
      shared?.sayView();
      outbox.flush();
      scheduleSync(true);
      break;
    case "message":
    case "change":
      if (get().windows[event.chatId]) quietly(pullChanges(event.chatId));
      if (event.kind === "message") arrived(event.chatId, event.seq, event.notify);
      scheduleSync();
      break;
    case "receipt":
      if (get().views[event.chatId]?.readNames) quietly(loadReads(event.chatId));
      break;
    case "chat":
      refreshIfHeld(event.chatId);
      if (get().windows[event.chatId]) quietly(pullChanges(event.chatId));
      scheduleSync();
      break;
    case "added":
      set((s) => ({ missing: { ...s.missing, [event.chatId]: false } }));
      scheduleSync();
      break;
    case "removed":
      forget(event.chatId);
      if (shown.chatIds.includes(event.chatId)) quietly(openChat(event.chatId));
      scheduleSync(true);
      break;
    case "read":
    case "mine":
      refreshIfHeld(event.chatId);
      scheduleSync();
      break;
    case "draft":
      refreshIfHeld(event.chatId);
      break;
    case "contact":
      contactListeners.forEach((listener) => listener());
      for (const chatId of shown.chatIds) refreshIfHeld(chatId);
      scheduleSync();
      break;
    case "files":
      quietly(loadPending(event.chatId));
      quietly(refreshUploads(event.chatId));
      break;
    case "typing":
      if (event.userId !== get().meId) {
        const until = Date.now() + BUDDY_LIVE.typingShownSeconds * 1000;
        set((s) => ({ typing: { ...s.typing, [event.chatId]: { ...s.typing[event.chatId], [event.userId]: until } } }));
      }
      break;
    case "online":
      heardOnline(event.userIds, event.away);
      break;
    case "private":
      heardPrivate();
      break;
    case "bye":
      break;
  }
}

/* ---------- Start and stop ---------- */

const used = (signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const names = ["focus", "pointerdown", "keydown", "buddy-used"];
    const done = () => {
      names.forEach((n) => window.removeEventListener(n, done));
      signal.removeEventListener("abort", done);
      resolve();
    };
    names.forEach((n) => window.addEventListener(n, done));
    signal.addEventListener("abort", done);
  });

let cleanUp: (() => void) | null = null;

/** One request can fail while the health check still answers, and each of its failures looks like an outage that is over.
 *  Not sitting out the waits would then send it again without a pause, so that is done once in this time. */
const BACK_ONLINE_MS = 15_000;
let backOnlineAt = -Infinity;
let backOnlineTimer: ReturnType<typeof setTimeout> | undefined;

/** The server answers again after an outage: don't sit out the waits. */
export function backOnline() {
  const wait = backOnlineAt + BACK_ONLINE_MS - Date.now();
  if (wait > 0) {
    backOnlineTimer ??= setTimeout(() => {
      backOnlineTimer = undefined;
      backOnline();
    }, wait);
    return;
  }
  backOnlineAt = Date.now();
  outbox.flush();
  flushUploads();
  scheduleSync(true);
}
/** "Use this window": take the live connection back from the one that has it. */
export const useHere = () => shared?.used();

/** `keepWritten`: the same person goes on, so what they wrote and is not saved yet stays. `signedOut`: the tab forgets its
 *  half-finished uploads as well. */
export function stop(keepWritten = false, signedOut = true) {
  generation += 1;
  clearTimeout(backOnlineTimer);
  backOnlineTimer = undefined;
  backOnlineAt = -Infinity;
  cleanUp?.();
  cleanUp = null;
  shared?.stop();
  shared = null;
  outbox.clear();
  if (!keepWritten) {
    dismissNotices();
    drafts.clear();
    clearThreadDrafts();
    clearUploads(signedOut);
  }
  clearTimeout(syncTimer);
  syncTimer = undefined;
  syncedAt = 0;
  pulling.clear();
  paging.clear();
  loads.clear();
  readSent.clear();
  typingSaid.clear();
  surfaces.clear();
  standingUntil.clear();
  idle = false;
  shown = { chatIds: [], userIds: [] };
  set(emptyState(), true);
  clearSearch();
  clearGroupPictures();
  useBuddyShell.setState({ unread: 0, mentions: 0, requests: 0, dockOpen: false, rulesLater: false, ...(keepWritten ? {} : { private: null }) });
}

export function start(options: { meId: string; status: BuddyStatus; recheck: () => Promise<BuddyStatus | undefined> }) {
  const { meId, status, recheck } = options;
  const same = get().meId === meId;
  if (same) {
    set({ status });
    if (Boolean(shared) === status.available) return;
  }
  const unsent = same ? outbox.items() : [];
  // Uploads are forgotten only when somebody else was here. Signing out has done it already, and a page built anew keeps them.
  stop(same, !same && Boolean(get().meId));
  set({ ...emptyState(), meId, status }, true);
  startUploads(meId);
  outbox.restore(unsent, status.available ? undefined : "Buddy Chat can only be read at the moment.");
  quietly(loadUnread());
  heardPrivate();

  const onFocus = () => {
    if (!visible()) return;
    shared?.used();
    if (get().meId) scheduleSync();
  };
  const warn = (event: BeforeUnloadEvent) => {
    if (!unsentCount() && !uploadsGoing()) return;
    event.preventDefault();
    event.returnValue = "";
  };
  // While there is no live connection: ask every few seconds.
  const poll = setInterval(() => {
    const now = Date.now();
    const typingNow = get().typing;
    if (now - usedAt >= BUDDY_LIVE.awayAfterMinutes * 60_000) setIdle(true);
    quietly(askStanding());
    if (Object.values(typingNow).some((t) => Object.values(t).some((until) => until <= now))) {
      set({ typing: Object.fromEntries(Object.entries(typingNow).map(([id, t]) => [id, Object.fromEntries(Object.entries(t).filter(([, until]) => until > now))])) });
    }
  }, 1000);
  let fallback: ReturnType<typeof setTimeout>;
  const ask = () => {
    if (get().status?.available && get().connection !== "live" && get().connection !== "paused") scheduleSync();
    fallback = setTimeout(ask, pollWaitMs());
  };
  fallback = setTimeout(ask, pollWaitMs());
  usedAt = Date.now();
  USE.forEach((name) => window.addEventListener(name, noteUse, { passive: true, capture: true }));
  document.addEventListener("visibilitychange", onFocus);
  window.addEventListener("focus", onFocus);
  window.addEventListener("online", backOnline);
  window.addEventListener("beforeunload", warn);
  cleanUp = () => {
    clearInterval(poll);
    clearTimeout(fallback);
    later.forEach(clearTimeout);
    later.clear();
    USE.forEach((name) => window.removeEventListener(name, noteUse, { capture: true }));
    document.removeEventListener("visibilitychange", onFocus);
    window.removeEventListener("focus", onFocus);
    window.removeEventListener("online", backOnline);
    window.removeEventListener("beforeunload", warn);
  };

  if (!status.available) return;
  const alive = current();
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  shared = shareStream({
    key: `buddy:${meId}`,
    tabId: newClientId(),
    locks: locks as never,
    channel: typeof BroadcastChannel === "undefined" ? undefined : (name) => new BroadcastChannel(name) as never,
    event: (event) => {
      if (alive()) handleEvent(event);
    },
    state: (connection) => {
      if (alive()) set({ connection, ...(connection === "live" ? {} : { ...NOBODY_HERE(), typing: {} }) });
    },
    sendView: (streamId, view) => quietly(api.view({ streamId, ...view }).catch((error: unknown) => {
      // The connection is gone or on another server: typing and online status wait for the next one.
      if (codeOf(error) !== "BUDDY_STREAM_GONE") throw error;
    })),
    run: (signal, emit) =>
      runStream(
        {
          open: async (again, abort) => {
            assertSamePerson();
            return api.openStream(again, abort);
          },
          renew: api.renew,
          stillAllowed: async () => Boolean((await recheck())?.available),
          event: emit.event,
          state: emit.state,
          used
        },
        signal
      )
  });
  tellView();
}

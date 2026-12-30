/**
 * WHAT: what the items linked in a chat look like for the person of this tab: asked in groups, kept for a minute, in memory only.
 *
 * ASKED WHEN SEEN: a card asks when its message comes into view, together with what else came into view, and again about once a minute while it
 * stays there and when the window comes back. The server works out the answer each time for the person who asks.
 *
 * KEPT for 60 seconds from the answer and no longer, whether the card is on screen or not, under a key with the person's id. Never in
 * localStorage or in the service worker. Signing out clears it with every other loaded answer (session-ended-clears-cache.test.ts).
 */
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { BUDDY_CARD_LIMITS, type BuddyCard, type BuddyCardItem } from "@timesheet/shared";
import { buddyChatApi } from "../../services/buddy-chat-api";
import { asMe } from "./engine";
import { retryAfterOf, statusOf } from "./errors";
import { useBuddy } from "./store";

const KEPT_MS = BUDDY_CARD_LIMITS.keptSeconds * 1000;
/** A little before an answer runs out, so that a card on screen does not go blank. */
const ASK_AGAIN_MS = KEPT_MS - 10_000;
/** What comes into view together is asked together. */
const TOGETHER_MS = 50;
/** Keeps one tab at the limit of the server, however fast somebody scrolls. */
const GAP_MS = 60_000 / BUDDY_CARD_LIMITS.perMinute;

export const cardKey = (meId: string, { kind, id }: BuddyCardItem) => ["buddy", "cards", meId, kind, id] as const;

interface Asked {
  meId: string;
  item: BuddyCardItem;
  done: (card: BuddyCard) => void;
  failed: (error: unknown) => void;
}
let waiting: Asked[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
let next = 0;

const same = (a: Asked, b: Asked) => a.item.kind === b.item.kind && a.item.id === b.item.id;
const here = (meId: string) => useBuddy.getState().meId === meId;

async function askGroup() {
  const { meId } = useBuddy.getState();
  // Asked for somebody who has left since: never sent as the next person.
  waiting.filter((w) => w.meId !== meId).forEach((w) => w.failed(new Error("Another person signed in.")));
  waiting = waiting.filter((w) => w.meId === meId);
  const items: Asked[] = [];
  for (const asked of waiting) if (items.length < BUDDY_CARD_LIMITS.perRequest && !items.some((i) => same(i, asked))) items.push(asked);
  const group = waiting.filter((w) => items.some((i) => same(i, w)));
  waiting = waiting.filter((w) => !group.includes(w));
  if (!group.length) return;
  next = Date.now() + GAP_MS;
  if (waiting.length) plan();
  try {
    const { cards } = await asMe(() => buddyChatApi.cards(items.map((i) => i.item)));
    if (!here(meId)) throw new Error("Another person signed in.");
    for (const asked of group) asked.done(cards[items.findIndex((i) => same(i, asked))]);
  } catch (error) {
    if (statusOf(error) === 429) next = Date.now() + (retryAfterOf(error) ?? 60) * 1000;
    group.forEach((asked) => asked.failed(error));
  }
}

function plan() {
  timer ??= setTimeout(() => {
    timer = undefined;
    void askGroup();
  }, Math.max(TOGETHER_MS, next - Date.now()));
}

const ask = (meId: string, item: BuddyCardItem) =>
  new Promise<BuddyCard>((done, failed) => {
    waiting.push({ meId, item, done, failed });
    plan();
  });

/** By a clock that nobody can set: when each answer came. */
const answeredAt = new Map<string, number>();

/** For the tests: as in a new tab. */
export function forgetAsked() {
  clearTimeout(timer);
  timer = undefined;
  waiting = [];
  next = 0;
  answeredAt.clear();
}

/** The answer goes after its minute, also when asking again failed or nobody looks at it. */
function dropLater(client: QueryClient, key: ReturnType<typeof cardKey>, wait = KEPT_MS) {
  setTimeout(() => {
    const query = client.getQueryCache().find({ queryKey: key, exact: true });
    const name = key.join();
    const answered = answeredAt.get(name);
    if (!query || answered === undefined) {
      answeredAt.delete(name);
      return;
    }
    // The later of the two: the clock of the computer can be set back, and the other one may stand still while the computer sleeps.
    const age = Math.max(Date.now() - query.state.dataUpdatedAt, performance.now() - answered);
    // Too early, or there is a newer answer: again when its time is over.
    if (age < KEPT_MS) return dropLater(client, key, KEPT_MS - age);
    answeredAt.delete(name);
    if (!query.getObserversCount()) return client.getQueryCache().remove(query);
    query.setState({ ...query.state, data: undefined, dataUpdatedAt: 0, status: query.state.status === "success" ? "pending" : query.state.status });
  }, wait);
}

export type CardShown = BuddyCard | "loading" | "failed";

export function useItemCard(item: BuddyCardItem, inView: boolean): CardShown {
  const client = useQueryClient();
  const meId = useBuddy((s) => s.meId);
  const key = cardKey(meId, item);
  const { data, error, isFetching } = useQuery({
    queryKey: key,
    queryFn: async () => {
      const card = await ask(meId, item);
      const name = key.join();
      const running = answeredAt.has(name);
      answeredAt.set(name, performance.now());
      // One timer for each card: it goes on for a newer answer.
      if (!running) dropLater(client, key);
      return card;
    },
    enabled: inView && meId !== "",
    retry: false,
    staleTime: ASK_AGAIN_MS,
    gcTime: KEPT_MS,
    refetchInterval: ASK_AGAIN_MS,
    refetchOnWindowFocus: "always"
  });
  // The server refused the last question: that counts more than the answer before it. Without a connection the minute runs out by itself.
  if (data && !statusOf(error)) return data;
  return isFetching || !inView ? "loading" : "failed";
}

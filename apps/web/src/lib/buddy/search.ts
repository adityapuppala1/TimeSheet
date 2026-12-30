/**
 * WHAT: the message search of Buddy Chat, held in memory only, so that the words are in no address and in none of the browser's
 * storage. It stays while somebody looks at a hit, and is forgotten with the rest at sign-out.
 *
 * ONLY THE NEWEST ASK COUNTS: every search and every "older" page gets a number, and an answer with an older number is dropped.
 */
import type { BuddyMessageView, BuddyPersonView, BuddySearchAnswer, BuddySearchChat, BuddySearchHit, BuddySearchInput } from "@timesheet/shared";
import { create } from "zustand";
import { buddyChatApi } from "../../services/buddy-chat-api";
import { sayError } from "./errors";

export type SearchWhen = "ANY" | "TODAY" | "WEEK" | "RANGE";
export interface SearchForm {
  text: string;
  /** null: all chats. */
  chatId: number | null;
  personId: string;
  when: SearchWhen;
  /** Days as `yyyy-mm-dd`, for RANGE. */
  from: string;
  to: string;
  hasLink: boolean;
  /** "ANY" for every message, with a file or without. */
  fileKind: "ANY" | NonNullable<BuddySearchInput["fileKind"]>;
}
export const EMPTY_FORM: SearchForm = { text: "", chatId: null, personId: "", when: "ANY", from: "", to: "", hasLink: false, fileKind: "ANY" };

/** Midnight at the start of a day in the person's own time zone, `plus` days later. */
function startOf(day: string | Date, plus = 0): string {
  const at = typeof day === "string" ? new Date(`${day}T00:00:00`) : new Date(day.getFullYear(), day.getMonth(), day.getDate());
  at.setDate(at.getDate() + plus);
  return at.toISOString();
}

export const BAD_DAY = "Choose a real day, with four digits for the year.";
/** While a year is being typed the browser hands over days such as 0002-03-01. */
function isDay(day: string) {
  if (!/^[1-9]\d{3}-\d\d-\d\d$/.test(day) || day.startsWith("9999")) return false;
  const at = new Date(`${day}T00:00:00`);
  return !Number.isNaN(at.getTime()) && at.getDate() === Number(day.slice(8));
}
/** What is wrong with the chosen days, or null. */
export function daysProblem({ when, from, to }: Pick<SearchForm, "when" | "from" | "to">): string | null {
  if (when !== "RANGE") return null;
  if ([from, to].some((day) => day && !isDay(day))) return BAD_DAY;
  return from && to && to < from ? "The last day is before the first one." : null;
}

/** What is wrong with the form, or what to send. */
export function searchBody(form: SearchForm, now = new Date()): { body: BuddySearchInput } | { problem: string } {
  const text = form.text.trim();
  if (!text) return { problem: "Write what you are looking for." };
  const days = daysProblem(form);
  if (days) return { problem: days };
  const body: BuddySearchInput = { text };
  if (form.chatId !== null) body.chatId = form.chatId;
  if (form.personId) body.personId = form.personId;
  if (form.hasLink) body.hasLink = true;
  if (form.fileKind !== "ANY") body.fileKind = form.fileKind;
  if (form.when === "TODAY") body.from = startOf(now);
  if (form.when === "WEEK") body.from = startOf(now, -6);
  if (form.when === "RANGE") {
    if (form.from) body.from = startOf(form.from);
    if (form.to) body.to = startOf(form.to, 1);
  }
  return { body };
}

export interface SearchState {
  form: SearchForm;
  /** What the shown hits were asked with; null before the first search. */
  asked: BuddySearchInput | null;
  status: "idle" | "searching" | "ready" | "error";
  older: boolean;
  hits: BuddySearchHit[];
  chats: Record<number, BuddySearchChat>;
  people: Record<string, BuddyPersonView>;
  cursor: string | null;
  incomplete: boolean;
  error: string | null;
}
const empty = (): SearchState => ({ form: EMPTY_FORM, asked: null, status: "idle", older: false, hits: [], chats: {}, people: {}, cursor: null, incomplete: false, error: null });

export const useSearch = create<SearchState>(empty);
const set = useSearch.setState;
const get = useSearch.getState;

let turn = 0;

type Which = (hit: BuddySearchHit) => boolean;
/** What was dropped while a search is on its way: its answer may be from before that. */
let meanwhile: Which[] = [];
/** These may not be shown any more. */
export function dropHits(which: Which) {
  if (get().status === "searching" || get().older) meanwhile.push(which);
  if (get().hits.some(which)) set((s) => ({ hits: s.hits.filter((hit) => !which(hit)) }));
}
/** Deleted, or not the text that was found any more. */
export function checkHits(chatId: number, messages: readonly BuddyMessageView[]) {
  if (get().status === "idle") return;
  const now = new Map(messages.map((m) => [m.seq, m]));
  dropHits((hit) => {
    const message = hit.chatId === chatId ? now.get(hit.seq) : undefined;
    return Boolean(message && (message.deleted || (message.editedAt ?? "") > (hit.editedAt ?? "")));
  });
}

export function clearSearch() {
  turn += 1;
  set(empty(), true);
}
export const setForm = (patch: Partial<SearchForm>) => set((s) => ({ form: { ...s.form, ...patch }, error: null, ...(s.status === "error" && !s.asked ? { status: "idle" as const } : { error: s.status === "error" ? s.error : null }) }));

/** Searching in one chat (or in all, with null). Hits of another scope go; the words and the other filters stay. */
export function scopeTo(chatId: number | null) {
  if (get().form.chatId === chatId) return;
  turn += 1;
  set((s) => ({ ...empty(), form: { ...s.form, chatId, personId: "" } }), true);
}

const taken = (answer: BuddySearchAnswer, before: Pick<SearchState, "hits" | "chats" | "people">) => ({
  hits: [...before.hits, ...answer.hits.filter((hit) => !meanwhile.some((gone) => gone(hit)) && !before.hits.some((held) => held.chatId === hit.chatId && held.seq === hit.seq))],
  chats: { ...before.chats, ...Object.fromEntries(answer.chats.map((c) => [c.id, c])) },
  people: { ...before.people, ...Object.fromEntries(answer.people.map((p) => [p.id, p])) },
  cursor: answer.cursor,
  status: "ready" as const,
  error: null
});

export async function runSearch() {
  const mine = ++turn;
  const made = searchBody(get().form);
  if ("problem" in made) {
    set({ status: "error", error: made.problem, asked: null, hits: [], cursor: null, incomplete: false, older: false });
    return;
  }
  meanwhile = [];
  set({ status: "searching", asked: made.body, error: null, hits: [], cursor: null, incomplete: false, older: false });
  try {
    const answer = await buddyChatApi.search(made.body);
    if (mine === turn) set({ ...taken(answer, { hits: [], chats: {}, people: {} }), incomplete: answer.incomplete });
  } catch (error) {
    if (mine === turn) set({ status: "error", error: sayError(error, "The search did not work. Try again.") });
  }
}

export async function searchOlder() {
  const { asked, cursor, older } = get();
  if (!asked || !cursor || older) return;
  const mine = ++turn;
  meanwhile = [];
  set({ older: true, error: null });
  try {
    const answer = await buddyChatApi.search({ ...asked, cursor });
    if (mine === turn) set((s) => ({ ...taken(answer, s), incomplete: s.incomplete || answer.incomplete, older: false }));
  } catch (error) {
    if (mine === turn) set({ older: false, error: sayError(error, "The search did not work. Try again.") });
  }
}

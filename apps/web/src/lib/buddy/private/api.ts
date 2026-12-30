/**
 * WHAT: every request of Private chat to our server (/api/buddy/private; contract: packages/shared/src/buddy-private.ts).
 *
 * EVERY REQUEST HAS A TIME LIMIT, a new sign-in token in the middle of it included: the engine does one thing after another, so one that never
 * answers would hold up all that waits behind it.
 *
 * NEVER SENT AGAIN BY ITSELF. After a refused token the normal client would repeat a request on its own, without anybody asking whether this tab
 * still holds the lock, and maybe as the next person of this browser. So that is done here: `before` runs right before each try.
 *
 * AN ERROR HOLDS NO BODY. The client's own errors carry the whole request, with the password or the sealed copies in it. What leaves this file is
 * a `PrivateRefusal` with the code and the server's sentence (refusal.ts).
 *
 * NO ANSWER IS USED UNCHECKED: each goes through answers.ts, and one of another form is NO_ANSWER.
 */
import type { BuddyPrivateDeviceInput, BuddyPrivateReportInput, BuddyPrivateSendInput } from "@timesheet/shared";
import type { AxiosRequestConfig } from "axios";
import { api, currentAccessToken, freshAccessToken } from "../../../services/api";
import { tokenSubject } from "../token";
import { answers } from "./answers";
import type { KeyRoutes } from "./olm";
import { NO_ANSWER, OTHER_PERSON, PrivateRefusal, refusalOf } from "./refusal";

export const PRIVATE_LIMIT_MS = 20_000;

async function inTime<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const cut = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new PrivateRefusal(NO_ANSWER));
      cut.abort();
    }, PRIVATE_LIMIT_MS);
  });
  try {
    return await Promise.race([work(cut.signal), late]);
  } finally {
    clearTimeout(timer);
  }
}

type Before = () => Promise<void>;
type Method = "GET" | "POST" | "DELETE";
const isOfRequest = (error: unknown) => Boolean((error as { response?: unknown }).response || (error as { isAxiosError?: boolean }).isAxiosError);

/** `me`: whose requests these are. None goes out as anybody else. */
export function privateRoutes(me: string) {
  const once = async (method: Method, path: string, data: unknown, before?: Before): Promise<unknown> => {
    // Nothing waits between this and the request.
    await before?.();
    if (tokenSubject(currentAccessToken()) !== me) throw new PrivateRefusal(OTHER_PERSON);
    return inTime(async (signal) => (await api.request<unknown>({ method, url: `/buddy/private${path}`, data, signal, _retry: true } as AxiosRequestConfig)).data);
  };
  const ask = async <T>(method: Method, path: string, read: (answer: unknown) => T, data?: unknown, before?: Before): Promise<T> => {
    try {
      return read(await once(method, path, data, before));
    } catch (error) {
      // What `before` threw is not about the request.
      if (!isOfRequest(error)) throw error;
      const refusal = refusalOf(error);
      if (refusal.status !== 401) throw refusal;
    }
    try {
      await inTime(() => freshAccessToken());
      return read(await once(method, path, data, before));
    } catch (error) {
      throw isOfRequest(error) ? refusalOf(error) : error;
    }
  };
  const get = <T>(path: string, read: (answer: unknown) => T) => ask("GET", path, read);
  const post = <T>(path: string, read: (answer: unknown) => T, body: unknown = {}) => ask("POST", path, read, body);
  const keys: KeyRoutes = {
    upload: (body) => post("/keys/upload", answers.uploaded, body),
    query: (body) => post("/keys/query", answers.queried, body),
    claim: (body) => post("/keys/claim", answers.claimed, body),
    identity: (body) => post("/keys/identity", answers.nothing, body),
    approve: (device, signatures) => post(`/devices/${encodeURIComponent(device)}/approve`, answers.nothing, signatures),
    signatures: (body) => post("/keys/signatures", answers.nothing, body)
  };
  return {
    keys,
    state: () => get("/state", answers.state),
    addDevice: (body: BuddyPrivateDeviceInput) => post("/devices", answers.newDevice, body),
    startAgain: (body: BuddyPrivateDeviceInput) => post("/start-again", answers.newDevice, body),
    removeDevice: (id: string) => ask("DELETE", `/devices/${encodeURIComponent(id)}`, answers.nothing),
    share: () => post("/devices/here/share", answers.share),
    people: (q: string) => get("/people" + (q && `?q=${encodeURIComponent(q)}`), answers.people),
    chats: () => get("/chats", answers.chats),
    openChat: (userId: string) => post("/chats", answers.chat, { userId }),
    events: (userId: string) => get(`/events/${encodeURIComponent(userId)}`, answers.events),
    /** `before`: asked right before each try. */
    send: (chatId: number, body: BuddyPrivateSendInput, before: Before) => ask("POST", `/chats/${chatId}/messages`, answers.sent(chatId, body.id), body, before),
    inbox: ({ after, removedAfter }: { after?: string; removedAfter?: string } = {}) => {
      const query = new URLSearchParams({ ...(after ? { after } : {}), ...(removedAfter ? { removedAfter } : {}) }).toString();
      return get("/inbox" + (query && `?${query}`), answers.inbox);
    },
    /** The one request with readable text in it. */
    report: (body: BuddyPrivateReportInput) => post("/reports", answers.reported, body),
    received: (ids: string[]) => post("/inbox/received", answers.nothing, { ids })
  };
}
export type PrivateRoutes = ReturnType<typeof privateRoutes>;

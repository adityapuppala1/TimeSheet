// @vitest-environment jsdom
/** Private chat's requests: a time limit for each, no second try behind anybody's back, never as somebody else, and no content in an error. */
import axios, { AxiosError, type AxiosRequestConfig, type AxiosResponse } from "axios";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PRIVATE_LIMIT_MS, privateRoutes } from "../../src/lib/buddy/private/api";
import { NO_ANSWER, OTHER_PERSON, PrivateRefusal } from "../../src/lib/buddy/private/refusal";
import { api, setAccessToken } from "../../src/services/api";
import { tokenOf } from "./buddy-harness";

const server = vi.fn<(config: AxiosRequestConfig) => Promise<unknown>>();
const before = vi.fn(async () => undefined);
const adapter = api.defaults.adapter;
beforeEach(() => {
  vi.useFakeTimers();
  // The renewal of the token goes past `api`.
  axios.defaults.adapter = api.defaults.adapter = async (config) => ({ data: await server(config), status: 200, statusText: "", headers: {}, config }) as AxiosResponse;
  setAccessToken(tokenOf("asha"));
  before.mockResolvedValue(undefined);
});
afterEach(() => {
  axios.defaults.adapter = api.defaults.adapter = adapter;
  setAccessToken(null);
  vi.useRealTimers();
  vi.resetAllMocks();
});
const refuse = (config: AxiosRequestConfig, status: number, data: object = {}) => {
  throw new AxiosError("no", "X", config as never, {}, { status, data, statusText: "", headers: {}, config: config as never });
};
const ID = "0b9d1c1e-7f5a-4a3e-9d6e-2f1c3b4a5d6e";
const send = () => privateRoutes("asha").send(1, { id: ID, text: "SECRET" } as never, before);
const SENT = { id: ID, chatId: 1, seq: 1, sentAt: "2026-12-30T10:00:00.000Z" };
const thrown = (work: Promise<unknown>) => work.then(() => null, (error: PrivateRefusal) => error);

it("a server that never answers: over after the limit, and it is not sent again", async () => {
  server.mockReturnValue(new Promise(() => undefined));
  const all = [send(), privateRoutes("asha").state(), privateRoutes("asha").keys.query({}), privateRoutes("asha").inbox(), privateRoutes("asha").removeDevice("d")].map(thrown);
  await vi.advanceTimersByTimeAsync(PRIVATE_LIMIT_MS + 1);
  for (const error of await Promise.all(all)) expect(error).toMatchObject({ code: NO_ANSWER, final: false });
  expect(server).toHaveBeenCalledTimes(5);
  expect(server.mock.calls.every(([config]) => config.signal!.aborted)).toBe(true);
});

it("a token that is refused, and a new one that never comes: over after the limit as well", async () => {
  let end = () => {};
  const never = new Promise((_, reject) => { end = () => reject(new Error("over")); });
  server.mockImplementation(async (config) => (config.url!.includes("refresh") ? never : refuse(config, 401)));
  const error = thrown(send());
  await vi.advanceTimersByTimeAsync(PRIVATE_LIMIT_MS + 1);
  expect(await error).toMatchObject({ code: NO_ANSWER });
  expect(server.mock.calls.filter(([config]) => config.url!.includes("messages"))).toHaveLength(1);
  // The next test asks for a token as well, and there is only one such request at a time.
  setAccessToken(null);
  end();
  await vi.advanceTimersByTimeAsync(1000);
});

it("asks right before each try, and what that says ends it", async () => {
  let tries = 0;
  server.mockImplementation(async (config) => (config.url!.includes("refresh") ? { accessToken: tokenOf("asha") } : ++tries === 1 ? refuse(config, 401) : SENT));
  expect(await send()).toEqual(SENT);
  expect(before).toHaveBeenCalledTimes(2);
  tries = 0;
  const closed = new Error("closed");
  before.mockResolvedValueOnce(undefined).mockRejectedValueOnce(closed);
  expect(await thrown(send())).toBe(closed);
  expect(tries).toBe(1);
});

it("never as another person: not at first, and not after a new token", async () => {
  setAccessToken(tokenOf("ben"));
  expect(await thrown(send())).toMatchObject({ code: OTHER_PERSON });
  expect(server).not.toHaveBeenCalled();
  setAccessToken(tokenOf("asha"));
  server.mockImplementation(async (config) => (config.url!.includes("refresh") ? { accessToken: tokenOf("ben") } : refuse(config, 401)));
  expect(await thrown(send())).toMatchObject({ code: OTHER_PERSON });
  expect(server.mock.calls.filter(([config]) => config.url!.includes("messages"))).toHaveLength(1);
});

it("an answer of another form is no answer: nobody knows what the server did", async () => {
  const asha = privateRoutes("asha");
  const page = "<!doctype html><title>Sign in to the network</title>";
  const all: (() => Promise<unknown>)[] = [
    send,
    ...[asha.state, asha.share, asha.chats].map((ask) => () => ask()),
    () => asha.inbox(),
    () => asha.people(""),
    () => asha.openChat("ben"),
    () => asha.events("ben"),
    () => asha.received(["1"]),
    () => asha.removeDevice("d"),
    ...(["upload", "query", "claim", "identity", "signatures"] as const).map((name) => () => asha.keys[name]({} as never))
  ];
  for (const answer of [page, [], 7]) {
    server.mockResolvedValue(answer);
    for (const ask of all) expect(await thrown(ask()), String(ask)).toMatchObject({ code: NO_ANSWER, final: false });
  }
  // About another message, another chat, or without a place and a time.
  for (const wrong of [{ ...SENT, id: ID.replace("0", "1") }, { ...SENT, chatId: 2 }, { ...SENT, seq: 0 }, { ...SENT, sentAt: "now" }, { id: ID }]) {
    server.mockResolvedValue(wrong);
    expect(await thrown(send())).toMatchObject({ code: NO_ANSWER, final: false });
  }
  server.mockResolvedValue("");
  expect(await thrown(asha.received(["1"]))).toBeNull();
});

it("a wait that the server asks for has a limit in both directions", () => {
  const wait = (retryAfterSeconds: unknown) => new PrivateRefusal("X", 429, undefined, { retryAfterSeconds }).retryAfterMs;
  expect([0.01, 30, 86_400, 1e300, Infinity, 0, -5, "soon", undefined].map(wait)).toEqual([1_200, 30_000, 300_000, 300_000, 300_000, undefined, undefined, undefined, undefined]);
});

it("an error has the server's code and sentence, and nothing of what was sent", async () => {
  server.mockImplementation(async (config) => refuse(config, 409, { code: "BUDDY_PRIVATE_DEVICES", message: "Try again.", details: { full: ["d"], retryAfterSeconds: 3 } }));
  const error = (await thrown(send()))!;
  expect(error).toMatchObject({ code: "BUDDY_PRIVATE_DEVICES", status: 409, say: "Try again.", final: true, retryAfterMs: 3000 });
  expect(JSON.stringify([error, error.stack, error.cause, Object.values(error)])).not.toContain("SECRET");
  for (const [status, final] of [[400, true], [404, true], [429, false], [500, false], [503, false]] as const) {
    server.mockImplementation(async (config) => refuse(config, status));
    expect((await thrown(send()))!.final).toBe(final);
  }
});

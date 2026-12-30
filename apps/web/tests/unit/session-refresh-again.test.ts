/** A refresh that fails is sent once more before the person is told that their session ended: another tab may have signed in again just then. Never more than once. */
import axios, { AxiosError, type InternalAxiosRequestConfig } from "axios";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, currentAccessToken, freshAccessToken, holdRequests, onSessionEnded, setAccessToken } from "../../src/services/api";
import { buddyChatApi } from "../../src/services/buddy-chat-api";

const refused = (config: object, status = 401) => new AxiosError("refused", "ERR_BAD_REQUEST", config as InternalAxiosRequestConfig, null, { status, data: { message: "Session expired" }, statusText: "", headers: {}, config: config as InternalAxiosRequestConfig });
let good: string;
let stop: () => void;
const ended = vi.fn();
let refresh: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.useFakeTimers();
  ended.mockReset();
  stop = onSessionEnded(ended);
  good = "new";
  setAccessToken("old");
  // The API: only the good token opens anything.
  api.defaults.adapter = async (config) => {
    if (config.headers.Authorization !== `Bearer ${good}`) throw refused(config);
    return { data: "fine", status: 200, statusText: "", headers: {}, config };
  };
  refresh = vi.spyOn(axios, "post");
});
afterEach(() => {
  stop();
  vi.useRealTimers();
});
const settled = async <T>(p: Promise<T>) => {
  const all = p.then((v) => ({ v }), (error: unknown) => ({ error }));
  await vi.advanceTimersByTimeAsync(5_000);
  return all;
};

it("the second one gets a good cookie: nothing is said, and what was asked for comes", async () => {
  refresh.mockRejectedValueOnce(refused({})).mockResolvedValueOnce({ data: { accessToken: "new" } });
  const both = await settled(Promise.all([api.get("/a"), api.get("/b")]));
  expect(both).toMatchObject({ v: [{ data: "fine" }, { data: "fine" }] });
  // One pair for all requests that failed together.
  expect([refresh.mock.calls.length, ended.mock.calls.length]).toEqual([2, 0]);
});
it.each([401, 503])("both fail (%s): it says so once, and does not go on trying", async (status) => {
  refresh.mockImplementation(async () => Promise.reject(refused({}, status)));
  expect(await settled(api.get("/a"))).toHaveProperty("error");
  expect([refresh.mock.calls.length, ended.mock.calls, currentAccessToken()]).toEqual([2, [["expired"]], null]);
  // Signed out by now: one that fails is enough.
  expect(await settled(api.get("/a"))).toHaveProperty("error");
  expect([refresh.mock.calls.length, ended.mock.calls.length]).toEqual([3, 1]);
});
it("sends nothing while a person is told that they were signed out, and goes on with the next sign-in", async () => {
  refresh.mockImplementation(async () => Promise.reject(refused({})));
  const sent = vi.fn(api.defaults.adapter as (config: InternalAxiosRequestConfig) => Promise<never>);
  api.defaults.adapter = sent;
  holdRequests(true);
  expect(await settled(api.get("/a"))).toMatchObject({ error: { response: { status: 401 } } });
  expect(await settled(freshAccessToken())).toHaveProperty("error");
  expect([sent.mock.calls.length, refresh.mock.calls.length, ended.mock.calls.length]).toEqual([0, 0, 0]);
  setAccessToken("new");
  expect(await settled(api.get("/a"))).toMatchObject({ v: { data: "fine" } });
});
it("several refused together: the hold that begins with the first one stays, also for the live connection of the chat", async () => {
  refresh.mockImplementation(async () => Promise.reject(refused({})));
  const listener = onSessionEnded(() => holdRequests(true));
  expect(await settled(Promise.allSettled([api.get("/a"), api.get("/b"), api.get("/c")]))).toHaveProperty("v");
  const sent = vi.fn();
  api.defaults.adapter = sent;
  const connect = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
  const before = refresh.mock.calls.length;
  expect(await settled(api.get("/d"))).toMatchObject({ error: { code: "ERR_SIGNED_OUT" } });
  expect(await settled(buddyChatApi.openStream(true, new AbortController().signal))).toMatchObject({ error: { code: "ERR_SIGNED_OUT" } });
  expect([sent.mock.calls.length, connect.mock.calls.length, refresh.mock.calls.length - before, ended.mock.calls.length]).toEqual([0, 0, 0, 1]);
  // Signing out ends it.
  setAccessToken(null);
  await settled(buddyChatApi.openStream(true, new AbortController().signal));
  expect(connect).toHaveBeenCalledTimes(1);
  connect.mockRestore();
  listener();
});
it("whoever signs out meanwhile stays signed out", async () => {
  refresh.mockRejectedValue(refused({}));
  const asked = api.get("/a").catch((error: unknown) => ({ error }));
  await vi.advanceTimersByTimeAsync(100);
  setAccessToken(null);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(await asked).toHaveProperty("error");
  expect([refresh.mock.calls.length, ended.mock.calls.length]).toEqual([1, 0]);
});

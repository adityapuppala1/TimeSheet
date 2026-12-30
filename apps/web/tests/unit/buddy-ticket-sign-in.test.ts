// @vitest-environment jsdom
/** "Make a ticket" with the real client under it (services/api.ts): the text of a chat never becomes a ticket of the next person who signs in on this browser. */
import axios, { AxiosError, type InternalAxiosRequestConfig } from "axios";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { permissions } from "@timesheet/shared";
import { currentAccessToken, freshAccessToken, api as client, setAccessToken } from "../../src/services/api";
import { useAuthStore } from "../../src/store/auth";
import { message } from "./buddy-fixtures";
import { answers, API_NAMES, button, click, openMenu, page, settle, showPage, signIn, text, tidy, tokenOf, type } from "./buddy-harness";
import { act } from "react";

const api = vi.hoisted(() => ({}) as Record<string, ReturnType<typeof vi.fn>>);
vi.mock("../../src/services/buddy-chat-api", () => ({ buddyChatApi: api }));
for (const name of API_NAMES) api[name] = vi.fn();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ANSWERS: Record<string, unknown> = { "/projects": [{ id: "p1", name: "Website" }], "/ticket-types": [{ id: "t1", name: "TASK", color: null, isActive: true }], "/projects/p1/assignments": [] };
/** Whose cookie the browser has: a refresh gives a token of theirs. */
let cookie = "u1";
let old = "";
/** The tickets that reached the server with a token it takes, by whose token it was. */
let made: string[] = [];
const before = { client: client.defaults.adapter, plain: axios.defaults.adapter };

async function server(config: InternalAxiosRequestConfig) {
  const path = config.url!.replace(/^.*\/api(?=\/)/, "");
  const reply = (status: number, data: unknown) => {
    const response = { status, data, statusText: "", headers: {}, config };
    if (status >= 400) throw new AxiosError("refused", undefined, config, null, response);
    return response;
  };
  if (path.endsWith("/auth/refresh")) return reply(200, { accessToken: `${tokenOf(cookie)}-new` });
  if (path === "/tickets" && config.method === "post") {
    const token = String(config.headers.Authorization).slice("Bearer ".length);
    if (token === old) return reply(401, { message: "Token expired" });
    made.push(token);
    return reply(201, { id: "9d1c2b3a-1111-4222-8333-000000000050", key: "WEB-50" });
  }
  return reply(200, ANSWERS[path] ?? {});
}

beforeEach(async () => {
  answers(api);
  client.defaults.adapter = server;
  axios.defaults.adapter = server;
  made = [];
  cookie = "u1";
  old = tokenOf("u1");
  setAccessToken(old);
  api.token.mockImplementation(currentAccessToken);
  api.renew.mockImplementation(freshAccessToken);
  api.send.mockResolvedValue({ message: message(3, { senderId: "u1" }), people: [] });
  api.messages.mockResolvedValue(page([message(1, { html: "<p>Something private</p>" }), message(2)]));
  useAuthStore.setState({ user: { id: "u1", role: "EMPLOYEE", permissions: [permissions.TICKETS_WRITE], deniedModules: [] } as never });
  signIn({ can: { createGroups: true, sendFiles: false, useAi: false, linkCards: true } });
  await showPage();
  const row = document.querySelector<HTMLElement>('[data-seq="1"][data-message]')!;
  await act(async () => void row.dispatchEvent(new MouseEvent("pointerover", { bubbles: true })));
  await settle();
  await openMenu(row.querySelector('[aria-label="More"]'));
  await click(button("Make a ticket"));
  type(document.querySelector('[role="dialog"] input'), "Blank page");
  await settle(12);
});
afterEach(() => {
  tidy();
  setAccessToken(null);
  client.defaults.adapter = before.client;
  axios.defaults.adapter = before.plain;
  for (const fn of Object.values(api)) fn.mockReset();
  useAuthStore.setState({ user: null });
});

it("another person signed in in another tab: no ticket, no message, and the text is gone from the screen", async () => {
  cookie = "u9";
  await click(button("Create ticket"));
  await settle(12);
  expect(made).toEqual([]);
  expect(api.send).not.toHaveBeenCalled();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(text()).not.toContain("Something private");
});
it("only the access token ran out: it is renewed, and there is one ticket of the same person", async () => {
  await click(button("Create ticket"));
  await settle(12);
  expect(made).toEqual([`${tokenOf("u1")}-new`]);
  expect(api.send).toHaveBeenCalledTimes(1);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

/** The chat page or any Buddy Chat part on its own, with a made-up server behind it. The test file mocks services/buddy-chat-api with `api`. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { vi } from "vitest";
import { start, stop } from "../../src/lib/buddy/engine";
import { useBuddy } from "../../src/lib/buddy/store";
import { BuddyChatPage } from "../../src/pages/BuddyChat";
import { chatView, message, status, summary } from "./buddy-fixtures";

export type Api = Record<string, ReturnType<typeof vi.fn>>;
export const API_NAMES = ["search", "report", "reportsWaiting", "reports", "openReport", "reporter", "decide", "notice", "choices", "saveChoices", "unread", "chats", "chat", "messages", "changes", "send", "cards", "summarise", "improve", "translate", "draftTicket", "aiReceiver", "edit", "react", "reads", "read", "draft", "members", "role", "removeMember", "leave", "mine", "contacts", "contact", "catchUp", "view", "typing", "openStream", "renew", "token", "people", "peopleStatus", "thread", "startFile", "putPart", "upload", "finishFile", "dropFile", "pending", "sendRest", "dropPending", "fileContent", "fileDownload", "filePreview", "play", "forward", "pin", "library", "reportFile", "createGroup", "change", "addMembers", "groupSources", "groupPeople", "startPicture", "pictureWaiting", "removePicture", "picturePreview", "pictureContent"];

export const page = (messages: ReturnType<typeof message>[], patch = {}) => ({ messages, people: chatView(1).people, olderMore: false, newerMore: false, changeSeq: messages.at(-1)?.changeSeq ?? 0, ...patch });
export const nothingNew = (changeSeq = 2) => ({ messages: [], people: [], changeSeq, more: false });
export const upTo = (last: number, first = 1) => Array.from({ length: last - first + 1 }, (_, i) => message(first + i));
export const tokenOf = (id: string) => `x.${btoa(JSON.stringify({ sub: id, userId: id, id }))}.y`;
export const failure = (code: number) => ({ response: { status: code, data: {} } });

export function answers(api: Api) {
  api.unread.mockResolvedValue({ messages: 0, requests: 0 });
  api.chats.mockResolvedValue({ chats: [summary(1, { name: "Meera Joshi" }), summary(2, { name: "Launch", kind: "GROUP", otherId: null })], people: chatView(1).people, cursor: null });
  api.chat.mockImplementation(async (id: number) => chatView(id));
  api.messages.mockResolvedValue(page(upTo(2)));
  api.changes.mockResolvedValue(nothingNew());
  api.catchUp.mockResolvedValue({ chats: [], closed: [], people: [], list: { chats: [], people: [], cursor: null }, unread: { messages: 0, requests: 0 } });
  api.contacts.mockResolvedValue({ buddies: [], incoming: [], outgoing: [], blocked: [] });
  api.openStream.mockImplementation(() => new Promise(() => {}));
  api.reportsWaiting.mockResolvedValue({ mayReview: false, waiting: null, needsReviewer: false });
  for (const quiet of ["draft", "view", "typing", "read", "renew"]) api[quiet].mockResolvedValue(undefined);
  api.aiReceiver.mockResolvedValue({ place: "OUTSIDE", names: ["Anthropic"], near: [] });
  api.token.mockReturnValue(null);
  api.pending.mockResolvedValue({ pending: [] });
  api.peopleStatus.mockResolvedValue({ people: [] });
  api.dropFile.mockResolvedValue(undefined);
  api.groupSources.mockResolvedValue({ departments: [], projects: [], joinedDays: [] });
  api.pictureWaiting.mockResolvedValue({ upload: null });
  for (const bytes of ["fileContent", "fileDownload", "filePreview", "reportFile", "picturePreview", "pictureContent"]) api[bytes].mockResolvedValue(new Blob(["x"]));
}

let roots: Root[] = [];
export const settle = async (turns = 6) => {
  for (let i = 0; i < turns; i++) await act(async () => void (await new Promise((r) => setTimeout(r, 5))));
};
/** The engine as after a good connection. */
export const signIn = (patch = {}, meId = "u1") => {
  start({ meId, status: status(patch), recheck: async () => undefined });
  useBuddy.setState({ connection: "live" });
};
export async function show(element: ReactElement, path = "/app") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: "*", element }], { initialEntries: [path] });
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  roots.push(root);
  act(() => root.render(createElement(QueryClientProvider, { client }, createElement(RouterProvider, { router }))));
  await settle();
  return { router, client };
}
export async function showPage(path = "/app/chat/1") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const element = createElement(BuddyChatPage);
  const router = createMemoryRouter([{ path: "/app/chat", element }, { path: "/app/chat/:chatId", element }], { initialEntries: [path] });
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  roots.push(root);
  act(() => root.render(createElement(QueryClientProvider, { client }, createElement(RouterProvider, { router }))));
  await settle();
  const go = async (to: string) => {
    await act(async () => void (await router.navigate(to)));
    await settle();
  };
  return { router, client, go };
}
export const leave = () => {
  act(() => roots.forEach((r) => r.unmount()));
  roots = [];
};
export const tidy = () => {
  leave();
  stop();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
};
export const text = () => document.body.textContent ?? "";
export const button = (name: string | RegExp) =>
  [...document.querySelectorAll<HTMLElement>("button, [role=menuitem], [role=switch]")].find((b) => {
    const label = b.getAttribute("aria-label") ?? b.textContent?.trim() ?? "";
    return typeof name === "string" ? label === name : name.test(label);
  });
export const click = async (el: Element | undefined | null) => {
  if (!el) throw new Error("Nothing to click");
  await act(async () => void el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
  await settle();
};
/** Radix menus open on pointerdown or a key. */
export const openMenu = async (el: Element | undefined | null) => {
  if (!el) throw new Error("No menu");
  await act(async () => void el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  await settle();
};
export function type(el: Element | null, value: string) {
  const input = el as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

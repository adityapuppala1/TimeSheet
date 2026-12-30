// @vitest-environment jsdom
/** Files in Buddy Chat: uploading and going on after a break, what only the sender sees, what is shown of a file, the library and forwarding. */
import { NO_BUDDY_AI } from "@timesheet/shared";
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BuddyFileView, BuddyPending, BuddyUpload } from "@timesheet/shared";
import { handleEvent, stop } from "../../src/lib/buddy/engine";
import { fileWords, localProblem, mayHoldPlace, sizeText } from "../../src/lib/buddy/files";
import { searchBody, EMPTY_FORM } from "../../src/lib/buddy/search";
import { useBuddy } from "../../src/lib/buddy/store";
import { addFiles, pauseUpload, removeUpload, restoreUploads, resumeUpload, useUploads } from "../../src/lib/buddy/uploads";
import { FilesFigures } from "../../src/components/buddy/dashboard/FilesHealth";
import { MessageFiles } from "../../src/components/buddy/files/MessageFiles";
import { chatSource } from "../../src/components/buddy/files/source";
import { chatView, message, status } from "./buddy-fixtures";
import { answers, API_NAMES, button, click, openMenu, page, settle, show, showPage, signIn, text, tidy } from "./buddy-harness";

const api = vi.hoisted(() => ({}) as Record<string, ReturnType<typeof vi.fn>>);
vi.mock("../../src/services/buddy-chat-api", () => ({ buddyChatApi: api }));
vi.mock("../../src/lib/buddy-shell", async (original) => ({ ...(await original<object>()), useBuddyStatus: () => ({ data: useBuddy.getState().status, refetch: async () => ({ data: useBuddy.getState().status }) }) }));
const toasts = vi.hoisted(() => [] as string[]);
vi.mock("../../src/components/ui/toaster", () => {
  const toast = (title: string) => toasts.push(title);
  toast.success = toast.error = toast;
  toast.dismiss = () => {};
  return { toast, Toaster: () => null };
});
for (const name of API_NAMES) api[name] = vi.fn();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView ??= () => {};
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
URL.createObjectURL ??= () => "blob:x";
URL.revokeObjectURL ??= () => {};

const MB = 1024 * 1024;
const sends = () => status({ can: { createGroups: true, sendFiles: true, useAi: NO_BUDDY_AI } });
const upload = (patch: Partial<BuddyUpload> = {}): BuddyUpload => ({ id: "f1", name: "plan.pdf", kind: "DOCUMENT", bytes: 10, partBytes: 4, parts: 3, stored: [], state: "UPLOADING", problem: null, scannerAway: false, ...patch });
const view = (patch: Partial<BuddyFileView> = {}): BuddyFileView => ({ id: "f1", kind: "DOCUMENT", name: "plan.docx", bytes: 2048, contentType: "application/octet-stream", shown: null, preview: false, width: null, height: null, withdrawn: false, ...patch }) as BuddyFileView;
const pdf = (name = "plan.pdf", size = 10) => new File([new Uint8Array(size)], name, { lastModified: 111 });
const items = () => useUploads.getState().items;

beforeEach(() => {
  answers(api);
  toasts.length = 0;
  sessionStorage.clear();
  signIn({ can: { createGroups: true, sendFiles: true, useAi: NO_BUDDY_AI } });
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
});
afterEach(() => {
  stop();
  tidy();
  for (const fn of Object.values(api)) fn.mockReset();
});

describe("words and limits", () => {
  it("says sizes, kinds that can hold a place, and what can't be added", () => {
    expect([sizeText(12), sizeText(2048), sizeText(3 * MB)]).toEqual(["12 B", "2 KB", "3.0 MB"]);
    expect(["a.mp4", "a.heic", "a.m4a", "a.jpg", "a.pdf"].map(mayHoldPlace)).toEqual([true, true, true, false, false]);
    expect(localProblem("a.exe", 5, 100)).toBeTruthy();
    expect(localProblem("a.jpg", 31 * MB, 100)).toBe("A picture can have 30 MB at most here.");
    expect(localProblem("a.pdf", 31 * MB, 100)).toBeNull();
    expect(fileWords([{ kind: "PICTURE", name: "a.jpg" }, { kind: "PICTURE", name: "b.jpg" }])).toBe("2 photos");
  });
  it("sends the file kind only when one is chosen", () => {
    expect(searchBody({ ...EMPTY_FORM, text: "x" })).toEqual({ body: { text: "x" } });
    expect(searchBody({ ...EMPTY_FORM, text: "x", fileKind: "VIDEO" })).toEqual({ body: { text: "x", fileKind: "VIDEO" } });
  });
});

describe("uploading", () => {
  it("sends the parts that are not there yet, and the tab remembers no name", async () => {
    api.startFile.mockResolvedValue(upload({ stored: [1] }));
    api.putPart.mockResolvedValue(undefined);
    api.finishFile.mockResolvedValue(upload({ state: "WAITING" }));
    addFiles(1, 0, [pdf()], 100);
    await settle();
    expect(api.putPart.mock.calls.map((c) => [c[2], (c[3] as Blob).size])).toEqual([[2, 4], [3, 2]]);
    expect(items()[0]).toMatchObject({ state: "checking", sent: 10 });
    expect(sessionStorage.getItem("buddy-uploads:u1")).toBe(JSON.stringify([{ c: 1, t: 0, id: "f1", size: 10, mod: 111, d: true }]));
  });
  it("can be paused, gone on with and given up", async () => {
    api.startFile.mockResolvedValue(upload());
    api.upload.mockResolvedValue(upload({ stored: [1] }));
    api.putPart.mockImplementation(() => new Promise(() => {}));
    addFiles(1, 0, [pdf()], 100);
    await settle();
    const { key } = items()[0];
    pauseUpload(key);
    expect(items()[0].state).toBe("paused");
    expect((api.putPart.mock.calls[0][4] as AbortSignal).aborted).toBe(true);
    resumeUpload(key);
    await settle();
    expect(api.putPart.mock.calls.at(-1)![2]).toBe(2);
    removeUpload(key);
    expect(items()).toEqual([]);
    expect(api.dropFile).toHaveBeenCalledWith(1, "f1");
    expect(sessionStorage.getItem("buddy-uploads:u1")).toBeNull();
  });
  it("goes on after a reload once the same file is chosen again", async () => {
    sessionStorage.setItem("buddy-uploads:u1", JSON.stringify([{ c: 1, t: 0, id: "f1", size: 10, mod: 111, d: true }]));
    api.upload.mockResolvedValue(upload({ stored: [1] }));
    api.putPart.mockResolvedValue(undefined);
    api.finishFile.mockResolvedValue(upload({ state: "CLEAN" }));
    await restoreUploads(1, 0);
    expect(items()[0]).toMatchObject({ state: "need-file", sent: 4 });
    addFiles(1, 0, [pdf()], 100);
    await settle();
    expect(api.startFile).not.toHaveBeenCalled();
    expect(items()).toHaveLength(1);
    expect(items()[0].state).toBe("clean");
  });
  it("takes ten files and no more", () => {
    api.startFile.mockImplementation(() => new Promise(() => {}));
    expect(addFiles(1, 0, Array.from({ length: 11 }, (_, i) => pdf(`${i}.pdf`)), 100)).toContain("10 files");
    expect(items()).toHaveLength(10);
    expect(items().filter((i) => i.state === "uploading")).toHaveLength(3);
  });
  it("forgets everything at sign-out", async () => {
    api.startFile.mockResolvedValue(upload());
    api.putPart.mockImplementation(() => new Promise(() => {}));
    addFiles(1, 0, [pdf()], 100);
    await settle();
    stop();
    expect(items()).toEqual([]);
    expect(sessionStorage.getItem("buddy-uploads:u1")).toBeNull();
  });
});

describe("in the chat", () => {
  const openChat = async () => {
    api.chat.mockResolvedValue(chatView(1));
    const shown = await showPage("/app/chat/1");
    useBuddy.setState({ status: sends() });
    await settle();
    return shown;
  };
  it("offers a file button only where files may be sent, and warns before a video is sent", async () => {
    api.startFile.mockImplementation(() => new Promise(() => {}));
    await openChat();
    expect(button("Add a file")).toBeTruthy();
    await act(async () => void addFiles(1, 0, [new File(["x"], "clip.mp4")], 100));
    expect(text()).toContain("can contain the place where they were recorded");
    useBuddy.setState({ status: status() });
    await settle();
    expect(button("Add a file")).toBeUndefined();
  });
  it("sends the finished files with the message, and shows it as waiting", async () => {
    api.startFile.mockResolvedValue(upload({ partBytes: 16, parts: 1 }));
    api.putPart.mockResolvedValue(undefined);
    api.finishFile.mockResolvedValue(upload({ state: "WAITING" }));
    const pending = { id: "p9", chatId: 1, threadSeq: null, clientId: "c9", state: "WAITING", reason: null, html: "", files: [upload({ state: "WAITING" })] } as BuddyPending;
    api.send.mockResolvedValue({ pending });
    await openChat();
    await act(async () => void addFiles(1, 0, [pdf()], 100));
    await settle();
    api.pending.mockResolvedValue({ pending: [pending] });
    await click(button(/^Send/));
    expect(api.send).toHaveBeenCalledWith(1, expect.objectContaining({ files: ["f1"] }));
    expect(items()).toEqual([]);
    expect(text()).toContain("Only you can see this until it is sent.");
    expect(document.querySelector("[data-message-files]")).toBeNull();
  });
  it("takes files that are dropped or pasted on the chat", async () => {
    api.startFile.mockImplementation(() => new Promise(() => {}));
    await openChat();
    const transfer = { types: ["Files"], files: [pdf("drop.pdf")], getData: () => "" };
    const fire = (el: Element, type: string, key: string) => act(async () => void el.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { [key]: transfer })));
    const chat = document.querySelector('section[aria-label^="Chat with"]')!;
    await fire(chat, "dragenter", "dataTransfer");
    expect(text()).toContain("Drop files to add them");
    await fire(chat, "drop", "dataTransfer");
    expect(items().map((i) => i.name)).toEqual(["drop.pdf"]);
    expect(text()).not.toContain("Drop files to add them");
    transfer.files = [pdf("paste.pdf")];
    await fire(document.querySelector("[contenteditable=true]")!, "paste", "clipboardData");
    expect(items().map((i) => i.name)).toEqual(["drop.pdf", "paste.pdf"]);
  });
  it("shows what waits, with the reason of a refused file, and sends the rest", async () => {
    const pending: BuddyPending = { id: "p1", chatId: 1, threadSeq: null, clientId: "c1", state: "REFUSED", reason: null, html: "<p>here</p>", files: [upload({ id: "a", name: "bad.zip", state: "REFUSED", problem: "INFECTED" }), upload({ id: "b", name: "good.pdf", state: "CLEAN" })] } as BuddyPending;
    api.pending.mockResolvedValue({ pending: [pending] });
    api.sendRest.mockResolvedValue({ message: message(3, { senderId: "u1" }), people: [] });
    await openChat();
    expect(text()).toContain("Not sent. A file was refused.");
    expect(text()).toContain("bad.zip");
    api.pending.mockResolvedValue({ pending: [] });
    await click(button(/Send the rest/));
    expect(api.sendRest).toHaveBeenCalledWith(1, "p1");
    expect(document.querySelector("[data-waiting]")).toBeNull();
  });
  it("asks again about waiting messages when the server says files changed", async () => {
    await openChat();
    api.pending.mockClear();
    await act(async () => handleEvent({ kind: "files", chatId: 1 } as never));
    await settle();
    expect(api.pending).toHaveBeenCalledWith(1);
  });
  it("names a file as text, and says when one is gone", async () => {
    api.messages.mockResolvedValue(page([message(1, { html: "", files: [view({ name: "<img src=x onerror=1>.docx" }), view({ id: "f2", withdrawn: true })] })]));
    await openChat();
    expect(text()).toContain("<img src=x onerror=1>.docx");
    expect(document.querySelector("img[src=x]")).toBeNull();
    expect(text()).toContain("This file is no longer available.");
  });
  it("forwards a message to another chat", async () => {
    api.messages.mockResolvedValue(page([message(1, { files: [view()] })]));
    api.forward.mockResolvedValue({ message: message(5, { chatId: 2, senderId: "u1" }), people: [] });
    await openChat();
    await act(async () => void document.querySelector("[data-message]")!.dispatchEvent(new MouseEvent("pointerover", { bubbles: true })));
    await openMenu(document.querySelector("[data-message] [aria-label=More]"));
    await click([...document.querySelectorAll("[role=menuitem]")].find((item) => item.textContent?.trim() === "Forward"));
    await click([...document.querySelectorAll<HTMLInputElement>("input[name=forward-to]")][1]);
    await click([...document.querySelectorAll<HTMLElement>("[role=dialog] button")].find((b) => b.textContent === "Forward"));
    expect(api.forward).toHaveBeenCalledWith(1, 1, expect.objectContaining({ toChatId: 2, withText: true }));
    expect(api.forward.mock.calls[0][2]).not.toHaveProperty("fileIds");
    expect(toasts).toContain("Forwarded to Launch");
  });
  it("opens the library, with words for an empty kind and for a failure", async () => {
    api.library.mockResolvedValue({ files: [], links: [], messages: [], people: [], cursor: null });
    const shown = await openChat();
    await act(async () => void (await shown.router.navigate("/app/chat/1?panel=library")));
    await settle();
    expect(text()).toContain("No pictures or videos yet.");
    api.library.mockRejectedValue({ response: { status: 500, data: {} } });
    await click(button("Files"));
    expect(button(/Try again/)).toBeTruthy();
  });
  it("shows only web and mail links as links", async () => {
    const link = (url: string, seq: number) => ({ url, seq, threadSeq: null, senderId: "u2", sentAt: new Date().toISOString() });
    api.library.mockResolvedValue({ files: [], links: [link("https://example.com/a", 1), link(["javascript", "alert(1)"].join(":"), 2)], messages: [], people: [], cursor: null });
    const shown = await openChat();
    await act(async () => void (await shown.router.navigate("/app/chat/1?panel=library")));
    await click(button("Links"));
    const hrefs = [...document.querySelectorAll("aside[aria-label=Library] a")].map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual(["https://example.com/a", null]);
  });
});

describe("the viewer", () => {
  it("moves with the arrows, closes with Escape and releases the addresses", async () => {
    const made: string[] = [];
    const released: string[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => made[made.push(`blob:${made.length}`) - 1]);
    vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => void released.push(url));
    const files = ["a.jpg", "b.jpg"].map((name, i) => view({ id: `p${i}`, name, kind: "PICTURE", shown: "PICTURE" }));
    const { client } = await show(createElement(MessageFiles, { files, source: chatSource(1), by: "Meera", at: new Date().toISOString() }));
    client.clear();
    await click(button("Open picture: a.jpg"));
    expect(text()).toContain("1 of 2");
    const viewer = () => document.querySelector("[data-viewer]");
    await act(async () => void viewer()!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
    await settle();
    expect(text()).toContain("2 of 2");
    await act(async () => void viewer()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    await settle();
    expect(viewer()).toBeNull();
    // Only the two tiles still have one.
    expect(made.filter((url) => !released.includes(url))).toHaveLength(2);
  });
});

describe("the dashboard", () => {
  it("says in words when the scanner can't be reached", async () => {
    const files = { scanner: "AWAY", message: "Start the scanner.", checkedAt: null, definitionsAt: null, waiting: 2, oldestWaitingAt: null, sentToday: "FEW", refusedToday: null, usedBytes: 3 * MB, limitBytes: 100 * MB } as const;
    await show(createElement(FilesFigures, { files }));
    expect(text()).toContain("Can't be reached");
    expect(text()).toContain("Start the scanner.");
    expect(text()).toContain("Of 100 MB in your plan.");
  });
});

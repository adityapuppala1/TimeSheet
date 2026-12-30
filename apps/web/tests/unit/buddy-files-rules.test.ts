// @vitest-environment jsdom
/** What the screens do when the server's rules for files say no, or "not yet" (docs/API.md "Files"). */
import { NO_BUDDY_AI } from "@timesheet/shared";
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BuddyFileView, BuddyPending, BuddyUpload } from "@timesheet/shared";
import { backOnline, handleEvent, stop } from "../../src/lib/buddy/engine";
import { refusedNames } from "../../src/lib/buddy/files";
import { fitPicture, pictureInfo } from "../../src/lib/buddy/picture";
import { useBuddy } from "../../src/lib/buddy/store";
import { addFiles, BUSY_WORDS, EXPIRED_WORDS, pauseUpload, restoreUploads, resumeUpload, SLOW_WORDS, useUploads } from "../../src/lib/buddy/uploads";
import { FilesFigures } from "../../src/components/buddy/dashboard/FilesHealth";
import { MessageFiles } from "../../src/components/buddy/files/MessageFiles";
import { chatSource } from "../../src/components/buddy/files/source";
import { chatView, message, status } from "./buddy-fixtures";
import { answers, API_NAMES, button, click, openMenu, page, settle, show, showPage, signIn, text, tidy } from "./buddy-harness";

const api = vi.hoisted(() => ({}) as Record<string, ReturnType<typeof vi.fn>>);
vi.mock("../../src/services/buddy-chat-api", () => ({ buddyChatApi: api }));
vi.mock("../../src/lib/buddy-shell", async (original) => ({ ...(await original<object>()), useBuddyStatus: () => ({ data: useBuddy.getState().status, refetch: async () => ({ data: useBuddy.getState().status }) }) }));
vi.mock("../../src/components/ui/toaster", () => {
  const toast = () => {};
  toast.success = toast.error = toast.dismiss = toast;
  return { toast, Toaster: () => null };
});
for (const name of API_NAMES) api[name] = vi.fn();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView ??= () => {};
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
URL.createObjectURL ??= () => "blob:x";
URL.revokeObjectURL ??= () => {};

const upload = (patch: Partial<BuddyUpload> = {}): BuddyUpload => ({ id: "f1", chatId: 1, name: "plan.pdf", kind: "DOCUMENT", bytes: 10, partBytes: 16, parts: 1, stored: [], state: "UPLOADING", problem: null, scannerAway: false, ...patch });
const view = (patch: Partial<BuddyFileView> = {}): BuddyFileView => ({ id: "f1", kind: "DOCUMENT", name: "plan.docm", bytes: 2048, type: "application/octet-stream", shown: null, preview: false, width: null, height: null, withdrawn: false, ...patch });
const file = (name = "plan.pdf", size = 10) => new File([new Uint8Array(size)], name, { lastModified: 111 });
const refusal = (statusCode: number, code: string, words = code, details?: object) => ({ response: { status: statusCode, data: { code, message: words, details } } });
const items = () => useUploads.getState().items;
const later = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const KEPT = "buddy-uploads:u1";

beforeEach(() => {
  answers(api);
  sessionStorage.clear();
  signIn({ can: { createGroups: true, sendFiles: true, useAi: NO_BUDDY_AI } });
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  // The one of Node refuses the files of the test DOM.
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
});
afterEach(() => {
  vi.useRealTimers();
  tidy();
  for (const fn of Object.values(api)) fn.mockReset();
  vi.unstubAllGlobals();
});

describe("an upload that was deleted after a pause", () => {
  const gone = () => refusal(404, "BUDDY_FILE_NOT_FOUND", "This file was not found.");
  it("says it has to start again, and starts from the beginning", async () => {
    api.startFile.mockResolvedValue(upload());
    api.putPart.mockImplementationOnce(() => new Promise(() => {})).mockResolvedValue(undefined);
    api.upload.mockRejectedValue(gone());
    api.finishFile.mockResolvedValue(upload({ state: "CLEAN" }));
    addFiles(1, 0, [file()], 100);
    await settle();
    pauseUpload(items()[0].key);
    resumeUpload(items()[0].key);
    await settle();
    expect(items()[0]).toMatchObject({ state: "expired", id: null, sent: 0, problem: EXPIRED_WORDS });
    expect(sessionStorage.getItem(KEPT)).toBeNull();
    resumeUpload(items()[0].key);
    await settle();
    expect(api.startFile).toHaveBeenCalledTimes(2);
    expect(items()[0].state).toBe("clean");
  });
  it("says so after a reload too, and takes the file again", async () => {
    sessionStorage.setItem(KEPT, JSON.stringify([{ c: 1, t: 0, id: "f1", size: 10, mod: 111 }]));
    api.upload.mockRejectedValue(gone());
    api.startFile.mockImplementation(() => new Promise(() => {}));
    await restoreUploads(1, 0);
    expect(items()[0]).toMatchObject({ state: "expired", problem: EXPIRED_WORDS });
    addFiles(1, 0, [file()], 100);
    await settle();
    expect(items()).toHaveLength(1);
    expect(items()[0]).toMatchObject({ name: "plan.pdf", state: "uploading" });
    expect(api.startFile).toHaveBeenCalledWith(1, { name: "plan.pdf", bytes: 10 });
  });
  it("says nothing about a finished file that is gone", async () => {
    sessionStorage.setItem(KEPT, JSON.stringify([{ c: 1, t: 0, id: "f1", size: 10, mod: 111, d: true }]));
    api.upload.mockRejectedValue(gone());
    await restoreUploads(1, 0);
    expect(items()).toEqual([]);
  });
  it("warns while it is paused, and offers to start again in the tray", async () => {
    api.startFile.mockResolvedValue(upload());
    api.putPart.mockImplementation(() => new Promise(() => {}));
    api.upload.mockRejectedValue(gone());
    await showPage("/app/chat/1");
    useBuddy.setState({ status: status({ can: { createGroups: true, sendFiles: true, useAi: NO_BUDDY_AI } }) });
    await settle();
    await act(async () => void addFiles(1, 0, [file()], 100));
    await click(button("Pause plan.pdf"));
    expect(text()).toContain("Continue within an hour, or it starts again.");
    await click(button("Go on uploading plan.pdf"));
    expect(text()).toContain(EXPIRED_WORDS);
    expect(button("Start again")).toBeTruthy();
  });
});

describe("parts that are refused for a while", () => {
  it("sends a part again after the wait, with no error for the person", async () => {
    vi.useFakeTimers();
    api.startFile.mockResolvedValue(upload());
    api.putPart.mockRejectedValueOnce(refusal(429, "BUDDY_TOO_MANY", "Too many.", { retryAfterSeconds: 7 })).mockResolvedValue(undefined);
    api.finishFile.mockResolvedValue(upload({ state: "CLEAN" }));
    addFiles(1, 0, [file()], 100);
    await later(6000);
    expect(api.putPart).toHaveBeenCalledTimes(1);
    expect(items()[0]).toMatchObject({ state: "uploading", problem: null });
    await later(1100);
    expect(api.putPart).toHaveBeenCalledTimes(2);
    expect(items()[0].state).toBe("clean");
  });
  it("says so when the server stays busy, and no longer once the part is there", async () => {
    vi.useFakeTimers();
    api.startFile.mockResolvedValue(upload());
    const busy = refusal(429, "BUDDY_TOO_MANY", "Too many.", { retryAfterSeconds: 5 });
    api.putPart.mockRejectedValueOnce(busy).mockRejectedValueOnce(busy).mockRejectedValueOnce(busy).mockResolvedValue(undefined);
    api.finishFile.mockImplementation(() => new Promise(() => {}));
    addFiles(1, 0, [file()], 100);
    await later(6000);
    expect(items()[0].problem).toBeNull();
    await later(5000);
    expect(items()[0]).toMatchObject({ state: "uploading", problem: BUSY_WORDS });
    await later(5000);
    expect(items()[0]).toMatchObject({ state: "uploading", sent: 10, problem: null });
  });
  it("keeps the waits when a part fails while everything else answers", async () => {
    vi.useFakeTimers();
    stop();
    api.startFile.mockResolvedValue(upload());
    api.upload.mockResolvedValue(upload());
    api.putPart.mockRejectedValue(new Error("Network Error"));
    addFiles(1, 0, [file()], 100);
    // The health check answers at once after each failure.
    for (let i = 0; i < 170; i += 1) {
      await later(100);
      if (items()[0].state === "waiting") backOnline();
    }
    expect(api.putPart.mock.calls.length).toBeGreaterThan(1);
    expect(api.putPart.mock.calls.length).toBeLessThan(10);
  });
  it("goes on at once after a real outage", async () => {
    vi.useFakeTimers();
    stop();
    api.startFile.mockResolvedValue(upload());
    api.upload.mockResolvedValue(upload());
    api.putPart.mockRejectedValue(new Error("Network Error"));
    addFiles(1, 0, [file()], 100);
    await later(16_000);
    const before = api.putPart.mock.calls.length;
    api.putPart.mockResolvedValue(undefined);
    backOnline();
    await later(10);
    expect(api.putPart.mock.calls.length).toBe(before + 1);
  });
  it("forgets a half upload when the person signs out, not when only the page goes", async () => {
    api.startFile.mockResolvedValue(upload());
    api.putPart.mockImplementation(() => new Promise(() => {}));
    addFiles(1, 0, [file()], 100);
    await settle();
    stop(false, false);
    expect(sessionStorage.getItem(KEPT)).toContain("f1");
    stop();
    expect(sessionStorage.getItem(KEPT)).toBeNull();
  });
  it("gives a slow part a few tries, then says why", async () => {
    vi.useFakeTimers();
    api.startFile.mockResolvedValue(upload());
    api.putPart.mockRejectedValue(refusal(408, "BUDDY_FILE_PART_SLOW"));
    addFiles(1, 0, [file()], 100);
    await later(10_000);
    expect(api.putPart).toHaveBeenCalledTimes(3);
    expect(items()[0]).toMatchObject({ state: "failed", problem: SLOW_WORDS });
  });
  it("can be given up during the wait", async () => {
    vi.useFakeTimers();
    api.startFile.mockResolvedValue(upload());
    api.putPart.mockRejectedValue(refusal(429, "BUDDY_TOO_MANY", "Too many.", { retryAfterSeconds: 30 }));
    addFiles(1, 0, [file()], 100);
    await later(10);
    pauseUpload(items()[0].key);
    await later(60_000);
    expect(api.putPart).toHaveBeenCalledTimes(1);
    expect(items()[0].state).toBe("paused");
  });
  it("shows the sentence about 1 GB of unsent files", async () => {
    const words = "Your files that were not sent yet can have 1 GB together. Send or remove some of them first.";
    api.startFile.mockRejectedValue(refusal(409, "BUDDY_UPLOADS_FULL", words));
    addFiles(1, 0, [file()], 100);
    await settle();
    expect(items()[0]).toMatchObject({ state: "failed", problem: words });
  });
});

/* ---------- Pictures ---------- */

const be = (n: number, size: number) => Array.from({ length: size }, (_, i) => (n >>> (8 * (size - 1 - i))) & 255);
const le = (n: number, size: number) => be(n, size).reverse();
const chars = (s: string) => [...s].map((c) => c.charCodeAt(0));
const png = (w: number, h: number) => [0x89, ...chars("PNG"), 13, 10, 26, 10, ...be(13, 4), ...chars("IHDR"), ...be(w, 4), ...be(h, 4)];
const jpg = (w: number, h: number) => [0xff, 0xd8, 0xff, 0xe1, ...be(6, 2), 0, 0, 0, 0, 0xff, 0xc2, ...be(11, 2), 8, ...be(h, 2), ...be(w, 2), 1, 1, 0x11, 0];
const gif = (w: number, h: number, frames: number) => [...chars("GIF89a"), ...le(w, 2), ...le(h, 2), 0, 0, 0, ...Array.from({ length: frames }, () => [0x21, 0xf9, 4, 0, 0, 0, 0, 0, 0x2c, 0, 0, 0, 0, ...le(1, 2), ...le(1, 2), 0, 2, 1, 0, 0]).flat(), 0x3b];
const chunk = (kind: string, data: number[]) => [...chars(kind), ...le(data.length, 4), ...data, ...(data.length % 2 ? [0] : [])];
const webp = (w: number, h: number, frames: number) => [...chars("RIFF"), 0, 0, 0, 0, ...chars("WEBP"), ...chunk("VP8X", [frames > 1 ? 2 : 0, 0, 0, 0, ...le(w - 1, 3), ...le(h - 1, 3)]), ...Array.from({ length: frames > 1 ? frames : 0 }, () => chunk("ANMF", [0])).flat()];
const picture = (name: string, bytes: number[]) => new File([new Uint8Array(bytes)], name, { lastModified: 111 });

/** A browser that decodes to the given size and writes files of `bytes` bytes. */
function browser(width: number, height: number, bytes: (type: string) => number = () => 5) {
  const drawn: { width: number; height: number; type: string }[] = [];
  let open = 0;
  let most = 0;
  vi.stubGlobal("createImageBitmap", vi.fn(async () => {
    open += 1;
    most = Math.max(most, open);
    return { width, height, close: () => { open -= 1; } };
  }));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ clearRect() {}, fillRect() {}, drawImage() {} } as unknown as null);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, done, type = "image/png") {
    drawn.push({ width: this.width, height: this.height, type });
    done(new Blob([new Uint8Array(bytes(type))], { type }));
  });
  return { drawn, most: () => most };
}
const MOST = 30 * 1024 * 1024;

describe("large pictures", () => {
  it("reads the size and the frames from the first bytes", () => {
    const info = (bytes: number[]) => pictureInfo(new Uint8Array(bytes));
    expect(info(png(6000, 5000))).toEqual({ family: "PNG", width: 6000, height: 5000, frames: 1 });
    expect(info(jpg(8000, 6000))).toEqual({ family: "JPEG", width: 8000, height: 6000, frames: 1 });
    expect(info(gif(100, 80, 3))).toEqual({ family: "GIF", width: 100, height: 80, frames: 3 });
    expect(info(webp(4000, 3500, 2))).toEqual({ family: "WEBP", width: 4000, height: 3500, frames: 2 });
    expect(info([1, 2, 3])).toBeNull();
  });
  it("makes a photo fit, keeping proportions and the way it was held", async () => {
    // Stored 8000 by 6000, turned by its camera.
    const { drawn } = browser(6000, 8000);
    const out = (await fitPicture(picture("photo.jpeg", jpg(8000, 6000)), MOST))!;
    expect(createImageBitmap).toHaveBeenCalledWith(expect.anything(), { imageOrientation: "from-image" });
    const [{ width, height, type }] = drawn;
    expect(width * height).toBeLessThanOrEqual(25_000_000);
    expect(width * height).toBeGreaterThan(24_900_000);
    expect(width / height).toBeCloseTo(0.75, 2);
    expect([type, out.name, out.lastModified]).toEqual(["image/jpeg", "photo.jpeg", 111]);
  });
  it("leaves a picture within the limit as it is", async () => {
    browser(1, 1);
    const small = picture("a.png", png(5000, 5000));
    expect(await fitPicture(small, MOST)).toBe(small);
    expect(createImageBitmap).not.toHaveBeenCalled();
  });
  it("keeps a PNG only where the result fits, and a WebP has its own limit", async () => {
    browser(6000, 5000);
    expect((await fitPicture(picture("a.png", png(6000, 5000)), MOST))!.name).toBe("a.png");
    browser(6000, 5000, (type) => (type === "image/png" ? 200 : 5));
    expect((await fitPicture(picture("a.png", png(6000, 5000)), 100))!.name).toBe("a.jpg");
    const { drawn } = browser(4000, 3500);
    expect((await fitPicture(picture("a.webp", webp(4000, 3500, 1)), MOST))!.name).toBe("a.webp");
    expect(drawn.at(-1)!.width * drawn.at(-1)!.height).toBeLessThanOrEqual(12_000_000);
  });
  it("never flattens a moving picture", async () => {
    browser(1, 1);
    expect(await fitPicture(picture("a.gif", gif(5000, 4000, 2)), MOST)).toBeNull();
    expect(await fitPicture(picture("a.webp", webp(3000, 2500, 2)), MOST)).toBeNull();
    const fine = picture("b.gif", gif(100, 100, 2));
    expect(await fitPicture(fine, MOST)).toBe(fine);
    expect(createImageBitmap).not.toHaveBeenCalled();
  });
  it("works on one at a time, uploads the smaller file and says so", async () => {
    const seen = browser(8000, 6000);
    api.startFile.mockImplementation(async (_: number, body: { name: string; bytes: number }) => upload({ ...body }));
    api.putPart.mockResolvedValue(undefined);
    api.finishFile.mockResolvedValue(upload({ name: "a.jpg", state: "CLEAN" }));
    addFiles(1, 0, [picture("a.jpg", jpg(8000, 6000)), picture("b.jpg", jpg(8000, 6000))], 100);
    await settle();
    expect(seen.most()).toBe(1);
    expect(api.startFile.mock.calls.map((c) => c[1].bytes)).toEqual([5, 5]);
    expect(items()[0]).toMatchObject({ smaller: true, state: "clean" });
    expect(JSON.parse(sessionStorage.getItem(KEPT)!)[0]).toMatchObject({ s: true, mod: 111 });
  });
  it("shows the server's sentence when the browser cannot do it", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn().mockRejectedValue(new Error("no memory")));
    addFiles(1, 0, [picture("a.jpg", jpg(9000, 8000))], 100);
    await settle();
    expect(items()[0]).toMatchObject({ state: "refused", problem: "This picture can't be opened, or it is too large." });
    expect(api.startFile).not.toHaveBeenCalled();
  });
});

describe("a file that is being checked again", () => {
  it("shows the server's sentence on a picture, and tries again when opened", async () => {
    const words = "This file is being checked again. Try again in a few minutes.";
    const body = new Blob([JSON.stringify({ code: "BUDDY_FILES_UNAVAILABLE", message: words })]);
    api.fileContent.mockRejectedValueOnce({ response: { status: 503, data: body } }).mockResolvedValue(new Blob(["x"]));
    await show(createElement(MessageFiles, { files: [view({ name: "a.jpg", kind: "PICTURE", shown: "PICTURE" })], source: chatSource(1), by: "Meera", at: new Date().toISOString() }));
    await settle();
    expect(text()).toContain(words);
    await click(button("Open picture: a.jpg"));
    expect(text()).not.toContain(words);
    expect(api.fileContent.mock.calls.length).toBeGreaterThan(1);
  });
});

describe("the dashboard", () => {
  it("says few for the files that wait, not that nothing waits", async () => {
    await show(createElement(FilesFigures, { files: { scanner: "OK", message: null, checkedAt: null, definitionsAt: null, waiting: "FEW", oldestWaitingAt: null, sentToday: 0, refusedToday: 0, usedBytes: 0, limitBytes: 1 } }));
    expect(text()).not.toContain("FEW");
    expect(text()).not.toContain("Nothing waits.");
    expect(text()).toMatch(/Waiting to be checked\s*Fewer/i);
  });
});

/* ---------- Refused when sending ---------- */

const MACROS = "It contains macros, which this workspace doesn't allow.";
const openChat = async () => {
  await showPage("/app/chat/1");
  useBuddy.setState({ status: status({ can: { createGroups: true, sendFiles: true, useAi: NO_BUDDY_AI } }) });
  await settle();
};
const ready = async (...names: string[]) => {
  let n = 0;
  api.startFile.mockImplementation(async (_: number, body: { name: string }) => upload({ id: `f${++n}`, name: body.name }));
  api.putPart.mockResolvedValue(undefined);
  api.finishFile.mockImplementation(async (_: number, id: string) => upload({ id, name: names[Number(id.slice(1)) - 1], state: "CLEAN" }));
  await openChat();
  await act(async () => void addFiles(1, 0, names.map((name) => file(name)), 100));
  await settle();
};
const editorText = () => document.querySelector("[contenteditable]")!.textContent;
const write = async (words: string) => {
  const box = document.querySelector("[contenteditable]") as HTMLElement & { editor?: { commands: { setContent: (html: string, options: object) => void } } };
  await act(async () => void box.editor!.commands.setContent(words, { emitUpdate: true }));
};

describe("a message the server does not take", () => {
  it("names the files a refusal is about", () => {
    expect(refusedNames("MACROS", ["a.pdf", "b.docm", "c.xlsm"])).toEqual([1, 2]);
    expect(refusedNames("KIND_OFF", ["a.zip"])).toEqual([0]);
    expect(refusedNames("KIND_OFF", ["a.mp4", "b.mp3"])).toEqual([0, 1]);
    expect(refusedNames("KIND_OFF", ["a.pdf", "b.zip"])).toEqual([]);
  });
  it("keeps it in the box, with the sentence at the right file", async () => {
    await ready("plan.pdf", "sheet.xlsm");
    await write("here they are");
    api.send.mockRejectedValue(refusal(422, "BUDDY_FILE_REFUSED", MACROS, { problem: "MACROS" }));
    await click(button(/^Send/));
    expect(editorText()).toBe("here they are");
    expect(items().map((i) => [i.name, i.state, i.sending])).toEqual([["plan.pdf", "clean", false], ["sheet.xlsm", "refused", false]]);
    expect(document.querySelector('[data-upload="refused"]')!.textContent).toContain(MACROS);
    expect(useBuddy.getState().outbox).toEqual([]);
    expect(button("Remove sheet.xlsm")).toBeTruthy();
  });
  it("keeps it while the file is checked again, and can be sent again", async () => {
    await ready("plan.pdf");
    await write("one");
    const words = "This file is being checked again. Try again in a few minutes.";
    api.send.mockRejectedValueOnce(refusal(503, "BUDDY_FILES_UNAVAILABLE", words)).mockResolvedValue({ message: message(3, { senderId: "u1" }), people: [] });
    await click(button(/^Send/));
    expect(text()).toContain(words);
    expect(editorText()).toBe("one");
    await click(button(/^Send/));
    expect(api.send).toHaveBeenCalledTimes(2);
    expect(items()).toEqual([]);
    expect(editorText()).toBe("");
  });
  it("can't be sent twice while it is on its way", async () => {
    await ready("plan.pdf");
    api.send.mockImplementation(() => new Promise(() => {}));
    await click(button(/^Send/));
    expect(items()[0].sending).toBe(true);
    expect((button(/^Send/) as HTMLButtonElement).disabled).toBe(true);
    expect(button("Remove plan.pdf")).toBeUndefined();
  });
  it("empties the box when the connection is lost: the message goes on by itself", async () => {
    await ready("plan.pdf");
    await write("later");
    api.send.mockRejectedValue({ message: "Network Error" });
    await click(button(/^Send/));
    expect(items()).toEqual([]);
    expect(editorText()).toBe("");
    expect(useBuddy.getState().outbox).toHaveLength(1);
  });
  it("says at the file why, when the refusal comes after the box let the message go", async () => {
    await ready("sheet.xlsm");
    api.send.mockRejectedValueOnce({ message: "Network Error" }).mockRejectedValue(refusal(422, "BUDDY_FILE_REFUSED", MACROS, { problem: "MACROS" }));
    await click(button(/^Send/));
    await act(async () => void window.dispatchEvent(new Event("online")));
    await act(async () => void (await new Promise((r) => setTimeout(r, 1200))));
    expect(document.querySelector('[data-pending="failed"]')!.textContent).toContain(`sheet.xlsm 10 B${MACROS}`);
  });
  it("marks the file of a forwarded message", async () => {
    api.messages.mockResolvedValue(page([message(1, { html: "<p>see</p>", files: [view({ name: "a.pdf", id: "a" }), view({ name: "b.docm", id: "b" })] })]));
    api.forward.mockRejectedValue(refusal(422, "BUDDY_FILE_REFUSED", MACROS, { problem: "MACROS" }));
    await openChat();
    await act(async () => void document.querySelector("[data-message]")!.dispatchEvent(new MouseEvent("pointerover", { bubbles: true })));
    await openMenu(document.querySelector("[data-message] [aria-label=More]"));
    await click([...document.querySelectorAll("[role=menuitem]")].find((item) => item.textContent?.trim() === "Forward"));
    await click([...document.querySelectorAll<HTMLInputElement>("input[name=forward-to]")][1]);
    await click([...document.querySelectorAll<HTMLElement>("[role=dialog] button")].find((b) => b.textContent === "Forward"));
    const labels = [...document.querySelectorAll("[role=dialog] label")].map((l) => l.textContent);
    expect(labels).toContain(`b.docm${MACROS}`);
    expect(labels).toContain("a.pdf");
  });
  it("marks the file when the rest of a waiting message is refused", async () => {
    const pending = { id: "p1", chatId: 1, threadSeq: null, replyToSeq: null, at: new Date().toISOString(), clientId: "c1", state: "FAILED", reason: "No.", html: "", files: [upload({ id: "a", name: "ok.pdf", state: "CLEAN" }), upload({ id: "b", name: "m.docm", state: "CLEAN" })] } as BuddyPending;
    api.pending.mockResolvedValue({ pending: [pending] });
    api.sendRest.mockRejectedValue(refusal(422, "BUDDY_FILE_REFUSED", MACROS, { problem: "MACROS" }));
    await openChat();
    await click(button(/Try again/));
    const lines = [...document.querySelectorAll("[data-waiting] li")].map((l) => l.textContent);
    expect(lines[0]).not.toContain(MACROS);
    expect(lines[1]).toContain(MACROS);
  });
});

describe("somebody who is taken out of the group with a thread open", () => {
  it("is told so instead of waiting for ever", async () => {
    api.thread.mockResolvedValue({ root: message(1), messages: [], people: [], more: false });
    await showPage("/app/chat/2?thread=1");
    expect(text()).not.toContain("Loading…");
    api.chat.mockResolvedValue(chatView(2, { kind: "GROUP", left: true, memberCount: null }));
    await act(async () => handleEvent({ kind: "removed", chatId: 2 } as never));
    await settle(12);
    expect(document.querySelector("aside[aria-label=Thread]")!.textContent).toContain("You are no longer in this group.");
    expect(document.querySelector("aside[aria-label=Thread]")!.textContent).not.toContain("Loading…");
  });
});

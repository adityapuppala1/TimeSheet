// @vitest-environment jsdom
/** Media and mentions on the screens: what a reader gets and what the editor sends. Invented people only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, useState, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HrMediaView } from "@timesheet/shared";
import { PlainText } from "../../src/components/announcements/PlainText";
import { MediaGallery } from "../../src/components/rich/MediaGallery";
import { RichComposer } from "../../src/components/rich/RichComposer";
import { useAttachments, type Attachments } from "../../src/components/rich/use-attachments";

const calls = { get: vi.fn(), post: vi.fn() };
vi.mock("../../src/services/api", async (original) => ({
  ...(await original<typeof import("../../src/services/api")>()),
  api: { get: (...a: unknown[]) => calls.get(...a), post: (...a: unknown[]) => calls.post(...a) }
}));

let root: Root | undefined;
let reduced = false;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: reduced, addEventListener() {}, removeEventListener() {} }));
  calls.get.mockReset();
  calls.post.mockReset();
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  reduced = false;
  document.body.innerHTML = "";
});
function mount(node: ReactElement) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null, node))));
}
const flush = async () => {
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
const words = { alt: "A kite", decorative: false };
const youtube: HrMediaView = { kind: "YOUTUBE", youtubeId: "abcdefghijk", startSeconds: 5, link: "https://youtu.be/abcdefghijk?t=5", ...words };
const gif: HrMediaView = { kind: "IMAGE", fileId: "f1", mime: "image/gif", sizeBytes: 1, width: 10, height: 10, url: "/api/hr/announcements/mine/media/f1", ...words };

describe("what a reader gets", () => {
  it("asks nothing of YouTube until a tap, and then frames it tightly", () => {
    mount(createElement(MediaGallery, { media: [youtube] }));
    expect(document.querySelector("iframe")).toBeNull();
    act(() => document.querySelector<HTMLButtonElement>('button[aria-label^="Play A kite"]')!.click());
    const frame = document.querySelector("iframe")!;
    expect(frame.src).toBe("https://www.youtube-nocookie.com/embed/abcdefghijk?autoplay=1&rel=0&playsinline=1&start=5");
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-same-origin allow-presentation");
    expect(frame.getAttribute("referrerpolicy")).toBe("strict-origin-when-cross-origin");
    expect(frame.title).toBe("A kite");
  });
  it("rests a GIF for somebody who asked for less motion, and lets them play it", () => {
    reduced = true;
    mount(createElement(MediaGallery, { media: [gif] }));
    act(() => { document.querySelector("img")!.dispatchEvent(new Event("load")); });
    act(() => document.querySelector<HTMLButtonElement>('button[aria-label="Play animation"]')!.click());
    expect(document.querySelector('button[aria-label="Pause animation"]')).not.toBeNull();
  });
  it("shows text as text, a mention as a name and a hashtag as a link", () => {
    mount(createElement(PlainText, { text: "<b>Hi</b> @[u1] and @[gone] #Diwali", rich: { people: [{ id: "u1", name: "Asha Test", avatarUrl: null, left: false }], tagHref: (t: string) => `/x?tag=${t}` } }));
    expect(document.querySelector("b")).toBeNull();
    expect(document.body.textContent).toBe("<b>Hi</b> @Asha Test and Former user #Diwali");
    expect(document.querySelector("a")!.getAttribute("href")).toBe("/x?tag=diwali");
  });
});

let held: Attachments;
let stored = "";
function Editor() {
  const media = useAttachments("announcements", undefined);
  const [body, setBody] = useState("");
  held = media;
  stored = body;
  return createElement(RichComposer, { area: "announcements", media, errors: {}, previewTitle: "T", text: { value: body, onChange: setBody, label: "Text", rows: 3, maxLength: 500, saved: [], tagChoices: [] } });
}
const type = (value: string) => {
  const field = document.querySelector("textarea")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
    field.setSelectionRange(value.length, value.length);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

describe("the editor", () => {
  it("picks a person by keyboard and keeps the id out of the field", async () => {
    calls.get.mockResolvedValue({ data: { items: [{ id: "u9", name: "Ravi Test", jobTitle: "Designer", avatarUrl: null }] } });
    mount(createElement(Editor));
    type("Hello @Ra");
    await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
    await flush();
    expect(document.querySelector('[role="option"]')?.textContent).toContain("Ravi Test");
    act(() => { document.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect(document.querySelector("textarea")!.value).toBe("Hello @Ravi Test ");
    expect(stored).toBe("Hello @[u9] ");
  });
  it("holds the save while a file is on its way, and keeps a failed one", async () => {
    const refusal: { send?: (reason: unknown) => void } = {};
    calls.post.mockImplementation(() => new Promise((_, no: (reason: unknown) => void) => { refusal.send = no; }));
    mount(createElement(Editor));
    act(() => held.add([new File(["x"], "made-up.png", { type: "image/png" })]));
    await flush();
    expect(held.blocked()).toBe("Wait until the upload has finished.");
    await act(async () => { refusal.send!({ response: { data: { message: "That file is damaged." } } }); });
    await flush();
    expect(held.items).toHaveLength(1);
    expect(held.blocked()).toBe("One file was not uploaded. Try it again or remove it.");
    act(() => held.remove(held.items[0]!.key));
    expect(held.blocked()).toBeNull();
    expect(held.value()).toBeUndefined();
  });
});

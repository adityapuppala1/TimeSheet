// @vitest-environment jsdom
/** The Help page leaves out articles about a part the workspace does not have (`needs`), by the menu's own status request. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HelpPage } from "../../src/pages/Help";
import { useAuthStore } from "../../src/store/auth";
import { status } from "./buddy-fixtures";

const mocks = vi.hoisted(() => ({ status: vi.fn() }));
vi.mock("../../src/services/buddy-api", () => ({ BUDDY_STATUS_KEY: ["buddy", "status"], buddyApi: { status: mocks.status } }));

const OFF = status({ available: false, readOnly: false, reason: "OFF" });

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
  mocks.status.mockReset();
});

const settle = async () => {
  for (let i = 0; i < 3; i++) await act(async () => void (await new Promise((r) => setTimeout(r, 5))));
};

async function open(path = "/app/help", role = "EMPLOYEE") {
  useAuthStore.setState({ user: { id: "u1", role, permissions: [] } as never });
  const router = createMemoryRouter([{ path: "*", element: createElement(HelpPage) }], { initialEntries: [path] });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root!.render(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(RouterProvider, { router }))));
  await settle();
}

const chat = () => [...document.querySelectorAll("article")].map((a) => a.id).filter((id) => id.startsWith("buddy-"));
const chip = () => [...document.querySelectorAll("button")].some((b) => b.textContent === "Buddy Chat");
const missing = () => document.body.textContent!.includes("That help article was not found");
function search(text: string) {
  const input = document.querySelector("input")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("Help and Buddy Chat", () => {
  it("shows the chat articles when chat is on, and asks once", async () => {
    mocks.status.mockResolvedValue(status());
    await open();
    expect(chat()).toContain("buddy-start-chat");
    expect(chip()).toBe(true);
    expect(mocks.status).toHaveBeenCalledTimes(1);
  });

  it("shows them when old chats can still be read", async () => {
    mocks.status.mockResolvedValue(status({ available: false, readOnly: true, reason: "OFF" }));
    await open();
    expect(chat()).toContain("buddy-start-chat");
  });

  it("shows none, and no category, when chat is off", async () => {
    mocks.status.mockResolvedValue(OFF);
    await open();
    expect(chat()).toEqual([]);
    expect(chip()).toBe(false);
    expect(document.querySelector("#sign-in")).not.toBeNull();
    expect(missing()).toBe(false);
  });

  it("keeps only how to switch it on for a super admin", async () => {
    mocks.status.mockResolvedValue(OFF);
    await open("/app/help", "SUPER_ADMIN");
    expect(chat()).toEqual(["buddy-setup"]);
  });

  it("search finds chat articles only when chat is on", async () => {
    mocks.status.mockResolvedValue(OFF);
    await open();
    search("sticker");
    expect(chat()).toEqual([]);
    act(() => root!.unmount());
    document.body.innerHTML = "";
    mocks.status.mockResolvedValue(status());
    await open();
    search("sticker");
    expect(chat()).toContain("buddy-stickers");
  });

  it("answers a direct link to a hidden article as not found", async () => {
    mocks.status.mockResolvedValue(OFF);
    await open("/app/help#buddy-start-chat");
    expect(document.querySelector("#buddy-start-chat")).toBeNull();
    expect(missing()).toBe(true);
  });

  it("opens a direct link once the answer arrives, and shows nothing of chat before it", async () => {
    const scrolled: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.id);
    };
    let answer: (v: unknown) => void = () => {};
    mocks.status.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await open("/app/help#buddy-start-chat");
    expect(chat()).toEqual([]);
    expect(missing()).toBe(false);
    await act(async () => answer(status()));
    await settle();
    expect(scrolled).toEqual(["buddy-start-chat"]);
    expect(missing()).toBe(false);
  });
});

describe("a link to an article", () => {
  it("leaves room for the search bar as high as it is, for every article", async () => {
    mocks.status.mockResolvedValue(status());
    const tall = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
      return this.querySelector(':scope input[aria-label="Search help articles"]') && this.className.includes("sticky") ? 312 : 0;
    });
    let room = "";
    let to = "";
    Element.prototype.scrollIntoView = function (this: Element) {
      to = this.id;
      room = this.closest<HTMLElement>('[style*="--help-bar"]')?.style.getPropertyValue("--help-bar") ?? "";
    };
    await open("/app/help#buddy-stickers");
    expect([to, room]).toEqual(["buddy-stickers", "312px"]);
    const all = [...document.querySelectorAll("article")];
    expect(all.length).toBeGreaterThan(10);
    expect(all.every((a) => a.className.includes("--help-bar"))).toBe(true);
    tall.mockRestore();
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });
});

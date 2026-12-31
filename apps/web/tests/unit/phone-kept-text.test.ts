// What a phone must not lose or misreport: text in the change's sheet, unread private chats, and no new openings of pay from a pull.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { privateFor } from "../../src/components/buddy/ChatList";
import type { PrivateRow } from "../../src/components/buddy/private/PrivateList";
import { PhoneChange } from "../../src/components/phone/change/PhoneChange";
import { PhoneChatList } from "../../src/components/phone/chat/PhoneChatList";
import { pulledAgain } from "../../src/components/phone/PhonePage";
import type { ChangeDetail } from "../../src/services/api";

let root: Root;
let box: HTMLDivElement;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} })) as never;
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
});

const show = (node: ReactNode) =>
  act(async () => root.render(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null, node))));
const press = (name: string) =>
  act(async () => {
    const hit = [...document.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent?.includes(name));
    if (!hit) throw new Error(`no button "${name}"`);
    hit.click();
  });

describe("the sheet with a change's sections", () => {
  const change = {
    id: "c1", changeKey: "CHG-1", changeKind: "NORMAL", riskLevel: "LOW", riskScore: 1, state: "DRAFT", justification: "", approvals: [], implementationSteps: [], implementationPlan: "", testCases: [], dependencies: [], plannedStart: null, plannedEnd: null, canDecide: false, ticketId: "t1", environment: "PRODUCTION",
    ticket: { title: "A change", project: { name: "P" }, reporter: { name: "R" } }
  } as unknown as ChangeDetail;
  const saved = vi.fn();
  const discarded = vi.fn();
  const open = async (unsaved: boolean) => {
    saved.mockClear();
    discarded.mockClear();
    await show(
      createElement(PhoneChange, {
        change,
        notices: null,
        sections: () => createElement("input", { "aria-label": "Title", onBlur: saved }),
        moves: [],
        moving: false,
        onMove: () => {},
        decision: {} as never,
        unsaved,
        onDiscard: discarded
      })
    );
    await press("Basics");
    await act(async () => document.querySelector<HTMLInputElement>("input[aria-label=Title]")!.focus());
  };
  const escape = () => act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  const field = () => document.querySelector("input[aria-label=Title]");

  it("says what saves by itself and what does not", async () => {
    await open(false);
    expect(document.body.textContent).toContain("Long texts have their own Save button.");
  });

  it("leaves the field before it closes on Escape, so a plain field saves", async () => {
    await open(false);
    await escape();
    expect(saved).toHaveBeenCalled();
    expect(field()).toBeNull();
  });

  it("asks before closing over an unsaved long text", async () => {
    await open(true);
    await escape();
    expect(document.body.textContent).toContain("Discard unsaved text?");
    await press("Keep editing");
    expect(field()).not.toBeNull();
    expect(discarded).not.toHaveBeenCalled();
    await act(async () => document.querySelector<HTMLInputElement>("input[aria-label=Title]")!.focus());
    await escape();
    await press("Discard");
    expect(discarded).toHaveBeenCalled();
    expect(field()).toBeNull();
  });
});

describe("unread private chats", () => {
  const row = (key: string, unread: boolean) => ({ key, name: key, at: "", unread, row: null }) as PrivateRow;
  const rows = [row("a", true), row("b", false)];

  it("stand under Unread when something in them is new, and never under Groups", () => {
    expect(privateFor(rows, "unread").map((r) => r.key)).toEqual(["a"]);
    expect(privateFor(rows, "all")).toHaveLength(2);
    expect(privateFor(rows, "direct")).toHaveLength(2);
    expect(privateFor(rows, "groups")).toEqual([]);
  });

  it("count in the head and on the chip", async () => {
    await show(
      createElement(PhoneChatList, {
        filter: "", onFilter: () => {}, chip: "all", onChip: () => {}, chats: [], privateUnread: 2, requests: 0, writable: false,
        ways: () => ({ reviews: false, count: 0, investigations: false, asked: 0 }),
        children: null
      })
    );
    expect(box.textContent).toContain("2 chats with new messages");
    expect(box.textContent).toMatch(/Unread\D*2/);
  });
});

describe("pull to refresh", () => {
  it("asks everything on the screen again but the pages of pay", async () => {
    const client = new QueryClient();
    const keys = [["hr", "salary", "mine"], ["hr", "salary", "my-tax", ""], ["hr", "salary", "mine", "payslips"], ["hr", "salary-access"], ["tickets"]];
    const asked: string[] = [];
    const { QueryObserver } = await import("@tanstack/react-query");
    const stop = keys.map((queryKey) => new QueryObserver(client, { queryKey, initialData: 1, staleTime: Infinity, queryFn: () => (asked.push(queryKey.join("/")), 2) }).subscribe(() => {}));
    await client.refetchQueries({ type: "active", predicate: pulledAgain });
    expect(asked.sort()).toEqual(["hr/salary-access", "tickets"]);
    stop.forEach((end) => end());
  });
});

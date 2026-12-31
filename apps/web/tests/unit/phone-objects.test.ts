// @vitest-environment jsdom
/** Empty pages get a picture only in the phone design, and good news is acted out once, only for a change seen now. */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Inbox, Plane, Search, ShieldCheck } from "lucide-react";
// Loaded here so that the parts the screens fetch on their own are ready at once.
import "../../src/components/phone/objects/EmptyPicture";
import "../../src/components/phone/objects/PhoneObject";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GoodNews } from "../../src/components/phone/objects/GoodNews";
import { readNews, weekSent } from "../../src/components/phone/objects/news";
import { pictureFor } from "../../src/components/phone/objects/picture-for";
import { EmptyState } from "../../src/components/ui/empty-state";
import { nameCells } from "../../src/pages/platform-admin/console-cards";
import { useAuthStore } from "../../src/store/auth";

let host: HTMLElement;
let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  window.matchMedia = ((query: string) => ({ matches: query.includes("max-width"), media: query, addEventListener() {}, removeEventListener() {} })) as typeof window.matchMedia;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  useAuthStore.setState({ user: null as never });
});

const signIn = (design: boolean) => useAuthStore.setState({ user: { id: "u1", name: "Asha", phoneDesign: { enabled: design, look: "classic", fixed: false } } as never });
// The pictures and objects come on their own.
const show = async (node: ReturnType<typeof createElement>) => {
  act(() => root.render(node));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });
};

describe("empty pages", () => {
  const empty = (compact = false) => createElement(EmptyState, { icon: Plane, title: "No leave requests yet", compact });

  it("stay as they were on a computer and with the design off", async () => {
    signIn(false);
    await show(empty());
    expect(host.querySelector(".pe, .po")).toBeNull();
    expect(host.querySelector("svg.lucide-plane")).not.toBeNull();
  });

  it("show a picture in the phone design, and stay small when compact", async () => {
    signIn(true);
    await show(empty());
    expect(host.querySelector(".pe")?.getAttribute("data-picture")).toBe("calendar");
    await show(empty(true));
    expect(host.querySelector(".pe")).toBeNull();
  });

  it("choose the picture from what the caller says", () => {
    expect(pictureFor(Inbox, "All caught up")).toBe("stack");
    expect(pictureFor(Search, "Nothing here")).toBe("search");
    expect(pictureFor(Inbox, "Nothing matches")).toBe("search");
    expect(pictureFor(Inbox, "No people match these filters")).toBe("search");
    expect(pictureFor(ShieldCheck, "All read")).toBe("shield");
  });
});

describe("good news", () => {
  const item = (done: boolean, id = "a") => [{ id, done }];

  it("says nothing about a list seen for the first time", () => {
    expect(readNews(null, item(true), "change").news).toBe(false);
    expect(readNews(null, item(true), "arrival").news).toBe(false);
  });

  it("speaks once, when something seen waiting is done", () => {
    const waiting = readNews(null, item(false), "change").next;
    const done = readNews(waiting, item(true), "change");
    expect(done.news).toBe(true);
    expect(readNews(done.next, item(true), "change").news).toBe(false);
    expect(readNews(done.next, item(false), "change").next.a).toBe(true);
  });

  it("counts a new item only where arriving is the news", () => {
    expect(readNews({}, item(true), "change").news).toBe(false);
    expect(readNews({}, item(true), "arrival").news).toBe(true);
    expect(readNews(null, item(true), "day").news).toBe(true);
    expect(readNews({ a: true }, item(true), "day").news).toBe(false);
  });

  it("calls a week sent only with nothing left to send or returned", () => {
    expect(weekSent([])).toBe(false);
    expect(weekSent([{ status: "SUBMITTED" }, { status: "APPROVED" }])).toBe(true);
    expect(weekSent([{ status: "SUBMITTED" }, { status: "DRAFT" }])).toBe(false);
    expect(weekSent([{ status: "SUBMITTED" }, { status: "REJECTED" }])).toBe(false);
  });

  it("is acted out for the change, without an amount", async () => {
    signIn(true);
    await show(createElement(GoodNews, { kind: "leave", items: item(false) }));
    expect(document.querySelector(".po-news")).toBeNull();
    await show(createElement(GoodNews, { kind: "leave", items: item(true) }));
    expect(document.querySelector(".po-news")?.textContent).toContain("Leave approved");
  });
});

it("gives the console's cells their headings and the table its roles", () => {
  document.body.innerHTML = `<table><thead><tr><th>Name</th><th>Plan</th></tr></thead><tbody><tr><td>North</td><td>Team</td></tr><tr><td colspan="2">None</td></tr></tbody></table>`;
  const table = document.querySelector("table")!;
  nameCells(table);
  expect(table.getAttribute("role")).toBe("table");
  expect([...table.querySelectorAll("tbody td")].map((td) => [td.getAttribute("role"), td.getAttribute("data-label")])).toEqual([["cell", "Name"], ["cell", "Plan"], ["cell", ""]]);
  expect(table.querySelector("th")?.getAttribute("role")).toBe("columnheader");
});

// @vitest-environment jsdom
/** Moving around in the phone design: which way a page comes, what is left still, when a pull starts and what a swipe is. */
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { dropGhost, raiseGhost } from "../../src/components/phone/move/ghost";
import { fetchAhead, lazy, pageKey, pageOf, routesAre } from "../../src/components/phone/move/lazy-page";
import { mayPull } from "../../src/components/phone/move/PullToRefresh";
import { farEnough, reading } from "../../src/components/phone/move/SwipeApprove";
import { comesFrom, goesTo, slideOf } from "../../src/components/phone/move/page-slide";
import { maySwipe } from "../../src/components/phone/team/PhoneApprovals";
import type { ApprovalRow } from "../../src/lib/my-approvals";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("page slide", () => {
  it("goes the other way for back and not at all for a redirect or another place of the menu", () => {
    expect(comesFrom("POP", "/app/people", "/app/people/4")).toBe(-1);
    expect(comesFrom("PUSH", "/app/people", "/app/people/4")).toBe(1);
    expect(comesFrom("REPLACE", "/app/people", "/app/people/4")).toBe(0);
    expect(comesFrom("PUSH", "/app/tickets", "/app/chat")).toBe(0);
  });

  it("slides the whole width on an iPhone and a short way with a fade on Android", () => {
    const apple = slideOf(1, true, 393);
    expect(apple.page[0]).toEqual({ opacity: 1, transform: "translateX(393px)" });
    expect(apple.still[0]).toEqual({ transform: "translateX(-393px)" });
    expect(apple.timing.duration).toBe(380);
    const android = slideOf(-1, false, 360);
    expect(android.page[0]).toEqual({ opacity: 0, transform: "translateX(-34px)" });
    expect(android.timing.duration).toBe(250);
  });
});

describe("pull to refresh", () => {
  const at = (html: string) => {
    document.body.innerHTML = html;
    return document.querySelector("b");
  };

  it("starts on a plain part of the page only", () => {
    expect(mayPull(at("<div><b>x</b></div>"))).toBe(true);
    expect(mayPull(at("<div role='dialog'><b>x</b></div>"))).toBe(false);
    expect(mayPull(at("<div data-no-pull><b>x</b></div>"))).toBe(false);
  });

  it("does not start while a sheet is open or a field has focus", () => {
    expect(mayPull(at("<div role='dialog' data-state='open'></div><b>x</b>"))).toBe(false);
    const target = at("<input><b>x</b>");
    document.querySelector("input")!.focus();
    expect(mayPull(target)).toBe(false);
  });
});

describe("swipe to approve", () => {
  it("lets up and down win", () => {
    expect(reading(4, 4)).toBe("wait");
    expect(reading(20, 30)).toBe("other");
    expect(reading(-30, 2)).toBe("other");
    expect(reading(30, 5)).toBe("swipe");
  });

  it("needs two fifths of the row", () => {
    expect(farEnough(130, 330)).toBe(false);
    expect(farEnough(132, 330)).toBe(true);
    expect(farEnough(10, 0)).toBe(false);
  });

  it("never approves an offer, nor a timesheet that asks who is there", () => {
    const row = (type: ApprovalRow["type"]) => ({ type }) as ApprovalRow;
    expect(maySwipe(row("leave"), undefined)).toBe(true);
    expect(maySwipe(row("offer"), undefined)).toBe(false);
    expect(maySwipe(row("timesheet"), undefined)).toBe(false);
    expect(maySwipe(row("timesheet"), { requiredForApproval: true })).toBe(false);
    expect(maySwipe(row("timesheet"), { requiredForApproval: false })).toBe(true);
  });
});

describe("pages fetched ahead", () => {
  it("asks once, then is there without waiting, and is found behind its shells", async () => {
    let asked = 0;
    const Page = lazy(() => {
      asked += 1;
      return Promise.resolve({ default: () => null });
    });
    const Shell = ({ children }: { children?: ReactNode }) => children;
    const element = createElement(Shell, null, createElement(Shell, null, createElement(Page)));
    expect(pageOf(element)).toBe(Page);
    routesAre([{ path: "/app/my-pay", element }]);
    fetchAhead("/app/my-pay");
    fetchAhead("/app/my-pay");
    expect(asked).toBe(1);
    // Once it is here, asking again does nothing.
    await Promise.resolve();
    expect(() => fetchAhead("/app/my-pay")).not.toThrow();
    expect(pageKey(element)).toBe(pageKey(createElement(Page)));
    expect(pageKey(createElement(Shell))).toBe(0);
  });
});

describe("the frame put up at once", () => {
  const tap = (html: string, keys: MouseEventInit = {}) => {
    document.body.innerHTML = html;
    let to: string | null = null;
    document.body.firstElementChild!.addEventListener("click", (e) => {
      e.preventDefault();
      to = goesTo(e as MouseEvent, "/app/me");
    });
    document.body.firstElementChild!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...keys }));
    return to;
  };

  it("is for a tap that leads to another page of the app only", () => {
    expect(tap("<a href='/app/my-pay?tab=1'>x</a>")).toBe("/app/my-pay");
    expect(tap("<a href='/app/me#top'>x</a>")).toBeNull();
    expect(tap("<a href='/app/my-pay'>x</a>", { ctrlKey: true })).toBeNull();
    expect(tap("<button>x</button>")).toBeNull();
  });

  it("goes away again, and only one stands at a time", () => {
    raiseGhost(null);
    raiseGhost(null);
    expect(document.querySelectorAll(".phone-ghost")).toHaveLength(1);
    expect(dropGhost()).toBeNull();
    expect(document.querySelector(".phone-ghost")).toBeNull();
  });
});

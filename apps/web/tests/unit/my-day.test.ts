// @vitest-environment jsdom
/** The person's own day on the phone Home: its words, what the device remembers, and the screen's behaviour. */
import type { MyDay, MyDayOccasion } from "@timesheet/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement as h, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../src/components/phone/home/my-day/MyDayStage";
import { myDayApi, useMyDay } from "../../src/components/phone/home/my-day/use-my-day";
import { usePunchInGate } from "../../src/lib/punch-in-gate";
import { useAuthStore } from "../../src/store/auth";
import { bigWords, cardWords, detailOf, lightLabel, myDayHeading, paletteOf, readSeen, seenKey, skyWord, underWords, writeSeen } from "../../src/lib/my-day";

const birthday: MyDayOccasion = { kind: "BIRTHDAY", design: "candles", variation: 0, line: "We hope today is a good one.", note: "Happy birthday, Maya! We hope today is a good one.", wishCount: 0 };
const five: MyDayOccasion = { ...birthday, kind: "ANNIVERSARY", years: 5 };

describe("words", () => {
  it("greets by first name and never says an age", () => {
    expect(myDayHeading(birthday, "Maya Iyer")).toBe("Happy birthday, Maya");
    expect(myDayHeading(five, "Maya Iyer")).toBe("Five years today, Maya");
    expect(myDayHeading({ ...five, years: 1 }, "")).toBe("One year today");
    expect(myDayHeading({ ...five, years: 14 }, "Maya")).toBe("14 years today, Maya");
    expect(bigWords(five, "Maya")).toEqual({ small: "Together for", big: "5 years" });
    expect(skyWord(five, "Maya")).toEqual({ word: "5", fallback: "Years" });
    expect(skyWord(birthday, "मीरा शर्मा")).toEqual({ word: "मीरा", fallback: "Birthday" });
    expect(lightLabel(birthday)).toBe("Blow out the candles");
    expect(lightLabel(five)).toBe("Light your five years");
  });
  it("does not greet twice on the card", () => {
    expect(cardWords(birthday.note, "Maya Iyer")).toBe("We hope today is a good one.");
    expect(cardWords("Have a lovely day.", "Maya")).toBe("Have a lovely day.");
  });
  it("counts the wishes where the design says so", () => {
    expect(underWords(birthday, false)).toBe(birthday.line);
    expect(underWords({ ...birthday, wishCount: 5 }, true)).toBe(`${birthday.line} The team left you 5 wishes.`);
    expect(underWords({ ...five, design: "balloons", wishCount: 1 }, false)).toBe("1 wish from your team. Tap a lantern to open one.");
  });
  it("has twelve variations that differ", () => {
    expect(new Set(Array.from({ length: 12 }, (_, v) => `${paletteOf(v).tier}|${detailOf(v)}`)).size).toBe(12);
  });
  it("remembers per person, occasion and day, and survives storage that throws", () => {
    const key = seenKey("u1", "BIRTHDAY", "2027-01-04");
    localStorage.clear();
    expect(readSeen(key)).toBe("new");
    writeSeen(key, "done");
    expect(readSeen(key)).toBe("done");
    expect(readSeen(seenKey("u2", "BIRTHDAY", "2027-01-04"))).toBe("new");
    const spy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(readSeen(key)).toBe("new");
    spy.mockRestore();
  });
});

describe("on the screen", () => {
  let root: Root;
  let reduced = false;
  let data: MyDay;
  const text = () => document.body.textContent ?? "";
  const button = (name: string) => [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").includes(name));
  const wait = (ms: number) => act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  const click = async (name: string) => {
    await act(async () => button(name)!.click());
    await wait(50);
  };
  let router: ReturnType<typeof createMemoryRouter>;

  async function home(own: MyDayOccasion[], date = "2027-01-04") {
    data = { date, own, holiday: null };
    myDayApi.today = async () => data;
    usePunchInGate.setState({ holdsOthers: false });
    useAuthStore.setState({ user: { id: "u1", name: "Maya Iyer", role: "EMPLOYEE", permissions: [] } as never });
    const Probe = (): ReactNode => {
      const mine = useMyDay(new Date(2027, 0, 4));
      return h("div", null, h("h1", null, mine?.heading ?? "Good morning"), mine?.stage);
    };
    router = createMemoryRouter([{ path: "/app", element: h(Probe) }], { initialEntries: ["/app"] });
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root.render(h(QueryClientProvider, { client: new QueryClient() }, h(RouterProvider, { router }))));
    await wait(2000);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.clear();
    document.body.innerHTML = "";
    reduced = false;
    window.matchMedia = ((query: string) => ({ matches: query.includes("reduced-motion") && reduced, media: query, addEventListener() {}, removeEventListener() {} })) as never;
    HTMLCanvasElement.prototype.getContext = (() => null) as never;
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    vi.useRealTimers();
  });

  it("is an ordinary Home on every other day", async () => {
    await home([]);
    expect(text()).toBe("Good morning");
  });

  it("waits when the server's day is not the date on the screen", async () => {
    await home([birthday], "2027-01-03");
    expect(text()).toBe("Good morning");
  });

  it("asks the server also for somebody who has lost Celebrations: a holiday is for everybody", async () => {
    const asked = vi.fn(async () => ({ date: "2027-01-04", own: [], holiday: null }));
    await home([]);
    await act(async () => root.unmount());
    myDayApi.today = asked;
    useAuthStore.setState({ user: { id: "u2", name: "Maya Iyer", role: "EMPLOYEE", permissions: [], deniedModules: ["celebrations"] } as never });
    const Probe = (): ReactNode => h("h1", null, useMyDay(new Date(2027, 0, 4))?.heading ?? "Good morning");
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root.render(h(QueryClientProvider, { client: new QueryClient() }, h(Probe))));
    await wait(50);
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it("offers the candles, then rests with Play again", async () => {
    await home([birthday]);
    expect(text()).toContain("Happy birthday, Maya");
    expect(button("Play again")).toBeUndefined();
    await click("Blow out the candles");
    expect(button("Play again")).toBeDefined();
    expect(readSeen(seenKey("u1", "BIRTHDAY", "2027-01-04"))).toBe("done");
  });

  it("covers Home once with the card, and Back takes the cover away", async () => {
    await home([{ ...birthday, design: "card" }]);
    expect(document.querySelector(".md-over")).not.toBeNull();
    await act(async () => {
      await router.navigate(-1);
    });
    await wait(50);
    expect(document.querySelector(".md-over")).toBeNull();
    expect(readSeen(seenKey("u1", "BIRTHDAY", "2027-01-04"))).toBe("done");
    await wait(1000);
    expect(document.querySelector(".md-over")).toBeNull();
  });

  it("ends by itself", async () => {
    await home([{ ...birthday, design: "sky" }]);
    expect(button("Skip")).toBeDefined();
    await wait(7000);
    expect(document.querySelector(".md-over")).toBeNull();
  });

  it("covers nothing when motion is reduced", async () => {
    reduced = true;
    await home([{ ...birthday, design: "sky" }]);
    expect(document.querySelector(".md-over")).toBeNull();
    expect(text()).toContain("Happy birthdayMaya");
    expect(button("Play again")).toBeUndefined();
  });
});

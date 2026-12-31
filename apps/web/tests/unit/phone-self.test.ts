// @vitest-environment jsdom
import { act, createElement as h, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, useNavigate } from "react-router";
import { Bell } from "lucide-react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HrMyLearningCourse } from "@timesheet/shared";
import { useKept } from "../../src/components/phone/self/kept";
import { SettingSheet } from "../../src/components/phone/self/SettingSheet";
import { PhoneSurveySteps } from "../../src/components/phone/self/PhoneSurveySteps";
import { nextCourse } from "../../src/components/phone/self/PhoneCourses";
import { ringWords } from "../../src/components/phone/self/PhoneGoals";

const frame = vi.hoisted(() => ({ phone: true }));
vi.mock("../../src/lib/phone-look", () => ({ usePhoneFrame: () => frame.phone }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const course = (courseId: string, done: number, completedOn: string | null) => ({ courseId, share: { done, of: 4 }, completedOn, state: completedOn ? "DONE" : "TO_DO" }) as unknown as HrMyLearningCourse;
const goal = (pct: number | null, unavailable: boolean) => ({ effectiveProgressPct: pct, override: null, measurement: { unavailable } }) as unknown as Parameters<typeof ringWords>[0];

describe("a person's own pages in the phone design", () => {
  it("goes on with the course that was begun, never with a finished one", () => {
    expect(nextCourse([course("a", 0, null), course("b", 2, null)])?.courseId).toBe("b");
    expect(nextCourse([course("a", 4, "2026-12-01"), course("b", 0, null)])?.courseId).toBe("b");
    expect(nextCourse([course("a", 4, "2026-12-01")])).toBeUndefined();
  });

  it("never shows a goal that could not be measured as 0%", () => {
    expect(ringWords(goal(0, true))).toEqual({ pct: null, words: "Not measurable yet" });
    expect(ringWords(goal(40, false))).toEqual({ pct: 40, words: "40% done" });
  });
});

let root: Root;
const draw = (node: ReactNode) => act(() => root.render(h(MemoryRouter, { initialEntries: ["/app/profile"] }, node)));
const start = (node: ReactNode) => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  draw(node);
};
const press = (name: string) =>
  act(() => {
    [...document.querySelectorAll("button")].find((b) => (b.textContent ?? "").includes(name))!.click();
  });

describe("a setting that opens in a sheet", () => {
  afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = "";
    frame.phone = true;
  });

  // Stands for the recovery codes and the calendar link: made once, never to be had again.
  function Once() {
    const [secret, setSecret] = useKept("secret", "");
    return h("div", null, h("button", { type: "button", onClick: () => setSecret("K7-4421") }, "Make"), h("output", null, secret));
  }
  let go: (to: string) => void;
  function Link() {
    go = useNavigate();
    return null;
  }
  const sheet = () => [h(SettingSheet, { key: "s", icon: Bell, title: "App and notifications", text: "Notices", anchor: "#devices", children: h(Once) }), h(Link, { key: "l" })];

  it("opens when the address asks for it, also on the page already shown", () => {
    start(sheet());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    act(() => go("/app/profile?tab=account#devices"));
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    press("Close");
    act(() => go("/app/profile?tab=account#devices"));
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it("keeps what its card holds when closed or turned, and nothing of it stays on the page", () => {
    start(sheet());
    press("App and notifications");
    press("Make");
    press("Close");
    expect(document.body.textContent).not.toContain("K7-4421");
    press("App and notifications");
    expect(document.querySelector("output")?.textContent).toBe("K7-4421");
    frame.phone = false;
    draw(sheet());
    expect(document.querySelector("output")?.textContent).toBe("K7-4421");
  });
});

describe("a survey, one question at a time", () => {
  afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = "";
  });

  function Survey() {
    const [at, setAt] = useState(0);
    return h(PhoneSurveySteps, { total: 3, at, onAt: setAt, sending: false, onSend: () => undefined, problem: null, children: h("p", null, `q${at}`) });
  }

  it("moves the focus to the question after Next and Back, not on arriving", () => {
    start(h(Survey));
    expect(document.activeElement).toBe(document.body);
    press("Next");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Question 2 of 3");
    press("Back");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Question 1 of 3");
  });
});

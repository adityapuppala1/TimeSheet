/** The look of the phone design: on <html> only inside the signed-in app of a workspace that has it on, kept over a reload, and gone afterwards. */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AuthUser, PhoneDesign } from "@timesheet/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LookPicker } from "../../src/components/settings/LookPicker";
import { usePhoneLook } from "../../src/lib/phone-look";
import { currentAccent } from "../../src/lib/theme";
import { AppearanceCard } from "../../src/pages/Profile";
import { rememberTheme } from "../../src/lib/remember-theme";
import { authApi } from "../../src/services/api";
import { useAuthStore } from "../../src/store/auth";

const KEY = "timesheet:phone-look";
const ON: PhoneDesign = { enabled: true, look: "professional", fixed: false };
const person = (phoneDesign?: PhoneDesign, look?: "professional" | "classic") => ({ id: "u1", appearance: look ? { look } : null, phoneDesign }) as unknown as AuthUser;
const Shell = ({ user }: { user?: AuthUser }) => {
  usePhoneLook(user);
  return null;
};
const shown = () => document.documentElement.dataset.look;

let root: Root;
let host: HTMLElement;
const show = (user?: AuthUser) => act(() => root.render(createElement(Shell, { user })));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the look on the page", () => {
  it("is not there while the design is off", () => {
    show(person({ ...ON, enabled: false }, "classic"));
    expect(shown()).toBeUndefined();
    show(person(undefined, "classic"));
    expect(shown()).toBeUndefined();
  });

  it("follows the person's choice at once, and leaves with the signed-in app", () => {
    show(person(ON));
    expect(shown()).toBe("professional");
    show(person(ON, "classic"));
    expect(shown()).toBe("classic");
    act(() => root.unmount());
    expect(shown()).toBeUndefined();
    root = createRoot(host);
  });

  it("is kept for the moment of a reload, and forgotten when the workspace switches the design off", () => {
    localStorage.setItem(KEY, "classic");
    show(undefined);
    expect(shown()).toBe("classic");
    show(person({ ...ON, enabled: false }));
    expect(shown()).toBeUndefined();
    expect(localStorage.getItem(KEY)).toBeNull();
  });
});

it("a quick switch to dark keeps the saved look: the server stores the choices as one piece", () => {
  const save = vi.spyOn(authApi, "updateProfile").mockResolvedValue(person(ON, "classic"));
  useAuthStore.setState({ user: person(ON, "classic") });
  rememberTheme("dark");
  expect(save.mock.calls[0]![0].appearance).toMatchObject({ mode: "dark", look: "classic" });
  useAuthStore.setState({ user: undefined });
});

describe("the choice", () => {
  const radios = () => [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
  const pick = (props: { disabled?: boolean; busy?: boolean }) => {
    const onChange = vi.fn();
    act(() => root.render(createElement(LookPicker, { label: "Look", value: "professional", onChange, ...props })));
    return onChange;
  };

  it("works with a click and with the arrow keys", () => {
    const onChange = pick({});
    act(() => radios()[1]!.click());
    act(() => { radios()[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); });
    expect(onChange.mock.calls).toEqual([["classic"], ["classic"]]);
    expect(radios().map((r) => r.tabIndex)).toEqual([0, -1]);
  });

  it("keeps the focus where it is while the last choice is being saved", () => {
    const onChange = pick({ busy: true });
    radios()[0]!.focus();
    act(() => { radios()[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); });
    expect(document.activeElement).toBe(radios()[0]);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("does nothing when the workspace has chosen for everybody", () => {
    const onChange = pick({ disabled: true });
    act(() => radios()[1]!.click());
    expect(onChange).not.toHaveBeenCalled();
  });
});

it("a second choice is not undone by the answer to the first, and what is on the screen stays", async () => {
  const answers: ((user: AuthUser) => void)[] = [];
  const save = vi.spyOn(authApi, "updateProfile").mockImplementation(() => new Promise((done) => answers.push(done)));
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  useAuthStore.setState({ user: person(ON) });
  act(() => root.render(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(AppearanceCard))));
  const press = (name: string) => act(() => [...host.querySelectorAll<HTMLElement>('[role="radio"]')].find((r) => (r.getAttribute("aria-label") ?? r.textContent)!.startsWith(name))!.click());
  press("Rose");
  press("Classic");
  await settle();
  expect(currentAccent()).toBe("rose");
  answers[0]!({ ...person(ON), appearance: { accent: "rose" } } as AuthUser);
  await settle();
  expect(useAuthStore.getState().user?.appearance).toMatchObject({ accent: "rose", look: "classic" });
  expect(save.mock.calls.at(-1)![0].appearance).toMatchObject({ accent: "rose", look: "classic" });
  useAuthStore.setState({ user: undefined });
});

describe("the values", () => {
  const root = resolve(import.meta.dirname, "../../../..");

  it("hold on small screens only, and not on paper", () => {
    const css = readFileSync(resolve(root, "apps/web/src/looks.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const outside = css.slice(0, css.indexOf("@media screen and (max-width: 1023.98px)"));
    expect(outside).not.toContain("{");
    // One block, closed at the very end.
    expect(css.match(/@media/g)).toHaveLength(1);
    expect(css.trimEnd().endsWith("}\n}") || css.trimEnd().endsWith("}\r\n}")).toBe(true);
  });

  it("can be read: every pair of text and surface, in both themes and both looks", () => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [resolve(root, "scripts/contrast-check.mjs")], { encoding: "utf8" });
    expect(stdout.split("\n").filter((line) => line.startsWith("FAIL")), stderr).toEqual([]);
    expect(stdout).toContain("classic: primary as text on card");
    expect(status, stderr).toBe(0);
  });
});

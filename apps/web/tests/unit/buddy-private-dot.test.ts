// @vitest-environment jsdom
/** Private chat before anybody opens it: a dot in the menu from GET /state, never a number, and nothing of the engine or the library is loaded. */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { status } from "./buddy-fixtures";

const state = vi.hoisted(() => vi.fn());
const api = vi.hoisted(() => ({}) as Record<string, ReturnType<typeof vi.fn>>);
vi.mock("../../src/services/buddy-chat-api", () => ({ buddyChatApi: api }));
vi.mock("../../src/lib/buddy/private/api", async (original) => ({ ...(await original<object>()), privateRoutes: () => ({ state }) }));
import { BuddyNavMark } from "../../src/components/buddy/BuddyShell";
import { handleEvent, onPrivate, start, stop } from "../../src/lib/buddy/engine";
import { PrivateRefusal } from "../../src/lib/buddy/private/refusal";
import { showUnread } from "../../src/lib/buddy/private/unread";
import { useBuddyShell } from "../../src/lib/buddy-shell";
import { useAuthStore } from "../../src/store/auth";
import { answers, API_NAMES, settle } from "./buddy-harness";

for (const name of API_NAMES) api[name] = vi.fn();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
const mark = () => document.querySelector("[data-testid^=nav-buddy]")?.textContent ?? null;
const says = (waiting: boolean) => ({ me: { id: "u1" }, waiting });
const signIn = (privatePossible: boolean) => {
  useAuthStore.setState({ user: { id: "u1" } as never });
  start({ meId: "u1", status: { ...status(), privatePossible }, recheck: async () => undefined });
};
beforeEach(() => {
  answers(api);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root.render(createElement(BuddyNavMark, { slim: false })));
});
afterEach(() => {
  act(() => root.unmount());
  showUnread(null);
  stop();
  useAuthStore.setState({ user: null });
  document.body.innerHTML = "";
  vi.resetAllMocks();
});

describe("the dot", () => {
  it("at the start, and when the live connection says that something changed", async () => {
    state.mockResolvedValue(says(false));
    signIn(true);
    await settle();
    expect([state.mock.calls.length, mark()]).toEqual([1, null]);
    state.mockResolvedValue(says(true));
    handleEvent({ kind: "private" });
    await settle();
    expect(mark()).toBe(" Something new in Private chat");
    // Something of the normal chats is unread: the number of those, and it doesn't count what nobody knows.
    act(() => useBuddyShell.setState({ unread: 2 }));
    expect(mark()).toBe("2 unread messages");
  });
  it("nobody asks where Private chat can't be", async () => {
    signIn(false);
    handleEvent({ kind: "private" });
    await settle();
    expect(state).not.toHaveBeenCalled();
  });
  it("off, away, and an answer about somebody else", async () => {
    state.mockResolvedValue(says(true));
    signIn(true);
    await settle();
    state.mockRejectedValue(new PrivateRefusal("NO_ANSWER"));
    handleEvent({ kind: "private" });
    await settle();
    expect(mark()).toContain("Private");
    state.mockRejectedValue(new PrivateRefusal("BUDDY_PRIVATE_NOT_FOUND", 404));
    handleEvent({ kind: "private" });
    await settle();
    expect(mark()).toBeNull();
    state.mockResolvedValue({ me: { id: "u2" }, waiting: true });
    handleEvent({ kind: "private" });
    await settle();
    expect(mark()).toBeNull();
  });
  it("once it is open here, its own number is added and nobody asks for the dot", async () => {
    signIn(true);
    await settle();
    const asked = state.mock.calls.length;
    act(() => useBuddyShell.setState({ unread: 1 }));
    act(() => showUnread(3));
    expect(mark()).toBe("4 unread messages");
    const heard = vi.fn();
    const off = onPrivate(heard);
    handleEvent({ kind: "private" });
    off();
    await settle();
    expect([heard.mock.calls.length, state.mock.calls.length]).toEqual([1, asked]);
  });
  it("the number goes when this tab doesn't count any more: another one has the lock", async () => {
    signIn(true);
    await settle();
    act(() => showUnread(3));
    expect(mark()).toBe("3 unread messages");
    act(() => showUnread(null));
    expect(mark()).toBeNull();
  });
  it("an answer that comes after somebody else has signed in is not shown to them", async () => {
    signIn(true);
    await settle();
    let answer: (state: object) => void = () => {};
    state.mockReturnValue(new Promise((done) => { answer = done; }));
    handleEvent({ kind: "private" });
    act(() => useAuthStore.setState({ user: { id: "u2" } as never }));
    answer(says(true));
    await settle();
    expect(mark()).toBeNull();
  });
  it("is gone after signing out", async () => {
    state.mockResolvedValue(says(true));
    signIn(true);
    await settle();
    act(() => stop());
    expect([mark(), useBuddyShell.getState().private]).toEqual([null, null]);
  });
});

/* ---------- Who may import what ---------- */

const SRC = path.resolve(import.meta.dirname, "../../src");
const PRIVATE = path.join(SRC, "lib/buddy/private");
const files = (folder: string): string[] => readdirSync(folder).flatMap((name) => (statSync(path.join(folder, name)).isDirectory() ? files(path.join(folder, name)) : /\.tsx?$/.test(name) ? [path.join(folder, name)] : []));
/** Those that are loaded together with the file: not `import type`, not `import()`. */
const importsOf = (file: string, late = false) =>
  [...readFileSync(file, "utf8").matchAll(late ? /import\("(\.[^"]+)"\)/g : /^(?:import|export) (?!type )(?:[^;"]*? from )?"(\.[^"]+)";/gm)].map((found) => {
    const to = path.resolve(path.dirname(file), found[1]);
    return [to, `${to}.ts`, `${to}.tsx`, path.join(to, "index.ts"), path.join(to, "index.tsx")].find((one) => files_.has(one)) ?? to;
  });
const files_ = new Set(files(SRC));

describe("imports", () => {
  it("from outside the folder: only the door, and what the dot needs", () => {
    const inside = (file: string) => file.startsWith(PRIVATE + path.sep);
    const found = [...files_].filter((file) => !inside(file)).flatMap((file) => [...importsOf(file), ...importsOf(file, true)].filter(inside).map((to) => [path.relative(SRC, file).replaceAll("\\", "/"), path.basename(to)]));
    expect(found.filter(([, to]) => to !== "index.ts")).toEqual([["lib/buddy/engine.ts", "unread.ts"]]);
    // The door only from screens that are loaded late.
    expect(found.filter(([, to]) => to === "index.ts").every(([from]) => from.startsWith("components/buddy/private/"))).toBe(true);
    expect(found.length).toBeGreaterThan(2);
  });
  it("neither the app nor Buddy Chat loads the engine with it", () => {
    const seen = new Set<string>();
    const visit = (file: string) => {
      if (seen.has(file) || !files_.has(file)) return;
      seen.add(file);
      importsOf(file).forEach(visit);
    };
    for (const start of ["main.tsx", "components/buddy/BuddyRuntime.tsx", "pages/BuddyChat.tsx"]) visit(path.join(SRC, start));
    expect(seen.size).toBeGreaterThan(100);
    expect([...seen].filter((file) => file.startsWith(PRIVATE + path.sep)).map((file) => path.basename(file)).sort()).toEqual(["answers.ts", "api.ts", "refusal.ts", "unread.ts"]);
  });
  it("no private text in anything that is kept: no browser storage, history, title, log or React Query in the folder", () => {
    for (const file of files(PRIVATE)) expect(readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, ""), path.basename(file)).not.toMatch(/localStorage|sessionStorage|document\.title|history\.|console\.|react-query|persist\(|lib\/buddy\/store|"\.\.\/store"/);
  });
});

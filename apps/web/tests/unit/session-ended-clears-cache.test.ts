// @vitest-environment jsdom
/** Signed out by the server: the next person on this browser must not see what was loaded for the last one. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { expect, it, vi } from "vitest";
import { SessionEndedDialog } from "../../src/components/SessionEndedDialog";
import { onSignOut } from "../../src/lib/sign-out";
import { cardKey } from "../../src/lib/buddy/item-cards";
import { useAuthStore } from "../../src/store/auth";

const ended = vi.hoisted(() => ({ say: (_why: string) => {}, hold: vi.fn(), heartbeat: vi.fn(async () => ({})) }));
vi.mock("../../src/services/api", async (original) => ({
  ...(await original<object>()),
  authApi: { heartbeat: ended.heartbeat },
  holdRequests: ended.hold,
  onSessionEnded: (listener: (why: string) => void) => {
    ended.say = listener;
    return () => {};
  }
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("clears every loaded answer", async () => {
  useAuthStore.setState({ user: { id: "u1" } as never });
  const client = new QueryClient();
  client.setQueryData(["buddy", "reports", "list"], { reports: ["secret"] });
  // The key of the cards for linked items (lib/buddy/item-cards.ts), with the person in it.
  const card = cardKey("u1", { kind: "ticket", id: "9d1c2b3a-1111-4222-8333-000000000001" });
  expect(card).toContain("u1");
  client.setQueryData(card, { state: "OPEN", kind: "ticket", title: "secret" });
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(SessionEndedDialog)))));
  expect(ended.hold).not.toHaveBeenCalled();
  // The keys and texts of Private chat: at once, not when the button is pressed.
  const dropped = vi.fn();
  onSignOut(dropped);
  act(() => ended.say("expired"));
  expect(dropped).toHaveBeenCalledTimes(1);
  // What the page behind the dialog asks for is not sent any more, and neither is the sign of life.
  expect(ended.hold).toHaveBeenLastCalledWith(true);
  const alive = ended.heartbeat.mock.calls.length;
  await act(async () => void (await client.refetchQueries({ type: "active" })));
  expect(ended.heartbeat).toHaveBeenCalledTimes(alive);
  const go = [...document.querySelectorAll("button")].find((b) => b.textContent === "Go to sign in")!;
  await act(async () => void go.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  expect(useAuthStore.getState().user).toBeFalsy();
  expect(client.getQueryData(["buddy", "reports", "list"])).toBeUndefined();
  expect(client.getQueryData(card)).toBeUndefined();
  act(() => root.unmount());
  expect(ended.hold).toHaveBeenLastCalledWith(false);
});

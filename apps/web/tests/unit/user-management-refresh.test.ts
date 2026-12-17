// @vitest-environment jsdom
/**
 * Regression: changes made in User Management only showed after a page refresh.
 *  - a save must refresh every view of the person (and the header, when it is you);
 *  - reopening someone whose join date is already cached must show it, not a blank field.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OTHER_USER_VIEW_KEYS, refreshUserViews } from "../../src/lib/user-views";
import { UserEditDialog } from "../../src/pages/AdminPages";
import { authApi } from "../../src/services/api";
import { useAuthStore } from "../../src/store/auth";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  vi.restoreAllMocks();
});

describe("refreshUserViews", () => {
  it("invalidates the users list and every other view of a person", async () => {
    const qc = new QueryClient();
    const keys = [["users", "paged", {}], ["users"], ...OTHER_USER_VIEW_KEYS.map((k) => [...k, "x"])];
    for (const k of keys) qc.setQueryData(k, {});
    await refreshUserViews(qc, []);
    for (const k of keys) expect(qc.getQueryState(k)?.isInvalidated, JSON.stringify(k)).toBe(true);
  });

  it("re-reads the signed-in user only when their own account changed", async () => {
    const me = vi.spyOn(authApi, "me").mockResolvedValue({ id: "me", name: "New name" } as never);
    const setUser = vi.fn();
    useAuthStore.setState({ user: { id: "me" } as never, setUser });
    await refreshUserViews(new QueryClient(), ["someone-else"]);
    expect(me).not.toHaveBeenCalled();
    await refreshUserViews(new QueryClient(), ["me"]);
    await vi.waitFor(() => expect(setUser).toHaveBeenCalledWith({ id: "me", name: "New name" }));
  });
});

describe("UserEditDialog", () => {
  it("shows a cached join date when the person is opened again", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false, enabled: false } } });
    qc.setQueryData(["users", "u1", "celebrations"], { joinDate: "2024-03-04" });
    const user = { id: "u1", name: "Asha", email: "a@x.test", status: "ACTIVE", role: { name: "EMPLOYEE" }, heldRoles: ["EMPLOYEE"] };
    const ui = (open: boolean) =>
      createElement(QueryClientProvider, { client: qc },
        createElement(MemoryRouter, null,
          createElement(UserEditDialog, { user: (open ? user : null) as never, onClose: () => {}, eligibleManagers: [], onSubmit: () => {} })));
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(ui(false)));
    await act(async () => root!.render(ui(true)));
    await vi.waitFor(() => expect(document.querySelector<HTMLInputElement>("#ue-join-date")?.value).toBe("2024-03-04"));
  });
});

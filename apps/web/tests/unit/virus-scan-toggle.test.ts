// @vitest-environment jsdom
/** The malware-scanning card: it says when uploads are not checked, and shows what the scanner test found. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VirusScanToggle } from "../../src/components/settings/VirusScanToggle";
import { settingsApi } from "../../src/services/api";

let root: Root | undefined;
const onToggle = vi.fn();
const NOT_CHECKED = "Uploads in this workspace are not being checked for malware.";

function show(enabled: boolean | undefined, { readOnly = false, saving = false } = {}) {
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(VirusScanToggle, { enabled, readOnly, saving, onToggle }))));
  return host;
}
const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(name))!;
const toggle = () => document.querySelector<HTMLButtonElement>("[role=switch]")!;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  onToggle.mockReset();
});
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("VirusScanToggle", () => {
  it("warns while scanning is off, and only then", () => {
    expect(show(false).textContent).toContain(NOT_CHECKED);
    act(() => root!.unmount());
    expect(show(true).textContent).not.toContain(NOT_CHECKED);
    act(() => root!.unmount());
    // Still loading: nothing is known yet.
    expect(show(undefined).textContent).not.toContain(NOT_CHECKED);
    expect(toggle().disabled).toBe(true);
  });

  it("asks to switch on, and waits while that is being saved", () => {
    show(false);
    act(() => toggle().click());
    expect(onToggle).toHaveBeenCalledWith(true);
    act(() => root!.unmount());
    show(false, { saving: true });
    expect(toggle().disabled).toBe(true);
  });

  it("shows the test's answer and what to change", async () => {
    vi.spyOn(settingsApi, "testVirusScanner").mockResolvedValue({ ok: true, message: "The scanner works.", version: "ClamAV 1.5.5", notes: ["Set AlertEncrypted yes."] });
    show(true);
    await act(async () => button("Test the scanner").click());
    await vi.waitFor(() => expect(document.querySelector("[role=status]")?.textContent).toContain("Set AlertEncrypted yes."));
    expect(document.querySelector("[role=status]")!.textContent).toContain("The scanner works. (ClamAV 1.5.5)");
  });

  it("says so when the test itself could not run", async () => {
    vi.spyOn(settingsApi, "testVirusScanner").mockRejectedValue(new Error("offline"));
    show(true);
    await act(async () => button("Test the scanner").click());
    await vi.waitFor(() => expect(document.querySelector("[role=status]")?.textContent).toContain("Try again."));
  });

  it("says it in the server's words when it was tested too often, and keeps the focus on the button", async () => {
    vi.spyOn(settingsApi, "testVirusScanner").mockRejectedValue({ response: { status: 429, data: { message: "The scanner was tested several times just now." } } });
    show(true);
    button("Test the scanner").focus();
    await act(async () => button("Test the scanner").click());
    await vi.waitFor(() => expect(document.querySelector("[role=status]")?.textContent).toContain("tested several times just now"));
    expect(document.activeElement).toBe(button("Test the scanner"));
  });
});

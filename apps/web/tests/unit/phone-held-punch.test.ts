// @vitest-environment jsdom
/** A punch confirmed by holding the button on the phone Home goes through by itself, once, unless there is something to read or answer first. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement as h, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PunchInSteps } from "../../src/components/PunchIn";
import { usePunchInGate } from "../../src/lib/punch-in-gate";
import { attendanceApi, type MyToday } from "../../src/services/attendance-api";

const day = { enabled: true, punchInMode: "OPTIONAL", isWorkingDay: true, status: "ABSENT", record: null, steps: [] } as unknown as MyToday;
const punchIn = vi.fn();
let root: Root;

async function open(today: Partial<MyToday>, confirmed: boolean) {
  document.body.innerHTML = "<main></main>";
  root = createRoot(document.querySelector("main")!);
  const steps = h(PunchInSteps, { today: { ...day, ...today }, confirmed });
  await act(async () => root.render(h(StrictMode, null, h(QueryClientProvider, { client: new QueryClient() }, h(MemoryRouter, null, steps)))));
  await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
}
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.matchMedia = ((media: string) => ({ matches: false, media, addEventListener() {}, removeEventListener() {} })) as never;
  punchIn.mockReset().mockResolvedValue({ record: { punchInAt: new Date().toISOString(), siteLabel: null } });
  Object.assign(attendanceApi, { punchIn });
});
afterEach(() => act(async () => root.unmount()));

it("held: punches once. Opened in any other way: waits for the button", async () => {
  await open({}, true);
  expect(punchIn).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
  await open({}, false);
  expect(punchIn).toHaveBeenCalledTimes(1);
});

it("held, but the words about the location were never accepted, or there is a leave today: waits", async () => {
  await open({ steps: ["LOCATION"], consentNeeded: true, consentText: "words" } as Partial<MyToday>, true);
  await act(async () => root.unmount());
  await open({ leaveToday: { kind: "SOFT", requestId: "r", leaveTypeName: "Casual leave" } } as unknown as Partial<MyToday>, true);
  expect(punchIn).not.toHaveBeenCalled();
});

it("closing the sheet forgets that it was confirmed", () => {
  const { requestReopen } = usePunchInGate.getState();
  requestReopen(true, true);
  expect(usePunchInGate.getState().confirmed).toBe(true);
  requestReopen(false);
  requestReopen(true);
  expect(usePunchInGate.getState().confirmed).toBe(false);
});

it("a punch that failed says so and asks for the day again", async () => {
  punchIn.mockRejectedValue(new Error("no answer"));
  const asked = vi.spyOn(QueryClient.prototype, "invalidateQueries");
  await open({}, true);
  expect(document.body.textContent).toContain("Could not punch in");
  expect(asked.mock.calls.map((c) => c[0]?.queryKey)).toEqual(expect.arrayContaining([["attendance", "me"], ["attendance", "day-grid"]]));
  asked.mockRestore();
});

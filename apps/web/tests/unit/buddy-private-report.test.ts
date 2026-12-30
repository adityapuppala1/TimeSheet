// @vitest-environment jsdom
/** Reporting a private message: what the engine gives out and sends, and the dialog (components/buddy/private/ReportPrivate.tsx). */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const door = vi.hoisted(() => ({ reportable: vi.fn() }));
vi.mock("../../src/lib/buddy/private/engine", () => door);

import { ReportPrivate } from "../../src/components/buddy/private/ReportPrivate";
import { PrivateRefusal } from "../../src/lib/buddy/private/refusal";
import { PrivateProblem } from "../../src/lib/buddy/private/problem";
import type { KeptMessage } from "../../src/lib/buddy/private/rows";
import { emptyStore, usePrivate } from "../../src/lib/buddy/private/store";
import { settle } from "./buddy-harness";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const message = (seq: number, text: string, from = "u2"): KeptMessage => ({ is: "TEXT", other: "u2", from, device: `d-${from}`, id: `m${seq}`, n: seq, text, replyTo: null, at: null, seq, sentAt: new Date().toISOString(), got: seq, sealed: { body: `body ${seq}`, opening: `opening ${seq}` } });
const send = vi.fn();
const close = vi.fn();
let root: Root;
const boxes = () => [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
const button = (name: string) => [...document.querySelectorAll("button")].find((one) => one.textContent?.trim() === name)!;
const text = () => document.body.textContent ?? "";
const press = async (element: HTMLElement) => {
  await act(async () => element.click());
  await settle(2);
};
const reason = (name: string) => [...document.querySelectorAll("label")].find((one) => one.textContent === name)!.querySelector("input")!;

beforeEach(() => {
  usePrivate.setState({ ...emptyStore(), phase: "OPEN", server: { trial: { until: "2027-01-31", peopleMax: 25 } } as never, chats: [{ view: { id: 7, person: { id: "u2", name: "Asha Rao" } } } as never] });
  send.mockReset().mockResolvedValue({ messageId: "m9", at: "", proof: "PROVEN" });
  close.mockReset();
  door.reportable.mockReset().mockReturnValue({ message: message(9, "Keep <b>quiet</b>\nor else"), earlier: [2, 3, 4, 5, 6, 7].map((seq) => message(seq, `words ${seq}`, seq === 3 ? "u1" : "u2")), send });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
});
const show = async () => {
  act(() => root.render(createElement(ReportPrivate, { chatId: 7, userId: "u2", message: { from: "u2", device: "d-u2", id: "m9" }, open: true, onClose: close })));
  await settle(2);
};

describe("the dialog", () => {
  it("shows what will be read, with nothing ticked, and sends only what was ticked", async () => {
    await show();
    expect(door.reportable).toHaveBeenCalledWith({ chatId: 7, userId: "u2" }, { from: "u2", device: "d-u2", id: "m9" });
    expect(text()).toContain("Reviewers will be able to read this message. The rest of the chat stays private. Nobody in the chat is told.");
    expect(text()).toContain("There are two of you, so a reviewer will know you reported it.");
    expect(text()).toContain("“Keep <b>quiet</b>\nor else”");
    expect(document.querySelector("[data-report-private] b")).toBeNull();
    expect(boxes().map((box) => box.checked)).toEqual([false, false, false, false, false, false]);
    expect(boxes()[4].parentElement?.textContent).toContain("You, ");
    expect(boxes()[0].parentElement?.textContent).toContain("“words 7”Asha, ");
    await press(button("Send report"));
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("Choose a reason.");
    expect(send).not.toHaveBeenCalled();
    await press(boxes()[4]);
    await press(boxes()[1]);
    await press(boxes()[1]);
    await press(reason("Threat"));
    await press(button("Send report"));
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith([expect.objectContaining({ id: "m3" })], { reason: "THREAT" });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("lets five be ticked and no more", async () => {
    await show();
    for (const box of boxes().slice(0, 5)) await press(box);
    expect(boxes()[5].disabled).toBe(true);
    expect(text()).toContain("Five are ticked. Untick one to choose another.");
    await press(boxes()[0]);
    expect(boxes()[5].disabled).toBe(false);
  });

  it("stays open with the server's words, or its own, when it was not sent, and never says a text", async () => {
    await show();
    await press(reason("Spam"));
    for (const [error, words] of [
      [new PrivateRefusal("BUDDY_PRIVATE_PROOF", 422, "This report doesn't fit."), "This report doesn't fit."],
      [new PrivateRefusal("NO_ANSWER"), "The server didn't answer. Try again."],
      [new PrivateProblem("CLOSED"), "Private chat was closed. Open it again to report this message."],
      [new Error("body 9"), "The report could not be sent. Try again."]
    ] as const) {
      send.mockRejectedValueOnce(error);
      await press(button("Send report"));
      expect(document.querySelector('[role="alert"]')?.textContent).toBe(words);
    }
    expect(close).not.toHaveBeenCalled();
    expect(button("Send report").disabled).toBe(false);
  });

  it("says so when the text is gone from this device", async () => {
    door.reportable.mockReturnValue(null);
    await show();
    expect(text()).toContain("is not on this device any more");
    expect(document.querySelector("form")).toBeNull();
  });
});

// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { showRefusals } from "../../src/lib/phone-refusal";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let stop: () => void;
let moved: Element[];

beforeEach(() => {
  moved = [];
  Element.prototype.scrollIntoView = function () { moved.push(this); };
  document.elementFromPoint = () => null;
  document.body.innerHTML = `<div data-phone-page=""><div id="top"></div><input id="name" /><button id="tab">Tab</button><div class="phone-foot"><button id="send">Send</button></div></div>`;
  stop = showRefusals();
});
afterEach(() => { stop(); vi.restoreAllMocks(); });

const el = (id: string) => document.getElementById(id)!;
const refuse = (text: string) => { el("top").innerHTML = `<p role="alert">${text}</p>`; };

describe("a refusal after a button at the foot of the phone", () => {
  it("is brought into view", async () => {
    el("send").click();
    await wait(30);
    refuse("The offer was changed.");
    await wait(60);
    expect(moved.map((m) => m.textContent)).toEqual(["The offer was changed."]);
  });
  it("is brought into view again when the same press is refused again", async () => {
    el("send").click();
    refuse("3 things to fill in");
    await wait(60);
    el("send").click();
    await wait(450);
    expect(moved).toHaveLength(2);
  });
  it("leaves a message alone that was there before, or came by itself", async () => {
    refuse("Old");
    await wait(60);
    el("tab").click();
    refuse("A part could not be loaded");
    await wait(60);
    el("send").click();
    await wait(60);
    expect(moved).toHaveLength(0);
  });
  it("does not pull away somebody who types on", async () => {
    el("send").click();
    el("name").dispatchEvent(new Event("input", { bubbles: true }));
    refuse("2 things to fill in");
    await wait(60);
    expect(moved).toHaveLength(0);
  });
  it("does not move the page when the message can be seen", async () => {
    document.elementFromPoint = () => document.querySelector("[role=alert]");
    el("send").click();
    refuse("Seen");
    await wait(60);
    expect(moved).toHaveLength(0);
  });
});

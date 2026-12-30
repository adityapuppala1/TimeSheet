// @vitest-environment jsdom
/** Where the keyboard focus is after a press: on a switch that is disabled while it is saved, and in Buddy Chat where the pressed thing goes away. */
import { act, createElement, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DetailsPanel } from "../../src/components/buddy/DetailsPanel";
import { NotificationChoices } from "../../src/components/buddy/NotificationChoices";
import { Switch } from "../../src/components/ui/switch";
import { takeBoxFocus, useBoxFocus, wantBoxFocus } from "../../src/lib/buddy/box-focus";
import { chatView, message, status } from "./buddy-fixtures";
import { answers, API_NAMES, button, click, openMenu, page, settle, show, showPage, signIn, text, tidy } from "./buddy-harness";

const api = vi.hoisted(() => ({}) as Record<string, ReturnType<typeof vi.fn>>);
vi.mock("../../src/services/buddy-chat-api", () => ({ buddyChatApi: api }));
for (const name of API_NAMES) api[name] = vi.fn();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => {
  // The editor scrolls to the place it writes at, which jsdom can't measure.
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  answers(api);
  signIn();
});
afterEach(() => {
  tidy();
  vi.useRealTimers();
  useBoxFocus.setState({ wanted: null });
  for (const fn of Object.values(api)) fn.mockReset();
});

const on = () => document.activeElement as HTMLElement;
const label = () => on().getAttribute("aria-label");
/** As with the keyboard: the focus is on it when it is pressed. */
const pressed = async (name: string) => {
  const found = button(name)!;
  act(() => found.focus());
  await click(found);
};
/** Dialogs give the focus on in a timer of their own. */
const wait = async () => {
  await settle(12);
  await act(async () => void (await new Promise((r) => setTimeout(r, 80))));
};

describe("a switch that is disabled while its change is saved", () => {
  function Setting({ save, locked = false }: { save: (on: boolean) => Promise<void>; locked?: boolean }) {
    const [checked, setChecked] = useState(false);
    const [busy, setBusy] = useState(false);
    const change = async (next: boolean) => {
      setBusy(true);
      await save(next);
      setChecked(next);
      setBusy(false);
    };
    return createElement("div", null, createElement(Switch, { "aria-label": "Setting", checked, disabled: busy || locked, onCheckedChange: (next) => void change(next) }), createElement("button", null, "Next"));
  }

  it("keeps the focus, says that it waits, and does nothing when it is pressed again", async () => {
    let saved = () => {};
    const save = vi.fn(() => new Promise<void>((done) => (saved = done)));
    await show(createElement(Setting, { save }));
    await pressed("Setting");
    expect(label()).toBe("Setting");
    expect((on() as HTMLButtonElement).disabled).toBe(false);
    expect(on().getAttribute("aria-disabled")).toBe("true");
    await click(on());
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => saved());
    expect(label()).toBe("Setting");
    expect(on().getAttribute("aria-checked")).toBe("true");
    expect(on().hasAttribute("aria-disabled")).toBe(false);
    await click(on());
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenLastCalledWith(false);
  });

  it("is really disabled without the focus", async () => {
    await show(createElement(Setting, { save: async () => undefined, locked: true }));
    expect((button("Setting") as HTMLButtonElement).disabled).toBe(true);
  });

  it("is really disabled as soon as the focus moved on", async () => {
    await show(createElement(Setting, { save: () => new Promise<void>(() => undefined) }));
    await pressed("Setting");
    act(() => button("Next")!.focus());
    expect((button("Setting") as HTMLButtonElement).disabled).toBe(true);
  });

  it("so do the privacy choices of Buddy Chat", async () => {
    api.choices.mockResolvedValue({ choices: { notices: true, showText: true, outsideHours: "WORKSPACE", emailMentions: true, hideReads: false, hideStatus: false }, workspace: { outsideHours: "HOLD", showText: true, emailMentions: true, readReceipts: true, onlineStatus: true } });
    api.saveChoices.mockReturnValue(new Promise(() => {}));
    await show(createElement(NotificationChoices, { open: true, onClose: () => undefined }));
    await pressed("Hide my status");
    expect(api.saveChoices).toHaveBeenCalledWith({ hideStatus: true });
    expect(label()).toBe("Hide my status");
    // A disabled one keeps it here, but not in a browser.
    expect((on() as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("the text box of a chat", () => {
  const box = () => document.querySelector<HTMLElement>('[role="textbox"]');
  const CAN = { change: true, addPeople: true, changeRoles: true, archive: true, leave: true, mentionEveryone: true, deleteAny: true };
  const SOURCES = { departments: ["Kitchen"], projects: [], joinedDays: [] };

  it("gets the focus after a group was made, and the button for it after Cancel", async () => {
    api.groupSources.mockResolvedValue(SOURCES);
    api.groupPeople.mockResolvedValue({ people: ["u2", "u3"].map((id) => ({ id, name: `Person ${id}`, avatarUrl: null, designation: null, active: true, department: "Kitchen", relation: "NONE" })), total: 2 });
    const made = chatView(9, { kind: "GROUP", otherId: null, name: "Kitchen", myRole: "OWNER", can: CAN });
    api.createGroup.mockResolvedValue(made);
    const { router } = await showPage("/app/chat");
    await pressed("New chat or group");
    await pressed("Cancel");
    await wait();
    expect(on()).toBe(button("New chat or group"));

    await pressed("New chat or group");
    await click(button("A department"));
    const select = document.querySelector("select")!;
    await act(async () => {
      select.value = "Kitchen";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settle();
    api.chat.mockResolvedValue(made);
    await pressed("Create group");
    await wait();
    expect(router.state.location.pathname).toBe("/app/chat/9");
    expect(box()).not.toBeNull();
    expect(on()).toBe(box());
  });

  it("gets it back when an edit was saved, and when it was given up", async () => {
    const mine = message(2, { senderId: "u1", html: "<p>Helo</p>" });
    api.messages.mockResolvedValue(page([message(1), mine]));
    api.edit.mockResolvedValue({ message: { ...mine, html: "<p>Hello</p>", editedAt: new Date().toISOString(), changeSeq: 3 }, changeSeq: 3, people: [] });
    await showPage();
    for (const end of ["Save changes", "Stop editing"]) {
      const row = document.querySelector<HTMLElement>('[data-seq="2"]')!;
      act(() => void row.dispatchEvent(new MouseEvent("pointerover", { bubbles: true })));
      await openMenu(row.querySelector('[aria-label="More"]'));
      await click(button("Edit"));
      await wait();
      expect(text()).toContain("Editing your message");
      await pressed(end);
      await wait();
      expect(text()).not.toContain("Editing your message");
      expect(on()).toBe(box());
      act(() => on().blur());
    }
    await wait();
    expect(api.edit).toHaveBeenCalledTimes(1);
  });

  it("is not given it long after it was asked for, nor in another chat", () => {
    vi.useFakeTimers();
    wantBoxFocus(1);
    expect(takeBoxFocus(2)).toBe(false);
    expect(takeBoxFocus(1, 7)).toBe(false);
    expect(takeBoxFocus(1)).toBe(true);
    expect(takeBoxFocus(1)).toBe(false);
    wantBoxFocus(1);
    vi.advanceTimersByTime(60_000);
    expect(takeBoxFocus(1)).toBe(false);
  });
});

describe("the members of a group", () => {
  const CAN = { change: true, addPeople: true, changeRoles: true, archive: true, leave: true, mentionEveryone: true, deleteAny: true };
  const team = (ids: string[]) => chatView(1, { kind: "GROUP", otherId: null, name: "Lunch club", myRole: "OWNER", can: CAN, memberIds: ids, memberCount: ids.length });
  const names: Record<string, string> = { u1: "Asha Rao", u2: "Meera Joshi", u3: "Ben Shah" };
  let ids: string[];
  beforeEach(() => {
    ids = ["u1", "u2", "u3"];
    signIn({ can: { ...status().can, sendFiles: true } });
    api.chat.mockImplementation(async () => team(ids));
    api.members.mockImplementation(async () => ({ members: ids.map((id) => ({ person: { id, name: names[id], avatarUrl: null, designation: null, active: true }, role: "MEMBER", joinedAt: new Date().toISOString() })), more: false }));
    api.removeMember.mockImplementation(async (_chat: number, id: string) => {
      ids = ids.filter((i) => i !== id);
      return team(ids);
    });
  });
  const remove = async (name: string, answer: string) => {
    const menu = button(`More for ${name}`)!;
    act(() => menu.focus());
    await openMenu(menu);
    await click(button("Remove from group"));
    await pressed(answer);
    await wait();
  };

  it("removing one leaves the focus on the next one, and Cancel on the same", async () => {
    await show(createElement(DetailsPanel, { chatId: 1, onClose: () => undefined }));
    await remove("Meera Joshi", "Cancel");
    expect(label()).toBe("More for Meera Joshi");
    await remove("Meera Joshi", "Remove");
    expect(api.removeMember).toHaveBeenCalledWith(1, "u2");
    expect(button("More for Meera Joshi")).toBeUndefined();
    expect(label()).toBe("More for Ben Shah");
    // The last one: the one before, who is oneself and has no menu.
    await remove("Ben Shah", "Remove");
    expect(on().dataset.member).toBe("u1");
  });

  it("changing somebody's role leaves it on their menu", async () => {
    api.role.mockReturnValue(new Promise(() => {}));
    await show(createElement(DetailsPanel, { chatId: 1, onClose: () => undefined }));
    const menu = button("More for Ben Shah")!;
    act(() => menu.focus());
    await openMenu(menu);
    await click(button("Make admin"));
    await wait();
    expect(label()).toBe("More for Ben Shah");
    await openMenu(on());
    expect(document.querySelector("[role=menuitem]")).toBeNull();
  });
});

// @vitest-environment jsdom
/** A group's picture everywhere it is shown, who may add people, and a group begun from a department, a project or new colleagues. */
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DetailsPanel } from "../../src/components/buddy/DetailsPanel";
import { NewChatSheet } from "../../src/components/buddy/NewChatSheet";
import { systemText } from "../../src/lib/buddy/format";
import { uploadGroupPicture } from "../../src/lib/buddy/group-pictures";
import { useBuddy } from "../../src/lib/buddy/store";
import { chatView, status, summary } from "./buddy-fixtures";
import { answers, API_NAMES, button, click, failure, settle, show, showPage, signIn, text, tidy, type } from "./buddy-harness";

const api = vi.hoisted(() => ({}) as Record<string, ReturnType<typeof vi.fn>>);
vi.mock("../../src/services/buddy-chat-api", () => ({ buddyChatApi: api }));
for (const name of API_NAMES) api[name] = vi.fn();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PICTURE = "22222222-3333-4444-8555-666666666666";
const CAN = { change: true, addPeople: true, changeRoles: true, archive: true, leave: true, mentionEveryone: true, deleteAny: true };
const NO = { change: false, addPeople: false, changeRoles: false, archive: false, leave: true, mentionEveryone: false, deleteAny: false };
const team = (patch = {}) => chatView(1, { kind: "GROUP", otherId: null, name: "Lunch club", myRole: "OWNER", can: CAN, memberIds: ["u1", "u2", "u7"], ...patch });
const files = { can: { ...status().can, sendFiles: true } };
const person = (id: string, name: string, patch = {}) => ({ id, name, avatarUrl: null, designation: "Cook", active: true, department: "Kitchen", relation: "NONE", ...patch });
const pick = async (label: string, value: string) => {
  const select = [...document.querySelectorAll("label")].find((l) => l.textContent?.startsWith(label))!;
  const box = (select.querySelector("select") ?? document.getElementById(select.htmlFor)) as HTMLSelectElement;
  await act(async () => {
    box.value = value;
    box.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle();
  return box;
};
const pictures = () => [...document.querySelectorAll("img")].map((i) => i.getAttribute("src"));

let made = 0;
beforeEach(() => {
  made = 0;
  answers(api);
  api.members.mockResolvedValue({ members: [{ person: person("u2", "Meera Joshi"), role: "MEMBER", joinedAt: new Date().toISOString() }], page: 1, more: false });
  URL.createObjectURL = vi.fn(() => {
    made += 1;
    return `blob:picture-${made}`;
  });
  URL.revokeObjectURL = vi.fn();
  // Radix shows a picture once an Image has loaded it, which jsdom never does.
  vi.stubGlobal("Image", class { complete = true; naturalWidth = 1; src = ""; addEventListener() {} removeEventListener() {} });
  signIn(files);
});
afterEach(() => {
  tidy();
  vi.unstubAllGlobals();
  for (const fn of Object.values(api)) fn.mockReset();
});

describe("the picture of a group", () => {
  const chats = (pictureId: string | null) => api.chats.mockResolvedValue({ chats: [summary(1, { kind: "GROUP", otherId: null, name: "Lunch club", pictureId })], people: [], cursor: null });
  it("stands in the list and in the header, is fetched once for each, and goes when somebody signs out", async () => {
    chats(PICTURE);
    api.chat.mockResolvedValue(team({ pictureId: PICTURE }));
    await showPage();
    expect(pictures()).toEqual(["blob:picture-1", "blob:picture-1"]);
    expect(api.picturePreview.mock.calls).toEqual([[1, PICTURE]]);
    tidy();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:picture-1");
  });
  it("without one, or when it can't be loaded, the letters of the name stay", async () => {
    chats(PICTURE);
    api.chat.mockResolvedValue(team({ pictureId: PICTURE }));
    api.picturePreview.mockRejectedValue(failure(404));
    await showPage();
    expect(pictures()).toEqual([]);
    expect(text()).toContain("LC");
  });
  it("another picture is another address", async () => {
    api.chat.mockResolvedValue(team({ pictureId: PICTURE }));
    await show(createElement(DetailsPanel, { chatId: 1, onClose: () => undefined }));
    expect(api.pictureContent).toHaveBeenLastCalledWith(1, PICTURE);
    act(() => useBuddy.setState((s) => ({ views: { ...s.views, 1: team({ pictureId: "33333333-3333-4444-8555-666666666666" }) } })));
    await settle();
    expect(pictures()).toEqual(["blob:picture-2"]);
  });
  it("only an owner has the button, and nobody where files are off and there is none", async () => {
    for (const [view, patch, there] of [[team(), files, true], [team({ can: { ...CAN, changeRoles: false } }), files, false], [team(), { can: { ...status().can, sendFiles: false } }, false], [team({ pictureId: PICTURE }), { can: { ...status().can, sendFiles: false } }, true]] as const) {
      tidy();
      signIn(patch);
      api.chat.mockResolvedValue(view);
      await show(createElement(DetailsPanel, { chatId: 1, onClose: () => undefined }));
      expect(Boolean(button("Picture"))).toBe(there);
    }
  });
  it("is chosen, checked and shown, and says so on the way; a refused one says why", async () => {
    api.chat.mockResolvedValue(team());
    api.startPicture.mockResolvedValue({ id: PICTURE, parts: 1, partBytes: 100, stored: [], state: "UPLOADING" });
    api.putPart.mockResolvedValue(undefined);
    api.finishFile.mockResolvedValue({});
    await show(createElement(DetailsPanel, { chatId: 1, onClose: () => undefined }));
    await click(button("Picture"));
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    expect(input.accept).toBe(".jpg,.jpeg,.png,.webp,.gif");
    const choose = async (name: string) => {
      Object.defineProperty(input, "files", { configurable: true, value: [new File(["not really"], name)] });
      await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
      await settle(12);
    };
    await choose("Plan.pdf");
    expect(document.querySelector('[role="alert"]')!.textContent).toBe("Choose a JPEG, PNG, WebP or GIF picture.");
    expect(api.startPicture).not.toHaveBeenCalled();
    api.pictureWaiting.mockResolvedValue({ upload: { id: PICTURE, state: "WAITING", problem: null, scannerAway: false } });
    await choose("Team.png");
    expect(api.startPicture).toHaveBeenCalledWith(1, { name: "Team.png", bytes: 10 });
    expect(api.finishFile).toHaveBeenCalledWith(1, PICTURE);
    expect(text()).toContain("Checking the picture.");
    expect(document.querySelector('[role="alert"]')).toBeNull();
    api.pictureWaiting.mockResolvedValue({ upload: { id: PICTURE, state: "REFUSED", problem: "INFECTED", scannerAway: false } });
    await choose("Team.png");
    expect(document.querySelector('[role="alert"]')!.textContent).toContain("harmful");
    api.startPicture.mockRejectedValue({ response: { status: 403, data: { code: "BUDDY_NOT_ALLOWED", message: "Only owners can do this." } } });
    await choose("Team.png");
    expect(document.querySelector('[role="alert"]')!.textContent).toBe("Only owners can do this.");
  });
  it("is removed on request", async () => {
    api.chat.mockResolvedValue(team({ pictureId: PICTURE }));
    api.removePicture.mockResolvedValue(team());
    await show(createElement(DetailsPanel, { chatId: 1, onClose: () => undefined }));
    await click(button("Picture"));
    expect(button("Choose another")).toBeDefined();
    await click(button("Remove picture"));
    expect(api.removePicture).toHaveBeenCalledWith(1);
    expect(pictures()).toEqual([]);
    expect(button("Choose a picture")).toBeDefined();
  });
  it("removing it takes an older refusal away, from this browser or from the server", async () => {
    const wrong = () => document.querySelector('[role="alert"]')?.textContent;
    const REFUSED = { upload: { id: "33333333-3333-4444-8555-666666666666", state: "REFUSED", problem: "NOT_AS_NAMED", scannerAway: false } };
    for (const from of ["server", "browser"]) {
      tidy();
      signIn(files);
      api.chat.mockResolvedValue(team({ pictureId: PICTURE }));
      api.removePicture.mockResolvedValue(team());
      api.pictureWaiting.mockResolvedValue(from === "server" ? REFUSED : { upload: null });
      await show(createElement(DetailsPanel, { chatId: 1, onClose: () => undefined }));
      await click(button("Picture"));
      if (from === "browser") {
        const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
        Object.defineProperty(input, "files", { configurable: true, value: [new File(["x"], "Plan.pdf")] });
        await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
        await settle();
      }
      expect(wrong()).toBeTruthy();
      await click(button("Remove picture"));
      expect(wrong()).toBeUndefined();
    }
  });
  it("a given up upload is not begun", async () => {
    const abort = new AbortController();
    abort.abort();
    await expect(uploadGroupPicture(1, new File(["x"], "a.png"), 100, () => undefined, abort.signal)).rejects.toBeDefined();
    expect(api.startPicture).not.toHaveBeenCalled();
  });
});

describe("who may add people", () => {
  it("an owner chooses it under Edit; an admin is not asked, and sends nothing about it", async () => {
    api.change.mockResolvedValue(team());
    for (const owner of [true, false]) {
      tidy();
      signIn(files);
      api.chat.mockResolvedValue(team({ can: { ...CAN, changeRoles: owner } }));
      await show(createElement(DetailsPanel, { chatId: 1, onClose: () => undefined }));
      await click(button("Edit"));
      expect(text().includes("Who can add people")).toBe(owner);
      if (owner) await pick("Who can add people", "EVERYONE");
      await act(async () => void document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
      await settle();
      expect(api.change.mock.lastCall![1].whoCanAdd).toBe(owner ? "EVERYONE" : undefined);
    }
  });
  it("a member who may add people gets the button and no menu beside others; people of the group are not offered again", async () => {
    api.chat.mockResolvedValue(team({ myRole: "MEMBER", can: { ...NO, addPeople: true }, whoCanAdd: "EVERYONE" }));
    api.people.mockResolvedValue({ people: [person("u7", "Anil Rao"), person("u8", "Asha Rao")] });
    await show(createElement(DetailsPanel, { chatId: 1, onClose: () => undefined }));
    expect(button(/^More for/)).toBeUndefined();
    await click(button("Add people"));
    type(document.querySelector('[aria-label="Find a colleague by name"]'), "Rao");
    await act(async () => void (await new Promise((r) => setTimeout(r, 350))));
    await settle();
    expect(button(/Asha Rao/)).toBeDefined();
    expect(button(/Anil Rao/)).toBeUndefined();
  });
  it("the chat tells it in words", () => {
    const people = { u2: person("u2", "Meera Joshi") };
    const said = (note: object) => systemText(note as never, people as never, "u1");
    expect(said({ event: "ADDERS", byId: "u1", whoCanAdd: "OWNERS" })).toBe("You changed who can add people: owners");
    expect(said({ event: "ADDERS", byId: "u2", whoCanAdd: "EVERYONE" })).toBe("Meera Joshi changed who can add people: everyone");
    expect(said({ event: "PICTURE", byId: "u2", removed: false })).toBe("Meera Joshi changed the group's picture");
    expect(said({ event: "PICTURE", byId: "u1", removed: true })).toBe("You removed the group's picture");
  });
});

describe("a group in one step", () => {
  const SOURCES = { departments: ["Kitchen", "Sales"], projects: [{ id: "p1", name: "Summer menu" }], joinedDays: [30, 60, 90] };
  const PEOPLE = [person("u2", "Asha Rao"), person("u3", "Ben Shah", { relation: "BLOCKED" }), person("u4", "Cara Nair")];
  const opened = vi.fn();
  const open = async () => show(createElement(NewChatSheet, { open: true, onClose: () => undefined, onOpened: opened }));
  const boxes = () => [...document.querySelectorAll('[role="checkbox"]')];
  const nameBox = () => [...document.querySelectorAll("label")].find((l) => l.textContent === "Group name")!.querySelector("input")!;
  beforeEach(() => {
    opened.mockReset();
    api.groupSources.mockResolvedValue(SOURCES);
    api.groupPeople.mockResolvedValue({ people: PEOPLE, total: 3 });
    api.createGroup.mockResolvedValue(team({ id: 9 }));
  });
  it("a department: everybody but whom one blocked is chosen, people are taken out, and the group is made of the rest", async () => {
    await open();
    await click(button("A department"));
    await pick("Department", "Kitchen");
    expect(api.groupPeople).toHaveBeenCalledWith({ from: "DEPARTMENT", department: "Kitchen" });
    expect(text()).toContain("2 of 3 people chosen");
    expect(text()).toContain("You blocked this person");
    expect(boxes().map((b) => b.getAttribute("aria-checked"))).toEqual(["true", "false", "true"]);
    expect(nameBox().value).toBe("Kitchen");
    await click(boxes()[0]);
    expect(text()).toContain("1 of 3 people chosen");
    await pick("Who can add people", "OWNERS");
    await click(button("Create group"));
    expect(api.createGroup).toHaveBeenCalledWith({ name: "Kitchen", userIds: ["u4"], whoCanSend: "EVERYONE", whoCanAdd: "OWNERS" });
    expect(opened).toHaveBeenCalledWith(9);
  });
  it("a name somebody typed stays when the list changes; the list's own name goes with it", async () => {
    await open();
    await click(button("A department"));
    await pick("Department", "Kitchen");
    await pick("Department", "Sales");
    expect(nameBox().value).toBe("Sales");
    type(nameBox(), "Our plan");
    await pick("Department", "Kitchen");
    expect(nameBox().value).toBe("Our plan");
    await click(button("Choose by name"));
    expect(text()).not.toContain("Group name");
    await click(button("A project"));
    await pick("Project", "p1");
    expect(api.groupPeople).toHaveBeenLastCalledWith({ from: "PROJECT", projectId: "p1" });
  });
  it("new colleagues: no name is suggested, and the way is not there for whoever sees no joining dates", async () => {
    await open();
    await click(button("New colleagues"));
    await pick("Joined in the last", "60");
    expect(api.groupPeople).toHaveBeenCalledWith({ from: "JOINED", days: 60 });
    expect(nameBox().value).toBe("");
    expect((button("Create group") as HTMLButtonElement).disabled).toBe(true);
    tidy();
    signIn(files);
    api.groupSources.mockResolvedValue({ ...SOURCES, joinedDays: [], projects: [] });
    await open();
    expect([button("A department"), button("A project"), button("New colleagues")].map(Boolean)).toEqual([true, false, false]);
  });
  it("is not offered to whoever can't create groups, and nothing is asked", async () => {
    tidy();
    signIn({ can: { ...status().can, createGroups: false } });
    await open();
    expect(button("A department")).toBeUndefined();
    expect(api.groupSources).not.toHaveBeenCalled();
  });
  it("too many people: says how many have to go, and creates nothing", async () => {
    tidy();
    signIn({ limits: { ...status().limits!, maxGroupSize: 3 } });
    api.groupPeople.mockResolvedValue({ people: Array.from({ length: 12 }, (_, i) => person(`p${i}`, `Person ${i}`)), total: 1200 });
    await open();
    await click(button("A department"));
    await pick("Department", "Kitchen");
    expect(text()).toContain("A group can have 3 people with you. Take out 10 or more.");
    expect(text()).toContain("There are 1200 people. Only the first 12 are listed");
    expect((button("Create group") as HTMLButtonElement).disabled).toBe(true);
    await click(button("Choose none"));
    for (const box of boxes().slice(0, 2)) await click(box);
    expect((button("Create group") as HTMLButtonElement).disabled).toBe(false);
  });
  it("a list that can't be loaded says so", async () => {
    api.groupPeople.mockRejectedValue({ response: { status: 404, data: { message: "This project was not found." } } });
    await open();
    await click(button("A project"));
    await pick("Project", "p1");
    expect(document.querySelector('[role="alert"]')!.textContent).toBe("This project was not found.");
  });
});

// @vitest-environment jsdom
/** Where the keyboard focus goes when a dialog closes that was opened from a plain button: back to it, or near it when it is gone. Never nowhere. */
import { act, createElement as h, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogTitle } from "../../src/components/ui/alert-dialog";
import { Sheet, SheetContent, SheetTitle } from "../../src/components/ui/sheet";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

let root: Root;
const show = (element: ReactNode) => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root.render(element));
};
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});
const named = (name: string) => [...document.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent === name)!;
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 30))));
const press = async (name: string, focus = true) => {
  if (focus) act(() => named(name).focus());
  act(() => named(name).click());
  await settle();
};
const at = () => document.activeElement?.textContent;

type Opts = { left?: "gone" | "disabled" | "row gone"; own?: (event: Event) => void };
/** Two rows with a button each; the dialog of the second one can take it away. */
function Rows({ left, own }: Opts) {
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState(false);
  const row = done && left === "row gone" ? null : h("li", { key: 2 }, h("button", null, "Details"), done && left === "gone" ? null : h("button", { disabled: done && left === "disabled", onClick: () => setOpen(true) }, "Remove"));
  return h("main", null, h("button", null, "Top"), h("ul", null, h("li", { key: 1 }, h("button", null, "First")), row, h("li", { key: 3 }, h("button", null, "Last"))),
    h(AlertDialog, { open, onOpenChange: setOpen, children: h(AlertDialogContent, { onCloseAutoFocus: own, "aria-describedby": undefined, children: [h(AlertDialogTitle, { key: "t" }, "Sure?"), h(AlertDialogCancel, { key: "c" }, "Cancel"), h("button", { key: "y", onClick: () => (setDone(true), setOpen(false)) }, "Yes")] }) }));
}

it("back to the button that opened it", async () => {
  show(h(Rows));
  await press("Remove");
  await press("Cancel");
  expect(at()).toBe("Remove");
});
it("also when the browser gives a pressed button no focus", async () => {
  show(h(Rows));
  await press("Remove", false);
  await press("Cancel");
  expect(at()).toBe("Remove");
});
it.each([["gone", "Details"], ["disabled", "Details"], ["row gone", "First"]] as const)("to what was beside it when it is %s", async (left, near) => {
  show(h(Rows, { left }));
  await press("Remove");
  await press("Yes");
  expect(at()).toBe(near);
});
it("into the list it was in, not to something nearer in the order of the page but outside", async () => {
  function List() {
    const [open, setOpen] = useState(false);
    const [done, setDone] = useState(false);
    return h("main", null, h("button", null, "Back"), h("section", { tabIndex: -1 }, "Lines", !done && h("button", { onClick: () => setOpen(true) }, "Refuse")), h("button", null, "Next"),
      h(AlertDialog, { open, onOpenChange: setOpen, children: h(AlertDialogContent, { "aria-describedby": undefined, children: [h(AlertDialogTitle, { key: "t" }, "Sure?"), h("button", { key: "y", onClick: () => (setDone(true), setOpen(false)) }, "Yes")] }) }));
  }
  show(h(List));
  await press("Refuse");
  await press("Yes");
  expect(at()).toBe("Lines");
});
it("a caller's own place comes first, and one that does nothing leaves the focus nowhere no more", async () => {
  show(h(Rows, { own: (e) => (e.preventDefault(), named("Top").focus()) }));
  await press("Remove");
  await press("Cancel");
  expect(at()).toBe("Top");
  act(() => root.unmount());
  show(h(Rows, { own: () => {}, left: "gone" }));
  await press("Remove");
  await press("Yes");
  expect(at()).toBe("Details");
});
it("not away from a page that came instead and has the focus already", async () => {
  function App() {
    const [open, setOpen] = useState(false);
    const [next, setNext] = useState(false);
    return h("main", null, next ? h("div", null, h("button", null, "Menu"), h("input", { "aria-label": "Message", ref: (el: HTMLInputElement | null) => void setTimeout(() => el?.focus(), 0) })) : h("button", { onClick: () => setOpen(true) }, "New chat"),
      h(AlertDialog, { open, onOpenChange: setOpen, children: h(AlertDialogContent, { "aria-describedby": undefined, children: [h(AlertDialogTitle, { key: "t" }, "With whom?"), h("button", { key: "y", onClick: () => (setNext(true), setOpen(false)) }, "Start")] }) }));
  }
  show(h(App));
  await press("New chat");
  await press("Start");
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Message");
});
it("a question over a sheet: back into the sheet, and when both close, to what opened the sheet", async () => {
  function Both() {
    const [sheet, setSheet] = useState(false);
    const [ask, setAsk] = useState(false);
    return h("main", null, h("button", { onClick: () => setSheet(true) }, "Open"),
      h(Sheet, { open: sheet, onOpenChange: setSheet, children: h(SheetContent, { "aria-describedby": undefined, children: [h(SheetTitle, { key: "t" }, "Form"), h("button", { key: "l", onClick: () => setAsk(true) }, "Leave"),
        h(AlertDialog, { key: "a", open: ask, onOpenChange: setAsk, children: h(AlertDialogContent, { "aria-describedby": undefined, children: [h(AlertDialogTitle, { key: "t" }, "Sure?"), h(AlertDialogCancel, { key: "c" }, "Stay"), h("button", { key: "y", onClick: () => (setAsk(false), setSheet(false)) }, "Go")] }) })] }) }));
  }
  show(h(Both));
  await press("Open");
  await press("Leave");
  await press("Stay");
  expect(at()).toBe("Leave");
  await press("Leave");
  await press("Go");
  expect(at()).toBe("Open");
});
it("an item of a menu stands for the button of the menu", async () => {
  function Menu() {
    const [menu, setMenu] = useState(true);
    const [open, setOpen] = useState(false);
    return h("main", null, h("button", null, "Before"), h("button", { id: "more" }, "More"),
      menu && h("div", { role: "menu", "aria-labelledby": "more" }, h("button", { role: "menuitem", onClick: () => (setMenu(false), setOpen(true)) }, "Rename")),
      h(AlertDialog, { open, onOpenChange: setOpen, children: h(AlertDialogContent, { "aria-describedby": undefined, children: [h(AlertDialogTitle, { key: "t" }, "Rename"), h(AlertDialogCancel, { key: "c" }, "Cancel")] }) }));
  }
  show(h(Menu));
  await press("Rename");
  await press("Cancel");
  expect(at()).toBe("More");
});

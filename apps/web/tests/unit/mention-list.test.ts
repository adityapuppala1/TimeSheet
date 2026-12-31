/** The @mention list can be tapped while a dialog is open, and stays where it can be seen. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { MentionList, placeList } from "../../src/components/ui/mention-suggestion";

const SEEN = { top: 0, height: 780, width: 360 };
const SIZE = { width: 200, height: 270 };

describe("the mention list", () => {
  afterEach(() => void (document.body.innerHTML = ""));

  it("takes presses itself and lets none reach the dialog under it", () => {
    const command = vi.fn();
    const outside = vi.fn();
    document.addEventListener("pointerdown", outside);
    new MentionList({ items: [{ id: "1", label: "Mira" }], command } as never);
    const list = document.querySelector<HTMLElement>("[data-mention-list]")!;
    expect(list.className).toContain("pointer-events-auto");
    const option = list.querySelector("button")!;
    option.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    option.click();
    expect(outside).not.toHaveBeenCalled();
    expect(command).toHaveBeenCalledWith({ id: "1", label: "Mira" });
    document.removeEventListener("pointerdown", outside);
  });

  it("goes above the caret when the keyboard is in the way, and inside the screen's width", () => {
    const at = placeList({ top: 400, bottom: 420, left: 300 }, SIZE, { ...SEEN, height: 480 });
    expect(at).toEqual({ top: 124, left: 152, maxHeight: 270 });
  });

  it("goes under the caret when there is room, and is cut to the room there is", () => {
    expect(placeList({ top: 80, bottom: 100, left: 20 }, SIZE, SEEN).top).toBe(106);
    expect(placeList({ top: 150, bottom: 170, left: 20 }, SIZE, { ...SEEN, height: 300 })).toMatchObject({ top: 8, maxHeight: 136 });
  });
});

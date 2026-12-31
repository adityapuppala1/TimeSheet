/** What has to happen when an area of the settings is left on the phone: its open sheets close, and focus goes where the person is now. */
import { useCallback, useEffect, useRef, type FocusEvent } from "react";
import { areaName } from "./areas";

const LAYER = "[role=dialog], [role=alertdialog], [role=menu], [role=listbox]";
const OPEN = LAYER.split(", ").map((role) => `${role}[data-state=open]`).join(", ");
const STEP = 60;
/** Long enough for a sheet with a menu open in it, and for its closing movement. */
const STEPS = 12;

/** Escape for each of `own` that is on top, then `after`. What the app itself opened over them is left alone. */
export function closeLayers(own: Set<Element>, after: () => void): () => void {
  let timer = 0;
  const step = (left: number) => {
    const top = [...document.querySelectorAll(OPEN)].at(-1);
    if (top && own.has(top)) top.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    if (left > 0 && [...own].some((el) => el.isConnected)) {
      timer = window.setTimeout(step, STEP, left - 1);
      return;
    }
    own.clear();
    after();
  };
  step(STEPS);
  return () => window.clearTimeout(timer);
}

function goToHeading(): void {
  document.querySelector<HTMLElement>(".phone-set-head h1")?.focus({ preventScroll: true });
}
function goToRow(area: string): void {
  const name = areaName(area);
  const row = [...document.querySelectorAll<HTMLElement>(".phone-set-areas .phone-item")].find((el) => el.querySelector(".phone-item-title")?.textContent === name);
  row?.scrollIntoView({ block: "center" });
  row?.focus({ preventScroll: true });
}

/** `toSection`: the address names a part of the area, which finds its own place. Returns what the areas' box listens with. */
export function useLeaveArea(phone: boolean, shown: string, toSection: boolean) {
  const own = useRef(new Set<Element>());
  const before = useRef({ phone, shown });
  useEffect(() => {
    const was = before.current;
    before.current = { phone, shown };
    if (!phone) return;
    const moved = was.phone && was.shown !== shown;
    if (!toSection && (shown || !moved)) window.scrollTo({ top: 0 });
    if (!moved) return;
    return closeLayers(own.current, () => {
      if (!shown) goToRow(was.shown);
      else if (!toSection) goToHeading();
    });
  }, [phone, shown]); // eslint-disable-line react-hooks/exhaustive-deps

  // A sheet takes the focus when it opens, and React tells its owner's parents, although it stands elsewhere on the page.
  return useCallback((event: FocusEvent) => {
    const layer = event.target.closest(LAYER);
    if (layer) own.current.add(layer);
  }, []);
}

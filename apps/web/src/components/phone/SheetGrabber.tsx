/**
 * The bar at the top of a sheet that rises from the bottom: pull it down to close the sheet, which presses the sheet's own close button.
 * Nothing at all outside of the phone design, and for the eye and the finger only: "Close" and Escape do the same.
 */
import { useRef, type PointerEvent } from "react";
import { useMediaQuery } from "../../lib/use-media-query";
import { usePhoneFrame } from "../../lib/phone-look";

const CLOSES_AT = 90;

export function SheetGrabber({ always = false }: Readonly<{ /** A sheet from the bottom at every width, not only on a phone. */ always?: boolean }>) {
  const frame = usePhoneFrame();
  const small = useMediaQuery("(max-width: 639.98px)");
  const from = useRef<number | null>(null);
  if (!frame || !(small || always)) return null;
  const sheet = (e: PointerEvent<HTMLElement>) => e.currentTarget.closest<HTMLElement>("[role=dialog]");
  const set = (el: HTMLElement | null, px: number) => {
    el?.style.setProperty("--drag", `${px}px`);
    if (el) el.dataset.dragging = px > 0 ? "" : "off";
  };
  const end = (e: PointerEvent<HTMLElement>) => {
    if (from.current === null) return;
    const far = e.clientY - from.current;
    from.current = null;
    const el = sheet(e);
    const close = far > CLOSES_AT && e.type === "pointerup" ? el?.querySelector<HTMLElement>("[data-sheet-close]") : null;
    // The closing movement goes on from where the finger let go.
    if (close && el) el.dataset.dragging = "off";
    if (close) close.click();
    // Still open, because it was not far enough or the sheet asks something first: back up.
    if (close) requestAnimationFrame(() => el?.dataset.state === "open" && set(el, 0));
    else set(el, 0);
  };
  return (
    <span
      aria-hidden="true"
      className="phone-grabber"
      onPointerDown={(e) => {
        from.current = e.clientY;
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => from.current !== null && set(sheet(e), Math.max(0, e.clientY - from.current))}
      onPointerUp={end}
      onPointerCancel={end}
    />
  );
}

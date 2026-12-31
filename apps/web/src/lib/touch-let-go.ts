/**
 * A message holds its clock while the mouse is on it. A finger has no way to leave: after a touch, sonner still believes it is
 * hovering and the message stays for good. So once the finger is up, the list is told the pointer has left.
 */
export function letGoAfterTouch(doc: Document): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const leave = () => {
    for (const list of doc.querySelectorAll("[data-sonner-toaster]")) {
      list.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
      list.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: doc.body }));
    }
  };
  const lifted = (event: Event) => {
    if ((event as PointerEvent).pointerType !== "touch") return;
    clearTimeout(timer);
    // After the mouse events a browser makes up for the tap.
    timer = setTimeout(leave, 100);
  };
  const events = ["pointerup", "pointercancel"];
  for (const type of events) doc.addEventListener(type, lifted, true);
  return () => {
    clearTimeout(timer);
    for (const type of events) doc.removeEventListener(type, lifted, true);
  };
}

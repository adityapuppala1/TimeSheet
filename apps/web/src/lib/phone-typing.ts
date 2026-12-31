/**
 * WHAT: is somebody typing? The phone frame takes its bottom bar away while they are.
 *
 * The bar goes away at once and comes back only after the tap that ended the typing is over: a tapped button takes the focus before
 * its click, and a bar coming back then pushed a button at the foot of the page out from under the finger.
 */
const TEXT_BOXES = "textarea, [contenteditable=true], input:not([type=checkbox], [type=radio], [type=button], [type=range], [type=file])";

export function watchTyping(doc: Document, setTyping: (typing: boolean) => void): () => void {
  let down = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const inTextBox = () => doc.activeElement?.matches(TEXT_BOXES) ?? false;
  const later = () => {
    clearTimeout(timer);
    // While the finger or button is still down nothing moves; lifting it asks again.
    timer = setTimeout(() => !down && setTyping(inTextBox()), 60);
  };
  const onFocus = () => {
    if (!inTextBox()) return later();
    clearTimeout(timer);
    setTyping(true);
  };
  const press = () => {
    down = true;
  };
  const release = () => {
    down = false;
    later();
  };
  const listeners = { focusin: onFocus, focusout: later, pointerdown: press, pointerup: release, pointercancel: release };
  for (const [type, listener] of Object.entries(listeners)) doc.addEventListener(type, listener, true);
  return () => {
    clearTimeout(timer);
    for (const [type, listener] of Object.entries(listeners)) doc.removeEventListener(type, listener, true);
  };
}

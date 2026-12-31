/**
 * The frame of the next page, put up the moment a link is tapped. React draws the new page only when the whole screen has been worked out,
 * which on a slow phone is long after the finger has left, so this is plain DOM with a compositor animation and no state of React. It lies
 * over the old page, between the top bar and the bottom menu, and goes away when the new page is there.
 */
let ghost: HTMLElement | null = null;
let movement: Animation | null = null;
let giveUp = 0;

export function dropGhost(): number | null {
  const at = movement ? Number(movement.currentTime ?? 0) : null;
  window.clearTimeout(giveUp);
  ghost?.remove();
  ghost = null;
  movement = null;
  return at;
}

export function raiseGhost(slide: { page: Keyframe[]; timing: KeyframeAnimationOptions } | null): void {
  dropGhost();
  const el = document.createElement("div");
  el.className = "phone-ghost";
  el.setAttribute("aria-hidden", "true");
  for (let i = 0; i < 4; i++) el.append(document.createElement("i"));
  document.body.append(el);
  ghost = el;
  movement = slide && el.animate ? el.animate(slide.page, slide.timing) : null;
  // A page that never comes must not stay covered.
  giveUp = window.setTimeout(dropGhost, 8000);
}

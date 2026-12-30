/**
 * A message ("Status updated. Undo") lies over a dialog but is not part of it, so pressing it counts as pressing outside, which closes
 * the dialog. This keeps it open. A caller's own handler still decides about everything else.
 */
export function stayOpenForMessages<E extends Event>(own?: (event: E) => void): (event: E) => void {
  return (event) => {
    if (event.target instanceof Element && event.target.closest("[data-sonner-toaster]")) event.preventDefault();
    else own?.(event);
  };
}

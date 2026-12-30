/**
 * The seam between control-prisma.ts's write hook and whoever keeps something of the control plane in memory for a moment: a workspace is
 * locked, moved, renamed or given another plan from some thirty places, and none of them has to know who keeps a copy.
 *
 * It says that something MAY have changed, never what: it comes before the write, and again after it, because that write may still be in a
 * transaction. The listeners throw their copies away (utils/short-cache.ts).
 */
const listeners = new Set<() => void>();

export function onControlChange(listener: () => void): void {
  listeners.add(listener);
}
export function notifyControlWrite(): void {
  for (const listener of listeners) listener();
}

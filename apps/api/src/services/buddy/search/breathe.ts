/** Long work gives other requests of this server their turn every few milliseconds. */
const SLICE_MS = 8;

export type Breathe = () => Promise<void>;
/** One for each piece of work. Costs next to nothing while the slice is not used up. */
export function breather(): Breathe {
  let since = performance.now();
  return async () => {
    if (performance.now() - since < SLICE_MS) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
    since = performance.now();
  };
}

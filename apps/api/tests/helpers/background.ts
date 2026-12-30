/** Stands in for src/utils/run-in-background.ts, so that a test can wait for what was left to run:
 *  vi.mock("../../src/utils/run-in-background.js", () => import("../helpers/background.js")). */
const running = new Set<Promise<unknown>>();
export function runInBackground(promise: PromiseLike<unknown>, label = "background"): void {
  const kept = Promise.resolve(promise)
    .catch((error: unknown) => console.warn(`[${label}]`, error instanceof Error ? error.message : error))
    .finally(() => running.delete(kept));
  running.add(kept);
}
export async function backgroundDone(): Promise<void> {
  while (running.size > 0) await Promise.all(running);
}

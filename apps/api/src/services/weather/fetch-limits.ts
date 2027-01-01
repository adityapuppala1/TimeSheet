/** How both outside questions of the weather are held back: a few a second, a short wait, and an answer read only up to a limit. */
export const TIMEOUT_MS = 4_000;
/** Nobody's Home waits longer than this. The question goes on and fills the memory. */
const PATIENCE_MS = 2_500;

const begun = new Map<string, number[]>();

/** At most `most` questions of one kind in a second. */
export function mayBegin(kind: string, most: number, now: number): boolean {
  const last = (begun.get(kind) ?? []).filter((at) => now - at < 1_000);
  const may = last.length < most;
  begun.set(kind, may ? [...last, now] : last);
  return may;
}

/** How long a question waits in the short queue: 20 tries, about as long as somebody waits anyway. */
const QUEUE_TRIES = 20;

/** A place in the queue of this second, or false when none came free in time. */
export async function turn(kind: string, most: number): Promise<boolean> {
  let tries = 0;
  let free = mayBegin(kind, most, Date.now());
  while (!free && tries < QUEUE_TRIES) {
    await new Promise((done) => setTimeout(done, 100));
    free = mayBegin(kind, most, Date.now());
    tries += 1;
  }
  return free;
}

const spent = new Map<string, { day: string; calls: number }>();

/** Counts `cost` for today (UTC), or says no when that would be more than `most`. */
export function withinBudget(kind: string, cost: number, most: number, now: number): boolean {
  const day = new Date(now).toISOString().slice(0, 10);
  const kept = spent.get(kind);
  const calls = (kept?.day === day ? kept.calls : 0) + cost;
  if (calls > most) return false;
  spent.set(kind, { day, calls });
  return true;
}

export async function patiently(asking: Promise<unknown>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([asking, new Promise((done) => (timer = setTimeout(done, PATIENCE_MS)))]);
  clearTimeout(timer);
}

export async function readJson(response: Response, most: number): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const parts: Uint8Array[] = [];
  let size = 0;
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    size += next.value.byteLength;
    if (size > most) {
      await reader.cancel();
      return null;
    }
    parts.push(next.value);
  }
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
}

/** For tests. */
export function forgetBegun(): void {
  begun.clear();
  spent.clear();
}

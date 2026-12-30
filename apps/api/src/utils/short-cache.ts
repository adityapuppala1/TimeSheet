/**
 * A few answers kept in memory for a few seconds, for what every request asks and almost nobody ever changes.
 *
 * NEVER for what must count at once everywhere: whether an account or a session is still good, somebody's role, who is in a chat, a block,
 * a hold. Another server learns of a change only when its copy runs out, KEPT_MS after the read BEGAN.
 *
 * ON THIS SERVER A CHANGE COUNTS AT ONCE. Whoever has just written, and whose write is COMMITTED, calls forget(key): the next question reads again,
 * and a read that began before is not kept. Whoever writes inside a transaction that is still open, or does not know which key it was, calls clear():
 * for a while after it nothing is kept or shared, and every question goes to the database.
 *
 * A read that fails is nobody's answer but the asker's own: neither kept nor shared. So a fault passes with the fault, and a refusal is worked out for each person who asks. The key must name the workspace.
 */
export const KEPT_MS = 5_000;
/** Longer than any transaction that writes such a thing. */
export const UNSURE_MS = 10_000;
/** Beyond this many, the one read longest ago goes. */
export const MOST = 500;

interface Entry<V> {
  begunAt: number;
  answer: Promise<V | null>;
}

export class ShortCache<V> {
  private readonly entries = new Map<string, Entry<V>>();
  private unsureUntil = 0;

  /** For how long an answer counts here, in milliseconds. */
  constructor(private readonly keptMs = KEPT_MS) {}

  async get(key: string, read: () => Promise<V>): Promise<V> {
    if (Date.now() < this.unsureUntil) return read();
    const known = this.entries.get(key);
    if (known && Date.now() - known.begunAt < this.keptMs) {
      const answer = await known.answer;
      // Asked again, because a change may have come while this one was on its way.
      if (answer !== null && this.entries.get(key) === known) return answer;
      return read();
    }
    const begun = read();
    const entry: Entry<V> = { begunAt: Date.now(), answer: begun.catch(() => null) };
    this.entries.delete(key);
    this.entries.set(key, entry);
    if (this.entries.size > MOST) this.entries.delete(this.entries.keys().next().value!);
    try {
      return await begun;
    } catch (error) {
      if (this.entries.get(key) === entry) this.entries.delete(key);
      throw error;
    }
  }

  /** The answer for this key was changed, and the change is committed. The others stay. */
  forget(key: string): void {
    this.entries.delete(key);
  }
  /** Something it holds was changed, or is about to be. */
  clear(): void {
    this.entries.clear();
    this.unsureUntil = Date.now() + UNSURE_MS;
  }
  /** Tests only: empty, and sure again. */
  reset(): void {
    this.entries.clear();
    this.unsureUntil = 0;
  }
  get size(): number {
    return this.entries.size;
  }
}

/**
 * Waiting lines for pushes, one for each push service (outbox.ts).
 *
 * ONE SERVICE NEVER STOPS ANOTHER: each has places of its own. One that does not answer costs ten seconds a time, so after a few faults in a row its line
 * rests; then one piece of work tries it, and the line goes on only when that one was answered.
 *
 * ONE WORKSPACE NEVER STOPS ANOTHER: they take turns, whatever each has waiting, and none has all the places. A full line drops from whoever has the most in it.
 */
import { AsyncResource } from "node:async_hooks";
import { errorCodeOf } from "../../utils/error-code.js";

type Work = () => Promise<void>;
export interface LaneSize {
  atOnce: number;
  /** Of these, at most so many for one workspace. */
  forOne: number;
  /** Beyond this, something is dropped: news is written in a loop, or the service has been away for long. */
  mostWaiting: number;
}
const FAULTS_BEFORE_REST = 5;

export class Lane {
  /** By workspace, in the order of their turns. None is empty. */
  private readonly waiting = new Map<string, Work[]>();
  private readonly working = new Map<string, number>();
  private count = 0;
  private running = 0;
  private dropped = 0;
  private faults = 0;
  private restUntil = 0;
  private alarm: NodeJS.Timeout | null = null;

  constructor(
    private readonly name: string,
    private readonly size: LaneSize,
    private readonly restMs: () => number = () => 30_000
  ) {}

  add(workspace: string, work: Work): void {
    if (this.count >= this.size.mostWaiting && !this.makeRoom(workspace)) return;
    // BOUND to the workspace it was asked in. Whoever ends before it starts it, and that is often a piece of work of another workspace.
    const bound = AsyncResource.bind(work);
    const own = this.waiting.get(workspace);
    if (own) own.push(bound);
    else this.waiting.set(workspace, [bound]);
    this.count += 1;
    this.next();
  }

  /** What the service did with the last push. `false`: it did not answer, or said that it is broken. */
  heard(answered: boolean): void {
    this.faults = answered ? 0 : this.faults + 1;
    if (this.faults >= FAULTS_BEFORE_REST) this.restUntil = Date.now() + this.restMs();
  }
  get rests(): boolean {
    return this.places() === 0;
  }
  get empty(): boolean {
    return this.running === 0 && this.count === 0;
  }
  clear(): void {
    this.waiting.clear();
    this.count = 0;
    if (this.alarm) clearTimeout(this.alarm);
    this.alarm = null;
  }

  private places(): number {
    if (this.faults < FAULTS_BEFORE_REST) return this.size.atOnce;
    return Date.now() < this.restUntil ? 0 : 1;
  }

  /** Of whoever has the most waiting, the newest goes. false: that is whoever asks now, and the new one is not taken. */
  private makeRoom(workspace: string): boolean {
    this.dropped += 1;
    if (this.dropped % 100 === 1) console.warn(`[push] ${this.name}: too many are waiting, ${this.dropped} dropped since the start.`);
    const own = this.waiting.get(workspace)?.length ?? 0;
    let most: Work[] = [];
    for (const works of this.waiting.values()) if (works.length > most.length) most = works;
    if (most.length <= own + 1) return false;
    most.pop();
    this.count -= 1;
    return true;
  }

  /** The next piece of work, of the workspace whose turn it is. */
  private take(): { workspace: string; work: Work } | null {
    for (const [workspace, works] of this.waiting) {
      if ((this.working.get(workspace) ?? 0) >= this.size.forOne) continue;
      const work = works.shift()!;
      this.count -= 1;
      this.waiting.delete(workspace);
      if (works.length > 0) this.waiting.set(workspace, works);
      return { workspace, work };
    }
    return null;
  }

  private next(): void {
    while (this.running < this.places()) {
      const taken = this.take();
      if (!taken) return;
      this.start(taken.workspace, taken.work);
    }
    if (!this.rests || this.count === 0 || this.alarm) return;
    this.alarm = setTimeout(() => {
      this.alarm = null;
      this.next();
    }, Math.max(1, this.restUntil - Date.now()));
    this.alarm.unref();
  }

  private start(workspace: string, work: Work): void {
    this.running += 1;
    this.working.set(workspace, (this.working.get(workspace) ?? 0) + 1);
    work()
      .catch((error: unknown) => console.warn(`[push] not sent: ${errorCodeOf(error)}`))
      .finally(() => {
        this.running -= 1;
        const left = this.working.get(workspace)! - 1;
        if (left > 0) this.working.set(workspace, left);
        else this.working.delete(workspace);
        this.next();
      });
  }
}

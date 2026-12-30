/**
 * WHOM EACH OF MANY PEOPLE DEPENDS ON, over the rows of the record (separate-people.ts has the rule, and is the only one to use this). The answers are those of walking from every
 * row of every person by itself, as it was done at first; tests/unit/separate-people-reach.test.ts compares the two on made-up histories. Only the work is shared:
 *
 *   - A MOMENT of a person is what counted of their rows at some time: of each kind the last row before it. One row is in many moments, and each is worked out once.
 *   - Where a moment leads to is the same from wherever it is reached, so it is one list, or a row of bits where the list would be longer.
 *   - A circle can only be among people who lead to each other in the whole record. Those are found once, and everybody else needs no look for circles.
 *
 * IT STOPS. After `work` steps for all of them together everybody who is left counts as depending on somebody unknown, so as separate from nobody. The steps are counted and not
 * timed: the same record always gives the same answer, however busy the server is.
 */
export interface ReachRow {
  id: bigint;
  /** Of each slot the last one counts. */
  slot: string;
  others: readonly string[];
  /** It takes the place of the row before it in its slot, and leads to nobody. */
  silent: boolean;
}
export interface ReachPerson {
  rows: readonly ReachRow[];
  /** false: nobody can answer for them. */
  whole: boolean;
}
export interface Reached {
  /** Everybody a row leads to, without the one it is about. */
  people: ReadonlySet<string>;
  /** Somebody unknown is among them, there is a circle, or it was too much. */
  unknown: boolean;
}
export const REACH_LIMITS = { steps: 1000, work: 12_000_000 };

interface Moment {
  person: number;
  rows: readonly number[];
  /** Made when somebody first comes here: the moments it leads to, as a list or as bits, and those of the same tangle. */
  leads?: { list: readonly number[] } | { bits: Uint32Array };
  tangled?: readonly number[];
}
interface Row {
  id: bigint;
  others: readonly number[];
}

const WORD = 32;
/** The place of the lowest bit that is set. */
const lowest = (word: number): number => WORD - 1 - Math.clz32(word & -word);

interface Step {
  n: number;
  further: Iterator<number>;
}
/** Who leads to each other, over any number of others: Tarjan's strongly connected components, without calling itself, because a long chain must not fill the stack. */
class Tangles {
  /** Of each one the number of its tangle. 0: in none. */
  readonly found: number[];
  private readonly order: number[];
  private readonly low: number[];
  private readonly open: number[] = [];
  private readonly isOpen: boolean[];
  private next = 0;
  private count = 0;

  constructor(private readonly leads: readonly ReadonlySet<number>[]) {
    this.found = leads.map(() => 0);
    this.order = leads.map(() => -1);
    this.low = leads.map(() => 0);
    this.isOpen = leads.map(() => false);
    for (let first = 0; first < leads.length; first += 1) {
      const path = this.order[first] === -1 ? [this.enter(first)] : [];
      while (path.length > 0) this.go(path);
    }
  }
  private enter(n: number): Step {
    this.order[n] = this.next;
    this.low[n] = this.next;
    this.next += 1;
    this.open.push(n);
    this.isOpen[n] = true;
    return { n, further: this.leads[n].values() };
  }
  private go(path: Step[]): void {
    const here = path[path.length - 1];
    const step = here.further.next();
    if (step.done) {
      path.pop();
      if (this.low[here.n] === this.order[here.n]) this.close(here.n);
      const above = path.at(-1);
      if (above) this.low[above.n] = Math.min(this.low[above.n], this.low[here.n]);
    } else if (this.order[step.value] === -1) path.push(this.enter(step.value));
    else if (this.isOpen[step.value]) this.low[here.n] = Math.min(this.low[here.n], this.order[step.value]);
  }
  private close(n: number): void {
    const members = this.open.splice(this.open.lastIndexOf(n));
    if (members.length > 1) this.count += 1;
    for (const m of members) {
      this.isOpen[m] = false;
      if (members.length > 1) this.found[m] = this.count;
    }
  }
}

export class Reach {
  private readonly index = new Map<string, number>();
  private readonly names: string[] = [];
  private readonly whole: boolean[] = [];
  private readonly rows: Row[] = [];
  /** Of each person: the ids of all their rows, and which moment there was before each and after the last. */
  private readonly times: { ids: bigint[]; moments: number[] }[] = [];
  private readonly moments: Moment[] = [];
  /** People in one tangle lead to each other. 0: in none. */
  private readonly tangle: number[];
  private left = REACH_LIMITS.work;

  constructor(
    known: ReadonlyMap<string, ReachPerson>,
    private readonly unknownId: string
  ) {
    for (const [id, person] of known) this.add(id, person.whole);
    for (const [id, person] of known) this.addTimes(this.index.get(id)!, person);
    // Somebody who was never looked up: nobody can answer for them.
    for (let n = 0; n < this.names.length; n += 1) this.times[n] ??= { ids: [], moments: [this.addMoment(n, [])] };
    this.tangle = this.tangles();
  }

  private add(id: string, whole: boolean): number {
    const there = this.index.get(id);
    if (there !== undefined) return there;
    this.index.set(id, this.names.length);
    this.whole.push(whole);
    return this.names.push(id) - 1;
  }
  private addMoment(person: number, rows: readonly number[]): number {
    return this.moments.push({ person, rows }) - 1;
  }
  private addTimes(person: number, { rows }: ReachPerson): void {
    const last = new Map<string, number | null>();
    const same = new Map<string, number>();
    const moment = (): number => {
      const now = [...last.values()].filter((r) => r !== null);
      const key = now.join(" ");
      const found = same.get(key) ?? this.addMoment(person, now);
      same.set(key, found);
      return found;
    };
    const times = { ids: [] as bigint[], moments: [moment()] };
    for (const r of rows) {
      last.set(r.slot, r.silent ? null : this.rows.push({ id: r.id, others: r.others.map((id) => this.add(id, false)) }) - 1);
      times.ids.push(r.id);
      times.moments.push(moment());
    }
    this.times[person] = times;
  }
  /** What counted of this person before that row, or counts now. */
  private momentOf(person: number, before: bigint | null): number {
    const { ids, moments } = this.times[person];
    if (before === null) return moments[ids.length];
    let [from, to] = [0, ids.length];
    while (from < to) {
      const middle = (from + to) >> 1;
      if (ids[middle] < before) from = middle + 1;
      else to = middle;
    }
    return moments[from];
  }
  /** Whoever made a change: as they are now, and as they were then. */
  private targets(rows: readonly number[]): Set<number> {
    const found = new Set<number>();
    for (const r of rows) {
      const { id, others } = this.rows[r];
      this.left -= others.length;
      for (const other of others) found.add(this.momentOf(other, null)).add(this.momentOf(other, id));
    }
    return found;
  }

  private tangles(): number[] {
    const leads = Array.from({ length: this.names.length }, () => new Set<number>());
    for (const { person, rows } of this.moments) for (const r of rows) for (const other of this.rows[r].others) leads[person].add(other);
    return new Tangles(leads).found;
  }

  private leadsOf(m: Moment): NonNullable<Moment["leads"]> {
    if (m.leads) return m.leads;
    const found = this.targets(m.rows);
    const words = Math.ceil(this.moments.length / WORD);
    let leads: NonNullable<Moment["leads"]> = { list: [...found] };
    if (found.size > words) {
      const bits = new Uint32Array(words);
      for (const n of found) bits[n >> 5] |= 1 << (n & 31);
      leads = { bits };
    }
    m.leads = leads;
    return leads;
  }
  /** Puts what this moment leads to in the queue, without what was seen. */
  private spread(m: Moment, seen: Uint32Array, queue: number[]): void {
    const leads = this.leadsOf(m);
    if ("list" in leads) {
      this.left -= leads.list.length + 1;
      for (const n of leads.list) this.push(n, seen, queue);
      return;
    }
    this.left -= leads.bits.length;
    for (let w = 0; w < seen.length; w += 1) {
      for (let more = leads.bits[w] & ~seen[w]; more !== 0; more &= more - 1) queue.push(w * WORD + lowest(more));
      seen[w] |= leads.bits[w];
    }
  }
  private push(n: number, seen: Uint32Array, queue: number[]): void {
    if (seen[n >> 5] & (1 << (n & 31))) return;
    seen[n >> 5] |= 1 << (n & 31);
    queue.push(n);
  }

  /** Everybody that one row of `start` leads to. */
  follow(start: string, row: Pick<ReachRow, "id" | "others">): Reached {
    if (this.left < 0) return { people: new Set(), unknown: true };
    const from = this.index.get(start)!;
    const seen = new Uint32Array(Math.ceil(this.moments.length / WORD));
    const queue: number[] = [];
    this.left -= seen.length + row.others.length;
    for (const id of row.others) {
      const other = this.index.get(id)!;
      this.push(this.momentOf(other, null), seen, queue);
      this.push(this.momentOf(other, row.id), seen, queue);
    }
    const people = new Set<string>();
    const walked: Moment[] = [];
    let unknown = false;
    for (const n of queue) {
      const m = this.moments[n];
      // Back at the beginning: whoever they lead to is asked about there.
      if (m.person === from) {
        unknown = true;
        continue;
      }
      if (this.names[m.person] !== this.unknownId) people.add(this.names[m.person]);
      if (!this.whole[m.person] || walked.length > REACH_LIMITS.steps || this.left < 0) {
        unknown = true;
        continue;
      }
      walked.push(m);
      this.spread(m, seen, queue);
    }
    return { people, unknown: unknown || walked.length > REACH_LIMITS.steps || this.hasCircle(walked) };
  }

  /** Whether somebody leads back to themselves, by what counted at any of the moments that were walked through. */
  private hasCircle(walked: readonly Moment[]): boolean {
    const leads = new Map<number, Set<number>>();
    for (const m of walked) {
      if (this.tangle[m.person] === 0) continue;
      m.tangled ??= [...new Set(m.rows.flatMap((r) => this.rows[r].others.filter((other) => this.tangle[other] === this.tangle[m.person])))];
      const mine = leads.get(m.person) ?? new Set();
      leads.set(m.person, mine);
      this.left -= m.tangled.length;
      for (const other of m.tangled) mine.add(other);
    }
    // Whoever leads to nobody is taken away, and then whoever led only to them. Whoever is left is in a circle or leads to one.
    const ledBy = new Map<number, number[]>();
    const open = new Map<number, number>();
    for (const [person, others] of leads) {
      const known = [...others].filter((other) => leads.has(other));
      open.set(person, known.length);
      for (const other of known) {
        const by = ledBy.get(other) ?? [];
        by.push(person);
        ledBy.set(other, by);
      }
    }
    const gone = [...open].filter(([, count]) => count === 0).map(([person]) => person);
    for (const person of gone)
      for (const above of ledBy.get(person) ?? []) {
        const count = open.get(above)! - 1;
        open.set(above, count);
        if (count === 0) gone.push(above);
      }
    return gone.length < open.size;
  }
}

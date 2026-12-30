/** One read for everybody who asks the same at the same moment, and for a second or two after it. In memory, and never for longer: what
 *  is kept are rows as they are stored, with the texts still encrypted. */
const KEPT_MS = 2_000;
/** Beyond this many different questions each is simply read. */
const MOST = 500;
/** All kept answers of this server together. A page of long messages is several megabytes, so a number of answers limits nothing. */
export const SHARED_MOST_BYTES = 16 * 1024 * 1024;
const reads = new Map<string, Promise<unknown>>();
let bytesKept = 0;

interface Group {
  busy: number;
  /** All its places are taken, or were a moment ago: see inTurns. */
  full: boolean;
  line: (() => void)[];
}
/**
 * At most `each` of one group (a workspace) at the same time, and `all` of all groups together; the others wait their turn. A free place
 * goes to the group that has the fewest at work, and within it to whoever came first: a workspace where everybody comes back at once
 * fills its own places and leaves room for the next one.
 *
 * `inStep`: once a group has filled its places, the next ones begin when half of them are free again, and then together. Those that begin in the
 * same moment ask their questions in the same moment (gathered, below). Only for short work that is much alike.
 */
export function inTurns(each: number, all: number, inStep = false): <T>(group: string, work: () => Promise<T>) => Promise<T> {
  const groups = new Map<string, Group>();
  let busy = 0;
  const begin = () => {
    while (busy < all) {
      for (const g of groups.values()) g.full = inStep && g.full ? g.busy > each / 2 : g.busy === each;
      const [next] = [...groups.values()].filter((g) => g.line.length > 0 && !g.full).sort((a, b) => a.busy - b.busy);
      if (!next) return;
      busy += 1;
      next.busy += 1;
      next.line.shift()!();
    }
  };
  return async (name, work) => {
    const group = groups.get(name) ?? { busy: 0, full: false, line: [] };
    groups.set(name, group);
    await new Promise<void>((resolve) => {
      group.line.push(resolve);
      begin();
    });
    try {
      return await work();
    } finally {
      busy -= 1;
      group.busy -= 1;
      if (group.busy === 0 && group.line.length === 0) groups.delete(name);
      begin();
    }
  };
}

const running = new Map<string, Promise<unknown>>();
/** One read for everybody who asks while it is on its way, and nothing kept after it: an answer is never older than the read took.
 *  For what counts for the whole workspace, when hundreds of people come back in the same second. */
export function together<T>(key: string, read: () => Promise<T>): Promise<T> {
  const known = running.get(key);
  if (known) return known as Promise<T>;
  const answer = read().finally(() => running.delete(key));
  running.set(key, answer);
  return answer;
}

/**
 * THE SAME MOMENT. Requests of a busy chat go on together (middleware/in-step.ts), so they come to the same question in the same moment.
 * Below they wait for each other until the end of it, and only then the read BEGINS. So nobody gets an answer from before their question,
 * and nothing is kept: it is one read for ten people instead of ten, nothing more.
 */
const endOfMoment = (): Promise<void> => new Promise((resolve) => process.nextTick(resolve));

const beginning = new Map<string, Promise<unknown>>();
/** One read for everybody who asks the SAME question in one moment. The key names the workspace and everything the answer depends on. */
export function sameMoment<T>(key: string, read: () => Promise<T>): Promise<T> {
  const known = beginning.get(key);
  if (known) return known as Promise<T>;
  const answer = endOfMoment().then(() => {
    beginning.delete(key);
    return read();
  });
  beginning.set(key, answer);
  return answer;
}

/** One query for the questions many people ask of the same KIND in one moment. `readAll` answers them in their order, and each gets the answer in
 *  the place of their own question. Only questions of one `group` (a workspace) go together, at most `most` in one query. `size`: when questions are not
 *  equally large, how large one is, and how much of it one query takes. A question that is larger than that alone goes alone. */
export function gathered<Q, A>(most: number, readAll: (questions: readonly Q[]) => Promise<readonly A[]>, size?: { of: (question: Q) => number; most: number }): (group: string, question: Q) => Promise<A> {
  const open = new Map<string, { questions: Q[]; taken: number; answers: Promise<readonly A[]> }>();
  const begin = (group: string) => {
    const questions: Q[] = [];
    const round = {
      questions,
      taken: 0,
      answers: endOfMoment().then(() => {
        if (open.get(group) === round) open.delete(group);
        return readAll(questions);
      })
    };
    open.set(group, round);
    return round;
  };
  return async (group, question) => {
    const known = open.get(group);
    const large = size?.of(question) ?? 0;
    const round = known && known.questions.length < most && (!size || known.taken + large <= size.most) ? known : begin(group);
    round.taken += large;
    const place = round.questions.push(question) - 1;
    return (await round.answers)[place];
  };
}

/** `key` must hold everything the answer depends on. `size`: of the answer in bytes, roughly. A read that fails is not kept, nor one there
 *  is no room for: that serves only those who asked while it was on its way. */
export function shared<T>(key: string, read: () => Promise<T>, size: (answer: T) => number): Promise<T> {
  const known = reads.get(key);
  if (known) return known as Promise<T>;
  if (reads.size >= MOST) return read();
  const answer = read();
  reads.set(key, answer);
  const keep = (value: T) => {
    const bytes = size(value);
    if (bytesKept + bytes > SHARED_MOST_BYTES) {
      reads.delete(key);
      return;
    }
    bytesKept += bytes;
    setTimeout(() => {
      bytesKept -= bytes;
      reads.delete(key);
    }, KEPT_MS).unref();
  };
  answer.then(keep, () => reads.delete(key));
  return answer;
}

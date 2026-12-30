/** services/separate-people.ts as it was before its work was shared (services/sign-in-reach.ts), word for word: what separate-people-reach.test.ts compares it with. Not used for anything else. */
import type { Prisma } from "@prisma/client";
import { peopleOf, storedPeople, UNKNOWN } from "../../src/services/sign-in-people.js";

type Db = Prisma.TransactionClient;
const BEFORE = "PASSWORD_BEFORE";
/** What a change was, for the sentence that says how to put it right. The worst comes first. */
const KINDS = ["MADE", "ADDRESS", "AGAIN", "PASSWORD"] as const;
export type TieKind = (typeof KINDS)[number];
const SLOTS: Readonly<Record<string, { slot: string; kind: TieKind }>> = {
  CREATED: { slot: "CREATED", kind: "MADE" },
  ROLE: { slot: "ROLE", kind: "AGAIN" },
  TYPE: { slot: "TYPE", kind: "AGAIN" },
  ACTIVE: { slot: "ACTIVE", kind: "AGAIN" },
  EMAIL: { slot: "EMAIL", kind: "ADDRESS" },
  PASSWORD: { slot: "PASSWORD", kind: "PASSWORD" },
  RESET_LINK: { slot: "PASSWORD", kind: "PASSWORD" },
  [BEFORE]: { slot: "PASSWORD", kind: "PASSWORD" }
};
const LIMITS = { rounds: 60, people: 3000, steps: 1000 };

interface Row {
  id: bigint;
  what: string;
  others: string[];
}
interface Known {
  rows: Row[];
  /** There is an account, and a row for it if it was made since the record began. */
  whole: boolean;
}
/** Everything written down about these people and whoever they lead to. */
async function load(db: Db, ids: readonly string[]): Promise<Map<string, Known>> {
  const known = new Map<string, Known>();
  const begun = (await db.signInRecord.findUnique({ where: { id: "global" }, select: { begunAt: true } }))?.begunAt;
  let next = [...new Set(ids)];
  for (let round = 0; next.length > 0 && round < LIMITS.rounds && known.size < LIMITS.people; round += 1) {
    const rows = await db.signInChange.findMany({ where: { ofId: { in: next }, what: { in: Object.keys(SLOTS) } }, orderBy: { id: "asc" }, select: { id: true, what: true, byId: true, behind: true, ofId: true } });
    const users = new Map((await db.user.findMany({ where: { id: { in: next } }, select: { id: true, createdAt: true } })).map((u) => [u.id, u.createdAt]));
    for (const id of next) {
      const mine = rows.filter((r) => r.ofId === id).map((r) => ({ id: r.id, what: r.what, others: [...new Set(peopleOf(r))].filter((other) => other !== id) }));
      const madeAt = users.get(id);
      known.set(id, { rows: mine, whole: begun !== undefined && madeAt !== undefined && (madeAt <= begun || mine.some((r) => r.what === "CREATED")) });
    }
    next = [...new Set(next.flatMap((id) => known.get(id)!.rows.flatMap((r) => r.others)))].filter((id) => id !== UNKNOWN && !known.has(id));
  }
  return known;
}

/** Of each kind the last row, now or before another row was written. */
function lastRows({ rows }: Known, before: bigint | null): Row[] {
  const last = new Map<string, Row>();
  for (const r of rows) if (before === null || r.id < before) last.set(SLOTS[r.what].slot, r);
  return [...last.values()];
}

/** Whom somebody depends on, and through which kinds of change. */
type Closure = Map<string, Set<TieKind | typeof BEFORE>>;

/** Everybody one row leads to. */
function follow(known: ReadonlyMap<string, Known>, start: string, first: Row): Set<string> {
  const reached = new Set<string>();
  const leads = new Map<string, Set<string>>([[start, new Set(first.others)]]);
  const seen = new Set<string>();
  const queue = first.others.flatMap((id) => [{ id, before: null as bigint | null }, { id, before: first.id as bigint | null }]);
  for (const { id, before } of queue) {
    reached.add(id);
    if (id === UNKNOWN) continue;
    // Back at the beginning: whoever they lead to is asked about there.
    if (id === start) continue;
    const them = known.get(id);
    if (!them?.whole || seen.size > LIMITS.steps) {
      reached.add(UNKNOWN);
      continue;
    }
    // What was before the record counts as nothing.
    const rows = lastRows(them, before).filter((r) => r.what !== BEFORE);
    const step = [id, ...rows.map((r) => r.id)].join(" ");
    if (seen.has(step)) continue;
    seen.add(step);
    const to = leads.get(id) ?? new Set();
    leads.set(id, to);
    const further = rows.flatMap((r) => r.others.map((other) => ({ other, row: r.id })));
    for (const { other } of further) to.add(other);
    // The list goes on over what is added to it meanwhile.
    queue.push(...further.flatMap(({ other, row }) => [{ id: other, before: null }, { id: other, before: row }]));
  }
  if (reached.delete(start) || hasCircle(leads)) reached.add(UNKNOWN);
  return reached;
}
/** Whoever is left when everybody who leads to nobody is taken away, again and again, is in a circle or leads to one. */
function hasCircle(leads: ReadonlyMap<string, ReadonlySet<string>>): boolean {
  const left = new Set(leads.keys());
  for (let before = -1; before !== left.size; ) {
    before = left.size;
    for (const id of left) if (![...leads.get(id)!].some((other) => left.has(other))) left.delete(id);
  }
  return left.size > 0;
}
function closureOf(known: ReadonlyMap<string, Known>, id: string): Closure {
  const all: Closure = new Map();
  const add = (other: string, kind: TieKind | typeof BEFORE) => all.set(other, (all.get(other) ?? new Set()).add(kind));
  const me = known.get(id);
  if (!me?.whole) add(UNKNOWN, "MADE");
  for (const r of me ? lastRows(me, null) : []) {
    if (r.what === BEFORE) add(UNKNOWN, BEFORE);
    else for (const other of follow(known, id, r)) add(other, SLOTS[r.what].kind);
  }
  return all;
}

/** `behind`: whom they depended on when they did their part, as it was stored then. `then`: only that counts, because what they did is done. id null: nobody knows who it was. */
export interface Part {
  id: string | null;
  behind?: string;
  then?: true;
}
export interface Choice {
  approver?: Part;
  proposer?: Part;
  confirmer?: Part;
}
export interface Together {
  /** Also whoever reads: the same person, and what is behind them now is always counted. */
  asker?: Part;
  choices: readonly Choice[];
}
/** Why they are not separate. ONESELF: this approver could have asked, or proposed themselves. OTHERS: it has nothing to do with whom the question is about (the first choice's approver, or the asker alone). */
export type Tie = TieKind | "ONESELF" | "OTHERS";
export interface People {
  /** null: all of them are separate. */
  tie: (all: Together) => Tie | null;
  /** Are there `needed` of these choices that are separate together, always with the `fixed` ones? */
  enough: (asker: Part | undefined, choices: readonly Choice[], needed: number, fixed?: readonly Choice[]) => boolean;
  /** To be stored beside what this person does now. `before`: what was stored earlier for the same thing. */
  behind: (id: string, before?: string) => string;
}

/** THE ONE FUNCTION. `ids`: everybody whose present state is asked for. */
export async function separatePeople(db: Db, ids: readonly (string | null | undefined)[]): Promise<People> {
  const asked = [...new Set(ids.flatMap((id) => id ?? []))];
  const known = await load(db, asked);
  const closures = new Map(asked.map((id) => [id, closureOf(known, id)]));
  const now = (id: string): Closure => {
    const found = closures.get(id);
    if (!found) throw new Error("separatePeople was not asked about this person");
    return found;
  };
  /** Themselves and everybody they depend on. `chooses`: whoever proposes or confirms. */
  const listOf = ({ id, behind, then }: Part, chooses = false): Set<string> => {
    const all = new Set([id ?? UNKNOWN, ...(behind === undefined ? [] : (JSON.parse(behind) as string[]))]);
    if (id !== null && !then) for (const [other, kinds] of now(id)) if (!chooses || [...kinds].some((kind) => kind !== BEFORE)) all.add(other);
    return all;
  };
  const common = (a: ReadonlySet<string>, b: ReadonlySet<string>): string[] => [...a].filter((id) => b.has(id));
  /** Through what this person depends on one of these. */
  const through = (person: Part, others: readonly string[]): Tie => {
    const kinds = person.id === null || person.then ? [] : others.flatMap((id) => [...(now(person.id!).get(id) ?? [])].map((kind) => (kind === BEFORE ? "PASSWORD" : kind)));
    return KINDS.find((kind) => kinds.includes(kind)) ?? "OTHERS";
  };
  const between = (approver: Part, other: ReadonlySet<string>): Tie | null => {
    if (approver.id !== null && other.has(approver.id)) return "ONESELF";
    if (other.has(UNKNOWN)) return "OTHERS";
    const shared = common(listOf(approver), other);
    return shared.length === 0 ? null : through(approver, shared);
  };
  const unknown = (person: Part): Tie | null => (listOf(person).has(UNKNOWN) ? through(person, [UNKNOWN]) : null);

  /** One approver, with the asker and with whoever chose them. */
  const within = ({ approver, proposer, confirmer }: Choice, askers: ReadonlySet<string> | undefined): Tie | null => {
    const proposers = proposer && listOf(proposer, true);
    const found = approver && ((askers && between(approver, askers)) ?? (proposers && between(approver, proposers)) ?? unknown(approver));
    if (found) return found;
    const confirmers = confirmer && listOf(confirmer, true);
    const known = !proposers?.has(UNKNOWN) && !confirmers?.has(UNKNOWN);
    return known && (!proposers || !confirmers || common(proposers, confirmers).length === 0) ? null : "OTHERS";
  };

  const tie = ({ asker, choices }: Together): Tie | null => {
    const askers = asker && listOf(asker);
    // First what is about the first approver.
    for (const choice of choices) {
      const found = within(choice, askers);
      if (found) return found;
    }
    const lists = choices.flatMap(({ approver }) => (approver ? [listOf(approver)] : []));
    if (lists.some((one, n) => lists.slice(n + 1).some((other) => common(one, other).length > 0))) return "OTHERS";
    return (asker && unknown(asker)) ?? null;
  };
  const enough: People["enough"] = (asker, choices, needed, fixed = []) => {
    if (tie({ asker, choices: fixed }) !== null) return false;
    return needed <= 0 || choices.some((choice, n) => enough(asker, choices.slice(n + 1), needed - 1, [...fixed, choice]));
  };
  return {
    tie,
    enough,
    behind: (id, before = "[]") => storedPeople([...(JSON.parse(before) as string[]), ...[...now(id)].flatMap(([other, kinds]) => ([...kinds].some((kind) => kind !== BEFORE) ? other : []))])
  };
}

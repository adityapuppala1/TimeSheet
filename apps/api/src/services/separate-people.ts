/**
 * ARE THESE PEOPLE SEPARATE? The only place that compares people, for everything that needs several who are not one administrator with several accounts (Buddy Chat investigations).
 * Everybody of a request is asked about together: whoever asked and reads, whoever proposed and confirmed the approvers, and each approver.
 *
 * WHOM SOMEBODY DEPENDS ON: everybody who set their present password or address, made their account, made it active again, gave them a role with power or changed its type, or could
 * have done one of these; and the same again for each of those, to the end. Of each kind the last one counts, so a later change by somebody else puts it right. Of whoever made a
 * change it counts what was so when they made it AND what is so now: a later change of theirs must not hide who was behind them.
 *
 * THE RULE. Two are separate when their lists have nobody in common, themselves included.
 *   - the asker, who is also the reader, and every approver, each from each other
 *   - of every approver: whoever proposed them from whoever confirmed them, and from the approver
 * So nobody can be behind two of the three who are needed, however many accounts lie between. NOT asked for: that whoever confirmed an approver never helped them with their
 * password. They are behind that one approver at most, and a workspace with two super admins has nobody else to help. The asker may be the one who proposed or confirmed.
 *
 * IT FAILS CLOSED. Not separate from anybody ("?"): a circle, too many steps or names in all (it must not hold up everybody else on this server), a row that names nobody (the platform, the directory), an account that isn't there, or one made since the
 * record began without a row. WHAT WAS BEFORE THE RECORD COUNTS AS NOTHING, or no workspace that is there already could ever use this. One thing from before is known: that somebody
 * else had set a password (PASSWORD_BEFORE). It counts for whoever asks or approves, and not for whoever proposes or confirms.
 */
import type { Prisma } from "@prisma/client";
import { peopleOf, storedPeople, UNKNOWN } from "./sign-in-people.js";
import { Reach, type Reached, type ReachRow } from "./sign-in-reach.js";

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
/** `names`: how many people all the rows name together. */
export const LIMITS = { rounds: 60, people: 3000, names: 250_000 };
/** What a change was, one bit for each, so that many of them take little room. */
const BIT = Object.fromEntries([...KINDS, BEFORE].map((kind, n) => [kind, 1 << n])) as Readonly<Record<TieKind | typeof BEFORE, number>>;

interface Row {
  id: bigint;
  what: string;
  /** Without the one it is about. */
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
  let names = 0;
  for (let round = 0; next.length > 0 && round < LIMITS.rounds && known.size < LIMITS.people; round += 1) {
    const rows = await db.signInChange.findMany({ where: { ofId: { in: next }, what: { in: Object.keys(SLOTS) } }, orderBy: { id: "asc" }, select: { id: true, what: true, byId: true, behind: true, ofId: true } });
    const users = new Map((await db.user.findMany({ where: { id: { in: next } }, select: { id: true, createdAt: true } })).map((u) => [u.id, u.createdAt]));
    const of = new Map<string, typeof rows>(next.map((id) => [id, []]));
    // The column ignores case, and somebody whose id is written in another way is nobody here.
    for (const r of rows) of.get(r.ofId ?? "")?.push(r);
    for (const id of next) {
      const mine = of.get(id)!.map((r) => ({ id: r.id, what: r.what, others: [...new Set(peopleOf(r))].filter((other) => other !== id) }));
      for (const r of mine) names += r.others.length;
      const madeAt = users.get(id);
      known.set(id, { rows: mine, whole: begun !== undefined && madeAt !== undefined && (madeAt <= begun || mine.some((r) => r.what === "CREATED")) });
    }
    // More than anybody has. Nobody is known then.
    if (names > LIMITS.names) return new Map();
    next = [...new Set(next.flatMap((id) => known.get(id)!.rows.flatMap((r) => r.others)))].filter((id) => id !== UNKNOWN && !known.has(id));
  }
  return known;
}

/** Whom somebody depends on, and through which kinds of change (BIT). */
type Closure = Map<string, number>;

/** Of each kind the last row. */
const lastRows = ({ rows }: Known): Row[] => [...new Map(rows.map((r) => [SLOTS[r.what].slot, r])).values()];
const reachOver = (known: ReadonlyMap<string, Known>): Reach => {
  // What was before the record counts as nothing for whoever is further away.
  const rowsFor = (rows: readonly Row[]): ReachRow[] => rows.map((r) => ({ id: r.id, others: r.others, slot: SLOTS[r.what].slot, silent: r.what === BEFORE }));
  return new Reach(new Map([...known].map(([id, { rows, whole }]) => [id, { rows: rowsFor(rows), whole }])), UNKNOWN);
};
function closureOf(known: ReadonlyMap<string, Known>, reach: Reach, id: string): Closure {
  const all: Closure = new Map();
  const add = (other: string, kind: TieKind | typeof BEFORE) => all.set(other, (all.get(other) ?? 0) | BIT[kind]);
  const me = known.get(id);
  if (!me?.whole) add(UNKNOWN, "MADE");
  for (const r of me ? lastRows(me) : []) {
    if (r.what === BEFORE) {
      add(UNKNOWN, BEFORE);
      continue;
    }
    const { kind } = SLOTS[r.what];
    const { people, unknown }: Reached = reach.follow(id, r);
    for (const other of people) add(other, kind);
    if (unknown) add(UNKNOWN, kind);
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

/** Are there `needed` of these that are all apart from each other? */
function someApart<T>(from: readonly T[], needed: number, apart: (one: T, other: T) => boolean): boolean {
  if (needed <= 0) return true;
  return from.length >= needed && from.some((one, n) => someApart(from.slice(n + 1).filter((other) => apart(one, other)), needed - 1, apart));
}

/** THE ONE FUNCTION. `ids`: everybody whose present state is asked for. */
export async function separatePeople(db: Db, ids: readonly (string | null | undefined)[]): Promise<People> {
  const asked = [...new Set(ids.flatMap((id) => id ?? []))];
  const known = await load(db, asked);
  const reach = reachOver(known);
  const closures = new Map(asked.map((id) => [id, closureOf(known, reach, id)]));
  const now = (id: string): Closure => {
    const found = closures.get(id);
    if (!found) throw new Error("separatePeople was not asked about this person");
    return found;
  };
  /** Themselves and everybody they depend on. `chooses`: whoever proposes or confirms. The same list again for the same question. */
  const lists = new Map<string, ReadonlySet<string>>();
  const listOf = (part: Part, chooses = false): ReadonlySet<string> => {
    const { id, behind, then } = part;
    const key = JSON.stringify([id, behind ?? null, then === true, chooses]);
    const found = lists.get(key);
    if (found) return found;
    const all = new Set([id ?? UNKNOWN, ...(behind === undefined ? [] : (JSON.parse(behind) as string[]))]);
    if (id !== null && !then) for (const [other, kinds] of now(id)) if (!chooses || kinds !== BIT[BEFORE]) all.add(other);
    lists.set(key, all);
    return all;
  };
  const common = (a: ReadonlySet<string>, b: ReadonlySet<string>): string[] => [...a].filter((id) => b.has(id));
  const apart = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => {
    const [few, many] = a.size < b.size ? [a, b] : [b, a];
    for (const id of few) if (many.has(id)) return false;
    return true;
  };
  /** Through what this person depends on one of these. */
  const through = (person: Part, others: readonly string[]): Tie => {
    const kinds = person.id === null || person.then ? 0 : others.reduce((all, id) => all | (now(person.id!).get(id) ?? 0), 0);
    return KINDS.find((kind) => kinds & (kind === "PASSWORD" ? BIT.PASSWORD | BIT[BEFORE] : BIT[kind])) ?? "OTHERS";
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
    return known && (!proposers || !confirmers || apart(proposers, confirmers)) ? null : "OTHERS";
  };

  const apartFrom = (one: Choice, other: Choice): boolean => !one.approver || !other.approver || apart(listOf(one.approver), listOf(other.approver));
  const tie = ({ asker, choices }: Together): Tie | null => {
    const askers = asker && listOf(asker);
    // First what is about the first approver.
    for (const choice of choices) {
      const found = within(choice, askers);
      if (found) return found;
    }
    if (choices.some((choice, n) => choices.slice(n + 1).some((other) => !apartFrom(choice, other)))) return "OTHERS";
    return (asker && unknown(asker)) ?? null;
  };
  const enough: People["enough"] = (asker, choices, needed, fixed = []) => {
    if (tie({ asker, choices: fixed }) !== null) return false;
    // Whoever is tied to the asker or to a fixed one is out for good. Of the others, some that are apart from each other.
    const able = choices.filter((choice) => tie({ asker, choices: [choice] }) === null && fixed.every((one) => apartFrom(one, choice)));
    return someApart(able, needed, apartFrom);
  };
  return {
    tie,
    enough,
    behind: (id, before = "[]") => storedPeople([...(JSON.parse(before) as string[]), ...[...now(id)].flatMap(([other, kinds]) => (kinds !== BIT[BEFORE] ? other : []))])
  };
}

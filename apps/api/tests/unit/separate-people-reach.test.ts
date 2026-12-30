/**
 * The work behind separatePeople is shared (services/sign-in-reach.ts). Nothing else about it may change: on made-up histories it says the same as the function it replaced, which
 * tests/helpers/separate-people-before.ts keeps. And it is quick, or stops: it runs on the one thread that serves everybody.
 */
import type { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { LIMITS, separatePeople, type Choice, type Part, type People } from "../../src/services/separate-people.js";
import { separatePeople as before } from "../helpers/separate-people-before.js";

interface Row {
  id: bigint;
  what: string;
  byId: string | null;
  behind: string;
  ofId: string;
}
interface World {
  rows: Row[];
  young?: ReadonlySet<string>;
  gone?: ReadonlySet<string>;
  begunAt?: Date | null;
}
const BEGUN = new Date("2027-01-01T00:00:00Z");
function database({ rows, young = new Set(), gone = new Set(), begunAt = BEGUN }: World) {
  const of = new Map<string, Row[]>();
  for (const r of rows) of.set(r.ofId, [...(of.get(r.ofId) ?? []), r]);
  return {
    signInRecord: { findUnique: async () => begunAt && { begunAt } },
    signInChange: { findMany: async ({ where }: { where: { ofId: { in: string[] } } }) => where.ofId.in.flatMap((id) => of.get(id) ?? []).sort((a, b) => Number(a.id - b.id)) },
    user: { findMany: async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.filter((id) => !gone.has(id)).map((id) => ({ id, createdAt: young.has(id) ? new Date("2027-02-01T00:00:00Z") : new Date(0) })) }
  } as unknown as Prisma.TransactionClient;
}
/** The same numbers every time (mulberry32). */
function dice(seed: number) {
  let s = seed;
  const next = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const below = (n: number) => Math.floor(next() * n);
  return { chance: (p: number) => next() < p, below, pick: <T>(list: readonly T[]): T => list[below(list.length)] };
}
const WHAT = ["PASSWORD", "RESET_LINK", "EMAIL", "ROLE", "TYPE", "ACTIVE", "CREATED", "PASSWORD_BEFORE"];

function history(seed: number) {
  const d = dice(seed);
  const people = Array.from({ length: 2 + d.below(d.chance(0.2) ? 25 : 9) }, (_, n) => `p${n}`);
  // Some records have an order among people, so few circles. In the others anybody changes anybody.
  const orderly = d.chance(0.6);
  const unknown = d.chance(0.3) ? 0.06 : 0;
  const rows = Array.from({ length: d.below(people.length * 5) }, (_, n): Row => {
    const of = d.below(people.length);
    const others = orderly && of > 0 ? people.slice(0, of) : people;
    const behind = Array.from({ length: d.chance(0.4) ? 1 + d.below(3) : 0 }, () => (d.chance(unknown) ? "?" : d.pick(others)));
    const what = d.chance(0.9) ? d.pick(WHAT.slice(0, 7)) : "PASSWORD_BEFORE";
    return { id: BigInt(n + 1), what, byId: what === "PASSWORD_BEFORE" || d.chance(unknown) ? null : orderly && of === 0 ? people[0] : d.pick(others), behind: JSON.stringify(behind), ofId: people[of] };
  });
  const some = (p: number) => new Set(people.filter(() => d.chance(p)));
  const world: World = { rows, young: some(d.chance(0.3) ? 0.2 : 0), gone: some(d.chance(0.2) ? 0.1 : 0), begunAt: d.chance(0.02) ? null : BEGUN };
  const part = (): Part => ({ id: d.chance(0.03) ? null : d.pick(people), ...(d.chance(0.3) ? { behind: JSON.stringify([d.pick(people)]) } : {}), ...(d.chance(0.2) ? { then: true as const } : {}) });
  const choice = (): Choice => ({ ...(d.chance(0.9) ? { approver: part() } : {}), ...(d.chance(0.6) ? { proposer: part(), confirmer: part() } : {}) });
  const choices = (most: number) => Array.from({ length: d.below(most + 1) }, choice);
  const questions = Array.from({ length: 12 }, () => ({ asker: d.chance(0.8) ? part() : undefined, choices: choices(3), many: choices(6), fixed: choices(1), needed: d.below(4) }));
  const answers = (given: People) => ({
    pairs: people.map((a) => people.map((b) => given.tie({ asker: { id: a }, choices: [{ approver: { id: b } }] }))),
    choosers: people.map((a) => people.map((b) => given.tie({ choices: [{ proposer: { id: a }, confirmer: { id: b } }] }))),
    ties: questions.map(({ asker, choices: list }) => given.tie({ asker, choices: list })),
    enough: questions.map(({ asker, many, fixed, needed }) => given.enough(asker, many, needed, fixed)),
    behind: people.map((id) => (JSON.parse(given.behind(id, '["x"]')) as string[]).sort())
  });
  return { world, people, answers };
}

describe("the same answers as before", () => {
  const SEEDS = Number(process.env.REACH_SEEDS ?? 1500);
  it(`${SEEDS} made-up histories`, async () => {
    const seen = new Map<string, number>();
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const { world, people, answers } = history(seed);
      const [now, then] = [answers(await separatePeople(database(world), people)), answers(await before(database(world), people))];
      expect(now, `seed ${seed}`).toEqual(then);
      for (const answer of [...now.pairs.flat(), ...now.ties, ...now.enough]) seen.set(String(answer), (seen.get(String(answer)) ?? 0) + 1);
    }
    // Every answer there is came up, so the comparison says something about each.
    expect([...seen.keys()].sort()).toEqual(["ADDRESS", "AGAIN", "MADE", "ONESELF", "OTHERS", "PASSWORD", "false", "null", "true"]);
  }, 120_000);
});

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** Each one sets the password of the next, signed in with what the one before set. */
const chain = (length: number): Row[] => Array.from({ length }, (_, i) => ({ id: BigInt(i + 1), what: "PASSWORD", byId: uuid(i), behind: JSON.stringify(Array.from({ length: i }, (_x, k) => uuid(k))), ofId: uuid(i + 1) }));
/** Admins who have changed each other's accounts many times. */
const among = (admins: number, each: number): Row[] =>
  Array.from({ length: admins * each * 6 }, (_, i) => ({ id: BigInt(i + 1), what: ["PASSWORD", "EMAIL", "ROLE", "ACTIVE", "TYPE", "CREATED"][i % 6], byId: uuid((i * 7 + 3) % admins), behind: "[]", ofId: uuid((i * 5 + Math.floor(i / 6)) % admins) }));
/** The same without circles: only those before them change anybody. */
const downwards = (admins: number, each: number): Row[] =>
  Array.from({ length: admins * each * 6 }, (_, i) => {
    const of = 1 + (i % (admins - 1));
    return { id: BigInt(i + 1), what: WHAT[(i * 5) % 7], byId: uuid((i * 7) % of), behind: "[]", ofId: uuid(of) };
  });

describe("how long it takes", () => {
  // The aim is 200 ms on a machine that does nothing else. Three times that, because the whole suite runs beside it.
  const MOST = 600;
  const everybody = (count: number) => Array.from({ length: count }, (_, n) => uuid(n));
  it.each<[string, Row[], number]>([
    ["a chain of 100", chain(100), 100],
    ["a chain of 200", chain(200), 200],
    ["a chain of 400", chain(400), 400],
    ["20 admins, 2,400 rows", among(20, 20), 20],
    ["40 admins, 4,800 rows", among(40, 20), 40],
    ["100 admins, 12,000 rows", among(100, 20), 100],
    ["40 admins without circles, 4,800 rows", downwards(40, 20), 40],
    ["200 admins without circles, 12,000 rows", downwards(200, 10), 200]
  ])("%s", async (what, rows, count) => {
    const db = database({ rows });
    const ids = everybody(count);
    let best = Infinity;
    for (let n = 0; n < 3; n += 1) {
      const from = performance.now();
      const people = await separatePeople(db, ids);
      people.enough({ id: ids[0] }, ids.slice(0, 100).map((id) => ({ approver: { id } })), 2);
      best = Math.min(best, performance.now() - from);
    }
    if (process.env.REACH_TIMES) process.stderr.write(`${what}: ${best.toFixed(0)} ms\n`);
    expect(best).toBeLessThan(MOST);
  });
  it("more than it will do: separate from nobody, and not a wrong answer", async () => {
    const people = await separatePeople(database({ rows: chain(800) }), everybody(800));
    expect(people.tie({ asker: { id: uuid(800 - 1) }, choices: [] })).not.toBeNull();
    expect(Math.max(...Object.values(LIMITS))).toBeLessThanOrEqual(250_000);
  });
});

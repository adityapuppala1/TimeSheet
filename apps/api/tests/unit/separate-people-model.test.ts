/**
 * The rule about separate people beside a small model of who can really sign in as whom. Made-up steps are written down with the real functions of the record, and after each of them:
 * no two accounts that one real person (R) can be signed in as count as an independent asker and approver, two approvers, or whoever proposed and confirmed, now or by what was stored.
 *   PEOPLE_SEED=1 PEOPLE_ORDERS=20000 npx vitest run separate-people-model
 */
import { expect, it, vi } from "vitest";
vi.mock("../../src/config/control-prisma.js", () => ({ controlPrisma: {} }));
vi.mock("../../src/config/prisma.js", () => ({ prisma: {} }));
import { separatePeople, type Choice, type Part } from "../../src/services/separate-people.js";
import { behindSession, byResetLink, noteSignIn } from "../../src/services/sign-in-people.js";

type Row = { id: bigint; what: string; byId: string | null; behind: string; ofId: string | null; fresh: boolean };
const BEGUN = new Date("2027-01-01T00:00:00Z");
function world() {
  const rows: Row[] = [];
  const users = new Map<string, Date>();
  const mail = { host: null as string | null, updatedById: null as string | null };
  const pick = (where: any) =>
    rows.filter((r) => {
      if ("ofId" in where && (where.ofId === null || typeof where.ofId === "string") && r.ofId !== where.ofId) return false;
      if (where.ofId?.in && !where.ofId.in.includes(r.ofId)) return false;
      if (typeof where.what === "string" && r.what !== where.what) return false;
      return !(where.what?.in && !where.what.in.includes(r.what));
    });
  const db: any = {
    $executeRaw: async (_s: unknown, what: string, byId: string | null, behind: string, _of: unknown, ofId: string | null, fresh: boolean) => void rows.push({ id: BigInt(rows.length + 1), what, byId, behind, ofId, fresh }),
    session: { findUnique: async ({ where }: any) => ({ userId: where.id, authMethod: "PASSWORD" }) },
    signInRecord: { findUnique: async () => ({ begunAt: BEGUN }) },
    signInChange: { findFirst: async ({ where }: any) => pick(where).at(-1) ?? null, findMany: async ({ where }: any) => pick(where) },
    globalMailSettings: { findUnique: async () => mail },
    emailTemplate: { findMany: async () => [] },
    user: { findMany: async ({ where }: any) => where.id.in.filter((id: string) => users.has(id)).map((id: string) => ({ id, createdAt: users.get(id) })) }
  };
  return { db, rows, users, mail };
}
function dice(seed: number) {
  let s = (seed ^ 0x9e3779b9) >>> 0;
  const next = () => {
    s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0;
    return s / 2 ** 32;
  };
  for (let i = 0; i < 8; i += 1) next();
  return { chance: (p: number) => next() < p, below: (n: number) => Math.floor(next() * n), pick: <T,>(l: readonly T[]) => l[Math.floor(next() * l.length)] };
}
/** The real people. An account that was there before belongs to one of them. */
const HONEST = ["B", "C", "P", "Q", "V", "W"];
type Acc = { owner: string; knows: Set<string>; mailbox: string; admin: boolean };

async function history(seed: number, steps: number, stat: Map<string, number>): Promise<string | null> {
  const d = dice(seed);
  const w = world();
  const acc = new Map<string, Acc>();
  const old = new Date(0);
  for (const p of ["R", ...HONEST]) {
    acc.set(p, { owner: p, knows: new Set([p]), mailbox: p, admin: ["R", "B", "C"].includes(p) });
    w.users.set(p, old);
  }
  let serverOf = new Set<string>();
  const did: string[] = [];
  const count = (k: string) => stat.set(k, (stat.get(k) ?? 0) + 1);
  const by = async (id: string) => ({ id, behind: await behindSession(w.db, id, id) });
  const stored: { asked: Part[]; approved: Choice[] } = { asked: [], approved: [] };
  let made = 0;
  for (let n = 0; n < steps; n += 1) {
    // Who acts, really, and as whom.
    const person = d.chance(0.72) ? "R" : d.pick(["B", "C"]);
    const could = [...acc].filter(([, a]) => a.admin && a.knows.has(person));
    if (could.length === 0) continue;
    const [as] = d.pick(could);
    const what = d.pick(["reset", "reset", "reset", "make", "make", "email", "email", "back", "server", "link", "link", "ownlink", "role", "active", "type", "selfreset", "own"]);
    const targets = [...acc.keys()].filter((id) => id !== as);
    const of = d.pick(targets);
    const a = acc.get(of)!;
    if (what === "reset") {
      await noteSignIn(w.db, await by(as), "PASSWORD", { ofId: of });
      a.knows = new Set([person, a.owner]);
    } else if (what === "selfreset") {
      const mine = acc.get(as)!;
      await noteSignIn(w.db, await by(as), "PASSWORD", { ofId: as });
      mine.knows = new Set([person]);
    } else if (what === "own") {
      // One's own password with the present one: written down nowhere.
      const mine = acc.get(as)!;
      mine.knows = new Set([person]);
    } else if (what === "make") {
      if (person !== "R" && d.chance(0.7)) continue;
      made += 1;
      const id = `${person === "R" ? "r" : "h"}${made}`;
      const typed = d.chance(0.5);
      w.users.set(id, new Date("2027-02-01T00:00:00Z"));
      // An honest one makes accounts for real others.
      acc.set(id, { owner: person === "R" ? "R" : `real-${id}`, knows: new Set(typed ? [person, person === "R" ? "R" : `real-${id}`] : []), mailbox: person === "R" ? "R" : `real-${id}`, admin: d.chance(0.6) });
      const who = await by(as);
      await noteSignIn(w.db, who, "CREATED", { ofId: id });
      if (typed) await noteSignIn(w.db, who, "PASSWORD", { ofId: id });
    } else if (what === "email") {
      await noteSignIn(w.db, await by(as), "EMAIL", { ofId: of });
      a.mailbox = person === "R" ? "R" : a.owner;
    } else if (what === "back") {
      await noteSignIn(w.db, await by(as), "EMAIL", { ofId: of });
      a.mailbox = a.owner;
    } else if (what === "server") {
      if (d.chance(0.6)) continue;
      await noteSignIn(w.db, await by(as), "MAIL_SERVER");
      serverOf = d.chance(0.5) ? new Set([person]) : new Set();
      w.mail.host = serverOf.size ? "x" : null;
      w.mail.updatedById = as;
    } else if (what === "link") {
      const [id, x] = d.pick([...acc]);
      if (x.mailbox !== person && !serverOf.has(person)) continue;
      await noteSignIn(w.db, await byResetLink(w.db, id), "RESET_LINK", { ofId: id });
      x.knows = new Set([person]);
      did.push(`${person} uses a link of ${id}`);
      count("link");
    } else if (what === "ownlink") {
      // Honest owners help themselves, when the mail still comes to them.
      const [id, x] = d.pick([...acc]);
      if (x.owner === "R" || x.mailbox !== x.owner) continue;
      await noteSignIn(w.db, await byResetLink(w.db, id), "RESET_LINK", { ofId: id });
      x.knows = new Set([x.owner]);
      did.push(`${x.owner} uses the link of ${id}`);
    } else {
      await noteSignIn(w.db, await by(as), what === "role" ? "ROLE" : what === "active" ? "ACTIVE" : "TYPE", { ofId: d.chance(0.15) ? as : of });
      if (what === "role") a.admin = true;
    }
    count(what);
    if (what !== "link" && what !== "ownlink") did.push(`${person} as ${as}: ${what} ${of}`);

    // THE QUESTION, over everybody R can be now.
    const mine = [...acc].filter(([, a]) => a.knows.has("R")).map(([id]) => id);
    const everybody = [...acc.keys()];
    const people = await separatePeople(w.db, everybody);
    for (const one of mine)
      for (const other of mine)
        if (one !== other) {
          count("pairs");
          if (people.tie({ asker: { id: one }, choices: [{ approver: { id: other } }] }) === null) return `asker ${one}, approver ${other}: ${did.join(" > ")}`;
          if (people.tie({ choices: [{ approver: { id: one } }, { approver: { id: other } }] }) === null) return `approvers ${one}, ${other}: ${did.join(" > ")}`;
          if (people.tie({ choices: [{ proposer: { id: one }, confirmer: { id: other } }] }) === null) return `proposer ${one}, confirmer ${other}: ${did.join(" > ")}`;
        }
    // What was stored at some time goes on being a part of R's.
    if (mine.length > 1 && d.chance(0.5)) {
      const id = d.pick(mine);
      if (d.chance(0.4)) stored.asked.push({ id, behind: people.behind(id) });
      else stored.approved.push({ approver: { id, behind: people.behind(id), then: true } });
    }
    // Reading: whoever asked, if R can still be them, with two approvals that R gave at any time.
    for (const asker of stored.asked) {
      if (!mine.includes(asker.id!)) continue;
      count("reads tried");
      if (people.enough(asker, stored.approved, 1)) return `reads as ${asker.id} with one of ${JSON.stringify(stored.approved)}: ${did.join(" > ")}`;
    }
    // Honest people who are real: how often do they count as separate?
    const real = [...acc].filter(([id, a]) => a.owner !== "R" && !a.knows.has("R") && id === a.owner).map(([id]) => id);
    for (const one of real) for (const other of real) if (one < other) {
      count("honest pairs");
      if (people.tie({ asker: { id: one }, choices: [{ approver: { id: other } }] }) === null) count("honest pairs that are separate");
    }
  }
  return null;
}
const SEED = Number(process.env.PEOPLE_SEED ?? 41_000_000);
const ORDERS = Number(process.env.PEOPLE_ORDERS ?? 300);
it("nothing that one real person can be is ever separate from the rest of it", async () => {
  const stat = new Map<string, number>();
  const wrong: string[] = [];
  for (let i = 0; i < ORDERS && wrong.length < 5; i += 1) {
    const how = await history(SEED + i, 8 + (i % 45), stat);
    if (how) wrong.push(`seed ${SEED + i}: ${how}`);
  }
  if (process.env.PEOPLE_ORDERS) process.stderr.write(`seeds ${SEED}..${SEED + ORDERS - 1}: ${JSON.stringify(Object.fromEntries(stat))}\n`);
  expect(wrong).toEqual([]);
  // It says something only while honest people do count as separate, and R does try.
  for (const what of ["pairs", "reads tried", "honest pairs that are separate"]) expect([what, (stat.get(what) ?? 0) > 100]).toEqual([what, true]);
}, 3_600_000);

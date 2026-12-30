/** The run beside the provider's file, person by person. The file is read in the browser; its rows are compared here and not stored. */
import { HR_SALARY_NOT_IN_FILE_NOTE, hrSalaryCompareFields, hrSalaryCompareSchema, type HrSalaryCompareField, type HrSalaryComparison } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { openHrText } from "../hr-support/seal.js";
import { rupees, type MonthResult, type Paise } from "../salary-tax/engine/index.js";
import { requireReader } from "./access.js";
import { openSalt } from "./calculate.js";
import { amountText, salaryAudit, salaryNotFound, salaryState, type SalaryActor } from "./core.js";
import { eachResult } from "./gather.js";
import { approvedRunsOf } from "./outputs.js";
import { openStored } from "./result.js";
import { comparedMark } from "./runs.js";

const taken = (r: MonthResult, code: string): Paise => r.deductions.filter((d) => d.code === code || d.code.startsWith(`${code}_2`)).reduce((t, d) => t + d.amount, 0n);
const here = (r: MonthResult, field: HrSalaryCompareField): Paise => {
  if (field === "GROSS") return r.gross;
  return field === "NET_PAY" ? r.netPay : taken(r, field);
};
const keyOf = (text: string) => text.trim().toLowerCase();
type Person = { id: string; name: string; email: string; employeeCode: string | null };
const loadPeople = (ids: string[]): Promise<Person[]> => prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true, employeeCode: true } });
const byFileKey = (users: readonly Person[]) => new Map(users.flatMap((u) => [...(u.employeeCode ? [[keyOf(u.employeeCode), u] as const] : []), [keyOf(u.email), u] as const]));
/** Whom an approved final settlement of the month pays. */
async function settledIn(month: string): Promise<Map<string, Person>> {
  const calcs = (await approvedRunsOf(prisma, [month])).filter((r) => r.kind === "SETTLEMENT").flatMap((r) => r.calcId ?? []);
  return byFileKey(await loadPeople((await prisma.hrSalaryResult.findMany({ where: { calcId: { in: calcs } }, select: { userId: true } })).map((r) => r.userId)));
}

export async function compareSalaryRun(actor: SalaryActor, id: string, body: unknown): Promise<HrSalaryComparison> {
  await requireReader(actor);
  const { rows } = hrSalaryCompareSchema.parse(body);
  const run = await prisma.hrSalaryRun.findUnique({ where: { id }, omit: { saltEnc: false } });
  if (run?.id !== id || run.kind !== "MONTH") throw salaryNotFound();
  if (run.calcId === null) throw salaryState("Work the run out first.");
  const ids = (await prisma.hrSalaryResult.findMany({ where: { calcId: run.calcId, state: "OK", erasedAt: null }, select: { userId: true, mac: true } }));
  const macs = new Map(ids.map((r) => [r.userId, r.mac]));
  const users = await loadPeople([...macs.keys()]);
  const [byKey, leavers, salt] = [byFileKey(users), await settledIn(run.month), openSalt(run)];
  const notes = new Map((await prisma.hrSalaryNote.findMany({ where: { runId: id, code: { startsWith: "COMPARE_" } }, omit: { noteEnc: false } })).map((n) => [`${n.userId}|${n.code}`, { mac: n.mac, text: openHrText("HrSalaryNote", n.id, "note", n.noteEnc) }]));

  const wanted = new Map<string, (typeof rows)[number]["values"]>();
  const unknownRows: number[] = [];
  const settled: HrSalaryComparison["settled"] = [];
  let ownRow: number | null = null;
  rows.forEach((row, i) => {
    const user = byKey.get(keyOf(row.person));
    const leaver = user ? undefined : leavers.get(keyOf(row.person));
    const person = user ?? leaver;
    // Their own line stays closed here too.
    if (person && ownRow === null && sameUserId(person.id, actor.id)) ownRow = i + 1;
    else if (leaver) settled.push({ row: i + 1, name: leaver.name });
    else if (!user || wanted.has(user.id) || sameUserId(user.id, actor.id) || Object.keys(row.values).length === 0) unknownRows.push(i + 1);
    else wanted.set(user.id, row.values);
  });
  const nameOf = new Map(users.map((u) => [u.id, u.name]));
  const differences: HrSalaryComparison["differences"] = [];
  let same = 0;
  await eachResult(prisma, run.calcId, { inputEnc: false, resultEnc: false }, (results) => {
    for (const row of results) {
      const values = wanted.get(row.userId);
      if (!values) continue;
      const stored = openStored(row);
      if (!stored) throw salaryState("A result of this run can't be opened, so nothing is compared. Tell whoever looks after the server.");
      const found = hrSalaryCompareFields.flatMap((field) => {
        const provider = values[field];
        const mine = here(stored.result, field);
        if (provider === undefined || rupees(provider) === mine) return [];
        const note = notes.get(`${row.userId}|COMPARE_${field}`);
        return [{ userId: row.userId, name: nameOf.get(row.userId) ?? "Former user", field, here: amountText(mine), provider: amountText(rupees(provider)), note: note?.text ?? null, explained: note?.mac === comparedMark(salt, row.mac, provider) }];
      });
      if (found.length === 0) same += 1;
      differences.push(...found);
    }
  }, 100);
  const missing = users
    .filter((u) => !wanted.has(u.id) && !sameUserId(u.id, actor.id))
    .map((u) => {
      const note = notes.get(`${u.id}|${HR_SALARY_NOT_IN_FILE_NOTE}`);
      return { userId: u.id, name: u.name, note: note?.mac === macs.get(u.id) ? (note?.text ?? null) : null };
    });
  const explained = differences.filter((d) => d.explained).length + missing.filter((m) => m.note !== null).length;
  const counts = { explained, unexplained: differences.length + missing.length - explained, notCompared: unknownRows.length + settled.length + (ownRow === null ? 0 : 1) };
  await salaryAudit(prisma, actor, "compared", "HrSalaryRun", id, { month: run.month, people: wanted.size, differences: differences.length, missing: missing.length, unexplained: counts.unexplained });
  return { people: wanted.size, same, differences, unknownRows, missing, settled, ownRow, counts };
}

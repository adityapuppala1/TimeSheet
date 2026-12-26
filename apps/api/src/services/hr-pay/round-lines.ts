/** The lines of a pay review (programme phase 8 D20): HR writes every line but their own, a manager those of their team until the last day. */
import { hrPayBulkSchema, hrPayProposalSchema, hrPayRoundSeenSchema, hrPaySchema, hrRaisePay, type HrPay, type HrPayBulkInput, type HrPayBulkSaved, type HrPayLineSaved, type HrPayProposalInput } from "@timesheet/shared";
import type { Prisma } from "@prisma/client";
import { forEachInOrder } from "../../utils/in-order.js";
import { auditTx } from "../audit.service.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { hrPersonRecordErased } from "../hr-erased.js";
import { ipOf } from "../hr-organisation/org-shared.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import type { HrPayActor } from "./access.js";
import { payChanged, payInvalid, payNotFound, paySelf, payState } from "./errors.js";
import { dayKey, sealNote, sealPay } from "./records.js";
import { asManager, mayWriteLines, readable, readableLines, type PayRoundSight } from "./round-access.js";
import { loadPayLines, type PayLine, type PayRound } from "./round-data.js";
import { savedLine, savedLines } from "./round-view.js";
import { raiseVersion, writePayRound } from "./round-write.js";

type Tx = Prisma.TransactionClient;

interface Seen {
  lineId: string;
  seen: number;
}
function assertMayWrite(sight: PayRoundSight): void {
  if (!mayWriteLines(sight)) throw payState("The last day for proposals has passed.");
}
/** Under the review's lock: this reader's lines, as they saw them, in the order asked for. */
async function writableLines(tx: Tx, actor: HrPayActor, sight: PayRoundSight, wanted: readonly Seen[]): Promise<PayLine[]> {
  const found = new Map((await loadPayLines(tx, sight.round, { id: { in: wanted.map((w) => w.lineId) } })).map((l) => [l.id, l]));
  const lines = wanted.map(({ lineId, seen }) => {
    const line = found.get(lineId);
    if (!line) throw payNotFound();
    if (sameUserId(line.userId, actor.id)) throw sight.staff ? paySelf() : payNotFound();
    if (!readable(sight, actor, line)) throw payNotFound();
    return { line, seen };
  });
  assertMayWrite(sight);
  if (lines.some(({ line, seen }) => line.version !== seen)) throw payChanged();
  const today = dayKey(hrToday());
  if (!sight.staff && lines.some(({ line }) => asManager(line, sight.round, today).hidden)) throw payState("HR decides this line.");
  if ((await tx.hrRetentionCase.count({ where: { subjectUserId: { in: lines.map(({ line }) => line.userId) }, lastErasedAt: { not: null } } })) > 0) throw hrPersonRecordErased();
  return lines.map(({ line }) => line);
}
/** Everybody who ever wrote it, the last one last. */
const writers = (line: PayLine, actor: HrPayActor) => [...line.writerIds.filter((id) => !sameUserId(id, actor.id)), actor.id];

async function assertFit(tx: Tx, round: PayRound, inputs: readonly HrPayProposalInput[]): Promise<void> {
  if (inputs.some((i) => i.pay !== null && i.pay.currency !== round.currency)) throw payInvalid("Enter the new pay in the currency of this pay review.");
  if (round.kind === "LOAD" && inputs.some((i) => i.decision === "PROMOTION")) throw payInvalid("Loading today's pay cannot promote anybody.");
  const designations = [...new Set(inputs.flatMap((i) => i.designationId ?? []))];
  if (designations.length > 0 && (await tx.hrDesignation.count({ where: { id: { in: designations }, archivedAt: null } })) !== designations.length) throw payInvalid("Choose a designation that is in use.");
}

async function writeProposal(tx: Tx, actor: HrPayActor, line: PayLine, { decision, designationId, pay, note }: Omit<HrPayProposalInput, "seen">): Promise<void> {
  const data = { decision, designationId, payEnc: pay === null ? null : sealPay("HrPayRoundLine", line.id, pay), noteEnc: sealNote("HrPayRoundLine", line.id, note), writerIds: writers(line, actor), version: { increment: 1 } };
  await tx.hrPayRoundLine.update({ where: { id: line.id }, data, select: { id: true } });
}

/** Ids and the kind of decision only: never the pay or the note. */
const auditLine = (tx: Tx, actor: HrPayActor, action: string, roundId: string, line: PayLine, extra: object = {}) =>
  auditTx(tx, actor.id, action, "HrPayRound", roundId, { lineId: line.id, subjectUserId: line.userId, ...extra }, ipOf(actor));

export async function savePayLine(actor: HrPayActor, roundId: string, lineId: string, body: unknown): Promise<HrPayLineSaved> {
  await assertHrmsModuleEnabled("pay");
  const input = hrPayProposalSchema.parse(body);
  await writePayRound(actor, roundId, null, async (tx, sight) => {
    const [line] = await writableLines(tx, actor, sight, [{ lineId, seen: input.seen }]);
    await assertFit(tx, sight.round, [input]);
    await writeProposal(tx, actor, line, input);
    await raiseVersion(tx, roundId);
    await auditLine(tx, actor, "hr.pay_line_saved", roundId, line, { decision: input.decision });
  });
  return savedLine(actor, roundId, lineId);
}

/* ---------- Many lines in one transaction ---------- */

type Proposal = Omit<HrPayProposalInput, "seen">;
interface Planned {
  writes: Array<{ line: PayLine; proposal: Proposal }>;
  skipped: number;
}

function raised(line: PayLine, hundredths: number): HrPay | null {
  if (line.problem !== null || line.current === null) return null;
  const parsed = hrPaySchema.safeParse(hrRaisePay(line.current.pay, hundredths));
  return parsed.success ? parsed.data : null;
}
/** A line with a problem stays undecided, and is counted. The reader's own is not even counted. */
async function raiseOpen(tx: Tx, actor: HrPayActor, sight: PayRoundSight, hundredths: number): Promise<Planned> {
  assertMayWrite(sight);
  if (sight.round.kind === "LOAD") throw payState("Loading today's pay has no raises.");
  const open = await readableLines(actor, sight, tx, { decision: "OPEN" });
  const writes = open.flatMap((line) => {
    const pay = raised(line, hundredths);
    return pay === null ? [] : [{ line, proposal: { decision: "RAISE" as const, designationId: null, pay, note: line.note } }];
  });
  return { writes, skipped: open.length - writes.length };
}
async function planLines(tx: Tx, actor: HrPayActor, sight: PayRoundSight, wanted: Extract<HrPayBulkInput, { kind: "LINES" }>["lines"]): Promise<Planned> {
  const lines = await writableLines(tx, actor, sight, wanted.map(({ lineId, proposal }) => ({ lineId, seen: proposal.seen })));
  await assertFit(tx, sight.round, wanted.map((w) => w.proposal));
  return { writes: lines.map((line, i) => ({ line, proposal: wanted[i].proposal })), skipped: 0 };
}

/** A review holds up to a thousand lines, each its own UPDATE. */
const BULK_MS = 60_000;

/** The review's version goes up once, and one audit row names the lines. */
async function writePlanned(tx: Tx, actor: HrPayActor, roundId: string, kind: string, writes: Planned["writes"]): Promise<void> {
  await forEachInOrder(writes, ({ line, proposal }) => writeProposal(tx, actor, line, proposal));
  await raiseVersion(tx, roundId);
  await auditTx(tx, actor.id, "hr.pay_lines_saved", "HrPayRound", roundId, { kind, lines: writes.length, lineIds: writes.map((w) => w.line.id) }, ipOf(actor));
}

export async function savePayLines(actor: HrPayActor, roundId: string, body: unknown): Promise<HrPayBulkSaved> {
  await assertHrmsModuleEnabled("pay");
  const input = hrPayBulkSchema.parse(body);
  const { writes, skipped } = await writePayRound(actor, roundId, null, async (tx, sight) => {
    const planned = input.kind === "RAISE_OPEN" ? await raiseOpen(tx, actor, sight, input.hundredths) : await planLines(tx, actor, sight, input.lines);
    if (planned.writes.length > 0) await writePlanned(tx, actor, roundId, input.kind, planned.writes);
    return planned;
  }, BULK_MS);
  return { saved: writes.length, skipped, round: await savedLines(actor, roundId) };
}

/** Compares the line with the pay in force now. The proposal stays, for whoever refreshed it to look at again. */
export async function refreshPayLine(actor: HrPayActor, roundId: string, lineId: string, body: unknown): Promise<HrPayLineSaved> {
  await assertHrmsModuleEnabled("pay");
  const { seen } = hrPayRoundSeenSchema.parse(body);
  await writePayRound(actor, roundId, null, async (tx, sight) => {
    const [line] = await writableLines(tx, actor, sight, [{ lineId, seen }]);
    if (sight.round.kind === "LOAD") throw payState("This person has a pay record already. Set the line to no change.");
    await tx.hrPayRoundLine.update({ where: { id: line.id }, data: { baseRecordId: line.current?.id ?? null, writerIds: writers(line, actor), version: { increment: 1 } }, select: { id: true } });
    await raiseVersion(tx, roundId);
    await auditLine(tx, actor, "hr.pay_line_refreshed", roundId, line);
  });
  return savedLine(actor, roundId, lineId);
}

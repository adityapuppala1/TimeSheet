/** How a tax year reads on the screens of the person and of whoever checks proofs. Opens sealed text; decides nothing. */
import { HR_SALARY_TAX_LEAVING, type HrSalaryClaimView, type HrSalaryPreviousLeaving, type HrSalaryPreviousView, type HrSalaryProofView, type HrSalaryTaxRegime } from "@timesheet/shared";
import { rupees } from "../salary-tax/engine/index.js";
import { amountText, dayHere, type Tx } from "./core.js";
import { claimLabel, isConfirmedOnly, lastChangeDay, openProofName, provenFromMonth, replacementOf, waitingWhy, type EmployerLine, type TaxDays, type TaxLine, type TaxRecord, type TaxRules } from "./tax-record.js";

const PROOF = { id: true, itemId: true, nameEnc: true, mime: true, sizeBytes: true, createdAt: true } as const;
export async function proofsOf(db: Tx, declarationId: string): Promise<Map<string, HrSalaryProofView[]>> {
  const rows = await db.hrSalaryProof.findMany({ where: { declarationId, shreddedAt: null }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: PROOF });
  const out = new Map<string, HrSalaryProofView[]>();
  for (const r of rows) out.set(r.itemId, [...(out.get(r.itemId) ?? []), { id: r.id, name: openProofName(r), mime: r.mime, sizeBytes: r.sizeBytes, addedAt: r.createdAt.toISOString() }]);
  return out;
}

const lineOf = (line: TaxLine<unknown>, proofs: ReadonlyMap<string, HrSalaryProofView[]>, waits: ReadonlyMap<string, string>) => ({ id: line.id, state: line.state, reason: line.decision?.reason ?? "", confirmedBy: line.decision?.confirmedBy ?? null, decidedAt: line.decidedAt?.toISOString() ?? null, waits: waits.get(line.id) ?? null, proofs: proofs.get(line.id) ?? [] });

export interface YearParts {
  year: string;
  seen: number;
  lastDay: string | null;
  provenFrom: string | null;
  regime: HrSalaryTaxRegime;
  chosenOn: string | null;
  claims: HrSalaryClaimView[];
  previous: HrSalaryPreviousView[];
  previousLeaving: HrSalaryPreviousLeaving[];
}
export async function yearParts(db: Tx, year: string, record: TaxRecord | null, days: TaxDays | null, rules: TaxRules): Promise<YearParts> {
  const proofs = record === null ? new Map<string, HrSalaryProofView[]>() : await proofsOf(db, record.id);
  const waits = record === null ? new Map<string, string>() : waitingWhy(record, rules);
  const jobOf = (p: EmployerLine): HrSalaryPreviousView => ({ ...lineOf(p, proofs, waits), ...p.details, changeRefused: p.changeRefused });
  return {
    year,
    seen: record?.version ?? 0,
    lastDay: days && lastChangeDay(year, days),
    provenFrom: days && provenFromMonth(year, days),
    regime: record?.regime ?? "NEW",
    chosenOn: record?.chosenAt ? dayHere(record.chosenAt) : null,
    claims: (record?.claims ?? []).map((c) => ({
      ...lineOf(c, proofs, waits),
      code: c.details.code,
      label: claimLabel(rules, c.details.code),
      declared: c.details.declared,
      accepted: c.details.accepted,
      note: c.details.note,
      landlord: c.details.landlord,
      confirmedOnly: isConfirmedOnly(rules, c.details.code)
    })),
    previous: (record?.previous ?? []).map(jobOf),
    previousLeaving: (record?.leaving ?? []).map((p) => ({ ...jobOf(p), waits: HR_SALARY_TAX_LEAVING, replacedBy: replacementOf(record!, p)?.id ?? null }))
  };
}
/** "1500" and "1500.0" are the same amount. */
export const plainAmount = (text: string): string => amountText(rupees(text));

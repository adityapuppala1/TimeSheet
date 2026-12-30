/** The reader's own final settlement: the two amounts with their days, as the server sends them. Why anything was held back is sealed and never shown. */
import { HR_SALARY_SETTLEMENT_PART_LABELS, type HrSalaryOwnSettlement, type HrSalaryResultView } from "@timesheet/shared";
import { dayName, inr } from "../../../lib/hr-salary";
import { NoteBox } from "../../exit-work/exit-ui";
import { ownPaymentStatus } from "./words";

export function OwnPayments({ settlement, of }: Readonly<{ settlement: HrSalaryOwnSettlement; of: string }>) {
  return (
    <ul aria-label={`Payments of ${of}`} className="mt-1 grid min-w-0 gap-1">
      {settlement.payments.map((p) => (
        <li key={p.part} className="break-words">
          <span className="font-medium">{`${HR_SALARY_SETTLEMENT_PART_LABELS[p.part]}: ${inr(p.amount)}.`}</span> {ownPaymentStatus(p)}
        </li>
      ))}
    </ul>
  );
}

export function OwnSettlementNote({ result }: Readonly<{ result: HrSalaryResultView }>) {
  const settlement = result.settlement;
  if (!settlement) return null;
  return (
    <NoteBox>
      <p>
        <span className="font-semibold">This is your final settlement.</span> {`Your last working day was ${dayName(settlement.lastDay)}.`}
      </p>
      <OwnPayments settlement={settlement} of="your final settlement" />
    </NoteBox>
  );
}

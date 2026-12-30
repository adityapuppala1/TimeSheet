/** Of a bank list: who is to be paid and has no bank account on record. The list can't pay them, so it is said before one is made. */
import type { HrSalaryFileOffer } from "@timesheet/shared";
import { inr, people } from "../../../lib/hr-salary";
import { NoteBox } from "../../exit-work/exit-ui";
import { FoldList } from "../salary-ui";

export function NoAccount({ missing }: Readonly<{ missing: NonNullable<HrSalaryFileOffer["noAccount"]> }>) {
  return (
    <div className="grid min-w-0 gap-1">
      <NoteBox tone="warn"><span className="font-semibold">{`${people(missing.people.length)} without a bank account, ${inr(missing.total)} in all.`}</span> The list for checking marks them. An approved layout refuses them. Enter the account, or pay them another way.</NoteBox>
      <FoldList label="People without a bank account" className="list-disc pl-5 text-sm" rows={missing.people.map((p) => <li key={p.userId} className="break-words">{p.name}</li>)} />
    </div>
  );
}

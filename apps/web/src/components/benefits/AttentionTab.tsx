/** People whose cover HR has to look at: a closed account without a last day, a late leaving date, new family details. */
import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useState } from "react";
import { HR_BENEFIT_ATTENTION_LABELS, type HrBenefitAttention, type HrBenefitAttentionRow } from "@timesheet/shared";
import { choiceTitle } from "../../lib/hr-benefits";
import { longDay } from "../../lib/hr-requisitions";
import { runInBackground } from "../../lib/run-in-background";
import { HR_BENEFITS_KEY, hrBenefitsApi } from "../../services/hr-benefits-api";
import { useAuthStore } from "../../store/auth";
import { HrProblem } from "../hiring/HrConflict";
import { Load } from "../joining/joining-ui";
import { useHrWrite } from "../joining/use-hr-write";
import { HrConfirmDialog, HR_CARD_CLASS, HrReadOnlyNote } from "../people/hr-org-ui";
import { HrEmptyState } from "../people/ui";
import { Button } from "../ui/button";
import { toast } from "../ui/toaster";
import { ChoiceSheet } from "./ChoiceSheet";
import { OPEN_NOTE } from "./ChoicesTab";

export function AttentionTab({ q }: Readonly<{ q: UseQueryResult<HrBenefitAttention> }>) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="grid min-w-0 gap-4">
      <HrReadOnlyNote><span id="benefit-attention-note">{OPEN_NOTE}</span></HrReadOnlyNote>
      <Load q={q} fallback="The list could not be loaded.">
        {(data) => (
          <>
            {data.total === 0 && <HrEmptyState title="Nobody needs attention" description="Leavers without a last day, late leaving dates and new family details show here." />}
            {data.total > data.rows.length && <p className="text-sm text-muted-foreground">{`Showing the first ${data.rows.length} of ${data.total}.`}</p>}
            <ul className="grid min-w-0 grid-cols-1 items-start gap-3 lg:grid-cols-2">
              {data.rows.map((row) => <li key={`${row.person.id}:${row.reason}`} className="min-w-0"><Person row={row} onOpen={setOpen} /></li>)}
            </ul>
          </>
        )}
      </Load>
      {open !== null && <ChoiceSheet key={open} id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function Person({ row, onOpen }: Readonly<{ row: HrBenefitAttentionRow; onOpen: (id: string) => void }>) {
  const qc = useQueryClient();
  const own = useAuthStore((s) => s.user?.id) === row.person.id;
  const write = useHrWrite<HrBenefitAttention>();
  const [asked, setAsked] = useState(false);
  const day = row.lastWorkingDay;
  const reload = () => {
    write.clear();
    runInBackground(qc.invalidateQueries({ queryKey: [...HR_BENEFITS_KEY, "attention"] }));
  };
  const confirm = () => {
    setAsked(false);
    if (!day) return;
    write.run(() => hrBenefitsApi.confirmLeaver(row.person.id, day), (next) => {
      qc.setQueryData([...HR_BENEFITS_KEY, "attention"], next);
      runInBackground(qc.invalidateQueries({ queryKey: [...HR_BENEFITS_KEY, "choices"] }));
      toast.success("Cover ended.");
    });
  };
  return (
    <article aria-label={row.person.name} className={`${HR_CARD_CLASS} content-start`}>
      <h2 className="break-words text-base font-semibold">{row.person.name}</h2>
      <p className="text-sm">{HR_BENEFIT_ATTENTION_LABELS[row.reason]}</p>
      {day && <p className="text-sm text-muted-foreground">{`Last working day: ${longDay(day)}`}</p>}
      <ul className="grid min-w-0 divide-y divide-border">
        {row.covers.map((c) => (
          <li key={c.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-1.5">
            <span className="min-w-0 break-words text-sm">{`${choiceTitle(c)}, from ${longDay(c.startsOn)}${c.status === "SUBMITTED" ? ", waiting for a decision" : ""}`}</span>
            <Button variant="outline" className="min-h-[44px]" aria-describedby="benefit-attention-note" aria-label={`Open the choice of ${row.person.name}: ${choiceTitle(c)}`} onClick={() => onOpen(c.id)}>Open</Button>
          </li>
        ))}
      </ul>
      <HrProblem text={write.problem} onReload={write.conflict ? reload : undefined} />
      {row.reason === "LEFT_EARLIER" && day && !own && <Button className="min-h-[44px] justify-self-start" disabled={write.pending} onClick={() => setAsked(true)}>Confirm end of cover</Button>}
      {own && <p className="text-sm text-muted-foreground">This is your own cover. Somebody else has to handle it.</p>}
      {asked && day && <HrConfirmDialog open title={`End the cover of ${row.person.name}?`} body={`Cover ends on ${longDay(day)}, their last working day. Locked payroll months are not corrected.`} action="End cover" onConfirm={confirm} onClose={() => setAsked(false)} />}
    </article>
  );
}

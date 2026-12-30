/** An approved month is never edited. It is worked out again, and the difference is proposed; accepted, it goes into the next run. */
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { History } from "lucide-react";
import { useState } from "react";
import { HR_SALARY_PAGE, type HrSalaryCorrectionCheck, type HrSalaryCorrectionState, type HrSalaryCorrectionView, type HrSalaryLine } from "@timesheet/shared";
import { dayName, inr, monthName, people } from "../../lib/hr-salary";
import { Pager } from "../../pages/ExitWork";
import { HR_SALARY_KEY, SALARY_QUERY, hrSalaryApi } from "../../services/hr-salary-api";
import { Tag } from "../exit-work/exit-ui";
import { useHrWrite } from "../joining/use-hr-write";
import { HrLoadError, HR_CARD_CLASS } from "../people/hr-org-ui";
import { HrEmptyState } from "../people/ui";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Skeleton } from "../ui/skeleton";
import { ReturnedSheet } from "./ReturnedSheet";
import { Facts, Problem, ReasonSheet } from "./salary-ui";

const STATE: Record<HrSalaryCorrectionState, { label: string; tone: "warning" | "info" | "muted" | "success" }> = {
  PROPOSED: { label: "Proposed", tone: "warning" },
  ACCEPTED: { label: "Goes into the next run", tone: "info" },
  REJECTED: { label: "Rejected", tone: "muted" },
  PAID: { label: "In an approved run", tone: "success" }
};

function Lines({ title, help, lines }: Readonly<{ title: string; help: string; lines: HrSalaryLine[] }>) {
  if (lines.length === 0) return null;
  return (
    <div className="grid min-w-0 gap-1">
      <p className="text-sm font-medium">{title}</p>
      <p className="text-xs text-muted-foreground">{help}</p>
      <Facts label={title} rows={lines.map((l) => ({ name: l.label, value: inr(l.amount) }))} />
    </div>
  );
}

const OWN_SHARE = "Only the person's own share is paid to them, once, in the next approved run. The employer's share stays with the company.";

export function SalaryCorrections({ mayPrepare }: Readonly<{ mayPrepare: boolean }>) {
  const qc = useQueryClient();
  const key = [...HR_SALARY_KEY, "corrections"];
  const [page, setPage] = useState(1);
  const list = useQuery({ queryKey: [...key, page], queryFn: () => hrSalaryApi.corrections(page), placeholderData: keepPreviousData, ...SALARY_QUERY });
  const [month, setMonth] = useState("");
  const [checked, setChecked] = useState<HrSalaryCorrectionCheck | null>(null);
  const [returning, setReturning] = useState<HrSalaryCorrectionView | null>(null);
  const [deciding, setDeciding] = useState<null | { row: HrSalaryCorrectionView; decision: "ACCEPT" | "REJECT" }>(null);
  const check = useHrWrite<HrSalaryCorrectionCheck>("The month could not be worked out again.");
  const decide = useHrWrite<HrSalaryCorrectionView>("The decision could not be saved.");
  const again = () => {
    qc.invalidateQueries({ queryKey: key }).catch(() => undefined);
  };
  const run = (of: string) => check.run(() => hrSalaryApi.checkMonth(of), (answer) => { setChecked(answer); again(); });
  // With the first page only.
  const toCheck = list.data?.toCheck ?? [];
  if (list.isLoading) return <Skeleton className="h-40 w-full" aria-busy="true" aria-label="Loading corrections" />;
  if (!list.data) return <HrLoadError error={list.error} fallback="The corrections could not be loaded." onRetry={() => list.refetch()} />;
  const open = (row: HrSalaryCorrectionView, decision: "ACCEPT" | "REJECT") => {
    decide.clear();
    setDeciding({ row, decision });
  };
  return (
    <section aria-label="Corrections" className="grid min-w-0 gap-3">
      {mayPrepare && (
        <div className={HR_CARD_CLASS}>
          <h2 className="text-base font-semibold">Work an approved month out again</h2>
          {toCheck.length > 0 && (
            <>
              <p className="text-sm text-muted-foreground">Records of these months changed after they were approved.</p>
              <div className="flex flex-wrap gap-2">
                {toCheck.map((m) => <Button key={m} variant="outline" className="min-h-[44px]" disabled={check.pending} onClick={() => run(m)}>{`Work out ${monthName(m)} again`}</Button>)}
              </div>
            </>
          )}
          <div className="flex min-w-0 flex-wrap items-end gap-2">
            <div className="grid min-w-0 gap-1">
              <label htmlFor="salary-check" className="text-sm font-medium">Another approved month</label>
              <Input id="salary-check" type="month" className="min-h-[44px]" value={month} onChange={(e) => setMonth(e.target.value)} />
            </div>
            <Button className="min-h-[44px]" disabled={!month || check.pending} onClick={() => run(month)}>{check.pending ? "Working…" : "Work out again"}</Button>
          </div>
          <Problem text={check.problem} />
          {checked && (
            <div role="status" className="grid gap-1 text-sm">
              <p>{`${monthName(checked.month)}: ${people(checked.checked)} checked, ${checked.proposed} ${checked.proposed === 1 ? "difference" : "differences"} proposed.`}</p>
              {checked.refused.map((r) => <p key={r.userId} className="break-words text-muted-foreground">{`${r.name}: ${r.reason}`}</p>)}
            </div>
          )}
        </div>
      )}
      {!deciding && !returning && <Problem text={decide.problem} />}
      {list.data.total === 0 && <HrEmptyState icon={History} title="No corrections" description="A difference found later shows here. Your own never do." />}
      <ul className="grid min-w-0 gap-3" aria-label="Proposed and decided corrections">
        {list.data.items.map((c) => (
          <li key={c.id} className={HR_CARD_CLASS}>
            <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
              <p className="min-w-0 break-words font-medium">{`${c.person?.name ?? "Former user"}, ${monthName(c.forMonth)}`}</p>
              <Tag tone={STATE[c.state].tone}>{STATE[c.state].label}</Tag>
            </div>
            <Facts label="Difference" rows={[{ name: "Difference in pay", value: inr(c.earnings) }, { name: "For the person, after missed contributions", value: inr(c.net), strong: true }]} />
            <Lines title="Contributions that were missing" help="Made with the next run. The own share comes out of the pay; the company pays the employer's share on top." lines={c.lines} />
            <Lines title="Contributions that were too high" help="To put right with the authority. Nothing is paid to the person until the authority has returned it, and then only their own share." lines={c.tooHigh} />
            <Lines title="Contributed before, and too high until now" help="Right again with this correction. Nothing is taken or paid for them a second time." lines={c.usedUp} />
            <Lines title="Still too high with the authority" help="What lies too high for this month today." lines={c.stillTooHigh} />
            {c.returned.map((r) => (
              <Lines key={r.at} title={`Given back, recorded by ${r.by} on ${dayName(r.at)}`} help={r.note} lines={r.lines} />
            ))}
            {c.returned.length > 0 && <p className="text-xs text-muted-foreground">{OWN_SHARE}</p>}
            {c.net.startsWith("-") && <p className="text-xs text-muted-foreground">Paid too much. It is taken back within the limit for deductions.</p>}
            {c.note && <p className="break-words text-sm text-muted-foreground">{`${c.decidedBy?.name ?? "Decided"}: ${c.note}`}</p>}
            {c.paidIn && <p className="text-xs text-muted-foreground">{`In the run of ${monthName(c.paidIn)}.`}</p>}
            {mayPrepare && c.canRecordReturn && (
              <Button variant="outline" className="min-h-[44px] justify-self-start" disabled={decide.pending} aria-label={`Record what was given back for ${c.person?.name}, ${monthName(c.forMonth)}`} onClick={() => { decide.clear(); setReturning(c); }}>Record what was given back</Button>
            )}
            {mayPrepare && c.canReopen && (
              <Button variant="outline" className="min-h-[44px] justify-self-start" disabled={decide.pending} aria-label={`Open again: the correction for ${c.person?.name}, ${monthName(c.forMonth)}`} onClick={() => decide.run(() => hrSalaryApi.reopenCorrection(c.id, c.version), again)}>Open again</Button>
            )}
            {mayPrepare && (c.state === "PROPOSED" || c.state === "ACCEPTED") && (
              <div className="flex flex-wrap gap-2">
                {c.state === "PROPOSED" && <Button className="min-h-[44px]" aria-label={`Accept the correction for ${c.person?.name}, ${monthName(c.forMonth)}`} onClick={() => open(c, "ACCEPT")}>Accept</Button>}
                <Button variant="outline" className="min-h-[44px]" aria-label={`Reject the correction for ${c.person?.name}, ${monthName(c.forMonth)}`} onClick={() => open(c, "REJECT")}>Reject</Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {(list.data.total > HR_SALARY_PAGE || page > 1) && <Pager page={page} total={list.data.total} size={HR_SALARY_PAGE} onPage={setPage} />}
      {returning && (
        <ReturnedSheet row={returning} saving={decide.pending} problem={decide.problem} onClose={() => setReturning(null)} onSubmit={(body) => decide.run(() => hrSalaryApi.recordReturned(returning.id, body), () => { setReturning(null); again(); })} />
      )}
      {deciding && (
        <ReasonSheet
          title={deciding.decision === "ACCEPT" ? "Accept this correction?" : "Reject this correction?"}
          description={deciding.decision === "ACCEPT" ? "It goes into the next run, which somebody else approves." : "Nothing of it is paid or taken back."}
          label="Reason"
          action={deciding.decision === "ACCEPT" ? "Accept" : "Reject"}
          saving={decide.pending}
          problem={decide.problem}
          onClose={() => setDeciding(null)}
          onSubmit={(note) => decide.run(() => hrSalaryApi.decideCorrection(deciding.row.id, deciding.row.version, deciding.decision, note), () => { setDeciding(null); again(); })}
        />
      )}
    </section>
  );
}

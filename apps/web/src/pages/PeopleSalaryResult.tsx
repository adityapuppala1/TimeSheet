/** /app/people/salary/runs/:id/people/:userId: one person's result, with how each amount came about. Opening it is recorded. */
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ChevronRight, ReceiptText } from "lucide-react";
import { Link, useParams } from "react-router";
import type { HrSalaryLine, HrSalaryResultView } from "@timesheet/shared";
import { NoteBox, WorkCard } from "../components/exit-work/exit-ui";
import { errorStatus } from "../components/joining/use-hr-write";
import { PayNotFound, Restricted } from "../components/pay/pay-ui";
import { HrLoadError } from "../components/people/hr-org-ui";
import { HrPageHeader } from "../components/people/ui";
import { PayslipDownload } from "../components/salary/files/PayslipDownload";
import { OwnSettlementNote } from "../components/salary/leaving/OwnSettlement";
import { SalaryGate } from "../components/salary/SalaryGate";
import { ApprovalEnded, Facts, TrialNote } from "../components/salary/salary-ui";
import { Button } from "../components/ui/button";
import { Skeleton } from "../components/ui/skeleton";
import { hasAmount, inr, monthName, WAGE_CLASS_LABELS } from "../lib/hr-salary";
import { usePhoneFrame } from "../lib/phone-look";
import "../components/phone/money/money.css";
import { HR_SALARY_KEY, SALARY_QUERY, hrSalaryApi } from "../services/hr-salary-api";

export const PeopleSalaryResultPage = () => <SalaryGate><PeopleSalaryResultContent /></SalaryGate>;
function PeopleSalaryResultContent() {
  const phone = usePhoneFrame();
  const { id = "", userId = "" } = useParams();
  // Asked once per visit: every answer is recorded as an opening.
  const q = useQuery({ queryKey: [...HR_SALARY_KEY, "result", id, userId], queryFn: () => hrSalaryApi.result(id, userId), ...SALARY_QUERY, staleTime: Infinity, refetchOnReconnect: false });
  if (errorStatus(q.error) === 404 || errorStatus(q.error) === 403) return <PayNotFound />;
  if (q.isLoading) return <Skeleton className="h-64 w-full" aria-busy="true" aria-label="Loading the result" />;
  if (!q.data) return <HrLoadError error={q.error} fallback="The result could not be loaded." onRetry={() => q.refetch()} />;
  return (
    <div className={phone ? "pm-result grid min-w-0 gap-4" : "grid min-w-0 gap-4"}>
      <Button asChild variant="ghost" className="min-h-[44px] justify-self-start px-2">
        <Link to={`/app/people/salary/runs/${encodeURIComponent(id)}`}><ArrowLeft className="h-4 w-4" aria-hidden="true" />Back to the run</Link>
      </Button>
      <ResultView result={q.data} />
      <PayslipDownload runId={id} userId={userId} result={q.data} />
    </div>
  );
}

const linesOf = (lines: readonly HrSalaryLine[]) => lines.map((l) => ({ name: l.label, note: l.wageClass && `Class: ${WAGE_CLASS_LABELS[l.wageClass]}`, value: inr(l.amount) }));

/** What differs when somebody reads their own result (My salary). */
const WORDS = {
  other: { owed: "Owed by the person", employer: "Not taken from the person.", tooHigh: "Only the person's own share is paid back to them, once it is recorded that the authority returned it. The employer's share stays with the company." },
  own: { owed: "You owe", employer: "Not taken from you.", tooHigh: "Only your own share is paid back to you, once it is recorded that the authority returned it. The employer's share stays with the company." }
} as const;

/** `own`: the reader's own result. The figures are the same; only the heading and a few words change. */
export function ResultView({ result, own = false }: Readonly<{ result: HrSalaryResultView; own?: boolean }>) {
  const f = result.figures;
  const words = own ? WORDS.own : WORDS.other;
  const rules = new Map(result.rules.map((r) => [r.id, r]));
  return (
    <div className="grid min-w-0 gap-4">
      {own ? (
        <HrPageHeader title={`My salary, ${monthName(result.month)}`} icon={ReceiptText} description="Your approved result. This is not a payslip. Opening it is recorded." />
      ) : (
        <HrPageHeader title={result.person?.name ?? "Former user"} icon={ReceiptText} description={`Salary result for ${monthName(result.month)}. Opening it is recorded.`} actions={<Restricted />} />
      )}
      <TrialNote text={result.notChecked} />
      <ApprovalEnded text={result.approvalEnded} />
      {own && <OwnSettlementNote result={result} />}
      {result.refusal && <NoteBox tone="warn" role="status"><span className="font-semibold">Could not be worked out.</span> {result.refusal.reason}</NoteBox>}
      {result.state === "LEFT_OUT" && <NoteBox>Left out of this run.</NoteBox>}
      {f && (
        <>
          <WorkCard title={result.trial ? "Net pay in this trial" : "Net pay"}>
            <p className="text-3xl font-bold tabular-nums">{inr(f.netPay)}</p>
            {hasAmount(f.owed) && <NoteBox tone="warn"><span className="font-semibold">{`${words.owed}: ${inr(f.owed)}.`}</span> {f.owedReason}</NoteBox>}
            {hasAmount(f.taxNotTaken) && <NoteBox tone="warn"><span className="font-semibold">{`Income tax not taken this month: ${inr(f.taxNotTaken)}.`}</span> It did not fit in the pay. Later months of the tax year catch up.</NoteBox>}
          </WorkCard>
          {f.earnings.length === 0 && f.expenses.length === 0 && <NoteBox role="status">No pay was earned in this month. This result holds only what is left from earlier months.</NoteBox>}
          <div className="grid min-w-0 items-start gap-4 md:grid-cols-2">
            <WorkCard title="Pay" order={1}>
              <Facts label="Pay" rows={[...linesOf(f.earnings), { name: "Gross pay", value: inr(f.gross), strong: true }]} />
              {f.expenses.length > 0 && <Facts label="Repaid expenses" rows={[...linesOf(f.expenses), { name: "Repaid expenses in all", value: inr(f.expensesTotal), strong: true }]} />}
              {f.returned.length > 0 && <Facts label="Contributions given back" rows={[...linesOf(f.returned), { name: "Given back in all, not pay and not taxed", value: inr(f.returnedTotal), strong: true }]} />}
            </WorkCard>
            <WorkCard title="Deductions" order={2}>
              <Facts label="Deductions" rows={[...linesOf(f.deductions), { name: "Deductions in all", value: inr(f.deductionsTotal), strong: true }, { name: "Rounding", value: inr(f.rounding) }]} />
              <p className="text-xs text-muted-foreground">{f.taxBasis}</p>
            </WorkCard>
            <WorkCard title="Employer's contributions" order={3}>
              <p className="text-xs text-muted-foreground">{`Paid by the company on top of the pay. ${words.employer}`}</p>
              <Facts label="Employer's contributions" rows={[...linesOf(f.employerCosts), { name: "In all", value: inr(f.employerCostsTotal), strong: true }]} />
            </WorkCard>
            {f.tooHigh.length > 0 && (
              <WorkCard title="Contributions that were too high" order={4}>
                <p className="text-xs text-muted-foreground">{`To put right with the authority. ${words.tooHigh}`}</p>
                <Facts label="Contributions that were too high" rows={linesOf(f.tooHigh)} />
              </WorkCard>
            )}
            {f.remarks.length > 0 && (
              <WorkCard title="Remarks" order={4}>
                <ul className="list-disc pl-5 text-sm">{f.remarks.map((r) => <li key={r} className="break-words">{r}</li>)}</ul>
              </WorkCard>
            )}
          </div>
          <WorkCard title="How was this worked out?">
            <ul className="grid min-w-0 divide-y divide-border">
              {f.explanation.map((e, i) => (
                <li key={`${e.code}-${i}`} className="min-w-0">
                  <details className="group">
                    <summary className="focus-ring flex min-h-[44px] cursor-pointer list-none items-center justify-between gap-3 rounded py-2 text-sm">
                      <span className="flex min-w-0 items-center gap-2"><ChevronRight className="h-4 w-4 shrink-0 motion-safe:transition-transform group-open:rotate-90" aria-hidden="true" /><span className="min-w-0 break-words">{e.label}</span></span>
                      <span className="shrink-0 font-medium tabular-nums">{inr(e.amount)}</span>
                    </summary>
                    <div className="grid min-w-0 gap-1 pb-3 pl-6 text-sm">
                      <p className="break-words">{e.how}</p>
                      {e.ruleIds.map((ruleId) => {
                        const rule = rules.get(ruleId);
                        if (!rule) return null;
                        return (
                          <p key={ruleId} className="break-words text-xs text-muted-foreground">
                            {`Rule: ${rule.title}, ${rule.reference}. `}
                            {rule.address.startsWith("https://") && <a className="focus-ring inline-flex min-h-[44px] items-center underline sm:min-h-0" href={rule.address} target="_blank" rel="noreferrer noopener">Read the source</a>}
                          </p>
                        );
                      })}
                    </div>
                  </details>
                </li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground">{`Calculation version ${result.engineVersion}.`}</p>
          </WorkCard>
        </>
      )}
    </div>
  );
}

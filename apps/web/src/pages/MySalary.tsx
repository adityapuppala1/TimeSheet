/**
 * /app/my-salary and /app/my-salary/:month: the reader's own approved results, read only. The server decides whether the workspace shows
 * them and whose they are; nothing here names a person. It is a calculation to read, not a payslip.
 */
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Lock, ReceiptText } from "lucide-react";
import type { ReactNode } from "react";
import { Link, useParams } from "react-router";
import { WorkCard } from "../components/exit-work/exit-ui";
import { errorStatus } from "../components/joining/use-hr-write";
import { HrLoadError } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader } from "../components/people/ui";
import { PayslipList } from "../components/salary/files/PayslipList";
import { OwnPayments } from "../components/salary/leaving/OwnSettlement";
import { SalaryGate } from "../components/salary/SalaryGate";
import { ApprovalEnded, TrialNote } from "../components/salary/salary-ui";
import { Button } from "../components/ui/button";
import { Skeleton } from "../components/ui/skeleton";
import { dayName, inr, monthName } from "../lib/hr-salary";
import { usePhoneFrame } from "../lib/phone-look";
import { PhoneSalary } from "../components/phone/me/PhonePay";
import { HR_SALARY_KEY, SALARY_QUERY, hrSalaryApi } from "../services/hr-salary-api";
import { ResultView } from "./PeopleSalaryResult";

/** Switched off, not an employee, or no such month: they look the same to the reader. */
const isClosed = (error: unknown) => [403, 404, 409].includes(errorStatus(error) ?? 0);

function Page({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <div className="grid min-w-0 gap-4">
      <HrPageHeader title="My salary" icon={ReceiptText} description="Your approved results, month by month, with how each amount was worked out. This page is not a payslip; your payslips are listed here too." />
      {children}
    </div>
  );
}

export const MySalaryPage = () => <SalaryGate><MySalaryContent /></SalaryGate>;
function MySalaryContent() {
  const phone = usePhoneFrame();
  // Asked once per visit: every answer is recorded as an opening.
  const q = useQuery({ queryKey: [...HR_SALARY_KEY, "mine"], queryFn: hrSalaryApi.mine, ...SALARY_QUERY, staleTime: Infinity, refetchOnReconnect: false });
  if (q.isLoading) return <Page><Skeleton className="h-48 w-full" aria-busy="true" aria-label="Loading your salary" /></Page>;
  if (isClosed(q.error)) {
    return (
      <Page>
        <HrEmptyState icon={Lock} title="Salary results are not shown here" description="They show only for employees, and only when the company has opened them to people. Ask HR if you need your figures." action={<Button asChild variant="outline" className="min-h-[44px]"><Link to="/app/hr-help">Ask HR</Link></Button>} />
      </Page>
    );
  }
  if (!q.data) return <Page><HrLoadError error={q.error} fallback="Your salary could not be loaded." onRetry={() => q.refetch()} /></Page>;
  if (phone) return <PhoneSalary data={q.data} />;
  return (
    <Page>
      <TrialNote text={q.data.notChecked} />
      <ApprovalEnded text={q.data.approvalEnded} />
      {q.data.months.length === 0 ? (
        <HrEmptyState icon={ReceiptText} title="No approved month yet" description="A month shows here once its salary run is approved. A trial never does." />
      ) : (
        <WorkCard title="Months">
          <ul aria-label="Your approved months" className="grid min-w-0 divide-y divide-border">
            {q.data.months.map((m) => (
              <li key={m.month} className="flex min-w-0 flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <h2 className="break-words text-sm font-semibold">{monthName(m.month)}</h2>
                  <p className="text-sm tabular-nums">{`Net pay ${inr(m.netPay)}`}</p>
                  {m.settlement ? (
                    <div className="grid min-w-0 gap-1 text-xs text-muted-foreground">
                      <p>{`Final settlement. Last working day ${dayName(m.settlement.lastDay)}.`}</p>
                      <OwnPayments settlement={m.settlement} of={`your final settlement of ${monthName(m.month)}`} />
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">{m.paidOn ? `Paid on ${dayName(m.paidOn)}` : "Approved, payment not recorded yet"}</p>
                  )}
                </div>
                <Button asChild variant="outline" className="min-h-[44px]">
                  <Link to={`/app/my-salary/${encodeURIComponent(m.month)}`} aria-label={`Open your salary for ${monthName(m.month)}`}>Open</Link>
                </Button>
              </li>
            ))}
          </ul>
        </WorkCard>
      )}
      <PayslipList />
    </Page>
  );
}

export const MySalaryMonthPage = () => <SalaryGate><MySalaryMonthContent /></SalaryGate>;
function MySalaryMonthContent() {
  const { month = "" } = useParams();
  const phone = usePhoneFrame();
  const q = useQuery({ queryKey: [...HR_SALARY_KEY, "mine", month], queryFn: () => hrSalaryApi.myMonth(month), ...SALARY_QUERY, staleTime: Infinity, refetchOnReconnect: false });
  const back = (
    <Button asChild variant="ghost" className="min-h-[44px] justify-self-start px-2">
      <Link to="/app/my-salary"><ArrowLeft className="h-4 w-4" aria-hidden="true" />My salary</Link>
    </Button>
  );
  if (q.isLoading) return <Skeleton className="h-64 w-full" aria-busy="true" aria-label="Loading your salary" />;
  return (
    <div className={phone ? "pm-page pm-result" : "grid min-w-0 gap-4"}>
      {!phone && back}
      {q.data && <ResultView result={q.data} own />}
      {!q.data && isClosed(q.error) && <HrEmptyState icon={Lock} title="There is no result to show" description="The month has no approved result of yours, or your company does not show them." />}
      {!q.data && !isClosed(q.error) && <HrLoadError error={q.error} fallback="Your salary could not be loaded." onRetry={() => q.refetch()} />}
    </div>
  );
}

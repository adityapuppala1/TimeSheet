/** /app/my-pay: the reader's own records that have started. No notes, no names, nothing to come. */
import { useQuery } from "@tanstack/react-query";
import { Clock, IndianRupee, Lock } from "lucide-react";
import { Link } from "react-router";
import { NoteBox, WorkCard } from "../components/exit-work/exit-ui";
import { PayParts } from "../components/pay/pay-ui";
import { errorStatus } from "../components/joining/use-hr-write";
import { HrLoadError } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader } from "../components/people/ui";
import { Button } from "../components/ui/button";
import { Skeleton } from "../components/ui/skeleton";
import { HR_PAY_NOTE, HR_PAY_NOTE_WITH_SALARY, HR_PAY_REASON_LABELS } from "@timesheet/shared";
import { monthDay } from "../lib/hr-exit-work";
import { money } from "../lib/hr-pay";
import { HR_PAY_KEY, PAY_QUERY, hrPayApi } from "../services/hr-pay-api";
import { useSalaryModule } from "../lib/use-hr-salary";
import { usePhoneFrame } from "../lib/phone-look";
import { PhonePay } from "../components/phone/me/PhonePay";

const since = (day: string) => `${monthDay(day)} ${day.slice(0, 4)}`;

export function MyPayPage() {
  const salary = useSalaryModule();
  const phone = usePhoneFrame();
  const q = useQuery({ queryKey: [...HR_PAY_KEY, "mine"], queryFn: hrPayApi.mine, ...PAY_QUERY });
  const header = <HrPageHeader title="My pay" icon={IndianRupee} description="Your yearly pay, from the first day it applies." />;
  if (q.isLoading) return <div className="grid gap-4">{header}<Skeleton className="h-48 w-full" aria-busy="true" aria-label="Loading your pay" /></div>;
  const closed = errorStatus(q.error) === 404 || errorStatus(q.error) === 403 || q.data?.shown === false;
  if (closed) {
    return (
      <div className="grid min-w-0 gap-4">
        {header}
        <HrEmptyState icon={Lock} title="Pay records are not shown here" description="Your company has not opened pay records to employees, or there is none yet. Ask HR if you need your figures." action={<Button asChild variant="outline" className="min-h-[44px]"><Link to="/app/hr-help">Ask HR</Link></Button>} />
      </div>
    );
  }
  if (!q.data) return <div className="grid gap-4">{header}<HrLoadError error={q.error} fallback="Your pay could not be loaded." onRetry={() => q.refetch()} /></div>;
  if (phone) return <PhonePay data={q.data} withSalary={salary.enabled} since={since} />;
  const current = q.data.records.find((r) => r.state === "CURRENT");
  const earlier = q.data.records.filter((r) => r.state === "PAST");
  return (
    <div className="grid min-w-0 gap-4">
      {header}
      <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        {current ? (
          <WorkCard title="Your pay now" order={1}>
            <p className="text-2xl font-bold tabular-nums">{`${money(current.total, current.pay.currency)} a year`}</p>
            <p className="text-xs text-muted-foreground">{`From ${since(current.effectiveFrom)}`}</p>
            <PayParts pay={current.pay} components={q.data.components ?? []} />
            <NoteBox>{salary.enabled ? HR_PAY_NOTE_WITH_SALARY : HR_PAY_NOTE}</NoteBox>
          </WorkCard>
        ) : (
          <HrEmptyState icon={IndianRupee} title="No pay record yet" description="Ask HR if you need your figures." />
        )}
        {earlier.length > 0 && (
          <WorkCard title="Earlier" order={2}>
            <ul className="grid min-w-0 divide-y divide-border">
              {earlier.map((r) => (
                <li key={r.id} className="flex items-start gap-2 py-2">
                  <Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <div>
                    <p className="text-sm font-medium tabular-nums">{`${money(r.total, r.pay.currency)} a year`}</p>
                    <p className="text-xs text-muted-foreground">{`From ${since(r.effectiveFrom)} · ${HR_PAY_REASON_LABELS[r.reason]}`}</p>
                  </div>
                </li>
              ))}
            </ul>
          </WorkCard>
        )}
      </div>
    </div>
  );
}

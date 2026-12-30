/** /app/people/salary ("Salary runs"): months with their state and next step, loans and payments, corrections. */
import { useQuery } from "@tanstack/react-query";
import { Calculator, FileDown, Settings } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import type { HrSalaryMyAccess, HrSalaryRunRow } from "@timesheet/shared";
import { Tag } from "../components/exit-work/exit-ui";
import { errorStatus, useHrWrite } from "../components/joining/use-hr-write";
import { PayNotFound, Restricted } from "../components/pay/pay-ui";
import { HrLoadError, HR_CARD_CLASS } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader, HrTabsList } from "../components/people/ui";
import { BonusList } from "../components/salary/leaving/BonusList";
import { SettlementList } from "../components/salary/leaving/SettlementList";
import { YearList } from "../components/salary/leaving/YearList";
import { SalaryCorrections } from "../components/salary/SalaryCorrections";
import { SalaryGate } from "../components/salary/SalaryGate";
import { SalaryItems } from "../components/salary/SalaryItems";
import { Problem, RunStateTag, TrialNote } from "../components/salary/salary-ui";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Skeleton } from "../components/ui/skeleton";
import { Tabs, TabsContent, TabsTrigger } from "../components/ui/tabs";
import { monthName, nextStep, noticeText, readsRuns, thisMonth } from "../lib/hr-salary";
import { useSalaryAccess } from "../lib/use-hr-salary";
import { HR_SALARY_KEY, SALARY_QUERY, hrSalaryApi } from "../services/hr-salary-api";

const TABS = ["months", "items", "corrections", "settlements", "bonus", "year"] as const;

export const PeopleSalaryPage = () => <SalaryGate><PeopleSalaryContent /></SalaryGate>;
function PeopleSalaryContent() {
  const access = useSalaryAccess();
  if (access.data && !readsRuns(access.data)) return <PayNotFound />;
  if (access.isError) return <HrLoadError error={access.error} fallback="The page could not be loaded." onRetry={() => access.refetch()} />;
  if (!access.data) return <Skeleton className="h-64 w-full" aria-busy="true" aria-label="Loading salary runs" />;
  return <Salary access={access.data} />;
}

function Salary({ access }: Readonly<{ access: HrSalaryMyAccess }>) {
  const [params, setParams] = useSearchParams();
  const tab = TABS.find((t) => t === params.get("tab")) ?? "months";
  return (
    <div className="grid min-w-0 gap-4">
      <HrPageHeader
        title="Salary runs"
        icon={Calculator}
        description="One month at a time: work it out, compare, send, approve. TimeSphere moves no money and files nothing."
        actions={
          <>
            {access.setup && (
              <Button asChild variant="outline" className="min-h-[44px]">
                <Link to="/app/people/salary/setup"><Settings className="h-4 w-4" aria-hidden="true" />Set-up</Link>
              </Button>
            )}
            {access.files && (
              <Button asChild variant="outline" className="min-h-[44px]">
                <Link to="/app/people/salary/files"><FileDown className="h-4 w-4" aria-hidden="true" />Files</Link>
              </Button>
            )}
            <Restricted />
          </>
        }
      />
      <TrialNote text={noticeText(access)} />
      <Tabs value={tab} onValueChange={(v) => setParams(v === "months" ? {} : { tab: v }, { replace: true })}>
        <HrTabsList className="h-auto w-full flex-wrap justify-start sm:w-fit">
          <TabsTrigger value="months" className="min-h-[44px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">Months</TabsTrigger>
          <TabsTrigger value="items" className="min-h-[44px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">Loans and payments</TabsTrigger>
          <TabsTrigger value="corrections" className="min-h-[44px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">Corrections</TabsTrigger>
          <TabsTrigger value="settlements" className="min-h-[44px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">Final settlements</TabsTrigger>
          <TabsTrigger value="bonus" className="min-h-[44px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">Statutory bonus</TabsTrigger>
          <TabsTrigger value="year" className="min-h-[44px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">Year figures</TabsTrigger>
        </HrTabsList>
        <TabsContent value={tab}>
          {tab === "months" && <Months mayPrepare={access.prepare} checkedNow={noticeText(access) === null} />}
          {tab === "items" && <SalaryItems mayPrepare={access.prepare} />}
          {tab === "corrections" && <SalaryCorrections mayPrepare={access.prepare} />}
          {tab === "settlements" && <SettlementList />}
          {tab === "bonus" && <BonusList mayPrepare={access.prepare} />}
          {tab === "year" && <YearList />}
        </TabsContent>
      </Tabs>
    </div>
  );
}

function Months({ mayPrepare, checkedNow }: Readonly<{ mayPrepare: boolean; checkedNow: boolean }>) {
  const list = useQuery({ queryKey: [...HR_SALARY_KEY, "runs"], queryFn: hrSalaryApi.runs, ...SALARY_QUERY });
  if (errorStatus(list.error) === 404 || errorStatus(list.error) === 403) return <PayNotFound />;
  return (
    <div className="grid min-w-0 gap-4">
      {mayPrepare && <StartRun />}
      {list.isLoading && <Skeleton className="h-40 w-full" aria-busy="true" aria-label="Loading months" />}
      {!list.isLoading && !list.data && <HrLoadError error={list.error} fallback="The months could not be loaded." onRetry={() => list.refetch()} />}
      {list.data?.items.length === 0 && <HrEmptyState icon={Calculator} title="No salary run yet" description="A run starts after the month's attendance and leave are locked and approved on the Payroll page." />}
      <ul aria-label="Salary runs by month" className="grid min-w-0 gap-3">
        {list.data?.items.map((run) => <MonthRow key={run.id} run={run} checkedNow={checkedNow} />)}
      </ul>
    </div>
  );
}

function MonthRow({ run, checkedNow }: Readonly<{ run: HrSalaryRunRow; checkedNow: boolean }>) {
  const step = nextStep(run, checkedNow);
  const names = [run.startedBy && `Started by ${run.startedBy.name}`, run.sentBy && `sent by ${run.sentBy.name}`, run.approvedBy && `approved by ${run.approvedBy.name}`].filter(Boolean).join(", ");
  return (
    <li className={HR_CARD_CLASS}>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h2 className="min-w-0 break-words text-base font-semibold">{monthName(run.month)}</h2>
        <span className="flex flex-wrap gap-2"><RunStateTag state={run.state} />{run.trial && <Tag tone="warning">Trial</Tag>}</span>
      </div>
      <p className="break-words text-sm"><span className="font-medium">Next:</span> {step.next}. <span className="text-muted-foreground">{`Who: ${step.who}.`}</span></p>
      {names && <p className="break-words text-xs text-muted-foreground">{names}</p>}
      {run.approvalEnded && <p className="break-words text-xs text-muted-foreground">{run.approvalEnded}</p>}
      <Button asChild variant="outline" className="min-h-[44px] justify-self-start">
        <Link to={`/app/people/salary/runs/${encodeURIComponent(run.id)}`} aria-label={`Open the salary run of ${monthName(run.month)}`}>Open</Link>
      </Button>
    </li>
  );
}

function StartRun() {
  const navigate = useNavigate();
  const [month, setMonth] = useState(thisMonth());
  const write = useHrWrite<{ id: string }>("The run could not be started.");
  return (
    <form
      className={HR_CARD_CLASS}
      onSubmit={(e) => {
        e.preventDefault();
        // The button stays usable while it asks, so the focus stays on it. useHrWrite sends one request.
        write.run(() => hrSalaryApi.start(month), (run) => navigate(`/app/people/salary/runs/${encodeURIComponent(run.id)}`));
      }}
    >
      <div className="flex min-w-0 flex-wrap items-end gap-2">
        <div className="grid min-w-0 gap-1">
          <label htmlFor="salary-month" className="text-sm font-medium">Month to work out</label>
          <Input id="salary-month" type="month" required className="min-h-[44px]" value={month} onChange={(e) => setMonth(e.target.value)} />
        </div>
        <Button type="submit" className="min-h-[44px]" disabled={!month} aria-disabled={write.pending || undefined}>{write.pending ? "Starting…" : "Start run"}</Button>
      </div>
      <Problem text={write.problem} />
    </form>
  );
}

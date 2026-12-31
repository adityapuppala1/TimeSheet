/** /app/people/salary/year/:userId?year=: one person's figures of one tax year. Data only; opening it is recorded. */
import { useQuery } from "@tanstack/react-query";
import { FileSpreadsheet } from "lucide-react";
import { useParams, useSearchParams } from "react-router";
import { HR_SALARY_TAX_REGIME_LABELS, HR_SALARY_YEAR_RULES_CHANGED_TEXT, hrSalaryTaxYearSchema, type HrSalaryYearView } from "@timesheet/shared";
import { dayName, inr, monthName } from "../../../lib/hr-salary";
import { taxYearName } from "../../../lib/hr-salary-tax";
import { hrSalaryLeavingApi, YEAR_KEY } from "../../../services/hr-salary-leaving-api";
import { SALARY_QUERY } from "../../../services/hr-salary-api";
import { NoteBox, WorkCard } from "../../exit-work/exit-ui";
import { PayNotFound, Restricted, RTable, type Column } from "../../pay/pay-ui";
import { HrLoadError } from "../../people/hr-org-ui";
import { HrPageHeader } from "../../people/ui";
import { Skeleton } from "../../ui/skeleton";
import { ApprovalEnded, Facts, TrialNote } from "../salary-ui";
import { BackLink, isHidden, SalaryReader } from "./shared";
import { taxYears } from "./words";
import { Difference } from "./YearList";

export const PeopleSalaryYearPage = () => <SalaryReader>{() => <Load />}</SalaryReader>;

function Load() {
  const { userId = "" } = useParams();
  const [params] = useSearchParams();
  const asked = params.get("year") ?? "";
  const year = hrSalaryTaxYearSchema.safeParse(asked).success ? asked : taxYears()[0];
  const q = useQuery({ queryKey: [...YEAR_KEY, "one", userId, year], queryFn: () => hrSalaryLeavingApi.yearOf(userId, year), ...SALARY_QUERY, staleTime: Infinity, refetchOnReconnect: false });
  if (isHidden(q.error)) return <PayNotFound />;
  if (q.isLoading) return <Skeleton className="h-64 w-full" aria-busy="true" aria-label="Loading the year's figures" />;
  if (!q.data) return <HrLoadError error={q.error} fallback="The year's figures could not be loaded." onRetry={() => q.refetch()} />;
  return <Year view={q.data} />;
}

type Month = HrSalaryYearView["months"][number];
const MONTHS: Column<Month>[] = [
  { head: "Month", cell: (m) => <>{monthName(m.month)}{m.settlement && <span className="block text-xs text-muted-foreground">Final settlement</span>}</> },
  { head: "Paid", cell: (m) => (m.paidOn ? dayName(m.paidOn) : "Not recorded") },
  { head: "Taxable salary", right: true, lead: true, cell: (m) => <span className="tabular-nums">{inr(m.salary)}</span> },
  { head: "Professional tax", right: true, cell: (m) => <span className="tabular-nums">{inr(m.professionalTax)}</span> },
  { head: "Tax taken", right: true, cell: (m) => <span className="tabular-nums">{inr(m.taxTaken)}</span> }
];

function Year({ view }: Readonly<{ view: HrSalaryYearView }>) {
  const known = (amount: string | null) => (amount === null ? "Not known" : inr(amount));
  return (
    <div className="grid min-w-0 gap-4">
      <BackLink to={`/app/people/salary?tab=year&year=${encodeURIComponent(view.year)}`} label="Year figures" />
      <HrPageHeader title={`${view.person.name}, tax year ${taxYearName(view.year)}`} icon={FileSpreadsheet} description="Figures for the year's salary certificate. Opening it is recorded." actions={<Restricted />} />
      <NoteBox>{view.text}</NoteBox>
      <TrialNote text={view.notChecked} />
      <ApprovalEnded text={view.approvalEnded} />
      {view.problem && <NoteBox tone="warn" role="status"><span className="font-semibold">The tax due can't be worked out.</span> {view.problem}</NoteBox>}
      {view.rulesChanged && <NoteBox tone="warn" role="status">{HR_SALARY_YEAR_RULES_CHANGED_TEXT}</NoteBox>}
      {view.open.length > 0 && (
        <NoteBox tone="warn" role="status">
          <span className="font-semibold">The year is not final. The difference is only of now.</span>
          <ul aria-label="Why the year is not final" className="list-disc pl-5">{view.open.map((o) => <li key={o} className="break-words">{o}</li>)}</ul>
        </NoteBox>
      )}
      <WorkCard title="Tax due and tax taken">
        {view.state && <Difference state={view.state} difference={view.difference} />}
        <Facts
          label="Figures of the year"
          rows={[
            ...(view.person.employeeCode ? [{ name: "Employee ID", value: view.person.employeeCode }] : []),
            { name: "PAN", value: view.person.panLast4 ? `Ends in ${view.person.panLast4}` : "Not on record" },
            { name: "Tax regime", value: view.regime ? HR_SALARY_TAX_REGIME_LABELS[view.regime] : "Not known" },
            { name: "Taxable salary with this company", value: known(view.salary) },
            { name: "Taxable salary with an earlier employer", value: known(view.earlierSalary) },
            { name: "Professional tax in all", value: inr(view.professionalTax) },
            { name: "Professional tax with an earlier employer", value: inr(view.earlierProfessionalTax) },
            { name: "Tax taken by this company", value: known(view.taxTaken) },
            { name: "Tax taken elsewhere", value: known(view.earlierTaxTaken) },
            { name: "Tax due, worked out again with the rules approved now", value: known(view.taxDue), strong: true }
          ]}
        />
        <p className="text-xs text-muted-foreground">Nothing is taken or paid back from this page.</p>
      </WorkCard>
      <WorkCard title="Months">
        <RTable label="Months of the year" columns={MONTHS} rows={view.months} keyOf={(m) => `${m.month}-${m.settlement}`} />
        {view.before && (
          <>
            <p className="text-sm font-semibold">Counted beside these months</p>
            <p className="text-xs text-muted-foreground">Opening figures of the set-up, or months whose amounts were destroyed.</p>
            <Facts label="Counted beside these months" rows={[{ name: "Taxable salary", value: inr(view.before.salary) }, { name: "Professional tax", value: inr(view.before.professionalTax) }, { name: "Tax taken", value: inr(view.before.taxTaken) }]} />
          </>
        )}
      </WorkCard>
      {view.steps.length > 0 && (
        <WorkCard title="From the salary of the year to its tax">
          <ol aria-label="Steps of the tax" className="grid min-w-0 divide-y divide-border text-sm">
            {view.steps.map((s, i) => (
              <li key={`${s.code}-${i}`} className="grid min-w-0 py-2">
                <span className="flex justify-between gap-3"><span className="min-w-0 break-words font-medium">{s.label}</span><span className="shrink-0 tabular-nums">{inr(s.amount)}</span></span>
                <span className="break-words text-xs text-muted-foreground">{s.how}</span>
              </li>
            ))}
          </ol>
        </WorkCard>
      )}
    </div>
  );
}

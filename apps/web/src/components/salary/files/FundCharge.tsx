/** The least provident fund charge of a month. It is about the company, in nobody's result and in no file. */
import { useQuery } from "@tanstack/react-query";
import { inr, monthName } from "../../../lib/hr-salary";
import { HR_SALARY_KEY, SALARY_QUERY } from "../../../services/hr-salary-api";
import { hrSalaryFilesApi } from "../../../services/hr-salary-files-api";
import { NoteBox, WorkCard } from "../../exit-work/exit-ui";
import { errorCode, errorStatus } from "../../joining/use-hr-write";
import { HrLoadError } from "../../people/hr-org-ui";
import { Skeleton } from "../../ui/skeleton";
import { serverMessage } from "../../../lib/payroll";
import { ApprovalEnded, Facts } from "../salary-ui";

export function FundCharge({ month }: Readonly<{ month: string }>) {
  const q = useQuery({ queryKey: [...HR_SALARY_KEY, "pf-charge", month], queryFn: () => hrSalaryFilesApi.fundCharge(month), ...SALARY_QUERY });
  const title = `Least provident fund charge, ${monthName(month)}`;
  if (q.isLoading) return <Skeleton className="h-24 w-full" aria-busy="true" aria-label="Loading the least provident fund charge" />;
  // Not there for this reader, or not switched on: nothing to say.
  if (errorStatus(q.error) === 404 || errorStatus(q.error) === 403) return null;
  if (errorCode(q.error) === "HR_SALARY_STATE") return <WorkCard title={title}><NoteBox>{serverMessage(q.error, "")}</NoteBox></WorkCard>;
  if (!q.data) return <HrLoadError error={q.error} fallback="The least provident fund charge could not be loaded." onRetry={() => q.refetch()} />;
  const d = q.data;
  return (
    <WorkCard title={title}>
      {d.notChecked && <p className="break-words text-xs font-medium">{d.notChecked}</p>}
      <ApprovalEnded text={d.approvalEnded} />
      {d.shortfall === null ? (
        <p className="text-sm font-medium">Nobody was a member in this month. Ask a payroll professional whether the least charge is due then.</p>
      ) : (
        <p className="text-2xl font-bold tabular-nums">{inr(d.shortfall)}</p>
      )}
      <p className="text-sm">{d.text}</p>
      <Facts
        label="Least charge"
        rows={[
          { name: "Members", value: String(d.members) },
          { name: "Charges of the members", value: inr(d.charges) },
          ...(d.rule ? [{ name: "Rule", value: `${d.rule.title}, ${d.rule.reference}` }] : [])
        ]}
      />
    </WorkCard>
  );
}

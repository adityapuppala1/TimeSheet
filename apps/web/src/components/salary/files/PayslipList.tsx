/** On My salary: the reader's own payslips. Each is made by the server when it is asked for. */
import { useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { useState } from "react";
import type { HrSalaryPayslipRow } from "@timesheet/shared";
import { dayName, monthName } from "../../../lib/hr-salary";
import { SALARY_QUERY, HR_SALARY_KEY } from "../../../services/hr-salary-api";
import { hrSalaryFilesApi } from "../../../services/hr-salary-files-api";
import { WorkCard } from "../../exit-work/exit-ui";
import { errorStatus, useHrWrite } from "../../joining/use-hr-write";
import { HrLoadError } from "../../people/hr-org-ui";
import { Button } from "../../ui/button";
import { Skeleton } from "../../ui/skeleton";
import { ApprovalEnded } from "../salary-ui";
import { Refusal } from "./Refusal";

const titleOf = (p: HrSalaryPayslipRow) => (p.settlement ? `${monthName(p.month)}, final settlement` : monthName(p.month));
const correctedText = (months: string[]) => `Corrected in ${months.map(monthName).join(", ")}. This payslip stays as it was approved.`;

export function PayslipList() {
  // Asked once per visit: every answer is recorded as an opening.
  const q = useQuery({ queryKey: [...HR_SALARY_KEY, "mine", "payslips"], queryFn: hrSalaryFilesApi.myPayslips, ...SALARY_QUERY, staleTime: Infinity, refetchOnReconnect: false });
  if (q.isLoading) return <Skeleton className="h-32 w-full" aria-busy="true" aria-label="Loading your payslips" />;
  // Closed: the page around this says so already.
  if ([403, 404, 409].includes(errorStatus(q.error) ?? 0)) return null;
  if (!q.data) return <HrLoadError error={q.error} fallback="Your payslips could not be loaded." onRetry={() => q.refetch()} />;
  return (
    <WorkCard title="Payslips">
      {q.data.items.length === 0 ? (
        <p className="text-sm text-muted-foreground">Your company has not shared any here yet. There is one for each approved month.</p>
      ) : (
        <ul aria-label="Your payslips" className="grid min-w-0 divide-y divide-border">
          {q.data.items.map((p) => <Row key={p.number} slip={p} />)}
        </ul>
      )}
    </WorkCard>
  );
}

function Row({ slip }: Readonly<{ slip: HrSalaryPayslipRow }>) {
  const write = useHrWrite<string>("The payslip could not be downloaded.");
  const [saved, setSaved] = useState("");
  const download = () => {
    setSaved("");
    write.run(() => hrSalaryFilesApi.myPayslip(slip.month), setSaved);
  };
  return (
    <li className="grid min-w-0 gap-2 py-3">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="break-words text-sm font-semibold">{titleOf(slip)}</h3>
          <p className="text-xs text-muted-foreground">{slip.paidOn ? `Paid on ${dayName(slip.paidOn)}` : "Approved, payment not recorded yet"}</p>
          <p className="break-all text-xs text-muted-foreground">{`Number ${slip.number}`}</p>
        </div>
        {/* aria-disabled, not disabled: the focus stays on the button while the file is made. */}
        <Button variant="outline" className="min-h-[44px]" aria-disabled={write.pending || undefined} aria-label={`Download your payslip for ${titleOf(slip)}`} onClick={download}>
          <Download className="h-4 w-4" aria-hidden="true" />{write.pending ? "Making…" : "Download"}
        </Button>
      </div>
      {slip.correctedIn.length > 0 && <p className="break-words text-sm">{correctedText(slip.correctedIn)}</p>}
      {/* The page says it in full above; each payslip says it for itself too. */}
      {slip.notChecked && <p className="break-words text-xs font-medium">{slip.notChecked}</p>}
      <ApprovalEnded text={slip.approvalEnded} />
      {write.problem && <Refusal>{write.problem}</Refusal>}
      <p role="status" className="break-all text-xs text-muted-foreground">{saved && `Downloaded: ${saved}`}</p>
    </li>
  );
}

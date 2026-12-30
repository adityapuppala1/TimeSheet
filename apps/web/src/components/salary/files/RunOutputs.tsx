/** On an approved month's run page: where the payslips and files are, and the least provident fund charge. */
import { Link } from "react-router";
import type { HrSalaryMyAccess, HrSalaryRunView } from "@timesheet/shared";
import { WorkCard } from "../../exit-work/exit-ui";
import { Button } from "../../ui/button";
import { FundCharge } from "./FundCharge";

export function RunOutputs({ run, access }: Readonly<{ run: HrSalaryRunView; access: HrSalaryMyAccess }>) {
  if (run.state !== "APPROVED" && run.state !== "PAID") return null;
  return (
    <>
      {(access.view || access.files) && (
        <WorkCard title="Payslips and files">
          {access.view && <p className="text-sm">To download somebody's payslip, open them under People below.</p>}
          {access.files && (
            <Button asChild variant="outline" className="min-h-[44px] justify-self-start">
              <Link to={`/app/people/salary/runs/${encodeURIComponent(run.id)}/files`}>Files for upload and the journal</Link>
            </Button>
          )}
        </WorkCard>
      )}
      {run.kind !== "SETTLEMENT" && <FundCharge month={run.month} />}
    </>
  );
}

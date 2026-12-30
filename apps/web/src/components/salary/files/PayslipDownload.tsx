/** On one person's result: their payslip, for whoever may see salary results. Only of an approved month. */
import { useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { useState } from "react";
import type { HrSalaryResultView } from "@timesheet/shared";
import { useSalaryAccess } from "../../../lib/use-hr-salary";
import { HR_SALARY_KEY, SALARY_QUERY, hrSalaryApi } from "../../../services/hr-salary-api";
import { hrSalaryFilesApi } from "../../../services/hr-salary-files-api";
import { useHrWrite } from "../../joining/use-hr-write";
import { HR_CARD_CLASS } from "../../people/hr-org-ui";
import { Button } from "../../ui/button";
import { LEFT_TEXT } from "./words";
import { Refusal } from "./Refusal";

export function PayslipDownload({ runId, userId, result }: Readonly<{ runId: string; userId: string; result: HrSalaryResultView }>) {
  const may = useSalaryAccess().data?.view === true && result.state === "OK" && result.payslip !== false;
  const run = useQuery({ queryKey: [...HR_SALARY_KEY, "run", runId], queryFn: () => hrSalaryApi.run(runId), enabled: may, ...SALARY_QUERY });
  const write = useHrWrite<string>("The payslip could not be downloaded.");
  const [saved, setSaved] = useState("");
  if (!may || (run.data?.state !== "APPROVED" && run.data?.state !== "PAID")) return null;
  const name = result.person?.name ?? "this person";
  const download = () => {
    setSaved("");
    write.run(() => hrSalaryFilesApi.payslipOf(runId, userId, result.month), setSaved);
  };
  return (
    <section aria-label="Payslip" className={HR_CARD_CLASS}>
      <h2 className="text-base font-semibold">Payslip</h2>
      <p className="text-sm text-muted-foreground">Made from the approved figures each time you ask. Downloading it is recorded.</p>
      {result.person?.active === false && <p className="text-sm">{LEFT_TEXT}</p>}
      <Button variant="outline" className="min-h-[44px] justify-self-start" aria-disabled={write.pending || undefined} aria-label={`Download payslip of ${name}`} onClick={download}>
        <Download className="h-4 w-4" aria-hidden="true" />{write.pending ? "Making…" : "Download payslip"}
      </Button>
      {write.problem && <Refusal>{write.problem}</Refusal>}
      <p role="status" className="break-all text-xs text-muted-foreground">{saved && `Downloaded: ${saved}`}</p>
    </section>
  );
}

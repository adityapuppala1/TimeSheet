/** Change the nominees of a choice, at any time. */
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { HrBenefitChoiceDetail, HrMyBenefits } from "@timesheet/shared";
import { runInBackground } from "../../lib/run-in-background";
import { HR_MY_BENEFITS_KEY, hrBenefitsApi } from "../../services/hr-benefits-api";
import { useHrWrite } from "../joining/use-hr-write";
import { HrSheetForm } from "../people/hr-org-ui";
import { Button } from "../ui/button";
import { toast } from "../ui/toaster";
import { NomineeFields, nomineeErrors, nomineesProblem } from "./NomineeFields";

export function NomineesSheet({ choice, today, onClose }: Readonly<{ choice: HrBenefitChoiceDetail; today: string; onClose: () => void }>) {
  const qc = useQueryClient();
  const [nominees, setNominees] = useState(choice.nominees);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const write = useHrWrite<HrMyBenefits>("Could not save. Try again.");
  const submit = () => {
    setErrors(nomineeErrors(nominees, today));
    const problem = nomineesProblem(nominees, today);
    if (problem) return write.setProblem(problem);
    write.run(() => hrBenefitsApi.saveNominees(choice.id, choice.version, nominees), (next) => {
      qc.setQueryData(HR_MY_BENEFITS_KEY, next);
      toast.success("Saved");
      onClose();
    });
  };
  return (
    <HrSheetForm title="Nominees" description={choice.plan ?? undefined} onClose={onClose} onSubmit={submit} saving={write.pending} problem={write.problem}>
      <NomineeFields nominees={nominees} today={today} errors={errors} onChange={setNominees} />
      {write.conflict && <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" onClick={() => { runInBackground(qc.invalidateQueries({ queryKey: HR_MY_BENEFITS_KEY })); onClose(); }}>Load the latest</Button>}
    </HrSheetForm>
  );
}

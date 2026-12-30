/** Report a life event: a kind and a day, nothing else. */
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { HR_BENEFIT_EVENT_LABELS, hrBenefitEventKinds, hrBenefitEventSchema, type HrBenefitEventKind, type HrMyBenefits } from "@timesheet/shared";
import { fieldErrors } from "../../lib/hr-organisation";
import { HR_MY_BENEFITS_KEY, hrBenefitsApi } from "../../services/hr-benefits-api";
import { useHrWrite } from "../joining/use-hr-write";
import { HrField, HR_SELECT_CLASS, HrSheetForm } from "../people/hr-org-ui";
import { Input } from "../ui/input";
import { toast } from "../ui/toaster";

export function EventSheet({ today, onClose }: Readonly<{ today: string; onClose: () => void }>) {
  const qc = useQueryClient();
  const [kind, setKind] = useState<HrBenefitEventKind | "">("");
  const [happenedOn, setHappenedOn] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const write = useHrWrite<HrMyBenefits>("Could not send. Try again.");
  const submit = () => {
    const parsed = hrBenefitEventSchema.safeParse({ kind, happenedOn });
    setErrors(parsed.success ? {} : fieldErrors(parsed.error.issues));
    if (!parsed.success) return write.setProblem("Check the marked fields.");
    write.run(() => hrBenefitsApi.reportEvent(parsed.data), (next) => {
      qc.setQueryData(HR_MY_BENEFITS_KEY, next);
      toast.success("Saved. You can choose now.");
      onClose();
    });
  };
  return (
    <HrSheetForm title="Something changed in my life" description="Some changes let you choose your benefits again for a short time." onClose={onClose} onSubmit={submit} saving={write.pending} problem={write.problem} action="Report it">
      <HrField label="What happened" required error={errors.kind}>
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={kind} onChange={(e) => setKind(e.target.value as HrBenefitEventKind)}>
            <option value="" disabled>Choose one</option>
            {hrBenefitEventKinds.map((k) => <option key={k} value={k}>{HR_BENEFIT_EVENT_LABELS[k]}</option>)}
          </select>
        )}
      </HrField>
      <HrField label="On which day" required error={errors.happenedOn}>{(p) => <Input {...p} type="date" max={today} value={happenedOn} onChange={(e) => setHappenedOn(e.target.value)} />}</HrField>
    </HrSheetForm>
  );
}

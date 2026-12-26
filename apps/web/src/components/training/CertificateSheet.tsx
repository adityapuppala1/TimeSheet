/** A person adds their own certificate. HR checks it before the course counts as done. */
import { useState } from "react";
import { hrTrainingCertificateSchema, type HrMyTraining, type HrTrainingRecordView } from "@timesheet/shared";
import { fieldErrors } from "../../lib/hr-organisation";
import { localToday } from "../../lib/hr-training";
import { hrTrainingApi } from "../../services/hr-training-api";
import { useHrWrite } from "../joining/use-hr-write";
import { HrField, HrSheetForm } from "../people/hr-org-ui";
import { FileField } from "../support/support-ui";
import { Input } from "../ui/input";

export function CertificateSheet({ r, onClose, onSaved }: Readonly<{ r: HrTrainingRecordView; onClose: () => void; onSaved: (next: HrMyTraining) => void }>) {
  const [completedOn, setCompletedOn] = useState(r.completedOn ?? localToday());
  const [expiresOn, setExpiresOn] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const write = useHrWrite<HrMyTraining>("The certificate was not sent. Try again.");
  const submit = () => {
    const parsed = hrTrainingCertificateSchema.safeParse({ version: r.version, completedOn, expiresOn: expiresOn || null });
    const file = files[0];
    setErrors({ ...(parsed.success ? {} : fieldErrors(parsed.error.issues)), ...(file ? {} : { file: "Choose the certificate first." }) });
    if (!parsed.success || !file) return write.setProblem("Check the marked fields.");
    write.run(() => hrTrainingApi.upload(r.id, parsed.data, file), onSaved);
  };
  return (
    <HrSheetForm title="Add the certificate" description={r.course.title} onClose={onClose} onSubmit={submit} saving={write.pending} problem={write.problem} action="Send to HR">
      <div className="grid min-w-0 gap-1.5">
        <FileField files={files} onChange={setFiles} max={1} />
        {errors.file && <p role="alert" className="text-sm text-destructive">{errors.file}</p>}
      </div>
      <HrField label="Done on" required error={errors.completedOn}>{(p) => <Input {...p} type="date" className="min-h-[44px]" max={localToday()} value={completedOn} onChange={(e) => setCompletedOn(e.target.value)} />}</HrField>
      <HrField label="Valid until" error={errors.expiresOn} help="Only if it stands on the certificate. Empty: worked out from the course.">{(p) => <Input {...p} type="date" className="min-h-[44px]" min={completedOn} value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} />}</HrField>
      <p className="text-xs text-muted-foreground">You and HR can open the file. Your manager sees only whether the course is done.</p>
    </HrSheetForm>
  );
}

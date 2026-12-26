/** The start of a bulk upload (job and consent), and the uploads this person has not finished. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Files } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { HR_RESUME_BATCH_DAYS, HR_RESUME_BATCH_MAX, type HrResumeBatchRow } from "@timesheet/shared";
import { instantDay } from "../../lib/hr-interviews";
import { serverMessage } from "../../lib/payroll";
import { runInBackground } from "../../lib/run-in-background";
import { hrResumeBatchesApi, HR_RESUME_BATCHES_KEY } from "../../services/hr-resume-batches-api";
import { HrField, HrSheetForm, HR_CARD_CLASS, HR_SELECT_CLASS } from "../people/hr-org-ui";
import { Checkbox } from "../ui/checkbox";
import { Label } from "../ui/label";
import { useOpenJobChoices } from "./HrAddCandidate";

export const resumeUploadPath = (batchId: string) => `/app/hiring/candidates/upload/${encodeURIComponent(batchId)}`;

export function HrResumeUploadStart({ job, onClose }: Readonly<{ job: { id: string; title: string } | null; onClose: () => void }>) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const jobs = useOpenJobChoices(job === null);
  const [jobId, setJobId] = useState(job?.id ?? "");
  const [informed, setInformed] = useState(false);
  const [errors, setErrors] = useState<{ jobId?: string; informed?: string }>({});
  const start = useMutation({
    mutationFn: () => hrResumeBatchesApi.create(jobId),
    onSuccess: (batch) => {
      qc.setQueryData([...HR_RESUME_BATCHES_KEY, batch.id], batch);
      runInBackground(qc.invalidateQueries({ queryKey: HR_RESUME_BATCHES_KEY, exact: true }));
      void navigate(resumeUploadPath(batch.id));
    }
  });
  const submit = () => {
    const next = { jobId: jobId ? undefined : "Choose a job.", informed: informed ? undefined : "Confirm this before you upload." };
    setErrors(next);
    if (!next.jobId && !next.informed) start.mutate();
  };
  return (
    <HrSheetForm
      title="Upload résumés"
      description={`Up to ${HR_RESUME_BATCH_MAX} files, or one zip. You check everyone before they are added.`}
      onClose={onClose}
      onSubmit={submit}
      saving={start.isPending}
      problem={start.isError ? serverMessage(start.error, "Could not start the upload. Try again.") : null}
      action="Continue"
    >
      {job === null ? (
        <HrField label="Job" required error={errors.jobId}>
          {(p) => (
            <select {...p} className={HR_SELECT_CLASS} value={jobId} onChange={(e) => setJobId(e.target.value)}>
              <option value="">Choose a job</option>
              {(jobs.data ?? []).filter((j) => j.canAdd).map((j) => <option key={j.id} value={j.id}>{`${j.code}, ${j.title}`}</option>)}
            </select>
          )}
        </HrField>
      ) : (
        <p className="text-sm">{`Job: ${job.title}`}</p>
      )}
      <div className="grid gap-1">
        <div className="flex min-h-[44px] items-center gap-3">
          <Checkbox id="hr-upload-informed" checked={informed} aria-invalid={errors.informed ? true : undefined} aria-describedby="hr-upload-notice" onCheckedChange={(v) => setInformed(v === true)} />
          <Label htmlFor="hr-upload-informed">These people know their details are being used here</Label>
        </div>
        {errors.informed && <p role="alert" className="text-sm text-destructive">{errors.informed}</p>}
        <p id="hr-upload-notice" className="text-xs text-muted-foreground">{`Until you add them, only you can see these files. Anything left is deleted after ${HR_RESUME_BATCH_DAYS} days.`}</p>
      </div>
    </HrSheetForm>
  );
}

const fileCount = (n: number) => (n === 1 ? "1 file" : `${n} files`);

function OpenUpload({ row }: Readonly<{ row: HrResumeBatchRow }>) {
  return (
    <li className="min-w-0">
      <Link to={resumeUploadPath(row.id)} className="focus-ring flex min-h-[44px] min-w-0 items-center gap-3 rounded-lg border border-border px-3 py-2 transition-colors hover:border-primary/35">
        <Files className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="block break-words text-sm font-medium">{row.job.title}</span>
          <span className="block text-xs text-muted-foreground">{`${fileCount(row.files)}, deleted on ${instantDay(row.expiresAt)}`}</span>
        </span>
        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      </Link>
    </li>
  );
}

/** Nothing at all while there is nothing to finish. */
export function HrOpenResumeUploads() {
  const list = useQuery({ queryKey: HR_RESUME_BATCHES_KEY, queryFn: hrResumeBatchesApi.list, retry: false });
  if (!list.data?.length) return null;
  return (
    <section aria-labelledby="hr-open-uploads" className={HR_CARD_CLASS}>
      <h2 id="hr-open-uploads" className="text-sm font-semibold">Uploads to finish</h2>
      <ul className="grid min-w-0 gap-2 sm:grid-cols-2">
        {list.data.map((row) => <OpenUpload key={row.id} row={row} />)}
      </ul>
    </section>
  );
}

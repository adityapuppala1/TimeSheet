/** Add a candidate by hand: résumé first, filled from it when the workspace allows, then checked by a person. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Sparkles } from "lucide-react";
import { useState } from "react";
import type { HrNamed } from "@timesheet/shared";
import { EMPTY_PERSON, parseCandidateAdd, withResumeFill, type CandidateAddDraft } from "../../lib/hr-hiring";
import { serverMessage } from "../../lib/payroll";
import { allHiringJobs, HR_HIRING_KEY, hrHiringApi, refreshRecruiting } from "../../services/hr-hiring-api";
import { HrField, HrSheetForm, HR_SELECT_CLASS } from "../people/hr-org-ui";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { toast } from "../ui/toaster";
import { HrPersonFields, HrResumeInput } from "./HrPersonFields";

/** Every open or held job this person sees. The dialogs that add people offer those with `canAdd`. */
export function useOpenJobChoices(enabled: boolean) {
  return useQuery({
    queryKey: [...HR_HIRING_KEY, "job-choices"],
    queryFn: async () => (await Promise.all([allHiringJobs("OPEN"), allHiringJobs("ON_HOLD")])).flat(),
    enabled,
    retry: false
  });
}

export function HrAddCandidateSheet({ jobId, sources, resumeFill, onClose }: Readonly<{ jobId: string | null; sources: HrNamed[]; resumeFill: boolean; onClose: () => void }>) {
  const qc = useQueryClient();
  const jobs = useOpenJobChoices(jobId === null);
  const [d, setD] = useState<CandidateAddDraft>({ ...EMPTY_PERSON, jobId: jobId ?? "", expectedPay: "", sourceId: "", personInformed: false });
  const [file, setFile] = useState<File | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [filled, setFilled] = useState(false);
  const set = (patch: Partial<CandidateAddDraft>) => setD((now) => ({ ...now, ...patch }));

  const fill = useMutation({
    mutationFn: (resume: File) => hrHiringApi.readResume(d.jobId, resume),
    onSuccess: (read) => {
      setD((now) => withResumeFill(now, read));
      setFilled(true);
    },
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not read the résumé. Type the details instead."))
  });
  const save = useMutation({
    mutationFn: () => hrHiringApi.add(parseCandidateAdd(d).input!, file),
    onSuccess: () => {
      toast.success("Candidate added");
      refreshRecruiting(qc);
      onClose();
    },
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not add the candidate. Try again."))
  });
  const submit = () => {
    const parsed = parseCandidateAdd(d);
    setErrors(parsed.errors);
    setProblem(null);
    if (parsed.input) save.mutate();
  };

  return (
    <HrSheetForm title="Add candidate" description="Start with the résumé, then check the details." onClose={onClose} onSubmit={submit} saving={save.isPending} problem={problem} action="Add candidate">
      {jobId === null && (
        <HrField label="Job" required error={errors.jobId}>
          {(p) => (
            <select {...p} className={HR_SELECT_CLASS} value={d.jobId} onChange={(e) => set({ jobId: e.target.value })}>
              <option value="">Choose a job</option>
              {(jobs.data ?? []).filter((j) => j.canAdd).map((j) => <option key={j.id} value={j.id}>{`${j.code}, ${j.title}`}</option>)}
            </select>
          )}
        </HrField>
      )}
      <HrResumeInput file={file} error={errors.resume} onPick={(next, why) => { setFile(next); setErrors((now) => ({ ...now, resume: why ?? "" })); setFilled(false); }} />
      {resumeFill && file && (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Button type="button" variant="outline" className="min-h-[44px]" disabled={fill.isPending || d.jobId === ""} onClick={() => fill.mutate(file)}>
            <Sparkles className="mr-1.5 h-4 w-4 text-primary" aria-hidden="true" />
            {fill.isPending ? "Reading..." : "Fill from résumé"}
          </Button>
          {d.jobId === "" && <span className="text-xs text-muted-foreground">Choose a job first.</span>}
        </div>
      )}
      <p role="status" className={filled ? "rounded-lg border border-success/40 bg-success/10 px-3 py-2 text-sm" : "sr-only"}>{filled ? "Filled in from the résumé. Please check it." : ""}</p>
      <HrPersonFields value={d} errors={errors} onChange={set} />
      <HrField label="Expected pay" error={errors.expectedPay} help="Optional. Never given to AI.">{(p) => <Input {...p} className="min-h-[44px]" maxLength={60} value={d.expectedPay} onChange={(e) => set({ expectedPay: e.target.value })} />}</HrField>
      <HrField label="Where they came from">
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={d.sourceId} onChange={(e) => set({ sourceId: e.target.value })}>
            <option value="">Added by hand</option>
            {sources.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        )}
      </HrField>
      <div className="grid gap-1">
        <div className="flex min-h-[44px] items-center gap-3">
          <Checkbox id="hr-add-informed" checked={d.personInformed} aria-invalid={errors.personInformed ? true : undefined} onCheckedChange={(v) => set({ personInformed: v === true })} />
          <Label htmlFor="hr-add-informed">This person knows their details are being used here</Label>
        </div>
        {errors.personInformed && <p role="alert" className="text-sm text-destructive">{errors.personInformed}</p>}
      </div>
    </HrSheetForm>
  );
}

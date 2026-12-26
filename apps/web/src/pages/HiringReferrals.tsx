/** WHAT: /app/referrals, for everyone. Open jobs, a referral form, and the coarse state of the people you referred. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { HeartHandshake } from "lucide-react";
import { useState } from "react";
import { HR_REFERRAL_STATE_LABELS, HR_WORK_MODE_LABELS, type HrReferralJob } from "@timesheet/shared";
import { HrResumeInput } from "../components/hiring/HrPersonFields";
import { HrField, HrLoadError, HrSheetForm, HR_CARD_CLASS } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader, revealProps } from "../components/people/ui";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Skeleton } from "../components/ui/skeleton";
import { Textarea } from "../components/ui/textarea";
import { toast } from "../components/ui/toaster";
import { experienceRange, parseReferral, type ReferralDraft } from "../lib/hr-hiring";
import { longDay } from "../lib/hr-requisitions";
import { serverMessage } from "../lib/payroll";
import { HR_HIRING_KEY, hrHiringApi } from "../services/hr-hiring-api";

const KEY = [...HR_HIRING_KEY, "referrals"];

export function HiringReferralsPage() {
  const view = useQuery({ queryKey: KEY, queryFn: hrHiringApi.referrals, retry: false });
  const [referring, setReferring] = useState<HrReferralJob | null>(null);
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="Refer someone" icon={HeartHandshake} description="Know someone who would fit? Send us their résumé." />
      {view.isLoading && <Skeleton className="h-64 w-full" />}
      {view.isError && <HrLoadError error={view.error} fallback="The open jobs could not be loaded." onRetry={() => view.refetch()} />}
      {view.data?.jobs.length === 0 && <HrEmptyState icon={HeartHandshake} title="No open jobs" description="Jobs you can refer someone to show up here." />}
      {view.data && view.data.jobs.length > 0 && (
        <ul aria-label="Open jobs" className="grid min-w-0 gap-3 lg:grid-cols-2">
          {view.data.jobs.map((job, i) => (
            <li key={job.id} {...revealProps(i, HR_CARD_CLASS)}>
              <div className="min-w-0">
                <h2 className="break-words text-sm font-semibold">{job.title}</h2>
                <p className="break-words text-xs text-muted-foreground">{`${job.department} · ${job.location} · ${HR_WORK_MODE_LABELS[job.workMode]} · ${experienceRange(job.experienceMin, job.experienceMax)}`}</p>
                {job.closesOn && <p className="text-xs text-muted-foreground">{`Apply by ${longDay(job.closesOn)}`}</p>}
              </div>
              <ul aria-label="Skills" className="flex min-w-0 flex-wrap gap-1.5">
                {job.skills.map((s) => <li key={s}><Badge variant="secondary">{s}</Badge></li>)}
              </ul>
              <details className="min-w-0 text-sm">
                <summary className="focus-ring flex min-h-[44px] cursor-pointer items-center rounded-sm">About the job</summary>
                <p className="whitespace-pre-wrap break-words">{job.description}</p>
              </details>
              <Button className="min-h-[44px] justify-self-start" onClick={() => setReferring(job)}>Refer someone</Button>
            </li>
          ))}
        </ul>
      )}
      {view.data && view.data.mine.length > 0 && (
        <section aria-labelledby="hr-referred" {...revealProps(view.data.jobs.length, HR_CARD_CLASS)}>
          <h2 id="hr-referred" className="text-sm font-semibold">People you referred</h2>
          <ul className="grid min-w-0 gap-2">
            {view.data.mine.map((r) => (
              <li key={r.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="break-words text-sm font-medium">{r.name}</p>
                  <p className="break-words text-xs text-muted-foreground">{`${r.job} · ${longDay(r.referredAt)}`}</p>
                </div>
                <Badge variant={r.state === "HIRED" ? "success" : "secondary"}>{HR_REFERRAL_STATE_LABELS[r.state]}</Badge>
              </li>
            ))}
          </ul>
        </section>
      )}
      {referring && <ReferralSheet job={referring} onClose={() => setReferring(null)} />}
    </div>
  );
}

function ReferralSheet({ job, onClose }: Readonly<{ job: HrReferralJob; onClose: () => void }>) {
  const qc = useQueryClient();
  const [d, setD] = useState<ReferralDraft>({ name: "", email: "", phone: "", relationship: "", note: "", personAgreed: false });
  const [file, setFile] = useState<File | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const set = (patch: Partial<ReferralDraft>) => setD((now) => ({ ...now, ...patch }));
  const send = useMutation({
    mutationFn: () => hrHiringApi.refer(parseReferral(d, job.id, file).input!, file!),
    onSuccess: (next) => {
      qc.setQueryData(KEY, next);
      toast.success("Referral sent. Thank you.");
      onClose();
    },
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not send the referral. Try again."))
  });
  return (
    <HrSheetForm
      title={`Refer someone for ${job.title}`}
      description="They get an email saying you referred them."
      onClose={onClose}
      saving={send.isPending}
      problem={problem}
      action="Send referral"
      onSubmit={() => {
        const parsed = parseReferral(d, job.id, file);
        setErrors(parsed.errors);
        setProblem(null);
        if (parsed.input) send.mutate();
      }}
    >
      <HrResumeInput label="Their résumé" required file={file} error={errors.resume} onPick={(next, why) => { setFile(next); setErrors((now) => ({ ...now, resume: why ?? "" })); }} />
      <HrField label="Their full name" required error={errors.name}>{(p) => <Input {...p} className="min-h-[44px]" autoComplete="off" maxLength={120} value={d.name} onChange={(e) => set({ name: e.target.value })} />}</HrField>
      <HrField label="Their email" required error={errors.email}>{(p) => <Input {...p} className="min-h-[44px]" type="email" autoComplete="off" maxLength={254} value={d.email} onChange={(e) => set({ email: e.target.value })} />}</HrField>
      <HrField label="Their phone" error={errors.phone}>{(p) => <Input {...p} className="min-h-[44px]" type="tel" autoComplete="off" maxLength={30} value={d.phone} onChange={(e) => set({ phone: e.target.value })} />}</HrField>
      <HrField label="How you know them" required error={errors.relationship}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={120} value={d.relationship} onChange={(e) => set({ relationship: e.target.value })} />}</HrField>
      <HrField label="Why they would fit" error={errors.note}>{(p) => <Textarea {...p} rows={3} maxLength={1000} value={d.note} onChange={(e) => set({ note: e.target.value })} />}</HrField>
      <div className="grid gap-1">
        <div className="flex min-h-[44px] items-center gap-3">
          <Checkbox id="hr-referral-agreed" checked={d.personAgreed} aria-invalid={errors.personAgreed ? true : undefined} onCheckedChange={(v) => set({ personAgreed: v === true })} />
          <Label htmlFor="hr-referral-agreed">They agreed to be referred</Label>
        </div>
        {errors.personAgreed && <p role="alert" className="text-sm text-destructive">{errors.personAgreed}</p>}
      </div>
    </HrSheetForm>
  );
}

/**
 * WHAT: the public careers pages, /careers and /careers/:slug. No account and no session, so they live outside /app.
 *
 * What a visitor types is held in this component only: never in the URL, browser storage or a log. Text written by the
 * workspace is shown as plain text. No photo, age or gender is asked for.
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import { CircleCheck, Sparkles, Users } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router";
import { HR_RESUME_ACCEPT, HR_WORK_MODE_LABELS, type HrCareersJob, type HrCareersJobCard, type HrScreeningQuestion } from "@timesheet/shared";
import { HrPersonFields } from "../components/hiring/HrPersonFields";
import { HrField, HR_CARD_CLASS, HR_SELECT_CLASS } from "../components/people/hr-org-ui";
import { revealProps } from "../components/people/ui";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { FileDropzone } from "../components/ui/file-dropzone";
import { Input } from "../components/ui/input";
import { RequiredMark } from "../components/ui/form-section";
import { Label } from "../components/ui/label";
import { Skeleton } from "../components/ui/skeleton";
import { Textarea } from "../components/ui/textarea";
import { EMPLOYMENT_TYPE_OPTIONS } from "../lib/employment-type";
import { ACCENT_TEXT_CLASS, accentScope } from "../lib/careers-accent";
import { careersError, EMPTY_APPLY, experienceRange, parseApply, resumeProblem, withResumeFill, type ApplyDraft } from "../lib/hr-hiring";
import { longDay } from "../lib/hr-requisitions";
import { brandingLogoUrl } from "../services/api";
import { careersApi } from "../services/careers-api";

function Shell({ allJobs = false, company, accent, contactEmail, children }: Readonly<{ allJobs?: boolean; company?: string; accent?: string | null; contactEmail?: string | null; children: ReactNode }>) {
  const branding = useQuery({ queryKey: ["careers", "branding"], queryFn: careersApi.branding, retry: false, staleTime: Infinity });
  const logo = brandingLogoUrl(branding.data);
  const name = branding.data?.displayName?.trim() || company?.trim() || branding.data?.workspaceName?.trim() || "Careers";
  const { search } = useLocation();
  const scope = accentScope(accent);
  return (
    <main className={`min-h-screen bg-background text-foreground ${scope.className}`} style={scope.style}>
      <div className="mx-auto grid w-full max-w-5xl gap-5 p-4 sm:p-6">
        <header className="flex min-w-0 flex-wrap items-center gap-3 border-b border-border pb-3">
          {logo ? (
            <img src={logo} alt="" className="h-9 w-9 rounded-md object-contain" />
          ) : (
            <span aria-hidden="true" data-careers-tile="" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-primary font-bold text-primary-foreground">{Array.from(name)[0].toUpperCase()}</span>
          )}
          <b className="min-w-0 flex-1 break-words">{name}</b>
          {allJobs && (
            <Button asChild variant="outline" className={`min-h-[44px] ${ACCENT_TEXT_CLASS}`}>
              <Link to={{ pathname: "/careers", search }}>All jobs</Link>
            </Button>
          )}
        </header>
        {children}
        {contactEmail && (
          <footer className="flex min-w-0 flex-wrap items-center gap-x-1.5 border-t border-border pt-3 text-sm text-muted-foreground">
            Questions? Write to
            <a href={`mailto:${contactEmail}`} className={`focus-ring inline-flex min-h-[44px] min-w-0 items-center break-all rounded-sm underline underline-offset-2 ${ACCENT_TEXT_CLASS}`}>{contactEmail}</a>
          </footer>
        )}
      </div>
    </main>
  );
}

function meta(job: HrCareersJobCard): string {
  const type = EMPLOYMENT_TYPE_OPTIONS.find(([v]) => v === job.employmentType)?.[1] ?? job.employmentType;
  return [job.department, job.location, HR_WORK_MODE_LABELS[job.workMode], type, experienceRange(job.experienceMin, job.experienceMax)].join(" · ");
}

function Unavailable({ error, onRetry, gone }: Readonly<{ error: unknown; onRetry: () => void; gone: string }>) {
  const problem = careersError(error);
  return (
    <div className={HR_CARD_CLASS}>
      <p role="alert" className="text-sm">{problem.kind === "gone" ? gone : problem.message}</p>
      {problem.kind !== "gone" && <Button variant="outline" className="min-h-[44px] justify-self-start" onClick={onRetry}>Try again</Button>}
    </div>
  );
}

export function CareersPage() {
  const page = useQuery({ queryKey: ["careers", "page"], queryFn: careersApi.page, retry: false });
  const { search } = useLocation();
  const data = page.data;
  return (
    <Shell company={data?.company} accent={data?.accent} contactEmail={data?.contactEmail}>
      {page.isLoading && <Skeleton className="h-64 w-full" />}
      {page.isError && <Unavailable error={page.error} onRetry={() => page.refetch()} gone="There is no careers page here." />}
      {data && (
        <>
          <div {...revealProps(0, "grid min-w-0 gap-2")}>
            <h1 className="break-words text-2xl font-bold">{data.headline || `Jobs at ${data.company}`}</h1>
            {data.intro && <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{data.intro}</p>}
          </div>
          {data.jobs.length === 0 && <p className="text-sm text-muted-foreground">There are no open jobs just now. Please look again later.</p>}
          <ul aria-label="Open jobs" className="grid min-w-0 gap-2">
            {data.jobs.map((job, i) => (
              <li key={job.slug} {...revealProps(i + 1, "min-w-0")}>
                <Link to={{ pathname: `/careers/${encodeURIComponent(job.slug)}`, search }} className="focus-ring grid min-h-[44px] min-w-0 gap-1 rounded-xl border border-border bg-card p-4 shadow-xs transition-colors hover:border-primary/35">
                  <span className={`break-words text-base font-medium ${ACCENT_TEXT_CLASS}`}>{job.title}</span>
                  <span className="break-words text-xs text-muted-foreground">{meta(job)}</span>
                  {job.closesOn && <span className="text-xs text-muted-foreground">{`Apply by ${longDay(job.closesOn)}`}</span>}
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </Shell>
  );
}

export function CareersJobPage() {
  const { slug = "" } = useParams();
  const [params] = useSearchParams();
  const job = useQuery({ queryKey: ["careers", "job", slug], queryFn: () => careersApi.job(slug), retry: false, refetchOnWindowFocus: false });
  const [sent, setSent] = useState(false);
  const data = job.data;
  return (
    <Shell allJobs company={data?.company} accent={data?.accent} contactEmail={data?.contactEmail}>
      {job.isLoading && <Skeleton className="h-96 w-full" />}
      {job.isError && !data && <Unavailable error={job.error} onRetry={() => job.refetch()} gone="This job is no longer taking applications." />}
      {sent && <ThankYou />}
      {!sent && data && (
        <>
          <div {...revealProps(0, "grid min-w-0 gap-1")}>
            <h1 className="break-words text-2xl font-bold">{data.title}</h1>
            <p className="break-words text-sm text-muted-foreground">{meta(data)}</p>
          </div>
          <div className="grid min-w-0 items-start gap-5 lg:grid-cols-2">
            <div {...revealProps(1, "min-w-0")}>
              <About job={data} />
            </div>
            <div {...revealProps(2, "min-w-0")}>
              <ApplyForm job={data} source={params.get("s")} reload={() => job.refetch()} onSent={() => setSent(true)} />
            </div>
          </div>
        </>
      )}
    </Shell>
  );
}

function ThankYou() {
  const heading = useRef<HTMLHeadingElement>(null);
  return (
    <section role="status" className={`${HR_CARD_CLASS} justify-items-center py-10 text-center motion-safe:animate-fade-in`}>
      <CircleCheck className="h-10 w-10 text-success" aria-hidden="true" />
      <h1 ref={(node) => { heading.current = node; node?.focus(); }} tabIndex={-1} className="text-xl font-semibold outline-none">Thank you. Your application is in.</h1>
      <p className="max-w-md text-sm text-muted-foreground">A person on the hiring team will read it. You can close this page.</p>
    </section>
  );
}

function About({ job }: Readonly<{ job: HrCareersJob }>) {
  return (
    <div className="grid min-w-0 gap-4">
      <section className="grid min-w-0 gap-2">
        <h2 className="text-base font-semibold">What you will do</h2>
        <p className="whitespace-pre-wrap break-words text-sm">{job.description}</p>
        <h2 className="text-base font-semibold">What you bring</h2>
        <ul className="grid list-disc gap-1 pl-5 text-sm">
          {job.skills.map((s) => <li key={s} className="break-words">{s}</li>)}
        </ul>
        {job.process && (
          <>
            <h2 className="text-base font-semibold">How we hire</h2>
            <p className="whitespace-pre-wrap break-words text-sm">{job.process}</p>
          </>
        )}
      </section>
      <div className="flex min-w-0 items-start gap-3 rounded-xl border border-border bg-muted/30 p-3 text-sm">
        <Users className={`mt-0.5 h-4 w-4 shrink-0 ${ACCENT_TEXT_CLASS}`} aria-hidden="true" />
        <div className="grid min-w-0 gap-1">
          <p>People make every hiring decision here.</p>
          {job.aiNotice.map((line) => <p key={line} className="break-words text-muted-foreground">{line}</p>)}
        </div>
      </div>
    </div>
  );
}

function Question({ q, value, error, onChange }: Readonly<{ q: HrScreeningQuestion; value: string; error?: string; onChange: (next: string) => void }>) {
  const choices = q.type === "YES_NO" ? [["YES", "Yes"], ["NO", "No"]] : q.options.map((o) => [o, o]);
  return (
    <HrField label={q.label} required={q.required} error={error}>
      {(p) => {
        if (q.type === "TEXT") return <Textarea {...p} rows={3} maxLength={1000} value={value} onChange={(e) => onChange(e.target.value)} />;
        if (q.type === "NUMBER") return <Input {...p} className="min-h-[44px]" inputMode="decimal" maxLength={20} value={value} onChange={(e) => onChange(e.target.value)} />;
        return (
          <select {...p} className={HR_SELECT_CLASS} value={value} onChange={(e) => onChange(e.target.value)}>
            <option value="">Choose</option>
            {choices.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        );
      }}
    </HrField>
  );
}

function ResumeDrop({ file, error, onPick }: Readonly<{ file: File | null; error?: string; onPick: (file: File | null, problem: string | null) => void }>) {
  const id = useId();
  return (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={id}>
        Your résumé
        <RequiredMark />
      </Label>
      <FileDropzone
        id={id}
        aria-required="true"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        files={file ? [file] : []}
        maxFiles={1}
        pickerAccept={HR_RESUME_ACCEPT}
        hint="PDF or Word, up to 5 MB"
        onChange={([picked]) => {
          const problem = picked ? resumeProblem(picked) : null;
          onPick(problem || !picked ? null : picked, problem);
        }}
      />
      {error && <p id={`${id}-error`} role="alert" className="text-sm text-destructive">{error}</p>}
    </div>
  );
}

function ApplyForm({ job, source, reload, onSent }: Readonly<{ job: HrCareersJob; source: string | null; reload: () => Promise<unknown>; onSent: () => void }>) {
  const [d, setD] = useState<ApplyDraft>(EMPTY_APPLY);
  const [file, setFile] = useState<File | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [filled, setFilled] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const set = (patch: Partial<ApplyDraft>) => setD((now) => ({ ...now, ...patch }));
  const focusProblem = () => setTimeout(() => formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0);

  const fill = useMutation({
    mutationFn: (resume: File) => careersApi.readResume(job.slug, resume),
    onSuccess: (read) => {
      setD((now) => withResumeFill(now, read));
      setFilled(true);
    },
    onError: () => setProblem("We could not read that résumé. Fill in the form yourself; your file is still attached.")
  });
  const send = useMutation({
    mutationFn: () => careersApi.apply(job.slug, parseApply(d, job.questions, job.noticeHash, source, file).input!, file!),
    onSuccess: onSent,
    onError: async (err: unknown) => {
      const refusal = careersError(err);
      setProblem(refusal.message);
      if (refusal.kind !== "notice") return;
      set({ acceptNotice: false });
      await reload();
    }
  });
  const submit = () => {
    const parsed = parseApply(d, job.questions, job.noticeHash, source, file);
    setErrors(parsed.errors);
    setProblem(null);
    if (parsed.input) send.mutate();
    else focusProblem();
  };

  return (
    <form
      ref={formRef}
      noValidate
      aria-label="Apply"
      className={HR_CARD_CLASS}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <h2 className="text-base font-semibold">Apply</h2>
      <ResumeDrop
        file={file}
        error={errors.resume}
        onPick={(next, why) => {
          setFile(next);
          setFilled(false);
          setErrors((now) => ({ ...now, resume: why ?? "" }));
        }}
      />
      {job.resumeFill && file && (
        <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" disabled={fill.isPending} onClick={() => { setProblem(null); fill.mutate(file); }}>
          <Sparkles className={`mr-1.5 h-4 w-4 ${ACCENT_TEXT_CLASS}`} aria-hidden="true" />
          {fill.isPending ? "Reading..." : "Fill the form from my résumé"}
        </Button>
      )}
      <p role="status" className={filled ? "rounded-lg border border-success/40 bg-success/10 px-3 py-2 text-sm" : "sr-only"}>{filled ? "We filled in what we could from your résumé. Please check it." : ""}</p>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <HrPersonFields value={d} errors={errors} onChange={set} phoneRequired autoComplete />
        <HrField label="Expected pay" error={errors.expectedPay} help="Optional.">{(p) => <Input {...p} className="min-h-[44px]" autoComplete="off" maxLength={60} value={d.expectedPay} onChange={(e) => set({ expectedPay: e.target.value })} />}</HrField>
      </div>
      {job.questions.map((q) => <Question key={q.id} q={q} value={d.answers[q.id] ?? ""} error={errors[`answers.${q.id}`]} onChange={(next) => setD((now) => ({ ...now, answers: { ...now.answers, [q.id]: next } }))} />)}
      {/* Left empty by people; software that fills every box gives itself away. */}
      <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
        <label htmlFor="careers-website">Website</label>
        <input id="careers-website" tabIndex={-1} autoComplete="off" value={d.website} onChange={(e) => set({ website: e.target.value })} />
      </div>
      <section aria-labelledby="careers-notice" className="grid min-w-0 gap-1">
        <h3 id="careers-notice" className="text-sm font-semibold">Privacy notice</h3>
        <p tabIndex={0} className="focus-ring max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-border p-3 text-sm">{job.privacyNotice}</p>
      </section>
      <div className="grid gap-1">
        <div className="flex min-h-[44px] items-center gap-3">
          <Checkbox id="careers-accept" checked={d.acceptNotice} aria-invalid={errors.acceptNotice ? true : undefined} onCheckedChange={(v) => set({ acceptNotice: v === true })} />
          <Label htmlFor="careers-accept">I have read the privacy notice and accept it</Label>
        </div>
        {errors.acceptNotice && <p role="alert" className="text-sm text-destructive">{errors.acceptNotice}</p>}
      </div>
      <div className="flex min-h-[44px] items-center gap-3">
        <Checkbox id="careers-keep" checked={d.keepForOtherJobs} onCheckedChange={(v) => set({ keepForOtherJobs: v === true })} />
        <Label htmlFor="careers-keep">Contact me about other jobs</Label>
      </div>
      {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
      <Button type="submit" className="min-h-[44px]" disabled={send.isPending}>{send.isPending ? "Sending..." : "Send application"}</Button>
    </form>
  );
}

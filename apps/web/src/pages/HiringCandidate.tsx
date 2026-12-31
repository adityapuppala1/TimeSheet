/**
 * WHAT: /app/hiring/candidates/:applicationId. One application: where it is, what the résumé says, the history, and
 * what this person may do. Anything the server leaves null or does not allow is not shown.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarPlus, UserRound } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { HR_APPLICATION_STATUS_LABELS, type HrApplicationView } from "@timesheet/shared";
import { HrCard, HrEvidenceCard, HrFilesCard, HrOtherApplicationsCard, HrPrivacyCard, HrStageSteps, HrTimelineCard } from "../components/hiring/HrCandidateCards";
import { HrDetailsSheet, HrEmailSheet, HrRejectSheet, type ApplicationWrite } from "../components/hiring/HrCandidateDialogs";
import { HrInterviewCard } from "../components/hiring/HrInterviewCard";
import { HrInterviewSheet, openRounds } from "../components/hiring/HrInterviewSheets";
import { HrMoveMenu } from "../components/hiring/HrMoveMenu";
import { HrOfferCard } from "../components/hiring/HrOfferCard";
import { HrServiceCard } from "../components/hiring/HrServiceCard";
import { APPLICATION_VARIANTS } from "../components/hiring/HrApplicationRows";
import { CandidateFoot, CandidateSections, StageBar } from "../components/phone/hire/PhoneCandidate";
import { usePhoneFrame } from "../lib/phone-look";
import { HrConfirmDialog, HrLoadError, HR_CARD_CLASS } from "../components/people/hr-org-ui";
import { HrPageHeader } from "../components/people/ui";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Enter } from "../components/ui/enter";
import { Skeleton } from "../components/ui/skeleton";
import { toast } from "../components/ui/toaster";
import { DocumentViewer, type ViewableDocument } from "../components/ui/document-viewer";
import { readBlobRefusal, saveBlob } from "../lib/download";
import { serverMessage } from "../lib/payroll";
import { HR_HIRING_KEY, hrHiringApi, refreshRecruiting } from "../services/hr-hiring-api";
import { HR_INTERVIEWS_KEY, HR_OFFERS_KEY, hrOffersApi } from "../services/hr-offers-api";

export function HiringCandidatePage() {
  const { applicationId = "" } = useParams();
  const view = useQuery({ queryKey: [...HR_HIRING_KEY, "application", applicationId], queryFn: () => hrHiringApi.application(applicationId), retry: false });
  const a = view.data;
  return (
    <div className="grid min-w-0 gap-5">
      {!a && <HrPageHeader title="Candidate" icon={UserRound} />}
      {view.isLoading && <Skeleton className="h-96 w-full" />}
      {view.isError && <HrLoadError error={view.error} fallback="The candidate could not be loaded." onRetry={() => view.refetch()} />}
      {a && <Candidate key={a.id} a={a} />}
    </div>
  );
}

type Sheet = "reject" | "email" | "details" | "erase" | "schedule" | null;

function Candidate({ a }: Readonly<{ a: HrApplicationView }>) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [sheet, setSheet] = useState<Sheet>(null);
  const [duplicate, setDuplicate] = useState<HrApplicationView["possibleDuplicates"][number] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [evidenceProblem, setEvidenceProblem] = useState<string | null>(null);
  const phone = usePhoneFrame();
  const key = [...HR_HIRING_KEY, "application", a.id];
  // The reasons for a rejection. Only asked for by someone who may reject.
  const options = useQuery({ queryKey: [...HR_HIRING_KEY, "options"], queryFn: hrHiringApi.options, enabled: a.can.reject, retry: false });

  const interviews = useQuery({ queryKey: [...HR_INTERVIEWS_KEY, "application", a.id], queryFn: () => hrOffersApi.forApplication(a.id), retry: false });
  const offers = useQuery({ queryKey: [...HR_OFFERS_KEY, "application", a.id], queryFn: () => hrOffersApi.applicationOffers(a.id), retry: false });
  const rounds = interviews.data?.rounds ?? [];
  const canSchedule = Boolean(interviews.data?.can.schedule) && openRounds(rounds).length > 0;
  // "Round 2 of 3": the latest round that has an interview.
  const reachedRound = rounds.reduce((last, r, i) => (r.interview && r.interview.state !== "CANCELLED" ? i + 1 : last), 0);
  const roundNote = reachedRound > 0 ? `Round ${reachedRound} of ${rounds.length}` : undefined;

  const write: ApplicationWrite = async (run, done) => {
    try {
      const next = await run();
      qc.setQueryData(key, next);
      toast.success(done);
    } finally {
      refreshRecruiting(qc);
    }
  };
  const [viewing, setViewing] = useState<ViewableDocument | null>(null);
  const step = useMutation({
    mutationFn: ({ run, done }: { run: () => Promise<HrApplicationView>; done: string }) => write(run, done),
    onMutate: () => setProblem(null),
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not save. Try again."))
  });
  const other = useMutation({
    mutationFn: (run: () => Promise<void>) => run(),
    onMutate: () => setProblem(null),
    onError: (err: unknown) => setProblem(serverMessage(err, "That did not work. Try again."))
  });
  const evidence = useMutation({
    mutationFn: () => hrHiringApi.evidence(a.id),
    onMutate: () => setEvidenceProblem(null),
    onSuccess: (next) => {
      qc.setQueryData(key, next);
      refreshRecruiting(qc);
    },
    onError: (err: unknown) => setEvidenceProblem(serverMessage(err, "Could not read the résumé. Try again."))
  });

  const stages = a.job.stages;
  const at = stages.findIndex((s) => s.id === a.stageId);
  // The server says who may move; only someone who may also reject or edit may move into Hired.
  const canHire = a.can.edit;
  const targets = stages.filter((s) => s.id !== a.stageId && (canHire || s.kind !== "HIRED"));
  const mayMove = a.can.move && (a.status !== "HIRED" || canHire);
  const following = targets.find((s) => stages.indexOf(s) === at + 1);
  const moveTo = (toStageId: string) => step.mutate({ run: () => hrHiringApi.move(a.id, { fromStageId: a.stageId, toStageId }), done: "Moved" });
  const busy = step.isPending || other.isPending;

  const openResume = () => setViewing({ name: a.resume?.fileName ?? "resume", load: () => hrHiringApi.resume(a.id) });
  const exportData = () =>
    other.mutate(async () => {
      // 409 while the reader still owes feedback: the reason is inside the refused download.
      try {
        saveBlob(await hrHiringApi.exportData(a.candidateId), "candidate-data.json");
      } catch (error) {
        throw await readBlobRefusal(error);
      }
    });
  const erase = () =>
    other.mutate(async () => {
      await hrHiringApi.erase(a.candidateId);
      toast.success("Candidate erased");
      qc.removeQueries({ queryKey: key });
      refreshRecruiting(qc);
      await navigate("/app/hiring/candidates");
    });
  const merge = (duplicateId: string) =>
    other.mutate(async () => {
      await hrHiringApi.merge(a.candidateId, duplicateId);
      toast.success("Records merged");
      refreshRecruiting(qc);
    });

  const stageLine = at < 0 ? "" : `${stages[at].name} stage`;
  const cameFrom = a.referral?.by ? `Referred by ${a.referral.by.name}` : a.source.name;
  const description = [a.job.title, stageLine, cameFrom].filter(Boolean).join(" · ");
  const reject = a.can.reject && <Button variant="outline" className="min-h-[44px] text-destructive" disabled={busy} onClick={() => setSheet("reject")}>Reject</Button>;
  const rest = (
    <>
      {a.can.withdraw && <Button variant="ghost" className="min-h-[44px]" disabled={busy} onClick={() => step.mutate({ run: () => hrHiringApi.withdraw(a.id, a.stageId), done: "Marked as withdrawn" })}>They withdrew</Button>}
      {a.can.reopen && <Button variant="outline" className="min-h-[44px]" disabled={busy} onClick={() => step.mutate({ run: () => hrHiringApi.reopen(a.id), done: "Reopened" })}>Reopen</Button>}
      {a.can.email && <Button variant="outline" className="min-h-[44px]" onClick={() => setSheet("email")}>Write an email</Button>}
      {canSchedule && (
        <Button variant="outline" className="min-h-[44px]" onClick={() => setSheet("schedule")}>
          <CalendarPlus className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Schedule interview
        </Button>
      )}
    </>
  );
  const next = mayMove && following && <Button className="min-h-[44px]" disabled={busy} onClick={() => moveTo(following.id)}>{`Move to ${following.name}`}</Button>;
  const actions = (
    <div className="flex min-w-0 flex-wrap gap-2">
      {reject}
      {rest}
      {next}
    </div>
  );
  const hasRest = [a.can.withdraw, a.can.reopen, a.can.email, canSchedule].some(Boolean);

  const work = (
    <>
    {(a.evidence || a.can.readEvidence) && <HrEvidenceCard evidence={a.evidence} canRead={a.can.readEvidence} reading={evidence.isPending} problem={evidenceProblem} onRead={() => evidence.mutate()} />}
    <HrInterviewCard applicationId={a.id} candidateName={a.name} data={interviews} />
    <HrOfferCard applicationId={a.id} data={offers} />
    <HrServiceCard kind="BACKGROUND_CHECK" id={a.id} />
    </>
  );
  const answers = (
    <>
    {a.answers.length > 0 && (
      <HrCard title="Answers">
        <dl className="grid min-w-0 gap-2">
          {a.answers.map((x) => (
            <div key={x.question} className="min-w-0">
              <dt className="break-words text-xs text-muted-foreground">{x.question}</dt>
              <dd className="whitespace-pre-wrap break-words text-sm">{x.answer}</dd>
            </div>
          ))}
        </dl>
      </HrCard>
    )}
    </>
  );
  const history = (
    <>
    <HrTimelineCard
      events={a.timeline}
      source={a.source}
      canNote={a.can.note}
      saving={step.isPending}
      onNote={async (text) => {
        try {
          await step.mutateAsync({ run: () => hrHiringApi.note(a.id, text), done: "Note saved" });
          return true;
        } catch {
          return false;
        }
      }}
    />
    </>
  );
  const about = (
    <>
    <HrCard title="Details" action={a.can.edit ? <Button variant="ghost" className="min-h-[44px]" onClick={() => setSheet("details")}>Edit</Button> : undefined}>
      <dl className="grid min-w-0 grid-cols-[minmax(0,7rem)_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-sm">
        <Detail label="Email" value={a.contact?.email} />
        <Detail label="Phone" value={a.contact?.phone} />
        <Detail label="Experience" value={a.experienceYears === null ? "" : `${a.experienceYears} years`} />
        <Detail label="Now at" value={a.currentCompany} />
        <Detail label="Title" value={a.currentTitle} />
        <Detail label="Notice" value={a.noticeDays === null ? "" : `${a.noticeDays} days`} />
        <Detail label="Location" value={a.location} />
        <Detail label="Expected pay" value={a.expectedPay ?? undefined} />
      </dl>
    </HrCard>
    {a.referral && (
      <HrCard title="Referral">
        <p className="break-words text-sm">{`Referred by ${a.referral.by?.name ?? "a colleague"}. ${a.referral.relationship}`}</p>
        {a.referral.note && <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{a.referral.note}</p>}
      </HrCard>
    )}
    <DocumentViewer document={viewing} onClose={() => setViewing(null)} />
    <HrFilesCard application={a} busy={busy} onOpen={openResume} onPick={() => setProblem(null)} onReplace={(file) => step.mutate({ run: () => hrHiringApi.replaceResume(a.id, file), done: "Résumé saved" })} />
    {a.otherApplications.length > 0 && <HrOtherApplicationsCard items={a.otherApplications} />}
    {a.possibleDuplicates.length > 0 && (
      <HrCard title="Possible duplicates">
        <p className="text-xs text-muted-foreground">Same phone number, another email. Check before you merge.</p>
        <ul className="grid min-w-0 gap-2">
          {a.possibleDuplicates.map((d) => (
            <li key={d.candidateId} className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <Link to={`/app/hiring/candidates/${encodeURIComponent(d.applicationId)}`} className="focus-ring inline-flex min-h-[44px] min-w-0 items-center break-words rounded-sm text-sm text-primary underline">{d.name}</Link>
              {a.can.merge && <Button variant="outline" className="min-h-[44px]" disabled={busy} onClick={() => setDuplicate(d)}>Merge</Button>}
            </li>
          ))}
        </ul>
      </HrCard>
    )}
    </>
  );
  const privacy = (
    <>
    <HrPrivacyCard application={a} busy={busy} onExport={exportData} onErase={() => setSheet("erase")} />
    </>
  );

  return (
    <>
      <Enter>
        <HrPageHeader title={a.name} icon={UserRound} description={description} crumbLabel={a.name} actions={phone ? undefined : actions} />
      </Enter>
      {problem && <p role="alert" className="rounded-lg border border-destructive/30 px-3 py-2 text-sm text-destructive">{problem}</p>}
      <Enter as="section" delay={0.05} aria-label="Stage" className={HR_CARD_CLASS}>
        {phone && <StageBar stages={stages} current={a.status === "HIRED" ? stages.length : at} note={roundNote} />}
        {!phone && <HrStageSteps stages={stages} current={a.status === "HIRED" ? stages.length : at} events={a.timeline} interviewNote={roundNote} />}
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Badge variant={APPLICATION_VARIANTS[a.status]}>{HR_APPLICATION_STATUS_LABELS[a.status]}</Badge>
          {a.waiting && <Badge variant="warning">Waiting on us</Badge>}
          <Link to={`/app/hiring/jobs/${encodeURIComponent(a.job.id)}`} className="focus-ring inline-flex min-h-[44px] items-center rounded-sm text-sm text-primary underline-offset-2 hover:underline">{`${a.job.code} · ${a.job.title}`}</Link>
          {mayMove && targets.length > 0 && (
            <HrMoveMenu name={a.name} stages={targets} busy={busy} onMove={moveTo} />
          )}
        </div>
        {a.rejection && <p className="break-words text-sm">{`Reason: ${a.rejection.reason}. Recorded by ${a.rejection.by?.name ?? "the hiring team"}.`}</p>}
        {a.status === "HIRED" && a.can.edit && offers.data?.items.every((o) => o.status !== "ACCEPTED") && (
          <p className="text-sm">
            Hired without an offer here. <Link to="/app/people/onboarding" className="text-primary underline underline-offset-2">Add them as a joiner</Link>.
          </p>
        )}
      </Enter>

      <CandidateSections phone={phone} work={work} answers={answers} history={history} about={about} privacy={privacy} />
      {phone && <CandidateFoot title={a.name} reject={reject} next={next} rest={rest} hasRest={hasRest} />}

      {sheet === "reject" && <HrRejectSheet application={a} reasons={options.data?.rejectionReasons ?? []} write={write} onClose={() => setSheet(null)} />}
      {sheet === "email" && <HrEmailSheet application={a} write={write} onClose={() => setSheet(null)} />}
      {sheet === "details" && <HrDetailsSheet application={a} write={write} onClose={() => setSheet(null)} />}
      {sheet === "schedule" && <HrInterviewSheet applicationId={a.id} candidateName={a.name} rounds={rounds} onClose={() => setSheet(null)} />}
      <HrConfirmDialog
        open={sheet === "erase"}
        title={`Erase ${a.name}?`}
        body="Their files, personal details and notes are deleted for good, for every job they applied for."
        action="Erase"
        onClose={() => setSheet(null)}
        onConfirm={() => {
          setSheet(null);
          erase();
        }}
      />
      <HrConfirmDialog
        open={duplicate !== null}
        title={`Merge ${duplicate?.name ?? ""} into ${a.name}?`}
        body="Their applications move to this record and the other record is removed. This cannot be undone."
        action="Merge"
        onClose={() => setDuplicate(null)}
        onConfirm={() => {
          if (duplicate) merge(duplicate.candidateId);
          setDuplicate(null);
        }}
      />
    </>
  );
}

function Detail({ label, value }: Readonly<{ label: string; value: string | undefined }>) {
  if (!value) return null;
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="break-words">{value}</dd>
    </>
  );
}

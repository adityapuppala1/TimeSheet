/**
 * WHAT: /app/hiring/offers/:id. One offer: its steps, terms, pay, checks, letter, approval and history. Pay and the
 * letter have their own requests and are asked for only with `can.seePay`. Every action follows a `can` flag.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleCheck, FileText, ListChecks, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router";
import {
  HR_OFFER_DECLINE_REASON_LABELS,
  HR_OFFER_EXPIRY_MAX_DAYS,
  HR_OFFER_STATUS_LABELS,
  hrOfferDeclineReasons,
  hrOfferExtendSchema,
  hrOfferRecordAnswerSchema,
  permissions,
  type HrOfferAction,
  type HrOfferCheck,
  type HrOfferDeclineReason,
  type HrOfferEventKind,
  type HrOfferLetterView,
  type HrOfferPayView,
  type HrOfferView
} from "@timesheet/shared";
import { payText } from "../lib/hr-pay-text";
import { HrCard } from "../components/hiring/HrCandidateCards";
import { HrProblem } from "../components/hiring/HrConflict";
import { HrLetterSheet, HrPayTable } from "../components/hiring/HrLetter";
import { HrServiceCard } from "../components/hiring/HrServiceCard";
import { HrApprovalPanel } from "../components/people/HrApprovalPanel";
import { HrConfirmDialog, HrField, HrLoadError, HrSheetForm, HR_CARD_CLASS, HR_SELECT_CLASS } from "../components/people/hr-org-ui";
import { HrPageHeader } from "../components/people/ui";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { Enter } from "../components/ui/enter";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Skeleton } from "../components/ui/skeleton";
import { Textarea } from "../components/ui/textarea";
import { toast } from "../components/ui/toaster";
import { readBlobRefusal, saveBlob } from "../lib/download";
import { EMPLOYMENT_TYPE_OPTIONS } from "../lib/employment-type";
import { expiryWord, instantDay, instantShortDay, refusalCode } from "../lib/hr-interviews";
import { fieldErrors } from "../lib/hr-organisation";
import { letterTextRefusal, OFFER_STATUS_VARIANTS, offerSteps } from "../lib/hr-offers";
import { longDay } from "../lib/hr-requisitions";
import { serverMessage } from "../lib/payroll";
import { refreshRecruiting } from "../services/hr-hiring-api";
import { HR_OFFERS_KEY, hrOffersApi } from "../services/hr-offers-api";
import { useAuthStore } from "../store/auth";
import { ActionBar, MoreActs } from "../components/phone/hire/HireActs";
import { usePhoneFrame } from "../lib/phone-look";

const braced = (name: string) => `{{${name}}}`;
const emptyValuesText = (names: string[]) => `The letter uses values that are empty: ${names.map(braced).join(", ")}.`;

export const offerKey = (id: string) => [...HR_OFFERS_KEY, "view", id] as const;

export function HiringOfferPage() {
  const { id = "" } = useParams();
  const view = useQuery({ queryKey: offerKey(id), queryFn: () => hrOffersApi.offer(id), retry: false });
  const o = view.data;
  return (
    <div className="grid min-w-0 gap-5">
      {!o && <HrPageHeader title="Offer" icon={FileText} />}
      {view.isLoading && <Skeleton className="h-96 w-full" />}
      {view.isError && <HrLoadError error={view.error} fallback="The offer could not be loaded." onRetry={() => view.refetch()} />}
      {o && <Offer key={o.id} o={o} reload={() => view.refetch()} />}
    </div>
  );
}

type Sheet = "extend" | "withdraw" | "answer" | null;

const ASK: Record<HrOfferAction, { title: string; body: string; action: string; done: string }> = {
  submit: { title: "Send for approval?", body: "The terms, pay and letter are frozen as they are now.", action: "Submit", done: "Submitted" },
  "withdraw-approval": { title: "Withdraw the approval request?", body: "The offer goes back to a draft.", action: "Withdraw request", done: "Back to draft" },
  send: { title: "Send the offer?", body: "The candidate gets an email with a private link.", action: "Send offer", done: "Offer sent" },
  resend: { title: "Send it again?", body: "A new link is emailed and the old one stops working.", action: "Send again", done: "Sent again" },
  revise: { title: "Revise this offer?", body: "A new draft is made, which needs approval again. The old link stops at once.", action: "Revise", done: "Revision started" }
};
const BUTTONS: Array<{ action: HrOfferAction; can: keyof HrOfferView["can"]; label: string; primary: boolean }> = [
  { action: "submit", can: "submit", label: "Submit", primary: true },
  { action: "send", can: "send", label: "Send offer", primary: true },
  { action: "resend", can: "resend", label: "Send again", primary: false },
  { action: "withdraw-approval", can: "withdrawApproval", label: "Withdraw approval", primary: false },
  { action: "revise", can: "revise", label: "Revise", primary: false }
];

/** Submitting where the workspace needs no approval only freezes the offer. */
const NO_APPROVAL = { title: "Mark as ready to send?", body: "The terms, pay and letter are frozen as they are now. No approval is needed.", action: "Submit", done: "Ready to send" };
const askFor = (action: HrOfferAction, approvalNeeded: boolean) => (action === "submit" && !approvalNeeded ? NO_APPROVAL : ASK[action]);

/** The server's words; a letter that cannot be printed also says what to write. */
function offerRefusal(err: unknown, fallback: string): string {
  const message = serverMessage(err, fallback);
  return refusalCode(err) === "HR_OFFER_LETTER_TEXT" ? letterTextRefusal(message).text : message;
}

function statusTag(o: HrOfferView): string {
  if (o.status === "SENT" && o.expiresSoon) return `Sent, expires ${expiryWord(o.expiresOn)}`;
  return HR_OFFER_STATUS_LABELS[o.status];
}

function Offer({ o, reload }: Readonly<{ o: HrOfferView; reload: () => Promise<unknown> }>) {
  const qc = useQueryClient();
  const [sheet, setSheet] = useState<Sheet>(null);
  const [asking, setAsking] = useState<HrOfferAction | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const phone = usePhoneFrame();
  const act = useMutation({
    mutationFn: (action: HrOfferAction) => hrOffersApi.offerAction(o.id, action, o.seen),
    onMutate: () => {
      setProblem(null);
      setStale(false);
    },
    onSuccess: (next, action) => {
      qc.setQueryData(offerKey(o.id), next);
      toast.success(askFor(action, o.approvalNeeded).done);
    },
    onError: (err: unknown) => {
      setStale(refusalCode(err) === "HR_OFFER_CHANGED");
      setProblem(offerRefusal(err, "That did not work. Try again."));
    },
    onSettled: () => refreshRecruiting(qc)
  });
  const busy = act.isPending;
  const version = o.version > 1 ? ` · Version ${o.version}` : "";
  const description = `${o.job.title} · ${o.code}${version}`;
  const status = <Badge variant={OFFER_STATUS_VARIANTS[o.status]}>{statusTag(o)}</Badge>;
  const offered = BUTTONS.filter((b) => o.can[b.can]);
  const button = (b: (typeof BUTTONS)[number]) => (
    <Button key={b.action} variant={b.primary ? "default" : "outline"} className="min-h-[44px]" disabled={busy} onClick={() => setAsking(b.action)}>{b.label}</Button>
  );
  const rest = (
    <>
      {o.can.extend && <Button variant="outline" className="min-h-[44px]" onClick={() => setSheet("extend")}>Extend expiry</Button>}
      {o.can.recordAnswer && <Button variant="outline" className="min-h-[44px]" onClick={() => setSheet("answer")}>Record the answer</Button>}
      {o.can.edit && (
        <Button asChild variant="outline" className="min-h-[44px]">
          <Link to={`/app/hiring/offers/${encodeURIComponent(o.id)}/edit`}>Edit</Link>
        </Button>
      )}
      {o.can.withdraw && <Button variant="outline" className="min-h-[44px] text-destructive" onClick={() => setSheet("withdraw")}>{o.status === "PENDING" ? "Withdraw offer" : "Withdraw"}</Button>}
    </>
  );
  const actions = (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {status}
      {rest}
      {offered.map(button)}
    </div>
  );
  const main = offered.filter((b) => b.primary);
  const others = offered.filter((b) => !b.primary);
  const hasRest = o.can.extend || o.can.recordAnswer || o.can.edit || o.can.withdraw || others.length > 0;
  return (
    <>
      <Enter>
        <HrPageHeader title={`Offer for ${o.candidateName}`} icon={FileText} description={description} crumbLabel={o.code} actions={phone ? status : actions} />
      </Enter>
      <HrProblem text={problem} onReload={stale ? () => { setProblem(null); void reload(); } : undefined} />
      <Enter delay={0.05}>
        <Steps o={o} />
      </Enter>
      <Enter delay={0.1} className="grid min-w-0 grid-cols-1 items-start gap-4 lg:grid-cols-2">
        <Left o={o} />
        <Right o={o} />
      </Enter>
      {asking && (
        <HrConfirmDialog
          open
          title={askFor(asking, o.approvalNeeded).title}
          body={askFor(asking, o.approvalNeeded).body}
          action={askFor(asking, o.approvalNeeded).action}
          onClose={() => setAsking(null)}
          onConfirm={() => {
            act.mutate(asking);
            setAsking(null);
          }}
        />
      )}
      {sheet === "extend" && <ExtendSheet o={o} onClose={() => setSheet(null)} reload={reload} />}
      {sheet === "withdraw" && <WithdrawSheet o={o} onClose={() => setSheet(null)} reload={reload} />}
      {sheet === "answer" && <AnswerSheet o={o} onClose={() => setSheet(null)} reload={reload} />}
      {phone && (hasRest || main.length > 0) && (
        <ActionBar className="">
          {hasRest && (
            <MoreActs title={o.code}>
              {rest}
              {others.map(button)}
            </MoreActs>
          )}
          {main.map(button)}
        </ActionBar>
      )}
    </>
  );
}

const LINE = { done: "border-success", current: "border-primary", upcoming: "border-border" } as const;

function Steps({ o }: Readonly<{ o: HrOfferView }>) {
  return (
    <section aria-label="Steps" className={HR_CARD_CLASS}>
      <ol aria-label="Offer steps" className="relative flex min-w-0 gap-1.5 overflow-x-auto pb-1">
        {offerSteps(o, instantShortDay).map((s) => (
          <li key={s.name} aria-current={s.state === "current" ? "step" : undefined} data-state={s.state} className={`min-w-24 flex-1 border-t-[3px] pt-2 text-xs ${LINE[s.state]}`}>
            <span className={`block break-words text-sm ${s.state === "upcoming" ? "text-muted-foreground" : "font-semibold"}`}>{s.name}</span>
            <span className="text-muted-foreground">{s.note}</span>
          </li>
        ))}
      </ol>
      {o.openedAt && <p className="text-xs text-muted-foreground">{`Link opened on ${instantDay(o.openedAt)}. That does not mean it was read.`}</p>}
      {o.status === "WITHDRAWN" && o.withdrawNote && <p className="break-words text-sm">{`Withdrawn. Note for the hiring team: ${o.withdrawNote}`}</p>}
      {o.decline && <Declined decline={o.decline} />}
      {o.recordedBy && <p className="text-sm">{`Answer recorded by ${o.recordedBy.name}.`}</p>}
      <Joiner o={o} />
    </section>
  );
}

/** A null note is one the reader may not see, which is not the same as no note. */
function Declined({ decline }: Readonly<{ decline: NonNullable<HrOfferView["decline"]> }>) {
  const why = decline.reason ? `Declined: ${HR_OFFER_DECLINE_REASON_LABELS[decline.reason]}` : "Declined";
  return (
    <>
      <p className="break-words text-sm">{[why, decline.note].filter(Boolean).join(". ")}</p>
      {decline.note === null && <p className="text-xs text-muted-foreground">Their note is hidden, because you cannot see pay.</p>}
    </>
  );
}

function Joiner({ o }: Readonly<{ o: HrOfferView }>) {
  const hr = useAuthStore((s) => Boolean(s.user?.permissions.includes(permissions.HR_VIEW)));
  if (!o.joiner) return null;
  if (!o.onboardingOn) return <p className="text-sm">The joiner was created. Switch Onboarding on to work on their joining.</p>;
  return (
    <p className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
      {hr && <Link to={`/app/people/onboarding/${encodeURIComponent(o.joiner.id)}`} className="focus-ring inline-flex min-h-[44px] items-center rounded-sm text-primary underline underline-offset-2">Open the joiner</Link>}
      {!hr && <span>The joiner was created.</span>}
      {o.joiner.positionFilled === false && <span className="text-muted-foreground">They were not put into the position: it was no longer vacant.</span>}
    </p>
  );
}

function Term({ label, value }: Readonly<{ label: string; value: string }>) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="break-words text-sm font-medium">{value}</dd>
    </div>
  );
}

function Left({ o }: Readonly<{ o: HrOfferView }>) {
  const pay = useQuery({ queryKey: [...offerKey(o.id), "pay", o.seen], queryFn: () => hrOffersApi.pay(o.id), enabled: o.can.seePay, retry: false });
  const type = EMPLOYMENT_TYPE_OPTIONS.find(([v]) => v === o.employmentType)?.[1] ?? o.employmentType;
  return (
    <div className="grid min-w-0 gap-4">
      <HrCard title="Terms">
        <dl className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
          <Term label="Designation" value={o.designation} />
          <Term label="Grade" value={o.grade?.name ?? "None"} />
          <Term label="Joining date" value={longDay(o.joiningDate)} />
          <Term label="Site" value={o.site?.name ?? "None"} />
          <Term label="Manager" value={o.manager?.name ?? "Not set"} />
          <Term label="Employment type" value={type} />
          {o.contractEndsOn && <Term label="Contract ends" value={longDay(o.contractEndsOn)} />}
          <Term label="Department" value={o.department.name} />
          {o.position && <Term label="Position" value={`${o.position.code}, ${o.position.title}`} />}
          <Term label="Last day to accept" value={longDay(o.expiresOn)} />
          <Term label="Name in the letter" value={o.letterName} />
          <Term label="Prepared by" value={o.preparedBy?.name ?? "Unknown"} />
        </dl>
      </HrCard>
      {o.can.seePay && (
        <HrCard title="Annual pay" action={<Badge variant="info">Restricted</Badge>}>
          {pay.isLoading && <Skeleton className="h-32 w-full" />}
          {pay.isError && <HrLoadError error={pay.error} fallback="The pay could not be loaded." onRetry={() => pay.refetch()} />}
          {pay.data && <Pay view={pay.data} />}
        </HrCard>
      )}
      {!o.can.seePay && <HrCard title="Annual pay"><p className="text-sm text-muted-foreground">You cannot see the pay or the letter of this offer.</p></HrCard>}
      {o.can.seePay && pay.data && <Checks o={o} checks={pay.data.checks} />}
    </div>
  );
}

function CheckLine({ check }: Readonly<{ check: HrOfferCheck }>) {
  const Icon = check.ok ? CircleCheck : TriangleAlert;
  return (
    <li className={`flex min-w-0 items-start gap-2 rounded-lg border px-3 py-2 text-sm ${check.ok ? "border-success/40 bg-success/10" : "border-warning/40 bg-warning/10"}`}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 break-words">
        <span className="sr-only">{check.ok ? "Met: " : "Warning: "}</span>
        {check.text}
      </span>
    </li>
  );
}

function Pay({ view }: Readonly<{ view: HrOfferPayView }>) {
  const basic = view.checks.filter((c) => c.kind === "BASIC_SHARE");
  return (
    <>
      <HrPayTable pay={view.pay} money={payText} />
      {view.budget && <p className="text-xs text-muted-foreground">{`Budget range: ${payText(view.budget.min, view.budget.currency)} to ${payText(view.budget.max, view.budget.currency)}`}</p>}
      {basic.length > 0 && <ul className="grid gap-2">{basic.map((c) => <CheckLine key={c.kind} check={c} />)}</ul>}
    </>
  );
}

/** Fixed rules, not AI: a failed one warns and stops nothing. */
function Checks({ o, checks }: Readonly<{ o: HrOfferView; checks: HrOfferCheck[] }>) {
  const letter = useLetter(o);
  const others = checks.filter((c) => c.kind !== "BASIC_SHARE");
  const missing = letter.data?.missing ?? [];
  return (
    <section aria-label="Offer check" className={HR_CARD_CLASS}>
      <h2 className="flex items-center gap-2 text-sm font-semibold">
        <ListChecks className="h-4 w-4 text-primary" aria-hidden="true" />
        Offer check
      </h2>
      <ul className="grid min-w-0 gap-2">
        {letter.data && <CheckLine check={{ kind: "NOTICE_PERIOD", ok: missing.length === 0, text: missing.length === 0 ? "All required letter fields are filled." : emptyValuesText(missing) }} />}
        {others.map((c) => <CheckLine key={c.kind} check={c} />)}
      </ul>
      <p className="text-xs text-muted-foreground">Compares the offer with your templates and settings.</p>
    </section>
  );
}

function useLetter(o: HrOfferView, version?: number) {
  return useQuery({ queryKey: [...offerKey(o.id), "letter", version ?? o.version, o.seen], queryFn: () => hrOffersApi.letter(o.id, version), enabled: o.can.seePay, retry: false });
}

function Right({ o }: Readonly<{ o: HrOfferView }>) {
  const qc = useQueryClient();
  // A decision changes the offer, so it is read again.
  const onSettled = () => refreshRecruiting(qc);
  return (
    <div className="grid min-w-0 gap-4">
      {o.can.seePay && <Letter o={o} />}
      {o.can.seePay && <HrServiceCard kind="E_SIGNATURE" id={o.id} />}
      <HrCard title="Approval">
        {o.approval ? <HrApprovalPanel approval={o.approval} onSettled={onSettled} /> : <p className="text-sm text-muted-foreground">{o.approvalNeeded ? "Not submitted yet." : "Offers need no approval here."}</p>}
      </HrCard>
      {o.versions.length > 0 && <Versions o={o} />}
      <HrCard title="History">
        <ol className="grid min-w-0 gap-2">
          {o.history.map((h) => (
            <li key={`${h.kind}-${h.at}`} className="min-w-0 text-sm">
              <span className="font-medium">{HISTORY[h.kind]}</span>
              <span className="block text-xs text-muted-foreground">{[instantDay(h.at), h.by?.name, `version ${h.version}`].filter(Boolean).join(" · ")}</span>
            </li>
          ))}
        </ol>
      </HrCard>
    </div>
  );
}

const HISTORY: Record<HrOfferEventKind, string> = {
  CREATED: "Prepared",
  SUBMITTED: "Submitted for approval",
  APPROVED: "Approved",
  REJECTED: "Rejected",
  SENT: "Sent",
  SENT_AGAIN: "Sent again",
  EXTENDED: "Expiry extended",
  OPENED: "Link opened",
  ACCEPTED: "Accepted",
  DECLINED: "Declined",
  EXPIRED: "Expired",
  WITHDRAWN: "Withdrawn",
  REVISED: "Revised",
  EDITED: "Changed",
  LETTER_NOT_FILED: "Accepted letter could not be filed"
};

function Letter({ o }: Readonly<{ o: HrOfferView }>) {
  const letter = useLetter(o);
  const [problem, setProblem] = useState<string | null>(null);
  const pdf = useMutation({
    mutationFn: async (version: number) => {
      try {
        saveBlob(await hrOffersApi.letterPdf(o.id, version), `${o.code}.pdf`);
      } catch (error) {
        throw await readBlobRefusal(error);
      }
    },
    onMutate: () => setProblem(null),
    onError: (err: unknown) => setProblem(offerRefusal(err, "Could not make the PDF. Try again."))
  });
  return (
    <HrCard
      title="Letter preview"
      action={o.can.edit ? (
        <Button asChild variant="outline" className="min-h-[44px]">
          <Link to={`/app/hiring/offers/${encodeURIComponent(o.id)}/edit`}>Change template</Link>
        </Button>
      ) : undefined}
    >
      {letter.isLoading && <Skeleton className="h-64 w-full" />}
      {letter.isError && <HrLoadError error={letter.error} fallback="The letter could not be loaded." onRetry={() => letter.refetch()} />}
      {letter.data && <LetterBody view={letter.data} company={o.companyName} />}
      {letter.data && (
        <>
          <p className="text-xs text-muted-foreground">Highlighted text is filled in from the offer.</p>
          {o.status !== "DRAFT" && <Button variant="outline" className="min-h-[44px] justify-self-start" disabled={pdf.isPending} onClick={() => pdf.mutate(letter.data.version)}>Download PDF</Button>}
        </>
      )}
      <HrProblem text={problem} />
    </HrCard>
  );
}

const LetterBody = ({ view, company }: Readonly<{ view: HrOfferLetterView; company: string }>) => <HrLetterSheet company={company} parts={view.parts} pay={view.pay} />;

function Versions({ o }: Readonly<{ o: HrOfferView }>) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <HrCard title="Versions">
      <ul className="grid min-w-0 gap-2">
        {o.versions.map((v) => (
          <li key={v.version} className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-sm">
            <span className="min-w-0 break-words">
              <span className="font-medium">{`Version ${v.version}: ${v.designation}`}</span>
              <span className="block text-xs text-muted-foreground">{`Submitted ${instantDay(v.submittedAt)}. Joining ${longDay(v.joiningDate)}.`}</span>
            </span>
            <span className="flex flex-wrap items-center gap-2">
              <Badge variant="muted">{HR_OFFER_STATUS_LABELS[v.outcome]}</Badge>
              {o.can.seePay && <Button variant="outline" className="min-h-[44px]" aria-label={`Read the letter of version ${v.version}`} onClick={() => setOpen(open === v.version ? null : v.version)}>{open === v.version ? "Hide" : "Read"}</Button>}
            </span>
          </li>
        ))}
      </ul>
      {open !== null && <OldLetter o={o} version={open} />}
    </HrCard>
  );
}

function OldLetter({ o, version }: Readonly<{ o: HrOfferView; version: number }>) {
  const letter = useLetter(o, version);
  if (letter.isError) return <HrLoadError error={letter.error} fallback="The letter could not be loaded." onRetry={() => letter.refetch()} />;
  if (!letter.data) return <Skeleton className="h-40 w-full" />;
  return <LetterBody view={letter.data} company={o.companyName} />;
}

/* ---------- Sheets ---------- */

interface SheetProps {
  o: HrOfferView;
  onClose: () => void;
  reload: () => Promise<unknown>;
}

/** One write from a sheet, with "Load the latest" after a conflict. */
function useOfferWrite(o: HrOfferView, onClose: () => void, done: string) {
  const qc = useQueryClient();
  const [problem, setProblem] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const save = useMutation({
    mutationFn: (run: () => Promise<HrOfferView>) => run(),
    onMutate: () => {
      setProblem(null);
      setStale(false);
    },
    onSuccess: (next) => {
      qc.setQueryData(offerKey(o.id), next);
      toast.success(done);
      onClose();
    },
    onError: (err: unknown) => {
      setStale(refusalCode(err) === "HR_OFFER_CHANGED");
      setProblem(serverMessage(err, "Could not save. Try again."));
    },
    onSettled: () => refreshRecruiting(qc)
  });
  return { save, problem, stale };
}

/** What extending does, by where the offer is: only one that went out has a link to replace. */
const EXTEND_TEXT: Partial<Record<HrOfferView["status"], string>> = {
  APPROVED: "The offer has not been sent yet, so nothing is emailed.",
  SENT: "A new link is emailed with the new date and the old one stops working.",
  EXPIRED: "The offer opens again: a new link is emailed with the new date."
};

/** An extension is later than the present last day. That it is not in the past is the server's rule: a browser clock can be wrong. */
const nextDay = (day: string) => new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10);

function ExtendSheet({ o, onClose, reload }: Readonly<SheetProps>) {
  const [expiresOn, setExpiresOn] = useState("");
  const [error, setError] = useState<string>();
  const { save, problem, stale } = useOfferWrite(o, onClose, "Expiry extended");
  const min = nextDay(o.expiresOn);
  const submit = () => {
    const parsed = hrOfferExtendSchema.safeParse({ seen: o.seen, expiresOn });
    if (!parsed.success) {
      setError("Choose a date.");
      return;
    }
    const early = parsed.data.expiresOn < min;
    setError(early ? `Choose ${longDay(min)} or later.` : undefined);
    if (!early) save.mutate(() => hrOffersApi.extend(o.id, parsed.data));
  };
  return (
    <HrSheetForm title="Extend expiry" description={EXTEND_TEXT[o.status] ?? ""} onClose={onClose} onSubmit={submit} saving={save.isPending} problem={null} action="Extend">
      <HrField label="Last day to accept" required error={error} help={`At most ${HR_OFFER_EXPIRY_MAX_DAYS} days ahead, and not after the joining date.`}>
        {(p) => <Input {...p} className="min-h-[44px]" type="date" min={min} max={o.joiningDate} value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} />}
      </HrField>
      <HrProblem text={problem} onReload={stale ? () => { onClose(); void reload(); } : undefined} />
    </HrSheetForm>
  );
}

function WithdrawSheet({ o, onClose, reload }: Readonly<SheetProps>) {
  const [note, setNote] = useState("");
  const [email, setEmail] = useState(false);
  const { save, problem, stale } = useOfferWrite(o, onClose, "Offer withdrawn");
  return (
    <HrSheetForm title={`Withdraw ${o.code}?`} description="The candidate's link stops working. This cannot be undone." onClose={onClose} saving={save.isPending} problem={null} action="Withdraw offer" onSubmit={() => save.mutate(() => hrOffersApi.withdraw(o.id, { seen: o.seen, note, emailCandidate: o.status === "SENT" && email }))}>
      <HrField label="Note" help="For the hiring team only. Never sent.">{(p) => <Textarea {...p} rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}</HrField>
      {o.status === "SENT" && (
        <div className="flex min-h-[44px] items-start gap-3">
          <Checkbox id="hr-withdraw-email" className="mt-0.5" checked={email} onCheckedChange={(v) => setEmail(v === true)} />
          <Label htmlFor="hr-withdraw-email">Email the candidate that the offer is withdrawn. It gives no reason.</Label>
        </div>
      )}
      <HrProblem text={problem} onReload={stale ? () => { onClose(); void reload(); } : undefined} />
    </HrSheetForm>
  );
}

function AnswerSheet({ o, onClose, reload }: Readonly<SheetProps>) {
  const [answer, setAnswer] = useState("");
  const [reason, setReason] = useState("");
  const [how, setHow] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const { save, problem, stale } = useOfferWrite(o, onClose, "Answer recorded");
  const submit = () => {
    const parsed = hrOfferRecordAnswerSchema.safeParse({ seen: o.seen, answer, declineReason: answer === "DECLINED" && reason ? (reason as HrOfferDeclineReason) : null, how });
    setErrors(parsed.success ? {} : fieldErrors(parsed.error.issues));
    if (parsed.success) save.mutate(() => hrOffersApi.recordAnswer(o.id, parsed.data));
  };
  return (
    <HrSheetForm title="Record the answer" description="For an answer given on paper or by phone. It does exactly what the candidate's own answer does." onClose={onClose} onSubmit={submit} saving={save.isPending} problem={null} action="Record">
      <HrField label="Answer" required error={errors.answer}>
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={answer} onChange={(e) => setAnswer(e.target.value)}>
            <option value="">Choose</option>
            <option value="ACCEPTED">Accepted</option>
            <option value="DECLINED">Declined</option>
          </select>
        )}
      </HrField>
      {answer === "DECLINED" && (
        <HrField label="Reason" error={errors.declineReason}>
          {(p) => (
            <select {...p} className={HR_SELECT_CLASS} value={reason} onChange={(e) => setReason(e.target.value)}>
              <option value="">Not given</option>
              {hrOfferDeclineReasons.map((r) => <option key={r} value={r}>{HR_OFFER_DECLINE_REASON_LABELS[r]}</option>)}
            </select>
          )}
        </HrField>
      )}
      <HrField label="How did they tell you?" required error={errors.how} help="For example a signed letter.">{(p) => <Textarea {...p} rows={2} maxLength={500} value={how} onChange={(e) => setHow(e.target.value)} />}</HrField>
      <HrProblem text={problem} onReload={stale ? () => { onClose(); void reload(); } : undefined} />
    </HrSheetForm>
  );
}

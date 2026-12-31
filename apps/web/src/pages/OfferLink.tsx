/**
 * WHAT: /offer#<token>. The candidate's private offer page. No account and no session, so it lives outside /app and
 * follows the careers page's look. The token is read from after the "#", removed from the address at once and sent in a
 * header. Only this tab keeps it (so a reload works), until the offer is answered or the link is dead.
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import { CircleCheck, Download } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import {
  HR_OFFER_DECLINE_REASON_LABELS,
  HR_OFFER_TOKEN_PATTERN,
  hrOfferDeclineReasons,
  hrPayTotal,
  hrPublicOfferAcceptSchema,
  hrPublicOfferDeclineSchema,
  type HrOfferDeclineReason,
  type HrPublicOffer
} from "@timesheet/shared";
import { payText } from "../lib/hr-pay-text";
import { HrLetterSheet } from "../components/hiring/HrLetter";
import { HrConfirmDialog, HrField, HR_CARD_CLASS, HR_SELECT_CLASS } from "../components/people/hr-org-ui";
import { revealProps } from "../components/people/ui";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Skeleton } from "../components/ui/skeleton";
import { Textarea } from "../components/ui/textarea";
import { ACCENT_TEXT_CLASS, accentScope } from "../lib/careers-accent";
import { readBlobRefusal, saveBlob } from "../lib/download";
import { fieldErrors } from "../lib/hr-organisation";
import { instantDay } from "../lib/hr-interviews";
import { longDay } from "../lib/hr-requisitions";
import { serverMessage } from "../lib/payroll";
import { runInBackground } from "../lib/run-in-background";
import { brandingLogoUrl } from "../services/api";
import { careersApi } from "../services/careers-api";
import { offerLinkApi } from "../services/offer-link-api";

const GONE = "This offer link no longer works. Ask the person who sent it for a new one.";
const NO_TOKEN = "Open this page from the link in the email we sent you.";
const TOKEN_KEY = "offer-link-token";

/** Storage can be switched off; the page then works until it is reloaded. */
function tabToken(write?: string | null): string {
  try {
    if (write === null) sessionStorage.removeItem(TOKEN_KEY);
    else if (write !== undefined) sessionStorage.setItem(TOKEN_KEY, write);
    return sessionStorage.getItem(TOKEN_KEY) ?? "";
  } catch {
    return "";
  }
}

function useOfferToken(): string {
  const { hash, pathname } = useLocation();
  const navigate = useNavigate();
  const [token, setToken] = useState(() => hash.slice(1) || tabToken());
  if (hash.length > 1 && hash.slice(1) !== token) setToken(hash.slice(1));
  useEffect(() => {
    if (!hash) return;
    if (HR_OFFER_TOKEN_PATTERN.test(hash.slice(1))) tabToken(hash.slice(1));
    // Replaces the history entry, so the address bar and history never keep the token.
    runInBackground(Promise.resolve(navigate(pathname, { replace: true })));
  }, [hash, pathname, navigate]);
  return token;
}

const status = (error: unknown) => (error as { response?: { status?: number } } | null)?.response?.status;
const refusal = (error: unknown) => {
  if (status(error) === 404) return GONE;
  if (status(error) === 429) return "Too many tries just now. Wait a few minutes, then try again.";
  return serverMessage(error, "That did not go through. Try again.");
};

function Shell({ company, accent, children }: Readonly<{ company?: string; accent?: string | null; children: ReactNode }>) {
  const branding = useQuery({ queryKey: ["careers", "branding"], queryFn: careersApi.branding, retry: false, staleTime: Infinity });
  const logo = brandingLogoUrl(branding.data);
  const name = branding.data?.displayName?.trim() || company?.trim() || branding.data?.workspaceName?.trim() || "Your offer";
  const scope = accentScope(accent);
  return (
    <main className={`min-h-screen bg-background text-foreground ${scope.className}`} style={scope.style}>
      <div className="mx-auto grid w-full max-w-2xl grid-cols-1 gap-5 p-4 sm:p-6">
        <header className="flex min-w-0 items-center gap-3 border-b border-border pb-3">
          {logo ? (
            <img src={logo} alt="" className="h-9 w-9 rounded-md object-contain" />
          ) : (
            <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-primary font-bold text-primary-foreground">{Array.from(name)[0].toUpperCase()}</span>
          )}
          <b className="min-w-0 flex-1 break-words">{name}</b>
        </header>
        {children}
      </div>
    </main>
  );
}

export function OfferLinkPage() {
  const token = useOfferToken();
  const usable = HR_OFFER_TOKEN_PATTERN.test(token);
  const offer = useQuery({ queryKey: ["offer-link", token], queryFn: () => offerLinkApi.get(token), enabled: usable, retry: false, refetchOnWindowFocus: false });
  const gone = !usable || status(offer.error) === 404;
  const data = offer.data;
  const over = (token !== "" && gone) || (data !== undefined && data.state !== "OPEN");
  useEffect(() => {
    if (over) tabToken(null);
  }, [over]);
  return (
    <Shell company={data?.company} accent={data?.accent}>
      {offer.isLoading && <Skeleton className="h-96 w-full" />}
      {gone && <div className={HR_CARD_CLASS}><p role="alert" className="text-sm">{token ? GONE : NO_TOKEN}</p></div>}
      {!gone && offer.isError && !data && (
        <div className={HR_CARD_CLASS}>
          <p role="alert" className="text-sm">{refusal(offer.error)}</p>
          <Button variant="outline" className="min-h-[44px] justify-self-start" onClick={() => offer.refetch()}>Try again</Button>
        </div>
      )}
      {!gone && data && <Offer token={token} o={data} reload={() => offer.refetch()} />}
    </Shell>
  );
}

function Offer({ token, o, reload }: Readonly<{ token: string; o: HrPublicOffer; reload: () => Promise<unknown> }>) {
  const [problem, setProblem] = useState<string | null>(null);
  const pdf = useMutation({
    mutationFn: async () => {
      try {
        saveBlob(await offerLinkApi.letterPdf(token), `${o.code}.pdf`);
      } catch (error) {
        throw await readBlobRefusal(error);
      }
    },
    onMutate: () => setProblem(null),
    onError: (err: unknown) => setProblem(refusal(err))
  });
  const onDay = o.answeredAt ? ` on ${instantDay(o.answeredAt)}` : "";
  return (
    <>
      <div {...revealProps(0, "grid min-w-0 gap-1")}>
        <h1 className="break-words text-2xl font-bold">{`Your offer: ${o.designation}`}</h1>
        <p className="break-words text-sm text-muted-foreground">{`${o.letterName} · ${o.code}`}</p>
      </div>
      {o.state === "ACCEPTED" && (
        <p role="status" className="flex items-start gap-2 rounded-xl border border-success/40 bg-success/10 p-3 text-sm">
          <CircleCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          {`You accepted this offer${onDay}. We will write to you about what happens next.`}
        </p>
      )}
      {o.state === "DECLINED" && <p role="status" className="rounded-xl border border-border bg-muted/30 p-3 text-sm">{`You declined this offer${onDay}. Thank you for telling us.`}</p>}
      <div {...revealProps(1, "min-w-0")}>
        <dl className={`${HR_CARD_CLASS} sm:grid-cols-3`}>
          <Fact label="Joining date" value={longDay(o.joiningDate)} />
          <Fact label="Total pay for the year" value={payText(hrPayTotal(o.pay), o.pay.currency)} />
          {o.state === "OPEN" && <Fact label={o.extended ? "Last day to accept (extended)" : "Last day to accept"} value={longDay(o.expiresOn)} />}
        </dl>
      </div>
      <div {...revealProps(2, "grid min-w-0 gap-2")}>
        <HrLetterSheet company={o.company} parts={o.parts} pay={o.pay} accentClass={ACCENT_TEXT_CLASS} plain />
        {o.extended && <p className="text-sm">{`The last day to accept is now ${longDay(o.expiresOn)}. This counts even where the letter shows an earlier date.`}</p>}
        <Button variant="outline" className="min-h-[44px] justify-self-start" disabled={pdf.isPending} onClick={() => pdf.mutate()}>
          <Download className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Download the letter
        </Button>
        {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
      </div>
      {o.state === "OPEN" && <Answer token={token} reload={reload} />}
    </>
  );
}

function Fact({ label, value }: Readonly<{ label: string; value: string }>) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="break-words text-sm font-semibold">{value}</dd>
    </div>
  );
}

function Answer({ token, reload }: Readonly<{ token: string; reload: () => Promise<unknown> }>) {
  const [name, setName] = useState("");
  const [agree, setAgree] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const send = useMutation({
    mutationFn: (run: () => Promise<void>) => run(),
    onMutate: () => setProblem(null),
    onSuccess: () => reload(),
    onError: (err: unknown) => {
      const code = (err as { response?: { data?: { code?: string } } })?.response?.data?.code;
      // The same code answers a form the server could not read, which declining has no name field for.
      if (code === "HR_OFFER_NAME" && !declining) setErrors({ name: serverMessage(err, "Type your name as it appears in the letter.") });
      else setProblem(refusal(err));
      // Answered elsewhere, or no longer open: show what is there now.
      if (code === "HR_OFFER_ANSWERED" || status(err) === 404) void reload();
    }
  });
  const accept = () => {
    const parsed = hrPublicOfferAcceptSchema.safeParse({ name, agree });
    setErrors(parsed.success ? {} : fieldErrors(parsed.error.issues));
    if (parsed.success) send.mutate(() => offerLinkApi.accept(token, parsed.data));
  };
  const decline = () => {
    const parsed = hrPublicOfferDeclineSchema.safeParse({ reason: reason ? (reason as HrOfferDeclineReason) : null, note });
    setErrors(parsed.success ? {} : fieldErrors(parsed.error.issues));
    if (parsed.success) setConfirming(true);
  };
  return (
    <section aria-label="Your answer" className={HR_CARD_CLASS}>
      <h2 className="text-base font-semibold">{declining ? "Decline this offer" : "Accept this offer"}</h2>
      {!declining && (
        <form noValidate className="grid min-w-0 gap-3" onSubmit={(e) => { e.preventDefault(); accept(); }}>
          <HrField label="Type your full name" required error={errors.name} help="As it appears in the letter.">{(p) => <Input {...p} className="min-h-[44px]" autoComplete="name" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />}</HrField>
          <div className="grid gap-1">
            <div className="flex min-h-[44px] items-center gap-3">
              <Checkbox id="offer-agree" checked={agree} aria-invalid={errors.agree ? true : undefined} onCheckedChange={(v) => setAgree(v === true)} />
              <Label htmlFor="offer-agree">I accept this offer</Label>
            </div>
            {errors.agree && <p role="alert" className="text-sm text-destructive">{errors.agree}</p>}
          </div>
          <Button type="submit" className="min-h-[44px]" disabled={send.isPending}>{send.isPending ? "Sending..." : "Accept offer"}</Button>
        </form>
      )}
      {declining && (
        <form noValidate className="grid min-w-0 gap-3" onSubmit={(e) => { e.preventDefault(); decline(); }}>
          <HrField label="Reason" help="Optional.">
            {(p) => (
              <select {...p} className={HR_SELECT_CLASS} value={reason} onChange={(e) => setReason(e.target.value)}>
                <option value="">Prefer not to say</option>
                {hrOfferDeclineReasons.map((r) => <option key={r} value={r}>{HR_OFFER_DECLINE_REASON_LABELS[r]}</option>)}
              </select>
            )}
          </HrField>
          <HrField label="Anything you want to add" error={errors.note} help="Optional.">{(p) => <Textarea {...p} rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}</HrField>
          <Button type="submit" variant="outline" className="min-h-[44px] text-destructive" disabled={send.isPending}>Decline offer</Button>
        </form>
      )}
      {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
      <Button type="button" variant="ghost" className="min-h-[44px] justify-self-start" onClick={() => { setDeclining(!declining); setErrors({}); setProblem(null); }}>
        {declining ? "Back to accepting" : "I want to decline"}
      </Button>
      <HrConfirmDialog
        open={confirming}
        title="Decline this offer?"
        body="You cannot change your answer afterwards."
        action="Decline"
        onClose={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          send.mutate(() => offerLinkApi.decline(token, { reason: reason ? (reason as HrOfferDeclineReason) : null, note: note.trim() }));
        }}
      />
    </section>
  );
}

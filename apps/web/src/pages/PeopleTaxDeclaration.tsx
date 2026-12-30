/**
 * /app/people/salary/declarations/:id: one person's claims beside their proofs, decided one line at a time. What may be
 * decided comes from the server. No pay, result or tax is shown.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, FileCheck2 } from "lucide-react";
import { useRef, useState } from "react";
import { Link, useParams } from "react-router";
import { HR_SALARY_TAX_REGIME_LABELS, hrSalaryDeclarationDecideSchema, type HrSalaryClaimView, type HrSalaryDeclarationDecision, type HrSalaryDeclarationView, type HrSalaryPreviousLeaving, type HrSalaryPreviousView } from "@timesheet/shared";
import { NoteBox, PersonHeader, WorkCard } from "../components/exit-work/exit-ui";
import { errorStatus, useHrWrite } from "../components/joining/use-hr-write";
import { PayNotFound, Restricted } from "../components/pay/pay-ui";
import { HrField, HrLoadError, HrSheetForm } from "../components/people/hr-org-ui";
import { HrPageHeader } from "../components/people/ui";
import { SalaryGate } from "../components/salary/SalaryGate";
import { Problem, ReasonSheet, TrialNote } from "../components/salary/salary-ui";
import { DeskGate } from "../components/salary/tax/DeskGate";
import { LeavingList } from "../components/salary/tax/LeavingList";
import { ProofFiles } from "../components/salary/tax/ProofFiles";
import { isClaim, lineName, TaxLineCard } from "../components/salary/tax/TaxLineCard";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Skeleton } from "../components/ui/skeleton";
import { Textarea } from "../components/ui/textarea";
import { dayName, inr } from "../lib/hr-salary";
import { amountSent, daysText, PROOF_READING_TEXT, replacementIds, taxYearName } from "../lib/hr-salary-tax";
import { SALARY_QUERY } from "../services/hr-salary-api";
import { TAX_DESK_KEY, hrSalaryTaxApi } from "../services/hr-salary-tax-api";

type Line = HrSalaryClaimView | HrSalaryPreviousView;
type Asking = null | { kind: "PART" | "CONFIRM"; line: HrSalaryClaimView } | { kind: "REFUSE"; line: Line; wish?: "removal" | "change" };

export const PeopleTaxDeclarationPage = () => <SalaryGate><DeskGate><Declaration /></DeskGate></SalaryGate>;

function Declaration() {
  const { id = "" } = useParams();
  // Asked once per visit: every answer is recorded as an opening.
  const q = useQuery({ queryKey: [...TAX_DESK_KEY, "one", id], queryFn: () => hrSalaryTaxApi.declaration(id), ...SALARY_QUERY, staleTime: Infinity, refetchOnReconnect: false });
  if (errorStatus(q.error) === 404 || errorStatus(q.error) === 403) return <PayNotFound />;
  return (
    <div className="grid min-w-0 gap-4">
      <Button asChild variant="ghost" className="min-h-[44px] justify-self-start px-2">
        <Link to="/app/people/salary/declarations"><ArrowLeft className="h-4 w-4" aria-hidden="true" />All tax declarations</Link>
      </Button>
      {q.isLoading && <Skeleton className="h-64 w-full" aria-busy="true" aria-label="Loading the declaration" />}
      {!q.isLoading && !q.data && <HrLoadError error={q.error} fallback="The declaration could not be loaded." onRetry={() => q.refetch()} />}
      {q.data && <View view={q.data} reload={() => q.refetch()} />}
    </div>
  );
}

function View({ view, reload }: Readonly<{ view: HrSalaryDeclarationView; reload: () => Promise<unknown> }>) {
  const qc = useQueryClient();
  const write = useHrWrite<HrSalaryDeclarationView>("The decision could not be saved.");
  const [asking, setAsking] = useState<Asking>(null);
  const [at, setAt] = useState("");
  const [saved, setSaved] = useState("");
  const claimsRef = useRef<HTMLDivElement>(null);
  const employersRef = useRef<HTMLDivElement>(null);
  const name = view.person?.name ?? "Former user";
  const chosen = view.chosenOn ? `chosen on ${dayName(view.chosenOn)}` : "nothing chosen";
  const close = () => {
    write.clear();
    setAsking(null);
  };
  const ask = (what: Asking) => {
    write.clear();
    setAsking(what);
  };
  const decide = (body: HrSalaryDeclarationDecision) => {
    setAt(body.itemId);
    setSaved("");
    const list = view.claims.some((c) => c.id === body.itemId) ? claimsRef : employersRef;
    write.run(
      () =>
        hrSalaryTaxApi.decide(view.id, body).catch(async (error: unknown) => {
          // What the screen shows may no longer be true.
          await reload();
          throw error;
        }),
      (answer) => {
        qc.setQueryData([...TAX_DESK_KEY, "one", view.id], answer);
        setAsking(null);
        setSaved("Decision saved.");
        // A decision can take the line away, and the pressed button with it. After the dialog has given the focus back.
        const stays = [...answer.claims, ...answer.previous, ...answer.previousLeaving].some((line) => line.id === body.itemId);
        window.setTimeout(() => {
          if (!stays || document.activeElement === document.body) list.current?.focus();
        }, 50);
      }
    );
  };

  const replacements = replacementIds(view.previousLeaving);
  const lineCard = (line: Line, stacked = false) => {
    const label = lineName(line);
    const confirmed = isClaim(line) && line.confirmedOnly;
    const proven = line.proofs.length > 0;
    return (
      <TaxLineCard
        key={line.id}
        line={line}
        stacked={stacked}
        proofs={
          <>
            <ProofFiles label={label} proofs={line.proofs} fetchFile={(proofId) => hrSalaryTaxApi.proof(view.id, proofId)} />
            {view.can.decide && !proven && <p className="text-sm">Without a proof it can only be refused.</p>}
            {at === line.id && !asking && <Problem text={write.problem} />}
          </>
        }
        actions={
          view.can.decide && (
            <>
              {proven && !confirmed && <Button type="button" className="min-h-[44px]" aria-label={`Accept ${label}`} aria-disabled={write.pending || undefined} onClick={() => decide({ decision: "ACCEPT", seen: view.seen, itemId: line.id })}>Accept</Button>}
              {proven && isClaim(line) && !confirmed && <Button type="button" variant="outline" className="min-h-[44px]" aria-label={`Accept in part: ${label}`} onClick={() => ask({ kind: "PART", line })}>Accept in part</Button>}
              {proven && isClaim(line) && confirmed && <Button type="button" className="min-h-[44px]" aria-label={`Enter confirmed amount of ${label}`} onClick={() => ask({ kind: "CONFIRM", line })}>Enter confirmed amount</Button>}
              <Button type="button" variant="outline" className="min-h-[44px]" aria-label={`Refuse ${label}`} onClick={() => ask({ kind: "REFUSE", line, wish: replacements.has(line.id) ? "change" : undefined })}>Refuse</Button>
            </>
          )
        }
      />
    );
  };

  /** A checked line the person wants out. Where something is to replace it, only the new figures are decided. */
  const checkedCard = (line: HrSalaryPreviousLeaving) => {
    const label = `${line.employer}, checked figures`;
    return (
      <TaxLineCard
        key={line.id}
        line={line}
        label={label}
        stacked
        proofs={
          <>
            <ProofFiles label={label} proofs={line.proofs} fetchFile={(proofId) => hrSalaryTaxApi.proof(view.id, proofId)} />
            {view.can.decide && line.replacedBy && <p className="text-sm">Decide about the new figures. Accepting them replaces these.</p>}
            {at === line.id && !asking && <Problem text={write.problem} />}
          </>
        }
        actions={
          view.can.decide && !line.replacedBy && (
            <>
              <Button type="button" className="min-h-[44px]" aria-label={`Accept taking it out: ${line.employer}`} aria-disabled={write.pending || undefined} onClick={() => decide({ decision: "ACCEPT", seen: view.seen, itemId: line.id })}>Accept taking it out</Button>
              <Button type="button" variant="outline" className="min-h-[44px]" aria-label={`Refuse taking out ${line.employer}`} onClick={() => ask({ kind: "REFUSE", line, wish: "removal" })}>Refuse</Button>
            </>
          )
        }
      />
    );
  };
  const plain = view.previous.filter((p) => !replacements.has(p.id));
  const refusal = {
    removal: { description: `The line stays and counts. ${name} reads this.`, label: "Why it stays" },
    change: { description: `The new figures are removed and the checked ones stay. ${name} reads this.`, label: "Why the change is refused" },
    line: { description: `${name} reads this.`, label: "Why it doesn't count" }
  }[asking?.kind === "REFUSE" ? (asking.wish ?? "line") : "line"];

  return (
    <>
      <HrPageHeader title="Tax declaration" icon={FileCheck2} description={`Tax year ${taxYearName(view.year)}`} actions={<Restricted />} />
      <TrialNote text={view.notChecked} />
      {view.person && (
        <PersonHeader person={view.person} line={`${HR_SALARY_TAX_REGIME_LABELS[view.regime]}, ${chosen}`}>
          {view.submittedAt && <p className="text-xs text-muted-foreground">{`Last saved on ${dayName(view.submittedAt)}`}</p>}
        </PersonHeader>
      )}
      <NoteBox>
        <p>You see what this person declared and their proofs, not their pay. Every opening is recorded.</p>
        <p>If you accept something, you can't approve the salary run it counts in.</p>
        {view.previousLeaving.length > 0 && <p>If you accept taking out or changing an earlier employer, you can't approve a salary run of this tax year with this person.</p>}
        {daysText(view.lastDay, view.provenFrom).map((t) => <p key={t}>{t}</p>)}
        {view.openUntil && <p>{`Open for this person until ${dayName(view.openUntil)}.`}</p>}
        <p>{PROOF_READING_TEXT}</p>
      </NoteBox>
      {view.closedReason && <NoteBox tone="warn">{view.closedReason}</NoteBox>}
      <p className="sr-only" role="status">{saved}</p>
      <div ref={claimsRef} tabIndex={-1} className="focus-ring min-w-0 rounded-xl">
      <WorkCard title="Claims">
        {view.claims.length === 0 && <p className="text-sm text-muted-foreground">No claim.</p>}
        <ul aria-label={`Claims of ${name}`} className="grid min-w-0 gap-3">{view.claims.map((c) => lineCard(c))}</ul>
      </WorkCard>
      </div>
      <div ref={employersRef} tabIndex={-1} className="focus-ring min-w-0 rounded-xl">
      <WorkCard title="Earlier employer">
        {view.previous.length === 0 && view.previousLeaving.length === 0 && <p className="text-sm text-muted-foreground">No earlier employer.</p>}
        <ul aria-label={`Earlier employers of ${name}`} className="grid min-w-0 gap-3">{plain.map((p) => lineCard(p))}</ul>
        <LeavingList leaving={view.previousLeaving} previous={view.previous} changeTitle="The change asked for" checked={checkedCard} change={(p) => lineCard(p, true)} />
      </WorkCard>
      </div>

      {asking?.kind === "REFUSE" && <ReasonSheet title={`Refuse ${lineName(asking.line)}`} description={refusal.description} label={refusal.label} action="Refuse" saving={write.pending} problem={write.problem} onClose={close} onSubmit={(reason) => decide({ decision: "REFUSE", seen: view.seen, itemId: asking.line.id, reason })} />}
      {(asking?.kind === "PART" || asking?.kind === "CONFIRM") && <AmountSheet kind={asking.kind} line={asking.line} seen={view.seen} person={name} saving={write.pending} problem={write.problem} onClose={close} onSubmit={decide} />}
    </>
  );
}

/** A lower amount with its reason, or the amount a payroll professional has confirmed and who that was. */
function AmountSheet({ kind, line, seen, person, saving, problem, onClose, onSubmit }: Readonly<{ kind: "PART" | "CONFIRM"; line: HrSalaryClaimView; seen: number; person: string; saving: boolean; problem: string | null; onClose: () => void; onSubmit: (body: HrSalaryDeclarationDecision) => void }>) {
  const [amount, setAmount] = useState("");
  const [confirmedBy, setConfirmedBy] = useState("");
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const part = kind === "PART";
  const submit = () => {
    const common = { seen, itemId: line.id, amount: amountSent(amount), reason: reason.trim() };
    const parsed = hrSalaryDeclarationDecideSchema.safeParse(part ? { decision: "PART", ...common } : { decision: "CONFIRM", ...common, confirmedBy: confirmedBy.trim() });
    setErrors(parsed.success ? {} : Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message])));
    if (parsed.success) onSubmit(parsed.data);
  };
  return (
    <HrSheetForm title={part ? `Accept ${line.label} in part` : `Confirmed amount of ${line.label}`} description={`${person} declared ${inr(line.declared)} for the year.`} action="Save" saving={saving} problem={problem} onClose={onClose} onSubmit={submit}>
      <HrField label="Amount that counts, rupees" required error={errors.amount}>{(p) => <Input {...p} className="min-h-[44px]" inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} />}</HrField>
      {!part && <HrField label="Payroll professional who confirmed it" required error={errors.confirmedBy}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={120} autoComplete="off" value={confirmedBy} onChange={(e) => setConfirmedBy(e.target.value)} />}</HrField>}
      <HrField label={part ? "Why less counts" : "Note"} required={part} error={errors.reason} help={`${person} reads this.`}>{(p) => <Textarea {...p} rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />}</HrField>
    </HrSheetForm>
  );
}

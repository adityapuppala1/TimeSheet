/**
 * /app/my-tax: the reader's own tax year. Regime, comparison, claims, earlier employers and their proofs. The server takes the
 * person from the sign-in; nothing here names one. Every change saves one thing at once, so nothing typed is left unsaved.
 */
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Lock, Percent, Plus } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import {
  HR_SALARY_TAX_MOST,
  HR_SALARY_TAX_REGIME_LABELS,
  type HrSalaryClaimView,
  type HrSalaryMyTax,
  type HrSalaryPreviousLeaving,
  type HrSalaryPreviousView,
  type HrSalaryProofView,
  type HrSalaryTaxRegime
} from "@timesheet/shared";
import { NoteBox, WorkCard } from "../components/exit-work/exit-ui";
import { errorCode, errorStatus, useHrWrite } from "../components/joining/use-hr-write";
import { HrConfirmDialog, HrLoadError, HR_SELECT_CLASS } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader } from "../components/people/ui";
import { SalaryGate } from "../components/salary/SalaryGate";
import { Facts, Problem, TrialNote } from "../components/salary/salary-ui";
import { TaxLayout } from "../components/phone/me/TaxSteps";
import { LeavingList } from "../components/salary/tax/LeavingList";
import { ProofFiles } from "../components/salary/tax/ProofFiles";
import { TaxCompare } from "../components/salary/tax/TaxCompare";
import { isClaim, lineName, TaxLineCard } from "../components/salary/tax/TaxLineCard";
import { ClaimSheet, EmployerSheet } from "../components/salary/tax/TaxSheets";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Skeleton } from "../components/ui/skeleton";
import { dayName, inr, monthName } from "../lib/hr-salary";
import {
  CHANGE_COUNTS_TEXT,
  claimSent,
  DAYS_WHO_TEXT,
  daysText,
  employerSent,
  keepsDecision,
  offersFor,
  offerText,
  PROOF_PRIVACY_TEXT,
  replacementIds,
  RULES_WHO_TEXT,
  taxYearName,
  type ClaimInput,
  type EmployerInput
} from "../lib/hr-salary-tax";
import { HR_DOCUMENT_ACCEPT, uploadFileProblem } from "../lib/hr-documents";
import { SALARY_QUERY } from "../services/hr-salary-api";
import { MY_TAX_KEY, hrSalaryTaxApi } from "../services/hr-salary-tax-api";

type Line = HrSalaryClaimView | HrSalaryPreviousView;
type Asking =
  | null
  | { kind: "claim"; claim: HrSalaryClaimView | null }
  | { kind: "employer"; employer: HrSalaryPreviousView | null }
  | { kind: "withdraw"; line: Line }
  | { kind: "keep"; line: HrSalaryPreviousLeaving }
  | { kind: "remove"; line: Line; proof: HrSalaryProofView };

function Page({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <div className="grid min-w-0 gap-4">
      <HrPageHeader title="My tax" icon={Percent} description="Your regime, what you declare for income tax, and the proofs." />
      {children}
    </div>
  );
}

export const MyTaxPage = () => <SalaryGate><MyTaxContent /></SalaryGate>;
function MyTaxContent() {
  const [year, setYear] = useState("");
  // Asked once per visit: every answer is recorded as an opening.
  const q = useQuery({ queryKey: [...MY_TAX_KEY, year], queryFn: () => hrSalaryTaxApi.mine(year || undefined), ...SALARY_QUERY, staleTime: Infinity, refetchOnReconnect: false, placeholderData: keepPreviousData });
  if (q.isLoading) return <Page><Skeleton className="h-64 w-full" aria-busy="true" aria-label="Loading your tax page" /></Page>;
  if ([403, 404, 409].includes(errorStatus(q.error) ?? 0) && !q.data) {
    const employee = errorCode(q.error) !== "NOT_AN_EMPLOYEE";
    return (
      <Page>
        <HrEmptyState icon={Lock} title={employee ? "There is no tax page to show" : "A tax page is for employees"} description="Ask HR if you expected one." action={<Button asChild variant="outline" className="min-h-[44px]"><Link to="/app/hr-help">Ask HR</Link></Button>} />
      </Page>
    );
  }
  if (!q.data) return <Page><HrLoadError error={q.error} fallback="Your tax page could not be loaded." onRetry={() => q.refetch()} /></Page>;
  return (
    <Page>
      <MyTax page={q.data} queryYear={year} switching={q.isPlaceholderData} onYear={setYear} reload={() => q.refetch()} />
    </Page>
  );
}

function MyTax({ page, queryYear, switching, onYear, reload }: Readonly<{ page: HrSalaryMyTax; queryYear: string; switching: boolean; onYear: (year: string) => void; reload: () => Promise<unknown> }>) {
  const qc = useQueryClient();
  const yearId = useId();
  const write = useHrWrite<HrSalaryMyTax>("That did not go through. Try again.");
  const [asking, setAsking] = useState<Asking>(null);
  // The regime picked and the open comparison stand here: their places are built anew when the phone is turned.
  const [picked, setPicked] = useState<HrSalaryTaxRegime | null>(null);
  const [comparing, setComparing] = useState(false);
  const [replacing, setReplacing] = useState<{ line: Line; claims: ClaimInput[]; previous: EmployerInput[]; keeps: boolean } | null>(null);
  /** Where the last action was, so its answer shows beside it. */
  const [at, setAt] = useState("");
  const [saved, setSaved] = useState("");
  /** A line that took the place of a decided one. It has no proof yet. */
  const [fresh, setFresh] = useState("");
  const freshRef = useRef<HTMLLIElement>(null);
  const claimsRef = useRef<HTMLDivElement>(null);
  const employersRef = useRef<HTMLDivElement>(null);
  const open = page.open && !switching;
  /** What was pressed is gone afterwards: the focus goes to the list it was in, after the dialog has given it back. */
  const focusOn = (ref: { current: HTMLElement | null }) => window.setTimeout(() => ref.current?.focus(), 50);

  const run = (where: string, done: string, work: () => Promise<HrSalaryMyTax>, after?: () => void) => {
    setAt(where);
    setSaved("");
    write.run(work, (answer) => {
      qc.setQueryData([...MY_TAX_KEY, queryYear], answer);
      setAsking(null);
      setSaved(done);
      after?.();
    });
  };
  const ask = (what: Asking) => {
    write.clear();
    setAsking(what);
  };
  const close = () => {
    write.clear();
    setAsking(null);
  };
  const save = (where: string, done: string, claims: ClaimInput[], previous: EmployerInput[], after?: () => void) => run(where, done, () => hrSalaryTaxApi.save({ year: page.year, seen: page.seen, claims, previous }), after);
  /** The sheet stays open behind the question, so nothing typed is lost. The new line's id is the server's. */
  const askReplace = (line: Line, claims: ClaimInput[], previous: EmployerInput[]) => {
    const next = isClaim(line) ? claims.find((c) => c.id === line.id) : previous.find((p) => p.id === line.id);
    setReplacing({ line, claims, previous, keeps: next !== undefined && keepsDecision(line, next) });
  };
  const replace = (line: Line, claims: ClaimInput[], previous: EmployerInput[]) => {
    const before = new Set([...page.claims, ...page.previous].map((l) => l.id));
    setAt(isClaim(line) ? "claims" : "employers");
    setSaved("");
    write.run(() => hrSalaryTaxApi.save({ year: page.year, seen: page.seen, claims, previous }), (answer) => {
      qc.setQueryData([...MY_TAX_KEY, queryYear], answer);
      const made = [...answer.claims, ...answer.previous].find((l) => !before.has(l.id));
      setFresh(made?.id ?? "");
      setAsking(null);
      setSaved(made?.state === "ACCEPTED" ? "Saved as a new line. It stays accepted." : "Saved as a new line. Add its proof again.");
      focusOn(freshRef);
    });
  };
  const withdraw = (line: Line) => {
    const list = isClaim(line) ? claimsRef : employersRef;
    const waits = !isClaim(line) && line.decidedAt !== null;
    save(isClaim(line) ? "claims" : "employers", waits ? "Asked. It counts until HR has decided." : "Withdrawn.", page.claims.filter((c) => c.id !== line.id).map(claimSent), page.previous.filter((p) => p.id !== line.id).map(employerSent), () => focusOn(list));
  };

  /** Takes the wish back: the checked line is sent again as it is, without what was to replace it. */
  const keep = (line: HrSalaryPreviousLeaving) =>
    save("employers", "Kept as HR checked it.", page.claims.map(claimSent), [...page.previous.filter((p) => p.id !== line.replacedBy), line].map(employerSent), () => focusOn(employersRef));
  const replacements = replacementIds(page.previousLeaving);

  const lineCard = (line: Line, stacked = false) => {
    const name = lineName(line);
    const removable = open && line.state === "WAITING" && line.decidedAt === null;
    const addable = open && line.state !== "ACCEPTED" && line.proofs.length < HR_SALARY_TAX_MOST.proofs;
    const offer = isClaim(line) ? page.offers.find((o) => o.code === line.code) : undefined;
    return (
      <TaxLineCard
        key={line.id}
        line={line}
        stacked={stacked}
        cardRef={line.id === fresh ? freshRef : undefined}
        hint={isClaim(line) ? offerText(offer, page.regime) : null}
        proofs={
          <>
            {line.id === fresh && line.proofs.length === 0 && <p className="text-sm font-medium">{line.state === "ACCEPTED" ? "This is a new line. It stays accepted, so no new proof is needed." : "This is a new line. Add its proof again."}</p>}
            <ProofFiles label={name} proofs={line.proofs} fetchFile={hrSalaryTaxApi.myProof} removing={write.pending} onRemove={removable ? (proof) => ask({ kind: "remove", line, proof }) : undefined} />
            {addable && (
              <AddProof
                name={name}
                uploading={write.pending && at === line.id}
                onFile={(file) => run(line.id, "Proof added.", () => hrSalaryTaxApi.addProof({ year: page.year, seen: page.seen, itemId: line.id }, file))}
                onRefused={(text) => { setAt(line.id); write.clear(); write.setProblem(text); }}
              />
            )}
            {at === line.id && !asking && <Problem text={write.problem} />}
          </>
        }
        actions={
          open && (
            <>
              <Button type="button" variant="outline" className="min-h-[44px]" aria-label={`Change ${name}`} onClick={() => ask(isClaim(line) ? { kind: "claim", claim: line } : { kind: "employer", employer: line })}>Change</Button>
              <Button type="button" variant="ghost" className="min-h-[44px]" aria-label={`Withdraw ${name}`} onClick={() => ask({ kind: "withdraw", line })}>Withdraw</Button>
            </>
          )
        }
      />
    );
  };

  const checkedCard = (line: HrSalaryPreviousLeaving) => {
    const name = `${line.employer}, checked figures`;
    return (
      <TaxLineCard
        key={line.id}
        line={line}
        label={name}
        stacked
        proofs={<ProofFiles label={name} proofs={line.proofs} fetchFile={hrSalaryTaxApi.myProof} />}
        actions={open && <Button type="button" variant="outline" className="min-h-[44px]" aria-label={`Keep these figures of ${line.employer}`} aria-disabled={write.pending || undefined} onClick={() => (line.replacedBy ? ask({ kind: "keep", line }) : keep(line))}>Keep these figures</Button>}
      />
    );
  };

  const offered = offersFor(page.offers, page.regime);
  const plain = page.previous.filter((p) => !replacements.has(p.id));
  const withdrawing = asking?.kind === "withdraw" ? asking.line : null;
  const checkedEmployer = withdrawing !== null && !isClaim(withdrawing) && withdrawing.decidedAt !== null;
  let withdrawBody = "It no longer counts from the next salary run. Proofs of a line nobody has decided are deleted.";
  if (checkedEmployer) withdrawBody = "HR has checked it, so it counts until HR has decided about taking it out.";
  else if (withdrawing && replacements.has(withdrawing.id)) withdrawBody = "Your change is dropped and its proofs are deleted. The figures HR has checked are then to be taken out. To keep them, choose Keep these figures.";
  const replaceBody = () => {
    if (!replacing) return "";
    if (!isClaim(replacing.line)) return "HR has checked these figures, so they count until HR has decided about your change. Your change becomes a new line: upload its proof.";
    const stays = "This line has been checked. It leaves this page as it is, and stays on record with its decision. Your change becomes a new line";
    return replacing.keeps ? `${stays} that stays accepted, with the lower amount. No new proof is needed.` : `${stays}: it waits to be checked, and you upload its proof again.`;
  };
  const thisYear = page.year === page.years[0];
  return (
    <TaxLayout
      top={
        <>
      <TrialNote text={page.notChecked} />
      {page.years.length > 1 && (
        <div className="grid min-w-0 gap-1 sm:max-w-xs">
          <Label htmlFor={yearId}>Tax year</Label>
          <select id={yearId} className={HR_SELECT_CLASS} value={queryYear || page.years[0]} onChange={(e) => { write.clear(); setSaved(""); setComparing(false); setPicked(null); onYear(e.target.value === page.years[0] ? "" : e.target.value); }}>
            {page.years.map((y) => <option key={y} value={y}>{taxYearName(y)}</option>)}
          </select>
        </div>
      )}
      <NoteBox tone={page.open ? "info" : "warn"}>
        <p className="font-semibold">{`Tax year ${taxYearName(page.year)}`}</p>
        {page.open ? (
          <>
            {daysText(page.openUntil ?? page.lastDay, page.provenFrom).map((t) => <p key={t}>{t}</p>)}
            {page.provenFrom && <p>Upload your proofs early enough.</p>}
            <p>{CHANGE_COUNTS_TEXT}</p>
          </>
        ) : (
          <>
            <p>{page.closedReason}</p>
            {page.lastDay === null && <p>{DAYS_WHO_TEXT}</p>}
          </>
        )}
      </NoteBox>
      <p className="sr-only" role="status">{saved}</p>
      {write.conflict && (
        <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" onClick={() => { write.clear(); setAsking(null); reload().catch(() => undefined); }}>Load the latest</Button>
      )}
        </>
      }
      regime={
      <RegimeCard page={page} picked={picked} onPick={setPicked} open={open} saving={write.pending && at === "regime"} problem={at === "regime" ? write.problem : null} onSave={(regime, after) => run("regime", "Your choice is saved.", () => hrSalaryTaxApi.choose({ year: page.year, seen: page.seen, regime }), after)} />
      }
      soFar={
      <WorkCard title="Tax so far">
        {page.figures === null && <p className="break-words text-sm">{page.figuresHidden}</p>}
        {page.figures && page.figures.upTo === null && <p className="text-sm text-muted-foreground">No month of this tax year is approved yet.</p>}
        {page.figures && page.figures.upTo !== null && (
          <Facts
            label="Tax so far"
            rows={[
              { name: "Income tax taken", note: `From approved months up to ${monthName(page.figures.upTo)}, and by an earlier employer as far as it counts.`, value: inr(page.figures.taxDeducted), strong: true },
              { name: "Estimate for the whole year", note: "As the last approved month worked it out.", value: inr(page.figures.yearTax) }
            ]}
          />
        )}
      </WorkCard>
      }
      compare={page.figures !== null && thisYear && page.lastDay !== null && <TaxCompare year={page.year} version={`${page.seen}`} open={comparing} onOpen={setComparing} />}
      claims={
      <div ref={claimsRef} tabIndex={-1} className="focus-ring min-w-0 rounded-xl">
        <WorkCard title="Claims">
          <p className="text-sm text-muted-foreground">{PROOF_PRIVACY_TEXT}</p>
          {page.claims.length === 0 && <p className="text-sm">You have declared nothing.</p>}
          {page.claims.length > 0 && <ul aria-label="Your claims" className="grid min-w-0 gap-3">{page.claims.map((c) => lineCard(c))}</ul>}
          {page.offers.length === 0 && <p className="break-words text-sm">{`No claim can be declared: the legal rules for this year are not approved. ${RULES_WHO_TEXT}`}</p>}
          {page.offers.length > 0 && offered.length === 0 && <p className="break-words text-sm">{`The rules of the ${HR_SALARY_TAX_REGIME_LABELS[page.regime].toLowerCase()} name no claim.`}</p>}
          {open && offered.length > 0 && page.claims.length < HR_SALARY_TAX_MOST.claims && (
            <Button type="button" className="min-h-[44px] justify-self-start" onClick={() => ask({ kind: "claim", claim: null })}><Plus className="h-4 w-4" aria-hidden="true" />Add a claim</Button>
          )}
          {at === "claims" && !asking && <Problem text={write.problem} />}
        </WorkCard>
      </div>
      }
      employers={
      <div ref={employersRef} tabIndex={-1} className="focus-ring min-w-0 rounded-xl">
        <WorkCard title="Earlier employer">
          <p className="text-sm text-muted-foreground">If another employer paid you in this tax year, enter it so the tax is right.</p>
          {page.previous.length === 0 && page.previousLeaving.length === 0 && <p className="text-sm">No earlier employer entered.</p>}
          {plain.length > 0 && <ul aria-label="Your earlier employers" className="grid min-w-0 gap-3">{plain.map((p) => lineCard(p))}</ul>}
          <LeavingList leaving={page.previousLeaving} previous={page.previous} changeTitle="Your change, waiting for HR" checked={checkedCard} change={(p) => lineCard(p, true)} />
          {open && page.previous.length < HR_SALARY_TAX_MOST.employers && (
            <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" onClick={() => ask({ kind: "employer", employer: null })}><Plus className="h-4 w-4" aria-hidden="true" />Add an earlier employer</Button>
          )}
          {at === "employers" && !asking && <Problem text={write.problem} />}
        </WorkCard>
      </div>
      }
      dialogs={
        <>
      {asking?.kind === "claim" && <ClaimSheet page={page} claim={asking.claim} saving={write.pending} problem={write.problem} onClose={close} onSave={(claims, previous, replaces) => (replaces && asking.claim ? askReplace(asking.claim, claims, previous) : save("claims", "Claim saved.", claims, previous))} />}
      {asking?.kind === "employer" && <EmployerSheet page={page} employer={asking.employer} saving={write.pending} problem={write.problem} onClose={close} onSave={(claims, previous, replaces) => (replaces && asking.employer ? askReplace(asking.employer, claims, previous) : save("employers", "Employer saved.", claims, previous))} />}
      <HrConfirmDialog
        open={replacing !== null}
        title="Save this as a new line?"
        body={replaceBody()}
        action="Save as a new line"
        onClose={() => setReplacing(null)}
        onConfirm={() => replacing && replace(replacing.line, replacing.claims, replacing.previous)}
      />
      <HrConfirmDialog
        open={asking?.kind === "withdraw"}
        title={checkedEmployer ? "Take this employer out?" : "Withdraw this line?"}
        body={withdrawBody}
        action={checkedEmployer ? "Ask to take it out" : "Withdraw"}
        onClose={() => setAsking(null)}
        onConfirm={() => asking?.kind === "withdraw" && withdraw(asking.line)}
      />
      <HrConfirmDialog
        open={asking?.kind === "keep"}
        title="Keep the checked figures?"
        body="Your change is dropped and its proofs are deleted."
        action="Keep these figures"
        onClose={() => setAsking(null)}
        onConfirm={() => asking?.kind === "keep" && keep(asking.line)}
      />
      <HrConfirmDialog
        open={asking?.kind === "remove"}
        title="Remove this file?"
        body={asking?.kind === "remove" ? `${asking.proof.name} is deleted.` : ""}
        action="Remove"
        onClose={() => setAsking(null)}
        onConfirm={() => {
          if (asking?.kind !== "remove") return;
          const { line, proof } = asking;
          run(line.id, "Proof removed.", () => hrSalaryTaxApi.removeProof(proof.id, page.seen), () => focusOn(isClaim(line) ? claimsRef : employersRef));
        }}
      />
        </>
      }
    />
  );
}

function RegimeCard({ page, picked, onPick, open, saving, problem, onSave }: Readonly<{ page: HrSalaryMyTax; picked: HrSalaryTaxRegime | null; onPick: (regime: HrSalaryTaxRegime | null) => void; open: boolean; saving: boolean; problem: string | null; onSave: (regime: HrSalaryTaxRegime, after: () => void) => void }>) {
  const name = useId();
  const selected = picked ?? page.regime;
  const chosen = page.chosenOn ? `${HR_SALARY_TAX_REGIME_LABELS[page.regime]}, chosen on ${dayName(page.chosenOn)}.` : "You have not chosen, so the new regime applies.";
  return (
    <WorkCard title="Regime">
      <p className="break-words text-sm">{chosen}</p>
      {page.regimes.length === 0 && <p className="break-words text-sm">{`The tax rules for this year are not approved yet. ${RULES_WHO_TEXT}`}</p>}
      {page.regimes.length > 0 && (
        <form className="grid min-w-0 gap-2" onSubmit={(e) => { e.preventDefault(); if (open) onSave(selected, () => onPick(null)); }}>
          <fieldset className="grid min-w-0 gap-1" disabled={!open}>
            <legend className="mb-1 text-sm font-medium">Your regime for this tax year</legend>
            {page.regimes.map((r) => (
              <label key={r} className="flex min-h-[44px] items-center gap-3 text-sm">
                <input type="radio" className="h-5 w-5 shrink-0 accent-primary" name={name} checked={selected === r} onChange={() => onPick(r)} />
                <span>{HR_SALARY_TAX_REGIME_LABELS[r]}</span>
              </label>
            ))}
          </fieldset>
          {open && page.lastDay && <p className="text-xs text-muted-foreground">{`You can change it until ${dayName(page.openUntil ?? page.lastDay)}.`}</p>}
          {open && <Button type="submit" className="min-h-[44px] justify-self-start" aria-disabled={saving || undefined}>{saving ? "Saving…" : "Save choice"}</Button>}
        </form>
      )}
      <Problem text={problem} />
    </WorkCard>
  );
}

/** One file at a time. The server checks what it is and scans it before it is stored. */
function AddProof({ name, uploading, onFile, onRefused }: Readonly<{ name: string; uploading: boolean; onFile: (file: File) => void; onRefused: (text: string) => void }>) {
  const id = useId();
  return (
    <div className="grid min-w-0 gap-1">
      <Label htmlFor={id}>Add a proof<span className="sr-only">{` of ${name}`}</span></Label>
      <Input
        id={id}
        type="file"
        className="min-h-[44px] min-w-0"
        accept={HR_DOCUMENT_ACCEPT}
        aria-describedby={`${id}-help`}
        aria-disabled={uploading || undefined}
        onChange={(e) => {
          const file = e.target.files?.[0];
          // The same file can be chosen again after a refusal.
          e.target.value = "";
          if (!file || uploading) return;
          const wrong = uploadFileProblem(file);
          if (wrong) onRefused(wrong);
          else onFile(file);
        }}
      />
      <p id={`${id}-help`} className="text-xs text-muted-foreground">PDF, PNG, JPEG or WebP, up to 10 MB.</p>
      <p role="status" className="text-sm">{uploading ? "Uploading and checking the file for viruses…" : ""}</p>
    </div>
  );
}

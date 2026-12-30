/** /app/people/salary/setup: the set-up as a list of steps, with what is still missing. Every entry needs a second person. */
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Plus, SlidersHorizontal } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { HR_SALARY_PAGE, type HrSalaryEntryView, type HrSalaryPayLine, type HrSalaryPersonFacts, type HrSalarySetupView } from "@timesheet/shared";
import { NoteBox, Tag, WorkCard } from "../components/exit-work/exit-ui";
import { errorStatus, useHrWrite } from "../components/joining/use-hr-write";
import { PayNotFound, Restricted } from "../components/pay/pay-ui";
import { HrLoadError, HR_CARD_CLASS } from "../components/people/hr-org-ui";
import { HrPageHeader } from "../components/people/ui";
import { LeavingPayLines } from "../components/salary/leaving/SetupPayLines";
import { SalaryGate } from "../components/salary/SalaryGate";
import { SalaryPerson } from "../components/salary/SalaryPerson";
import { SetupEntryForm, type EntrySeed } from "../components/salary/SetupEntryForm";
import { Check, Problem, ReasonSheet, TrialNote } from "../components/salary/salary-ui";
import type { PickedPerson } from "../components/people/PersonPicker";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Skeleton } from "../components/ui/skeleton";
import { accountsStart, type AccountsDraft } from "../components/salary/files/AccountsFields";
import { accountsStep, blankPerson, classText, dayName, ENTRY_STATE_LABELS, entryLines, entryTitle, missingPolicies, monthName, people, refusedOfMine, setupSteps, stateName, type SetupStep } from "../lib/hr-salary";
import { useSalaryAccess, useSalaryRules } from "../lib/use-hr-salary";
import { HR_SALARY_KEY, SALARY_QUERY, hrSalaryApi } from "../services/hr-salary-api";
import { useAuthStore } from "../store/auth";
import { Pager } from "./ExitWork";

export const PeopleSalarySetupPage = () => <SalaryGate><PeopleSalarySetupContent /></SalaryGate>;
function PeopleSalarySetupContent() {
  const access = useSalaryAccess();
  const may = access.data?.setup === true;
  const [month, setMonth] = useState("");
  const q = useQuery({ queryKey: [...HR_SALARY_KEY, "setup", month], queryFn: () => hrSalaryApi.setup(month ? { month } : {}), enabled: may, ...SALARY_QUERY });
  if ((access.data && !may) || errorStatus(q.error) === 404 || errorStatus(q.error) === 403) return <PayNotFound />;
  if (access.isError) return <HrLoadError error={access.error} fallback="The page could not be loaded." onRetry={() => access.refetch()} />;
  if (q.data) return <Setup view={q.data} onMonth={setMonth} />;
  if (q.isError) return <HrLoadError error={q.error} fallback="The set-up could not be loaded." onRetry={() => q.refetch()} />;
  return <Skeleton className="h-64 w-full" aria-busy="true" aria-label="Loading the set-up" />;
}

const ENTRY_TONE = { APPROVED: "success", WAITING: "info", REJECTED: "muted", WITHDRAWN: "muted", REPLACED: "muted" } as const;
const RULE_TAG = { APPROVED: { tone: "success", label: "Approved" }, DRAFT: { tone: "warning", label: "Draft, not used" }, WITHDRAWN: { tone: "destructive", label: "Withdrawn" } } as const;
const untilText = (to: string | null) => (to ? " to " + dayName(to) : "");
const refusedText = (e: HrSalaryEntryView, mine: boolean) => [e.note ? `Why it was rejected: ${e.note}` : "Rejected without a reason.", mine ? "Enter it again with the right values." : ""].filter(Boolean).join(" ");
const STEP_TAG = { DONE: { tone: "success", label: "Entered" }, TODO: { tone: "warning", label: "To do" }, WAITING: { tone: "info", label: "Waiting for a second person" }, OPTIONAL: { tone: "muted", label: "Optional" } } as const;

function Setup({ view, onMonth }: Readonly<{ view: HrSalarySetupView; onMonth: (m: string) => void }>) {
  const qc = useQueryClient();
  const [adding, setAdding] = useState<EntrySeed | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [rejecting, setRejecting] = useState(false);
  const write = useHrWrite("That did not go through. Try again.");
  const lines = useQuery({ queryKey: [...HR_SALARY_KEY, "pay-lines", view.month], queryFn: () => hrSalaryApi.payLines(view.month), ...SALARY_QUERY });
  const payLines = lines.data?.items ?? [];
  const again = () => {
    qc.invalidateQueries({ queryKey: HR_SALARY_KEY }).catch(() => undefined);
  };
  /** The button that was pressed may go with the answer, so the focus goes to the step it belongs to, which stays. */
  const done = (kind: HrSalaryEntryView["kind"] | undefined) => {
    setAdding(null);
    setRejecting(false);
    setChosen([]);
    again();
    window.setTimeout(() => document.querySelector<HTMLElement>(`[data-setup-kind="${kind}"]`)?.focus(), 60);
  };
  const kindOf = (id: string) => view.entries.find((e) => e.id === id)?.kind;
  const decide = (decision: "APPROVE" | "REJECT", note: string) => write.run(() => hrSalaryApi.decide(chosen, decision, note), () => done(kindOf(chosen[0])));
  const decidable = view.entries.filter((e) => e.can.decide);
  const steps = setupSteps(view);
  const missing = missingPolicies(view.entries, view.month);
  const toggle = (id: string, on: boolean) => setChosen((now) => (on ? [...now, id] : now.filter((x) => x !== id)));
  const withdraw = (id: string) => write.run(() => hrSalaryApi.withdraw(id), () => done(kindOf(id)));
  const open = (seed: EntrySeed) => {
    write.clear();
    setAdding(seed);
  };
  return (
    <div className="grid min-w-0 gap-4">
      <Button asChild variant="ghost" className="min-h-[44px] justify-self-start px-2">
        <Link to="/app/people/salary"><ArrowLeft className="h-4 w-4" aria-hidden="true" />Salary runs</Link>
      </Button>
      <HrPageHeader title="Salary set-up" icon={SlidersHorizontal} description="Dated entries. One person enters, another approves, and nothing is edited afterwards." actions={<Restricted />} />
      <TrialNote text={view.notChecked} />
      <div className="grid min-w-0 gap-1 justify-self-start">
        <label htmlFor="setup-month" className="text-sm font-medium">What a run of this month needs</label>
        <Input id="setup-month" type="month" className="min-h-[44px]" value={view.month} onChange={(e) => onMonth(e.target.value)} />
      </div>
      <Problem text={view.legal} />
      {view.legalStates.map((t) => <NoteBox key={t} tone="warn">{t}</NoteBox>)}
      {view.setupHint && <NoteBox>{view.setupHint}</NoteBox>}
      {view.missing.length > 0 && (
        <NoteBox tone="warn" role="status">
          <span className="font-semibold">{`Still missing for ${monthName(view.month)}:`}</span>
          <ul aria-label="Still missing" className="list-disc pl-5">{view.missing.map((m) => <li key={m} className="break-words">{m}</li>)}</ul>
        </NoteBox>
      )}
      <ol aria-label="Steps of the set-up" className="grid min-w-0 gap-2 sm:grid-cols-2 lg:grid-cols-5">
        {steps.map((s, i) => (
          <li key={s.id} className={HR_CARD_CLASS}>
            <a href={`#setup-${s.id}`} className="focus-ring flex min-h-[44px] items-center rounded text-sm font-semibold underline-offset-4 hover:underline">{`${i + 1}. ${s.title}`}</a>
            <span><Tag tone={STEP_TAG[s.state].tone}>{STEP_TAG[s.state].label}</Tag></span>
            <p className="break-words text-xs text-muted-foreground">{s.detail}</p>
          </li>
        ))}
      </ol>

      <Problem text={adding || rejecting ? null : write.problem} />
      {decidable.length > 0 && (
        <div className="sticky top-16 z-20 flex min-w-0 flex-wrap items-center gap-2 rounded-xl border border-border bg-card p-3 shadow-md">
          <p className="min-w-0 flex-1 text-sm">{`${chosen.length} of ${decidable.length} chosen. Read each one before approving.`}</p>
          <Button variant="outline" className="min-h-[44px]" onClick={() => setChosen(chosen.length === decidable.length ? [] : decidable.map((e) => e.id))}>{chosen.length === decidable.length ? "Choose none" : "Choose all"}</Button>
          <Button className="min-h-[44px]" disabled={chosen.length === 0 || write.pending} onClick={() => decide("APPROVE", "")}>Approve chosen</Button>
          <Button variant="outline" className="min-h-[44px]" disabled={chosen.length === 0} onClick={() => { write.clear(); setRejecting(true); }}>Reject chosen</Button>
        </div>
      )}

      {steps.map((step) => (
        <StepSection key={step.id} step={step} entries={view.entries.filter((e) => e.kind === step.kind)} chosen={chosen} onToggle={toggle} onWithdraw={withdraw} saving={write.pending}>
          {step.kind === "POLICY" && (
            <div className="flex flex-wrap gap-2">
              <Button className="min-h-[44px]" onClick={() => open({ kind: "POLICY", policy: missing[0] })}><Plus className="h-4 w-4" aria-hidden="true" />{missing.length > 0 ? "Enter a missing rule" : "Enter a new rule"}</Button>
            </div>
          )}
          {(step.kind === "PART" || step.kind === "SITE" || step.kind === "REGISTRATION") && (
            <Button className="min-h-[44px] justify-self-start" onClick={() => open({ kind: step.kind })}><Plus className="h-4 w-4" aria-hidden="true" />{{ PART: "Give a pay line its class", SITE: "Set the state of a site", REGISTRATION: "Enter a number", POLICY: "", PERSON: "" }[step.kind]}</Button>
          )}
          {step.kind === "PART" && <PayLines month={view.month} lines={payLines} onAdd={(label) => open({ kind: "PART", label })} />}
          {step.kind === "PART" && <LeavingPayLines entries={view.entries} month={view.month} onAdd={(label) => open({ kind: "PART", label })} />}
          {step.kind === "PERSON" && <PeopleStep view={view} onAdd={open} />}
        </StepSection>
      ))}

      <StepSection step={accountsStep(view.entries, view.month)} entries={view.entries.filter((e) => e.kind === "ACCOUNTS")} chosen={chosen} onToggle={toggle} onWithdraw={withdraw} saving={write.pending}>
        <p className="text-sm text-muted-foreground">The accounting journal books each amount on one of your accounts. Without them the journal can't be made; a salary run does not need them.</p>
        <Button variant="outline" className="min-h-[44px] justify-self-start" onClick={() => open({ kind: "ACCOUNTS", accounts: latestAccounts(view.entries) })}><Plus className="h-4 w-4" aria-hidden="true" />Enter the accounts</Button>
      </StepSection>

      <Rules />

      {adding && <SetupEntryForm seed={adding} month={view.month} payLines={payLines} saving={write.pending} problem={write.problem} onClose={() => { write.clear(); setAdding(null); }} onSave={(entry) => write.run(() => hrSalaryApi.propose([entry]), () => done(entry.kind))} />}
      {rejecting && <ReasonSheet title="Reject the chosen entries" label="Why they are not right" action="Reject" saving={write.pending} problem={write.problem} onClose={() => setRejecting(false)} onSubmit={(note) => decide("REJECT", note)} />}
    </div>
  );
}

/** What the form starts with: the newest accounts that count or wait. */
const latestAccounts = (entries: readonly HrSalaryEntryView[]): AccountsDraft =>
  accountsStart(entries.filter((e) => e.kind === "ACCOUNTS" && (e.state === "APPROVED" || e.state === "WAITING")).sort((a, b) => b.proposedAt.localeCompare(a.proposedAt))[0]?.values as AccountsDraft | undefined);

function StepSection({ step, entries, chosen, onToggle, onWithdraw, saving, children }: Readonly<{ step: SetupStep; entries: HrSalaryEntryView[]; chosen: string[]; onToggle: (id: string, on: boolean) => void; onWithdraw: (id: string) => void; saving: boolean; children: React.ReactNode }>) {
  const [older, setOlder] = useState(false);
  const self = useAuthStore((s) => s.user?.id);
  const refused = refusedOfMine(entries, self);
  const live = [...refused, ...entries.filter((e) => e.state === "WAITING" || e.state === "APPROVED")];
  const past = entries.filter((e) => !live.includes(e));
  const rows = older ? [...live, ...past] : live;
  return (
    <div id={`setup-${step.id}`} data-setup-kind={step.kind} role="group" aria-label={step.title} tabIndex={-1} className="focus-ring min-w-0 scroll-mt-32 rounded-xl">
      <WorkCard title={step.title} badge={<Tag tone={STEP_TAG[step.state].tone}>{STEP_TAG[step.state].label}</Tag>}>
        {children}
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{step.kind === "PERSON" ? "No entry of a person waits." : "Nothing entered yet."}</p>
        ) : (
          <ul aria-label={`Entries: ${step.title}`} className="grid min-w-0 divide-y divide-border">
            {rows.map((e) => (
              <li key={e.id} className="grid min-w-0 gap-1 py-3">
                <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                  <p className="min-w-0 break-words text-sm font-medium">{`${entryTitle(e)}, from ${monthName(e.fromMonth)}`}</p>
                  <Tag tone={ENTRY_TONE[e.state]}>{ENTRY_STATE_LABELS[e.state]}</Tag>
                </div>
                {entryLines(e).map((line) => <p key={line} className="break-words text-sm">{line}</p>)}
                <p className="break-words text-xs text-muted-foreground">
                  {`Entered by ${e.proposedBy?.name ?? "somebody"} on ${dayName(e.proposedAt)}`}
                  {e.decidedBy && e.decidedAt ? `; decided by ${e.decidedBy.name} on ${dayName(e.decidedAt)}` : ""}
                  {e.note && e.state !== "REJECTED" ? `. ${e.note}` : ""}
                </p>
                {e.state === "REJECTED" && <p className="break-words text-sm">{refusedText(e, refused.includes(e))}</p>}
                {e.state === "WAITING" && !e.can.decide && <p className="text-xs text-muted-foreground">Somebody else has to approve this.</p>}
                <div className="flex flex-wrap items-center gap-3">
                  {e.can.decide && <Check label={`Choose ${entryTitle(e)}, from ${monthName(e.fromMonth)}`} checked={chosen.includes(e.id)} onChange={(on) => onToggle(e.id, on)} />}
                  {e.can.withdraw && <Button variant="ghost" className="min-h-[44px]" disabled={saving} aria-label={`Withdraw ${entryTitle(e)}`} onClick={() => onWithdraw(e.id)}>Withdraw</Button>}
                </div>
              </li>
            ))}
          </ul>
        )}
        {past.length > 0 && <Button variant="ghost" className="min-h-[44px] justify-self-start" aria-expanded={older} onClick={() => setOlder(!older)}>{older ? "Hide earlier entries" : `Show ${past.length} earlier`}</Button>}
      </WorkCard>
    </div>
  );
}

/** Every name pay is recorded under, with its class. One without a class stops whoever is paid under it, so it comes first and can be set here. */
function PayLines({ month, lines, onAdd }: Readonly<{ month: string; lines: readonly HrSalaryPayLine[]; onAdd: (label: string) => void }>) {
  if (lines.length === 0) return null;
  const sorted = [...lines].sort((a, b) => Number(a.wageClass !== null) - Number(b.wageClass !== null));
  return (
    <div className="grid min-w-0 gap-1">
      <p className="text-sm font-semibold">{`Pay lines and their class in ${monthName(month)}`}</p>
      <ul aria-label="Pay lines and their class" className="grid min-w-0 divide-y divide-border">
        {sorted.map((l) => (
          <li key={l.name} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-2 text-sm">
            <span className="min-w-0 break-words">
              <span className="font-medium">{l.name}</span>
              <span className="block text-xs text-muted-foreground">{classText(l)}</span>
            </span>
            {!l.wageClass && !l.waits && <Button variant="outline" className="min-h-[44px]" aria-label={`Give it a class: ${l.name}`} onClick={() => onAdd(l.name)}>Give it a class</Button>}
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">Only a line that somebody is paid under needs a class.</p>
    </div>
  );
}

/** Everybody's entries, a page at a time. Asked for on purpose, because opening the list is recorded. */
function AllPeople() {
  const [page, setPage] = useState(1);
  const [all, setAll] = useState(false);
  const q = useQuery({ queryKey: [...HR_SALARY_KEY, "setup-people", all, page], queryFn: () => hrSalaryApi.personEntries({ page, ...(all ? { all: "1" as const } : {}) }), placeholderData: keepPreviousData, ...SALARY_QUERY });
  if (q.isLoading) return <Skeleton className="h-24 w-full" aria-busy="true" aria-label="Loading everybody's entries" />;
  if (!q.data) return <HrLoadError error={q.error} fallback="The entries could not be loaded." onRetry={() => q.refetch()} />;
  return (
    <div className="grid min-w-0 gap-2">
      <Check label="Show replaced and rejected ones too" checked={all} onChange={(on) => { setAll(on); setPage(1); }} />
      <ul aria-label="Everybody's entries" className="grid min-w-0 divide-y divide-border text-sm">
        {q.data.total === 0 && <li className="py-2 text-muted-foreground">No entry yet.</li>}
        {q.data.items.map((e) => (
          <li key={e.id} className="grid min-w-0 gap-1 py-2">
            <p className="break-words font-medium">{`${e.name}, from ${monthName(e.fromMonth)}, ${ENTRY_STATE_LABELS[e.state].toLowerCase()}`}</p>
            {entryLines(e).map((line) => <p key={line} className="break-words text-xs text-muted-foreground">{line}</p>)}
            {e.state === "REJECTED" && <p className="break-words text-xs">{refusedText(e, false)}</p>}
          </li>
        ))}
      </ul>
      {(q.data.total > HR_SALARY_PAGE || page > 1) && <Pager page={page} total={q.data.total} size={HR_SALARY_PAGE} onPage={setPage} />}
    </div>
  );
}

/** Who has no entry, the entries of one chosen person, and everybody's. */
function PeopleStep({ view, onAdd }: Readonly<{ view: HrSalarySetupView; onAdd: (seed: EntrySeed) => void }>) {
  const [everybody, setEverybody] = useState(false);
  const [person, setPerson] = useState<PickedPerson | null>(null);
  const own = useQuery({ queryKey: [...HR_SALARY_KEY, "setup", view.month, "person", person?.id], queryFn: () => hrSalaryApi.setup({ month: view.month, userId: person!.id }), enabled: person !== null, ...SALARY_QUERY });
  const latest = own.data?.entries.find((e) => e.kind === "PERSON" && (e.state === "APPROVED" || e.state === "WAITING") && e.values);
  return (
    <div className="grid min-w-0 gap-3">
      {view.peopleWithoutTotal > 0 && (
        <div className="grid min-w-0 gap-2">
          <p className="text-sm font-semibold">{`${people(view.peopleWithoutTotal)} without an entry`}</p>
          <ul aria-label="People without an entry" className="flex min-w-0 flex-wrap gap-2">
            {view.peopleWithout.map((p) => (
              <li key={p.id} className="min-w-0 max-w-full">
                <Button variant="outline" className="h-auto min-h-[44px] max-w-full whitespace-normal break-words" aria-label={`Enter the facts of ${p.name}`} onClick={() => onAdd({ kind: "PERSON", person: { id: p.id, name: p.name } })}>{p.name}</Button>
              </li>
            ))}
          </ul>
          {view.peopleWithoutTotal > view.peopleWithout.length && <p className="text-xs text-muted-foreground">{`The first ${view.peopleWithout.length} are shown.`}</p>}
        </div>
      )}
      <div className="grid min-w-0 gap-2 sm:max-w-md">
        <SalaryPerson label="See or change somebody's entry" required={false} value={person} onChange={setPerson} />
        {person && own.isLoading && <Skeleton className="h-16 w-full" />}
        {person && own.data && (
          <>
            <ul className="grid gap-2 text-sm" aria-label={`Entries of ${person.name}`}>
              {own.data.entries.length === 0 && <li className="text-muted-foreground">No entry yet.</li>}
              {own.data.entries.map((e) => (
                <li key={e.id} className="break-words">
                  <span className="font-medium">{`From ${monthName(e.fromMonth)}, ${ENTRY_STATE_LABELS[e.state].toLowerCase()}. `}</span>
                  {entryLines(e).join(". ")}
                  {e.state === "REJECTED" && ` ${refusedText(e, false)}`}
                </li>
              ))}
            </ul>
            <Button className="min-h-[44px] justify-self-start" onClick={() => onAdd({ kind: "PERSON", person, values: latest ? (structuredClone(latest.values) as HrSalaryPersonFacts) : blankPerson() })}>Enter a new one</Button>
          </>
        )}
      </div>
      <Button variant="outline" className="min-h-[44px] justify-self-start" aria-expanded={everybody} onClick={() => setEverybody(!everybody)}>{everybody ? "Hide everybody's entries" : "Show everybody's entries"}</Button>
      {everybody && <AllPeople />}
    </div>
  );
}

/** The platform's legal rules, read only. */
function Rules() {
  const q = useSalaryRules();
  if (!q.data) return q.isError ? <HrLoadError error={q.error} fallback="The legal rules could not be loaded." onRetry={() => q.refetch()} /> : <Skeleton className="h-16 w-full" />;
  const { rules, approval, lastCheckOn } = q.data;
  return (
    <WorkCard title="Legal rules">
      <p className="text-sm text-muted-foreground">
        Kept and approved by the owner of the platform; nobody in a workspace can change or approve them.
        {lastCheckOn ? ` Last checked for new notifications on ${dayName(lastCheckOn)}.` : " No check for new notifications is recorded."}
        {approval ? ` Approved as a whole by ${approval.name} (${approval.qualification}) on ${dayName(approval.confirmedOn)}.` : ""}
      </p>
      {rules.length === 0 && <p className="text-sm">No rule is entered yet. No run can start until the owner of the platform has entered and approved them.</p>}
      <ul className="grid min-w-0 divide-y divide-border">
        {rules.map((r) => (
          <li key={r.id} className="grid gap-1 py-2 text-sm">
            <p className="break-words font-medium">{`${r.source.title} (${stateName(r.scope)}, from ${dayName(r.from)}${untilText(r.to)})`}</p>
            <p className="flex flex-wrap items-center gap-2">
              <Tag tone={RULE_TAG[r.state].tone}>{RULE_TAG[r.state].label}</Tag>
              <span className="min-w-0 break-words text-xs text-muted-foreground">{r.source.reference}</span>
            </p>
            {r.usedInMonths.length > 0 && <p className="break-words text-sm text-destructive">{`Used by approved months: ${r.usedInMonths.map(monthName).join(", ")}. Nothing is changed by itself.`}</p>}
          </li>
        ))}
      </ul>
    </WorkCard>
  );
}

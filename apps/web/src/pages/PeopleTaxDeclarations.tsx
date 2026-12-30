/**
 * /app/people/salary/declarations: the tax declarations to check. For whoever holds "Check tax proofs" and nobody else. It
 * shows no pay, and never the reader's own declaration.
 */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { FileCheck2, UnlockKeyhole } from "lucide-react";
import { useId, useState } from "react";
import { Link, useNavigate } from "react-router";
import { HR_SALARY_PAGE, hrSalaryDeclarationOpenSchema, type HrSalaryDeclarationList, type HrSalaryDeclarationRow, type HrSalaryDeclarationView } from "@timesheet/shared";
import { Tag } from "../components/exit-work/exit-ui";
import { errorStatus, useHrWrite } from "../components/joining/use-hr-write";
import { PayNotFound, Restricted } from "../components/pay/pay-ui";
import { HrField, HrLoadError, HrSheetForm, HR_CARD_CLASS, HR_SELECT_CLASS } from "../components/people/hr-org-ui";
import type { PickedPerson } from "../components/people/PersonPicker";
import { HrEmptyState, HrPageHeader } from "../components/people/ui";
import { SalaryGate } from "../components/salary/SalaryGate";
import { SalaryPerson } from "../components/salary/SalaryPerson";
import { Check, TrialNote } from "../components/salary/salary-ui";
import { DeskGate } from "../components/salary/tax/DeskGate";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Skeleton } from "../components/ui/skeleton";
import { dayName, noticeText, people, today } from "../lib/hr-salary";
import { DAYS_WHO_TEXT, daysText, taxYearEnd, taxYearName } from "../lib/hr-salary-tax";
import { useSalaryAccess } from "../lib/use-hr-salary";
import { SALARY_QUERY } from "../services/hr-salary-api";
import { TAX_DESK_KEY, hrSalaryTaxApi } from "../services/hr-salary-tax-api";
import { Pager } from "./ExitWork";

export const PeopleTaxDeclarationsPage = () => <SalaryGate><DeskGate><Desk /></DeskGate></SalaryGate>;

function Desk() {
  const access = useSalaryAccess();
  const yearId = useId();
  const searchId = useId();
  const [year, setYear] = useState("");
  const [latest, setLatest] = useState("");
  const [all, setAll] = useState(false);
  const [typed, setTyped] = useState("");
  const [term, setTerm] = useState("");
  const [page, setPage] = useState(1);
  const [opening, setOpening] = useState(false);
  // Every answer is recorded, so it asks only when a filter changes.
  const q = useQuery({
    queryKey: [...TAX_DESK_KEY, year, all, term, page],
    queryFn: () => hrSalaryTaxApi.list({ page, ...(year ? { year } : {}), ...(all ? { all: "1" as const } : {}), ...(term ? { q: term } : {}) }),
    ...SALARY_QUERY,
    staleTime: Infinity,
    refetchOnReconnect: false,
    placeholderData: keepPreviousData
  });
  // The first answer names this tax year.
  if (q.data && !latest) setLatest(q.data.year);
  if ([403, 404].includes(errorStatus(q.error) ?? 0)) return <PayNotFound />;
  return (
    <div className="grid min-w-0 gap-4">
      <HrPageHeader
        title="Tax declarations"
        icon={FileCheck2}
        description="Check what people declare for income tax, beside their proofs. You see no pay here."
        actions={
          <>
            {latest && q.data?.year === latest && q.data.lastDay !== null && (
              <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => setOpening(true)}><UnlockKeyhole className="h-4 w-4" aria-hidden="true" />Open for somebody</Button>
            )}
            <Restricted />
          </>
        }
      />
      <TrialNote text={noticeText(access.data)} />
      <p className="text-sm text-muted-foreground">Every opening of this list, a declaration or a proof is recorded. Your own declaration isn't listed: another person checks it.</p>
      <form
        className={HR_CARD_CLASS}
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          setTerm(typed.trim());
          setPage(1);
        }}
      >
        <div className="flex min-w-0 flex-wrap items-end gap-2">
          {latest && q.data && (
            <div className="grid min-w-0 gap-1">
              <Label htmlFor={yearId}>Tax year</Label>
              <select id={yearId} className={HR_SELECT_CLASS} value={year || latest} onChange={(e) => { setYear(e.target.value === latest ? "" : e.target.value); setPage(1); }}>
                {q.data.years.map((y) => <option key={y} value={y}>{taxYearName(y)}</option>)}
              </select>
            </div>
          )}
          <div className="grid min-w-0 flex-1 gap-1">
            <Label htmlFor={searchId}>Name or employee ID</Label>
            <Input id={searchId} type="search" className="min-h-[44px] min-w-0" maxLength={100} value={typed} onChange={(e) => setTyped(e.target.value)} />
          </div>
          <Button type="submit" variant="outline" className="min-h-[44px]">Search</Button>
        </div>
        <Check label="Also show those with nothing waiting" checked={all} onChange={(on) => { setAll(on); setPage(1); }} />
      </form>
      {q.isLoading && <Skeleton className="h-40 w-full" aria-busy="true" aria-label="Loading declarations" />}
      {!q.isLoading && !q.data && <HrLoadError error={q.error} fallback="The list could not be loaded." onRetry={() => q.refetch()} />}
      {q.data && <List list={q.data} filtered={all || term !== ""} />}
      {q.data && (q.data.total > HR_SALARY_PAGE || page > 1) && <Pager page={page} total={q.data.total} size={HR_SALARY_PAGE} onPage={setPage} />}
      {opening && latest && <OpenSheet year={latest} onClose={() => setOpening(false)} />}
    </div>
  );
}

function List({ list, filtered }: Readonly<{ list: HrSalaryDeclarationList; filtered: boolean }>) {
  return (
    <div className="grid min-w-0 gap-3">
      <div className="text-sm">
        {list.lastDay === null ? <p className="break-words">{`The days for tax declarations are not set for this tax year. ${DAYS_WHO_TEXT}`}</p> : daysText(list.lastDay, list.provenFrom).map((t) => <p key={t}>{t}</p>)}
      </div>
      <p className="text-sm" role="status">{`${people(list.total)} listed.`}</p>
      {list.items.length === 0 && <HrEmptyState icon={FileCheck2} title={filtered ? "Nobody matches" : "Nothing waits to be checked"} description="A declaration shows here once somebody saves claims or an earlier employer." />}
      <ul aria-label="Declarations" className="grid min-w-0 gap-3">
        {list.items.map((row) => <Row key={row.id} row={row} />)}
      </ul>
    </div>
  );
}

function Row({ row }: Readonly<{ row: HrSalaryDeclarationRow }>) {
  const name = row.person?.name ?? "Former user";
  return (
    <li className={HR_CARD_CLASS}>
      <div className="min-w-0">
        <h2 className="break-words text-base font-semibold">{name}</h2>
        {row.employeeCode && <p className="break-words text-xs text-muted-foreground">{row.employeeCode}</p>}
      </div>
      <p className="text-sm">{row.waiting === 0 ? "Nothing waits." : `${row.waiting} not checked, ${row.waitingWithProof} of them with a proof.`}</p>
      {row.changeWaits && <p><Tag tone="info">Asks to change an earlier employer</Tag></p>}
      {row.countsUnchecked && <p><Tag tone="warning">Counts, not checked yet</Tag></p>}
      {row.submittedAt && <p className="text-xs text-muted-foreground">{`Last saved on ${dayName(row.submittedAt)}`}</p>}
      <Button asChild variant="outline" className="min-h-[44px] justify-self-start">
        <Link to={`/app/people/salary/declarations/${encodeURIComponent(row.id)}`} aria-label={`Check the declaration of ${name}`}>Check</Link>
      </Button>
    </li>
  );
}

function OpenSheet({ year, onClose }: Readonly<{ year: string; onClose: () => void }>) {
  const navigate = useNavigate();
  const [person, setPerson] = useState<PickedPerson | null>(null);
  const [until, setUntil] = useState("");
  const [errors, setErrors] = useState<{ userId?: string; until?: string }>({});
  const write = useHrWrite<HrSalaryDeclarationView>("It could not be opened.");
  const submit = () => {
    const parsed = hrSalaryDeclarationOpenSchema.safeParse({ userId: person?.id ?? "", year, until });
    setErrors(parsed.success ? {} : { userId: person ? undefined : "Choose a person.", until: parsed.error.issues.find((i) => i.path[0] === "until")?.message });
    if (parsed.success) write.run(() => hrSalaryTaxApi.open(parsed.data), (view) => navigate(`/app/people/salary/declarations/${encodeURIComponent(view.id)}`));
  };
  return (
    <HrSheetForm title="Open a declaration for somebody" description={`Lets one person change theirs after the last day, for tax year ${taxYearName(year)}. They get a notice.`} action="Open" saving={write.pending} problem={write.problem} onClose={onClose} onSubmit={submit}>
      <SalaryPerson value={person} onChange={setPerson} error={errors.userId} />
      <HrField label="Open until" required error={errors.until}>{(p) => <Input {...p} type="date" className="min-h-[44px]" min={today()} max={taxYearEnd(year)} value={until} onChange={(e) => setUntil(e.target.value)} />}</HrField>
    </HrSheetForm>
  );
}

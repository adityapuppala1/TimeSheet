/** /app/people/pay/reviews/new (and ?kind=LOAD), and the file load of one LOAD review. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, IndianRupee, Upload } from "lucide-react";
import Papa from "papaparse";
import { useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { hrPayCurrencies, type HrPayCurrency, hrPayLoadSchema, hrPayRoundCreateSchema, type HrPayLoadResult, type HrPayRoundView } from "@timesheet/shared";
import { NoteBox, WorkCard } from "../components/exit-work/exit-ui";
import { PayNotFound, Restricted, RTable } from "../components/pay/pay-ui";
import { errorStatus } from "../components/joining/use-hr-write";
import { HrField, HrLoadError, HR_SELECT_CLASS } from "../components/people/hr-org-ui";
import { HrPageHeader } from "../components/people/ui";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { CSV_ACCEPT, FileDropzone } from "../components/ui/file-dropzone";
import { Input } from "../components/ui/input";
import { Skeleton } from "../components/ui/skeleton";
import { toast } from "../components/ui/toaster";
import { fieldErrors } from "../lib/hr-organisation";
import { wholeAmount } from "../lib/hr-offers";
import { readPayGrid, type PayFile } from "../lib/hr-pay-load";
import { serverMessage } from "../lib/payroll";
import { runInBackground } from "../lib/run-in-background";
import { HR_ORG_KEY, hrOrgApi } from "../services/hr-org-api";
import { hrPerfApi } from "../services/hr-perf-api";
import { HR_PAY_KEY, hrPayApi } from "../services/hr-pay-api";

const reviewPath = (id: string) => `/app/people/pay/reviews/${encodeURIComponent(id)}`;

export function PeoplePayReviewNewPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const load = params.get("kind") === "LOAD";
  const org = useQuery({ queryKey: HR_ORG_KEY, queryFn: hrOrgApi.get, retry: false });
  const cycles = useQuery({ queryKey: [...HR_PAY_KEY, "cycles"], queryFn: () => hrPerfApi.cycles({ page: 1 }), enabled: !load, retry: false });
  const [name, setName] = useState("");
  const [effectiveFrom, setFrom] = useState("");
  const [currency, setCurrency] = useState<HrPayCurrency>("INR");
  const [cycleId, setCycle] = useState("");
  const [departmentIds, setDepartments] = useState<string[]>([]);
  const [budget, setBudget] = useState("");
  const [managers, setManagers] = useState(false);
  const [proposeBy, setProposeBy] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    setProblem(null);
    const parsed = hrPayRoundCreateSchema.safeParse({
      kind: load ? "LOAD" : "REVIEW",
      name,
      effectiveFrom,
      currency,
      cycleId: cycleId || null,
      departmentIds,
      budget: budget.trim() === "" ? null : wholeAmount(budget),
      managersPropose: managers,
      proposeBy: managers ? proposeBy || null : null
    });
    if (!parsed.success) return setErrors(fieldErrors(parsed.error.issues));
    setErrors({});
    setSaving(true);
    try {
      const round = await hrPayApi.createRound(parsed.data);
      await navigate(load ? `/app/people/pay/load/${encodeURIComponent(round.id)}` : reviewPath(round.id));
    } catch (e) {
      setProblem(serverMessage(e, "It could not be started. Try again."));
      setSaving(false);
    }
  };
  const choose = (id: string, on: boolean) => setDepartments((all) => (on ? [...all, id] : all.filter((d) => d !== id)));

  return (
    <div className="grid min-w-0 gap-4">
      <HrPageHeader title={load ? "Load pay from a file" : "New pay review"} icon={IndianRupee} description={load ? "Today's pay of many people, with one approval." : "Many proposals, one budget, one approval."} actions={<Restricted />} />
      <form
        noValidate
        className="grid min-w-0 gap-3 rounded-xl border border-border bg-card p-4 shadow-xs md:max-w-2xl"
        onSubmit={(e) => {
          e.preventDefault();
          runInBackground(submit());
        }}
      >
        <HrField label="Name" required error={errors.name}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />}</HrField>
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          <HrField label="From" required error={errors.effectiveFrom} help={load ? "Each row of the file has its own day." : undefined}>{(p) => <Input {...p} type="date" className="min-h-[44px]" value={effectiveFrom} onChange={(e) => setFrom(e.target.value)} />}</HrField>
          <HrField label="Currency" error={errors.currency}>
            {(p) => <select {...p} className={HR_SELECT_CLASS} value={currency} onChange={(e) => setCurrency(e.target.value as HrPayCurrency)}>{hrPayCurrencies.map((c) => <option key={c} value={c}>{c}</option>)}</select>}
          </HrField>
        </div>
        {!load && (
          <>
            <HrField label="Review cycle" help="Published ratings are shown beside the people, if you may see them.">
              {(p) => (
                <select {...p} className={HR_SELECT_CLASS} value={cycleId} onChange={(e) => setCycle(e.target.value)}>
                  <option value="">Without a cycle</option>
                  {cycles.data?.items.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              )}
            </HrField>
            <HrField label="Budget for a year" help="Leave empty for no budget. It warns and does not block." error={errors.budget}>{(p) => <Input {...p} inputMode="numeric" autoComplete="off" className="min-h-[44px]" value={budget} onChange={(e) => setBudget(e.target.value)} />}</HrField>
          </>
        )}
        <fieldset className="grid min-w-0 gap-1">
          <legend className="text-sm font-medium">Departments (none chosen: everybody)</legend>
          {org.isError && <HrLoadError error={org.error} fallback="The departments could not be loaded." onRetry={() => org.refetch()} />}
          {org.data?.departments.map((d) => (
            <label key={d.id} className="flex min-h-[44px] items-center gap-2 text-sm">
              <Checkbox checked={departmentIds.includes(d.id)} onCheckedChange={(v) => choose(d.id, v === true)} />
              {d.name}
            </label>
          ))}
        </fieldset>
        {!load && (
          <>
            <label className="flex min-h-[44px] items-center gap-2 text-sm">
              <Checkbox checked={managers} onCheckedChange={(v) => setManagers(v === true)} />
              Managers propose for their own team
            </label>
            {managers && <HrField label="Proposals until" required error={errors.proposeBy}>{(p) => <Input {...p} type="date" className="min-h-[44px]" value={proposeBy} onChange={(e) => setProposeBy(e.target.value)} />}</HrField>}
          </>
        )}
        {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button asChild variant="ghost" className="min-h-[44px]"><Link to="/app/people/pay?tab=reviews">Cancel</Link></Button>
          <Button type="submit" className="min-h-[44px]" disabled={saving}>
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
            {load ? "Continue to the file" : "Start the review"}
          </Button>
        </div>
      </form>
    </div>
  );
}

export function PeoplePayLoadPage() {
  const { id = "" } = useParams();
  const q = useQuery({ queryKey: [...HR_PAY_KEY, "round", id], queryFn: () => hrPayApi.round(id), retry: false });
  if (q.isLoading) return <Skeleton className="h-40 w-full" aria-busy="true" aria-label="Loading" />;
  if (errorStatus(q.error) === 404 || errorStatus(q.error) === 403 || (q.data && !q.data.can.load)) return <PayNotFound />;
  if (!q.data) return <HrLoadError error={q.error} fallback="The file load could not be opened." onRetry={() => q.refetch()} />;
  return <LoadFile round={q.data} />;
}

function LoadFile({ round }: Readonly<{ round: HrPayRoundView }>) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [file, setFile] = useState<PayFile | null>(null);
  const [basic, setBasic] = useState<boolean[]>([]);
  const [check, setCheck] = useState<HrPayLoadResult | null>(null);
  const [chosenFiles, setChosen] = useState<File[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mark = (index: number, on: boolean) => {
    setBasic((all) => all.map((b, n) => (n === index ? on : b)));
    setCheck(null);
  };

  const read = (chosen: File) => {
    setCheck(null);
    setProblem(null);
    Papa.parse<string[]>(chosen, {
      skipEmptyLines: true,
      complete: (parsed) => {
        const next = readPayGrid(parsed.data);
        if (typeof next === "string") {
          setFile(null);
          return setProblem(next);
        }
        setFile(next);
        // Which columns count as basic pay is what the pay settings say, by name.
        const basics = new Set(round.components.filter((c) => c.basic).map((c) => c.label.toLowerCase()));
        setBasic(next.parts.map((label) => basics.has(label.toLowerCase())));
      }
    });
  };
  const pick = (files: File[]) => {
    setChosen(files);
    if (files[0]) return read(files[0]);
    setFile(null);
    setCheck(null);
    setProblem(null);
  };
  const send = async (dryRun: boolean) => {
    if (!file) return;
    setProblem(null);
    const parsed = hrPayLoadSchema.safeParse({ seen: round.seen, dryRun, parts: file.parts.map((label, i) => ({ label, basic: basic[i] })), rows: file.rows });
    if (!parsed.success) return setProblem(parsed.error.issues[0].message);
    setBusy(true);
    try {
      const result = await hrPayApi.load(round.id, parsed.data);
      if (dryRun || result.errors.length > 0) return setCheck(result);
      toast.success(`${result.added} people added.`);
      await qc.invalidateQueries({ queryKey: HR_PAY_KEY });
      await navigate(reviewPath(round.id));
    } catch (e) {
      setProblem(serverMessage(e, "The file could not be loaded. Try again."));
      runInBackground(qc.invalidateQueries({ queryKey: [...HR_PAY_KEY, "round", round.id] }));
    } finally {
      setBusy(false);
    }
  };
  const clean = check !== null && check.errors.length === 0;
  return (
    <div className="grid min-w-0 gap-4">
      <HrPageHeader title={round.name} icon={Upload} description="The file is checked before anything is added. One approval covers all of it." actions={<Restricted />} />
      <WorkCard title="File">
        <p className="text-sm text-muted-foreground">Columns: work email or employee code, effective from (YYYY-MM-DD), then one column for each part of the yearly pay. Up to 500 people a file.</p>
        <HrField label="CSV file">{(p) => <FileDropzone {...p} files={chosenFiles} onChange={pick} maxFiles={1} accept={CSV_ACCEPT} disabled={busy} hint="One CSV file, up to 500 people" />}</HrField>
        {file && (
          <fieldset className="grid gap-1">
            <legend className="text-sm font-medium">{`${file.rows.length} rows. Which columns are basic pay or dearness allowance?`}</legend>
            {file.parts.map((label, i) => (
              <label key={label} className="flex min-h-[44px] items-center gap-2 text-sm">
                <Checkbox checked={basic[i] ?? false} onCheckedChange={(v) => mark(i, v === true)} />
                {label}
              </label>
            ))}
          </fieldset>
        )}
        {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
        {clean && <NoteBox tone="ok" role="status">{`${check.added} people would be added. Nothing is saved yet.`}</NoteBox>}
        {check && check.errors.length > 0 && (
          <>
            <NoteBox tone="warn" role="alert">{`${check.errors.length} rows have a problem. Nothing was added.`}</NoteBox>
            <RTable label="Problems by row" columns={[{ head: "Row", cell: (e) => e.row }, { head: "Problem", cell: (e) => e.message }]} rows={check.errors} keyOf={(e) => `${e.row}:${e.message}`} />
          </>
        )}
        <div className="flex flex-wrap gap-2">
          <Button variant={clean ? "outline" : "default"} className="min-h-[44px]" disabled={!file || busy} onClick={() => runInBackground(send(true))}>Check the file</Button>
          <Button className="min-h-[44px]" disabled={!file || !clean || check.added === 0 || busy} onClick={() => runInBackground(send(false))}>Load</Button>
          <Button asChild variant="ghost" className="min-h-[44px]"><Link to={reviewPath(round.id)}>Open the review</Link></Button>
        </div>
      </WorkCard>
    </div>
  );
}

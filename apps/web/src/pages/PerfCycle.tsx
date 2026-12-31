/** WHAT: /app/people/performance/new and /:cycleId. A draft is the cycle form; after opening, its progress. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, Download, TrendingUp, UserPlus } from "lucide-react";
import { useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";
import { HR_PERF_CYCLE_STATUS_LABELS, hrPerfCycleDatesSchema, type HrPerfCycleView, type HrPerfSpread } from "@timesheet/shared";
import { HrCalibration } from "../components/performance/HrCalibration";
import { HrCycleForm, PhaseDates } from "../components/performance/HrCycleForm";
import { HrCycleProgress } from "../components/performance/HrCycleProgress";
import { PerfCard, PerfProblem, useAction } from "../components/performance/HrPerfParts";
import { downloadExport } from "../components/performance/export";
import { HrSearchPicker, type Picked } from "../components/people/HrSearchPicker";
import { HrConfirmDialog, HrField, HrLoadError, HrSheetForm } from "../components/people/hr-org-ui";
import { HrPageHeader, HrTabsList } from "../components/people/ui";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Skeleton } from "../components/ui/skeleton";
import { Tabs, TabsContent, TabsTrigger } from "../components/ui/tabs";
import { toast } from "../components/ui/toaster";
import { fieldErrors } from "../lib/hr-organisation";
import { periodLabel } from "../lib/hr-perf";
import { usePhoneFrame } from "../lib/phone-look";
import { HR_PERF_KEY, hrPerfApi, refreshPerf } from "../services/hr-perf-api";

export function PerfCycleNewPage() {
  const navigate = useNavigate();
  const options = useQuery({ queryKey: [...HR_PERF_KEY, "cycle-options"], queryFn: hrPerfApi.cycleOptions, retry: false, refetchOnWindowFocus: false });
  return (
    <div className="grid min-w-0 gap-4">
      <HrPageHeader title="New cycle" icon={TrendingUp} description="The usual dates are filled in. Change what you need." />
      {options.isLoading && <Skeleton className="h-96 w-full" />}
      {options.isError && <HrLoadError error={options.error} fallback="The form could not be loaded." onRetry={() => options.refetch()} />}
      {options.data && <HrCycleForm options={options.data} saved={null} onSaved={(view) => void navigate(`/app/people/performance/${encodeURIComponent(view.id)}`, { replace: true })} />}
    </div>
  );
}

export function PerfCyclePage() {
  const { cycleId = "" } = useParams();
  const qc = useQueryClient();
  const key = [...HR_PERF_KEY, "cycle", cycleId];
  const view = useQuery({ queryKey: key, queryFn: () => hrPerfApi.cycle(cycleId), retry: false, refetchOnWindowFocus: false });
  const [generation, setGeneration] = useState(0);
  const c = view.data;
  const onCycle = (next: HrPerfCycleView) => qc.setQueryData(key, next);
  const reload = async () => {
    await view.refetch();
    setGeneration((g) => g + 1);
  };
  const noun = c?.people === 1 ? "person" : "people";
  const description = c ? `${periodLabel(c.periodStart, c.periodEnd)} · ${c.people} ${noun}` : undefined;
  return (
    <div className="grid min-w-0 gap-4">
      <HrPageHeader title={c ? c.name : "Cycle"} icon={TrendingUp} description={description} actions={c ? <CycleActions cycle={c} onCycle={onCycle} reload={reload} /> : undefined} />
      {view.isLoading && <Skeleton className="h-96 w-full" />}
      {view.isError && !c && <HrLoadError error={view.error} fallback="The cycle could not be loaded." onRetry={() => view.refetch()} />}
      {c && <p><Badge variant={c.status === "OPEN" ? "info" : "muted"}>{HR_PERF_CYCLE_STATUS_LABELS[c.status]}</Badge></p>}
      {c?.status === "DRAFT" && <Draft key={generation} cycle={c} onCycle={onCycle} reload={reload} />}
      {c && c.status !== "DRAFT" && <Open cycle={c} onCycle={onCycle} reload={reload} />}
    </div>
  );
}

type CycleProps = Readonly<{ cycle: HrPerfCycleView; onCycle: (next: HrPerfCycleView) => void; reload: () => unknown }>;

function Draft({ cycle, onCycle, reload }: CycleProps) {
  const options = useQuery({ queryKey: [...HR_PERF_KEY, "cycle-options"], queryFn: hrPerfApi.cycleOptions, enabled: cycle.can.edit, retry: false, refetchOnWindowFocus: false });
  if (!cycle.can.edit) return <p className="text-sm text-muted-foreground">This cycle is still being prepared.</p>;
  if (options.isError) return <HrLoadError error={options.error} fallback="The form could not be loaded." onRetry={() => options.refetch()} />;
  if (!options.data) return <Skeleton className="h-96 w-full" />;
  return <HrCycleForm key={cycle.version} options={options.data} saved={cycle} onSaved={onCycle} reload={reload} />;
}

function Open({ cycle, onCycle, reload }: CycleProps) {
  const [params, setParams] = useSearchParams();
  const tabs = [
    { value: "progress", label: "Progress" },
    ...(cycle.cycle.phases.CALIBRATION && cycle.can.calibrate ? [{ value: "calibration", label: "Calibration" }] : []),
    { value: "results", label: "Results" }
  ];
  const tab = tabs.find((t) => t.value === params.get("tab"))?.value ?? "progress";
  return (
    <Tabs
      value={tab}
      onValueChange={(value) => {
        const q = new URLSearchParams(params);
        q.set("tab", value);
        setParams(q, { replace: true });
      }}
      className="grid min-w-0 gap-4"
    >
      <HrTabsList className="h-auto w-full flex-wrap justify-start sm:w-fit">
        {tabs.map((t) => <TabsTrigger key={t.value} value={t.value} className="min-h-[44px]">{t.label}</TabsTrigger>)}
      </HrTabsList>
      <TabsContent value={tab} className="mt-0 min-w-0">
        {tab === "progress" && <HrCycleProgress cycle={cycle} onCycle={onCycle} reload={reload} />}
        {tab === "calibration" && <HrCalibration cycle={cycle} />}
        {tab === "results" && <Results cycle={cycle} />}
      </TabsContent>
    </Tabs>
  );
}

function Results({ cycle }: Readonly<{ cycle: HrPerfCycleView }>) {
  const spread = useQuery({ queryKey: [...HR_PERF_KEY, "spread", cycle.id], queryFn: () => hrPerfApi.spread(cycle.id), retry: false });
  return (
    <div className="grid min-w-0 gap-4">
      <p className="text-sm">{`${cycle.published} of ${cycle.people} results published.`}</p>
      {spread.isLoading && <Skeleton className="h-48 w-full" />}
      {spread.isError && <HrLoadError error={spread.error} fallback="The rating spread could not be loaded." onRetry={() => spread.refetch()} />}
      {spread.data && <Spread data={spread.data} />}
    </div>
  );
}

/** The same figures in the phone design, one card a line. */
function SpreadCards({ lines, levels }: Readonly<{ lines: HrPerfSpread["groups"]; levels: string[] }>) {
  return (
    <ul className="grid min-w-0 gap-2" aria-label="Rating spread by department">
      {lines.map((line) => (
        <li key={line.name} className="phone-record">
          <p className="phone-record-title">{line.name}</p>
          <dl className="phone-record-pairs">
            {levels.map((l, i) => (
              <div key={l}>
                <dt>{`${i + 1} ${l}`}</dt>
                <dd className="tabular-nums">{line.counts[i] ?? 0}</dd>
              </div>
            ))}
          </dl>
        </li>
      ))}
    </ul>
  );
}

function Spread({ data }: Readonly<{ data: HrPerfSpread }>) {
  const phone = usePhoneFrame();
  const lines = [...data.groups, ...(data.others ? [{ name: "Smaller groups together", counts: data.others }] : []), ...(data.total ? [{ name: "Everyone", counts: data.total }] : [])];
  return (
    <PerfCard title="Rating spread">
      {lines.length === 0 && <p className="text-sm text-muted-foreground">There are too few results to show without naming people.</p>}
      {lines.length > 0 && phone && <SpreadCards lines={lines} levels={data.levels} />}
      {lines.length > 0 && !phone && (
        <div className="relative min-w-0 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-xs text-muted-foreground">
                <th scope="col" className="p-2 text-left">Department</th>
                {data.levels.map((l, i) => <th key={l} scope="col" className="p-2 text-center">{`${i + 1} ${l}`}</th>)}
              </tr>
            </thead>
            <tbody>
              {lines.map((line) => (
                <tr key={line.name} className="border-b border-border last:border-0">
                  <th scope="row" className="p-2 text-left font-semibold">{line.name}</th>
                  {data.levels.map((l, i) => <td key={l} className="p-2 text-center tabular-nums">{line.counts[i] ?? 0}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data.hidden > 0 && <p className="text-xs text-muted-foreground">{`${data.hidden} people are in groups too small to show.`}</p>}
    </PerfCard>
  );
}

type Panel = "people" | "dates" | "close" | "remove" | null;

function CycleActions({ cycle, onCycle, reload }: CycleProps) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [panel, setPanel] = useState<Panel>(null);
  const action = useAction();
  const { can } = cycle;
  const unfinished = cycle.people - cycle.published;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {can.addPeople && (
        <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => setPanel("people")}>
          <UserPlus className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Add people
        </Button>
      )}
      {can.editDates && (
        <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => setPanel("dates")}>
          <CalendarDays className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Edit dates
        </Button>
      )}
      {can.exportProgress && (
        <Button type="button" variant="outline" className="min-h-[44px]" disabled={action.busy} onClick={() => action.run(() => downloadExport(cycle, "progress"))}>
          <Download className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Export progress
        </Button>
      )}
      {can.exportRatings && <Button type="button" variant="outline" className="min-h-[44px]" disabled={action.busy} onClick={() => action.run(() => downloadExport(cycle, "ratings"))}>Export ratings</Button>}
      {can.close && <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => setPanel("close")}>Close cycle</Button>}
      {can.remove && <Button type="button" variant="ghost" className="min-h-[44px] text-destructive" onClick={() => setPanel("remove")}>Delete draft</Button>}
      <PerfProblem problem={action.problem} stale={action.stale} onReload={reload} />
      {panel === "people" && <AddPeople cycle={cycle} onClose={() => setPanel(null)} onDone={(next) => { setPanel(null); onCycle(next); refreshPerf(qc); }} />}
      {panel === "dates" && <EditDates cycle={cycle} onClose={() => setPanel(null)} onDone={(next) => { setPanel(null); onCycle(next); refreshPerf(qc); }} />}
      <HrConfirmDialog
        open={panel === "close"}
        title="Close this cycle?"
        body={`${unfinished} without a published result will be marked "Not finished". A closed cycle cannot be opened again.`}
        action="Close cycle"
        onClose={() => setPanel(null)}
        onConfirm={() => {
          setPanel(null);
          action.run(
            () => hrPerfApi.closeCycle(cycle.id, cycle.version, unfinished),
            (next) => {
              toast.success("Cycle closed");
              onCycle(next);
              refreshPerf(qc);
            }
          );
        }}
      />
      <HrConfirmDialog
        open={panel === "remove"}
        title="Delete this draft?"
        body="The draft cycle is removed."
        action="Delete draft"
        onClose={() => setPanel(null)}
        onConfirm={() => {
          setPanel(null);
          action.run(
            () => hrPerfApi.removeCycle(cycle.id, cycle.version),
            () => {
              refreshPerf(qc);
              void navigate("/app/people/performance", { replace: true });
            }
          );
        }}
      />
    </div>
  );
}

interface PanelProps {
  cycle: HrPerfCycleView;
  onClose: () => void;
  onDone: (next: HrPerfCycleView) => void;
}

function AddPeople({ cycle, onClose, onDone }: Readonly<PanelProps>) {
  const [people, setPeople] = useState<Array<{ person: Picked; reviewer: Picked | null }>>([]);
  const action = useAction();
  return (
    <HrSheetForm
      title="Add people"
      description="Without a reviewer, the person's manager reviews them."
      onClose={onClose}
      saving={action.busy}
      problem={action.problem ?? (people.length === 0 ? null : action.fields.people ?? null)}
      action="Add people"
      onSubmit={() => {
        if (people.length > 0) action.run(() => hrPerfApi.addPeople(cycle.id, people.map((p) => ({ personId: p.person.id, reviewerId: p.reviewer?.id ?? null }))), onDone);
      }}
    >
      <HrSearchPicker label="Person" value={null} onChange={(person) => person && !people.some((p) => p.person.id === person.id) && setPeople([...people, { person, reviewer: null }])} search={hrPerfApi.people} searchKey="perf-people" />
      {people.map((p) => (
        <div key={p.person.id} className="grid gap-2 rounded-lg border border-border p-2">
          <div className="flex min-w-0 items-center justify-between gap-2">
            <p className="min-w-0 break-words text-sm font-medium">{p.person.name}</p>
            <Button type="button" variant="ghost" className="min-h-[44px]" aria-label={`Remove ${p.person.name}`} onClick={() => setPeople(people.filter((x) => x !== p))}>Remove</Button>
          </div>
          <HrSearchPicker label={`Reviewer for ${p.person.name}`} value={p.reviewer} onChange={(reviewer) => setPeople(people.map((x) => (x === p ? { ...x, reviewer } : x)))} search={hrPerfApi.people} searchKey="perf-people" />
        </div>
      ))}
    </HrSheetForm>
  );
}

function EditDates({ cycle, onClose, onDone }: Readonly<PanelProps>) {
  const [name, setName] = useState(cycle.name);
  const [phases, setPhases] = useState(cycle.cycle.phases);
  const [publishOn, setPublishOn] = useState(cycle.cycle.publishOn);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const action = useAction();
  const set = (patch: { phases: typeof phases }) => setPhases(patch.phases);
  return (
    <HrSheetForm
      title="Edit dates"
      description="Only the name and dates can change after opening."
      onClose={onClose}
      saving={action.busy}
      // Each date's own error stands under it, so the foot does not repeat it.
      problem={action.problem ?? (Object.keys(errors).length > 0 ? "Check the marked dates." : null)}
      onSubmit={() => {
        const parsed = hrPerfCycleDatesSchema.safeParse({ version: cycle.version, name, phases, publishOn });
        setErrors(parsed.success ? {} : fieldErrors(parsed.error.issues));
        action.clear();
        if (parsed.success) action.run(() => hrPerfApi.saveDates(cycle.id, parsed.data), onDone);
      }}
    >
      <HrField label="Name" required error={errors.name}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />}</HrField>
      {(["GOALS", "SELF", "PEER", "REVIEW", "CALIBRATION"] as const).map((step) => <PhaseDates key={step} step={step} phases={phases} errors={errors} set={set} />)}
      <HrField label="Publishing planned for" required error={errors.publishOn}>{(p) => <Input {...p} className="min-h-[44px]" type="date" value={publishOn} onChange={(e) => setPublishOn(e.target.value)} />}</HrField>
    </HrSheetForm>
  );
}

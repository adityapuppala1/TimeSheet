/**
 * WHAT: Org 360 > "Modules" (/platform-admin/organizations/:id): where one workspace differs from its plan. Each row follows
 * the plan, or is on or off for this workspace whatever the plan says.
 * WHY staged as {row, answer}: like "Modules by plan", the list is put on top of what somebody else saved in the meantime.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { ACCESS_CATALOGUE, accessChildren, accessTitle, applyExceptionChange, exceptionNeededBy, exceptionOf, limitToTier, planCells, planDifference, planItemTitle, tierLockReason, withExceptions, type OrgPlanAccessView, type PlanExceptions, type PlanExceptionValue } from "@timesheet/shared";
import { AccessDetails } from "../../components/access/AccessDetails";
import { AccessFilters } from "../../components/access/AccessFilters";
import { AccessList } from "../../components/access/AccessList";
import { AccessMatrix, useFolds, type MatrixColumn } from "../../components/access/AccessMatrix";
import { NotSaved, PreviewError } from "../../components/access/ReviewParts";
import { StateLegend } from "../../components/access/AccessCellView";
import { matrixRows, titles, type RowFacts, type StatusFilter } from "../../components/access/access-model";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../../components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select";
import { Skeleton } from "../../components/ui/skeleton";
import { toast } from "../../components/ui/toaster";
import { runInBackground } from "../../lib/run-in-background";
import { useMediaQuery } from "../../lib/use-media-query";
import { cn } from "../../lib/utils";
import { planAccessApi } from "../../services/platform-admin-api";
import { ConsoleSection } from "./console-ui";
import { AskWider, CONFIRM_BTN, DifferenceLines, explained, isConflict, isLocked, orgPlanAccessKey, pageTitle, problemsOf, SomebodySaved, TIER_NAME, UnsavedBar, type WideChange } from "./plan-access-ui";

interface Answer {
  key: string;
  value: PlanExceptionValue;
}
type Setting = PlanExceptionValue | "mixed";

const FILTERS: readonly { value: StatusFilter; label: string }[] = [
  { value: "all", label: "All modules" },
  { value: "changed", label: "Has an exception" },
  { value: "off", label: "Off in this workspace" },
  { value: "unsaved", label: "Unsaved changes" }
];
const ANSWERS: Record<PlanExceptionValue, string> = { tier: "Follows the plan", on: "On", off: "Off" };

/** All three always: "On" where the plan has it today keeps it when the plan changes. */
const CHOICES = ["tier", "on", "off"] as const;

export function WorkspaceModules({ orgId, canEdit }: Readonly<{ orgId: string; canEdit: boolean }>) {
  const view = useQuery({ queryKey: orgPlanAccessKey(orgId), queryFn: () => planAccessApi.org(orgId), staleTime: Infinity, refetchOnWindowFocus: false, enabled: orgId !== "" });
  const plan = view.data ? `the ${TIER_NAME[view.data.tier]} plan` : "its plan";
  return (
    <ConsoleSection
      title="Modules"
      description={`What this workspace has. Everything follows ${plan} unless you say otherwise here. A saved change reaches the workspace within a few seconds, and nothing is deleted.`}
      bodyClassName="grid min-w-0 gap-3"
    >
      {view.isLoading && <Skeleton className="h-64 w-full" aria-label="Loading the modules" />}
      {view.isError && !view.data && <PreviewError title="The modules could not be loaded" onRetry={() => runInBackground(view.refetch())} />}
      {view.data && <Editor orgId={orgId} view={view.data} canEdit={canEdit} reload={() => view.refetch()} />}
    </ConsoleSection>
  );
}

const answered = (view: OrgPlanAccessView, answers: readonly Answer[]) => answers.reduce<PlanExceptions>((all, a) => applyExceptionChange(view.tierChoice, all, a.key, a.value), view.exceptions);
const sameExceptions = (view: OrgPlanAccessView, a: PlanExceptions, b: PlanExceptions) => ACCESS_CATALOGUE.every((e) => exceptionOf(view.tierChoice, a, e.key) === exceptionOf(view.tierChoice, b, e.key));

function Editor({ orgId, view, canEdit, reload }: Readonly<{ orgId: string; view: OrgPlanAccessView; canEdit: boolean; reload: () => Promise<unknown> }>) {
  const queryClient = useQueryClient();
  const phone = useMediaQuery("(max-width: 767px)");
  const folds = useFolds(["always", "admin"]);
  const [staged, setStaged] = useState<Answer[]>([]);
  const [ask, setAsk] = useState<WideChange | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [details, setDetails] = useState<string | null>(null);
  const [column, setColumn] = useState("workspace");
  const [search, setSearch] = useState("");
  const [area, setArea] = useState("all");
  const [status, setStatus] = useState<StatusFilter>("all");

  const tier = view.tierChoice;
  const now = useMemo(() => {
    const exceptions = answered(view, staged);
    const settings = (from: PlanExceptions): Record<string, Setting> => Object.fromEntries(ACCESS_CATALOGUE.map((e) => [e.key, exceptionOf(tier, from, e.key)]));
    // What this tier can never have is off, whatever an exception from a higher plan says.
    const cells = (choice: Parameters<typeof planCells>[0]) => planCells(limitToTier(view.tier, choice), view.limits);
    return {
      exceptions,
      plan: cells(tier),
      workspace: cells(withExceptions(tier, exceptions)),
      saved: cells(withExceptions(tier, view.exceptions)),
      settings: settings(exceptions),
      savedSettings: settings(view.exceptions)
    };
  }, [tier, view, staged]);

  const cellFor = (col: string, key: string) => {
    const never = tierLockReason(view.tier, key);
    if (never) return { ...(col === "plan" ? now.plan : now.workspace)[key], reason: never };
    if (col === "plan") return explained(key, now.plan[key]);
    const cell = now.workspace[key];
    const neededBy = cell.state === "on" && now.plan[key].state !== "on" && now.settings[key] === "tier" ? exceptionNeededBy(tier, now.exceptions, key) : [];
    return neededBy.length > 0 ? { ...cell, reason: `On here because it is needed by ${titles(neededBy)}.` } : explained(key, cell);
  };
  const changed = (col: string, key: string) => col !== "plan" && (now.workspace[key].state !== now.saved[key].state || now.settings[key] !== now.savedSettings[key]);
  const facts: RowFacts = {
    changed: (key) => now.settings[key] !== "tier",
    off: (key) => ["off", "partly"].includes(now.workspace[key].state),
    unavailable: () => false,
    unsaved: (key) => changed("workspace", key)
  };
  const rows = matrixRows({ search, area, status }, facts);
  const count = ACCESS_CATALOGUE.filter((e) => accessChildren(e.key).length === 0 && now.settings[e.key] !== "tier").length;

  const stage = (answer: Answer) => {
    const next = [...staged, answer];
    setStaged(sameExceptions(view, answered(view, next), view.exceptions) ? [] : next);
  };
  const answer = (key: string, value: PlanExceptionValue) => {
    const difference = planDifference(withExceptions(tier, now.exceptions), withExceptions(tier, applyExceptionChange(tier, now.exceptions, key, value)));
    const family = new Set([key, ...accessChildren(key).map((c) => c.key)]);
    const brings = difference.starts.filter((k) => !family.has(k));
    const alsoStops = difference.stops.filter((s) => !family.has(s.key));
    if (brings.length + alsoStops.length === 0) return stage({ key, value });
    setAsk({ title: `${accessTitle(key)}: ${ANSWERS[value].toLowerCase()} for this workspace?`, brings, alsoStops, apply: () => stage({ key, value }) });
  };

  const save = useMutation({
    mutationFn: (acknowledge: boolean) => planAccessApi.saveOrg(orgId, now.exceptions, view.version, acknowledge),
    onSuccess: (next) => {
      queryClient.setQueryData(orgPlanAccessKey(orgId), next);
      setStaged([]);
      setReviewing(false);
      setConflict(false);
      for (const key of ["org-overrides", "org-timeline"]) runInBackground(queryClient.invalidateQueries({ queryKey: ["platform-admin", key, orgId] }));
      toast.success("Modules saved", { description: "The change reaches the workspace within a few seconds." });
    },
    onError: (error) => {
      if (!isConflict(error)) return setProblems(problemsOf(error));
      setReviewing(false);
      setConflict(true);
    }
  });

  const picker = (key: string) =>
    isLocked(key) ? null : (
      <AnswerPicker name={accessTitle(key)} value={now.settings[key]} never={tierLockReason(view.tier, key)} disabled={!canEdit || save.isPending} onChange={(value) => answer(key, value)} />
    );
  const columns: MatrixColumn[] = [
    { key: "plan", label: `${TIER_NAME[view.tier]} plan` },
    { key: "workspace", label: "This workspace" }
  ];
  const table = {
    columns: phone ? columns.slice(1) : [...columns, { key: "answer", label: "Setting" }],
    rows,
    folds,
    narrowed: search.trim() !== "" || status !== "all" || area !== "all",
    cellFor,
    changed,
    locked: () => true,
    slot: (col: string, key: string) => (phone || col === "answer" ? picker(key) : undefined),
    onToggle: () => {},
    onDetails: (key: string, col?: string) => {
      if (col) setColumn(col);
      setDetails(key);
    },
    caption: "What this workspace has, next to its plan",
    minWidth: "min-w-[40rem]"
  };

  return (
    <>
      <p className="text-sm text-muted-foreground">
        {differsText(count)}
        {view.onTrial && ` It is on a trial of ${TIER_NAME[view.tier]}; when the trial ends the exceptions stay, on top of the next plan.`}
      </p>
      {!canEdit && <p className="text-sm text-muted-foreground">You can look at this. Changing it needs an owner or operations account.</p>}
      <AccessFilters search={search} onSearch={setSearch} status={status} statuses={FILTERS} onStatus={setStatus} area={area} onArea={setArea} />
      {rows.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">No module matches. Clear the search or the filters.</p>}
      {rows.length > 0 && !phone && <AccessMatrix {...table} />}
      {rows.length > 0 && phone && <AccessList {...table} />}
      <StateLegend states={["on", "partly", "off", "always_on"]} />

      {conflict && (
        <SomebodySaved
          onLoad={() => {
            setConflict(false);
            runInBackground(reload());
          }}
        />
      )}
      {staged.length > 0 && (
        <UnsavedBar
          text="Unsaved changes to the modules of this workspace"
          what="this workspace's modules"
          blocked={conflict}
          onDiscard={() => setStaged([])}
          onReview={() => {
            setProblems([]);
            setReviewing(true);
          }}
        />
      )}
      {ask && <AskWider ask={ask} onClose={() => setAsk(null)} />}
      {reviewing && <Review orgId={orgId} view={view} exceptions={now.exceptions} saving={save.isPending} problems={problems} onSave={(ack) => save.mutate(ack)} onClose={() => setReviewing(false)} />}
      <AccessDetails entryKey={details} column={column} columns={columns} onColumn={setColumn} cellFor={cellFor} onOpen={setDetails} onClose={() => setDetails(null)} pageName={pageTitle} />
    </>
  );
}

function differsText(count: number): string {
  if (count === 0) return "No exceptions: it has exactly what the plan includes.";
  return count === 1 ? "1 part has its own setting." : `${count} parts have their own setting.`;
}

function AnswerPicker({ name, value, never, disabled, onChange }: Readonly<{ name: string; value: Setting; never: string | null; disabled: boolean; onChange: (value: PlanExceptionValue) => void }>) {
  // Nothing to choose. An answer kept from a higher plan has no effect, and can still be taken back.
  if (never && value === "tier") return <span className="block min-h-[44px] content-center text-xs text-muted-foreground" title={never}>Not available<span className="sr-only">. {never}</span></span>;
  return (
    <Select value={value === "mixed" ? "" : value} onValueChange={(v) => onChange(v as PlanExceptionValue)} disabled={disabled}>
      <SelectTrigger aria-label={`${name} for this workspace`} className={cn("min-h-[44px] w-full text-left", value !== "tier" && "border-primary/60 font-medium")}>
        <SelectValue placeholder="Parts differ" />
      </SelectTrigger>
      <SelectContent>
        {/* "On" cannot be newly chosen where the plan can never have it; a stored one is still shown. */}
        {CHOICES.filter((v) => !never || v !== "on" || value === "on").map((v) => (
          <SelectItem key={v} value={v}>
            {never && v === "on" ? "On (no effect on this plan)" : ANSWERS[v]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function Review(props: Readonly<{ orgId: string; view: OrgPlanAccessView; exceptions: PlanExceptions; saving: boolean; problems: string[]; onSave: (acknowledged: boolean) => void; onClose: () => void }>) {
  const { orgId, view, exceptions, saving, problems, onSave, onClose } = props;
  const [agreed, setAgreed] = useState(false);
  const preview = useQuery({ queryKey: [...orgPlanAccessKey(orgId), "preview", view.version, exceptions], queryFn: () => planAccessApi.previewOrg(orgId, exceptions), gcTime: 0, staleTime: 0, retry: false });
  const beyond = preview.data?.beyondPlan ?? [];
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Check before saving</DialogTitle>
          <DialogDescription>Nothing is deleted. Next you are asked for a reason, and it is kept in the audit trail.</DialogDescription>
        </DialogHeader>
        <NotSaved problems={problems} />
        {preview.isLoading && <Skeleton className="h-32 w-full" aria-label="Working out the effect" />}
        {preview.isError && <PreviewError onRetry={() => runInBackground(preview.refetch())} />}
        {preview.data && <DifferenceLines difference={preview.data} />}
        {beyond.length > 0 && (
          <label htmlFor="beyond-plan" className="flex min-h-[44px] min-w-0 cursor-pointer items-start gap-3 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm">
            <Checkbox id="beyond-plan" className="mt-0.5" checked={agreed} onCheckedChange={(v) => setAgreed(v === true)} />
            <span className="min-w-0">{`Yes, give this workspace more than the ${TIER_NAME[view.tier]} plan includes: ${beyond.map(planItemTitle).join(", ")}.`}</span>
          </label>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" className="min-h-[44px]" onClick={onClose}>
            Keep editing
          </Button>
          <Button className={CONFIRM_BTN} disabled={saving || !preview.data || (beyond.length > 0 && !agreed)} onClick={() => onSave(agreed)}>
            {saving ? "Saving…" : "Save changes"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

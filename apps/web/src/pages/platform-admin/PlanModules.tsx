/**
 * WHAT: Plan tiers > "Modules by plan" (/platform-admin/plan-tiers): which modules and parts each plan includes. The same
 * matrix as a workspace's "Roles & access", with plans as columns. Staged, checked with the server's preview, then saved.
 * WHY the staged edits are a list of switches and not a finished choice: when another operator saves first, the list is put
 * on top of their version and nothing of either is lost.
 */
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { ACCESS_CATALOGUE, accessChildren, accessTitle, applyPlanChange, limitToTier, planCells, planChangeBrings, planDifference, tierLockReason, BUDDY_NOT_READY, BUDDY_PLAN_LATER, BUDDY_PRIVATE_REVIEW, type AccessCell, type PlanAccessPreview, type PlanAccessView, type PlanChange, type PlanChoice, type PlanTier, type PlanTierAccess } from "@timesheet/shared";
import { AccessDetails } from "../../components/access/AccessDetails";
import { AccessFilters } from "../../components/access/AccessFilters";
import { AccessList } from "../../components/access/AccessList";
import { AccessMatrix, useFolds, type MatrixColumn } from "../../components/access/AccessMatrix";
import { NotSaved, PreviewError } from "../../components/access/ReviewParts";
import { StateLegend } from "../../components/access/AccessCellView";
import { matrixRows, type RowFacts, type StatusFilter } from "../../components/access/access-model";
import { Button } from "../../components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../../components/ui/dialog";
import { Label } from "../../components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select";
import { Skeleton } from "../../components/ui/skeleton";
import { toast } from "../../components/ui/toaster";
import { runInBackground } from "../../lib/run-in-background";
import { useMediaQuery } from "../../lib/use-media-query";
import { planAccessApi } from "../../services/platform-admin-api";
import { ConsoleSection } from "./console-ui";
import { AskWider, CONFIRM_BTN, DifferenceLines, explained, isConflict, isLocked, pageTitle, PLAN_ACCESS_KEY, problemsOf, SomebodySaved, TIER_NAME, UnsavedBar, type WideChange } from "./plan-access-ui";

type Staged = Partial<Record<PlanTier, PlanChange[]>>;

const FILTERS: readonly { value: StatusFilter; label: string }[] = [
  { value: "all", label: "All modules" },
  { value: "changed", label: "Different between plans" },
  { value: "off", label: "Left out of a plan" },
  { value: "unsaved", label: "Unsaved changes" }
];

/** Parts with a switch here that are not built yet, by the setting that waits for each. */
const NOT_BUILT = ([["buddy.files", "filesEnabled"], ["buddy.ai", "aiCatchUp"]] as const).filter(([, setting]) => BUDDY_NOT_READY[setting]).map(([key]) => ACCESS_CATALOGUE.find((e) => e.key === key)!.title);

const BE = NOT_BUILT.length > 1 ? "are" : "is";
const notBuiltNote = NOT_BUILT.length ? ` ${NOT_BUILT.join(" and ")} ${BE} not available yet, so On has no effect.` : "";

const laterNote = BUDDY_PLAN_LATER.length ? ` Parts that come later, with no switch in any plan: ${BUDDY_PLAN_LATER.map((p) => p.title).join(" and ")}.` : "";
/** Private chat has a switch here, but a plan alone does not open it before the outside review. */
const privateNote = BUDDY_PRIVATE_REVIEW === null ? " No outside team has reviewed Private chat yet: until then, On has an effect only on a test server set up for its trial." : "";
/** Said under the table. Nothing, once every part is built, reviewed and in the plans. */
const buddyNote = `${laterNote}${notBuiltNote}${privateNote}`;

const workspacesText = (n: number) => (n === 1 ? "1 workspace" : `${n} workspaces`);
const isOut = (cell: AccessCell) => cell.state === "off" || cell.state === "partly";

interface TierDraft {
  row: PlanTierAccess;
  choice: PlanChoice;
  cells: Record<string, AccessCell>;
  saved: Record<string, AccessCell>;
  dirty: boolean;
}

const sameCells = (a: TierDraft["cells"], b: TierDraft["cells"]) => ACCESS_CATALOGUE.every((e) => a[e.key].state === b[e.key].state);

function draftOf(row: PlanTierAccess, changes: readonly PlanChange[] = []): TierDraft {
  const choice = changes.reduce<PlanChoice>(applyPlanChange, { capabilities: row.capabilities, denies: row.denies });
  // What a tier can never have is off whatever is stored, so nothing reads as included.
  const cells = planCells(limitToTier(row.tier, choice), row.limits);
  const saved = planCells(limitToTier(row.tier, row), row.limits);
  return { row, choice, cells, saved, dirty: !sameCells(cells, saved) };
}

function withTier(view: PlanAccessView, latest: PlanAccessView, tier: PlanTier): PlanAccessView {
  const saved = latest.tiers.find((t) => t.tier === tier);
  return { tiers: view.tiers.map((t) => (saved && t.tier === tier ? saved : t)) };
}

export function PlanModules({ canEdit }: Readonly<{ canEdit: boolean }>) {
  const view = useQuery({ queryKey: PLAN_ACCESS_KEY, queryFn: planAccessApi.get, staleTime: Infinity, refetchOnWindowFocus: false });
  return (
    <div id="plan-modules" className="scroll-mt-20">
      <ConsoleSection
        title="Modules by plan"
        description="Choose what each plan includes, down to single parts. A saved change reaches every workspace on the plan within a few seconds. Nothing is deleted: what is left out comes back with its data when it is included again."
        bodyClassName="grid min-w-0 gap-3"
      >
        {view.isLoading && <Skeleton className="h-96 w-full" aria-label="Loading the modules" />}
        {view.isError && !view.data && <PreviewError title="The modules could not be loaded" onRetry={() => runInBackground(view.refetch())} />}
        {view.data && <Editor view={view.data} canEdit={canEdit} reload={() => view.refetch()} />}
      </ConsoleSection>
    </div>
  );
}

function Editor({ view, canEdit, reload }: Readonly<{ view: PlanAccessView; canEdit: boolean; reload: () => Promise<unknown> }>) {
  const queryClient = useQueryClient();
  const phone = useMediaQuery("(max-width: 767px)");
  const folds = useFolds(["always", "admin"]);
  const [staged, setStaged] = useState<Staged>({});
  const [ask, setAsk] = useState<WideChange | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [details, setDetails] = useState<string | null>(null);
  const [focus, setFocus] = useState<PlanTier>("TEAM");
  const [search, setSearch] = useState("");
  const [area, setArea] = useState("all");
  const [status, setStatus] = useState<StatusFilter>("all");

  const drafts = useMemo(() => view.tiers.map((row) => draftOf(row, staged[row.tier])), [view, staged]);
  const draft = (tier: string) => drafts.find((d) => d.row.tier === tier)!;
  const cellFor = (tier: string, key: string) => {
    const never = tierLockReason(tier as PlanTier, key);
    return never ? { ...draft(tier).cells[key], reason: never } : explained(key, draft(tier).cells[key]);
  };
  const changed = (tier: string, key: string) => draft(tier).cells[key].state !== draft(tier).saved[key].state;
  const shown = phone ? drafts.filter((d) => d.row.tier === focus) : drafts;
  const dirty = drafts.filter((d) => d.dirty);

  const facts: RowFacts = {
    changed: (key) => new Set(drafts.map((d) => d.cells[key].state)).size > 1,
    off: (key) => shown.some((d) => isOut(d.cells[key])),
    unavailable: () => false,
    unsaved: (key) => shown.some((d) => changed(d.row.tier, key))
  };
  const rows = matrixRows({ search, area, status }, facts);

  const stage = (tier: PlanTier, change: PlanChange) =>
    setStaged((all) => {
      const next = [...(all[tier] ?? []), change];
      return { ...all, [tier]: draftOf(draft(tier).row, next).dirty ? next : [] };
    });
  const toggle = (column: string, key: string, on: boolean) => {
    const tier = column as PlanTier;
    const { choice } = draft(tier);
    const change = { key, on };
    const family = new Set([key, ...accessChildren(key).map((c) => c.key)]);
    const brings = planChangeBrings(choice, change);
    const alsoStops = on ? [] : planDifference(choice, applyPlanChange(choice, change)).stops.filter((s) => !family.has(s.key));
    if (brings.length + alsoStops.length === 0) return stage(tier, change);
    const title = on ? `Switch on what ${accessTitle(key)} needs too?` : `Take ${accessTitle(key)} out of ${TIER_NAME[tier]}?`;
    setAsk({ title, brings, alsoStops, apply: () => stage(tier, change) });
  };

  const save = useMutation({
    /** One plan after the other: each has its own version, and a refused one leaves the ones before it saved. */
    mutationFn: async () => {
      for (const { row, choice } of dirty) {
        const latest = await planAccessApi.save(row.tier, { capabilities: choice.capabilities, denies: choice.denies }, row.version);
        // Only the saved plan: another one that moved meanwhile has to be refused, not merged unseen.
        queryClient.setQueryData<PlanAccessView>(PLAN_ACCESS_KEY, (old) => old && withTier(old, latest, row.tier));
        setStaged((all) => ({ ...all, [row.tier]: [] }));
      }
    },
    onSuccess: () => {
      setReviewing(false);
      setConflict(false);
      toast.success("Plans saved", { description: "The change reaches every workspace within a few seconds." });
    },
    onError: (error) => {
      if (!isConflict(error)) return setProblems(problemsOf(error));
      setReviewing(false);
      setConflict(true);
    },
    onSettled: () => {
      runInBackground(queryClient.invalidateQueries({ queryKey: ["platform-admin", "plan-tier-limits"] }));
      runInBackground(queryClient.invalidateQueries({ queryKey: ["platform-admin", "org-plan-access"] }));
    }
  });

  const columns: MatrixColumn[] = drafts.map(({ row }) => ({
    key: row.tier,
    label: TIER_NAME[row.tier],
    header: (
      <span className="grid min-h-[44px] content-center">
        <span className="text-sm">{TIER_NAME[row.tier]}</span>
        <span className="font-normal text-muted-foreground">{workspacesText(row.workspaces)}</span>
      </span>
    )
  }));
  const table = {
    columns: phone ? columns.filter((c) => c.key === focus) : columns,
    rows,
    folds,
    narrowed: search.trim() !== "" || status !== "all" || area !== "all",
    cellFor,
    changed,
    locked: (key: string, column: string) => isLocked(key) || tierLockReason(column as PlanTier, key) !== null,
    onToggle: toggle,
    onDetails: (key: string, column?: string) => {
      if (column) setFocus(column as PlanTier);
      setDetails(key);
    },
    disabled: !canEdit || save.isPending,
    caption: "Which modules each plan includes",
    minWidth: "min-w-[36rem]"
  };

  return (
    <>
      {!canEdit && <p className="text-sm text-muted-foreground">You can look at this. Changing it needs an owner, operations or billing account.</p>}
      <AccessFilters search={search} onSearch={setSearch} status={status} statuses={FILTERS} onStatus={setStatus} area={area} onArea={setArea} />
      {phone && (
        <div className="grid gap-1.5">
          <Label htmlFor="plan-modules-tier">Plan</Label>
          <Select value={focus} onValueChange={(v) => setFocus(v as PlanTier)}>
            <SelectTrigger id="plan-modules-tier" className="min-h-[44px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {drafts.map(({ row }) => (
                <SelectItem key={row.tier} value={row.tier}>{`${TIER_NAME[row.tier]} (${workspacesText(row.workspaces)})`}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      {rows.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">No module matches. Clear the search or the filters.</p>}
      {rows.length > 0 && !phone && <AccessMatrix {...table} />}
      {rows.length > 0 && phone && <AccessList {...table} />}
      <StateLegend states={["on", "partly", "off", "always_on"]} />
      {buddyNote && <p className="text-xs text-muted-foreground">{`Buddy Chat.${buddyNote}`}</p>}
      <p className="text-xs text-muted-foreground">The price list on the public site leaves out what is taken away here. It does not add anything by itself.</p>

      {conflict && (
        <SomebodySaved
          onLoad={() => {
            setConflict(false);
            runInBackground(reload());
          }}
        />
      )}
      {dirty.length > 0 && (
        <UnsavedBar
          text={`Unsaved changes for ${dirty.map((d) => TIER_NAME[d.row.tier]).join(", ")}`}
          what="the plans"
          blocked={conflict}
          onDiscard={() => setStaged({})}
          onReview={() => {
            setProblems([]);
            setReviewing(true);
          }}
        />
      )}
      {ask && <AskWider ask={ask} onClose={() => setAsk(null)} />}
      {reviewing && <Review drafts={dirty} saving={save.isPending} problems={problems} onSave={() => save.mutate()} onClose={() => setReviewing(false)} />}
      <AccessDetails
        entryKey={details}
        column={focus}
        columns={columns}
        onColumn={(c) => setFocus(c as PlanTier)}
        cellFor={cellFor}
        onOpen={setDetails}
        onClose={() => setDetails(null)}
        pageName={pageTitle}
      />
    </>
  );
}

function affectedText({ total, affected }: PlanAccessPreview["workspaces"]): string {
  if (total === 0) return "No workspace is on this plan.";
  const rest = total > affected ? " The others have an exception that already says so." : "";
  return `${affected} of ${workspacesText(total)} on this plan ${affected === 1 ? "is" : "are"} affected.${rest}`;
}

function Review({ drafts, saving, problems, onSave, onClose }: Readonly<{ drafts: TierDraft[]; saving: boolean; problems: string[]; onSave: () => void; onClose: () => void }>) {
  const previews = useQueries({
    queries: drafts.map(({ row, choice }) => ({
      queryKey: [...PLAN_ACCESS_KEY, "preview", row.tier, row.version, choice],
      queryFn: () => planAccessApi.preview(row.tier, { capabilities: choice.capabilities, denies: choice.denies }),
      gcTime: 0,
      staleTime: 0,
      retry: false
    }))
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Check before saving</DialogTitle>
          <DialogDescription>Nothing is deleted. Including something again brings it back with its data. The change reaches every workspace within a few seconds.</DialogDescription>
        </DialogHeader>
        <NotSaved problems={problems} />
        {drafts.map(({ row }, i) => (
          <section key={row.tier} aria-label={TIER_NAME[row.tier]} className="grid min-w-0 gap-3 rounded-lg border border-border p-3">
            <h3 className="text-sm font-semibold">{TIER_NAME[row.tier]}</h3>
            {previews[i]?.isLoading && <Skeleton className="h-24 w-full" aria-label="Working out the effect" />}
            {previews[i]?.isError && <PreviewError onRetry={() => runInBackground(previews[i].refetch())} />}
            {previews[i]?.data && (
              <>
                <p className="text-sm">{affectedText(previews[i].data.workspaces)}</p>
                <DifferenceLines difference={previews[i].data} />
              </>
            )}
          </section>
        ))}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" className="min-h-[44px]" onClick={onClose}>
            Keep editing
          </Button>
          <Button className={CONFIRM_BTN} disabled={saving || !previews.every((p) => p.data)} onClick={onSave}>
            {saving ? "Saving…" : "Save changes"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

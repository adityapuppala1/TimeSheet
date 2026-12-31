/**
 * The agent roster — named teammates, what each is allowed to do, what it has been doing, and what
 * it has spent.
 *
 * WHY THE AUTONOMY LEVEL IS ON EVERY CAPABILITY CHIP AND NOT SUMMARISED PER AGENT: a bundle's
 * capabilities can sit at different levels — one proposing, one applying — and a single headline
 * badge would round that off in whichever direction reads better. The level shown is the RESOLVED
 * one from the server, clamps included, so the roster cannot advertise authority a run would not
 * actually get.
 *
 * WHY A GALLERY OF TEMPLATES RATHER THAN AN EMPTY "create agent" FORM: the interesting question for
 * somebody arriving here is "what could one of these do for me", and a blank form answers it with
 * homework. The templates are assembled only from capabilities that already exist, and installing
 * one produces an ordinary profile the admin owns and can edit.
 *
 * WHY EVERY NEW AGENT LANDS SWITCHED OFF: an administrator should read the resolved autonomy of the
 * bundle on this page before anything runs. Nothing here turns itself on.
 *
 * WHO renders this: `App.tsx` at `/app/agents`.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  Ban,
  Bot,
  CheckCircle2,
  Coins,
  History,
  Loader2,
  Lock,
  Plus,
  Scale,
  ShieldAlert,
  Sparkles,
  Trash2,
  Users,
  Zap
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Progress } from "../components/ui/progress";
import { Skeleton } from "../components/ui/skeleton";
import { StatCard } from "../components/ui/stat-card";
import { Switch } from "../components/ui/switch";
import { Textarea } from "../components/ui/textarea";
import { toast } from "../components/ui/toaster";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/ui/tooltip";
import { cn } from "../lib/utils";
import { useAuthStore } from "../store/auth";
import { agentRosterApi, type AgentCapabilityRow, type AgentRosterEntry, type AgentTemplateRow } from "../services/api";
import { runInBackground } from "../lib/run-in-background";
import { AgentOffice } from "../components/agents-office/AgentOffice";
import { usePhoneFrame } from "../lib/phone-look";
import { PhoneEntities } from "../components/phone/settings/PhoneEntities";
import { askOnPhone, PhoneAskHost } from "../components/phone/settings/phone-ask";
import { agentTintIndex } from "../components/agents-studio/studio-model";

const serverMessage = (err: any, fallback: string) => err?.response?.data?.message ?? fallback;

/** Autonomy level → how it reads to a human. The wording matters more than the enum: "proposes,
 *  never applies" is a promise somebody can hold the product to. */
const LEVEL_COPY: Record<string, { label: string; blurb: string; tone: "secondary" | "warning" | "destructive" }> = {
  OFF: { label: "Off", blurb: "Does nothing at all.", tone: "secondary" },
  SUGGEST: { label: "Proposes", blurb: "Writes a proposal a human accepts row by row. Applies nothing itself.", tone: "secondary" },
  AUTO_APPLY: { label: "Applies", blurb: "Applies its own changes within the guardrails, and every one is undoable.", tone: "warning" },
  AUTONOMOUS: { label: "Autonomous", blurb: "Runs unattended. Only ever granted to capabilities that change no records.", tone: "destructive" }
};

const RUN_TONE: Record<string, string> = {
  COMPLETED: "text-success",
  PARTIAL: "text-warning-foreground",
  BLOCKED: "text-warning-foreground",
  FAILED: "text-destructive",
  ABORTED: "text-muted-foreground",
  RUNNING: "text-primary",
  QUEUED: "text-muted-foreground"
};

/** Four decimals only where they carry information. A model call can cost $0.0007, so rounding
 *  small spend to cents would render real usage as zero — but rendering an actual zero as "$0.0000"
 *  reads as a suspiciously precise nothing. */
const usd = (n: number) => (n === 0 ? "$0.00" : `$${n.toFixed(n < 1 ? 4 : 2)}`);

const relative = (iso: string) => {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (mins < 60) return `${Math.max(mins, 0)}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
};

export function AgentsPage() {
  const user = useAuthStore((s) => s.user);
  const queryClient = useQueryClient();
  const isSuperAdmin = user?.role === "SUPER_ADMIN";
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [galleryCategory, setGalleryCategory] = useState<string>("All");
  const [building, setBuilding] = useState(false);
  const phone = usePhoneFrame();
  const [phoneOpen, setPhoneOpen] = useState<string | null>(null);
  /** The agent picked in the Studio (or on its card) — the stage dollies to it and its card is ringed. */
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);

  const roster = useQuery({ queryKey: ["agents"], queryFn: agentRosterApi.list, retry: false });
  const ledger = useQuery({ queryKey: ["agents", "ledger"], queryFn: agentRosterApi.ledger, retry: false });
  // The office's replay feed. 30 s is plenty for a decoration; TanStack pauses interval polling in a
  // background tab by default (refetchIntervalInBackground: false).
  const officeActivity = useQuery({
    queryKey: ["agents", "office-activity"],
    queryFn: agentRosterApi.officeActivity,
    retry: false,
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
    enabled: roster.isSuccess
  });
  const catalogue = useQuery({ queryKey: ["agents", "catalogue"], queryFn: agentRosterApi.catalogue, enabled: galleryOpen });

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["agents"] });

  const toggle = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => agentRosterApi.update(id, { enabled }),
    onSuccess: (entry) => {
      toast.success(entry.enabled ? `${entry.name} is on` : `${entry.name} is off`, {
        description: entry.enabled
          ? "It will run at the autonomy each capability resolves to — nothing higher."
          : "It will not run again until switched back on."
      });
      void invalidate();
    },
    onError: (err) => toast.error("Could not change that", { description: serverMessage(err, "Try again.") })
  });

  const install = useMutation({
    mutationFn: (templateKey: string) => agentRosterApi.install(templateKey),
    onSuccess: (entry) => {
      toast.success(`${entry.name} added`, { description: "It arrives switched off. Review what it can do, then turn it on." });
      void invalidate();
      runInBackground(queryClient.invalidateQueries({ queryKey: ["agents", "catalogue"] }));
    },
    onError: (err) => toast.error("Could not add that", { description: serverMessage(err, "Try again.") })
  });

  const retire = useMutation({
    mutationFn: (id: string) => agentRosterApi.retire(id),
    onSuccess: () => {
      toast.success("Agent retired", { description: "Its past runs and audit trail are kept — the identity is deactivated, not deleted." });
      void invalidate();
      runInBackground(queryClient.invalidateQueries({ queryKey: ["agents", "catalogue"] }));
    },
    onError: (err) => toast.error("Could not retire", { description: serverMessage(err, "Try again.") })
  });

  // A 403 here is the entitlement, not a bug — the roster is part of the AI copilot family.
  const gateMessage = (roster.error as any)?.response?.status === 403 ? serverMessage(roster.error, "") : null;

  const entries = roster.data ?? [];
  const enabledCount = entries.filter((e) => e.enabled).length;
  const spentToday = entries.reduce((sum, e) => sum + e.spentTodayUsd, 0);
  const runsToday = entries.reduce((sum, e) => sum + e.runs.total, 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
            <Bot className="h-6 w-6 text-primary" />
            Agents
          </h1>
          <p className="max-w-2xl text-sm text-muted-foreground">
            Named teammates built from capabilities this workspace already has. Each one shows exactly what it may do, what
            it has done, and what it cost.
          </p>
        </div>
        {isSuperAdmin && !gateMessage && (
          <Button onClick={() => setGalleryOpen(true)} className="min-h-[44px] shrink-0 sm:min-h-0">
            <Plus className="mr-1.5 h-4 w-4" />
            Add a teammate
          </Button>
        )}
      </div>

      {gateMessage && (
        <Card className="animate-fade-in">
          <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
            <span className="grid h-12 w-12 place-items-center rounded-full bg-muted text-muted-foreground" aria-hidden>
              <Lock className="h-5 w-5" />
            </span>
            <div className="space-y-1">
              <p className="font-medium">Agents are not part of this plan</p>
              <p className="max-w-md text-sm text-muted-foreground">{gateMessage}</p>
            </div>
          </CardContent>
        </Card>
      )}

      {roster.isLoading && (
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-24" />
            ))}
          </div>
          <Skeleton className="h-48" />
        </div>
      )}

      {roster.isError && !gateMessage && <AgentLoadError label="Agent roster unavailable" onRetry={() => roster.refetch()} />}

      {!gateMessage && roster.isSuccess && (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <StatCard label="On the roster" value={`${enabledCount} of ${entries.length} on`} icon={<Bot className="h-4 w-4" />} />
            <StatCard label="Runs, all time" value={String(runsToday)} icon={<Activity className="h-4 w-4" />} />
            <StatCard label="Spent today" value={usd(spentToday)} icon={<Coins className="h-4 w-4" />} />
          </div>

          {entries.length > 0 && (
            <AgentOffice
              entries={entries}
              selectedId={selectedAgentId}
              onSelect={setSelectedAgentId}
              canManage={isSuperAdmin}
              busy={toggle.isPending}
              onToggle={(id, enabled) => toggle.mutate({ id, enabled })}
              activity={officeActivity.data ?? null}
              onOpenDetails={(id) => {
                if (phone) return setPhoneOpen(id);
                document.getElementById(`agent-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
              }}
            />
          )}

          {entries.length === 0 ? (
            <Card className="animate-fade-in">
              <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
                <span className="grid h-12 w-12 place-items-center rounded-full bg-primary/10 text-primary" aria-hidden>
                  <Sparkles className="h-5 w-5" />
                </span>
                <div className="space-y-1">
                  <p className="font-medium">No teammates yet</p>
                  <p className="max-w-md text-sm text-muted-foreground">
                    The gallery has six, each assembled from capabilities that already run here. They arrive switched off.
                  </p>
                </div>
                {isSuperAdmin && (
                  <Button onClick={() => setGalleryOpen(true)}>
                    <Plus className="mr-1.5 h-4 w-4" />
                    Browse the gallery
                  </Button>
                )}
              </CardContent>
            </Card>
          ) : (
            <AgentList
              entries={entries}
              phone={phone}
              openId={phoneOpen}
              onOpen={setPhoneOpen}
              card={(entry) => (
                <AgentCard
                  key={entry.id}
                  entry={entry}
                  selected={entry.id === selectedAgentId}
                  onSelect={() => setSelectedAgentId(entry.id === selectedAgentId ? null : entry.id)}
                  canManage={isSuperAdmin}
                  busy={toggle.isPending || retire.isPending}
                  onToggle={(enabled) => toggle.mutate({ id: entry.id, enabled })}
                  onRetire={() => askOnPhone(`Retire ${entry.name}?`, () => retire.mutate(entry.id), { text: "It stops working. Its past runs are kept.", yes: "Retire" })}
                />
              )}
            />
          )}
          {ledger.isError ? <AgentLoadError label="Agent ledger unavailable" onRetry={() => ledger.refetch()} /> : <LedgerStrip data={ledger.data} loading={ledger.isLoading} />}
          <LedgerHistoryCard />
        </>
      )}

      <Dialog open={galleryOpen} onOpenChange={setGalleryOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle>Meet your AI teammates</DialogTitle>
            <DialogDescription>
              Each one bundles capabilities that already exist in this workspace, so adding it grants no new power. They
              arrive switched off — nothing runs until you say so.
            </DialogDescription>
          </DialogHeader>
          {catalogue.isLoading && <Skeleton className="h-64" />}
          {catalogue.isError && <AgentLoadError label="Agent gallery unavailable" onRetry={() => catalogue.refetch()} />}

          {catalogue.data && (
            <>
              {/* Category filter, in Asana's shape: the question somebody arrives with is "is there one
                  for MY job", and a flat list answers it by making them read every description. */}
              <div className="flex flex-wrap gap-1.5">
                {["All", ...(catalogue.data.categories ?? [])].map((c) => {
                  const active = galleryCategory === c;
                  return (
                    <button
                      key={c}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setGalleryCategory(c)}
                      className={cn(
                        "min-h-[44px] rounded-md px-3 py-1.5 text-sm font-medium transition-colors duration-150 focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-primary",
                        active ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:text-foreground"
                      )}
                    >
                      {c}
                    </button>
                  );
                })}
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                {(catalogue.data.templates ?? [])
                  .filter((t) => galleryCategory === "All" || t.category === galleryCategory)
                  .map((t) => (
                    <TemplateCard key={t.key} template={t} busy={install.isPending} onInstall={() => install.mutate(t.key)} />
                  ))}

                {/* "Create your own", last and always present — the gallery's job is to make the shape of
                    a teammate obvious, and the card that says "or build one" is what turns six examples
                    into a pattern. */}
                <button
                  type="button"
                  onClick={() => {
                    setGalleryOpen(false);
                    setBuilding(true);
                  }}
                  className="flex flex-col items-start gap-2 rounded-xl border border-dashed p-4 text-left transition-colors duration-200 hover:border-primary/50 hover:bg-muted/30"
                >
                  <span className="grid h-11 w-11 place-items-center rounded-full bg-muted text-muted-foreground" aria-hidden>
                    <Plus className="h-5 w-5" />
                  </span>
                  <span className="font-medium">Create your own</span>
                  <span className="text-xs text-muted-foreground">
                    Pick the capabilities yourself, scope it to projects, and give it a spending ceiling. Everything the
                    templates do, assembled by you.
                  </span>
                </button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      {building && (
        <CustomAgentDialog
          capabilities={catalogue.data?.capabilities ?? []}
          onClose={() => setBuilding(false)}
          onSaved={() => {
            void invalidate();
            runInBackground(queryClient.invalidateQueries({ queryKey: ["agents", "catalogue"] }));
          }}
        />
      )}
      <PhoneAskHost />
    </div>
  );
}

/** The roster: cards on the desktop; on the phone rows, each opening its card in a sheet. */
function AgentList({ entries, phone, openId, onOpen, card }: Readonly<{ entries: AgentRosterEntry[]; phone: boolean; openId: string | null; onOpen: (id: string | null) => void; card: (entry: AgentRosterEntry) => ReactNode }>) {
  if (!phone) return <div className="grid gap-3 xl:grid-cols-2" data-tour="agent-roster">{entries.map(card)}</div>;
  const rows = entries.map((e) => ({ id: e.id, mark: e.emoji, title: e.name, text: `${e.runs.total} runs, ${usd(e.spentTodayUsd)} today`, ...agentState(e) }));
  return (
    <div data-tour="agent-roster">
      <PhoneEntities label="Teammates" rows={rows} openId={openId} onOpen={onOpen} card={(id) => entries.filter((e) => e.id === id).map(card)} />
    </div>
  );
}

/** The card's badge, in the same words. */
function agentState(e: AgentRosterEntry) {
  if (!e.enabled) return { state: "Off", tone: "plain" as const };
  if (e.readiness.enabledButInert) return { state: "On, but idle", tone: "warn" as const };
  return { state: "On", tone: "good" as const };
}

function AgentLoadError({ label, onRetry }: { label: string; onRetry: () => void }) {
  return <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/5 p-4">
    <p className="flex items-center gap-2 text-sm"><AlertTriangle className="h-4 w-4 shrink-0 text-destructive" />{label}</p>
    <Button variant="outline" size="sm" onClick={onRetry}>Retry {label.replace(" unavailable", "").toLowerCase()}</Button>
  </div>;
}

/**
 * The agent ledger (V8 phase 5) — what the roster cost, and what it displaced where that is
 * measurable.
 *
 * WHY THE UNMEASURABLE COUNT IS SHOWN NEXT TO THE SAVING AND NOT HIDDEN: "12 hours displaced" over a
 * ledger where two thirds of the rows had no baseline is a true number that reads as a false one. The
 * split is the honest form, and it is the difference between a figure a customer can check and one they
 * will eventually stop believing.
 */
function LedgerStrip({ data, loading }: Readonly<{ data?: import("../services/api").AgentLedgerSummary; loading: boolean }>) {
  if (loading) return <Skeleton className="h-24" />;
  if (!data || data.entries === 0) {
    return (
      <Card className="animate-fade-in">
        <CardContent className="flex items-start gap-2.5 py-4 text-xs text-muted-foreground">
          <Scale className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <span>
            <strong className="font-medium text-foreground">Nothing on the ledger yet.</strong> When a teammate runs, its
            work is recorded here the way a person's is — attributed to a project, timed, and priced from real usage. Where
            this workspace's own approved hours give a baseline for the same kind of work, the time it displaced is measured
            too; where they do not, it says so rather than guessing.
          </span>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="animate-fade-in">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <Scale className="h-4 w-4 text-primary" />
          On the same ledger as human work
        </CardTitle>
        <CardDescription>
          {data.entries} recorded run{data.entries === 1 ? "" : "s"}. Counted and priced from real usage — never estimated.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-lg border bg-muted/30 p-3">
          <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Agent cost</p>
          <p className="text-xl font-semibold tabular-nums">{usd(data.totalCostUsd)}</p>
          <p className="text-[11px] text-muted-foreground">
            {data.billableCostUsd === 0 ? "None of it billable to a client" : `${usd(data.billableCostUsd)} marked billable`}
          </p>
        </div>
        <div className="rounded-lg border bg-muted/30 p-3">
          <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Time spent working</p>
          <p className="text-xl font-semibold tabular-nums">{data.totalDurationHours}h</p>
          <p className="text-[11px] text-muted-foreground">Wall clock across every run</p>
        </div>
        <div className="rounded-lg border bg-muted/30 p-3">
          <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Human time displaced</p>
          <p className="text-xl font-semibold tabular-nums">{data.measuredEntries > 0 ? `${data.displacedHours}h` : "—"}</p>
          {/* The count that keeps the figure honest. */}
          <p className="text-[11px] text-muted-foreground">
            {data.measuredEntries > 0
              ? `measured on ${data.measuredEntries} of ${data.entries} runs`
              : "no comparable approved hours to measure against"}
            {data.unmeasurableEntries > 0 && data.measuredEntries > 0 ? `; ${data.unmeasurableEntries} not measurable` : ""}
          </p>
        </div>
        <div className="rounded-lg border bg-muted/30 p-3">
          <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Busiest capability</p>
          <p className="truncate text-xl font-semibold">{data.byCapability[0]?.capability ?? "—"}</p>
          <p className="text-[11px] text-muted-foreground">
            {data.byCapability[0] ? `${data.byCapability[0].entries} run(s), ${usd(data.byCapability[0].costUsd)}` : ""}
          </p>
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * The ledger over time, and the run behind each row.
 *
 * WHY A TREND BESIDE THE TOTALS: the strip above answers "what has this cost", which is the question
 * asked once. "Is it going up, and is it displacing more than it costs" is the question asked every
 * month, and a total cannot answer it.
 *
 * WHY THE BARS ARE DRAWN BY HAND: two series over thirty days, already zero-filled server-side. A chart
 * library for this would be more code than the arithmetic and one more thing whose theme has to be
 * taught about dark mode.
 */
function LedgerHistoryCard() {
  const history = useQuery({ queryKey: ["agents", "ledger", "history"], queryFn: () => agentRosterApi.ledgerHistory(30), retry: false });
  const data = history.data;

  if (history.isLoading) return <Skeleton className="h-40" />;
  if (history.isError) return <AgentLoadError label="Agent history unavailable" onRetry={() => history.refetch()} />;
  if (!data || data.entries.length === 0) return null;

  const peakCost = Math.max(...data.daily.map((d) => d.costUsd), 0.0001);
  const peakMinutes = Math.max(...data.daily.map((d) => d.displacedMinutes), 1);

  return (
    <Card className="animate-fade-in">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <History className="h-4 w-4 text-muted-foreground" />
          The last 30 days
        </CardTitle>
        <CardDescription className="text-xs">
          Cost above, human time displaced below.{" "}
          {data.measuredDays === 0
            ? "No day in this window has a measurable displacement yet, so the lower row is empty rather than zero."
            : `Displacement is measured on ${data.measuredDays} of these 30 days; the rest are unmeasured, not zero.`}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 pt-0">
        {/* One column per day, so a gap in the data is visible as a short bar and never as a missing
            column — the spacing has to mean the same thing all the way across. */}
        <div className="flex items-end gap-[3px]" style={{ height: 72 }}>
          {data.daily.map((day) => (
            <Tooltip key={day.day}>
              <TooltipTrigger asChild>
                <div className="flex h-full flex-1 flex-col justify-end">
                  <div
                    className="rounded-t bg-primary/70"
                    /* The floor keys off ENTRIES, not cost. A day with a real run that cost nothing —
                       a deterministic capability, or a cached one — is not a day with no run, and
                       drawing it as an empty column says the opposite of what happened. */
                    style={{ height: `${Math.max(day.entries > 0 ? 4 : 0, (day.costUsd / peakCost) * 100)}%` }}
                  />
                </div>
              </TooltipTrigger>
              <TooltipContent>
                {day.day}: {usd(day.costUsd)}, {day.entries} run{day.entries === 1 ? "" : "s"}
                {day.displacedMinutes > 0 ? `, ~${day.displacedMinutes} min displaced` : ", displacement unmeasured"}
              </TooltipContent>
            </Tooltip>
          ))}
        </div>
        <div className="flex items-start gap-[3px]" style={{ height: 40 }}>
          {data.daily.map((day) => (
            <div key={day.day} className="flex h-full flex-1 flex-col">
              <div
                className="rounded-b bg-success/60"
                style={{ height: `${Math.max(day.displacedMinutes > 0 ? 3 : 0, (day.displacedMinutes / peakMinutes) * 100)}%` }}
              />
            </div>
          ))}
        </div>

        <ul className="divide-y rounded-md border">
          {data.entries.slice(0, 8).map((entry) => (
            <li key={entry.agentRunId} className="flex flex-wrap items-baseline gap-x-2 px-3 py-1.5 text-xs">
              <span className="font-medium">{entry.title}</span>
              <span className="tabular-nums">{usd(entry.costUsd)}</span>
              <span className="text-muted-foreground">
                {entry.displacedMinutes != null ? `~${entry.displacedMinutes} min displaced — ${entry.displacedBasis}` : "displacement not measurable"}
              </span>
              <span className="ml-auto text-muted-foreground">{new Date(entry.occurredAt).toLocaleDateString()}</span>
            </li>
          ))}
        </ul>
        {data.entries.length > 8 && (
          <p className="text-[11px] text-muted-foreground">
            Showing the 8 most recent of {data.entries.length} in this window.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * A teammate's identity colour, derived from its key.
 *
 * WHY DERIVED RATHER THAN CHOSEN: a roster is scanned, not read, and colour is what makes six cards
 * distinguishable at a glance. Deriving it means a new template gets a stable colour with nobody
 * picking one, and the same teammate is the same colour everywhere it appears.
 */
const AVATAR_TINTS = [
  "bg-lime-300 text-lime-950",
  "bg-violet-300 text-violet-950",
  "bg-orange-300 text-orange-950",
  "bg-emerald-300 text-emerald-950",
  "bg-sky-300 text-sky-950",
  "bg-pink-300 text-pink-950"
];

export function agentTint(key: string): string {
  // The hash lives in the Studio's model so a card's tint and its 3D character's body cannot drift.
  return AVATAR_TINTS[agentTintIndex(key)];
}

/**
 * One gallery card: a coloured identity mark, a sentence about what it does FOR you, its skills in
 * human words, and the capability ids demoted behind a disclosure — an admin verifying the claim needs
 * them, and nobody browsing does.
 */
function TemplateCard({ template, busy, onInstall }: Readonly<{ template: AgentTemplateRow; busy: boolean; onInstall: () => void }>) {
  return (
    <div
      className={cn(
        "flex flex-col gap-3 rounded-xl border p-4 transition-all duration-200",
        template.installed ? "bg-muted/40" : "hover:border-primary/40 hover:shadow-xs"
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <span className={cn("grid h-11 w-11 shrink-0 place-items-center rounded-full text-xl", agentTint(template.key))} aria-hidden>
          {template.emoji}
        </span>
        {template.installed ? (
          <Badge variant="secondary" className="gap-1 text-[10px]">
            <CheckCircle2 className="h-2.5 w-2.5" />
            On the roster
          </Badge>
        ) : (
          <Button size="sm" variant="outline" disabled={busy} onClick={onInstall}>
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Add"}
          </Button>
        )}
      </div>

      <div className="space-y-1">
        <p className="font-medium">{template.name}</p>
        <p className="text-xs text-muted-foreground">{template.description}</p>
      </div>

      {template.skills.length > 0 && (
        <div className="space-y-1">
          <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Skills</p>
          <div className="flex flex-wrap gap-1">
            {template.skills.map((skill) => (
              <span key={skill} className="rounded bg-muted px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-muted-foreground">
                {skill}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* A disclosure is a target as much as a button is. `py-2` gives the summary a thumb-sized row
          on a phone without changing how it reads on a desktop. */}
      <details className="text-[11px] text-muted-foreground">
        <summary className="min-h-[44px] cursor-pointer py-3 sm:min-h-0 sm:py-0">What it actually calls</summary>
        <div className="mt-1 flex flex-wrap gap-1">
          {template.capabilities.map((c) => (
            <span key={c} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px]">
              {c}
            </span>
          ))}
        </div>
      </details>
    </div>
  );
}

/**
 * "Create your own" — the same fields the templates fill in, exposed.
 *
 * WHY EACH CAPABILITY SHOWS ITS CEILING AND ITS UNTRUSTED-INPUT FLAG WHILE BEING CHOSEN: those two
 * facts decide whether the resulting teammate can act or only propose. Discovering that after creating
 * it is how somebody concludes the feature is broken, so the picker states it up front.
 */
function CustomAgentDialog({
  capabilities,
  onClose,
  onSaved
}: Readonly<{ capabilities: AgentCapabilityRow[]; onClose: () => void; onSaved: () => void }>) {
  const [name, setName] = useState("");
  const [emoji, setEmoji] = useState("🤖");
  const [description, setDescription] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const [budget, setBudget] = useState("");

  const save = useMutation({
    mutationFn: () =>
      agentRosterApi.create({
        name: name.trim(),
        emoji,
        description: description.trim() || null,
        capabilities: chosen,
        maxCostUsdPerDay: budget ? Number(budget) : null
      }),
    onSuccess: (entry) => {
      toast.success(`${entry.name} created`, { description: "It arrives switched off. Review what it may do, then turn it on." });
      onSaved();
      onClose();
    },
    onError: (err) => toast.error("Could not create", { description: serverMessage(err, "Check the fields and try again.") })
  });

  const toggle = (id: string) => setChosen((prev) => (prev.includes(id) ? prev.filter((c) => c !== id) : [...prev, id]));
  // The phone's sheet closes with a swipe: what was filled in is not dropped without asking.
  const close = () => {
    if (name || description || budget || chosen.length > 0) askOnPhone("Leave without creating?", onClose, { text: "What you filled in is lost.", yes: "Leave" });
    else onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Create your own teammate</DialogTitle>
          <DialogDescription>
            It can only do what its capabilities already allow — a teammate grants no new authority. Pick what it should
            handle, and it will arrive switched off.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-[5rem_minmax(0,1fr)]">
            <div className="space-y-1.5">
              <Label htmlFor="agent-emoji">Icon</Label>
              <Input id="agent-emoji" value={emoji} onChange={(e) => setEmoji(e.target.value)} maxLength={4} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="agent-name">Name</Label>
              <Input id="agent-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Release shepherd" />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="agent-desc">What it is for</Label>
            <Textarea id="agent-desc" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="agent-budget">Daily spending ceiling (USD, optional)</Label>
            <Input
              id="agent-budget"
              type="number"
              min={0}
              step="0.01"
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
              placeholder="No profile cap"
            />
            <p className="text-xs text-muted-foreground">Sits under your monthly budget and the platform cap, never above them.</p>
          </div>

          <div className="space-y-1.5">
            <Label>Capabilities ({chosen.length} chosen)</Label>
            <div className="max-h-64 space-y-1 overflow-y-auto rounded-md border p-2">
              {capabilities.map((c) => {
                const on = chosen.includes(c.id);
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => toggle(c.id)}
                    aria-pressed={on}
                    className={cn("flex w-full items-start gap-2 rounded p-2 text-left transition-colors", on ? "bg-primary/10" : "hover:bg-muted")}
                  >
                    <span
                      className={cn(
                        "mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded border",
                        on && "border-primary bg-primary text-primary-foreground"
                      )}
                      aria-hidden
                    >
                      {on && <CheckCircle2 className="h-3 w-3" />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                        {c.title}
                        <Badge variant="secondary" className="text-[9px]">
                          max {c.maxLevel}
                        </Badge>
                        {c.actsOnUntrustedInput && (
                          <Badge variant="outline" className="gap-1 text-[9px]">
                            <ShieldAlert className="h-2.5 w-2.5" />
                            outside text
                          </Badge>
                        )}
                      </span>
                      <span className="block text-xs text-muted-foreground">{c.description}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={close} disabled={save.isPending}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || name.trim().length === 0 || chosen.length === 0}>
            {save.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
            Create, switched off
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The card's avatar, which is also its handle on the stage: pressing it picks this agent in the Studio
 * (the camera dollies to its station), and pressing it again lets go.
 */
function AgentAvatarButton({ entry, selected, onSelect }: Readonly<{ entry: AgentRosterEntry; selected: boolean; onSelect: () => void }>) {
  const verb = selected ? "Leave" : "Find";
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      aria-label={`${verb} ${entry.name} in the studio`}
      title={selected ? "Back to the whole studio" : "Find it in the studio"}
      className={cn(
        "focus-ring grid h-10 w-10 shrink-0 place-items-center rounded-lg text-xl transition-all duration-200 hover:scale-110 active:scale-95",
        agentTint(entry.templateKey ?? entry.id)
      )}
    >
      <span aria-hidden>{entry.emoji}</span>
    </button>
  );
}

function AgentCard({
  entry,
  selected,
  onSelect,
  canManage,
  busy,
  onToggle,
  onRetire
}: Readonly<{
  entry: AgentRosterEntry;
  /** Picked in the Studio (or here) — ringed so the stage and the list read as one thing. */
  selected: boolean;
  onSelect: () => void;
  canManage: boolean;
  busy: boolean;
  onToggle: (enabled: boolean) => void;
  onRetire: () => void;
}>) {
  const budgetPct =
    entry.maxCostUsdPerDay && entry.maxCostUsdPerDay > 0
      ? Math.min(100, Math.round((entry.spentTodayUsd / entry.maxCostUsdPerDay) * 100))
      : null;

  return (
    <Card
      id={`agent-${entry.id}`}
      className={cn(
        "animate-fade-in scroll-mt-24 transition-all duration-200 hover:shadow-md",
        !entry.enabled && "opacity-80",
        selected && "opacity-100 ring-2 ring-primary/60 shadow-md"
      )}
    >
      <CardHeader className="gap-2 pb-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 items-start gap-2.5">
            <AgentAvatarButton entry={entry} selected={selected} onSelect={onSelect} />
            <div className="min-w-0">
              <CardTitle className="flex flex-wrap items-center gap-1.5 text-base">
                {entry.name}
                {/* "On" is only allowed to look like On when something in the bundle can act. An
                    enabled agent whose every capability has its AI feature switched off would
                    otherwise wear a green badge over work it cannot perform. */}
                <Badge
                  variant={entry.enabled ? (entry.readiness.enabledButInert ? "warning" : "success") : "secondary"}
                  className="text-[10px]"
                >
                  {entry.enabled ? (entry.readiness.enabledButInert ? "On, but idle" : "On") : "Off"}
                </Badge>
              </CardTitle>
              <CardDescription className="mt-0.5 text-xs">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span tabIndex={0} className="focus-ring rounded-sm break-all cursor-help font-mono">{entry.identity.email}</span>
                  </TooltipTrigger>
                  <TooltipContent className="max-w-xs">
                    Its own identity, so its actions appear under this name in the audit trail and it can be assigned work.
                    It holds no seat, cannot sign in, and has no mailbox — the address is on a domain reserved never to
                    resolve.
                  </TooltipContent>
                </Tooltip>
              </CardDescription>
            </div>
          </div>
          {canManage && (
            /* The switch is 39x21 by design and shared with every form in the product, so its HIT
               area is grown rather than the control redrawn. It has to be done on the control itself:
               a wrapping <label> does not forward a click to a Radix switch (which renders a button,
               not an input), so that version would have looked correct and done nothing. */
            <div className="flex shrink-0 items-center gap-2">
              <Switch
                checked={entry.enabled}
                disabled={busy}
                onCheckedChange={onToggle}
                aria-label={`Enable ${entry.name}`}
                className="relative after:absolute after:inset-[-14px] after:content-[''] sm:after:hidden"
              />
            </div>
          )}
        </div>
      </CardHeader>

      <CardContent className="space-y-3 pt-0">
        {entry.description && <p className="text-sm text-muted-foreground">{entry.description}</p>}

        {/* The two states where the card would otherwise mislead. Both name the screen that fixes
            them, because the lever for authority is deliberately NOT duplicated here — one policy,
            one place to set it. */}
        {entry.readiness.enabledButInert && (
          <p className="flex items-start gap-1.5 rounded-md border border-warning/40 bg-warning/5 px-3 py-2 text-xs">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning-foreground" aria-hidden />
            <span>
              Switched on, but nothing in it can act yet. Its AI features are disabled.{" "}
              {canManage ? <Link to="/app/settings?tab=ai" className="underline">Review AI settings</Link> : "Ask a workspace administrator to review its AI settings."}
            </span>
          </p>
        )}
        {!entry.enabled && entry.capabilities.some((c) => c.claimedByOther) && (
          <p className="flex items-start gap-1.5 rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground">
            <Users className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
            <span>
              Cannot be switched on yet:{" "}
              {entry.capabilities
                .filter((c) => c.claimedByOther)
                .map((c) => `${c.claimedByOther!.emoji} ${c.claimedByOther!.name} already covers ${c.title}`)
                .join("; ")}
              . Two teammates cannot own the same capability.
            </span>
          </p>
        )}

        {/* What it may actually do. One chip per capability, each carrying its RESOLVED level. */}
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-muted-foreground">What it may do</p>
          <div className="flex flex-wrap gap-1.5">
            {entry.capabilities.map((c) => {
              const copy = LEVEL_COPY[c.autonomy.effectiveLevel] ?? LEVEL_COPY.SUGGEST;
              return (
                <Tooltip key={c.id}>
                  <TooltipTrigger asChild>
                    <span
                      tabIndex={0}
                      className={cn(
                        "focus-ring inline-flex max-w-full flex-wrap cursor-help items-center gap-1 rounded-md border px-2 py-0.5 text-[11px]",
                        !c.runnable && "opacity-60",
                        c.claimedByOther && "border-dashed"
                      )}
                    >
                      {c.actsOnUntrustedInput && <ShieldAlert className="h-3 w-3 text-warning-foreground" />}
                      <span className={cn("wrap-break-word font-medium", !c.runnable && "line-through decoration-1")}>{c.title}</span>
                      <Badge variant={copy.tone} className="ml-0.5 px-1 py-0 text-[9px]">
                        {copy.label}
                      </Badge>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent className="max-w-xs space-y-1">
                    <p>{c.description}</p>
                    <p className="text-muted-foreground">{copy.blurb}</p>
                    {!c.runnable && (
                      <p className="text-warning-foreground">
                        Its AI feature is switched off for this workspace, so it cannot act at all yet.
                      </p>
                    )}
                    {c.claimedByOther && (
                      <p className="text-warning-foreground">
                        {c.claimedByOther.emoji} {c.claimedByOther.name} owns this capability. Only one teammate may.
                      </p>
                    )}
                    {c.autonomy.clampedReason && <p className="text-warning-foreground">Clamped: {c.autonomy.clampedReason}</p>}
                    {c.actsOnUntrustedInput && (
                      <p className="text-muted-foreground">
                        Reads text written outside this workspace, so a run that touches any drops to proposing for the rest
                        of its life.
                      </p>
                    )}
                  </TooltipContent>
                </Tooltip>
              );
            })}
          </div>
        </div>

        {/* Spend against its own ceiling. */}
        <div className="space-y-1">
          <div className="flex items-baseline justify-between gap-2 text-xs">
            <span className="text-muted-foreground">Spent today</span>
            <span className="tabular-nums">
              {usd(entry.spentTodayUsd)}
              {entry.maxCostUsdPerDay ? <span className="text-muted-foreground"> of {usd(entry.maxCostUsdPerDay)}</span> : null}
            </span>
          </div>
          {budgetPct !== null && <Progress value={budgetPct} className="h-1.5" aria-label={`${entry.name} budget used`} />}
        </div>

        {/* What it has been doing. Empty is a sentence, not a blank. */}
        <div className="space-y-1.5">
          <p className="flex items-center justify-between text-xs font-medium text-muted-foreground">
            <span>Recent runs</span>
            <span className="tabular-nums">{entry.runs.total} all time</span>
          </p>
          {entry.runs.recent.length === 0 ? (
            <p className="rounded-md border border-dashed bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
              {entry.enabled ? "Nothing yet — it runs when its trigger fires." : "Nothing yet. It is switched off."}
            </p>
          ) : (
            <ul className="space-y-1">
              {entry.runs.recent.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                  <span className={cn("font-medium", RUN_TONE[r.status] ?? "text-foreground")}>{r.status}</span>
                  <span className="font-mono text-[11px] text-muted-foreground">{r.capability}</span>
                  <span className="text-muted-foreground">· {r.trigger}</span>
                  {r.tainted && (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Badge variant="warning" className="gap-1 px-1 py-0 text-[9px]">
                          <ShieldAlert className="h-2.5 w-2.5" />
                          clamped
                        </Badge>
                      </TooltipTrigger>
                      <TooltipContent className="max-w-xs">
                        This run read text authored outside the workspace, so its authority dropped to proposing for the
                        rest of its life — however it was configured.
                      </TooltipContent>
                    </Tooltip>
                  )}
                  {r.costUsd !== null && <span className="tabular-nums text-muted-foreground">{usd(r.costUsd)}</span>}
                  <span className="ml-auto text-muted-foreground">{relative(r.createdAt)}</span>
                  {r.error && (
                    <span className="w-full truncate text-[11px] text-destructive" title={r.error}>
                      {r.error}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        {canManage && (
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            {!entry.enabled && (
              <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                <Ban className="h-3 w-3" />
                Switched off — nothing will run
              </span>
            )}
            {entry.enabled && entry.capabilities.some((c) => c.autonomy.effectiveLevel === "AUTO_APPLY") && (
              <span className="inline-flex items-center gap-1 text-[11px] text-warning-foreground">
                <Zap className="h-3 w-3" />
                Applies its own changes, within guardrails
              </span>
            )}
            <Link to="/app/settings?tab=ai" className="inline-flex min-h-[44px] items-center text-[11px] text-muted-foreground underline decoration-dotted sm:min-h-0">
              Set how much authority each capability has
            </Link>
            <Button variant="ghost" size="sm" className="ml-auto min-h-[44px] px-3 text-xs sm:min-h-0 sm:h-7 sm:px-2" onClick={onRetire} disabled={busy}>
              <Trash2 className="mr-1 h-3 w-3" />
              Retire
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

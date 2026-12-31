/**
 * Workspace Settings → Face verification. Master switch, scope, calibration thresholds,
 * retention, consent wording, and the review log of flagged attempts.
 *
 * Follows this app's established settings-card conventions: switches save immediately (no Save
 * button), numeric/text groups keep local state behind an explicit Save, non-super-admins see
 * the card read-only rather than not at all.
 *
 * THE SHAPE (2026-09-21): a board of four — the policy, the match-score distribution, the outcome
 * analytics, the verification log — with the figures that matter on the tiles (flagged pending,
 * checks in 90 days), over folding sections. The tab was 4,114 px; the policy is what an admin
 * comes for and the log is what a reviewer comes for, and neither had to scroll past the other
 * before. Every card below is unchanged and renders frameless inside its section.
 */
import { isStoreApp } from "../../lib/pwa/install";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SectionBoard, SettingsSection, useOpenSections, type BoardEntry } from "../../components/settings/settings-sections";
import { faceLogVerdict, facePolicyVerdict, liveOrOff } from "../../lib/settings-state";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  BarChart3,
  ChevronLeft,
  ChevronRight,
  Eye,
  Loader2,
  Lock,
  RefreshCw,
  Save,
  ScanFace,
  ShieldAlert,
  RotateCcw,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  VideoOff,
  Wand2,
  Wifi
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  ResponsiveContainer,
  Tooltip as RTooltip,
  XAxis,
  YAxis
} from "recharts";
import { toast } from "sonner";
import {
  FACE_OUTCOMES,
  faceApi,
  settingsApi,
  type FaceAnalyticsWindow,
  type FaceAttemptRow,
  type FaceEnrollmentGapKind,
  type FaceOutcome,
  type FaceReviewAiSummary,
  type FaceThresholdRecommendation,
  type FaceVerificationSettings
} from "../../services/api";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger
} from "../../components/ui/alert-dialog";
import { AiStrands } from "../../components/ui/ai-strands";
import { BorderGlow } from "../../components/ui/border-glow";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../../components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select";
import { Skeleton } from "../../components/ui/skeleton";
import { Switch } from "../../components/ui/switch";
import { Textarea } from "../../components/ui/textarea";
import { Badge } from "../../components/ui/badge";
import { useDebouncedValue } from "../../hooks/use-debounced-value";
import { EmptyState } from "../../components/ui/empty-state";
import { useCardLayout } from "../../lib/use-media-query";
import { runInBackground } from "../../lib/run-in-background";

/** Typed against FaceOutcome (not `string`) so a value added to the union fails the build here
 *  instead of silently rendering an untinted badge — LOW_QUALITY was missing for exactly that
 *  reason, and since ATTEMPT_OUTCOMES is derived from this map its absence also hid the app's
 *  largest failure bucket from the log's outcome filter. */
const OUTCOME_TONE: Record<FaceOutcome, string> = {
  PASSED: "bg-success/15 text-success-ink",
  NO_MATCH: "bg-destructive/10 text-destructive-ink",
  SPOOF_SUSPECTED: "bg-destructive/10 text-destructive-ink",
  CHALLENGE_FAILED: "bg-destructive/10 text-destructive-ink",
  /** Amber, not red: the frame was unjudgeable and the person was asked to retake — telling them
   *  it looked like a match failure would be false. */
  LOW_QUALITY: "bg-warning/15 text-warning-ink",
  MULTIPLE_FACES: "bg-warning/15 text-warning-ink",
  NO_FACE: "bg-warning/15 text-warning-ink",
  NOT_ENROLLED: "bg-muted text-muted-foreground",
  /** The audited insecure-context pass-through — amber, not muted: every one of these is a
   *  submission that went UNCHECKED, which is exactly what this log exists to make visible. */
  SKIPPED_INSECURE: "bg-warning/15 text-warning-ink",
  ERROR: "bg-muted text-muted-foreground"
};

/** The fields the calibration form owns. Used to decide whether a save should re-seed those
 *  inputs — a toggle save must never clobber a number somebody is midway through typing. */
function faceSummary(enabled: boolean, flagged: number): string {
  if (!enabled) return "Off. Nobody is asked for a camera check until the policy is switched on.";
  if (flagged === 0) return "Live checks are on.";
  return `Live checks are on — ${flagged} flagged ${flagged === 1 ? "attempt is" : "attempts are"} waiting for review.`;
}

const FACE_PREFIX = "face";
const FACE_OPEN_KEY = "ts.settings.face.open";

const TUNING_KEYS = [
  "matchThreshold",
  "antispoofThreshold",
  "livenessThreshold",
  "maxAttempts",
  "verificationTtlSeconds",
  "imageRetentionDays"
] as const;

/** The store apps may not point to a purchase. */
function WhereToUpgrade() {
  if (isStoreApp()) return null;
  return (
    <>
      Upgrade from the <strong>Billing</strong> tab.
    </>
  );
}

export function FaceVerificationSettingsCard({ readOnly = false }: { readOnly?: boolean }) {
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: ["settings", "face-verification"], queryFn: settingsApi.getFaceVerification });

  const update = useMutation({
    mutationFn: settingsApi.updateFaceVerification,
    onSuccess: (updated, variables) => {
      toast.success("Saved");
      runInBackground(queryClient.invalidateQueries({ queryKey: ["settings", "face-verification"] }));

      // Re-seed the text inputs from the SERVER's answer, but only for the section that was
      // actually saved. The server clamps values (a threshold typed as 5 comes back as 0.99), so
      // showing what it stored rather than what was typed is the honest thing — and scoping it to
      // the saved section is what stops a toggle save from wiping a half-typed number in the box
      // next to it.
      const vars = (variables ?? {}) as Record<string, unknown>;
      if (TUNING_KEYS.some((key) => key in vars)) seedTuning(updated);
      if ("consentText" in vars) setConsentText(updated.consentText ?? "");
    },
    onError: (err: { response?: { data?: { message?: string } } }) =>
      toast.error("Could not save", { description: err?.response?.data?.message ?? "Try again." })
  });

  const [tuning, setTuning] = useState({
    matchThreshold: "0.75",
    antispoofThreshold: "0.5",
    livenessThreshold: "0.6",
    maxAttempts: "3",
    verificationTtlSeconds: "300",
    imageRetentionDays: "30"
  });
  const [consentText, setConsentText] = useState("");

  function seedTuning(s: FaceVerificationSettings) {
    setTuning({
      matchThreshold: String(s.matchThreshold),
      antispoofThreshold: String(s.antispoofThreshold),
      livenessThreshold: String(s.livenessThreshold),
      maxAttempts: String(s.maxAttempts),
      verificationTtlSeconds: String(s.verificationTtlSeconds),
      imageRetentionDays: String(s.imageRetentionDays)
    });
  }

  /**
   * Seed the free-text fields from the server ONCE, on first load.
   *
   * THIS USED TO RUN ON EVERY CHANGE TO `settings.data`, AND IT SILENTLY DISCARDED EDITS. Any
   * toggle on this card saves and then invalidates this query; the refetch produced a new object,
   * the effect fired, and every number the admin had typed but not yet saved was reset to the
   * stored value. React Query also refetches on window focus by default, so merely switching tabs
   * and coming back wiped in-progress typing.
   *
   * The failure was worse than losing keystrokes. The "Save calibration" button sends whatever is
   * in this state — so the sequence "type a new threshold, flip an unrelated switch, press Save"
   * silently re-saved the OLD value and reported success. The setting appeared not to persist,
   * and the thing that had actually happened was that it was never sent.
   *
   * Now: seeded once here, and re-seeded in the mutation's onSuccess for the specific section that
   * was saved. A background refetch can no longer touch what somebody is typing.
   */
  const hydrated = useRef(false);
  useEffect(() => {
    const s = settings.data;
    if (!s || hydrated.current) return;
    hydrated.current = true;
    seedTuning(s);
    setConsentText(s.consentText ?? "");
  }, [settings.data]);

  // The same key FaceStatsCard fetches under, so the board's figures are its figures.
  const stats = useQuery({ queryKey: ["face", "stats"], queryFn: faceApi.stats, enabled: Boolean(settings.data?.enabled) });
  const sections = useOpenSections(FACE_OPEN_KEY, ["policy"]);

  if (settings.isLoading) return <Skeleton className="h-64 w-full" />;
  const s = settings.data;
  const enabled = s?.enabled ?? false;
  const allowedByPlan = s?.allowedByPlan ?? false;
  const flagged = stats.data?.flaggedPending ?? 0;

  const policyV = facePolicyVerdict(allowedByPlan, enabled, s?.enforcementMode === "ALL");
  const measuring = liveOrOff(enabled, "Measuring", "Needs the policy on");
  const logV = faceLogVerdict(flagged, enabled, Boolean(stats.data));
  const tile = (id: string, name: string, blurb: string, Icon: BoardEntry["Icon"], v: { state: BoardEntry["state"]; label?: string; value?: string }): BoardEntry => ({ id, name, blurb, Icon, value: v.value, state: v.state, stateLabel: v.label });
  const board: BoardEntry[] = [
    tile("policy", "Policy", "When a check is required, the thresholds, retention and the consent wording.", ScanFace, policyV),
    tile("distribution", "Match-score distribution", "Where rejected and passed checks sit, so the threshold can be tuned into the gap.", BarChart3, { ...measuring, value: stats.data ? `${stats.data.total.toLocaleString()} checks in 90 days` : undefined }),
    tile("outcomes", "Outcome analytics", "What checks decided, how it trends, and who still has to enroll.", Sparkles, measuring),
    tile("log", "Verification log", "Every recent check with its scores; the flagged ones wait for a reviewer.", ShieldCheck, logV)
  ];
  const shell = (id: string) => {
    const e = board.find((b) => b.id === id)!;
    return { id, prefix: FACE_PREFIX, name: e.name, blurb: e.blurb, state: e.state, stateLabel: e.stateLabel, Icon: e.Icon, value: e.value, open: sections.isOpen(id), onToggle: () => sections.toggle(id) };
  };

  return (
    <div className="space-y-4">
      <SectionBoard
        title="Face verification"
        summary={faceSummary(enabled, flagged)}
        entries={board}
        onPick={(id) => sections.reveal(id, FACE_PREFIX)}
        columns={4}
      />

      <SettingsSection {...shell("policy")}>
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ScanFace className="h-5 w-5" />
            Face verification
            {!allowedByPlan && (
              <Badge variant="outline" className="ml-1 font-normal">
                <Lock className="mr-1 h-3 w-3" />
                Enterprise
              </Badge>
            )}
          </CardTitle>
          <CardDescription>
            Require a live camera check confirming the person submitting a timesheet or ticket — or approving a timesheet — is the
            account holder, closing the gap where one employee acts on another's behalf.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {!allowedByPlan && (
            /* Entitlement gate, matching the SSO/chat convention: configuration below stays
               editable (an org mid-upgrade can stage everything), only ENABLING is blocked. */
            <div className="flex items-start gap-2 rounded-lg border border-primary/40 bg-primary/5 p-3 text-sm">
              <Lock className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
              <p>
                Face verification is an <strong>Enterprise plan</strong> feature.
                {enabled
                  ? " Your plan no longer includes it: identity checks have stopped being enforced, and stored face data will be purged after a 30-day grace period unless the plan is upgraded."
                  : " You can stage the configuration below now — enabling it activates the moment your workspace is on Enterprise."}{" "}
                <WhereToUpgrade />
              </p>
            </div>
          )}

          {/* Biometric data carries real legal obligations. Saying so at the point of decision is
              far more useful than burying it in docs the person flipping this switch won't read. */}
          <div className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/15 p-3 text-sm text-warning-ink">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <p>
              This collects <strong>biometric data</strong>, which is regulated (GDPR Art.9, Illinois BIPA, India's DPDP Act and
              others). Employees are asked for explicit consent before enrolling, can withdraw it at any time, and captured images
              are auto-deleted on the retention schedule below. Check your obligations before enabling this for real staff.
            </p>
          </div>

          <div className="flex items-center justify-between rounded-lg border border-border bg-muted/30 p-4">
            <div className="space-y-0.5 pr-4">
              <Label>Enable face verification</Label>
              <p className="text-sm text-muted-foreground">Everything below is inactive while this is off.</p>
            </div>
            <Switch checked={enabled} disabled={readOnly || (!enabled && !allowedByPlan)} onCheckedChange={(v) => update.mutate({ enabled: v })} />
          </div>

          {/* Two columns from xl up: what the policy GATES on the left, how it JUDGES (calibration)
              and what it TELLS people (consent) on the right. One column of everything was ~2
              screens tall on a desktop, which is the "very huge" this restructure exists to fix.
              min-w-0 on both columns so a long consent line can never widen the settings page. */}
          <div className="grid gap-4 xl:grid-cols-2">
            <div className="min-w-0 space-y-3">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-1">
            <div className="flex items-center justify-between rounded-lg border border-border bg-muted/30 p-4">
              <div className="space-y-0.5 pr-4">
                <Label>Require on timesheet submit</Label>
              </div>
              <Switch
                checked={s?.requireForTimesheet ?? true}
                disabled={readOnly || !enabled}
                onCheckedChange={(v) => update.mutate({ requireForTimesheet: v })}
              />
            </div>
            <div className="flex items-center justify-between rounded-lg border border-border bg-muted/30 p-4">
              <div className="space-y-0.5 pr-4">
                <Label>Require on ticket actions</Label>
                <p className="text-sm text-muted-foreground">Creating a ticket and moving it between statuses. Comments and edits are never gated.</p>
              </div>
              <Switch
                checked={s?.requireForTicket ?? false}
                disabled={readOnly || !enabled}
                onCheckedChange={(v) => update.mutate({ requireForTicket: v })}
              />
            </div>
            <div className="flex items-center justify-between rounded-lg border border-border bg-muted/30 p-4">
              <div className="space-y-0.5 pr-4">
                <Label>Require on timesheet approval</Label>
                <p className="text-sm text-muted-foreground">Checks the approver — approval is where hours become payable.</p>
              </div>
              <Switch
                checked={s?.requireForApproval ?? false}
                disabled={readOnly || !enabled}
                onCheckedChange={(v) => update.mutate({ requireForApproval: v })}
              />
            </div>
            <div className="flex items-center justify-between rounded-lg border border-border bg-muted/30 p-4">
              <div className="space-y-0.5 pr-4">
                <Label>Movement challenge (anti-replay)</Label>
                <p className="text-sm text-muted-foreground">
                  Each check also demands a short random head movement, defeating replayed videos through virtual cameras.
                </p>
              </div>
              <Switch
                checked={s?.challengeEnabled ?? true}
                disabled={readOnly || !enabled}
                onCheckedChange={(v) => update.mutate({ challengeEnabled: v })}
              />
            </div>
            <div className="flex items-center justify-between rounded-lg border border-border bg-muted/30 p-4">
              <div className="space-y-0.5 pr-4">
                <Label>Auto-resolve honest failures</Label>
                <p className="text-sm text-muted-foreground">
                  Clears a flagged attempt on its own only when the same person clearly passed within the hour and nothing about
                  it looked like an injection attempt. Never touches a suspected virtual camera or timing mismatch.
                </p>
              </div>
              <Switch
                checked={s?.autoTriageHonestFailures ?? false}
                disabled={readOnly || !enabled}
                onCheckedChange={(v) => update.mutate({ autoTriageHonestFailures: v })}
              />
            </div>
            <div className="flex items-center justify-between rounded-lg border border-warning/40 bg-warning/5 p-4">
              <div className="space-y-0.5 pr-4">
                <Label>Allow skipping on plain-http connections</Label>
                <p className="text-sm text-muted-foreground">
                  Browsers only open the camera on <strong>https</strong> (or localhost) — that rule can't be
                  lifted by any setting here. With this on, someone whose connection is plain http may proceed{" "}
                  <strong>without</strong> the face check; every skip is recorded in the verification log below
                  as <em>skipped insecure</em>. This weakens the control — meant for LAN pilots until you serve
                  the app over https, then switch it back off.
                </p>
              </div>
              <Switch
                checked={s?.insecureContextBypass ?? false}
                disabled={readOnly || !enabled}
                onCheckedChange={(v) => update.mutate({ insecureContextBypass: v })}
              />
            </div>
          </div>

          <div className="flex items-center justify-between rounded-lg border border-border bg-muted/30 p-4">
            <div className="space-y-0.5 pr-4">
              <Label>Apply to everyone</Label>
              <p className="text-sm text-muted-foreground">
                On: every active user must enroll and verify. Off: only users you switch on individually in{" "}
                <strong>Users → edit → Require face verification</strong>.
              </p>
            </div>
            <Switch
              checked={s?.enforcementMode === "ALL"}
              disabled={readOnly || !enabled}
              onCheckedChange={(v) => update.mutate({ enforcementMode: v ? "ALL" : "SELECTED" })}
            />
          </div>
            </div>

            <div className="min-w-0 space-y-4">
          <div className="rounded-lg border border-border bg-muted/30 p-4">
            <p className="mb-3 text-sm font-medium">Calibration</p>
            <p className="mb-3 text-sm text-muted-foreground">
              Match threshold is how similar a capture must be to the enrolled face. Measured against this model: two different
              people score around <strong>0.23–0.67</strong>, the same person around <strong>0.83+</strong>. The default 0.75 sits
              in that gap. Every attempt records its score in the log below, so you can tune this against your own staff rather
              than a default.
            </p>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {(
                [
                  ["matchThreshold", "Match threshold", "0.3 – 0.99"],
                  ["antispoofThreshold", "Anti-spoof floor", "0 – 0.99"],
                  ["livenessThreshold", "Liveness floor", "0 – 0.99"],
                  ["maxAttempts", "Failures before flagging", "1 – 10"],
                  ["verificationTtlSeconds", "Check valid for (seconds)", "30 – 3600"],
                  ["imageRetentionDays", "Keep images (days)", "0 = never store"]
                ] as const
              ).map(([key, label, hint]) => (
                <div key={key} className="grid gap-1.5">
                  <Label htmlFor={`face-${key}`}>{label}</Label>
                  <Input
                    id={`face-${key}`}
                    inputMode="decimal"
                    value={tuning[key]}
                    disabled={readOnly || !enabled}
                    onChange={(e) => setTuning((t) => ({ ...t, [key]: e.target.value }))}
                  />
                  <p className="text-xs text-muted-foreground">{hint}</p>
                </div>
              ))}
            </div>
            <Button
              className="mt-3"
              disabled={readOnly || !enabled || update.isPending}
              onClick={() =>
                update.mutate({
                  matchThreshold: Number(tuning.matchThreshold),
                  antispoofThreshold: Number(tuning.antispoofThreshold),
                  livenessThreshold: Number(tuning.livenessThreshold),
                  maxAttempts: Number(tuning.maxAttempts),
                  verificationTtlSeconds: Number(tuning.verificationTtlSeconds),
                  imageRetentionDays: Number(tuning.imageRetentionDays)
                })
              }
            >
              <Save className="mr-2 h-4 w-4" />
              Save calibration
            </Button>
          </div>

          <div className="rounded-lg border border-border bg-muted/30 p-4">
            <Label htmlFor="face-consent">Consent wording</Label>
            <p className="mb-2 mt-1 text-sm text-muted-foreground">
              Shown on the enrollment screen and stored verbatim with each enrollment, so there's a durable record of exactly what
              each person agreed to. Leave blank to use the built-in default.
            </p>
            <Textarea
              id="face-consent"
              rows={4}
              value={consentText}
              disabled={readOnly || !enabled}
              placeholder="Leave blank to use the default consent wording."
              onChange={(e) => setConsentText(e.target.value)}
            />
            <Button
              className="mt-3"
              disabled={readOnly || !enabled || update.isPending}
              onClick={() => update.mutate({ consentText: consentText.trim() || null })}
            >
              <Save className="mr-2 h-4 w-4" />
              Save wording
            </Button>
          </div>
            </div>
          </div>
        </CardContent>
      </Card>
      </SettingsSection>

      <SettingsSection {...shell("distribution")}>
        {enabled ? <FaceStatsCard /> : <p className="text-sm text-muted-foreground">Switch the policy on to start measuring match scores.</p>}
      </SettingsSection>
      <SettingsSection {...shell("outcomes")}>
        {enabled ? <FaceOutcomeAnalyticsCard readOnly={readOnly} /> : <p className="text-sm text-muted-foreground">Switch the policy on to see what checks decide.</p>}
      </SettingsSection>
      <SettingsSection {...shell("log")}>
        <FaceReviewLog readOnly={readOnly} />
      </SettingsSection>
    </div>
  );
}

/**
 * The evidence a threshold decision should rest on: this workforce's actual similarity
 * distribution, split into passed vs rejected. A well-separated pair of clusters with the
 * threshold in the valley between them is what "correctly calibrated" looks like; overlap means
 * the threshold is cutting into real people. CSS bars, deliberately — a dependency-free chart
 * is plenty for 12 buckets.
 */
function FaceStatsCard() {
  const stats = useQuery({ queryKey: ["face", "stats"], queryFn: faceApi.stats });
  const data = stats.data;
  if (stats.isLoading) return <Skeleton className="h-40 w-full" />;
  if (!data || data.total === 0) return null;

  const maxCount = Math.max(1, ...data.histogram.map((b) => b.passed + b.rejected));

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <BarChart3 className="h-5 w-5" />
          Match-score distribution
        </CardTitle>
        <CardDescription>
          Last 90 days, {data.total} attempts. Tune the match threshold into the gap between the rejected (red) and passed (green)
          clusters — if the colours overlap, the threshold is cutting into real people.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-end gap-1 overflow-x-auto rounded-lg border border-border bg-muted/30 p-3" style={{ minHeight: "7rem" }}>
          {data.histogram.map((bucket) => {
            const total = bucket.passed + bucket.rejected;
            const height = total === 0 ? 2 : Math.max(6, Math.round((total / maxCount) * 88));
            const passedShare = total === 0 ? 0 : bucket.passed / total;
            return (
              <div key={bucket.from} className="flex min-w-8 flex-1 flex-col items-center justify-end gap-1" title={`${bucket.from}–${bucket.to}: ${bucket.passed} passed, ${bucket.rejected} rejected`}>
                <div className="flex w-full flex-col justify-end overflow-hidden rounded-sm" style={{ height }}>
                  <div className="w-full bg-success/80" style={{ height: `${passedShare * 100}%` }} />
                  <div className="w-full bg-destructive/70" style={{ height: `${(1 - passedShare) * 100}%` }} />
                </div>
                <span className="text-[10px] tabular-nums text-muted-foreground">{bucket.from.toFixed(2)}</span>
              </div>
            );
          })}
        </div>

        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {[
            ["Flagged pending", data.flaggedPending],
            ["Virtual camera", data.virtualCameraSuspected],
            ["New network", data.unfamiliarNetwork],
            ["Total checks", data.total]
          ].map(([label, value]) => (
            <div key={label} className="rounded-lg border border-border bg-muted/30 p-3 text-center">
              <p className="text-lg font-bold tabular-nums">{value}</p>
              <p className="text-xs text-muted-foreground">{label}</p>
            </div>
          ))}
        </div>

        {/* Operational accuracy — the four numbers that make "did that change help?" answerable.
            Each carries its healthy target inline, because a bare percentage tells an admin
            nothing about whether to act. */}
        {data.accuracy && (
          <div>
            <p className="mb-2 text-sm font-medium">Accuracy &amp; speed</p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <AccuracyTile
                label="Retake rate"
                value={data.accuracy.retakeRatePct != null ? `${data.accuracy.retakeRatePct}%` : "—"}
                target="target < 15%"
                bad={(data.accuracy.retakeRatePct ?? 0) > 15}
                title="Captures refused as unjudgeable (too dark, face too small) and asked to retake. High means the capture experience needs work, not that people are failing."
              />
              <AccuracyTile
                label="Non-match rate"
                value={data.accuracy.fnmrProxyPct != null ? `${data.accuracy.fnmrProxyPct}%` : "—"}
                target="target < 2%"
                bad={(data.accuracy.fnmrProxyPct ?? 0) > 2}
                title="Rejections as a share of judged checks. A proxy for false rejections — a genuine impostor rejection lands here too, so treat it as a trend line, not an absolute."
              />
              <AccuracyTile
                label="Verify p50"
                value={data.accuracy.timeToVerifyMsP50 != null ? `${(data.accuracy.timeToVerifyMsP50 / 1000).toFixed(1)}s` : "—"}
                target="target < 1s"
                bad={(data.accuracy.timeToVerifyMsP50 ?? 0) > 1000}
                title="Median wait the person actually experienced, camera-ready to verdict."
              />
              <AccuracyTile
                label="Verify p95"
                value={data.accuracy.timeToVerifyMsP95 != null ? `${(data.accuracy.timeToVerifyMsP95 / 1000).toFixed(1)}s` : "—"}
                target="target < 2s"
                bad={(data.accuracy.timeToVerifyMsP95 ?? 0) > 2000}
                title="The slow tail — what your least-lucky users wait."
              />
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              From {data.accuracy.samples.judged} judged checks
              {data.accuracy.samples.timed > 0 ? `, ${data.accuracy.samples.timed} timed` : ", none timed yet"}.
              Timings only exist for checks made since this build.
            </p>
          </div>
        )}

        <PolicyCopilot />
      </CardContent>
    </Card>
  );
}

/**
 * The "policy copilot": a threshold recommendation computed arithmetically from this workspace's
 * own passed/rejected distribution (see recommendMatchThreshold's header for the method), with an
 * optional AI narration of those same numbers layered on top. The recommendation is fully useful
 * with AI switched off — the button works with or without the AI tab enabled.
 */
function PolicyCopilot() {
  const [result, setResult] = useState<FaceThresholdRecommendation | null>(null);
  const recommend = useMutation({
    mutationFn: faceApi.policyRecommendation,
    onSuccess: setResult,
    onError: () => toast.error("Could not compute a recommendation")
  });

  return (
    <div className="rounded-lg border border-border bg-muted/30 p-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-sm font-medium">Policy copilot</p>
          <p className="text-xs text-muted-foreground">A threshold recommendation computed from this workspace's own scores.</p>
        </div>
        <Button variant="outline" size="sm" disabled={recommend.isPending} onClick={() => recommend.mutate()}>
          <Wand2 className={`mr-2 h-3.5 w-3.5 ${recommend.isPending ? "animate-pulse" : ""}`} />
          <span className="ai-gradient-text">Get recommendation</span>
        </Button>
      </div>
      {recommend.isPending && (
        <AiStrands className="mt-3" label="Working through this workspace's own pass/reject scores…" />
      )}
      {result && (
        <BorderGlow className="mt-3" animated>
        <div className="space-y-2 p-3 text-sm">
          <p>{result.summary}</p>
          {result.recommendedThreshold != null && (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div className="rounded-lg border border-border bg-background p-2 text-center">
                <p className="text-xs text-muted-foreground">Current</p>
                <p className="font-bold tabular-nums">{result.currentThreshold.toFixed(2)}</p>
              </div>
              <div className="rounded-lg border border-primary/40 bg-primary/5 p-2 text-center">
                <p className="text-xs text-muted-foreground">Recommended</p>
                <p className="font-bold tabular-nums">{result.recommendedThreshold.toFixed(2)}</p>
              </div>
              <div className="rounded-lg border border-border bg-background p-2 text-center">
                <p className="text-xs text-muted-foreground">Reject rate now</p>
                <p className="font-bold tabular-nums">{result.currentRejectRatePct ?? "—"}%</p>
              </div>
              <div className="rounded-lg border border-border bg-background p-2 text-center">
                <p className="text-xs text-muted-foreground">Projected</p>
                <p className="font-bold tabular-nums">{result.projectedRejectRatePct ?? "—"}%</p>
              </div>
            </div>
          )}
          {result.narrative && (
            <div className="rounded-lg border border-border bg-background p-3">
              <p className="text-xs font-semibold uppercase text-muted-foreground">AI narration</p>
              <p className="mt-1 text-sm">{result.narrative}</p>
            </div>
          )}
        </div>
        </BorderGlow>
      )}
    </div>
  );
}

/** One accuracy number with its target inline — a bare percentage doesn't tell an admin whether
 *  to act, and the amber state is what makes the dashboard worth glancing at. */
function AccuracyTile({ label, value, target, bad, title }: { label: string; value: string; target: string; bad: boolean; title: string }) {
  return (
    <div className={`rounded-lg border p-3 text-center ${bad ? "border-warning/40 bg-warning/15" : "border-border bg-muted/30"}`} title={title}>
      <p className={`text-lg font-bold tabular-nums ${bad ? "text-warning-ink" : ""}`}>{value}</p>
      <p className="text-xs font-medium">{label}</p>
      <p className="text-[11px] text-muted-foreground">{target}</p>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Outcome analytics
 *
 * Same charting conventions as pages/Insights.tsx: CSS-variable colours only (so both themes and
 * any future re-brand come along for free), the shared axis/tooltip/grid objects below, and a
 * FIXED categorical order — colour is bound to the outcome, never to its rank, so an outcome
 * doesn't change colour between charts or when a bad week reshuffles the ranking.
 * ------------------------------------------------------------------ */

const AXIS_STYLE = { stroke: "hsl(var(--muted-foreground))", fontSize: 12 };
const TOOLTIP_STYLE = {
  contentStyle: { background: "hsl(var(--popover))", border: "1px solid hsl(var(--border))", borderRadius: 8, color: "hsl(var(--popover-foreground))" }
};
const GRID_STYLE = { strokeDasharray: "3 3", stroke: "hsl(var(--border))" };

/**
 * Outcome → colour, by FAMILY rather than by ten unrelated hues: green passed, red for the three
 * rejections, amber for the three "we couldn't judge that frame" cases, blue for the two policy
 * gaps, grey for a system fault. Alpha separates members within a family (the same single-hue
 * technique Insights' workload heatmap uses) — that keeps ten series readable without inventing
 * colours outside the design tokens, and it means a glance at the trend chart reads as
 * "increasingly red" or "increasingly amber", which is the actual question being asked.
 */
const OUTCOME_COLOR: Record<FaceOutcome, string> = {
  PASSED: "hsl(var(--success))",
  NO_MATCH: "hsl(var(--destructive))",
  SPOOF_SUSPECTED: "hsl(var(--destructive) / 0.7)",
  CHALLENGE_FAILED: "hsl(var(--destructive) / 0.45)",
  LOW_QUALITY: "hsl(var(--warning))",
  NO_FACE: "hsl(var(--warning) / 0.7)",
  MULTIPLE_FACES: "hsl(var(--warning) / 0.45)",
  NOT_ENROLLED: "hsl(var(--info))",
  SKIPPED_INSECURE: "hsl(var(--info) / 0.55)",
  ERROR: "hsl(var(--muted-foreground))"
};

const OUTCOME_LABEL: Record<FaceOutcome, string> = {
  PASSED: "Passed",
  NO_MATCH: "No match",
  SPOOF_SUSPECTED: "Spoof suspected",
  CHALLENGE_FAILED: "Challenge failed",
  LOW_QUALITY: "Low quality",
  NO_FACE: "No face",
  MULTIPLE_FACES: "Multiple faces",
  NOT_ENROLLED: "Not enrolled",
  SKIPPED_INSECURE: "Skipped (insecure)",
  ERROR: "Error"
};

const ANALYTICS_WINDOWS: Array<{ value: FaceAnalyticsWindow; label: string }> = [
  { value: 7, label: "Last 7 days" },
  { value: 30, label: "Last 30 days" },
  { value: 90, label: "Last 90 days" }
];

/** Bucket starts arrive as `YYYY-MM-DD`. Parsed with an explicit local midnight because
 *  `new Date("2026-08-07")` is UTC midnight, which renders as the PREVIOUS day west of Greenwich
 *  — an off-by-one that would silently misalign every bar with the log below it. */
function formatBucket(iso: string) {
  return new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** One horizontal stacked bar summarising a small set of mutually-exclusive states, plus a legend
 *  carrying the raw counts — the shape Insights uses for its status mix. Segments with a zero
 *  value keep their legend entry (absence is information) but contribute no bar. */
function StackedShareBar({ segments, empty }: { segments: Array<{ key: string; label: string; value: number; color: string; hint?: string }>; empty: string }) {
  const total = segments.reduce((sum, s) => sum + s.value, 0);
  if (total === 0) return <EmptyState compact title={empty} />;

  const row = segments.reduce<Record<string, number | string>>((acc, s) => ({ ...acc, [s.key]: s.value }), { name: "total" });
  const drawn = segments.filter((s) => s.value > 0);

  return (
    <>
      <div className="h-12">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart layout="vertical" data={[row]} margin={{ left: 0, right: 0, top: 0, bottom: 0 }}>
            <XAxis type="number" hide />
            <YAxis type="category" dataKey="name" hide />
            <RTooltip
              {...TOOLTIP_STYLE}
              formatter={(value: number, name) => [value, segments.find((s) => s.key === name)?.label ?? String(name)]}
            />
            {drawn.map((segment, index) => (
              <Bar
                key={segment.key}
                dataKey={segment.key}
                name={segment.key}
                stackId="share"
                fill={segment.color}
                radius={index === 0 ? [4, 0, 0, 4] : index === drawn.length - 1 ? [0, 4, 4, 0] : [0, 0, 0, 0]}
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
        {segments.map((segment) => (
          <span key={segment.key} className="inline-flex items-center gap-1.5" title={segment.hint}>
            <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: segment.color }} />
            {segment.label} <span className="font-semibold tabular-nums text-foreground">{segment.value}</span>
            {total > 0 && <span className="tabular-nums">({Math.round((segment.value / total) * 100)}%)</span>}
          </span>
        ))}
      </div>
    </>
  );
}

/**
 * What verification actually DECIDED, over a window the admin picks — the counterpart to the
 * match-score distribution above, which answers where the threshold should sit rather than what
 * it produced. Four questions, in the order an admin asks them: what happened, is it getting
 * worse, what happened to the attempts we reported, and how much of the workforce is enrolled.
 *
 * Every number here is a COUNT aggregated in the database (GET /face/analytics); no attempt rows
 * reach the browser, so this stays the same weight for a workspace with a million checks.
 */
function FaceOutcomeAnalyticsCard({ readOnly }: { readOnly: boolean }) {
  const [days, setDays] = useState<FaceAnalyticsWindow>(30);
  const analytics = useQuery({ queryKey: ["face", "analytics", days], queryFn: () => faceApi.analytics(days) });
  const data = analytics.data;

  if (analytics.isLoading) return <Skeleton className="h-64 w-full" />;
  if (!data) return null;

  const known = new Set<string>(FACE_OUTCOMES);
  // Fixed order first, then anything the server knows about that this build doesn't — a new
  // outcome should show up as an unlabelled grey bar, never vanish from the totals.
  const breakdown = [
    ...FACE_OUTCOMES.map((outcome) => ({
      outcome: outcome as string,
      label: OUTCOME_LABEL[outcome],
      color: OUTCOME_COLOR[outcome],
      count: data.outcomes.find((o) => o.outcome === outcome)?.count ?? 0
    })),
    ...data.outcomes
      .filter((o) => !known.has(o.outcome))
      .map((o) => ({ outcome: o.outcome, label: o.outcome.replaceAll("_", " ").toLowerCase(), color: "hsl(var(--muted-foreground))", count: o.count }))
  ].filter((row) => row.count > 0);

  const trendSeries = breakdown.filter((row) => data.trend.some((bucket) => (bucket.counts[row.outcome] ?? 0) > 0));
  const trendRows = data.trend.map((bucket) => ({ label: formatBucket(bucket.bucketStart), ...bucket.counts }));

  const { review, enrollment } = data;
  const windowLabel = ANALYTICS_WINDOWS.find((w) => w.value === days)?.label.toLowerCase() ?? `last ${days} days`;

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2">
              <BarChart3 className="h-5 w-5" />
              Outcome analytics
            </CardTitle>
            <CardDescription>
              What identity checks decided, how that is trending, what happened to the ones flagged for review, and how much of the
              covered workforce has enrolled.
            </CardDescription>
          </div>
          <Select value={String(days)} onValueChange={(v) => setDays(Number(v) as FaceAnalyticsWindow)}>
            <SelectTrigger className="h-9 w-full sm:w-[150px]" aria-label="Analytics time window">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ANALYTICS_WINDOWS.map((w) => (
                <SelectItem key={w.value} value={String(w.value)}>
                  {w.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </CardHeader>
      <CardContent className="space-y-6">
        <div>
          <p className="text-sm font-medium">Outcome breakdown</p>
          <p className="mb-2 text-sm text-muted-foreground">
            {data.total} check{data.total === 1 ? "" : "s"} in the {windowLabel}. Red is a rejection, amber a frame that couldn't be
            judged (the person was asked to retake), blue a policy gap rather than a failure.
          </p>
          {breakdown.length === 0 ? (
            <EmptyState compact title="No verification attempts in this window" />
          ) : (
            /* Its own scroll container so a long outcome label can never make the settings page
               scroll sideways. */
            <div className="overflow-x-auto">
              <div className="min-w-[320px]" style={{ height: Math.max(140, breakdown.length * 34) }}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart layout="vertical" data={breakdown} margin={{ left: 0, right: 12, top: 4, bottom: 4 }}>
                    <CartesianGrid {...GRID_STYLE} horizontal={false} />
                    <XAxis type="number" {...AXIS_STYLE} allowDecimals={false} />
                    <YAxis type="category" dataKey="label" width={116} {...AXIS_STYLE} />
                    <RTooltip {...TOOLTIP_STYLE} cursor={{ fill: "hsl(var(--muted) / 0.4)" }} formatter={(value: number) => [value, "Attempts"]} />
                    <Bar dataKey="count" name="Attempts" radius={[0, 4, 4, 0]}>
                      {breakdown.map((row) => (
                        <Cell key={row.outcome} fill={row.color} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}
        </div>

        <div>
          <p className="text-sm font-medium">Trend</p>
          <p className="mb-2 text-sm text-muted-foreground">
            Outcomes per {data.bucket}. A growing red band means rejections are rising; a growing amber one means the capture
            experience is degrading, which is a very different problem with a very different fix.
          </p>
          {trendSeries.length === 0 ? (
            <EmptyState compact title="Nothing to trend yet" />
          ) : (
            <div className="overflow-x-auto">
              <div className="h-72 min-w-[520px]">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={trendRows} margin={{ left: 0, right: 8, top: 4, bottom: 4 }}>
                    <CartesianGrid {...GRID_STYLE} />
                    <XAxis dataKey="label" {...AXIS_STYLE} interval="preserveStartEnd" minTickGap={16} />
                    <YAxis {...AXIS_STYLE} allowDecimals={false} />
                    <RTooltip
                      {...TOOLTIP_STYLE}
                      cursor={{ fill: "hsl(var(--muted) / 0.4)" }}
                      formatter={(value: number, name) => [value, trendSeries.find((s) => s.outcome === name)?.label ?? String(name)]}
                    />
                    <Legend
                      wrapperStyle={{ fontSize: 12, color: "hsl(var(--muted-foreground))" }}
                      formatter={(name) => trendSeries.find((s) => s.outcome === name)?.label ?? String(name)}
                    />
                    {trendSeries.map((series) => (
                      <Bar key={series.outcome} dataKey={series.outcome} name={series.outcome} stackId="outcomes" fill={series.color} />
                    ))}
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}
        </div>

        {/* `grid-cols-[minmax(0,1fr)]` is load-bearing below lg, the same trap DataTable and the
            settings tab grid already document: a grid item defaults to `min-width: auto`, so the
            implicit single track sized itself to these cards' min-content (381px, set by the
            charts inside them) and pushed the whole settings page 24px past a 390px phone. An
            explicit minmax(0,1fr) track lets the item shrink; the charts scroll or squeeze
            inside it, which is where the overflow belongs. */}
        <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-2">
          <div className="rounded-lg border border-border bg-muted/30 p-4">
            <p className="text-sm font-medium">Review funnel</p>
            <p className="mb-3 text-sm text-muted-foreground">
              What became of the {review.flaggedTotal} attempt{review.flaggedTotal === 1 ? "" : "s"} flagged in this window.
              Auto-triaged means the flag was cleared by the rule, <strong>not</strong> that anyone looked — it is counted apart
              from human review for exactly that reason.
            </p>
            <StackedShareBar
              empty="Nothing has been flagged in this window."
              segments={[
                {
                  key: "pendingReview",
                  label: "Awaiting review",
                  value: review.pendingReview,
                  color: "hsl(var(--warning))",
                  hint: "Still flagged — nobody has cleared these yet."
                },
                {
                  key: "humanReviewed",
                  label: "Human reviewed",
                  value: review.humanReviewed,
                  color: "hsl(var(--success))",
                  hint: "An admin marked these reviewed; the note they left is stored with the attempt."
                },
                {
                  key: "autoTriaged",
                  label: "Auto-triaged",
                  value: review.autoTriaged,
                  color: "hsl(var(--info))",
                  hint: "Cleared automatically as an honest failure. No human has seen these."
                }
              ]}
            />
          </div>

          <div className="rounded-lg border border-border bg-muted/30 p-4">
            <p className="text-sm font-medium">Enrollment coverage</p>
            <p className="mb-3 text-sm text-muted-foreground">
              {enrollment.covered} user{enrollment.covered === 1 ? "" : "s"} are covered by the current policy (
              {enrollment.enforcementMode === "ALL" ? "everyone" : "individually selected"}). There is no background retraining in
              this product — a face model exists only because the person completed the guided multi-pose enrollment, which
              replaces whatever they had before. So this is what "trained" means here.
            </p>
            <StackedShareBar
              empty="Nobody is covered by the policy yet."
              segments={[
                {
                  key: "multiPose",
                  label: "Multi-pose",
                  value: enrollment.multiPose,
                  color: "hsl(var(--success))",
                  hint: "Three or more templates from the guided wizard — the accuracy this feature was calibrated for."
                },
                {
                  key: "singlePose",
                  label: "Single-pose",
                  value: enrollment.singlePose,
                  color: "hsl(var(--warning))",
                  hint: "Enrolled before the guided wizard. Verification works, but marginal scores are likelier — ask them to re-enroll."
                },
                {
                  key: "staleModel",
                  label: "Needs re-enrollment",
                  value: enrollment.staleModel,
                  color: "hsl(var(--destructive))",
                  hint: "Enrolled against a superseded model. Embeddings aren't comparable across versions, so these people cannot verify at all."
                },
                {
                  key: "notEnrolled",
                  label: "Not enrolled",
                  value: enrollment.notEnrolled,
                  color: "hsl(var(--muted-foreground))",
                  hint: "Covered by the policy with no face model — every protected action is blocked for them."
                }
              ]}
            />
            <EnrollmentGapList readOnly={readOnly} />
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

const GAP_LABEL: Record<FaceEnrollmentGapKind, string> = {
  SINGLE_POSE: "Single-pose",
  STALE_MODEL: "Needs re-enrollment",
  NOT_ENROLLED: "Not enrolled"
};

const GAP_TONE: Record<FaceEnrollmentGapKind, string> = {
  SINGLE_POSE: "bg-warning/15 text-warning-ink",
  STALE_MODEL: "bg-destructive/10 text-destructive-ink",
  NOT_ENROLLED: "bg-muted text-muted-foreground"
};

/**
 * WHO, by name, behind the coverage bar above.
 *
 * WHY the bar alone wasn't enough: "3 single-pose" is a fact, not a task. Those three people are
 * the measured source of this workspace's no-match rate, and the only fix is one of them spending
 * fifteen seconds in the wizard — which needs an ask addressed to a person. The reminder reuses
 * the workspace's existing enrollment-reminder notification (same 72h dedupe as the daily worker),
 * so this button cannot become a way to spam anybody.
 */
function EnrollmentGapList({ readOnly }: { readOnly: boolean }) {
  const queryClient = useQueryClient();
  const gaps = useQuery({ queryKey: ["face", "enrollment-gaps"], queryFn: faceApi.enrollmentGaps });

  const remind = useMutation({
    mutationFn: (userIds: string[]) => faceApi.remindEnrollment(userIds),
    onSuccess: (result) => {
      // `skipped` is the dedupe, not an error — saying "0 sent" without saying why reads as broken.
      toast.success(result.sent > 0 ? `Reminded ${result.sent} ${result.sent === 1 ? "person" : "people"}` : "Nobody reminded", {
        description:
          result.skipped > 0
            ? `${result.skipped} already had an enrollment reminder in the last 72 hours and were skipped.`
            : undefined
      });
      runInBackground(queryClient.invalidateQueries({ queryKey: ["face", "enrollment-gaps"] }));
    },
    onError: () => toast.error("Could not send the reminder")
  });

  if (gaps.isLoading) return <Skeleton className="mt-4 h-24 w-full" />;
  const rows = gaps.data?.gaps ?? [];
  if (rows.length === 0) {
    return <p className="mt-4 text-sm text-muted-foreground">Every covered user has a multi-pose face model. Nothing to chase.</p>;
  }

  return (
    <div className="mt-4">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium">
          {rows.length} {rows.length === 1 ? "person needs" : "people need"} attention
        </p>
        {!readOnly && (
          <Button size="sm" variant="outline" onClick={() => remind.mutate(rows.map((r) => r.userId))} disabled={remind.isPending}>
            {remind.isPending ? <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> : <Send className="mr-2 h-3.5 w-3.5" />}
            Remind everyone
          </Button>
        )}
      </div>
      {/* Own scroll container: a long name plus an email must never widen the settings page. */}
      <div className="max-h-64 overflow-auto rounded-lg border border-border">
        <ul className="divide-y divide-border">
          {rows.map((row) => (
            <li key={row.userId} className="flex flex-wrap items-center justify-between gap-2 p-2 text-sm">
              <div className="min-w-0">
                <p className="truncate font-medium">{row.name}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {row.email}
                  {row.kind === "SINGLE_POSE" && ` · ${row.templateCount} of ${gaps.data?.multiPoseTemplateMin ?? 3} angles`}
                  {row.lastRemindedAt && ` · last reminded ${new Date(row.lastRemindedAt).toLocaleDateString()}`}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Badge variant="secondary" className={GAP_TONE[row.kind]}>
                  {GAP_LABEL[row.kind]}
                </Badge>
                {!readOnly && (
                  <Button size="sm" variant="ghost" onClick={() => remind.mutate([row.userId])} disabled={remind.isPending}>
                    Remind
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

const LOG_PAGE_SIZES = [10, 20, 50, 100];

/** Must stay in step with ATTEMPT_SORT_FIELDS in face.controller.ts — the server rejects anything
 *  outside its own allowlist, so a typo here is a 422 rather than a silent unsorted result. */
type AttemptSortField = "createdAt" | "similarity" | "livenessScore" | "outcome" | "context";

/** The values `FaceVerificationAttempt.outcome` and `.context` actually take. Listed rather than
 *  derived from the current page of rows: a filter that only offers the values already on screen
 *  can't be used to FIND the ones that aren't. */
// FACE_OUTCOMES is the shared list mirroring the server's own — an earlier draft of this list
// invented plausible-sounding values (REJECTED_NO_MATCH and friends) that the column has never
// held, which produced filters that silently matched nothing, and the draft after it derived the
// list from OUTCOME_TONE, so LOW_QUALITY being absent there dropped it from the filter too.
const ATTEMPT_OUTCOMES = FACE_OUTCOMES;
const ATTEMPT_CONTEXTS = ["TIMESHEET", "TICKET", "APPROVAL"];

/** A sortable column header. Renders a real <button> inside the <th> so it's keyboard-reachable
 *  and announces its state, rather than a click handler on a bare cell. */
function SortableTh({
  field,
  sort,
  onSort,
  children
}: {
  field: AttemptSortField;
  sort: { by: AttemptSortField; dir: "asc" | "desc" };
  onSort: (field: AttemptSortField) => void;
  children: ReactNode;
}) {
  const active = sort.by === field;
  return (
    <th className="p-2 font-medium" aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
      <button
        type="button"
        onClick={() => onSort(field)}
        className="inline-flex items-center gap-1 rounded hover:text-foreground focus-ring"
      >
        {children}
        {active ? (
          sort.dir === "asc" ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />
        ) : (
          <ArrowUpDown className="h-3 w-3 opacity-40" />
        )}
      </button>
    </th>
  );
}

/** The audit surface — recent attempts, flagged ones first, with the scores behind each decision.
 *  Paginated server-side (see the /face/attempts handler for why this one log can't page in the
 *  browser like the DataTable surfaces do). */
function FaceReviewLog({ readOnly }: { readOnly: boolean }) {
  // Cards or table — only one of them is rendered. See useCardLayout for the measurement.
  const cardLayout = useCardLayout();
  const queryClient = useQueryClient();
  const [flaggedOnly, setFlaggedOnly] = useState(true);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [searchInput, setSearchInput] = useState("");
  const [outcome, setOutcome] = useState("all");
  const [context, setContext] = useState("all");
  const [sort, setSort] = useState<{ by: AttemptSortField; dir: "asc" | "desc" }>({ by: "createdAt", dir: "desc" });
  /** Explicitly ticked flagged rows on the CURRENT page. Cleared whenever the result set's shape
   *  changes — a selection that silently survives a filter change is how the wrong rows get
   *  bulk-cleared. */
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkNote, setBulkNote] = useState("");

  // Debounced so typing a name doesn't fire a query per keystroke against a server-paged endpoint.
  const search = useDebouncedValue(searchInput, 300);

  const attempts = useQuery({
    queryKey: ["face", "attempts", { flaggedOnly, page, pageSize, search, outcome, context, sort }],
    queryFn: () =>
      faceApi.listAttempts({
        flaggedOnly,
        page,
        pageSize,
        search: search || undefined,
        outcome: outcome === "all" ? undefined : outcome,
        context: context === "all" ? undefined : context,
        sortBy: sort.by,
        sortDir: sort.dir
      }),
    // Keeps the previous page rendered while the next one loads, so paging doesn't flash the
    // empty state — the same feel as the client-paged tables elsewhere.
    placeholderData: (prev) => prev
  });

  // Any change to the SHAPE of the result set returns to page 1 — staying on page 4 of a set that
  // now has one page shows a truthful-but-useless empty table. The selection resets with it, and
  // ALSO on page turns: ticked boxes the viewer can no longer see are not a selection, they are
  // a trap for the bulk button.
  useEffect(() => {
    setPage(1);
  }, [search, outcome, context, flaggedOnly, pageSize, sort]);
  useEffect(() => {
    setSelected(new Set());
  }, [search, outcome, context, flaggedOnly, pageSize, sort, page]);

  const toggleSort = (by: AttemptSortField) =>
    setSort((prev) => (prev.by === by ? { by, dir: prev.dir === "asc" ? "desc" : "asc" } : { by, dir: "desc" }));

  const anyFilterActive = Boolean(search) || outcome !== "all" || context !== "all" || !flaggedOnly;
  const resetFilters = () => {
    setSearchInput("");
    setOutcome("all");
    setContext("all");
    setFlaggedOnly(true);
    setSort({ by: "createdAt", dir: "desc" });
  };

  const rows = attempts.data?.rows ?? [];
  const total = attempts.data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const firstShown = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const lastShown = Math.min(page * pageSize, total);

  // Anything that changes the size or shape of the result set resets to page 1 — landing on a
  // page that no longer exists shows a truthful-but-useless empty table. Done in the handlers
  // rather than as a render-time setState, which risks an update loop.
  const changeFilter = (next: boolean) => {
    setFlaggedOnly(next);
    setPage(1);
  };
  const changePageSize = (next: number) => {
    setPageSize(next);
    setPage(1);
  };

  // The note is optional but persisted and audited (see PATCH /face/attempts/:id/review), and it
  // is the only place the REASON a flag was cleared survives — "was this looked at?" is answered
  // by reviewedAt, "why was it fine?" only by this.
  const review = useMutation({
    mutationFn: ({ id, note }: { id: string; note?: string }) => faceApi.reviewAttempt(id, note),
    onSuccess: () => {
      toast.success("Marked reviewed");
      runInBackground(queryClient.invalidateQueries({ queryKey: ["face", "attempts"] }));
      // The funnel counts move the moment a flag is cleared, so the charts must not keep showing
      // the pre-review split.
      runInBackground(queryClient.invalidateQueries({ queryKey: ["face", "analytics"] }));
    },
    onError: () => toast.error("Could not update")
  });

  // Invalidated by prefix rather than refetching this one query: every filter/page combination is
  // its own cache entry, so a plain refetch would leave the entries behind the current view stale.
  const [refreshing, setRefreshing] = useState(false);
  const refreshLog = () => {
    setRefreshing(true);
    runInBackground(queryClient.invalidateQueries({ queryKey: ["face", "attempts"] }).finally(() => setRefreshing(false)));
  };

  const bulkReview = useMutation({
    mutationFn: (payload: Parameters<typeof faceApi.reviewAttemptsBulk>[0]) => faceApi.reviewAttemptsBulk(payload),
    onSuccess: ({ reviewed }) => {
      toast.success(reviewed > 0 ? `Marked ${reviewed} attempt${reviewed === 1 ? "" : "s"} reviewed` : "Nothing was flagged in that set");
      setSelected(new Set());
      setBulkNote("");
      runInBackground(queryClient.invalidateQueries({ queryKey: ["face", "attempts"] }));
      runInBackground(queryClient.invalidateQueries({ queryKey: ["face", "analytics"] }));
    },
    onError: () => toast.error("Could not mark those reviewed")
  });

  const flaggedOnPage = rows.filter((a) => a.flaggedForReview);
  const allPageSelected = flaggedOnPage.length > 0 && flaggedOnPage.every((a) => selected.has(a.id));
  const togglePageSelection = () =>
    setSelected(allPageSelected ? new Set() : new Set(flaggedOnPage.map((a) => a.id)));
  const toggleRow = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  /** The filter as the server will re-derive it — kept next to the query args so the bulk set and
   *  the table can never be built from different inputs. */
  const bulkFilter = {
    outcome: outcome === "all" ? undefined : outcome,
    context: context === "all" ? undefined : context,
    search: search || undefined
  };

  const autoTriage = useMutation({
    mutationFn: faceApi.autoTriage,
    onSuccess: ({ resolved }) => {
      toast.success(resolved > 0 ? `Cleared ${resolved} honest failure${resolved === 1 ? "" : "s"}` : "Nothing to clear right now");
      runInBackground(queryClient.invalidateQueries({ queryKey: ["face", "attempts"] }));
      // Moves rows out of "awaiting review" and into "auto-triaged" — the funnel would otherwise
      // keep showing a backlog that no longer exists.
      runInBackground(queryClient.invalidateQueries({ queryKey: ["face", "analytics"] }));
    },
    onError: () => toast.error("Could not run auto-triage")
  });

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2">
              <ShieldCheck className="h-5 w-5" />
              Verification log
            </CardTitle>
            <CardDescription>Recent identity checks and their scores. Use this to calibrate the match threshold.</CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {/* Not behind `readOnly` — that gate exists for actions that WRITE, and a read-only
                viewer still needs the log to be current without reloading the page. */}
            <Button
              variant="outline"
              size="sm"
              aria-label="Refresh verification log"
              disabled={refreshing}
              onClick={refreshLog}
              title="Re-fetch the log without reloading the page"
            >
              {refreshing ? (
                <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="mr-2 h-3.5 w-3.5" />
              )}
              Refresh
            </Button>
            {!readOnly && (
              <Button
                variant="outline"
                size="sm"
                disabled={autoTriage.isPending}
                onClick={() => autoTriage.mutate()}
                title="Clears flags on failures where the same person clearly passed within the hour and nothing looked like an injection attempt"
              >
                <Wand2 className={`mr-2 h-3.5 w-3.5 ${autoTriage.isPending ? "animate-pulse" : ""}`} />
                Auto-triage now
              </Button>
            )}
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {/* Filter bar. Stacks on a phone and sits on one row from `sm` up — the same shape the
            DataTable surfaces use, so this log stops being the one table without controls. */}
        <div className="grid gap-2 rounded-lg border border-border bg-muted/30 p-3">
          <div className="grid gap-2 sm:grid-cols-[1fr_auto_auto]">
            <div className="relative min-w-0">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                className="h-9 pl-8"
                placeholder="Search by name or email..."
                aria-label="Search verification log"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
              />
            </div>
            <Select value={outcome} onValueChange={setOutcome}>
              <SelectTrigger className="h-9 w-full sm:w-[150px]" aria-label="Filter by outcome">
                <SelectValue placeholder="Outcome" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All outcomes</SelectItem>
                {ATTEMPT_OUTCOMES.map((value) => (
                  <SelectItem key={value} value={value}>
                    {value.replaceAll("_", " ").toLowerCase()}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={context} onValueChange={setContext}>
              <SelectTrigger className="h-9 w-full sm:w-[140px]" aria-label="Filter by context">
                <SelectValue placeholder="Context" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All contexts</SelectItem>
                {ATTEMPT_CONTEXTS.map((value) => (
                  <SelectItem key={value} value={value}>
                    {value.toLowerCase()}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {/* changeFilter, not setFlaggedOnly: toggling this changes the size of the result
                  set, and staying on page 7 of a list that now has two pages shows an empty table
                  that looks like "no flagged checks". That is what the helper exists for — it was
                  written and then not wired up here, while its sibling changePageSize was. */}
              <Switch id="face-flagged-only" checked={flaggedOnly} onCheckedChange={changeFilter} />
              <Label htmlFor="face-flagged-only" className="cursor-pointer">Flagged only</Label>
            </div>
            {anyFilterActive && (
              <Button variant="ghost" size="sm" className="h-8" onClick={resetFilters}>
                <RotateCcw className="mr-1.5 h-3.5 w-3.5" />Reset
              </Button>
            )}
          </div>
        </div>

        {/* The bulk bar — appears whenever the current view contains flagged rows. Two modes,
            mirroring the users page: the ticked selection, or EVERYTHING the filter matches
            (server re-derives that set from the same fields, so it cannot drift from the table). */}
        {!readOnly && (selected.size > 0 || (flaggedOnly && total > 0)) && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-primary/30 bg-primary/5 p-2.5">
            <p className="text-sm">
              {selected.size > 0 ? (
                <>
                  <strong>{selected.size}</strong> selected
                </>
              ) : (
                <>
                  <strong>{total}</strong> flagged match{total === 1 ? "es" : ""} the current filters
                </>
              )}
            </p>
            <Input
              className="h-8 w-full sm:w-72"
              placeholder="Shared review note (optional, audited)"
              maxLength={2000}
              value={bulkNote}
              onChange={(e) => setBulkNote(e.target.value)}
            />
            <div className="ml-auto flex items-center gap-2">
              {selected.size > 0 && (
                <Button
                  size="sm"
                  disabled={bulkReview.isPending}
                  onClick={() => bulkReview.mutate({ ids: [...selected], note: bulkNote.trim() || undefined })}
                >
                  {bulkReview.isPending ? <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="mr-2 h-3.5 w-3.5" />}
                  Mark {selected.size} reviewed
                </Button>
              )}
              {flaggedOnly && total > selected.size && (
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button size="sm" variant={selected.size > 0 ? "outline" : "default"} disabled={bulkReview.isPending}>
                      Mark all {total} matching
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>Clear {total} review flag{total === 1 ? "" : "s"}?</AlertDialogTitle>
                      <AlertDialogDescription>
                        Every flagged attempt matching the current filters — including pages you haven&apos;t looked at — is
                        marked reviewed under your name{bulkNote.trim() ? ", with your note attached to each" : ""}. This is
                        the whole filtered set, not just this page.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Cancel</AlertDialogCancel>
                      <AlertDialogAction onClick={() => bulkReview.mutate({ filter: bulkFilter, note: bulkNote.trim() || undefined })}>
                        Mark all reviewed
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              )}
            </div>
          </div>
        )}

        {attempts.isLoading ? (
          <Skeleton className="h-32 w-full" />
        ) : rows.length === 0 ? (
          <EmptyState
            compact
            title={flaggedOnly ? "Nothing flagged for review" : "No verification attempts recorded yet"}
            action={flaggedOnly ? <Button variant="outline" size="sm" className="h-[44px]" onClick={() => setFlaggedOnly(false)}>Show all attempts</Button> : undefined}
          />
        ) : (
          <>
            {/* Desktop table / mobile cards — same dual-rendering fallback the Tickets and Team
                pages use below the sm breakpoint. */}
            {!cardLayout && (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-left text-muted-foreground">
                    <tr>
                      {!readOnly && (
                        <th className="w-8 p-2">
                          <Checkbox
                            checked={allPageSelected}
                            disabled={flaggedOnPage.length === 0}
                            onCheckedChange={togglePageSelection}
                            aria-label="Select every flagged attempt on this page"
                          />
                        </th>
                      )}
                      {/* "User" isn't sortable: the search box above already answers "whose?", and a
                          name sort over a server-paged log invites scrolling for someone rather than
                          searching for them. */}
                      <th className="p-2 font-medium">User</th>
                      <SortableTh field="createdAt" sort={sort} onSort={toggleSort}>When</SortableTh>
                      <SortableTh field="context" sort={sort} onSort={toggleSort}>Context</SortableTh>
                      <SortableTh field="outcome" sort={sort} onSort={toggleSort}>Outcome</SortableTh>
                      <SortableTh field="similarity" sort={sort} onSort={toggleSort}>Match</SortableTh>
                      <SortableTh field="livenessScore" sort={sort} onSort={toggleSort}>Live</SortableTh>
                      <th className="p-2" />
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((a) => (
                      <tr key={a.id} className="border-t border-border">
                        {!readOnly && (
                          <td className="p-2">
                            {/* Only flagged rows are selectable — the bulk action clears flags, and a
                                ticked box on an unflagged row would promise something it can't do. */}
                            {a.flaggedForReview && (
                              <Checkbox
                                checked={selected.has(a.id)}
                                onCheckedChange={() => toggleRow(a.id)}
                                aria-label={`Select ${a.user.name}'s ${a.outcome.replaceAll("_", " ").toLowerCase()} attempt`}
                              />
                            )}
                          </td>
                        )}
                        <td className="p-2">
                          <div className="font-medium">{a.user.name}</div>
                          <div className="text-xs text-muted-foreground">{a.user.email}</div>
                        </td>
                        <td className="p-2 text-muted-foreground">{new Date(a.createdAt).toLocaleString()}</td>
                        <td className="p-2 text-muted-foreground">{a.context}</td>
                        <td className="p-2">
                          <div className="flex flex-wrap items-center gap-1">
                            <Badge className={OUTCOME_TONE[a.outcome] ?? ""} variant="secondary">
                              {a.outcome.replaceAll("_", " ").toLowerCase()}
                            </Badge>
                            {a.virtualCameraSuspected && (
                              <span title={`Suspected virtual camera${a.deviceLabel ? `: ${a.deviceLabel}` : ""}`}>
                                <VideoOff className="h-3.5 w-3.5 text-destructive" />
                              </span>
                            )}
                            {a.unfamiliarNetwork && (
                              <span title="First time verifying from this network">
                                <Wifi className="h-3.5 w-3.5 text-warning" />
                              </span>
                            )}
                            {a.provenanceSuspect && (
                              <span title={a.provenanceNote ?? "Capture timing didn't line up with its challenge — worth a look"}>
                                <ShieldAlert className="h-3.5 w-3.5 text-warning" />
                              </span>
                            )}
                            {a.autoResolvedReason && (
                              <span title={a.autoResolvedReason}>
                                <Wand2 className="h-3.5 w-3.5 text-muted-foreground" />
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="p-2 tabular-nums">{a.similarity != null ? a.similarity.toFixed(3) : "—"}</td>
                        <td className="p-2 tabular-nums">{a.livenessScore != null ? a.livenessScore.toFixed(2) : "—"}</td>
                        <td className="p-2 text-right">
                          <AttemptActions attempt={a} readOnly={readOnly} onReview={(note) => review.mutate({ id: a.id, note })} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* Sorting for the card layout. The sortable <th>s only exist in the table above, so
                without this a phone user has filters and search but no sort at all — the gap this
                whole change set exists to close. */}
            {cardLayout && (
              <div className="flex items-center gap-2">
                <Label htmlFor="face-log-sort" className="shrink-0 text-xs text-muted-foreground">Sort by</Label>
                <Select
                  value={`${sort.by}:${sort.dir}`}
                  onValueChange={(v) => {
                    const [by, dir] = v.split(":") as [AttemptSortField, "asc" | "desc"];
                    setSort({ by, dir });
                  }}
                >
                  <SelectTrigger id="face-log-sort" className="h-9"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="createdAt:desc">Newest first</SelectItem>
                    <SelectItem value="createdAt:asc">Oldest first</SelectItem>
                    <SelectItem value="similarity:asc">Match score, lowest first</SelectItem>
                    <SelectItem value="similarity:desc">Match score, highest first</SelectItem>
                    <SelectItem value="livenessScore:asc">Liveness, lowest first</SelectItem>
                    <SelectItem value="outcome:asc">Outcome</SelectItem>
                    <SelectItem value="context:asc">Context</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}

            {cardLayout && (
              <div className="space-y-2">
                {rows.map((a) => (
                  <div key={a.id} className="rounded-lg border border-border p-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate font-medium">{a.user.name}</p>
                        <p className="truncate text-xs text-muted-foreground">{a.user.email}</p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {a.virtualCameraSuspected && (
                          <span title={`Suspected virtual camera${a.deviceLabel ? `: ${a.deviceLabel}` : ""}`}>
                            <VideoOff className="h-3.5 w-3.5 text-destructive" />
                          </span>
                        )}
                        {a.unfamiliarNetwork && (
                          <span title="First time verifying from this network">
                            <Wifi className="h-3.5 w-3.5 text-warning" />
                          </span>
                        )}
                        {a.provenanceSuspect && (
                          <span title={a.provenanceNote ?? "Capture timing didn't line up with its challenge — worth a look"}>
                            <ShieldAlert className="h-3.5 w-3.5 text-warning" />
                          </span>
                        )}
                        <Badge className={OUTCOME_TONE[a.outcome] ?? ""} variant="secondary">
                          {a.outcome.replaceAll("_", " ").toLowerCase()}
                        </Badge>
                      </div>
                    </div>
                    <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-muted-foreground">
                      <div className="flex justify-between">
                        <dt>When</dt>
                        <dd>{new Date(a.createdAt).toLocaleString()}</dd>
                      </div>
                      <div className="flex justify-between">
                        <dt>Context</dt>
                        <dd>{a.context}</dd>
                      </div>
                      <div className="flex justify-between">
                        <dt>Match</dt>
                        <dd className="tabular-nums">{a.similarity != null ? a.similarity.toFixed(3) : "—"}</dd>
                      </div>
                      <div className="flex justify-between">
                        <dt>Live</dt>
                        <dd className="tabular-nums">{a.livenessScore != null ? a.livenessScore.toFixed(2) : "—"}</dd>
                      </div>
                    </dl>
                    <div className="mt-2 flex justify-end">
                      <AttemptActions attempt={a} readOnly={readOnly} onReview={(note) => review.mutate({ id: a.id, note })} />
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Same footer shape as DataTable's (showing X-Y of N · page-size select · prev/next)
                so the log reads like every other table in the app, even though the paging is
                server-side here. */}
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-xs text-muted-foreground">
                Showing {firstShown}-{lastShown} of {total}
                {attempts.isFetching && <span className="ml-2 opacity-70">updating…</span>}
              </p>
              <div className="flex items-center gap-2">
                <Select value={String(pageSize)} onValueChange={(v) => changePageSize(Number(v))}>
                  {/* Slightly wider than DataTable's 90px: "100 / page" clips at that width. */}
                  <SelectTrigger className="h-8 w-[106px] text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {LOG_PAGE_SIZES.map((size) => (
                      <SelectItem key={size} value={String(size)}>{size} / page</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button variant="outline" size="sm" aria-label="Previous page" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1}>
                  <ChevronLeft className="h-3.5 w-3.5" />
                </Button>
                <span className="text-xs tabular-nums text-muted-foreground">
                  Page {page} of {pageCount}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  aria-label="Next page"
                  onClick={() => setPage((p) => Math.min(pageCount, p + 1))}
                  disabled={page >= pageCount}
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function AttemptActions({
  attempt,
  readOnly,
  onReview
}: {
  attempt: FaceAttemptRow;
  readOnly: boolean;
  /** `note` is optional on purpose — clearing an obvious flag shouldn't demand prose. */
  onReview: (note?: string) => void;
}) {
  const [aiOpen, setAiOpen] = useState(false);
  const [aiResult, setAiResult] = useState<FaceReviewAiSummary | null>(null);
  const [captureOpen, setCaptureOpen] = useState(false);
  const [captureUrl, setCaptureUrl] = useState<string | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewNote, setReviewNote] = useState("");

  // The image route is authenticated, so the capture is fetched as a blob through the api client
  // (which carries the bearer token) and shown in-app. The old window.open() navigated with no
  // Authorization header and served every admin a JSON 401 instead of the image.
  const viewCapture = useMutation({
    mutationFn: () => faceApi.attemptImage(attempt.id),
    onSuccess: (blob) => {
      setCaptureUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return URL.createObjectURL(blob);
      });
      setCaptureOpen(true);
    },
    onError: (err: { response?: { status?: number } }) =>
      toast.error("Could not load the capture", {
        description:
          err?.response?.status === 404
            ? "This image has been purged by the retention policy."
            : "The image could not be fetched — try refreshing the page."
      })
  });

  const closeCapture = (open: boolean) => {
    setCaptureOpen(open);
    if (!open) {
      setCaptureUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
    }
  };

  const aiSummary = useMutation({
    mutationFn: () => faceApi.aiSummary(attempt.id),
    onSuccess: (result) => {
      setAiResult(result);
      setAiOpen(true);
    },
    onError: (err: { response?: { data?: { message?: string } } }) =>
      toast.error("Could not generate a summary", {
        description: err?.response?.data?.message ?? "AI may be disabled for this workspace (Workspace Settings → AI)."
      })
  });

  const RISK_TONE: Record<FaceReviewAiSummary["risk"], string> = {
    LOW: "bg-success/15 text-success-ink",
    MEDIUM: "bg-warning/15 text-warning-ink",
    HIGH: "bg-destructive/10 text-destructive-ink"
  };

  return (
    <div className="flex items-center justify-end gap-1">
      {attempt.hasImage && (
        <Button
          variant="ghost"
          size="icon"
          className="h-9 w-9"
          title="View capture"
          disabled={viewCapture.isPending}
          onClick={() => viewCapture.mutate()}
        >
          <Eye className={`h-4 w-4 ${viewCapture.isPending ? "animate-pulse" : ""}`} />
        </Button>
      )}
      {!readOnly && (
        <Button
          variant="ghost"
          size="icon"
          className="h-9 w-9"
          title="AI review summary — history, signals, and a recommendation (needs the AI toggle in the AI tab)"
          disabled={aiSummary.isPending}
          onClick={() => aiSummary.mutate()}
        >
          <Sparkles className={`h-4 w-4 ${aiSummary.isPending ? "animate-pulse" : ""}`} />
        </Button>
      )}
      {attempt.flaggedForReview && !readOnly && (
        <Button variant="outline" size="sm" onClick={() => setReviewOpen(true)}>
          Mark reviewed
        </Button>
      )}

      {/* The note the API has always accepted and read back, which nothing ever sent. Clearing a
          flag without one leaves an audit trail that records WHO cleared it and WHEN but never
          WHY — the single question anyone re-opening a disputed submission actually has. */}
      <Dialog open={reviewOpen} onOpenChange={setReviewOpen}>
        <DialogContent className="w-[calc(100vw-2rem)] max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-primary" />
              Mark reviewed
            </DialogTitle>
            <DialogDescription>
              Clears the review flag on {attempt.user.name}'s {attempt.outcome.replaceAll("_", " ").toLowerCase()} check from{" "}
              {new Date(attempt.createdAt).toLocaleString()}. The note is optional, stored with the attempt, and written to the
              audit log.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor={`review-note-${attempt.id}`}>Note (optional)</Label>
            <Textarea
              id={`review-note-${attempt.id}`}
              rows={3}
              maxLength={2000}
              value={reviewNote}
              placeholder="e.g. Confirmed with the employee — bad light in the warehouse, re-verified in person."
              onChange={(e) => setReviewNote(e.target.value)}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setReviewOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                onReview(reviewNote.trim() || undefined);
                setReviewOpen(false);
                setReviewNote("");
              }}
            >
              Mark reviewed
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={aiOpen} onOpenChange={setAiOpen}>
        <DialogContent className="w-[calc(100vw-2rem)] max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-primary" />
              AI review summary
            </DialogTitle>
            <DialogDescription>
              Drafted from this person's attempt history and signals — metadata only, never images. The decision stays yours.
            </DialogDescription>
          </DialogHeader>
          {aiResult && (
            <div className="space-y-3 text-sm">
              <Badge className={RISK_TONE[aiResult.risk]} variant="secondary">
                {aiResult.risk} risk
              </Badge>
              <p>{aiResult.summary}</p>
              <div className="rounded-lg border border-border bg-muted/30 p-3">
                <p className="text-xs font-semibold uppercase text-muted-foreground">Recommendation</p>
                <p className="mt-1">{aiResult.recommendation}</p>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={captureOpen} onOpenChange={closeCapture}>
        <DialogContent className="w-[calc(100vw-2rem)] max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Eye className="h-4 w-4 text-primary" />
              Verification capture
            </DialogTitle>
            <DialogDescription>
              The frame stored for this check — {new Date(attempt.createdAt).toLocaleString()}, outcome{" "}
              {attempt.outcome.toLowerCase().replace(/_/g, " ")}. Served through the authenticated
              image route; it is never publicly addressable.
            </DialogDescription>
          </DialogHeader>
          {captureUrl && (
            <img
              src={captureUrl}
              alt="Stored verification capture"
              className="max-h-[60vh] w-full rounded-lg border border-border object-contain"
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

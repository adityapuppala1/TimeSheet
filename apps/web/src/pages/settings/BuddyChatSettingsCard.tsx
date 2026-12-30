/**
 * WHAT: Workspace settings > Buddy Chat (/app/settings?tab=buddy), for super admins: every choice of the workspace, in
 * sections, saved as one with the version it was read with.
 * WHY one draft for all sections: PUT /api/buddy/settings takes the whole object. Changes are staged, checked in a window,
 * then saved; when somebody else saved first, what was changed here is put on top of their version and nothing is lost.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Ban, Bell, BellRing, ChartColumn, FileSearch, Lock, MessageSquare, Paperclip, Power, Scale, Search, Shield, ShieldX, Sparkles, Users, type LucideIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { BUDDY_AI_SETTINGS, BUDDY_FILE_LIMITS, BUDDY_INVESTIGATIONS_APPROVERS_HINT, BUDDY_LIMITS, BUDDY_PRIVATE_REVIEW, type BuddySettingsView } from "@timesheet/shared";
import { LeaveGuard } from "../../components/access/LeaveGuard";
import { Receiver } from "../../components/buddy/ai/parts";
import { BuddyPeopleField, usePeopleChoices } from "../../components/buddy/BuddyPeopleField";
import { ApproversProposal } from "../../components/buddy/investigations/ApproversProposal";
import { SCANNER_WORDS } from "../../components/buddy/dashboard/FilesHealth";
import { Alert, AlertDescription, AlertTitle } from "../../components/ui/alert";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui/card";
import { Checkbox } from "../../components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Skeleton } from "../../components/ui/skeleton";
import { Switch } from "../../components/ui/switch";
import { Textarea } from "../../components/ui/textarea";
import { toast } from "../../components/ui/toaster";
import {
  BUDDY_CHOICES,
  BUDDY_LABELS,
  BUDDY_SECTIONS,
  changedSettings,
  describeValue,
  draftErrors,
  draftFrom,
  lockReason,
  privateChatStatus,
  rebaseDraft,
  sameDraft,
  saveProblem,
  sectionOf,
  settingsFrom,
  type BuddyChoiceKey,
  type BuddyDraft,
  type BuddyErrors,
  type BuddyKey,
  type BuddySaveProblem,
  type BuddySectionId
} from "../../lib/buddy-settings";
import { OWN_SIGN_IN_ONLY, shortDay } from "../../lib/buddy/investigations";
import { runInBackground } from "../../lib/run-in-background";
import { useSendOnce } from "../../lib/use-send-once";
import { cn } from "../../lib/utils";
import { BUDDY_DASHBOARD_KEY, BUDDY_SETTINGS_KEY, BUDDY_STATUS_KEY, buddyApi } from "../../services/buddy-api";

const ICONS: Record<BuddySectionId, LucideIcon> = { general: Power, people: Users, messages: MessageSquare, files: Paperclip, privacy: Lock, safety: Shield, notifications: Bell, ai: Sparkles, alerts: BellRing };

interface SaveFailure {
  response?: { status?: number; data?: { code?: string; message?: string } };
}

/** Reads again on coming back to the tab or the window, never over unsaved changes. */
function useRefreshOnReturn(active: boolean, refresh: () => void) {
  const latest = useRef(refresh);
  const was = useRef(active);
  useEffect(() => {
    latest.current = refresh;
  });
  useEffect(() => {
    if (active && !was.current) latest.current();
    was.current = active;
    if (!active) return;
    const onFocus = () => latest.current();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [active]);
}

/** `active`: this is the open tab (it stays mounted when it is not). */
export function BuddyChatSettingsCard({ active = true }: Readonly<{ active?: boolean }>) {
  // The library's refetch on focus is off: it knows nothing of unsaved edits.
  const view = useQuery({ queryKey: BUDDY_SETTINGS_KEY, queryFn: buddyApi.settings, staleTime: Infinity, refetchOnWindowFocus: false, retry: false });
  const queryClient = useQueryClient();
  const unsavedRef = useRef(false);
  useRefreshOnReturn(active, () => {
    if (unsavedRef.current) return;
    runInBackground(view.refetch());
    runInBackground(queryClient.invalidateQueries({ queryKey: BUDDY_STATUS_KEY }));
  });
  if (view.isLoading) {
    return (
      <div className="grid gap-3" aria-label="Loading Buddy Chat settings" aria-busy="true">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-80 w-full" />
      </div>
    );
  }
  if (!view.data) {
    const data = (view.error as SaveFailure | null)?.response?.data;
    const notInPlan = data?.code === "MODULE_NOT_IN_PLAN";
    return (
      <Alert variant={notInPlan ? "warning" : "destructive"}>
        <AlertTriangle />
        <AlertTitle>{notInPlan ? "Buddy Chat is not in your plan" : "Buddy Chat settings could not be loaded"}</AlertTitle>
        <AlertDescription>
          <p>{notInPlan ? "Nothing that was saved is deleted. Ask whoever manages your plan, then open this tab again." : (data?.message ?? "Check your connection, then try again.")}</p>
          <Button variant="outline" className="mt-2 min-h-[44px]" onClick={() => runInBackground(view.refetch())}>Try again</Button>
        </AlertDescription>
      </Alert>
    );
  }
  const reload = async () => {
    const result = await view.refetch();
    return result.isError ? undefined : result.data;
  };
  return <Editor view={view.data} reload={reload} unsavedRef={unsavedRef} />;
}

/** The staged form: `base` is the version it was made from, so it can be carried over a newer save. */
interface Staged {
  base: BuddySettingsView;
  draft: BuddyDraft;
}

function useSectionChoice() {
  const [params] = useSearchParams();
  const asked = params.get("section");
  return useState<BuddySectionId>(() => BUDDY_SECTIONS.find((s) => s.id === asked)?.id ?? "general");
}

type EditorProps = Readonly<{ view: BuddySettingsView; reload: () => Promise<BuddySettingsView | undefined>; unsavedRef: { current: boolean } }>;

function Editor({ view, reload, unsavedRef }: EditorProps) {
  const queryClient = useQueryClient();
  const [staged, setStaged] = useState<Staged | null>(null);
  const [section, setSection] = useSectionChoice();
  const [reviewing, setReviewing] = useState(false);
  const [problem, setProblem] = useState<BuddySaveProblem | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const nav = useRef<HTMLElement>(null);

  // Typing that changes nothing yet (a new empty line) is dropped once a newer version has been read.
  const live = staged && (staged.base.version === view.version || changedSettings(staged.base.settings, staged.draft).length > 0) ? staged : null;
  const base = live?.base ?? view;
  const draft = live?.draft ?? draftFrom(view.settings);
  const changed = changedSettings(base.settings, draft);
  const proposed = view.approversProposal?.people.map((p) => p.id) ?? [];
  const errors = draftErrors(draft, base.settings, base.plan, proposed);
  const repair = base.unreadable.length + base.unreadableAlerts.length > 0;
  const invalid = changed.length > 0 || repair ? (Object.keys(errors) as BuddyKey[]) : [];
  // A value that could not be read is put right by saving, with nothing changed.
  const unsaved = changed.length > 0;
  const savable = unsaved || repair;
  const people = usePeopleChoices(base.people);

  const addsApprovers = draft.investigationApproverIds.some((id) => !base.settings.investigationApproverIds.includes(id));

  const set = (patch: Partial<BuddyDraft>) => {
    const next = { ...draft, ...patch };
    setProblem((p) => (p?.conflict ? p : null));
    setStaged(sameDraft(next, draftFrom(base.settings)) ? null : { base, draft: next });
  };

  useEffect(() => {
    unsavedRef.current = unsaved;
  }, [unsaved, unsavedRef]);

  // The chosen section stays in sight in the row that scrolls on a phone.
  useEffect(() => {
    const row = nav.current;
    const chosen = row?.querySelector<HTMLElement>('[aria-current="page"]');
    if (row && chosen && row.scrollWidth > row.clientWidth) row.scrollLeft = chosen.offsetLeft - (row.clientWidth - chosen.offsetWidth) / 2;
  }, [section]);

  const take = (next: BuddySettingsView) => {
    queryClient.setQueryData(BUDDY_SETTINGS_KEY, next);
    runInBackground(queryClient.invalidateQueries({ queryKey: BUDDY_STATUS_KEY }));
  };

  /** A decision about proposed approvers saves a version of its own: what is being changed here goes on top of it. */
  const decided = (next: BuddySettingsView) => {
    take(next);
    if (!live) return;
    const moved = rebaseDraft(live.base.settings, live.draft, next.settings);
    setStaged(sameDraft(moved, draftFrom(next.settings)) ? null : { base: next, draft: moved });
  };

  const save = useMutation({
    mutationFn: () => buddyApi.save({ version: base.version, settings: settingsFrom(draft) }),
    onSuccess: (next) => {
      take(next);
      // It says which alerts are off, and at how much storage one is sent.
      runInBackground(queryClient.invalidateQueries({ queryKey: BUDDY_DASHBOARD_KEY }));
      setStaged(null);
      setReviewing(false);
      setProblem(null);
      toast.success(addsApprovers && next.approversProposal ? "Saved. Another super admin has to confirm the new approvers." : "Buddy Chat settings saved");
    },
    onError: (error) => {
      const next = saveProblem(error);
      setReviewing(false);
      setProblem(next);
      // The refusal of a person does not say which list they are in: open the one that was changed.
      const approvers = next.setting === "reportReviewerIds" && !changed.includes("reportReviewerIds") && changed.includes("investigationApproverIds");
      if (next.setting) setSection(sectionOf(approvers ? "investigationApproverIds" : next.setting));
    }
  });

  const saveOnce = useSendOnce(save.mutateAsync);

  /** `keep` puts my changes on top of the latest; without it they are discarded. A failed read changes nothing. */
  const loadLatest = async (keep: boolean) => {
    setLoadFailed(false);
    const latest = await reload();
    if (!latest) return setLoadFailed(true);
    if (keep && live) {
      const next = rebaseDraft(live.base.settings, live.draft, latest.settings);
      setStaged(sameDraft(next, draftFrom(latest.settings)) ? null : { base: latest, draft: next });
    } else setStaged(null);
    setProblem(null);
  };

  const discard = () => {
    if (problem?.conflict) return runInBackground(loadLatest(false));
    setStaged(null);
    setProblem(null);
  };

  const review = () => {
    if (invalid.length > 0) {
      setSection(sectionOf(invalid[0]));
      setProblem({ conflict: false, message: `${BUDDY_LABELS[invalid[0]]}: ${errors[invalid[0]]}`, setting: invalid[0] });
      return;
    }
    setProblem(null);
    setReviewing(true);
  };

  const fields: FieldProps = { view: base, draft, errors, set, refused: problem?.setting ?? null };
  const title = BUDDY_SECTIONS.find((s) => s.id === section)!.title;

  return (
    <div className="grid min-w-0 gap-4">
      <Notices view={view} />
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[14rem_minmax(0,1fr)] xl:grid-cols-[17rem_minmax(0,56rem)]">
        <nav ref={nav} aria-label="Buddy Chat settings sections" className="relative flex min-w-0 gap-1 overflow-x-auto rounded-xl border border-border bg-card p-2 shadow-xs lg:grid lg:overflow-visible lg:p-3">
          {BUDDY_SECTIONS.map((s) => {
            const Icon = ICONS[s.id];
            const wrong = invalid.some((key) => s.keys.includes(key));
            const edited = changed.some((key) => s.keys.includes(key));
            return (
              <button
                key={s.id}
                type="button"
                aria-current={s.id === section ? "page" : undefined}
                onClick={() => setSection(s.id)}
                className={cn("focus-ring flex min-h-[44px] shrink-0 items-center gap-2 whitespace-nowrap rounded-md px-3 text-left text-sm transition-colors", s.id === section ? "bg-primary/10 font-semibold text-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground")}
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="lg:flex-1">{s.title}</span>
                {(wrong || edited) && <span aria-hidden="true" className={cn("h-2 w-2 shrink-0 rounded-full", wrong ? "bg-destructive" : "bg-amber-500")} />}
                {wrong && <span className="sr-only">, needs attention</span>}
                {!wrong && edited && <span className="sr-only">, changed, not saved</span>}
              </button>
            );
          })}
        </nav>

        <div className="grid min-w-0 gap-4">
          {section === "general" && <General {...fields} />}
          {section === "people" && <PeopleGroups {...fields} />}
          {section === "messages" && <Messages {...fields} />}
          {section === "files" && <Files {...fields} />}
          {section === "privacy" && <Privacy {...fields} choices={people} proposalBox={<ApproversProposal proposal={view.approversProposal ?? null} take={decided} reload={reload} />} />}
          {section === "safety" && <Safety {...fields} choices={people} />}
          {section === "notifications" && <Notifications {...fields} />}
          {section === "ai" && <AiHelp {...fields} />}
          {section === "alerts" && <Alerts {...fields} />}
          <p className="sr-only" role="status">{`Showing ${title}`}</p>

          {problem?.conflict && (
            <Alert variant="warning">
              <AlertTriangle />
              <AlertTitle>Somebody else saved while you were working</AlertTitle>
              <AlertDescription>
                <p>Your changes are still here. Load the latest to put them on top of it, then check and save again.</p>
                {loadFailed && <p className="mt-1 font-medium">The latest could not be loaded. Check your connection, then try again.</p>}
                <Button variant="outline" className="mt-2 min-h-[44px]" onClick={() => runInBackground(loadLatest(true))}>Load the latest</Button>
              </AlertDescription>
            </Alert>
          )}
          {problem && !problem.conflict && (
            <Alert variant="destructive">
              <AlertTriangle />
              <AlertTitle>Not saved</AlertTitle>
              <AlertDescription>{problem.message}</AlertDescription>
            </Alert>
          )}

          {savable ? (
            <div role="region" aria-label="Unsaved changes" className="sticky bottom-[var(--phone-nav,calc(var(--spacing)*16))] z-20 flex flex-wrap items-center gap-2 rounded-xl border border-primary/40 bg-card p-3 pr-16 shadow-lg motion-safe:animate-fade-in lg:bottom-2 lg:pr-20">
              <p className="min-w-0 flex-1 basis-full text-sm font-medium sm:basis-40" role="status">
                {unsaved ? unsavedText(changed.length) : "Save to put the unreadable choices right."}
              </p>
              {unsaved && (
                <Button variant="ghost" className="min-h-[44px]" onClick={discard}>Discard</Button>
              )}
              <Button className="min-h-[44px]" disabled={Boolean(problem?.conflict) || save.isPending} onClick={review}>Review and save</Button>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">Changes apply to everyone in the workspace.</p>
          )}
          {unsaved && <LeaveGuard what="Buddy Chat settings" />}
        </div>
      </div>

      {reviewing && (
        <Review
          changes={changed.map((key) => ({ key, list: Array.isArray(base.settings[key]), from: describeValue(key, base.settings[key], people.nameOf), to: describeValue(key, settingsFrom(draft)[key], people.nameOf) }))}
          told={changed.some((key) => key === "investigationsEnabled" || key === "investigationApproverIds")}
          proposes={addsApprovers ? { replaces: Boolean(view.approversProposal) } : null}
          deletes={keepsShorter(base.settings.retentionDays, settingsFrom(draft).retentionDays)}
          saving={save.isPending}
          onSave={() => saveOnce()}
          onClose={() => setReviewing(false)}
        />
      )}
    </div>
  );
}

const unsavedText = (n: number) => `Unsaved changes: ${n} ${n === 1 ? "setting" : "settings"}.`;

/** What a list sends: days are numbers and "forever" is null. */
function chosen(name: BuddyChoiceKey, value: string) {
  if (name !== "retentionDays") return value;
  return value === "null" ? null : Number(value);
}

const RUNS_SERVER = "Ask whoever runs the server to";

/** What the server says about its keys, whoever asks. */
function KeyNotice({ view }: Readonly<{ view: BuddySettingsView }>) {
  const on = view.settings.enabled;
  if (on && view.keys === "WRONG") {
    return (
      <Alert variant="warning">
        <AlertTriangle />
        <AlertTitle>The keys on this server do not open this workspace's chats</AlertTitle>
        <AlertDescription>{`Nobody can use Buddy Chat until this is put right. ${RUNS_SERVER} put the earlier BUDDY_DATA_KEYS back.`}</AlertDescription>
      </Alert>
    );
  }
  if (view.keys !== "MISSING" && view.locks.enabled?.by !== "SERVER") return null;
  return (
    <Alert variant="warning">
      <AlertTriangle />
      <AlertTitle>This server has no Buddy Chat key</AlertTitle>
      <AlertDescription>{`${on ? "Nobody can use Buddy Chat until this is put right." : "Buddy Chat cannot be switched on."} ${RUNS_SERVER} set BUDDY_DATA_KEYS, restart it, then open this tab again. You can still save other settings.`}</AlertDescription>
    </Alert>
  );
}

function Notices({ view }: Readonly<{ view: BuddySettingsView }>) {
  const unreadable = [...view.unreadable, ...view.unreadableAlerts];
  return (
    <>
      <KeyNotice view={view} />
      {!view.plan.chat && (
        <Alert variant="warning">
          <AlertTriangle />
          <AlertTitle>Buddy Chat is not in your plan</AlertTitle>
          <AlertDescription>Your saved choices are kept. To switch it on, change the plan under Billing.</AlertDescription>
        </Alert>
      )}
      {unreadable.length > 0 && (
        <Alert variant="warning">
          <AlertTriangle />
          <AlertTitle>Some saved choices could not be read</AlertTitle>
          <AlertDescription>{`The standard value is shown for: ${unreadable.map((k) => BUDDY_LABELS[k]).join(", ")}. Save to put them right.`}</AlertDescription>
        </Alert>
      )}
    </>
  );
}

/** null: without a limit. */
const keepsShorter = (from: number | null, to: number | null) => to !== null && (from === null || to < from);

function Review({ changes, told, proposes, deletes, saving, onSave, onClose }: Readonly<{ changes: { key: BuddyKey; list: boolean; from: string; to: string }[]; told: boolean; proposes: { replaces: boolean } | null; deletes: boolean; saving: boolean; onSave: () => void; onClose: () => void }>) {
  const [understood, setUnderstood] = useState(false);
  const box = useId();
  // It stays open while the save runs: closed, the form could be edited and the edit would be lost when the save lands.
  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="max-h-[85dvh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Check before saving</DialogTitle>
          <DialogDescription>The changes apply to everyone in the workspace.</DialogDescription>
        </DialogHeader>
        {changes.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing changes. The values shown replace the ones that could not be read.</p>
        ) : (
          <dl className="grid min-w-0 gap-2">
            {changes.map((c) => (
              <div key={c.key} className="min-w-0 rounded-lg border border-border p-3">
                <dt className="text-sm font-semibold">{BUDDY_LABELS[c.key]}</dt>
                <dd className="break-words text-sm text-muted-foreground">
                  {c.list && c.from === c.to ? "The list was edited." : <>{c.from} <span aria-hidden="true">&rarr;</span><span className="sr-only">changes to</span> <span className="font-medium text-foreground">{c.to}</span></>}
                </dd>
              </div>
            ))}
          </dl>
        )}
        {proposes && (
          <p className="text-sm font-medium">
            New approvers are only proposed: another super admin has to confirm them.{proposes.replaces ? " This takes the place of the open proposal." : ""}
          </p>
        )}
        {told && <p className="rounded-lg bg-warning/15 p-3 text-sm">All super admins and all old and new approvers are told about the change to investigations.</p>}
        {deletes && (
          <div className="grid gap-2 rounded-lg bg-destructive/10 p-3 text-sm" data-deletes>
            <p className="font-semibold text-destructive-ink">This deletes older messages for good</p>
            <p>The server deletes messages and files older than that from the next night on. Private messages also go from each person's devices the next time Private chat is open there. Choosing a longer time again doesn't bring anything back.</p>
            <label htmlFor={box} className="flex min-h-[44px] items-center gap-2 font-medium">
              <Checkbox id={box} checked={understood} disabled={saving} onCheckedChange={(on) => setUnderstood(on === true)} />
              I understand that this can't be undone
            </label>
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" className="min-h-[44px]" disabled={saving} onClick={onClose}>Keep editing</Button>
          <Button className="min-h-[44px]" disabled={saving || (deletes && !understood)} onClick={onSave}>{saving ? "Saving..." : "Save changes"}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* ---------- Rows ---------- */

interface FieldProps {
  view: BuddySettingsView;
  draft: BuddyDraft;
  errors: BuddyErrors;
  set: (patch: Partial<BuddyDraft>) => void;
  /** The setting the last refusal is about. */
  refused: BuddyKey | null;
}
type PeopleProps = FieldProps & { choices: ReturnType<typeof usePeopleChoices> };

function Block({ title, children }: Readonly<{ title: string; children: ReactNode }>) {
  return (
    <Card className="min-w-0">
      <CardHeader className="pb-2">
        <CardTitle className="text-base">{title}</CardTitle>
      </CardHeader>
      <CardContent className="grid min-w-0 divide-y divide-border">{children}</CardContent>
    </Card>
  );
}

/** A label and its sentence on the left, the control on the right; on a phone a control that needs room goes below. */
function Row({ label, labelFor, hint, hintId, control, stack = false, children }: Readonly<{ label: string; labelFor?: string; hint?: ReactNode; hintId: string; control?: ReactNode; stack?: boolean; children?: ReactNode }>) {
  return (
    <div className="grid min-w-0 gap-2 py-3 first:pt-0 last:pb-0">
      <div className={cn("flex min-w-0 gap-3", stack ? "flex-col sm:flex-row sm:items-center sm:justify-between" : "items-start justify-between")}>
        <div className="min-w-0 sm:flex-1">
          <label htmlFor={labelFor} className="text-sm font-semibold">{label}</label>
          {hint && <div id={hintId} className="mt-0.5 text-xs leading-5 text-muted-foreground">{hint}</div>}
        </div>
        {control}
      </div>
      {children}
    </div>
  );
}

function LockNote({ reason }: Readonly<{ reason: string }>) {
  return (
    <span className="mt-1 flex items-start gap-1.5 font-medium text-foreground">
      <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {reason}
    </span>
  );
}

/** A locked control keeps the focus (aria-disabled, not disabled), so a screen reader can reach it and its reason. */
const LOCKED = "aria-disabled:cursor-not-allowed aria-disabled:opacity-50";

function SwitchRow({ name, hint, view, draft, errors, set, locked }: Readonly<FieldProps & { name: BuddyKey; hint?: string; locked?: string }>) {
  const id = `${useId()}-${name}`;
  // `locked` is a reason of this screen's own; switching off stays possible, as with the server's locks.
  const lock = lockReason(view, draft, name) ?? (locked ? { reason: locked, disabled: draft[name] !== true && view.settings[name] !== true } : null);
  const off = lock?.disabled ?? false;
  const note = (
    <>
      {hint}
      {lock && <LockNote reason={lock.reason} />}
      {errors[name] && <span className="mt-1 block font-medium text-destructive">{errors[name]}</span>}
    </>
  );
  return (
    <Row
      label={BUDDY_LABELS[name]}
      labelFor={id}
      hintId={`${id}-hint`}
      hint={hint || lock || errors[name] ? note : undefined}
      control={
        <span className="flex h-[44px] w-[44px] shrink-0 items-center justify-center">
          <Switch id={id} className={LOCKED} aria-describedby={hint || lock || errors[name] ? `${id}-hint` : undefined} aria-disabled={off || undefined} checked={draft[name] === true} onCheckedChange={(on) => !off && set({ [name]: on })} />
        </span>
      }
    />
  );
}

function ChoiceRow({ name, hint, draft, set, locked }: Readonly<FieldProps & { name: BuddyChoiceKey; hint?: string; locked?: string }>) {
  const id = `${useId()}-${name}`;
  return (
    <Row
      stack
      label={BUDDY_LABELS[name]}
      labelFor={id}
      hintId={`${id}-hint`}
      hint={locked ? <>{hint} <LockNote reason={locked} /></> : hint}
      control={
        <select
          id={id}
          aria-describedby={hint || locked ? `${id}-hint` : undefined}
          aria-disabled={locked ? true : undefined}
          className={cn("min-h-[44px] w-full min-w-0 shrink-0 rounded-md border border-input bg-background px-3 text-sm sm:w-72 sm:max-w-[50%]", LOCKED)}
          value={String(draft[name])}
          onChange={(e) => !locked && set({ [name]: chosen(name, e.target.value) })}
        >
          {BUDDY_CHOICES[name].map((c) => (
            <option key={c.value} value={c.value}>{c.label}</option>
          ))}
        </select>
      }
    />
  );
}

function NumberRow({ name, unit, hint, max, draft, errors, set, locked }: Readonly<FieldProps & { name: "maxGroupSize" | "maxFileMb" | "messagesPerMinute" | "storageAlertPercent"; unit: string; hint: string; max: number; locked?: string }>) {
  const id = `${useId()}-${name}`;
  const error = errors[name];
  return (
    <Row
      stack
      label={BUDDY_LABELS[name]}
      labelFor={id}
      hintId={`${id}-hint`}
      hint={locked ? <>{hint} <LockNote reason={locked} /></> : hint}
      control={
        <span className="flex shrink-0 items-center gap-2 sm:w-72 sm:max-w-[50%]">
          <Input id={id} inputMode="numeric" className={cn("min-h-[44px] w-32 text-right tabular-nums", LOCKED)} aria-disabled={locked ? true : undefined} readOnly={Boolean(locked)} data-max={max} aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-hint ${id}-error` : `${id}-hint`} value={draft[name]} onChange={(e) => set({ [name]: e.target.value })} />
          <span className="text-sm text-muted-foreground">{unit}</span>
        </span>
      }
    >
      {error && <p id={`${id}-error`} role="alert" className="text-sm text-destructive">{error}</p>}
    </Row>
  );
}

function ListRow({ name, hint, draft, errors, set, refused }: Readonly<FieldProps & { name: "blockedWords" | "blockedSites"; hint: string }>) {
  const id = `${useId()}-${name}`;
  // Said after the box is left, so half a site is not an error and nothing is announced at every key.
  const [typing, setTyping] = useState(false);
  const error = typing && refused !== name ? undefined : errors[name];
  return (
    <Row label={BUDDY_LABELS[name]} labelFor={id} hintId={`${id}-hint`} hint={hint}>
      <Textarea id={id} rows={4} spellCheck={false} aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-hint ${id}-error` : `${id}-hint`} value={draft[name]} onChange={(e) => set({ [name]: e.target.value })} onFocus={() => setTyping(true)} onBlur={() => setTyping(false)} />
      {error && <p id={`${id}-error`} role="alert" className="text-sm text-destructive">{error}</p>}
    </Row>
  );
}

/** An approver who was chosen a moment ago counts only later: "Counts from 7 Oct". */
function countsFrom(view: BuddySettingsView, id: string): string | undefined {
  const from = view.approvers?.find((a) => a.id === id)?.countsFrom;
  return from && Date.parse(from) > Date.now() ? `Counts from ${shortDay(from)}` : undefined;
}

function PeopleRow({ name, hint, view, draft, errors, set, choices }: Readonly<PeopleProps & { name: "investigationApproverIds" | "reportReviewerIds"; hint: ReactNode }>) {
  const id = `${useId()}-${name}`;
  const approvers = name === "investigationApproverIds";
  // Of the saved approvers still on the list: the server's sentence says why, and what has to be done.
  const stuck = approvers ? (view.approvers ?? []).filter((a) => a.cantDecide && draft[name].includes(a.id)) : [];
  const noteOf = (person: string) => (stuck.some((a) => a.id === person) ? "Can't decide" : countsFrom(view, person));
  return (
    <Row label={BUDDY_LABELS[name]} hintId={`${id}-hint`} hint={hint}>
      <BuddyPeopleField label={BUDDY_LABELS[name]} ids={draft[name]} people={view.people} choices={choices} errorId={errors[name] ? `${id}-error` : undefined} noteOf={approvers ? noteOf : undefined} onChange={(ids) => set({ [name]: ids })} />
      {errors[name] && <p id={`${id}-error`} role="alert" className="text-sm text-destructive">{errors[name]}</p>}
      {stuck.length > 0 && (
        <ul aria-label="Approvers who can't decide" className="grid min-w-0 gap-2 rounded-lg bg-warning/15 p-3 text-sm">
          {stuck.map((a) => (
            <li key={a.id} className="min-w-0 wrap-anywhere">
              <b>{choices.nameOf(a.id)}:</b> {a.cantDecide}
            </li>
          ))}
        </ul>
      )}
    </Row>
  );
}

/* ---------- Sections ---------- */

function General(p: Readonly<FieldProps>) {
  return (
    <Block title="General">
      <SwitchRow {...p} name="enabled" hint="Lets people in this workspace use Buddy Chat." />
      <p className="py-3 text-sm text-muted-foreground">Only people tagged as employees can use it. External accounts, system accounts and AI teammates never can.</p>
    </Block>
  );
}

/** The plan's limit, or nothing while the plan has no such part. A saved number above it is kept, so say which one applies. */
function planSays(p: FieldProps, key: "maxGroupSize" | "maxFileMb", unit: string): string {
  const { plan, settings } = p.view;
  if (!plan.chat || !(key === "maxGroupSize" ? plan.groups : plan.files)) return "";
  return settings[key] > plan[key] ? ` Your plan now allows up to ${plan[key]}${unit}, so ${plan[key]} applies.` : ` Your plan allows up to ${plan[key]}${unit}.`;
}

function PeopleGroups(p: Readonly<FieldProps>) {
  const noGroups = p.view.plan.groups ? undefined : "Groups are not in your plan.";
  return (
    <Block title="People and groups">
      <ChoiceRow {...p} name="whoCanMessage" hint={'With "Buddies only", a request must be accepted before the first message.'} />
      <ChoiceRow {...p} name="groupCreators" locked={noGroups} hint="Roles & access can also take this away from a role." />
      <NumberRow {...p} name="maxGroupSize" locked={noGroups} unit="people" max={BUDDY_LIMITS.groupPeopleMax} hint={`From 3.${planSays(p, "maxGroupSize", " people")}`} />
      <SwitchRow {...p} name="projectGroups" locked={noGroups} hint="A group for each project that follows its members." />
    </Block>
  );
}

function Messages(p: Readonly<FieldProps>) {
  return (
    <Block title="Messages">
      <ChoiceRow {...p} name="editWindow" hint="An edited message is marked." />
      <ChoiceRow {...p} name="deleteWindow" hint="Others see that a message was deleted." />
      <SwitchRow {...p} name="readReceipts" hint="Each person can hide what they have read, and then doesn't see what others have read." />
      <SwitchRow {...p} name="onlineStatus" hint="Online, away, on leave and shift ended, beside a name. On leave comes from approved leave, without its kind, and shift ended from the planned shift; both are shown only to buddies and where the person has written. Each person can hide theirs." />
      <SwitchRow {...p} name="stickers" hint="TimeSphere's own small pictures to send, and reactions that pop up. Off, stickers that were sent stay." />
      <SwitchRow {...p} name="polls" />
      <SwitchRow {...p} name="linkCards" hint="A link to a ticket, project or sprint shows a small card. Each person sees only what they may open. People who can create tickets can also make one from a message." />
    </Block>
  );
}

/** The scanner as the dashboard last saw it. Nothing while file sharing is off: the server sends none then. */
function ScannerNote() {
  const { data } = useQuery({ queryKey: [...BUDDY_DASHBOARD_KEY, 30], queryFn: () => buddyApi.dashboard(30), retry: false });
  const files = data?.files;
  if (!files) return null;
  const bad = files.scanner === "AWAY" || files.scanner === "FAILED";
  return (
    <div className="py-3 text-sm" data-scanner={files.scanner}>
      <p>
        <span className="font-semibold">Virus scanner: </span>
        <span className={cn(bad && "font-semibold text-destructive-ink")}>{SCANNER_WORDS[files.scanner]}</span>
      </p>
      {files.message && <p className="text-muted-foreground">{files.message}</p>}
    </div>
  );
}

function Files(p: Readonly<FieldProps>) {
  return (
    <>
      <Block title="File rules">
        <SwitchRow {...p} name="filesEnabled" hint="The rules below apply once file sharing is on." />
        <p className="py-3 text-sm text-muted-foreground">Every file is checked before anyone else can see it. This cannot be switched off.</p>
        <ScannerNote />
        <NumberRow {...p} name="maxFileMb" unit="MB" max={BUDDY_LIMITS.fileMbMax} hint={`Applies to every kind of file. No file can be larger than ${BUDDY_FILE_LIMITS.checkedMbMax} MB.${planSays(p, "maxFileMb", " MB")}`} />
        <SwitchRow {...p} name="allowPictures" hint="JPG, PNG, WebP, GIF" />
        <SwitchRow {...p} name="allowVideos" hint="MP4, WebM, MOV, and sound recordings" />
        <SwitchRow {...p} name="allowDocuments" hint="PDF, Word, Excel, PowerPoint, text" />
        <SwitchRow {...p} name="allowArchives" hint="Locked archives are always refused, because they cannot be checked." />
        <SwitchRow {...p} name="allowMacros" hint="Macros are a common way to spread malware." />
        <Row label="Programs, scripts, web pages and SVG files" hintId="buddy-always-refused" control={<Badge variant="secondary" className="shrink-0">Always refused</Badge>} />
      </Block>
      <Block title="Links">
        <SwitchRow {...p} name="linkPreviews" />
        <ListRow {...p} name="blockedSites" hint="One site on each line, like example.com. It covers its subdomains too." />
      </Block>
    </>
  );
}

const APPROVERS_HINT = `Two different people must approve each request. ${BUDDY_INVESTIGATIONS_APPROVERS_HINT}`;

function Privacy({ proposalBox, ...p }: Readonly<PeopleProps & { proposalBox: ReactNode }>) {
  return (
    <>
      <Block title="Keep messages and files">
        <ChoiceRow {...p} name="retentionDays" hint="Older messages and files are deleted, private messages on people's devices too. That can't be undone." />
      </Block>
      {proposalBox}
      <Block title="Investigations">
        <SwitchRow {...p} name="investigationsEnabled" hint="For a serious complaint or a legal request." />
        <PeopleRow
          {...p}
          name="investigationApproverIds"
          hint={
            <>
              <span className="block">{APPROVERS_HINT}</span>
              <span className="mt-1 block">Another super admin has to confirm new approvers. They can decide three days after that. Taking somebody off works at once.</span>
              <span className="mt-1 block font-medium text-foreground">{OWN_SIGN_IN_ONLY}</span>
            </>
          }
        />
      </Block>
      <PrivateChat {...p} />
    </>
  );
}

/* ---------- Private chat (design priv-09) ---------- */

/** A box that warns. Not an alert: it is part of the page, and a screen reader must not have it shouted on every visit. */
function Note({ icon: Icon = AlertTriangle, id, children }: Readonly<{ icon?: LucideIcon; id?: string; children: ReactNode }>) {
  return (
    <div id={id} className="flex min-w-0 items-start gap-2.5 rounded-lg bg-warning/15 p-3 text-sm">
      <Icon className="mt-0.5 h-4 w-4 shrink-0 text-warning-ink" aria-hidden="true" />
      <p className="min-w-0">{children}</p>
    </div>
  );
}

const PRIVATE_GIVES_UP: readonly [LucideIcon, string][] = [
  [Search, "Search: private chats are not searched."],
  [Sparkles, "AI help: none in private chats."],
  [ShieldX, "File checks: private chats take text only."],
  [Ban, "Blocked words and sites: can't be applied."],
  [FileSearch, "Investigations: private messages can't be part of a request."],
  [Scale, "Legal hold: does not reach the text."],
  [ChartColumn, "Dashboard: private messages are not counted."]
];

/** The switch of Private chat and everything a super admin has to know first. Switching on is asked once more. */
function PrivateChat({ view, draft, errors, set }: Readonly<FieldProps>) {
  const id = `${useId()}-privateChats`;
  const [asking, setAsking] = useState(false);
  const off = lockReason(view, draft, "privateChats")?.disabled ?? false;
  const unreviewed = BUDDY_PRIVATE_REVIEW === null;
  const toggle = (on: boolean) => {
    if (off) return;
    // Back to what is saved needs no second question.
    if (on && !view.settings.privateChats) return setAsking(true);
    set({ privateChats: on });
  };
  return (
    <>
      {unreviewed && view.privateTrial && !view.locks.privateChats && (
        <p className="flex items-center gap-2.5 rounded-lg border border-warning/40 bg-warning/15 px-3 py-2 text-sm font-semibold">
          <AlertTriangle className="h-4 w-4 shrink-0 text-warning-ink" aria-hidden="true" />
          Trial. Not reviewed. Don't write anything secret.
        </p>
      )}
      <Card className="min-w-0">
        <CardHeader className="pb-2">
          <CardTitle className="text-base">{BUDDY_LABELS.privateChats}</CardTitle>
        </CardHeader>
        <CardContent className="grid min-w-0 gap-3">
          <Row
            label="Allow Private chat"
            labelFor={id}
            hintId={`${id}-hint`}
            hint={
              <>
                {privateChatStatus(view, draft)}
                {errors.privateChats && <span className="mt-1 block font-medium text-destructive">{errors.privateChats}</span>}
              </>
            }
            control={
              <span className="flex h-[44px] w-[44px] shrink-0 items-center justify-center">
                <Switch id={id} className={cn("relative after:absolute after:-inset-2", LOCKED)} aria-describedby={unreviewed ? `${id}-hint ${id}-review` : `${id}-hint`} aria-disabled={off || undefined} checked={draft.privateChats} onCheckedChange={toggle} />
              </span>
            }
          />
          {unreviewed && (
            <Note id={`${id}-review`}>
              <b>No outside review yet.</b> Private chat may be used for real only after an independent outside team has reviewed it.
            </Note>
          )}
          <p className="text-sm leading-6">Private chat is built so that only your devices and the other person's devices can open these messages. TimeSphere's server passes them on, and gets the text only of a message that somebody reports.</p>
          <Note>In a browser, the server also delivers the app itself. Somebody who controls the server could deliver a changed app that reads your messages. Private chat protects against people who read the database or the backups, not against that.</Note>
          <div className="min-w-0">
            <h3 className="text-sm font-semibold">What your workspace gives up</h3>
            <ul className="mt-2 grid gap-2 text-sm">
              {PRIVATE_GIVES_UP.map(([Icon, words]) => (
                <li key={words} className="flex min-w-0 items-start gap-2.5">
                  <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="min-w-0">{words}</span>
                </li>
              ))}
            </ul>
          </div>
          <Note icon={Scale}>
            <b className="block">If you must keep records of all chats, leave Private chat off.</b>
            Old messages are deleted by your keeping time, but devices that stay closed can't be made to delete.
          </Note>
        </CardContent>
      </Card>
      {asking && (
        <AskPrivate
          unreviewed={unreviewed}
          onKeepOff={() => setAsking(false)}
          onSwitchOn={() => {
            setAsking(false);
            set({ privateChats: true });
          }}
        />
      )}
    </>
  );
}

function AskPrivate({ unreviewed, onKeepOff, onSwitchOn }: Readonly<{ unreviewed: boolean; onKeepOff: () => void; onSwitchOn: () => void }>) {
  return (
    <Dialog open onOpenChange={(open) => !open && onKeepOff()}>
      <DialogContent className="max-h-[85dvh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{unreviewed ? "Switch on Private chat for this trial?" : "Switch on Private chat?"}</DialogTitle>
          <DialogDescription className="sr-only">Read what your workspace gives up before you switch it on.</DialogDescription>
        </DialogHeader>
        <Note icon={Scale}>
          <b>Legal hold and investigations can't reach these messages.</b>
        </Note>
        {unreviewed && (
          <Note>
            <b>No outside team has reviewed it.</b> Don't let anyone write anything secret.
          </Note>
        )}
        <p className="text-sm">Search, AI help and file checks don't work in private chats.</p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button className="min-h-[44px]" onClick={onKeepOff}>Keep it off</Button>
          <Button variant="outline" className="min-h-[44px]" onClick={onSwitchOn}>Switch on</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Safety(p: Readonly<PeopleProps>) {
  return (
    <Block title="Safety">
      <PeopleRow {...p} name="reportReviewerIds" hint="Optional. Super admins always review reported messages; add others if you like. A reviewer sees the reported message and the few before it." />
      <ListRow {...p} name="blockedWords" hint="One word or phrase on each line. The sender is asked to change the message." />
      <NumberRow {...p} name="messagesPerMinute" unit="a minute" max={120} hint="From 5 to 120. Slows down spam." />
      <p className="pt-3">
        <Link to="/app/chat/safety" className="focus-ring inline-flex min-h-[44px] items-center rounded-sm text-sm font-semibold underline">Open reported messages</Link>
      </p>
    </Block>
  );
}

function Notifications(p: Readonly<FieldProps>) {
  return (
    <Block title="Notifications">
      <ChoiceRow {...p} name="quietHours" hint="Follows each person's shift. People can change it for themselves." />
      <SwitchRow {...p} name="showTextInNotifications" hint="When off, people see only who wrote." />
      <SwitchRow {...p} name="emailMissedMentions" hint="One email when a mention stays unread for an hour, at most one every four hours, without the message text." />
    </Block>
  );
}

const AI_HINTS: Partial<Record<BuddyKey, string>> = {
  aiCatchUp: "Each point links to its message.",
  aiImproveText: "Shorter, clearer or more polite.",
  aiDraftTicket: "The person checks it before saving."
};

function AiHelp(p: Readonly<FieldProps>) {
  return (
    <Block title="AI help">
      <div className="grid gap-1 pb-3 text-sm text-muted-foreground">
        <p>AI runs only when a person asks, on chats that person can read. It never sends a message.</p>
        <Receiver className="text-sm" />
      </div>
      {BUDDY_AI_SETTINGS.map((key) => (
        <SwitchRow key={key} {...p} name={key} hint={AI_HINTS[key]} />
      ))}
    </Block>
  );
}

function Alerts(p: Readonly<FieldProps>) {
  return (
    <Block title="Alerts">
      <p className="pb-3 text-sm text-muted-foreground">Super admins are told in the app and by email: once, again after a day while the problem lasts, and once when it is solved. With an alert off, the problem still shows under Usage and health.</p>
      <SwitchRow {...p} name="alertKeys" hint="Nobody can use Buddy Chat then. Told at once." />
      <SwitchRow {...p} name="alertFailedSends" hint="More than 5 messages, and over 5% of all, were not saved within 5 minutes." />
      <SwitchRow {...p} name="alertSlowUpdates" hint="For 5 minutes, many updates took over 10 seconds or none came through." />
      <SwitchRow {...p} name="alertCleanUp" hint="Old messages were not deleted two nights in a row." />
      <SwitchRow {...p} name="alertStorage" hint="At the percentage below, and again when the plan's space is full." />
      <NumberRow {...p} name="storageAlertPercent" unit="%" max={95} hint="From 50 to 95 percent of the plan's space." />
      <SwitchRow {...p} name="alertUnusualSending" hint="Somebody reached the sending limit in 10 or more minutes of an hour. It gives the number of people, not their names." />
    </Block>
  );
}

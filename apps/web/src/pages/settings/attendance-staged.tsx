/**
 * The staged save of the attendance settings API: a draft, one Save for what changed, and a confirm
 * naming how many people a workspace-wide change reaches.
 *
 * WHY ITS OWN MODULE: two settings tabs write through this API. Attendance & Leave holds most of it;
 * probation, exit encashment and birthdays belong to People (HR). One rule for both, so a section
 * that moved tab cannot save differently from the ones that stayed.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../../components/ui/alert-dialog";
import { Button } from "../../components/ui/button";
import { toast } from "../../components/ui/toaster";
import { absenceSettingsProblem, changesPayload, cleanDraft, diffLeaveSettings, diffSettings, impactReasons, punchOutSettingsProblem, rosterOffText, sectionOfSetting, type SettingsDraft } from "../../lib/attendance-settings-model";
import { planSettingsSave, runSettingsSave } from "../../lib/attendance-settings-save";
import { rosterApi, ROSTER_STATUS_KEY } from "../../lib/roster-api";
import { runInBackground } from "../../lib/run-in-background";
import { refreshSignedInUser } from "../../lib/user-views";
import { attendanceAdminApi, MY_TODAY_QUERY_KEY, type AttendanceSettings } from "../../services/attendance-api";
import { LEAVE_STATUS_KEY, leaveAdminApi, type LeaveSettings } from "../../services/leave-api";
import { LEAVE_SETTINGS_KEY } from "./LeaveSettingsSections";

export const ATTENDANCE_SETTINGS_KEY = ["attendance-admin", "settings"] as const;

export const serverMessage = (err: any, fallback: string) => err?.response?.data?.message ?? fallback;

export function useStagedAttendance({ readOnly, withLeave = false, onRefused }: { readOnly: boolean; withLeave?: boolean; onRefused: (sectionId: string) => void }) {
  const queryClient = useQueryClient();
  const config = useQuery({ queryKey: ATTENDANCE_SETTINGS_KEY, queryFn: attendanceAdminApi.settings.get });
  const leaveEntitled = Boolean(config.data?.entitlements?.leaveManagementEnabled);
  const leaveCfg = useQuery({ queryKey: LEAVE_SETTINGS_KEY, queryFn: leaveAdminApi.settings, enabled: withLeave && leaveEntitled });

  const [draft, setDraft] = useState<SettingsDraft>({});
  const [leaveDraft, setLeaveDraft] = useState<Partial<LeaveSettings>>({});
  const [confirm, setConfirm] = useState<{ reasons: string[]; people: number | null } | null>(null);

  const saved = config.data?.settings;
  const savedLeave = leaveCfg.data?.settings;
  const changes = useMemo(() => (saved ? diffSettings(saved, draft) : []), [saved, draft]);
  const leaveChanges = useMemo(() => (savedLeave ? diffLeaveSettings(savedLeave, leaveDraft) : []), [savedLeave, leaveDraft]);
  const dirtySections = useMemo(() => {
    const out = new Set(changes.map((c) => sectionOfSetting(c.key)).filter(Boolean) as string[]);
    if (leaveChanges.length > 0) out.add("leave-settings");
    return out;
  }, [changes, leaveChanges]);

  // WFH and probation screens key off the HR status, so a switch must reach them at once, not after staleTime.
  const refreshHrViews = () => {
    // Which menu entries are there depends on what is switched on.
    runInBackground(refreshSignedInUser());
    for (const queryKey of [["attendance", "hr"], ["attendance", "wfh"], ["attendance", "probation"], ["leave", "types"], ["leave", "preview"]]) {
      runInBackground(queryClient.invalidateQueries({ queryKey }));
    }
  };

  const afterSave = () => {
    setDraft({});
    setLeaveDraft({});
    setConfirm(null);
    toast.success("Settings saved");
    runInBackground(queryClient.invalidateQueries({ queryKey: ATTENDANCE_SETTINGS_KEY }));
    runInBackground(queryClient.invalidateQueries({ queryKey: LEAVE_SETTINGS_KEY }));
    // The sidebar and the leave screens key off these, so they must notice the switch at once.
    runInBackground(queryClient.invalidateQueries({ queryKey: LEAVE_STATUS_KEY }));
    runInBackground(queryClient.invalidateQueries({ queryKey: MY_TODAY_QUERY_KEY }));
    runInBackground(queryClient.invalidateQueries({ queryKey: ROSTER_STATUS_KEY }));
    refreshHrViews();
  };

  const saveAll = useMutation({
    mutationFn: async () => {
      // Only attendance must be loaded: on the Team plan (or when the leave GET failed) there is no leave half.
      if (!saved) throw new Error("not loaded");
      const plan = planSettingsSave({ attendancePayload: changesPayload(saved, draft), leaveLoaded: Boolean(savedLeave), leaveChangeCount: leaveChanges.length, leaveDraft });
      const outcome = await runSettingsSave(plan, { saveAttendance: attendanceAdminApi.settings.update, saveLeave: leaveAdminApi.updateSettings });
      if (outcome.status === "failed") throw outcome.error;
      return outcome;
    },
    onSuccess: (outcome) => {
      if (outcome.status === "saved") {
        afterSave();
        return;
      }
      // Half-saved: the attendance part is live, so it leaves the staged set; only leave stays staged.
      setDraft({});
      setConfirm(null);
      runInBackground(queryClient.invalidateQueries({ queryKey: ATTENDANCE_SETTINGS_KEY }));
      runInBackground(queryClient.invalidateQueries({ queryKey: MY_TODAY_QUERY_KEY }));
      refreshHrViews();
      onRefused("leave-settings");
      toast.error("Attendance settings saved; leave settings were not", {
        description: serverMessage(outcome.error, "Your leave changes are still staged. Try saving again.")
      });
    },
    onError: (err: unknown) => {
      // The section holding the first staged value is where a refused save is shown.
      const first = [...dirtySections][0];
      if (first) onRefused(first);
      toast.error("Could not save", { description: serverMessage(err, "Nothing was lost; your changes are still staged.") });
      setConfirm(null);
    }
  });

  const stage = (patch: SettingsDraft) => {
    if (saved) setDraft((d) => cleanDraft(saved, { ...d, ...patch }));
  };
  const stageLeave = (patch: Partial<LeaveSettings>) =>
    setLeaveDraft((d) => {
      const next = { ...d, ...patch } as Partial<LeaveSettings>;
      for (const k of Object.keys(next) as Array<keyof LeaveSettings>) if (savedLeave && next[k] === savedLeave[k]) delete next[k];
      return next;
    });

  const requestSave = async () => {
    if (!saved) return;
    // The server refuses these combinations too (422); saying so here keeps the draft intact.
    const punchOutProblem = punchOutSettingsProblem({ ...saved, ...draft });
    if (punchOutProblem) {
      onRefused("punch-out");
      toast.error("Check the punch-out settings", { description: punchOutProblem });
      return;
    }
    const absenceProblem = absenceSettingsProblem({ ...saved, ...draft });
    if (absenceProblem) {
      onRefused("absence");
      toast.error("Check the absence insights settings", { description: absenceProblem });
      return;
    }
    const reasonsList = impactReasons(saved, draft);
    if (reasonsList.length === 0) {
      saveAll.mutate();
      return;
    }
    let people: number | null = null;
    try {
      people = (await attendanceAdminApi.settings.impact()).people;
    } catch {
      /* the count is context, not a gate: confirm without it */
    }
    if (saved.rosterEnabled && (draft.rosterEnabled === false || (saved.attendanceEnabled && draft.attendanceEnabled === false))) {
      try {
        reasonsList.push(rosterOffText(await rosterApi.impact()));
      } catch {
        /* as above */
      }
    }
    setConfirm({ reasons: reasonsList, people });
  };

  const values: AttendanceSettings | undefined = saved ? { ...saved, ...draft } : undefined;
  const leaveValues: LeaveSettings | null = savedLeave ? { ...savedLeave, ...leaveDraft } : null;

  return {
    config,
    leaveCfg,
    saved,
    savedLeave,
    values,
    leaveValues,
    leaveEntitled,
    dirtySections,
    disabled: readOnly || saveAll.isPending,
    changed: (key: keyof AttendanceSettings) => key in draft,
    stage,
    stageLeave,
    refreshHrViews,
    /** The bar to show while anything is staged, or null. */
    bar:
      changes.length + leaveChanges.length > 0 && !readOnly ? (
        <DirtyBar changes={[...changes, ...leaveChanges]} saving={saveAll.isPending} onDiscard={() => { setDraft({}); setLeaveDraft({}); }} onSave={() => runInBackground(requestSave())} />
      ) : null,
    dialog: <ImpactDialog confirm={confirm} onCancel={() => setConfirm(null)} onConfirm={() => saveAll.mutate()} />
  };
}

/** Where a save bar (or two) sits: above the mobile tab bar, clear of the Ask AI button. */
export const SAVE_BARS_CLASS = "sticky bottom-[var(--phone-nav,68px)] z-30 grid min-w-0 gap-2 lg:bottom-4";

function DirtyBar({ changes, saving, onDiscard, onSave }: Readonly<{ changes: Array<{ label: string; from: string; to: string }>; saving: boolean; onDiscard: () => void; onSave: () => void }>) {
  const n = changes.length;
  const preview = changes.slice(0, 2).map((c) => c.label + ": " + c.from + " → " + c.to).join(" · ") + (n > 2 ? " · +" + (n - 2) + " more" : "");
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-primary/40 bg-card p-3 pr-16 shadow-lg" role="region" aria-label="Unsaved changes">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold tabular-nums">{n} unsaved {n === 1 ? "change" : "changes"}</p>
        <p className="truncate text-xs text-muted-foreground">{preview}</p>
      </div>
      <Button variant="ghost" className="min-h-[44px]" disabled={saving} onClick={onDiscard}>Discard</Button>
      <Button className="min-h-[44px]" disabled={saving} onClick={onSave}>{saving ? "Saving…" : "Save"}</Button>
    </div>
  );
}

function ImpactDialog({ confirm, onCancel, onConfirm }: Readonly<{ confirm: { reasons: string[]; people: number | null } | null; onCancel: () => void; onConfirm: () => void }>) {
  const people = confirm?.people;
  let title = "This affects everyone";
  if (people != null) title = "This affects " + people + (people === 1 ? " person" : " people");
  return (
    <AlertDialog open={Boolean(confirm)} onOpenChange={(o) => !o && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="grid gap-2">
              <ul className="list-disc pl-5">{confirm?.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
              <p>Save these changes?</p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Go back</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>Save changes</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

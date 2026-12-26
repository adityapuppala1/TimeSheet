/** HR settings, Private reports (hr:config; its members: a super admin): the committee, the dates and what the form promises. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import {
  HR_COMMITTEE_MIN_MEMBERS,
  HR_COMMITTEE_ROLE_LABELS,
  HR_POSH_DATES_NOTE,
  HR_POSH_DATE_LABELS,
  HR_PRIVATE_CASE_KIND_LABELS,
  HR_PRIVATE_LIMITS,
  HR_PRIVATE_PROMISE,
  canChangeHrReachSettings,
  hrCommitteeAddSchema,
  hrCommitteeRoles,
  hrPoshDateKeys,
  hrPrivateCaseKinds,
  hrPrivateSettingsInputSchema,
  type HrCommitteeMember,
  type HrCommitteeRole,
  type HrCommitteeSettingsView,
  type HrPrivateCaseKind
} from "@timesheet/shared";
import { fieldErrors } from "../../lib/hr-organisation";
import { errorCode, shortDate } from "../../lib/hr-support";
import { serverMessage } from "../../lib/payroll";
import { HR_COMMITTEE_KEY, hrHelpApi } from "../../services/hr-help-api";
import { useAuthStore } from "../../store/auth";
import { SupportProblem } from "../support/support-ui";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Skeleton } from "../ui/skeleton";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { HrConfirmDialog, HrField, HrLoadError, HrReadOnlyNote, HR_CARD_CLASS, HR_SELECT_CLASS } from "./hr-org-ui";
import { PersonPicker, type PickedPerson } from "./PersonPicker";
import { revealProps } from "./ui";

export function HrPrivateSettings({ readOnly }: Readonly<{ readOnly: boolean }>) {
  const mayChoose = useAuthStore((s) => canChangeHrReachSettings(s.user));
  const committee = useQuery({ queryKey: HR_COMMITTEE_KEY, queryFn: hrHelpApi.committee, refetchOnWindowFocus: false, retry: false });
  if (committee.isLoading) return <Skeleton className="h-64 w-full" />;
  if (committee.isError || !committee.data) return <HrLoadError error={committee.error} fallback="The committee could not be loaded." onRetry={() => committee.refetch()} />;
  const view = committee.data;
  const locked = readOnly || !view.canEdit;
  return (
    <div className="grid min-w-0 gap-4">
      <div className="min-w-0">
                <p className="text-sm text-muted-foreground">{`Only the committee reads them. A kind of report opens once ${HR_COMMITTEE_MIN_MEMBERS} members with an account handle it.`}</p>
      </div>
      {locked && <HrReadOnlyNote>You can see these settings but not change them.</HrReadOnlyNote>}
      {!view.keysReady && <HrReadOnlyNote>HR encryption keys are not set up, so no report can be stored yet.</HrReadOnlyNote>}
      <Members view={view} locked={locked || !mayChoose} note={!locked && !mayChoose} />
      <Rules key={view.settings.version} view={view} locked={locked} reload={() => committee.refetch()} />
      <section aria-label="What the form says" {...revealProps(2, HR_CARD_CLASS)}>
        <h3 className="text-sm font-semibold">What the form says before anyone writes</h3>
        <ul className="grid list-disc gap-1 pl-5 text-sm">
          {HR_PRIVATE_PROMISE.map((line) => <li key={line}>{line}</li>)}
        </ul>
        <p className="text-sm">{HR_PRIVATE_LIMITS}</p>
      </section>
      <section aria-label="Changes" {...revealProps(3, HR_CARD_CLASS)}>
        <h3 className="text-sm font-semibold">Changes</h3>
        {view.changes.length === 0 && <p className="text-sm text-muted-foreground">No changes yet.</p>}
        <ul className="grid gap-1 text-sm">
          {view.changes.map((c) => <li key={c.id} className="break-words">{[`${shortDate(c.at)}: ${c.by?.name ?? "Someone"}`, CHANGE_WORDS[c.what], c.name].filter(Boolean).join(" ")}</li>)}
        </ul>
      </section>
    </div>
  );
}

const CHANGE_WORDS = { ADDED: "added", CHANGED: "changed", REMOVED: "removed", SETTINGS: "changed the settings" } as const;

/** A member change answers with the whole view, so the screen shows what was stored. */
function useCommitteeWrite() {
  const qc = useQueryClient();
  const [problem, setProblem] = useState<string | null>(null);
  const write = useMutation({
    mutationFn: ({ call }: { call: () => Promise<HrCommitteeSettingsView>; after?: () => void }) => call(),
    onMutate: () => setProblem(null),
    onSuccess: (next, { after }) => {
      qc.setQueryData(HR_COMMITTEE_KEY, next);
      toast.success("Saved");
      after?.();
    },
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not save. Try again."))
  });
  return { write, problem, setProblem };
}

function Kinds({ value, onChange, disabled }: Readonly<{ value: HrPrivateCaseKind[]; onChange: (v: HrPrivateCaseKind[]) => void; disabled: boolean }>) {
  const id = useId();
  return (
    <fieldset className="grid min-w-0">
      <legend className="text-sm font-medium">Handles</legend>
      {hrPrivateCaseKinds.map((k) => (
        <div key={k} className="flex min-h-[44px] items-center gap-3">
          <Checkbox id={`${id}-${k}`} disabled={disabled} checked={value.includes(k)} onCheckedChange={(v) => onChange(v === true ? [...value, k] : value.filter((x) => x !== k))} />
          <Label htmlFor={`${id}-${k}`} className="min-w-0">{HR_PRIVATE_CASE_KIND_LABELS[k]}</Label>
        </div>
      ))}
    </fieldset>
  );
}

function RoleSelect({ value, onChange, disabled }: Readonly<{ value: HrCommitteeRole; onChange: (v: HrCommitteeRole) => void; disabled: boolean }>) {
  return (
    <HrField label="Role">
      {(p) => (
        <select {...p} disabled={disabled} className={HR_SELECT_CLASS} value={value} onChange={(e) => onChange(e.target.value as HrCommitteeRole)}>
          {hrCommitteeRoles.map((r) => <option key={r} value={r}>{HR_COMMITTEE_ROLE_LABELS[r]}</option>)}
        </select>
      )}
    </HrField>
  );
}

function Members({ view, locked, note }: Readonly<{ view: HrCommitteeSettingsView; locked: boolean; note: boolean }>) {
  const { write, problem, setProblem } = useCommitteeWrite();
  const [person, setPerson] = useState<PickedPerson | null>(null);
  const [external, setExternal] = useState("");
  const [role, setRole] = useState<HrCommitteeRole>("MEMBER");
  const [kinds, setKinds] = useState<HrPrivateCaseKind[]>(["POSH", "GRIEVANCE"]);
  const [removing, setRemoving] = useState<HrCommitteeMember | null>(null);
  const add = () => {
    const parsed = hrCommitteeAddSchema.safeParse({ personId: person?.id ?? null, externalName: person ? "" : external.trim(), role, kinds });
    if (!parsed.success) return setProblem(parsed.error.issues[0]?.message ?? "Check the fields.");
    write.mutate({
      call: () => hrHelpApi.addMember(parsed.data),
      after: () => {
        setPerson(null);
        setExternal("");
      }
    });
  };
  return (
    <section aria-label="Committee" {...revealProps(0, HR_CARD_CLASS)}>
      <h3 className="text-sm font-semibold">Committee</h3>
      {note && <HrReadOnlyNote>Only a super admin can choose who reads private reports.</HrReadOnlyNote>}
      {view.members.length === 0 && <p className="text-sm text-muted-foreground">Nobody yet.</p>}
      <ul className="grid min-w-0 grid-cols-1 gap-2">
        {view.members.map((m) => <Member key={`${m.id}-${m.role}-${m.kinds.join()}`} m={m} locked={locked} busy={write.isPending} onSave={(input) => write.mutate({ call: () => hrHelpApi.updateMember(m.id, input) })} onRemove={() => setRemoving(m)} />)}
      </ul>
      <p className="text-xs text-muted-foreground">A new member sees only later reports. To replace someone, add the new member first.</p>
      {!locked && (
        <div className="grid min-w-0 gap-3 border-t border-border pt-3">
          <PersonPicker label="Add a person" value={person} onChange={setPerson} />
          {!person && <HrField label="Or an external member without an account" help="Shown to employees. Reads nothing here.">{(p) => <Input {...p} className="min-h-[44px]" maxLength={120} value={external} onChange={(e) => { setExternal(e.target.value); if (e.target.value) setRole("EXTERNAL"); }} />}</HrField>}
          <RoleSelect value={role} onChange={setRole} disabled={false} />
          <Kinds value={kinds} onChange={setKinds} disabled={false} />
          <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" disabled={write.isPending} onClick={add}>Add member</Button>
        </div>
      )}
      {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
      <HrConfirmDialog
        open={removing !== null}
        title={`Remove ${removing?.name ?? "this member"}?`}
        body="They lose access to every report they could read. Every member is told."
        action="Remove"
        onClose={() => setRemoving(null)}
        onConfirm={() => {
          const id = removing!.id;
          setRemoving(null);
          write.mutate({ call: () => hrHelpApi.removeMember(id) });
        }}
      />
    </section>
  );
}

function Member({ m, locked, busy, onSave, onRemove }: Readonly<{ m: HrCommitteeMember; locked: boolean; busy: boolean; onSave: (input: { role: HrCommitteeRole; kinds: HrPrivateCaseKind[] }) => void; onRemove: () => void }>) {
  const [role, setRole] = useState(m.role);
  const [kinds, setKinds] = useState(m.kinds);
  const changed = role !== m.role || [...kinds].sort().join() !== [...m.kinds].sort().join();
  return (
    <li className="grid min-w-0 gap-2 rounded-lg border border-border p-3">
      <p className="break-words text-sm font-semibold">{m.name}</p>
      <p className="text-xs text-muted-foreground">{`Since ${shortDate(m.since)}${m.person ? "" : ". No account"}`}</p>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <RoleSelect value={role} onChange={setRole} disabled={locked} />
        <Kinds value={kinds} onChange={setKinds} disabled={locked} />
      </div>
      {!locked && (
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" className="min-h-[44px]" disabled={busy || !changed || kinds.length === 0} onClick={() => onSave({ role, kinds })}>Save member</Button>
          <Button type="button" variant="ghost" className="min-h-[44px] text-destructive" aria-label={`Remove ${m.name}`} disabled={busy} onClick={onRemove}>Remove</Button>
        </div>
      )}
    </li>
  );
}

function Rules({ view, locked, reload }: Readonly<{ view: HrCommitteeSettingsView; locked: boolean; reload: () => Promise<unknown> }>) {
  const qc = useQueryClient();
  const [d, setD] = useState(view.settings);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const dirty = JSON.stringify(d) !== JSON.stringify(view.settings);
  const save = useMutation({
    mutationFn: (input: typeof d) => hrHelpApi.saveCommitteeSettings(input),
    onSuccess: (next) => {
      toast.success("Saved");
      qc.setQueryData(HR_COMMITTEE_KEY, next);
    },
    onError: (err: unknown) => {
      setProblem(serverMessage(err, "Could not save. Try again."));
      setConflict(errorCode(err) === "HR_PRIVATE_SETTINGS_CHANGED");
    }
  });
  const number = (text: string) => (text === "" ? Number.NaN : Number(text));
  const shown = (n: number | null) => (n === null || Number.isNaN(n) ? "" : n);
  const submit = () => {
    setProblem(null);
    setConflict(false);
    const parsed = hrPrivateSettingsInputSchema.safeParse(d);
    if (parsed.success) {
      setErrors({});
      return save.mutate(parsed.data);
    }
    const found = fieldErrors(parsed.error.issues);
    setErrors(found);
    setProblem(Object.values(found)[0] ?? "Check the fields.");
  };
  return (
    <section aria-label="Dates and keeping" {...revealProps(1, HR_CARD_CLASS)}>
      <h3 className="text-sm font-semibold">Dates and keeping</h3>
      <fieldset disabled={locked} className="grid min-w-0 gap-3">
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          {hrPoshDateKeys.map((key) => (
            <HrField key={key} label={`${HR_POSH_DATE_LABELS[key]}, days`} error={errors[`poshDays.${key}`]} help="Empty means no reminder.">
              {(p) => <Input {...p} type="number" className="min-h-[44px]" value={shown(d.poshDays[key])} onChange={(e) => setD({ ...d, poshDays: { ...d.poshDays, [key]: e.target.value === "" ? null : Number(e.target.value) } })} />}
            </HrField>
          ))}
          <HrField label="Remind this many days before" error={errors.remindBeforeDays}>{(p) => <Input {...p} type="number" className="min-h-[44px]" value={shown(d.remindBeforeDays)} onChange={(e) => setD({ ...d, remindBeforeDays: number(e.target.value) })} />}</HrField>
          <HrField label="Keep a closed report, years" error={errors.keepYears}>{(p) => <Input {...p} type="number" className="min-h-[44px]" value={shown(d.keepYears)} onChange={(e) => setD({ ...d, keepYears: number(e.target.value) })} />}</HrField>
        </div>
        <p className="text-xs text-muted-foreground">{HR_POSH_DATES_NOTE}</p>
        <HrField label="Who else to turn to" error={errors.outsideHelp} help="Shown on the form, for example the district's Local Committee or a phone number.">{(p) => <Textarea {...p} rows={3} maxLength={1000} value={d.outsideHelp} onChange={(e) => setD({ ...d, outsideHelp: e.target.value })} />}</HrField>
      </fieldset>
      <SupportProblem message={problem} conflict={conflict} onReload={reload} />
      {!locked && <Button className="min-h-[44px] justify-self-start" disabled={!dirty || save.isPending} onClick={submit}>{save.isPending ? "Saving..." : "Save"}</Button>}
    </section>
  );
}

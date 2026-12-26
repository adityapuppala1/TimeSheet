/**
 * The Leave half of the Attendance & Leave settings tab (V17 UI v2): leave types, leave settings and
 * balance adjustments. Types are listed, created, edited and switched on or off — never deleted: a
 * type with history is disabled instead, exactly as the API enforces. Leave settings are STAGED with
 * the rest of the tab (the tab's sticky bar saves them); types and adjustments are actions with their
 * own confirmation, because each is one deliberate change rather than a setting.
 */
import { ScopePicker } from "../../components/attendance/ScopePicker";
import { GENDER_SCOPE_OPTIONS, genderScopeText, genderScopeValue, scopeSummary } from "../../lib/employment-type";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Lock, Pencil, Plane, Plus, Scale, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../components/ui/dialog";
import { EmptyState } from "../../components/ui/empty-state";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { SearchableSelect } from "../../components/ui/searchable-select";
import { Skeleton } from "../../components/ui/skeleton";
import { Switch } from "../../components/ui/switch";
import { toast } from "../../components/ui/toaster";
import { CardError } from "../../components/attendance/attendance-ui";
import { leaveColour } from "../../components/attendance/use-leave";
import { runInBackground } from "../../lib/run-in-background";
import { defaultSecondLead, firstLeadPatch } from "../../lib/attendance-settings-model";
import { attendanceAdminApi } from "../../services/attendance-api";
import { useAuthStore } from "../../store/auth";
import { HrReadOnlyNote } from "../../components/people/hr-org-ui";
import { leaveAdminApi, type LeavePurpose, type LeaveSettings, type LeaveTypeRow } from "../../services/leave-api";
import { StagedNumber, StagedSegment, StagedSelect, StagedToggle } from "./attendance-fields";

const serverMessage = (err: unknown, fallback: string) => (err as { response?: { data?: { message?: string } } })?.response?.data?.message ?? fallback;

export const LEAVE_TYPES_KEY = ["leave-admin", "types"] as const;
export const LEAVE_SETTINGS_KEY = ["leave-admin", "settings"] as const;

const COLOURS = ["primary", "success", "warning", "info", "accent", "destructive"] as const;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/* --------------------------------- leave types --------------------------------- */

interface TypeForm {
  code: string;
  name: string;
  colour: string;
  annualQuota: number;
  accrual: "YEARLY_UPFRONT" | "MONTHLY_PRORATA";
  carryForwardMax: number;
  allowHalfDay: boolean;
  isPaid: boolean;
  requiresApproval: boolean;
  requiresDocumentAfterDays: number | null;
  allowNegative: boolean;
  enabled: boolean;
  /** 7.0.0: empty = everyone on that axis. */
  scopeEmploymentTypes: string[];
  scopeSiteIds: string[];
  /** 7.6: empty = everyone; maternity ["FEMALE"], paternity ["MALE"]. */
  scopeGenders: string[];
  sandwichRule: boolean;
  /** Counts toward the absence score (Bradford factor) and pattern. Off by default. */
  countsTowardAbsenceScore: boolean;
  /** 7.6 HR policies. */
  countCalendarDays: boolean;
  minNoticeWorkingDays: number | null;
  shortNoticeRule: "WARN" | "BLOCK";
  purposes: LeavePurpose[];
  encashableOnExit: boolean;
  /** 7.6: maternity, paternity, bereavement: never a lapse or a liability. */
  grantedPerEvent: boolean;
}

const BLANK: TypeForm = {
  code: "",
  name: "",
  colour: "primary",
  annualQuota: 12,
  accrual: "MONTHLY_PRORATA",
  carryForwardMax: 0,
  allowHalfDay: true,
  isPaid: true,
  requiresApproval: true,
  requiresDocumentAfterDays: null,
  allowNegative: false,
  enabled: true,
  scopeEmploymentTypes: [],
  scopeSiteIds: [],
  scopeGenders: [],
  sandwichRule: false,
  countsTowardAbsenceScore: false,
  countCalendarDays: false,
  minNoticeWorkingDays: null,
  shortNoticeRule: "WARN",
  purposes: [],
  encashableOnExit: false,
  grantedPerEvent: false
};

function formFrom(t: LeaveTypeRow): TypeForm {
  return {
    code: t.code,
    name: t.name,
    colour: t.colour ?? "primary",
    annualQuota: t.annualQuota,
    accrual: t.accrual,
    carryForwardMax: t.carryForwardMax,
    allowHalfDay: t.allowHalfDay,
    isPaid: t.isPaid,
    requiresApproval: t.requiresApproval,
    requiresDocumentAfterDays: t.requiresDocumentAfterDays,
    allowNegative: t.allowNegative,
    enabled: t.enabled,
    scopeEmploymentTypes: t.scopeEmploymentTypes ?? [],
    scopeSiteIds: t.scopeSiteIds ?? [],
    scopeGenders: t.scopeGenders ?? [],
    sandwichRule: t.sandwichRule ?? false,
    countsTowardAbsenceScore: t.countsTowardAbsenceScore ?? false,
    countCalendarDays: t.countCalendarDays ?? false,
    minNoticeWorkingDays: t.minNoticeWorkingDays ?? null,
    shortNoticeRule: t.shortNoticeRule ?? "WARN",
    purposes: (t.purposes ?? []).map((p) => ({ ...p })),
    encashableOnExit: t.encashableOnExit ?? false,
    grantedPerEvent: t.grantedPerEvent ?? false
  };
}

function quotaText(t: LeaveTypeRow): string {
  const accrual = t.accrual === "MONTHLY_PRORATA" ? "accrues monthly" : "all at once";
  const carry = t.carryForwardMax > 0 ? ` · carry up to ${t.carryForwardMax}` : "";
  return `${t.annualQuota} days a year · ${accrual}${carry}`;
}

export function LeaveTypesSection({ readOnly, hrEntitled = true }: Readonly<{ readOnly: boolean; hrEntitled?: boolean }>) {
  const queryClient = useQueryClient();
  const q = useQuery({ queryKey: LEAVE_TYPES_KEY, queryFn: leaveAdminApi.types });
  const [editing, setEditing] = useState<EditingType | null>(null);
  const superAdmin = useSuperAdmin();
  const refresh = () => {
    runInBackground(queryClient.invalidateQueries({ queryKey: ["leave-admin"] }));
    // The apply form reads its own copy; a new purpose list or notice rule must reach it.
    runInBackground(queryClient.invalidateQueries({ queryKey: ["leave", "types"] }));
  };

  const toggle = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => leaveAdminApi.updateType(id, { enabled }),
    onSuccess: refresh,
    onError: (err) => toast.error("Could not change that type", { description: serverMessage(err, "Try again.") })
  });
  const save = useMutation({
    mutationFn: async ({ id, form }: { id: string | null; form: TypeForm }) => {
      const body = { ...form, purposes: form.purposes.map((p) => ({ label: p.label.trim(), unplanned: p.unplanned })).filter((p) => p.label) };
      if (id) {
        // The code is the stable key and is not editable.
        return leaveAdminApi.updateType(id, { ...body, code: undefined });
      }
      return leaveAdminApi.createType({ ...body, sortOrder: ((q.data ?? []).length + 1) * 10 });
    },
    onSuccess: () => {
      toast.success("Saved");
      setEditing(null);
      refresh();
    },
    onError: (err) => toast.error("Could not save the leave type", { description: serverMessage(err, "Check the values and try again.") })
  });

  if (q.isLoading) return <Skeleton className="h-40 w-full" />;
  if (q.isError) return <CardError message="Leave types could not be loaded." onRetry={() => runInBackground(q.refetch())} />;
  const list = q.data ?? [];

  return (
    <div className="grid min-w-0 gap-3">
      <p className="text-xs text-muted-foreground">Types are never deleted: one with history is switched off instead, and its past requests and balances stay as they were.</p>
      {list.length === 0 && <EmptyState compact icon={Plane} title="No leave types yet" description="Add one (Privilege, Casual, Sick …) before switching leave on." />}
      <ul className="grid gap-2">
        {list.map((t) => (
          <li key={t.id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border p-3">
            <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: leaveColour(t.colour) }} aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-semibold">
                <span className="truncate">{t.name}</span>
                <span className="font-mono text-xs font-normal text-muted-foreground">{t.code}</span>
                {!t.isPaid && <Badge variant="muted">Unpaid</Badge>}
              </p>
              <p className="text-xs text-muted-foreground">{quotaText(t)}</p>
              {(t.scopeEmploymentTypes?.length || t.scopeSiteIds?.length) ? <p className="text-xs text-muted-foreground">Only for: {scopeSummary(t.scopeEmploymentTypes, t.scopeSiteIds)}</p> : null}
              {t.scopeGenders?.length ? <p className="text-xs text-muted-foreground">{genderScopeText(t.scopeGenders)}</p> : null}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <span className="w-7 text-right text-xs font-semibold text-muted-foreground" aria-hidden="true">
                {t.enabled ? "On" : "Off"}
              </span>
              <Switch checked={t.enabled} disabled={readOnly || toggle.isPending || (!superAdmin && !t.enabled && !t.requiresApproval)} onCheckedChange={(enabled) => toggle.mutate({ id: t.id, enabled })} aria-label={`${t.name}: ${t.enabled ? "on" : "off"}`} />
              {!readOnly && (
                <Button variant="ghost" size="icon" aria-label={`Edit ${t.name}`} onClick={() => setEditing({ id: t.id, form: formFrom(t), noApproval: !t.requiresApproval })}>
                  <Pencil className="h-4 w-4" aria-hidden="true" />
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {!readOnly && (
        <Button variant="outline" className="min-h-[44px] justify-self-start" onClick={() => setEditing({ id: null, form: BLANK })}>
          <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Add leave type
        </Button>
      )}
      <TypeDialog hrEntitled={hrEntitled} editing={editing} onClose={() => setEditing(null)} onChange={(form) => setEditing((e) => (e ? { ...e, form } : e))} onSave={() => editing && save.mutate(editing)} saving={save.isPending} />
    </div>
  );
}

/** The type being edited; `noApproval` is how it is saved, whatever the form says now. */
interface EditingType {
  id: string | null;
  form: TypeForm;
  noApproval?: boolean;
}

function TypeDialog({
  hrEntitled,
  editing,
  onClose,
  onChange,
  onSave,
  saving
}: Readonly<{ hrEntitled: boolean; editing: EditingType | null; onClose: () => void; onChange: (f: TypeForm) => void; onSave: () => void; saving: boolean }>) {
  const f = editing?.form;
  const superAdmin = useSuperAdmin();
  // While the saved type needs no approval, what it gives is a super admin's to change; switching approval on frees it.
  const kept = !superAdmin && Boolean(editing?.noApproval) && !f?.requiresApproval;
  const set = (patch: Partial<TypeForm>) => f && onChange({ ...f, ...patch });
  const purposeLabels = (f?.purposes ?? []).map((p) => p.label.trim().toLowerCase()).filter(Boolean);
  const purposesOk = new Set(purposeLabels).size === purposeLabels.length;
  const valid = Boolean(f && f.name.trim() && /^[A-Z][A-Z0-9_]{0,19}$/.test(f.code) && purposesOk);
  return (
    <Dialog open={Boolean(editing)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{editing?.id ? "Edit leave type" : "New leave type"}</DialogTitle>
          <DialogDescription>Changes apply to new requests; days already taken keep their history.</DialogDescription>
        </DialogHeader>
        {f && (
          <div className="grid gap-4">
            {kept && <HrReadOnlyNote>This leave type needs no approval, so only a super admin can change the locked settings. Switch approval on first.</HrReadOnlyNote>}
            <div className="grid gap-3 sm:grid-cols-[1fr_8rem]">
              <div className="grid gap-1.5">
                <Label htmlFor="lt-name">Name</Label>
                <Input id="lt-name" value={f.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} placeholder="Privilege leave" />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="lt-code">Code</Label>
                <Input id="lt-code" value={f.code} maxLength={20} disabled={Boolean(editing?.id)} onChange={(e) => set({ code: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, "_") })} placeholder="PL" />
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <StagedNumber id="lt-quota" label="Days a year" hint="Whole days. Zero for unlimited-by-approval types." value={f.annualQuota} min={0} max={366} disabled={kept} onChange={(v) => set({ annualQuota: v })} />
              <StagedNumber id="lt-carry" label="Carry forward up to" hint="Days that roll into next year." value={f.carryForwardMax} min={0} max={366} disabled={kept} onChange={(v) => set({ carryForwardMax: v })} />
            </div>
            <StagedSegment
              label="Accrual"
              value={f.accrual}
              disabled={kept}
              onChange={(v) => set({ accrual: v })}
              options={[
                { value: "MONTHLY_PRORATA", label: "Monthly" },
                { value: "YEARLY_UPFRONT", label: "All at once" }
              ]}
            />
            <ScopePicker id="lt-scope" what="leave type" value={{ scopeEmploymentTypes: f.scopeEmploymentTypes, scopeSiteIds: f.scopeSiteIds }} disabled={kept} onChange={(v) => set(v)} />
            <StagedSelect
              id="lt-gender"
              label="Who can take it"
              hint="For maternity or paternity leave. People whose gender is not recorded (People → Edit) cannot take a women-only or men-only type."
              value={genderScopeValue(f.scopeGenders)}
              disabled={kept}
              onChange={(v) => {
                if (v !== "CUSTOM") set({ scopeGenders: v === "ALL" ? [] : [v] });
              }}
              options={[
                ...GENDER_SCOPE_OPTIONS.map(([v, l]): [string, string] => [v, l]),
                ...(genderScopeValue(f.scopeGenders) === "CUSTOM" ? [["CUSTOM", genderScopeText(f.scopeGenders)] as [string, string]] : [])
              ]}
            />
            <StagedSelect id="lt-colour" label="Colour" value={f.colour} disabled={false} onChange={(v) => set({ colour: v })} options={COLOURS.map((c) => [c, c[0].toUpperCase() + c.slice(1)] as [string, string])} />
            <div className="grid gap-2">
              <FlagRow id="lt-half" label="Allow half days" checked={f.allowHalfDay} disabled={kept} onChange={(v) => set({ allowHalfDay: v })} />
              <FlagRow id="lt-paid" label="Paid leave" checked={f.isPaid} disabled={kept} onChange={(v) => set({ isPaid: v })} />
              <FlagRow
                id="lt-approval"
                label="Needs approval"
                hint={superAdmin ? "Off means requests are approved automatically." : "Off means requests are approved automatically. Only a super admin can let requests through without approval."}
                checked={f.requiresApproval}
                disabled={!superAdmin && f.requiresApproval}
                onChange={(v) => set({ requiresApproval: v })}
              />
              <FlagRow
                id="lt-per-event"
                label="Granted per event"
                hint="For maternity, paternity or bereavement leave: not a yearly allowance to use up. Unused days are never shown as lapsing or counted in the leave liability, and no lapse reminders are sent for them."
                checked={f.grantedPerEvent}
                disabled={kept}
                onChange={(v) => set({ grantedPerEvent: v })}
              />
              <FlagRow
                id="lt-sandwich"
                label="Sandwich rule"
                hint="Weekends and holidays fully between leave days of one request count as leave (Friday to Monday costs 4 days, not 2). Only new requests are affected."
                checked={f.sandwichRule}
                disabled={kept}
                onChange={(v) => set({ sandwichRule: v })}
              />
              <FlagRow
                id="lt-absence-score"
                label="Counts toward absence score"
                hint="Approved leave of this type counts in the absence score (Bradford factor) and absence pattern, when those are on under Absence insights. Usually only unplanned sick leave. Leave this off for planned, parental, bereavement, disability- or pregnancy-related leave."
                checked={f.countsTowardAbsenceScore}
                disabled={kept}
                onChange={(v) => set({ countsTowardAbsenceScore: v })}
              />
              <FlagRow id="lt-neg" label="Allow a negative balance" hint="Otherwise a request that would go below zero is declined." checked={f.allowNegative} disabled={kept} onChange={(v) => set({ allowNegative: v })} />
              <FlagRow
                id="lt-doc"
                label="Ask for a document on long requests"
                checked={f.requiresDocumentAfterDays != null}
                disabled={kept}
                onChange={(v) => set({ requiresDocumentAfterDays: v ? 2 : null })}
              >
                <StagedNumber id="lt-doc-days" label="Longer than (days)" hint="A request over this length needs a supporting document." value={f.requiresDocumentAfterDays ?? 2} min={0} max={366} disabled={kept} onChange={(v) => set({ requiresDocumentAfterDays: v })} />
              </FlagRow>
            </div>
            <HrTypeFields form={f} entitled={hrEntitled} disabled={kept} purposesOk={purposesOk} onChange={set} />
          </div>
        )}
        <DialogFooter className="gap-2">
          <Button variant="ghost" className="min-h-[44px]" onClick={onClose}>
            Cancel
          </Button>
          <Button className="min-h-[44px]" disabled={!valid || saving} onClick={onSave}>
            {saving ? "Saving…" : "Save leave type"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 7.6 HR policies on a leave type: calendar days, the notice rule, purposes and exit encashment. */
function HrTypeFields({ form: f, entitled, disabled, purposesOk, onChange }: Readonly<{ form: TypeForm; entitled: boolean; disabled: boolean; purposesOk: boolean; onChange: (patch: Partial<TypeForm>) => void }>) {
  const setPurpose = (i: number, patch: Partial<LeavePurpose>) => onChange({ purposes: f.purposes.map((p, j) => (j === i ? { ...p, ...patch } : p)) });
  return (
    <fieldset className="grid gap-2 rounded-md border border-border p-3" disabled={!entitled || disabled}>
      <legend className="px-1 text-sm font-semibold">HR policies</legend>
      {!entitled && (
        <p className="flex items-center gap-2 text-xs text-muted-foreground" data-testid="lt-hr-locked">
          <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
          HR policies are not in your plan, so these options cannot be changed.
        </p>
      )}
      <FlagRow
        id="lt-calendar-days"
        label="Count calendar days"
        hint="Weekends and holidays inside the request count as leave (for example maternity leave). Only new requests are affected."
        checked={f.countCalendarDays}
        onChange={(v) => entitled && onChange({ countCalendarDays: v })}
      />
      <FlagRow
        id="lt-encashable"
        label="Encashable on exit"
        hint="Unused days of this type count toward the exit encashment figure, when exit encashment is on in Leave settings. Paid types only."
        checked={f.encashableOnExit}
        onChange={(v) => entitled && onChange({ encashableOnExit: v })}
      />
      <FlagRow
        id="lt-notice"
        label="Minimum notice"
        hint="Working days between applying and the first day of leave. Leave off for no rule."
        checked={f.minNoticeWorkingDays != null}
        onChange={(v) => entitled && onChange({ minNoticeWorkingDays: v ? 3 : null })}
      >
        <StagedNumber
          id="lt-notice-days"
          label="Working days of notice"
          hint="Between 1 and 60."
          value={f.minNoticeWorkingDays ?? 3}
          min={1}
          max={60}
          disabled={!entitled}
          onChange={(v) => onChange({ minNoticeWorkingDays: v })}
        />
        <StagedSegment
          label="When notice is short"
          hint="Warn shows a note and lets the request through, flagged for the approver. Block refuses it."
          value={f.shortNoticeRule}
          disabled={!entitled}
          onChange={(v) => onChange({ shortNoticeRule: v })}
          options={[
            { value: "WARN", label: "Warn" },
            { value: "BLOCK", label: "Block" }
          ]}
        />
      </FlagRow>
      <div className="grid gap-2 rounded-md border border-border p-3">
        <div>
          <p className="text-sm font-medium">Purposes</p>
          <p className="text-xs text-muted-foreground">
            When there are purposes, people must pick one. Mark a purpose as unplanned (for example sick or bereavement) to exempt it from the notice rule.
          </p>
        </div>
        {f.purposes.map((p, i) => (
          <div key={i} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
            <Input aria-label={`Purpose ${i + 1}`} className="min-w-0 flex-1 basis-40" value={p.label} maxLength={80} placeholder="Medical" onChange={(e) => setPurpose(i, { label: e.target.value })} />
            <div className="flex items-center gap-2">
              <Checkbox id={`lt-purpose-unplanned-${i}`} checked={p.unplanned} onCheckedChange={(c) => setPurpose(i, { unplanned: c === true })} />
              <Label htmlFor={`lt-purpose-unplanned-${i}`} className="text-xs">
                Unplanned (exempt from notice)
              </Label>
            </div>
            <Button type="button" variant="ghost" size="icon" aria-label={`Remove purpose ${p.label || i + 1}`} onClick={() => onChange({ purposes: f.purposes.filter((_, j) => j !== i) })}>
              <Trash2 className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
        ))}
        {!purposesOk && <p className="text-xs text-destructive">Each purpose needs a different name.</p>}
        {f.purposes.length < 20 && (
          <Button type="button" variant="outline" size="sm" className="min-h-[40px] justify-self-start" onClick={() => onChange({ purposes: [...f.purposes, { label: "", unplanned: false }] })}>
            <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Add purpose
          </Button>
        )}
      </div>
    </fieldset>
  );
}

/** The server refuses these from anybody but a super admin: they decide whether a request is checked, and by whom. */
const useSuperAdmin = () => useAuthStore((s) => s.user?.role === "SUPER_ADMIN");

function FlagRow({ id, label, hint, checked, disabled = false, onChange, children }: Readonly<{ id: string; label: string; hint?: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void; children?: React.ReactNode }>) {
  return (
    <div className="grid gap-2 rounded-md border border-border p-3">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <Label htmlFor={id}>{label}</Label>
          {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="w-7 text-right text-xs font-semibold text-muted-foreground" aria-hidden="true">
            {checked ? "On" : "Off"}
          </span>
          <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} />
        </div>
      </div>
      {checked && children}
    </div>
  );
}

/* -------------------------------- leave settings -------------------------------- */

export function LeaveSettingsFields({
  saved,
  values,
  readOnly,
  enabledTypes,
  yearLockedMessage = null,
  onChange
}: Readonly<{
  saved: LeaveSettings;
  values: LeaveSettings;
  readOnly: boolean;
  enabledTypes: number;
  /** Set once leave has been requested or balances posted: the start month can no longer change. */
  yearLockedMessage?: string | null;
  onChange: (patch: Partial<LeaveSettings>) => void;
}>) {
  const superAdmin = useSuperAdmin();
  return (
    <div className="grid min-w-0 gap-3">
      <StagedToggle
        id="leave-enabled"
        emphasis
        label="Enable leave"
        hint={enabledTypes === 0 ? "Turn on at least one leave type first. Leave runs independently of attendance." : "People can request leave, approvers decide, and approved leave shows in day status and capacity."}
        checked={values.leaveEnabled}
        disabled={readOnly || (enabledTypes === 0 && !values.leaveEnabled)}
        changed={values.leaveEnabled !== saved.leaveEnabled}
        onChange={(v) => onChange({ leaveEnabled: v })}
      >
        <StagedSelect
          id="leave-year-start"
          label="Leave year starts in"
          hint={yearLockedMessage ?? "Balances reset, carry forward and expire on this boundary. Change it before anyone has taken leave."}
          value={String(values.leaveYearStartMonth)}
          disabled={readOnly || Boolean(yearLockedMessage)}
          onChange={(v) => onChange({ leaveYearStartMonth: Number(v) })}
          options={MONTHS.map((m, i) => [String(i + 1), m] as [string, string])}
        />
        {!superAdmin && !readOnly && <HrReadOnlyNote>Only a super admin can change who decides when there is no manager, and whether outside approvals count.</HrReadOnlyNote>}
        <StagedSegment
          label="When a person has no manager"
          hint="Who may decide their requests. A super admin can always decide any request."
          value={values.leaveApprovalFallback}
          disabled={readOnly || !superAdmin}
          onChange={(v) => onChange({ leaveApprovalFallback: v })}
          options={[
            { value: "ADMINS", label: "Any admin" },
            { value: "SUPER_ADMINS", label: "Super admins only" }
          ]}
        />
        <FlagRow
          id="leave-trust"
          label="Trust approvals from external systems"
          hint="An HRMS that says a request is approved is recorded as approved, with the days debited. Off, it lands as pending for a manager."
          checked={values.trustExternalApprovals}
          disabled={readOnly || !superAdmin}
          onChange={(v) => !readOnly && onChange({ trustExternalApprovals: v })}
        />
        <FlagRow
          id="leave-liability"
          label="Leave liability and lapse forecast"
          hint="Read-only. Shows each person what will carry forward and what will lapse at the leave-year end, gives managers and admins the totals and an at-risk list (Team, Insights), and sends lapse reminders. It never changes a balance."
          checked={values.leaveLiabilityEnabled}
          onChange={(v) => !readOnly && onChange({ leaveLiabilityEnabled: v })}
        >
          <StagedNumber
            id="leave-lapse-first"
            label="First reminder (days before the year end)"
            hint="People with days that would lapse get a reminder; their manager gets one digest."
            value={values.leaveLapseNoticeFirstDays}
            min={1}
            max={180}
            disabled={readOnly}
            onChange={(v) => onChange(firstLeadPatch(v, values.leaveLapseNoticeSecondDays))}
          />
          <FlagRow
            id="leave-lapse-second-on"
            label="Send a second reminder"
            checked={values.leaveLapseNoticeSecondDays != null}
            onChange={(v) => !readOnly && onChange({ leaveLapseNoticeSecondDays: v ? defaultSecondLead(values.leaveLapseNoticeFirstDays) : null })}
          >
            <StagedNumber
              id="leave-lapse-second"
              label="Second reminder (days before the year end)"
              hint="Must be fewer days than the first reminder."
              value={values.leaveLapseNoticeSecondDays ?? defaultSecondLead(values.leaveLapseNoticeFirstDays) ?? 1}
              min={1}
              max={Math.max(1, values.leaveLapseNoticeFirstDays - 1)}
              disabled={readOnly}
              onChange={(v) => onChange({ leaveLapseNoticeSecondDays: v })}
            />
          </FlagRow>
        </FlagRow>
      </StagedToggle>
    </div>
  );
}

/* ------------------------------ balance adjustments ------------------------------ */

export function BalanceAdjustments({ readOnly }: Readonly<{ readOnly: boolean }>) {
  const types = useQuery({ queryKey: LEAVE_TYPES_KEY, queryFn: leaveAdminApi.types });
  const people = useQuery({ queryKey: ["leave-admin", "people"], queryFn: attendanceAdminApi.people, staleTime: 5 * 60_000 });
  const [userId, setUserId] = useState("");
  const [typeId, setTypeId] = useState("");
  const [delta, setDelta] = useState("");
  const [reason, setReason] = useState("");
  // Only a super admin adjusts their own balance (the server refuses it too), so an HR Admin is not offered themselves.
  const leftOut = useAuthStore((s) => (s.user?.role === "SUPER_ADMIN" ? undefined : s.user?.id));
  const options = useMemo(() => (people.data ?? []).filter((u) => u.id !== leftOut), [people.data, leftOut]);
  const amount = Number(delta);
  const valid = Boolean(userId && typeId && Number.isFinite(amount) && amount !== 0 && Math.abs(amount) <= 366 && reason.trim());

  const adjust = useMutation({
    mutationFn: () => leaveAdminApi.adjust({ userId, leaveTypeId: typeId, delta: amount, reason: reason.trim() }),
    onSuccess: () => {
      toast.success("Balance adjusted", { description: "It is in the person's ledger with your reason." });
      setDelta("");
      setReason("");
    },
    onError: (err) => toast.error("Could not adjust the balance", { description: serverMessage(err, "Try again.") })
  });

  return (
    <form
      className="grid min-w-0 gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) adjust.mutate();
      }}
    >
      <p className="flex items-start gap-2 text-xs text-muted-foreground">
        <Scale className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        An adjustment adds or removes days in the current leave year. It is recorded in the person's ledger with your name and reason, and cannot be edited afterwards, only offset.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label>Person</Label>
          <SearchableSelect options={options} value={userId} onChange={setUserId} disabled={readOnly} placeholder="Pick a person" searchPlaceholder="Search people…" />
        </div>
        <div className="grid gap-1.5">
          <Label>Leave type</Label>
          <SearchableSelect options={(types.data ?? []).filter((t) => t.enabled).map((t) => ({ id: t.id, name: t.name }))} value={typeId} onChange={setTypeId} disabled={readOnly} placeholder="Pick a type" />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="adj-delta">Days to add or remove</Label>
          <Input id="adj-delta" type="number" step="0.5" inputMode="decimal" placeholder="+2 or -1.5" value={delta} disabled={readOnly} onChange={(e) => setDelta(e.target.value)} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="adj-reason">Reason</Label>
          <Input id="adj-reason" value={reason} maxLength={255} placeholder="Comp-off for the release weekend" disabled={readOnly} onChange={(e) => setReason(e.target.value)} />
        </div>
      </div>
      {!readOnly && (
        <Button type="submit" className="min-h-[44px] justify-self-start" disabled={!valid || adjust.isPending}>
          {adjust.isPending ? "Adjusting…" : "Adjust balance"}
        </Button>
      )}
    </form>
  );
}

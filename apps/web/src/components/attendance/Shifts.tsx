/**
 * 7.0.0 shifts/rosters.
 *
 * - ShiftsSettingsSection (Workspace settings → Attendance → Shifts): define shifts, edit one in place
 *   (PUT /attendance/admin/shifts/:id), and assign them to a person or a manager's team from a date,
 *   optionally until an end date. With none assigned, everyone keeps the workspace day. Form rules:
 *   lib/shift-form.ts (the server checks again).
 * - MyShiftLine: the "your shift" line on My attendance, from /attendance/me/today. Renders nothing
 *   when the person has no shift.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock, Pencil, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { runInBackground } from "../../lib/run-in-background";
import { assignmentRangeProblem, minuteText, SHIFT_BREAK_MAX, SHIFT_GRACE_MAX, shiftBodyOf, shiftFormProblem, shiftFormValuesOf, type ShiftFormValues } from "../../lib/shift-form";
import { api, userApi } from "../../services/api";
import { Button } from "../ui/button";
import { EmptyState } from "../ui/empty-state";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { SearchableSelect } from "../ui/searchable-select";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toaster";
import { CardError, SectionCard, todayKey } from "./attendance-ui";

export interface ShiftRow {
  id: string;
  name: string;
  startMinute: number;
  endMinute: number;
  breakMinutes: number;
  /** Minutes after the start before a punch-in counts as late (lateness on). Older servers omit it: 0. */
  graceMinutes?: number;
  workingDays: number[];
}
export interface ShiftAssignmentRow {
  id: string;
  shiftId: string;
  user: { id: string; name: string } | null;
  team: { managerId: string; managerName: string } | null;
  effectiveFrom: string;
  effectiveTo: string | null;
}

const KEY = ["attendance-admin", "shifts"] as const;
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const serverMessage = (err: unknown, fallback: string) => (err as { response?: { data?: { message?: string } } })?.response?.data?.message ?? fallback;

const shiftsApi = {
  list: async () => (await api.get<{ shifts: ShiftRow[]; assignments: ShiftAssignmentRow[] }>("/attendance/admin/shifts")).data,
  create: async (body: Omit<ShiftRow, "id">) => (await api.post<ShiftRow>("/attendance/admin/shifts", body)).data,
  update: async (id: string, body: Omit<ShiftRow, "id">) => (await api.put<ShiftRow>(`/attendance/admin/shifts/${encodeURIComponent(id)}`, body)).data,
  remove: async (id: string) => api.delete(`/attendance/admin/shifts/${id}`),
  assign: async (body: { shiftId: string; userId?: string; managerId?: string; effectiveFrom: string; effectiveTo?: string | null }) =>
    (await api.post("/attendance/admin/shift-assignments", body)).data,
  unassign: async (id: string) => api.delete(`/attendance/admin/shift-assignments/${id}`)
};

export { minuteText };

/** "22:00–06:00 (next day) · 30 min break · 10 min grace · Mon–Fri" style summary (pure). */
export function shiftSummary(s: Pick<ShiftRow, "startMinute" | "endMinute" | "breakMinutes" | "graceMinutes" | "workingDays">): string {
  const next = s.endMinute <= s.startMinute ? " (next day)" : "";
  const brk = s.breakMinutes ? ` · ${s.breakMinutes} min break` : "";
  const grace = s.graceMinutes ? ` · ${s.graceMinutes} min grace` : "";
  const days = [...s.workingDays].sort((a, b) => a - b).map((d) => DAYS[d]).join(", ");
  return `${minuteText(s.startMinute)}–${minuteText(s.endMinute)}${next}${brk}${grace} · ${days}`;
}

const NEW_SHIFT: ShiftFormValues = { name: "", start: "09:00", end: "18:00", breakMin: "60", graceMin: "0", days: [1, 2, 3, 4, 5] };

/** The shift fields, shared by the add form and the edit form. `idPrefix` keeps the ids unique. */
function ShiftFields({ idPrefix, values, onChange }: Readonly<{ idPrefix: string; values: ShiftFormValues; onChange: (v: ShiftFormValues) => void }>) {
  const set = (patch: Partial<ShiftFormValues>) => onChange({ ...values, ...patch });
  return (
    <>
      <div className="grid gap-1.5">
        <Label htmlFor={`${idPrefix}-name`}>Name</Label>
        <Input id={`${idPrefix}-name`} value={values.name} maxLength={80} placeholder="Night shift" onChange={(e) => set({ name: e.target.value })} />
      </div>
      <div className="grid grid-cols-2 gap-2 min-[480px]:grid-cols-4">
        <div className="grid gap-1.5">
          <Label htmlFor={`${idPrefix}-start`}>Starts</Label>
          <Input id={`${idPrefix}-start`} type="time" value={values.start} onChange={(e) => set({ start: e.target.value })} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${idPrefix}-end`}>Ends</Label>
          <Input id={`${idPrefix}-end`} type="time" value={values.end} onChange={(e) => set({ end: e.target.value })} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${idPrefix}-break`}>Break (min)</Label>
          <Input id={`${idPrefix}-break`} type="number" min={0} max={SHIFT_BREAK_MAX} value={values.breakMin} onChange={(e) => set({ breakMin: e.target.value })} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${idPrefix}-grace`}>Grace (min)</Label>
          <Input
            id={`${idPrefix}-grace`}
            type="number"
            min={0}
            max={SHIFT_GRACE_MAX}
            value={values.graceMin}
            aria-describedby={`${idPrefix}-grace-hint`}
            onChange={(e) => set({ graceMin: e.target.value })}
          />
        </div>
        <p id={`${idPrefix}-grace-hint`} className="col-span-full text-xs text-muted-foreground">
          Grace: minutes after the start before a punch-in counts as late, when lateness is on. 0 keeps today's rule.
        </p>
      </div>
      <fieldset className="grid gap-1.5 sm:col-span-2">
        <legend className="text-sm font-medium">Working days</legend>
        <div className="flex flex-wrap gap-1.5">
          {DAYS.map((label, d) => {
            const on = values.days.includes(d);
            return (
              <Button
                key={label}
                type="button"
                size="sm"
                variant={on ? "default" : "outline"}
                aria-pressed={on}
                className="min-h-[44px] min-w-[44px]"
                onClick={() => set({ days: on ? values.days.filter((x) => x !== d) : [...values.days, d] })}
              >
                {label}
              </Button>
            );
          })}
        </div>
      </fieldset>
    </>
  );
}

export function ShiftsSettingsSection({ readOnly }: Readonly<{ readOnly: boolean }>) {
  const qc = useQueryClient();
  const query = useQuery({ queryKey: KEY, queryFn: shiftsApi.list });
  const people = useQuery({ queryKey: ["leave-admin", "people"], queryFn: () => userApi.list(), staleTime: 5 * 60_000 });
  const options = useMemo(() => (people.data ?? []).map((u) => ({ id: u.id, name: u.name })), [people.data]);
  const refresh = () => qc.invalidateQueries({ queryKey: KEY });

  const [draft, setDraft] = useState<ShiftFormValues>(NEW_SHIFT);
  const draftProblem = shiftFormProblem(draft);
  const valid = draftProblem === null;

  const create = useMutation({
    mutationFn: () => shiftsApi.create(shiftBodyOf(draft)),
    onSuccess: async () => {
      toast.success("Shift added");
      setDraft({ ...draft, name: "" });
      await refresh();
    },
    onError: (err) => toast.error("Could not add the shift", { description: serverMessage(err, "Try again.") })
  });

  // Editing one existing shift in place. A change applies to every day the shift covers, past ones
  // included (lateness and hours are computed from it on read), so the form says so.
  const [editing, setEditing] = useState<{ id: string; values: ShiftFormValues } | null>(null);
  const editProblem = editing ? shiftFormProblem(editing.values) : null;
  const update = useMutation({
    mutationFn: (e: { id: string; values: ShiftFormValues }) => shiftsApi.update(e.id, shiftBodyOf(e.values)),
    onSuccess: async () => {
      toast.success("Shift updated");
      setEditing(null);
      await refresh();
    },
    onError: (err) => toast.error("Could not update the shift", { description: serverMessage(err, "Try again.") })
  });
  const remove = useMutation({
    mutationFn: shiftsApi.remove,
    onSuccess: refresh,
    onError: (err) => toast.error("Could not remove the shift", { description: serverMessage(err, "Try again.") })
  });

  const [shiftId, setShiftId] = useState("");
  const [target, setTarget] = useState<"person" | "team">("person");
  const [who, setWho] = useState("");
  const [from, setFrom] = useState(todayKey());
  const [until, setUntil] = useState("");
  const rangeProblem = assignmentRangeProblem(from, until || null);
  const assign = useMutation({
    mutationFn: () => shiftsApi.assign({ shiftId, ...(target === "person" ? { userId: who } : { managerId: who }), effectiveFrom: from, effectiveTo: until || null }),
    onSuccess: async () => {
      toast.success("Shift assigned");
      setWho("");
      setUntil("");
      await refresh();
    },
    onError: (err) => toast.error("Could not assign the shift", { description: serverMessage(err, "Try again.") })
  });
  const unassign = useMutation({ mutationFn: shiftsApi.unassign, onSuccess: refresh });

  if (query.isLoading) return <Skeleton className="h-40 w-full" />;
  if (query.isError || !query.data) return <CardError message="Shifts could not be loaded." onRetry={() => runInBackground(query.refetch())} />;
  const { shifts, assignments } = query.data;
  const nameOf = new Map(shifts.map((s) => [s.id, s.name]));

  return (
    <div className="grid min-w-0 gap-4">
      <SectionCard title="Shifts" description="People without a shift keep the workspace working day. A shift that ends before it starts runs past midnight and counts on the day it starts.">
        {shifts.length === 0 ? (
          <EmptyState icon={Clock} title="No shifts yet" description="Everyone follows the workspace working days and start time." />
        ) : (
          <ul className="grid gap-2">
            {shifts.map((s) =>
              editing?.id === s.id ? (
                <li key={s.id} className="min-w-0 rounded-md border p-2">
                  <form
                    className="grid gap-3 sm:grid-cols-2"
                    aria-label={`Edit ${s.name}`}
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!editProblem) update.mutate(editing);
                    }}
                  >
                    <ShiftFields idPrefix={`shift-edit-${s.id}`} values={editing.values} onChange={(values) => setEditing({ id: s.id, values })} />
                    <p className="text-xs text-muted-foreground sm:col-span-2">
                      The change applies to everyone on this shift, for every day it covers, including days already worked.
                    </p>
                    {editProblem && <p className="text-xs text-destructive-ink sm:col-span-2">{editProblem}</p>}
                    <div className="flex flex-wrap gap-2 sm:col-span-2">
                      <Button type="submit" className="min-h-[44px]" disabled={Boolean(editProblem) || update.isPending}>
                        {update.isPending ? "Saving…" : "Save changes"}
                      </Button>
                      <Button type="button" variant="ghost" className="min-h-[44px]" onClick={() => setEditing(null)}>
                        Cancel
                      </Button>
                    </div>
                  </form>
                </li>
              ) : (
                <li key={s.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border p-2">
                  <div className="min-w-0">
                    <p className="text-sm font-medium">{s.name}</p>
                    <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{shiftSummary(s)}</p>
                  </div>
                  {!readOnly && (
                    <div className="flex gap-1">
                      <Button variant="ghost" size="sm" className="min-h-[44px]" aria-label={`Edit ${s.name}`} onClick={() => setEditing({ id: s.id, values: shiftFormValuesOf(s) })}>
                        <Pencil className="h-4 w-4" aria-hidden="true" />
                      </Button>
                      <Button variant="ghost" size="sm" className="min-h-[44px]" aria-label={`Remove ${s.name}`} onClick={() => remove.mutate(s.id)}>
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </Button>
                    </div>
                  )}
                </li>
              )
            )}
          </ul>
        )}
        {!readOnly && (
          <form
            className="grid gap-3 sm:grid-cols-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (valid) create.mutate();
            }}
          >
            <ShiftFields idPrefix="shift" values={draft} onChange={setDraft} />
            <Button type="submit" className="min-h-[44px] justify-self-start" disabled={!valid || create.isPending}>
              {create.isPending ? "Adding…" : "Add shift"}
            </Button>
          </form>
        )}
      </SectionCard>

      <SectionCard title="Who works which shift" description="A person's own assignment beats their team's. The newest start date wins.">
        {assignments.length === 0 ? (
          <p className="text-xs text-muted-foreground">Nobody is on a shift.</p>
        ) : (
          <ul className="grid gap-2">
            {assignments.map((a) => (
              <li key={a.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border p-2 text-sm">
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {a.user ? a.user.name : `${a.team?.managerName}'s team`} · {nameOf.get(a.shiftId) ?? "Shift"} · from {a.effectiveFrom}
                  {a.effectiveTo ? ` to ${a.effectiveTo}` : ""}
                </span>
                {!readOnly && (
                  <Button variant="ghost" size="sm" className="min-h-[44px]" aria-label="Remove assignment" onClick={() => unassign.mutate(a.id)}>
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        {!readOnly && shifts.length > 0 && (
          <form
            className="grid gap-3 sm:grid-cols-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (shiftId && who && !rangeProblem) assign.mutate();
            }}
          >
            <div className="grid gap-1.5">
              <Label>Shift</Label>
              <SearchableSelect options={shifts.map((s) => ({ id: s.id, name: s.name }))} value={shiftId} onChange={setShiftId} placeholder="Pick a shift" />
            </div>
            <div className="grid gap-1.5">
              <Label>{target === "person" ? "Person" : "Manager (their whole team)"}</Label>
              <div className="flex gap-1.5">
                <Button type="button" size="sm" className="min-h-[44px]" variant={target === "person" ? "default" : "outline"} aria-pressed={target === "person"} onClick={() => setTarget("person")}>
                  Person
                </Button>
                <Button type="button" size="sm" className="min-h-[44px]" variant={target === "team" ? "default" : "outline"} aria-pressed={target === "team"} onClick={() => setTarget("team")}>
                  Team
                </Button>
              </div>
              <SearchableSelect options={options} value={who} onChange={setWho} placeholder="Pick a person" searchPlaceholder="Search people…" />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="grid gap-1.5">
                <Label htmlFor="shift-from">From</Label>
                <Input id="shift-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="shift-until">Until (optional)</Label>
                <Input
                  id="shift-until"
                  type="date"
                  value={until}
                  min={from || undefined}
                  aria-invalid={Boolean(until) && Boolean(rangeProblem)}
                  aria-describedby="shift-until-hint"
                  onChange={(e) => setUntil(e.target.value)}
                />
              </div>
              <p id="shift-until-hint" className={`col-span-full text-xs ${until && rangeProblem ? "text-destructive-ink" : "text-muted-foreground"}`}>
                {until && rangeProblem ? rangeProblem : "Leave empty to keep the shift until changed. The last day is included."}
              </p>
            </div>
            <Button type="submit" className="min-h-[44px] self-end justify-self-start" disabled={!shiftId || !who || Boolean(rangeProblem) || assign.isPending}>
              {assign.isPending ? "Assigning…" : "Assign"}
            </Button>
          </form>
        )}
      </SectionCard>
    </div>
  );
}

/** "Your shift: Night shift, 22:00–06:00 (next day)". Nothing when there is no shift. */
export function MyShiftLine({ shift }: Readonly<{ shift?: Pick<ShiftRow, "name" | "startMinute" | "endMinute" | "breakMinutes" | "graceMinutes" | "workingDays"> | null }>) {
  if (!shift) return null;
  return (
    <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground" data-testid="my-shift">
      <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="[overflow-wrap:anywhere]">
        Your shift: {shift.name}, {shiftSummary(shift)}
      </span>
    </p>
  );
}

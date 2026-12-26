/** The two side panels of a goal sheet: a goal's fields, and a check-in. */
import { useMutation, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { HR_PERF_CHECK_IN_LABELS, hrPerfCheckInSchema, hrPerfCheckInStatuses, hrPerfGoalSchema, type HrPerfCheckInStatus, type HrPerfEntryView, type HrPerfGoal, type HrPerfGoalView } from "@timesheet/shared";
import { fieldErrors } from "../../lib/hr-organisation";
import { serverMessage } from "../../lib/payroll";
import { hrPerfApi } from "../../services/hr-perf-api";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { HrField, HrSheetForm, HR_SELECT_CLASS } from "../people/hr-org-ui";

export function HrGoalFormSheet({ entry, goal, isNew, onClose, onSave, onRemove }: Readonly<{ entry: HrPerfEntryView; goal: HrPerfGoal; isNew: boolean; onClose: () => void; onSave: (goal: HrPerfGoal) => void; onRemove: () => void }>) {
  const [d, setD] = useState(goal);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const categories = useId();
  const links = useQuery({ queryKey: ["hr", "performance", "link-options"], queryFn: () => hrPerfApi.linkOptions(), enabled: entry.as === "SELF", retry: false });
  const set = (patch: Partial<HrPerfGoal>) => setD((now) => ({ ...now, ...patch }));
  const current = d.link ? `${d.link.kind}:${d.link.id}` : "";
  const known = links.data?.items ?? [];
  const missing = current !== "" && !known.some((l) => `${l.kind}:${l.id}` === current);
  return (
    <HrSheetForm
      title={isNew ? "Add goal" : "Edit goal"}
      onClose={onClose}
      saving={false}
      problem={null}
      action="Keep goal"
      onSubmit={() => {
        const parsed = hrPerfGoalSchema.safeParse(d);
        const found = parsed.success ? {} : fieldErrors(parsed.error.issues);
        if (!d.title.trim()) found.title = "Name the goal.";
        setErrors(found);
        if (parsed.success && Object.keys(found).length === 0) onSave(parsed.data);
      }}
    >
      <HrField label="Goal" required error={errors.title}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={200} value={d.title} onChange={(e) => set({ title: e.target.value })} />}</HrField>
      <HrField label="How it is measured" required error={errors.measure} help="The target in one sentence, with numbers: From 420 ms to 250 ms.">{(p) => <Textarea {...p} rows={2} maxLength={300} value={d.measure} onChange={(e) => set({ measure: e.target.value })} />}</HrField>
      <HrField label="Description" error={errors.description}>{(p) => <Textarea {...p} rows={3} maxLength={1000} value={d.description} onChange={(e) => set({ description: e.target.value })} />}</HrField>
      <HrField label="Category" error={errors.category}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={40} list={categories} value={d.category} onChange={(e) => set({ category: e.target.value })} />}</HrField>
      <datalist id={categories}>{entry.goalCategories.map((c) => <option key={c} value={c} />)}</datalist>
      <HrField label="Weight in percent" required error={errors.weight}>{(p) => <Input {...p} className="min-h-[44px]" type="number" inputMode="numeric" min={0} max={100} value={d.weight} onChange={(e) => set({ weight: Math.round(Number(e.target.value) || 0) })} />}</HrField>
      <HrField label="Due date" required error={errors.dueOn}>{(p) => <Input {...p} className="min-h-[44px]" type="date" min={entry.cycle.periodStart} max={entry.cycle.periodEnd} value={d.dueOn ?? ""} onChange={(e) => set({ dueOn: e.target.value || null })} />}</HrField>
      <HrField label="Supports" help="A company goal or one of your projects.">
        {(p) => (
          <select
            {...p}
            className={HR_SELECT_CLASS}
            value={current}
            onChange={(e) => {
              const picked = known.find((l) => `${l.kind}:${l.id}` === e.target.value);
              set({ link: picked ? { kind: picked.kind, id: picked.id } : null });
            }}
          >
            <option value="">Nothing</option>
            {missing && <option value={current}>The one chosen before</option>}
            {known.map((l) => <option key={`${l.kind}:${l.id}`} value={`${l.kind}:${l.id}`}>{`${l.kind === "GOAL" ? "Company goal" : "Project"}: ${l.name}`}</option>)}
          </select>
        )}
      </HrField>
      {!isNew && <Button type="button" variant="ghost" className="min-h-[44px] justify-self-start text-destructive" onClick={onRemove}>Remove goal</Button>}
    </HrSheetForm>
  );
}

export function HrCheckInSheet({ entry, goal, onClose, onDone }: Readonly<{ entry: HrPerfEntryView; goal: HrPerfGoalView; onClose: () => void; onDone: (next: HrPerfEntryView) => void }>) {
  const [progress, setProgress] = useState(String(goal.checkIns[0]?.progress ?? 0));
  const [status, setStatus] = useState<HrPerfCheckInStatus>(goal.checkIns[0]?.status ?? "ON_TRACK");
  const [comment, setComment] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const send = useMutation({
    mutationFn: (body: unknown) => hrPerfApi.act(entry.id, "check-ins", body),
    onSuccess: onDone,
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not save. Try again."))
  });
  return (
    <HrSheetForm
      title="Check in"
      description={goal.title}
      onClose={onClose}
      saving={send.isPending}
      problem={problem}
      action="Add check-in"
      onSubmit={() => {
        const parsed = hrPerfCheckInSchema.safeParse({ goalId: goal.id, progress: progress === "" ? -1 : Number(progress), status, comment });
        setErrors(parsed.success ? {} : fieldErrors(parsed.error.issues));
        setProblem(null);
        if (parsed.success) send.mutate(parsed.data);
      }}
    >
      <HrField label="Progress in percent" required error={errors.progress}>{(p) => <Input {...p} className="min-h-[44px]" type="number" inputMode="numeric" min={0} max={100} value={progress} onChange={(e) => setProgress(e.target.value)} />}</HrField>
      <HrField label="Status" required error={errors.status}>
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={status} onChange={(e) => setStatus(e.target.value as HrPerfCheckInStatus)}>
            {hrPerfCheckInStatuses.map((s) => <option key={s} value={s}>{HR_PERF_CHECK_IN_LABELS[s]}</option>)}
          </select>
        )}
      </HrField>
      <HrField label="What happened" error={errors.comment}>{(p) => <Textarea {...p} rows={3} maxLength={1000} value={comment} onChange={(e) => setComment(e.target.value)} />}</HrField>
    </HrSheetForm>
  );
}

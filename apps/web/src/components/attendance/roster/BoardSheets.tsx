/** The two sheets of the team board: how many people each shift needs, and what publishing will change. */
import { useMutation } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import { useState } from "react";
import { rosterNeedsInputSchema, rosterWeekDays, type RosterBoard, type RosterNeedsInput } from "@timesheet/shared";
import { rosterApi } from "../../../lib/roster-api";
import { serverMessage } from "../../../lib/payroll";
import { HrSheetForm } from "../../people/hr-org-ui";
import { Input } from "../../ui/input";
import { toast } from "../../ui/toaster";
import { countDays, plural, publishChanges, weekdayShort, weekRange } from "./logic";

/** Monday first, as the week reads; the stored weekday has 0 for Sunday. */
const WEEKDAYS = [1, 2, 3, 4, 5, 6, 0];

export function NeedsSheet({ board, onClose, onSaved }: Readonly<{ board: RosterBoard; onClose: () => void; onSaved: () => void }>) {
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(board.needs.map((n) => [`${n.shiftId}|${n.weekday}`, String(n.people)])));
  const setValue = (key: string, value: string) => setValues((all) => ({ ...all, [key]: value }));
  const [problem, setProblem] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (body: RosterNeedsInput) => rosterApi.saveNeeds(body),
    onSuccess: () => {
      toast.success("Saved");
      onSaved();
      onClose();
    },
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not save. Try again."))
  });
  const submit = () => {
    const needs = Object.entries(values)
      .filter(([, v]) => v.trim() !== "")
      .map(([key, v]) => {
        const [shiftId = "", weekday] = key.split("|");
        return { shiftId, weekday: Number(weekday), people: Number(v) };
      });
    const parsed = rosterNeedsInputSchema.safeParse({ managerId: board.team.managerId, version: board.needsVersion, needs });
    setProblem(parsed.success ? null : (parsed.error.issues[0]?.message ?? "Check the numbers."));
    if (parsed.success) save.mutate(parsed.data);
  };
  const dates = rosterWeekDays(board.weekStart);
  return (
    <HrSheetForm title="People needed" description={`${board.team.name}'s team, per shift and weekday`} onClose={onClose} onSubmit={submit} saving={save.isPending} problem={problem}>
      <div className="max-w-full overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border text-xs text-muted-foreground">
              <th scope="col" className="p-1 text-left">Day</th>
              {board.shifts.map((s) => <th key={s.id} scope="col" className="p-1">{s.name}</th>)}
            </tr>
          </thead>
          <tbody>
            {WEEKDAYS.map((weekday, i) => {
              const day = weekdayShort(dates[i]!);
              return (
                <tr key={weekday} className="border-b border-border last:border-0">
                  <th scope="row" className="p-1 text-left">{day}</th>
                  {board.shifts.map((s) => {
                    const key = `${s.id}|${weekday}`;
                    return (
                      <td key={s.id} className="p-1">
                        <Input
                          inputMode="numeric"
                          className="mx-auto min-h-[44px] w-14 text-center"
                          aria-label={`${day}, ${s.name}`}
                          value={values[key] ?? ""}
                          onChange={(e) => setValue(key, e.target.value)}
                        />
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-muted-foreground">Leave a box empty when no number is needed.</p>
    </HrSheetForm>
  );
}

export function PublishSheet({
  board,
  warnings,
  saving,
  problem,
  onClose,
  onPublish
}: Readonly<{ board: RosterBoard; warnings: number; saving: boolean; problem: string | null; onClose: () => void; onPublish: () => void }>) {
  const changes = publishChanges(board);
  const last = rosterWeekDays(board.weekStart)[6]!;
  return (
    <HrSheetForm title="Publish this week" description={weekRange(board.weekStart, last)} onClose={onClose} onSubmit={onPublish} saving={saving} problem={problem} action="Publish">
      <p className="text-sm font-semibold">{`${plural(countDays(changes), "day")} of ${plural(changes.length, "person", "people")} change.`}</p>
      <ul className="grid gap-2">
        {changes.map((c) => (
          <li key={c.personId} className="border-b border-border pb-2 last:border-0">
            <p className="text-sm font-medium">{c.name}</p>
            {c.lines.map((line) => <p key={line} className="text-xs text-muted-foreground">{line}</p>)}
          </li>
        ))}
      </ul>
      {warnings > 0 && (
        <p className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
          <span>{`${plural(warnings, "warning")} ${warnings === 1 ? "remains" : "remain"}. They do not stop publishing.`}</span>
        </p>
      )}
      <p className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">The people whose days change get a notice and a mail. Waiting swaps on changed days end.</p>
    </HrSheetForm>
  );
}

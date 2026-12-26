/** "Send by mail": who gets the link, and how often. The mail holds no figure; the server checks each reader. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useDebouncedValue } from "../../../hooks/use-debounced-value";
import { hrDeliveryCadences, hrDeliveryInputSchema, type HrDeliveryCadence, type HrDeliveryInput, type HrReportFilters, type HrReportKey } from "@timesheet/shared";
import { HR_DELIVERIES_KEY, hrInsightsApi, useInsightsLibrary } from "../../../lib/hr-insights-api";
import { serverMessage } from "../../../lib/payroll";
import { runInBackground } from "../../../lib/run-in-background";
import { useAuthStore } from "../../../store/auth";
import { HrField, HrSheetForm, HR_SELECT_CLASS } from "../hr-org-ui";
import { Checkbox } from "../../ui/checkbox";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { toast } from "../../ui/toaster";
import { WEEKDAYS } from "./logic";

const CADENCE: Record<HrDeliveryCadence, string> = { DAILY: "Daily", WEEKLY: "Weekly", MONTHLY: "Monthly" };

export function SendByMailSheet({ report, label, filters, onClose, onSaved }: Readonly<{ report: HrReportKey; label: string; filters: HrReportFilters; onClose: () => void; onSaved: () => void }>) {
  const me = useAuthStore((s) => s.user);
  const qc = useQueryClient();
  const searchId = useId();
  const [cadence, setCadence] = useState<HrDeliveryCadence>("MONTHLY");
  const [dayOfWeek, setDayOfWeek] = useState(1);
  const [dayOfMonth, setDayOfMonth] = useState("1");
  const [hour, setHour] = useState(9);
  const timeZone = useInsightsLibrary().data?.timeZone;
  const [picked, setPicked] = useState<Array<{ id: string; name: string }>>(me ? [{ id: me.id, name: me.name }] : []);
  const [search, setSearch] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const term = useDebouncedValue(search.trim(), 250);
  const people = useQuery({ queryKey: [...HR_DELIVERIES_KEY, "people", report, term], queryFn: () => hrInsightsApi.deliveryPeople(report, term), retry: false });
  const save = useMutation({
    mutationFn: (body: HrDeliveryInput) => hrInsightsApi.createDelivery(body),
    onSuccess: () => {
      toast.success("Scheduled");
      runInBackground(qc.invalidateQueries({ queryKey: HR_DELIVERIES_KEY }));
      onSaved();
    },
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not schedule it. Try again."))
  });

  const submit = () => {
    const parsed = hrDeliveryInputSchema.safeParse({
      report,
      filters,
      cadence,
      dayOfWeek: cadence === "WEEKLY" ? dayOfWeek : null,
      dayOfMonth: cadence === "MONTHLY" ? Number(dayOfMonth) : null,
      hour,
      personIds: picked.map((p) => p.id)
    });
    setProblem(parsed.success ? null : (parsed.error.issues[0]?.message ?? "Check the form."));
    if (parsed.success) save.mutate(parsed.data);
  };
  const toggle = (person: { id: string; name: string }, on: boolean) => setPicked((all) => (on ? [...all.filter((p) => p.id !== person.id), person] : all.filter((p) => p.id !== person.id)));
  const choices = [...picked, ...(people.data?.items ?? []).filter((p) => !picked.some((x) => x.id === p.id))];

  return (
    <HrSheetForm title="Send by mail" description={label} onClose={onClose} onSubmit={submit} saving={save.isPending} problem={problem} action="Schedule">
      <HrField label="How often" required>
        {(a) => (
          <select {...a} className={HR_SELECT_CLASS} value={cadence} onChange={(e) => setCadence(e.target.value as HrDeliveryCadence)}>
            {hrDeliveryCadences.map((c) => (
              <option key={c} value={c}>{CADENCE[c]}</option>
            ))}
          </select>
        )}
      </HrField>
      {cadence === "WEEKLY" && (
        <HrField label="Day of the week" required>
          {(a) => (
            <select {...a} className={HR_SELECT_CLASS} value={dayOfWeek} onChange={(e) => setDayOfWeek(Number(e.target.value))}>
              {WEEKDAYS.map((name, i) => (
                <option key={name} value={i}>{name}</option>
              ))}
            </select>
          )}
        </HrField>
      )}
      {cadence === "MONTHLY" && (
        <HrField label="Day of the month" required help="1 to 28">
          {(a) => <Input {...a} type="number" min={1} max={28} className="min-h-[44px]" value={dayOfMonth} onChange={(e) => setDayOfMonth(e.target.value)} />}
        </HrField>
      )}
      <HrField label={timeZone ? `Time (${timeZone})` : "Time (your workspace's time zone)"} help="The mail goes out within this hour.">
        {(a) => (
          <select {...a} className={HR_SELECT_CLASS} value={hour} onChange={(e) => setHour(Number(e.target.value))}>
            {Array.from({ length: 24 }, (_, h) => (
              <option key={h} value={h}>{`${String(h).padStart(2, "0")}:00`}</option>
            ))}
          </select>
        )}
      </HrField>
      <fieldset className="grid min-w-0 gap-2">
        <legend className="mb-1 text-sm font-semibold">Who gets it</legend>
        <Label htmlFor={searchId} className="sr-only">Find a person</Label>
        <Input id={searchId} className="min-h-[44px]" placeholder="Find a person" value={search} onChange={(e) => setSearch(e.target.value)} />
        {people.isError && <p role="alert" className="text-sm text-destructive">{serverMessage(people.error, "People could not be loaded.")}</p>}
        {choices.map((p) => (
          <label key={p.id} className="flex min-h-[44px] min-w-0 items-center gap-2 text-sm">
            <Checkbox checked={picked.some((x) => x.id === p.id)} onCheckedChange={(v) => toggle({ id: p.id, name: p.name }, v === true)} aria-label={p.name} />
            <span className="min-w-0 break-words">{p.name}</span>
            {p.id === me?.id && <span className="text-xs text-muted-foreground">You</span>}
          </label>
        ))}
        <p className="text-xs text-muted-foreground">
          Only people who may open this report are listed.{people.data?.more ? " There are more: search for a name." : ""}
        </p>
      </fieldset>
      <p className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
        The mail holds a link and no figure. Each reader signs in and sees it with their own access.
      </p>
    </HrSheetForm>
  );
}

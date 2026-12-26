/** The frame of the settings of announcements, surveys and training: loads one versioned row, stages the changes, saves them together. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Save } from "lucide-react";
import { useState, type ReactNode } from "react";
import { canConfigureHrms, type HrmsModule } from "@timesheet/shared";
import { runInBackground } from "../../lib/run-in-background";
import { useHrmsStatus } from "../../lib/use-hrms";
import { useAuthStore } from "../../store/auth";
import { HrProblem } from "../hiring/HrConflict";
import { useHrWrite } from "../joining/use-hr-write";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toaster";
import { HrLoadError, HrReadOnlyNote, HR_CARD_CLASS } from "./hr-org-ui";

interface Props<T extends { version: number }> {
  module: HrmsModule;
  /** "Announcements": in the notes. */
  name: string;
  readOnly: boolean;
  load: () => Promise<T>;
  save: (settings: T) => Promise<T>;
  /** What is wrong with the draft, or null. */
  problemOf: (draft: T) => string | null;
  children: (form: { draft: T; set: (patch: Partial<T>) => void; locked: boolean }) => ReactNode;
}

export function HrModuleSettingsCard<T extends { version: number }>(props: Readonly<Props<T>>) {
  const { module, name, readOnly } = props;
  const user = useAuthStore((s) => s.user);
  const status = useHrmsStatus();
  const on = status?.enabled[module] === true;
  const mayRead = canConfigureHrms(user);
  const q = useQuery({ queryKey: ["hr", "module-settings", module], queryFn: props.load, enabled: mayRead && on, refetchOnWindowFocus: false, retry: false });
  if (!mayRead) return <HrReadOnlyNote>These settings need the HR configuration permission.</HrReadOnlyNote>;
  if (status && !on) return <HrReadOnlyNote>{`${name} is off. Switch it on in Modules first, then its settings show here.`}</HrReadOnlyNote>;
  if (q.isError) return <HrLoadError error={q.error} fallback="The settings could not be loaded." onRetry={() => q.refetch()} />;
  if (!q.data) return <Skeleton className="h-48 w-full" />;
  return <Form key={q.data.version} {...props} saved={q.data} locked={readOnly} />;
}

function Form<T extends { version: number }>({ module, name, saved, locked, save, problemOf, children }: Readonly<Props<T> & { saved: T; locked: boolean }>) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState(saved);
  const write = useHrWrite<T>("Could not save. Try again.");
  const key = ["hr", "module-settings", module];
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const submit = () => {
    const problem = problemOf(draft);
    if (problem) return write.setProblem(problem);
    write.run(() => save(draft), (next) => {
      toast.success("Saved");
      qc.setQueryData(key, next);
    });
  };
  return (
    <form
      noValidate
      aria-label={`${name} settings`}
      className={HR_CARD_CLASS}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {children({ draft, set: (patch) => setDraft((now) => ({ ...now, ...patch })), locked })}
      <HrProblem text={write.problem} onReload={write.conflict ? () => runInBackground(qc.invalidateQueries({ queryKey: key })) : undefined} />
      <Button type="submit" className="min-h-[44px] justify-self-start" disabled={locked || !dirty || write.pending}>
        <Save className="mr-1.5 h-4 w-4" aria-hidden="true" />
        {write.pending ? "Saving..." : "Save"}
      </Button>
    </form>
  );
}

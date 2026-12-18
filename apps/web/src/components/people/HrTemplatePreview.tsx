/** A template card's "Preview tasks" disclosure: the tasks on a timeline by day offset. Loads the template only when opened. */
import { useQuery } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { HR_CHECKLIST_OWNER_LABELS } from "@timesheet/shared";
import { checklistServerMessage, offsetLabel, ownerMix } from "../../lib/hr-checklists";
import { hrChecklistTemplateKey, hrChecklistsApi } from "../../services/hr-api";
import { Badge } from "../ui/badge";
import { Skeleton } from "../ui/skeleton";

export function HrTemplatePreview({ templateId, name }: Readonly<{ templateId: string; name: string }>) {
  const [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: hrChecklistTemplateKey(templateId), queryFn: () => hrChecklistsApi.template(templateId), retry: false, enabled: open });
  const tasks = [...(q.data?.tasks ?? [])].sort((a, b) => a.offsetDays - b.offsetDays);
  return (
    <div className="grid min-w-0 gap-2">
      <button
        type="button"
        aria-expanded={open}
        aria-label={`${open ? "Hide" : "Preview"} tasks of ${name}`}
        className="focus-ring flex min-h-[44px] w-fit items-center gap-1.5 rounded-md text-sm font-medium text-primary hover:underline"
        onClick={() => setOpen((v) => !v)}
      >
        <ChevronDown className={`h-4 w-4 transition-transform ${open ? "" : "-rotate-90"}`} aria-hidden="true" />
        {open ? "Hide tasks" : "Preview tasks"}
      </button>
      {open && q.isLoading && <Skeleton className="h-16 w-full" aria-busy="true" aria-label="Loading the tasks" />}
      {open && q.isError && (
        <p role="alert" className="text-sm text-destructive">
          {checklistServerMessage(q.error, "Could not load the tasks.")}
        </p>
      )}
      {open && q.data && tasks.length === 0 && <p className="text-sm text-muted-foreground">No tasks yet.</p>}
      {open && tasks.length > 0 && (
        <>
          <p className="flex min-w-0 flex-wrap gap-1.5" aria-label="Who owns the tasks">
            {ownerMix(tasks).map((m) => (
              <Badge key={m.role} variant="muted">{`${HR_CHECKLIST_OWNER_LABELS[m.role]} ${m.count}`}</Badge>
            ))}
          </p>
          <ol className="grid min-w-0 gap-0 border-l-2 border-primary/25 pl-4">
            {tasks.map((t) => (
              <li key={t.id} className="relative grid min-w-0 gap-0.5 pb-3 last:pb-0">
                <span aria-hidden="true" className="absolute -left-[1.4rem] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-primary bg-card" />
                <span className="text-xs font-medium text-primary">{offsetLabel(t.offsetDays)}</span>
                <span className="min-w-0 break-words text-sm">{t.title}</span>
                <span className="min-w-0 text-xs text-muted-foreground">{`${HR_CHECKLIST_OWNER_LABELS[t.ownerRole]}${t.required ? "" : " · optional"}`}</span>
              </li>
            ))}
          </ol>
        </>
      )}
    </div>
  );
}

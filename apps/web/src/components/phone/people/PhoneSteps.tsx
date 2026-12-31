/** A checklist on a phone: the steps with who does what by when, open ones first. A step opens in a sheet with all it can do. */
import type { HrChecklistRunView as RunView, HrChecklistTaskView } from "@timesheet/shared";
import { ChevronRight } from "lucide-react";
import { useState, type ReactNode } from "react";
import { progressLabel, taskStatusLabel } from "../../../lib/hr-checklists";
import { HrProgressRing } from "../../people/HrProgressRing";
import { HrSheet } from "../../people/ui";
import { openFirst, openLine, stepState } from "./steps";
import "./people.css";

export function PhoneSteps({ run, render }: Readonly<{ run: RunView; render: (task: HrChecklistTaskView) => ReactNode }>) {
  const [open, setOpen] = useState<string | null>(null);
  const tasks = openFirst(run.tasks);
  const shown = tasks.find((t) => t.id === open);
  const { done, total } = run.progress;
  return (
    <>
      <div className="ph-ring-card">
        <HrProgressRing fraction={total ? done / total : 0}>
          <span aria-hidden="true">{`${done}/${total}`}</span>
        </HrProgressRing>
        <div>
          <p className="phone-item-title">{progressLabel(run.progress)}</p>
          <p className="phone-item-text">{run.templateName}</p>
        </div>
      </div>
      <ul className="ph-steps" aria-label="Tasks">
        {tasks.map((t, i) => (
          <li key={t.id} data-state={stepState(t, i)}>
            <button type="button" className="focus-ring" onClick={() => setOpen(t.id)}>
              <span className="ph-dot" aria-hidden="true" />
              <span className="min-w-0 flex-1">
                <span className="phone-item-title">{t.title}</span>
                <span className="phone-item-text">{t.status === "DONE" ? taskStatusLabel(t.status) : openLine(t)}</span>
              </span>
              <ChevronRight className="size-4.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
      {shown && (
        <HrSheet open onOpenChange={(o) => !o && setOpen(null)} title="Step">
          {/* A link in the step may lead to the page already open: the sheet must not stay over it. */}
          <ul className="grid gap-2" onClick={(e) => (e.target as Element).closest("a[href]") && setOpen(null)}>
            {render(shown)}
          </ul>
        </HrSheet>
      )}
    </>
  );
}

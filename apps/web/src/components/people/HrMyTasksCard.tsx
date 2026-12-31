/**
 * "Checklist tasks" on My work: open HR checklist tasks that are the viewer's to do. Renders nothing while it
 * loads the first time, on an error or with no tasks, so My work never jumps or shows a broken box.
 * The card has id `hr-tasks` (notification links use `#hr-tasks`) and scrolls into view once loaded.
 */
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import type { HrChecklistTaskView, HrMyChecklistTask } from "@timesheet/shared";
import { myDocumentPath } from "../../lib/joining-tasks";
import { useAuthStore } from "../../store/auth";
import { checklistKindOffBanner, checklistKindOn } from "../../lib/hr-checklists";
import { useHrmsStatus } from "../../lib/use-hrms";
import { useChecklistTaskActions, type ChecklistNoteMode, type ChecklistRowAction } from "../../lib/use-checklist-actions";
import { hrChecklistsApi, hrMyChecklistTasksKey } from "../../services/hr-api";
import { runInBackground } from "../../lib/run-in-background";
import { toast } from "../ui/toaster";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { HrChecklistNoteDialog } from "./HrChecklistNoteDialog";
import { HrChecklistTaskRow } from "./HrChecklistTaskRow";
import { ChecklistActionLink } from "../joining/ChecklistActionLink";

function uploadLink(item: HrMyChecklistTask, userId: string | undefined) {
  const to = myDocumentPath(item, userId);
  if (!to) return undefined;
  return (
    <Link to={to} className="focus-ring inline-flex min-h-[44px] items-center rounded text-sm font-medium text-primary underline-offset-2 hover:underline">
      Upload it
    </Link>
  );
}

export function HrMyTasksCard() {
  const status = useHrmsStatus();
  const enabled = Boolean(status?.enabled.core);
  const query = useQuery({ queryKey: hrMyChecklistTasksKey, queryFn: hrChecklistsApi.myTasks, enabled });
  const { run, busyTaskId } = useChecklistTaskActions();
  const userId = useAuthStore((s) => s.user?.id);
  const [note, setNote] = useState<{ mode: ChecklistNoteMode; task: HrChecklistTaskView } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const items = query.data?.items ?? [];
  const visible = enabled && items.length > 0;
  const offBanners = [...new Set(items.filter((i) => !checklistKindOn(status, i.kind)).map((i) => i.kind))].map(checklistKindOffBanner);
  const scrolled = useRef(false);

  useEffect(() => {
    if (visible && !scrolled.current && globalThis.location?.hash === "#hr-tasks") {
      scrolled.current = true;
      ref.current?.scrollIntoView?.({ block: "start" });
    }
  }, [visible]);

  if (!visible) return null;

  const onAction = (action: ChecklistRowAction, task: HrChecklistTaskView) => {
    if (action === "complete") setNote({ mode: "done", task });
    else if (action === "block") setNote({ mode: "block", task });
    else if (action === "unblock") {
      runInBackground(run("unblock", task.id).then((failure) => failure && toast.error(failure)));
    }
  };

  const submitNote = async (text: string): Promise<string | null> => {
    if (!note) return null;
    const action = note.mode === "done" ? "complete" : "block";
    return run(action, note.task.id, text || undefined);
  };

  return (
    <Card id="hr-tasks" ref={ref} className="rounded-xl shadow-xs">
      <CardHeader className="pb-3">
        <CardTitle className="text-base">Checklist tasks</CardTitle>
        <CardDescription>Tasks from HR checklists that are yours to do.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-2">
        {offBanners.map((banner) => (
          <p key={banner} className="text-sm text-muted-foreground">
            {banner}
          </p>
        ))}
        <ul className="grid min-w-0 gap-2">
          {items.map((item) => (
            <HrChecklistTaskRow key={item.task.id} documentLink={uploadLink(item, userId)} task={item.task} mode="mine" subject={item.subject} kind={item.kind} busy={busyTaskId !== null} readOnly={!checklistKindOn(status, item.kind)} onAction={onAction} actionLink={item.task.action ? <ChecklistActionLink action={item.task.action} subject={item.subject} mode="mine" /> : undefined} />
          ))}
        </ul>
      </CardContent>
      <HrChecklistNoteDialog
        mode={note?.mode ?? null}
        taskTitle={note?.task.title ?? ""}
        onClose={() => setNote(null)}
        onSubmit={submitNote}
      />
    </Card>
  );
}

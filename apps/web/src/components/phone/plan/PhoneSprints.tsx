/** The sprint page of the phone design: which sprint, what is left, what waits, who has how much, and the actions of the old page. */
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, ListFilter, Pencil, Plus, Timer, Trash2 } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { runInBackground } from "../../../lib/run-in-background";
import { nextSprintAction, SPRINT_STATUS_LABEL, sprintRange, type SprintProgress } from "../../../lib/sprints";
import { planApi, ticketApi, type SprintRow } from "../../../services/api";
import { Button } from "../../ui/button";
import { EmptyState } from "../../ui/empty-state";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../ui/select";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "../../ui/sheet";
import { Skeleton } from "../../ui/skeleton";
import { Figures, Note, PhoneFoot, PhoneHead, PhoneItem, PhoneList, PhoneSection, Pill } from "../kit";
import type { ChartPoint } from "./SprintChart";
import { blockedIn, daysLeft, loadPerPerson } from "./sprint-work";
import "./plan.css";

const SprintChart = lazy(() => import("./SprintChart"));

interface Props {
  projects: { id: string; name: string }[];
  projectId: string;
  onProject: (id: string) => void;
  rows: SprintRow[];
  selected: SprintRow | null;
  onSelect: (id: string) => void;
  notice: string;
  waiting: boolean;
  /** The project was found, and its sprints as read: only then does an empty list mean there are none. */
  found: boolean;
  sprints: SprintRow[] | undefined;
  /** An archived project is shown only when the address names it. */
  archived: { id: string; name: string } | undefined;
  canManage: boolean;
  progress: SprintProgress | null;
  chart: ChartPoint[];
  chartLoading: boolean;
  chartFailed: boolean;
  onChartRetry: () => void;
  busy: boolean;
  onStart: (s: SprintRow) => void;
  onComplete: (s: SprintRow) => void;
  onEdit: (s: SprintRow) => void;
  onDelete: (s: SprintRow) => void;
  removing: boolean;
  onNew: () => void;
}

function Failed({ text, retry }: Readonly<{ text: string; retry: () => void }>) {
  return (
    <Note tone="bad" action={<button type="button" className="focus-ring" onClick={retry}>Retry</button>}>{text}</Note>
  );
}

function Waits({ projectId, sprintId }: Readonly<{ projectId: string; sprintId: string }>) {
  // Asked by sprint: the project's list stops at 200. That list is read only for blockers from outside the sprint.
  const tickets = useQuery({ queryKey: ["tickets", { projectId, sprintId }], queryFn: () => ticketApi.list({ projectId, sprintId }) });
  const project = useQuery({ queryKey: ["tickets", { projectId }], queryFn: () => ticketApi.list({ projectId }) });
  const links = useQuery({ queryKey: ["plan", "dependencies", projectId], queryFn: () => planApi.dependencies([projectId]), retry: false });
  if (tickets.isLoading) return <Skeleton className="mt-4 h-24 w-full" />;
  if (tickets.isError) {
    return (
      <div className="mt-4">
        <Failed text="The tickets of this sprint could not be loaded." retry={() => runInBackground(tickets.refetch())} />
      </div>
    );
  }
  const blocked = blockedIn(sprintId, tickets.data ?? [], links.data ?? [], project.data ?? []);
  const load = loadPerPerson(sprintId, tickets.data ?? []);
  const most = Math.max(1, ...load.map((p) => p.open));
  return (
    <>
      {links.isError && (
        <div className="mt-4">
          <Failed text="What is blocked could not be loaded." retry={() => runInBackground(links.refetch())} />
        </div>
      )}
      {blocked.length > 0 && (
        <PhoneSection title="Blocked">
          <PhoneList>
            {blocked.map(({ ticket, by }) => (
              <PhoneItem key={ticket.id} title={ticket.title} text={by ? `${ticket.key} waits for ${by.key}` : `${ticket.key} waits for a ticket that could not be checked`} to={`/app/tickets?open=${ticket.id}`} />
            ))}
          </PhoneList>
        </PhoneSection>
      )}
      {load.length > 0 && (
        <PhoneSection title="Load by person">
          <ul className="phone-card plan-load">
            {load.map((p) => (
              <li key={p.name}>
                <span>{p.name}</span>
                <span>{p.open} open</span>
                <i aria-hidden="true"><b style={{ width: `${(p.open / most) * 100}%` }} /></i>
              </li>
            ))}
          </ul>
        </PhoneSection>
      )}
    </>
  );
}

function Acts({ sprint, props }: Readonly<{ sprint: SprintRow; props: Props }>) {
  const action = nextSprintAction(sprint.status);
  return (
    <div className="plan-acts">
      {action && (
        <Button disabled={props.busy} onClick={() => (action.to === "COMPLETED" ? props.onComplete(sprint) : props.onStart(sprint))}>
          {sprint.status === "ACTIVE" && <CheckCircle2 aria-hidden="true" className="size-4" />}
          {action.label}
        </Button>
      )}
      <Button variant="outline" onClick={() => props.onEdit(sprint)}>
        <Pencil aria-hidden="true" className="size-4" /> Edit
      </Button>
      <Button variant="ghost" size="icon" aria-label={`Delete ${sprint.name}`} disabled={props.removing} onClick={() => props.onDelete(sprint)}>
        <Trash2 aria-hidden="true" className="size-4" />
      </Button>
    </div>
  );
}

function Selected({ sprint, props }: Readonly<{ sprint: SprintRow; props: Props }>) {
  const { progress } = props;
  const unit = progress?.countsOnly ? "tickets left" : "points left";
  return (
    <>
      <div className="plan-title">
        <Pill tone={sprint.status === "ACTIVE" ? "good" : "plain"}>{SPRINT_STATUS_LABEL[sprint.status]}</Pill>
        <span>{sprintRange(sprint.startDate, sprint.endDate)} · {sprint.ticketCount} ticket{sprint.ticketCount === 1 ? "" : "s"}</span>
      </div>
      {sprint.goal && <p className="plan-goal">{sprint.goal}</p>}
      {progress && (
        <Figures
          of={[
            { value: progress.remaining, label: unit },
            { value: daysLeft(sprint.endDate), label: "days left" },
            { value: `${progress.percentDone}%`, label: "done" }
          ]}
        />
      )}
      {props.canManage && <Acts sprint={sprint} props={props} />}
      <PhoneSection title="Work left">
        <div className="phone-card">
          {props.chartLoading && <Skeleton className="h-52 w-full" />}
          {!props.chartLoading && props.chart.length > 0 && (
            <Suspense fallback={<Skeleton className="h-52 w-full" />}>
              <SprintChart data={props.chart} counts={Boolean(progress?.countsOnly)} />
            </Suspense>
          )}
          {props.chartFailed && <Failed text="The burndown could not be loaded." retry={props.onChartRetry} />}
          {!props.chartLoading && !props.chartFailed && props.chart.length === 0 && <p className="plan-goal">Nothing to draw yet.</p>}
        </div>
      </PhoneSection>
      <Waits projectId={props.projectId} sprintId={sprint.id} />
    </>
  );
}

export function PhoneSprints(props: Readonly<Props>) {
  const [open, setOpen] = useState(false);
  const { selected, rows, archived } = props;
  const projects = archived ? [...props.projects, { id: archived.id, name: `${archived.name} (archived)` }] : props.projects;
  const none = props.found && props.sprints !== undefined && rows.length === 0;
  const choose = (id: string) => {
    props.onSelect(id);
    setOpen(false);
  };
  return (
    <div className="plan-phone">
      <PhoneHead
        title={selected?.name ?? "Sprints"}
        end={
          <Button variant="outline" size="icon" className="size-[44px]" aria-label="All sprints" onClick={() => setOpen(true)}>
            <ListFilter aria-hidden="true" className="size-5" />
          </Button>
        }
      />
      <Select value={props.projectId} onValueChange={props.onProject}>
        <SelectTrigger className="h-[44px]" aria-label="Project"><SelectValue placeholder="Choose a project" /></SelectTrigger>
        <SelectContent>
          {projects.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
        </SelectContent>
      </Select>
      {props.notice && <p role="status" data-sprint-notice className="phone-note mt-3">{props.notice}</p>}
      {props.waiting && <Skeleton className="mt-4 h-64 w-full" />}
      {!props.waiting && none && (
        <EmptyState compact icon={Timer} title="No sprints yet" description={props.canManage ? "Create the first iteration for this project." : "Nobody has planned an iteration for this project yet."} />
      )}
      {selected && <Selected key={selected.id} sprint={selected} props={props} />}
      {props.canManage && props.projectId && (
        <PhoneFoot>
          <Button onClick={props.onNew}>
            <Plus aria-hidden="true" className="size-5" /> New sprint
          </Button>
        </PhoneFoot>
      )}
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent className="overflow-y-auto">
          <SheetHeader>
            <SheetTitle>Sprints</SheetTitle>
          </SheetHeader>
          {rows.length === 0 ? (
            <p className="plan-goal mt-3">No sprints in this project.</p>
          ) : (
            <div className="mt-3">
              <PhoneList>
                {rows.map((s) => (
                  <PhoneItem key={s.id} title={s.name} text={`${sprintRange(s.startDate, s.endDate)} · ${s.ticketCount} tickets · ${s.totalPoints} pt`} end={s.id === selected?.id ? "Shown" : SPRINT_STATUS_LABEL[s.status]} onClick={() => choose(s.id)} />
                ))}
              </PhoneList>
            </div>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}

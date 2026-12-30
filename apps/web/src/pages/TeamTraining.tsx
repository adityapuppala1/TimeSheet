/** /app/team/training: how far the people who report to me are. No files and no notes: those are theirs and HR's. */
import { useQuery } from "@tanstack/react-query";
import { GraduationCap } from "lucide-react";
import { useState } from "react";
import type { HrTeamTraining, HrTrainingRecordView } from "@timesheet/shared";
import { Segmented } from "../components/attendance/attendance-ui";
import { Load } from "../components/joining/joining-ui";
import { TeamLearning } from "../components/learning/TeamLearning";
import { HrEmptyState, HrPageHeader, HrStatTile } from "../components/people/ui";
import { PersonLine } from "../components/support/support-ui";
import { TrainingStateBadge } from "../components/training/TrainingParts";
import { trainingLine } from "../lib/hr-training";
import { useHrmsStatus } from "../lib/use-hrms";
import { HR_TRAINING_KEY, hrTrainingApi } from "../services/hr-training-api";

type Show = "attention" | "all";
const URGENT = new Set(["OVERDUE", "EXPIRED", "EXPIRING"]);

export function TeamTrainingPage() {
  const q = useQuery({ queryKey: [...HR_TRAINING_KEY, "team"], queryFn: hrTrainingApi.team, retry: false });
  const learning = useHrmsStatus()?.enabled.learning === true;
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="Team training" icon={GraduationCap} description="How far the people who report to you are with their courses." />
      <Load q={q} fallback="The training of your team could not be loaded.">
        {(team) => (team.items.length === 0 ? <HrEmptyState title="Nobody in your team has a course" description="HR gives courses. They show here with the day they are due." /> : <Team team={team} />)}
      </Load>
      {learning && <TeamLearning />}
    </div>
  );
}

function Team({ team }: Readonly<{ team: HrTeamTraining }>) {
  const { counts, items } = team;
  const urgent = items.filter((r) => URGENT.has(r.state));
  const [show, setShow] = useState<Show>(urgent.length > 0 ? "attention" : "all");
  const shown = show === "all" ? items : urgent;
  return (
    <>
      <div className="grid min-w-0 grid-cols-2 gap-3 lg:grid-cols-4">
        <HrStatTile label="People" value={counts.people} />
        <HrStatTile label="Courses to do" value={counts.open} />
        <HrStatTile label="Overdue" value={counts.overdue} />
        <HrStatTile label="Ending or ended" value={counts.expiring} />
      </div>
      <Segmented label="Show" value={show} onChange={setShow} options={[{ value: "attention", label: "Late or ending" }, { value: "all", label: "Everything" }]} className="justify-self-start" />
      {shown.length === 0 ? <p className="text-sm text-muted-foreground">Nothing is late.</p> : <List items={shown} />}
    </>
  );
}

const ROW = "grid min-w-0 grid-cols-1 items-center gap-x-4 gap-y-1.5 p-3 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_minmax(0,3fr)_10rem]";
function List({ items }: Readonly<{ items: HrTrainingRecordView[] }>) {
  return (
    <ul className="grid min-w-0 grid-cols-1 divide-y divide-border rounded-xl border border-border bg-card shadow-xs">
      {items.map((r) => (
        <li key={r.id} className={ROW}>
          <PersonLine name={r.person.name} />
          <p className="min-w-0 break-words text-sm font-medium">{r.course.title}</p>
          <p className="min-w-0 text-sm text-muted-foreground">{trainingLine(r)}</p>
          <div><TrainingStateBadge state={r.state} /></div>
        </li>
      ))}
    </ul>
  );
}

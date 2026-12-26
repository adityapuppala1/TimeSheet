/** The "Review" cards on My work and My team, linking to the performance pages. Nothing shows where there is nothing. */
import { perfMenus } from "../../lib/hr-perf";
import { usePerfAccess } from "../../lib/use-perf";
import { PerfCard, PerfLink } from "./HrPerfParts";

export function HrMyReviewCard() {
  const access = usePerfAccess().data;
  if (!perfMenus(access).mine) return null;
  return (
    <PerfCard title="Review">
      <p className="text-sm text-muted-foreground">Your goals, your reviews and feedback asked of you.</p>
      <div className="flex flex-wrap gap-x-4">
        <PerfLink to="/app/my-goals">My goals</PerfLink>
        <PerfLink to="/app/my-reviews">My reviews</PerfLink>
      </div>
    </PerfCard>
  );
}

export function HrTeamReviewCard() {
  const access = usePerfAccess().data;
  if (!perfMenus(access).reviews) return null;
  const waiting = access!.waiting;
  const sheets = waiting === 1 ? "sheet or change is" : "sheets or changes are";
  return (
    <PerfCard title="Review">
      <p className="text-sm text-muted-foreground">{waiting > 0 ? `${waiting} goal ${sheets} waiting for you.` : "Goal sheets and reviews of your team."}</p>
      <PerfLink to="/app/team/reviews">Team reviews</PerfLink>
    </PerfCard>
  );
}

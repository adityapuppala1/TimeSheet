/** The Onboarding page's numbers and the joiners' questions (hr:view). */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ClipboardCheck, FileWarning, LogOut, UserPlus } from "lucide-react";
import { useState } from "react";
import { HR_CHECKLIST_OWNER_LABELS, HR_JOINER_QUESTION_PAGE_SIZE, HR_PRE_JOINER_WITHDRAW_REASON_LABELS, permissions, type HrJoiningNumbers } from "@timesheet/shared";
import { Link } from "react-router";
import { useHrmsStatus } from "../../lib/use-hrms";
import { runInBackground } from "../../lib/run-in-background";
import { HR_JOINING_KEY, hrJoiningApi } from "../../services/hr-joining-api";
import { useAuthStore } from "../../store/auth";
import { HrPager } from "../hiring/HrPager";
import { HrStatTile, revealProps } from "../people/ui";
import { Button } from "../ui/button";
import { Question } from "./JoinerPortalPanel";
import { Load, Panel } from "./joining-ui";

export function JoiningNumbersSection() {
  const entitled = useHrmsStatus()?.entitled.onboarding === true;
  const q = useQuery({ queryKey: [...HR_JOINING_KEY, "numbers"], queryFn: hrJoiningApi.numbers, enabled: entitled, retry: false });
  if (!entitled) return null;
  return (
    <Load q={q} fallback="The joining numbers could not be loaded." quiet>
      {(numbers) => <Numbers n={numbers} />}
    </Load>
  );
}

function Numbers({ n }: Readonly<{ n: HrJoiningNumbers }>) {
  const percent = n.checklist.total === 0 ? 100 : Math.round((n.checklist.done / n.checklist.total) * 100);
  const reasons = n.dropOuts.byReason.map((r) => `${HR_PRE_JOINER_WITHDRAW_REASON_LABELS[r.reason]} ${r.count}`).join(", ");
  const overdue = n.overdueByOwner.map((o) => `${HR_CHECKLIST_OWNER_LABELS[o.owner]} ${o.tasks}`).join(", ");
  return (
    <div className="grid min-w-0 gap-3">
      <div {...revealProps(0, "grid min-w-0 grid-cols-2 gap-3 lg:grid-cols-4")}>
        <HrStatTile label="Joining this month" value={n.joiningThisMonth} hint={`${n.joinedThisMonth} have joined`} icon={<UserPlus className="h-4 w-4" aria-hidden="true" />} />
        <HrStatTile label="Checklist tasks done" value={`${percent}%`} hint={overdue ? `Overdue: ${overdue}` : "Nothing overdue"} icon={<ClipboardCheck className="h-4 w-4" aria-hidden="true" />} />
        <HrStatTile label="Documents to check" value={n.documents.toCheck} hint={`${n.documents.missing} still missing`} icon={<FileWarning className="h-4 w-4" aria-hidden="true" />} />
        <HrStatTile label="Dropped out, 90 days" value={n.dropOuts.count} hint={reasons || `of ${n.dropOuts.accepted} who accepted`} icon={<LogOut className="h-4 w-4" aria-hidden="true" />} />
      </div>
      <Questions waiting={n.questionsWaiting} />
    </div>
  );
}

function Questions({ waiting }: Readonly<{ waiting: number }>) {
  const qc = useQueryClient();
  const canAnswer = useAuthStore((s) => s.user?.permissions.includes(permissions.HR_MANAGE) === true);
  const [state, setState] = useState<"waiting" | "all">("waiting");
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: [...HR_JOINING_KEY, "questions", state, page], queryFn: () => hrJoiningApi.questions({ state, page }), retry: false });
  const refresh = () => runInBackground(qc.invalidateQueries({ queryKey: HR_JOINING_KEY }));
  return (
    <Panel
      title={`Questions from joiners (${waiting} waiting)`}
      actions={<Button variant="outline" className="min-h-[44px]" onClick={() => { setPage(1); setState(state === "waiting" ? "all" : "waiting"); }}>{state === "waiting" ? "Show all" : "Show waiting"}</Button>}
    >
      <Load q={q} fallback="The questions could not be loaded.">
        {(list) => (
          <>
            {list.items.length === 0 && <p className="text-sm text-muted-foreground">No questions waiting.</p>}
            <div className="grid min-w-0 gap-3">
              {list.items.map((item) => (
                <div key={item.id} className="grid min-w-0 gap-1">
                  <ul><Question q={item} name canAnswer={canAnswer} onAnswered={refresh} onStale={refresh} /></ul>
                  <Link to={`/app/people/onboarding/${encodeURIComponent(item.joiner.id)}?tab=portal`} className="focus-ring inline-flex min-h-[44px] w-fit items-center rounded text-sm font-medium text-primary hover:underline">{`Open ${item.joiner.name}'s page`}</Link>
                </div>
              ))}
            </div>
            <HrPager page={page} total={list.total} size={HR_JOINER_QUESTION_PAGE_SIZE} onPage={setPage} />
          </>
        )}
      </Load>
    </Panel>
  );
}

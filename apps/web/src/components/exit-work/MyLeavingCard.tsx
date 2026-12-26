/** "Before you leave", on the leaver's own HR profile. Nothing unless an exit of their own is running. */
import { useQuery } from "@tanstack/react-query";
import { ArrowRight } from "lucide-react";
import { Link } from "react-router";
import { HR_CLEARANCE_AREA_LABELS, type HrMyLeaving } from "@timesheet/shared";
import { daysLeftText, shortDay } from "../../lib/hr-exit-work";
import { HR_MY_LEAVING_KEY, hrExitWorkApi } from "../../services/hr-exit-work-api";
import { Button } from "../ui/button";
import { Tag, WorkCard } from "./exit-ui";

export function MyLeavingCard() {
  const leaving = useQuery({ queryKey: HR_MY_LEAVING_KEY, queryFn: hrExitWorkApi.myLeaving, retry: false }).data;
  return leaving?.exitId ? <Card leaving={leaving} /> : null;
}

function expensesText({ drafts, waiting, toBePaid }: HrMyLeaving["expenses"]): string {
  const parts: string[] = [];
  if (drafts > 0) parts.push(`${drafts} not sent yet: send before your last day, after it nobody can`);
  if (waiting > 0) parts.push(`${waiting} waiting for a decision`);
  if (toBePaid > 0) parts.push(`${toBePaid} to be paid`);
  return parts.join(". ") || "Nothing open";
}

function settlementText({ paidOn, dueOn }: HrMyLeaving["settlement"]): string | null {
  if (paidOn) return `Paid on ${shortDay(paidOn)}`;
  return dueOn ? `Due by ${shortDay(dueOn)}` : null;
}

function Card({ leaving }: Readonly<{ leaving: HrMyLeaving }>) {
  const settlement = settlementText(leaving.settlement);
  return (
    <WorkCard title="Before you leave">
      <p className="text-sm text-muted-foreground">{`Your last working day is ${shortDay(leaving.lastWorkingDate)} (${daysLeftText(leaving.today, leaving.lastWorkingDate)}).`}</p>
      <dl className="grid min-w-0 gap-2 text-sm">
        <div>
          <dt className="font-medium">To return</dt>
          <dd className="break-words text-muted-foreground">{leaving.toReturn.map((a) => `${a.type} ${a.model} (${a.code})`).join(", ") || "Nothing"}</dd>
        </div>
        <div>
          <dt className="font-medium">Expenses</dt>
          <dd className="break-words text-muted-foreground">{expensesText(leaving.expenses)}</dd>
        </div>
        {settlement && (
          <div>
            <dt className="font-medium">Final settlement</dt>
            <dd className="text-muted-foreground">{settlement}</dd>
          </div>
        )}
      </dl>
      {leaving.areas.length > 0 && (
        <ul className="flex flex-wrap gap-2" aria-label="Clearance">
          {leaving.areas.map((a) => (
            <li key={a.area}>
              <Tag tone={a.done ? "success" : "warning"}>{`${HR_CLEARANCE_AREA_LABELS[a.area]}: ${a.done ? "cleared" : "open"}`}</Tag>
            </li>
          ))}
        </ul>
      )}
      {leaving.handover && (
        <Button asChild variant="outline" className="min-h-[44px] justify-self-start">
          <Link to={`/app/exit-work/${encodeURIComponent(leaving.exitId)}/handover`}>
            Open your handover list
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Link>
        </Button>
      )}
    </WorkCard>
  );
}

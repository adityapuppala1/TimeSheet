/**
 * "Resignations to accept" on My team: the viewer's reports who have resigned. The manager confirms they have seen
 * it; HR sets the last day. Once HR has accepted an exit there is nothing left to accept, and the row leads to the
 * handover and the manager's sign-off instead. Renders nothing with no items, on an error with no cached data, or with offboarding
 * off. Id `team-exits`; scrolls into view on `#team-exits`.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import type { HrTeamExitItem } from "@timesheet/shared";
import { exitDayText, offboardingServerMessage } from "../../lib/hr-offboarding";
import { initialsFor } from "../../lib/identity-colors";
import { runInBackground } from "../../lib/run-in-background";
import { useHrmsStatus } from "../../lib/use-hrms";
import { hrExitsApi, hrTeamExitsKey } from "../../services/hr-api";
import { Avatar, AvatarFallback } from "../ui/avatar";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { toast } from "../ui/toaster";
import { revealProps } from "./ui";
import { HrExitConfirmDialog } from "./HrExitConfirmDialog";

function dayLine(item: HrTeamExitItem): string {
  if (item.status === "SUBMITTED") return `Last day proposed: ${exitDayText(item.proposedLastDay)}${item.managerAccepted ? ". HR sets the last day." : ""}`;
  return `Last working day: ${exitDayText(item.lastWorkingDate ?? item.proposedLastDay)}`;
}

function ExitState({ item, onAccept }: Readonly<{ item: HrTeamExitItem; onAccept: () => void }>) {
  if (item.status === "SUBMITTED") {
    if (item.managerAccepted) return <Badge variant="success">You accepted</Badge>;
    return (
      <Button size="sm" className="min-h-[44px]" aria-label={`Accept ${item.subject.name}'s resignation`} onClick={onAccept}>
        Accept
      </Button>
    );
  }
  const work = `/app/exit-work/${encodeURIComponent(item.id)}`;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Badge variant="success">Accepted</Badge>
      <Button asChild size="sm" variant="outline" className="min-h-[44px]">
        <Link to={`${work}/handover`} aria-label={`Handover of ${item.subject.name}`}>Handover</Link>
      </Button>
      <Button asChild size="sm" variant="outline" className="min-h-[44px]">
        <Link to={work} aria-label={`Sign off ${item.subject.name}`}>Sign-off</Link>
      </Button>
    </div>
  );
}

export function HrTeamExitsCard() {
  const qc = useQueryClient();
  const status = useHrmsStatus();
  const enabled = status?.enabled.offboarding === true;
  const query = useQuery({ queryKey: hrTeamExitsKey, queryFn: hrExitsApi.team, enabled, retry: false });
  const [target, setTarget] = useState<HrTeamExitItem | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const scrolled = useRef(false);
  const items = query.data?.items ?? [];
  const visible = enabled && items.length > 0 && !(query.isError && !query.data);

  useEffect(() => {
    if (visible && !scrolled.current && globalThis.location?.hash === "#team-exits") {
      scrolled.current = true;
      ref.current?.scrollIntoView?.({ block: "start" });
    }
  }, [visible]);

  if (!visible) return null;

  const accept = async (): Promise<string | null> => {
    if (!target) return null;
    try {
      await hrExitsApi.managerAccept(target.id);
      toast.success(`You've accepted ${target.subject.name}'s resignation. HR sets the last day.`);
      await qc.invalidateQueries({ queryKey: ["hr", "exits"] });
      return null;
    } catch (err) {
      runInBackground(qc.invalidateQueries({ queryKey: ["hr", "exits"] }));
      return offboardingServerMessage(err);
    }
  };

  const open = items.some((i) => i.status === "SUBMITTED" && !i.managerAccepted);

  return (
    <Card id="team-exits" ref={ref} className="rounded-xl shadow-xs">
      <CardHeader className="pb-3">
        <CardTitle className="text-base">{open ? "Resignations to accept" : "Leaving your team"}</CardTitle>
        <CardDescription>People in your team who have resigned.</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="grid min-w-0 gap-2">
          {items.map((item, i) => (
            <li key={item.id} {...revealProps(i, "flex min-w-0 flex-wrap items-center gap-3 rounded-xl border border-border bg-card p-3 transition-colors hover:bg-primary/5 focus-within:bg-primary/5")}>
              <Avatar className="h-9 w-9 shrink-0">
                <AvatarFallback>{initialsFor(item.subject.name)}</AvatarFallback>
              </Avatar>
              <div className="min-w-0 flex-1">
                <p className="break-words text-sm font-medium">{item.subject.name}</p>
                <p className="break-words text-xs text-muted-foreground">{dayLine(item)}</p>
              </div>
              <ExitState item={item} onAccept={() => setTarget(item)} />
            </li>
          ))}
        </ul>
      </CardContent>
      <HrExitConfirmDialog
        open={target !== null}
        title="Accept this resignation?"
        description={target ? `You're confirming you've seen ${target.subject.name}'s resignation. HR sets the last day.` : ""}
        confirmLabel="Accept"
        cancelLabel="Cancel"
        onConfirm={accept}
        onClose={() => setTarget(null)}
      />
    </Card>
  );
}

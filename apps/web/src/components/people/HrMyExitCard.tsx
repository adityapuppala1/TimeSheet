/**
 * "Your exit" on My HR profile. With no exit it offers a quiet "Resign" (when the server says the person may and
 * offboarding is on); with one it shows the status, the days and the notice, and "Withdraw resignation" while it
 * waits. The subject never sees the word "termination" before an exit exists for them (D5, D18).
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LogOut } from "lucide-react";
import { useState } from "react";
import { exitDayLine, exitStatusLabel, exitStatusTone, exitTypeLabel, noticeLine, offboardingServerMessage } from "../../lib/hr-offboarding";
import { useHrmsStatus } from "../../lib/use-hrms";
import { runInBackground } from "../../lib/run-in-background";
import { hrExitsApi, hrMyExitKey } from "../../services/hr-api";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toaster";
import { HrExitConfirmDialog } from "./HrExitConfirmDialog";
import { ExitReturnList } from "../assets/ExitReturnList";
import { HrResignDialog } from "./HrResignDialog";

export function HrMyExitCard() {
  const qc = useQueryClient();
  const status = useHrmsStatus();
  const offboardingOn = status?.enabled.offboarding === true;
  const query = useQuery({ queryKey: hrMyExitKey, queryFn: hrExitsApi.mine, retry: false });
  const [resigning, setResigning] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const state = query.data;
  const exit = state?.exit ?? null;

  if (query.isLoading) {
    return (
      <Card className="rounded-xl shadow-xs">
        <CardContent className="pt-6">
          <Skeleton className="h-16 w-full" aria-busy="true" aria-label="Loading your exit details" />
        </CardContent>
      </Card>
    );
  }
  if (query.isError && !state) {
    return (
      <Card className="rounded-xl shadow-xs">
        <CardContent className="grid min-w-0 gap-3 pt-6">
          <p role="alert" className="text-sm text-destructive">
            {offboardingServerMessage(query.error)}
          </p>
          <div>
            <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(query.refetch())}>
              Try again
            </Button>
          </div>
        </CardContent>
      </Card>
    );
  }
  const canResign = Boolean(state?.canResign) && offboardingOn;
  if (!state || (!exit && !canResign)) return null;

  const withdraw = async (): Promise<string | null> => {
    try {
      await hrExitsApi.withdrawMine();
      toast.success("Resignation withdrawn.");
      await Promise.all([qc.invalidateQueries({ queryKey: ["hr", "exits"] }), qc.invalidateQueries({ queryKey: ["hr", "profile"] })]);
      return null;
    } catch (err) {
      runInBackground(qc.invalidateQueries({ queryKey: ["hr", "exits"] }));
      return offboardingServerMessage(err);
    }
  };

  return (
    <Card id="my-exit" className="rounded-xl shadow-xs">
      <CardHeader className="pb-3">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex min-w-0 items-center gap-2 text-base">
            <span aria-hidden="true" className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"><LogOut className="h-4 w-4" /></span>
            <span className="min-w-0 break-words">{exit ? "Your exit" : "Resignation"}</span>
          </CardTitle>
          {exit && <Badge variant={exitStatusTone(exit.status)}>{exitStatusLabel(exit.status)}</Badge>}
        </div>
        {!exit && <CardDescription>If you decide to leave, you can send your resignation here. Your manager and HR are told.</CardDescription>}
      </CardHeader>
      <CardContent className="grid min-w-0 gap-3">
        {exit && (
          <div className="grid min-w-0 gap-1 rounded-xl border border-border bg-muted/30 p-3 text-sm">
            <p className="break-words font-medium">{exitTypeLabel(exit.type)}</p>
            <p className="break-words">{exitDayLine(exit)}</p>
            <p className="break-words text-muted-foreground">{noticeLine(exit.noticeDays, exit.status === "SUBMITTED" ? exit.policyLastDay : null)}</p>
            {exit.reason && (
              <p className="whitespace-pre-wrap break-words">
                <span className="font-medium">Your reason: </span>
                {exit.reason}
              </p>
            )}
          </div>
        )}
        {exit?.status === "ACCEPTED" && <ExitReturnList />}
        <div className="flex min-w-0 flex-wrap gap-2">
          {exit?.can.withdraw && (
            <Button variant="outline" className="min-h-[44px]" onClick={() => setWithdrawing(true)}>
              Withdraw resignation
            </Button>
          )}
          {!exit && (
            <Button variant="outline" className="min-h-[44px]" onClick={() => setResigning(true)}>
              Resign
            </Button>
          )}
        </div>
      </CardContent>
      <HrResignDialog open={resigning} state={state} onClose={() => setResigning(false)} />
      <HrExitConfirmDialog
        open={withdrawing}
        title="Withdraw your resignation?"
        description="You'll stay in your role. Your manager and HR are told."
        confirmLabel="Withdraw resignation"
        cancelLabel="Keep it"
        destructive
        onConfirm={withdraw}
        onClose={() => setWithdrawing(false)}
      />
    </Card>
  );
}

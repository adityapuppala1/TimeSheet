/** What "Modules by plan" (Plan tiers) and "Modules" (one workspace) share: names, keys, the question before a wide change, the save bar. */
import { AlertTriangle } from "lucide-react";
import type { ReactNode } from "react";
import { accessTitle, matchAccessPage, planItemTitle, planLockReason, type AccessCell, type PlanDifference, type PlanTier } from "@timesheet/shared";
import { LeaveGuard } from "../../components/access/LeaveGuard";
import { stopText, Lines } from "../../components/access/ReviewParts";
import { titles } from "../../components/access/access-model";
import { Alert, AlertDescription, AlertTitle } from "../../components/ui/alert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../../components/ui/alert-dialog";
import { Button } from "../../components/ui/button";
import { cn } from "../../lib/utils";
import { PRIMARY_BTN } from "./console-ui";

export const PLAN_ACCESS_KEY = ["platform-admin", "plan-access"] as const;
export const orgPlanAccessKey = (orgId: string) => ["platform-admin", "org-plan-access", orgId] as const;

export const TIER_NAME: Record<PlanTier, string> = { STARTER: "Starter", TEAM: "Team", ENTERPRISE: "Enterprise" };

/** The console has no tenant menu to take a page's name from, so it is the module that owns it. */
export function pageTitle(page: string): string {
  const owner = matchAccessPage(page)?.owners[0];
  return owner ? accessTitle(owner) : page.replace("/app/", "");
}

/** The console's own primary button at a finger's height. The same window in a workspace's settings keeps that app's colour. */
export const CONFIRM_BTN = cn(PRIMARY_BTN, "min-h-[44px]");

export const isLocked = (key: string) => planLockReason(key) !== null;
/** A row that can't be switched says why. */
export const explained = (key: string, cell: AccessCell): AccessCell => (cell.reason ? cell : { ...cell, reason: planLockReason(key) });

export interface SaveError {
  response?: { status?: number; data?: { code?: string; message?: string; details?: { problems?: string[] } } };
}
export const isConflict = (error: unknown) => (error as SaveError).response?.data?.code === "PLAN_ACCESS_CHANGED";
export const problemsOf = (error: unknown): string[] => {
  const data = (error as SaveError).response?.data;
  return data?.details?.problems ?? [data?.message ?? "Could not save. Try again."];
};

export interface WideChange {
  title: string;
  /** Switched on along with it. */
  brings: string[];
  /** Stops because it needs what goes off. */
  alsoStops: { key: string; because: string | null }[];
  apply: () => void;
}

/** Asked before a press that reaches further than the one row. */
export function AskWider({ ask, onClose }: Readonly<{ ask: WideChange; onClose: () => void }>) {
  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{ask.title}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="grid gap-2 text-sm text-muted-foreground">
              {ask.brings.length > 0 && <p>{`It needs these too, so they are switched on with it: ${titles(ask.brings)}.`}</p>}
              <Lines title="Also stops" items={ask.alsoStops.map(stopText)} />
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="min-h-[44px]">Cancel</AlertDialogCancel>
          <AlertDialogAction
            className={CONFIRM_BTN}
            onClick={() => {
              ask.apply();
              onClose();
            }}
          >
            {ask.brings.length > 0 ? "Switch on all of them" : "Switch off"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function DifferenceLines({ difference }: Readonly<{ difference: PlanDifference }>) {
  const { stops, starts, loses, unlisted } = difference;
  if (stops.length + starts.length + loses.length + unlisted.stops.length + unlisted.starts.length === 0) return <p className="text-sm text-muted-foreground">Nothing changes for anybody with this.</p>;
  return (
    <>
      <Lines title="Stops" items={[...stops.map(stopText), ...unlisted.stops.map(planItemTitle)]} />
      <Lines title="Starts or comes back" items={[...starts.map(accessTitle), ...unlisted.starts.map(planItemTitle)]} />
      <Lines title="Stays, with something missing" items={loses.map((l) => `${accessTitle(l.key)}: ${l.loses}`)} />
    </>
  );
}

export function SomebodySaved({ onLoad }: Readonly<{ onLoad: () => void }>) {
  return (
    <Alert variant="warning">
      <AlertTriangle />
      <AlertTitle>Somebody else saved while you were working</AlertTitle>
      <AlertDescription>
        <p>Your changes are still here. Load the latest to put them on top of it, then check and save again.</p>
        <Button variant="outline" className="mt-2 min-h-[44px]" onClick={onLoad}>
          Load the latest
        </Button>
      </AlertDescription>
    </Alert>
  );
}

export function UnsavedBar({ text, what, blocked, onDiscard, onReview }: Readonly<{ text: ReactNode; what: string; blocked: boolean; onDiscard: () => void; onReview: () => void }>) {
  return (
    <div role="region" aria-label="Unsaved changes" className="sticky bottom-2 z-20 flex flex-wrap items-center gap-2 rounded-xl border border-accent/40 bg-card p-3 shadow-lg motion-safe:animate-fade-in">
      <p className="min-w-0 flex-1 basis-40 text-sm font-medium" role="status">
        {text}
      </p>
      <Button variant="ghost" className="min-h-[44px]" onClick={onDiscard}>
        Discard
      </Button>
      <Button className={CONFIRM_BTN} disabled={blocked} onClick={onReview}>
        Review and save
      </Button>
      <LeaveGuard what={what} />
    </div>
  );
}

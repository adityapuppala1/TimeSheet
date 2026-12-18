/** My HR profile (/app/profile/hr): the signed-in person's own HR record. No permission gate (S8): everyone has one. */
import { useQuery } from "@tanstack/react-query";
import { UserRound } from "lucide-react";
import { HrDownloadMyDataMenu } from "../components/people/HrDownloadMyDataMenu";
import { HrProfileCompleteness } from "../components/people/HrProfileCompleteness";
import { HrMyExitCard } from "../components/people/HrMyExitCard";
import { HrMyPayrollCard } from "../components/people/HrMyPayrollCard";
import { HrProfileTabs } from "../components/people/HrProfileTabs";
import { HrSubjectChanges } from "../components/people/HrSubjectChanges";
import { HrPageHeader } from "../components/people/ui";
import { Alert, AlertDescription } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Skeleton } from "../components/ui/skeleton";
import { HR_MODULE_OFF_BANNER } from "../lib/hr-profile";
import { serverMessage } from "../lib/payroll";
import { runInBackground } from "../lib/run-in-background";
import { hrProfileApi, hrProfileKey } from "../services/hr-api";

export function MyHrProfilePage() {
  const profile = useQuery({ queryKey: hrProfileKey("me"), queryFn: () => hrProfileApi.get("me"), retry: false });
  const view = profile.data;
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="My HR profile" description="Your HR record. Some details need HR's approval before they change." icon={UserRound} actions={<HrDownloadMyDataMenu />} />
      {profile.isLoading && (
        <div className="grid gap-3" aria-busy="true" aria-label="Loading your HR profile">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      )}
      {profile.isError && (
        <div role="alert" className="grid min-w-0 gap-3 rounded-xl border border-destructive/40 p-4">
          <p className="text-sm text-destructive">{serverMessage(profile.error, "Could not load your HR profile.")}</p>
          <div>
            <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(profile.refetch())}>
              Try again
            </Button>
          </div>
        </div>
      )}
      {view && (
        <>
          {!view.moduleEnabled && (
            <Alert>
              <AlertDescription>{HR_MODULE_OFF_BANNER}</AlertDescription>
            </Alert>
          )}
          <HrProfileCompleteness view={view} />
          <HrMyPayrollCard />
          <HrSubjectChanges userId="me" />
          <HrProfileTabs userId="me" view={view} mode="self" />
          {/* Account actions sit at the foot: resigning is rare and must not be the first thing on the page. */}
          <HrMyExitCard />
        </>
      )}
    </div>
  );
}

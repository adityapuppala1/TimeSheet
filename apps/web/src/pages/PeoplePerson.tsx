/** One person's HR record (/app/people/:userId), for HR. Reads stay open when People (HR) is off (no RequireHrms). */
import { useQuery } from "@tanstack/react-query";
import { UserRound } from "lucide-react";
import { Link, Navigate, useParams } from "react-router";
import { HrExportRecordMenu } from "../components/people/HrExportRecordMenu";
import { HrPersonExitLink } from "../components/people/HrExitList";
import { HrPersonChecklists } from "../components/people/HrPersonChecklists";
import { HrProfileTabs } from "../components/people/HrProfileTabs";
import { HrSubjectChanges } from "../components/people/HrSubjectChanges";
import { PersonAvatar } from "../components/attendance/attendance-ui";
import { HrPageHeader } from "../components/people/ui";
import { Alert, AlertDescription } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Skeleton } from "../components/ui/skeleton";
import { HR_MODULE_OFF_BANNER, isSelf } from "../lib/hr-profile";
import { serverMessage } from "../lib/payroll";
import { runInBackground } from "../lib/run-in-background";
import { hrProfileApi, hrProfileKey } from "../services/hr-api";
import { useAuthStore } from "../store/auth";

export const HR_PERSON_NOT_FOUND_TEXT = "This person isn't in the HR directory.";

function isNotFound(error: unknown): boolean {
  const r = (error as { response?: { status?: number; data?: { code?: unknown } } })?.response;
  return r?.status === 404 || r?.data?.code === "HR_PERSON_NOT_FOUND";
}

/**
 * Keyed on userId so navigating A to B remounts: A's unsaved edits and revealed values can never reach B.
 * Your own row goes to My HR profile: the /people routes gate on hr:* keys alone (no owner rights),
 * so Show and Save there would refuse what /profile/me allows you.
 */
export function PeoplePersonPage() {
  const { userId = "" } = useParams();
  const selfId = useAuthStore((s) => s.user?.id);
  if (isSelf(userId, selfId)) return <Navigate to="/app/profile/hr" replace />;
  return <PeoplePersonBody key={userId} userId={userId} />;
}

function PeoplePersonBody({ userId }: Readonly<{ userId: string }>) {
  const profile = useQuery({ queryKey: hrProfileKey(userId), queryFn: () => hrProfileApi.get(userId), retry: false });
  const view = profile.data;
  const missing = profile.isError && isNotFound(profile.error);
  const description = view ? [view.workEmail, view.employeeCode].filter(Boolean).join(" · ") : undefined;
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader
        title={view?.name ?? "Person"}
        description={description}
        icon={view ? <PersonAvatar name={view.name} className="h-10 w-10 ring-2 ring-primary/25" /> : UserRound}
        actions={
          view ? (
            <div className="flex min-w-0 flex-wrap gap-2">
              <HrPersonExitLink userId={userId} />
              <HrExportRecordMenu userId={userId} />
            </div>
          ) : undefined
        }
      />
      <div>
        <Link to="/app/people" className="focus-ring inline-flex min-h-[44px] items-center rounded text-sm font-medium text-primary hover:underline">
          Back to People directory
        </Link>
      </div>
      {profile.isLoading && (
        <div className="grid gap-3" aria-busy="true" aria-label="Loading HR profile">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      )}
      {missing && (
        <p role="alert" className="rounded-lg border border-border p-4 text-sm">
          {HR_PERSON_NOT_FOUND_TEXT}
        </p>
      )}
      {profile.isError && !missing && (
        <div role="alert" className="grid min-w-0 gap-3 rounded-lg border border-destructive/40 p-4">
          <p className="text-sm text-destructive">{serverMessage(profile.error, "Could not load this HR profile.")}</p>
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
          <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_20rem]">
            <div className="min-w-0">
              <HrProfileTabs userId={userId} view={view} mode="hr" />
            </div>
            <div className="grid min-w-0 gap-4">
              <HrSubjectChanges userId={userId} />
              <HrPersonChecklists userId={userId} name={view.name} />
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * My profile in the HR profile layout: the same header, identity chips, tabs and completeness card as the person page
 * (PeoplePerson.tsx), in mode "self". No permission gate (S8): everyone has an HR record. What may be edited or
 * requested still comes from view.can (the server decides); nothing here widens it.
 * `account` (the photo, contact, password, MFA, sessions and appearance cards from Profile.tsx) becomes an Account tab.
 * /app/profile/hr is an old address (notifications, emails, banners): it forwards here with its ?tab= intact.
 */
import { useQuery } from "@tanstack/react-query";
import { UserRound } from "lucide-react";
import type { ReactNode } from "react";
import { Navigate, useLocation } from "react-router";
import { PersonAvatar } from "../components/attendance/attendance-ui";
import { MyPlanCard } from "../components/joining/MyPlanCard";
import { HrDownloadMyDataMenu } from "../components/people/HrDownloadMyDataMenu";
import { HrIdentityStrip } from "../components/people/HrIdentityStrip";
import { HrMyChecklistsCard } from "../components/people/HrMyChecklistsCard";
import { HrMyExitCard } from "../components/people/HrMyExitCard";
import { HrMyPayrollCard } from "../components/people/HrMyPayrollCard";
import { HrMyTeamTab } from "../components/people/HrMyTeamTab";
import { HrProfileCompleteness } from "../components/people/HrProfileCompleteness";
import { HrProfileTabs } from "../components/people/HrProfileTabs";
import { HrSubjectChanges } from "../components/people/HrSubjectChanges";
import { HrPageHeader } from "../components/people/ui";
import { Alert, AlertDescription } from "../components/ui/alert";
import { MyLeavingCard } from "../components/exit-work/MyLeavingCard";
import { Button } from "../components/ui/button";
import { Skeleton } from "../components/ui/skeleton";
import { HR_MODULE_OFF_BANNER } from "../lib/hr-profile";
import { serverMessage } from "../lib/payroll";
import { runInBackground } from "../lib/run-in-background";
import { hrProfileApi, hrProfileKey } from "../services/hr-api";
import { useAuthStore } from "../store/auth";

/** /app/profile/hr → /app/profile, keeping ?tab= so old deep links (documents, policies) still land on their tab. */
export function MyHrProfileRedirect() {
  const { search } = useLocation();
  return <Navigate to={`/app/profile${search}`} replace />;
}

export function MyHrProfilePage({ account }: Readonly<{ account?: ReactNode }>) {
  const profile = useQuery({ queryKey: hrProfileKey("me"), queryFn: () => hrProfileApi.get("me"), retry: false });
  const avatarUrl = useAuthStore((s) => s.user?.avatarUrl ?? null);
  const view = profile.data;
  const description = view ? [view.workEmail, view.employeeCode].filter(Boolean).join(" · ") : "Your HR record. Some details need HR's approval before they change.";
  const extraTabs = [{ id: "team", label: "Team", content: <HrMyTeamTab /> }, ...(account ? [{ id: "account", label: "Account", content: account }] : [])];
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader
        title={view?.name ?? "My profile"}
        description={description}
        icon={view ? <PersonAvatar name={view.name} avatarUrl={avatarUrl} className="h-10 w-10 ring-2 ring-primary/25" /> : UserRound}
        actions={<HrDownloadMyDataMenu />}
      />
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
      {/* The account settings never depend on the HR record: keep them reachable when it will not load. */}
      {profile.isError && account}
      {view && (
        <>
          {!view.moduleEnabled && (
            <Alert>
              <AlertDescription>{HR_MODULE_OFF_BANNER}</AlertDescription>
            </Alert>
          )}
          <HrIdentityStrip designation={view.designation} department={view.department} joinDate={view.joinDate} accountType={view.accountType} />
          <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_20rem]">
            <div className="min-w-0">
              <HrProfileTabs userId="me" view={view} mode="self" extraTabs={extraTabs} />
            </div>
            <div className="grid min-w-0 gap-4">
              <HrProfileCompleteness view={view} />
              <HrMyChecklistsCard />
              <MyPlanCard />
              <HrSubjectChanges userId="me" />
              <HrMyPayrollCard />
            </div>
          </div>
          {/* Account actions sit at the foot: resigning is rare and must not be the first thing on the page. */}
          <MyLeavingCard />
          <HrMyExitCard />
        </>
      )}
    </div>
  );
}

/**
 * WHAT: the People (HR) pages: directory, probation, approvals, documents and templates. Routes and gates live in App.tsx and
 * the sidebar entries in components/Sidebar.tsx. HR settings are in Workspace settings only.
 */
import { ClipboardCheck, FileCheck2, FileCog, FileText, UserCheck, Users } from "lucide-react";
import { Link, Navigate, useSearchParams } from "react-router";
import { ProbationAdminView } from "../components/attendance/Probation";
import { useHrStatus, useProbationEnabled } from "../components/attendance/WorkFromHome";
import { EmptyState } from "../components/ui/empty-state";
import { Skeleton } from "../components/ui/skeleton";
import { canManageProbation } from "../lib/attendance-analytics";
import { TEAM_VIEW_ROLES } from "../lib/attendance-team";
import { usePhoneFrame } from "../lib/phone-look";
import { useAuthStore } from "../store/auth";
import { HrDirectory } from "../components/people/HrDirectory";
import { HrPageHeader, HrTabsList } from "../components/people/ui";
import { HrApprovalsInbox } from "../components/people/HrApprovalsInbox";
import { HrDocumentExpiring } from "../components/people/HrDocumentExpiring";
import { HrDocumentStorageMeter } from "../components/people/HrDocumentStorageMeter";
import { Tabs, TabsContent, TabsTrigger } from "../components/ui/tabs";
import { HrDocumentQueue } from "../components/people/HrDocumentQueue";
import { HrChecklistTemplates } from "../components/people/HrChecklistTemplates";
import { HrDocumentTypes } from "../components/people/HrDocumentTypes";

export function PeopleDirectoryPage() {
  const user = useAuthStore((s) => s.user);
  const probationOn = useProbationEnabled();
  const phone = usePhoneFrame();
  // R8: HR reaches the probation view from here too, so a workspace without the Attendance nav still can.
  const showProbation = probationOn && Boolean(user) && canManageProbation({ role: user?.role ?? "", permissions: user?.permissions ?? [] });
  // On a phone the list brings its own head. One tree for both widths, so that what was typed stays.
  return (
    <div className="grid min-w-0 gap-5">
      {!phone && <HrPageHeader
        title="People directory"
        icon={Users}
        description="Everyone's HR record. Open a person to see or update their profile."
        actions={showProbation ? <Link to="/app/people/probation" className="focus-ring inline-flex min-h-[44px] items-center rounded-md px-1 text-sm font-medium text-primary underline-offset-4 hover:underline">Probation reviews and confirmations</Link> : undefined}
      />}
      <HrDirectory showProbation={showProbation} />
    </div>
  );
}

/** Who sees it is the old Attendance > Organisation > Probation rule: tracking on, and an admin or hr:manage. */
export function PeopleProbationPage() {
  const user = useAuthStore((s) => s.user);
  const status = useHrStatus();
  const mayManage = Boolean(user) && canManageProbation({ role: user?.role ?? "", permissions: user?.permissions ?? [] });
  // Probation notices link here for everybody who gets one. A manager's reviews are in My team, so take them there.
  if (user && !mayManage && TEAM_VIEW_ROLES.has(user.role)) return <Navigate to="/app/team#probation-reviews" replace />;
  let body = <ProbationAdminView />;
  if (status.isLoading) body = <Skeleton className="h-64 w-full" />;
  else if (!mayManage) {
    body = (
      <EmptyState
        icon={UserCheck}
        title="This page is for HR and admins"
        description="Ask HR if you need to know about a probation."
      />
    );
  } else if (!status.data?.probationEnabled) {
    body = <EmptyState icon={UserCheck} title="Probation tracking is off" description="A super admin or an HR Admin switches it on in Workspace settings, People (HR)." />;
  }
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="Probation" icon={UserCheck} description="Who is on probation, when it ends, and confirming or extending it." />
      {body}
    </div>
  );
}

export function PeopleApprovalsPage() {
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="HR approvals" icon={ClipboardCheck} description="Sensitive HR changes wait here until a second person approves them. Nobody approves their own request." />
      <HrApprovalsInbox />
    </div>
  );
}

export function PeopleDocumentsPage() {
  const [params, setParams] = useSearchParams();
  const view = params.get("view") === "expiring" ? "expiring" : "waiting";
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="HR documents" icon={FileText} description="Documents waiting for HR to check them, and documents that expire soon." />
      <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_17rem]">
      <div className="min-w-0 lg:order-last">
        <HrDocumentStorageMeter />
      </div>
      <Tabs value={view} onValueChange={(v) => {
          const next = new URLSearchParams(params);
          if (v === "expiring") next.set("view", "expiring");
          else next.delete("view");
          setParams(next, { replace: true });
        }} className="grid min-w-0 gap-4">
        <HrTabsList className="h-auto w-full flex-wrap justify-start sm:w-fit">
          <TabsTrigger value="waiting" className="min-h-[44px]">Waiting to be checked</TabsTrigger>
          <TabsTrigger value="expiring" className="min-h-[44px]">Expiring</TabsTrigger>
        </HrTabsList>
        <TabsContent value="waiting" className="mt-0">
          <HrDocumentQueue />
        </TabsContent>
        <TabsContent value="expiring" className="mt-0">
          <HrDocumentExpiring />
        </TabsContent>
      </Tabs>
      </div>
    </div>
  );
}

export function PeopleDocumentTypesPage() {
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="Document types" icon={FileCog} description="The documents people keep on their HR record. Restricted types open only for HR with the documents permission." />
      <HrDocumentTypes />
    </div>
  );
}

export function PeopleTemplatesPage() {
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="HR templates" icon={FileCheck2} description="Checklists HR starts for a person. Editing a template never changes checklists already started." />
      <HrChecklistTemplates />
    </div>
  );
}

/**
 * WHAT: the People (HR) pages. The directory mounts HrDirectory; settings mounts the real HrmsSettingsCard. Routes and gates live in App.tsx and
 * the sidebar entries in components/Sidebar.tsx.
 */
import { ClipboardCheck, FileCheck2, FileCog, FileText, SlidersHorizontal, Users } from "lucide-react";
import { Link, useSearchParams } from "react-router";
import { useProbationEnabled } from "../components/attendance/WorkFromHome";
import { canManageProbation } from "../lib/attendance-analytics";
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
import { HrmsSettingsCard } from "./settings/HrmsSettingsCard";

export function PeopleDirectoryPage() {
  const user = useAuthStore((s) => s.user);
  const probationOn = useProbationEnabled();
  // R8: HR reaches the probation view from here too, so a workspace without the Attendance nav still can.
  const showProbation = probationOn && Boolean(user) && canManageProbation({ role: user?.role ?? "", permissions: user?.permissions ?? [] });
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader
        title="People directory"
        icon={Users}
        description="Everyone's HR record. Open a person to see or update their profile."
        actions={showProbation ? <Link to="/app/attendance/org?view=probation" className="focus-ring inline-flex min-h-[44px] items-center rounded-md px-1 text-sm font-medium text-primary underline-offset-4 hover:underline">Probation reviews and confirmations</Link> : undefined}
      />
      <HrDirectory />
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

export function PeopleSettingsPage() {
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="HR settings" icon={SlidersHorizontal} description="Switch People (HR) modules on and set the HR policies for this workspace." />
      <HrmsSettingsCard readOnly={false} />
    </div>
  );
}

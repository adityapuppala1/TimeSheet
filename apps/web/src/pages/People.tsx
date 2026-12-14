/**
 * WHAT: the People (HR) pages. Templates is an honest placeholder for now
 * (no sample data); the directory mounts HrDirectory; settings mounts the real HrmsSettingsCard. Routes and gates live in App.tsx and
 * the sidebar entries in components/Sidebar.tsx.
 */
import { ClipboardCheck, FileCheck2, FileCog, FileText, SlidersHorizontal, Users } from "lucide-react";
import type { ReactNode } from "react";
import { useSearchParams } from "react-router";
import { HrDirectory } from "../components/people/HrDirectory";
import { HrApprovalsInbox } from "../components/people/HrApprovalsInbox";
import { HrDocumentExpiring } from "../components/people/HrDocumentExpiring";
import { HrDocumentStorageMeter } from "../components/people/HrDocumentStorageMeter";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs";
import { HrDocumentQueue } from "../components/people/HrDocumentQueue";
import { HrDocumentTypes } from "../components/people/HrDocumentTypes";
import { PageHeader } from "../components/PageHeader";
import { Card, CardContent } from "../components/ui/card";
import { HrmsSettingsCard } from "./settings/HrmsSettingsCard";

function ComingSoon({ title, icon, text }: Readonly<{ title: string; icon: typeof Users; text: ReactNode }>) {
  return (
    <div className="grid min-w-0 gap-5">
      <PageHeader title={title} icon={icon} />
      <Card>
        <CardContent className="p-5 text-sm leading-6 text-muted-foreground">{text}</CardContent>
      </Card>
    </div>
  );
}

export function PeopleDirectoryPage() {
  return (
    <div className="grid min-w-0 gap-5">
      <PageHeader title="People directory" icon={Users} description="Everyone's HR record. Open a person to see or update their profile." />
      <HrDirectory />
    </div>
  );
}

export function PeopleApprovalsPage() {
  return (
    <div className="grid min-w-0 gap-5">
      <PageHeader title="HR approvals" icon={ClipboardCheck} description="Sensitive HR changes wait here until a second person approves them. Nobody approves their own request." />
      <HrApprovalsInbox />
    </div>
  );
}

export function PeopleDocumentsPage() {
  const [params, setParams] = useSearchParams();
  const view = params.get("view") === "expiring" ? "expiring" : "waiting";
  return (
    <div className="grid min-w-0 gap-5">
      <PageHeader title="HR documents" icon={FileText} description="Documents waiting for HR to check them, and documents that expire soon." />
      <HrDocumentStorageMeter />
      <Tabs value={view} onValueChange={(v) => {
          const next = new URLSearchParams(params);
          if (v === "expiring") next.set("view", "expiring");
          else next.delete("view");
          setParams(next, { replace: true });
        }} className="grid min-w-0 gap-4">
        <TabsList className="h-auto w-full flex-wrap justify-start sm:w-fit">
          <TabsTrigger value="waiting" className="min-h-[44px]">Waiting to be checked</TabsTrigger>
          <TabsTrigger value="expiring" className="min-h-[44px]">Expiring</TabsTrigger>
        </TabsList>
        <TabsContent value="waiting" className="mt-0">
          <HrDocumentQueue />
        </TabsContent>
        <TabsContent value="expiring" className="mt-0">
          <HrDocumentExpiring />
        </TabsContent>
      </Tabs>
    </div>
  );
}

export function PeopleDocumentTypesPage() {
  return (
    <div className="grid min-w-0 gap-5">
      <PageHeader title="Document types" icon={FileCog} description="The documents people keep on their HR record. Restricted types open only for HR with the documents permission." />
      <HrDocumentTypes />
    </div>
  );
}

export function PeopleTemplatesPage() {
  return <ComingSoon title="HR templates" icon={FileCheck2} text="Joining, exit and monthly payroll checklists that HR can edit. Coming soon." />;
}

export function PeopleSettingsPage() {
  return (
    <div className="grid min-w-0 gap-5">
      <PageHeader title="HR settings" icon={SlidersHorizontal} description="Switch People (HR) modules on and set the HR policies for this workspace." />
      <HrmsSettingsCard readOnly={false} />
    </div>
  );
}

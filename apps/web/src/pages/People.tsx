/**
 * WHAT: the People (HR) pages. Templates is an honest placeholder for now
 * (no sample data); the directory mounts HrDirectory; settings mounts the real HrmsSettingsCard. Routes and gates live in App.tsx and
 * the sidebar entries in components/Sidebar.tsx.
 */
import { ClipboardCheck, FileCheck2, FileCog, FileText, SlidersHorizontal, Users } from "lucide-react";
import type { ReactNode } from "react";
import { HrDirectory } from "../components/people/HrDirectory";
import { HrApprovalsInbox } from "../components/people/HrApprovalsInbox";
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
  return (
    <div className="grid min-w-0 gap-5">
      <PageHeader title="HR documents" icon={FileText} description="Documents waiting for HR to check them, oldest first." />
      <HrDocumentQueue />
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

/**
 * WHAT: the People (HR) pages. Directory and templates are honest placeholders for now
 * (no sample data); settings mounts the real HrmsSettingsCard. Routes and gates live in App.tsx and
 * the sidebar entries in components/Sidebar.tsx.
 */
import { ClipboardCheck, FileCheck2, SlidersHorizontal, Users } from "lucide-react";
import type { ReactNode } from "react";
import { HrApprovalsInbox } from "../components/people/HrApprovalsInbox";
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
  return <ComingSoon title="People directory" icon={Users} text="Everyone's HR record in one place: joining date, manager, documents and where they are in onboarding, probation or exit. Coming soon." />;
}

export function PeopleApprovalsPage() {
  return (
    <div className="grid min-w-0 gap-5">
      <PageHeader title="HR approvals" icon={ClipboardCheck} description="Sensitive HR changes wait here until a second person approves them. Nobody approves their own request." />
      <HrApprovalsInbox />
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

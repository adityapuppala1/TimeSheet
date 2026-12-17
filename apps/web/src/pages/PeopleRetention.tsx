/**
 * WHAT: People > Retention (hr:config). Records that have reached the end of their retention period, in three tabs.
 * Erasing cannot be undone, so every erase goes through a preview first. Routes live in App.tsx.
 */
import { Archive } from "lucide-react";
import { useSearchParams } from "react-router";
import { HrRetentionNeedsExitDate } from "../components/people/HrRetentionNeedsExitDate";
import { useAuthStore } from "../store/auth";
import { HrRetentionQueue } from "../components/people/HrRetentionQueue";
import { HrPageHeader, HrTabsList } from "../components/people/ui";
import { Tabs, TabsContent, TabsTrigger } from "../components/ui/tabs";
import { HR_RETENTION_COUNSEL_LINE, HR_RETENTION_PAGE_DESCRIPTION, HR_RETENTION_TABS } from "../lib/hr-offboarding";
import { useHrmsStatus } from "../lib/use-hrms";

type View = (typeof HR_RETENTION_TABS)[number]["value"];

export function PeopleRetentionPage() {
  const [params, setParams] = useSearchParams();
  const status = useHrmsStatus();
  const raw = params.get("view");
  const view: View = HR_RETENTION_TABS.find((t) => t.value === raw)?.value ?? "due";
  const writable = status?.enabled.core === true;
  const mayManage = useAuthStore((s) => s.user?.permissions.includes("hr:manage") ?? false);
  const canManage = writable && mayManage;
  const setView = (v: string) => {
    const next = new URLSearchParams(params);
    if (v === "due") next.delete("view");
    else next.set("view", v);
    setParams(next, { replace: true });
  };
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="Retention" icon={Archive} description={HR_RETENTION_PAGE_DESCRIPTION} />
      <p className="rounded-xl border border-border bg-muted/30 p-3 text-sm text-muted-foreground">{HR_RETENTION_COUNSEL_LINE}</p>
      {status && !writable && <p className="rounded-xl border border-border bg-muted/30 p-3 text-sm text-muted-foreground">People (HR) is switched off, so retention is read-only.</p>}
      <Tabs value={view} onValueChange={setView}>
        <HrTabsList className="h-auto w-full flex-wrap justify-start sm:w-fit">
          {HR_RETENTION_TABS.map((t) => (
            <TabsTrigger key={t.value} value={t.value} className="min-h-[44px]">
              {t.label}
            </TabsTrigger>
          ))}
        </HrTabsList>
        <TabsContent value={view}>
          <HrRetentionQueue view={view} writable={writable} />
        </TabsContent>
      </Tabs>
      <HrRetentionNeedsExitDate writable={canManage} />
    </div>
  );
}

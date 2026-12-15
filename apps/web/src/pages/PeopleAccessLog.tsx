/** WHAT: People > Data access log (hr:config + hr:view). Reads stay available with People (HR) off, so no RequireHrms. Route lives in App.tsx, before people/:userId. */
import { ShieldCheck } from "lucide-react";
import { HrAccessLog } from "../components/people/HrAccessLog";
import { PageHeader } from "../components/PageHeader";
import { ACCESS_LOG_PAGE_DESCRIPTION } from "../lib/hr-access-log";

export function PeopleAccessLogPage() {
  return (
    <div className="grid min-w-0 gap-5">
      <PageHeader title="Data access log" icon={ShieldCheck} description={ACCESS_LOG_PAGE_DESCRIPTION} />
      <HrAccessLog />
    </div>
  );
}

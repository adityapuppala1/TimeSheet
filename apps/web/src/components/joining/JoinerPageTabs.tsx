/** The joiner's page in tabs: the record, their private page, plan, letters, background check and equipment. */
import { useState, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import type { HrPreJoinerView } from "@timesheet/shared";
import { useHrmsStatus } from "../../lib/use-hrms";
import { PersonAssetsCard } from "../assets/PersonAssetsCard";
import { HrTabsList } from "../people/ui";
import { Tabs, TabsContent, TabsTrigger } from "../ui/tabs";
import { BackgroundPanel } from "./BackgroundPanel";
import { JoinerPortalPanel } from "./JoinerPortalPanel";
import { LettersPanel } from "./LettersPanel";
import { PlanPanel } from "./PlanPanel";

export function JoinerPageTabs({ joiner, overview }: Readonly<{ joiner: HrPreJoinerView; overview: ReactNode }>) {
  const status = useHrmsStatus();
  const [params, setParams] = useSearchParams();
  const onboarding = status?.entitled.onboarding === true;
  const assets = status?.entitled.assets === true;
  // After conversion the plan, letters and check belong to the account; the person page shows them.
  const open = joiner.status === "OFFERED" || joiner.status === "ACCEPTED";
  const tabs: Array<[string, string, () => ReactNode]> = [["overview", "Overview", () => overview]];
  if (onboarding) tabs.push(["portal", "Portal", () => <JoinerPortalPanel joinerId={joiner.id} />]);
  if (onboarding && open) {
    tabs.push(
      ["plan", "Plan", () => <PlanPanel subject="joiners" id={joiner.id} />],
      ["letters", "Letters", () => <LettersPanel subject="joiners" id={joiner.id} />],
      ["background", "Background check", () => <BackgroundPanel subject="joiners" id={joiner.id} />]
    );
  }
  if (assets && open) tabs.push(["assets", "Assets", () => <PersonAssetsCard subject="joiners" id={joiner.id} quiet={false} />]);
  const wanted = params.get("tab");
  const tab = tabs.some(([key]) => key === wanted) ? (wanted as string) : "overview";
  // A tab once opened stays mounted, so switching never loses what was typed.
  const [visited, setVisited] = useState<ReadonlySet<string>>(() => new Set([tab]));
  if (!visited.has(tab)) setVisited(new Set([...visited, tab]));
  if (tabs.length === 1) return <>{overview}</>;
  const choose = (next: string) => {
    const q = new URLSearchParams(params);
    q.set("tab", next);
    setParams(q, { replace: true });
  };
  return (
    <Tabs value={tab} onValueChange={choose} activationMode="manual">
      <HrTabsList className="h-auto w-full flex-wrap justify-start sm:w-fit">
        {tabs.map(([key, label]) => <TabsTrigger key={key} value={key} className="min-h-[44px]">{label}</TabsTrigger>)}
      </HrTabsList>
      {tabs.map(([key, , body]) => (
        <TabsContent key={key} value={key} forceMount hidden={key !== tab} className="min-w-0">
          {visited.has(key) && body()}
        </TabsContent>
      ))}
    </Tabs>
  );
}

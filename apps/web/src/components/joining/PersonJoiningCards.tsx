/** The joining cards on an employee's HR page: plan, letters, background check and equipment. */
import { useEffect } from "react";
import { useLocation } from "react-router";
import { useHrmsStatus } from "../../lib/use-hrms";
import { PersonAssetsCard } from "../assets/PersonAssetsCard";
import { BackgroundPanel } from "./BackgroundPanel";
import { LettersPanel } from "./LettersPanel";
import { PlanPanel } from "./PlanPanel";

export function PersonJoiningCards({ userId, name }: Readonly<{ userId: string; name: string }>) {
  const onboarding = useHrmsStatus()?.entitled.onboarding === true;
  const { hash } = useLocation();
  // A checklist link lands on #plan, #letters and so on; a SPA does not scroll there by itself.
  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView?.();
  }, [hash, onboarding]);
  return (
    <div className="grid min-w-0 grid-cols-1 items-start gap-4 xl:grid-cols-2">
      {onboarding && (
        <>
          <PlanPanel subject="people" id={userId} quiet />
          <LettersPanel subject="people" id={userId} quiet />
          <BackgroundPanel subject="people" id={userId} quiet />
        </>
      )}
      <PersonAssetsCard subject="people" id={userId} name={name} />
    </div>
  );
}

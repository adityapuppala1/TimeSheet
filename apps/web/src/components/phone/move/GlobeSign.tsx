import { cn } from "../../../lib/utils";
import { PhoneGlobe } from "../globe/PhoneGlobe";

/** The sign of pull to refresh: the small globe standing still, and an orbit that runs round it while the page is fetched. */
export function GlobeSign({ turning }: Readonly<{ turning: boolean }>) {
  return (
    <span className="relative grid size-8 place-items-center" aria-hidden="true">
      <PhoneGlobe size={24} still />
      <svg viewBox="0 0 32 32" className={cn("absolute inset-0 size-8", turning && "phone-turn")} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
        <path d="M16 2a14 14 0 0 1 14 14" />
      </svg>
    </span>
  );
}

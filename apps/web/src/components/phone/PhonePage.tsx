/**
 * WHAT: the space of a page in the phone frame: a new page slides in from the side it lies on (move/page-slide.ts), and pulling down at the
 * top loads it again (move/PullToRefresh.tsx). One element whatever the frame is, so that turning a tablet does not start the page anew.
 */
import { useRef, type ReactNode } from "react";
import { PullToRefresh } from "./move/PullToRefresh";
import { usePageSlide } from "./move/page-slide";

export { pulledAgain } from "./move/PullToRefresh";
export { comesFrom } from "./move/page-slide";

export function PhonePage({ phone, pull, className, children }: Readonly<{ phone: boolean; pull: boolean; className: string; children: ReactNode }>) {
  const ref = useRef<HTMLDivElement>(null);
  usePageSlide(ref, phone);
  return (
    <>
      {phone && pull && <PullToRefresh />}
      <div ref={ref} data-phone-page={phone ? "" : undefined} className={className}>
        {children}
      </div>
    </>
  );
}

/**
 * The HRMS UI kit. How to apply it: docs/superpowers/plans/2026-12-16-hrms-ui-reactbits.md
 *
 * Round 2 additions (pure logic in lib/hr-ui-kit.ts, styles in index.css; no new dependencies):
 *   HrStepper    <HrStepper steps={[{id,label,hint?}]} current={i} orientation="auto|vertical|horizontal" label? />
 *                An <ol>; current = index of the active step (steps.length = all done). aria-current="step" + sr-only state text.
 *   HrBorderBeam <HrBorderBeam /> as the LAST child of a `relative rounded-*` card. CSS only, hidden under
 *                prefers-reduced-motion. At most ONE per page, on the one next action.
 *   HrSheet      <HrSheet open onOpenChange title description? footer?>{body}</HrSheet>. Right panel from sm, bottom sheet
 *                below. Radix Dialog: focus trap, Escape, overlay click, return focus. Body scrolls, footer pinned.
 */
export { revealProps } from "../../../lib/hr-ui-kit";
export { HrEmptyState } from "./HrEmptyState";
export { HrBorderBeam } from "./HrBorderBeam";
export { HrPageHeader } from "./HrPageHeader";
export { HrSheet } from "./HrSheet";
export { HrSpotlightCard } from "./HrSpotlightCard";
export { HrStatTile } from "./HrStatTile";
export { HrStepper, type HrStep } from "./HrStepper";
export { HrTabsList } from "./HrTabsList";

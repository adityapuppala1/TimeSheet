/**
 * WHAT: the six-fact strip under the hero screenshot.
 *
 * WHERE EACH NUMBER COMES FROM (docs/MARKETING_PAGES.md: no traction figures, every claim maps to
 * shipped code). Four are derived, so none can drift into a lie:
 *   - capabilities  - `FEATURES.length`, passed in by Landing.tsx (the grid further down the page)
 *   - connectors    - `CONNECTOR_COUNT`, the array the connector diagram is drawn from
 *   - ways to run it - `DEPLOYMENT_MODEL_COUNT`, the models the comparison dialog renders
 *   - trial days    - `SELF_SERVE_TRIAL_DAYS` and `SELF_SERVE_TRIAL_TIER` from @timesheet/shared,
 *                     the values the signup route actually grants
 * Two are architecture facts that no constant carries, and are typed with the reason beside them:
 *   - 1 database per organization - what `OrgDatabase` in the control-plane schema provisions
 *   - $0 AI markup - AI runs on the customer's own provider key and is billed by that provider
 *                    (the pitch deck's pricing slide says the same)
 *
 * THE TRIAL FACT IS CONDITIONAL. When an operator has closed self-serve signup, "15 day free trial"
 * would be a claim about a door that is shut, so that fact is dropped rather than shown. While the
 * answer is still loading (`undefined`) it stays, matching the pricing cards.
 */
import { StatBand } from "../StatBand";
import { DEPLOYMENT_MODEL_COUNT, DEPLOYMENT_MODEL_NAMES } from "../DeploymentDialog";
import { CONNECTOR_COUNT } from "../connectors";

interface ProofStripProps {
  capabilityCount: number;
  signupOpen: boolean | undefined;
  trialDays: number;
  /** Display name of the plan the trial grants, e.g. "Team". */
  trialPlan: string;
}

export function ProofStrip({ capabilityCount, signupOpen, trialDays, trialPlan }: Readonly<ProofStripProps>) {
  const runIt = DEPLOYMENT_MODEL_NAMES.map((name, i) => (i === 0 ? name : name.charAt(0).toLowerCase() + name.slice(1))).join(", ");

  const stats = [
    { value: capabilityCount, label: "capabilities on one record" },
    { value: CONNECTOR_COUNT, label: "shipped connectors" },
    { value: 1, label: "database per organization" },
    { value: DEPLOYMENT_MODEL_COUNT, label: `ways to run it: ${runIt}` },
    ...(signupOpen === false ? [] : [{ value: trialDays, label: `day free trial of the ${trialPlan} plan` }]),
    { value: 0, prefix: "$", label: "AI markup: it runs on your key" }
  ];

  // Without the trial fact there are five: the last one takes the spare cell instead of leaving it empty.
  const columns = stats.length === 5 ? "lg:grid-cols-5 [&>*:last-child]:col-span-2 lg:[&>*:last-child]:col-span-1" : "lg:grid-cols-6";
  return (
    <StatBand
      stats={stats}
      className={`grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-border bg-border sm:grid-cols-3 ${columns}`}
    />
  );
}

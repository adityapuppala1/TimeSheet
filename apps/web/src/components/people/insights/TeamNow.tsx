/**
 * "Your team now" with the My approvals total. The inboxes are asked only once the insights routes answer, so nothing
 * extra is requested while they do not.
 */
import { useInsightsThere } from "../../../lib/hr-insights-api";
import { useApprovalSources } from "../../useApprovalSources";
import { TeamNowCard } from "./PersonalCards";

const NOTHING = () => {};
const NO_ACTIONS = () => ({ approve: NOTHING, reject: NOTHING });
const NO_TIMESHEETS = { requestApprove: NOTHING, requestReject: NOTHING };

function Counted() {
  const { sources } = useApprovalSources(NO_ACTIONS, NO_TIMESHEETS);
  // A total that is still loading, or that failed, is not shown rather than shown short.
  const whole = sources.every((s) => !s.loading && !s.error);
  return <TeamNowCard waiting={whole ? sources.reduce((n, s) => n + s.total, 0) : undefined} />;
}

export function TeamNow() {
  return useInsightsThere() ? <Counted /> : null;
}

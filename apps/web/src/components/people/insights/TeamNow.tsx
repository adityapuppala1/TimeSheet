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

function Counted({ noWaiting }: Readonly<{ noWaiting?: boolean }>) {
  const { sources } = useApprovalSources(NO_ACTIONS, NO_TIMESHEETS);
  // A total that is still loading, or that failed, is not shown rather than shown short.
  const whole = !noWaiting && sources.every((s) => !s.loading && !s.error);
  return <TeamNowCard waiting={whole ? sources.reduce((n, s) => n + s.total, 0) : undefined} />;
}

/** `noWaiting`: the page says the number itself. */
export function TeamNow({ noWaiting }: Readonly<{ noWaiting?: boolean }>) {
  return useInsightsThere() ? <Counted noWaiting={noWaiting} /> : null;
}

import type { HrPublicJoining } from "@timesheet/shared";

export interface PortalProps {
  token: string;
  data: HrPublicJoining;
  /** The answer of a write is the whole page again. */
  set: (next: HrPublicJoining) => void;
  reload: () => Promise<unknown>;
}

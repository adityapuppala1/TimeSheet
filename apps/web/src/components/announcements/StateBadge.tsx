import { HR_ANNOUNCEMENT_STATE_LABELS, type HrAnnouncementState } from "@timesheet/shared";
import { Badge } from "../ui/badge";

const TONES = { DRAFT: "secondary", SCHEDULED: "info", LIVE: "success", ENDED: "muted", WITHDRAWN: "muted" } as const;
export const StateBadge = ({ state }: Readonly<{ state: HrAnnouncementState }>) => <Badge variant={TONES[state]}>{HR_ANNOUNCEMENT_STATE_LABELS[state]}</Badge>;

import { HR_SURVEY_STATE_LABELS, type HrSurveyState } from "@timesheet/shared";
import { Badge } from "../ui/badge";

const TONES = { DRAFT: "secondary", SCHEDULED: "info", OPEN: "success", CLOSED: "muted" } as const;
export const SurveyStateBadge = ({ state }: Readonly<{ state: HrSurveyState }>) => <Badge variant={TONES[state]}>{HR_SURVEY_STATE_LABELS[state]}</Badge>;

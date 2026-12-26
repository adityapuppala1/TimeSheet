/** Parts of the training pages: the state in words, the course line, and the certificate behind a button. */
import { ExternalLink } from "lucide-react";
import { HR_TRAINING_STATE_LABELS, type HrTrainingRecordView, type HrTrainingState } from "@timesheet/shared";
import { TRAINING_TONES } from "../../lib/hr-training";
import { hrTrainingApi } from "../../services/hr-training-api";
import { SupportFiles } from "../support/support-ui";
import { Badge } from "../ui/badge";

export const TrainingStateBadge = ({ state }: Readonly<{ state: HrTrainingState }>) => <Badge variant={TRAINING_TONES[state]}>{HR_TRAINING_STATE_LABELS[state]}</Badge>;

export function CourseLink({ link }: Readonly<{ link: string }>) {
  if (!link) return null;
  return (
    <a href={link} target="_blank" rel="noopener noreferrer" className="focus-ring inline-flex min-h-[44px] items-center gap-1.5 justify-self-start rounded text-sm font-medium text-primary hover:underline">
      Open the course<ExternalLink className="h-4 w-4" aria-hidden="true" /><span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}
export const Certificate = ({ r }: Readonly<{ r: HrTrainingRecordView }>) => (r.certificate ? <SupportFiles files={[r.certificate]} load={hrTrainingApi.certificate} /> : null);

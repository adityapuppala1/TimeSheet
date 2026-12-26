/** Said before the first question: whether anybody can see who wrote what. A mark and words, not colour alone. */
import { ShieldCheck, UserRound } from "lucide-react";
import { HR_SURVEY_ANONYMOUS_PROMISE, HR_SURVEY_NAMED_WARNING } from "@timesheet/shared";
import { Badge } from "../ui/badge";

export function SurveyPromise({ anonymous }: Readonly<{ anonymous: boolean }>) {
  const Icon = anonymous ? ShieldCheck : UserRound;
  return (
    <p className={`flex min-w-0 items-start gap-2 rounded-lg border p-3 text-sm ${anonymous ? "border-success/40 bg-success/5" : "border-warning/50 bg-warning/10"}`}>
      <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${anonymous ? "text-success" : "text-warning"}`} aria-hidden="true" />
      <span className="min-w-0 break-words">{anonymous ? HR_SURVEY_ANONYMOUS_PROMISE : HR_SURVEY_NAMED_WARNING}</span>
    </p>
  );
}
export const PromiseBadge = ({ anonymous }: Readonly<{ anonymous: boolean }>) => <Badge variant={anonymous ? "outline" : "warning"}>{anonymous ? "Anonymous" : "With names"}</Badge>;

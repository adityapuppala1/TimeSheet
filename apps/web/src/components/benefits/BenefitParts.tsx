/** Parts both sides of the benefits pages use: the state in words, the amounts, the files, how to claim. */
import { ExternalLink } from "lucide-react";
import { HR_BENEFIT_STATUS_LABELS, type HrBenefitFileView, type HrBenefitPlanInfo, type HrBenefitStatus } from "@timesheet/shared";
import { BENEFIT_TONES } from "../../lib/hr-benefits";
import { hrBenefitsApi } from "../../services/hr-benefits-api";
import { PlainText } from "../announcements/PlainText";
import { SupportFiles } from "../support/support-ui";
import { Badge } from "../ui/badge";

export const BenefitStatusBadge = ({ status }: Readonly<{ status: HrBenefitStatus }>) => <Badge variant={BENEFIT_TONES[status]}>{HR_BENEFIT_STATUS_LABELS[status]}</Badge>;

export function BenefitFiles({ files, label }: Readonly<{ files: ReadonlyArray<Pick<HrBenefitFileView, "id" | "name">>; label: string }>) {
  if (files.length === 0) return null;
  return (
    <div role="group" aria-label={label} className="grid min-w-0 gap-1">
      <p className="text-xs text-muted-foreground">{label}</p>
      <SupportFiles files={files.map((f) => ({ mime: "", sizeBytes: 0, ...f }))} load={hrBenefitsApi.file} />
    </div>
  );
}

/** What a plan is and how to claim, folded away until asked for. */
export function PlanAbout({ plan }: Readonly<{ plan: HrBenefitPlanInfo }>) {
  const facts = [plan.insurer && `Insurer: ${plan.insurer}`, plan.policyNumber && `Policy number: ${plan.policyNumber}`].filter(Boolean);
  return (
    <details className="min-w-0 rounded-lg border border-border px-3">
      <summary className="focus-ring flex min-h-[44px] cursor-pointer items-center rounded text-sm font-medium">About this plan and how to claim</summary>
      <div className="grid min-w-0 gap-2 pb-3">
        {facts.length > 0 && <p className="break-words text-sm text-muted-foreground">{facts.join(" · ")}</p>}
        {plan.summary && <PlainText text={plan.summary} />}
        {plan.claimHelp && <PlainText text={plan.claimHelp} />}
        {plan.claimPhone && <p className="text-sm">Claims phone: <a className="focus-ring inline-flex min-h-[44px] items-center rounded text-primary hover:underline" href={`tel:${plan.claimPhone.replace(/[^+\d]/g, "")}`}>{plan.claimPhone}</a></p>}
        {plan.claimLink && (
          <a href={plan.claimLink} target="_blank" rel="noopener noreferrer" className="focus-ring inline-flex min-h-[44px] items-center gap-1.5 justify-self-start rounded text-sm font-medium text-primary hover:underline">
            Claim online<ExternalLink className="h-4 w-4" aria-hidden="true" /><span className="sr-only">(opens in a new tab)</span>
          </a>
        )}
        <BenefitFiles files={plan.files} label="Documents" />
        {!plan.claimHelp && !plan.claimPhone && !plan.claimLink && <p className="text-sm text-muted-foreground">Ask HR how to claim.</p>}
      </div>
    </details>
  );
}

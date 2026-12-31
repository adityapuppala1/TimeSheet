/** The HR dashboard on a phone: what needs HR today on the dark head, the figures, then the lists. */
import { hrInsightFactText, type HrInsightDashboard, type HrInsightFact } from "@timesheet/shared";
import { Link } from "react-router";
import type { ReactNode } from "react";
import { DashboardTiles } from "../../people/insights/DashboardCards";
import { longDay } from "../../people/insights/logic";
import { Button } from "../../ui/button";
import { Figures, PhoneHero, PhoneSection } from "../kit";
import { failedLine, figuresOf, headline } from "./dashboard-words";
import "./people.css";

const ACTION: Partial<Record<HrInsightFact["code"], string>> = { DOCUMENTS_TO_CHECK: "Check", PROBATION_DUE: "Review" };

export function PhoneDashboardTop({ d, onRetry, tools }: Readonly<{ d: HrInsightDashboard | undefined; onRetry: () => void; tools: ReactNode }>) {
  const figures = d ? figuresOf(d) : null;
  const says = d ? headline(d) : null;
  return (
    <>
      <PhoneHero title="HR dashboard" text={d?.period.label}>
        {says && <p className="ph-hero-big">{says.big}</p>}
        {says?.note && <p>{says.note}</p>}
      </PhoneHero>
      <div className="flex min-w-0 flex-wrap gap-2">{tools}</div>
      {figures && (
        <Figures of={figures.map((f) => ({ label: f.label, to: f.to, value: f.value, hint: f.hint ?? undefined }))} />
      )}
      {d && !figures && <DashboardTiles d={d} onRetry={onRetry} />}
    </>
  );
}

export function PhoneAttention({ d, onRetry, onRemind }: Readonly<{ d: HrInsightDashboard; onRetry: () => void; onRemind?: (fact: HrInsightFact) => void }>) {
  return (
    <PhoneSection title="Needs attention">
      {d.attention.length === 0 && d.attentionFailed.length === 0 && <p className="text-sm text-muted-foreground">Nothing needs attention.</p>}
      {d.attention.length > 0 && (
        <ul className="ph-facts">
          {d.attention.map((f) => (
            <li key={f.code} className="ph-act">
              <p className="phone-item-title">{hrInsightFactText(f)}</p>
              {f.due && <p className="phone-item-text">{`Next due ${longDay(f.due)}`}</p>}
              <div>
                {onRemind && f.canRemind && <Button variant="ghost" aria-label={`Remind: ${hrInsightFactText(f)}`} onClick={() => onRemind(f)}>Remind</Button>}
                <Button asChild variant="outline">
                  <Link to={f.link} aria-label={`${ACTION[f.code] ?? "Open"}: ${hrInsightFactText(f)}`}>{ACTION[f.code] ?? "Open"}</Link>
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {d.attentionFailed.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="alert" className="text-sm text-muted-foreground">{failedLine(d.attentionFailed)}</p>
          <Button variant="outline" onClick={onRetry}>Try again</Button>
        </div>
      )}
    </PhoneSection>
  );
}

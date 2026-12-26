/** The joiner's page, in the order of the approved mockup: welcome, progress, steps, photo warnings, questions, first week. */
import { CircleCheck, Circle, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { HR_PHOTO_HINT_TEXT, hrPortalProgress, type HrPortalStep } from "@timesheet/shared";
import { dayAndMonth, dayWithWeekday, leftToDo, mainStepKey, stepButton, stepLine, weekdayName } from "../../../lib/hr-joining";
import { HR_CARD_CLASS } from "../../people/hr-org-ui";
import { revealProps } from "../../people/ui";
import { Button } from "../../ui/button";
import { AskCard } from "./AskCard";
import { CannotJoin } from "./CannotJoin";
import { DetailsStep } from "./DetailsStep";
import { DocumentStep } from "./DocumentStep";
import { PoliciesStep } from "./PoliciesStep";
import type { PortalProps } from "./portal-props";

export function PortalBody(props: Readonly<PortalProps>) {
  const { data } = props;
  const { done, total } = hrPortalProgress(data.steps);
  const percent = total === 0 ? 100 : Math.round((done / total) * 100);
  return (
    <>
      <div {...revealProps(0, "grid min-w-0 gap-1")}>
        <h1 className="break-words text-2xl font-bold">{`Welcome, ${data.firstName}`}</h1>
        <p className="text-sm text-muted-foreground">{`You join on ${dayWithWeekday(data.joiningDate)}. ${leftToDo(total - done)}`}</p>
      </div>
      <div {...revealProps(1, "grid min-w-0 gap-1.5")}>
        <div className="flex items-center justify-between gap-2 text-sm">
          <b>{`${done} of ${total} done`}</b>
          <span className="text-muted-foreground">{`${percent}%`}</span>
        </div>
        <div role="progressbar" aria-label="Steps done" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="h-2 overflow-hidden rounded-full bg-muted">
          <div className="h-full rounded-full bg-primary" style={{ width: `${percent}%` }} />
        </div>
      </div>
      <div {...revealProps(2, "min-w-0")}>
        <Steps {...props} />
      </div>
      <PhotoWarnings data={data} />
      <AskCard {...props} />
      <FirstWeek data={data} />
      <Office data={data} />
      <CannotJoin {...props} />
      <p className="text-center text-xs text-muted-foreground">{`This link works until ${dayAndMonth(data.linkExpiresOn)}. Keep it to yourself.`}</p>
    </>
  );
}

function StepForm({ step, ...props }: Readonly<PortalProps & { step: HrPortalStep }>) {
  if (step.kind === "DOCUMENT") {
    const doc = props.data.documents.find((d) => d.typeId === step.key);
    return doc ? <DocumentStep {...props} doc={doc} /> : null;
  }
  if (step.kind === "POLICIES") return <PoliciesStep {...props} />;
  if (step.kind === "OFFER") return null;
  return <DetailsStep {...props} group={step.kind} />;
}

function Steps(props: Readonly<PortalProps>) {
  const { data } = props;
  const [open, setOpen] = useState<string | null>(null);
  // A form once opened stays mounted, so closing it never loses what was typed.
  const [visited, setVisited] = useState<ReadonlySet<string>>(new Set());
  const main = mainStepKey(data.steps);
  const toggle = (key: string) => {
    setVisited(new Set([...visited, key]));
    setOpen(open === key ? null : key);
  };
  return (
    <section aria-label="Your steps" className="min-w-0 rounded-xl border border-border bg-card shadow-xs">
      <ul className="divide-y divide-border">
        {data.steps.map((step) => {
          const label = stepButton(step);
          const finished = step.state === "DONE" || step.state === "CHECKING";
          const Icon = finished ? CircleCheck : Circle;
          return (
            <li key={step.key} className="min-w-0 px-3 py-2">
              <div className="flex min-h-[44px] min-w-0 items-center gap-3">
                <Icon className={`h-5 w-5 shrink-0 ${finished ? "text-success" : "text-muted-foreground"}`} aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm font-semibold">{step.title}</p>
                  <p className={`break-words text-xs ${step.state === "AGAIN" ? "text-destructive" : "text-muted-foreground"}`}>{stepLine(step, data.policies)}</p>
                </div>
                {label && (
                  <Button variant={step.key === main ? "default" : "outline"} className="min-h-[44px] shrink-0" aria-expanded={open === step.key} aria-label={`${label}: ${step.title}`} onClick={() => toggle(step.key)}>
                    {open === step.key ? "Close" : label}
                  </Button>
                )}
              </div>
              {visited.has(step.key) && (
                <div hidden={open !== step.key} className="min-w-0 pb-2 pt-3">
                  <StepForm {...props} step={step} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function PhotoWarnings({ data }: Readonly<Pick<PortalProps, "data">>) {
  const warned = data.documents.filter((d) => (d.file?.hints.length ?? 0) > 0);
  return (
    <>
      {warned.map((d) => (
        <div key={d.typeId} role="status" className="flex items-start gap-2 rounded-xl border border-warning/40 bg-warning/10 p-3 text-sm">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <b className="break-words">{`${d.title}: check your photo.`}</b>
            {d.file?.hints.map((h) => <p key={h}>{HR_PHOTO_HINT_TEXT[h]}</p>)}
          </div>
        </div>
      ))}
    </>
  );
}

function FirstWeek({ data }: Readonly<Pick<PortalProps, "data">>) {
  const people = [data.managerName && `Your manager: ${data.managerName}`, data.buddyName && `Your buddy: ${data.buddyName}`].filter(Boolean).join(" · ");
  if (data.firstWeek.length === 0 && !people) return null;
  return (
    <section aria-label="Your first week" className={HR_CARD_CLASS}>
      <h2 className="text-base font-semibold">Your first week</h2>
      {people && <p className="break-words text-xs text-muted-foreground">{people}</p>}
      <ol className="grid gap-3 border-l-2 border-primary/20 pl-3">
        {data.firstWeek.map((item) => (
          <li key={item.id} className="min-w-0 text-sm">
            <b>{weekdayName(item.date)}</b>
            <p className="break-words text-muted-foreground">{item.withPerson ? `${item.title}, with ${item.withPerson}` : item.title}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Office({ data }: Readonly<Pick<PortalProps, "data">>) {
  const office = data.office;
  if (!office) return null;
  const rows = [
    ["Where", [office.name, office.address].filter(Boolean).join("\n")],
    ["Office hours", office.hours],
    ["Bring with you", office.bring],
    ["Contact", office.contact]
  ].filter(([, value]) => value !== "");
  if (rows.length === 0) return null;
  return (
    <section aria-label="Your first day" className={HR_CARD_CLASS}>
      <h2 className="text-base font-semibold">Your first day</h2>
      <dl className="grid min-w-0 gap-2">
        {rows.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="whitespace-pre-line break-words text-sm">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

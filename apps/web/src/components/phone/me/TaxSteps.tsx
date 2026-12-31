/**
 * The parts of "My tax" in their order. On a computer they stand one under the other. In the phone design the declaration is four
 * steps; a step that is not open is only hidden, so nothing typed or chosen in it is lost. The notes above stay on every step.
 */
import { Fragment, useState, type ReactNode } from "react";
import { usePhoneFrame } from "../../../lib/phone-look";
import { Button } from "../../ui/button";
import { Chips, PhoneFoot } from "../kit";
import "./me.css";

const STEPS = ["regime", "claims", "employer", "tax"] as const;
type Step = (typeof STEPS)[number];
const NAMES: Record<Step, string> = { regime: "Regime", claims: "Claims", employer: "Earlier job", tax: "Tax so far" };

export interface TaxParts {
  top: ReactNode;
  regime: ReactNode;
  soFar: ReactNode;
  compare: ReactNode;
  claims: ReactNode;
  employers: ReactNode;
  dialogs: ReactNode;
}

function StepHead({ step, onStep }: Readonly<{ step: Step; onStep: (step: Step) => void }>) {
  const at = STEPS.indexOf(step);
  return (
    <>
      <div className="pm-step-bar" aria-hidden="true">
        <i style={{ width: `${((at + 1) / STEPS.length) * 100}%` }} />
      </div>
      <Chips label="Step of your declaration" value={step} onChange={onStep} options={STEPS.map((s) => ({ value: s, label: NAMES[s] }))} />
      <p className="text-sm text-muted-foreground" aria-live="polite">{`Step ${at + 1} of ${STEPS.length}: ${NAMES[step]}`}</p>
    </>
  );
}

function StepFoot({ step, onStep }: Readonly<{ step: Step; onStep: (step: Step) => void }>) {
  const at = STEPS.indexOf(step);
  return (
    <PhoneFoot>
      {at > 0 && <Button variant="outline" onClick={() => onStep(STEPS[at - 1])}>Back</Button>}
      {at < STEPS.length - 1 && <Button onClick={() => onStep(STEPS[at + 1])}>{`Next: ${NAMES[STEPS[at + 1]].toLowerCase()}`}</Button>}
    </PhoneFoot>
  );
}

/** The keys keep the notes above and an open sheet, with what was typed in it, when the phone is turned past the phone's widths. */
export function TaxLayout({ top, regime, soFar, compare, claims, employers, dialogs }: Readonly<TaxParts>) {
  const phone = usePhoneFrame();
  const [step, setStep] = useState<Step>("regime");
  const go = (next: Step) => {
    setStep(next);
    window.scrollTo({ top: 0 });
  };
  const head = <Fragment key="top">{top}</Fragment>;
  const foot = <Fragment key="dialogs">{dialogs}</Fragment>;
  if (!phone) {
    const all = [regime, soFar, compare, claims, employers].map((part, i) => <Fragment key={i}>{part}</Fragment>);
    return [head, ...all, foot];
  }
  // The comparison is only on the page while it can be seen: each of its answers is recorded as an opening.
  const content: Record<Step, ReactNode> = { regime, claims, employer: employers, tax: <>{soFar}{step === "tax" && compare}</> };
  return [
    head,
    <StepHead key="head" step={step} onStep={go} />,
    ...STEPS.map((s) => (
      <div key={s} className="grid min-w-0 gap-4" hidden={s !== step}>
        {content[s]}
      </div>
    )),
    foot,
    <StepFoot key="foot" step={step} onStep={go} />
  ];
}

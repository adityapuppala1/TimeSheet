/** Choosing or declining, in short steps. Nothing is sent before the summary. */
import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { HR_BENEFIT_LEVEL_LABELS, HR_BENEFIT_NOMINEE_RELATION_LABELS, HR_BENEFIT_PRIVACY_NOTE, HR_BENEFIT_RELATION_LABELS, type HrBenefitLevel, type HrBenefitOccasionView, type HrBenefitOffer, type HrBenefitPlanInfo, type HrMyBenefits } from "@timesheet/shared";
import { STEP_LABELS, amountRows, choiceInput, choosableMembers, laterFor, lowestCost, occasionKey, offeredLevels, peopleProblem, slotGroups, startFrom, stepsFor, waitingFor, type ChoiceDraft, type ChoiceStep } from "../../lib/hr-benefits";
import { longDay } from "../../lib/hr-requisitions";
import { runInBackground } from "../../lib/run-in-background";
import { HR_MY_BENEFITS_KEY, hrBenefitsApi } from "../../services/hr-benefits-api";
import { Facts } from "../joining/joining-ui";
import { useHrWrite } from "../joining/use-hr-write";
import { HrReadOnlyNote } from "../people/hr-org-ui";
import { HrSheet, HrStepper } from "../people/ui";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { toast } from "../ui/toaster";
import { PlanAbout } from "./BenefitParts";
import { MemberForm } from "./FamilySheets";
import { NomineeFields, nomineeErrors, nomineesProblem } from "./NomineeFields";

const RADIO = "focus-ring h-4 w-4 shrink-0 accent-[hsl(var(--primary))]";
const OPTION = "flex min-h-[44px] min-w-0 cursor-pointer items-start gap-3 rounded-lg border border-border p-3 has-[:checked]:border-primary has-[:checked]:bg-primary/5";
const EMPTY: ChoiceDraft = { occasion: "", slot: "", planId: "", level: "", memberIds: [], nominees: [] };

function sendLabel(pending: boolean, planId: string): string {
  if (pending) return "Sending...";
  return planId ? "Send to HR" : "Decline";
}

export function ChooseSheet({ mine, start, onClose }: Readonly<{ mine: HrMyBenefits; start: string; onClose: () => void }>) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState<ChoiceDraft>(() => ({ ...EMPTY, occasion: start }));
  const [step, setStep] = useState<ChoiceStep>("plan");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const write = useHrWrite<HrMyBenefits>("Your choice was not sent. Try again.");
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);

  const occasion = mine.occasions.find((o) => occasionKey(o.occasion) === draft.occasion) ?? mine.occasions[0];
  const groups = occasion ? slotGroups(occasion, mine.plans) : [];
  const picked = groups.find((g) => g.slot === draft.slot)?.offers.find((o) => o.plan.id === draft.planId);
  const plan = picked?.plan;
  const offer = picked?.offer;
  const steps = stepsFor(draft, plan, offer);
  const at = Math.max(0, steps.indexOf(step));
  const cost = offer?.costs.find((c) => c.level === (draft.level || "SELF"));
  const waiting = waitingFor(mine.choices, draft.slot);

  // A new step starts at its heading, for the keyboard and a screen reader. Not on opening: the sheet places focus itself.
  useEffect(() => {
    if (moved.current) heading.current?.focus();
    moved.current = true;
  }, [step]);

  const problemOf = (s: ChoiceStep): string | null => {
    if (s === "plan") return draft.slot ? null : "Choose a plan, or decline one.";
    if (s === "people" && plan) return peopleProblem(plan, draft.level, draft.level === "SELF" ? [] : draft.memberIds, mine.family);
    return s === "nominees" ? nomineesProblem(draft.nominees, mine.today) : null;
  };
  const go = (to: number) => {
    write.clear();
    setErrors({});
    setStep(steps[to]!);
  };
  const next = () => {
    if (step === "nominees") setErrors(nomineeErrors(draft.nominees, mine.today));
    const problem = problemOf(step);
    if (problem) return write.setProblem(problem);
    // A plan for one person only has no step for the level.
    if (step === "plan" && offer && !stepsFor(draft, plan, offer).includes("people")) setDraft((d) => ({ ...d, level: "SELF" }));
    go(at + 1);
  };
  const send = () => {
    if (!occasion) return;
    write.run(() => hrBenefitsApi.choose(choiceInput(draft, occasion.occasion, cost?.id, plan, mine.choices)), (answer) => {
      qc.setQueryData(HR_MY_BENEFITS_KEY, answer);
      toast.success(draft.planId ? "Sent to HR for approval." : "Saved.");
      onClose();
    });
  };
  // Somebody else changed it, or the cost moved: load what is there now and let the person look again before sending.
  const stale = write.code === "HR_BENEFIT_COST_CHANGED" || write.conflict || write.code === "HR_BENEFIT_WAITING";
  const reload = () => runInBackground(qc.invalidateQueries({ queryKey: HR_MY_BENEFITS_KEY }).then(() => write.clear()));
  const last = at === steps.length - 1 && step === "check";

  return (
    <HrSheet
      open
      onOpenChange={(o) => !o && !write.pending && onClose()}
      title="Choose your benefits"
      description={occasion ? `${occasion.title}, until ${longDay(occasion.closesOn)}` : undefined}
      footer={
        <>
          <Button type="button" variant="outline" className="min-h-[44px]" disabled={write.pending} onClick={() => (at === 0 ? onClose() : go(at - 1))}>{at === 0 ? "Cancel" : "Back"}</Button>
          {last ? (
            <Button type="button" className="min-h-[44px]" disabled={write.pending} onClick={send}>{sendLabel(write.pending, draft.planId)}</Button>
          ) : (
            <Button type="button" className="min-h-[44px]" onClick={next}>Next</Button>
          )}
        </>
      }
    >
      <div className="grid min-w-0 gap-4">
        <HrStepper label="Steps" className="!hidden sm:!grid" steps={steps.map((s) => ({ id: s, label: STEP_LABELS[s] }))} current={at} />
        <h3 ref={heading} tabIndex={-1} className="text-base font-semibold outline-none">
          <span className="text-muted-foreground">{`Step ${at + 1} of ${steps.length}: `}</span>
          {STEP_LABELS[steps[at]!]}
        </h3>
        {!occasion && <p className="text-sm">You can't choose now. The days are over.</p>}
        {step === "plan" && occasion && (
          <PlanStep
            occasions={mine.occasions}
            occasion={occasion}
            groups={groups}
            draft={draft}
            onOccasion={(key) => setDraft({ ...EMPTY, occasion: key })}
            onPick={(slot, planId) => setDraft((d) => ({ ...d, slot, planId, ...startFrom(mine.choices, slot, planId, mine.family) }))}
          />
        )}
        {step === "people" && plan && offer && <PeopleStep mine={mine} plan={plan} offer={offer} draft={draft} onChange={(patch) => setDraft((d) => ({ ...d, ...patch }))} />}
        {step === "nominees" && <NomineeFields nominees={draft.nominees} today={mine.today} errors={errors} onChange={(nominees) => setDraft((d) => ({ ...d, nominees }))} />}
        {step === "check" && occasion && <Summary mine={mine} draft={draft} plan={plan} offer={offer} declineFrom={occasion.declineFrom} group={groups.find((g) => g.slot === draft.slot)?.title ?? ""} />}
        {step === "check" && occasion && laterFor(occasion, draft.slot).map((l) => (
          <p key={l.id} className="rounded-lg border border-warning/50 bg-warning/10 p-3 text-sm">
            <span className="font-medium">This cancels a later choice. </span>
            {`${l.choice === "ENROL" ? (l.plan ?? "A plan") : "Your no to this cover"}, approved to start on ${longDay(l.startsOn)}, is cancelled when ${draft.planId ? "HR approves this one" : "you decline"}.`}
          </p>
        ))}
        {step === "check" && waiting && <HrReadOnlyNote>This takes the place of your choice that is waiting for approval.</HrReadOnlyNote>}
        {write.problem && (
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/30 px-3 py-2">
            <p role="alert" className="min-w-0 break-words text-sm text-destructive">{write.problem}</p>
            {stale && <Button type="button" variant="outline" className="min-h-[44px]" onClick={reload}>Load the latest</Button>}
          </div>
        )}
      </div>
    </HrSheet>
  );
}

interface PlanStepProps {
  occasions: HrBenefitOccasionView[];
  occasion: HrBenefitOccasionView;
  groups: ReturnType<typeof slotGroups>;
  draft: ChoiceDraft;
  onOccasion: (key: string) => void;
  onPick: (slot: string, planId: string) => void;
}
function PlanStep({ occasions, occasion, groups, draft, onOccasion, onPick }: Readonly<PlanStepProps>) {
  const name = useId();
  const chosen = (slot: string, planId: string) => draft.slot === slot && draft.planId === planId;
  return (
    <div className="grid min-w-0 gap-4">
      {occasions.length > 1 && (
        <fieldset className="grid min-w-0 gap-2">
          <legend className="mb-1 text-sm font-medium">Choose for which occasion</legend>
          {occasions.map((o) => (
            <label key={occasionKey(o.occasion)} className={OPTION}>
              <input type="radio" className={`${RADIO} mt-0.5`} name={`${name}-occasion`} checked={occasionKey(o.occasion) === occasionKey(occasion.occasion)} onChange={() => onOccasion(occasionKey(o.occasion))} />
              <span className="min-w-0 break-words text-sm">{`${o.title}, until ${longDay(o.closesOn)}`}</span>
            </label>
          ))}
        </fieldset>
      )}
      {groups.length === 0 && <p className="text-sm text-muted-foreground">No plan is open to you on this occasion.</p>}
      {groups.map((g) => (
        <fieldset key={g.slot} className="grid min-w-0 gap-2">
          <legend className="mb-1 text-sm font-semibold">{g.title}</legend>
          {g.offers.map(({ plan, offer }) => (
            <div key={plan.id} className="grid min-w-0 gap-1">
              <label className={OPTION}>
                <input type="radio" className={`${RADIO} mt-0.5`} name={`${name}-pick`} checked={chosen(g.slot, plan.id)} onChange={() => onPick(g.slot, plan.id)} />
                <span className="grid min-w-0 gap-0.5">
                  <span className="break-words text-sm font-medium">{plan.name}</span>
                  <span className="break-words text-xs text-muted-foreground">{`Cover from ${longDay(offer.startsOn)}`}</span>
                  <span className="break-words text-xs text-muted-foreground">{lowestCost(offer)}</span>
                </span>
              </label>
              {chosen(g.slot, plan.id) && <PlanAbout plan={plan} />}
            </div>
          ))}
          <label className={OPTION}>
            <input type="radio" className={`${RADIO} mt-0.5`} name={`${name}-pick`} checked={chosen(g.slot, "")} onChange={() => onPick(g.slot, "")} />
            <span className="min-w-0 break-words text-sm">{`No, I don't want ${g.title.toLowerCase()}`}</span>
          </label>
        </fieldset>
      ))}
    </div>
  );
}

function PeopleStep({ mine, plan, offer, draft, onChange }: Readonly<{ mine: HrMyBenefits; plan: HrBenefitPlanInfo; offer: HrBenefitOffer; draft: ChoiceDraft; onChange: (patch: Partial<ChoiceDraft>) => void }>) {
  const name = useId();
  const [adding, setAdding] = useState(false);
  const members = choosableMembers(plan, draft.level, mine.family);
  const toggle = (id: string, on: boolean) => onChange({ memberIds: on ? [...draft.memberIds, id] : draft.memberIds.filter((x) => x !== id) });
  const pickLevel = (level: HrBenefitLevel) => {
    const allowed = new Set(choosableMembers(plan, level, mine.family).map((m) => m.id));
    onChange({ level, memberIds: draft.memberIds.filter((id) => allowed.has(id)) });
  };
  return (
    <div className="grid min-w-0 gap-4">
      <fieldset className="grid min-w-0 gap-2">
        <legend className="mb-1 text-sm font-medium">Who it covers</legend>
        {offeredLevels(offer).map((level) => {
          const c = offer.costs.find((x) => x.level === level)!;
          return (
            <label key={level} className={OPTION}>
              <input type="radio" className={`${RADIO} mt-0.5`} name={`${name}-level`} checked={draft.level === level} onChange={() => pickLevel(level)} />
              <span className="grid min-w-0 gap-0.5">
                <span className="text-sm font-medium">{HR_BENEFIT_LEVEL_LABELS[level]}</span>
                <span className="break-words text-xs text-muted-foreground">{amountRows(c).map(([label, value]) => `${label}: ${value}`).join(" · ")}</span>
              </span>
            </label>
          );
        })}
      </fieldset>
      {draft.level !== "" && draft.level !== "SELF" && (
        <fieldset className="grid min-w-0 gap-2">
          <legend className="mb-1 text-sm font-medium">{`Family members, ${plan.maxCovered} at most`}</legend>
          <p className="text-xs text-muted-foreground">{HR_BENEFIT_PRIVACY_NOTE}</p>
          {members.length === 0 && <p className="text-sm text-muted-foreground">Nobody on your family list fits this. Add them first.</p>}
          {members.map((m) => (
            <label key={m.id} className={OPTION}>
              <Checkbox className="mt-0.5" checked={draft.memberIds.includes(m.id)} onCheckedChange={(v) => toggle(m.id, v === true)} />
              <span className="min-w-0 break-words text-sm">{`${m.name} (${HR_BENEFIT_RELATION_LABELS[m.relation].toLowerCase()})`}</span>
            </label>
          ))}
          <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" onClick={() => setAdding(true)}><Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />Add family member</Button>
        </fieldset>
      )}
      {adding && <MemberForm member={null} today={mine.today} onClose={() => setAdding(false)} />}
    </div>
  );
}

function Summary({ mine, draft, plan, offer, group, declineFrom }: Readonly<{ mine: HrMyBenefits; draft: ChoiceDraft; plan: HrBenefitPlanInfo | undefined; offer: HrBenefitOffer | undefined; group: string; declineFrom: string }>) {
  if (!draft.planId || !plan || !offer) {
    return <p className="text-sm">{`You say no to ${group.toLowerCase()}. It is saved at once, with no approval. From ${longDay(declineFrom)} you have no cover of this kind: cover you have now runs until the day before.`}</p>;
  }
  const level = draft.level || "SELF";
  const cost = offer.costs.find((c) => c.level === level);
  const covered = mine.family.filter((m) => level !== "SELF" && draft.memberIds.includes(m.id));
  return (
    <div className="grid min-w-0 gap-4">
      <Facts rows={[["Plan", plan.name], ["Covers", HR_BENEFIT_LEVEL_LABELS[level]], ["Cover starts", longDay(offer.startsOn)], ...(cost ? amountRows(cost) : [])]} />
      {covered.length > 0 && <List title="Covered with you" items={covered.map((m) => `${m.name} (${HR_BENEFIT_RELATION_LABELS[m.relation].toLowerCase()})`)} />}
      {plan.needsNominees && <List title="Nominees" items={draft.nominees.map((n) => `${n.name} (${HR_BENEFIT_NOMINEE_RELATION_LABELS[n.relation].toLowerCase()}): ${n.share}%`)} />}
      <p className="text-sm text-muted-foreground">HR approves it before the cover counts.</p>
    </div>
  );
}
function List({ title, items }: Readonly<{ title: string; items: string[] }>) {
  return (
    <section aria-label={title} className="grid min-w-0 gap-1">
      <h4 className="text-xs text-muted-foreground">{title}</h4>
      <ul className="grid min-w-0 gap-1">{items.map((item, i) => <li key={i} className="break-words text-sm">{item}</li>)}</ul>
    </section>
  );
}

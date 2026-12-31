/** /app/benefits: what I have, what it costs me and the company, what waits, and what I may choose now. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, Clock3, HeartPulse, ShieldCheck, Users } from "lucide-react";
import { useId, useState } from "react";
import { useSearchParams } from "react-router";
import { HR_BENEFIT_END_LABELS, HR_BENEFIT_EVENT_LABELS, HR_BENEFIT_KIND_LABELS, HR_BENEFIT_LEVEL_LABELS, HR_BENEFIT_NOMINEE_RELATION_LABELS, HR_BENEFIT_OCCASION_LABELS, HR_BENEFIT_REJECT_LABELS, HR_BENEFIT_RELATION_LABELS, type HrBenefitChoiceDetail, type HrMyBenefits } from "@timesheet/shared";
import { BenefitFiles, BenefitStatusBadge, PlanAbout } from "../components/benefits/BenefitParts";
import { ChooseSheet } from "../components/benefits/ChooseSheet";
import { EventSheet } from "../components/benefits/EventSheet";
import { FamilySheet } from "../components/benefits/FamilySheets";
import { NomineesSheet } from "../components/benefits/NomineesSheet";
import { PhoneSection } from "../components/phone/kit";
import { RowsWithSheet } from "../components/phone/me/RowsWithSheet";
import { HrProblem } from "../components/hiring/HrConflict";
import { Facts, Load } from "../components/joining/joining-ui";
import { useHrWrite } from "../components/joining/use-hr-write";
import { HrConfirmDialog, HR_CARD_CLASS } from "../components/people/hr-org-ui";
import { HrBorderBeam, HrEmptyState, HrPageHeader, HrStatTile, revealProps } from "../components/people/ui";
import { Button } from "../components/ui/button";
import { toast } from "../components/ui/toaster";
import { amountRows, choiceNext, choiceTitle, coverGroup, editableNominees, occasionKey, type CoverGroup } from "../lib/hr-benefits";
import { longDay } from "../lib/hr-requisitions";
import { usePhoneFrame } from "../lib/phone-look";
import { runInBackground } from "../lib/run-in-background";
import { HR_MY_BENEFITS_KEY, hrBenefitsApi } from "../services/hr-benefits-api";

export function MyBenefitsPage() {
  const q = useQuery({ queryKey: HR_MY_BENEFITS_KEY, queryFn: hrBenefitsApi.mine, retry: false });
  const [params] = useSearchParams();
  const [choosing, setChoosing] = useState<string | null>(null);
  const [sheet, setSheet] = useState<"family" | "event" | null>(null);
  const [nominating, setNominating] = useState<string | null>(null);
  const mine = q.data;
  const nominated = mine?.choices.find((c) => c.id === nominating);
  // A notice links to one window: that one stands first in the sheet.
  const wanted = mine?.occasions.find((o) => o.occasion.kind === "YEARLY" && o.occasion.windowId === params.get("window"));
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader
        title="My benefits"
        icon={HeartPulse}
        description="Your plans, what they cost, and who they cover."
        actions={
          mine && (
            <>
              <Button variant="outline" className="min-h-[44px]" onClick={() => setSheet("family")}><Users className="mr-1.5 h-4 w-4" aria-hidden="true" />My family</Button>
              {!mine.event && <Button variant="outline" className="min-h-[44px]" onClick={() => setSheet("event")}><CalendarClock className="mr-1.5 h-4 w-4" aria-hidden="true" />Something changed</Button>}
            </>
          )
        }
      />
      <Load q={q} fallback="Your benefits could not be loaded.">
        {(data) => <Body mine={data} first={wanted ? occasionKey(wanted.occasion) : ""} onChoose={setChoosing} onNominees={setNominating} />}
      </Load>
      {choosing !== null && mine && <ChooseSheet mine={mine} start={choosing} onClose={() => setChoosing(null)} />}
      {sheet === "family" && mine && <FamilySheet family={mine.family} today={mine.today} onClose={() => setSheet(null)} />}
      {sheet === "event" && mine && <EventSheet today={mine.today} onClose={() => setSheet(null)} />}
      {nominated && mine && <NomineesSheet choice={nominated} today={mine.today} onClose={() => setNominating(null)} />}
    </div>
  );
}

function occasionHeading(o: HrMyBenefits["occasions"][number]): string {
  if (o.occasion.kind === "YEARLY") return o.title;
  const label = HR_BENEFIT_OCCASION_LABELS[o.occasion.kind];
  return o.occasion.kind === "LIFE_EVENT" ? `${label}: ${o.title}` : label;
}

function Body({ mine, first, onChoose, onNominees }: Readonly<{ mine: HrMyBenefits; first: string; onChoose: (occasion: string) => void; onNominees: (choiceId: string) => void }>) {
  const of = (group: CoverGroup) => mine.choices.filter((c) => coverGroup(c, mine.today) === group);
  const [waiting, current, coming, past] = [of("waiting"), of("current"), of("coming"), of("past")];
  const open = [...mine.occasions].sort((a, b) => Number(occasionKey(b.occasion) === first) - Number(occasionKey(a.occasion) === first));
  return (
    <div className="grid min-w-0 gap-6">
      <div {...revealProps(0, "grid min-w-0 grid-cols-3 gap-2 sm:gap-3")}>
        <HrStatTile label="Plans" value={current.length} icon={<ShieldCheck className="h-4 w-4" aria-hidden="true" />} />
        <HrStatTile label="Waiting" value={waiting.length} icon={<Clock3 className="h-4 w-4" aria-hidden="true" />} />
        <HrStatTile label="Family" value={mine.family.length} icon={<Users className="h-4 w-4" aria-hidden="true" />} />
      </div>
      {open.map((o, i) => (
        <section key={occasionKey(o.occasion)} aria-label={o.title} className={`${HR_CARD_CLASS} relative border-primary/40 bg-primary/5`}>
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className="break-words text-base font-semibold">{occasionHeading(o)}</h2>
              <p className="text-sm text-muted-foreground">{`You can choose until ${longDay(o.closesOn)}.`}</p>
            </div>
            <Button className="min-h-[44px]" disabled={o.offers.length === 0} onClick={() => onChoose(occasionKey(o.occasion))}>{o.offers.length === 0 ? "No plan is open to you" : "Choose"}</Button>
          </div>
          {i === 0 && waiting.length === 0 && o.offers.length > 0 && <HrBorderBeam />}
        </section>
      ))}
      {mine.event && <EventLine event={mine.event} />}
      {mine.choices.length === 0 && open.length === 0 && <HrEmptyState title="You have no benefits yet" description="When you can choose, it shows here. After a change in your life, such as a marriage or a birth, use Something changed." />}
      <Group title="Waiting for approval" items={waiting} mine={mine} onNominees={onNominees} />
      <Group title="What you have" items={current} mine={mine} onNominees={onNominees} />
      <Group title="Starting later" items={coming} mine={mine} onNominees={onNominees} />
      {past.length > 0 && <Past items={past} />}
    </div>
  );
}

function EventLine({ event }: Readonly<{ event: NonNullable<HrMyBenefits["event"]> }>) {
  const qc = useQueryClient();
  const write = useHrWrite<HrMyBenefits>("Could not take it back. Try again.");
  const [asking, setAsking] = useState(false);
  const takeBack = () => {
    setAsking(false);
    write.run(() => hrBenefitsApi.withdrawEvent(event.id), (next) => {
      qc.setQueryData(HR_MY_BENEFITS_KEY, next);
      toast.success("Taken back.");
    });
  };
  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border px-3 py-2">
        <p className="min-w-0 break-words text-sm">{`You reported: ${HR_BENEFIT_EVENT_LABELS[event.kind]}, ${longDay(event.happenedOn)}.`}</p>
        <Button variant="ghost" className="min-h-[44px]" disabled={write.pending} onClick={() => setAsking(true)}>Take back the report</Button>
      </div>
      <HrProblem text={write.problem} />
      <HrConfirmDialog open={asking} title="Take back this report?" body="You can't choose because of it any more. You can report it again." action="Take back" onConfirm={takeBack} onClose={() => setAsking(false)} />
    </div>
  );
}

/** On its row: what it costs the person a month, or else what happens next. */
function rowText(c: HrBenefitChoiceDetail): string {
  if (!c.amounts) return choiceNext(c);
  const [label, value] = amountRows(c.amounts)[0];
  return `${label}: ${value}`;
}

function Group({ title, items, mine, onNominees }: Readonly<{ title: string; items: HrBenefitChoiceDetail[]; mine: HrMyBenefits; onNominees: (choiceId: string) => void }>) {
  const phone = usePhoneFrame();
  if (items.length === 0) return null;
  if (phone) {
    const rows = items.map((c) => ({ id: c.id, icon: HeartPulse, tone: "good" as const, title: choiceTitle(c), text: rowText(c), state: <BenefitStatusBadge status={c.status} />, body: <Cover c={c} mine={mine} onNominees={onNominees} /> }));
    return (
      <PhoneSection title={title}>
        <RowsWithSheet label={title} rows={rows} />
      </PhoneSection>
    );
  }
  return (
    <section aria-label={title} className="grid min-w-0 gap-3">
      <h2 className="text-sm font-semibold">{title}</h2>
      <ul className="grid min-w-0 grid-cols-1 items-start gap-3 lg:grid-cols-2">
        {items.map((c, i) => <li key={c.id} {...revealProps(i, "min-w-0")}><Cover c={c} mine={mine} onNominees={onNominees} /></li>)}
      </ul>
    </section>
  );
}

function Cover({ c, mine, onNominees }: Readonly<{ c: HrBenefitChoiceDetail; mine: HrMyBenefits; onNominees: (choiceId: string) => void }>) {
  const qc = useQueryClient();
  const id = useId();
  const write = useHrWrite<HrMyBenefits>("Could not take it back. Try again.");
  const [asking, setAsking] = useState(false);
  const plan = mine.plans.find((p) => p.id === c.planId);
  const takeBack = () => {
    setAsking(false);
    write.run(() => hrBenefitsApi.takeBack(c.id, c.version), (next) => {
      qc.setQueryData(HR_MY_BENEFITS_KEY, next);
      toast.success("Taken back.");
    });
  };
  const nominees = plan?.needsNominees === true && editableNominees(c, mine.today);
  return (
    <article aria-labelledby={id} className={`${HR_CARD_CLASS} hr-card content-start`}>
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="grid min-w-0 gap-0.5">
          <h3 id={id} className="break-words text-base font-semibold">{choiceTitle(c)}</h3>
          <p className="text-xs text-muted-foreground">{[c.kind && HR_BENEFIT_KIND_LABELS[c.kind], c.level && HR_BENEFIT_LEVEL_LABELS[c.level]].filter(Boolean).join(" · ")}</p>
        </div>
        <BenefitStatusBadge status={c.status} />
      </div>
      <p className="text-sm text-muted-foreground">{choiceNext(c)}</p>
      {c.endReason && <p className="text-sm text-muted-foreground">{`Why it ends: ${HR_BENEFIT_END_LABELS[c.endReason].toLowerCase()}.`}</p>}
      {c.amounts && <Facts rows={amountRows(c.amounts)} />}
      {c.covered.length > 0 && <Names title="Covered with you" items={c.covered.map((m) => `${m.name} (${HR_BENEFIT_RELATION_LABELS[m.relation].toLowerCase()})`)} />}
      {c.nominees.length > 0 && <Names title="Nominees" items={c.nominees.map((n) => `${n.name} (${HR_BENEFIT_NOMINEE_RELATION_LABELS[n.relation].toLowerCase()}): ${n.share}%`)} />}
      {c.memberNumber && <Facts rows={[["Member number", c.memberNumber]]} />}
      {c.card && <BenefitFiles files={[c.card]} label="Your card" />}
      {plan && <PlanAbout plan={plan} />}
      <HrProblem text={write.problem} onReload={write.conflict ? () => runInBackground(qc.invalidateQueries({ queryKey: HR_MY_BENEFITS_KEY })) : undefined} />
      {(nominees || c.status === "SUBMITTED") && (
        <div className="flex min-w-0 flex-wrap gap-2">
          {nominees && <Button variant="outline" className="min-h-[44px]" aria-label={`Change nominees of ${choiceTitle(c)}`} onClick={() => onNominees(c.id)}>Change nominees</Button>}
          {c.status === "SUBMITTED" && <Button variant="ghost" className="min-h-[44px]" aria-label={`Take back ${choiceTitle(c)}`} disabled={write.pending} onClick={() => setAsking(true)}>Take back</Button>}
        </div>
      )}
      <HrConfirmDialog open={asking} title="Take back this choice?" body="HR will not decide on it. You can choose again while the days are open." action="Take back" onConfirm={takeBack} onClose={() => setAsking(false)} />
    </article>
  );
}

function Names({ title, items }: Readonly<{ title: string; items: string[] }>) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-muted-foreground">{title}</p>
      <ul className="grid min-w-0">{items.map((item, i) => <li key={i} className="break-words text-sm">{item}</li>)}</ul>
    </div>
  );
}

function Past({ items }: Readonly<{ items: HrBenefitChoiceDetail[] }>) {
  return (
    <section aria-label="Earlier choices" className="grid min-w-0 gap-3">
      <h2 className="text-sm font-semibold">Earlier choices</h2>
      <ul className="grid min-w-0 divide-y divide-border rounded-xl border border-border bg-card shadow-xs">
        {items.map((c) => (
          <li key={c.id} className="flex min-w-0 flex-wrap items-start justify-between gap-2 p-3">
            <div className="min-w-0">
              <p className="break-words text-sm font-medium">{choiceTitle(c)}</p>
              <p className="text-xs text-muted-foreground">{choiceNext(c)}</p>
              {c.endReason && <p className="text-xs text-muted-foreground">{`Why it ended: ${HR_BENEFIT_END_LABELS[c.endReason].toLowerCase()}.`}</p>}
              {c.rejectReason && <p className="break-words text-sm">{`Reason: ${HR_BENEFIT_REJECT_LABELS[c.rejectReason]}.`}</p>}
            </div>
            <BenefitStatusBadge status={c.status} />
          </li>
        ))}
      </ul>
    </section>
  );
}

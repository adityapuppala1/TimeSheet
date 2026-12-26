/**
 * WHAT: "Free to start. Simple to grow." (`#pricing`) - the seat slider that prices Team live, the three
 * plan cards with a short list each, the two buttons that open more, and the three "how billing works"
 * steps.
 *
 * WHERE EVERY NUMBER AND LINE COMES FROM. Nothing about a plan is typed in this file:
 *  - prices and the card shell are `PRICING` in Landing.tsx (passed in), which derives its prices from
 *    `PLAN_TIER_LIST_PRICES` through `planTierPriceLabel`; the slider reads the same constant's Team
 *    `perSeatMinor` and degrades to "no slider" if a tier has no list price;
 *  - the short list and the expanded, grouped list come from `plan-lists.ts`, which reads the rows
 *    `PricingDialog.tsx` defines (themselves generated from `PLAN_TIER_LIMITS`);
 *  - "Compare all features" opens that same dialog, so there is exactly one comparison table;
 *  - the free-plan seat cap and the trial length come from `PLAN_TIER_LIMITS` / the signup status.
 *
 * SIGNUP CLOSED. An operator can close self-serve signup (and a single-organization install always has
 * it closed). Then the Starter and Team buttons say "Talk to us" and go to /contact, and the billing
 * steps stop promising a trial - the same rule the hero and the closing section follow.
 *
 * THE THREE BILLING STEPS, each checked against the code: Starter is free up to its seat limit
 * (`PLAN_TIER_LIMITS.STARTER.seatLimit`); the trial is `SELF_SERVE_TRIAL_DAYS` on `SELF_SERVE_TRIAL_TIER`
 * (signup.controller.ts); billing is a Stripe subscription whose quantity is the seat count
 * (billing.controller.ts); AI is the customer's own provider key under a monthly ceiling the platform
 * enforces on every call (`aiMonthlyBudgetCeilingUsd`), so there is no token markup to charge.
 */
import { formatMinorUnits, PLAN_TIER_LIMITS, PLAN_TIER_LIST_PRICES } from "@timesheet/shared";
import { ArrowRight, Check, ChevronDown } from "lucide-react";
import { useId, useState } from "react";
import { Link } from "react-router";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Reveal } from "../Reveal";
import { NO_GAPS, type PlanGaps } from "../plan-gaps";
import { enterpriseHasTeam, fullGroups, shortLines, type PlanKey } from "./plan-lists";
import { SectionHead } from "./SectionHead";
import "./landing.css";

export interface PricingCard {
  name: string;
  price: string;
  cadence: string;
  description: string;
  cta: string;
  highlight?: boolean;
}

const MIN_SEATS = 1;
const MAX_SEATS = 200;
const DEFAULT_SEATS = 25;

/** The small line under the price: the live Team total, the free cap, or the contract note. */
function cardNote(key: PlanKey, teamTotal: string | null, seats: number, starterSeats: number): string {
  if (key === "enterprise") return "Priced per contract";
  if (key === "starter") return `Free for up to ${starterSeats} people`;
  if (teamTotal === null) return "Per seat, billed monthly";
  return `${teamTotal} / month for ${seats} ${seats === 1 ? "seat" : "seats"}`;
}

const planKey = (name: string): PlanKey => name.toLowerCase() as PlanKey;

export function PricingSection({
  plans,
  signupOpen,
  trialDays,
  trialPlan,
  gaps = NO_GAPS,
  onCompare,
  onCompareDeployments
}: {
  /** `PRICING` from Landing.tsx. */
  plans: PricingCard[];
  signupOpen: boolean | undefined;
  trialDays: number;
  trialPlan: string;
  /** What the plans of this deployment leave out at the moment. */
  gaps?: PlanGaps;
  onCompare: () => void;
  onCompareDeployments: () => void;
}) {
  const [seats, setSeats] = useState(DEFAULT_SEATS);
  const [expanded, setExpanded] = useState(false);
  const sliderId = useId();
  const listsId = useId();

  const teamSeatMinor = PLAN_TIER_LIST_PRICES.TEAM.perSeatMinor;
  const currency = PLAN_TIER_LIST_PRICES.TEAM.currency;
  const starterSeats = PLAN_TIER_LIMITS.STARTER.seatLimit;
  const teamTotal = teamSeatMinor === null ? null : formatMinorUnits(teamSeatMinor * seats, currency);
  const seatWord = seats === 1 ? "seat" : "seats";
  const trialOpen = signupOpen !== false;
  const teamPriceSentence = teamSeatMinor === null ? "" : `Team is ${formatMinorUnits(teamSeatMinor, currency)} a seat. `;

  return (
    <div>
      <Reveal>
        <SectionHead eyebrow="Pricing" title="Free to start. Simple to grow." lead="Per seat, per month. AI runs on your own key, so you never pay us for tokens." />
      </Reveal>

      {teamTotal !== null && (
        <Reveal className="mt-8">
          <div className="mx-auto flex w-fit max-w-full flex-wrap items-center justify-center gap-x-4 gap-y-2 rounded-xl border border-border bg-card px-5 py-3 text-sm">
            <label htmlFor={sliderId} className="text-muted-foreground">
              Team size
            </label>
            <input
              id={sliderId}
              type="range"
              min={MIN_SEATS}
              max={MAX_SEATS}
              value={seats}
              onChange={(event) => setSeats(Number(event.target.value))}
              aria-valuetext={`${seats} ${seatWord}`}
              className="focus-ring h-6 w-56 max-w-full accent-primary"
            />
            <b className="min-w-[5.5rem] font-mono text-[13px] font-semibold tabular-nums">
              {seats} {seatWord}
            </b>
          </div>
        </Reveal>
      )}

      <ul className="mt-8 grid gap-5 lg:grid-cols-3">
        {plans.map((plan, index) => {
          const key = planKey(plan.name);
          const isTeam = key === "team";
          const isEnterprise = key === "enterprise";
          const note = cardNote(key, teamTotal, seats, starterSeats);
          return (
            <li key={plan.name} className="flex">
              <Reveal delay={index * 80} className="flex w-full">
                <article
                  className={`landing-px isolate flex w-full flex-col overflow-hidden rounded-2xl border bg-card p-6 shadow-soft transition-shadow hover:shadow-xl ${
                    plan.highlight ? "border-primary shadow-lg shadow-primary/10" : "border-border"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-base font-bold">{plan.name}</h3>
                    {plan.highlight && <Badge>Most teams</Badge>}
                  </div>
                  <p className="mt-3 flex items-baseline gap-1.5">
                    <span className="text-4xl font-black tracking-tight">{plan.price}</span>
                    <span className="text-xs text-muted-foreground">{plan.cadence}</span>
                  </p>
                  <p className="mt-1 text-sm font-semibold text-primary" aria-live={isTeam ? "polite" : undefined}>
                    {note}
                  </p>
                  <p className="mt-2 text-sm leading-6 text-muted-foreground">{plan.description}</p>

                  {expanded ? (
                    <div id={`${listsId}-${key}`} className="mt-5 flex-1 space-y-4">
                      {isEnterprise && enterpriseHasTeam(gaps) && <p className="text-sm font-semibold">Everything in Team, plus:</p>}
                      {fullGroups(key, gaps).map((group) => (
                        <div key={group.group}>
                          <h4 className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">{group.group}</h4>
                          <ul className="mt-1.5 grid gap-1.5">
                            {group.lines.map((line) => (
                              <li key={line} className="flex items-start gap-2 text-sm">
                                <Check className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden />
                                <span className="text-muted-foreground">{line}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <ul id={`${listsId}-${key}`} className="mt-5 grid flex-1 content-start gap-2.5">
                      {shortLines(key, gaps).map((line) => (
                        <li key={line} className="flex items-start gap-2 text-sm">
                          <Check className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden />
                          <span>{line}</span>
                        </li>
                      ))}
                    </ul>
                  )}

                  {isEnterprise ? (
                    <div className="mt-6 grid gap-2">
                      <Button asChild className="w-full" variant="outline">
                        <Link to="/contact">{plan.cta}</Link>
                      </Button>
                      <Button variant="ghost" size="sm" className="w-full" onClick={onCompareDeployments}>
                        Compare deployment models
                      </Button>
                    </div>
                  ) : (
                    <Button asChild className="mt-6 w-full" variant={plan.highlight ? "default" : "outline"}>
                      {signupOpen === false ? (
                        <Link to="/contact">Talk to us</Link>
                      ) : (
                        <Link to="/signup">
                          {plan.cta} {plan.highlight && <ArrowRight className="h-4 w-4" aria-hidden />}
                        </Link>
                      )}
                    </Button>
                  )}
                </article>
              </Reveal>
            </li>
          );
        })}
      </ul>

      <Reveal className="mt-6">
        <div className="flex flex-wrap justify-center gap-3">
          <Button variant="outline" onClick={() => setExpanded((open) => !open)} aria-expanded={expanded} aria-controls={plans.map((plan) => `${listsId}-${planKey(plan.name)}`).join(" ")}>
            {expanded ? "Show the short lists" : "Show everything in each plan"}
            <ChevronDown className={`h-4 w-4 transition-transform duration-300 ${expanded ? "rotate-180" : ""}`} aria-hidden />
          </Button>
          <Button variant="outline" onClick={onCompare} aria-haspopup="dialog">
            Compare all features <ArrowRight className="h-4 w-4" aria-hidden />
          </Button>
        </div>
      </Reveal>

      <ol className="mt-10 grid gap-4 md:grid-cols-3">
        {[
          {
            title: trialOpen ? "Start free or on a trial" : "Start with a conversation",
            body: trialOpen
              ? `Starter is free for up to ${starterSeats} people. ${trialPlan} starts with a ${trialDays}-day trial.`
              : `Starter is free for up to ${starterSeats} people. Talk to us and we will set up the plan that fits.`
          },
          {
            title: "Pay per seat, per month",
            body: `${teamPriceSentence}Billing runs through Stripe, and the seat count is what is billed. Enterprise is priced with our sales team.`
          },
          {
            title: "AI is billed by your provider",
            body: "You connect your own AI key and set a monthly spend ceiling, which the platform enforces on every call. We add no markup on tokens."
          }
        ].map((step, index) => (
          <li key={step.title}>
            <Reveal delay={index * 70} className="h-full">
              <div className="h-full rounded-2xl border border-border bg-card p-5">
                <b className="grid h-7 w-7 place-items-center rounded-full bg-primary/10 font-mono text-[13px] font-medium text-primary">{index + 1}</b>
                <h3 className="mt-3 text-base font-semibold">{step.title}</h3>
                <p className="mt-1 text-sm leading-6 text-muted-foreground">{step.body}</p>
              </div>
            </Reveal>
          </li>
        ))}
      </ol>
      <p className="mt-6 text-center text-sm text-muted-foreground">Every plan gets its own database, never shared with another organization.</p>
    </div>
  );
}

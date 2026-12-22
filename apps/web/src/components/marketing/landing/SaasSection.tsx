/**
 * WHAT: "Your own address. Your own database." (`#saas`): a typing address bar that cycles three example
 * workspace names, the three database tiles (the one matching the typed name lights up), the supporting
 * cards, and "Three ways to run it".
 *
 * WHERE THE WORDS COME FROM. The cards are `PLATFORM` in Landing.tsx (passed in, not retyped); the three
 * deployment cards are the dialog's own list (`DEPLOYMENT_MODELS`), so this section and the comparison it
 * opens cannot disagree. Two extra cards are written here: the file-storage one (STORAGE_DRIVER in
 * config/env.ts: local disk, S3 or Azure Blob, one prefix per workspace) and the trial one, whose numbers
 * come from the same constants the pricing cards use.
 *
 * THE ADDRESS. A workspace is the first label of the hostname under the deployment's ROOT_DOMAIN
 * (pages/FindWorkspace.tsx: `acme.timesphere.app`). The names typed are obviously made up, and the
 * footnote says so.
 *
 * MOTION. The typing runs only while the section is on screen and the tab is visible (useOnScreen), and
 * not at all under reduced motion, where the bar rests on the first name with its database lit.
 * Colour and border transitions only; nothing here animates a transform.
 */
import type { LucideIcon } from "lucide-react";
import { CreditCard, Database, HardDrive, Lock } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { usePrefersReducedMotion } from "../../../lib/use-motion";
import { Button } from "../../ui/button";
import { DEPLOYMENT_MODELS } from "../DeploymentDialog";
import { Reveal } from "../Reveal";
import { useOnScreen } from "./use-onscreen";
import "./landing.css";
import { SectionHead } from "./SectionHead";

/** Made-up workspace names. Not customers. */
const NAMES = ["acme", "northwind", "harbor"] as const;
/** The product's own root domain, as every other page of the app writes it. */
const ROOT = "timesphere.app";

const TYPE_MS = 95;
const ERASE_MS = 45;
const HOLD_MS = 1900;
const GAP_MS = 350;

export interface SaasCard {
  icon: LucideIcon;
  title: string;
  body: string;
}

/** Which name is showing and how many of its letters. The bar types a name, holds it, erases it, and
 *  moves to the next; it only ticks while `active`, and resumes from where it stopped. */
function useTypedWorkspace(active: boolean): { index: number; length: number } {
  const [state, setState] = useState({ index: 0, length: NAMES[0].length });
  const live = useRef(state);
  const typing = useRef(false);

  useEffect(() => {
    if (!active) return;
    let timer = 0;
    const set = (next: { index: number; length: number }) => {
      live.current = next;
      setState(next);
    };
    const drive = () => {
      const { index, length } = live.current;
      if (length === NAMES[index].length && !typing.current) {
        timer = window.setTimeout(() => {
          set({ index, length: length - 1 });
          timer = window.setTimeout(drive, ERASE_MS);
        }, HOLD_MS);
      } else if (length === 0) {
        typing.current = true;
        timer = window.setTimeout(() => {
          set({ index: (index + 1) % NAMES.length, length: 1 });
          timer = window.setTimeout(drive, TYPE_MS);
        }, GAP_MS);
      } else {
        if (length === NAMES[index].length) typing.current = false;
        else set({ index, length: length + (typing.current ? 1 : -1) });
        timer = window.setTimeout(drive, typing.current ? TYPE_MS : ERASE_MS);
      }
    };
    timer = window.setTimeout(drive, HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [active]);

  return state;
}

export function SaasSection({
  cards,
  signupOpen,
  trialDays,
  trialPlan,
  onCompareDeployments
}: {
  /** `PLATFORM` from Landing.tsx. */
  cards: SaasCard[];
  /** False when an operator has closed self-serve signup: then there is no trial to offer. */
  signupOpen: boolean | undefined;
  trialDays: number;
  trialPlan: string;
  onCompareDeployments: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const onScreen = useOnScreen(ref);
  const reduced = usePrefersReducedMotion();
  const { index, length } = useTypedWorkspace(onScreen && !reduced);
  const word = NAMES[index];
  const lit = length === word.length ? index : -1;

  const extra: SaasCard[] = [
    {
      icon: HardDrive,
      title: "Files on storage you choose",
      body: "Where you run it, uploaded files can go to the server's disk, to Amazon S3 (or an S3-compatible store) or to Azure Blob, each workspace under its own prefix."
    },
    ...(signupOpen === false
      ? []
      : [
          {
            icon: CreditCard,
            title: "Start on your own",
            body: `A ${trialDays}-day trial on the ${trialPlan} plan, no sales call. Billing runs through Stripe, with its own customer portal for cards and invoices.`
          }
        ])
  ];
  const all = [...cards, ...extra];

  return (
    <div ref={ref} data-paused={!onScreen}>
      <div className="grid items-center gap-10 lg:grid-cols-[1.05fr_0.95fr] lg:gap-14">
        <Reveal>
          <SectionHead
            align="left"
            eyebrow="Built as SaaS"
            title="Your own address. Your own database."
            lead="Each organization gets a workspace address and a separate database. The address decides which data a request can reach."
          />
          <ul className="mt-6 grid gap-3 sm:grid-cols-2">
            {all.map((item, index) => (
              <li key={item.title} className={`landing-acc-${(index % 6) + 1} rounded-xl border border-border bg-card p-4`}>
                <p className="flex items-center gap-2 text-sm font-semibold">
                  <item.icon className="h-4 w-4 shrink-0 text-[hsl(var(--acc))]" aria-hidden />
                  {item.title}
                </p>
                <p className="mt-1.5 text-sm leading-6 text-muted-foreground sm:text-[15px]">{item.body}</p>
              </li>
            ))}
          </ul>
        </Reveal>

        <Reveal delay={120} className="min-w-0">
          <div className="rounded-2xl border border-border bg-card p-5 shadow-soft" role="img" aria-label="A workspace address, such as acme.timesphere.app, selects that organization's own database; three example workspaces are shown, each with a database of its own.">
            <div aria-hidden className="flex items-center gap-2 rounded-lg border border-border bg-background px-3 py-2.5 font-mono text-[13px]">
              <Lock className="h-3.5 w-3.5 shrink-0 text-primary" />
              <span className="min-w-0 truncate">
                https://<b className="font-semibold text-primary">{word.slice(0, length)}</b>
                <span className="landing-blink ml-px inline-block h-[1.05em] w-0.5 translate-y-[3px] bg-primary" />
                <span className="text-muted-foreground">.{ROOT}</span>
              </span>
            </div>
            <svg aria-hidden viewBox="0 0 300 70" preserveAspectRatio="none" className="mt-1 h-16 w-full" fill="none">
              {["M150 0C150 40 50 30 50 70", "M150 0V70", "M150 0C150 40 250 30 250 70"].map((d, i) => (
                <path
                  key={d}
                  d={d}
                  strokeWidth="1.5"
                  vectorEffect="non-scaling-stroke"
                  className={`transition-[stroke] duration-500 ${i === lit ? "stroke-primary" : "stroke-border"}`}
                />
              ))}
            </svg>
            <div aria-hidden className="grid grid-cols-3 gap-2.5">
              {NAMES.map((name, i) => (
                <div
                  key={name}
                  className={`rounded-xl border p-3 text-center transition-[border-color,background-color,box-shadow] duration-500 ${
                    i === lit ? "border-primary bg-primary/10 shadow-[0_0_0_4px_hsl(var(--primary)/0.12)]" : "border-border bg-background"
                  }`}
                >
                  <Database className={`mx-auto h-5 w-5 ${i === lit ? "text-primary" : "text-muted-foreground"}`} />
                  <b className="mt-1.5 block truncate text-[13px] font-semibold">{name}</b>
                  <small className="text-[11px] text-muted-foreground">database</small>
                </div>
              ))}
            </div>
            <p className="mt-4 text-center font-mono text-[11px] text-muted-foreground">Example workspace names. Not customers.</p>
          </div>
        </Reveal>
      </div>

      <Reveal className="mt-14">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <SectionHead as="h3" size="sub" align="left" title="Three ways to run it" />
          <Button variant="ghost" size="sm" onClick={onCompareDeployments}>
            Compare the three in detail
          </Button>
        </div>
      </Reveal>
      <ul className="mt-4 grid gap-4 md:grid-cols-3">
        {DEPLOYMENT_MODELS.map((model, index) => (
          <li key={model.id} className="flex">
            <Reveal delay={index * 70} className="flex w-full">
              <article className={`landing-dcard landing-acc-${[1, 3, 5][index % 3]} relative flex w-full flex-col overflow-hidden rounded-2xl border border-border bg-card p-5 shadow-soft`}>
                <span className="landing-dcard-ib mb-3 grid h-11 w-11 place-items-center rounded-xl bg-[hsl(var(--acc)/0.12)] text-[hsl(var(--acc))] ring-1 ring-[hsl(var(--acc)/0.25)]">
                  <model.icon className="h-5 w-5" aria-hidden />
                </span>
                <h4 className="text-base font-bold">{model.name}</h4>
                <p className="mt-1.5 text-[15px] leading-6 text-muted-foreground">{model.tagline}</p>
                <p className="mt-auto pt-3">
                  <span className="inline-block rounded-full bg-[hsl(var(--acc)/0.1)] px-2.5 py-1 font-mono text-[11.5px] font-medium text-[hsl(var(--acc))]">
                    {model.pricing}
                  </span>
                </p>
                <i aria-hidden className="landing-dcard-ul absolute inset-x-0 bottom-0 h-0.5 bg-[hsl(var(--acc))]" />
              </article>
            </Reveal>
          </li>
        ))}
      </ul>
    </div>
  );
}

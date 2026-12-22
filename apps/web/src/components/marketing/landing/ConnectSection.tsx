/**
 * WHAT: "Plugs into the tools you already run." (`#connect`): the shipped-connector count, the six
 * families with each connector's own mark and name, and the hub-and-spoke diagram.
 *
 * EVERYTHING IS DERIVED from `components/marketing/connectors.ts` (the one list the stat band also
 * counts), so the number, the diagram and the captions cannot disagree. The marks are the in-tree
 * likenesses in `ui/connector-marks.tsx` / `ui/provider-marks.tsx`; there are no letter tiles and no
 * customer logos (docs/MARKETING_PAGES.md).
 *
 * PHONE: the diagram drops its member names (the caption list beside it carries them), so its six
 * circles, labels and hub fit 390px without overlapping or clipping.
 */
import { Bot, CreditCard, GitBranch, KeyRound, Mail, MessageSquare } from "lucide-react";
import { useRef } from "react";
import { CONNECTOR_COUNT } from "../connectors";
import { CONNECTOR_FAMILIES, ConnectorConstellation } from "../ConnectorConstellation";
import { Reveal } from "../Reveal";
import { useOnScreen } from "./use-onscreen";
import "./landing.css";
import { SectionHead } from "./SectionHead";

/** Icon per family, matching the diagram's circles. */
const FAMILY_ICON = { identity: KeyRound, chat: MessageSquare, code: GitBranch, mail: Mail, ai: Bot, billing: CreditCard } as const;

export function ConnectSection() {
  const ref = useRef<HTMLDivElement>(null);
  const onScreen = useOnScreen(ref);

  return (
    <div ref={ref} data-paused={!onScreen} className="grid items-center gap-10 lg:grid-cols-[0.95fr_1.05fr] lg:gap-14">
      <Reveal>
        <SectionHead
          align="left"
          eyebrow="Connectors"
          title="Plugs into the tools you already run."
          lead="Sign in with your directory, take reports from chat and email, hear from CI, and run AI on your own key."
        />
        <div className="mt-6 flex items-center gap-4">
          <span className="text-5xl font-black tracking-tight text-primary">{CONNECTOR_COUNT}</span>
          <span className="text-sm text-muted-foreground">
            shipped connectors.
            <br />
            Each one has a real settings page.
          </span>
        </div>
        <ul className="mt-6 grid gap-3 sm:grid-cols-2">
          {CONNECTOR_FAMILIES.map((family, index) => {
            const Icon = FAMILY_ICON[family.group];
            return (
              <li key={family.group} className={`landing-acc-${(index % 6) + 1} rounded-xl border border-border bg-card p-3.5`}>
                <p className="flex items-center gap-2 text-sm font-semibold">
                  <Icon className="h-4 w-4 text-[hsl(var(--acc))]" aria-hidden />
                  {family.label}
                </p>
                <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1">
                  {family.members.map((member) => (
                    <li key={member.name} className="inline-flex items-center gap-1.5 text-sm leading-6 text-muted-foreground">
                      <member.Mark className="h-3.5 w-3.5 shrink-0" />
                      {member.name}
                    </li>
                  ))}
                </ul>
              </li>
            );
          })}
        </ul>
      </Reveal>
      <Reveal delay={120} className="min-w-0">
        <ConnectorConstellation paused={!onScreen} showMembers={false} />
      </Reveal>
    </div>
  );
}

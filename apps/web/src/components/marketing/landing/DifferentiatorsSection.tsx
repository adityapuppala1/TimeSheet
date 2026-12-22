/**
 * WHAT: "What you only get from one record." (`#diff`): one card per entry of `MOATS`, each with its own
 * accent colour, a number, a tilting icon tile and an underline that draws on hover.
 *
 * THE CLAIMS ARE THE PITCH DECK'S. `MOATS` (components/marketing/moats.ts) was written clause by clause
 * against shipped code and is guarded by the export test; this section renders ALL of them and only
 * shows whole sentences up to a character budget (`leadSentences`), the rest behind a "More" disclosure, - it never types a claim again, so adding a
 * moat there adds a card here. The accent cycles through the six categorical tokens (landing.css).
 *
 * Hover effects are transforms on HTML boxes only; nothing here runs on a timer.
 */
import type { LucideIcon } from "lucide-react";
import { Reveal } from "../Reveal";
import { leadSentences, MOATS } from "../moats";
import "./landing.css";
import { SectionHead } from "./SectionHead";

/** Accent order, chosen so neighbouring cards differ. Indexes into `landing-acc-N`. */
const ACCENTS = [1, 6, 4, 5, 3, 2];

export interface DifferentiatorItem {
  icon: LucideIcon;
  title: string;
  body: string;
  /** The remaining sentences, behind a "More" disclosure. Empty when the whole claim fits. */
  more: string;
}

/** The cards, derived from MOATS. Exported so a test (or Landing) can read the same list. */
export const DIFFERENTIATORS: DifferentiatorItem[] = MOATS.map(({ icon, title, body }) => {
  const { lead, rest } = leadSentences(body);
  return { icon, title, body: lead, more: rest };
});

export function DifferentiatorsSection() {
  return (
    <div>
      <Reveal>
        <SectionHead
          eyebrow="Why it is different"
          title="What you only get from one record."
          lead="Each one exists because the plan, the tickets, the hours, the approvals and the proof are one system rather than five integrations."
        />
      </Reveal>
      <ul className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4" data-differentiators>
        {DIFFERENTIATORS.map((item, index) => {
          const Icon = item.icon;
          return (
            <li key={item.title} className="flex">
              <Reveal delay={(index % 4) * 70} className="flex w-full">
                <article className={`landing-dcard landing-acc-${ACCENTS[index % ACCENTS.length]} relative flex w-full flex-col overflow-hidden rounded-2xl border border-border bg-card p-5 shadow-soft transition-shadow hover:shadow-lg`}>
                  <span aria-hidden className="absolute right-4 top-4 font-mono text-xs text-muted-foreground">
                    {String(index + 1).padStart(2, "0")}
                  </span>
                  <span className="landing-dcard-ib mb-4 grid h-11 w-11 place-items-center rounded-xl bg-[hsl(var(--acc)/0.12)] text-[hsl(var(--acc))] ring-1 ring-[hsl(var(--acc)/0.25)]">
                    <Icon className="h-5 w-5" aria-hidden />
                  </span>
                  <h3 className="text-base font-bold leading-snug">{item.title}</h3>
                  <p className="mt-2 text-[15px] leading-6 text-muted-foreground">{item.body}</p>
                  {item.more && (
                    <details className="group mt-2 text-[15px] leading-6 text-muted-foreground">
                      <summary className="focus-ring inline-flex cursor-pointer list-none items-center gap-1 rounded text-sm font-semibold text-[hsl(var(--acc))] [&::-webkit-details-marker]:hidden">
                        <span className="group-open:hidden">More</span>
                        <span className="hidden group-open:inline">Less</span>
                      </summary>
                      <p className="mt-2">{item.more}</p>
                    </details>
                  )}
                  <i aria-hidden className="landing-dcard-ul absolute inset-x-0 bottom-0 h-0.5 bg-[hsl(var(--acc))]" />
                </article>
              </Reveal>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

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
import { useState } from "react";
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

/** One card. Collapsed, the claim is clamped to four lines so a long sentence cannot make one card taller
 *  than its row; "More" shows the whole claim (the text is always in the DOM, only clamped). */
function DifferentiatorCard({ item, index }: { readonly item: DifferentiatorItem; readonly index: number }) {
  const [open, setOpen] = useState(false);
  const Icon = item.icon;
  const full = item.more ? `${item.body} ${item.more}` : item.body;
  return (
    <article className={`landing-dcard landing-acc-${ACCENTS[index % ACCENTS.length]} relative flex w-full flex-col overflow-hidden rounded-2xl border border-border bg-card p-5 shadow-soft transition-shadow hover:shadow-lg`}>
      <span aria-hidden className="absolute right-4 top-4 font-mono text-xs text-muted-foreground">
        {String(index + 1).padStart(2, "0")}
      </span>
      <span className="landing-dcard-ib mb-4 grid h-11 w-11 place-items-center rounded-xl bg-[hsl(var(--acc)/0.12)] text-[hsl(var(--acc))] ring-1 ring-[hsl(var(--acc)/0.25)]">
        <Icon className="h-5 w-5" aria-hidden />
      </span>
      <h3 className="text-base font-bold leading-snug">{item.title}</h3>
      <p className={`mt-2 text-[15px] leading-6 text-muted-foreground ${open ? "" : "line-clamp-4"}`}>{open ? full : item.body}</p>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="focus-ring mt-2 w-fit rounded text-sm font-semibold text-[hsl(var(--acc))]"
      >
        {open ? "Less" : "More"}
      </button>
      <i aria-hidden className="landing-dcard-ul absolute inset-x-0 bottom-0 h-0.5 bg-[hsl(var(--acc))]" />
    </article>
  );
}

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
        {DIFFERENTIATORS.map((item, index) => (
          <li key={item.title} className="flex">
            <Reveal delay={(index % 4) * 70} className="flex w-full">
              <DifferentiatorCard item={item} index={index} />
            </Reveal>
          </li>
        ))}
      </ul>
    </div>
  );
}

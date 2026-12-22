/**
 * WHAT: "Questions we actually get." (`#faq`) - a sticky heading on the left, an accordion on the right.
 *
 * The questions and the full answers are `FAQ` in components/marketing/faq.ts, the same list the contact
 * page draws three of, so a promise is written once. Each item is a native `<details>`: it is a real
 * disclosure widget (focusable, Enter / Space / tap toggle it, announced as expanded or collapsed) and it
 * still works if this route's script never arrives. Only the chevron's rotation animates, and only its
 * transform.
 */
import { ChevronDown } from "lucide-react";
import { FAQ } from "../faq";
import { Reveal } from "../Reveal";
import { SectionHead } from "./SectionHead";

export function FaqSection() {
  return (
    <div className="grid gap-10 lg:grid-cols-[0.8fr_1.2fr] lg:gap-16">
      <Reveal className="lg:sticky lg:top-28 lg:self-start">
        <SectionHead
          align="left"
          eyebrow="FAQ"
          title="Questions we actually get."
          lead="Still unsure? Open the portal and ask the built-in assistant. It answers from the Help manual."
        />
      </Reveal>
      <div className="grid min-w-0 content-start gap-3">
        {FAQ.map((item, index) => (
          <Reveal key={item.id} delay={index * 50}>
            <details className="group rounded-xl border border-border bg-card p-4 transition-colors open:border-primary/40 hover:border-primary/40">
              <summary className="focus-ring cursor-pointer list-none rounded text-sm font-semibold marker:content-none [&::-webkit-details-marker]:hidden">
                <span className="flex items-center justify-between gap-3">
                  {item.q}
                  <ChevronDown aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-300 group-open:rotate-180" />
                </span>
              </summary>
              <p className="mt-3 text-sm leading-7 text-muted-foreground">{item.a}</p>
            </details>
          </Reveal>
        ))}
      </div>
    </div>
  );
}

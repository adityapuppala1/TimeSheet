/**
 * WHAT: the closing call to action - "Stop reconciling. Start measuring.", the two buttons, and a
 * four-item trust line. A DARK surface (`landing-dark`, see landing.css), so everything inside uses
 * ordinary token utilities.
 *
 * BUTTONS follow the hero's rule: "Start free" goes to /signup unless an operator has closed signup, when
 * the door that exists is /contact; "Take the tour" scrolls to `#tour`.
 *
 * THE TRUST LINE IS DERIVED. The free seat cap is `PLAN_TIER_LIMITS.STARTER.seatLimit`; the trial item uses
 * the trial length and plan name the page already derives (`SELF_SERVE_TRIAL_DAYS` / `SELF_SERVE_TRIAL_TIER`,
 * or the live signup status) and is left out when signup is closed, because then there is no trial to
 * offer. The database and bring-your-own-key items are architectural facts the hero and security section
 * already state.
 *
 * THE STRANDS. `StrandsGL` is the in-tree React Bits port (ogl) every AI loader uses. It runs through
 * `createRenderLoop` (paused off screen and in a background tab, 30 fps), reads the app theme's primary
 * and info hues (it takes them from the document root, not from `.landing-dark`; both are bright on the
 * navy band in either theme, and the wrapper's mask thins the threads behind the heading so it stays legible), and fails to an empty box with no WebGL. This component adds the other two gates the
 * policy asks for: it does not mount under reduced motion, nor on a software rasteriser
 * (`isSoftwareWebGl`). In all of those cases the static `landing-dark-glow` wash is the background.
 */
import { PLAN_TIER_LIMITS } from "@timesheet/shared";
import { ArrowRight, CheckCircle2, Play } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { usePrefersReducedMotion } from "../../../lib/use-motion";
import { isSoftwareWebGl } from "../../../lib/webgl";
import { Button } from "../../ui/button";
import { StrandsGL } from "../../ui/strands-gl";
import { Reveal } from "../Reveal";
import "./landing.css";

export function ClosingSection({
  signupOpen,
  trialDays,
  trialPlan
}: {
  signupOpen: boolean | undefined;
  trialDays: number;
  trialPlan: string;
}) {
  const reduced = usePrefersReducedMotion();
  const [gpu] = useState(() => !isSoftwareWebGl());
  const trial = signupOpen !== false;
  const trust = [
    `Free for up to ${PLAN_TIER_LIMITS.STARTER.seatLimit} people`,
    ...(trial ? [`${trialDays}-day trial of ${trialPlan}`] : []),
    "Your own database",
    "Bring your own AI key"
  ];

  return (
    <section aria-labelledby="closing-title" className="landing-dark relative isolate overflow-hidden">
      <div aria-hidden className="landing-dark-glow -z-10" />
      {!reduced && gpu && (
        <div
          aria-hidden
          className="absolute inset-0 -z-10 opacity-60 [mask-image:radial-gradient(ellipse_65%_55%_at_50%_50%,hsl(0_0%_0%/0.3),hsl(0_0%_0%)_100%)]"
        >
          <StrandsGL className="h-full" />
        </div>
      )}
      <div className="mx-auto max-w-4xl px-4 py-24 text-center sm:px-5 sm:py-32">
        <Reveal>
          <h2 id="closing-title" className="text-4xl font-semibold leading-none tracking-tight sm:text-6xl lg:text-7xl">
            Stop reconciling.
            <br />
            <span className="text-primary">Start measuring.</span>
          </h2>
        </Reveal>
        <Reveal delay={120}>
          <div className="mt-10 flex flex-wrap items-center justify-center gap-3">
            <Button asChild size="lg" className="h-12 px-7 text-base">
              {signupOpen === false ? (
                <Link to="/contact">
                  Talk to us <ArrowRight className="h-4 w-4" aria-hidden />
                </Link>
              ) : (
                <Link to="/signup">
                  Start free <ArrowRight className="h-4 w-4" aria-hidden />
                </Link>
              )}
            </Button>
            <Button asChild variant="outline" size="lg" className="h-12 bg-transparent px-7 text-base">
              <a href="#tour">
                <Play className="h-4 w-4" aria-hidden /> Take the tour
              </a>
            </Button>
          </div>
          <ul className="mt-7 flex flex-wrap justify-center gap-x-6 gap-y-2 text-sm text-muted-foreground">
            {trust.map((item) => (
              <li key={item} className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 text-primary" aria-hidden />
                {item}
              </li>
            ))}
          </ul>
        </Reveal>
      </div>
    </section>
  );
}

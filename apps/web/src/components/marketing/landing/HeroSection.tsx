/**
 * WHAT: the landing page's hero - version pill, the rotating headline, the sub paragraph, the two
 * calls to action, the "continue with" row, the trust line, and the interactive globe.
 *
 * It is a DARK surface (`landing-dark`, see landing.css) in both app themes, so everything inside
 * uses ordinary token utilities and they resolve to the navy palette.
 *
 * WHERE THE BUTTONS GO. "Start free" is the self-serve signup (`/signup`) unless an operator has
 * closed it (`useSignupStatus().open === false`), in which case the door that exists is `/contact`
 * and the button says so - the same rule the pricing cards follow. The Google / Microsoft buttons
 * go to `/login`: the real SSO start URL (`/auth/sso/<provider>/start`) only exists for a workspace
 * whose admin has enabled that provider, which a visitor on the public root has not chosen yet, so
 * there is no honest direct target. The sign-in page shows exactly the providers that workspace
 * allows. Both are therefore plain links to `/login`.
 *
 * COPY RULES (docs/MARKETING_PAGES.md): every line maps to shipped code. The three trust items are
 * the per-organization database (`OrgDatabase`), bring-your-own AI key, and an audit log of who did
 * what (administrative, approval and AI actions are recorded with the actor and the change). It is NOT
 * called "tamper-evident": the tenant audit log has no hash chain or signature, so that word is not
 * backed by code.
 */
import { ArrowRight, CheckCircle2, Play } from "lucide-react";
import { Link } from "react-router";
import { useParallax } from "../../../lib/use-parallax";
import { Button } from "../../ui/button";
import { GoogleMark, MicrosoftMark } from "../../ui/provider-marks";
import { HeroGlobe } from "./HeroGlobe";
import { HeroRotator } from "./HeroRotator";
import "./landing.css";

const TRUST = ["A database per organization", "Bring your own AI key", "An audit log of who did what"];

/** "8.1" from the build's `8.1.0`; null in a dev build (`0.0.0-dev`) so the pill never shows a fake number. */
function releaseLabel(): string | null {
  const version = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "";
  const match = /^(\d+\.\d+)\./.exec(version);
  return match && match[1] !== "0.0" ? match[1] : null;
}

export function HeroSection({ signupOpen }: { signupOpen: boolean | undefined }) {
  const parallax = useParallax<HTMLElement>();
  const release = releaseLabel();
  const enter = "motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-3 motion-safe:duration-700 motion-safe:fill-mode-backwards";

  return (
    <section ref={parallax} className="landing-dark relative isolate overflow-hidden pb-52 pt-14 sm:pb-64 sm:pt-20">
      <div aria-hidden className="landing-dark-glow -z-10 motion-safe:transform-[translate3d(0,calc(var(--parallax,0)*40px),0)]" />
      <div className="mx-auto grid max-w-7xl items-center gap-10 px-4 sm:px-5 lg:grid-cols-2 lg:gap-6">
        <div>
          <span className={`inline-flex items-center gap-2.5 rounded-full border border-border py-1 pl-1 pr-3 text-[13px] text-muted-foreground ${enter}`}>
            {release && <b className="rounded-full bg-primary/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-primary">{release}</b>}
            People (HR) is now part of TimeSphere
          </span>
          <h1 className={`mt-6 text-4xl font-semibold leading-[1.04] tracking-tight sm:text-5xl lg:text-6xl ${enter} motion-safe:delay-100`}>
            <HeroRotator />
          </h1>
          <p className={`mt-5 max-w-lg text-base leading-7 text-muted-foreground sm:text-lg ${enter} motion-safe:delay-200`}>
            The plan, the ticket, the clock-in, the approved hour and the HR record usually live in five tools that somebody reconciles
            on a Friday. TimeSphere keeps them as one record, so there is nothing to reconcile.
          </p>
          <div className={`mt-8 flex flex-wrap items-center gap-3 ${enter} motion-safe:delay-300`}>
            <Button asChild size="lg">
              {signupOpen === false ? (
                <Link to="/contact">
                  Talk to us <ArrowRight className="h-4 w-4" />
                </Link>
              ) : (
                <Link to="/signup">
                  Start free <ArrowRight className="h-4 w-4" />
                </Link>
              )}
            </Button>
            <Button asChild variant="outline" size="lg" className="bg-transparent">
              <a href="#tour">
                <Play className="h-4 w-4" aria-hidden /> Take the tour
              </a>
            </Button>
          </div>
          <div className={`mt-5 flex flex-wrap items-center gap-2.5 text-[13px] text-muted-foreground ${enter} motion-safe:delay-[400ms]`}>
            <span>Already have a workspace?</span>
            <Link
              to="/login"
              className="focus-ring inline-flex h-9 items-center gap-2 rounded-lg border border-border px-3.5 font-medium text-foreground/90 transition-colors hover:border-primary hover:bg-primary/10"
            >
              <GoogleMark /> Sign in with Google
            </Link>
            <Link
              to="/login"
              className="focus-ring inline-flex h-9 items-center gap-2 rounded-lg border border-border px-3.5 font-medium text-foreground/90 transition-colors hover:border-primary hover:bg-primary/10"
            >
              <MicrosoftMark /> Sign in with Microsoft
            </Link>
          </div>
          <ul className={`mt-6 flex flex-wrap gap-x-5 gap-y-2 text-[13px] text-muted-foreground ${enter} motion-safe:delay-500`}>
            {TRUST.map((claim) => (
              <li key={claim} className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 text-primary" aria-hidden />
                {claim}
              </li>
            ))}
          </ul>
        </div>

        <HeroGlobe className="motion-safe:transform-[translate3d(0,calc(var(--parallax,0)*28px),0)]" />
      </div>
    </section>
  );
}
